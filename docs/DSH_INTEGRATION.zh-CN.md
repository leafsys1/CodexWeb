# DSH 原生页面集成

“DSH集成”位于顶部“控制台”之后。它在 CodexWeb 的 `/dsh` 页面嵌入 `/integrations/dsh/`，由服务器代理同机 DSH 的 HTTP 与 WebSocket；浏览器只访问 CodexWeb 的域名和端口，不需要访问服务器的 3080 端口。DSH 的 HTML、插件脚本、菜单和上传协议保持原生，不复制或重新实现聊天界面。

进入 DSH 后隐藏 CodexWeb 顶栏，原生页面占满窗口；右上角只保留“返回 CodexWeb”悬浮入口。返回会话页后恢复正常顶栏，未安装或接入失败时也可随时返回。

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

## 权限与原生能力

DSH 是独立的执行宿主，不能继承 Codex 的目录和沙箱限制。因此入口只允许完整控制台权限、完整执行及网络访问、未禁用审批的密钥；目录密钥和受限密钥不能通过 DSH 绕过限制。无需再次输入 DSH 启动 token 或解锁 Codex 管理区。HTTP 与 WebSocket 均检查 CodexWeb 会话和来源；登出、撤销或权限收窄会结束仍在使用的代理连接。

代理不把 CodexWeb 的 Cookie 或 Authorization 转给 DSH。原生辅助 Cookie 限定在 DSH 子路径，不能覆盖控制台 Cookie。只有 DSH 响应允许同源嵌入和原生启动脚本；其他 CodexWeb 页面的严格 CSP 与禁止嵌入策略保持不变。

DSH 子路径单独使用原始请求流，避免控制台 multipart 解析器消费附件。插件批量资源查询、JSON RPC、二进制和 multipart 上传、流式响应及 WebSocket 均转发；重定向和 Service Worker 作用域保留在集成前缀内。原生模型服务的账户或 API Key 仍由 DSH 自己管理，CodexWeb 登录不会提供 DeepSeek 的模型额度。

## 验证与上线

适配基于 DSH `0.2.2-rc.1` 的已安装实现及官方子路径部署说明。自动化测试覆盖匿名访问、受限密钥、来源与路径检查、原始 JSON/大文件/multipart、Cookie 隔离和轮换、原生辅助 Cookie、流式响应、WebSocket 双向消息与登出撤销、未安装/未启动状态。真实 DSH 另通过隔离的 HTTPS 测试域名和 CodexWeb 测试实例验证原生资源、插件菜单、目录选择及附件流程；测试数据与生产 Codex 状态分开。

2026-11-16 验收：25 个文件共 212 项回归通过，12 项浏览器检查通过，覆盖真实原生插件页、3 次二进制附件上传、文件/图片预览与拖拽、Android 布局、连接后保留原生编辑器草稿，以及缺失/停止状态提示；未出现页面错误或失败请求。隔离副本的 6 项回滚检查通过，包括轮次间仍活跃的 Goal 阻止重启。临时工作区登记已移除，空白测试会话通过 DSH 原生 API 归档，未操作其他会话。类型检查、独立构建和生产依赖安全检查通过。

原生 DSH 未配置模型服务时，不能将页面连接成功当作实际模型回复已验收。不同插件仍受其自身依赖、权限和服务配置约束。外部域名的真实访问链路应在上线后另行验证，测试域名映射到本机不能替代公网验收。

本功能需要后端重启。上线前保存源码、Git 历史和部署文件快照，准备对应的一键回滚脚本，并在其他任务安全暂停、当前轮次结束后重启。回滚只恢复本次版本与部署文件，不用旧数据库覆盖用户的新会话，也不回退 DSH 自己的数据。

参考：[DSH 子路径部署](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/public-deployments.md)、[原生连接与认证](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/connection/README.md)。具体行为按已安装版本验证。
