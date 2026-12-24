# 02 稿件与 Word

设计出处，按需打开对应条目。

| 要知道什么 | 看哪里 |
|---|---|
| 文字位置 | ADR 0008；`docs/0.9/architecture.md` 第 6 节；NFR-DATA-04 |
| 编辑、撤销、提交规则 | F-MS-01；`docs/0.9/plan.md` 第二节“提交编辑” |
| 稿次与版本 | F-MS-02 |
| 标记 | F-MS-03；ADR 0026 |
| 保活和中断保护 | F-MS-04、F-MS-07；NFR-PERF-01、02 |
| Word 保真 | `docs/0.9/srs/interfaces-and-data.md` 第 1.3 节；NFR-COMPAT-03 |

## 落位

`ai7-manuscript`：`src/books/`、`src/edit/`、`src/versions/`、`src/returned/`。`ai7-docx`：`src/model/`（公共结构）、`src/import/`、`src/export/`。
