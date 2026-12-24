# 01 存储与数据

设计出处，按需打开对应条目。

| 要知道什么 | 看哪里 |
|---|---|
| 读写分道、单写队列、低优通道 | `docs/0.9/architecture.md` 第 5.1 节；ADR 0006 |
| 八块常驻状态和两库划分 | 同上第 5.2 节 |
| 数据对象和主要关系 | `docs/0.9/srs/interfaces-and-data.md` 第 3 节 |
| 备份包 | 同上第 1.6 节；F-LIB-03；NFR-DATA-05 |
| 旧库导入 | ADR 0007；F-LIB-04；NFR-DATA-03；`docs/0.9/verification.md` 第 7 节 |
| 运行时的增量表 | `docs/0.9/operators-and-recipes.md` 第 7 节 |

## 落位

`ai7-store`：`src/queue/`、`src/migrate/`、`src/backup/`、`src/restore/`。`ai7-legacy-import`：`src/core/`（第一批）、`src/reports/`（第二批）、`src/rest/`（第三批）。
