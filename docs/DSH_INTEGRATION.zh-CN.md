# DSH 原生页面集成

“DSH集成”位于顶部“控制台”之后。它在 CodexWeb 的 `/dsh` 页面嵌入 `/integrations/dsh/`，由服务器代理同机 DSH 的 HTTP 与 WebSocket；浏览器只访问 CodexWeb 的域名和端口，不需要访问服务器的 3080 端口。DSH 的 HTML、插件脚本、菜单和上传协议保持原生，不复制或重新实现聊天界面。

进入 DSH 后隐藏 CodexWeb 顶栏，原生页面占满窗口；右上角只保留“返回 CodexWeb”悬浮入口。返回会话页后恢复正常顶栏，未安装或接入失败时也可随时返回。

手机显示 44×44 像素的紧凑“返回”入口，避免遮住原生侧栏收起按钮；可访问名称仍为“返回 CodexWeb”。

## 接入与凭据

默认连接 `http://127.0.0.1:3080`。DSH 未安装时显示“未安装 DSH”；已安装但监听器不可用时显示“DSH 未启动”。本集成不自动安装或启动 DSH，也不改变其模型、插件和工作目录设置。

DSH 启动 token 只用于后端的原生入口交换。交换得到的签名 Cookie 存在应用数据目录下的 `dsh/session.json`，文件权限为 `0600`；token 和原生认证 Cookie 不会出现在 iframe URL、浏览器 Cookie 或状态 API 中。Cookie 仍有效时不需要重复读取 token。

首次接入可将 DSH 打印的完整启动入口写入应用数据目录的 `dsh/entry.url`，或通过 `CC_DSH_TOKEN_FILE` 指定私有文件。不要将该文件或启动日志提交到 Git。入口变更且旧 Cookie 不再可用时，后端会从以下来源寻找新的 `dsh web:` 行并重新交换：

- `CC_DSH_LOG_FILE` 指定的日志；DSH home、其 `logs` 子目录和集成数据目录中的日志。
- Linux 上可识别的 DSH 进程重定向到普通文件的 stdout/stderr。
- 用户级 systemd 日志，默认匹配 `dsh*.service`，可由 `CC_DSH_JOURNAL_UNIT` 调整。

读取有文件数量、尾部大小、候选数量和执行时间上限。只保留终端输出而未落盘的旧启动行无法从终端历史中可靠恢复；此时首次入口文件负责引导，已交换的 Cookie 负责后续连接。长期运行建议将 DSH 的启动输出保存在私有日志或用户级 systemd journal，确保凭据更换后仍有可读来源。读取不到可用入口时显示接入提示，不关闭认证，也不把错误伪装成已连接。

可选环境变量：

| 配置 | 用途 |
| --- | --- |
| `CC_DSH_URL` | 本机 HTTP(S) origin；仅允许回环地址，不接受用户信息、子路径或查询参数 |
| `CC_DSH_HOME` | DSH 状态目录，默认 `~/.dsh` |
| `CC_DSH_TOKEN_FILE` | 私有启动入口或 token 文件 |
| `CC_DSH_LOG_FILE` | 启动日志文件 |
| `CC_DSH_JOURNAL_UNIT` | 用户级 systemd unit 匹配条件 |
| `CC_DSH_BIN` | 可选安装位置提示，用于区分未安装和未启动；不会执行此文件 |

## Linux 持久服务与开机启动

`systemd-run --user` 创建的临时服务不能代替开机自启动。需要持久运行时，可使用 [dsh-web.service 模板](../deploy/dsh-web.service)：

1. 将 DSH 程序安装到固定目录，保留既有 `DSH_HOME` 数据和配置，不依赖 npx 缓存或临时任务目录。适配版本 `0.2.2-rc.1` 声明要求 Node.js **>=24.9.0**；这与 CodexWeb 自身的 Node.js 要求分开。可使用 `npm install --prefix "$HOME/.local/share/dsh-runtime" @deepseek-ai/dsh@0.2.2-rc.1` 安装指定版本，或迁移已有的完整、可独立解析的同版本安装。不要覆盖原有 DSH 配置或凭据。
2. 按实际环境调整模板的 Node.js 路径、程序目录和日志目录。`%h` 由 systemd 展开为当前用户的 home。模板默认使用 `~/.local/bin/node`，程序位于 `~/.local/share/dsh-runtime`，数据位于 `~/.dsh`；它只监听 `127.0.0.1:3080`。
3. 创建日志目录并安装服务定义，然后启用持久服务：

   ```bash
   install -d -m 700 "$HOME/.local/share/codex-console/dsh"
   touch "$HOME/.local/share/codex-console/dsh/startup.log"
   chmod 600 "$HOME/.local/share/codex-console/dsh/startup.log"
   install -Dm 644 deploy/dsh-web.service "$HOME/.config/systemd/user/dsh-web.service"
   systemd-analyze --user verify "$HOME/.config/systemd/user/dsh-web.service"
   systemctl --user daemon-reload
   systemctl --user enable --now dsh-web.service
   loginctl enable-linger "$USER"
   ```

   首次使用 `enable-linger` 可能需要主机管理员授权。已开启时无需重复设置。若同名临时服务仍在运行，应先在 DSH 会话空闲时停止它，确认旧临时定义卸载后再加载持久定义，避免旧定义遮住新文件；不要在 3080 上启动两份服务。

4. 检查 `systemctl --user is-enabled dsh-web.service` 为 `enabled`，`systemctl --user show dsh-web.service -p FragmentPath -p Transient` 指向持久文件且显示 `Transient=no`，`loginctl show-user "$USER" -p Linger` 为 `yes`，并确认实际 DSH 集成能进入和返回。用户的 `default.target` 会在开机时拉起该服务，无需保持终端或先登录桌面。

模板设置异常退出后 5 秒重启，私有启动日志可供网关自动发现更新后的入口；CodexWeb 重启与 DSH 服务独立。自定义了 CodexWeb 数据目录时，需要相应调整日志位置或设置 `CC_DSH_LOG_FILE`。安装服务不会改变集成入口的权限检查，也不会让 CodexWeb 在未安装 DSH 的环境里自动下载安装它。

## 权限与原生能力

DSH 是独立的执行宿主，不能继承 Codex 的目录和沙箱限制。因此入口只允许完整控制台权限、完整执行及网络访问、未禁用审批的密钥；目录密钥和受限密钥不能通过 DSH 绕过限制。无需再次输入 DSH 启动 token 或解锁 Codex 管理区。HTTP 与 WebSocket 均检查 CodexWeb 会话和来源；登出、撤销或权限收窄会结束仍在使用的代理连接。

代理不把 CodexWeb 的 Cookie 或 Authorization 转给 DSH。原生辅助 Cookie 限定在 DSH 子路径，不能覆盖控制台 Cookie。只有 DSH 响应允许同源嵌入和原生启动脚本；其他 CodexWeb 页面的严格 CSP 与禁止嵌入策略保持不变。

DSH 子路径单独使用原始请求流，避免控制台 multipart 解析器消费附件。插件批量资源查询、JSON RPC、二进制和 multipart 上传、流式响应及 WebSocket 均转发；重定向和 Service Worker 作用域保留在集成前缀内。原生模型服务的账户或 API Key 仍由 DSH 自己管理，CodexWeb 登录不会提供 DeepSeek 的模型额度。

## 验证与上线

适配基于 DSH `0.2.2-rc.1` 的已安装实现及官方子路径部署说明。自动化测试覆盖匿名访问、受限密钥、来源与路径检查、原始 JSON/大文件/multipart、Cookie 隔离和轮换、原生辅助 Cookie、流式响应、WebSocket 双向消息与登出撤销、未安装/未启动状态。真实 DSH 另通过隔离的 HTTPS 测试域名和 CodexWeb 测试实例验证原生资源、插件菜单、目录选择及附件流程；测试数据与生产 Codex 状态分开。

2026-11-16 验收：25 个文件共 212 项回归通过，12 项浏览器检查通过，覆盖真实原生插件页、3 次二进制附件上传、文件/图片预览与拖拽、Android 布局、连接后保留原生编辑器草稿，以及缺失/停止状态提示；未出现页面错误或失败请求。隔离副本的 6 项回滚检查通过，包括轮次间仍活跃的 Goal 阻止重启。临时工作区登记已移除，空白测试会话通过 DSH 原生 API 归档，未操作其他会话。类型检查、独立构建和生产依赖安全检查通过。

后续补充验收：隔离 DSH 的 8 项插件与模型/API 设置检查通过，包括配置保存与整页刷新回显、模型目录获取、修改地址时保留已存凭据、删除提供商以及插件启停。全窗口布局在电脑与 Android 触控环境的 11 项检查通过，包含返回、浏览器后退、刷新、不可用状态以及手机侧栏按钮不被返回入口遮挡。

已部署源码基线为 `805cf50`。最终发布后及持久服务切换后，分别在实际运行的服务上完成 6 项浏览器检查：入口、全窗口、插件页、模型/API 设置页、WebSocket 和返回；临时验证登录均已撤销。持久服务的 `enabled`、`Transient=no`、默认启动目标和用户驻留配置已核实，实际服务停止/启动后集成恢复正常。系统整体重启尚未实测。配置模板与部署故障的处理见 [2026-11-16 上线记录](fixes/2026-11-16-dsh-integration.md)。

上述设置检查使用隔离实例和虚拟凭据，未调用真实付费模型，不代表真实供应商额度或模型回答已验收。第三方插件下载安装及各插件自身依赖、权限和服务配置另有要求。外部域名的真实访问链路尚未独立验收，测试域名映射本机或直接访问现网进程的回环地址不能替代公网验收。

首次启用本功能需要后端重启。上线前保存源码、Git 历史和部署文件快照，准备对应的一键回滚脚本，通常在其他任务安全暂停、当前轮次结束后重启；对仍 active、但当前没有运行轮次的 Goal，需取得操作者明确许可并保留检查点，临近重启再次核对，出现新轮次就停止部署，不擅自暂停或恢复 Goal。回滚只恢复本次版本与部署文件，不用旧数据库覆盖用户的新会话，也不回退 DSH 自己的数据。

参考：[DSH 子路径部署](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/public-deployments.md)、[原生连接与认证](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/connection/README.md)。具体行为按已安装版本验证。
