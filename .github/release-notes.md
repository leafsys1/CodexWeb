# CodexWeb release / 版本说明

当前维护的服务端部署为 Linux x86_64；从源码构建和使用 systemd 用户服务的步骤见 [Linux 部署](https://github.com/leafsys1/CodexWeb/blob/master/docs/DEPLOY.zh-CN.md)，支持边界见 [SUPPORT.md](https://github.com/leafsys1/CodexWeb/blob/master/docs/SUPPORT.md)。Windows/macOS 服务端、Linux ARM64、Tailscale/Funnel 和继承的独立部署器不在当前验收范围。

仓库保留的跨平台打包工作流不构成支持承诺。仅使用本 Release 实际列出的文件，并核对该版本明确记录的架构、依赖和验证范围；没有对应文件时使用源码部署，不猜测下载地址。不要绕过系统的程序安全提示来运行未经验证的历史安装包。

DSH 为可选独立服务，已适配版本及原生功能、凭据接入和持久服务配置见 [DSH 指南](https://github.com/leafsys1/CodexWeb/blob/master/docs/DSH_INTEGRATION.zh-CN.md)。升级前保存检查点并由操作者暂停 Goal；源码发布不自动重启服务或恢复任务。

The maintained server deployment is Linux x86_64. Retained cross-platform workflows and historical assets do not establish Windows/macOS, ARM64, installer or tunnel support. See the repository deployment and support guides for the actual validation scope.
