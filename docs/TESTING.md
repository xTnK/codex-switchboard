# Verification and manual acceptance

## Automated

`npm run check` checks syntax, rejects non-built-in runtime imports (apart from VS Code), rejects outbound HTTP/TLS/UDP code in runtime modules, and enforces a dependency-free package manifest. This static policy is a guardrail, not a security audit.

`npm test` covers SecretStorage separation, identity mismatches, token-refresh persistence, storage failure, serialized writes, A → B switch state, single-window ownership, IPC capabilities, process shutdown, active-turn/approval refusal, source/destination import races, prefix merge, conflicts, malformed files, path ownership, and shared-state cleanup. Test tokens are synthesized dummy strings at runtime.

`node scripts/verify-codex.js <absolute executable>` uses a temporary unauthenticated Codex home with external traffic directed to a denied localhost proxy. It checks the real native protocol without starting model turns. On Windows the expected validated baseline is official extension **26.1120.41243**, Codex CLI **0.171.0-alpha.13.2**. A passing protocol test does not establish browser-OAuth or real-account compatibility.

`node scripts/verify-launcher.js <absolute Codex executable> <absolute Code executable>` additionally covers the complete compiled Windows launcher → Electron/Node bridge → official native backend chain. It expects initialize/account/config replies before stdin EOF and verifies the backend's actual launching-host PID. Only the temporary harness skips the unrelated-Codex-process scan, so it can run alongside an existing user session. It never changes production configuration or uses real credentials.

`node scripts/verify-stable-home.js <absolute Codex executable> <absolute Code executable>` exercises the production v3 launcher/broker path with a separate native app-server kept running, synthetic accounts, unchanged standalone auth, configuration writes, stable sandbox readiness and shared history. It uses no process-scan bypass. Workspace discovery requires live authentication in newer native builds, so this offline check verifies applied cache identity rather than claiming synthetic accounts authenticate.

`python scripts/package.py` builds a deterministic VSIX. Re-run it and compare the SHA-256, inspect the archive allowlist, and install it into an isolated VS Code profile before using real accounts.

`integration/vscode-host.js` exports a VS Code extension-host test entrypoint. Launch desktop VS Code with an empty `--user-data-dir`, an empty `--extensions-dir`, this repository as `--extensionDevelopmentPath`, and that file as `--extensionTestsPath`. It verifies activation, command registration, diagnostics and that activation alone does not change `chatgpt.cliExecutable`. Never point this test at your working profile.

## Windows acceptance results — 2026-12-07

Tested with VS Code **1.149.0**, the official Codex extension **26.1201.41126**, and its CLI **0.174.0-alpha.17**. The disposable profile used native VS Code SecretStorage and an empty project. No private work histories or real credentials are included in this repository.

| Check | Observed result |
|---|---|
| Two saved real sign-ins | Both decrypted through VS Code SecretStorage; native account identities matched the selected profiles |
| Native Main → Second → Main | Authenticated limits and minimal model replies succeeded; the same native transcript continued across accounts |
| Main Reload Window | New extension host, selected account retained, usable Codex form without reselecting an account |
| GUI switch to Second | New backend and matching native identity; usable Codex form |
| GUI model turn with Second | Actual assistant reply completed in the Codex pane |
| Second Reload Window | Selected account retained and usable pane |
| GUI return to Main | Prior Second conversation remained available in history |
| Continue that conversation with Main | Actual assistant reply appended to the same transcript, preserving Second’s reply |
| Full close and cold start with Main | New application/host, Main retained, usable pane |
| Windows setup | Official setup completed in the stable test home; the prompt stayed absent through reloads, switching and cold start |

The official pane did not automatically reopen its previously selected chat after reload; opening it from shared history worked. One account’s freshly issued credentials still reported Free even though its owner had purchased a trial offer; real Codex model calls worked. These tests do not establish Plus billing, model entitlements, or pooled quotas.

The active working conversation stayed in its separate home. Only the disposable fixture excluded that known unrelated backend from its process scan; production still refuses concurrent native clients. Real-account acceptance did not bypass the production credential, identity, busy-turn or backend-ownership checks. Refreshed credentials were preserved through the original profile’s SecretStorage API. The private fixture and its local reports are excluded from Git and the VSIX.

The Windows frontend occasionally remained in its startup placeholder despite successful native initialization. VS Code’s Reload Webviews command recovered it; startup recovery now performs that command once after stable idle. The command affects all open webviews, is configurable, and skips active work. Treat this as a compatibility workaround for the official extension’s restored-view behavior, not a public integration contract.

## v0.3 coexistence acceptance — 2026-12-12

80 automated tests pass on the local Windows machine. The production launcher smoke
passed against CLI 0.171.0-alpha.13.2 and 0.177.3 without process-scan bypasses,
including private-home user-config writes. Regression tests cover preservation of
standalone credentials, same-account native-cache reuse, private cache persistence
and cleanup failures, changed standalone sign-ins, detached-setting repair, legacy
backup handling, and concurrent configuration edits.

Two real saved accounts completed Main → Second → Main model replies in one native
conversation while the user's existing standalone CLI and working VS Code backend
remained running. The normal-home account identity stayed unchanged. The disposable
VS Code profile also passed Main reload, switch to Second, Second reload, return to
Main, and cold startup; both selected identities matched the native cache and the
Windows setup prompt stayed absent. A read-only native sandbox command also completed successfully under the private Second account home. Observed UI readiness was about 9–12 seconds.
Only the disposable fixture adds observers; no process guards or identity checks
were bypassed. Source, fixtures, credentials and private reports remain separate.
These results do not certify multi-window managed use or all macOS/Linux behavior.

## 0.2.1 transcript-protection checks

Regression tests use harmless synthetic transcript data and injected Defender metadata. They cover scoping and Windows path case, copied thread identities after quarantine, skipping flagged bodies before reads, changes after preview, unavailable or truncated event history, and files disappearing during stat. The actual local read-only event query was also exercised successfully without opening the affected transcript. No live malware samples or antivirus exceptions are used. Account-switch/runtime code is unchanged from the v0.2.0 real-account acceptance above.

## Open-source implementation review

Reviewed selected lifecycle/shared-history files from [Codex Account Profiles at af36747](https://github.com/tahaluh/codex-account-profiles/tree/af36747cb9854fcd5278da860d381a0ed60fba0d): `src/switchState.ts`, `src/nativeLauncher.ts`, `src/codexClient.ts`, `bin/turn-lifecycle.js`, `bin/conversation-state.js`, and `bin/shared-home.js`. The comparison covered correlating switch results, busy-turn tracking, and per-account versus canonical state. No implementation files were copied or executed. This was a targeted source review, not a security audit of that project; its credential storage/refresh/export facilities were not adopted.

## Real-account acceptance checklist

Use two accounts you own and a disposable project. Back up your Codex home. Never commit, export publicly, or attach the real sign-ins to a test report.

1. Add account A and account B through their official browser flows. Confirm profile metadata contains no token material and no unfinished login directories remain after success.
2. Enable integration, create a chat with A, finish the turn, switch to B, reopen that chat and continue it. Switch back to A. Check that all turns remain and new work is billed to the selected account.
3. Verify that the official extension's model list, approvals, sandbox and provider settings are preserved. Check user config writes persist across a switch and that working-directory/project filters behave normally.
4. Leave a turn/tool/approval active and initiate switching. Cancel once; the selected account must stay unchanged. Retry after completion; no tool should be killed mid-operation.
5. Wait for a genuine OAuth refresh. Switch away and back; confirm the latest saved session is accepted without a browser login.
6. Close/reload VS Code during an idle session, then verify recovery persists the final cache before cleanup. Repeat with SecretStorage unavailable; the runtime must be retained and the error visible.
7. Open a second window. It must not claim the first window's runtime or overwrite its tokens. Close it, and verify the original window continues normally.
8. Import a backed-up legacy JSONL history containing unique, identical, longer-prefix, older-prefix and divergent conversations. Verify the preview and backup journal, native history visibility, archive state and idempotent retry.
9. Disable integration. Confirm the previous executable override is restored and shared conversations remain. Remove saved profiles separately to delete SecretStorage entries.

Also test real sign-in on Linux/macOS before claiming support there. Remote workspaces, multi-window concurrency, attachment migration and cross-device history sync require separate designs and acceptance tests.
