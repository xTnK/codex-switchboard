'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { readJson, writeJson, acquireLock, inside, privateDirectory, regular, atomicWrite } = require('./files');
const { endpoint, authorized } = require('./transport');
const { codexArgs, syncConfig, configDigest } = require('./home');
const { codexProcesses, parentPid } = require('./processes');
const { activateFromHost } = require('./broker');
const { failureReason } = require('./failures');

class Activity {
  constructor() { this.pending = new Map(); this.serverRequests = new Set(); this.active = new Set(); this.unsafe = false; }
  fromClient(message) {
    if (message.method === 'windowsSandbox/setupStart') this.active.add('windows-sandbox-setup');
    if (message.method && message.id !== undefined) this.pending.set(JSON.stringify(message.id), message.method);
    else if (message.id !== undefined) this.serverRequests.delete(JSON.stringify(message.id));
  }
  fromServer(message) {
    if (message.error && this.pending.get(JSON.stringify(message.id)) === 'windowsSandbox/setupStart') this.active.delete('windows-sandbox-setup');
    if (message.method === 'windowsSandbox/setupCompleted') this.active.delete('windows-sandbox-setup');
    if (message.method && message.id !== undefined) this.serverRequests.add(JSON.stringify(message.id));
    if (!message.method && message.id !== undefined) this.pending.delete(JSON.stringify(message.id));
    const p = message.params || {};
    const id = p.threadId || p.thread?.id || p.turn?.id;
    if (['turn/started', 'thread/realtime/started'].includes(message.method)) this.active.add(id || 'unknown');
    if (['turn/completed', 'thread/realtime/closed'].includes(message.method)) this.active.delete(id || 'unknown');
    if (message.method === 'thread/status/changed') {
      if (p.status?.type === 'active') this.active.add(id || 'unknown');
      else if (p.status?.type === 'idle') this.active.delete(id || 'unknown');
    }
  }
  idle() { return !this.unsafe && !this.pending.size && !this.serverRequests.size && !this.active.size; }
}

// JSONL inspection never logs prompts, results or tokens.
class Lines {
  constructor(onLine, onUnsafe, limit = 32 * 1024 * 1024) { this.buffer = ''; this.onLine = onLine; this.onUnsafe = onUnsafe; this.limit = limit; }
  push(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, index); this.buffer = this.buffer.slice(index + 1);
      if (!line.trim()) continue;
      if (line.length > this.limit) { this.onUnsafe(); continue; }
      try { this.onLine(JSON.parse(line), line); } catch { this.onUnsafe(); }
    }
    if (this.buffer.length > this.limit) { this.buffer = ''; this.onUnsafe(); }
  }
}

async function run(root, args, options = {}) {
  const launch = readJson(path.join(root, 'launch.json'));
  if (!path.isAbsolute(launch.cli) || !path.isAbsolute(launch.shared)) throw new Error('Launcher configuration contains a relative path.');
  if (!args.includes('app-server')) {
    if (!args.every(arg => ['--version', '-V', '--help', '-h'].includes(arg))) throw new Error('This launcher supports the Codex IDE app-server only. Use the official CLI directly for other commands.');
    const child = spawn(launch.cli, args, { stdio: 'inherit', windowsHide: true, env: cleanEnvironment() });
    return new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code || 0)); });
  }
  let current, releaseClaim;
  // A window reload may start the official extension before Switchboard has
  // persisted the exiting backend's refreshed credentials and prepared a home.
  for (let attempt = 0; attempt < 400; attempt++) {
    try { current = readJson(path.join(root, 'runtime.json')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (current?.state === 'prepared') {
      try { releaseClaim = acquireLock(path.join(root, 'operation.lock')); }
      catch { await new Promise(resolve => setTimeout(resolve, 100)); continue; }
      // Preparation and claiming must be one serialized handoff. The host may
      // have recreated or adopted the runtime since the first read above.
      try { current = readJson(path.join(root, 'runtime.json')); }
      catch (error) { releaseClaim(); releaseClaim = undefined; throw error; }
      if (current.state === 'prepared') break;
      releaseClaim(); releaseClaim = undefined;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const isSame = (a, b) => typeof a === 'string' && path.relative(path.resolve(a), path.resolve(b)) === '';
  const validHome = current && (current.version === 3
    ? /^[0-9a-f-]{36}$/i.test(current.profileId) && [launch.shared, path.join(launch.shared, '.switchboard-profiles', current.profileId)].some(home => isSame(current.home, home))
    : current.version === 2 ? isSame(current.home, launch.shared) : inside(path.join(launch.shared, '.switchboard-runtime'), current.home));
  if (!releaseClaim || current?.state !== 'prepared' || !validHome) {
    if (releaseClaim) releaseClaim();
    throw new Error('No prepared account runtime. Run Codex Switchboard: Switch Account.');
  }
  let release;
  try { release = acquireLock(path.join(root, 'backend.lock')); }
  catch (error) { releaseClaim(); throw error; }
  let child, server, stopping = false, exited = false, finalized = false;
  const activity = new Activity();
  let exitResolve;
  const exitPromise = new Promise(resolve => { exitResolve = resolve; });
  const record = { ...current, pid: process.pid, endpoint: endpoint(root, current.nonce), state: 'starting' };
  const pendingConfig = new Map();
  const close = () => {
    if (finalized) return; finalized = true;
    const latest = readJson(path.join(root, 'runtime.json'));
    if (latest.runId === record.runId) writeJson(path.join(root, 'runtime.json'), { ...latest, pid: record.pid, state: 'exited' });
    release();
    if (process.platform !== 'win32') { try { fs.unlinkSync(record.endpoint); } catch {} }
  };
  try {
    // prepare() ran in the PREVIOUS extension host before its window reloaded.
    // Bind the newly launched backend to its actual current host, not that dead
    // preparer's PID. Windows has one additional native-launcher parent hop.
    record.ownerPid = options.ownerPid ?? (process.platform === 'win32' ? await parentPid(process.ppid) : process.ppid);
    writeJson(path.join(root, 'runtime.json'), record);
    releaseClaim(); releaseClaim = undefined;
    if (process.platform !== 'win32') privateDirectory(path.dirname(record.endpoint));
    if (current.version !== 3 && !options.skipProcessCheck) {
      let other = await codexProcesses();
      for (let attempt = 0; other.length && attempt < 20; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 250));
        other = await codexProcesses();
      }
      if (other.length) throw new Error('Another Codex native process is running. Close other Codex CLI/app/IDE sessions before starting Switchboard.');
    }
    if ([2, 3].includes(current.version)) await activateFromHost(root, record.ownerPid, current.profileId);
    if (current.version === 3) {
      const fresh = readJson(path.join(root, 'launch.json'));
      if (!path.isAbsolute(fresh.cli) || !isSame(fresh.shared, launch.shared)) throw new Error('Runtime ownership is invalid. No backend was launched.');
      launch.cli = fresh.cli;
    }
    const isolated = !isSame(current.home, launch.shared);
    child = spawn(launch.cli, codexArgs(args, current.home, launch.shared), {
      stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
      env: { ...cleanEnvironment(), CODEX_HOME: current.home },
    });
    child.stdin.on('error', () => { activity.unsafe = true; });
    child.once('error', error => { writeJson(path.join(root, 'startup-failure.json'), { runId: record.runId, reason: failureReason(error) }); exited = true; activity.unsafe = true; exitResolve(1); });
    child.once('exit', (code, signal) => { exited = true; exitResolve(signal ? 1 : code ?? 1); });
    const configQueue = [];
    const isConfig = message => isolated && ['config/value/write', 'config/batchWrite'].includes(message.method);
    const forward = message => {
      try {
      if (isolated && ['config/value/write', 'config/batchWrite'].includes(message.method)) {
        message.params ||= {};
        if (!message.params.filePath || [path.join(current.home, 'config.toml'), path.join(launch.shared, 'config.toml')].includes(path.resolve(message.params.filePath))) {
          // Native Codex only permits writes to its own user-config path.
          // Apply there, then publish to the shared config if it is unchanged.
          const baseline = syncConfig(current.home, launch.shared);
          message.params.filePath = path.join(current.home, 'config.toml');
          pendingConfig.set(JSON.stringify(message.id), baseline);
        }
      }
        if (!child.stdin.write(`${JSON.stringify(message)}\n`)) process.stdin.pause();
      } catch {
        const response = { id: message.id, error: { code: -32000, message: 'The shared configuration could not be prepared. Reload configuration and retry.' } };
        activity.fromServer(response); process.stdout.write(JSON.stringify(response) + '\n');
      }
    };
    const output = new Lines((message, originalLine) => {
      activity.fromServer(message);
      const key = JSON.stringify(message.id);
      if (message.id !== undefined && !message.method && pendingConfig.has(key)) {
        const baseline = pendingConfig.get(key); pendingConfig.delete(key);
        if (!message.error) {
          try {
            if (configDigest(launch.shared) !== baseline) throw new Error('conflict');
            const file = path.join(current.home, 'config.toml'); regular(file);
            atomicWrite(path.join(launch.shared, 'config.toml'), fs.readFileSync(file));
          } catch {
            delete message.result;
            message.error = { code: -32000, message: 'The canonical Codex configuration changed or could not be saved. Reload configuration and retry.' };
            try { syncConfig(current.home, launch.shared); } catch { activity.unsafe = true; }
            originalLine = JSON.stringify(message);
          }
        }
      }
      if (!process.stdout.write(originalLine + '\n')) child.stdout.pause();
      if (!pendingConfig.size && configQueue.length) forward(configQueue.shift());
    }, () => { activity.unsafe = true; });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => output.push(chunk));
    process.stdout.on('drain', () => child.stdout.resume());
    const input = new Lines(message => {
      if (stopping || ['account/login/start', 'account/login/cancel', 'account/logout'].includes(message.method)) {
        if (message.id !== undefined) process.stdout.write(`${JSON.stringify({ id: message.id, error: { code: -32000, message: stopping ? 'Switchboard is changing accounts. The VS Code window will reload.' : 'Use Codex Switchboard account commands, or disable integration before changing the Codex sign-in.' } })}\n`);
        return;
      }
      if (['thread/list', 'thread/search'].includes(message.method)) {
        message.params ||= {};
        // Shared local history is the explicitly requested behavior. Preserve
        // provider, archive, source, project, and all other client filters.
        message.params.currentAccountOnly = false;
      }
      activity.fromClient(message);
      if (isConfig(message) && pendingConfig.size) configQueue.push(message);
      else forward(message);
    }, () => { activity.unsafe = true; });
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => input.push(chunk));
    child.stdin.on('drain', () => process.stdin.resume());
    process.stdin.on('end', () => { if (!exited) child.stdin.end(); });
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { stopping = true; child.stdin.end(); });
    server = net.createServer(socket => {
      socket.setTimeout(3000, () => socket.destroy());
      let buffer = '', handled = false;
      socket.on('error', () => {});
      socket.on('data', async chunk => {
        if (handled) return;
        buffer += chunk.toString();
        if (buffer.length > 4096) return socket.destroy();
        if (!buffer.includes('\n')) return;
        handled = true;
        let request;
        try { request = JSON.parse(buffer.split('\n')[0]); } catch { return socket.destroy(); }
        if (!authorized(record.nonce, request.nonce)) return socket.destroy();
        const reply = value => socket.end(`${JSON.stringify(value)}\n`);
        if (request.action === 'status') return reply({ idle: activity.idle(), working: Boolean(activity.active.size || activity.serverRequests.size), stopping, exited });
        if (request.action !== 'stop') return reply({ error: 'Unknown control action.' });
        if (!activity.idle() || stopping) return reply({ busy: true });
        stopping = true;
        socket.setTimeout(12000, () => socket.destroy());
        child.stdin.end(); // EOF lets Codex flush state. Never kill an active tool.
        let timer;
        const result = await Promise.race([exitPromise.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 10000); })]);
        clearTimeout(timer);
        reply(result ? { stopped: true } : { error: 'Codex did not exit after EOF. No account switch was made; reload this window to recover.' });
      });
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(record.endpoint, resolve); });
    if (process.platform !== 'win32') fs.chmodSync(record.endpoint, 0o600);
    record.state = 'running'; writeJson(path.join(root, 'runtime.json'), record);
    const code = await exitPromise;
    // Allow an in-flight stop request to write its acknowledgement first.
    await new Promise(resolve => setImmediate(resolve));
    process.stdin.destroy();
    await new Promise(resolve => server.close(resolve));
    close();
    return code;
  } catch (error) {
    writeJson(path.join(root, 'startup-failure.json'), { runId: record.runId, reason: failureReason(error) });
    if (releaseClaim) { releaseClaim(); releaseClaim = undefined; }
    process.stdin.destroy();
    if (child && !exited) { child.stdin.end(); await exitPromise; }
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    close(); throw error;
  }
}

function cleanEnvironment() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

if (require.main === module) run(process.argv[2], process.argv.slice(3)).then(code => { process.exitCode = code; }).catch(error => {
  // Never echo errors containing paths, command output, JSON, or tokens here.
  process.stderr.write(`Codex Switchboard could not start: ${failureReason(error)} Run Codex Switchboard: Show Diagnostics.\n`);
  process.exitCode = 1;
});

module.exports = { Activity, Lines, run, cleanEnvironment };
