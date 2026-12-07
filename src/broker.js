'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { endpoint, authorized, control } = require('./transport');
const { readJson, writeJson, privateDirectory } = require('./files');

async function startBroker(root, activate) {
  const record = { version: 1, ownerPid: process.pid, nonce: crypto.randomBytes(32).toString('hex') };
  record.endpoint = endpoint(root, record.nonce);
  if (process.platform !== 'win32') privateDirectory(path.dirname(record.endpoint));
  const file = path.join(root, `broker-${process.pid}.json`);
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    socket.setTimeout(25000, () => socket.destroy());
    let buffer = '', handled = false;
    socket.on('data', async bytes => {
      if (handled) return;
      buffer += bytes.toString();
      if (Buffer.byteLength(buffer) > 4096) return socket.destroy();
      if (!buffer.includes('\n')) return;
      handled = true;
      let request;
      try { request = JSON.parse(buffer.split('\n')[0]); } catch { return socket.destroy(); }
      if (!authorized(record.nonce, request.nonce)) return socket.destroy();
      if (request.action?.type !== 'activate' || typeof request.action.profileId !== 'string') return socket.end('{"error":"Invalid activation request."}\n');
      try {
        await activate(request.action.profileId);
        socket.end('{"ready":true}\n');
      } catch {
        // No raw auth, native exceptions or cache contents cross this boundary.
        socket.end('{"error":"The selected sign-in could not be prepared safely. Open Switchboard Diagnostics."}\n');
      }
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(record.endpoint, resolve); });
  if (process.platform !== 'win32') fs.chmodSync(record.endpoint, 0o600);
  writeJson(file, record);
  return {
    async dispose() {
      if (fs.existsSync(file) && readJson(file).nonce === record.nonce) fs.unlinkSync(file);
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

async function activateFromHost(root, ownerPid, profileId, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  const file = path.join(root, `broker-${ownerPid}.json`);
  while (Date.now() < deadline) {
    let record;
    try { record = readJson(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (record?.ownerPid === ownerPid) {
      const result = await control(record, { type: 'activate', profileId }, 25000);
      if (!result.ready) throw new Error('The selected sign-in could not be prepared safely.');
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('The Switchboard startup broker did not become ready.');
}
module.exports = { startBroker, activateFromHost };
