//! 07 号研究报告 3.2 节的数值，全是初值【待验】，只在这里改。
//! 改分数不用重跑模型：库里存的是四项分类，分数现算。

/// 说错了后果有多重：高、中、低。【待验】
pub const CONSEQUENCE_POINTS: [u8; 3] = [40, 20, 5];
/// 能不能查证：能、部分、不能。【待验】
pub const CHECKABILITY_POINTS: [u8; 3] = [35, 15, 0];
/// 数字、引语、法规政策。【待验】
pub const EXACT_KIND_POINTS: u8 = 25;
/// 日期、人名职务。【待验】
pub const NAMED_KIND_POINTS: u8 = 20;
/// 其他类型。【待验】
pub const OTHER_KIND_POINTS: u8 = 10;
/// 尽人皆知的常识最多这么多分。【待验】
pub const COMMON_KNOWLEDGE_CAP: u8 = 40;

/// 高必要的分数线。【待验】
pub const HIGH_LINE: u8 = 80;
/// 中高必要的分数线。【待验】
pub const MEDIUM_LINE: u8 = 60;

/// 慢变的结论管几天。不变的不过期。【待验】
pub const SLOW_DAYS: u32 = 365;
/// 快变的结论管几天。【待验】
pub const FAST_DAYS: u32 = 30;
/// 未决的结论过几天可以重试。【待验】
pub const RETRY_DAYS: u32 = 30;

/// 一条断言最多搜几轮。【待验】
pub const MAX_ROUNDS: u32 = 2;
/// 一条断言交给判断的摘录段数。【待验】
pub const PASSAGES_PER_CLAIM: usize = 5;
/// 摘录段数的上限。【待验】
pub const PASSAGES_CAP: usize = 8;
/// 一次判断请求带几条断言。【待验】
pub const CLAIMS_PER_JUDGEMENT: usize = 5;

/// 判断摘的原文至少要有几个文字或数字；只摘一个“年”，哪一页都对得上。【待验】
pub const EXCERPT_CHARS: usize = 4;

/// 两份正文里连着相同不短于这么多字的才算“大段”。【待验】
pub const REPRINT_RUN: usize = 12;
/// 大段相同的字占较短那份百分之几以上算同一稿。【待验】
pub const REPRINT_PERCENT: usize = 60;
/// 大段相同的字合计这么多，不论占几成都算同一稿：网页外框会把比例冲低。【待验】
pub const REPRINT_CHARS: usize = 90;
