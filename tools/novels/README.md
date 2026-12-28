# 从公版小说到带答案的改稿

这一组材料用于离线验收。与旧的 T-302 盲评素材分开，不能传给真实服务商，不能放进应用、演示稿、安装包或发布附件。检查器和被测程序分开运行，给被测程序的只有改稿正文。保留原五本样书及其既有授权。

## 选书及版本

按[目录](../../SampleBooks/novels/catalog.json)中的电子书号、下载地址和原始 SHA-256 固定版本。每本书的目录页都标注美国公版，所选原作均为历史出版物，未采用现代译注或改写版本。来源说明见[数字化文本的使用说明](https://www.gutenberg.org/policy/permission.html)和[中国著作权法第二十三条](https://www.ncac.gov.cn/xxfb/flfg/flfg_532/202103/t20210309_50530.html)。只采用正文，作者与作品名保留在目录中。这里是供测试使用的整理稿及有意改错的派生稿，没有校勘定本的含义。

| 底稿及来源 | 书号 | 重点 | 集合 |
|---|---|---|---|
| [鏡花緣](https://www.gutenberg.org/ebooks/23818) | pg23818 | 幻想游历和典故 | 开发 |
| [三國志演義](https://www.gutenberg.org/ebooks/23950) | pg23950 | 人名地名、书信 | 开发 |
| [徬徨](https://www.gutenberg.org/ebooks/24042) | pg24042 | 现代白话短篇 | 开发 |
| [紅樓夢](https://www.gutenberg.org/ebooks/24264) | pg24264 | 人物、诗词、长对话 | 开发 |
| [兒女英雄傳](https://www.gutenberg.org/ebooks/25327) | pg25327 | 评话和长段落 | 开发 |
| [海上花列傳](https://www.gutenberg.org/ebooks/26872) | pg26872 | 吴语与方言字 | 开发 |
| [西遊記](https://www.gutenberg.org/ebooks/23962) | pg23962 | 神魔、诗文与口语 | 留出 |
| [二十年目睹之怪現狀](https://www.gutenberg.org/ebooks/24099) | pg24099 | 第一人称、社会讽刺 | 留出 |
| [警世通言](https://www.gutenberg.org/ebooks/24141) | pg24141 | 话本、短故事 | 留出 |
| [三俠五義](https://www.gutenberg.org/ebooks/25376) | pg25376 | 公案侠义、多人对话 | 留出 |

这些是能在网上取得的公版作品。早期白话、古典和繁体偏多，不能拿来估算当代简体网文或专业非虚构稿件上的质量。分集按书固定，同书两个版本不得跨集。完整性检查只验字节和答案，开发或选参数只用开发集。定案时才看留出效果并在交回中按书记录次数。

## 如何取用与验证

- 原版在 `SampleBooks/novels/书号.txt`。UTF-8、LF、一行一段，末尾换行不另算一段。去数字化站点的头尾、转录说明和排版分隔线，以空行、缩进和回目标记分段，拼回排版折行。不转换字形，不声称完全还原纸书段界。
- `tests/fixtures09/novels/书号/v1.zip` 与 `v2.zip` 各含一份完整的 `text.txt`。同名 `.jsonl` 每行只标一个有意改动。段号 `para` 从 0 数，`range` 取原稿的 `old`，`variant_range` 取改稿的 `new`，均按段内 UTF-16 左闭右开计。空区间表示插入点。人名异写附另一段未改的 `evidence`，用于对照写法，不据此裁定人物同一性。
- 每版每段至多一处，任意一万字至多三处，两版植入窗口错开。包括错别字、人名异写、漏字、颠倒、重字、标点重复和漏引号。植入是已知编辑操作，是否另有合理写法需复核。数量按书和类别分别看，勿把两个版本视为独立书目。
- 在仓库根目录运行下面三条命令即可离线复验。分别检查授权和指纹、完整正文双向还原和重生成、用开发集验证计分逻辑。第三步把标准答案当输入只验证计分器，不代表产品能找回这些错误。

```sh
bash tools/admission/check.sh
python -B tools/novels/check.py
python -B -m unittest discover -s tools/novels
```

重取素材仅在维护时进行。将目录所列的原始下载字节按书号存到 `.runtime/T-308/data/书号.txt`，用 `python -B tools/novels/edition.py` 和已准入的底稿逐字比较。摘要不符则停止，不能用新版覆盖。仅当需要重新打包时运行 `python -B tools/novels/mutate.py`。压缩器版本可能影响压缩字节，日常比对解压后的正文。清单、底稿或改稿的准入摘要变动都需要重新复核。

## 如何计分

`python -B tools/novels/score.py` 从标准输入接收一个 UTF-8 JSON 对象，输出不含正文的统计。每次只计一版。外层给 `book`、`variant`、`sha256`（改稿包内 text.txt 的 SHA-256，含末尾换行）和 `findings` 数组。留出书还要加 `--holdout`，每次成功计分在 `.runtime/T-308/holdout.jsonl` 仅登记时间、书号和版本。

以下例子在 Git Bash 中只检查连续标点。检测步骤只读改稿，不看底稿和答案。

```sh
python -B tools/novels/example.py | python -B tools/novels/score.py
```

同一处只记一次。位置和引文首先要核实，有不同解释的命中另交复核。只有类别相同、明确要求修改、非存疑且修复效果逐字还原整段，才自动记为已找回。只提位置或给出另一种改法不自动命中。未给 `replacement` 表示未提出修复，空字符串表示建议删除。`unsure` 和 `check_source` 表示存疑或需核对底本。无效定位、重复、未确认植入、待判发现和确认误报均单列。

`indices.pending` 按从 0 开始的发现序号列出待核项。复核原发现后在同一输入加 `reviews` 字典，以该项的 `key` 为键。值可为对应植入编号、`original_issue`（底稿原有真问题）、`confirmed_false`（核明确无此误）、`optional`（可改可不改）或 `pending`。空白处没有植入也可能有真问题，不能推定误报。未裁决项不进入 `precision_on_judged_only`，无可用分母时为 null。已确认找回率只是当前下限，不能拿尚未裁决的清单做最终比较。
