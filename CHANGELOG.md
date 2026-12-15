# Changelog

## 0.3.1

- Add **Reconnect Account** to repeat official browser sign-in for any saved profile while preserving its name, selection, and history.
- Reject a different account or workspace before replacing credentials. Bind native caches to the new login so expired sessions cannot overwrite it.
- Restart the selected account after successful reconnection. Save inactive account sign-ins for their next use.

## 0.3.0 — 2026-12-12

- Allow standalone native Codex processes during managed startup and account switches. Reuse a matching normal-home cache and isolate other accounts in permanent private homes, leaving the standalone sign-in unchanged.
- Share conversation storage and existing Windows sandbox setup; persist private credentials before clean cache removal. Keep history import exclusive.
- Repair removed executable settings and upgrade older generated launchers through Enable Integration; refresh executable discovery during prepared-host handoff.
- Retain safe launcher failure reasons in Diagnostics and correct signal-exit handling.
- Route private-home configuration writes through the native user-config path, serialize writes and reject conflicts with concurrent canonical edits.
- Add production-launcher coexistence tests without bypasses, credential-isolation tests and live-account acceptance checks.

## 0.2.1 — 2026-12-07

- Add read-only, bounded Windows Defender event checks for transcript detections, without opening chat bodies or changing antivirus settings.
- Skip recently flagged paths and thread IDs during history import, including copies from another home; revalidate security state before writes.
- Stop imports when Windows event metadata is unavailable or incomplete; keep account switching independent of history scans.
- Handle transcript removal between directory listing and stat without aborting the whole source scan.
- Explain quarantined active-chat logs in Diagnostics and recovery guidance. No automatic restore, exclusions, obfuscation, or private-log uploads.
- Add security-metadata and quarantine-race regression tests. The v0.2.0 launcher remains compatible.

## 0.2.0 — 2026-12-07

- Replace disposable model-backend homes with the canonical Codex home, preserving Windows sandbox setup, configuration, and physical rollout paths.
- Back up the original active cache in SecretStorage before account replacement; restore it on Disable with account identity and partial-write recovery checks.
- Start eagerly and prepare the selected profile through an authenticated local broker before native startup.
- Release host ownership through the broker lease after final persistence, allowing reload handoff even when the old Electron host lingers.
- Require explicit disable/re-enable of older generated launchers and explain the changed credential-cache behavior.
- Coordinate runtime preparation and launcher claiming under one operation lock.
- Keep blocking Windows launcher stream pumps on dedicated threads and retain the native cache when reloading the same account.
- Recover the restored Codex webview after stable native idle on Windows, with an opt-out and an active-work guard. VS Code’s command refreshes all open webviews.
- Add isolated native stable-home checks, real Windows acceptance results, and recovery regression tests.

## 0.1.2 — 2026-12-06

- Restore the saved last-selected account automatically when VS Code opens with missing runtime metadata.
- Replace a stale prepared account with the saved selection rather than launching whichever cached runtime remains.
- Wait for the previous extension host and launcher to finish their handoff before checking single-window ownership.
- Recover an exited backend lease when recreating a missing runtime; never materialize credentials while integration is disabled.
- Add regression coverage with Second listed first and Main saved as the last-selected account.

## 0.1.1 — 2026-12-05

- Fix Windows launcher buffering that prevented interactive app-server initialization until stdin closed.
- Bind launched backends to their actual current extension-host PID rather than the process that prepared a runtime before reload.
- Save enable state before changing the native executable setting, so automatic restarts see the committed integration state.
- Retain runtime metadata and credentials until a live launcher/lock has exited; preserve host identity during shutdown.
- Show safe startup reasons in Diagnostics even when runtime validation fails.
- Add an interactive native-launcher regression test and a complete Electron/bridge/official-Codex handshake smoke test.

## 0.1.0 — 2026-12-05

- Initial experimental, dependency-free VS Code extension.
- Official browser login, VS Code SecretStorage profiles, protected active caches and final refresh-token persistence.
- Manual account switching with busy-turn protection and window reload.
- Shared local conversation storage and account-independent history filters.
- Bounded legacy JSONL history import with prefix comparison, native indexing, backups and conflict preservation.
- Diagnostics, recovery guidance, reproducible VSIX packaging and automated tests.
