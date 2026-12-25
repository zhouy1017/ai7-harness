# 旧版 .doc 样例

`sample.doc` 是真的 Word 97–2003 文件，由 `make.ps1` 让 Word 按自拟文字做出来，`tests/fast/word_import/old_doc.rs` 按它验收。
里面有：标题、脚注、尾注、批注、两处修订、带合并格的表格、图片、页码域、拼音指南、带圈字符、隐藏文字、软回车、制表符、自动编号（含编号生成的“第三章”）。
重新生成后字节会变，要一起更新 `sources.json`。
