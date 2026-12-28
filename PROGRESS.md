# AI7 0.9 进展

**2026-12-28，返稿专项第二阶段已获批准。** 当前工作见[开发计划](docs/0.9/plan.md#返稿专项复盘点)，逐项状态以[任务表](tasks/dag.json)为准。

## 这轮交付了什么

- 桌面壳、后台服务和编辑器已打通基本的打开、修改、保存和重开流程。R0 [有条件通过](docs/0.9/trials/r0-gate.md)。服务启停和备份的 T-101、T-104 已完成。
- T-308 增加[十本公版小说和二十份带答案改稿](tools/novels/README.md)，只供离线测试。T-446 已完成[段落对应与标记继承验证](tools/novel-tests/README.md)。复制件误认和编辑待核量仍需处理，详细数据见[决定记录](governance/assumptions.md)第 191 条。
- 本轮结果覆盖离线计算。实际收稿、确认和写回还没有贯通，暂无可交付安装包。

## 仍需处理

两次托管检查发现 macOS 权限夹具、Windows 返稿计时和 macOS 输入性能问题，已纳入本轮。详见[共享交接](governance/MEMORY.md)。

T-304 的真实调用校准和 T-419 的报告写作等 Owner 提供参考材料。T-305 剩余耗时和占用测量等机器空闲。试用包前的真机和 Word 复验见[待验清单](tasks/progress-notes.md)。

代理接手先读[开发规则](AGENTS.md)和[共享交接](governance/MEMORY.md)。0.8.2 及更早的进展可用 `git show 91f00a357:PROGRESS.md` 查看。
