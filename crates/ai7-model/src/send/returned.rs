//! 产品外发：只交出可以落库的回执，用量另走低优先写队列。
use super::{Outcome, Refusal, Tokens, UnknownReason, usage};
use ai7_protocol::{
    ops::tasks::ProviderNote,
    work::status::{SendOutcome, UnknownWhy},
};
use ai7_runtime::guard::{Departed, Receipt};
use ai7_store::{not_written, queue::Store};
use rusqlite::params;
use std::time::Duration;

#[must_use = "先在书库写稳回执，未写成只能重试写盘"]
pub struct Returned {
    sent: Departed,
    outcome: Outcome,
    chars: u64,
    elapsed: Duration,
    first: Option<Duration>,
    tokens: Tokens,
    note: Option<ProviderNote>,
}

impl Returned {
    pub(crate) fn new(
        sent: Departed,
        outcome: Outcome,
        chars: u64,
        elapsed: Duration,
        tokens: Tokens,
    ) -> Self {
        Self {
            sent,
            outcome,
            chars,
            elapsed,
            first: None,
            tokens,
            note: None,
        }
    }

    pub(crate) fn heard(mut self, first: Option<Duration>, note: Option<ProviderNote>) -> Self {
        self.first = first;
        self.note = note;
        self
    }

    pub fn sent(&self) -> &Departed {
        &self.sent
    }
    pub fn outcome(&self) -> &Outcome {
        &self.outcome
    }

    pub fn receipt(&self) -> Receipt {
        let (outcome, why) = class(&self.outcome);
        Receipt {
            outcome,
            why,
            note: self.note.clone(),
            text: serde_json::to_string(&self.outcome).expect("固定的应答格式"),
        }
    }

    /// 无返回值。拥堵时可以丢，不得影响任务状态。
    pub fn record(&self, store: &Store) {
        let route = self.sent.through().route.clone();
        let id = self.sent.attempt().to_string();
        let task = self
            .sent
            .step()
            .split('/')
            .next()
            .unwrap_or_default()
            .to_owned();
        let work = serde_json::to_value(self.sent.work()).expect("工作类别");
        let outcome = serde_json::to_value(class(&self.outcome).0).expect("结局");
        let chars = i64::try_from(self.chars).ok();
        let count = |v: Option<u64>| v.and_then(|n| i64::try_from(n).ok());
        let tokens = self.tokens.clone();
        let elapsed = usage::millis(self.elapsed);
        let first = self.first.map(usage::millis);
        store.low("usage_journal",None,move|w|{
            w.execute("INSERT INTO usage_journal (id,kind,task,work,provider,model,outcome,sent_characters,
                received_characters,thinking_characters,fresh,cached,output,searches,elapsed_ms,first_byte_ms,internal_requests)
                VALUES(?1,'sent',?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16) ON CONFLICT DO NOTHING",
                params![id,task,work.as_str(),route.provider,route.model,outcome.as_str(),chars,
                    count(tokens.received_chars),count(tokens.thinking_chars),count(tokens.fresh),count(tokens.cache_read),count(tokens.output),count(tokens.searches),
                    count(Some(elapsed)),count(first),tokens.internal_requests]).map(drop).map_err(not_written)
        });
    }
}

fn class(outcome: &Outcome) -> (SendOutcome, Option<UnknownWhy>) {
    use SendOutcome as S;
    use UnknownReason as U;
    use UnknownWhy as W;
    let Outcome::Refused(r) = outcome else {
        return (S::Completed, None);
    };
    let kind = match r {
        Refusal::RateLimited { .. } => S::RateLimited,
        Refusal::WindowExhausted { .. } => S::WindowExhausted,
        Refusal::BalanceExhausted => S::BalanceExhausted,
        Refusal::Truncated { .. } => S::Truncated,
        Refusal::ContextTooLong => S::ContextTooLong,
        Refusal::Unknown { reason } => {
            return (
                S::Unknown,
                Some(match reason {
                    U::NotConnected => W::NotConnected,
                    U::ClientNotStarted => W::ClientNotStarted,
                    U::NoEnding
                    | U::FirstByteTimeout
                    | U::SilenceTimeout
                    | U::TotalTimeout
                    | U::AbnormalExit => W::NoEnding,
                    U::Malformed => W::Unreadable,
                    U::WrongModel => W::WrongModel,
                    U::OtherRefusal {
                        status: Some(401 | 403),
                    } => W::KeyRejected,
                    U::OtherRefusal { status: Some(404) } => W::ModelMissing,
                    U::OtherRefusal { .. } | U::FailedMidway => W::ProviderError,
                    U::StoppedOtherwise => W::WouldNotAnswer,
                    U::ClientRetried => W::ClientRetried,
                    U::ToolUsed => W::ToolUsed,
                    U::Compacted => W::NotReadWhole,
                    U::ClientSaysLimit => W::ClientOutOfQuota,
                    U::ClientSaysTooLong => W::ClientTooLong,
                }),
            );
        }
    };
    (kind, None)
}
