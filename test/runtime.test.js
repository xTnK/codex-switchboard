'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { temporary, auth } = require('./helpers');
const { inside, atomicWrite, privateDirectory, acquireLock, removeOwnedDirectory, alive } = require('../src/files');
const { prepareHome, codexArgs } = require('../src/home');
const { Activity, Lines, cleanEnvironment } = require('../src/bridge');
const { launcherText } = require('../src/launcher');
const { authorized, endpoint } = require('../src/transport');

test('protected runtime shares conversation directories while keeping auth separate', t => {
  const root = temporary(t), shared = path.join(root, 'shared'); fs.mkdirSync(shared);
  const runtimeRoot = privateDirectory(path.join(shared, '.switchboard-runtime'));
  const home = privateDirectory(path.join(runtimeRoot, 'account'));
  fs.writeFileSync(path.join(shared, 'auth.json'), auth('original'));
  fs.writeFileSync(path.join(shared, 'config.toml'), 'model="example"\n');
  prepareHome(home, shared); atomicWrite(path.join(home, 'auth.json'), auth('active'));
  fs.writeFileSync(path.join(home, 'sessions', 'dummy.txt'), 'conversation');
  assert.equal(fs.readFileSync(path.join(shared, 'sessions', 'dummy.txt'), 'utf8'), 'conversation');
  assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), auth('original'));
  assert.equal(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'), auth('active'));
  removeOwnedDirectory(runtimeRoot, home);
  assert.equal(fs.readFileSync(path.join(shared, 'sessions', 'dummy.txt'), 'utf8'), 'conversation');
  assert.equal(fs.existsSync(home), false);
});
test('runtime cleanup cannot escape ownership root', t => {
  const root = temporary(t), sibling = temporary(t);
  assert.equal(inside(root, root), false); assert.equal(inside(root, sibling), false);
  assert.throws(() => removeOwnedDirectory(root, sibling), /outside/);
});
test('exclusive locks reject competing writers and preserve ownership', t => {
  const root = temporary(t), lock = path.join(root, 'lock');
  const release = acquireLock(lock); assert.throws(() => acquireLock(lock), /Another/);
  release(); const next = acquireLock(lock); next();
  assert.equal(alive(process.pid), true); assert.equal(alive(-1), false);
});
test('active turns, pending requests and approval requests all block switching', () => {
  const a = new Activity(); assert.equal(a.idle(), true);
  a.fromClient({ id: 1, method: 'turn/start' }); assert.equal(a.idle(), false);
  a.fromServer({ method: 'turn/started', params: { threadId: 'one' } });
  a.fromServer({ id: 1, result: {} }); assert.equal(a.idle(), false);
  a.fromServer({ id: 'approval', method: 'item/commandExecution/requestApproval' });
  a.fromServer({ method: 'turn/completed', params: { threadId: 'one' } }); assert.equal(a.idle(), false);
  a.fromClient({ id: 'approval', result: {} }); assert.equal(a.idle(), true);
});

test('Windows sandbox setup blocks switching and view recovery until completion', () => {
  const activity = new Activity();
  activity.fromClient({ id: 1, method: 'windowsSandbox/setupStart' });
  activity.fromServer({ id: 1, result: {} });
  assert.equal(activity.idle(), false);
  activity.fromServer({ method: 'windowsSandbox/setupCompleted', params: { success: true } });
  assert.equal(activity.idle(), true);
  activity.fromClient({ id: 2, method: 'windowsSandbox/setupStart' });
  activity.fromServer({ id: 2, error: { code: -1 } });
  assert.equal(activity.idle(), true);
});
test('protocol errors and oversized inspection frames fail closed', () => {
  const a = new Activity(), lines = new Lines(m => a.fromServer(m), () => { a.unsafe = true; }, 20);
  lines.push('{bad}\n'); assert.equal(a.idle(), false);
  const b = new Activity(), large = new Lines(() => {}, () => { b.unsafe = true; }, 20);
  large.push('x'.repeat(21)); assert.equal(b.idle(), false);
});
test('IPC capability validation rejects wrong or malformed capabilities', () => {
  assert.equal(authorized('a'.repeat(64), 'a'.repeat(64)), true);
  assert.equal(authorized('a'.repeat(64), 'b'.repeat(64)), false);
  assert.equal(authorized('a'.repeat(64), undefined), false);
  assert.equal(authorized('a'.repeat(64), 'é'.repeat(64)), false);
});
test('Unix control sockets remain below macOS path limits for long storage homes', () => {
  const socket = endpoint('/Users/example/' + 'long-storage-path/'.repeat(30), 'a'.repeat(64), 'darwin');
  assert.ok(Buffer.byteLength(socket) < 100);
  assert.ok(socket.startsWith('/tmp/codex-switchboard-'));
});
test('Windows launcher uses a native process with no command shell', () => {
  const root = path.resolve('safe-root'), script = path.resolve('bridge.js');
  const windows = launcherText(process.execPath, script, root, 'win32');
  assert.ok(windows.includes('start.UseShellExecute = false')); assert.equal(windows.includes('%*'), false);
  assert.ok(launcherText(process.execPath, script, `${root}&safe`, 'win32').includes('&safe'));
  const unix = launcherText(process.execPath, script, root, 'linux'); assert.ok(unix.includes('"$@"'));
});
test('Codex auth overrides do not change user sandbox or provider settings', () => {
  const args = codexArgs(['app-server'], '/runtime', '/shared');
  assert.equal(args.some(arg => /sandbox|approval|provider/.test(arg)), false);
  assert.throws(() => codexArgs(['app-server', '--startup-sign-out'], '/runtime', '/shared'), /sign-out/);
  assert.equal(cleanEnvironment().ELECTRON_RUN_AS_NODE, undefined);
});
