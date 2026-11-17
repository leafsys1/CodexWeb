# CodexWeb

**A self-hosted web workspace for your own Codex CLI.**

Use Codex from a desktop or phone: manage conversations, select models and reasoning effort, run native Goals, inspect commands and file changes, and control access from a dedicated console.

[中文](README.md) · [Security](SECURITY.md) · [API](docs/API.md) · [Maintenance](docs/LOCAL_MAINTENANCE.zh-CN.md)

![CodexWeb workspace](docs/images/codexweb-workbench.png)

> Real UI captured with isolated demo conversations and test files, without reading production conversations, keys or business data.

<details>
<summary>View skill search and Agent question dialogs</summary>

Filter skills by name or description, for example with `doc`:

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
- **Message input:** Enter inserts a newline on every device; Ctrl+Enter or the arrow button sends, with IME confirmation protected from accidental submission.
- **Skill selection and search:** under **+ → Use skill**, filter names and descriptions locally, with case-insensitive substring matching and support for Chinese text.
- **Agent questions:** async questions open a dialog with options, free text and submission; multiple questions, custom answers and retries are supported.
- **DSH integration:** open the native local DSH UI after the Console tab through an authenticated same-origin subpath, including plugin assets, WebSocket traffic and attachments. DSH fills the window with one return entry, compact on phones. Missing installations are reported explicitly. See the [integration guide](docs/DSH_INTEGRATION.zh-CN.md) for backend credential exchange, startup-log discovery, permissions and verification limits, and the optional [persistent user service](deploy/dsh-web.service) for startup after an OS reboot.
- **Execution visibility:** Markdown, code, command output, file changes, approvals, uploads/downloads, native history import, forks and rollback.
- **Subscription settings:** account and usage information, models, reasoning effort, skills, hooks and configuration. Large catalogs have local search and bounded scrolling.
- **Trusted browsers:** explicit persistent browser trust with first-use key authentication and password/TOTP for console privileges; view and revoke records under Keys.
- **Access control:** full or folder-scoped keys, permissions, quotas, IP policies and security audit. The separate public API is optional.
- **Monochrome UI:** light/dark logos, readable controls and a fixed high-contrast tab icon that stays visible independently of page theme.

Console tabs: **Overview → Subscription settings → MCP servers → Keys → File transfers → Requests → Security log → Settings**.

## Start from source

Requirements: Node.js **22.13+** (a recent LTS is recommended), npm, Git, and your own Codex sign-in or API configuration. Platform availability also depends on native CLI and dependency support.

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

See [server deployment](docs/DEPLOY.md), [Tailscale](docs/TAILSCALE.md) and [optional public API/Funnel](docs/FUNNEL.md).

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

**Enter inserts a newline on every device; Ctrl+Enter or the arrow button sends.** Shift+Enter also inserts a newline. Device identity does not change this policy. Ctrl+Shift+Enter adds guidance to the running turn, while ordinary sends are queued. With slash-command suggestions open, Enter still inserts a newline; click or press Tab to select a command. IME candidate confirmation does not send. Reload an already-open page after a frontend update to load the new scripts.

The Goal editor stays open when clicking outside the dialog. Save with **Set goal**, or exit with **Cancel** or the close button.

See the [2026-11-12 change and validation record](docs/fixes/2026-11-12-search-and-composer.md).

## Reading long conversations

Hover over the right-side preview rail to inspect a turn summary, then select it to jump to the corresponding message. History outside the loaded window is fetched around the target. Goal continuation rounds have separate entries. Dense conversations group markers while keeping individual turns selectable; touch devices support tap selection.

User and intermediate messages reveal their copy controls and small gray date/time on hover or keyboard focus. Final reply timestamps stay visible after the model information in the turn footer. Times use the browser’s local timezone and omit seconds. Imported messages without reliable original times do not use import or page-refresh time as a substitute.

The file panel remembers the browser’s last manual visibility choice across reloads and session switches. After each ordinary or Goal turn ends, adjacent tool and reasoning entries collapse into an execution group. Running tools, user prompts, intermediate messages and final answers retain their existing presentation. Counts exclude empty hidden reasoning. See the [2026-11-17 implementation and validation record](docs/fixes/2026-11-17-conversation-reading.md).

## Skill search and Agent questions

Open **+ → Use skill** in a conversation and search by name or description. For example, `doc` matches either field, regardless of case or leading/trailing whitespace. Clear the search to restore the full list and choose **Use** to attach a skill to the next message. Filtering neither changes skill configuration nor refetches the catalog.

New async Agent questions open a dialog; existing question cards also provide an **Answer questions** entry. Choose an option, select **Other…** for a custom answer, or type directly when no options are supplied. Complete every question and select **Submit**. Replies steer a running turn or start an ordinary message when idle, without consuming unsent composer text or attachments.

Clicking outside the dialog does not close it. Failed submissions retain the answers, and a turn finishing does not discard an open form. Successful submission is acknowledged in the current browser, while the answer text is saved in conversation history; the acknowledgement is not guaranteed to hide answered buttons on other devices. Reload an already-open page after updating the frontend. See the [2026-11-16 implementation and validation record](docs/fixes/2026-11-16-skills-and-async-questions.md).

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

`--include=dev` prevents inherited production environments from skipping build tools. Windows users can run `npm test` directly; `TMPDIR=/tmp` is a Unix example. Protocol checks are not a substitute for a bounded real Goal-continuation test with actual tool output.

Cross-platform packaging and a separate deployment tool are included. Build workflows do not imply that binaries for every platform have already been released: use only assets actually present in this repository's Releases.

## Layout

`web/` contains the React workspace and console; `server/` contains HTTP, authentication, runtime and persistence; `shared/` contains API types and translations; `test/` contains regression tests; `deploy/`, `deployer/` and `docs/` contain deployment and maintenance tools.

## License

[MIT License](LICENSE). Required copyright notices, third-party provenance and maintenance information are preserved in [NOTICE](NOTICE). Codex CLI is a separate OpenAI project; CodexWeb is not an official OpenAI product.
