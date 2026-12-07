'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { temporary, rollout, writeRollout } = require('./helpers');
const { historyProtection, protectionFromEvents, blocked } = require('../src/history-protection');
const { planImport, applyImport, planSignature } = require('../src/history');
const ID = '01900000-0000-7000-8000-000000000001';
const OTHER = '01900000-0000-7000-8000-000000000002';

function homes(t) {
  const root = fs.realpathSync(temporary(t)), source = path.join(root, 'source'), destination = path.join(root, 'destination');
  fs.mkdirSync(source); fs.mkdirSync(destination);
  return { source, destination };
}

test('Defender paths are scoped, case-insensitive on Windows, and retain thread identity after removal', () => {
  const home = 'C:\\Users\\example\\.codex', file = home + '\\sessions\\rollout-' + ID + '.jsonl';
  const protection = protectionFromEvents([
    { eventId: 1116, path: file.toUpperCase() },
    { eventId: 1117, path: file },
    { eventId: 1116, path: home + '-other\\rollout-' + OTHER + '.jsonl' },
    { eventId: 9999, path: home + '\\rollout-' + OTHER + '.jsonl' },
  ], [home], 'win32');
  assert.equal(protection.blockedPaths.size, 1);
  assert.equal(blocked(file, protection), true);
  assert.equal(blocked('D:\\backup\\rollout-' + ID + '.jsonl', protection), true);
  assert.equal(blocked('D:\\backup\\copy.jsonl', protection, ID), true);
  assert.equal(blocked('D:\\backup\\rollout-' + OTHER + '.jsonl', protection), false);
});

test('event queries are static commands with home paths passed as data, never shell code', async () => {
  const home = 'C:\\example\\quoted"; untrusted';
  let calls = 0;
  const protection = await historyProtection([home], { platform: 'win32', execute: async (file, args, options) => {
    calls++;
    assert.equal(file, 'powershell.exe');
    assert.equal(args.includes('-EncodedCommand'), false);
    assert.equal(args.includes('-ExecutionPolicy'), false);
    assert.equal(args.at(-1).includes(home), false);
    assert.deepEqual(JSON.parse(options.env.CODEX_SWITCHBOARD_HISTORY_HOMES), [home]);
    assert.equal(options.windowsHide, true);
    return { stdout: '{"events":[],"truncated":false}' };
  } });
  assert.equal(calls, 1); assert.equal(protection.status, 'available');
});

test('unavailable or incomplete security history is not reported as a clean check', async () => {
  for (const execute of [async () => { throw new Error('synthetic private native error'); }, async () => ({ stdout: '{"events":[],"truncated":true}' }), async () => ({ stdout: 'invalid' })]) {
    assert.equal((await historyProtection(['C:\\example'], { platform: 'win32', execute })).status, 'unavailable');
  }
  assert.equal((await historyProtection(['/example'], { platform: 'linux', execute: () => assert.fail('must not run PowerShell') })).status, 'not-applicable');
});

test('flagged files are skipped before content reads while healthy history remains importable', t => {
  const { source, destination } = homes(t);
  const flagged = writeRollout(source, 'rollout-' + ID, 'Synthetic blocked fixture; deliberately not transcript JSON.');
  writeRollout(source, 'healthy', rollout(OTHER, ['healthy']));
  const protection = protectionFromEvents([{ eventId: 1116, path: flagged }], [source, destination]);
  const read = fs.readFileSync;
  fs.readFileSync = function(file, ...args) { if (path.resolve(file) === flagged) assert.fail('flagged content must not be read'); return read.call(this, file, ...args); };
  try {
    const plan = planImport(source, destination, protection);
    assert.deepEqual(plan.securitySkipped, [flagged]); assert.equal(plan.invalid.length, 0); assert.equal(plan.counts.create, 1);
    const imported = applyImport(plan);
    assert.equal(imported.journal.files.length, 1); assert.equal(imported.journal.files[0].id, OTHER);
  } finally { fs.readFileSync = read; }
});

test('a flagged thread cannot be restored from another home under a different filename', t => {
  const { source, destination } = homes(t);
  const incoming = writeRollout(source, 'renamed-copy', rollout(ID));
  const removed = path.join(destination, 'sessions', 'rollout-' + ID + '.jsonl');
  const protection = protectionFromEvents([{ eventId: 1117, path: removed }], [destination]);
  const plan = planImport(source, destination, protection);
  assert.deepEqual(plan.securitySkipped, [incoming]); assert.equal(plan.items.length, 0);
});

test('a security detection arriving after preview blocks changes and cached-copy restoration', t => {
  const { source, destination } = homes(t);
  const incoming = writeRollout(source, 'rollout-' + ID, rollout(ID));
  const clean = protectionFromEvents([], [source, destination]);
  const plan = planImport(source, destination, clean);
  const detected = protectionFromEvents([{ eventId: 1116, path: incoming }], [source, destination]);
  assert.notEqual(planSignature(plan), planSignature(planImport(source, destination, detected)));
  fs.unlinkSync(incoming); // Simulate quarantine after the preview cached bytes.
  assert.throws(() => applyImport(plan, detected), /Windows Security reported/);
  assert.equal(fs.existsSync(path.join(destination, '.switchboard-imports')), false);
});

test('imports fail before transcript reads when security metadata is unavailable', t => {
  const { source, destination } = homes(t);
  writeRollout(source, 'healthy', rollout(ID));
  const protection = { ...protectionFromEvents([], [source, destination]), status: 'unavailable' };
  assert.throws(() => planImport(source, destination, protection), /stopped before reading transcripts/);
  const plan = planImport(source, destination);
  assert.throws(() => applyImport(plan, protection), /Nothing was imported/);
  assert.equal(fs.existsSync(path.join(destination, '.switchboard-imports')), false);
});

test('a transcript removed during stat is reported as unavailable instead of aborting the scan', t => {
  const { source, destination } = homes(t);
  const missing = writeRollout(source, 'disappearing', rollout(ID));
  writeRollout(source, 'healthy', rollout(OTHER));
  const stat = fs.statSync;
  fs.statSync = function(file, ...args) { if (path.resolve(file) === missing) { const e = new Error('synthetic removal'); e.code = 'ENOENT'; throw e; } return stat.call(this, file, ...args); };
  try { const plan = planImport(source, destination); assert.deepEqual(plan.invalid, [missing]); assert.equal(plan.counts.create, 1); }
  finally { fs.statSync = stat; }
});
