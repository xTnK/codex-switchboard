'use strict';
// Fake protocol peer. No network, authentication, or model calls.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const reply = value => process.stdout.write(`${JSON.stringify(value)}\n`);
rl.on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') reply({ id: m.id, result: { userAgent: 'fake' } });
  else if (m.method === 'test/start') {
    reply({ method: 'turn/started', params: { threadId: 'dummy' } }); reply({ id: m.id, result: {} });
  } else if (m.method === 'test/complete') {
    reply({ method: 'turn/completed', params: { threadId: 'dummy' } }); reply({ id: m.id, result: {} });
  } else if (m.method === 'test/refresh') {
    const file = path.join(process.env.CODEX_HOME, 'auth.json');
    const auth = JSON.parse(fs.readFileSync(file, 'utf8')); auth.tokens.refresh_token = 'dummy-refreshed';
    fs.writeFileSync(file, JSON.stringify(auth)); reply({ id: m.id, result: {} });
  } else if (['thread/list', 'thread/search'].includes(m.method)) {
    reply({ id: m.id, result: { observed: m.params } });
  } else if (m.method === 'config/value/write') {
    setTimeout(() => {
      fs.writeFileSync(m.params.filePath, 'model="synthetic-value"\n');
      reply({ id: m.id, result: {} });
    }, m.params.value === 'delayed-test' ? 100 : 0);
  } else if (m.id !== undefined) reply({ id: m.id, result: {} });
});
