'use strict';
const net = require('node:net');
const crypto = require('node:crypto');
const path = require('node:path');

function endpoint(root, nonce, platform = process.platform) {
  const name = crypto.createHash('sha256').update(`${root}:${nonce}`).digest('hex').slice(0, 28);
  // macOS sockaddr_un paths are limited to roughly 104 bytes. VS Code global
  // storage and macOS TMPDIR paths can already exceed that before a file name.
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return platform === 'win32' ? `\\\\.\\pipe\\codex-switchboard-${name}` : path.posix.join('/tmp', `codex-switchboard-${uid}`, `${name}.sock`);
}

function control(record, action, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(record.endpoint);
    let buffer = '';
    socket.setTimeout(timeout);
    const fail = () => { socket.destroy(); reject(new Error('Could not reach the managed Codex backend. Open Diagnostics; credentials have not been switched.')); };
    socket.on('error', fail); socket.on('timeout', fail);
    socket.on('connect', () => socket.write(`${JSON.stringify({ nonce: record.nonce, action })}\n`));
    socket.on('data', chunk => {
      buffer += chunk.toString();
      if (buffer.length > 4096) return fail();
      if (buffer.includes('\n')) {
        socket.destroy();
        try { resolve(JSON.parse(buffer.split('\n')[0])); } catch { reject(new Error('Invalid backend control reply.')); }
      }
    });
    socket.on('end', () => { if (!buffer.includes('\n')) fail(); });
  });
}

function authorized(expected, received) {
  return typeof received === 'string' && /^[a-f0-9]{64}$/.test(received) && /^[a-f0-9]{64}$/.test(expected) && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(received));
}

module.exports = { endpoint, control, authorized };
