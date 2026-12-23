# Orca collaboration bridge

CodexWeb connects to this optional bridge on the same host. It expects a separately installed Orca runtime. The web build does not install the runtime, generate credentials or enable a background review loop.

- Keep the bridge on loopback. The default endpoint is `http://127.0.0.1:4099`. Match `ORCA_BRIDGE_HOST` and `ORCA_BRIDGE_PORT` with the console's `CC_ORCA_URL` and the CLI's `ORCA_BRIDGE_URL`.
- Set `ORCA_BIN`, `ORCA_DATA_DIR` and `ORCA_WORKSPACE_ROOT` to the local runtime, its state directory and the intended workspace. Set `COLLAB_DATA_DIR` to the console's `$CC_DATA_DIR/collab` so the console can check participant bindings.
- Configure `ORCA_GATEWAY_KEY_FILE` and `CC_ORCA_GATEWAY_FILE` to reference the same private gateway file. The bridge expects 32 to 256 URL-safe alphanumeric, underscore or hyphen characters. Use a randomly generated value and owner-only permissions.
- For Codex delivery, set `CODEX_SESSION_CONFIG` to a private JSON file containing `origin` (local console origin), `keyFile` (a separate worker login key) and optionally `caFile` for local TLS. Use the dedicated `internal/orca-bridge` key folder. For AGY delivery, configure `AGY_LOCAL_API`, `AGYWEB_ORIGIN` and `AGY_KEY_FILE` for your existing local bridge.

Run `node server.mjs` in the installed bridge directory. Run `./install-cli.sh` there to link `collab-task` into the worker's bin directory. Keep that directory on the worker's PATH. Use `collab-task list` to verify access.

The developer and auditor send messages explicitly after binding the two sessions. The following example uses the selected task ID in `TASK_ID`.

```sh
collab-task send "$TASK_ID" --to audit --message "Ready for review. See the test report."
collab-task send "$TASK_ID" --to dev --steer --verdict fix --message "Add coverage for the failure path."
```

Review verdicts are `fix`, `pass` and `blocked`. The browser can be closed while the workers communicate. A milestone is not delivered until a worker sends it.

Run the bridge tests with `node --test deploy/orca-bridge/loopEngine.test.mjs` from the repository root.
