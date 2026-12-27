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

/// 这一年以前的落款算早年：五十年代起才推行简化字、整理异体字。
pub(crate) const EARLY_BEFORE: u16 = 1950;
/// 这一年起的落款算今天的。
pub(crate) const TODAY_FROM: u16 = 1979;

/// 几篇落了款，才看得出是作者的习惯。一两篇可能是后人的一序一跋。
pub(crate) const HABIT: usize = 3;
/// 有这个习惯的，落了款的要占全书百分之几。《呐喊》占百分之九十七，只有一篇没有写。
pub(crate) const SIGNED_PERCENT: usize = 90;
/// 前后两篇的落款隔开几年，就算对不上：中间空着一整年。
pub(crate) const YEARS_APART: u16 = 2;

/// 书名、作者名、题词合起来至多几个字。再多就是正文，哪怕没有一个句号：旧诗、白文都不加标点。
pub(crate) const TITLE_PAGE_CHARS: usize = 30;
/// 没有标题样式的，不成句的一行至多几个字才像标题。章回小说的回目最长二十三个字。
pub(crate) const TITLE_CHARS: usize = 25;

/// 落款一行至多几个字，写得下初稿、改定两个日期和地点。再长就是正文。
pub(crate) const COLOPHON_CHARS: usize = 80;
/// 题目认不出的一则说明、附注至多几段话。再多，正文里的“四个字是：……”也会当成它的题目。
pub(crate) const NOTE_PARAGRAPHS: usize = 2;
/// 篇末“作者”“（全书完）”这样不成句的行至多几个字；落款后面的几行合起来也不能再多。
pub(crate) const SIGNATURE_CHARS: usize = 12;
/// 日期旁边没有写明“写于、记于”时至多几个字，像一个人名。再长的看不准，成句的是叙事的话。
pub(crate) const NAME_CHARS: usize = 3;
/// 篇末连着几行都是年份开头，就是年表，不是落款。
pub(crate) const CHRONOLOGY_ROWS: usize = 3;
/// 一篇里有几行日期带着别的话，就是生卒年表。落款署名只有一行。
pub(crate) const LIFE_ROWS: usize = 2;
/// 一行里起止隔了这么多年，像一个人的生卒，不像写一本书的时间。
pub(crate) const LIFE_YEARS: u16 = 25;
