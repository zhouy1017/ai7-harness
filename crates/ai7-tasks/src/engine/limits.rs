//! 节流、退避、断路的数字，照 `docs/0.9/research/05-orchestration-and-incremental.md` 3.3 节。
//! 都还没有实测依据。

use std::time::Duration;

const fn secs(n: u64) -> Duration {
    Duration::from_secs(n)
}

/// 整个软件同时在途最多几条。单独一道也涨不过它。
pub(super) const GLOBAL: u32 = 4;
/// 接口直连每一道从几条起步。
pub(super) const DIRECT_START: u32 = 2;
/// 官方客户端每个登录同时几条。
pub(super) const CLIENT: u32 = 1;
/// 连续成功达到当前上限的几倍次数后加一。
pub(super) const GROW_AFTER_TIMES: u32 = 2;

/// 服务商给了等待时间时，往后最多再随机多等这么久，并且不超过它的十分之一。
pub(super) const JITTER: Duration = secs(5);
/// 没给等待时间时，在这两个数之间随机取。
pub(super) const UNTOLD_WAIT: (Duration, Duration) = (secs(2), secs(16));
/// 要等得比这久，就不算短时限流。
pub(super) const LONGEST_SHORT_WAIT: Duration = secs(120);
/// 明确未受理的最多自动再发几次。
pub(super) const AUTOMATIC_RETRIES: u32 = 1;

/// 这么长时间里连续失败这么多次，打开断路器。
pub(super) const FAILURE_WINDOW: Duration = secs(300);
pub(super) const FAILURES_TO_OPEN: usize = 3;
/// 第一次打开冷却多久，之后每次翻倍。
pub(super) const COOLDOWN: Duration = secs(30);
pub(super) const LONGEST_COOLDOWN: Duration = secs(600);
/// 打开过这么多次还不成功，就该停掉在发的那一支。
pub(super) const OPENINGS_BEFORE_STOP: u32 = 3;
