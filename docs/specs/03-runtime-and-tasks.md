# 03 运行时与任务

设计出处，按需打开对应条目。

| 要知道什么 | 看哪里 |
|---|---|
| 26 个算子、挂载点、验讫章 | `docs/0.9/operators-and-recipes.md` 第 3、4 节 |
| 运行轻门、防重哨兵、暂停原因 | 同上第 6.1 节；ADR 0033 |
| 统一任务 | ADR 0009；F-TSK-01 |
| 三步发送态、五类拒单、定时继续 | ADR 0020 第 11–15 条；NFR-REL-06 |
| 黄金观测隔离 | NFR-COST-06 |

## 落位

`ai7-runtime` 声明和把门；`ai7-tasks`：`src/engine/`、`src/recovery/`、`src/maintenance/`；`ai7-agent`：`src/planner/`、`src/quick/`（改这段、提问）、`src/tools/`、`src/subagents/`。
