//! 三步发送态和拒单分类。
//!
//! 生产发送必须消费运行轻门在写稳后交出的 Departed，返回 [`Returned`]。
//! 实验台和测试才有旧的三步写账适配器。
//! 中途取消、断电或强杀，盘上停在哪一步就按哪一步算，见 [`after_restart`]。
//!
//! 生产入口不能接受调用方自制的放行条，网关也不能收字符串。
//! ```compile_fail
//! fn bypass<T>(p: ai7_model::http::Prepared, d: ai7_model::send::Departure<'_,T>) {
//!     let _ = p.send(d);
//! }
//! ```
//! ```compile_fail
//! fn bypass<T>(p: ai7_model::cli::Prepared, d: ai7_model::send::Departure<'_,T>) {
//!     let _ = p.run_and_watch(d);
//! }
//! ```
//! ```compile_fail
//! fn redirect(r: &mut ai7_model::http::Request, raw: String) { r.endpoint = raw; }
//! ```

mod lines;
mod returned;
pub use returned::Returned;
mod outcome;
mod subscription;
mod timeouts;
mod usage;

#[cfg(test)]
pub(crate) mod fake_ledger;
#[cfg(test)]
mod tests;

use std::fmt;

use serde::{Deserialize, Serialize};

pub(crate) use lines::Lines;
pub(crate) use outcome::same_model;
pub use outcome::{
    Answer, LONGEST_SHORT_WAIT, Outcome, Refusal, RefusalText, Retry, Text, UnknownReason,
};
pub use subscription::{Delivery, Subscription, anyone_waiting};
pub use timeouts::Timeouts;
pub(crate) use timeouts::{Watch, unix_now};
pub use usage::Tokens;
pub(crate) use usage::chars;
#[cfg(any(test, feature = "lab-raw-cli"))]
pub use usage::{Ended, UsageEntry};

/// 防重键。同一个键同一时刻只许有一次发送。
///
/// 内容由任务引擎定，这里只比较是否相同。键里不放账号，也不放稿件原文，要放就放摘要。
#[derive(Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SendKey(pub String);

impl fmt::Debug for SendKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SendKey(已隐藏)")
    }
}

/// 一次发送尝试的身份。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Attempt {
    pub key: SendKey,
    /// 步骤号。换了线路也能凭它查到前一次。
    pub step: String,
    /// 进程代号。服务每次启动换一个。
    pub process: String,
    /// 尝试号。同一个键从 1 往上加，重启不归零。
    pub number: u32,
}

/// 盘上记着的发送态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "stage", content = "outcome", rename_all = "snake_case")]
pub enum Stage {
    Registered,
    /// 登记了，没发就取消了。
    Cancelled,
    MaybeSent,
    Received(Outcome),
}

#[cfg(any(test, feature = "lab-raw-cli"))]
mod lab {
    use super::*;
    use ai7_protocol::error::{ErrorKind, StorageFailed};
    use std::{future::Future, time::Duration};
    /// 发送记录的落盘接口，由调用方实现。
    ///
    /// 几个方法有共同的约定：
    ///
    /// - 返回 `Ok` 就表示已经写稳，断电也不丢。只进了队列或缓存不算。
    /// - 拿不准写没写成，返回 [`LedgerError::NotSaved`]。
    /// - 判断和写入在同一个事务里，两处同时抢只能有一处成功。
    pub trait Ledger: Sync {
        /// 记下“已登记”。
        ///
        /// 同一个键的上一条记录不许再发时，返回 [`LedgerError::Occupied`]，判断用 [`may_register`]。
        fn register(
            &self,
            attempt: &Attempt,
        ) -> impl Future<Output = Result<(), LedgerError>> + Send;

        /// 从“已登记”改成“已取消”，把键让出来。对不上时同 [`Ledger::maybe_sent`]。
        fn cancelled(
            &self,
            attempt: &Attempt,
        ) -> impl Future<Output = Result<(), LedgerError>> + Send;

        /// 从“已登记”改成“可能已出站”。
        ///
        /// 这个键现在记的不是这次尝试，或者不在“已登记”，返回 [`LedgerError::Occupied`]。
        fn maybe_sent(
            &self,
            attempt: &Attempt,
        ) -> impl Future<Output = Result<(), LedgerError>> + Send;

        /// 从“可能已出站”改成“已回执”，连同结果一起存。
        ///
        /// 结果里有模型写的文字，只能存进业务库，不能进日志。
        /// 明确未受理的拒单要排恢复计划时，在这个方法的同一个事务里写。
        fn receipt(
            &self,
            attempt: &Attempt,
            outcome: &Outcome,
        ) -> impl Future<Output = Result<(), LedgerError>> + Send;
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum LedgerError {
        /// 本机没写成。
        NotSaved,
        /// 同样的内容已经在发，或者发过了。
        Occupied,
    }

    impl LedgerError {
        /// 本机存储故障用全软件统一的错误码。被占用不是故障，去等那一次的结果。
        pub fn as_error(self) -> Option<ErrorKind> {
            match self {
                Self::NotSaved => Some(ErrorKind::StorageFailed(StorageFailed::NothingWritten)),
                Self::Occupied => None,
            }
        }
    }

    /// 已登记，还没发。
    ///
    /// 不想发了要调用 [`Registered::cancel`]。光是丢掉也不会发，但键要等重启后才让出来。
    #[derive(Debug)]
    pub struct Registered<'a, L> {
        ledger: &'a L,
        attempt: Attempt,
    }

    /// 放行条。能拿到它，“可能已出站”就已经写稳。一张只能发一次。
    #[derive(Debug)]
    pub struct Departure<'a, L> {
        ledger: &'a L,
        attempt: Attempt,
    }

    /// 发完了，回执还没落盘。
    pub struct Arrived<'a, L> {
        ledger: &'a L,
        attempt: Attempt,
        outcome: Outcome,
        usage: UsageEntry,
        refusal_text: Option<RefusalText>,
    }

    /// 回执已经落盘。
    #[derive(Debug)]
    pub struct Settled {
        pub outcome: Outcome,
        /// 只供记账。重试、换线、续做都不许看它。
        pub usage: UsageEntry,
        /// 服务商拒单时的原话。不落盘，见 [`RefusalText`]。
        pub refusal_text: Option<RefusalText>,
    }

    pub async fn register<L: Ledger>(
        ledger: &L,
        attempt: Attempt,
    ) -> Result<Registered<'_, L>, LedgerError> {
        ledger.register(&attempt).await?;
        Ok(Registered { ledger, attempt })
    }

    impl<'a, L: Ledger> Registered<'a, L> {
        /// 没写成时原样交还，可以再试，也可以取消。
        pub async fn depart(self) -> Result<Departure<'a, L>, (LedgerError, Self)> {
            match self.ledger.maybe_sent(&self.attempt).await {
                Ok(()) => Ok(Departure {
                    ledger: self.ledger,
                    attempt: self.attempt,
                }),
                Err(error) => Err((error, self)),
            }
        }

        /// 干净地取消：什么都没发出去。
        pub async fn cancel(self) -> Result<(), LedgerError> {
            self.ledger.cancelled(&self.attempt).await
        }
    }

    impl<'a, L> Departure<'a, L> {
        pub(crate) fn arrive(
            self,
            outcome: Outcome,
            sent_chars: u64,
            elapsed: Duration,
            tokens: Tokens,
        ) -> Arrived<'a, L> {
            let usage = UsageEntry::new(&self.attempt, &outcome, sent_chars, elapsed, tokens);
            Arrived {
                ledger: self.ledger,
                attempt: self.attempt,
                outcome,
                usage,
                refusal_text: None,
            }
        }
    }

    impl<L> Arrived<'_, L> {
        /// 只有接口直连量得到、读得到的两样。
        pub(crate) fn heard(
            mut self,
            first_byte: Option<Duration>,
            refusal_text: Option<RefusalText>,
        ) -> Self {
            self.usage.first_byte_ms = first_byte.map(usage::millis);
            self.refusal_text = refusal_text;
            self
        }
    }

    impl<'a, L: Ledger> Arrived<'a, L> {
        /// 没写成时原样交还，可以再写一次，但不能再发一次。
        pub async fn settle(self) -> Result<Settled, (LedgerError, Box<Self>)> {
            match self.ledger.receipt(&self.attempt, &self.outcome).await {
                Ok(()) => Ok(Settled {
                    outcome: self.outcome,
                    usage: self.usage,
                    refusal_text: self.refusal_text,
                }),
                Err(error) => Err((error, Box::new(self))),
            }
        }
    }

    impl<L> fmt::Debug for Arrived<'_, L> {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.debug_struct("Arrived")
                .field("attempt", &self.attempt)
                .field("outcome", &self.outcome)
                .finish_non_exhaustive()
        }
    }
}
#[cfg(any(test, feature = "lab-raw-cli"))]
pub use lab::*;

/// 重启后，一条发送记录该怎么办。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AfterRestart {
    /// 已经取消，不用管。
    Nothing,
    /// 发它的进程还活着，别插手。
    LeaveAlone,
    /// 肯定没发过，可以接管重新登记。
    TakeOver,
    /// 可能发过。服务商能查回执就先查，查不到就记成结果不明挂起，不再发。
    HangAsUnknown,
    /// 回执已经在盘上，只在本机补投给没收到的订阅。
    DeliverOnly,
}

pub fn after_restart(stage: &Stage, sender_is_gone: bool) -> AfterRestart {
    match stage {
        Stage::Cancelled => AfterRestart::Nothing,
        Stage::Received(_) => AfterRestart::DeliverOnly,
        _ if !sender_is_gone => AfterRestart::LeaveAlone,
        Stage::Registered => AfterRestart::TakeOver,
        Stage::MaybeSent => AfterRestart::HangAsUnknown,
    }
}

/// 同一个键能不能再登记一次。`last` 是盘上最近一条。
///
/// 只有四种情况放行：从没登记过；没发就取消了；登记了没发，发它的进程已经不在；服务商明确没受理。
/// 订阅全撤了也不放行：迟到的回执照样落盘，留着复用。
/// 编辑明确要求重发时，运行轻门沿用原键并用 `resends` 指明替哪一次，不靠这里放行。
pub fn may_register(last: Option<&Stage>, sender_is_gone: bool) -> bool {
    match last {
        None | Some(Stage::Cancelled) => true,
        Some(Stage::Registered) => sender_is_gone,
        Some(Stage::MaybeSent) => false,
        Some(Stage::Received(outcome)) => outcome.certainly_not_accepted(),
    }
}
