'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { inspectAuth, Vault } = require('../src/auth');
const { auth, storage } = require('./helpers');

test('vault puts token material only in SecretStorage, never profile metadata', async () => {
  const s = storage(), vault = new Vault(s.secrets, s.state);
  const profile = await vault.add('First', auth());
  assert.equal((await vault.get(profile.id)).text, auth());
  assert.equal(JSON.stringify([...s.metadata]).includes('dummy-refresh'), false);
  assert.equal(JSON.stringify([...s.metadata]).includes('dummy-access'), false);
  assert.deepEqual(Object.keys(profile).sort(), ['fingerprint', 'id', 'label']);
});
test('refresh keeps identity and updates the saved token', async () => {
  const s = storage(), vault = new Vault(s.secrets, s.state);
  const p = await vault.add('A', auth('A', 'old-dummy'));
  await vault.save(p.id, auth('A', 'new-dummy'));
  assert.equal((await vault.get(p.id)).text, auth('A', 'new-dummy'));
});

test('reconnect repairs an unreadable secret and rejects late writes from an old connection', async () => {
  const s = storage(), vault = new Vault(s.secrets, s.state);
  const profile = await vault.add('Main', auth('main'));
  await s.secrets.store(vault.key(profile.id), '{');
  await vault.reconnect(profile.id, auth('main', 'fresh'));
  const { connectionId } = await vault.get(profile.id);
  assert.ok(connectionId);
  await vault.save(profile.id, auth('main', 'stale'));
  assert.equal((await vault.get(profile.id)).text, auth('main', 'fresh'));
  await vault.save(profile.id, auth('main', 'refreshed'), undefined, connectionId);
  const saved = await vault.get(profile.id);
  assert.equal(saved.connectionId, connectionId);
  assert.equal(saved.text, auth('main', 'refreshed'));
  assert.deepEqual(vault.list(), [profile]);
});
test('per-account session artifacts remain encrypted and survive token refresh', async () => {
  const s = storage(), vault = new Vault(s.secrets, s.state);
  const p = await vault.add('A', auth(), { cap_sid: 'dummy-session-cookie', installation_id: 'dummy-installation' });
  await vault.save(p.id, auth('dummy-user', 'dummy-refreshed'));
  assert.deepEqual((await vault.get(p.id)).artifacts, { cap_sid: 'dummy-session-cookie', installation_id: 'dummy-installation' });
  assert.equal(JSON.stringify([...s.metadata]).includes('dummy-session-cookie'), false);
});
test('wrong account cannot overwrite an existing profile', async () => {
  const s = storage(), vault = new Vault(s.secrets, s.state);
  const p = await vault.add('A', auth('A'));
  await assert.rejects(vault.save(p.id, auth('B')), /changed accounts/);
  assert.equal((await vault.get(p.id)).text, auth('A'));
});
test('duplicate accounts and incomplete credentials fail closed', async () => {
  const s = storage(), vault = new Vault(s.secrets, s.state);
  await vault.add('A', auth());
  await assert.rejects(vault.add('Another', auth()), /already saved/);
  assert.throws(() => inspectAuth('{}'), /complete/);
  assert.throws(() => inspectAuth('{'), /valid JSON/);
  assert.throws(() => inspectAuth(JSON.stringify({ auth_mode: 'apikey' })), /Only ChatGPT/);
});
test('metadata failure rolls back the new secret; removing account deletes its secret', async () => {
  const s = storage(), broken = { get: () => [], async update() { throw new Error('storage unavailable'); } };
  await assert.rejects(new Vault(s.secrets, broken).add('A', auth()), /unavailable/);
  assert.equal(s.data.size, 0);
  const vault = new Vault(s.secrets, s.state), p = await vault.add('A', auth());
  await vault.remove(p.id); assert.equal(s.data.size, 0); assert.deepEqual(vault.list(), []);
});
test('failed secret deletion leaves the account visible so removal can be retried', async () => {
  const s = storage(), vault = new Vault(s.secrets, s.state), p = await vault.add('A', auth());
  s.secrets.delete = async () => { throw new Error('SecretStorage unavailable'); };
  await assert.rejects(vault.remove(p.id), /unavailable/);
  assert.equal(vault.list()[0].id, p.id);
});
