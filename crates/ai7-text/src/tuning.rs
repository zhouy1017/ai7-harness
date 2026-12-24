//! 要靠实测校准的数值，全在这里。
//!
//! 都是初值：开工时没有实测依据，将来用离线样例校准后只改这一处。
//! 改动会改变配对结果，要连同 `tests/fixtures09/text/` 里的期望一起核对。

/// 改过的两段，相同的字占两段总字数的百分之几以上才算同一段（ADR 0012 第 2 条，不低于六成）。
/// 拆段、并段时，每一小段也要有这么多字出自对方。
pub(crate) const SIMILAR_PERCENT: usize = 60;

/// 另一种配法只比最好的差这么多（占这一对总字数的百分之几）以内，就算分不清。
pub(crate) const UNCLEAR_PERCENT: usize = 10;

/// 短于这么多字的相同文字可能是碰巧：单独挪了位置的短段、夹在两处改动之间的短片段，都不作依据。
pub(crate) const COINCIDENCE_CHARS: usize = 8;

/// 旧文字附近改得对不上时，在新旧两边都只出现一次、又不短于这么多字的原文，可以直接按原文找回。
pub(crate) const UNIQUE_QUOTE_CHARS: usize = 2;

/// 一段最多认成拆成（或并自）几段。
pub(crate) const MAX_PIECES: usize = 8;

/// 同一段文字在一处待配的新旧两边重复得太多（两边段数的乘积超过它），不再逐一比较，直接列为待重定位。
pub(crate) const MAX_REPEATS: usize = 40_000;

/// 两边长度的乘积不超过它，逐字比对保证改动最少；再长就换成有上限的近似算法，结果同样固定。
pub(crate) const EXACT_DIFF_WORK: usize = 4_000_000;

/// 两边长度的乘积不超过它，相同的字数得准确；再长就用比对结果估，只会少算不会多算。
pub(crate) const EXACT_COUNT_WORK: usize = 1_000_000_000;
