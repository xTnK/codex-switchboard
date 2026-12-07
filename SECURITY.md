# Security model

## Scope

Switchboard is a local account manager. Its trusted computing base includes VS Code and its SecretStorage backend, the operating system, Node built-ins, the selected official Codex binary, and all code running with the user's privileges. It does not isolate mutually untrusted accounts or protect against same-user malware or administrators.

Zero dependencies reduces the supply-chain surface; it does not prove the code is secure. This project has not received an independent security audit.

## Invariants

1. Passwords are never requested, stored, forwarded, or logged.
2. Browser OAuth and refresh are delegated to official Codex. The extension has no HTTP client, custom token endpoint, or quota API.
3. Inactive account credentials use VS Code SecretStorage, never `globalState`, settings, JSON profile stores, or Settings Sync.
4. Active credentials use the canonical native cache. Inactive profiles and the original-cache backup use SecretStorage. Backup success precedes any active-cache replacement.
5. User-supplied nicknames, file names, IDs, and workspace settings cannot become shell commands. Codex launches use `spawn`/`execFile` without a shell. Windows uses a locally compiled C# launcher with `UseShellExecute=false` and CRT argument quoting; Unix uses a fixed quoted `exec` launcher.
6. Enable explicitly authorizes replacing canonical `auth.json` after the old backend exits. Disable restores the encrypted original-cache backup. Reusing a login concurrently elsewhere is unsupported.
7. A live managed turn, outstanding protocol request, or approval blocks a switch. Switchboard never kills an unrelated process and does not force-stop a busy tool.
8. Local control uses a random 256-bit capability, bounded messages, and a local named pipe/Unix socket. No TCP listener exists. A same-user attacker can read the capability; this is outside the threat boundary.
9. History import rejects symbolic-link traversal and non-UUID identities, checks the preview against current hashes, journals changes, and retains divergent copies. It never modifies source history or authentication files.
10. Windows history imports consult recent local Defender event metadata. Flagged paths and thread IDs are skipped; unavailable/incomplete metadata blocks import. This does not classify false positives or replace antivirus scanning.
11. No telemetry, token exports, automated quota rotation, remote configuration, runtime package downloads, or dynamic code evaluation is included.

## Known limits

- Windows ACLs permit the current user, SYSTEM and Administrators. Existing inherited and explicit broad grants are replaced. File `chmod` alone would be insufficient on Windows; an ACL-update failure aborts creation.
- SecretStorage depends on VS Code/platform key storage. Do not assume stronger guarantees than that platform provides.
- The canonical native cache and exceptional login/legacy runtimes contain plaintext credentials. Diagnostics assists recovery; backups of the home may include those caches. v2 recovery never deletes the canonical home.
- Shared histories intentionally cross the selected accounts' local visibility boundary. Cloud ownership, attachments, managed workspace policy, and model access are not transferred.
- SQLite and JSONL history are evolving private implementation details. Backups cannot make an unsupported schema compatible. Paginated-only history migration is deliberately not attempted.
- `chatgpt.cliExecutable` is a development hook. A version string is a compatibility check, not proof that an executable is genuine. Use a trusted official installation.
- One managed local VS Code window is supported. Other native Codex processes must be closed at startup/import. Starting unmanaged clients later can violate this operational assumption.
- Windows startup view recovery invokes VS Code’s Reload Webviews command once after stable idle; it affects other open webviews too and can be disabled. If the bridge reports an active turn, approval, or sandbox setup, recovery is skipped. It does not stop the native backend.
- Finish background commands before switching. The bridge observes active turns, requests and approvals; detached jobs outside that lifecycle are not guaranteed to survive a backend reload.
- No release can promise that two paid accounts are permitted on a device or combine their quotas. Service restrictions remain enforced by OpenAI.

## Antivirus detections in chat transcripts

Defender event checks read local metadata only. They neither open affected chat bodies nor upload samples. Imports do not restore recently detected transcripts from cached previews or another home. Metadata coverage is bounded to retained events from the last seven days; other antivirus products are not queried. A detection arriving after the final check can still race a filesystem write; normal antivirus enforcement remains active, and Switchboard does not retry around quarantine.

Official Codex owns ordinary transcript writes. Continuing a quarantined conversation can recreate the same file even when Switchboard does not import anything. Start a fresh chat and use Microsoft's review process for a suspected false positive. Do not treat a clean scan of the VSIX as clearance for a separately flagged transcript. No detection suppression, exclusion, automatic restore, or content obfuscation is included.

## Reporting

Use GitHub's private vulnerability reporting when enabled on this repository. Do not put credentials, `auth.json`, full Codex homes, private transcripts, capability nonces, or raw native protocol logs in public issues. If private reporting is unavailable, open a minimal issue asking for a private reporting channel without exploit details or account data.

## Review checklist

Review every change to credential caching, SecretStorage keys, directory ACLs, process lifecycle, generated launcher quoting, IPC authentication, and import reconciliation. Run syntax/policy checks and tests. Inspect the packaged VSIX source and compare its published SHA-256. Never test with committed real tokens.
