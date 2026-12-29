//! 公开查额和轮换池。
//!
//! 两块互不相识：[`pool`] 决定换不换号，它的函数收不到任何额度；[`quota`] 查到的数只给人看。
//! 轮换在任务引擎里生效由引擎接，这里只给规则。

mod pool;
mod quota;

#[cfg(test)]
mod tests;

pub use pool::{
    Cooling, Member, PoolError, PoolId, Recovery, RotationPool, RotationSetting, Same, Step,
    StopReason, Until,
};
/// 查得的额度仅供设置页展示。调度、冷却和续做只接收真实拒单。
pub mod display {
    pub use super::quota::{
        Amount, AmountKind, QueryFailure, QuotaApi, QuotaReading, QuotaRequest, QuotaSnapshot,
        ResetTime, Window, WindowSpan, WindowState, query_quota,
    };
}
#[cfg(any(test, feature = "lab-raw-cli"))]
pub use display::*;
