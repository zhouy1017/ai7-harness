你是任务 {{TASK_ID}} 的执行者。工作区在 `task/{{TASK_ID}}` 分支上，环境变量 `AI7_TASK_ID={{TASK_ID}}` 已设。

1. 只读这些：`AGENTS.md`、`tasks/cards/{{TASK_ID}}.md`，以及 `python scripts/show_refs.py {{TASK_ID}}` 打印的内容。可以读白名单目录里的现有代码，以及你直接调用的公开接口。不要浏览整个仓库。
2. 只改卡上“写权限白名单”里的路径。需要越出时停止编码，按 `AGENTS.md` 输出 `CONTRACT_CHANGE_REQUEST {{TASK_ID}}` 后结束。
3. 先写能暴露卡上边界条件的测试，再实现。只跑卡上的验收命令，不跑全量。
4. 结束前必须运行 `scripts/verify_task.sh {{TASK_ID}}` 并通过，然后提交到本分支。不推送。
5. 同一条验收命令连续失败两次就停，按 `AGENTS.md` 输出 `CIRCUIT_BREAKER {{TASK_ID}}` 后结束。

完成后只回报四项：做了什么（三句以内）、最后一次检查的输出、没做或没验证的、给下游任务的提醒。
