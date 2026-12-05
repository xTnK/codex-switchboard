'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { privateDirectory } = require('../src/files');

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return root;
}
function auth(subject = 'dummy-user', refresh = 'dummy-refresh') {
  const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: subject })).toString('base64url')}.not-a-signature`;
  return JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: token, access_token: 'dummy-access', refresh_token: refresh, account_id: `dummy-account-${subject}` } });
}
function storage() {
  const data = new Map(), metadata = new Map();
  return {
    data, metadata,
    secrets: { async get(k) { return data.get(k); }, async store(k, v) { data.set(k, v); }, async delete(k) { data.delete(k); } },
    state: { get(k, fallback) { return metadata.has(k) ? metadata.get(k) : fallback; }, async update(k, v) { metadata.set(k, v); } },
  };
}
function rollout(id, messages = [], timestamp = '2026-01-01T00:00:00.000Z') {
  return [JSON.stringify({ timestamp, type: 'session_meta', payload: { id, timestamp, cwd: os.tmpdir(), model_provider: 'openai' } }), ...messages.map((text, i) => JSON.stringify({ timestamp: `2026-01-01T00:00:${String(i + 1).padStart(2, '0')}.000Z`, type: 'event_msg', payload: { type: 'user_message', message: text } }))].join('\n') + '\n';
}
function writeRollout(home, name, text, archived = false) {
  const folder = path.join(home, archived ? 'archived_sessions' : 'sessions'); fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${name}.jsonl`); fs.writeFileSync(file, text); return file;
}
function privateTemp(t) { return privateDirectory(temporary(t)); }
module.exports = { temporary, privateTemp, auth, storage, rollout, writeRollout };
