//! 这一块的几个数。都是初值，待测。

/// 非字面规则每批几条。
pub(crate) const PREFERENCES_PER_BATCH: usize = 12;

/// 少数写法不超过“这么多次”和“主写法的百分之几”里较大的一个，才当作像笔误。
pub(crate) const RARE_TIMES: usize = 3;
pub(crate) const RARE_PERCENT: usize = 5;

/// 原貌保留和轻度规范的书里，一种写法占到百分之几、至少出现几次，另一种才算和它不一致。
pub(crate) const DOMINANT_PERCENT: usize = 80;
pub(crate) const DOMINANT_TIMES: usize = 3;

/// 连续多少个字相同算重复。只数汉字、字母和数字。
pub(crate) const REPEAT_CHARS: usize = 30;

/// 少数写法少到像笔误的上限。
pub(crate) fn rare_limit(main: usize) -> usize {
    RARE_TIMES.max(main * RARE_PERCENT / 100)
}
