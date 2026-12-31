# AI7 0.9 开发规则

根目录 `CLAUDE.md` 只有一行 `@AGENTS.md`。Owner 当场的话优先于本文件。

## 从哪里读起

- 所有角色先读[必读](governance/must-read.md)：罕见触发的问题记进[已知问题](governance/known-issues.md)，暂不解决，先交付功能。它和本文件说法不同时以它为准。
- 再读本文件和[共享交接](governance/MEMORY.md)，核对当前暂停点和实际授权。主指挥在交接、换轮或授权变化时同步更新。角色指引和旧会话不能自行开工。
- 有任务号再读 `tasks/cards/<任务号>.md` 和卡里列的 `read_only_refs`。`python scripts/show_refs.py <任务号>` 直接打印引用条目。按职责查看白名单内的现有代码、直接使用的公开接口和指定验收证据，不通读仓库或整份设计文档。
- 主指挥另读 `tasks/dag.json`、`governance/assumptions.md`、`docs/0.9/plan.md`。派工按[执行指引](governance/prompts/worker-dispatch.md)，合入前另做[独立复核](governance/prompts/readonly-review.md)。
- 设计以 `docs/0.9/` 为准，`docs/specs/` 是它的索引。`docs/` 下其余内容和根目录的旧文档属于 0.8.2，不作依据。
- 档位按本项目的新定义：`T1_FLAGSHIP` 最强，`T3_FAST` 最快，`T0_SCRIPT` 不用模型。旧文件 `docs/agents/orca-dispatch.md` 的档位方向相反，不要套用。

## 设计对齐监督员

自 T-446 起，每轮按 Owner 批准的范围执行。主指挥按[监督指引](governance/prompts/design-alignment.md)交接。另设的[清理代理](governance/prompts/workspace-care.md)只处理授权范围内的闲置工作区。

- 每轮开工前，主指挥指定一名独立、专职的监督代理，持续跟到本轮集成结束。监督员不兼任实现者，只读核对，不改代码、任务卡或设计，不自行派工、合入或推送。
- 派工前，主指挥交给监督员本轮任务清单和基线。监督员按任务卡及其引用逐项核对设计目标、非目标、用户能看到的结果和验收方法。发现任务卡漏掉设计要求或与已定裁决矛盾，当场报主指挥。
- 开发中，每次关键提交、契约或范围变动、验收失败和修复交回时，主指挥把相关差异和结果同步给监督员。跨任务的改动同时核对提供方和使用方。监督员中断时，主指挥恢复或替换该席位，从上次查过的提交补查到最新提交。
- 发现偏差立即报主指挥，写明任务号、提交、设计出处和原意、实际行为、最小反例、用户影响和复验方法，区分推演与实测。主指挥交原执行者纠正，监督员按同一反例复查。主指挥记录未决项、裁决、修复提交和复验结果，交接时一并移交。记录遵守书稿和密钥保护规则。
- 合入前，监督员按拟合入版本逐项核对设计目标与验收证据，列明已对齐、仍有偏差和未验证的部分。平常操作就可能丢稿、泄露，或擅改契约、缺失关键功能时，主指挥暂停受影响的合入，修复并复查通过后再继续；罕见触发的照[必读](governance/must-read.md)记账。一般争议由主指挥裁决，改变设计目标或取舍须交 Owner 决定。监督意见不能代替独立代码复核和验收门禁。

## 标准命令

| 用途 | 命令 |
|---|---|
| 安装 | `cargo fetch --locked`；`pnpm --dir web install --frozen-lockfile`；`pnpm --dir web exec playwright install chromium` |
| 格式化 | `cargo fmt -p <包>`；`pnpm --dir web exec prettier --write <文件>` |
| 类型与静态检查 | `cargo clippy --locked --all-targets -p <包> -- -D warnings`；`pnpm --dir web exec tsc --noEmit` |
| 单元测试 | `cargo test --locked -p <包>` |
| 集成测试 | `cargo test --locked -p ai7-tests --test fast <模块>::`；`pnpm --dir web exec playwright test --project=chromium <路径>` |
| 完工检查 | `scripts/verify_task.sh <任务号>` |

根目录的 `package.json` 只给 `tools/` 里两个脚本用，产品的前端命令一律带 `--dir web`。跑 `ai7-desktop` 的测试前先 `bash desktop/prepare.sh` 和 `cargo build --locked -p ai7-desktop --bins --examples`，不然壳会连到旧服务；打过包以后也要重来一遍，正式版服务不认测试参数。0.8.2 的代码已撤下，从提交 `91f00a357` 取。

## 绝对禁止

1. 改 `allowed_write_paths` 以外的任何文件，包括顺手格式化、改锁文件、改本文件或 `tasks/`。
2. 新增第三方依赖。只有白名单里有锁文件的串行任务可以加，其余走越界申报。
3. 在子任务里跑全量测试、`--test extended`、真窗口测试或发布构建。只跑卡上的验收命令。
4. 跳过、删除或放宽测试来过关；`git add -f`；`--no-verify`。
5. 提交前不跑 `scripts/verify_task.sh`，或没通过却报告完成。

## 书稿、密钥和授权

- 私人书稿及其衍生内容不得进仓库、工作区、托管检查、日志、产物、夹具或安装包。只用自拟合成内容和 [ADR 0023](docs/0.9/adr/0023-protected-material-licensed-manuscripts-and-secrets.md) 准入的公开样书及指定派生物。优先用真实公开材料验证，合成用例补边界。
- 原五本的授权范围不变。新增的 `SampleBooks/novels/` 十本公版小说与 `tests/fixtures09/novels/` 二十份改稿及答案仅作离线测试，不进入真实调用、录制、应用或发布包。按清单核对来源和摘要，日志不落正文。非植入发现待判，不能直接算误报。留出材料用过后不得据此调参再报首次盲验。
- 测试不得扫描旧版书库的默认位置，那里可能有真书稿。只认显式传入的夹具路径。
- 不读、不打印、不复制、不提交任何密钥值。主检出根目录的 `*.key.txt` 只由登记工具读取。
- 任务里不调用真实模型或搜索服务，测试用回放和假客户端。卡上写明“真实调用”的，由主指挥确认授权后串行执行。
- 普通检查和合入门禁不接真实服务商。
- 仓库里不写个人路径、用户名、邮箱。
- 推送 `dev`、`main`，改分支保护，打标签，发布：每项都要 Owner 单独明确同意。

## 分支和提交

- 集成分支是 `0.9`。每个任务从它的最新提交拉出 `task/<任务号>`，用独立工作区，一次会话只做一个任务。
- 任务分支不合并别的任务分支。要用别人的成果，等它进了 `0.9` 再开工。
- `tasks/dag.json` 的状态只由主指挥在 `0.9` 上改。越界检查读的是基线提交里的权限，改自己工作区那份没有用。
- 提交说明写做了什么和为什么，带任务号。

## 越界申报

要改白名单以外的文件、契约、依赖或忽略规则时，立即停止编码，不要先改后报。输出下面这一段然后结束会话：

```text
CONTRACT_CHANGE_REQUEST <任务号>
要改什么：<文件或契约，写到字段>
为什么：<卡上的哪一条做不到，贴出证据>
建议改法：<一种，写明兼容影响>
受影响任务：<任务号，不清楚就写不清楚>
当前状态：<已完成什么，工作区能否编译>
```

主指挥裁决后更新契约、`dag.json` 和任务卡，再重新派发。

## 熔断

同一条验收命令连续失败两次就停，不试第三次。脚本会把任务卡、报错尾部和 diff 收进 `.runtime/<任务号>/escalation.md`。输出下面这一段然后结束：

```text
CIRCUIT_BREAKER <任务号>
失败命令：<原样>
两次分别试了什么：<各一句>
现在的判断：<最可能的原因，没把握就写没把握>
升级包：.runtime/<任务号>/escalation.md
```

T1 用 `governance/prompts/escalate-t1.md` 接手，设 `AI7_TIER=T1_FLAGSHIP` 后才能再跑检查。

## 运行时隔离

- `verify_task.sh` 会设好 `AI7_TASK_ID`、`AI7_DATA_DIR`、临时目录和编译线程数。手动跑测试时先设 `AI7_TASK_ID`；没设时测试会拒绝启动。
- 数据库、日志、临时文件都放在 `.runtime/<任务号>/`。每个工作区用自己的 `target/`。
- 测试目录用 `ai7_tests::new_data_dir()` 建，通过了自己删；几条测试共用的包在 `shared_data` 里。自己写脚本反复跑的，数据用完就删，不留在盘上。
- 每次合入后主指挥跑 `python scripts/clean_runtime.py go`，可用 `list` 预览。只清已合入或满 24 小时未动的测试数据（`.runtime/<任务号>/data`）和编译缓存（`target/`）。正在做的任务、在用工作区、T-304、T-305 受保护。这条授权不包含工作区、对话、证据或分支。
- 端口一律由系统分配，不写死。凭据测试用内存假实现。
- 真窗口、输入法和安装包测试全机同时只跑一个，由主指挥排到后台测试机。真实 Word 按[第 135、202 条](governance/assumptions.md)单独处理，仅主指挥可按授权在开发机验。WPS 未验证。
- 本机的 `claude`、`codex`、`agy` 登录状态正在被开发代理使用，测试不得读取或改动。

## 写法

- 先用现有的模块，再考虑新建。不为将来可能的需要加抽象、开关或兼容层。
- 错误带错误码、原因、下一步。给编辑看的文字用大白话，不露工程术语。
- 测试针对会出事的地方：错写、丢稿、泄露、重发。不为凑数写测试。
- 前端测试在 Windows 和 Mac 上都会跑。光标到行首、行末用 `web/tests/support/keys.ts`，不直接按 Home、End。
- 向 Owner 汇报用大白话中文，先说结论。
