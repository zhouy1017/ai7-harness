//! 离继续时刻还有多久。

use super::Plan;

/// 这一刻的两个钟，都是秒。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Now {
    /// 系统时间，Unix 秒。编辑能改，也会自己校准。
    pub wall: i64,
    /// 不管系统时间怎么改都照常走的钟，从哪一刻数起都行。电脑睡着的时候也要走，
    /// 不然醒来以后会晚试。
    pub steady: i64,
}

/// 替一份计划数时间。只放在内存里：排上、换了时间、重启后读出来，各重开一个，别的时候接着用，
/// 取消着的也留着。
///
/// 开的那一刻看一次系统时间，算出还差多久，以后只看走得稳的那个钟。所以软件开着的时候，系统时间
/// 往前跳不会提前试，往回拨也不会一直不试。
///
/// 开的那一刻系统时间错在过去的，最多等满得知重置时间时要等的那么久。错的时间哪里也不写，改对以后再开，
/// 还是原来的继续时刻。
///
/// 软件关着的时候往前跳，看不出来：和真的过了那么久一个样。早试了一条，被拒了照样改期。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Countdown {
    /// 走得稳的那个钟数到这里，就是继续时刻。
    due: i64,
}

impl Countdown {
    pub fn start(plan: &Plan, now: Now) -> Self {
        let until = |from| plan.continue_at().saturating_sub(from);
        let wait = until(now.wall).min(until(plan.since));
        Self {
            due: now.steady.saturating_add(wait),
        }
    }

    /// 过了继续时刻多少秒。负的是还没到。`steady` 见 [`Now::steady`]。
    pub fn late(self, steady: i64) -> i64 {
        steady.saturating_sub(self.due)
    }
}
