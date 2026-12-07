'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { temporary, auth, storage } = require('./helpers');
const { readJson, writeJson, atomicWrite, privateDirectory } = require('../src/files');
const { control } = require('../src/transport');
const { prepareHome } = require('../src/home');

function setup(t) {
  const root = temporary(t), shared = path.join(root, 'shared'), stateRoot = path.join(root, 'extension-state');
  fs.mkdirSync(shared); fs.mkdirSync(stateRoot);
  const s = storage(), calls = [], settingsWrites = [], values = new Map([['sharedHome', shared]]);
  const vscode = {
    StatusBarAlignment: { Right: 1 }, ConfigurationTarget: { Global: 1 },
    workspace: { isTrusted: true, getConfiguration() { return {
      inspect(key) { return { globalValue: values.get(key) }; },
      async update(key, value) { settingsWrites.push({ key, value, enabled: s.state.get('enabled') }); values.set(key, value); },
    }; } },
    window: { createStatusBarItem() { return { show() {}, dispose() {} }; }, showInformationMessage() {}, async showWarningMessage() { return 'Enable and reload'; } },
    commands: { async executeCommand(name) { calls.push(name); } },
  };
  const previous = Module._load;
  let Controller;
  try {
    Module._load = function(id, parent, main) { return id === 'vscode' ? vscode : previous.call(this, id, parent, main); };
    delete require.cache[require.resolve('../src/extension')];
    ({ Controller } = require('../src/extension'));
  } finally { Module._load = previous; }
  const context = { globalStorageUri: { fsPath: stateRoot }, globalState: s.state, secrets: s.secrets, subscriptions: [], extensionPath: path.resolve('.') };
  const c = new Controller(context); c.cli = async () => process.execPath;
  t.after(() => c.dispose());
  return { c, s, calls, shared, stateRoot, settingsWrites };
}
async function enabled(f) {
  await f.s.state.update('enabled', true);
  writeJson(path.join(f.stateRoot, 'launch.json'), { version: 2, implementationVersion: '0.2.0', cli: process.execPath, shared: f.shared });
}
async function activateNative(f) {
  await f.c.ensureBroker();
  const record = f.c.record();
  writeJson(path.join(f.stateRoot, 'runtime.json'), { ...record, pid: process.pid, ownerPid: process.pid, state: 'starting' });
  writeJson(path.join(f.stateRoot, 'backend.lock'), { pid: process.pid, token: 'synthetic-lease' });
  try {
    const broker = readJson(path.join(f.stateRoot, `broker-${process.pid}.json`));
    const reply = await control(broker, { type: 'activate', profileId: record.profileId }, 20000);
    assert.deepEqual(reply, { ready: true });
  } finally {
    fs.unlinkSync(path.join(f.stateRoot, 'backend.lock'));
    writeJson(path.join(f.stateRoot, 'runtime.json'), { ...record, state: 'exited', pid: 0 });
  }
}

test('A to B switch uses one home, persists latest tokens and restores the original sign-in', async t => {
  const f = setup(t), { c, s, calls, shared } = f;
  const first = await c.vault.add('A', auth('A')), second = await c.vault.add('B', auth('B'));
  await s.state.update('selected', first.id); await enabled(f);
  fs.writeFileSync(path.join(shared, 'auth.json'), auth('original'));
  fs.mkdirSync(path.join(shared, 'sessions')); fs.writeFileSync(path.join(shared, 'sessions/sentinel'), 'history');
  fs.mkdirSync(path.join(shared, '.sandbox')); fs.writeFileSync(path.join(shared, '.sandbox/setup_marker.json'), 'stable setup marker');
  await c.prepare(first.id); await activateNative(f);
  atomicWrite(path.join(shared, 'auth.json'), auth('A', 'dummy-latest-A'));
  c.choose = async () => second; await c.exclusive(() => c.switchAccount()); await activateNative(f);
  assert.equal((await c.vault.get(first.id)).text, auth('A', 'dummy-latest-A'));
  assert.equal(c.record().profileId, second.id); assert.equal(c.record().home, shared);
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('B'));
  assert.equal(fs.readFileSync(path.join(shared, 'sessions/sentinel'), 'utf8'), 'history');
  assert.equal(fs.readFileSync(path.join(shared, '.sandbox/setup_marker.json'), 'utf8'), 'stable setup marker');
  assert.deepEqual(calls, ['workbench.action.reloadWindow']);
  await c.recover(); await c.sharedAuth().restore();
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('original'));
});

test('enable commits state before settings change but does not switch a live cache itself', async t => {
  const f = setup(t), { c, s, settingsWrites, calls, shared } = f;
  const first = await c.vault.add('A', auth('A')); await s.state.update('selected', first.id);
  fs.writeFileSync(path.join(shared, 'auth.json'), auth('original'));
  await c.exclusive(() => c.enable());
  assert.equal(settingsWrites[0].enabled, true); assert.equal(settingsWrites[0].key, 'cliExecutable');
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('original'));
  assert.equal(fs.existsSync(path.join(c.root, 'operation.lock')), false);
  assert.deepEqual(calls, ['workbench.action.reloadWindow']);
  await c.recover();
});

test('activation accepts a backend already bound to this host', async t => {
  const f = setup(t), { c, s, stateRoot } = f;
  const first = await c.vault.add('A', auth()); await s.state.update('selected', first.id); await enabled(f);
  const record = await c.prepare(first.id);
  writeJson(path.join(stateRoot, 'runtime.json'), { ...record, state: 'running', ownerPid: process.pid, pid: process.ppid });
  await c.activate(); assert.equal(c.checkedRecord().ownerPid, process.pid);
  writeJson(path.join(stateRoot, 'runtime.json'), { ...record, state: 'exited', pid: 0 }); await c.recover();
});

test('recovery retains metadata while either launcher or lease is live', async t => {
  const f = setup(t), { c, stateRoot } = f;
  const first = await c.vault.add('A', auth()); const record = await c.prepare(first.id);
  writeJson(path.join(stateRoot, 'runtime.json'), { ...record, state: 'exited', pid: process.pid });
  writeJson(path.join(stateRoot, 'backend.lock'), { pid: process.pid, token: 'dummy-lock' });
  await assert.rejects(c.recover(), /still running/); assert.ok(c.record());
  writeJson(path.join(stateRoot, 'runtime.json'), { ...record, state: 'exited', pid: 0 });
  await assert.rejects(c.recover(), /lock still belongs/); assert.ok(c.record());
  fs.unlinkSync(path.join(stateRoot, 'backend.lock')); await c.recover();
});

test('SecretStorage failure retains the final active cache and runtime record', async t => {
  const f = setup(t), { c, shared } = f;
  const first = await c.vault.add('A', auth()); await c.context.globalState.update('selected', first.id);
  await enabled(f);
  await c.prepare(first.id); await activateNative(f);
  c.vault.save = async () => { throw new Error('SecretStorage unavailable'); };
  await assert.rejects(c.recover(), /unavailable/);
  assert.ok(c.record()); assert.equal(fs.existsSync(path.join(shared, 'auth.json')), true);
  c.vault.save = async () => {}; await c.recover();
});

test('serialized polling never overwrites a newer rotated token', async t => {
  const f = setup(t), { c, s, shared } = f;
  const first = await c.vault.add('A', auth()); await s.state.update('selected', first.id);
  await enabled(f);
  await c.prepare(first.id); await activateNative(f);
  const store = s.secrets.store;
  s.secrets.store = async (key, value) => { if (value.includes('dummy-slow')) await new Promise(r => setTimeout(r, 30)); await store(key, value); };
  atomicWrite(path.join(shared, 'auth.json'), auth('dummy-user', 'dummy-slow'));
  const old = c.persist(); await new Promise(r => setImmediate(r));
  atomicWrite(path.join(shared, 'auth.json'), auth('dummy-user', 'dummy-newest'));
  await Promise.all([old, c.persist()]);
  assert.equal((await c.vault.get(first.id)).text, auth('dummy-user', 'dummy-newest'));
  await c.recover();
});

test('another window cannot claim the runtime', async t => {
  const { c, stateRoot } = setup(t), first = await c.vault.add('A', auth());
  const record = await c.prepare(first.id);
  writeJson(path.join(stateRoot, `broker-${process.ppid}.json`), { ownerPid: process.ppid });
  writeJson(path.join(stateRoot, 'runtime.json'), { ...record, ownerPid: process.ppid });
  assert.throws(() => c.checkedRecord(), /Another VS Code window/);
  writeJson(path.join(stateRoot, 'runtime.json'), record); await c.recover();
});

test('cold start chooses saved Main even when Second is listed first', async t => {
  const f = setup(t), { c, s, shared } = f;
  await c.vault.add('Second', auth('second')); const main = await c.vault.add('Main', auth('main'));
  await s.state.update('selected', main.id); await enabled(f);
  await c.activate(); assert.equal(c.record().profileId, main.id); assert.equal(c.record().home, shared);
  assert.equal(fs.existsSync(path.join(shared, 'auth.json')), false);
  await activateNative(f); assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('main'));
  await c.recover();
});

test('startup replaces stale prepared selection without replacing the home', async t => {
  const f = setup(t), { c, s, shared } = f;
  const second = await c.vault.add('Second', auth('second')), main = await c.vault.add('Main', auth('main'));
  const old = await c.prepare(second.id); await s.state.update('selected', main.id); await enabled(f);
  await c.activate(); assert.equal(c.record().profileId, main.id); assert.equal(c.record().home, old.home); assert.equal(old.home, shared);
  await c.recover();
});

test('startup waits for an exiting host rather than rejecting its handoff', async t => {
  const f = setup(t), { c, s, stateRoot } = f;
  const main = await c.vault.add('Main', auth('main')); await s.state.update('selected', main.id); await enabled(f);
  const old = await c.prepare(main.id);
  writeJson(path.join(stateRoot, 'runtime.json'), { ...old, ownerPid: process.ppid, pid: process.ppid, state: 'running' });
  const timer = setTimeout(() => writeJson(path.join(stateRoot, 'runtime.json'), { ...old, ownerPid: 0, pid: 0, state: 'exited' }), 100);
  try { await c.activate(); assert.equal(c.record().profileId, main.id); assert.notEqual(c.record().runId, old.runId); }
  finally { clearTimeout(timer); }
  await c.recover();
});

test('disabled startup does not create or change a native auth cache', async t => {
  const { c, s, shared } = setup(t), main = await c.vault.add('Main', auth('main'));
  await s.state.update('selected', main.id); await s.state.update('enabled', false);
  await c.activate(); assert.equal(c.record(), undefined); assert.equal(fs.existsSync(path.join(shared, 'auth.json')), false);
});

test('startup can recreate metadata after an exited lease', async t => {
  const f = setup(t), { c, s, stateRoot } = f;
  const main = await c.vault.add('Main', auth('main')); await s.state.update('selected', main.id); await enabled(f);
  const child = require('node:child_process').spawnSync(process.execPath, ['-e', ''], { windowsHide: true }); assert.equal(child.status, 0);
  writeJson(path.join(stateRoot, 'backend.lock'), { pid: child.pid, token: 'exited-test-process' });
  await c.activate(); assert.equal(c.record().profileId, main.id); assert.equal(fs.existsSync(path.join(stateRoot, 'backend.lock')), false);
  await c.recover();
});

test('an old generated integration is not silently migrated while enabled', async t => {
  const f = setup(t), { c, s, stateRoot, shared } = f;
  const first = await c.vault.add('Main', auth('main')); await s.state.update('selected', first.id); await s.state.update('enabled', true);
  const home = privateDirectory(path.join(shared, '.switchboard-runtime', 'legacy'));
  prepareHome(home, shared); atomicWrite(path.join(home, 'auth.json'), auth('main'));
  writeJson(path.join(stateRoot, 'launch.json'), { version: 1, cli: process.execPath, shared });
  writeJson(path.join(stateRoot, 'runtime.json'), { version: 1, profileId: first.id, ownerPid: process.pid, state: 'exited', pid: 0, home });
  await c.activate(); assert.equal(c.upgradeRequired, true);
  await assert.rejects(c.switchAccount(), /Disable Integration/);
  assert.equal(fs.existsSync(path.join(shared, 'auth.json')), false);
  assert.equal(fs.existsSync(path.join(home, 'auth.json')), true);
  await c.recover(); assert.equal(fs.existsSync(home), false);
});

test('Switchboard activates before the official late-startup extension', () => {
  const manifest = require('../package.json');
  assert.deepEqual(manifest.activationEvents, ['*']);
});

test('a disabled integration cannot authorize a stale prepared launcher', async t => {
  const f = setup(t), { c, s, stateRoot, shared } = f;
  const main = await c.vault.add('Main', auth('main')); await s.state.update('selected', main.id);
  const record = await c.prepare(main.id); await c.ensureBroker();
  writeJson(path.join(stateRoot, 'runtime.json'), { ...record, state: 'starting', pid: process.pid });
  writeJson(path.join(stateRoot, 'backend.lock'), { pid: process.pid });
  const broker = readJson(path.join(stateRoot, `broker-${process.pid}.json`));
  assert.ok((await control(broker, { type: 'activate', profileId: main.id })).error);
  assert.equal(fs.existsSync(path.join(shared, 'auth.json')), false);
  fs.unlinkSync(path.join(stateRoot, 'backend.lock'));
  writeJson(path.join(stateRoot, 'runtime.json'), { ...record, state: 'exited', pid: 0 });
  await c.recover();
});

test('a deactivated host may remain alive after releasing its broker lease', async t => {
  const f = setup(t), { c, s, stateRoot } = f;
  const main = await c.vault.add('Main', auth('main')); await s.state.update('selected', main.id); await enabled(f);
  const old = await c.prepare(main.id);
  writeJson(path.join(stateRoot, 'runtime.json'), { ...old, ownerPid: process.ppid, pid: 0, state: 'exited' });
  // Parent is still alive, but its broker has been disposed after persistence.
  await c.activate();
  assert.equal(c.record().ownerPid, process.pid);
  assert.equal(c.record().profileId, main.id);
  assert.notEqual(c.record().runId, old.runId);
  await c.recover();
});
