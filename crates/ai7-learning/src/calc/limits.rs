//! 学习里的全部数值，都是初值【待验】。

use ai7_protocol::ops::findings::FindingCategory;

/// 规则建议：不采纳倾向超过一半的把握至少这么大（分子、分母）【待验】。
pub const RULE_SURE: (u128, u128) = (9, 10);
/// 规则建议：不采纳至少这么多次【待验】。
pub const RULE_FLOOR: u32 = 3;
/// 习惯的把握【待验】。
pub const HABIT_SURE: (u128, u128) = (19, 20);
/// 习惯：不采纳至少这么多次【待验】。
pub const HABIT_FLOOR: u32 = 5;
/// 只看最近这么多次同类机会【待验】。
pub const WINDOW: usize = 30;
/// 依据至少来自这么多章【待验】。
pub const MIN_CHAPTERS: usize = 2;
/// 升书系：至少这么多本书【待验】。
pub const SERIES_BOOKS: usize = 2;
/// 升书系：这些书各有至少这么多条依据【待验】。
pub const SERIES_EVIDENCE: u32 = 2;
/// 升本社：至少这么多本不相干的书【待验】。同一书系的几本只算一本。
pub const HOUSE_BOOKS: usize = 3;
/// 习惯自动停用：受它影响的建议至少这么多次又被改掉，而且过半【待验】。
pub const RETIRE_FLOOR: u32 = 3;
/// 一段文字最长多少个字【待验】。写法、理由都只是短片段，稿件正文不收。
pub const MAX_TEXT_CHARS: usize = 200;

/// 只是怎么写的那几类。别的（错别字、称谓、情节、时间、人物、事实、说不清的）都按硬伤和事实类办：
/// 不能提“以后别查”，也不学成习惯【待验】。
pub const SOFT: [FindingCategory; 3] = [
    FindingCategory::Wording,
    FindingCategory::Punctuation,
    FindingCategory::Format,
];
