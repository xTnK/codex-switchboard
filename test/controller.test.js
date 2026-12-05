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
  const s = storage(), calls = [];
  const vscode = {
    StatusBarAlignment: { Right: 1 }, ConfigurationTarget: { Global: 1 },
    workspace: { isTrusted: true, getConfiguration() { return { inspect(key) { return { globalValue: key === 'sharedHome' ? shared : undefined }; } }; } },
    window: { createStatusBarItem() { return { show() {}, dispose() {} }; }, showInformationMessage() {} },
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
  return { c, s, calls, shared, stateRoot };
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
