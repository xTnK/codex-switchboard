'use strict';
// Offline protocol smoke test against an explicit, official native Codex binary.
// No existing user auth, home, model call, or workspace is used.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { Rpc } = require('../src/rpc');
const { prepareHome } = require('../src/home');
const { privateDirectory, removeOwnedDirectory } = require('../src/files');

async function verify() {
  const cli = process.argv[2];
  if (!cli || !path.isAbsolute(cli)) throw new Error('Pass the absolute path of the official Codex executable.');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-native-'));
  let rpc, home;
  // This standalone process changes its own environment only.
  delete process.env.OPENAI_API_KEY;
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) process.env[name] = 'http://127.0.0.1:9';
  process.env.NO_PROXY = ''; process.env.no_proxy = '';
  try {
    const shared = path.join(root, 'shared'); fs.mkdirSync(shared);
    home = privateDirectory(path.join(shared, '.switchboard-runtime', 'native-test'));
    prepareHome(home, shared);
    const id = crypto.randomUUID(), timestamp = new Date().toISOString();
    const folder = path.join(shared, 'sessions', ...timestamp.slice(0, 10).split('-')); fs.mkdirSync(folder, { recursive: true });
    const events = [
      { timestamp, type: 'session_meta', payload: { id, timestamp, cwd: root, originator: 'codex_vscode', cli_version: '0.171.0', source: 'vscode', model_provider: 'openai' } },
      { timestamp, type: 'event_msg', payload: { type: 'user_message', message: 'Synthetic offline Switchboard fixture.', kind: 'plain', text_elements: [], local_images: [], images: [] } },
      { timestamp, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Synthetic offline Switchboard fixture.' }] } },
    ];
    fs.writeFileSync(path.join(folder, `rollout-${timestamp.slice(0, 19).replaceAll(':', '-')}-${id}.jsonl`), events.map(e => JSON.stringify(e)).join('\n') + '\n');
    const observers = process.argv.includes('--debug') ? { onError: (error, method) => console.error(`Synthetic ${method}: ${error.message}`) } : {};
    rpc = new Rpc(cli, home, shared, observers); await rpc.initialize();
    console.log('Native app-server initialized.');
    const indexed = await rpc.call('thread/read', { threadId: id });
    if (indexed.thread.id !== id) throw new Error('Native metadata read did not find the imported thread.');
    const resumed = await rpc.call('thread/resume', { threadId: id, excludeTurns: true });
    console.log('Imported thread resumed.');
    if (resumed.thread.id !== id) throw new Error('Native Codex did not resume the imported thread identity.');
    let visible = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      const listing = await rpc.call('thread/list', { limit: 100, sortKey: 'updated_at' });
      if (listing.data.some(thread => thread.id === id)) { visible = true; break; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!visible) throw new Error('Imported thread is missing from the native index.');
    await rpc.call('thread/archive', { threadId: id });
    await rpc.close(); rpc = undefined;
    const archivedClient = new Rpc(cli, home, shared, observers); rpc = archivedClient; await rpc.initialize();
    // Verify the exact operation the importer uses for previously archived chats.
    await rpc.call('thread/unarchive', { threadId: id });
    await rpc.call('thread/resume', { threadId: id, excludeTurns: true });
    await rpc.call('thread/archive', { threadId: id });
    await rpc.close(); rpc = undefined;
    removeOwnedDirectory(path.join(shared, '.switchboard-runtime'), home); home = undefined;
    console.log('PASS: official initialization, credential-free metadata indexing, imported-thread resume, shared SQLite visibility, archive and archived-thread resume. No model requests or real credentials.');
  } finally {
    if (rpc) await rpc.close();
    try {
      if (home && fs.existsSync(home)) removeOwnedDirectory(path.join(root, 'shared', '.switchboard-runtime'), home);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) { console.error(`The synthetic test directory could not be cleaned up (${error.code}). No real credentials were used.`); }
  }
}
verify().catch(error => { console.error(error.message); process.exitCode = 1; });
