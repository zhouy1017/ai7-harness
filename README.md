# AI7

AI7 是给出版编辑用的本地桌面软件：审稿、写审稿报告和配套文章，稿件和处理记录都留在编辑自己的电脑上。模型给出的是建议，改不改由编辑决定。

这里是正在开发的 0.9，还不能拿来审稿，也没有可以下载的安装包。目标是 Windows 和 macOS 都能用。

- 做到哪里了：[PROGRESS.md](PROGRESS.md)
- 设计：[docs/0.9/](docs/0.9/README.md)
- 参与开发先读[开发规则](AGENTS.md)和[共享交接](governance/MEMORY.md)

## 怎么跑起来

要先装好 Rust（版本见 `rust-toolchain.toml`）、Node 24.18.1、pnpm 11.24.0 和 Python 3。Windows 上在 Git Bash 里运行。

```bash
cargo fetch --locked
pnpm --dir web install --frozen-lockfile
pnpm --dir web exec playwright install chromium
bash desktop/prepare.sh                                    # 前端页面和后台服务
cargo build --locked -p ai7-desktop --bins --examples      # 桌面壳
```

跑测试前先设环境变量 `AI7_TASK_ID`，没设时测试会拒绝启动。其余命令见 [AGENTS.md](AGENTS.md)。

## 目录

| 目录 | 内容 |
| --- | --- |
| `crates/` | Rust 服务，按功能分包 |
| `desktop/` | Tauri 桌面壳和打包 |
| `web/` | 界面，自带依赖和锁文件 |
| `assets/` | 随软件打包的字体 |
| `tests/` | 跨包测试和夹具 |
| `tools/` | 夹具准入、依赖清单、桌面驱动、性能测量，和几个单独的脚本 |
| `docs/0.9/`、`docs/specs/` | 0.9 的设计和它的索引；`docs/` 下其余内容属于 0.8.2 |
| `tasks/`、`governance/`、`scripts/` | 任务图、任务卡、规则和检查脚本 |
| `SampleBooks/` | 原五本公开样书，另有十本[仅供离线测试的公版小说](tools/novels/README.md)。对应的二十份带答案改稿在 `tests/fixtures09/novels/` |

根目录的 `package.json` 有两个用处：Corepack 从仓库根目录运行 pnpm 时按它的 `packageManager` 选版本，所以要和 `web/package.json` 写同一个；`tools/` 里两个 Node 脚本的依赖也从这里装。

## 0.8.2

0.8.2 的程序和它的测试、工具已经从 0.9 撤下，最后一次完整存在于提交 `91f00a357f306fe3745a26b484f4c4a6343b90d0`。要看旧代码：

```bash
git show 91f00a357:src/service/store.ts
git archive 91f00a357 | tar -x -C <空目录>
```

五代旧库样本封存在 `tests/fixtures09/legacy/`，给旧库导入做测试，不靠仓库里现在的代码。

## 许可

AI7 是专有软件，见 [LICENSE](LICENSE)。用到的第三方部分见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
