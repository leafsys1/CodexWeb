# syntax=docker/dockerfile:1
FROM node:24.20.0-bookworm-slim AS build
WORKDIR /opt/codexweb/codexweb
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY codexweb/package.json codexweb/package-lock.json codexweb/.npmrc ./
RUN npm ci --include=dev --no-audit --no-fund
COPY codexweb/ ./
RUN npm run build \
    && npm prune --omit=dev --no-audit --no-fund \
    && ./node_modules/.bin/codex --version

WORKDIR /opt/codexweb/dsh-runtime
COPY dsh-runtime/package.json dsh-runtime/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && ./node_modules/.bin/dsh --version

FROM node:24.20.0-bookworm-slim AS runtime
LABEL org.opencontainers.image.title="CodexWeb" \
      org.opencontainers.image.source="https://github.com/leafsys1/CodexWeb" \
      org.opencontainers.image.description="Self-hosted Codex, Google Antigravity and DeepSeek DSH workspace"

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      bash ca-certificates curl wget git openssh-client python3 python3-pip python3-venv \
      jq ripgrep less tini gosu passwd procps iproute2 util-linux bubblewrap make gcc g++ \
      dbus gnome-keyring libsecret-tools \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@10.34.5 --no-audit --no-fund \
    && npm cache clean --force

WORKDIR /opt/codexweb
COPY --from=build --chmod=a+rX /opt/codexweb/codexweb ./codexweb
COPY --from=build --chmod=a+rX /opt/codexweb/dsh-runtime ./dsh-runtime
COPY antigravity-web/ ./antigravity-web
COPY orca-bridge/ ./orca-bridge
COPY docker/ ./docker
COPY --chmod=a+rX licenses/ ./licenses
COPY --chmod=0644 README.md compose.yaml ./
RUN chmod -R a+rX /opt/codexweb/antigravity-web /opt/codexweb/orca-bridge /opt/codexweb/docker \
    && chmod 0755 /opt/codexweb/docker/*.sh /opt/codexweb/orca-bridge/collab-task.mjs \
    && ln -s /opt/codexweb/codexweb/node_modules/.bin/codex /usr/local/bin/codex \
    && ln -s /opt/codexweb/dsh-runtime/node_modules/.bin/dsh /usr/local/bin/dsh \
    && ln -s /opt/codexweb/orca-bridge/collab-task.mjs /usr/local/bin/collab-task \
    && mkdir -p /state /workspace \
    && chown node:node /state /workspace \
    && chmod 0700 /state

ENV PUID=1000 \
    PGID=1000 \
    HOME=/home/node \
    XDG_DATA_HOME=/state/user-data \
    XDG_RUNTIME_DIR=/tmp/codexweb-runtime \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/codexweb-runtime/bus \
    GNOME_KEYRING_CONTROL=/tmp/codexweb-runtime/keyring \
    PATH="$PATH:/opt/codexweb/codexweb/node_modules/.bin:/opt/codexweb/dsh-runtime/node_modules/.bin:/state/bin" \
    NODE_USE_ENV_PROXY=1 \
    NO_PROXY=localhost,127.0.0.1,::1,[::1] \
    no_proxy=localhost,127.0.0.1,::1,[::1] \
    CC_HOST=0.0.0.0 \
    CC_PORT=8787 \
    CC_PUBLIC_ORIGIN=http://127.0.0.1:8787 \
    CC_ALLOW_INSECURE_HTTP=true \
    CC_DATA_DIR=/state/codexweb \
    CC_WORKSPACE_ROOT=/workspace \
    CODEX_HOME=/state/codex \
    CC_CODEX_SANDBOX=danger-full-access \
    CC_CODEX_APPROVAL=on-request \
    CC_CODEX_NETWORK=true \
    CC_API_ENABLED=false \
    DSH_HOME=/state/dsh \
    CC_DSH_HOME=/state/dsh \
    CC_DSH_URL=http://127.0.0.1:3080 \
    CC_DSH_BIN=/opt/codexweb/dsh-runtime/node_modules/.bin/dsh \
    CC_DSH_LOG_FILE=/state/codexweb/dsh/startup.log \
    CC_DSH_TOKEN_FILE=/state/codexweb/dsh/entry.url \
    CC_AGY_URL=http://127.0.0.1:3999 \
    CC_AGY_GATEWAY_FILE=/state/codexweb/agy/gateway.key \
    AGY_BIN=/state/bin/agy \
    AGY_GATEWAY_TOKEN_FILE=/state/codexweb/agy/gateway.key \
    AGY_WORKSPACE_ROOT=/workspace \
    AGY_PORT=3999 \
    CC_ORCA_URL=http://127.0.0.1:4099 \
    CC_ORCA_GATEWAY_FILE=/state/codexweb/orca/gateway.key \
    ORCA_BRIDGE_HOST=127.0.0.1 \
    ORCA_BRIDGE_PORT=4099 \
    ORCA_GATEWAY_KEY_FILE=/state/codexweb/orca/gateway.key \
    ORCA_WORKSPACE_ROOT=/workspace \
    ORCA_DATA_DIR=/state/codexweb/orca \
    COLLAB_DATA_DIR=/state/codexweb/collab \
    AGY_GATEWAY_KEY_FILE=/state/codexweb/agy/gateway.key

EXPOSE 8787
VOLUME ["/state", "/workspace"]
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
    CMD if [ -n "${CC_TLS_CERT:-}" ]; then curl -fkSs --noproxy '*' "https://127.0.0.1:${CC_PORT}/api/health" >/dev/null; else curl -fsS --noproxy '*' "http://127.0.0.1:${CC_PORT}/api/health" >/dev/null; fi

ENTRYPOINT ["/usr/bin/tini", "--", "/opt/codexweb/docker/entrypoint.sh"]
CMD ["/usr/local/bin/node", "/opt/codexweb/docker/supervise.mjs"]
