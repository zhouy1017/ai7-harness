//! 一条请求的结局，对这份计划说明了什么。

use ai7_model::{
    probe::StopReason,
    send::{Outcome, Refusal, UnknownReason},
};
use ai7_protocol::work::{order::GapWhy, status};

use super::limits;

/// 一条请求最后的结局。引擎还会自己再发的（限流等一会儿、换下一个账号、缩小了再发）不算最后。
#[derive(Debug, Clone, Copy)]
pub struct Ending<'a> {
    pub outcome: &'a Outcome,
    /// 重置时间是哪个额度池的，或者官方客户端的哪个登录的。
    ///
    /// 一般就是这一条用的那个。`exhausted` 说几个账号全用尽了的，填最早空出来的那个，不填最后被拒的那个：
    /// 拿它给的时间去问 [`RotationPool::pick`](ai7_model::probe::RotationPool::pick)，挑中的账号就是。
    /// 填错了，等同一个账号的两个任务拿的是两把锁，到点各发一条。
    pub pool: &'a str,
    /// 有轮换池的，填 [`Recovery::after`](ai7_model::probe::Recovery::after) 说的为什么不再换：
    /// 几个账号全用尽时，最早的重置时间在它里面。没有轮换池的空着。
    pub exhausted: Option<StopReason>,
    /// 回执到的那一刻，Unix 秒。重启后补做的，也填当时那一刻，不填现在。
    pub received_at: i64,
}

pub(super) enum Verdict {
    /// 服务商受理了，额度是通的。写到上限停在半截的也算，补缺归引擎。
    Open,
    /// 时段额度用尽，到这一刻重置。
    Shut(i64),
    /// 时段额度用尽，不知道什么时候重置。
    Untold,
    /// 别的缘故不受理，再试也一样。
    Refused(GapWhy),
    /// 结果不明，只说明这一条。
    Unclear(GapWhy),
}

pub(super) const WINDOW: GapWhy = refused(status::Refusal::WindowExhausted);

const fn refused(refusal: status::Refusal) -> GapWhy {
    GapWhy::Refused { refusal }
}

impl Ending<'_> {
    pub(super) fn verdict(&self) -> Verdict {
        let refusal = match self.outcome {
            Outcome::Completed(_) => return Verdict::Open,
            Outcome::Refused(refusal) => refusal,
        };
        match refusal {
            Refusal::Truncated { .. } => Verdict::Open,
            Refusal::WindowExhausted { resets_at } => self
                .usable(self.earliest().unwrap_or(*resets_at))
                .map_or(Verdict::Untold, Verdict::Shut),
            // 这个账号没钱了，同池别的账号只是时段用尽，仍有时间可等。
            Refusal::BalanceExhausted => self.usable(self.earliest().flatten()).map_or(
                Verdict::Refused(refused(status::Refusal::BalanceExhausted)),
                Verdict::Shut,
            ),
            Refusal::RateLimited { .. } => Verdict::Refused(refused(status::Refusal::RateLimited)),
            Refusal::ContextTooLong => Verdict::Refused(refused(status::Refusal::ContextTooLong)),
            Refusal::Unknown { reason } => unclear(*reason),
        }
    }

    /// 全池用尽时最早的重置时间。没有全用尽、没有轮换池的，是空的。
    fn earliest(&self) -> Option<Option<u64>> {
        match self.exhausted {
            Some(StopReason::AllExhausted { resets_at }) => Some(resets_at),
            Some(StopReason::NotExhausted | StopReason::NotAMember) | None => None,
        }
    }

    /// 时间说的是全部账号，不只是被拒的那一个。
    pub(super) fn for_every_account(&self) -> bool {
        self.earliest().is_some()
    }

    /// 已经过去的、超过 31 天的，当作没有给。
    fn usable(&self, resets_at: Option<u64>) -> Option<i64> {
        let at = i64::try_from(resets_at?).ok()?;
        let wait = at.checked_sub(self.received_at)?;
        (1..=limits::LONGEST_WINDOW).contains(&wait).then_some(at)
    }
}

/// 结果不明的。要编辑先去处理的几种，和闸门停住一整道的是同一批，再试也一样。
fn unclear(reason: UnknownReason) -> Verdict {
    use UnknownReason as Why;
    match reason {
        Why::OtherRefusal {
            status: Some(401 | 403),
        } => Verdict::Refused(GapWhy::KeyRejected {}),
        Why::OtherRefusal { status: Some(404) } => Verdict::Refused(GapWhy::ModelMissing {}),
        Why::OtherRefusal { status: Some(402) } => {
            Verdict::Refused(GapWhy::ProviderError { status: Some(402) })
        }
        // 说额度用完了，又没有能用的时间。
        Why::ClientSaysLimit => Verdict::Untold,
        Why::OtherRefusal { status } => Verdict::Unclear(GapWhy::ProviderError { status }),
        Why::FailedMidway => Verdict::Unclear(GapWhy::ProviderError { status: None }),
        Why::StoppedOtherwise => Verdict::Unclear(GapWhy::WouldNotAnswer {}),
        Why::NotConnected
        | Why::ClientNotStarted
        | Why::NoEnding
        | Why::FirstByteTimeout
        | Why::SilenceTimeout
        | Why::TotalTimeout
        | Why::AbnormalExit
        | Why::Malformed
        | Why::WrongModel
        | Why::ClientRetried
        | Why::ToolUsed
        | Why::Compacted
        | Why::ClientSaysTooLong => Verdict::Unclear(GapWhy::ResultUnknown {}),
    }
}
