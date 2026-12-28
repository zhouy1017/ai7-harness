//! 自动继续的数字，照 ADR 0020 第 14、15 条。标【待验】的是初值，还没有实测依据。都是秒。

/// 重置以后再等一会儿才继续。【待验】
pub(super) const AFTER_RESET: i64 = 60;
/// 到点时账号被占着，从继续时刻起最多再等这么久。正好这么久还算没用完。【待验】
pub(super) const GRACE: i64 = 10 * 60;
/// 从继续时刻起，错过得比这久就不自己做了。正好这么久不算超。【待验】
pub(super) const TOO_LATE: i64 = 24 * 3600;
/// 连着几次到点都没有进展，就停。【待验】
pub(super) const IDLE_BEFORE_STOP: u32 = 3;
/// 重置时间离拿到回执最远多久才认。正好这么久还认。
pub(super) const LONGEST_WINDOW: i64 = 31 * 24 * 3600;
