# Changelog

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
