# CodexWeb

**A self-hosted Linux workspace for Codex, DeepSeek Harness, and Antigravity.**

Use Codex from a desktop or phone: manage conversations, select models and reasoning effort, run native Goals, inspect commands and file changes, and control access from a dedicated console.

[中文](README.md) · [Security](SECURITY.md) · [API](docs/API.md) · [Maintenance](docs/LOCAL_MAINTENANCE.zh-CN.md) · [Support scope](docs/SUPPORT.md)

![CodexWeb workspace](docs/images/codexweb-workbench.png)

> Captured on 2026-12-13 using the deployed frontend with isolated demo data. The screenshots show the unified workspace, paper theme, side chats, and Agent questions on mobile.

<details>
<summary>View execution details, native DSH pages, and AGY side chat</summary>

![Execution details and timestamps](docs/images/codexweb-turn-details.png)

![Native DSH plugin management in the unified workspace](docs/images/codexweb-dsh-plugins.png)

![Native DSH model settings](docs/images/codexweb-dsh-models.png)

![AGY workspace with an independent side-chat model](docs/images/codexweb-agy-workbench.png)

</details>

<details>
<summary>View skill search and Agent question dialogs</summary>

Filter skills by name or description.

![Skill keyword search](docs/images/codexweb-skill-search.png)

Answer an Agent question using options or free text, then submit:

![Agent question dialog](docs/images/codexweb-agent-question.png)

Narrow-screen layout:

![Agent question dialog on mobile](docs/images/codexweb-agent-question-mobile.png)

</details>

## What it does

- **Persistent native runtime:** threads are managed through a resident `codex app-server`, rather than ending the host after each `codex exec` turn. The project pins a CLI version; a custom binary can be selected when needed.
- **Native Goals:** define an objective and budget, inspect progress, pause, resume or clear it. Continuation is managed by the native runtime within its permissions and limits.
- **Responsive three-pane workspace:** collapsible sessions, conversation and files; draggable pane widths and the last manually selected file-panel visibility are remembered per browser, with drawers on mobile.
- **Message search:** matching user/assistant message snippets, keyword highlighting and direct navigation to bounded context, with older/newer paging and a return to the latest messages.
- **Conversation preview:** a right-side rail shows turn summaries and jumps to matching messages, including unloaded history and native Goal rounds.
- **Message times:** minute-resolution timestamps appear with copy controls on hover/focus for user and intermediate messages; final times remain visible after model information. Missing imported timestamps are not invented.
- **Execution folding:** contiguous tools and reasoning collapse after each ordinary or Goal turn ends, while user, intermediate and final messages remain visible. Empty hidden reasoning does not inflate the count.
- **Message input** accepts Enter or the send button to submit a message. Shift+Enter inserts a newline. IME candidate confirmation keeps composing.
- **Skill selection and search:** with **Use a skill** in the composer, filter names and descriptions locally, with case-insensitive substring matching and support for Chinese text.
- **Agent questions:** async questions open a dialog with options, free text and submission; multiple questions, custom answers and retries are supported.
- **DSH integration** opens native DSH sessions, workspace groups, plugin management, and model settings through a same-origin path. The embedded page follows the paper theme and keeps the editor responsive to touch.
- **AGY integration** uses the local ACP bridge for history handoff, side chats with independent models, quota display, and session retention between tabs.
- **Reading and organization** includes turn and heading navigation, saved answers, highlights, MathML formulas, code folding, and two-level session groups.
- **Parallel work** includes Codex side chats alongside a running conversation and a panel for native subagent statuses and details.
- **Execution visibility:** Markdown, code, command output, file changes, approvals, uploads/downloads, native history import, forks and rollback.
- **Subscription settings:** account and usage information, models, reasoning effort, skills, hooks and configuration. Large catalogs have local search and bounded scrolling.
- **Trusted browsers:** explicit persistent browser trust with first-use key authentication and password/TOTP for console privileges; view and revoke records under Keys.
- **Access control:** full or folder-scoped keys, permissions, quotas, IP policies and security audit. The separate public API is optional.
- **Themes** include system, light, dark, and paper. Embedded DSH supports the paper palette.

Console tabs: **Overview → Subscription settings → MCP servers → Keys → File transfers → Requests → Security log → Settings**.

The project pins Codex CLI **0.177.3**. Set `CODEX_BIN` to use a separate installation. Models come from the running App Server. Run `npm run codex:check` against a new CLI before restarting an idle service.

## Start from source

The maintained server deployment is **Linux x86_64 with Bash and a systemd user service**. Windows/macOS hosting and Linux ARM64 are outside the current deployment acceptance scope. Browsers on other computers and phones can access the Linux server.

Requirements: Node.js **22.13+**, npm, Git, an HTTPS hostname/certificate and your own Codex sign-in or API configuration. Optional DSH integration is pinned to **0.2.2-rc.1**, requiring Node.js **24.9.0+**. The recorded runtime uses Node.js 26.5.0.

```bash
git clone git@github.com:leafsys1/CodexWeb.git
cd CodexWeb
npm ci --include=dev
npm run build
npm start
```

On first start, open the one-time setup link printed in the terminal, set the owner password, enroll an authenticator and save the console key. Never publish setup links, keys, cookies or raw logs. Local access defaults to `http://127.0.0.1:8787`; `npm run setup` is also available for CLI initialization. Manage your Codex account under **Console → Subscription settings**.

Copy `.env.example` to `.env` for customization. Do not commit `.env`, runtime databases or local validation material.

### HTTPS and reverse proxy

Use HTTPS for non-local access. Example using the built-in HTTPS listener:

```dotenv
CC_HOST=0.0.0.0
CC_PORT=8787
CC_PUBLIC_ORIGIN=https://codex.example.com
CC_ALLOWED_HOSTS=codex.example.com
CC_TLS_CERT=/absolute/path/fullchain.pem
CC_TLS_KEY=/absolute/path/privkey.pem
CC_DATA_DIR=/absolute/private/state
CC_WORKSPACE_ROOT=/absolute/workspace
```

Your public hostname and any non-default port must match `CC_PUBLIC_ORIGIN` and the exact Host allowlist. Binding `0.0.0.0` does not configure NAT, certificates or firewall rules. Trust only the actual reverse proxy; do not disable Host, Origin or CSRF protection.

See [Linux server deployment](docs/DEPLOY.md), [support scope and inherited tools](docs/SUPPORT.md) and the [optional public API](docs/API.md).

### Persistent service

For a new installation, adapt the working directory and Node path in `deploy/codexweb.service`:

```bash
mkdir -p ~/.config/systemd/user
cp deploy/codexweb.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now codexweb.service
```

Enable user linger when required by your system. Some SSH/web terminals also need the user runtime directory and D-Bus environment. Do not move an existing database or start a duplicate service just because the repository was renamed; read [compatibility notes](docs/COMPATIBILITY.md).

## Search and message input

Use **Search sessions** in the sidebar to find matching message snippets alongside matching conversations. Click a message result to open and highlight it directly, including messages outside the currently loaded history. Load earlier or later context as needed, or return to the latest messages. Active and archived conversations are searched separately, within the current key's access scope.

**Enter sends a message. Shift+Enter inserts a newline.** Ctrl/Cmd+Shift+Enter adds guidance to the current turn. Ordinary sends join the queue while a turn is running. Navigate slash commands with the arrow keys and select with Tab. IME candidate confirmation keeps composing.

The Goal editor stays open when clicking outside the dialog. Save with **Set goal**, or exit with **Cancel** or the close button.

See the [2026-11-12 change and validation record](docs/fixes/2026-11-12-search-and-composer.md).

## Reading long conversations

Hover over the right-side preview rail to inspect a turn summary, then select it to jump to the corresponding message. History outside the loaded window is fetched around the target. Goal continuation rounds have separate entries. Dense conversations group markers while keeping individual turns selectable; touch devices support tap selection. Moving vertically along the rail updates the preview immediately. Move into the card to scroll or drag its scrollbar without switching to a neighboring marker. See the [interaction fix record](docs/fixes/2026-11-17-preview-hover-and-dsh-return.md).

User and intermediate messages reveal their copy controls and small gray date/time on hover or keyboard focus. Final reply timestamps stay visible after the model information in the turn footer. Times use the browser’s local timezone and omit seconds. Imported messages without reliable original times do not use import or page-refresh time as a substitute.

The file panel remembers the browser’s last manual visibility choice across reloads and session switches. After each ordinary or Goal turn ends, adjacent tool and reasoning entries collapse into an execution group. Running tools, user prompts, intermediate messages and final answers retain their existing presentation. Counts exclude empty hidden reasoning. See the [2026-11-17 implementation and validation record](docs/fixes/2026-11-17-conversation-reading.md).

Workspace file links and media returned by tools can be opened directly. Expand the historical attachment section to see previously collected files.

## Skill search and Agent questions

Select **Use a skill** in the composer and search by name or description. For example, `doc` matches either field, regardless of case or leading/trailing whitespace. Clear the search to restore the full list and choose **Use** to attach a skill to the next message. Filtering neither changes skill configuration nor refetches the catalog.

New async Agent questions open a dialog; existing question cards also provide an **Answer questions** entry. Choose an option, select **Other…** for a custom answer, or type directly when no options are supplied. Complete every question and select **Submit**. Replies steer a running turn or start an ordinary message when idle, without consuming unsent composer text or attachments.

Clicking outside the dialog does not close it. Failed submissions retain the answers, and a turn finishing does not discard an open form. Successful submission is acknowledged in the current browser, while the answer text is saved in conversation history; the acknowledgement is not guaranteed to hide answered buttons on other devices. Reload an already-open page after updating the frontend. See the [2026-11-16 implementation and validation record](docs/fixes/2026-11-16-skills-and-async-questions.md).

## DSH integration

Select **DeepSeek Harness** in the workspace navigation. Native HTTP assets, APIs, streaming, WebSocket, and attachments use `/integrations/dsh/` through the same HTTPS origin. The unified sidebar provides project organization and deep links, and the native sidebar remains available. Embedded DSH follows the paper theme. Its mobile editor accepts taps on the composer and Send control before any collapse gesture.

- Native workspaces, sessions, editor and tool presentation remain available. DSH sessions/tasks and Codex sessions/Goals are managed separately.
- Model settings retain provider/protocol/API credentials and model discovery. Save and reload to check persistence. Codex sign-in does not supply DSH model quota; real inference needs separate credentials and acceptance.
- Native plugin browsing, configuration, enable/disable and add-plugin entries remain available. Third-party dependencies, permissions and download access are the operator’s responsibility.
- File/image selection, preview and drag-and-drop use native binary or multipart uploads; proxy and DSH size limits still apply.
- The backend exchanges startup credentials and can discover replacements from readable private entry files or logs. The independent `dsh-web.service` user unit can be made persistent with linger; browser lifetime does not supervise it.

DSH does not inherit Codex sandbox or folder-key restrictions. Access requires a full console key with full execution and network permissions and approvals not set to deny. The [detailed guide](docs/DSH_INTEGRATION.zh-CN.md) covers pinned installation, configuration, user services, models/plugins, credential refresh, external acceptance, troubleshooting and backup.

## Optional AGY integration

Install Antigravity CLI and sign in with your own account. Run the [local ACP bridge](deploy/agy/agy-web.mjs) with `node deploy/agy/agy-web.mjs` as the CodexWeb service user. Set `AGY_WEB_ROOT` to the intended workspace. The bridge listens on `127.0.0.1:3999` by default.

Point CodexWeb’s `CC_AGY_GATEWAY_FILE` and the bridge’s `AGY_WEB_KEY_FILE` at the same owner-only gateway key file. Keep the bridge on loopback. Opening AGY through CodexWeb requires an unlocked admin session and a full console key.

An authorized browser can warm up AGY while idle and preserve drafts and the live connection between tabs. You confirm Codex conversation handoff before creating the AGY session. The first message you send carries the selected history as context.

## Collaboration and recovery

The optional [Orca bridge](deploy/orca-bridge/README.md) lets developers and reviewers exchange messages directly through `collab-task send`. The [Codex hooks](deploy/codex-hooks/README.md) provide local checkpoints for Goals and long tasks, plus optional Hindsight integration. Ordinary turns qualify after 30 minutes or at 300,000 context tokens. Pre-compaction snapshots also cover short turns.

## Native Goals: behavior and limits

```text
/goal Complete this task and provide evidence against the agreed acceptance criteria
/goal
/goal pause
/goal resume
/goal clear
```

A saved plan is not an active Goal. Use an explicit objective, budget and acceptance criteria. The host stays alive across completed turns, allowing native successor turns without a separate Hermes cron loop.

Model and reasoning changes apply to subsequent turns and are saved after the native runtime accepts the update when a thread exists. An unchanged update can succeed without a change notification, allowing consecutive messages. Updates do not change an already-running turn, and acceptance does not independently prove the model used by a turn. Missing execution evidence and legacy request labels are shown as unconfirmed; see the [model-settings fix](docs/fixes/2026-11-14-goal-model-settings.md).

User pauses, approvals, budgets, rate limits, failures and genuine blockers can still stop progress. Preserve checkpoints. **Persisted Goal state is not an OS process supervisor**: a service restart does not promise automatic recovery of every unfinished Goal. Pause safely before upgrading.

## Browser trust

Choose **Trust this browser** at key sign-in. When unlocking the console, complete a real password/TOTP check once and optionally choose **Trust this browser for console access**. Manage records under **Console → Keys → Trusted browsers**.

The credential uses an HTTPS-only HttpOnly, Secure, SameSite=Strict cookie; the server stores an HMAC, not the raw token. Displayed browser details and record IDs are not authentication. Cookies have a maximum 400-day lifetime with renewal on use, but clearing browser data, key invalidation, sign-out or revocation requires fresh authentication.

Treat remote access as access to a command-executing development agent. Use least-privilege keys; do not connect a public demo to a private workspace or enable dangerous execution settings, MCP servers or plugins without review.

## Development

```bash
npm run typecheck
TMPDIR=/tmp npm test
npm run build
npm run codex:check
```

`--include=dev` prevents inherited production environments from skipping build tools. These are Linux development checks; `TMPDIR=/tmp` avoids temporary-directory/HOME containment changing isolation tests. Protocol checks are not a substitute for a bounded real Goal-continuation test with actual tool output.

Cross-platform packaging, the separate deployer and Tailscale tooling are retained upstream code, not validated or recommended deployment paths for this fork. There are no current Windows/macOS installer instructions; use the Linux source deployment and read the support scope.

## Layout

`web/` contains the React workspace and console; `server/` contains HTTP, authentication, runtime and persistence; `shared/` contains API types and translations; `test/` contains regression tests; `deploy/`, `deployer/` and `docs/` contain deployment and maintenance tools.

## License

[MIT License](LICENSE). Required copyright notices, third-party provenance and maintenance information are preserved in [NOTICE](NOTICE). Codex CLI is a separate OpenAI project; CodexWeb is not an official OpenAI product.
