'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { temporary, auth, storage } = require('./helpers');
const { Vault } = require('../src/auth');
const { ConcurrentAuth } = require('../src/concurrent-auth');

async function fixture(t) {
  const shared = path.join(temporary(t), 'shared'); fs.mkdirSync(shared);
  const s = storage(), vault = new Vault(s.secrets, s.state);
  const main = await vault.add('Main', auth('main', 'saved-old'));
  const second = await vault.add('Second', auth('second'));
  return { shared, vault, main, second, manager: new ConcurrentAuth(shared, vault) };
}

test('the matching standalone native cache is reused without a credential write', async t => {
  const f = await fixture(t), file = path.join(f.shared, 'auth.json');
  fs.writeFileSync(file, auth('main', 'native-latest'));
  const before = fs.statSync(file);
  const home = await f.manager.choose(f.main.id);
  await f.manager.activate(f.main.id, home); await f.manager.persist(f.main.id, home);
  assert.equal(home, f.shared);
  assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
  assert.equal((await f.vault.get(f.main.id)).text, auth('main', 'native-latest'));
});

test('private account switches and refreshes never alter the standalone account', async t => {
  const f = await fixture(t), file = path.join(f.shared, 'auth.json');
  fs.writeFileSync(file, auth('standalone'));
  fs.mkdirSync(path.join(f.shared, '.sandbox')); fs.writeFileSync(path.join(f.shared, '.sandbox/sentinel'), 'machine setup');
  fs.writeFileSync(path.join(f.shared, 'config.toml'), 'model="example"\n');
  const firstHome = await f.manager.choose(f.main.id);
  await f.manager.activate(f.main.id, firstHome);
  fs.writeFileSync(path.join(firstHome, 'auth.json'), auth('main', 'native-refreshed'));
  await f.manager.persist(f.main.id, firstHome);
  await f.manager.activate(f.second.id, await f.manager.choose(f.second.id));
  await f.manager.activate(f.main.id, await f.manager.choose(f.main.id));
  assert.equal(await f.manager.choose(f.main.id), firstHome);
  assert.equal(fs.readFileSync(path.join(firstHome, 'auth.json'), 'utf8'), auth('main', 'native-refreshed'));
  assert.equal(fs.readFileSync(file, 'utf8'), auth('standalone'));
  assert.equal(fs.readFileSync(path.join(firstHome, '.sandbox/sentinel'), 'utf8'), 'machine setup');
  assert.equal(fs.realpathSync(path.join(firstHome, 'sessions')), fs.realpathSync(path.join(f.shared, 'sessions')));
  fs.writeFileSync(path.join(f.shared, 'config.toml'), 'model="updated"\n');
  await f.manager.activate(f.main.id, firstHome);
  assert.equal(fs.readFileSync(path.join(firstHome, 'config.toml'), 'utf8'), 'model="updated"\n');
});

test('a standalone sign-in changed during launch is never overwritten', async t => {
  const f = await fixture(t), file = path.join(f.shared, 'auth.json');
  fs.writeFileSync(file, auth('main'));
  const home = await f.manager.choose(f.main.id);
  fs.writeFileSync(file, auth('standalone-changed'));
  await assert.rejects(f.manager.activate(f.main.id, home), /changed accounts/);
  assert.equal(fs.readFileSync(file, 'utf8'), auth('standalone-changed'));
});

test('unexpected private identity and replaced shared junctions fail closed', async t => {
  const f = await fixture(t), home = await f.manager.choose(f.main.id);
  await f.manager.activate(f.main.id, home);
  fs.writeFileSync(path.join(home, 'auth.json'), auth('unexpected'));
  await assert.rejects(f.manager.activate(f.main.id, home), /changed accounts/);
  fs.writeFileSync(path.join(home, 'auth.json'), auth('main'));
  const linked = path.join(home, 'sessions');
  if (process.platform === 'win32') fs.rmdirSync(linked); else fs.unlinkSync(linked);
  fs.mkdirSync(linked);
  await assert.rejects(f.manager.activate(f.main.id, home), /unexpected location/);
});

test('account homes reject a different profile and paths outside owned storage', async t => {
  const f = await fixture(t);
  assert.throws(() => f.manager.validate(f.main.id, f.manager.privateHome(f.second.id)), /ownership/);
  assert.throws(() => f.manager.privateHome('../outside'), /identity/);
});

test('private cache cleanup requires successful encrypted persistence and retains its home', async t => {
  const f = await fixture(t), home = await f.manager.choose(f.second.id);
  await f.manager.activate(f.second.id, home);
  fs.writeFileSync(path.join(home, 'auth.json'), auth('second', 'newest'));
  await f.manager.persist(f.second.id, home);
  const save = f.vault.save.bind(f.vault);
  f.vault.save = async () => { throw new Error('storage unavailable'); };
  await assert.rejects(f.manager.release(f.second.id, home), /unavailable/);
  assert.ok(fs.existsSync(path.join(home, 'auth.json')));
  f.vault.save = save;
  await f.manager.release(f.second.id, home);
  assert.equal(fs.existsSync(path.join(home, 'auth.json')), false);
  assert.ok(fs.existsSync(home));
  assert.equal((await f.vault.get(f.second.id)).text, auth('second', 'newest'));
  await f.manager.activate(f.second.id, home);
  assert.equal(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'), auth('second', 'newest'));
});
