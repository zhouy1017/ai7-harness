# 故障样本库（T-801）

对应 `docs/0.9/plan.md` 的 `Q-5`。全部是自拟的合成内容（`"label": "合成"`），不是任何服务商或客户端的真实回执；不含密钥、账号和书稿文字。第一稿由辅助模型写成，之后逐份对条文、喂现有代码核过一遍。

**当标准答案用之前看一下对照表的“验证”一列**：标“无”的只对过条文。`basis` 里写“条文没写，来自代码”或“推断”的期望值，改代码时不能拿本库当设计依据；【待验】的初值以后会变。

## 分类

| 目录 | 份数 | 内容 |
| --- | --- | --- |
| `refusals/` | 16 | 五类拒单：① 短时限流、②a 余额用尽、②b 窗口用尽、③ 装不下、④ 截断、⑤ 结果不明 |
| `crash/` | 4 | 三步发送态（已登记、可能已出站、已回执）各处崩溃 |
| `restart/` | 17 | 跨重启接管：在途尝试、到期计划、本机复查、探路、同池锁、止损 |
| `environment/` | 9 | 环境变量净化、只读模式和工具事件的反例 |

## 怎么用

每份一个 JSON：`format`（`ai7.fault/1`）、`id`、`category`、`subcategory`、`source`、`scene`、`input`、`expected`、`basis`、`implementation`（现有代码里对应的文件，空的表示还没有）、`notes`。时间都是固定 Unix 秒。下面提到的 `classify`、`keep_allowed` 和客户端读法都是包内私有的，要在 `ai7-model` 自己的测试里调；包外只能走 `http::prepare` 加 `send` 打本机假服务。只读这些显式传入的路径，不联网，不启动本机真实的 `claude`、`codex`、`agy`。

- **拒单**：非 200 的用 `input.protocol`、状态码、`retry-after`、`body` 和 `input.now` 交给 `http/refusal.rs` 的 `classify`。200 的要自己拼流：对话格式是带 `model`（没写就用请求的模型名）和 `partial_text` 的块，有 `finish_reason` 补一块，`stream_done` 为真才发 `[DONE]`；Anthropic 格式按 `message_start` 到 `message_delta`、`message_stop` 的顺序拼。`failure: total_timeout` 是发完文字后不关连接。
- **崩溃与接管**：`attempt`、`stage_on_disk`（rs-09 在 `associated_attempt` 里）能直接反序列化成 `Attempt`、`Stage`，交给 `after_restart` 和 `may_register`。`expected.outcome`、`probe_outcome` 和 `Outcome` 的 serde 写法一致。`retry.rule` 是 `Retry` 变体名的下划线写法（`Retry` 本身不能序列化）。
- **恢复计划**：`plan`、状态名和动作字段还没有对应的代码类型，T-403 落地时自行转换。
- **环境**：`parent_environment` 交给 `cli/environment.rs` 的 `keep_allowed`；`output_lines` 逐行交给对应客户端的读法。

### 字段

- `certainly_not_accepted`：服务商明确没受理，同一发送键可以再发。rf-10、rf-11（装不下）算明确未受理这一点条文没写，来自代码。
- `schedule_auto_continue`：要不要写到点自动继续的计划。前提是换池已经换不动。拿引擎闸门 `Permit::settle` 得到的 `Next` 去对：带重置时间是 `ScheduleAt`（该写，给的是重置时刻，`continue_at` 另加 60 秒），不带是 `WaitForEditor`，余额用尽是 `NextPoolOrPause`，结果不明是 `Never`，后三种都不写。
- `can_continue`：这次尝试或这条计划还能不能自动往下发请求。rs-09 只指那次尝试。
- `may_register`：同一发送键能不能再登记（`may_register` 函数的返回值）。

## 和回放层（`ai7-replay`）的差别

`source` 能按回放层的 `Source` 读（多出的 `label` 被忽略）。整份样本不是 `ai7.replay/1` 录制，`Library::load` 会报 `BadFile`：录制按请求快照存模型应答，样本存的是状态码、盘上状态和计划。要走 `Player` 时，用自己的合成录制加脚本故障：

| 样本 | 脚本故障 |
| --- | --- |
| rf-01、rf-02、rf-03 | `Fault::RateLimit { wait_seconds }`：20、`None`、120 |
| rf-04、rf-07 | `Fault::WindowExhausted { reset_after }`：121、7200（121 现在会被回放层按 `BadScript` 拒掉，它的界也还是 600） |
| rf-08 | `Fault::WindowExhausted { reset_after: None }` |
| rf-12、rf-14 | `Fault::Truncate`、`Fault::Disconnect`，`keep_chars` 为 7 |
| 其余拒单 | 脚本出不了，测试自己起本机假服务（`Reply` 不能从字节构造） |

`Player` 的假应答只说对话补全格式。走 `Served::send` 时 `resets_at` 按真钟加秒数算，和样本里的固定时刻对不上，要比差值。崩溃和接管样本在回放层没有对应物，时间可用 `FakeClock::at(input.now)`。

## 现在的代码和条文对不上的地方

- 短时限流的界：条文是 120 秒【待验】（ADR 0020 第 12 条 ①、`governance/assumptions.md` 第 138 条），`ai7-model`（`send/outcome.rs` 的 `LONGEST_SHORT_WAIT`）现在的界是 600，`ai7-replay`（`player.rs`）也是 600；引擎（`ai7-tasks` 的 `engine/limits.rs`）已经是 120。rf-03、rf-04 这对分界样本要等 T-402 改完才对得上：现在 rf-04 会被判成短时限流（引擎仍给 `ScheduleAt`），rf-03 结果相同但分不出界在哪。
- `crates/ai7-model/src/cli/agy.rs`（`line` 里的 `step_update`）、`cli/codex.rs`（`item`）：只读客户端出现读取事件应当结果作废并在运行记录记一条，代码现在只按 `ToolUsed` 作废，不记（归 T-550）。en-08 按条文写。

## 对照表

验证一列：“全”＝期望值喂现有代码对上了；“部分”＝只对上括号里的部分；“无”＝只核了条文；“读代码”＝对照现有代码读过，没有实际喂过；“不一致”＝见上一节。

| 样本 | 期望处理结果 | 依据 | 验证 |
| --- | --- | --- | --- |
| refusals/rf-01-rate-limited-with-wait | 判为短时限流，记等待 20 秒并共用退避，自动重试至多 1 次，仍失败挂起。 | 第 12 条 ① | 全 |
| refusals/rf-02-rate-limited-without-wait | 判为短时限流，未给等待秒数，走共用退避，自动重试至多 1 次，仍失败挂起。 | 第 12 条 ①（有条文没写的部分） | 全 |
| refusals/rf-03-rate-limited-boundary-120 | retry-after=120 秒仍属短时限流，不算窗口用尽。 | 第 12 条 ① | 读代码（分界要等 T-402） |
| refusals/rf-04-window-exhausted-from-121-wait | 超过 120 秒改判为带重置时间的窗口用尽，重置时间为 now+121，可排程到点继续。 | 第 12 条 ①；第 12 条 ②b；第 14 条（有条文没写的部分） | 不一致（等 T-402） |
| refusals/rf-05-balance-exhausted-402 | 判为②a 余额用尽；有下一独立额度池就冷却换池，否则暂停该池/槽并保成果。 | 第 12 条 ②a | 全 |
| refusals/rf-06-balance-exhausted-429-insufficient-quota | 429 的 insufficient_quota 判为②a 余额用尽，不按短时限流自动重试。 | 第 12 条 ②a（有条文没写的部分） | 全 |
| refusals/rf-07-window-exhausted-with-reset | 判为②b 窗口用尽，带 7200 秒重置时间；排程到 resets_at+60 秒自动继续。 | 第 12 条 ②b；第 14 条；第 12 条 ①②（有条文没写的部分） | 全 |
| refusals/rf-08-window-exhausted-without-reset | 判为②b 窗口用尽但没有重置时间；不排程，显示‘重置时间未知’，只给‘立即重试’。 | 第 12 条 ②b（有条文没写的部分） | 全 |
| refusals/rf-09-window-exhausted-reset-over-31-days | 超过 31 天的重置时间不可信，按没有重置时间处理：不排程，只给‘立即重试’。 | 第 14 条；第 12 条 ②b（有条文没写的部分） | 全 |
| refusals/rf-10-context-too-long-chat-400 | 判为③ 上下文装不下；缩小这一段再发，连续失败按无进展止损列缺口。 | 第 12 条 ③（有条文没写的部分） | 全 |
| refusals/rf-11-context-too-long-anthropic-413 | 判为③ 上下文装不下；缩小这一段再发，连续失败按无进展止损列缺口。 | 第 12 条 ③（有条文没写的部分） | 全 |
| refusals/rf-12-truncated-chat-length | 判为④ 输出截断（已受理）；保留核对通过的完整条目，仅补缺段残条，不算完成。 | 第 12 条 ④（有条文没写的部分） | 全 |
| refusals/rf-13-truncated-anthropic-max-tokens | 判为④ 输出截断（已受理）；保留核对通过的完整条目，仅补缺段残条，不算完成。 | 第 12 条 ④（有条文没写的部分） | 全 |
| refusals/rf-14-unknown-no-ending | 判为⑤ 结果不明（没有结束状态）；挂起，永不自动盲重发，不凭已收几行去补。 | 第 12 条 ⑤ | 全 |
| refusals/rf-15-unknown-total-timeout | 判为⑤ 结果不明（总超时）；挂起，永不自动盲重发，不换号、不换轨。 | 第 11 条；第 12 条 ⑤ | 全 |
| refusals/rf-16-unknown-other-refusal-503 | 判为⑤ 结果不明（其他服务端拒单，状态 503）；挂起，永不自动盲重发。 | 第 12 条 ⑤（有条文没写的部分） | 全 |
| crash/cr-01-registered-not-sent | 可接管：未写稳‘可能已出站’前不会发出，旧进程不在时新进程重登记继续。 | 第 11 条；plan E-1（有条文没写的部分） | 全 |
| crash/cr-02-maybe-sent-no-receipt | 挂起为结果不明：可能已出站且无回执，永不自动盲重发。 | 第 11 条；第 12 条 ⑤ | 全 |
| crash/cr-03-receipt-completed | 只本机补投：回执已落盘，重启只对未收活跃订阅补投，绝不重发模型请求。 | 第 11 条；plan E-1 | 全 |
| crash/cr-04-receipt-window-refusal | 仅补投回执；拒单已同事务落盘并排程，到点再续明确未受理项，不立即重发。 | 第 11 条；第 12 条 ②b、第 14 条；第 14 条；第 12 条（有条文没写的部分） | 部分（接管判断） |
| restart/rs-01-registered-take-over | 可接着做：已登记但肯定未出站，新进程接管重登记。 | 第 14 条；plan E-1；第 11 条（有条文没写的部分） | 全 |
| restart/rs-02-maybe-sent-hang | 挂起：可能已出站，结果不明，永不自动盲重发。 | 第 11 条、第 12 条 ⑤、第 14 条 | 全 |
| restart/rs-03-receipt-deliver-only | 不重发：回执已在盘，只对未收活跃订阅本机补投。 | FR-TSK-047；NFR-REL-03 | 部分（接管判断，不含补投） |
| restart/rs-04-due-plan-continue | 可接着做：抢占探路锁后本机复查通过，发一条探路，只续未发和明确未受理项。 | 第 14 条；第 15 条 | 无 |
| restart/rs-05-missed-within-24h-auto-continue | 可接着做：关闭期间错过 ≤24 小时，重启后自动按到期计划续（仍需复查与探路）。 | 第 14 条 | 无 |
| restart/rs-06-missed-over-24h-wait-click | 不自动续：关闭期间错过超过 24 小时，记“未能继续”加原因，提示待点。 | 第 14 条；第 15 条 | 无 |
| restart/rs-07-recheck-failed-stop | 停止续跑：本机复查发现根任务已暂停，不发探路，记“未能继续”加原因。 | 第 15 条 | 无 |
| restart/rs-08-login-or-upgrade-busy-wait-grace | 先等：登录或升级占用中，在 10 分钟宽限内等待占用结束再复查，不立即发探路。 | 第 15 条 | 无 |
| restart/rs-09-stale-triggering-old-process | 旧进程那次尝试按结果不明挂起、不重发；还有未发项，计划回到“已排程”，不拿旧的“触发中”直接发探路。 | 第 14 条；第 15 条；第 12 条 ⑤；T-403 卡第 4 节 | 部分（那次尝试） |
| restart/rs-10-probe-window-later-reset | 改期并回到已排程：探路再遇带 ≤31 天更晚重置时间的窗口拒单，更新时间并置 rescheduled，无进展计 1。 | 第 15 条；第 14 条（有条文没写的部分） | 部分（探路回执分类） |
| restart/rs-11-probe-window-no-reset-stop | 停止自动继续：探路再遇窗口拒单但没给重置时间，不再自动续，只保留‘立即重试’。 | 第 15 条、第 12 条 ②b；第 15 条 | 部分（探路回执分类） |
| restart/rs-12-manual-retry-cancelled-stays-cancelled | 保持已取消：手动立即重试遇带重置时间的窗口拒单，只更新重置时间展示，不悄悄重开自动继续。 | 第 15 条 | 部分（探路回执分类） |
| restart/rs-13-cancelled-plan-not-triggered | 不触发：计划已取消，到点不自动续，也不发探路。 | 第 15 条 | 无 |
| restart/rs-14-same-pool-two-tasks-one-probe | 只探一次：两任务同池同时到期，原子抢锁只许一条探路，另一任务按队序共用结果。 | 第 14 条；第 15 条（有条文没写的部分） | 无 |
| restart/rs-15-consecutive-3-no-progress-stop | 哨兵止损：连续第 3 次到点没有一条请求拿到完整回执，停止自动继续，记“未能继续”。 | 第 15 条 | 无 |
| restart/rs-16-missed-exactly-24h-auto-continue | 可接着做：错过正好 86400 秒算没超，重启后自动续（仍需复查与探路）。 | 第 14 条 | 无 |
| restart/rs-17-missed-24h-plus-1s-wait-click | 不自动续：错过 86401 秒，记“未能继续”，提示待点。 | 第 14 条；第 15 条 | 无 |
| environment/en-01-api-key-leak | 接口密钥必须清零：*_API_KEY 即使出现在父进程，也不能带进子进程。 | 第 10 条 | 全 |
| environment/en-02-base-url-leak | 接口地址必须清零：*_BASE_URL 不能带进子进程，避免错发或把密钥带到别家地址。 | 第 10 条 | 全 |
| environment/en-03-suffix-case-variants | 不分大小写清零：变量名混写但仍以 _API_KEY/_BASE_URL 结尾的，必须丢弃。 | 第 10 条（有条文没写的部分） | 全 |
| environment/en-04-non-whitelisted-vars-dropped | 只留白名单：非白名单变量即使不以 _API_KEY/_BASE_URL 结尾也不传，避免夹带凭据或文字。 | 第 10 条（有条文没写的部分） | 全 |
| environment/en-05-readonly-flag-still-has-tools | 拒绝带稿：只读模式不等于已关工具，仍可能读取本机文件，必须先逐项关工具。 | 第 10 条 | 全 |
| environment/en-06-readonly-client-cannot-prove-no-tools | 不给书稿：无法证实没有自带工具时，只读模式只能用于无稿自测，不接稿件。 | 第 10 条 | 全 |
| environment/en-07-tool-event-invalidates-answer | 作废并提示：已要求关工具却出现工具事件，本次结果不算完成，不落稿。 | 第 10 条（验收）（有条文没写的部分） | 全 |
| environment/en-08-readonly-read-event-recorded | 结果作废并在运行记录记一条；只读模式不等于看不见本机文件。 | 第 10 条；第 10 条（验收）；assumptions 第 138 条（有条文没写的部分） | 部分（作废；记运行记录代码没做） |
| environment/en-09-missing-env-clear-leaks-all | 反例：不清环境就启动会把密钥、地址和非白名单变量带进子进程；必须先清空再只传白名单。 | 第 10 条 | 全 |

## 维护

改了样本或本说明，要重算 `sources.json` 里的 `sha256`（按文件字节，换行是 CRLF，原样入库；`sources.json` 自身不登记），再跑 `bash tools/admission/check.sh`。
