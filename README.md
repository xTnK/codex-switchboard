# Codex Switchboard

A small, dependency-free VS Code companion for switching your own Codex accounts while retaining one local conversation history.

**Status: experimental v0.2.1.** Automated tests and offline native-launcher checks are included. Windows acceptance testing has also exercised two real accounts, model replies through the Codex interface, shared-chat continuation, reloads, a cold start, and persistent sandbox setup. This does not certify subscription entitlements or other platforms. This is independent software, not an OpenAI product or endorsement.

## What it does

- Adds accounts through the **official Codex browser login**. No password form, token-pasting form, custom OAuth implementation, or API-key substitution.
- Stores inactive sign-ins in **VS Code SecretStorage**, not JSON profile files or Settings Sync.
- Uses the stable canonical Codex home for sandbox setup, configuration and history. The official Codex binary handles token refresh; Switchboard saves the latest credential cache before switching.
- Shares local sessions and the native SQLite store across accounts, including account-filtered history lists and searches.
- Waits for an idle backend, closes it through stdin EOF, saves its refreshed credentials, prepares the chosen account, and reloads VS Code.
- Imports other local Codex histories with a preview, content comparison, pre-change backups, and a write-ahead journal. On Windows, checks recent Defender event metadata before preview and again before applying changes; skips recently flagged paths and thread IDs.
- Restores your previous `chatgpt.cliExecutable` setting when integration is disabled.
- On Windows, refreshes open VS Code webviews once after the managed backend becomes idle to reconnect a blank restored Codex pane. This also refreshes other open webviews; disable `codexSwitchboard.refreshWebviewsOnStartup` to opt out. Active turns, approvals and sandbox setup skip this recovery.

There are **no runtime or development npm dependencies**, extension-authored outbound HTTP calls, telemetry, token exports, automatic account rotation, or bundled third-party binaries. The Node `net` module is used only for a local named pipe/Unix socket, never a TCP listener. Official Codex still makes its normal network requests.

## Install

Requires desktop VS Code 1.96+, the official OpenAI Codex extension, and an available VS Code SecretStorage backend. The default supported setup is a **single local VS Code window on native Windows**. The same source includes macOS/Linux paths and CI coverage, but their real Codex integrations are not manually certified. Remote SSH/WSL/containers, the Codex desktop app, and simultaneous unmanaged CLI clients are outside v0.2 support.

1. Download `codex-switchboard-0.2.1.vsix` and its SHA-256 file from [Releases](https://github.com/xTnK/codex-switchboard/releases), or build the package yourself.
2. In VS Code, run **Extensions: Install from VSIX** and select the package. Installation alone does not replace your Codex executable or import credentials.
3. Run **Codex Switchboard: Add Account (Browser Login)** for each account. Give each a nickname and complete the official browser sign-in. A temporary terminal runs only `codex login`.
4. Finish current Codex work and close other Codex clients/backends. Keep the VS Code window containing Switchboard open; its original backend exits normally during the reload.
5. Run **Codex Switchboard: Enable Integration**. The window reloads using the selected account.
6. Use the account label in the status bar or **Codex Switchboard: Switch Account**. The switch waits for work to finish and reloads the window; open a conversation from Codex history if its tab is not restored automatically.

Finish detached/background commands before switching; their lifetime is not guaranteed across a backend reload.

Startup restores the last account you selected, including when a runtime cache needs to be recreated. It does not automatically choose another account based on subscription or quota. A stale cached selection is reconciled with the saved choice. Reloading the same account keeps its existing refreshed native cache in place. If the saved profile is missing, choose an account explicitly rather than silently falling back to another one.

An optional **Save Existing Codex Sign-in** command reads the existing file-based `auth.json` into SecretStorage. It cannot import an OS-keyring-only sign-in. Browser login is preferred: reusing a copied refresh token concurrently in the original client can invalidate one of the copies. Enabling integration explicitly authorizes switching the canonical active `auth.json`. The prior cache is backed up in SecretStorage before the first write and restored on Disable, using its latest accepted credentials if that same account was used.

Use only accounts you are authorized to use. Two subscriptions do not merge billing, create an official pooled quota, or guarantee additional usable capacity. Switchboard does not bypass device, workspace, subscription, or usage restrictions.

## Credential handling

Inactive credential JSON and the optional official `cap_sid`/`installation_id` artifacts are stored through the VS Code `SecretStorage` API. They are encrypted according to VS Code's platform implementation; the extension does not implement its own encryption or synchronize secrets. Official installation identifiers are retained across switches rather than regenerated. Local profile metadata contains only a UUID, your nickname, and a hash used to detect account mismatches.

The model backend always uses the canonical Codex home, including its normal `auth.json`. Before changing the active cache, the broker checks its launch ownership and selected profile. The launcher waits for other native Codex clients to close. An encrypted original-cache backup must succeed first. Cache writes use private same-volume staging and atomic replacement. An authenticated local broker returns readiness only; credentials never travel over the pipe.

Windows staging/storage directories receive explicit ACLs for the current user, SYSTEM and local Administrators; Unix uses `0700` directories and `0600` files. Existing sandbox-directory permissions are preserved. The active file is a standard plaintext native Codex cache, protected at write time. Native Codex owns subsequent refresh writes. This does not protect against malware running as your user, administrators, or a compromised VS Code host.

The extension serializes SecretStorage writes and checks account identity before updating a saved profile. A crash retains the canonical cache, original backup and journal for recovery. Recovery never deletes the canonical home or its sandbox/history. Older v0.1 temporary runtimes are saved before their owned directories are removed. Never share credentials, extension storage, full Codex homes, or history backups.

Account labels do not prove which account the server will accept. Parsed JWT identity is used only to prevent local profile mix-ups. OpenAI's official login and backend perform authentication.

## Antivirus alerts in conversation transcripts

A `.jsonl` under `sessions/` is a transcript written by official Codex, not the Switchboard executable. Defender may quarantine it, and continuing that same chat can recreate it. A filename or a clean scan of the extension cannot establish whether a transcript detection is a false positive. Leave the detection protected, review Windows Security → Protection history, and start a new chat rather than continuing the flagged one. Switchboard does not edit or encode transcript contents to evade detection, restore quarantined files, change antivirus settings, or upload private logs.

**Show Diagnostics** reads only recent local Defender event metadata and reports affected transcript counts. History import skips affected paths and logical thread IDs, including renamed copies in another home, and rechecks before writing. If Windows event history is unavailable or incomplete, import stops; account switching remains independent of transcript scanning. The check covers retained Defender events from the last seven days, not other antivirus products or a full malware scan. [Microsoft’s review portal](https://www.microsoft.com/en-us/wdsi/filesubmission) can assess suspected misclassification; private conversations should not be uploaded without reviewing their contents.

## Shared conversations and history import

Both accounts use the same canonical home and native SQLite store. Inactive saved credentials remain separate; the native active cache changes when you switch. `thread/list` and `thread/search` requests have `currentAccountOnly` set to `false`; provider, project, source, archive and other filters are preserved. Switching accounts therefore intentionally exposes the same local history. Continuing a chat sends its relevant context to OpenAI under the selected account. Do not combine personal and employer/client history without authorization.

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

Configuration and Windows sandbox state stay in the canonical home. Native configuration writes persist normally across account switches and restarts. Sandbox, approval, model, provider and workspace restrictions are not overridden.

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

**Upgrade from any v0.1 release:** finish current work, Disable Integration, install v0.2.1, reload VS Code, then Enable Integration and review the new active-cache confirmation. Saved profiles are retained. Installing a VSIX alone does not update the older generated launcher. v0.2 refuses to silently migrate an enabled old integration. The 0.2.1 diagnostics/import update is compatible with the 0.2.0 launcher and does not require another integration migration.


## Source review

- [Credential validation and vault](src/auth.js)
- [Stable active cache and encrypted original backup](src/shared-auth.js)
- [Authenticated local startup broker](src/broker.js)
- [Windows ACLs, files and ownership](src/files.js)
- [Official process lifecycle and shared-history routing](src/bridge.js)
- [Local control capability](src/transport.js)
- [History reconciliation](src/history.js)
- [Extension commands](src/extension.js)
- [Security model](SECURITY.md)

This implementation was written independently for this repository. Community switchers were reviewed for feasibility; their implementation files were not copied or imported. Protocol behavior was checked against the installed Codex executable, its generated schema, and [OpenAI's app-server documentation](https://learn.chatgpt.com/docs/app-server). The [SecretStorage API](https://code.visualstudio.com/api/references/vscode-api#SecretStorage) and [official Codex authentication documentation](https://learn.chatgpt.com/docs/auth) describe the underlying platform mechanisms.

MIT licensed. Contributions should include tests for credential, process-lifecycle, or history changes and must never include real account data.
