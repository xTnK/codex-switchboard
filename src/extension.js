'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { privateDirectory, atomicWrite, readJson, writeJson, alive, acquireLock, removeOwnedDirectory, inside, regular } = require('./files');
const { readAuth, readArtifacts, restoreArtifacts, Vault } = require('./auth');
const { prepareHome } = require('./home');
const { installLauncher } = require('./launcher');
const { control } = require('./transport');
const { codexProcesses } = require('./processes');
const { planImport, applyImport, planSignature } = require('./history');
const { Rpc } = require('./rpc');
const { failureReason } = require('./failures');
const { SharedAuth } = require('./shared-auth');
const { ConcurrentAuth } = require('./concurrent-auth');
const { startBroker } = require('./broker');
const { recoverViews } = require('./view-recovery');
const { historyProtection } = require('./history-protection');
const runFile = promisify(execFile);
let controller;

class Controller {
  constructor(context) {
    this.context = context; this.root = context.globalStorageUri.fsPath;
    this.vault = new Vault(context.secrets, context.globalState);
    this.busy = false; this.timer = undefined; this.lastAuthHash = ''; this.saving = Promise.resolve();
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
    this.status.command = 'codexSwitchboard.switchAccount';
    context.subscriptions.push(this.status);
  }
  sharedAuth() {
    if (!this.nativeAuth || this.nativeAuth.shared !== this.shared()) this.nativeAuth = new SharedAuth(this.root, this.shared(), this.vault, this.context.secrets);
    return this.nativeAuth;
  }
  concurrentAuth() {
    if (!this.concurrent || this.concurrent.shared !== this.shared()) this.concurrent = new ConcurrentAuth(this.shared(), this.vault);
    return this.concurrent;
  }
  async ensureBroker() {
    if (this.broker) return;
    this.broker = await startBroker(this.root, async profileId => {
      const record = this.checkedRecord();
      if (!this.context.globalState.get('enabled', false) || !record || ![2, 3].includes(record.version) || record.state !== 'starting' || record.ownerPid !== process.pid || record.profileId !== profileId || this.context.globalState.get('selected') !== profileId) throw new Error('Activation does not match the current managed launch.');
      const lock = readJson(path.join(this.root, 'backend.lock'));
      if (lock.pid !== record.pid || !alive(lock.pid)) throw new Error('Activation has no live managed backend lease.');
      try {
        if (record.version === 3) {
          const launch = readJson(path.join(this.root, 'launch.json'));
          // Resolve from the CURRENT official extension, even when a waiting
          // launcher claimed metadata prepared before an extension update.
          const cli = await this.cli();
          writeJson(path.join(this.root, 'launch.json'), { ...launch, cli });
          await this.concurrentAuth().activate(profileId, record.home);
        }
        else await this.sharedAuth().activate(profileId);
      } catch (error) { this.startupFailure = failureReason(error); throw error; }
    });
  }
  startPersistenceTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!this.busy) this.persist().catch(() => { this.status.tooltip = 'Sign-in could not be saved. Run Diagnostics before closing VS Code.'; });
    }, 1000);
    this.context.subscriptions.push({ dispose: () => clearInterval(this.timer) });
  }
  startViewRecovery() {
    if (process.platform !== 'win32' || this.viewTask || this.config().inspect('refreshWebviewsOnStartup')?.globalValue === false) return;
    this.viewTask = recoverViews({
      read: () => this.checkedRecord(),
      probe: record => control(record, 'status', 2000),
      refresh: () => vscode.commands.executeCommand('workbench.action.webview.reloadWebviewAction'),
      stopped: () => this.disposed || !this.context.globalState.get('enabled', false),
    }).then(result => { this.viewRecoveryResult = result; }).catch(() => { this.viewRecoveryResult = 'unavailable'; });
  }
  config() { return vscode.workspace.getConfiguration('codexSwitchboard'); }
  shared() { return path.resolve(this.config().inspect('sharedHome')?.globalValue || process.env.CODEX_HOME || path.join(os.homedir(), '.codex')); }
  record() {
    try { return readJson(path.join(this.root, 'runtime.json')); } catch (e) { if (e.code === 'ENOENT') return undefined; throw e; }
  }
  checkedRecord() {
    const record = this.record();
    let validHome = true;
    if (record?.version === 3) { try { this.concurrentAuth().validate(record.profileId, record.home); } catch { validHome = false; } }
    else validHome = !record || (record.version === 2 ? path.resolve(record.home) === this.shared() : inside(path.join(this.shared(), '.switchboard-runtime'), record.home));
    if (record && (!validHome || !this.vault.list().some(p => p.id === record.profileId))) throw new Error('Runtime ownership is invalid. No credentials were read or changed.');
    if (record?.ownerPid && record.ownerPid !== process.pid && this.ownerActive(record)) throw new Error('Another VS Code window owns this account runtime. Use Switchboard in that window. One managed window is supported.');
    return record;
  }
  ownerActive(record) {
    if (!alive(record.ownerPid)) return false;
    // Electron may keep an extension-host process alive well after deactivate.
    // v2 releases its broker only AFTER final credential persistence completes.
    // Its released lease, rather than a lingering PID, permits the handoff.
    return ![2, 3].includes(record.version) || fs.existsSync(path.join(this.root, `broker-${record.ownerPid}.json`));
  }
  async startupRecord(timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const record = this.record();
      const lockFile = path.join(this.root, 'backend.lock');
      let lease;
      try { lease = readJson(lockFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const operationFile = path.join(this.root, 'operation.lock');
      let operation;
      try { operation = readJson(operationFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const waitingOperation = operation?.pid !== process.pid && alive(operation?.pid);
      const previousOwner = record?.ownerPid && record.ownerPid !== process.pid;
      const waitingOwner = previousOwner && this.ownerActive(record);
      const waitingExit = record && alive(record.pid) && (record.state === 'exited' || previousOwner);
      const waitingClaim = record?.state === 'starting' || (!record || record.state === 'prepared') && alive(lease?.pid);
      if (!waitingOwner && !waitingExit && !waitingClaim && !waitingOperation) return this.checkedRecord();
      if (Date.now() >= deadline) {
        if (waitingOwner) return this.checkedRecord(); // Preserve the other window's ownership error.
        throw new Error('The previous launcher is still exiting. Use Switch Account or Diagnostics to recover after it finishes.');
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  updateStatus() {
    const profile = this.vault.list().find(p => p.id === this.context.globalState.get('selected'));
    const enabled = this.context.globalState.get('enabled', false);
    this.status.text = `$(account) ${enabled ? this.detached ? 'Codex Switchboard (disconnected)' : profile?.label || 'Choose Codex account' : 'Codex Switchboard (off)'}`;
    this.status.tooltip = this.upgradeRequired ? 'Finish current work, disable integration, reload VS Code, then enable the stable-home integration.' : 'Choose a saved Codex account. Switches wait for idle and reload this window.';
    this.status.show();
  }
  async exclusive(task) {
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before managing accounts.');
    if (this.busy) throw new Error('An account or history operation is already in progress.');
    this.busy = true;
    let release;
    try {
      privateDirectory(this.root); release = acquireLock(path.join(this.root, 'operation.lock'));
      await this.saving.catch(() => {});
      if (fs.existsSync(path.join(this.root, 'maintenance.json'))) throw new Error('A history indexing runtime needs recovery. Close its Codex process and run Diagnostics.');
      return await task();
    }
    finally {
      if (release) release(); this.busy = false; this.updateStatus();
      if (this.reloadRequested) {
        this.reloadRequested = false;
        // Release the operation lock BEFORE VS Code can terminate this host.
        await vscode.commands.executeCommand('workbench.action.reloadWindow');
      }
    }
  }
  async cli() {
    const setting = this.config().inspect('cliPath')?.globalValue;
    const official = vscode.extensions.getExtension('openai.chatgpt');
    let cli = setting;
    if (!cli && official) {
      const targets = process.platform === 'win32' ? ['windows-x86_64', 'windows-aarch64'] : process.platform === 'darwin' ? ['macos-aarch64', 'macos-x86_64', 'darwin-aarch64', 'darwin-x86_64'] : ['linux-x86_64', 'linux-aarch64'];
      cli = targets.map(target => path.join(official.extensionPath, 'bin', target, process.platform === 'win32' ? 'codex.exe' : 'codex')).find(file => fs.existsSync(file));
    }
    if (!cli || !path.isAbsolute(cli) || /\.(?:cmd|bat|ps1|sh)$/i.test(cli)) throw new Error('Official Codex native executable not found. Install the official Codex extension or set an absolute Codex executable path in user settings.');
    regular(cli);
    const { stdout } = await runFile(cli, ['--version'], { windowsHide: true, timeout: 10000 });
    if (!/^codex-cli \d+\.\d+\./.test(stdout.trim())) throw new Error('The selected executable did not identify itself as Codex CLI.');
    return cli;
  }
  async label() {
    const label = await vscode.window.showInputBox({ title: 'Account nickname', prompt: 'A local label, such as Personal or Second account. Do not enter passwords or tokens.', validateInput: value => !value.trim() || value.length > 60 || /[\r\n\0]/.test(value) ? 'Use 1â€“60 characters.' : undefined });
    return label?.trim();
  }
  async choose(title) {
    const profiles = this.vault.list();
    if (!profiles.length) throw new Error('No accounts saved. Run Add Account (Browser Login) first.');
    const selected = this.context.globalState.get('selected');
    const item = await vscode.window.showQuickPick(profiles.map(profile => ({ label: profile.label, description: profile.id === selected ? 'Selected' : '', profile })), { title });
    return item?.profile;
  }
  async browserLogin(title, save) {
    const cli = await this.cli();
    const loginRoot = privateDirectory(path.join(this.root, 'logins'));
    const home = privateDirectory(path.join(loginRoot, crypto.randomUUID()));
    let terminal;
    try {
      atomicWrite(path.join(home, 'config.toml'), 'cli_auth_credentials_store = "file"\n');
      terminal = vscode.window.createTerminal({ name: 'Codex Switchboard official login', shellPath: cli, shellArgs: ['login'], env: { CODEX_HOME: home, ELECTRON_RUN_AS_NODE: null }, isTransient: true });
      terminal.show();
      const auth = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (_, cancellation) => {
        const end = Date.now() + 5 * 60 * 1000;
        while (Date.now() < end) {
          if (cancellation.isCancellationRequested) return;
          if (terminal.exitStatus) {
            if (terminal.exitStatus.code === 0 && fs.existsSync(path.join(home, 'auth.json'))) return readAuth(path.join(home, 'auth.json'));
            throw new Error('Official sign-in ended without a successful ChatGPT credential cache.');
          }
          await new Promise(resolve => setTimeout(resolve, 350));
        }
        throw new Error('Sign-in timed out. Run the command again to retry.');
      });
      if (auth) await save(auth.text, readArtifacts(home));
    } finally {
      terminal?.dispose();
      // Allow the terminal child to release auth-file handles first.
      if (terminal) await new Promise(resolve => setTimeout(resolve, 300));
      try { removeOwnedDirectory(loginRoot, home); }
      catch { vscode.window.showWarningMessage('A protected temporary login directory could not be removed. Use Diagnostics after closing Codex to clean it.'); }
    }
  }
  async addAccount() {
    const label = await this.label(); if (!label) return;
    await this.browserLogin('Complete the official Codex sign-in in your browser', async (auth, artifacts) => {
      const profile = await this.vault.add(label, auth, artifacts);
      if (!this.context.globalState.get('selected')) await this.context.globalState.update('selected', profile.id);
      vscode.window.showInformationMessage('Account saved in VS Code SecretStorage. Enable integration when you are ready.');
    });
  }
  async reconnectAccount() {
    const profile = await this.choose('Reconnect a saved account using its original ChatGPT account and workspace');
    if (!profile) return;
    this.checkedRecord();
    await this.browserLogin(`Sign in to ${profile.label} with its original ChatGPT account and workspace`, async (auth, artifacts) => {
      this.vault.checkReconnect(profile.id, auth);
      const record = this.checkedRecord();
      const selected = this.context.globalState.get('selected');
      const enabled = this.context.globalState.get('enabled', false);
      const restart = enabled && !this.detached && !this.upgradeRequired && (selected === profile.id || record?.profileId === profile.id);
      const save = () => this.vault.reconnect(profile.id, auth, artifacts);
      if (record?.profileId === profile.id) await this.stop({ profileId: profile.id, save });
      else await save();
      if (restart) {
        try {
          await this.ensureBroker();
          await this.prepare(selected);
        } catch {
          throw new Error('The fresh sign-in was saved. Run Enable Integration to restart Codex with it.');
        }
        this.reloadRequested = true;
      }
      vscode.window.showInformationMessage(restart ? `Reconnected ${profile.label}. Reloading Codex.` : `Reconnected ${profile.label}. Its fresh sign-in will be used when selected.`);
    });
  }
  async importAccount() {
    const label = await this.label(); if (!label) return;
    const auth = readAuth(path.join(this.shared(), 'auth.json'));
    const profile = await this.vault.add(label, auth.text, readArtifacts(this.shared()));
    if (!this.context.globalState.get('selected')) await this.context.globalState.update('selected', profile.id);
    vscode.window.showInformationMessage('Existing sign-in saved. Its original Codex auth.json was left in place. Avoid running the original client concurrently with this saved account.');
  }
  persist(record) {
    const next = this.saving.catch(() => {}).then(async () => {
      record ||= this.checkedRecord();
      if (!record || record.state === 'prepared') return;
      if (record.version === 3) { await this.concurrentAuth().persist(record.profileId, record.home); return; }
      if (record.version === 2) { await this.sharedAuth().persist(record.profileId); return; }
      if (!fs.existsSync(path.join(record.home, 'auth.json'))) return;
      const auth = readAuth(path.join(record.home, 'auth.json'));
      const artifacts = readArtifacts(record.home);
      const hash = crypto.createHash('sha256').update(auth.text).update(JSON.stringify(artifacts)).digest('hex');
      if (hash === this.lastAuthHash) return;
      await this.vault.save(record.profileId, auth.text, artifacts); this.lastAuthHash = hash;
    });
    this.saving = next; return next;
  }
  async recover(reconnection) {
    const record = this.checkedRecord();
    if (!record) { await reconnection?.save(); return; }
    if (alive(record.pid)) throw new Error('Another managed Codex backend is still running. Close its window before recovering.');
    const lock = path.join(this.root, 'backend.lock');
    if (fs.existsSync(lock) && alive(readJson(lock).pid)) throw new Error('Backend lock still belongs to a running process.');
    if (reconnection) {
      if (record.profileId !== reconnection.profileId) throw new Error('The active account changed during reconnection. Retry Reconnect Account.');
      // Save the verified login before retiring the runtime. Keep both old
      // cache and metadata available if SecretStorage rejects the write.
      await reconnection.save();
    } else {
      await this.persist(record);
      if (record.version === 3 && (record.state !== 'prepared' || path.relative(this.shared(), record.home) !== '')) await this.concurrentAuth().release(record.profileId, record.home);
      if (![2, 3].includes(record.version)) removeOwnedDirectory(path.join(this.shared(), '.switchboard-runtime'), record.home);
    }
    fs.unlinkSync(path.join(this.root, 'runtime.json'));
    if (fs.existsSync(lock)) fs.unlinkSync(lock);
    this.lastAuthHash = '';
  }
  async stop(reconnection) {
    let record = this.checkedRecord();
    if (!record || record.state === 'prepared' || record.state === 'exited' || !alive(record.pid)) return this.recover(reconnection);
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Waiting for Codex to finish before changing accounts', cancellable: true }, async (_, cancellation) => {
      const end = Date.now() + 120000;
      while (Date.now() < end) {
        if (cancellation.isCancellationRequested) throw new Error('Account switch cancelled.');
        record = this.checkedRecord();
        if (!record || record.state === 'exited' || !alive(record.pid)) { await this.recover(reconnection); return; }
        // A launcher publishes starting metadata before its control pipe is
        // listening. Do not mistake that normal startup interval for a crash.
        if (record.state === 'starting') { await new Promise(resolve => setTimeout(resolve, 100)); continue; }
        const status = await control(record, 'status');
        if (status.idle) {
          const result = await control(record, 'stop');
          if (result.error) throw new Error(result.error);
          if (result.stopped) {
            // The wrapper writes its exited record after acknowledging the request.
            for (let i = 0; i < 100 && alive(record.pid); i++) await new Promise(resolve => setTimeout(resolve, 50));
            if (alive(record.pid)) throw new Error('The backend stopped but its launcher is still exiting. No account was changed; retry shortly.');
            await this.recover(reconnection); return;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 350));
      }
      throw new Error('Codex is still busy. Finish or interrupt the current turn, then switch again.');
    });
  }
  async prepare(profileId) {
    const lock = path.join(this.root, 'backend.lock');
    if (fs.existsSync(lock)) {
      if (alive(readJson(lock).pid)) throw new Error('Backend lock still belongs to a running process.');
      fs.unlinkSync(lock);
    }
    await this.vault.get(profileId);
    const shared = this.shared(); fs.mkdirSync(shared, { recursive: true });
    const home = await this.concurrentAuth().choose(profileId);
    const record = { version: 3, runId: crypto.randomUUID(), ownerPid: process.pid, profileId, home, nonce: crypto.randomBytes(32).toString('hex'), state: 'prepared' };
    writeJson(path.join(this.root, 'launch.json'), { version: 3, implementationVersion: '0.3.0', cli: await this.cli(), shared });
    writeJson(path.join(this.root, 'runtime.json'), record);
    this.lastAuthHash = ''; return record;
  }

  async enable() {
    if (!this.vault.list().length) throw new Error('Save at least one account first.');
    const wasEnabled = this.context.globalState.get('enabled', false);
    const setting = vscode.workspace.getConfiguration('chatgpt').inspect('cliExecutable')?.globalValue;
    const current = this.checkedRecord();
    if (wasEnabled && !this.upgradeRequired && setting && setting === this.context.globalState.get('launcher') && current?.state === 'running' && alive(current.pid)) throw new Error('Integration is already enabled. Use Switch Account.');
    const answer = await vscode.window.showWarningMessage('Switchboard can now run alongside standalone Codex. It leaves the normal home sign-in in place and uses permanent private homes for other accounts, sharing local chats and Windows sandbox setup. Finish work in this VS Code pane before reloading. Other standalone processes are left running.', { modal: true }, 'Enable and reload');
    if (answer !== 'Enable and reload') return;
    const selected = this.context.globalState.get('selected') || this.vault.list()[0].id;
    await this.stop(); await this.ensureBroker(); await this.prepare(selected);
    const launcher = installLauncher(this.root, this.context.extensionPath);
    const config = vscode.workspace.getConfiguration('chatgpt');
    const previous = config.inspect('cliExecutable');
    if (!wasEnabled) await this.context.globalState.update('previousCli', { present: previous?.globalValue !== undefined, value: previous?.globalValue ?? null });
    await this.context.globalState.update('launcher', launcher);
    await this.context.globalState.update('selected', selected);
    // Codex reacts to cliExecutable changes immediately. Commit the handoff
    // state first so a new host cannot recover it as a disabled integration.
    await this.context.globalState.update('enabled', true);
    this.upgradeRequired = false;
    this.detached = false;
    try { await config.update('cliExecutable', launcher, vscode.ConfigurationTarget.Global); }
    catch (error) { await this.context.globalState.update('enabled', false); throw error; }
    this.reloadRequested = true;
  }
  async switchAccount() {
    if (this.upgradeRequired || this.detached) throw new Error('Run Enable Integration to upgrade or restore the managed launcher before switching accounts.');
    const profile = await this.choose('Switch Codex account'); if (!profile) return;
    await this.vault.get(profile.id); // Check target before stopping the current backend.
    if (!this.context.globalState.get('enabled')) {
      await this.context.globalState.update('selected', profile.id);
      vscode.window.showInformationMessage('Account selected. Run Enable Integration to use it in Codex.'); return;
    }
    await this.stop();
    await this.context.globalState.update('selected', profile.id);
    await this.ensureBroker();
    await this.prepare(profile.id);
    this.reloadRequested = true;
  }
  async disable() {
    const version = this.checkedRecord()?.version || (fs.existsSync(path.join(this.root, 'launch.json')) && readJson(path.join(this.root, 'launch.json')).version);
    await this.stop();
    if (version !== 3 && await this.context.secrets.get('codex-switchboard.original-auth.v1')) {
      if ((await codexProcesses()).length) throw new Error('Close other Codex clients before restoring the original active cache.');
      await this.sharedAuth().restore();
    }
    await this.context.globalState.update('enabled', false);
    const config = vscode.workspace.getConfiguration('chatgpt');
    const launcher = this.context.globalState.get('launcher');
    if (config.inspect('cliExecutable')?.globalValue === launcher) {
      const previous = this.context.globalState.get('previousCli');
      await config.update('cliExecutable', previous?.present ? previous.value : undefined, vscode.ConfigurationTarget.Global);
    }
    this.reloadRequested = true;
  }
  async removeAccount() {
    const profile = await this.choose('Remove saved account'); if (!profile) return;
    if (this.checkedRecord()?.profileId === profile.id) throw new Error('Switch to another account or disable integration before removing this account.');
    await this.vault.remove(profile.id);
    if (this.context.globalState.get('selected') === profile.id) await this.context.globalState.update('selected', this.vault.list()[0]?.id);
    vscode.window.showInformationMessage('Saved sign-in removed from SecretStorage. This does not revoke its OpenAI login.');
  }
  async importHistory() {
    const folder = await vscode.window.showOpenDialog({ title: 'Select the other physical Codex home to import', canSelectFolders: true, canSelectFiles: false, canSelectMany: false });
    if (!folder?.length) return;
    fs.mkdirSync(this.shared(), { recursive: true });
    const homes = [...new Set([folder[0].fsPath, this.shared(), fs.realpathSync(folder[0].fsPath), fs.realpathSync(this.shared())])];
    let protection = await historyProtection(homes);
    let plan = planImport(folder[0].fsPath, this.shared(), protection);
    const signature = planSignature(plan);
    const c = plan.counts;
    const answer = await vscode.window.showWarningMessage(`Import ${c.create} conversations, extend ${c.extend}, skip ${c.duplicate + c.older}, preserve ${c.conflict} conflicts separately. ${c.unsupported} paginated/dependent histories, ${plan.invalid.length} invalid source files, and ${plan.securitySkipped.length} recently flagged transcripts will be skipped. Close all other Codex clients first.`, { modal: true }, 'Import');
    if (answer !== 'Import') return;
    await this.stop();
    if ((await codexProcesses()).length) throw new Error('Another Codex process is running. Close it before importing history.');
    const cli = await this.cli();
    const selected = this.context.globalState.get('selected');
    const release = acquireLock(path.join(this.root, 'backend.lock'));
    let rpc, imported, maintenanceHome, clean = true;
    try {
      protection = await historyProtection(homes);
      plan = planImport(folder[0].fsPath, this.shared(), protection);
      // The refreshed preview must match the one the user accepted.
      if (planSignature(plan) !== signature) throw new Error('History or Windows Security status changed since the preview. Run the import again.');
      imported = applyImport(plan);
      const ids = [...new Set(plan.items.filter(item => !['conflict', 'older', 'unsupported'].includes(item.action)).map(item => item.incoming.id))];
      if (ids.length) {
        const runtimeRoot = privateDirectory(path.join(this.shared(), '.switchboard-runtime'));
        maintenanceHome = privateDirectory(path.join(runtimeRoot, crypto.randomUUID()));
        prepareHome(maintenanceHome, this.shared());
        // No backend is needed if every transcript was excluded from indexing.
        writeJson(path.join(this.root, 'maintenance.json'), { home: maintenanceHome, credentialFree: true, ownerPid: process.pid });
        rpc = new Rpc(cli, maintenanceHome, this.shared());
        writeJson(path.join(this.root, 'maintenance.json'), { home: maintenanceHome, credentialFree: true, ownerPid: process.pid, pid: rpc.child.pid });
        await rpc.initialize();
        for (const id of ids) {
          const item = plan.items.find(entry => entry.incoming.id === id);
          await rpc.call('thread/read', { threadId: id });
          if (item.archived && path.relative(this.shared(), item.target).split(path.sep)[0] !== 'archived_sessions') await rpc.call('thread/archive', { threadId: id });
        }
      }
      imported.journal.indexing = 'complete'; imported.persist();
    } catch (error) {
      if (imported) { imported.journal.indexing = 'incomplete'; imported.persist(); }
      throw error;
    } finally {
      try {
        if (rpc) await rpc.close();
        if (maintenanceHome) {
          if (fs.existsSync(path.join(maintenanceHome, 'auth.json'))) throw new Error('An unexpected credential cache appeared during metadata indexing. The private runtime was retained.');
          removeOwnedDirectory(path.join(this.shared(), '.switchboard-runtime'), maintenanceHome);
        }
        if (maintenanceHome) fs.unlinkSync(path.join(this.root, 'maintenance.json'));
      } catch (error) { clean = false; throw error; }
      finally { if (clean) release(); }
    }
    vscode.window.showInformationMessage(`History imported. Divergent copies and pre-change backups are in ${imported.batch}.`);
    if (this.context.globalState.get('enabled')) { await this.prepare(selected); this.reloadRequested = true; }
  }
  async diagnostics() {
    let record, validation;
    try { record = this.checkedRecord(); } catch (error) { validation = failureReason(error); }
    const lockFile = path.join(this.root, 'operation.lock');
    if (fs.existsSync(lockFile) && !alive(readJson(lockFile).pid)) fs.unlinkSync(lockFile);
    const exited = record && (record.state === 'exited' || !alive(record.pid));
    const homes = [this.shared()];
    try { homes.push(fs.realpathSync(this.shared())); } catch { /* A new home need not exist yet. */ }
    const protection = await historyProtection([...new Set(homes)]);
    const failureFile = path.join(this.root, 'startup-failure.json');
    const failure = fs.existsSync(failureFile) ? readJson(failureFile) : undefined;
    const lines = [
      '# Codex Switchboard diagnostics', '',
      `Integration: ${this.context.globalState.get('enabled') ? 'enabled' : 'disabled'}`,
      `Saved accounts: ${this.vault.list().length}`,
      `Startup: ${this.startupFailure || 'No startup failure recorded in this host.'}`,
      `Last launcher failure: ${failure?.runId === record?.runId ? failure.reason : 'none for this runtime'}`,
      `Runtime validation: ${validation || 'passed'}`,
      `Runtime: ${record ? exited ? 'exited; recoverable' : record.state : 'none'}`,
      `Shared home: ${this.shared()}`,
      'Credentials: normal-home sign-in retained for standalone clients; matching profiles reuse it, other profiles use permanent private homes and encrypted SecretStorage.',
      `Stable-home migration: ${this.upgradeRequired ? 'disable/re-enable required' : 'current'}`,
      `Startup view recovery: ${this.viewRecoveryResult || 'not completed in this host'}`,
      `Windows Security event history: ${protection.status}`,
      `Recently flagged transcript paths: ${protection.blockedPaths.size}`,
      ...(protection.blockedPaths.size ? [
        'Security software can remove a transcript while Codex is using it. This can break that chat without affecting the extension source or saved accounts.',
        'Leave the detection protected and review Windows Security > Protection history. Start a new chat rather than continuing the flagged conversation.',
        'History import skips recently flagged paths and thread IDs; it does not restore or sanitize them. A possible false positive needs review, not an exclusion.',
      ] : []),
      'Security checks read event metadata only; no transcript contents are read or uploaded. Unavailable event history does not mean clean.',
      'No token contents, email addresses, prompts, or environment variables are included.',
    ];
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: lines.join('\n'), language: 'markdown' }));
    if (exited) {
      const answer = await vscode.window.showInformationMessage('An exited runtime can be saved to SecretStorage and cleaned up.', 'Recover');
      if (answer === 'Recover') await this.exclusive(() => this.recover());
    }
    const maintenanceFile = path.join(this.root, 'maintenance.json');
    if (fs.existsSync(maintenanceFile)) {
      const maintenance = readJson(maintenanceFile);
      if (alive(maintenance.pid)) throw new Error('The history indexing process is still running. Close it before recovery.');
      if (!inside(path.join(this.shared(), '.switchboard-runtime'), maintenance.home)) throw new Error('Invalid maintenance runtime path.');
      const answer = await vscode.window.showInformationMessage('Recover credentials from an exited history indexing runtime?', 'Recover indexing');
      if (answer === 'Recover indexing') {
        if (!maintenance.credentialFree || fs.existsSync(path.join(maintenance.home, 'auth.json'))) throw new Error('Unexpected indexing credentials require manual inspection; the runtime was retained.');
        removeOwnedDirectory(path.join(this.shared(), '.switchboard-runtime'), maintenance.home);
        fs.unlinkSync(maintenanceFile);
        const lock = path.join(this.root, 'backend.lock');
        if (fs.existsSync(lock) && !alive(readJson(lock).pid)) fs.unlinkSync(lock);
        else if (fs.existsSync(lock) && readJson(lock).pid === process.pid) fs.unlinkSync(lock);
      }
    }
  }
  async activate() {
    if (!vscode.workspace.isTrusted) return;
    privateDirectory(this.root);
    const launchFile = path.join(this.root, 'launch.json');
    const launch = fs.existsSync(launchFile) ? readJson(launchFile) : undefined;
    if (this.context.globalState.get('enabled', false) && (launch?.version !== 3 || launch.implementationVersion !== '0.3.0')) {
      this.upgradeRequired = true;
      this.startupFailure = 'An older generated integration is still enabled. Run Enable Integration after current VS Code work finishes to upgrade or repair it. Standalone Codex can keep running.';
      this.startPersistenceTimer(); this.updateStatus();
      vscode.window.showInformationMessage(this.startupFailure);
      return;
    }
    const configured = vscode.workspace.getConfiguration('chatgpt').inspect('cliExecutable')?.globalValue;
    const launcher = this.context.globalState.get('launcher');
    this.detached = Boolean(this.context.globalState.get('enabled', false) && launcher && configured !== launcher);
    if (this.detached) {
      this.startupFailure = 'The Switchboard executable setting was removed or replaced. Run Enable Integration to restore it; standalone Codex is unaffected.';
      this.updateStatus(); return;
    }
    if (this.context.globalState.get('enabled', false)) await this.ensureBroker();
    // The old host can still be shutting down when this one activates. Wait
    // before applying the single-window ownership check or touching its cache.
    let record = await this.startupRecord();
    const enabled = this.context.globalState.get('enabled', false);
    const selected = this.context.globalState.get('selected');
    if (enabled && !this.vault.list().some(profile => profile.id === selected)) throw new Error('Saved sign-in is unavailable. Choose an account with Switch Account before starting Codex.');
    const closed = record && (record.state === 'exited' || !alive(record.pid) && record.state !== 'prepared');
    const mismatch = enabled && record && record.profileId !== selected;
    const adoption = record?.state === 'prepared' && record.ownerPid !== process.pid;
    if (closed || mismatch || adoption || enabled && !record) {
      await this.exclusive(async () => {
        record = this.checkedRecord();
        let reconnect = false;
        if (record && enabled && record.profileId !== selected) {
          reconnect = alive(record.pid);
          await this.stop(); record = undefined;
        } else if (record && (record.state === 'exited' || !alive(record.pid) && record.state !== 'prepared')) {
          await this.recover(); record = undefined;
        }
        if (enabled && !record) await this.prepare(selected);
        else if (record?.state === 'prepared' && record.ownerPid !== process.pid) {
          // Extension updates can remove the executable saved before reload.
          const latestLaunch = readJson(path.join(this.root, 'launch.json'));
          writeJson(path.join(this.root, 'launch.json'), { ...latestLaunch, cli: await this.cli() });
          writeJson(path.join(this.root, 'runtime.json'), { ...record, ownerPid: process.pid });
        }
        // A stale, already-running account needs a fresh frontend connection.
        // Prepared/cold-start runtimes are picked up by the waiting launcher.
        if (reconnect) this.reloadRequested = true;
      });
    }
    this.startPersistenceTimer();
    if (enabled) this.startViewRecovery();
    this.updateStatus();
  }
  async dispose() {
    this.disposed = true;
    clearInterval(this.timer);
    try { await this.persist(); } finally { if (this.broker) { await this.broker.dispose(); this.broker = undefined; } }
  }
}

async function activate(context) {
  controller = new Controller(context);
  const commands = { addAccount: 'addAccount', reconnectAccount: 'reconnectAccount', importAccount: 'importAccount', switchAccount: 'switchAccount', removeAccount: 'removeAccount', enable: 'enable', disable: 'disable', importHistory: 'importHistory' };
  for (const [name, method] of Object.entries(commands)) context.subscriptions.push(vscode.commands.registerCommand(`codexSwitchboard.${name}`, () => controller.exclusive(() => controller[method]()).catch(error => vscode.window.showErrorMessage(error.message))));
  context.subscriptions.push(vscode.commands.registerCommand('codexSwitchboard.diagnostics', () => controller.diagnostics().catch(() => vscode.window.showErrorMessage('Diagnostics could not read valid Switchboard state. No credentials were changed.'))));
  try { await controller.activate(); }
  catch (error) {
    controller.startupFailure = failureReason(error);
    controller.updateStatus();
    vscode.window.showErrorMessage(`Codex Switchboard could not start: ${controller.startupFailure} Run Show Diagnostics.`);
  }
  return { version: context.extension.packageJSON.version };
}
async function deactivate() { if (controller) { try { await controller.dispose(); } catch {} } }
module.exports = { activate, deactivate, Controller };
