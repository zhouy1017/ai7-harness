//! 算分和提示用到的数，全在这里。都是初值【待验】。

use super::scale::Tenths;

/// 半分。刻度表和校准偏移都按半分取。
pub(super) const HALF: Tenths = 5;

/// 五档的下限，百分之几，从不宜到卓越。
pub(super) const FLOORS: [u32; 5] = [0, 30, 50, 70, 90];

/// 影响全书的要害问题答“否”：到这么多道封顶薄弱，不到的（至少一道）封顶合格。
pub(super) const CRUCIAL_FOR_WEAK: usize = 2;

/// 不在同一处的两句原话，连着这么多个字一样就算碰得上，请编辑看一眼。标点不计。
/// 不同的段里要长一些：不足八个字的可能是碰巧相同（ADR 0012）。
pub(super) const MEETS_IN_PARAGRAPH: usize = 4;
pub(super) const MEETS_ELSEWHERE: usize = 8;

/// 范围词后面这么多个字以内出现否定，算一句“全书没有”。
pub(super) const CLAIM_REACH: usize = 12;

/// 说到整本书的词。
pub(super) const CLAIM_SCOPES: [&str; 12] = [
    "全书",
    "全稿",
    "全文",
    "通篇",
    "通书",
    "整本",
    "整部",
    "书中",
    "从头到尾",
    "自始至终",
    "始终",
    "整个书稿",
];

/// 否定的说法。
pub(super) const CLAIM_DENIALS: [&str; 7] = ["没", "未", "无", "不见", "不曾", "看不到", "找不到"];

/// 带着否定字、其实不是在说“没有”的词。
pub(super) const CLAIM_EXCEPTIONS: [&str; 17] = [
    "无论", "无疑", "无不", "无比", "无愧", "无数", "无限", "无奈", "无聊", "无声", "未免", "未必",
    "未来", "埋没", "淹没", "沉没", "出没",
];
