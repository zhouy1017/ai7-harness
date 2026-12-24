# 00 架构与契约

本目录只放索引和开发层面的约定，设计正文在 `docs/0.9/`，不在这里复述。两边不一致时以 `docs/0.9/` 为准。

## 设计出处

| 要知道什么 | 看哪里 |
|---|---|
| 24 个包的职责和依赖方向 | `docs/0.9/architecture.md` 第 4 节 |
| 四种消息、传输 | 同上第 3 节；ADR 0005 |
| 错误三要素和错误码分类 | ADR 0029；NFR-UX-02 |
| 仓库布局 | ADR 0028 第 1–3 条 |
| 安全边界 | `docs/0.9/architecture.md` 第 10 节 |
| 四件并行前约定 | `docs/0.9/plan.md` 第二节 |

## 本项目补定的约定

设计没有写明、由 T-000 落成代码的部分。来由见 `governance/audit-report.md` 第一节。

1. **标识。** 每种对象一个独立类型，值是随机全局标识。旧库编号只存在对照表里。不同对象的标识不能互相赋值。
2. **表和查询。** `ai7-store` 只管连接、单写队列、迁移执行器和备份。建表语句放 `crates/ai7-store/migrations/`，文件名 `NNNN_<域>.sql`，只由契约任务写。查询写在各业务包里。已合入的迁移不再修改。
3. **长操作。** 协议里有一种最小“操作”：编号、进度、取消、唯一终态。R3 的统一任务纳入它，不另造一套。
4. **协议。** 按功能域分文件：`crates/ai7-protocol/src/ops/<域>.rs`。前端类型由 `ai7-protocol` 生成到 `web/src/generated/`，不手改。
5. **装配。** `ai7-service` 只做转发和注入。新操作先由契约任务接上返回“尚未实现”的空桩，业务包写实现，集成任务接通。
6. **依赖检查。** `scripts/check_deps.sh` 从 `cargo metadata` 核对依赖方向，由 T-000 建立。

## 测试放哪里

- 包内测试：`crates/<包>/src/`、`crates/<包>/tests/`。
- 跨包测试：包 `ai7-tests`，入口 `tests/fast/main.rs` 和 `tests/extended/main.rs` 由 T-000 列好各域模块，之后只写 `tests/fast/<域>/`、`tests/extended/<域>/`。
- 夹具：`tests/fixtures09/<域>/`。只有这个目录对 `.docx`、`.sqlite`、`.db` 开了忽略例外，新增夹具要过 `tools/admission/` 的来源和摘要核对。
- 前端：`web/tests/<域>/`。真窗口：`tests/desktop/`。
- `tests/` 下其余目录属于 0.8.2，转线任务之前不改。
