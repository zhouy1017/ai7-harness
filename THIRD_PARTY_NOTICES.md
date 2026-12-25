# 第三方说明

AI7 是专有软件。下面的部分归各自的作者，按各自的许可使用。

这里写现在的 0.9 源码实际用到的东西。随安装包交付的完整声明由 T-900 从 `tools/deps/` 的清单生成，现在还没有；做出来以前，这里不能当作发行用的声明。

## 程序库

- Rust 库：名称、版本和许可逐个列在 [`tools/deps/rust.tsv`](tools/deps/rust.tsv)，包括只在编译、测试或别的平台上用的。
- 前端库：列在 [`tools/deps/web.tsv`](tools/deps/web.tsv)，“用途”一栏写明进不进产品。
- 清单由 `python tools/deps/licenses.py` 从锁文件和已装的包生成。名单外的许可会列出来，要先定夺才能用。
- 按 MPL-2.0 许可的库原样使用，没有改过。

进产品的前端库：

| 库 | 许可和版权 |
| --- | --- |
| `@tauri-apps/api` | Apache-2.0 或 MIT；Copyright (c) 2017 - Present Tauri Apps Contributors |
| `preact` | MIT；Copyright (c) 2015-present Jason Miller |
| `prosemirror-model`、`prosemirror-state`、`prosemirror-transform`、`prosemirror-view` | MIT；Copyright (C) 2015-2017 by Marijn Haverbeke <marijn@haverbeke.berlin> and others |
| `orderedmap` | MIT；Copyright (C) 2016 by Marijn Haverbeke <marijn@haverbeke.berlin> and others |

`rusqlite` 把 SQLite 编进程序，SQLite 本身属于公有领域。`jieba-rs` 自带分词词典，随它按 MIT 许可。`pinyin`（MIT）自带汉字读音表，用来按拼音排书名。

## 随包字体

思源黑体（Noto Sans SC 2.004）和思源宋体（Noto Serif SC 2.003），各有常规和粗体，按 SIL Open Font License 1.1 使用。来自 [notofonts/noto-cjk 的正式发布](https://github.com/notofonts/noto-cjk/releases)，保留全部简体字形，只无损转成 WOFF2。版权声明在字体文件里。

许可全文在 [`assets/fonts/OFL-Sans.txt`](assets/fonts/OFL-Sans.txt) 和 [`assets/fonts/OFL-Serif.txt`](assets/fonts/OFL-Serif.txt)，随安装包放在 `licenses/`。下载地址和摘要在 [`assets/fonts/manifest.json`](assets/fonts/manifest.json)。

## Unicode 数据

`crates/ai7-text/src/grapheme/table.rs` 由 Unicode 17.0.0 的字符数据生成，`crates/ai7-text/unicode/GraphemeBreakTest.txt` 是官方的核对用例，都按文末的 Unicode License V3 使用。

## 字表

现在的 0.9 还没有随包字表。0.8.2 的四张表和它们的来源、许可说明在提交 `91f00a357f30` 的 `src/service/standard-tables/seed/` 和本文件里。T-411 重新放进来时，要逐张写明来源和许可，其中《现代汉语常用词表（第2版）》的转录来源没有写许可。

## 只给仓库工具用

`package.json` 里的 `@napi-rs/keyring`（MIT；Copyright (c) 2020 N-API for Rust）和 `fflate`（MIT；Copyright (c) 2026 Arjun Barrett）只给 `tools/` 里的脚本用，不进产品。

## MIT 许可全文

```text
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Unicode License V3 全文

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```
