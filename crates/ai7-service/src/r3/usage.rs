//! 用了多少、还剩多少：只给人看。
//!
//! 派发、重试、冷却、到点继续、选版和放行一样也不看（ADR 0033）。这两样只有拿着这里的句柄才读得到，
//! 句柄只有这个包造得出；做决定的几个包都在这个包下面，引不到它。反例在 `ai7_runtime::ops`，
//! 下面是正例，免得改了名字以后反例还照样编不过：
//!
//! ```
//! use ai7_service::{QuotaSnapshot, UsageJournal};
//! ```

use ai7_protocol::ops::tasks::{ReadUsage, UsageSummary};

use super::stub;
use crate::reads::{Found, InBook};

/// 每次真实尝试用了多少，在书库的 `usage_journal` 里。
pub struct UsageJournal(());

impl UsageJournal {
    /// 这本书的，或者其中一个任务的。
    pub(crate) fn summary(_: &InBook, _: &ReadUsage) -> Found<UsageSummary> {
        stub()
    }
}

/// 服务商那边还剩多少，在本社库的 `quota_snapshots` 里。第三阶段没有哪一页看它。
pub struct QuotaSnapshot(());
