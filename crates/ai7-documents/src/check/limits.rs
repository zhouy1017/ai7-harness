//! 核对里的全部数值，都是初值【待验】。

/// 改动幅度：字数变化超过百分之几就提示【待验】。
pub const SIZE_CHANGED_PERCENT: usize = 30;
/// 只要求改错，却动了百分之几以上的字就提示【待验】。
pub const FIX_CHANGED_PERCENT: usize = 50;
/// 接缝两边重复的文字，最长查到几个字【待验】。
pub const SEAM_REPEAT: usize = 20;
/// 成稿和对内的材料连着相同几个字以上就拦【待验】。
pub const INTERNAL_RUN: usize = 12;
/// 对内的材料里，连着几个字和稿件相同就算稿件原文，不算评语【待验】。
pub const MANUSCRIPT_RUN: usize = 6;
/// 和范例连着相同几个字以上就标出【待验】。
pub const EXAMPLE_RUN: usize = 20;
/// 引号里不超过几个字、前后又没有“说、写道”的，当作着重或反话【待验】。
pub const EMPHASIS_CHARS: usize = 4;
/// 引号里有几个字以上，就算没有“说、写道”也当作引文【待验】。
pub const QUOTE_CHARS: usize = 12;
/// 引号后面几个字以内说到“某某说”，前面的话是引文【待验】。
pub const SAID_WITHIN: usize = 8;
/// “咽下最后一口气”这类拆开说的词，中间最多夹几个字【待验】。
pub const SPLIT_WORD_GAP: usize = 9;
/// “沈青的钱包失踪了”：名字和结果词之间，一样东西的叫法最多几个字【待验】。
pub const THING_CHARS: usize = 4;
/// “和另外六个人”：“和”到后面那个人，中间最多几个字【待验】。
pub const JOINED_WITHIN: usize = 6;
/// “去世多年的母亲”：结果词到后面那个人，中间最多几个字【待验】。
pub const MODIFIER_CHARS: usize = 6;
/// “守夜人”“歌者”：以“人、者”收尾、几个字的词算是在说人【待验】。
pub const PERSON_WORD: std::ops::RangeInclusive<usize> = 2..=3;
/// “这个善良的女人”“被村里最老实的木匠”：身份前面的修饰最多几个字【待验】。
pub const NOUN_PHRASE: usize = 12;
/// “老警察”“蒙面歹徒”：不带“的”的修饰最多几个字【待验】。
pub const ADJECTIVE_CHARS: usize = 3;
