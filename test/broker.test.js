'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { temporary } = require('./helpers');
const { startBroker, activateFromHost } = require('../src/broker');
const { readJson } = require('../src/files');
const { control } = require('../src/transport');

test('broker rejects unauthenticated and invalid requests before touching the cache', async t => {
  const root = temporary(t), calls = [];
  const broker = await startBroker(root, async id => calls.push(id));
  t.after(() => broker.dispose());
  const record = readJson(path.join(root, `broker-${process.pid}.json`));
  await assert.rejects(control({ ...record, nonce: '0'.repeat(64) }, { type: 'activate', profileId: 'dummy' }, 1000));
  assert.deepEqual(calls, []);
  assert.deepEqual(await control(record, { type: 'invalid' }), { error: 'Invalid activation request.' });
  assert.deepEqual(calls, []);
  await activateFromHost(root, process.pid, 'dummy');
  assert.deepEqual(calls, ['dummy']);
});

test('broker never includes native or secret-storage error contents in replies', async t => {
  const root = temporary(t);
  const broker = await startBroker(root, async () => { throw new Error('synthetic-private-token'); });
  t.after(() => broker.dispose());
  const record = readJson(path.join(root, `broker-${process.pid}.json`));
  const response = await control(record, { type: 'activate', profileId: 'dummy' });
  assert.deepEqual(response, { error: 'The selected sign-in could not be prepared safely. Open Switchboard Diagnostics.' });
});
