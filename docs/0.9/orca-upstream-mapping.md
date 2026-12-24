# AI7 0.9 对标 `stablyai/orca` 上游映射与持续跟进台账

状态：2026-12-24 开工前设计校订。原核验日期保留，本次未重测上游。
- 参考上游：`https://github.com/stablyai/orca`（`main` 分支，核验日期 `2026-12-23`，MIT 协议）
- 许可声明：凡对照移植或参考 `stablyai/orca` 结构与逻辑之处，须在仓库与发布产物中保留其 MIT 版权与许可声明；第三方商标另行核对。
- 相关：[ADR 0020](adr/0020-model-channel-and-providers.md)、[ADR 0023](adr/0023-protected-material-licensed-manuscripts-and-secrets.md)、[ADR 0027](adr/0027-platforms-packaging-and-release.md)、[ADR 0033](adr/0033-unified-editorial-task-planning.md)

## 一、持续跟进原则

1. **标识与数据同构**：供应商标识、站点标识（如 `zai` / `bigmodel`）、限额窗口字段（`session` / `weekly` / `fableWeekly` / `monthly` / `buckets` / `extraUsage` / `prepaidBalance`）与 15 类查额失败分类与 Orca 保持结构同构，降低上游跟进成本。
2. **随版本发布，绝不热拉**：供应商清单、安装与升级命令模板、来源域名白名单全部编译期写死并随 AI7 发版更新，客户端永不联网热拉远端清单或代码。两个版本之间出现的新服务商由自定义兼容网关顶上。
3. **发版前对照核查**：每次发版前维护者固定一个上游提交号，对照以下映射表检查新增站点、协议参数、客户端版本要求与限额分类，并补齐合成应答单元测试（覆盖缺字段、重置时间、双站分钥与错误分类）。

## 二、核心模块 1:1 映射台账

| Orca 上游模块与源码路径 | AI7 0.9 对应落位 | 对标策略与差异说明 | 核对状态 |
| --- | --- | --- | --- |
| 账号与额度统一目录 `src/renderer/src/components/settings/accounts/`（`AccountsPane.tsx`、`account-directory.tsx`、`account-card.tsx`、`account-switching-behavior.tsx`） | 前端 `设置 › 模型与账号`（双区单栏，适配 `1024×720`） | **学而不抄**：借鉴搜索、已配优先、折叠摘要、行内改名、原位安装/登录过渡与额度条；砍掉 47 编码代理清单、WSL/SSH、终端会话迁移、订阅自动切号与工程黑话 | 已核源码（2026-12-23） |
| 配额与限额数据模型 `src/shared/agent-usage/rate-limits/rate-limit-types.ts`、`src/shared/agent-session/failures/agent-session-usage-limit.ts` | `ai7-protocol` 限额分类与 `QuotaSnapshot`、`ai7-model/probe/` | 同构移植窗口、分组桶、超额、预付余额与 15 类失败码；**差异**：AI7 不偷读客户端本地 OAuth 令牌调未公开额度接口，接口直连只接公开文档接口，官方客户端只取客户端自报信息 | 已核源码（2026-12-23） |
| 双站套餐配置 `src/shared/agent-accounts/usage-credentials/zcode-plan-sites.ts`、`deepseek-credentials-status.ts`、`minimax-credentials-status.ts` | `ai7-model/catalog/`（智谱 `zai` / `bigmodel`、DeepSeek 预付、MiniMax、OpenCode Go） | 同构分站分钥隔离；**差异**：OpenCode Go 仅用正式工作区密钥，AI7 拒收网页 Cookie | 已核源码（2026-12-23） |
| 宿主机凭据保险箱 `src/main/credentials/encrypted-api-key-file-store.ts`、`src/shared/secure-storage/` | `ai7-model/vault/`（Windows 凭据管理器/DPAPI、macOS Keychain） | 前端仅得脱敏状态（`已配置 / 未配置 / 不在本机 / 读取失败`），永不回显明文；C 轨官方客户端凭据由客户端自管 | 已核源码（2026-12-23） |
| 官方客户端隔离登录与结构化协议 `src/main/claude-accounts/`、`src/main/codex-accounts/`、`src/main/claude/sdk-transport/`、`src/main/codex/structured/` | `ai7-model/cli/`（`OfficialCliTransport`、`claude` / `codex` / `agy`） | 借鉴原版官方客户端非交互结构化流式协议与隔离槽（`CLAUDE_CONFIG_DIR` / `CODEX_HOME`）并兼容本机已有登录；**差异**：仅内置三家白名单，不建 PTY 通用终端，不做订阅号自动切换 | 已核源码与本机帮助（2026-12-23） |
| 时段限额用尽自动定时继续 `src/shared/bots/bot-usage-limit-stop.ts`、`src/main/bots/bot-item-usage-limit-wait.ts`、`src/shared/rpc-contract/structured-agent-session/usage-limit-continue-params.ts` | `ai7-tasks` 持久化恢复计划与双定时调度、`ai7-store` 恢复计划表 | 借鉴 31 天重置上限、10 分钟宽限窗（`AUTO_CONTINUE_GRACE_MS`）、分钟级兜底巡检与可取消排程；**差异**：重置时间仅取自真实拒绝回执（`QuotaSnapshot` 不参与），到点不另等额度探测而直接发一条探路，共用同池探路锁 | 已核源码（2026-12-23） |
| 客户端应用内检查与升级计划 `src/shared/agent-launch/installation/agent-cli-update.ts`、`src/main/agent-cli-update/agent-cli-update-plan.ts`、`agent-cli-update-agents.ts`、`agent-cli-update-gate.ts` | `ai7-model/cli/updater`（`claude` / `codex` / `agy`） | 借鉴按安装渠道生成 `runnable` / 手动升级计划、新模型 `minVersion` 要求与 `channelLags` 提示、检查与升级互斥；**差异**：AI7 仅在用户主动确认后升级，绝不后台静默升级，在途任务时拒绝升级 | 已核源码（2026-12-23） |

## 三、三家官方客户端核验基线（本机只读 `--help` 观察，具体行为待里程碑 `E` 实测）

| 客户端 | 核验版本（Windows 11） | 候选安装/升级渠道（均【待核】） | 候选隔离登录与启动形态（均【待核】） | 实测版本区间 |
| --- | --- | --- | --- | --- |
| `claude` | `2.1.355` | Windows `winget`（`Anthropic.ClaudeCode`）/ 官方安装脚本；macOS Homebrew / 官方脚本；自更新 `claude update` | `CLAUDE_CONFIG_DIR`（多槽）或本机已有登录；`-p` + `stream-json` + `--tools ""` + `--no-session-persistence`（严禁 `--bare`） | 待里程碑 `E` 写入 |
| `codex` | `0.179.0` | Windows `winget`（`OpenAI.Codex`）/ 官方脚本 / `npm`；macOS Homebrew；自更新 `codex update` | `CODEX_HOME`（多槽）或本机已有登录；`exec --json --ephemeral --sandbox read-only` | 待里程碑 `E` 写入 |
| `agy` | `1.6.1` | Windows `winget`（`Google.AntigravityCLI`）/ 官方安装脚本；macOS 官方脚本或下载页；自更新 `agy update` | 暂只见本机已有登录（多槽待核）；`--print` + `stream-json` / `json` 与官方受限模式 | 待里程碑 `E` 写入 |
