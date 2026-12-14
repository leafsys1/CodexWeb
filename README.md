# CodexWeb_team 部署手册

`CodexWeb_team` 是 CodexWeb 的 Docker 部署分支，保留完整 Web 应用源码、AGY 集成源码、依赖锁文件及容器启动和测试脚本。使用同一个容器部署 CodexWeb、Google Antigravity（AGY）和 DeepSeek Harness（DSH），三个服务通过各自的账户或 API Key 登录，Web 入口均由 CodexWeb 提供访问控制。20261214-r1 为容器增加独立的 HOME 挂载和 DSH 目录校验，统一三套侧栏操作，恢复会话收纳接口，改进移动端阅读和侧聊启动。详细变化见[发布说明](RELEASE_NOTES.md)。

## 1. 版本与环境

Docker Hub 镜像 [leafsys1/codexweb](https://hub.docker.com/r/leafsys1/codexweb/tags) 支持公开拉取。

| 项目 | 发布版本及说明 |
| --- | --- |
| 镜像标签 | `leafsys1/codexweb:20261214-r1`、`leafsys1/codexweb:latest`（后者可能更新） |
| 镜像摘要 | 从 Docker Hub 的版本标签查看，或执行 `docker buildx imagetools inspect leafsys1/codexweb:20261214-r1` |
| 平台 | Linux x86-64（`linux/amd64`） |
| Codex CLI | 0.177.1 |
| DSH | 0.2.2-rc.1 |
| AGY | 首次启动安装官方 ACP 兼容版本。首次启动时由 Google 官方安装器下载，实际版本以日志为准 |

镜像包含 CodexWeb、Codex CLI、DSH、AGY WebUI 和完整容器启动所需的运行依赖。Google 专有 AGY CLI 不预置在分发镜像中，首次启动时由官方安装器选择当前平台版本并核验 SHA512，之后保存在 `/state/bin`，启动程序还会检查版本及 ACP 子命令。镜像不含本机凭据、用户工作区或运行状态。

准备一台 Linux x86-64 Docker 主机，安装 Docker Engine 和 Docker Compose v2（仅 Compose 方案使用），确保可访问 Docker Hub、Google AGY 下载地址及所用模型服务。以下示例在宿主机普通用户的 Bash 终端执行，调用 Docker 命令的用户须具备操作 Docker 的权限。部署目录必须具有可读写的空间，`8787` 宿主端口未被占用。若以 root 管理 Docker，请将 `PUID` 和 `PGID` 配置为实际工作区所有者的非零数字 UID/GID，且保证该用户拥有相应目录的读写权限。

## 2. Docker 部署手册（直接运行镜像）

**已有部署请先阅读第 7 节。** 以下建目录命令只适用于首次部署。旧容器的 HOME 可能存有真实仓库、笔记和 SSH 配置。直接挂载空目录会遮住原文件。

此方案仅需 Docker，无需下载项目源码。在一处专用部署目录中执行：

```bash
mkdir -p codexweb-deploy
cd codexweb-deploy
mkdir -p workspace state node-home
chmod 700 state node-home

docker pull leafsys1/codexweb:latest
docker run -d --name codexweb --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  --add-host=host.docker.internal:host-gateway \
  --mount type=bind,source="$PWD/workspace",target=/workspace \
  --mount type=bind,source="$PWD/node-home",target=/home/node \
  --mount type=bind,source="$PWD/state",target=/state \
  -e PUID="$(id -u)" -e PGID="$(id -g)" \
  -e CC_PUBLIC_ORIGIN=http://127.0.0.1:8787 \
  leafsys1/codexweb:latest

docker ps --filter name=codexweb
docker logs -f codexweb
```

按 Ctrl+C 退出日志查看，容器继续运行。如需固定版本，使用镜像 `leafsys1/codexweb:20261214-r1`，或通过 `docker image inspect --format '{{index .RepoDigests 0}}' leafsys1/codexweb:20261214-r1` 获取拉取后的完整摘要。对应修改拉取和运行命令中的镜像引用。

如果 Docker 已有同名容器，先核对其运行状态与挂载目录；只有明确要替换时，才在任务结束并备份数据后停止、移除原容器。避免将新的发布实例直接覆盖共享的工作区或私有状态。

### 2.1 Docker Compose 部署手册

通过本分支的 `compose.yaml` 管理容器，适合希望保留可重复配置和升级命令的部署方式。源码仓库为私有仓库，克隆需要 GitHub 读取权限；Docker Hub 镜像可公开拉取。首次启动前，下载分支源码并进入仓库根目录：

```bash
git clone --branch CodexWeb_team --single-branch https://github.com/leafsys1/CodexWeb.git CodexWeb_team
cd CodexWeb_team
mkdir -p workspace state node-home
chmod 700 state node-home
export PUID="$(id -u)" PGID="$(id -g)"

docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps
docker compose logs -f codexweb
```

Compose 文件默认使用 `leafsys1/codexweb:latest`、绑定本机 `127.0.0.1:8787`、自动重启策略 `unless-stopped`。如需锁定镜像，在本地 `compose.yaml` 中将 `image` 修改为上述固定版本或 Docker Hub 发布摘要，再拉取并启动。若宿主机存在其他同端口服务，先选择不同宿主端口，并相应设置 `CC_PUBLIC_ORIGIN`；例如将映射改为 `127.0.0.1:8877:8787` 时，把 `CC_PUBLIC_ORIGIN` 设为 `http://127.0.0.1:8877`。

`PUID` / `PGID` 与宿主机挂载目录的所有者对应。Docker Desktop 可按需采用 Compose 默认值 1000/1000。修改 Compose 的 `./workspace:/workspace` 挂载项，或者在直接运行 Docker 时改用已有项目的绝对路径作为 bind mount 源，即可挂载已有项目。启动程序不会递归修改宿主机工作区权限。`state` 是本地私有运行目录，独立于镜像持久化，不能提交 Git 或复制进镜像。

### 2.2 检查容器就绪

对任一部署方式，在 Docker 主机执行：

```bash
curl -fsS http://127.0.0.1:8787/api/health
```

预期返回 `{"ok":true}`。这仅表示 CodexWeb HTTP 服务就绪，三个模型服务仍需分别登录。第一次运行时 AGY 下载可能需要几分钟。若下载失败，启动程序会后台重试，CodexWeb 和 DSH 可以独立启动。AGY 安装成功时日志显示类似 `[AGY] CLI 1.5.18 supports ACP.`，以实际下载版本为准。

以下使用 Compose 命令举例。若通过直接 Docker 方式部署，把 `docker compose logs codexweb` 换成 `docker logs codexweb`，把 `docker compose exec --user node codexweb` 换成 `docker exec --user node -it codexweb`；其他运维命令相应使用直接 Docker 的命令。不要用 root 用户运行 Agent 登录命令。

## 3. 初始化 CodexWeb

首次启动时，在 `docker compose logs codexweb` 中查找一次性初始化链接。只在自己的浏览器打开该链接，设置至少 12 个字符的所有者密码，完成后保存页面一次性显示的控制台密钥。以后可使用该密钥登录，进入控制台管理功能时输入所有者密码。

初始设置链接如已过期，可在尚未初始化的容器中重新生成：

```bash
docker compose exec --user node -w /opt/codexweb/codexweb codexweb npm run setup -- --setup-link
```

在运行 Docker 的本机访问 [http://127.0.0.1:8787](http://127.0.0.1:8787)。默认只向宿主机的回环地址发布端口，远端访问请使用第 6 节的 HTTPS 方案或受控 SSH 转发。

## 4. 登录三个模型服务

### Codex / ChatGPT

1. 在 Web 顶部点击 **控制台 → 订阅配置**，在 *账户* 中点击 **登录 ChatGPT**。页面生成官方设备授权链接和一次性设备码。
2. 在 ChatGPT 个人账户安全设置中启用设备码授权。企业工作区需由管理员启用相应权限。打开页面给出的官方链接，输入设备码，完成授权。
3. 回到 CodexWeb 刷新账户状态，确认已登录。在工作区创建会话，发送简短测试消息，检查是否得到回复。

若 Web 授权暂不可用，可在宿主机终端使用官方 CLI 设备登录：

```bash
docker compose exec --user node codexweb codex login --device-auth
docker compose exec --user node codexweb codex login status
```

CLI 显示已登录后刷新 Web 界面。若运行中的 Codex 未刷新凭据，先结束运行请求和 Goal，再重启容器。

### AGY / Google Antigravity

1. 点击左侧应用栏的 **Antigravity**。若服务暂不可用，等待官方 CLI 下载完成。若要求解锁管理权限，在右侧设置抽屉中完成解锁。
2. 点击 **使用 Google 登录**，随后点击 **打开 Google 官方授权页面**，在 Google 页面登录自己的账号并授权。
3. 将官方页面提供的授权码或完整返回地址粘贴到 AGY 集成的输入框，点击 **确认**。
4. 选择 `/workspace` 下的项目，创建会话。登录后的模型、思考等级和执行模式以实际账户和 CLI 返回为准。

AGY 会话使用可直接打开的会话链接，支持从 Codex 的项目会话菜单新建、恢复原生历史、流式输出、实时审批、停止、排队、文件预览、消息定位和 Markdown 导出。可用的 Goal、上下文压缩等指令由 AGY 在会话中公布，经原生 ACP 执行。图片输入也按 AGY 声明开启。重命名、置顶和归档记录在 Web 侧，原生会话历史由 AGY 保存。当前接入使用的 ACP 接口缺少独立的 Goal 暂停、会话分支、运行中补充指令及永久删除操作。

可选终端登录路径（需先完成 CLI 安装）：

```bash
docker compose exec --user node codexweb /state/bin/agy --version
docker compose exec --user node codexweb /state/bin/agy acp --login
```

AGY WebUI 与终端 CLI 使用同一容器用户及其持久化的 `~/.gemini`。登录流程将 Google 凭据交由官方 CLI 持有，WebUI 不保存 OAuth 令牌或授权码。

### DSH / DeepSeek Harness

1. 点击左侧应用栏的 **DeepSeek Harness**，进入 DSH 原生页面。
2. 在原生账户菜单进入 **设置 → 模型**，选择 DeepSeek 官方提供商，填写自己的 API Key，保存设置并选择实际可用的模型。也可按该页面支持的协议配置自定义提供商、API 地址、API Key 和模型列表。
3. 在工作区新建会话并发起测试请求。DSH 在容器内部生成 Web 入口凭据，由 CodexWeb 完成认证转接，用户无需手动复制该凭据。

容器随 DSH Web 启动会话扩展和全文搜索。可从 Codex 项目菜单在相同目录创建 DSH 会话，也可刷新或直接打开 `/dsh/s/<会话ID>`。Goal、排队与引导、会话分支、审批、子代理和文档预览由 DSH 的原生界面提供。

如采用环境变量配置 DeepSeek 官方服务，可在部署时向容器传入 `DEEPSEEK_API_KEY`，或通过容器的 `/state/dsh/.env` 提供。使用浏览器设置可避免将 API Key 留在 Shell 历史中。

Codex 会话工具栏的 **子代理** 入口按状态展示原生子代理，包含模型、思考级别和父子层级。点击任一子代理可查看其只读会话历史；侧边对话也提供独立的子代理入口。

三个服务的订阅、额度、模型可用性和账号互相独立。容器健康检查、协议握手或模拟测试并不能证明真实账户的推理请求成功，需要分别完成上述授权及测试请求。

## 5. Clash 及代理网络

容器访问外网时支持常规 HTTP/HTTPS 代理环境变量。Clash/Mihomo 推荐使用支持 HTTP CONNECT 的 HTTP 或 mixed 端口。若 Clash 运行在 Docker 主机、端口为 7890，可在部署目录的终端执行。先结束运行请求和 Goal，避免容器重建时中断任务：

```bash
export HTTP_PROXY=http://host.docker.internal:7890
export HTTPS_PROXY=http://host.docker.internal:7890
export ALL_PROXY=http://host.docker.internal:7890
export NO_PROXY=localhost,127.0.0.1,::1
docker compose up -d --force-recreate
```

按实际 Clash 端口替换 7890。Compose 已配置 Linux 的 `host.docker.internal:host-gateway`。Clash 须监听容器可达的地址，并按实际网络限制访问范围。仅监听宿主机 127.0.0.1 的代理通常不能从桥接容器直接访问。

小写的 `http_proxy`、`https_proxy`、`all_proxy`、`no_proxy` 同样支持。启动程序对大小写变量进行兼容处理，并把环回地址加入代理例外，避免通过外部代理访问内部 DSH 和 AGY 服务。若同时设置两种形式，应保持相同值。Docker Compose 中，当前终端已导出的环境变量优先于 `--env-file`；如果宿主机代理指向 `127.0.0.1`，请为 Compose 显式设置容器可达的代理地址，不要让宿主机的环回代理覆盖该配置。

使用直接 Docker 方式新建容器时，在镜像参数之前添加代理环境变量，例如：

```bash
-e HTTP_PROXY=http://host.docker.internal:7890 \
-e HTTPS_PROXY=http://host.docker.internal:7890 \
-e ALL_PROXY=http://host.docker.internal:7890 \
-e NO_PROXY=localhost,127.0.0.1,::1
```

这是 `docker run` 命令的参数片段。已有容器如需修改代理环境变量，请保留原挂载配置，在任务结束后停止并移除旧容器，再按原部署命令附加上述参数重建。以上变量作用于运行中的容器，不会自动配置 Docker 守护进程拉取镜像的代理。设备授权页面在使用者本机浏览器打开，浏览器也须能访问相应的官方登录服务。

检查容器内的外网访问：

```bash
docker compose exec --user node codexweb curl -sS -o /dev/null -w '%{http_code}\n' https://antigravity.google/cli/install.sh
docker compose exec --user node codexweb curl -sS -o /dev/null -w '%{http_code}\n' https://auth.openai.com/
```

第一个请求预期返回 200，第二个响应的状态码取决于服务端，至少应建立连接并完成 TLS 验证。若出现 DNS、代理连接或 TLS 错误，检查 Clash 监听地址、端口、容器代理设置和主机证书信任链。带密码的代理地址应作为本地秘密管理，不要公开包含它们的环境文件、容器 inspect 输出或日志。

## 6. 安全边界及 HTTPS 反代

默认以 Docker 作为外层隔离边界，Codex 采用 `CC_CODEX_SANDBOX=danger-full-access`、`CC_CODEX_APPROVAL=on-request`、`CC_CODEX_NETWORK=true`。AGY 保留自身的 ACP 工具授权。部分 Docker 运行环境无法创建嵌套 OS 沙箱。不要使用 `--privileged`、挂载 Docker socket 或将宿主机系统根目录、家目录整体挂入容器。完全访问意味着 Agent 可以访问容器中它有权限读取的状态与工作区，应使用可信项目并审查执行动作。

如宿主机支持 Codex 嵌套沙箱，可按需在 Compose 中改为 `CC_CODEX_SANDBOX=workspace-write` 并限制网络访问，随后根据实际 Docker 和内核配置验证命令执行。[Codex 安全与审批文档](https://learn.chatgpt.com/docs/agent-approvals-security)

远程部署时建议保留宿主机的 `127.0.0.1:8787` 端口绑定，由可信 HTTPS 反向代理终止 TLS。在部署配置中设置：

- `CC_PUBLIC_ORIGIN` 为浏览器实际访问的完整 HTTPS origin，例如 `https://console.example.com`，非默认端口也需写入。
- `CC_ALLOWED_HOSTS` 为需要额外允许的精确主机及端口（仅使用 `CC_PUBLIC_ORIGIN` 时可留空）。
- `CC_TRUST_PROXY` 为容器所见的实际可信代理地址或专用网络范围。主机反代通过 Docker 桥接转发时，通常并非容器回环地址。
- `CC_ALLOW_INSECURE_HTTP=false`。

反代须保留 Host、正确传递 HTTPS scheme，支持 WebSocket、SSE 和所需的上传体积。DSH 和 AGY 的 3080、3999 端口保留在容器内部，由 CodexWeb 认证代理统一访问。应通过实际外部访问路径验证登录、工作区、三个集成入口和流式对话。

## 7. 持久化、升级和检查

| 容器目录 | 内容 | 宿主机默认位置 |
| --- | --- | --- |
| `/workspace` | 用户代码及工作区 | `./workspace` |
| `/home/node` | DSH 工作区、隐藏文件与用户配置 | `./node-home` |
| `/state/codexweb` | 控制台数据库、密钥、配置、网关凭据 | `./state/codexweb` |
| `/state/codex` | Codex 登录及会话 | `./state/codex` |
| `/state/agy` | AGY 登录及会话（映射到 `~/.gemini`） | `./state/agy` |
| `/state/user-data` | 持久化的 Linux Secret Service 密钥环，用于官方 CLI 认证 | `./state/user-data` |
| `/state/dsh` | DSH 设置、API Key 及会话 | `./state/dsh` |
| `/state/bin` | 首次运行下载的 AGY CLI | `./state/bin` |

升级前保护全部三个目录。不要将运行数据、密钥和数据库提交 Git 或复制进镜像。

1. 核实当前容器的挂载源、DSH 的 `/state/dsh/storages/workspace.json` 以及会话真实目录。确认运行、队列、待审批和自动续跑任务都已空闲，停止写入。
2. 停止容器后分别备份 `/state`、`/workspace` 和 `/home/node`。保留原容器、镜像和独立副本。校验文件内容、隐藏文件、权限、链接和数据库完整性，并在隔离环境验证可恢复。
3. 旧版如果没有独立挂载 HOME，从停止的旧容器把 `/home/node/.` 用 `docker cp -a` 导出到全新的私有目录，核验无误再用作 `node-home`。已有挂载应复用原目录。不要把工作区根改成指向别处的软链接。Compose 遇到不存在的挂载源会拒绝启动。
4. 使用原端口、环境参数和核验过的三个挂载启动新容器，保留旧容器以便回退。首次使用新版 Compose 前先确认旧容器已独立留存，避免被自动替换。切勿让两个容器同时写入同一份数据。
5. 核对历史会话与文件，展开 DSH 文件夹并在测试工作区验证新建会话。异常时保留新旧两侧写入，检查挂载和登记路径，不要用空目录或旧库覆盖现状。

保留原持久化目录可恢复既有账号和会话。不要清空 `state` 来处理普通启动错误。更换镜像版本前应确认数据兼容性，并保留上一个可用镜像摘要及备份。

| 现象 | 检查与处理 |
| --- | --- |
| 主入口无法打开 | 查看 `docker compose ps` 和 `docker compose logs codexweb`。确认 8787 端口未被占用，`/api/health` 成功。 |
| 工作区不可写 | 核对宿主机目录所有权与 PUID/PGID 是否一致，不授予不必要的全局权限。 |
| AGY 不可用 | 查看日志中官方下载、版本检查状态，核对代理环境变量并等待自动重试。 |
| DSH 页面或模型不可用 | 先确认内部服务就绪，再在原生设置中配置 API Key 和模型。启动凭据和诊断日志留在私有 `/state/codexweb/dsh/`。 |
| Codex 设备码失败 | 检查 ChatGPT 设备授权是否启用，确认容器可访问官方认证服务，必要时重新生成设备码。 |
| 已登录但推理失败 | 核对相应服务的账号权限、模型可用性、额度、代理和错误信息。 |

## 8. 源码目录与本地构建

本分支根目录包括：

| 路径 | 内容 |
| --- | --- |
| `Dockerfile`、`.dockerignore` | 多阶段构建及构建输入白名单 |
| `compose.yaml` | Docker Compose 启动配置 |
| `codexweb/` | Web 应用前后端、开发源码、npm 依赖锁文件、部署及开发脚本 |
| `antigravity-web/` | AGY WebUI 源码、ACP 与官方登录适配及测试 |
| `dsh-runtime/` | DSH 固定版本 npm 依赖及锁文件 |
| `docker/` | 容器入口、服务进程管理、AGY 官方安装、DSH 启动与验收脚本 |
| `licenses/` | Codex CLI 许可证和 NOTICE |

在分支仓库根目录构建镜像，不把任何既有 `state`、工作区或认证文件加入构建输入。构建需要访问 Node 基础镜像、Debian 软件源及 npm 注册表。

```bash
docker build --platform linux/amd64 -t codexweb-team:local .
```

构建成功后，可以在第 2 节直接运行方式中将镜像名换为 `codexweb-team:local`（无需拉取），复用相同的挂载和环境配置。若选择 Compose 部署，则在仓库根目录新建仅供本地使用的覆盖配置：

```bash
cat > compose.local.yaml <<'YAML'
services:
  codexweb:
    image: codexweb-team:local
YAML
docker compose -f compose.yaml -f compose.local.yaml config --quiet
docker compose -f compose.yaml -f compose.local.yaml up -d --pull never
```

在已有部署目录更换镜像前，按第 7 节保留数据并安排停止窗口。后续运行 `docker compose` 命令时，也要包含相同的覆盖文件。源码独立重建所得摘要不一定等于已发布镜像摘要，尤其是基础镜像标签、软件源内容或构建元数据变化时。AGY 初次安装的实际版本也随官方发布渠道而变化。

## 9. 已验证范围与复验

文档预览采用本地静态资源，不依赖外部 CDN：PDF.js 浏览器渲染、Markdown 格式化及源码切换、CSV/TSV 表格、JSON 与代码预览；OOXML（DOCX/XLSX/PPTX）为内容预览，完整 Office 排版请下载原文件。

下表记录 20261203-r1 在 Linux x86-64 上的完整验收范围。20261214-r1 的增量和本次复验见[发布说明](RELEASE_NOTES.md)。

| 项目 | 发布版本验证结果 |
| --- | --- |
| CodexWeb | HTTP 健康检查、新用户初始化、集成访问控制通过；类型检查和回归测试通过 |
| 子代理显示 | 容器空白会话的子代理列表接口及子代理相关回归用例通过；已登录账号的实际子代理执行由部署者验证 |
| Codex | 官方设备码申请与取消通过；原生 CLI 在隔离的本地模拟服务中验证父子项目规则和 Skill 继承 |
| 最新交互与 Compose | 实际镜像的 Web 静态资源、三应用窄栏、默认项目、新建会话、文本读取/保存/重命名、HTML 交互预览及嵌套项目通过；已用实际镜像浏览器验证 Markdown/CSV/JSON/PDF/DOCX/XLSX/PPTX 的统一预览、下载入口和 PDF 翻页验收；容器浏览器访问 CodexWeb、DSH、AGY 入口通过 |
| AGY | 官方安装器下载 ACP 兼容版本、网页静态资源通过认证网关加载、官方 Google 授权发起与取消通过；ACP 与历史会话等模拟测试通过 |
| DSH | 原生网页认证接入通过；本地模拟 API 服务的合成 API Key 可完成原生 Messages 流式请求 |
| 宿主机挂载 | 非 root 用户可读写工作区，容器重新创建后状态及集成恢复；本地合成 Secret Service 凭据可恢复 |
| 代理与镜像 | 通过 Clash HTTP 代理访问官方登录及下载服务；两个公开标签的摘要一致，`latest` 匿名拉取通过 |
| 私有状态 | 检查发布源码、Docker 镜像配置和构建历史，以及空白容器状态目录，未发现本机凭据或实际代理认证配置 |

真实个人账户的授权完成及真实模型响应需要部署者在第 4 节提供自己的账户或 API Key 并验证。上述结果不代表个人账户已登录、已经验证任何真实业务推理请求或验证了其他 CPU 架构。

如需自动复验，可在仓库根目录使用独立空白状态的临时容器执行验收脚本。要求 Docker、Python 3，且本机 `18787` 端口空闲、官方服务可访问。此脚本会实际发起和取消官方登录流程，使用模拟模型服务测试 DSH，以及检查工作区和私有状态的容器重建持久性。请勿提供真实账号凭据。

```bash
python3 docker/smoke-test.py --image leafsys1/codexweb:20261214-r1 --port 18787
```

若需使用代理，脚本可通过 `--proxy-env-file` 接收仅供本次复验使用的私有运行环境文件（格式为 Docker `--env-file`），不要提交此文件。复验将创建、移除自身的临时容器及测试目录，并输出检查结果；不会替代各使用者自己的实际账号授权和推理请求检查。

## 来源和许可

- Codex CLI 依据 Apache-2.0 许可证分发，镜像保留 LICENSE 和 NOTICE。[OpenAI Codex CLI](https://github.com/openai/codex) · [官方设备登录文档](https://learn.chatgpt.com/docs/auth?surface=cli)
- DSH 依据 MIT 许可证分发，保留 npm 包中的 DeepSeek 版权和许可说明。[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
- AGY CLI 由使用者在容器运行时通过 [Google 官方安装器](https://antigravity.google/cli/install.sh) 获取，AGY WebUI 使用 [Agent Client Protocol](https://antigravity.google/docs/cli/acp/) 调用官方 CLI。
- AGY WebUI 的交互参考 [antigravity-web-ui](https://github.com/toyum-ai/antigravity-web-ui)（MIT）。CodexWeb 自身的许可及版权说明保留在仓库 `codexweb/LICENSE` 与 `codexweb/NOTICE` 中。

### Compose 自定义镜像和端口

`CODEXWEB_IMAGE` 可固定到 `leafsys1/codexweb:20261214-r1`；`CODEXWEB_BIND` 与 `CODEXWEB_PORT` 分别控制宿主绑定地址和端口。修改端口时同时调整 `CC_PUBLIC_ORIGIN`。默认仍只绑定 `127.0.0.1:8787`。
