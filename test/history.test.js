'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { temporary, rollout, writeRollout } = require('./helpers');
const { planImport, applyImport, transcript, relation } = require('../src/history');
const ID = '01900000-0000-7000-8000-000000000001';
const OTHER = '01900000-0000-7000-8000-000000000002';
function homes(t) { const root = temporary(t), source = path.join(root, 'source'), destination = path.join(root, 'dest'); fs.mkdirSync(source); fs.mkdirSync(destination); return { source, destination }; }

test('merge creates missing chats, extends exact prefixes and is idempotent', t => {
  const { source, destination } = homes(t);
  const old = writeRollout(destination, 'existing', rollout(ID, ['first']));
  writeRollout(source, 'longer', rollout(ID, ['first', 'second']));
  writeRollout(source, 'other', rollout(OTHER, ['new chat']));
  const plan = planImport(source, destination);
  assert.equal(plan.counts.extend, 1); assert.equal(plan.counts.create, 1);
  const applied = applyImport(plan);
  assert.equal(transcript(old).events.length, 3);
  assert.equal(transcript(applied.journal.files.find(x => x.id === ID).backup).events.length, 2);
  const second = planImport(source, destination);
  assert.equal(second.counts.duplicate, 2); assert.equal(second.counts.extend, 0);
});
test('file modification time never overrides a newer conversation', t => {
  const { source, destination } = homes(t);
  const original = writeRollout(destination, 'long', rollout(ID, ['one', 'two']));
  const incoming = writeRollout(source, 'short', rollout(ID, ['one']));
  fs.utimesSync(incoming, new Date('2035-01-01'), new Date('2035-01-01'));
  const before = fs.readFileSync(original, 'utf8');
  const plan = planImport(source, destination); assert.equal(plan.counts.older, 1);
  applyImport(plan); assert.equal(fs.readFileSync(original, 'utf8'), before);
});
test('divergent branches are preserved separately; existing chat stays intact', t => {
  const { source, destination } = homes(t);
  const original = writeRollout(destination, 'current', rollout(ID, ['left']));
  writeRollout(source, 'incoming', rollout(ID, ['right']));
  const plan = planImport(source, destination); assert.equal(plan.counts.conflict, 1);
  const result = applyImport(plan);
  assert.equal(transcript(original).events[1].includes('left'), true);
  assert.equal(transcript(result.journal.conflicts[0].file).events[1].includes('right'), true);
});
test('source or destination changes after preview are rejected', t => {
  const { source, destination } = homes(t);
  const original = writeRollout(destination, 'current', rollout(ID, ['one']));
  writeRollout(source, 'incoming', rollout(ID, ['one', 'two']));
  const plan = planImport(source, destination);
  fs.appendFileSync(original, '\n');
  assert.throws(() => applyImport(plan), /changed after preview/);
});
test('malformed JSON and thread-id traversal never become import targets', t => {
  const { source, destination } = homes(t);
  writeRollout(source, 'bad-id', rollout('../../escape', ['hello']));
  writeRollout(source, 'truncated', '{"type":"session_meta"');
  const plan = planImport(source, destination);
  assert.equal(plan.invalid.length, 2); assert.equal(plan.items.length, 0);
  assert.throws(() => planImport(source, source), /separate/);
});
test('paginated and dependent histories are explicitly skipped instead of partially imported', t => {
  const { source, destination } = homes(t);
  const lines = rollout(ID, ['not a complete paginated history']).trim().split('\n');
  const metadata = JSON.parse(lines[0]); metadata.payload.history_mode = 'paginated';
  lines[0] = JSON.stringify(metadata);
  writeRollout(source, 'paginated', lines.join('\n') + '\n');
  const plan = planImport(source, destination);
  assert.equal(plan.counts.unsupported, 1); assert.equal(plan.counts.create, 0);
  const result = applyImport(plan); assert.equal(result.journal.files.length, 0);
});
test('semantically identical JSON with different property order is deduplicated', t => {
  const { source, destination } = homes(t);
  const text = rollout(ID, ['same']);
  const first = writeRollout(source, 'a', text);
  const reordered = text.trim().split('\n').map(line => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(line)).reverse()))).join('\n');
  const second = writeRollout(destination, 'b', reordered);
  assert.equal(relation(transcript(first), transcript(second)), 'duplicate');
});
test('linked transcript files are skipped and linked history roots are rejected', t => {
  const { source, destination } = homes(t);
  const outside = writeRollout(destination, 'outside', rollout(ID));
  fs.mkdirSync(path.join(source, 'sessions'));
  // Hard links are regular files; symlink test uses a directory junction on Windows.
  const linkedHome = path.join(source, 'sessions', 'linked');
  fs.symlinkSync(path.dirname(outside), linkedHome, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(planImport(source, destination).items.length, 0);
});
