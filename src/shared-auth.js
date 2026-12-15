'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { privateDirectory, atomicWrite, readJson, writeJson, regular, removeOwnedDirectory } = require('./files');
const { readAuth, readArtifacts, inspectAuth } = require('./auth');

const BACKUP_KEY = 'codex-switchboard.original-auth.v1';

function optionalText(file, limit) {
  if (!fs.existsSync(file)) return null;
  if (regular(file).size > limit) throw new Error('The native credential cache exceeds its size limit.');
  return fs.readFileSync(file, 'utf8');
}

// The official active cache is the only account cache used by the model backend.
// A same-volume, private staging directory protects data BEFORE the atomic move.
function writeCache(shared, name, text) {
  if (!['auth.json', 'cap_sid'].includes(name)) throw new Error('Invalid credential-cache target.');
  const target = path.join(shared, name);
  if (text === null) {
    if (fs.existsSync(target)) { regular(target); fs.unlinkSync(target); }
    return;
  }
  const staging = privateDirectory(path.join(shared, '.switchboard-auth-staging'));
  const directory = privateDirectory(path.join(staging, crypto.randomUUID()));
  try {
    const temporary = path.join(directory, name);
    atomicWrite(temporary, text);
    fs.renameSync(temporary, target);
  } finally { removeOwnedDirectory(staging, directory); }
}

class SharedAuth {
  constructor(root, shared, vault, secrets) {
    this.root = root; this.shared = shared; this.vault = vault; this.secrets = secrets;
    this.queue = Promise.resolve();
  }
  serial(task) {
    const operation = this.queue.catch(() => {}).then(task);
    this.queue = operation;
    return operation;
  }
  marker() {
    const file = path.join(this.root, 'active-auth.json');
    return fs.existsSync(file) ? readJson(file) : undefined;
  }
  original(raw) {
    let value;
    try { value = JSON.parse(raw); } catch { throw new Error('The encrypted original sign-in backup is unreadable.'); }
    if (value.version !== 1 || typeof value.shared !== 'string' || path.relative(value.shared, fs.realpathSync(this.shared)) !== '' || !(value.authText === null || typeof value.authText === 'string') || !(value.capSid === null || typeof value.capSid === 'string')) throw new Error('The encrypted original sign-in backup has an unsupported format or home.');
    if (value.authText !== null) {
      try { JSON.parse(value.authText); } catch { throw new Error('The encrypted original sign-in backup is unreadable.'); }
    }
    return value;
  }
  async backup() {
    const saved = await this.secrets.get(BACKUP_KEY);
    if (saved) { this.original(saved); return; }
    const authText = optionalText(path.join(this.shared, 'auth.json'), 2 * 1024 * 1024);
    if (authText !== null) {
      try { JSON.parse(authText); } catch { throw new Error('The existing native credential cache is unreadable.'); }
    }
    const capSid = optionalText(path.join(this.shared, 'cap_sid'), 64 * 1024);
    await this.secrets.store(BACKUP_KEY, JSON.stringify({ version: 1, shared: fs.realpathSync(this.shared), authText, capSid }));
  }
  async persistCurrent(profileId) {
    const marker = this.marker();
    if (!marker || marker.stage !== 'active' || marker.profileId !== profileId) return;
    if ((await this.vault.get(profileId)).connectionId) return;
    const current = readAuth(path.join(this.shared, 'auth.json'));
    const artifacts = readArtifacts(this.shared);
    const hash = crypto.createHash('sha256').update(current.text).update(JSON.stringify(artifacts)).digest('hex');
    if (this.savedProfile === profileId && this.savedHash === hash) return;
    await this.vault.save(profileId, current.text, artifacts);
    // Restore the original ACCOUNT with its latest accepted cache when that
    // account has been used here; do not revive a stale refresh-token snapshot.
    const raw = await this.secrets.get(BACKUP_KEY);
    if (raw) {
      const original = this.original(raw);
      let originalIdentity;
      try { originalIdentity = original.authText && inspectAuth(original.authText).fingerprint; } catch { /* Original API-key caches are retained verbatim. */ }
      if (originalIdentity === current.fingerprint) {
        original.authText = current.text;
        original.capSid = optionalText(path.join(this.shared, 'cap_sid'), 64 * 1024);
        await this.secrets.store(BACKUP_KEY, JSON.stringify(original));
      }
    }
    this.savedProfile = profileId; this.savedHash = hash;
  }
  persist(profileId) { return this.serial(() => this.persistCurrent(profileId)); }
  activate(profileId) {
    return this.serial(async () => {
      const saved = await this.vault.get(profileId);
      if (saved.connectionId) throw new Error('Run Enable Integration to use this reconnected account with the current launcher.');
      const active = this.marker();
      if (active?.stage === 'active' && active.profileId === profileId) {
        const current = readAuth(path.join(this.shared, 'auth.json'));
        if (current.fingerprint !== saved.profile.fingerprint) throw new Error('Codex changed accounts inside this session. The original saved account was not overwritten.');
        // Reloading the same account keeps the native refreshed cache in place.
        // Do not perform a credential rewrite on every VS Code startup.
        await this.backup();
        return;
      }
      if (active?.stage === 'active') await this.persistCurrent(active.profileId);
      const selected = await this.vault.get(profileId);
      // The encrypted backup must succeed BEFORE the first native-cache change.
      await this.backup();
      writeJson(path.join(this.root, 'active-auth.json'), { version: 1, profileId, stage: 'preparing' });
      writeCache(this.shared, 'auth.json', selected.text);
      writeCache(this.shared, 'cap_sid', typeof selected.artifacts.cap_sid === 'string' ? selected.artifacts.cap_sid : null);
      // installation_id and all sandbox/history/config state remain canonical.
      writeJson(path.join(this.root, 'active-auth.json'), { version: 1, profileId, stage: 'active' });
      this.savedProfile = undefined; this.savedHash = undefined;
    });
  }
  restore() {
    return this.serial(async () => {
      const active = this.marker();
      if (active?.stage === 'active') await this.persistCurrent(active.profileId);
      const saved = await this.secrets.get(BACKUP_KEY);
      if (!saved) return;
      const original = this.original(saved);
      // A failed second write must be retryable without misidentifying the
      // already-restored auth.json as the previously selected account.
      writeJson(path.join(this.root, 'active-auth.json'), { version: 1, stage: 'restoring' });
      writeCache(this.shared, 'auth.json', original.authText);
      writeCache(this.shared, 'cap_sid', original.capSid);
      fs.unlinkSync(path.join(this.root, 'active-auth.json'));
      await this.secrets.delete(BACKUP_KEY);
      this.savedProfile = undefined; this.savedHash = undefined;
    });
  }
}
module.exports = { SharedAuth, writeCache, BACKUP_KEY };
