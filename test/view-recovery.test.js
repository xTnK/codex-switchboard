'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { recoverViews } = require('../src/view-recovery');

function fixture() {
  let time = 0, refreshed = 0;
  const record = { version: 2, state: 'running', runId: 'synthetic-run' };
  return {
    options: { read: () => record, probe: async () => ({ idle: true }), stopped: () => false,
      refresh: async () => { refreshed++; }, now: () => time, pause: async ms => { time += ms; }, timeoutMs: 3000 },
    count: () => refreshed,
  };
}
test('startup view recovery waits for stable idle and refreshes only once', async () => {
  const f = fixture(); let calls = 0;
  f.options.probe = async () => ({ idle: ++calls > 2 });
  assert.equal(await recoverViews(f.options), 'refreshed');
  assert.equal(calls, 5); assert.equal(f.count(), 1);
});
test('startup view recovery skips active work and approvals', async () => {
  const f = fixture(); f.options.probe = async () => ({ idle: false, working: true });
  assert.equal(await recoverViews(f.options), 'skipped-active'); assert.equal(f.count(), 0);
});
test('disabled or disposed integrations never refresh views', async () => {
  const f = fixture(); f.options.stopped = () => true;
  assert.equal(await recoverViews(f.options), 'cancelled'); assert.equal(f.count(), 0);
});
test('backend failures and unsettled metadata time out without refreshing', async () => {
  const f = fixture(); f.options.probe = async () => { throw new Error('synthetic startup failure'); };
  assert.equal(await recoverViews(f.options), 'timed-out'); assert.equal(f.count(), 0);
});
test('a replacement backend must establish its own idle period', async () => {
  const f = fixture(); let probes = 0;
  f.options.read = () => ({ version: 2, state: 'running', runId: probes < 2 ? 'old' : 'new' });
  f.options.probe = async () => { probes++; return { idle: true }; };
  assert.equal(await recoverViews(f.options), 'refreshed');
  assert.equal(probes, 5); assert.equal(f.count(), 1);
});
