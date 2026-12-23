# Optional CodexWeb hooks

These scripts are for Linux installations with a dedicated Codex home, Python 3.11 or newer and the local SQLite layout used by Codex CLI 0.177.3. They are not activated by the web build.

## Storage and setup

1. Use the same OS account and environment as the CodexWeb worker. The scripts expect the console database at `$CODEX_HOME/../codex-console/codexconsole.db`. Check the actual location before enabling the hooks. Keep the workspace separate from the private state directories.
2. Review the Python files and install them together in `$CODEX_HOME/hooks/`. Preserve existing hooks. In [hooks.example.json](hooks.example.json), replace `__CODEX_HOME__` with the absolute shell-quoted path to the dedicated home and merge the event arrays into the existing `$CODEX_HOME/hooks.json`. Review and trust the installed commands locally. Hook trust hashes depend on the final commands.
3. The full example includes Hindsight. Configure an approved Hindsight MCP endpoint in the worker's private Codex configuration before enabling those handlers. The adapter checks the dedicated home and then the worker's default Codex home. It uses `~/.codex/hindsight-state` for receipts, local state and retries. Completed turns and goal reports can be sent to that endpoint. Review data handling and redact sensitive material before use. Do not commit runtime configuration, secrets, receipts, or session bindings.
4. To enable background checks, schedule `/usr/bin/python3 -B "$CODEX_HOME/hooks/work_checkpoint.py" --tick` once per minute in the worker environment. Use absolute paths when the scheduler does not inherit shell variables. A local checkpoint scan does not call a model.
5. Confirm hook registration with your CLI. For a running installation, wait for an idle window before reloading any worker that caches the old subscriptions.

## Checkpoint policy

Active Goals and their automatic turns are eligible immediately. Ordinary turns qualify at 30 minutes of runtime or 300,000 current context tokens. PreCompact also captures shorter turns. A short chat does not get periodic snapshots or stale checkpoint text on resume. The model's compression limit remains a separate setting. To select 500,000 tokens, set `model_auto_compact_token_limit = 500000` at the top level of the worker's private Codex configuration.

The scheduler checks for milestones, changes of turn or goal, and the 90% threshold. Other progress is saved at 30-minute intervals. Each scope keeps up to six recovery records in `$CODEX_HOME/work-checkpoints`. The index stores positions, selected structured facts and references. It cannot recreate lost experiment files or resume a terminated process.

For task-specific progress, keep the newest section first in `.codex-checkpoints/<thread UUID>/<goal UUID or ordinary>/CURRENT.md` under the session workspace. For example, the parser recognizes `状态：待复核`, `验收：未通过` and `下一步：修复` on separate lines. Verify live resource ownership before resuming work. Side chats, forks, archived sessions and subagents are excluded from this index.

Run the fixture tests from the repository root with `python3 -B -m unittest discover -s deploy/codex-hooks/tests`. They use temporary databases and mocked memory clients.
