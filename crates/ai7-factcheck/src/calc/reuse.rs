//! 旧结论能不能接着用。

use serde::{Deserialize, Serialize};

use super::{ClaimKey, Verdict, Volatility, tables};

/// 库里的一条结论。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stored {
    pub key: ClaimKey,
    pub verdict: Verdict,
    pub volatility: Volatility,
    /// 核查那一天，从 1970-01-01 数。
    pub checked_day: u32,
    /// 它依据的来源有没有标“废止”的。
    pub abolished: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reuse {
    /// 直接用。
    Use,
    Expired,
    Abolished,
    /// 跨书没有授权。连类似与否也不说。
    NotPermitted,
    /// 不是同一条，只提示“前面查过类似的”。
    Similar,
    Different,
}

impl Stored {
    /// `permitted`：这本书准不准看这条结论，本书的结论给 `true`。
    pub fn reuse(&self, key: &ClaimKey, today: u32, permitted: bool) -> Reuse {
        if !permitted {
            return Reuse::NotPermitted;
        }
        if !self.key.same(key) {
            return if self.key.similar(key) {
                Reuse::Similar
            } else {
                Reuse::Different
            };
        }
        if self.abolished {
            return Reuse::Abolished;
        }
        let days = match (self.verdict, self.volatility) {
            (Verdict::Undecided { .. }, _) => tables::RETRY_DAYS,
            (_, Volatility::Stable) => return Reuse::Use,
            (_, Volatility::Slow) => tables::SLOW_DAYS,
            (_, Volatility::Fast) => tables::FAST_DAYS,
        };
        if today.saturating_sub(self.checked_day) < days {
            Reuse::Use
        } else {
            Reuse::Expired
        }
    }
}
