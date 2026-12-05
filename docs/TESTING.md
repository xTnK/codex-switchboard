# Verification and manual acceptance

## Automated

`npm run check` checks syntax, rejects non-built-in runtime imports (apart from VS Code), rejects outbound HTTP/TLS/UDP code in runtime modules, and enforces a dependency-free package manifest. This static policy is a guardrail, not a security audit.

`npm test` covers SecretStorage separation, identity mismatches, token-refresh persistence, storage failure, serialized writes, A → B switch state, single-window ownership, IPC capabilities, process shutdown, active-turn/approval refusal, source/destination import races, prefix merge, conflicts, malformed files, path ownership, and shared-state cleanup. Test tokens are synthesized dummy strings at runtime.

`node scripts/verify-codex.js <absolute executable>` uses a temporary unauthenticated Codex home with external traffic directed to a denied localhost proxy. It checks the real native protocol without starting model turns. On Windows the expected validated baseline is official extension **26.1120.41243**, Codex CLI **0.171.0-alpha.13.2**. A passing protocol test does not establish browser-OAuth or real-account compatibility.

`node scripts/verify-launcher.js <absolute Codex executable> <absolute Code executable>` additionally covers the complete compiled Windows launcher → Electron/Node bridge → official native backend chain. It expects initialize/account/config replies before stdin EOF and verifies the backend's actual launching-host PID. Only the temporary harness skips the unrelated-Codex-process scan, so it can run alongside an existing user session. It never changes production configuration or uses real credentials.

`python scripts/package.py` builds a deterministic VSIX. Re-run it and compare the SHA-256, inspect the archive allowlist, and install it into an isolated VS Code profile before using real accounts.

`integration/vscode-host.js` exports a VS Code extension-host test entrypoint. Launch desktop VS Code with an empty `--user-data-dir`, an empty `--extensions-dir`, this repository as `--extensionDevelopmentPath`, and that file as `--extensionTestsPath`. It verifies activation, command registration, diagnostics and that activation alone does not change `chatgpt.cliExecutable`. Never point this test at your working profile.

## Real-account acceptance (not yet performed for v0.1)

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
