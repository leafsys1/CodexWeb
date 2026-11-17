# Linux server deployment

[中文完整手册](DEPLOY.zh-CN.md) · [Support scope](SUPPORT.md) · [DSH integration](DSH_INTEGRATION.zh-CN.md)

## Scope

The maintained server deployment is Linux x86_64 with Bash and a systemd user service. Browsers on other computers and phones access that server. Windows/macOS hosting, Linux ARM64, inherited desktop installers and Tailscale/Funnel are not validated deployment paths for this fork.

The documented source baseline is `2691e28`, tested with Node.js 26.5.0 and pinned Codex CLI 0.164.0. CodexWeb declares Node.js >=22.13; the integrated DSH 0.2.2-rc.1 requires >=24.9.0. Commands were checked against the source; this documentation update did not perform a clean-server installation or an OS reboot.

## Prerequisites

Use the ordinary Linux account that will own the service. Prepare Node.js/npm, Git, access to this private repository, a working systemd user manager, your actual HTTPS hostname and a valid certificate/key readable by the service user. Use stable absolute executable paths instead of relying on interactive nvm startup.

The example binds built-in HTTPS on port 8787. Configure DNS, firewall/NAT and certificate renewal separately. The source, private application data and agent workspace must be distinct; application data and workspace must not contain each other. The workspace cannot be the home or filesystem root.

## 1. Build

For a new installation only; keep existing deployments in their current directory and retain their database and service name.

```bash
set -e
cd "$HOME"
git clone git@github.com:leafsys1/CodexWeb.git
cd CodexWeb
git rev-parse HEAD
npm ci --include=dev
npm run typecheck
npm run build
test -f dist/server/index.js
test -f dist/web/index.html
```

Stop on the first failed command. A partial build must not be started.

## 2. Configure built-in HTTPS

Continue in the source directory. Replace the reserved example hostname and certificate paths first. The checks deliberately stop if a config already exists; maintain it instead of overwriting it.

```bash
set -e
PROJECT_DIR="$(pwd -P)"
NODE_BIN="$(command -v node)"
PUBLIC_URL="https://codex.example.com:8787"
DATA_DIR="$HOME/.local/share/codexweb"
WORKSPACE_DIR="$HOME/codexweb-workspace"
TLS_CERT="$HOME/.config/codexweb/tls/fullchain.pem"
TLS_KEY="$HOME/.config/codexweb/tls/privkey.pem"
test -x "$NODE_BIN"
test -r "$TLS_CERT"
test -r "$TLS_KEY"
test ! -e .env
install -d -m 700 "$DATA_DIR" "$WORKSPACE_DIR"
umask 077
cat > .env <<EOF_CONFIG
CC_HOST=0.0.0.0
CC_PORT=8787
CC_PUBLIC_ORIGIN=$PUBLIC_URL
CC_ALLOWED_HOSTS=${PUBLIC_URL#https://}
CC_TLS_CERT=$TLS_CERT
CC_TLS_KEY=$TLS_KEY
CC_DATA_DIR=$DATA_DIR
CC_WORKSPACE_ROOT=$WORKSPACE_DIR
CC_CODEX_SANDBOX=workspace-write
CC_CODEX_APPROVAL=on-request
CC_CODEX_NETWORK=false
CC_API_ENABLED=false
EOF_CONFIG
chmod 600 .env
```

The URL must be an origin without a path/query/fragment. Its non-default port must match the browser URL and Host allowlist. `.env` is loaded from the service working directory. Shell variables do not survive a new terminal: redefine them when continuing in another session. Keep the existing `CODEX_HOME` or native default when maintaining an installation.

## 3. Install the user service

Use this only for a new service. Existing installations may use `codex-console.service`; do not enable a second unit on the same port. Continue in the same terminal, or redefine `PROJECT_DIR` and `NODE_BIN`.

```bash
set -e
: "${PROJECT_DIR:?Set the actual source directory first}"
: "${NODE_BIN:?Set the actual Node.js path first}"
install -Dm 644 deploy/codexweb.service "$HOME/.config/systemd/user/codexweb.service"
install -d "$HOME/.config/systemd/user/codexweb.service.d"
cat > "$HOME/.config/systemd/user/codexweb.service.d/runtime.conf" <<EOF_UNIT
[Service]
WorkingDirectory=$PROJECT_DIR
ExecStart=
ExecStart="$NODE_BIN" "$PROJECT_DIR/dist/server/index.js"
Environment="PATH=$(dirname "$NODE_BIN"):$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
EOF_UNIT
systemd-analyze --user verify "$HOME/.config/systemd/user/codexweb.service"
systemctl --user daemon-reload
systemctl --user enable --now codexweb.service
systemctl --user show codexweb.service -p MainPID -p ActiveState -p FragmentPath
```

Expect an active service and the intended unit file. On failure inspect `journalctl --user -u codexweb.service -n 50 --no-pager` privately. First-start logs contain a one-time setup link: open it in your own browser, create the owner password/authenticator and save a console key. Never post the link or raw logs. Sign in with the key, then configure Codex under **Console → Subscription settings**.

## 4. Verify the real access path

```bash
PUBLIC_URL="https://codex.example.com:8787"
curl --fail --silent --show-error "$PUBLIC_URL/api/health"
```

Expect JSON with `ok: true`. Use a valid certificate; bypassing verification is not production TLS acceptance. From an actual external network, sign in, check resources, send two consecutive small messages in a dedicated test session, reload the history and check navigation/files. Model requests require your own quota. Install DSH separately and follow its [acceptance checklist](DSH_INTEGRATION.zh-CN.md#验收清单).

A remote browser's `127.0.0.1` refers to the browser device, not the server. Health alone does not prove model readiness, uploads or DSH functionality.

## 5. Enable startup without login

```bash
loginctl enable-linger "$USER"
systemctl --user is-enabled codexweb.service
systemctl --user show codexweb.service -p FragmentPath -p Transient
loginctl show-user "$USER" -p Linger
```

Expect `enabled`, a persistent unit, `Transient=no` and `Linger=yes`. Linger may require administrator authorization. These checks prove configuration, not an actual reboot test. Pause Goals and save checkpoints before planned reboot maintenance; verify external functionality afterward. DSH has its own independent unit.

## Existing reverse proxy

If TLS already terminates at a proxy, bind CodexWeb to loopback, configure the actual external HTTPS origin and exact Host allowlist, set proxy trust only for the real trusted source and remove built-in TLS settings. Forward the complete site, preserve Host and support streaming, uploads and WebSocket Upgrade. `/integrations/dsh/` must pass through CodexWeb authentication, never directly expose port 3080. No specific external proxy configuration is claimed as tested by this guide.

## Upgrade and recovery

Record the real unit, working directory, commit, Node.js path, app data directory, Codex state directory and config. Explicitly pause Goals and confirm no running turns, queued messages, approvals or unanswered forms; an active Goal without a turn can still continue.

Stop the actual user service before backing up its consistent data, config, old `dist/` and source/lockfile revision. Keep private backups outside the workspace. Then update reviewed source, install locked dependencies, type-check/build, start and repeat functional acceptance. Do not overwrite live build files while the old process is still receiving work.

If a build fails, keep the service stopped, return to the recorded source and lockfile, reinstall corresponding dependencies and restore the old runtime/config. If the new release has written data, never blindly restore an older database; inspect schema compatibility first. CodexWeb rollback does not roll back DSH data or resume Goals.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Unit not found | Use `--user`, the correct unit name and its owning Linux account |
| Node.js not found | Check the absolute executable in the drop-in; do not depend on interactive shell setup |
| Host/Origin rejected | Match HTTPS hostname and port, allowlist and proxy Host; do not disable access checks |
| TLS failure | Repair hostname/chain/expiry/key permissions before login acceptance |
| Local works, external fails | Check DNS, firewall/NAT, proxy, streaming, WebSocket and upload limits from the real external network |
| Stale browser page | Reload; keep old immutable assets available and publish matching frontend/backend versions |
| DSH unavailable | Distinguish installation, listener, credentials and key permissions using the DSH guide |
