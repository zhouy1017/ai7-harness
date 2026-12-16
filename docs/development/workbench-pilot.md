# 审读工作台的 Preact + Signals 试点

[#1886](https://github.com/zhouy1017/ai7-harness/issues/1886) 的试点记录。规则归 [editor-surfaces §14.4](../ui-ux-v2/editor-surfaces.md#144-组件试点与撤回)，依赖来源归 [dependency-provenance](dependency-provenance.md#review-workbench-component-trial)。实现状态只看 [PROGRESS](../../PROGRESS.md)。

## 范围

- 只有 `src/renderer/workbench/view.ts` 使用 Preact 和 Signals。它画在 `#manuscript-workbench` 里的独立容器中，其余页面仍是原生 DOM。
- 状态、命令和文字分别在 `store.ts`、`contract.ts`、`words.ts`，都不依赖组件库。
- 正文仍归 ProseMirror。工作台只通过 `WorkbenchHost` 请求定位和保存，读不到也改不了正文节点、选区和撤销历史。
- 正文旁的主动作和三个页签始终是原生 DOM，撤回试点时它们不变。

## 约定（测量前写定）

| 项目 | 上限 |
| --- | --- |
| Preact、hooks、Signals 在压缩后安装包脚本里的增量 | 24 KB，gzip 后 9 KB |
| 整个工作台的增量，含两套视图 | 96 KB，gzip 后 32 KB |
| 打开委托面到内容可见 | 中位数 50 ms |
| 300 条判断的底账更新一次 | 中位数 16 ms |
| 组字期间的后台更新 | 输入框不换节点、不失焦，文字不变 |
| 卸载后剩余的订阅 | 0 |

任何一项超过，或出现重复上屏、光标丢失、撤销不一致，就撤回。

## 实测

2026-12-15，用本机无头 Microsoft Edge 画出真实组件、真实样式和 `WorkbenchStore`，命令用合成数据回答。没有启动 AI7、客机或托管验证。正文是一个普通可编辑区域，不是 ProseMirror。

| 项目 | Preact | 原生 |
| --- | --- | --- |
| 依赖增量 | 20.3 KB，gzip 后 7.9 KB | 无 |
| 整个工作台增量（两套视图合计） | 89.4 KB，gzip 后 29.8 KB | 同左 |
| 打开委托面 | 中位数 3.0 ms | 中位数 8.2 ms |
| 300 条判断的底账更新，30 次 | 中位数 1.6 ms，最长 51.1 ms | 中位数 3.0 ms，最长 3.8 ms |
| 输入法组字期间收到新结果 | 节点、焦点、文字都不变 | 同左 |
| 上屏之后 | 文字只出现一次，节点和焦点不变 | 文字只出现一次，重画后焦点回到原节点 |
| 卸载后剩余的订阅和节点 | 0 | 0 |

- 正文里输入 `ar` 得到两个字母，没有触发决定。焦点在卡片上时按 A 只提交一次接受。
- 工作台打开后，正文每行字数在 1008、1024、1440、1920 宽度下依次是 31.5、32.5、36、36。900 宽度改为浮层。都没有横向滚动。
- 约定内各项都没有超过。300 条更新的最长一次明显高于中位数，原因没有查明。

**还没有验证的**：真实应用里的 ProseMirror 输入法、撤销和选区，系统中文输入法（这里用浏览器的组字接口模拟），读屏软件，真实窗口的三种尺寸与三主题，以及长时间使用的内存。这些通过之前，原生视图不删除。

## 撤回

1. 把 `src/renderer/workbench/mount.ts` 的 `WORKBENCH_VIEW` 改为 `'native'`。原生视图 `native-view.ts` 读同一个 `WorkbenchStore`，调用同一组命令。
2. 组件在绘制时抛错，会自动改用原生视图，直到离开这份稿件。已输入的文字、已选条目和已记录的决定都不变。
3. 确定不再使用时，删除 `view.ts` 的组件部分和两个依赖，其他文件不动。
