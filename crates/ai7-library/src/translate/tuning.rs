//! 译文分批和回查用到的数，全在这里。都是初值【待验】。

/// 一段超过这么多个字就按句再切。
pub(super) const PIECE_CHARS: usize = 1_500;
/// 一批最多几段、多少字。
pub(super) const BATCH_PIECES: usize = 8;
pub(super) const BATCH_CHARS: usize = 3_000;
/// 带上前面几段的原文和译文。
pub(super) const CONTEXT_PIECES: usize = 2;
/// 一段最多发几次。
pub(super) const ATTEMPTS: u32 = 2;
/// 原文不到这么多个字的不查长度比。
pub(super) const RATIO_FROM_CHARS: usize = 80;
/// 长度比低于中位数的百分之几算短，高于百分之几算长。
pub(super) const RATIO_LOW_PERCENT: usize = 50;
pub(super) const RATIO_HIGH_PERCENT: usize = 200;
/// 译文里连着这么多个字没有汉字，算大段没翻。
pub(super) const FOREIGN_RUN_CHARS: usize = 60;
/// 原文有这么多个字母、译文一个汉字也没有，算没翻。
pub(super) const UNTRANSLATED_LETTERS: usize = 20;
/// 两段译文相同，译文至少这么长才算（“注释”之类的小标题本来就会重）。
pub(super) const REPEAT_CHARS: usize = 8;
/// 出现几次的大写词组列给模型拟译名。
pub(super) const NAME_TIMES: usize = 2;
/// 书目一条不会太长；比这长的正文里提到网址、出版社，照样查。
pub(super) const BIBLIOGRAPHY_CHARS: usize = 300;
/// 不太长、又有这些记号的算书目，留着外文不算没翻。
pub(super) const BIBLIOGRAPHY: [&str; 9] = [
    "ISBN",
    "doi:",
    "doi.org",
    "http://",
    "https://",
    "pp. ",
    "Vol. ",
    " Press",
    "Journal of",
];
