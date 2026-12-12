'use strict';
// Isolated, offline end-to-end test of the production v2 launcher/broker path.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { privateDirectory, writeJson, readJson } = require('../src/files');
const { installLauncher } = require('../src/launcher');
const { startBroker } = require('../src/broker');
const { ConcurrentAuth } = require('../src/concurrent-auth');
const { Vault } = require('../src/auth');
const { Rpc } = require('../src/rpc');

function syntheticAuth(name) {
  const id = `synthetic-${name}`;
  const claims = { sub: id, email: `${name}@example.invalid`, exp: Math.floor(Date.now() / 1000) + 3600, 'https://api.openai.com/auth': { chatgpt_account_id: id, chatgpt_user_id: id, chatgpt_plan_type: 'plus' } };
  const jwt = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.synthetic`;
  return JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: jwt, access_token: jwt, refresh_token: 'synthetic-not-a-real-refresh-token', account_id: id }, last_refresh: new Date().toISOString() });
}
async function verify() {
  const cli = process.argv[2], node = process.argv[3] || process.execPath;
  if (!cli || !path.isAbsolute(cli) || !path.isAbsolute(node)) throw new Error('Pass the absolute official Codex executable and optional VS Code/Electron executable.');
  const root = privateDirectory(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-stable-')));
  let rpc, broker, standalone;
  delete process.env.OPENAI_API_KEY; delete process.env.CODEX_API_KEY;
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) process.env[name] = 'http://127.0.0.1:9';
  process.env.NO_PROXY = ''; process.env.no_proxy = '';
  try {
    const shared = path.join(root, 'shared'); fs.mkdirSync(shared);
    const data = new Map(), metadata = new Map();
    const secrets = { async get(k) { return data.get(k); }, async store(k, v) { data.set(k, v); }, async delete(k) { data.delete(k); } };
    const state = { get(k, fallback) { return metadata.has(k) ? metadata.get(k) : fallback; }, async update(k, v) { metadata.set(k, v); } };
    const vault = new Vault(secrets, state), manager = new ConcurrentAuth(shared, vault);
    const main = await vault.add('Main', syntheticAuth('main')), second = await vault.add('Second', syntheticAuth('second'));
    const original = syntheticAuth('main'); fs.writeFileSync(path.join(shared, 'auth.json'), original);
    fs.writeFileSync(path.join(shared, 'config.toml'), 'model_provider="openai"\n');
    fs.mkdirSync(path.join(shared, '.sandbox')); fs.writeFileSync(path.join(shared, '.sandbox/stability-sentinel'), 'preserve');
    const folder = path.join(shared, 'sessions', '2026', '12', '06'); fs.mkdirSync(folder, { recursive: true });
    const threadId = crypto.randomUUID(), timestamp = '2026-12-06T00:00:00.000Z';
    const rollout = path.join(folder, `rollout-2026-12-06T00-00-00-${threadId}.jsonl`);
    fs.writeFileSync(rollout, [
      { timestamp, type: 'session_meta', payload: { id: threadId, timestamp, cwd: root, originator: 'codex_vscode', cli_version: '0.171.0', source: 'vscode', model_provider: 'openai' } },
      { timestamp, type: 'event_msg', payload: { type: 'user_message', message: 'Synthetic stable-home fixture.', kind: 'plain', text_elements: [], local_images: [], images: [] } },
      { timestamp, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Synthetic stable-home fixture.' }] } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
    broker = await startBroker(root, async profileId => {
      const record = readJson(path.join(root, 'runtime.json'));
      assert.equal(record.ownerPid, process.pid); assert.equal(record.profileId, profileId); assert.equal(record.state, 'starting');
      await manager.activate(profileId, record.home);
    });
    writeJson(path.join(root, 'launch.json'), { version: 3, implementationVersion: '0.3.0', cli, shared });
    const launcher = installLauncher(root, path.resolve(__dirname, '..'), node);
    const standaloneHome = privateDirectory(path.join(root, 'standalone'));
    standalone = new Rpc(cli, standaloneHome, standaloneHome); await standalone.initialize();
    let readiness;
    for (const profile of [main, second, main]) {
      const home = await manager.choose(profile.id);
      writeJson(path.join(root, 'runtime.json'), { version: 3, state: 'prepared', ownerPid: 0, profileId: profile.id, home, runId: crypto.randomUUID(), nonce: crypto.randomBytes(32).toString('hex') });
      rpc = new Rpc(launcher, home, shared, { onError: (error, method) => console.error(`Synthetic ${method}: ${error.message}`) }); await rpc.initialize();
      // New native builds perform network workspace discovery in account/read.
      // Synthetic accounts deliberately remain offline; inspect the applied cache.
      assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'auth.json'))).tokens.account_id, `synthetic-${profile === main ? 'main' : 'second'}`);
      await rpc.call('config/read', { includeLayers: false });
      await rpc.call('config/value/write', { keyPath: 'model', value: 'gpt-5.1-codex-mini', mergeStrategy: 'replace' });
      assert.match(fs.readFileSync(path.join(shared, 'config.toml'), 'utf8'), /gpt-5.1-codex-mini/);
      const sandbox = await rpc.call('windowsSandbox/readiness', {});
      if (readiness === undefined) readiness = sandbox; else assert.deepEqual(sandbox, readiness);
      await rpc.call('thread/read', { threadId });
      await rpc.close(); rpc = undefined;
      await manager.persist(profile.id, home);
      assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), original);
      await standalone.call('config/read', { includeLayers: false });
      assert.equal(standalone.child.exitCode, null);
      assert.equal(readJson(path.join(root, 'runtime.json')).state, 'exited');
      assert.equal(fs.readFileSync(path.join(shared, '.sandbox/stability-sentinel'), 'utf8'), 'preserve');
      assert.equal(fs.existsSync(rollout), true);
    }
    await standalone.close(); standalone = undefined;
    console.log('PASS: production launcher/broker/native startup with a separate native client left running, Main -> Second -> Main, unchanged standalone auth, stable sandbox readiness and shared history. No process-check bypass, real credentials, model turns or sandbox setup.');
  } finally {
    if (rpc) await rpc.close();
    if (standalone) await standalone.close();
    if (broker) await broker.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
verify().catch(error => { console.error(error.message); process.exitCode = 1; });
