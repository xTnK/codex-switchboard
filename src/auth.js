'use strict';
const crypto = require('node:crypto');
const { regular } = require('./files');
const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('./files');

function readArtifacts(home) {
  return Object.fromEntries(['cap_sid', 'installation_id'].map(name => {
    const file = path.join(home, name);
    if (!fs.existsSync(file)) return [name, null];
    if (regular(file).size > 64 * 1024) throw new Error('A Codex authentication artifact exceeds the size limit.');
    return [name, fs.readFileSync(file, 'utf8')];
  }));
}
function restoreArtifacts(home, artifacts = {}) {
  for (const name of ['cap_sid', 'installation_id']) {
    if (typeof artifacts[name] === 'string') atomicWrite(path.join(home, name), artifacts[name]);
  }
}

function payload(token) {
  if (typeof token !== 'string' || token.length > 1024 * 1024) throw new Error('Invalid sign-in token format.');
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); }
  catch { throw new Error('Could not read account identity from the official sign-in.'); }
}

function inspectAuth(text) {
  if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error('Sign-in cache exceeds the size limit.');
  let auth;
  try { auth = JSON.parse(text); } catch { throw new Error('Sign-in cache is not valid JSON.'); }
  if (auth.auth_mode && auth.auth_mode !== 'chatgpt') throw new Error('Only ChatGPT browser sign-ins are supported.');
  const t = auth.tokens;
  if (!t || !['access_token', 'refresh_token', 'id_token', 'account_id'].every(key => typeof t[key] === 'string' && t[key].length > 0)) {
    throw new Error('No complete ChatGPT sign-in found. Use the official browser login.');
  }
  const claims = payload(t.id_token);
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('The sign-in has no user identity.');
  // JWT claims are used ONLY for local mismatch detection, never authentication.
  // The official Codex binary validates and refreshes credentials with OpenAI.
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify([t.account_id, claims.sub])).digest('hex');
  return { fingerprint, auth };
}

function readAuth(file) {
  const stat = regular(file);
  if (stat.size > 2 * 1024 * 1024) throw new Error('Sign-in cache exceeds the size limit.');
  const text = fs.readFileSync(file, 'utf8');
  return { text, ...inspectAuth(text) };
}

class Vault {
  constructor(secrets, state) { this.secrets = secrets; this.state = state; }
  list() { return this.state.get('profiles', []); }
  key(id) { return `codex-switchboard.auth.${id}`; }
  async add(label, text, artifacts = {}) {
    const { fingerprint } = inspectAuth(text);
    if (this.list().some(p => p.fingerprint === fingerprint)) throw new Error('This account is already saved. Use Codex Switchboard: Reconnect Account to sign in again.');
    const profile = { id: crypto.randomUUID(), label, fingerprint };
    await this.secrets.store(this.key(profile.id), JSON.stringify({ version: 1, authText: text, artifacts }));
    try { await this.state.update('profiles', [...this.list(), profile]); }
    catch (error) { await this.secrets.delete(this.key(profile.id)); throw error; }
    return profile;
  }
  async get(id) {
    const profile = this.list().find(p => p.id === id);
    const stored = profile && await this.secrets.get(this.key(id));
    if (!profile || !stored) throw new Error('Saved sign-in is unavailable. Use Codex Switchboard: Reconnect Account.');
    let envelope;
    try { envelope = JSON.parse(stored); } catch { throw new Error('The saved credential envelope is unreadable. Use Codex Switchboard: Reconnect Account.'); }
    const text = envelope.authText;
    if (envelope.version !== 1 || typeof text !== 'string') throw new Error('The saved credential format is unsupported.');
    if (inspectAuth(text).fingerprint !== profile.fingerprint) throw new Error('Saved account identity does not match its profile.');
    return { profile, text, artifacts: envelope.artifacts || {}, connectionId: envelope.connectionId };
  }
  checkReconnect(id, text) {
    const profile = this.list().find(p => p.id === id);
    if (!profile) throw new Error('That saved account is no longer available.');
    if (inspectAuth(text).fingerprint !== profile.fingerprint) throw new Error('The browser signed in to a different account or workspace. Reconnect using the original account and workspace.');
  }
  async reconnect(id, text, artifacts) {
    // Profile identity lives outside the secret, so repair works even if the
    // old credential envelope is missing or unreadable.
    this.checkReconnect(id, text);
    await this.secrets.store(this.key(id), JSON.stringify({ version: 1, authText: text, artifacts, connectionId: crypto.randomUUID() }));
  }
  async save(id, text, artifacts, connectionId) {
    const { profile, artifacts: previous, connectionId: current } = await this.get(id);
    if (current !== connectionId) return;
    if (inspectAuth(text).fingerprint !== profile.fingerprint) throw new Error('Codex changed accounts inside this session. The original saved account was not overwritten.');
    await this.secrets.store(this.key(id), JSON.stringify({ version: 1, authText: text, artifacts: artifacts || previous, connectionId }));
  }
  async remove(id) {
    await this.secrets.delete(this.key(id));
    await this.state.update('profiles', this.list().filter(p => p.id !== id));
  }
}

module.exports = { inspectAuth, readAuth, readArtifacts, restoreArtifacts, Vault };
