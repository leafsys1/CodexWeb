# CodexWeb

**面向个人开发者的 Codex CLI 自托管 Web 工作台。**

在电脑或手机浏览器中使用自己的 Codex：管理会话、选择模型与推理强度、运行原生 Goals 长任务、查看工具执行和文件变更，并通过控制台管理访问权限与安全记录。

[English](README.en.md) · [安全说明](SECURITY.zh-CN.md) · [API 文档](docs/API.zh-CN.md) · [维护指南](docs/LOCAL_MAINTENANCE.zh-CN.md)

![CodexWeb 工作台](docs/images/codexweb-workbench.png)

> 使用隔离演示会话和测试文件生成的真实界面截图，不读取生产会话、密钥或业务数据。

<details>
<summary>查看技能搜索与 Agent 问答界面</summary>

技能清单支持按名称或说明搜索，例如输入 `doc`：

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
| 三栏工作台 | 会话列表、对话、文件面板；桌面可折叠侧栏，左右分界可拖拽并记忆宽度，手机使用抽屉布局。 |
| 消息搜索与定位 | 搜索用户和助手的历史消息，显示命中片段与关键词高亮；点击结果直接加载该消息附近的上下文，支持前后翻页和回到最新消息。 |
| 消息输入 | 所有设备 Enter 换行；Ctrl+Enter 或点击箭头发送。中文输入法确认候选词时不触发发送。 |
| 技能选择与搜索 | 在会话“+ → 使用技能”中按名称或说明实时筛选，支持中英文、不区分大小写，清空后恢复全部。 |
| Agent 问答 | 异步提问显示可选择、可填写、可提交的弹窗；支持多题、自定义答案和失败重试，答案传回对应会话。 |
| DSH 集成 | 在“控制台”之后通过同域子路径使用同机 DSH 原生页面，转发插件、实时连接和附件；未安装时明确提示。 |
| 执行可视化 | Markdown、代码块、命令输出、文件变更、审批、文件上传下载、历史会话导入、分叉和回退。 |
| 模型与订阅配置 | 模型及推理强度选择，账户状态、用量限制、技能、钩子和配置管理；大列表支持搜索与局部滚动。 |
| 可信浏览器 | 显式信任自己的浏览器，保留初次 API 密钥认证及后台密码/TOTP；在密钥页查看并撤销浏览器记录。 |
| 独立控制台 | 概览、订阅配置、MCP 服务器、密钥、文件传输、请求记录、安全日志和设置。 |
| 访问边界 | 全功能或目录限定密钥、权限和配额、IP 策略、安全审计；独立公网 API 可按需开启。 |
| 黑白品牌主题 | 独立黑白 Logo、明暗主题、始终可见的高对比页签图标，桌面和手机响应式适配。 |

## 快速开始

### 环境

- Node.js **22.13 或更新版本**，建议使用近期 LTS。
- npm、Git；Linux / macOS / Windows 的实际可用性还取决于 Codex 原生二进制和依赖支持。
- 自己的 Codex 登录或 API 配置；模型和功能是否可用取决于账户权限。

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
- [Tailscale 访问](docs/TAILSCALE.zh-CN.md)
- [可选公网 API / Funnel](docs/FUNNEL.zh-CN.md)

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

聊天输入框在所有设备上使用 **Enter 换行，Ctrl+Enter 或点击箭头发送**，不再按设备标识判断；Shift+Enter 仍为换行。Ctrl+Shift+Enter 保留补充到当前运行轮次的操作；正在执行时，普通发送会进入消息队列。斜杠命令菜单展开时，Enter 也只换行，可点击或按 Tab 选择命令。中文输入法选词确认不会直接发送。前端更新后，已打开的页面需要完整刷新才能加载新脚本。

编辑 Goal 时，点击弹窗外部空白不会关闭编辑框。使用 **设置目标** 保存，或通过 **取消**、右上角关闭按钮退出，避免草稿因误点丢失。

本次功能与验证范围见 [2026-11-12 更新记录](docs/fixes/2026-11-12-search-and-composer.md)。

## 技能搜索与 Agent 问答

在会话输入区点击 **+ → 使用技能**，通过“搜索技能”按名称或说明筛选。例如输入 `doc` 会显示名称或说明包含该字符串的技能；搜索不区分大小写，并忽略首尾空格。清空搜索框恢复完整清单，点击 **使用** 将技能加入下一条消息。筛选不会改变技能配置或反复请求后台目录。

Agent 使用异步提问时，新问题会弹出交互框；也可点击消息卡片上的 **回答问题**。按题目选择选项，或选择 **其他…** 自由填写；没有选项的问题直接输入答案。多题全部填写后点击 **提交**。运行中将答案作为引导消息发送，空闲时作为新的普通消息发送，不会带上输入框中尚未发送的草稿或附件。

弹窗不会因点击外部空白而关闭；提交失败保留已填内容，轮次结束也不丢失正在填写的表单。成功后显示 **回答已提交**，该标记保存在当前浏览器，答案正文保存在会话记录；跨设备不保证同步隐藏已答按钮。已有页面需要刷新以加载新脚本。实现与验证范围见 [2026-11-16 更新记录](docs/fixes/2026-11-16-skills-and-async-questions.md)。

## DSH 集成

DSH 使用独立宿主，可在顶部“DSH集成”页签进入，无需把其本机端口暴露到外网。凭据由后端交换与刷新；安装、日志发现、权限和验证边界见 [DSH 集成说明](docs/DSH_INTEGRATION.zh-CN.md)。

进入后隐藏 CodexWeb 顶栏，原生页面占满窗口，只保留返回入口；手机使用紧凑按钮。需要系统重启后自动恢复时，可按说明配置 [DSH 持久用户服务](docs/DSH_INTEGRATION.zh-CN.md#linux-持久服务与开机启动)，模板见 [dsh-web.service](deploy/dsh-web.service)。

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

`npm ci --include=dev` 可避免继承生产环境时漏装构建工具。Windows 可直接运行 `npm test`；`TMPDIR=/tmp` 是 Linux/macOS 的测试示例。协议检查不等于真实 Goal 持续执行验收；真实验收应使用隔离任务、小预算和实际工具产出。

项目还包含跨平台打包与独立部署工具。仓库中有构建工作流不代表某个版本已经发布了全部平台二进制；请以本仓库 Releases 中实际存在的资产为准。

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
