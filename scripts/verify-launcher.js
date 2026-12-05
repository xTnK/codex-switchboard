'use strict';
// Full interactive launcher smoke test. All homes, auth and history are isolated.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { privateDirectory, writeJson, readJson, removeOwnedDirectory } = require('../src/files');
const { installLauncher } = require('../src/launcher');
const { prepareHome } = require('../src/home');
const { Rpc } = require('../src/rpc');

async function verify() {
  const cli = process.argv[2], node = process.argv[3] || process.execPath;
  if (!cli || !path.isAbsolute(cli) || !path.isAbsolute(node)) throw new Error('Pass the absolute official Codex executable and optional VS Code/Electron executable.');
  const root = privateDirectory(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-interactive-')));
  let rpc, home;
  delete process.env.OPENAI_API_KEY; delete process.env.CODEX_API_KEY;
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) process.env[name] = 'http://127.0.0.1:9';
  process.env.NO_PROXY = ''; process.env.no_proxy = '';
  try {
    const shared = path.join(root, 'shared'); fs.mkdirSync(shared);
    home = privateDirectory(path.join(shared, '.switchboard-runtime', 'smoke'));
    prepareHome(home, shared);
    writeJson(path.join(root, 'launch.json'), { cli, shared });
    writeJson(path.join(root, 'runtime.json'), { version: 1, state: 'prepared', ownerPid: 0, profileId: 'synthetic', home, runId: crypto.randomUUID(), nonce: crypto.randomBytes(32).toString('hex') });
    const fixture = path.join(root, 'fixture'), src = path.join(fixture, 'src'); fs.mkdirSync(src, { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '../src/windows-launcher.cs'), path.join(src, 'windows-launcher.cs'));
    // Only the smoke harness skips the unrelated-process check: a real user
    // session may be running. Production bridge files/config are not modified.
    const bridge = path.resolve(__dirname, '../src/bridge.js');
    fs.writeFileSync(path.join(src, 'bridge.js'), `require(${JSON.stringify(bridge)}).run(process.argv[2],process.argv.slice(3),{skipProcessCheck:true}).then(c=>{process.exitCode=c}).catch(()=>{process.exitCode=1});\n`);
    const launcher = installLauncher(root, fixture, node);
    rpc = new Rpc(launcher, home, shared);
    await rpc.initialize(); // stdin stays OPEN throughout initialization/queries.
    const record = readJson(path.join(root, 'runtime.json'));
    if (record.ownerPid !== process.pid) throw new Error('The bridge did not bind to its actual launching host.');
    await rpc.call('account/read', { refreshToken: false });
    await rpc.call('config/read', { includeLayers: false });
    await rpc.close(); rpc = undefined;
    const final = readJson(path.join(root, 'runtime.json'));
    if (final.state !== 'exited' || final.ownerPid !== process.pid) throw new Error('Launcher shutdown lost its host identity.');
    removeOwnedDirectory(path.join(shared, '.switchboard-runtime'), home); home = undefined;
    console.log('PASS: compiled launcher, Electron/Node bridge, live JSON-RPC initialize/config/account replies before EOF, actual host ownership and clean shutdown. No real credentials or model turns.');
  } finally {
    if (rpc) await rpc.close();
    if (home && fs.existsSync(home)) removeOwnedDirectory(path.join(root, 'shared/.switchboard-runtime'), home);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
verify().catch(error => { console.error(error.message); process.exitCode = 1; });
