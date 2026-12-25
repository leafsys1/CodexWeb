## 20261225-r02

- **Non-blocking Full-Text Message Search (FTS5 Trigram + Worker Thread)**: added migration v12 creating dedicated plain-text `transcript_messages` table + `transcript_messages_fts` (`tokenize='trigram'`) virtual table with `BEFORE DELETE` integrity triggers, isolating searchable chat text from gigabytes of tool-output JSON in `transcript`; moved `/api/sessions?q=` and `/api/sessions/search?q=` onto a dedicated read-only SQLite `worker_threads` worker with 10s timeout auto-recycle, client-disconnect cancellation, and non-blocking descending background backfill (50 msgs/tx) for existing databases.
- **SQLite Cache & Frontend Search Debounce**: raised SQLite `cache_size` to 32 MiB (`temp_store=MEMORY`), increased sidebar search debounce to 350ms, wired `AbortController` across search/pagination fetches, and paused background search polling while a query is active.

## 20261225-r01

- Collaboration Hub Stale Running Status Fix: updated `resolveEffectiveWorkerStatus` in `collabHubApi.ts` and its call sites in `CollabHubPage.tsx` so a live session snapshot reporting `running: false` always overrides a stale CLI `running` status (and expires missing-session CLI `running` flags after 15 minutes), eliminating ghost spinning indicators and stuck `1/N 运行中` / `处理中...` cards after sessions have stopped.

## 20261222-r03

- Antigravity Interactive Questions: added a compact non-blocking pending-question bar + Codex-style modal selector (`AgyQuestionCard`) for `ask_question` tool calls (single/multi-select, recommended badge, custom Other input), fixed completed-turn `pending` spinner in `agyProcess`, preserved `ask_question` input in `slimTool`, surfaced unanswered questions in sidebar `needsApproval`, and paused active goals instead of mis-marking them complete while waiting for user input.

## 20261222-r01

- **Dual-Core Live CLI Peer Collaboration (Retires Polling Auto-Loop)**: Replaced the legacy server-side 4s polling adversarial loop with non-blocking bilateral CLI peer messaging (`POST /api/collab/tasks/:id/send` + `collab-task send <taskId> --to audit|dev [--steer] [--verdict fix|pass|blocked]`). The developer can run continuously in Goal Mode and push milestones to the auditor without pausing; the auditor steers verdicts back live without interrupting active development.
- **Zero-Config `collab-task` in Containers & Host**: Installed `/usr/local/bin/collab-task` in the Docker image and auto-resolved `/state/codexweb/orca/gateway.key` vs host gateway key.
- **Unified Goal Mode Launch & Live Mid-Flight Goal Sync**: New dual-core tasks launch the developer with Goal Mode enabled by default and embed the exact CLI submit protocol; mid-flight goal edits now live-sync both AGY Goal Mode (`POST /goal action=update`) and Codex Goal Mode (`PATCH /goal` + `/steer`).

## 20261221-r02

- **Fix Dual-Core Collab Loop Auth in Containers**: CodexWeb now accepts strictly loopback-only internal requests authenticated with the shared `x-codexweb-orca-gateway` key (`/state/codexweb/orca/gateway.key`, rejecting forwarded headers and non-loopback peers), and `orca-bridge/loopEngine.mjs` authenticates to local CodexWeb directly via this gateway key (with legacy `session-input/config.json` fallback). Eliminates `ENOENT: open '/state/codexweb/session-input/config.json'` that blocked all Codex↔AGY automatic audit relays in containerized deployments.
- **Mid-Flight Developer Goal Editing & Sync**: Added `POST /api/collab/tasks/:id/goal` and `CollabGoalModal` / `CollabLoopModal` goal editing controls so users can modify the developer's task goal mid-flight at any time, optionally sync it immediately to the developer session (Codex real-time `steer` when running / `turns` when idle + automatic native Codex Goal Mode objective sync; AGY prompt/enqueue), preserve `lastDevHash` to avoid premature stale relays, and automatically include the latest task goal in all subsequent audit and fix handoffs.
- **Codex Goal Mode Visibility in Dual-Core Loop**: When a Codex developer session has an active Goal Mode running, the loop status bar clearly reports that Goal Mode is active and audit relay will trigger once the goal pauses or finishes.

## 20261221-r01

- Collaboration Hub Briefing: added a **Switch report** picker modal in `CollabOverviewDocStage` (auto-scans workspace `result.md` / `research.md` tasks with instant search, manual path binding, and auto-detect reset) and always exposes the Briefing tab so bound sessions can rebind their report files at any time.

## 20261220-r02

- File Preview: added a **Copy** button to `FilePreviewDialog` and `HtmlPreviewDialog` toolbars to copy raw unrendered source text directly to clipboard (with mobile Safari/WebView fallback and copied state feedback).

## 20261220-r01

相对 20261214-r1，保留 Codex CLI `0.177.1`、完整会话收纳与线程清理能力，新增双核对抗审计闭环、全局研发总览与多端阅读体验升级，镜像平台为 Linux amd64。

- **双核协作与服务端自动对抗审计闭环**：新增双核协作工作台（`CollabHubPage`）与内置 `orca-bridge` 协作引擎，支持「全新新建会话」按开发方/审计方各自选择所属项目（绑定 `AGENTS.md` 与 Skill），也支持「绑定已有会话」接管运行中的 AGY 与 Codex 会话自动循环对抗审计（服务端后台全文转交、支持自由设置轮次、`[AUDIT_PASS]` / `[AUDIT_BLOCKED]` 独立行严格判定、待审批自动暂停、顶部任务快切与一键删除、战报双文档只读频道）。
- **全局研发总览与顶栏区隔**：新增全局研发总览页（`OverviewPage`）聚合三引擎（Codex / AGY / DSH）活跃任务与 `result.md` / `research.md`；应用栏更新交叉刀剑战斗图标与带书页横线的书本图标（自动适配浅色/暖纸/夜间反色），并在三 Harness 与功能区之间增加分隔线。
- **AGY / Codex / DSH 体验统一**：AGY 新增 Codex 同款折叠执行过程摘要与进行中状态条；DSH 同步暖纸护眼主题并补齐工作区文件链接跳转；主项目与子项目支持原地改名（`PATCH /api/projects/:id`）；排队消息过多时自动限高滚动与折叠；修复协作侧边聊天输入刷新丢失及 AGY 队列恢复问题。

## 20261214-r1

相对 20261211-r3，保留 Codex CLI `0.177.1`，镜像平台为 Linux amd64。

- Compose 单独挂载 `/home/node`，保留 `/workspace` 和 `/state`。容器启动前检查 DSH 已登记的 HOME 工作区，目录缺失或真实路径不一致时停止启动，避免生成空工作区。
- Codex、DeepSeek Harness 和 Antigravity 共用紧凑的新建菜单和状态筛选。DSH 支持折叠旧工作区与即时通讯目录。
- 恢复会话收纳接口，保留批量归档、排序和重点关注标签。主会话启动或压缩上下文时，侧聊会等待并重试。
- 合入分支已有的移动端布局、阅读主题、数学公式、消息定位和旧标签页版本检查改进。

**升级注意** 旧部署需先备份并迁移原 HOME，详见 [部署手册第 7 节](README.md)。镜像无法自动找回已移除容器可写层中的历史数据。AgentMesh 的闲时调度、备份和迁移由宿主机管理，不随镜像分发。

## 20261211-r3

- Codex 和 Antigravity 侧栏按工具栏文字与字号动态限制拖拽的最小宽度，标签和操作按钮保持单行。
- 应用栏用 34px 圆环显示剩余额度，百分比居中。深浅主题及 0% 至 100% 均通过浏览器验证。
- 镜像内置 Codex CLI `0.177.1`。本次沿用已验证的 CLI 和运行依赖。

## 20261211-r2

基于 20261211-r1（提交 `1e1d1bc`）构建。镜像内置 Codex CLI 升级为 `0.177.1`，同步更新 npm 锁文件和 CodexWeb 的兼容版本标识，并修正网页会话队列状态的类型声明。发布标签为 `leafsys1/codexweb:20261211-r2` 和 `leafsys1/codexweb:latest`。

## 20261211-r1

基线为 GitHub `CodexWeb_team` 的 `20261203-r1`，提交 `92860b5`。

- **Codex 项目和归档**：主项目、子项目和会话支持拖拽排序，提供多选归档及恢复、按项目查看归档，以及跨项目的命名收纳文件夹。收纳保留会话的工作目录和运行状态。项目层级、归档和收纳有不同标识。同名历史会话可在归档夹内展开查看。
- **Codex 会话和文件**：右键添加「重点关注」，支持 Emoji 和短备注。打开历史位置后可用底部中央按钮跳到最新消息，浏览到末尾时继续自动跟随。修复带行号的工作区文件引用跳转，保留工作区文件搜索和行内预览。应用栏显示 Codex 用量。
- **Codex 并发、队列和本地工具**：API 密钥可配置不限并发回合。内存不足时队列保留待发送消息并等待可用内存。批量派发保留回执，会话原生线程被其他写入者占用时保留待发内容。删除原生线程前可预览依赖分支，确认后按依赖顺序删除。会话脚本支持在指定项目或目录新建会话并可选排队首句。
- **Antigravity 会话**：支持侧聊、子代理查看、编辑后重跑、Goal 保存及续跑、会话问答时间、模型与安全预设选择，以及带历史从 Codex 交接到 Antigravity。
- **Antigravity 项目和设置**：支持项目层级调整、项目内自定义分组、拖移会话、批量归档，以及按运行中、置顶和关注筛选。增加账户用量及 MCP、插件配置入口。

镜像标签为 [leafsys1/codexweb:20261211-r1](https://hub.docker.com/r/leafsys1/codexweb/tags?name=20261211-r1) 和 `leafsys1/codexweb:latest`，支持 Linux amd64。镜像锁定的 Codex CLI 为 `0.171.0`。Antigravity CLI 由官方安装器在容器首次启动时获取。
