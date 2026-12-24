# 07 前端

设计出处，按需打开对应条目。

| 要知道什么 | 看哪里 |
|---|---|
| 界面组织和保活 | ADR 0004、0026 |
| 样稿怎样参照 | `docs/0.9/ui-template.md` |
| 39 条操作规则、接近度 | `docs/0.9/verification.md` 第 2、3 节 |
| 性能和窄窗 | NFR-PERF-01 至 05；NFR-UX-04 |

## 落位

`web/src/shell/`、`web/src/transport/`、`web/src/theme/`、`web/src/generated/` 是共享层，只由串行任务改。页面在 `web/src/pages/<页>/`，跨页组件在 `web/src/features/<功能>/`，文案跟着页面放。页面登记在 `web/src/shell/routes.ts`，由契约任务预先列好。
