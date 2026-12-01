# DSH 功能与部署指南

[首页](../README.md) · [Linux 部署](DEPLOY.zh-CN.md) · [支持范围](SUPPORT.md)

## 适用条件

本指南适用于 Linux x86_64 上同机、同用户运行的 CodexWeb 和 DSH。CodexWeb 集成基线为 `2691e28`，后续界面修正见 [预览与返回按钮记录](fixes/2026-11-17-preview-hover-and-dsh-return.md)；已适配的 DSH 为 `@deepseek-ai/dsh@0.2.2-rc.1`，要求 Node.js >=24.9.0，实际验证使用 Node.js 26.5.0。DSH 仍在快速迭代，升级版本需要重新核对认证、子路径、插件和上传接口，不能将本文直接套用于任意版本。

CodexWeb 需先能通过自己的 HTTPS 地址正常登录。新部署按 [Linux 部署](DEPLOY.zh-CN.md) 完成；已有环境沿用原服务、工作区与数据目录。本文命令仅描述部署者应执行的流程，本次文档更新没有重启或重配现网服务。

目录：

- [入口与功能](#入口与功能)
- [权限与数据边界](#权限与数据边界)
- [安装固定版本](#安装固定版本)
- [配置 CodexWeb 接入](#配置-codexweb-接入)
- [持久服务与开机启动](#持久服务与开机启动)
- [首次使用](#首次使用)
- [凭据发现与更新](#凭据发现与更新)
- [验收清单](#验收清单)
- [异常处理](#异常处理)
- [升级与备份](#升级与备份)
- [已有验证与限制](#已有验证与限制)

## 入口与功能

顶部 **DSH集成** 进入 CodexWeb 的 `/dsh` 页面。进入后隐藏 CodexWeb 顶栏，DSH 原生页面占满窗口，右上角保留 **返回 CodexWeb**；手机使用紧凑返回按钮。返回后恢复正常会话导航。

返回按钮为固定悬浮入口，使用扁平样式靠近顶部放置，不额外占用页面高度。它不会随 DSH 会话滚动或页面布局变化而移动，也不支持拖动。当前适配版本已检查会话、插件、自动化任务和模型设置视图；更换 DSH 版本或使用其他页面缩放比例时，仍需核对按钮与原生控件的位置。

```text
外部浏览器
    │ HTTPS：同一个 CodexWeb 域名及端口
    ▼
CodexWeb /dsh ──内嵌页面──▶ /integrations/dsh/
                               │ 已认证 HTTP / 流式响应 / WebSocket
                               ▼
                      同机 127.0.0.1:3080
                           DSH 原生服务
                               │ DSH 自己的模型与插件配置
                               ▼
                         模型 API / 工具 / 文件
```

浏览器不访问自己设备的 `127.0.0.1:3080`，也不需要暴露服务器的 3080 端口。本集成代理原生页面与协议，不重新实现 DSH 的聊天界面。

| 功能 | 在集成页中的操作 | 边界 |
| --- | --- | --- |
| 工作区与会话 | 使用 DSH 原生新建会话、工作区选择、历史和菜单 | DSH 会话不会自动变成 Codex 会话；工作区可访问范围由 DSH 宿主决定 |
| 消息与运行状态 | 原生编辑器、消息流、工具展示和实时连接 | 模型、上下文、计量由 DSH 管理，不能用 Codex 轮次日志代替 DSH 执行证据 |
| 模型/API 设置 | 在原生设置中添加提供商、选择协议、填写 API 地址与凭据、获取模型列表和保存 | Codex 登录或订阅不自动向 DSH 提供 API Key 或额度；第三方兼容性需单独验证 |
| 插件 | 原生插件列表、配置、启停和添加入口 | 插件下载需要 DSH 所在主机能访问对应源；插件自己的依赖、权限和服务由操作者维护 |
| 文件与图片 | 原生附件选择、预览、拖拽和上传 | CodexWeb 转发二进制/multipart 原始请求；外层反代和 DSH 的体积限制仍有效 |
| 其他原生菜单 | 保留当前 DSH 版本提供的预设、任务等入口 | 不表示 Codex Goal 与 DSH 任务已统一调度，也不承诺任意插件都已验收 |
| 连接与凭据 | 登录 CodexWeb 后由后端交换 DSH 启动凭据 | 无需把 DSH token 放进外网 URL；凭据来源必须能由后端读取 |

![DSH 原生插件页](images/codexweb-dsh-plugins.png)

![DSH 原生模型设置页](images/codexweb-dsh-models.png)

截图使用独立 DSH 状态目录，不含生产会话、真实供应商凭据或模型调用结果。

## 权限与数据边界

DSH 是独立的命令执行宿主，不继承 Codex 沙箱、目录密钥范围或审批策略。集成入口要求当前 CodexWeb 密钥同时满足：完整控制台权限、最大沙箱为完整访问、允许网络访问、审批未被设置为拒绝。目录限定或其他受限密钥不能使用该入口。

只对可信操作者授予相应密钥。不要为接入 DSH 无差别放宽其他密钥或全局 Codex 默认权限。无需再次输入 DSH token 或解锁 Codex 管理区，但 DSH 自身能访问的资源仍取决于其 Linux 用户和插件配置。

HTTP 和 WebSocket 均检查 CodexWeb 登录、来源及权限。注销、撤销或权限收窄会终止不再允许的代理连接。CodexWeb 的 Cookie 和 Authorization 不转发给 DSH；DSH 原生认证 Cookie 由网关保存在后端，原生辅助 Cookie 限定在集成子路径。其他 CodexWeb 页面继续使用原有安全策略。

| 对象 | 所属位置 |
| --- | --- |
| CodexWeb 会话、登录和访问控制 | 有效 `CC_DATA_DIR` |
| DSH 原生数据与配置 | 有效 `DSH_HOME`，示例为 `$HOME/.dsh` |
| DSH 认证交换缓存 | `CC_DATA_DIR/dsh/session.json`，权限 `0600` |
| 首次接入私有入口文件 | 默认 `CC_DATA_DIR/dsh/entry.url`，也可单独指定 |
| 本指南的 DSH 程序安装 | `$HOME/.local/share/dsh-runtime` |
| 模板启动日志 | `$HOME/.local/share/codex-console/dsh/startup.log`，权限 `0600` |

不要将这些私有状态、入口、Cookie、模型凭据或完整日志提交到仓库。程序目录与 `DSH_HOME` 分开，可以升级程序而保留原生数据。

## 安装固定版本

在未来运行两个服务的同一普通 Linux 用户下执行，Shell 为 Bash。已有安装先确认版本和目录；不要覆盖其 `DSH_HOME` 或在 3080 上重复启动。

新安装使用固定目录和固定版本，不依赖临时 npx 缓存作为服务路径：

```bash
set -e
DSH_RUNTIME="$HOME/.local/share/dsh-runtime"
DSH_HOME_DIR="$HOME/.dsh"
NODE_BIN="$(command -v node)"
"$NODE_BIN" -e 'const [a,b]=process.versions.node.split(".").map(Number); if(a<24 || (a===24 && b<9)) process.exit(1)'
install -d -m 700 "$DSH_RUNTIME" "$DSH_HOME_DIR"
npm install --prefix "$DSH_RUNTIME" @deepseek-ai/dsh@0.2.2-rc.1
"$NODE_BIN" -p 'require(process.argv[1]).version' "$DSH_RUNTIME/node_modules/@deepseek-ai/dsh/package.json"
```

预期版本为 `0.2.2-rc.1`。保留该安装目录的 `package.json` 与 lockfile，记录实际 Node.js 路径。版本不符、Node.js 检查失败或 npm 安装失败时停止，不使用不完整目录安装服务。

安装本身不会启动 DSH。先查询 3080 是否已被占用：

```bash
ss -ltn '( sport = :3080 )'
```

如果已监听，确认归属后决定沿用已有服务或安排迁移；不要直接杀掉不明进程。已有手动进程需要由操作者在 DSH 任务空闲后停止，再启用持久服务。

## 配置 CodexWeb 接入

配置应写入 CodexWeb 实际读取的环境文件：新部署为源码目录 `.env`；已有服务也可能通过 `EnvironmentFile` 使用 `service.env`。以实际 unit 为准，不同时维护两份互相冲突的值。

| 配置 | 默认值与用途 |
| --- | --- |
| `CC_DSH_URL` | `http://127.0.0.1:3080`；只允许回环 HTTP(S) origin，不接受凭据、子路径、查询或片段 |
| `CC_DSH_HOME` | `~/.dsh`；安装发现与日志查找的状态目录提示，不会替 DSH 进程设置 `DSH_HOME` |
| `CC_DSH_BIN` | 默认未指定；可指向实际 DSH 文件，帮助区分未安装与未启动；网关不会执行它 |
| `CC_DSH_TOKEN_FILE` | `CC_DATA_DIR/dsh/entry.url`；私有完整启动 URL 或裸 token 文件 |
| `CC_DSH_LOG_FILE` | 默认未指定；显式指定启动日志，推荐持久服务使用 |
| `CC_DSH_JOURNAL_UNIT` | `dsh*.service`；查找当前用户 journal 中的启动入口 |

按本指南的默认路径安装时，配置示例如下。`/home/example` 只是说明性路径，实际文件必须填写部署用户的绝对路径；环境文件不会自动展开 `$HOME`。

```dotenv
CC_DSH_URL=http://127.0.0.1:3080
CC_DSH_HOME=/home/example/.dsh
CC_DSH_BIN=/home/example/.local/share/dsh-runtime/node_modules/@deepseek-ai/dsh/lib/bin.js
CC_DSH_LOG_FILE=/home/example/.local/share/codex-console/dsh/startup.log
CC_DSH_JOURNAL_UNIT=dsh-web.service
```

修改配置后需要重启 CodexWeb 才生效；先完成任务暂停及空闲确认，沿用自己的 unit 名，不因接入 DSH 创建第二份 CodexWeb 服务。DSH 服务可以先部署，等 CodexWeb 有安全维护窗口再重启接入。

## 持久服务与开机启动

临时 `systemd-run --user` unit 不等于开机自启动。使用仓库的 [dsh-web.service](../deploy/dsh-web.service) 安装持久用户服务；模板默认的 Node.js 路径必须按实际环境覆盖。

在源码目录执行，使用上一节安装的程序路径。若是新终端，以下命令会重新定义所需变量：

```bash
set -e
PROJECT_DIR="$HOME/CodexWeb"
DSH_RUNTIME="$HOME/.local/share/dsh-runtime"
NODE_BIN="$(command -v node)"
DSH_LOG_DIR="$HOME/.local/share/codex-console/dsh"
test -f "$PROJECT_DIR/deploy/dsh-web.service"
test -f "$DSH_RUNTIME/node_modules/@deepseek-ai/dsh/lib/bin.js"
install -d -m 700 "$DSH_LOG_DIR"
touch "$DSH_LOG_DIR/startup.log"
chmod 600 "$DSH_LOG_DIR/startup.log"
install -Dm 644 "$PROJECT_DIR/deploy/dsh-web.service" "$HOME/.config/systemd/user/dsh-web.service"
install -d "$HOME/.config/systemd/user/dsh-web.service.d"
cat > "$HOME/.config/systemd/user/dsh-web.service.d/runtime.conf" <<EOF_UNIT
[Service]
WorkingDirectory=$DSH_RUNTIME
ExecStart=
ExecStart="$NODE_BIN" "$DSH_RUNTIME/node_modules/@deepseek-ai/dsh/lib/bin.js" web --host 127.0.0.1 --port 3080 --no-open
Environment="PATH=$(dirname "$NODE_BIN"):$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
EOF_UNIT
systemd-analyze --user verify "$HOME/.config/systemd/user/dsh-web.service"
systemctl --user daemon-reload
systemctl --user enable --now dsh-web.service
systemctl --user show dsh-web.service -p ActiveState -p MainPID -p FragmentPath -p Transient
```

通过条件：服务为 `active`，unit 来源为用户配置目录，`Transient=no`。若同名临时 unit 仍已加载，应先在任务空闲后停止并确认临时定义卸载，再加载持久文件，避免旧定义遮住新文件。

模板将 `DSH_HOME` 设为 `$HOME/.dsh`；如果使用不同数据目录，需要在 drop-in 中显式覆盖 `Environment=DSH_HOME=实际绝对路径`，同时让 `CC_DSH_HOME` 与之对应。不能仅修改 CodexWeb 的目录提示就期望 DSH 数据自动迁移。

配置用户驻留后，用户管理器可在未登录时启动持久服务：

```bash
loginctl enable-linger "$USER"
systemctl --user is-enabled dsh-web.service
loginctl show-user "$USER" -p Linger
```

预期分别为 `enabled` 和 `Linger=yes`。可能需要系统管理员授权。模板在异常退出后等待 5 秒重启；服务停止、程序安装损坏或达到启动频率限制时不能保证自动恢复。

`systemctl status dsh-web` 查询的是系统级服务，本指南安装的是用户级服务，正确命令为 `systemctl --user status dsh-web.service`。CodexWeb 与 DSH 的启停彼此独立。自动启动配置已存在不等于本机整机重启已验收。

## 首次使用

1. 用有 DSH 权限的密钥登录 CodexWeb，进入 **DSH集成**。状态正常后显示原生页面，按 DSH 的首次使用提示继续。
2. 在原生页面选择或创建工作区。目录位于服务器，权限由 DSH 的 Linux 用户决定；不要把浏览器本地目录误当服务器目录。
3. 打开原生账号菜单 → **设置 → 模型**。已有提供商按其原生表单配置；自定义 API 需填写可识别的 Provider ID、显示名称、协议、实际 API 地址及凭据。
4. 使用 **获取可用模型** 时，核对模型列表与预期供应商一致；保存后关闭并重新打开设置，再整页刷新，确认配置回显。已保存密钥可能只显示掩码，不应期待页面回显明文。
5. 打开 **插件**，检查所需插件是否启用、配置是否完整。添加第三方插件前核对来源与权限，保存后重新打开确认状态；插件安装失败不等于整个代理失效。
6. 新建专用测试会话，选择模型和预设，再按自己的预算决定是否发送真实模型请求。仅保存提供商或获取目录，不能证明模型推理成功。
7. 选择一个非敏感小文件和一张测试图片，检查附件预览；再拖拽一个文件确认请求可用。发送消息前核对工作区与附件，上传成功不等于模型已收到并理解文件。
8. 点击 **返回 CodexWeb**，应恢复原顶栏及会话入口。DSH 的数据仍由 DSH 保存，不会因返回而迁移进 Codex 会话。

## 凭据发现与更新

DSH 启动 token 用于后端入口交换；认证 Cookie 保存于 `CC_DATA_DIR/dsh/session.json`。iframe URL 固定使用 `/integrations/dsh/`，不携带 token。现有 Cookie 仍有效时，不需要反复读取启动入口。

需要重新交换时，网关按有界规则查找这些来源：显式入口文件、显式日志、DSH home 与 logs 下的候选日志、Linux 可识别 DSH 进程重定向到普通文件的 stdout/stderr，以及当前用户的 systemd journal。日志中的入口需要包含可识别的 `dsh web:` 行。未落盘的旧终端输出无法可靠恢复。

推荐为持久服务配置 `CC_DSH_LOG_FILE`，与模板的 `startup.log` 对齐。token 更换后，后端只有读到新入口才可以自动接入；“自动处理”不代表绕过 DSH 认证。

若自动发现失败，可在服务所属用户的私有终端写入首次入口。先将 `DSH_ENTRY_FILE` 调整为该部署实际配置的 token 文件；以下示例与 Linux 部署手册的数据目录一致：

```bash
set -e
DSH_ENTRY_FILE="$HOME/.local/share/codexweb/dsh/entry.url"
install -d -m 700 "$(dirname "$DSH_ENTRY_FILE")"
umask 077
read -r -s -p '粘贴 DSH 本次启动的完整入口 URL：' DSH_ENTRY
printf '\n'
test -n "$DSH_ENTRY"
printf '%s\n' "$DSH_ENTRY" > "$DSH_ENTRY_FILE"
chmod 600 "$DSH_ENTRY_FILE"
unset DSH_ENTRY
```

输入不会回显或作为命令写入 Shell 历史。不要把实际入口放进外网地址、README、工单或截图。写入后刷新集成页；仍提示凭据缺失时，核对运行用户、文件权限、端口及该 token 是否来自当前 DSH 进程。

## 验收清单

由部署者在实际外部网络、真实 HTTPS 域名下执行。下面是待执行的判据，不预填为“已通过”。

| 检查层级 | 操作 | 通过条件 |
| --- | --- | --- |
| 服务与监听 | 查询两个用户 unit，检查 3080 | CodexWeb 与 DSH 均 active；3080 只监听回环 |
| 原生页面 | 登录后打开 DSH集成 | 不再要求手填 DSH token；页面与菜单显示正常；原生页面占满窗口 |
| 同源资源 | 检查浏览器 Network | 资源与 API 经 `/integrations/dsh/`，没有访问浏览器本机 3080，没有认证/路径错误 |
| 实时连接 | 打开原生页面并操作菜单 | WebSocket 连接成功且有双向消息；代理不缓冲流式更新 |
| 模型设置 | 新增自己的测试提供商，保存并整页刷新 | 地址、协议与模型选择回显正确，凭据状态保留；目录请求成功不等于推理成功 |
| 插件 | 修改一个可恢复的测试配置，保存并刷新 | 值与启用状态回显一致；测试后恢复原设置 |
| 附件 | 选择文件、图片并拖拽测试文件 | 请求成功，名称与预览正常；无 413、路径或 multipart 错误 |
| 模型请求 | 在专用会话发送有预算的小请求 | 选定模型产生预期回答；此项需要真实提供商权限和额度 |
| 返回与刷新 | 返回 CodexWeb，再进入并刷新 | 两个入口均正常，DSH 原生状态按其自身规则保留 |
| 服务恢复 | DSH 空闲时经授权停止并启动用户服务 | 集成重新可用，旧 Cookie 失效时可从日志取得新入口 |
| 开机恢复 | 计划维护窗口中重启操作系统后复核 | 两个服务、实际外网访问、插件和设置均恢复；仅 enabled 不足以通过 |

外层反代需要保留整条 CodexWeb 路径、WebSocket Upgrade 和流式响应，避免压缩/缓冲造成延迟，并为附件设置合适的请求体上限。不要把 3080 直接公开作为问题的替代解决方法。

## 异常处理

| 状态或现象 | 定位与处理 |
| --- | --- |
| `未安装 DSH` / `not_installed` | 确认固定安装目录；`CC_DSH_BIN` 可帮助区分安装与运行状态，但不会自动安装 |
| `DSH 未启动` / `not_running` | 同用户检查 `systemctl --user status dsh-web.service`、实际 Node.js 路径和 3080 端口 |
| 接入凭据提示 / `auth_required` | 确认入口来自当前进程；日志/入口文件对 CodexWeb 用户可读，日志保留 `dsh web:` 行 |
| 无权访问 | 核对当前密钥的完整控制台、沙箱、网络及审批权限；不要关闭整个站点认证 |
| 模型列表失败 | 核对 DSH 主机到供应商的网络、协议、API 根地址和凭据；检查 JSON/RPC 业务错误，不只看 HTTP 200 |
| 保存后不回显 | 先检查原生请求的业务结果，再刷新；核对实际 DSH_HOME，避免误连另一实例 |
| 插件页空白或资源 404 | 核对 DSH 版本和子路径；升级后重新验证，不能用任意旧版本替换已适配版本 |
| 附件 413 或拖拽失败 | 检查外层反代与 DSH 限制、浏览器文件权限和原始上传请求；不要将 multipart 改写为 JSON |
| WebSocket 失败 | 检查 HTTPS/WSS、Origin/Host、Upgrade 转发和登录是否失效 |
| 重启后无法打开 | 检查持久 FragmentPath、Transient、enabled、Linger、Node.js 绝对路径及日志可读性 |

启动日志可能包含 token；只在私有终端检查，分享问题时仅提供脱敏后的错误类型、版本和时间。不要直接上传整个日志或环境文件。

## 升级与备份

先核对两个服务当前使用的程序和数据目录。DSH 数据与模型凭据属于 `DSH_HOME`，网关交换状态属于 CodexWeb 数据目录；备份应分别覆盖，置于私有位置。

修改版本前，确认 DSH 自身没有运行任务；Codex Goal 的暂停不能代替 DSH 任务的空闲确认。停止 DSH 后保存其数据、固定安装目录的版本与 lockfile，再升级程序并重新检查本文验收项。不要以删除 `DSH_HOME` 的方式“修复”登录，也不要让回滚覆盖升级后产生的新会话。

回退时恢复经过确认的旧程序及对应依赖，再检查数据格式兼容性。DSH 升级若已迁移数据，不承诺旧版可直接读取；保留现场并按上游迁移说明处理。CodexWeb 版本回退不自动回退 DSH 数据或恢复 Goal。

## 已有验证与限制

既有验证记录覆盖 DSH 0.2.2-rc.1 的插件菜单、模型/API 配置保存与整页刷新回显、插件配置与启停、文件/图片上传、拖拽、原生资源、流式响应、WebSocket、权限限制与登出撤销。模型配置检查使用隔离实例和虚拟凭据，没有调用真实付费模型。

已有持久服务检查确认 `enabled`、持久定义、`Transient=no`、用户驻留及实际服务停止/启动后的集成恢复；整机重启尚未实测。既有浏览器检查使用测试域名映射或现网回环入口，真实外网客户端链路尚未独立验收。插件市场的所有第三方插件、任意供应商和任意版本均不在已验证范围内。

实现与历史证据范围见 [DSH 更新记录](fixes/2026-11-16-dsh-integration.md)；当前会话阅读功能见 [2026-11-17 更新记录](fixes/2026-11-17-conversation-reading.md)。本次截图重新使用当前上线的前端、独立 DSH_HOME 和合成会话生成，不包含生产数据。

上游资料：[DSH 项目](https://github.com/deepseek-ai/deepseek-harness)、[子路径部署说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/public-deployments.md)。上游主分支可能已变化，本文的服务参数与认证描述以明确记录的适配版本及本仓库实现为准。

## 工作区会话导航

统一导航栏会保留原生 DSH 页面。使用兼容的 DSH Web 时，可通过仓库中的 `deploy/dsh-codexweb/web.patch.yml` 启用会话直达及项目联动。

以 `dsh --patch /absolute/path/to/deploy/dsh-codexweb/web.patch.yml --profile web` 启动，保留现有 `DSH_HOME`、监听地址和端口，随后按部署方式重启 DSH。展开会话链接后，可以从原生 DSH 页面切换会话；CodexWeb 随之更新链接。未启用插件时，仍可在原生 DSH 页面选择会话。
