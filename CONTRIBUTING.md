# Contributing

Use Node 20+ and Python 3. There are no npm dependencies to install.

Run `npm run check`, `npm test` and `npm run package`. Credential or history changes need a test for both successful behavior and failure/recovery. Run the optional native protocol smoke test against a trusted official Codex binary when modifying the protocol or index behavior.

Keep runtime dependencies at zero unless the security/design tradeoff is explicitly reviewed. Never add telemetry, automatic token export, password capture, quota bypass, raw credential logging, or network token refresh code. Keep operating-system credential protection and source-readable builds.

Do not include real `auth.json`, account snapshots, conversations, environment dumps, capability nonces, or databases in commits, issues, screenshots or CI artifacts. Test fixtures must be synthetic.

Changes should describe the concrete user behavior and relevant validation. Clearly distinguish automated tests from real-account acceptance. Read [SECURITY.md](SECURITY.md) before working on credential or filesystem code.
