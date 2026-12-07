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
const { SharedAuth } = require('../src/shared-auth');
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
  let rpc, broker;
  delete process.env.OPENAI_API_KEY; delete process.env.CODEX_API_KEY;
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) process.env[name] = 'http://127.0.0.1:9';
  process.env.NO_PROXY = ''; process.env.no_proxy = '';
  try {
    const shared = path.join(root, 'shared'); fs.mkdirSync(shared);
    const data = new Map(), metadata = new Map();
    const secrets = { async get(k) { return data.get(k); }, async store(k, v) { data.set(k, v); }, async delete(k) { data.delete(k); } };
    const state = { get(k, fallback) { return metadata.has(k) ? metadata.get(k) : fallback; }, async update(k, v) { metadata.set(k, v); } };
    const vault = new Vault(secrets, state), manager = new SharedAuth(root, shared, vault, secrets);
    const main = await vault.add('Main', syntheticAuth('main')), second = await vault.add('Second', syntheticAuth('second'));
    const original = syntheticAuth('original'); fs.writeFileSync(path.join(shared, 'auth.json'), original);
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
      await manager.activate(profileId);
    });
    writeJson(path.join(root, 'launch.json'), { version: 2, implementationVersion: '0.2.0', cli, shared });
    const fixture = path.join(root, 'fixture'), src = path.join(fixture, 'src'); fs.mkdirSync(src, { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '../src/windows-launcher.cs'), path.join(src, 'windows-launcher.cs'));
    const bridge = path.resolve(__dirname, '../src/bridge.js');
    fs.writeFileSync(path.join(src, 'bridge.js'), `require(${JSON.stringify(bridge)}).run(process.argv[2],process.argv.slice(3),{skipProcessCheck:true}).then(c=>{process.exitCode=c}).catch(()=>{process.exitCode=1});\n`);
    const launcher = installLauncher(root, fixture, node);
    let readiness;
    for (const profile of [main, second, main]) {
      writeJson(path.join(root, 'runtime.json'), { version: 2, state: 'prepared', ownerPid: 0, profileId: profile.id, home: shared, runId: crypto.randomUUID(), nonce: crypto.randomBytes(32).toString('hex') });
      rpc = new Rpc(launcher, shared, shared, { onError: (error, method) => console.error(`Synthetic ${method}: ${error.message}`) }); await rpc.initialize();
      // New native builds perform network workspace discovery in account/read.
      // Synthetic accounts deliberately remain offline; inspect the applied cache.
      assert.equal(JSON.parse(fs.readFileSync(path.join(shared, 'auth.json'))).tokens.account_id, `synthetic-${profile === main ? 'main' : 'second'}`);
      await rpc.call('config/read', { includeLayers: false });
      const sandbox = await rpc.call('windowsSandbox/readiness', {});
      if (readiness === undefined) readiness = sandbox; else assert.deepEqual(sandbox, readiness);
      await rpc.call('thread/read', { threadId });
      await rpc.close(); rpc = undefined;
      await manager.persist(profile.id);
      assert.equal(readJson(path.join(root, 'runtime.json')).state, 'exited');
      assert.equal(fs.readFileSync(path.join(shared, '.sandbox/stability-sentinel'), 'utf8'), 'preserve');
      assert.equal(fs.existsSync(rollout), true);
    }
    await manager.restore(); assert.equal(fs.readFileSync(path.join(shared, 'auth.json'), 'utf8'), original);
    console.log('PASS: compiled launcher/broker/native startup, Main -> Second -> Main identity, stable sandbox readiness and history, clean restart, encrypted-original restore. Synthetic accounts; no model turns, sandbox setup or real credentials.');
  } finally {
    if (rpc) await rpc.close();
    if (broker) await broker.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
verify().catch(error => { console.error(error.message); process.exitCode = 1; });
