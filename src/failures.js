'use strict';

// Only controlled strings leave the failure boundary. Native/SecretStorage/JSON
// exception messages can contain sensitive contents and must never be echoed.
function failureReason(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  const reasons = [
    ['Another Codex native process is running', 'A legacy integration refused another Codex client. Run Enable Integration to upgrade.'],
    ['The standalone sign-in changed before startup', 'The standalone sign-in changed during startup. Select the saved account again.'],
    ['No prepared account runtime', 'No account launch was prepared. Run Enable Integration or select the saved account again.'],
    ['The Switchboard startup broker did not become ready', 'The VS Code startup broker did not become ready. Reload this window.'],
    ['The selected sign-in could not be prepared safely', 'The selected sign-in could not be prepared safely. Open Diagnostics or use Reconnect Account if you were signed out.'],
    ['Another VS Code window owns', 'Another VS Code window currently owns the managed backend.'],
    ['The previous launcher is still exiting', 'The previous Codex launcher has not exited yet.'],
    ['Another managed Codex backend is still running', 'The managed launcher is still running; its recovery cache was retained.'],
    ['Backend lock still belongs', 'A live process still owns the backend lock; the recovery cache was retained.'],
    ['Runtime ownership is invalid', 'Runtime ownership could not be validated; its cache was retained.'],
    ['Could not apply private Windows directory permissions', 'Windows could not apply private storage permissions.'],
    ['Saved sign-in is unavailable', 'The selected sign-in is unavailable from VS Code SecretStorage. Run Reconnect Account.'],
    ['Saved account identity does not match', 'The selected saved account failed its identity check.'],
    ['Codex changed accounts inside this session', 'The runtime account differs from its saved profile; both were retained.'],
    ['Another Switchboard operation owns the lock', 'Another operation or an exited operation lock needs recovery.'],
    ['A history indexing runtime needs recovery', 'An interrupted history indexing runtime needs recovery.'],
  ];
  const known = reasons.find(([prefix]) => message.startsWith(prefix));
  if (known) return known[1];
  if (['ENOENT', 'EACCES', 'EPERM', 'EBUSY', 'EEXIST', 'ETIMEDOUT'].includes(error?.code)) return `A local operation failed (${error.code}); recovery data was retained.`;
  return 'An unexpected startup or recovery error occurred; recovery data was retained.';
}
module.exports = { failureReason };
