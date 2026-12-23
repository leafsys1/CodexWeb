# CodexWeb

**面向个人开发者的 Linux 自托管 Codex、DeepSeek Harness 和 Antigravity 工作台。**

在电脑或手机浏览器中使用自己的 Codex：管理会话、选择模型与推理强度、运行原生 Goals 长任务、查看工具执行和文件变更，并通过控制台管理访问权限与安全记录。

[English](README.en.md) · [安全说明](SECURITY.zh-CN.md) · [API 文档](docs/API.zh-CN.md) · [维护指南](docs/LOCAL_MAINTENANCE.zh-CN.md) · [支持范围](docs/SUPPORT.md)

![CodexWeb 工作台](docs/images/codexweb-workbench.png)

> 截图拍摄于 2026-12-13，使用当前线上构建及隔离演示数据。展示统一工作台、暖纸主题、侧聊与手机问答。

<details>
<summary>查看执行过程、DSH 原生页面和 AGY 侧聊</summary>

执行过程按实际可见条目计数，展开查看命令：

![执行过程与消息时间](docs/images/codexweb-turn-details.png)

DSH 原生插件页与统一工作区入口

![DSH 原生插件页](docs/images/codexweb-dsh-plugins.png)

DSH 原生模型/API 设置页：

![DSH 模型设置页](docs/images/codexweb-dsh-models.png)

Antigravity 主会话与独立模型侧聊

![AGY 工作台和独立模型侧聊](docs/images/codexweb-agy-workbench.png)

</details>

<details>
<summary>查看技能搜索与 Agent 问答界面</summary>

技能清单支持按名称或说明搜索。

![技能关键词搜索](docs/images/codexweb-skill-search.png)

Agent 可发起带选项或自由输入的问题，填写后点击“提交”：

![Agent 问答弹窗](docs/images/codexweb-agent-question.png)

手机窄屏布局：

![手机上的 Agent 问答](docs/images/codexweb-agent-question-mobile.png)

</details>

## 主要功能

| 能力 | 说明 |
| --- | --- |
| 原生 Codex 运行时 | 通过常驻 `codex app-server` 管理线程，不把每轮聊天包装成一次即退出的 `codex exec`。默认使用项目锁定的 CLI 版本，也可指定自己的二进制。 |
| 原生 Goals 长任务 | 设置目标和令牌预算；在原生运行时与权限允许的范围内，跨 Turn 自动继续。支持查看、暂停、恢复和清除目标。 |
| 三栏工作台 | 会话列表、对话、文件面板；桌面可折叠侧栏，左右分界可拖拽并记忆宽度；文件面板记忆本浏览器最后的展开/折叠状态，手机使用抽屉布局。 |
| 消息搜索与定位 | 搜索用户和助手的历史消息，显示命中片段与关键词高亮；点击结果直接加载该消息附近的上下文，支持前后翻页和回到最新消息。 |
| 会话预览与跳转 | 右侧预览条按轮次显示问答摘要，点击跳到对应消息；支持未加载的历史消息及 Goal 自动轮次。 |
| 消息时间 | 用户及阶段消息悬停或聚焦时显示复制入口和分钟级时间；最终回复时间显示在模型信息之后，缺少原始时间的导入记录不推算时间。 |
| 执行过程折叠 | 普通与 Goal 每轮结束后收起连续工具调用和思考，保留用户、阶段及最终消息；计数排除不显示的空思考记录。 |
| 消息输入 | Enter 或发送按钮提交，Shift+Enter 换行。中文输入法确认候选词时不触发发送。 |
| 技能选择与搜索 | 在会话输入区“使用技能”中按名称或说明实时筛选，支持中英文、不区分大小写，清空后恢复全部。 |
| Agent 问答 | 异步提问显示可选择、可填写、可提交的弹窗；支持多题、自定义答案和失败重试，答案传回对应会话。 |
| DSH 集成 | 通过统一侧栏打开同机 DSH 原生页面，支持项目分组、会话直达、暖纸配色、原生设置与手机输入。 |
| AGY 集成 | 本机 Antigravity CLI 经 ACP 网桥提供服务。支持历史接续、独立模型侧聊、额度查看与切换预热。 |
| 阅读与整理 | 对话轮次和章节导航、回答收藏、划线高亮、MathML 公式、长代码折叠、项目归档与两级会话分组。 |
| 并行工作 | Codex 主会话运行时可开侧聊并提供文件或图片。通过子代理面板查看运行状态与详情。 |
| 执行可视化 | Markdown、代码块、命令输出、文件变更、审批、文件上传下载、历史会话导入、分叉和回退。 |
| 模型与订阅配置 | 模型及推理强度选择，账户状态、用量限制、技能、钩子和配置管理；大列表支持搜索与局部滚动。 |
| 可信浏览器 | 显式信任自己的浏览器，保留初次 API 密钥认证及后台密码/TOTP；在密钥页查看并撤销浏览器记录。 |
| 独立控制台 | 概览、订阅配置、MCP 服务器、密钥、文件传输、请求记录、安全日志和设置。 |
| 访问边界 | 全功能或目录限定密钥、权限和配额、IP 策略、安全审计；独立公网 API 可按需开启。 |
| 主题 | 支持跟随系统、浅色、深色和暖纸护眼。嵌入的 DSH 跟随暖纸配色。 |

## 快速开始

### 环境

- Node.js **22.13 或更新版本**，建议使用近期 LTS。
- 服务端当前维护范围为 **Linux x86_64、Bash、systemd 用户服务**；Windows/macOS 服务端与 Linux ARM64 未纳入当前部署验收。
- npm、Git，以及自己的 HTTPS 域名和证书。浏览器可在其他电脑或手机访问 Linux 服务，不等于在这些系统上部署服务端。
- 自己的 Codex 登录或 API 配置；模型和功能是否可用取决于账户权限。
- 可选 DSH：已适配 `0.2.2-rc.1`，其 Node.js 要求为 **>=24.9.0**，与 CodexWeb 的最低要求分开。

项目默认锁定 Codex CLI **0.177.3**。已有部署可用 `CODEX_BIN` 指向独立安装。模型列表来自运行中的 App Server。更换 CLI 后先运行 `npm run codex:check`，再在空闲时重启 CodexWeb。

### 从源码运行

```bash
git clone git@github.com:leafsys1/CodexWeb.git
cd CodexWeb
npm ci --include=dev
npm run build
npm start
```

首次启动时，终端会给出一次性初始化链接。打开链接，设置所有者密码、绑定验证器并保存控制台密钥，再用该密钥登录。**不要公开初始化链接、密钥、Cookie 或原始日志。**

默认本机入口为 `http://127.0.0.1:8787`。命令行初始化也可使用 `npm run setup`。账户登录与运行配置在 **控制台 → 订阅配置** 中管理。

需要自定义时复制 `.env.example` 为 `.env`；`.env`、运行数据与本地验证材料不应提交到 Git。

### HTTPS 与反向代理

非本机访问应使用 HTTPS。原生 HTTPS 配置示例：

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

反代域名及非标准端口必须与 `CC_PUBLIC_ORIGIN` 一致，并加入精确 Host 白名单。`0.0.0.0` 只是监听所有网卡，**不等于自动完成公网映射、证书或防火墙配置**。仅信任实际代理来源，不要为方便关闭 Host / Origin / CSRF 检查。

- [服务器部署](docs/DEPLOY.zh-CN.md)
- [当前支持范围与历史工具](docs/SUPPORT.md)
- [可选公网 API](docs/API.zh-CN.md)

### 持久服务

新安装可参考 `deploy/codexweb.service`，调整其中的源码目录和 Node 路径后安装为用户服务：

```bash
mkdir -p ~/.config/systemd/user
cp deploy/codexweb.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now codexweb.service
```

退出登录后仍需运行时，按系统权限配置 `loginctl enable-linger "$USER"`。部分 SSH / Web 终端需要先补齐 `XDG_RUNTIME_DIR` 与用户 D-Bus 环境。

**既有部署不要因仓库更名直接移动数据或同时启动第二个服务。** 旧部署的服务名、目录和协议兼容见 [兼容说明](docs/COMPATIBILITY.md)。

## 会话搜索与消息输入

在侧栏的 **搜索会话** 中输入关键词，结果同时显示命中的消息片段和相关会话。点击消息结果即可跳到原文并高亮关键词；即使消息早于当前已加载的历史，也会直接加载附近上下文，无需反复点击“加载更早的消息”。可继续加载更早或后续消息，或点击 **回到最新消息**。进行中与已归档会话分别搜索，结果遵循当前密钥的访问范围。

聊天输入框使用 **Enter 发送、Shift+Enter 换行**。可点击箭头发送，运行中的普通发送会加入队列。Ctrl/Cmd+Shift+Enter 用于补充当前轮次。斜杠菜单用方向键浏览、Tab 选择。中文输入法确认候选词时不会发送。

编辑 Goal 时，点击弹窗外部空白不会关闭编辑框。使用 **设置目标** 保存，或通过 **取消**、右上角关闭按钮退出，避免草稿因误点丢失。

本次功能与验证范围见 [2026-11-12 更新记录](docs/fixes/2026-11-12-search-and-composer.md)。

## 长会话阅读与消息时间

会话右侧的预览条按轮次组织问答块。鼠标悬停可查看摘要，点击后跳到对应消息；目标消息尚未加载时，会读取附近历史。Goal 自动续跑的各轮也有独立入口。密集长会话会分组显示预览标记，每组仍可选择具体轮次；手机可点按选择。沿刻度上下移动时预览立即跟随；移入预览卡片后可滚轮浏览或拖动其滚动条，不会误切换到相邻刻度。

用户消息和 Codex 阶段消息默认隐藏复制及时间操作，鼠标悬停或键盘聚焦后显示灰色小字日期与时间。最终回复的时间常显在轮次底部的模型信息之后。时间使用浏览器本地时区，精确到分钟；无法确认原始时间的导入记录不使用导入或刷新时间冒充消息时间。

文件面板记忆当前浏览器最后一次手动展开或折叠的选择，刷新页面、重开或切换会话后保持。普通会话与 Goal 的每一轮结束后，连续的工具与思考条目自动收为“执行过程”，可按需展开；运行中的工具展示不变，用户问题、阶段消息及最终回复继续保留。计数与实际可见条目一致，空思考记录不会增加计数。详见 [2026-11-17 更新记录](docs/fixes/2026-11-17-conversation-reading.md)。

预览交互与 DSH 返回按钮的后续修正见 [交互修复记录](docs/fixes/2026-11-17-preview-hover-and-dsh-return.md)。

回复中的工作区文件链接和工具返回的媒体可直接查看。历史自动收集的附件默认折叠，可展开查看。

## 技能搜索与 Agent 问答

在会话输入区点击 **使用技能**，通过“搜索技能”按名称或说明筛选。例如输入 `doc` 会显示名称或说明包含该字符串的技能；搜索不区分大小写，并忽略首尾空格。清空搜索框恢复完整清单，点击 **使用** 将技能加入下一条消息。筛选不会改变技能配置或反复请求后台目录。

Agent 使用异步提问时，新问题会弹出交互框；也可点击消息卡片上的 **回答问题**。按题目选择选项，或选择 **其他…** 自由填写；没有选项的问题直接输入答案。多题全部填写后点击 **提交**。运行中将答案作为引导消息发送，空闲时作为新的普通消息发送，不会带上输入框中尚未发送的草稿或附件。

弹窗不会因点击外部空白而关闭；提交失败保留已填内容，轮次结束也不丢失正在填写的表单。成功后显示 **回答已提交**，该标记保存在当前浏览器，答案正文保存在会话记录；跨设备不保证同步隐藏已答按钮。已有页面需要刷新以加载新脚本。实现与验证范围见 [2026-11-16 更新记录](docs/fixes/2026-11-16-skills-and-async-questions.md)。

## DSH 集成

在工作区导航选择 **DeepSeek Harness**。会话、原生插件与模型设置由同机 DSH 提供，资源和实时请求经 `/integrations/dsh/` 转发。外层统一侧栏提供会话目录与直达链接，也可切回原生侧栏。DSH 使用 CodexWeb 的暖纸配色，手机触摸编辑器或发送按钮时保持输入框可操作。

- **工作区与会话**：保留 DSH 原生目录选择、会话、消息编辑器与工具展示。DSH 会话和任务与 Codex 会话、Goal 分别管理。
- **模型/API**：使用原生设置管理提供商、协议、API 地址、凭据及模型列表；保存后可刷新核对回显。Codex 登录不会提供 DSH 模型额度，真实模型需另行配置和验证。
- **插件**：保留原生插件浏览、添加、配置与启停。插件依赖、权限和下载网络由 DSH 主机与操作者负责，不承诺所有第三方插件均已验收。
- **附件**：支持原生文件/图片选择、预览和拖拽，通过原始二进制或 multipart 上传；外层反代和 DSH 的体积限制仍然有效。
- **接入与持久运行**：后端交换 DSH 启动凭据，在 Cookie 失效时从可读的私有入口或启动日志发现新 token。DSH 由独立的 `dsh-web.service` 用户服务托管；配置持久 unit 与用户驻留后可设为开机启动，不依赖网页保持打开。

DSH 是独立执行宿主，不继承 Codex 的沙箱和目录限制。入口要求完整控制台密钥、完整执行及网络权限，且审批未设置为拒绝。安装、固定版本、配置、用户服务、首次模型与插件设置、外网验收、凭据轮换及故障处理见 [DSH 完整指南](docs/DSH_INTEGRATION.zh-CN.md)。已有环境不要为接入而重建数据或重复启动服务。

## 可选 AGY 集成

安装 Antigravity CLI 并使用自己的账户完成登录。以运行 CodexWeb 的用户执行 `node deploy/agy/agy-web.mjs` 启动 [本机 ACP 网桥](deploy/agy/agy-web.mjs)，让 `AGY_WEB_ROOT` 指向允许访问的工作区。网桥默认只在 `127.0.0.1:3999` 监听。

CodexWeb 的 `CC_AGY_GATEWAY_FILE` 与网桥的 `AGY_WEB_KEY_FILE` 应指向同一个仅所有者可读的网关密钥文件。保持网桥仅在回环接口监听。通过 CodexWeb 进入 AGY 需要解锁管理权限并使用完整控制台密钥。

管理员浏览器可在空闲时预热 AGY。切回已有会话会保留草稿和连接。Codex 历史接续由用户确认，历史在向新会话主动发送第一条消息时作为上下文传入。AGY 的模型与权限由该 CLI 自己管理。

## 双核协作与工作恢复

[Orca 网桥](deploy/orca-bridge/README.md)支持开发方和审计方通过 `collab-task send` 主动送审、回传和引导。关闭浏览器后仍可通信。[可选 Codex 钩子](deploy/codex-hooks/README.md)提供本地检查点和 Hindsight 集成。活动目标直接启用检查点，普通任务在单轮运行达到 30 分钟或上下文达到 30 万 Token 时启用，压缩前另行保存。

## 原生 Goals：能力与边界

```text
/goal 完成当前任务，并按照约定验收标准提供证据
/goal
/goal pause
/goal resume
/goal clear
```

- 目标会交给原生运行时管理；可在 UI 中设置预算，不能把一份计划文档当成已经开启 Goal。
- 模型与推理设置用于后续轮次；有原生线程时，等待后台接受更新后才保存。设置无变化时可以没有变更通知，不影响连续发送。正在运行的轮次不会因下拉框切换而改变；接受更新也不能代替实际轮次模型证据。执行模型无法核实时显示“模型未确认”，历史标签也标为未确认；详见 [模型同步修复](docs/fixes/2026-11-14-goal-model-settings.md)。
- 普通 Turn 完成不应关闭宿主；自动后继 Turn 仍由同一线程接管。无需为这一机制另外启用 Hermes cron。
- 暂停、额度/预算耗尽、审批、错误或必须由用户解决的阻塞，仍可能停止推进；请保留检查点与验收证据。
- **Goal 状态持久化不等于操作系统进程守护。** 服务重启后，不承诺自动恢复所有未完成目标；升级前先安全暂停任务。

## 可信浏览器

1. 密钥登录时选择 **信任此浏览器**。
2. 解锁控制台时完成一次密码与动态验证码认证，并按需选择 **信任此浏览器的后台访问**。
3. 在 **控制台 → 密钥 → 可信浏览器** 中查看、授予或撤销记录。

凭据使用 HTTPS 的 HttpOnly / Secure / SameSite=Strict Cookie，服务端只保存 HMAC。展示的浏览器信息和记录编号**不能用于伪造登录**。Cookie 最长 400 天并随使用续期，但浏览器清理数据、密钥失效、主动注销或管理员撤销信任后仍需重新认证。

Web 访问相当于远程使用一个可执行命令的开发代理。请使用最小必要的密钥权限，不要将公开演示环境连接到私人工作目录，也不要无审查地启用危险执行权限、MCP 或插件。

## 开发与验证

```bash
npm run typecheck
TMPDIR=/tmp npm test
npm run build
npm run codex:check
```

`npm ci --include=dev` 可避免继承生产环境时漏装构建工具。以上为 Linux 开发检查；`TMPDIR=/tmp` 用于避免临时目录与 HOME 包含关系影响隔离测试。协议检查不等于真实 Goal 持续执行验收；真实验收应使用隔离任务、小预算和实际工具产出。

仓库保留的跨平台打包、独立部署器与 Tailscale 工具属于上游历史代码，不是当前推荐或已经验收的部署方案；不再提供 Windows/macOS 双击安装指引。标准部署使用 Linux 源码构建和用户服务，详见 [支持范围](docs/SUPPORT.md)。

## 代码结构

```text
web/        React Web 工作台与控制台
server/     HTTP、认证、访问控制、Codex 运行时与持久化
shared/     API 类型、协议常量和双语文案
test/       运行时、认证、安全和界面相关回归测试
deploy/     服务模板与服务器部署脚本
deployer/   可选的独立部署工具
docs/       API、部署、维护和兼容说明
```

## 许可

采用 [MIT License](LICENSE)。必要的版权声明、第三方来源与维护说明见 [NOTICE](NOTICE)。Codex CLI 是 OpenAI 的独立项目；CodexWeb 不是 OpenAI 官方产品。
