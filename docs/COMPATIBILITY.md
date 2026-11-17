# Branding and compatibility

The maintained product is CodexWeb. Existing installation state is intentionally not renamed automatically. Inherited launchers and release workflows remain source artifacts, not current platform-support promises; see [support scope](SUPPORT.md).

These historical identifiers are compatibility contracts, not public product branding:

- `codex-console/totp-secret/v1` is the AES key-derivation context for existing encrypted TOTP secrets. Changing it would prevent owners from decrypting their authenticator secret.
- `codexconsole.db`, `~/.codexconsole`, the existing `codexconsole` system account and deployed `codex-console` service/data paths remain valid. Renaming a GitHub repository must not create an empty replacement database or lose sessions.
- `X-Codex-Console: 1`, existing cookies, `CC_*` settings and deployer machine-output/environment names remain stable for old clients and installers.
- The deployer recognizes its previous profile locations and environment variable, preserving confirmed SSH fingerprints. Fresh deployer profiles use the CodexWeb name.
- `appVersion()` accepts both the current and historical npm package names.

The new user-service template is `deploy/codexweb.service`. Do not enable it beside an already running service on the same port; keep using the existing unit or plan a controlled migration while Goals are paused.

Required copyright/license text and original source references are preserved in LICENSE and NOTICE. Git history is not rewritten. For an existing installation, use `systemctl --user cat <your-unit>` to locate its actual working directory and environment file before making changes.
