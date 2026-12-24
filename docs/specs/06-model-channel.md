# 06 模型通道

设计出处，按需打开对应条目。

| 要知道什么 | 看哪里 |
|---|---|
| 两条轨和通用约束 | ADR 0020；`docs/0.9/srs/interfaces-and-data.md` 第 1.1 节 |
| 设置界面 | F-SET-01 |
| 密钥和环境净化 | NFR-SEC-02、03 |
| 搜索 | F-SET-02；`docs/0.9/srs/interfaces-and-data.md` 第 1.2 节 |
| 回放和录制 | ADR 0022 |

## 落位

`ai7-model`：`src/send/`、`src/http/`、`src/cli/`、`src/vault/`、`src/probe/`。服务商档案一家一个文件，放 `assets/providers/`。
