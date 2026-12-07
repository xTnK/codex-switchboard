'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { inside, regular, atomicWrite, privateDirectory, writeJson } = require('./files');
const { blocked } = require('./history-protection');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILE = 64 * 1024 * 1024, MAX_TOTAL = 128 * 1024 * 1024;
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

function transcript(file) {
  const stat = regular(file);
  if (stat.size > MAX_FILE) throw new Error('Transcript exceeds the 64 MiB import limit.');
  const bytes = fs.readFileSync(file);
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
  const raw = text.split(/\r?\n/).filter(line => line.trim());
  if (!raw.length) throw new Error('Empty transcript.');
  const events = raw.map(line => JSON.parse(line));
  const meta = events[0];
  if (meta.type !== 'session_meta' || !UUID.test(meta.payload?.id || '')) throw new Error('Transcript does not start with a valid Codex session identity.');
  if (events.some((event, i) => i > 0 && event.type === 'session_meta')) throw new Error('Transcript contains multiple session identities.');
  const timestamp = meta.payload.timestamp || meta.timestamp;
  if (!Number.isFinite(Date.parse(timestamp))) throw new Error('Transcript has no valid creation time.');
  const unsupported = meta.payload.history_mode === 'paginated' || Boolean(meta.payload.history_base);
  return { id: meta.payload.id.toLowerCase(), bytes, hash: digest(bytes), events: events.map(event => JSON.stringify(canonical(event))), timestamp, file, unsupported };
}

function scan(home, protection) {
  const records = [], invalid = [], securitySkipped = [];
  let total = 0, count = 0;
  function walk(dir, archived) {
    if (!fs.existsSync(dir)) return;
    if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('Select a physical Codex home, not an account home linked to another history.');
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(file, archived);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        if (++count > 10000) throw new Error('Import exceeds the 10,000 transcript limit.');
        if (blocked(file, protection)) { securitySkipped.push(file); continue; }
        let size;
        try { size = fs.statSync(file).size; } catch { invalid.push(file); continue; }
        total += size;
        if (total > MAX_TOTAL) throw new Error('History exceeds the 128 MiB import scan limit.');
        try {
          const record = transcript(file);
          if (blocked(file, protection, record.id)) securitySkipped.push(file);
          else records.push({ ...record, archived });
        } catch { invalid.push(file); }
      }
    }
  }
  walk(path.join(home, 'sessions'), false); walk(path.join(home, 'archived_sessions'), true);
  return { records, invalid, securitySkipped };
}

function relation(existing, incoming) {
  const prefix = (a, b) => a.length <= b.length && a.every((line, i) => line === b[i]);
  if (existing.events.length === incoming.events.length && prefix(existing.events, incoming.events)) return 'duplicate';
  if (prefix(existing.events, incoming.events)) return 'extend';
  if (prefix(incoming.events, existing.events)) return 'older';
  return 'conflict';
}

function planImport(source, destination, protection) {
  source = fs.realpathSync(source); destination = fs.realpathSync(destination);
  if (source === destination || inside(source, destination) || inside(destination, source)) throw new Error('Source and shared Codex homes must be separate, non-nested directories.');
  if (protection?.status === 'unavailable') throw new Error('Windows Security event history is unavailable. Import was stopped before reading transcripts. Check Windows Security and try again.');
  const from = scan(source, protection), to = scan(destination, protection);
  const map = new Map(), ambiguous = new Set();
  for (const record of to.records) {
    if (map.has(record.id)) ambiguous.add(record.id);
    else map.set(record.id, record);
  }
  const items = [];
  for (const incoming of from.records) {
    const existing = map.get(incoming.id);
    let action = incoming.unsupported ? 'unsupported' : ambiguous.has(incoming.id) || existing?.unsupported ? 'conflict' : existing ? relation(existing, incoming) : 'create';
    const date = new Date(incoming.timestamp).toISOString();
    const target = existing?.file || path.join(destination, 'sessions', ...date.slice(0, 10).split('-'), `rollout-${date.slice(0, 19).replaceAll(':', '-')}-${incoming.id}.jsonl`);
    items.push({ action, incoming, target, expectedHash: existing?.hash || null, archived: existing?.archived || incoming.archived });
    if (action === 'create' || action === 'extend') map.set(incoming.id, { ...incoming, file: target, archived: existing?.archived || incoming.archived });
  }
  const counts = Object.fromEntries(['create', 'extend', 'duplicate', 'older', 'conflict', 'unsupported'].map(action => [action, items.filter(item => item.action === action).length]));
  return { source, destination, items, invalid: from.invalid, destinationInvalid: to.invalid, counts, protection, securitySkipped: [...from.securitySkipped, ...to.securitySkipped] };
}

function applyImport(plan, protection = plan.protection) {
  if (protection?.status === 'unavailable') throw new Error('Windows Security event history is unavailable. Nothing was imported.');
  if (plan.items.some(item => blocked(item.incoming.file, protection, item.incoming.id) || blocked(item.target, protection, item.incoming.id))) throw new Error('Windows Security reported a transcript after the preview. Nothing was imported. Review Protection history and start a new chat; do not restore it from a history backup.');
  if (plan.destinationInvalid.length) throw new Error('Shared history contains unreadable transcripts. Resolve them before importing; nothing was changed.');
  const backupRoot = privateDirectory(path.join(plan.destination, '.switchboard-imports'));
  const batch = privateDirectory(path.join(backupRoot, crypto.randomUUID()));
  const journal = { version: 1, created: new Date().toISOString(), source: plan.source, destination: plan.destination, files: [], conflicts: [], invalid: plan.invalid, indexing: 'pending' };
  const persist = () => writeJson(path.join(batch, 'manifest.json'), journal);
  persist();
  for (const item of plan.items) {
    const { incoming, target, action } = item;
    if (!inside(plan.destination, target)) throw new Error('Import target escapes shared history.');
    if (!inside(plan.source, incoming.file) || transcript(incoming.file).hash !== incoming.hash) throw new Error('Source changed after preview. Preview the import again.');
    if (action === 'conflict') {
      const conflict = path.join(batch, `conflict-${incoming.id}-${crypto.randomUUID()}.jsonl`);
      atomicWrite(conflict, incoming.bytes);
      journal.conflicts.push({ id: incoming.id, file: conflict, original: incoming.file }); persist(); continue;
    }
    if (!['create', 'extend'].includes(action)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // Re-resolve physical parents after mkdir; a nested junction cannot redirect writes.
    if (!inside(fs.realpathSync(plan.destination), fs.realpathSync(path.dirname(target)))) throw new Error('Import target parent escapes shared history.');
    if (item.expectedHash === null ? fs.existsSync(target) : !fs.existsSync(target) || digest(fs.readFileSync(target)) !== item.expectedHash) throw new Error('Shared history changed after preview. Nothing further was imported.');
    let backup = null;
    if (fs.existsSync(target)) {
      regular(target); backup = path.join(batch, `before-${incoming.id}-${crypto.randomUUID()}.jsonl`);
      atomicWrite(backup, fs.readFileSync(target));
    }
    const entry = { id: incoming.id, target, backup, beforeHash: item.expectedHash, afterHash: incoming.hash, archived: item.archived, state: 'prepared' };
    journal.files.push(entry); persist(); // Write-ahead journal, before changing a transcript.
    atomicWrite(target, incoming.bytes);
    entry.state = 'copied'; persist();
  }
  return { batch, journal, persist };
}

function planSignature(plan) {
  return digest(JSON.stringify({ items: plan.items.map(item => [item.action, item.incoming.file, item.incoming.hash, item.target, item.expectedHash]), invalid: plan.invalid, destinationInvalid: plan.destinationInvalid, securitySkipped: plan.securitySkipped,
    blockedPaths: plan.protection ? [...plan.protection.blockedPaths].sort() : [], blockedIds: plan.protection ? [...plan.protection.blockedIds].sort() : [] }));
}
module.exports = { transcript, scan, relation, planImport, applyImport, digest, planSignature };
