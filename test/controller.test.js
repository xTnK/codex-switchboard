'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { temporary, auth, storage } = require('./helpers');
const { readJson, atomicWrite } = require('../src/files');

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
  return { c, s, calls, shared, stateRoot, settingsWrites };
}

test('A to B switch saves latest A token, prepares B, preserves shared history and reloads', async t => {
  const { c, s, calls, shared } = setup(t);
  const first = await c.vault.add('A', auth('A')), second = await c.vault.add('B', auth('B'));
  await s.state.update('enabled', true); await s.state.update('selected', first.id);
  fs.writeFileSync(path.join(shared, 'auth.json'), auth('original'));
  const old = await c.prepare(first.id);
  fs.writeFileSync(path.join(old.home, 'sessions', 'sentinel'), 'retained');
  atomicWrite(path.join(old.home, 'auth.json'), auth('A', 'dummy-latest-A'));
  c.choose = async () => second;
  await c.exclusive(() => c.switchAccount());
  assert.equal((await c.vault.get(first.id)).text, auth('A', 'dummy-latest-A'));
  assert.equal(c.record().profileId, second.id);
  assert.equal(fs.readFileSync(path.join(c.record().home, 'auth.json'), 'utf8'), auth('B'));
  assert.equal(fs.readFileSync(path.join(shared, 'sessions', 'sentinel'), 'utf8'), 'retained');
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('original'));
  assert.equal(fs.existsSync(old.home), false);
  assert.deepEqual(calls, ['workbench.action.reloadWindow']);
  assert.equal(fs.existsSync(path.join(c.root, 'operation.lock')), false);
  await c.recover();
});

test('enable commits integration state before the native executable setting changes', async t => {
  const { c, s, settingsWrites, calls } = setup(t);
  const first = await c.vault.add('A', auth());
  await s.state.update('selected', first.id);
  await c.exclusive(() => c.enable());
  assert.equal(settingsWrites.length, 1);
  assert.equal(settingsWrites[0].key, 'cliExecutable');
  assert.equal(settingsWrites[0].enabled, true);
  assert.equal(fs.existsSync(path.join(c.root, 'operation.lock')), false);
  assert.deepEqual(calls, ['workbench.action.reloadWindow']);
  await c.recover();
});

test('activation accepts a new backend already bound to this extension host', async t => {
  const { c, s, stateRoot } = setup(t);
  const first = await c.vault.add('A', auth()); await s.state.update('selected', first.id);
  const record = await c.prepare(first.id);
  atomicWrite(path.join(stateRoot, 'runtime.json'), JSON.stringify({ ...record, state: 'running', ownerPid: process.pid, pid: process.ppid }));
  try { await c.activate(); assert.equal(c.checkedRecord().ownerPid, process.pid); }
  finally { await c.dispose(); }
  atomicWrite(path.join(stateRoot, 'runtime.json'), JSON.stringify({ ...record, state: 'exited', pid: 0 }));
  await c.recover();
});

test('recovery does not delete metadata or credentials while a launcher lock is live', async t => {
  const { c, stateRoot } = setup(t), first = await c.vault.add('A', auth());
  const record = await c.prepare(first.id);
  atomicWrite(path.join(stateRoot, 'runtime.json'), JSON.stringify({ ...record, state: 'exited', pid: process.pid }));
  atomicWrite(path.join(stateRoot, 'backend.lock'), JSON.stringify({ pid: process.pid, token: 'dummy-lock' }));
  await assert.rejects(c.recover(), /still running/);
  assert.equal(fs.existsSync(path.join(record.home, 'auth.json')), true);
  assert.equal(fs.existsSync(path.join(stateRoot, 'runtime.json')), true);
  atomicWrite(path.join(stateRoot, 'runtime.json'), JSON.stringify({ ...record, state: 'exited', pid: 0 }));
  await assert.rejects(c.recover(), /lock still belongs/);
  assert.equal(fs.existsSync(path.join(record.home, 'auth.json')), true);
  assert.equal(fs.existsSync(path.join(stateRoot, 'runtime.json')), true);
  fs.unlinkSync(path.join(stateRoot, 'backend.lock')); await c.recover();
});
test('SecretStorage failure prevents runtime cleanup, preserving the freshest token', async t => {
  const { c } = setup(t), first = await c.vault.add('A', auth());
  const record = await c.prepare(first.id);
  c.vault.save = async () => { throw new Error('SecretStorage unavailable'); };
  await assert.rejects(c.recover(), /unavailable/);
  assert.equal(fs.existsSync(path.join(record.home, 'auth.json')), true);
});
test('concurrent polling saves cannot overwrite a refreshed token out of order', async t => {
  const { c, s } = setup(t), first = await c.vault.add('A', auth());
  const record = await c.prepare(first.id);
  const store = s.secrets.store;
  s.secrets.store = async (key, value) => {
    if (value.includes('dummy-slow')) await new Promise(resolve => setTimeout(resolve, 30));
    await store(key, value);
  };
  atomicWrite(path.join(record.home, 'auth.json'), auth('dummy-user', 'dummy-slow'));
  const firstSave = c.persist(); await new Promise(resolve => setImmediate(resolve));
  atomicWrite(path.join(record.home, 'auth.json'), auth('dummy-user', 'dummy-newest'));
  const secondSave = c.persist(); await Promise.all([firstSave, secondSave]);
  assert.equal((await c.vault.get(first.id)).text, auth('dummy-user', 'dummy-newest'));
  await c.recover();
});
test('another live window cannot read or control a runtime it does not own', async t => {
  const { c, stateRoot } = setup(t), first = await c.vault.add('A', auth());
  const record = await c.prepare(first.id);
  // The parent Node test runner is alive and stands in for another extension host.
  record.ownerPid = process.ppid;
  atomicWrite(path.join(stateRoot, 'runtime.json'), JSON.stringify(record));
  assert.throws(() => c.checkedRecord(), /Another VS Code window/);
  record.ownerPid = process.pid; atomicWrite(path.join(stateRoot, 'runtime.json'), JSON.stringify(record));
  await c.recover();
  assert.equal(fs.existsSync(path.join(stateRoot, 'runtime.json')), false);
});

test('cold start prepares the last-selected account when runtime metadata is absent', async t => {
  const { c, s } = setup(t);
  await c.vault.add('Second', auth('second'));
  const main = await c.vault.add('Main', auth('main'));
  await s.state.update('selected', main.id); await s.state.update('enabled', true);
  try {
    await c.activate();
    assert.equal(c.record()?.profileId, main.id);
    assert.equal(fs.readFileSync(path.join(c.record().home, 'auth.json'), 'utf8'), auth('main'));
    assert.equal(s.state.get('selected'), main.id);
  } finally { await c.dispose(); if (c.record()) await c.recover(); }
});

test('startup replaces a stale prepared account with the saved last-selected account', async t => {
  const { c, s } = setup(t);
  const second = await c.vault.add('Second', auth('second'));
  const main = await c.vault.add('Main', auth('main'));
  const stale = await c.prepare(second.id);
  await s.state.update('selected', main.id); await s.state.update('enabled', true);
  try {
    await c.activate();
    assert.equal(c.record()?.profileId, main.id);
    assert.equal(fs.existsSync(stale.home), false);
  } finally { await c.dispose(); if (c.record()) await c.recover(); }
});

test('startup waits for a shutting-down host before recovering the selected account', async t => {
  const { c, s, stateRoot } = setup(t);
  const main = await c.vault.add('Main', auth('main'));
  await s.state.update('selected', main.id); await s.state.update('enabled', true);
  const old = await c.prepare(main.id);
  atomicWrite(path.join(stateRoot, 'runtime.json'), JSON.stringify({ ...old, ownerPid: process.ppid, pid: process.ppid, state: 'running' }));
  const handoff = setTimeout(() => atomicWrite(path.join(stateRoot, 'runtime.json'), JSON.stringify({ ...old, ownerPid: 0, pid: 0, state: 'exited' })), 100);
  try {
    await c.activate();
    assert.equal(c.record().profileId, main.id);
    assert.equal(c.record().state, 'prepared');
    assert.notEqual(c.record().runId, old.runId);
  } finally {
    clearTimeout(handoff);
    await c.dispose();
    const record = c.record();
    if (record) {
      atomicWrite(path.join(stateRoot, 'runtime.json'), JSON.stringify({ ...record, ownerPid: process.pid, pid: 0, state: 'exited' }));
      await c.recover();
    }
  }
});

test('disabled startup never materializes an account credential cache', async t => {
  const { c, s } = setup(t);
  const main = await c.vault.add('Main', auth('main'));
  await s.state.update('selected', main.id); await s.state.update('enabled', false);
  try { await c.activate(); assert.equal(c.record(), undefined); }
  finally { await c.dispose(); }
});

test('missing runtime recovery removes only a backend lease whose process has exited', async t => {
  const { c, s, stateRoot } = setup(t);
  const main = await c.vault.add('Main', auth('main'));
  await s.state.update('selected', main.id); await s.state.update('enabled', true);
  const exited = require('node:child_process').spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  assert.equal(exited.status, 0);
  atomicWrite(path.join(stateRoot, 'backend.lock'), JSON.stringify({ pid: exited.pid, token: 'exited-test-process' }));
  try {
    await c.activate();
    assert.equal(c.record().profileId, main.id);
    assert.equal(fs.existsSync(path.join(stateRoot, 'backend.lock')), false);
  } finally { await c.dispose(); if (c.record()) await c.recover(); }
});
