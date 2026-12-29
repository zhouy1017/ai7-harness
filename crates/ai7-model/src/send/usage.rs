//! 记账用的一条用量。拿不到的留空，界面显示“未知”，不填 0。

use std::time::Duration;

use serde::Serialize;

#[cfg(any(test, feature = "lab-raw-cli"))]
use super::{Attempt, Outcome, Refusal};

/// 每次真实尝试记一条，按 `attempt` 去重。
#[cfg(any(test, feature = "lab-raw-cli"))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UsageEntry {
    pub attempt: Attempt,
    pub ended: Ended,
    pub sent_chars: u64,
    pub elapsed_ms: u64,
    /// 从发出到第一段内容（正文或思考）到达。没等到、或者这条轨量不到，留空。
    pub first_byte_ms: Option<u64>,
    #[serde(flatten)]
    pub tokens: Tokens,
}

#[cfg(any(test, feature = "lab-raw-cli"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Ended {
    Completed,
    Refused,
    Unknown,
}

/// 从应答里读到的部分。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Tokens {
    /// 本机数的字数。思考内容单列，不算进应答。
    pub received_chars: Option<u64>,
    pub thinking_chars: Option<u64>,
    /// 以下是服务商报的。
    pub input_total: Option<u64>,
    /// 新读的，含写进缓存的。
    pub fresh: Option<u64>,
    pub cache_read: Option<u64>,
    pub output: Option<u64>,
    pub searches: Option<u64>,
    /// 这次尝试实际发了几次请求。官方客户端不肯说，留空。
    pub internal_requests: Option<u32>,
}

#[cfg(any(test, feature = "lab-raw-cli"))]
impl UsageEntry {
    pub(super) fn new(
        attempt: &Attempt,
        outcome: &Outcome,
        sent_chars: u64,
        elapsed: Duration,
        tokens: Tokens,
    ) -> Self {
        Self {
            attempt: attempt.clone(),
            ended: match outcome {
                Outcome::Completed(_) => Ended::Completed,
                Outcome::Refused(Refusal::Unknown { .. }) => Ended::Unknown,
                Outcome::Refused(_) => Ended::Refused,
            },
            sent_chars,
            elapsed_ms: millis(elapsed),
            first_byte_ms: None,
            tokens,
        }
    }
}

pub(super) fn millis(time: Duration) -> u64 {
    time.as_millis().try_into().unwrap_or(u64::MAX)
}

pub(crate) fn chars(text: &str) -> u64 {
    text.chars().count() as u64
}
