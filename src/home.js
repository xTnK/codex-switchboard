'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { regular, atomicWrite, inside } = require('./files');

const DIRECTORIES = ['sessions', 'archived_sessions', 'attachments', 'generated_images', 'thread-writer-locks', 'skills', 'plugins', 'rules', 'agents', 'memories', 'vendor_imports', 'packages', 'shell_snapshots'];
const FILES = ['history.jsonl', 'session_index.jsonl', 'session_index.jsonl.lock', 'AGENTS.md', 'hooks.json'];

function prepareHome(home, shared) {
  if (!inside(shared, home)) throw new Error('Runtime must be on the same volume and inside the shared home.');
  for (const name of DIRECTORIES) {
    const source = path.join(shared, name), destination = path.join(home, name);
    fs.mkdirSync(source, { recursive: true });
    if (fs.existsSync(destination)) throw new Error('Runtime is not empty.');
    fs.symlinkSync(source, destination, process.platform === 'win32' ? 'junction' : 'dir');
  }
  for (const name of FILES) {
    const source = path.join(shared, name);
    if (!fs.existsSync(source) && name.endsWith('.jsonl')) fs.closeSync(fs.openSync(source, 'ax', 0o600));
    if (fs.existsSync(source)) { regular(source); fs.linkSync(source, path.join(home, name)); }
  }
  // Mutable config is copied, not hard-linked: Codex uses atomic replacement.
  // The bridge directs config writes to the canonical file and refreshes this copy.
  syncConfig(home, shared);
}

function syncConfig(home, shared) {
  const source = path.join(shared, 'config.toml');
  if (fs.existsSync(source)) {
    regular(source); const contents = fs.readFileSync(source);
    atomicWrite(path.join(home, 'config.toml'), contents);
    return crypto.createHash('sha256').update(contents).digest('hex');
  }
  const target = path.join(home, 'config.toml');
  if (path.relative(home, shared) !== '' && fs.existsSync(target)) { regular(target); fs.unlinkSync(target); }
  return null;
}

function configDigest(shared) {
  const file = path.join(shared, 'config.toml');
  if (!fs.existsSync(file)) return null;
  regular(file); return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function preparePersistentHome(home, shared) {
  if (!inside(path.join(shared, '.switchboard-profiles'), home)) throw new Error('Invalid persistent account home.');
  const optional = ['.sandbox', '.sandbox-bin', '.sandbox-secrets'];
  for (const name of [...DIRECTORIES, ...optional]) {
    const source = path.join(shared, name), target = path.join(home, name);
    if (optional.includes(name) && !fs.existsSync(source)) continue;
    if (!optional.includes(name)) fs.mkdirSync(source, { recursive: true });
    let stat;
    try { stat = fs.lstatSync(target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (stat) {
      if (optional.includes(name) && stat.isDirectory() && !stat.isSymbolicLink()) continue;
      if (!stat.isSymbolicLink() || path.relative(fs.realpathSync(source), fs.realpathSync(target)) !== '') throw new Error('An account-home shared directory points to an unexpected location.');
    } else fs.symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir');
  }
  for (const name of [...FILES, 'installation_id', '.sandbox_migration']) {
    const source = path.join(shared, name), target = path.join(home, name);
    if (!fs.existsSync(source) || fs.existsSync(target)) continue;
    regular(source); fs.linkSync(source, target);
  }
  syncConfig(home, shared);
}

function codexArgs(args, home, shared) {
  // These CLI overrides take precedence over values in config.toml.
  // Never override sandbox, approvals, provider, or model choices.
  if (args.includes('--startup-sign-out')) throw new Error('Startup sign-out is incompatible with managed profiles. Disable Switchboard before signing out through Codex.');
  return [...args, '-c', `sqlite_home=${JSON.stringify(shared)}`, '-c', 'cli_auth_credentials_store="file"'];
}

module.exports = { DIRECTORIES, FILES, prepareHome, preparePersistentHome, syncConfig, configDigest, codexArgs };
