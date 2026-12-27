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
/// 几条“第几回”算章回小说。只有一条，可能是打比方。
pub(crate) const RETURNS: usize = 2;
/// 句末的“矣焉哉乎也”每千字几处、至少几处算文言。样书里白话的篇章都不到千分之二，
/// 《儒林外史》末回是千分之三点八。
pub(crate) const CLASSICAL_PER_THOUSAND: usize = 3;
pub(crate) const CLASSICAL_TIMES: usize = 5;

/// 今天才有的事物至少说到几样。一两个词可能有别的意思，不能靠它定全书。
pub(crate) const TODAY_KINDS: usize = 3;
/// 每多少字看一段，多半的段里都要有。
pub(crate) const TODAY_SLICE: usize = 2_000;
/// 短的也至少分成这么几段，免得开头一句导读就占了“多半”。
pub(crate) const TODAY_SLICES: usize = 3;
/// 一样也没说到的，连着至多占百分之几。同一章里前面是旧作、后面是赏析的，旧作占到一半以上就不会定严。
pub(crate) const SILENT_PERCENT: usize = 50;

/// 这一年以前的落款算早年：五十年代起才推行简化字、整理异体字。
pub(crate) const EARLY_BEFORE: u16 = 1950;
/// 这一年起的落款算今天的。中间那三十年拿不准，取轻度规范。
pub(crate) const TODAY_FROM: u16 = 1979;

/// 书名、作者名、题词合起来至多几个字。再多就是正文，哪怕没有一个句号：旧诗、白文都不加标点。
pub(crate) const TITLE_PAGE_CHARS: usize = 30;
/// 没有标题样式的稿子，不成句的一行至多几个字才像标题。章回小说的回目最长二十三个字。
pub(crate) const TITLE_CHARS: usize = 25;

/// 落款一行至多几个字。再长就是正文。
pub(crate) const COLOPHON_CHARS: usize = 40;
/// 篇末“作者”“（全书完）”这样不成句的行至多几个字；落款后面的几行合起来也不能再多。
pub(crate) const SIGNATURE_CHARS: usize = 12;
/// 日期旁边没有写明“写于、记于”时至多几个字，像一个人名。再长的是叙事的话，不是一行日期。
pub(crate) const NAME_CHARS: usize = 3;
/// 篇末连着几行都是年份开头，就是年表，不是落款。
pub(crate) const CHRONOLOGY_ROWS: usize = 3;
/// 一篇里有几行日期带着别的话，就是生卒年表。落款署名只有一行。
pub(crate) const LIFE_ROWS: usize = 2;
/// 一行里起止隔了这么多年，像一个人的生卒，不像写一本书的时间。
pub(crate) const LIFE_YEARS: u16 = 25;
