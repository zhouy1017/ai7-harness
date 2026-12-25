//! T-302 素材的字段名和文件名。格式以 `tests/fixtures09/eval/README.md` 为准，对接只改这一个文件。
//!
//! 一个目录里是 `<底稿>-<版本>.txt`（一行一段）加 `<底稿>-<版本>.answers.json`：
//! `{"base","version","chapters","errors":[…],"traps":[…]}`。
//! 段号从 0 数；位置用 `variant_range`（改稿里的 UTF-16 区间），不用指底稿的 `range`。

/// 给模型看的段号从几数起。素材文件里从 0 数。
pub const SHOWN_FIRST: usize = 1;

pub const ANSWERS_SUFFIX: &str = ".answers.json";
pub const BASE: &str = "base";
pub const VERSION: &str = "version";
pub const CHAPTERS: &str = "chapters";
pub const ERRORS: &str = "errors";
pub const TRAPS: &str = "traps";

pub const ID: &str = "id";
pub const PARA: &str = "para";
pub const VARIANT_RANGE: &str = "variant_range";
/// `跨章` 或 `章内`。
pub const SCOPE: &str = "scope";
pub const CROSS_CHAPTER: &str = "跨章";
pub const CATEGORY: &str = "cat";
pub const OLD: &str = "old";
pub const NEW: &str = "new";
pub const EXPECT: &str = "expect";
/// 依据，可以有好几条：段号、区间、原文。
pub const EVIDENCE: &str = "evidence";
pub const QUOTE: &str = "quote";
pub const DECILE: &str = "decile";
/// `近`、`中`、`远`，只跨章有。
pub const GAP: &str = "gap";
pub const SET: &str = "set";
pub const ORIGIN: &str = "origin";
pub const CHAPTER: &str = "chapter";
/// 正确说法在错处同一章里也出现过，间隔比标的近，比较各间隔档时剔除（T-302 README 列的 9 条）。
pub const GAP_OVERSTATED: [&str; 9] = [
    "LC-020", "NH-010", "RLA-008", "RLA-033", "RLA-047", "RLA-052", "RLB-025", "RLB-053", "S1-002",
];
/// 陷阱的类别、原文、为什么是对的。
pub const TRAP_TYPE: &str = "type";
pub const TRAP_TEXT: &str = "text";
pub const TRAP_WHY: &str = "why";

/// 硬伤的类别。胜出判据里“硬伤无退步”看它。
pub const HARD_FACT: &str = "事实";

/// 改稿的旧结论和应判：`<编号>.expected.json`，`{"conclusions":[…]}`。
/// 依据段号指旧稿，从 0 数。
pub const CONCLUSIONS: &str = "conclusions";
pub const CONCLUSION_TEXT: &str = "text";
pub const OLD_PARAS: &str = "old_paras";
pub const CONCLUSION_VERDICT: &str = "verdict";
/// 应判本身有争议的，不计数，另列。
pub const DISPUTED: &str = "disputed";
/// 新稿每段来自旧稿哪几段。
pub const NEW_TO_OLD: &str = "new_to_old";

/// 模型交回的判定里，编号用的键。
pub const ID_IN_ANSWER: &str = "编号";
