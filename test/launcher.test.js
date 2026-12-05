'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { spawn } = require('node:child_process');
const { temporary } = require('./helpers');
const { privateDirectory } = require('../src/files');
const { installLauncher } = require('../src/launcher');

test('built launcher forwards stdin and exact argv without shell interpretation', { timeout: 30000 }, t => {
  const root = temporary(t);
  const fixture = path.join(root, 'extension'), src = path.join(fixture, 'src'); fs.mkdirSync(src, { recursive: true });
  fs.copyFileSync(path.resolve('src/windows-launcher.cs'), path.join(src, 'windows-launcher.cs'));
  fs.writeFileSync(path.join(src, 'bridge.js'), "const fs=require('node:fs');process.stdout.write(JSON.stringify({args:process.argv.slice(2),input:fs.readFileSync(0,'utf8')}));");
  const home = privateDirectory(path.join(root, 'storage & unicode é'));
  const launcher = installLauncher(home, fixture);
  const args = ['app-server', '--example', 'A & B|C^D%PATH%!', 'embedded"quote', 'trailing\\', '', 'unicode-é'];
  const output = execFileSync(launcher, args, { encoding: 'utf8', input: 'synthetic stdin', windowsHide: true, timeout: 10000 });
  assert.deepEqual(JSON.parse(output), { args: [home, ...args], input: 'synthetic stdin' });
});

test('native launcher forwards an interactive reply before stdin reaches EOF', { timeout: 15000 }, async t => {
  const root = temporary(t);
  const fixture = path.join(root, 'extension'), src = path.join(fixture, 'src'); fs.mkdirSync(src, { recursive: true });
  fs.copyFileSync(path.resolve('src/windows-launcher.cs'), path.join(src, 'windows-launcher.cs'));
  fs.writeFileSync(path.join(src, 'bridge.js'), "require('node:readline').createInterface({input:process.stdin}).on('line',line=>process.stdout.write('reply:'+line+'\\n'));");
  const launcher = installLauncher(privateDirectory(path.join(root, 'interactive')), fixture);
  const child = spawn(launcher, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const closed = new Promise(resolve => child.once('close', resolve));
  let timer;
  try {
    const reply = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.stdout.once('data', bytes => resolve(bytes.toString()));
      timer = setTimeout(() => reject(new Error('Interactive protocol reply was buffered until EOF.')), 2500);
    });
    child.stdin.write('initialize\n');
    assert.equal(await reply, 'reply:initialize\n');
    assert.equal(child.stdin.writableEnded, false);
  } finally {
    clearTimeout(timer); child.stdin.end(); await closed;
  }
});
