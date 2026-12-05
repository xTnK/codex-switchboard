'use strict';
const net = require('node:net');
const crypto = require('node:crypto');
const path = require('node:path');

function endpoint(root, nonce) {
  const name = crypto.createHash('sha256').update(`${root}:${nonce}`).digest('hex').slice(0, 28);
  return process.platform === 'win32' ? `\\\\.\\pipe\\codex-switchboard-${name}` : path.join(root, `ipc-${name}.sock`);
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
