//! 埋错清单和旧结论文件的字段名。和 T-302 的素材对接时只改这一个文件。
//!
//! 清单是 JSONL，一行一条。`段号` 从 [`FIRST_PARAGRAPH`] 数起，按稿件取出的段落顺序。
//! `起`、`止` 是段内的 UTF-16 区间（左闭右开），指的是**变体稿里改过以后**的文字。
//! 稿件文件名是 `<底稿>-<版本>.txt`（一行一段）或 `.docx`。

/// 段号从几开始。
pub const FIRST_PARAGRAPH: usize = 1;

pub const ID: &str = "id";
pub const BOOK: &str = "book";
pub const VARIANT: &str = "variant";
pub const PARAGRAPH: &str = "paragraph";
pub const START: &str = "start";
pub const END: &str = "end";
pub const ORIGINAL: &str = "original";
pub const CHANGED: &str = "changed";
pub const CATEGORY: &str = "category";
pub const EXPECTED: &str = "expected";
/// 跨章才有。是一个对象：段号、起、止。
pub const OTHER_END: &str = "other_end";
/// 全书第几个十分之一，1 到 10。
pub const TENTH: &str = "tenth";
/// 两端间隔：`near`、`mid`、`far`（或“近、中、远”）。跨章才有。
pub const GAP: &str = "gap";
/// `dev`（开发）或 `holdout`（留出）。
pub const SET: &str = "set";
/// `public`（公开样书）或 `synthetic`（自拟）。
pub const SOURCE: &str = "source";
/// `planted`（埋错）或 `trap`（陷阱）。
pub const KIND: &str = "kind";

/// 硬伤的类别记号。胜出判据里“硬伤无退步”看它。
pub const HARD_FACT: &str = "H";

/// 旧结论文件（JSONL）：编号、内容、依据段号（数组）。
pub const CONCLUSION_TEXT: &str = "text";
pub const CONCLUSION_PARAGRAPHS: &str = "paragraphs";

/// 模型交回的判定里，编号用的键。
pub const ID_IN_ANSWER: &str = "编号";
