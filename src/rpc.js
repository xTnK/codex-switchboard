'use strict';
const { spawn } = require('node:child_process');
const readline = require('node:readline');

class Rpc {
  constructor(cli, home, shared, observers = {}) {
    const env = { ...process.env, CODEX_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
    this.child = spawn(cli, ['app-server', '-c', `sqlite_home=${JSON.stringify(shared)}`, '-c', 'cli_auth_credentials_store="file"'], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.pending = new Map(); this.serial = 0; this.closed = false;
    this.exit = new Promise(resolve => { this.child.once('close', resolve); });
    this.child.stderr.on('data', () => {}); // Never persist login or protocol output.
    this.child.stdin.on('error', () => this.fail());
    this.child.once('error', () => this.fail()); this.child.once('exit', () => { this.closed = true; this.fail(); });
    this.lines = readline.createInterface({ input: this.child.stdout });
    this.lines.on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return this.fail(); }
      if (message.method && message.id === undefined) observers.onNotification?.(message);
      if (message.method && message.id !== undefined) {
        this.child.stdin.write(`${JSON.stringify({ id: message.id, error: { code: -32601, message: 'Interactive actions are not supported during history indexing.' } })}\n`);
        return;
      }
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id); clearTimeout(request.timer);
      if (message.error) {
        observers.onError?.(message.error, request.method);
        request.reject(new Error(`Official Codex request ${request.method} failed (code ${Number(message.error.code)}). The transcript is preserved for recovery.`));
      }
      else request.resolve(message.result);
    });
  }
  fail() {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Official Codex app-server exited or its protocol was unavailable.')); }
    this.pending.clear();
  }
  call(method, params) {
    if (this.closed) return Promise.reject(new Error('Codex app-server is closed.'));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Codex app-server request timed out.')); }, 20000);
      this.pending.set(id, { resolve, reject, timer, method });
      this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }
  async initialize() {
    await this.call('initialize', { clientInfo: { name: 'codex_switchboard', title: 'Codex Switchboard', version: '0.2.1' }, capabilities: { experimentalApi: true } });
    this.child.stdin.write(`${JSON.stringify({ method: 'initialized', params: {} })}\n`);
  }
  async close() {
    this.child.stdin.end();
    let timer;
    const result = await Promise.race([this.exit.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 10000); })]);
    clearTimeout(timer); this.lines.close();
    if (!result) throw new Error('The indexing backend did not exit. Its private runtime has been retained for recovery.');
  }
}
module.exports = { Rpc };
