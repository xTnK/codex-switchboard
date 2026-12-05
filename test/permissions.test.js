'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { temporary } = require('./helpers');
const { privateDirectory } = require('../src/files');

test('private storage replaces broad explicit Windows ACLs or enforces Unix mode', t => {
  const root = path.join(temporary(t), 'private'); fs.mkdirSync(root);
  if (process.platform === 'win32') {
    execFileSync('icacls.exe', [root, '/grant:r', '*S-1-1-0:(OI)(CI)F'], { stdio: 'pipe', windowsHide: true });
    privateDirectory(root);
    const script = `$acl=[System.IO.Directory]::GetAccessControl('${root.replaceAll("'", "''")}'); foreach($rule in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])){[Console]::WriteLine($rule.IdentityReference.Value)}`;
    const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true });
    const identities = output.trim().split(/\s+/);
    assert.equal(identities.includes('S-1-1-0'), false);
    assert.equal(identities.includes('S-1-5-11'), false);
    assert.equal(identities.includes('S-1-5-32-545'), false);
    assert.equal(identities.length, 3);
  } else {
    fs.chmodSync(root, 0o777); privateDirectory(root);
    assert.equal(fs.statSync(root).mode & 0o777, 0o700);
  }
});
