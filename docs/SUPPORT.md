# 支持范围与历史工具

[首页](../README.md) · [Linux 部署](DEPLOY.zh-CN.md) · [DSH 集成](DSH_INTEGRATION.zh-CN.md)

## 当前维护范围

| 对象 | 当前范围 | 说明 |
| --- | --- | --- |
| CodexWeb 服务端 | Linux x86_64，Bash，systemd 用户服务 | 当前部署与回归验证环境；Node.js 26.5.0、项目锁定的 Codex CLI 0.170.0 |
| DSH 集成 | 与 CodexWeb 同机、同用户的 Linux 部署 | 已适配 DSH 0.2.2-rc.1，要求 Node.js >=24.9.0；其他 DSH 版本需重新验证 |
| Linux ARM64 | 未纳入当前验收 | 仓库有相关二进制解析和打包代码，不代表完整部署、沙箱与 DSH 流程已验证 |
| Windows/macOS 服务端 | 不在本项目当前支持范围 | 没有当前版本的完整部署验收；不提供双击安装包的使用承诺 |
| 浏览器客户端 | 桌面浏览器及手机浏览器 | 浏览器可访问 Linux 上的服务；这不等于在客户端操作系统上运行服务端。手机已做触控与窄屏模拟，其他具体浏览器版本仍需现场验收 |
| Tailscale / Funnel | 未纳入当前部署方案 | 保留的上游工具未经本轮端到端验收；不作为安装前置条件或默认外网入口 |
| 独立公网 API | 可选，默认关闭 | 与浏览器控制台和 DSH 入口分离；开启条件与接口见 [API 文档](API.zh-CN.md) |

CodexWeb 自身的依赖声明为 Node.js >=22.13。组合部署时还必须满足 DSH 的 Node.js 要求；软件声明的最低版本与本项目实际测试版本分开记录。不同发行版、CPU 架构或 Node.js 版本不能直接继承当前环境的“已验证”结论。

## 源码保留与支持承诺的区别

仓库保留了上游的 `scripts/portable.mjs`、`deployer/`、Tailscale 入口和跨平台构建工作流，便于追溯来源及后续适配。保留代码不表示已发布、已验收或推荐使用这些路径。历史 Releases、构建配置或文件名也不能替代当前版本的验证记录。

当前标准路径为：从本仓库构建 Linux 服务端，使用 systemd 用户服务持久运行，通过 CodexWeb 的 HTTPS 地址访问。DSH 为可选的独立服务，经同源子路径接入，不要求开放 3080 端口。

## 验证边界

- 自动化回归主要使用 fake Codex。协议检查、HTTP 健康响应与真实模型调用分别验证不同层级。
- DSH 已检查原生资源、插件页面、模型/API 设置回显、附件和实时连接；设置测试使用隔离实例与虚拟凭据，不代表任意模型供应商均可用。
- systemd 持久文件、自启动启用、用户驻留与服务停止/启动恢复已有记录；整机重启恢复尚未实测。
- 回环地址、测试域名映射和本机代理检查不替代真实外网链路验收。部署者应从实际外部网络完成 [DSH 验收清单](DSH_INTEGRATION.zh-CN.md#验收清单)。

English: the maintained server deployment is Linux x86_64. Windows/macOS hosting, Linux ARM64, Tailscale/Funnel and inherited portable/deployer tooling are not currently validated deployment paths. Browser access from another operating system is separate from hosting the server on it.
