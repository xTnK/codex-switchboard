# Recovery

Start with **Codex Switchboard: Show Diagnostics**. It reports operational state without tokens, account emails, prompts, or environment variables.

If a saved account needs a fresh sign-in, run **Codex Switchboard: Reconnect Account** and complete browser login with the original account and workspace. Reconnection also works when the old encrypted credentials are missing or unreadable.

## Security software removed a transcript

Review Windows Security → Protection history and leave the file protected while the detection is unresolved. **Show Diagnostics** reports recent local Defender transcript alerts using event metadata, without opening chat contents. It does not determine whether a detection is a false positive.

If the affected thread is the current conversation, end it and start a fresh chat. Continuing it can cause official Codex to append to or recreate the same flagged transcript. Reloading VS Code and opening the same chat is not a remedy. Do not use import backups to reverse quarantine; imports skip recently flagged paths and thread identities, including renamed copies. Event checks cover retained detections from the last seven days. Other security products are outside this check.

The original chat may remain unavailable while quarantined; no history is silently rewritten or discarded to hide the detection. Microsoft's file-review process can assess a suspected false positive, but submitting a full transcript may disclose private content. Switchboard never uploads it automatically.

## Exited runtime

Choose **Recover** after the launcher has exited. Switchboard validates the runtime's profile identity, saves the final credential cache to SecretStorage, then removes exited metadata and the stale lock. v2/v3 never remove the normal home; v3 saves private credentials before removing only their auth files, retaining the profile home; legacy v0.1 cleanup removes only its owned temporary directory. If storage fails or the identity differs, the cache is retained. Sign in again if credentials were already invalidated; an old refresh token cannot be repaired locally.

## Interrupted indexing

Close the owned indexing process if it is still running. Diagnostics offers **Recover indexing** after the child exits. This runtime is credential-free; unexpected credential caches are retained for manual inspection. Then use **Switch Account** to prepare a fresh backend, or retry history import.

A PID in a lock is checked before recovery. Locks owned by a live unrelated process are not automatically broken. Diagnostics can recover an operation lock after its process has exited. A running process that has become unresponsive is not killed by the extension; close its window normally.

## Incomplete history import

Each import has `.switchboard-imports/<batch UUID>/manifest.json`:

- `files` records target paths, original backups, before/after hashes and whether the transcript copy completed.
- `conflicts` records divergent incoming copies preserved outside active history.
- `indexing` is `pending`, `incomplete`, or `complete`.

Imports are incremental; earlier copied conversations are not silently removed if a later one fails. Run the import again to retry native indexing. No raw SQLite rollback is performed.

For manual restoration, close all Codex clients and make a separate backup of the entire shared home first. Locate a thread by its UUID because native archive/unarchive can move its rollout. Compare its current content with `afterHash`; if it changed since import, keep both versions and do not overwrite it. Only restore a `before` backup when the current transcript is still the exact imported version and you intentionally want to undo that extension. Codex owns the index; let the official client rebuild/resume after restoration. Ask for help without attaching private transcripts if the schema cannot be read.

## Orphaned browser-login directory

An interrupted Add Account operation can leave a directory under the extension's private `logins/` folder. After the login terminal and Codex process have exited, remove that one directory if you intend to discard the unfinished sign-in. If the account was not successfully saved, complete a fresh official login. No account is added merely because a browser sign-in cache exists.

## Restore the official extension

Prefer **Disable Integration**, which saves credentials and restores the previous global executable setting. If Switchboard cannot activate, remove its own `chatgpt.cliExecutable` override from VS Code user settings and reload. The canonical cache remains on disk and the encrypted original-cache backup remains in SecretStorage. v0.3 Disable does not automatically restore a legacy v0.2 backup over an active standalone sign-in. That encrypted backup is retained for explicit manual recovery. Run Enable Integration to upgrade or repair a removed launcher setting. Do not remove saved profiles or extension storage until recovery is complete.
