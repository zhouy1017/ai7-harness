//! 三道超时：首字节、静默、总时长。两条轨共用。

use std::{future::Future, time::Duration};

use tokio::time::{Instant, timeout};

use super::UnknownReason;

/// 初值待真实调用校准。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Timeouts {
    pub first_byte: Duration,
    pub silence: Duration,
    pub total: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            first_byte: Duration::from_secs(600),
            silence: Duration::from_secs(90),
            total: Duration::from_secs(3_600),
        }
    }
}

pub(crate) struct Watch {
    timeouts: Timeouts,
    started: Instant,
    heard: bool,
}

impl Watch {
    pub(crate) fn start(timeouts: Timeouts) -> Self {
        Self {
            timeouts,
            started: Instant::now(),
            heard: false,
        }
    }

    pub(crate) fn elapsed(&self) -> Duration {
        self.started.elapsed()
    }

    /// 等对方下一次出声。等到了，后面就改按静默时限算。
    pub(crate) async fn next<T>(
        &mut self,
        waiting: impl Future<Output = T>,
    ) -> Result<T, UnknownReason> {
        let elapsed = self.elapsed();
        let left = self.timeouts.total.saturating_sub(elapsed);
        let (limit, reason) = if self.heard {
            (self.timeouts.silence, UnknownReason::SilenceTimeout)
        } else {
            (
                self.timeouts.first_byte.saturating_sub(elapsed),
                UnknownReason::FirstByteTimeout,
            )
        };
        let (limit, reason) = if left < limit {
            (left, UnknownReason::TotalTimeout)
        } else {
            (limit, reason)
        };
        let got = timeout(limit, waiting).await.map_err(|_| reason)?;
        self.heard = true;
        Ok(got)
    }
}

/// 现在的 Unix 秒。
pub(crate) fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}
