'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { temporary, auth, storage } = require('./helpers');
const { Vault } = require('../src/auth');
const { SharedAuth, BACKUP_KEY } = require('../src/shared-auth');

function fixture(t) {
  const root = temporary(t), shared = path.join(root, 'shared'), state = path.join(root, 'state'); fs.mkdirSync(shared); fs.mkdirSync(state);
  const saved = storage(), vault = new Vault(saved.secrets, saved.state), manager = new SharedAuth(state, shared, vault, saved.secrets);
  return { shared, saved, vault, manager, state };
}
test('original-cache backup is encrypted and must succeed before native cache changes', async t => {
  const { shared, saved, vault, manager } = fixture(t);
  fs.writeFileSync(path.join(shared, 'auth.json'), auth('original'));
  const p = await vault.add('Main', auth('main'));
  const store = saved.secrets.store;
  saved.secrets.store = async (key, value) => { if (key === BACKUP_KEY) throw new Error('unavailable'); await store(key, value); };
  await assert.rejects(manager.activate(p.id), /unavailable/);
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('original'));
});

test('an interrupted original-cache restore can be retried after its first write', async t => {
  const { shared, state, vault, manager, saved } = fixture(t);
  fs.writeFileSync(path.join(shared, 'auth.json'), auth('original'));
  const p = await vault.add('Main', auth('main'));
  await manager.activate(p.id);
  // A directory where the second credential artifact belongs forces a real
  // filesystem error after auth.json has already been restored.
  const persist = manager.persistCurrent.bind(manager);
  manager.persistCurrent = async id => { await persist(id); fs.mkdirSync(path.join(shared, 'cap_sid')); };
  await assert.rejects(manager.restore());
  manager.persistCurrent = persist;
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('original'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, 'active-auth.json'))).stage, 'restoring');
  assert.ok(await saved.secrets.get(BACKUP_KEY));
  fs.rmdirSync(path.join(shared, 'cap_sid'));
  await manager.restore();
  assert.equal(await saved.secrets.get(BACKUP_KEY), undefined);
});
test('selecting the same account cannot restore an old refresh-token snapshot', async t => {
  const { shared, vault, manager } = fixture(t), p = await vault.add('Main', auth('main', 'dummy-old'));
  await manager.activate(p.id);
  fs.writeFileSync(path.join(shared, 'auth.json'), auth('main', 'dummy-latest'));
  await manager.activate(p.id);
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('main', 'dummy-latest'));
});
test('an external account change is detected before another cache is overwritten', async t => {
  const { shared, vault, manager } = fixture(t), a = await vault.add('Main', auth('main')), b = await vault.add('Second', auth('second'));
  await manager.activate(a.id); fs.writeFileSync(path.join(shared, 'auth.json'), auth('unexpected'));
  await assert.rejects(manager.activate(b.id), /changed accounts/);
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('unexpected'));
});
test('restore removes a managed file only when there was no original cache', async t => {
  const { shared, vault, manager, saved } = fixture(t), p = await vault.add('Main', auth('main'));
  fs.writeFileSync(path.join(shared, 'installation_id'), 'stable-device-identifier');
  await manager.activate(p.id); await manager.restore();
  assert.equal(fs.existsSync(path.join(shared, 'auth.json')), false);
  assert.equal(fs.readFileSync(path.join(shared, 'installation_id'), 'utf8'), 'stable-device-identifier');
  assert.equal(await saved.secrets.get(BACKUP_KEY), undefined);
});
test('sandbox/config/history paths survive repeated account activation and original restore', async t => {
  const { shared, vault, manager } = fixture(t);
  fs.mkdirSync(path.join(shared, '.sandbox-secrets')); fs.writeFileSync(path.join(shared, '.sandbox-secrets/sentinel'), 'synthetic-machine-state');
  fs.mkdirSync(path.join(shared, 'sessions')); fs.writeFileSync(path.join(shared, 'sessions/history'), 'history');
  fs.writeFileSync(path.join(shared, 'config.toml'), '[windows]\nsandbox="elevated"\n');
  const a = await vault.add('Main', auth('main')), b = await vault.add('Second', auth('second'));
  await manager.activate(a.id); await manager.activate(b.id); await manager.activate(a.id); await manager.restore();
  assert.equal(fs.readFileSync(path.join(shared, '.sandbox-secrets/sentinel'), 'utf8'), 'synthetic-machine-state');
  assert.equal(fs.readFileSync(path.join(shared, 'sessions/history'), 'utf8'), 'history');
  assert.equal(fs.readFileSync(path.join(shared, 'config.toml'), 'utf8'), '[windows]\nsandbox="elevated"\n');
});
test('an unreadable or wrong-home original backup prevents native-cache replacement', async t => {
  const { shared, vault, manager, saved } = fixture(t);
  const p = await vault.add('Main', auth('main'));
  fs.writeFileSync(path.join(shared, 'auth.json'), auth('original'));
  await saved.secrets.store(BACKUP_KEY, 'invalid backup');
  await assert.rejects(manager.activate(p.id), /unreadable/);
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('original'));
  await saved.secrets.store(BACKUP_KEY, JSON.stringify({ version: 1, shared: path.join(shared, 'another-home'), authText: auth('original'), capSid: null }));
  await assert.rejects(manager.activate(p.id), /home/);
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('original'));
});
