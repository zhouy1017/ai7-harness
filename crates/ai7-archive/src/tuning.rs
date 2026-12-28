//! ADR 0012 第 3、7 条的数值。都是初值，拿到真实改稿记录后只改这里。

/// 小改：累计净改动不超过本章的百分之几。
pub(crate) const MINOR_PERCENT: usize = 5;
/// 小改：其中一次返稿带来的不超过本章的百分之几。
pub(crate) const MINOR_RETURN_PERCENT: usize = 2;
/// 小改：单段改动不超过几个字。
pub(crate) const MINOR_PARAGRAPH_CHARS: usize = 30;
/// 重写：改动超过本章的百分之几。
pub(crate) const REWRITE_PERCENT: usize = 20;
/// 重写：增删的段落超过原有段数的百分之几。
pub(crate) const REWRITE_PARAGRAPHS_PERCENT: usize = 20;
/// 大改：自上次通读以来改动超过全书的百分之几。
pub(crate) const MAJOR_PERCENT: usize = 20;
/// 大改：重写、新增、删除的章超过章数的百分之几。
pub(crate) const MAJOR_CHAPTERS_PERCENT: usize = 20;
/// 一个姓下面的全名超过这么多个，带姓称谓就太泛了，不拿它出候选。
pub(crate) const MAX_SAME_SURNAME: usize = 50;

/// 一章多少秒内还改过，就不进自动刷新。
pub(crate) const QUIET_SECONDS: i64 = 10 * 60;
