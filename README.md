# Codex Switchboard

A small, dependency-free VS Code companion for switching your own Codex accounts while retaining one local conversation history.

**Status: experimental v0.3.1.** Automated tests and offline native-launcher checks are included. Windows acceptance testing has also exercised two real accounts, model replies through the Codex interface, shared-chat continuation, reloads, a cold start, and persistent sandbox setup. This does not certify subscription entitlements or other platforms. This is independent software, not an OpenAI product or endorsement.

## What it does

- Adds accounts through the **official Codex browser login**. No password form, token-pasting form, custom OAuth implementation, or API-key substitution.
- Stores inactive sign-ins in **VS Code SecretStorage**, not JSON profile files or Settings Sync.
- Uses the normal native home for its matching account and permanent private homes for other saved accounts, sharing sandbox setup, configuration and history. The official Codex binary handles token refresh; Switchboard saves the latest credential cache before switching.
- Shares local sessions and the native SQLite store across accounts, including account-filtered history lists and searches.
- Waits for an idle backend, closes it through stdin EOF, saves its refreshed credentials, prepares the chosen account, and reloads VS Code.
- Imports other local Codex histories with a preview, content comparison, pre-change backups, and a write-ahead journal. On Windows, checks recent Defender event metadata before preview and again before applying changes; skips recently flagged paths and thread IDs.
- Restores your previous `chatgpt.cliExecutable` setting when integration is disabled.
- On Windows, refreshes open VS Code webviews once after the managed backend becomes idle to reconnect a blank restored Codex pane. This also refreshes other open webviews; disable `codexSwitchboard.refreshWebviewsOnStartup` to opt out. Active turns, approvals and sandbox setup skip this recovery.

There are **no runtime or development npm dependencies**, extension-authored outbound HTTP calls, telemetry, token exports, automatic account rotation, or bundled third-party binaries. The Node `net` module is used only for a local named pipe/Unix socket, never a TCP listener. Official Codex still makes its normal network requests.

## Install

Requires desktop VS Code 1.96+, the official OpenAI Codex extension, and an available VS Code SecretStorage backend. The default supported setup is a **single local VS Code window on native Windows**. The same source includes macOS/Linux paths and CI coverage, but their real Codex integrations are not manually certified. Standalone native Codex CLI processes may remain running. Multiple managed VS Code windows, remote SSH/WSL/containers and the Codex desktop app remain outside the tested scope.

1. Download `codex-switchboard-0.3.1.vsix` and its SHA-256 file from [Releases](https://github.com/xTnK/codex-switchboard/releases), or build the package yourself.
2. In VS Code, run **Extensions: Install from VSIX** and select the package. Installation alone does not replace your Codex executable or import credentials.
3. Run **Codex Switchboard: Add Account (Browser Login)** for each account. Give each a nickname and complete the official browser sign-in. A temporary terminal runs only `codex login`.
4. Finish work in this VS Code pane. Standalone Codex processes can keep running; Switchboard stops only its own managed backend.
5. Run **Codex Switchboard: Enable Integration**. The window reloads using the selected account.
6. Use the account label in the status bar or **Codex Switchboard: Switch Account**. The switch waits for work to finish and reloads the window; open a conversation from Codex history if its tab is not restored automatically.

Finish detached/background commands before switching; their lifetime is not guaranteed across a backend reload.

If OpenAI signs you out, run **Codex Switchboard: Reconnect Account** from the Command Palette. Choose any saved profile and complete the browser sign-in with its original ChatGPT account and workspace. The profile keeps its name and history. Reconnecting the selected account reloads the managed VS Code window after the backend is idle. For an inactive account, the new sign-in takes effect the next time you switch to it. A reconnected profile uses its fresh browser session in a private home, even if the standalone CLI has the same account signed in.

Startup restores the last account you selected, including when a runtime cache needs to be recreated. It does not automatically choose another account based on subscription or quota. A stale cached selection is reconciled with the saved choice. Reloading the same account keeps its existing refreshed native cache in place. If the saved profile is missing, choose an account explicitly rather than silently falling back to another one.

An optional **Save Existing Codex Sign-in** command reads the normal file-based `auth.json` into SecretStorage. A matching normal-home account reuses that exact native cache instead of cloning refresh tokens. Other saved browser logins use permanent private homes. Switching never replaces the normal-home sign-in, so a standalone CLI stays on its account. Do not point standalone clients at Switchboard's private `.switchboard-profiles` directories or manually copy refresh-token caches between installations. Signing out or changing the normal-home account affects clients sharing that home; Switchboard detects identity mismatches before updating a saved profile.

Use only accounts you are authorized to use. Two subscriptions do not merge billing, create an official pooled quota, or guarantee additional usable capacity. Switchboard does not bypass device, workspace, subscription, or usage restrictions.

## Credential handling

Inactive credential JSON and the optional official `cap_sid`/`installation_id` artifacts are stored through the VS Code `SecretStorage` API. They are encrypted according to VS Code's platform implementation; the extension does not implement its own encryption or synchronize secrets. Official installation identifiers are retained across switches rather than regenerated. Local profile metadata contains only a UUID, your nickname, and a hash used to detect account mismatches.

The native home is chosen before launch: reuse the normal home when its account matches the selected profile; otherwise use `<shared home>/.switchboard-profiles/<profile UUID>/`. These directories persist across switches. Conversations and SQLite storage are shared; existing Windows sandbox directories are linked without changing their ACLs. The authenticated broker validates profile, home, selection and live backend ownership before preparing credentials. It returns readiness only, never tokens.

Windows staging/storage directories receive explicit ACLs for the current user, SYSTEM and local Administrators; Unix uses `0700` directories and `0600` files. Existing sandbox-directory permissions are preserved. The active file is a standard plaintext native Codex cache, protected at write time. Native Codex owns subsequent refresh writes. This does not protect against malware running as your user, administrators, or a compromised VS Code host.

The extension serializes SecretStorage writes and checks account identity before updating a saved profile. On clean backend exit, the final private cache is saved to SecretStorage before its auth files are removed. A crash or storage failure retains that private cache for recovery. Recovery never deletes the normal home, permanent profile homes or sandbox/history. Older v0.1 temporary runtimes are saved before their owned directories are removed. Never share credentials, extension storage, full Codex homes, or history backups.

Account labels do not prove which account the server will accept. Parsed JWT identity is used only to prevent local profile mix-ups. OpenAI's official login and backend perform authentication.

## Antivirus alerts in conversation transcripts

A `.jsonl` under `sessions/` is a transcript written by official Codex, not the Switchboard executable. Defender may quarantine it, and continuing that same chat can recreate it. A filename or a clean scan of the extension cannot establish whether a transcript detection is a false positive. Leave the detection protected, review Windows Security → Protection history, and start a new chat rather than continuing the flagged one. Switchboard does not edit or encode transcript contents to evade detection, restore quarantined files, change antivirus settings, or upload private logs.

**Show Diagnostics** reads only recent local Defender event metadata and reports affected transcript counts. History import skips affected paths and logical thread IDs, including renamed copies in another home, and rechecks before writing. If Windows event history is unavailable or incomplete, import stops; account switching remains independent of transcript scanning. The check covers retained Defender events from the last seven days, not other antivirus products or a full malware scan. [Microsoft’s review portal](https://www.microsoft.com/en-us/wdsi/filesubmission) can assess suspected misclassification; private conversations should not be uploaded without reviewing their contents.

## Shared conversations and history import

Both accounts share local session directories and the native SQLite store. The normal-home sign-in is retained; other accounts use their own permanent native homes. `thread/list` and `thread/search` requests have `currentAccountOnly` set to `false`; provider, project, source, archive and other filters are preserved. Switching accounts therefore intentionally exposes the same local history. Continuing a chat sends its relevant context to OpenAI under the selected account. Do not combine personal and employer/client history without authorization.

For histories already created in separate physical Codex homes, run **Import Conversation History** and select the other home. Close all other Codex clients first. The source is never modified.

| Incoming transcript | Behavior |
|---|---|
| New thread ID | Copy into the shared home and ask official Codex to index it |
| Same events | Skip duplicate content |
| Extends the existing event sequence | Back up the current transcript, then keep the longer sequence |
| Earlier prefix of the existing transcript | Keep the existing, longer sequence |
| Divergent content or ambiguous duplicate ID | Preserve the incoming copy separately; do not overwrite the existing chat |
| Invalid JSON, invalid identity, or over-size file | Report and skip |

File modification times do not decide which conversation wins. Prefix comparison normalizes JSON property order. Conflicting copies, original transcripts, and a journal live in `.switchboard-imports/<batch UUID>/`. Conflicts are preserved artifacts, not automatically inserted into the active history with fabricated identities. Native SQLite is updated through Codex's metadata-read protocol without account credentials or starting a model turn; Switchboard never patches database rows itself. Imported archived conversations retain their archive state.

Import is **not one atomic database transaction**. If indexing fails, imported transcripts, backups, and an `incomplete` journal remain. Run the import again after resolving the issue to retry indexing. Do not restore a backup over a conversation continued after the import. A failed or interrupted import can require manual recovery using its manifest; see [recovery guidance](docs/RECOVERY.md).

Imports are bounded to 64 MiB per transcript, 128 MiB of scanned transcripts per home, and 10,000 files per home. There is no cloud-account merge, cross-device sync, provider metadata rewrite, attachment migration, or automatic import of the newer paginated-history SQLite databases. Existing paginated history in the shared home remains shared; importing another installation's paginated-only history is not supported.

## Configuration and recovery

`codexSwitchboard.sharedHome` and `codexSwitchboard.cliPath` are **user/machine settings**. Workspace values are ignored. Default shared home: `CODEX_HOME` or `~/.codex`. Default executable: the native binary bundled by `openai.chatgpt`. Do not change either setting with integration enabled.

Configuration stays in the canonical home. For a private home, writes apply through its native user-config path and publish back to the canonical file with a concurrent-change check. Existing Windows sandbox setup is shared through directory links. If no setup exists yet, complete official setup once; profile directories are retained across restarts. Sandbox, approval, model, provider and workspace restrictions are not overridden.

Integration uses the development-only `chatgpt.cliExecutable` hook. Codex updates can break this contract. **Disable Integration** is the normal uninstall path. If the extension fails to load, remove only its own `chatgpt.cliExecutable` override in user settings, then reload VS Code. Do not delete a retained runtime until its refreshed credential cache has been recovered or you are prepared to sign in again.

## Build and verify

Requires Node 20+ and Python 3. No `npm install` is needed.

```sh
npm run check
npm test
npm run package
```

The VSIX is written to `dist/` with a SHA-256 sidecar. Packaging uses only Python's standard library, an explicit file allowlist, and fixed ZIP timestamps. It packages readable source directly, without transpilation, minification, install hooks, or downloaded code. At Enable time, Windows builds the included small C# launcher using the system .NET Framework compiler; it never sends Codex arguments through `cmd.exe`. No precompiled executable is bundled. Unix uses a quoted `exec` launcher. The reviewed runtime source is copied to private extension storage so removal of an older extension directory cannot strand the launcher.

An additional offline smoke test uses the exact installed official Codex binary, temporary synthetic history, no user auth, and a localhost-denied proxy:

```sh
node scripts/verify-codex.js /absolute/path/to/codex
```

It checks native initialization, imported-thread resume, shared index visibility, archive, unarchive and re-resume, without model turns. See [manual acceptance tests](docs/TESTING.md) for the real-account checks that remain necessary.

The full interactive launcher check keeps stdin open while verifying native JSON-RPC replies and host ownership:

```sh
node scripts/verify-launcher.js /absolute/path/to/codex /absolute/path/to/Code
```

The stable-home native smoke test additionally checks the v2 broker, applied account identity, unchanged sandbox readiness, history and original-cache restoration with synthetic accounts:

```sh
node scripts/verify-stable-home.js /absolute/path/to/codex /absolute/path/to/Code
```

**Upgrade from v0.1/v0.2, or repair a removed executable setting:** install v0.3.1, reload VS Code, and run **Enable Integration** after current pane work finishes. Existing profiles are retained. This rebuilds the copied launcher and repairs the setting even if old metadata says enabled. v0.3 Disable removes the executable override without restoring an old v0.2 cache over the standalone sign-in; the encrypted legacy backup is retained for manual recovery. An existing v0.3.0 launcher works with v0.3.1 after a window reload.

## Source review

- [Credential validation and vault](src/auth.js)
- [Concurrent native account homes](src/concurrent-auth.js)
- [Legacy v0.2 cache recovery](src/shared-auth.js)
- [Authenticated local startup broker](src/broker.js)
- [Windows ACLs, files and ownership](src/files.js)
- [Official process lifecycle and shared-history routing](src/bridge.js)
- [Local control capability](src/transport.js)
- [History reconciliation](src/history.js)
- [Extension commands](src/extension.js)
- [Security model](SECURITY.md)

This implementation was written independently for this repository. Community switchers were reviewed for feasibility; their implementation files were not copied or imported. Protocol behavior was checked against the installed Codex executable, its generated schema, and [OpenAI's app-server documentation](https://learn.chatgpt.com/docs/app-server). The [SecretStorage API](https://code.visualstudio.com/api/references/vscode-api#SecretStorage) and [official Codex authentication documentation](https://learn.chatgpt.com/docs/auth) describe the underlying platform mechanisms.

MIT licensed. Contributions should include tests for credential, process-lifecycle, or history changes and must never include real account data.
