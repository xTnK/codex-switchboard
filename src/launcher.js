'use strict';
const path = require('node:path');
const { atomicWrite } = require('./files');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function launcherText(node, script, root, platform = process.platform) {
  const values = [node, script, root];
  if (values.some(v => !path.isAbsolute(v) || /[\r\n\0]/.test(v))) throw new Error('Launcher paths must be absolute and contain no control characters.');
  if (platform === 'win32') {
    const template = fs.readFileSync(path.join(__dirname, 'windows-launcher.cs'), 'utf8');
    const literal = value => JSON.stringify(value).replace(/[^\x00-\x7F]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
    const replacements = { __NODE_PATH__: literal(node), __BRIDGE_PATH__: literal(script), __STORAGE_ROOT__: literal(root) };
    return template.replace(/__NODE_PATH__|__BRIDGE_PATH__|__STORAGE_ROOT__/g, match => replacements[match]);
  }
  const quote = text => `'${text.replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh\nexec env ELECTRON_RUN_AS_NODE=1 ${values.map(quote).join(' ')} "$@"\n`;
}

function installLauncher(root, extensionPath, node = process.execPath) {
  // Keep the reviewed bridge source beside the launcher. Removing an old VS Code
  // extension version must not remove the code an active launcher points to.
  const files = fs.readdirSync(path.join(extensionPath, 'src')).filter(name => name.endsWith('.js') || name.endsWith('.cs')).sort();
  const codeHash = crypto.createHash('sha256');
  for (const name of files) codeHash.update(name).update(fs.readFileSync(path.join(extensionPath, 'src', name)));
  const codeRoot = path.join(root, `runtime-code-${codeHash.digest('hex').slice(0, 16)}`);
  fs.mkdirSync(codeRoot, { recursive: true, mode: 0o700 });
  for (const name of files) atomicWrite(path.join(codeRoot, name), fs.readFileSync(path.join(extensionPath, 'src', name)));
  const source = launcherText(node, path.join(codeRoot, 'bridge.js'), root);
  const suffix = crypto.createHash('sha256').update(source).digest('hex').slice(0, 16);
  const file = path.join(root, process.platform === 'win32' ? `codex-switchboard-${suffix}.exe` : 'codex-switchboard');
  if (process.platform === 'win32') {
    const sourceFile = path.join(root, `launcher-${suffix}.cs`);
    atomicWrite(sourceFile, source);
    if (!fs.existsSync(file)) {
      const windir = process.env.SystemRoot || 'C:\\Windows';
      const compiler = ['Framework64', 'Framework'].map(dir => path.join(windir, 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe')).find(candidate => fs.existsSync(candidate));
      if (!compiler) throw new Error('The Windows .NET Framework C# compiler is unavailable. Integration was not enabled.');
      try { execFileSync(compiler, ['/nologo', '/target:exe', '/optimize+', `/out:${file}`, sourceFile], { windowsHide: true, stdio: 'pipe', timeout: 30000 }); }
      catch { throw new Error('The native Windows launcher could not be compiled. Integration was not enabled.'); }
    }
  } else {
    atomicWrite(file, source); fs.chmodSync(file, 0o700);
  }
  return file;
}
module.exports = { launcherText, installLauncher };
