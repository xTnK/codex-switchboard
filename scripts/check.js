'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { builtinModules } = require('node:module');
const allowed = new Set(builtinModules.map(name => name.replace(/^node:/, '')));
function check(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) { check(file); continue; }
    if (!file.endsWith('.js')) continue;
    execFileSync(process.execPath, ['--check', file]);
    const text = fs.readFileSync(file, 'utf8');
    if (dir.startsWith('src')) {
      for (const match of text.matchAll(/require\(['"]([^'"]+)['"]\)/g)) {
        if (!match[1].startsWith('.') && match[1] !== 'vscode' && !allowed.has(match[1].replace(/^node:/, ''))) throw new Error(`Runtime dependency is not allowed: ${file}`);
      }
      if (/require\(['"](?:node:)?(?:https?|http2|tls|dgram)['"]\)|\bfetch\s*\(/.test(text)) throw new Error(`Outbound network code is not allowed: ${file}`);
    }
  }
}
check('src'); check('test'); check('scripts'); check('integration');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
if (pkg.dependencies || pkg.optionalDependencies || pkg.devDependencies) throw new Error('This project must remain dependency-free.');
console.log('Syntax, runtime imports, dependency policy and outbound-network policy passed.');
