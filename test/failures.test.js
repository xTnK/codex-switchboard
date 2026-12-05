'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { failureReason } = require('../src/failures');
const { parentPid } = require('../src/processes');

test('startup diagnostics never echo sensitive exception contents', () => {
  for (const message of ['Unexpected token in dummy-secret-never-print', 'Another VS Code window owns dummy-secret-never-print']) {
    assert.equal(failureReason(new Error(message)).includes('dummy-secret-never-print'), false);
  }
  assert.ok(failureReason(Object.assign(new Error('dummy-secret-never-print'), { code: 'EPERM' })).includes('EPERM'));
});
test('launcher parent lookup uses the real operating-system process relationship', async () => {
  assert.equal(await parentPid(process.pid), process.ppid);
  await assert.rejects(parentPid(-1), /identify/);
});
