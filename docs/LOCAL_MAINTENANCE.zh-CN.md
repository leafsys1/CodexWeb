# 本地修复与维护说明

本项目的品牌与维护入口统一为 CodexWeb，源代码历史继续保留。必要的授权与来源说明见 [NOTICE](../NOTICE)，既有运行标识见 [兼容说明](COMPATIBILITY.md)。

## 本地修复

1. **原生 Goal 自动 Turn 接管竞态**：旧 Turn 完成后，在异步媒体/结果收尾前释放属于它的活动映射；晚到的收尾只删除自身映射，不能误删后继 Turn。旧 Turn 的审批清理也限制到自身 Turn ID。
2. **Goal 生命周期命令**：`/goal pause`、`/goal resume` 调用原生 `thread/goal/set` 更新状态，不再把 `pause`、`resume` 当作新目标文字；保留目标、预算及原生计量。
3. **回归验证**：`test/goal-handoff-regression.test.ts` 覆盖异步收尾期间接管自动 Turn，以及暂停/恢复保持原目标与预算；fake app-server 的 Goal 更新支持局部更新。
4. **依赖安全更新**：将 `@fastify/static` 固定到 `10.1.10` 并更新锁文件，处理部署时发现的间接依赖安全公告。
5. **新请求错绑旧 Turn、停止时报服务器错误**：限制 Turn ID 的绑定来源，并在 Codex 已结束时清理残留状态、同步遗漏回复。原因、回归结果及上线记录见 [2026-11-11 修复记录](fixes/2026-11-11-stale-turn.md)。
6. **消息搜索、目标编辑和发送快捷键**：消息级搜索与直达上下文、Goal 编辑框防误关闭。搜索范围与验证见 [2026-11-12 更新记录](fixes/2026-11-12-search-and-composer.md)；当前快捷键已调整为所有设备 Enter 换行、Ctrl/Cmd+Enter 或箭头发送，见 [2026-11-15 输入修复](fixes/2026-11-15-enter-newline.md)。

7. **Goal 续跑模型与日志来源**：切换模型后提交原生线程配置并等待成功响应；设置无变化时不要求变更通知。按具体轮次上下文记录执行模型，缺少证据和历史标签显示未确认。部署需要数据库 v6 追加迁移与后端重启，见 [模型同步修复](fixes/2026-11-14-goal-model-settings.md)。
8. **DSH 原生页面**：顶部页签通过认证子路径代理同机 DSH，覆盖 HTTP/WebSocket、插件资源和上传；进入后隐藏顶栏，仅保留返回入口。凭据交换及日志发现仅在后端完成。安装、权限和可选持久用户服务见 [DSH 集成说明](DSH_INTEGRATION.zh-CN.md)，发布故障与验收边界见 [2026-11-16 上线记录](fixes/2026-11-16-dsh-integration.md)。上线前保留当前源码及部署快照，并准备只恢复本次改动的一键回滚入口。

## 当前维护范围

当前维护的服务端为 Linux x86_64，其他平台与上游部署工具的边界见 [支持范围](SUPPORT.md)。新部署使用 [Linux 手册](DEPLOY.zh-CN.md)，DSH 的固定版本、模型和插件设置、持久用户服务及验收步骤见 [DSH 指南](DSH_INTEGRATION.zh-CN.md)。历史修复记录保留当时的事实，不作为当前跨平台支持承诺。

## 安装与验证

要求 Node.js >=22.13；CodexWeb 使用项目锁定的本地 Codex，不要求升级全局 CLI。

```bash
npm ci --include=dev
npm run typecheck
TMPDIR=/tmp npm test
npm run build
npm audit --omit=dev
npm run codex:check
```

`--include=dev` 避免宿主继承 `NODE_ENV=production` 时漏装构建工具；`TMPDIR=/tmp` 避免临时目录落在 HOME 内，改变目录隔离测试的预期。

单元/集成测试主要使用 fake app-server；协议兼容检查也不等于真实 Goals 接续验收。真实验收应使用隔离的新线程和小预算，确认至少两个自动 Turn 完成且有实际工具/文件产出，并回读 Goal 状态、暂停/恢复和预算。审批必须按实际权限处理，不能把人工批准后的续跑说成无条件无人值守。Goal 持久化、常驻宿主和进程重启恢复是不同能力；本修复不承诺重启后自动恢复所有未完成 Goal。

## 已部署服务的维护

部署为用户级 `codex-console.service`，常用文件位置：

- 服务定义：`$HOME/.config/systemd/user/codex-console.service`
- 环境配置：`$HOME/.config/codex-console/service.env`
- 应用数据与日志：`$HOME/.local/share/codex-console/`
- 独立 Codex 状态：`$HOME/.local/share/codex-console-codex/`

具体安装路径以服务的 `WorkingDirectory` 和 `ExecStart` 为准；域名、IP、认证链接、证书、密钥和数据库不写进仓库。

```bash
systemctl --user status codex-console.service
systemctl --user cat codex-console.service
# 只在没有正在执行的任务时重启；重启会关闭原生宿主。
systemctl --user restart codex-console.service
```

更改服务定义后先 `systemctl --user daemon-reload`；只改环境文件时重启即可。用户管理器在 SSH 中不可达时，先确认该用户的 `XDG_RUNTIME_DIR` 和 session bus 配置，不改为随意启动第二份进程。

反代部署须让 `CC_PUBLIC_ORIGIN` 与实际 HTTPS 地址（含非标准端口）一致，`CC_ALLOWED_HOSTS` 使用精确白名单；不要关闭 Host/Origin 检查。反代信任范围应限于实际可信代理。

## 后续源码调整

- `origin` 指向维护者自己的仓库，`upstream` 保留原项目地址。
- 按任务选择分支，完成与变更相称的测试和构建后再提交；同步上游前先审阅差异，不直接覆盖部署中的本地修复。
- 部署前记录提交版本，空闲时构建并重启服务；源码提交不会自动重启服务。
- `local-validation/` 仅保存本机调试脚本，可能带本机路径，已排除提交；环境配置、登录凭据、TLS 私钥、一次性初始化链接、运行数据库和完整原始日志同样不得提交。


## 品牌、工作台和可信浏览器

- Web 品牌使用自有 Logo，交互以黑白色调显示，并对暗色模式适配；会话栏与文件栏的宽度可拖动、键盘调整并按浏览器记忆。
- Codex 页优先展示技能、钩子和配置，保留搜索、局部滚动及原有编辑操作；功能、插件、应用移入低频工具折叠区。
- 浏览器信任必须显式选择。普通信任在初次 API 密钥认证后授予，后台信任还必须经过一次真实密码/TOTP 认证；不能凭展示用的 User-Agent、IP 或记录编号登录。
- 持久凭据存放在 HTTPS 的 HttpOnly / Secure / SameSite=Strict Cookie，服务端只保存 HMAC。Cookie 最长 400 天并随使用续期；浏览器清理 Cookie、密钥失效、轮换或管理员撤销信任后仍需重新认证，不能承诺浏览器永不清理数据。
- 控制台的密钥页管理信任记录。撤销会结束该记录派生的会话；注销撤销当前浏览器信任，主动锁定后台会移除后台信任。API 密钥的撤销、到期、访问级别、IP 策略和实时权限检查仍然有效。
- 新增 trusted_browsers 表及登录会话关联字段，启动后端时自动迁移。部署前应在任务安全暂停后备份应用数据库；不要通过新版 setup CLI 意外提前迁移正在使用的生产数据。
- 纯前端可用保留旧哈希资源、最后替换 index.html 的方式无重启发布；新的认证机制必须重启后端才生效。已有 Goal 活跃时不要为上线 UI 或免登录而强行重启，先取得操作者确认并保存检查点。
