# 故障样本库（T-801）

对应 `docs/0.9/plan.md` 的 `Q-5`。本目录只收测试用的故障样本，全部是自拟的合成内容，不是任何服务商或官方客户端的真实回执；不含密钥、账号和书稿文字。环境反例里的变量名是真实常见名称，所有值统一写成“合成-不是真的”。

共 44 份样本：拒单 16 份、三步态崩溃 4 份、跨重启接管 15 份、环境净化反例 9 份。

## 目录与文件格式

| 路径 | 内容 |
| --- | --- |
| `refusals/*.json` | 五类服务端拒单与异常恢复契约，含带/不带重置时间的样例和边界 |
| `crash/*.json` | 三步发送态各自崩溃：未出站、可能已出站且无回执、回执已落盘 |
| `restart/*.json` | 跨重启接管：在途尝试恢复、到期计划、本机复查、探路、改期与止损 |
| `environment/*.json` | 只读模式和环境变量净化的反例 |
| `README.md` | 本说明与对照表 |
| `sources.json` | 准入登记，格式同 `tests/fixtures09/eval/sources.json`（`ai7.fixture-sources/1`，全部 `synthetic`） |

每份样本一个 JSON 文件，UTF-8，顶层字段固定：`format`（`ai7.fault/1`）、`id`（与文件路径去扩展名一致）、`category`、`subcategory`、`source`、`scene`、`input`、`expected`、`basis`、`implementation`、`notes`。

- `source` 沿用回放层 `ai7.replay/1` 的 `synthetic` 写法并标明“合成”：`{"kind": "synthetic", "label": "合成"}`。
- `input` / `expected` 里的发送态、结局和拒单形状与 `ai7-model` 的 serde 写法一致：`Stage`（`{"stage":"registered"}`、`{"stage":"maybe_sent"}`、`{"stage":"received","outcome":...}`）、`Outcome` / `Refusal`（`kind`、`class`）、`Attempt`（`key`、`step`、`process`、`number`）。
- `after_restart` 使用 `ai7_model::send::after_restart` 的变体名：`nothing`、`leave_alone`、`take_over`、`hang_as_unknown`、`deliver_only`。
- `basis` 每条写明设计文件、条号和要点；`implementation` 列出对应的模型代码文件，方便测试接上现有分类和状态函数。

## 怎么用

1. **拒单样本（`refusals/*.json`）**：不要联网，也不要调用真实服务商。把 `input.protocol`、`input.now` 和 `input.response` 组装成合成应答（样本只给状态码、错误码/类型、`retry-after` 等字段，不编造服务商说明原文），走 `ai7-model` 的 `http::refusal` 分类或回放层的合成应答，把得到的 `Outcome` / `Refusal` 与 `expected.outcome` 比对，再核对 `expected.retry`、`expected.certainly_not_accepted`、`expected.schedule_auto_continue`。回放层的 `Player` / `FakeClock` 可复现同样的边界（如 600 秒、31 天）。
2. **崩溃与跨重启样本（`crash/*.json`、`restart/*.json`）**：把 `input.attempt`、`input.stage_on_disk`、`input.sender_is_gone` 交给 `after_restart` 与 `may_register`；恢复计划样本按 `input.plan` 驱动 `ai7-tasks` 的恢复计划、原子探路锁和本机复查测试。期望字段写明重启后哪条能接着做、哪条挂起、是否只本机补投、是否改期或停止自动继续。时间戳都是固定 Unix 秒，不依赖真实钟。
3. **环境反例（`environment/*.json`）**：用 `input.parent_environment` 造一份合成父环境，交给 `ai7_model::cli` 的进程准备和白名单过滤（或测试用假客户端），核对 `expected.child_environment_kept` / `child_environment_dropped` 等字段。不要启动本机真实的 `claude`、`codex`、`agy`，也不要读取真实登录状态或密钥。只读反例只用来核对启动参数与事件判定，不给真实稿件。
4. 测试只读这些显式传入的夹具路径，不发真实模型或搜索请求，不扫描旧版书库默认位置。

## 重置时间怎么对号

- ① 短时限流：带等待秒数和不带各一份；即使带等待秒数也不排程，只共用退避等待并自动重试至多 1 次。600 秒仍算短时，601 秒起归②b。
- ②a 余额用尽：没有重置时间，只换下一独立额度池或暂停。
- ②b 窗口用尽：`resets_at` 有值且不超过 31 天时可排程到点自动继续；没有或超过 31 天按“重置时间未知”处理，不排程，只给“立即重试”。
- ③ 上下文装不下、④ 输出截断、⑤ 结果不明：不适用重置时间；分别缩段重发、只补缺段残条、挂起且永不自动盲重发。

## 对照表

| 文件 | 类别 / 子类 | 场景 | 期望处理结果 | 依据 |
| --- | --- | --- | --- | --- |
| `refusals/rf-01-rate-limited-with-wait.json` | 五类服务端拒单 / ① 短时限流（明确未受理） | 接口直连对话格式收到 429，错误码 rate_limit_exceeded，带 retry-after=20 秒。 | 判为短时限流，记等待 20 秒并共用退避，自动重试至多 1 次，仍失败挂起。 | ADR 0020 第 12 条 ① |
| `refusals/rf-02-rate-limited-without-wait.json` | 五类服务端拒单 / ① 短时限流（明确未受理） | 接口直连对话格式收到 429，错误码 slow_down，没有 retry-after。 | 判为短时限流，未给等待秒数，走共用退避，自动重试至多 1 次，仍失败挂起。 | ADR 0020 第 12 条 ① |
| `refusals/rf-03-rate-limited-boundary-600.json` | 五类服务端拒单 / ① 短时限流（明确未受理） | 接口直连对话格式收到 429，错误码 rate_limit_exceeded，retry-after 正好是 600 秒。 | retry-after=600 秒仍属短时限流，不算窗口用尽。 | ADR 0020 第 12 条 ① |
| `refusals/rf-04-window-exhausted-from-601-wait.json` | 五类服务端拒单 / ②b 窗口用尽（明确未受理，带重置时间） | 接口直连对话格式收到 429，错误码 rate_limit_exceeded，retry-after 为 601 秒，跨过短时限流上限。 | 超过 600 秒改判为带重置时间的窗口用尽，重置时间为 now+601，可排程到点继续。 | ADR 0020 第 12 条 ①、②b；ADR 0020 第 14 条 |
| `refusals/rf-05-balance-exhausted-402.json` | 五类服务端拒单 / ②a 余额/预付款/超额用尽（明确未受理） | 接口直连对话格式收到 402，错误码 credit_balance_exhausted。 | 判为②a 余额用尽；有下一独立额度池就冷却换池，否则暂停该池/槽并保成果。 | ADR 0020 第 12 条 ②a |
| `refusals/rf-06-balance-exhausted-429-insufficient-quota.json` | 五类服务端拒单 / ②a 余额/预付款/超额用尽（明确未受理） | 接口直连对话格式收到 429，错误码 insufficient_quota，同时带了 retry-after=5 秒。 | 429 的 insufficient_quota 判为②a 余额用尽，不按短时限流自动重试。 | ADR 0020 第 12 条 ②a |
| `refusals/rf-07-window-exhausted-with-reset.json` | 五类服务端拒单 / ②b 窗口用尽（明确未受理，带重置时间） | 接口直连对话格式收到 429，错误码 rate_limit_exceeded，retry-after=7200 秒，重置时间在 31 天以内。 | 判为②b 窗口用尽，带 7200 秒重置时间；排程到 resets_at+60 秒自动继续。 | ADR 0020 第 12 条 ②b；ADR 0020 第 14 条 |
| `refusals/rf-08-window-exhausted-without-reset.json` | 五类服务端拒单 / ②b 窗口用尽（明确未受理，无重置时间） | 接口直连对话格式收到 429，错误码 organization_spend_limit_exceeded，没有 retry-after。 | 判为②b 窗口用尽但没有重置时间；不排程，显示‘重置时间未知’，只给‘立即重试’。 | ADR 0020 第 12 条 ②b |
| `refusals/rf-09-window-exhausted-reset-over-31-days.json` | 五类服务端拒单 / ②b 窗口用尽（明确未受理，重置时间不可信） | 接口直连对话格式收到 429，错误码 rate_limit_exceeded，retry-after 为 31 天加 1 秒。 | 超过 31 天的重置时间不可信，按没有重置时间处理：不排程，只给‘立即重试’。 | ADR 0020 第 12 条 ②b |
| `refusals/rf-10-context-too-long-chat-400.json` | 五类服务端拒单 / ③ 上下文窗口装不下（明确未受理） | 接口直连对话格式收到 400，错误码 context_length_exceeded。 | 判为③ 上下文装不下；缩小这一段再发，连续失败按无进展止损列缺口。 | ADR 0020 第 12 条 ③ |
| `refusals/rf-11-context-too-long-anthropic-413.json` | 五类服务端拒单 / ③ 上下文窗口装不下（明确未受理） | 接口直连 Anthropic 消息格式收到 413，错误类型 request_too_large。 | 判为③ 上下文装不下；缩小这一段再发，连续失败按无进展止损列缺口。 | ADR 0020 第 12 条 ③ |
| `refusals/rf-12-truncated-chat-length.json` | 五类服务端拒单 / ④ 输出截断（已受理） | 接口直连对话格式正常结束流，但 finish_reason 为 length，只写出部分文字。 | 判为④ 输出截断（已受理）；保留核对通过的完整条目，仅补缺段残条，不算完成。 | ADR 0020 第 12 条 ④ |
| `refusals/rf-13-truncated-anthropic-max-tokens.json` | 五类服务端拒单 / ④ 输出截断（已受理） | 接口直连 Anthropic 消息格式正常收尾，但 stop_reason 为 max_tokens。 | 判为④ 输出截断（已受理）；保留核对通过的完整条目，仅补缺段残条，不算完成。 | ADR 0020 第 12 条 ④ |
| `refusals/rf-14-unknown-no-ending.json` | 五类服务端拒单 / ⑤ 结果不明（已受理状态无法确认） | 接口直连流在 200 后断开，已收到几行文字但没有结束状态。 | 判为⑤ 结果不明（没有结束状态）；挂起，永不自动盲重发，不凭已收几行去补。 | ADR 0020 第 12 条 ⑤ |
| `refusals/rf-15-unknown-total-timeout.json` | 五类服务端拒单 / ⑤ 结果不明（已受理状态无法确认） | 请求已发出并在流式接收中超过总时限，客户端主动停止等待。 | 判为⑤ 结果不明（总超时）；挂起，永不自动盲重发，不换号、不换轨。 | ADR 0020 第 11 条；ADR 0020 第 12 条 ⑤ |
| `refusals/rf-16-unknown-other-refusal-503.json` | 五类服务端拒单 / ⑤ 结果不明（不属于前四类） | 接口直连对话格式收到 503，错误码 service_unavailable，不属于前四类的明确拒单。 | 判为⑤ 结果不明（其他服务端拒单，状态 503）；挂起，永不自动盲重发。 | ADR 0020 第 12 条 ⑤ |
| `crash/cr-01-registered-not-sent.json` | 三步发送态崩溃 / 未出站（已登记，尚未写可能已出站） | 尝试已把‘已登记’写稳，进程在写‘可能已出站’之前崩溃；没有交网络，也没有启动客户端进程。 | 可接管：未写稳‘可能已出站’前不会发出，旧进程不在时新进程重登记继续。 | ADR 0020 第 11 条；ADR 0020 第 12 条 ⑤ |
| `crash/cr-02-maybe-sent-no-receipt.json` | 三步发送态崩溃 / 可能已出站且无回执 | 尝试已写稳‘可能已出站’并发出请求或启动客户端，进程在回执落盘前被强杀。 | 挂起为结果不明：可能已出站且无回执，永不自动盲重发。 | ADR 0020 第 11 条；ADR 0020 第 12 条 ⑤ |
| `crash/cr-03-receipt-completed.json` | 三步发送态崩溃 / 回执已落盘（已完成，通知前崩溃） | 完整成功的回执已经写稳，进程在通知订阅方之前崩溃。 | 只本机补投：回执已落盘，重启只对未收活跃订阅补投，绝不重发模型请求。 | ADR 0020 第 11 条；plan.md E-1 共用轨迹 |
| `crash/cr-04-receipt-window-refusal.json` | 三步发送态崩溃 / 回执已落盘（明确未受理，通知前崩溃） | 明确未受理的窗口用尽拒单已落盘，并已同事务写入恢复计划；进程在通知订阅方之前崩溃。 | 仅补投回执；拒单已同事务落盘并排程，到点再续明确未受理项，不立即重发。 | ADR 0020 第 11 条；ADR 0020 第 12 条 ②b、第 14 条 |
| `restart/rs-01-registered-take-over.json` | 跨重启接管 / 在途尝试崩溃恢复 | 重启发现旧进程停在‘已登记’，且旧进程已不在。 | 可接着做：已登记但肯定未出站，新进程接管重登记。 | ADR 0020 第 11 条、第 14 条 |
| `restart/rs-02-maybe-sent-hang.json` | 跨重启接管 / 在途尝试崩溃恢复 | 重启发现旧进程停在‘可能已出站’，回执未落盘，旧进程已不在。 | 挂起：可能已出站，结果不明，永不自动盲重发。 | ADR 0020 第 11 条、第 12 条 ⑤、第 14 条 |
| `restart/rs-03-receipt-deliver-only.json` | 跨重启接管 / 在途尝试崩溃恢复 | 重启发现回执已落盘，还有订阅未收到通知；发送进程已不在。 | 不重发：回执已在盘，只对未收活跃订阅本机补投。 | ADR 0020 第 11 条；plan.md E-1 共用轨迹 |
| `restart/rs-04-due-plan-continue.json` | 跨重启接管 / 到期恢复计划（可续） | 新进程启动后处理已到 continue_at 的‘已排程’计划；本机复查全部通过。 | 可接着做：抢占探路锁后本机复查通过，发一条探路，只续未发和明确未受理项。 | ADR 0020 第 14 条；ADR 0020 第 15 条 |
| `restart/rs-05-missed-within-24h-auto-continue.json` | 跨重启接管 / 到期恢复计划（关闭期间错过 ≤24 小时） | 计划已到期 2 小时（≤24 小时）后才重启；本机复查通过。 | 可接着做：关闭期间错过 ≤24 小时，重启后自动按到期计划续（仍需复查与探路）。 | ADR 0020 第 14 条 |
| `restart/rs-06-missed-over-24h-wait-click.json` | 跨重启接管 / 到期恢复计划（关闭期间错过 >24 小时） | 计划已到期 25 小时（超过 24 小时）后才重启。 | 不自动续：关闭期间错过超过 24 小时，只提示等编辑点击。 | ADR 0020 第 14 条 |
| `restart/rs-07-recheck-failed-stop.json` | 跨重启接管 / 到期恢复计划（本机复查不通过） | 计划已到期并抢到锁，但本机复查发现根任务已暂停。 | 停止续跑并写明原因：本机复查发现根任务已暂停，不发探路。 | ADR 0020 第 15 条 |
| `restart/rs-08-login-or-upgrade-busy-wait-grace.json` | 跨重启接管 / 到期恢复计划（登录或升级占用） | 计划已到期并抢到锁，但本机复查时客户端正在升级或登录占用中。 | 先等：登录或升级占用中，在 10 分钟宽限内等待占用结束再复查，不立即发探路。 | ADR 0020 第 15 条 |
| `restart/rs-09-stale-triggering-old-process.json` | 跨重启接管 / 到期恢复计划（遗留触发中） | 旧进程 p1 停在‘触发中’，关联尝试在盘上是‘可能已出站’；新进程 p2 重启时计划已到期。 | 挂起并先核对：旧进程遗留的‘触发中’关联尝试可能已出站，按结果不明处理，不重复探路。 | ADR 0020 第 14 条、第 15 条 |
| `restart/rs-10-probe-window-later-reset.json` | 跨重启接管 / 探路再遇窗口拒单（带更晚重置时间） | p2 持有触发中并发出单条探路，探路收到带 retry-after=3600 秒的 429 窗口拒单。 | 改期并回到已排程：探路再遇带 ≤31 天更晚重置时间的窗口拒单，更新时间并置 rescheduled。 | ADR 0020 第 15 条 |
| `restart/rs-11-probe-window-no-reset-stop.json` | 跨重启接管 / 探路再遇窗口拒单（无重置时间） | p2 持有触发中并发出单条探路，探路收到 429 organization_spend_limit_exceeded，没有 retry-after。 | 停止自动继续：探路再遇窗口拒单但没给重置时间，不再自动续，只保留‘立即重试’。 | ADR 0020 第 15 条、第 12 条 ②b |
| `restart/rs-12-manual-retry-cancelled-stays-cancelled.json` | 跨重启接管 / 手动立即重试（原计划已取消） | 计划原为‘已取消’，编辑点‘立即重试’发一条探路，探路收到带 retry-after=3600 秒的窗口拒单。 | 保持已取消：手动立即重试遇带重置时间的窗口拒单，只更新重置时间展示，不悄悄重开自动继续。 | ADR 0020 第 15 条 |
| `restart/rs-13-cancelled-plan-not-triggered.json` | 跨重启接管 / 到期恢复计划（已取消） | 计划已被取消；重启后到期巡检走到这条计划。 | 不触发：计划已取消，到点不自动续，也不发探路。 | ADR 0020 第 15 条 |
| `restart/rs-14-same-pool-two-tasks-one-probe.json` | 跨重启接管 / 同池原子探路锁（两任务同时到期） | 同一额度池的两个待续任务同时到期，连到同一个重启后的进程 p2。 | 只探一次：两任务同池同时到期，原子抢锁只许一条探路，另一任务按队序共用结果。 | ADR 0020 第 14 条；ADR 0020 第 15 条 |
| `restart/rs-15-consecutive-3-no-progress-stop.json` | 跨重启接管 / 到期恢复计划（连续无进展止损） | 同一计划已有 2 次到点无进展，本次是第 3 次触发后探路仍无进展。 | 哨兵止损：连续第 3 次到点无进展，停止自动继续。 | ADR 0020 第 15 条 |
| `environment/en-01-api-key-leak.json` | 环境净化反例 / 变量白名单：*_API_KEY 未清零 | 父进程带有多种接口密钥环境变量；若过滤不彻底，密钥会被带进官方客户端子进程。 | 接口密钥必须清零：*_API_KEY 即使出现在父进程，也不能带进子进程。 | ADR 0020 第 10 条 |
| `environment/en-02-base-url-leak.json` | 环境净化反例 / 变量白名单：*_BASE_URL 未清零 | 父进程带有多个接口地址变量；若未强制清零，请求会被带到错误端点或携带密钥跨域。 | 接口地址必须清零：*_BASE_URL 不能带进子进程，避免错发或把密钥带到别家地址。 | ADR 0020 第 10 条 |
| `environment/en-03-suffix-case-variants.json` | 环境净化反例 / 变量白名单：大小写混写的禁用变量 | 父进程用大小写混写方式给出密钥和地址变量；过滤若区分大小写会漏进子进程。 | 不分大小写清零：变量名混写但仍以 _API_KEY/_BASE_URL 结尾的，必须丢弃。 | ADR 0020 第 10 条 |
| `environment/en-04-non-whitelisted-vars-dropped.json` | 环境净化反例 / 变量白名单：非白名单变量全不传 | 父进程除白名单外还带登录令牌、路径和可能夹带文字的非白名单变量，不能透传给子进程。 | 只留白名单：非白名单变量即使不以 _API_KEY/_BASE_URL 结尾也不传，避免夹带凭据或文字。 | ADR 0020 第 10 条 |
| `environment/en-05-readonly-flag-still-has-tools.json` | 环境净化反例 / 只读模式：只加只读参数不等于关工具 | 只给客户端加了只读沙箱参数，未关闭全部工具就准备送入稿件；只读模式仍可能读取本机文件。 | 拒绝带稿：只读模式不等于已关工具，仍可能读取本机文件，必须先逐项关工具。 | ADR 0020 第 10 条 |
| `environment/en-06-readonly-client-cannot-prove-no-tools.json` | 环境净化反例 / 只读模式：无法证实没有自带工具 | 客户端没有关工具的总开关，且未证实能逐项关掉读文件和搜索；仅给只读/沙箱参数不能证明没有自带工具。 | 不给书稿：无法证实没有自带工具时，只读模式只能用于无稿自测，不接稿件。 | ADR 0020 第 10 条 |
| `environment/en-07-tool-event-invalidates-answer.json` | 环境净化反例 / 只读模式：已关工具却出现工具事件 | 启动参数已要求关掉工具，但客户端输出里仍出现工具事件（如执行命令或读文件）。 | 作废并提示：已要求关工具却出现工具事件，本次结果不算完成，不落稿。 | ADR 0020 第 10 条（验收） |
| `environment/en-08-readonly-read-event-recorded.json` | 环境净化反例 / 只读模式：读取事件记入运行记录 | 只读模式运行中客户端读取了本机文件，输出里出现读取事件；只读不等于看不见本机文件。 | 记入运行记录：只读模式仍可能读取本机文件，读取事件如实记入运行记录。 | ADR 0020 第 10 条及验收 |
| `environment/en-09-missing-env-clear-leaks-all.json` | 环境净化反例 / 变量白名单：漏掉 env_clear 或过滤 | 启动子进程时省略清空环境或漏做白名单过滤，父进程全部变量都会被带进子进程。 | 反例：不清环境就启动会把密钥、地址和非白名单变量带进子进程；必须先清空再只传白名单。 | ADR 0020 第 10 条 |

## 维护

改了任何样本或本说明后，按文件内容重算 `sources.json` 里的 `sha256`（路径相对本目录，用 `/`；`sources.json` 自身不登记），再跑 `bash tools/admission/check.sh` 核对准入。来源全部是自拟的 `synthetic`；不要把真实服务商回执原文、密钥、账号或书稿文字加进来。
