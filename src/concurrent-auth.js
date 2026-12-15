'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { privateDirectory, readJson, writeJson, regular } = require('./files');
const { readAuth, readArtifacts } = require('./auth');
const { writeCache } = require('./shared-auth');
const { preparePersistentHome } = require('./home');

// The normal home belongs to standalone clients. Never replace its sign-in.
// Matching profiles reuse that exact native cache (including refresh locking).
// Other profiles own permanent homes, so switching cannot sign a CLI out.
class ConcurrentAuth {
  constructor(shared, vault) { this.shared = shared; this.vault = vault; this.queue = Promise.resolve(); }
  privateHome(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id) || !this.vault.list().some(p => p.id === id)) throw new Error('Invalid account-home identity.');
    return path.join(this.shared, '.switchboard-profiles', id);
  }
  validate(id, home) {
    if (![this.shared, this.privateHome(id)].some(p => path.relative(path.resolve(p), path.resolve(home)) === '')) throw new Error('Runtime ownership is invalid. No credentials were changed.');
  }
  async choose(id) {
    const saved = await this.vault.get(id);
    // Explicit browser reauthentication must use the new session, even when
    // standalone Codex still has a cache for the same identity.
    if (saved.connectionId) return this.privateHome(id);
    try {
      if (readAuth(path.join(this.shared, 'auth.json')).fingerprint === saved.profile.fingerprint) return this.shared;
    } catch (error) {
      // A native API-key/keyring-only sign-in stays untouched. Only a complete
      // matching browser cache can be reused by a managed ChatGPT profile.
      if (error.code && !['ENOENT'].includes(error.code)) throw error;
    }
    return this.privateHome(id);
  }
  serial(task) { const op = this.queue.catch(() => {}).then(task); this.queue = op; return op; }
  connectionAt(home) {
    try { return readJson(path.join(home, '.switchboard-connection.json')).id; }
    catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  }
  activate(id, home) {
    return this.serial(async () => {
      this.validate(id, home);
      const saved = await this.vault.get(id), canonical = path.relative(this.shared, home) === '';
      if (canonical && saved.connectionId) throw new Error('The saved account was reconnected. Select it again to start its fresh browser session.');
      if (!canonical) {
        privateDirectory(path.dirname(home)); privateDirectory(home);
        preparePersistentHome(home, this.shared);
      }
      const file = path.join(home, 'auth.json');
      if (saved.connectionId && this.connectionAt(home) !== saved.connectionId) {
        // A previous session can leave an expired cache behind after a crash.
        // Stamp only after both files are ready, so interruption is retryable.
        if (fs.existsSync(file)) regular(file);
        const session = path.join(home, 'cap_sid');
        if (fs.existsSync(session)) regular(session);
        writeCache(home, 'auth.json', saved.text);
        writeCache(home, 'cap_sid', typeof saved.artifacts.cap_sid === 'string' ? saved.artifacts.cap_sid : null);
        writeJson(path.join(home, '.switchboard-connection.json'), { id: saved.connectionId });
        this.savedHash = undefined;
        return;
      }
      if (fs.existsSync(file)) {
        if (readAuth(file).fingerprint !== saved.profile.fingerprint) throw new Error('Codex changed accounts inside this session. The saved account was not overwritten.');
      } else {
        if (canonical) throw new Error('The standalone sign-in changed before startup. Select the account again.');
        writeCache(home, 'auth.json', saved.text);
        writeCache(home, 'cap_sid', typeof saved.artifacts.cap_sid === 'string' ? saved.artifacts.cap_sid : null);
      }
      if (!canonical && !fs.existsSync(path.join(home, 'cap_sid')) && typeof saved.artifacts.cap_sid === 'string') writeCache(home, 'cap_sid', saved.artifacts.cap_sid);
    });
  }
  async persistCurrent(id, home, force = false) {
    this.validate(id, home);
    if (!fs.existsSync(path.join(home, 'auth.json'))) return;
    const { connectionId } = await this.vault.get(id);
    const canonical = path.relative(this.shared, home) === '';
    if (connectionId && (canonical || this.connectionAt(home) !== connectionId)) return;
    const current = readAuth(path.join(home, 'auth.json'));
    const artifacts = readArtifacts(home);
    const hash = crypto.createHash('sha256').update(current.text).update(JSON.stringify(artifacts)).digest('hex');
    if (!force && this.savedHome === home && this.savedHash === hash) return;
    await this.vault.save(id, current.text, artifacts, connectionId);
    this.savedHome = home; this.savedHash = hash;
  }
  persist(id, home) { return this.serial(() => this.persistCurrent(id, home)); }
  release(id, home) {
    return this.serial(async () => {
      // Require a successful vault operation NOW, even when polling saved the
      // same bytes earlier. A storage outage must retain the recovery cache.
      await this.persistCurrent(id, home, true);
      if (path.relative(this.shared, home) !== '') {
        writeCache(home, 'auth.json', null); writeCache(home, 'cap_sid', null);
      }
    });
  }
}
module.exports = { ConcurrentAuth };
