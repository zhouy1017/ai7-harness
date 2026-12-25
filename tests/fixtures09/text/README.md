# 文字位置与身份规则的对照样例（T-003）

文字全部自拟。期望是定下来的规则，改了哪一条都要说明为什么。

- `positions.json`：位置样例，文字是 `unit` 重复 `repeat` 次，`ranges` 是要核对的区间。
- `positions.expected.txt`：上面每个区间的结果。Rust（`tests/fast/text/positions.rs`）和前端（`web/tests/text/position.spec.ts`）各自输出，都要和它逐字节相同。第一行是样例名和 UTF-16 长度；`ok` 后面是所取文字的码元。
- `pairing.json`：新旧两稿的配对，含去缩进、换引号和挪远改字。`links` 写成“种类 旧段>新段”，从 0 数，`moved` 是挪了位置；`marks` 是旧段里的一段文字搬到了新稿哪一段，`null` 是待重定位。
- `words.json`：分词、否定词、数字，以及一次改动碰到了哪些关键词。

改了文件要同步 `sources.json` 里的摘要，用 `bash tools/admission/check.sh` 核对。
