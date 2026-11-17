# Features and UI entry points

[中文](FEATURES.zh-CN.md) · [README](../README.en.md) · [Support scope](SUPPORT.md)

This guide describes the current web product. It does not claim support for every Codex CLI command. The maintained server is Linux x86_64; native capability and model availability still depend on runtime and account permissions.

## Codex conversations

| Feature | Entry and behavior |
| --- | --- |
| Chat | Create a session and select a model, effort and mode; view streaming messages and tool output |
| Input | Enter inserts a newline; Ctrl+Enter or the arrow sends; queue or steer while a turn runs |
| Native Goals | Set objective/budget, inspect, pause, resume or clear; the native runtime drives continuation |
| Model evidence | Submit settings to the native thread; prefer actual turn-context evidence and label missing evidence unconfirmed, rather than inferring billing from the UI |
| Message search | Sidebar results include snippets and direct jumps to nearby history |
| Preview rail | Inspect turn summaries and jump to unloaded history or individual Goal rounds, including dense groups |
| Times | User/intermediate copy/time controls appear on hover/focus; final time remains after model information; minute precision |
| Execution folding | Finished turns collapse adjacent tools/reasoning while keeping user/intermediate/final messages visible; empty reasoning does not inflate counts |
| Files | Browse/upload/download workspace files; pane widths and last visibility choice persist in the browser |
| Skills | Filter names/descriptions under **+ → Use skill**, then attach to the next message |
| Agent questions | Native structured questions support options and free text; ordinary Markdown is not parsed into interactive forms |
| History | Import, archive, fork and rewind subject to native thread capabilities and permissions |

See the [conversation-reading record](fixes/2026-11-17-conversation-reading.md), [skills/questions record](fixes/2026-11-16-skills-and-async-questions.md) and [model-settings fix](fixes/2026-11-14-goal-model-settings.md) for behavior and acceptance limits.

## Native DSH integration

Open **DSH Integration** for the native full-window same-host UI with one return entry. Workspaces, sessions, model/API settings, plugins, attachments, menus and real-time connections use the authenticated same-origin proxy. DSH and Codex manage sessions, model credentials, tasks and data separately.

DSH must be installed and supervised independently; the gateway does not install or start it. The [detailed guide](DSH_INTEGRATION.zh-CN.md) covers features, permissions, pinned installation, user services, model/plugin setup, credential discovery, external acceptance and troubleshooting.

## Console and optional API

The console manages subscriptions, MCP, keys, browser trust, files, requests, security logs and settings. Administrative access is distinct from ordinary session login; key limits continue to apply.

The separate `/v1` listener is off by default. Use the [API reference](API.md) for actual routes and permissions, rather than treating the web feature list as an API guarantee. DSH does not use this listener.

## Outside the current support promise

Windows/macOS hosting, Linux ARM64, Tailscale/Funnel and inherited installers are not validated standard deployment paths. Voice, cloud/desktop/IDE-only interactions, arbitrary third-party plugins and arbitrary model providers are not fully supported merely because native runtime code exists for them.
