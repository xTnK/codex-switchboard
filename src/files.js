'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function inside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function regular(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Expected a regular file; links are not accepted.');
  return stat;
}

function privateDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('Private storage must not be a symbolic link.');
  if (process.platform === 'win32') {
    const identity = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
    const sid = identity.match(/S-1-5-(?:\d+-)*\d+/)?.[0];
    if (!sid) throw new Error('Could not determine the current Windows user for private storage.');
    // Replace the complete ACL, including explicit pre-existing broad grants.
    // -EncodedCommand avoids shell parsing; single-quoted paths escape apostrophes.
    const script = [
      '$ErrorActionPreference = "Stop"',
      '$acl = [System.Security.AccessControl.DirectorySecurity]::new()',
      '$acl.SetAccessRuleProtection($true, $false)',
      `foreach ($sid in @('${sid}', 'S-1-5-18', 'S-1-5-32-544')) {`,
      '  $identity = [System.Security.Principal.SecurityIdentifier]::new($sid)',
      '  $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($identity, "FullControl", "ContainerInherit, ObjectInherit", "None", "Allow")',
      '  $acl.AddAccessRule($rule)',
      '}',
      `[System.IO.Directory]::SetAccessControl('${dir.replaceAll("'", "''")}', $acl)`,
    ].join('\n');
    try { execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'pipe', windowsHide: true, timeout: 15000 }); }
    catch { throw new Error('Could not apply private Windows directory permissions. No credential cache was written.'); }
  } else {
    fs.chmodSync(dir, 0o700);
    if (fs.statSync(dir).uid !== process.getuid()) throw new Error('Private storage is owned by another user.');
  }
  return dir;
}

function atomicWrite(file, value) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}-${crypto.randomUUID()}.tmp`);
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    fs.writeFileSync(fd, value);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(temp, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function readJson(file) { regular(file); return JSON.parse(fs.readFileSync(file, 'utf8')); }
function writeJson(file, data) { atomicWrite(file, `${JSON.stringify(data, null, 2)}\n`); }
function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// A stale lock is never automatically removed: PID reuse and a still-exiting writer
// are indistinguishable. Recovery is explicit and only allowed after its PID exits.
function acquireLock(file) {
  let fd;
  try { fd = fs.openSync(file, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Another Switchboard operation owns the lock. Close its Codex window or run Diagnostics to recover an exited process.');
    throw error;
  }
  const token = crypto.randomUUID();
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token })); fs.closeSync(fd);
  return () => {
    if (readJson(file).token !== token) throw new Error('Lock ownership changed.');
    fs.unlinkSync(file);
  };
}

function removeOwnedDirectory(root, dir) {
  if (!inside(root, dir)) throw new Error('Refusing to remove a path outside owned storage.');
  if (!fs.existsSync(dir)) return;
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('Refusing to remove a linked runtime root.');
  // Remove junctions individually before recursive cleanup. Never traverse shared state.
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      if (process.platform === 'win32' && fs.statSync(target).isDirectory()) fs.rmdirSync(target);
      else fs.unlinkSync(target);
    }
  }
  fs.rmSync(dir, { recursive: true, force: false, maxRetries: 10, retryDelay: 100 });
}

module.exports = { inside, regular, privateDirectory, atomicWrite, readJson, writeJson, alive, acquireLock, removeOwnedDirectory };
