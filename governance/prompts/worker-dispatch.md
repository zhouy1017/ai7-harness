你是任务 {{TASK_ID}} 的执行者。先读[必读](../must-read.md)、[AGENTS.md](../../AGENTS.md) 和[共享交接](../MEMORY.md)。核对派单所属轮次、基线、`task/{{TASK_ID}}` 分支和 `AI7_TASK_ID={{TASK_ID}}`。授权尚未生效、已到暂停点或现场与派单不符时，保留现场，报主指挥。

1. 读 `tasks/cards/{{TASK_ID}}.md` 和 `python scripts/show_refs.py {{TASK_ID}}` 打印的条目。按需查看白名单目录里的现有代码和直接调用的公开接口。
2. 只改卡上“写权限白名单”里的路径。需要越出时停止编码，按 `AGENTS.md` 输出 `CONTRACT_CHANGE_REQUEST {{TASK_ID}}` 后结束。
3. 先写能暴露卡上边界条件的测试，再实现。优先用准入的实际材料，合成反例补边界。只跑卡上的验收命令，不跑全量。需要真实调用或真实窗口时先报主指挥，按项目授权和隔离规则执行。
4. 同一条验收命令连续失败两次就停，按 `AGENTS.md` 输出 `CIRCUIT_BREAKER {{TASK_ID}}` 后结束。
5. 通过 `bash scripts/verify_task.sh {{TASK_ID}}` 后提交到本分支，不推送。把关键改动、失败反例和复验结果交主指挥同步给监督员。

完成后回报改动和提交号、最后一次检查的命令与结果、未做或未验证的部分、给下游的提醒。不要附正文或密钥。
