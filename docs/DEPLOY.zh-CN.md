# Linux 服务端部署

[English](DEPLOY.md) · [支持范围](SUPPORT.md) · [DSH 集成](DSH_INTEGRATION.zh-CN.md)

## 适用范围

本手册面向在 Linux x86_64 主机上部署 CodexWeb 的维护者，使用 Bash、systemd 用户服务和内置 HTTPS。浏览器可以位于其他电脑或手机；Windows/macOS 服务端、便携安装包、上游一键部署器与 Tailscale/Funnel 不属于本文的已验证路径。

当前代码基线为 `2691e28`，实际运行环境使用 Node.js 26.5.0、Codex CLI 0.164.0。CodexWeb 的依赖声明为 Node.js >=22.13；同时部署已适配的 DSH 0.2.2-rc.1 时要求 Node.js >=24.9.0。下述命令及参数已与当前源码核对，文档改写期间没有在全新服务器上重装，也没有实际执行整机重启。

## 部署前准备

在将来运行服务的普通 Linux 用户下操作，不使用 root 运行开发代理。准备以下条件：

- 已安装 Node.js、npm、Git；执行 `node --version`、`npm --version`、`git --version` 确认命令可用。Node.js 程序需要固定、长期有效的路径。
- 已取得本仓库读取权限。私有仓库克隆使用自己的 GitHub SSH 凭据，不把凭据放入 URL。
- 有一个指向该服务器的 HTTPS 域名及其有效证书。下面示例使用保留域名 `codex.example.com`，必须替换为自己的实际域名。
- 运行用户能读取证书和私钥，其他无关用户不能读取私钥。证书续期由自己的证书管理流程负责。
- 防火墙/NAT 允许浏览器访问选定的 CodexWeb 端口。示例为 8787；如果改成 443，需另行配置低端口绑定权限，不要因此直接改用 root。
- 有可供用户服务使用的 systemd 管理器。`systemctl --user status` 应可连接；SSH 会话缺少用户 D-Bus 时先修复登录环境，不要启动第二份服务绕过问题。

确认源码目录、应用数据目录和工作区分别位于预期磁盘，空间足够容纳依赖、构建、会话与附件。应用数据目录与工作区不能互相包含，也不能直接把 home 或文件系统根目录当工作区。

## 1. 获取并构建源码

在服务所属用户的 Linux 终端执行；以下以 `$HOME/CodexWeb` 为源码目录。已有部署应沿用原目录，不重复克隆或创建新数据库。

```bash
set -e
cd "$HOME"
git clone git@github.com:leafsys1/CodexWeb.git
cd CodexWeb
git rev-parse HEAD
npm ci --include=dev
npm run typecheck
npm run build
```

通过条件：构建退出码为 0，`dist/server/index.js` 与 `dist/web/index.html` 均存在。依赖安装或构建失败时停止，先检查 Node.js 版本、锁文件和首个错误，不启动部分构建产物。

```bash
test -f dist/server/index.js
test -f dist/web/index.html
```

## 2. 配置 HTTPS 与存储

本节继续在源码目录执行。先替换域名和证书位置；所有路径都由本节变量明确产生。`.env` 已存在时不得覆盖，改为核对既有配置。

```bash
set -e
PROJECT_DIR="$(pwd -P)"
NODE_BIN="$(command -v node)"
PUBLIC_URL="https://codex.example.com:8787"
DATA_DIR="$HOME/.local/share/codexweb"
WORKSPACE_DIR="$HOME/codexweb-workspace"
TLS_CERT="$HOME/.config/codexweb/tls/fullchain.pem"
TLS_KEY="$HOME/.config/codexweb/tls/privkey.pem"

test -x "$NODE_BIN"
test -r "$TLS_CERT"
test -r "$TLS_KEY"
test ! -e .env
install -d -m 700 "$DATA_DIR" "$WORKSPACE_DIR"
umask 077
cat > .env <<EOF_CONFIG
CC_HOST=0.0.0.0
CC_PORT=8787
CC_PUBLIC_ORIGIN=$PUBLIC_URL
CC_ALLOWED_HOSTS=${PUBLIC_URL#https://}
CC_TLS_CERT=$TLS_CERT
CC_TLS_KEY=$TLS_KEY
CC_DATA_DIR=$DATA_DIR
CC_WORKSPACE_ROOT=$WORKSPACE_DIR
CC_CODEX_SANDBOX=workspace-write
CC_CODEX_APPROVAL=on-request
CC_CODEX_NETWORK=false
CC_API_ENABLED=false
EOF_CONFIG
chmod 600 .env
```

逐条确认检查命令成功后再写文件；不要忽略 `test` 的失败继续执行后半段。示例 URL 只能是 origin，不带路径、查询或片段。非标准端口同时出现在浏览器地址、`CC_PUBLIC_ORIGIN` 和 Host 白名单中。

`.env` 在服务的 `WorkingDirectory` 加载，不是终端变量的永久保存机制。新终端需要重新定义本节 Shell 变量；服务读取的是实际文件。配置字段详见 [.env.example](../.env.example)。独立 Codex 状态默认跟随运行用户的 `CODEX_HOME` 或原生默认目录；已有部署应保持原值，不能因换服务名创建新的登录状态。

## 3. 安装用户服务

仍在上节终端和源码目录执行，继承 `PROJECT_DIR`、`NODE_BIN`。若换过终端，先重新设置并核对它们。此处仅适用于还没有 CodexWeb 服务的新安装；旧服务名可能是 `codex-console.service`，应继续维护已有 unit。

```bash
set -e
: "${PROJECT_DIR:?请先设置实际源码目录}"
: "${NODE_BIN:?请先设置实际 Node.js 路径}"
install -Dm 644 deploy/codexweb.service "$HOME/.config/systemd/user/codexweb.service"
install -d "$HOME/.config/systemd/user/codexweb.service.d"
cat > "$HOME/.config/systemd/user/codexweb.service.d/runtime.conf" <<EOF_UNIT
[Service]
WorkingDirectory=$PROJECT_DIR
ExecStart=
ExecStart="$NODE_BIN" "$PROJECT_DIR/dist/server/index.js"
Environment="PATH=$(dirname "$NODE_BIN"):$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
EOF_UNIT
systemd-analyze --user verify "$HOME/.config/systemd/user/codexweb.service"
systemctl --user daemon-reload
systemctl --user enable --now codexweb.service
systemctl --user status codexweb.service
```

通过条件：`ActiveState=active`、进程路径为预期构建。失败时查看本服务日志，避免打印整个环境文件或私密初始化链接到公共渠道。

```bash
systemctl --user show codexweb.service -p MainPID -p ActiveState -p ExecMainStartTimestamp -p FragmentPath
journalctl --user -u codexweb.service -n 50 --no-pager
```

首次启动日志会给出一次性初始化链接；只在自己的浏览器打开，设置所有者密码、验证器并保存控制台密钥。完成后使用密钥登录，按需信任浏览器。在 **控制台 → 订阅配置** 中登录 Codex 或配置已有 API。应用健康与 Codex 登录就绪是两个独立检查。

## 4. 验证访问

先在服务主机使用实际 HTTPS 域名检查健康接口；证书应与域名匹配，正式验收不使用 `curl -k` 绕过证书错误。

```bash
PUBLIC_URL="https://codex.example.com:8787"
curl --fail --silent --show-error "$PUBLIC_URL/api/health"
```

预期返回 JSON 且 `ok` 为 `true`。这只证明应用响应；继续在真实外部网络完成以下检查：

1. 打开相同 URL，证书无错误，登录及静态资源加载正常。
2. 确认 Codex 就绪，在专用测试会话发送一条小请求并核对回复；连续发送第二条，排除仅首条可用的问题。真实请求可能消耗账户额度，应使用自己的测试预算。
3. 刷新后可重新进入该会话；消息搜索、预览跳转、时间及文件面板状态可用。
4. 如安装 DSH，执行 [DSH 验收清单](DSH_INTEGRATION.zh-CN.md#验收清单)。不要用 CodexWeb 健康响应代替 DSH 连接或模型验收。

远端浏览器的 `127.0.0.1` 指向浏览器所在设备，不是服务器。外部访问必须使用服务器可达的实际 HTTPS origin。

## 5. 配置开机启动

用户服务与系统服务是不同作用域，查询时始终使用 `--user`。要在未登录时也运行，需要开启用户驻留；此操作可能需要系统管理员授权。

```bash
loginctl enable-linger "$USER"
systemctl --user is-enabled codexweb.service
systemctl --user show codexweb.service -p FragmentPath -p Transient
loginctl show-user "$USER" -p Linger
```

通过条件：`enabled`、持久 unit 文件、`Transient=no`、`Linger=yes`。这些证明配置已启用，不能冒充整机重启恢复已验证。计划整机重启前保存任务检查点并暂停 Goal；重启后按第 4 节重新检查真实访问。DSH 的自启动另行配置。

## 反向代理分支

已有 HTTPS 反代时，可以让 CodexWeb 只监听 `127.0.0.1:8787`，设置外部 HTTPS `CC_PUBLIC_ORIGIN` 与精确 `CC_ALLOWED_HOSTS`，按实际可信代理配置 `CC_TRUST_PROXY`，并去掉应用内 TLS 配置。不要同时保留两套不一致的入口配置。

反代需要将整个站点送往 CodexWeb，保留 Host，并支持 WebSocket Upgrade、流式响应和上传体积。DSH 的 `/integrations/dsh/` 也必须先经过 CodexWeb；不能另建一条绕过其认证的 3080 直连。本文未提供特定反代产品的已验证模板，部署者须按自己的代理版本和外网链路完成验收。

## 升级、备份与恢复

升级会中断连接。先记录实际 unit、`WorkingDirectory`、源码 commit、Node.js 路径、数据目录、Codex 状态目录和 `.env`。确认没有运行轮次、排队消息、待答问题及审批；Goal 即使当前无轮次也可能续跑，应由操作者明确暂停并保存检查点。不要自动恢复 Goal。

在服务停止后备份旧 `dist/`、配置及应用数据；备份必须在工作区外的私有目录，包含 SQLite 的一致状态。记录旧 commit 和 lockfile。DSH 数据单独管理，CodexWeb 备份不等于 DSH 备份。

标准顺序为：暂停并确认空闲 → 停止实际用户服务 → 完成备份 → 获取已审阅的源码 → `npm ci --include=dev` → 类型检查与构建 → 启动 → 执行第 4 节验收。不要在运行目录中一边覆盖构建一边让旧进程继续接收新请求。

若构建失败，保持服务停止，回到记录的旧源码与锁文件，重新安装对应依赖，再恢复旧 `dist/` 和原配置，启动后核对。若新版已产生新会话数据，应用回退不能直接覆盖为旧数据库；存在 schema 不兼容时先停止并制定迁移方案。没有可定位备份时，不执行猜测性的恢复命令。

## 常见问题

| 现象 | 检查与处理 |
| --- | --- |
| `Unit ... could not be found` | 确认是否漏了 `--user`，以及是否使用了错误服务名；查询安装该服务的同一 Linux 用户 |
| 服务无法找到 Node.js | 核对 drop-in 的绝对路径，不依赖交互式 nvm 初始化；路径失效后修正并重新加载 unit |
| Host/Origin 拒绝 | 核对实际 HTTPS 域名及端口、精确白名单和反代 Host；不要关闭认证或来源检查 |
| 证书错误 | 核对域名、完整证书链、有效期及私钥权限；先修复 TLS 再做登录验收 |
| 本机正常、外网失败 | 检查 DNS、防火墙、NAT、代理、WebSocket 和上传限制；从真实外部网络复核 |
| 页面旧、后端新 | 完整刷新浏览器；确认入口页与资源来自同一发布，不删除仍被旧页面引用的哈希资源 |
| DSH 页面不可用 | 按 DSH 手册区分未安装、未启动、凭据缺失与权限不足，不重装 CodexWeb 数据库 |
