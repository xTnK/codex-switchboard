'use strict';

// VS Code has no public API for reloading another extension's individual view.
// Its supported Reload Webviews command is deliberately opt-out and documented.
async function recoverViews({ read, probe, refresh, stopped, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, timeoutMs = 45000 }) {
  const deadline = now() + timeoutMs;
  let stable = 0, runId;
  while (now() < deadline && !stopped()) {
    const record = read();
    if ([2, 3].includes(record?.version) && record.state === 'running') {
      let status;
      try { status = await probe(record); } catch { stable = 0; }
      if (stopped()) return 'cancelled';
      if (status?.working) return 'skipped-active';
      if (status?.idle && !status.stopping && !status.exited) {
        stable = record.runId === runId ? stable + 1 : 1;
        runId = record.runId;
        if (stable >= 3) {
          const latest = read();
          if (latest?.runId === runId && latest.state === 'running' && !stopped()) {
            await refresh();
            return 'refreshed';
          }
          stable = 0;
        }
      } else stable = 0;
    } else stable = 0;
    await pause(300);
  }
  return stopped() ? 'cancelled' : 'timed-out';
}
module.exports = { recoverViews };
