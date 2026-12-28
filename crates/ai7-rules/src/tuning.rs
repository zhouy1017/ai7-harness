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

// 不调模型定标准（`assess`）。往宽里错不要紧，往严里错是大错，数都按这个取。

/// 一种旧写法至少几处才算一样旧痕迹。一处可能是排错的字，或者引来的一句。
pub(crate) const OLD_TIMES: usize = 2;
/// 几样旧痕迹就定原貌保留。一样可能是作者的习惯，几样凑在一起才是那个时候的写法。
pub(crate) const OLD_KINDS: usize = 2;
/// 几条“第几回”，不看别的就算章回小说。只有一条，可能是打比方，只算一样旧痕迹。
pub(crate) const RETURNS: usize = 2;
/// 句末的“矣焉哉乎也”每千字几处、至少几处算文言。样书里白话的篇章都不到千分之二，
/// 《儒林外史》末回是千分之三点八。
pub(crate) const CLASSICAL_PER_THOUSAND: usize = 3;
pub(crate) const CLASSICAL_TIMES: usize = 5;

/// 四位年份只在这两个区间内分别作为早年落款和今天的依据。
pub(crate) const EARLY_FROM: u32 = 1600;
pub(crate) const EARLY_BEFORE: u32 = 1950;
pub(crate) const TODAY_FROM: u32 = 1979;
pub(crate) const TODAY_THROUGH: u32 = 2100;

/// 书名、作者名、题词合起来至多几个字。再多就是正文，哪怕没有一个句号：旧诗、白文都不加标点。
pub(crate) const TITLE_PAGE_CHARS: usize = 30;
/// 依据里用开头几个字称呼一章。
pub(crate) const TITLE_CHARS: usize = 25;
/// 独立短落款的长度上限，能放下年月日和地点。
pub(crate) const SIGNATURE_CHARS: usize = 16;
