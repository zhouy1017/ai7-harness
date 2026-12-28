//! 同样的错连着出，同样的东西反复取。

use std::collections::BTreeMap;

use ai7_protocol::work::{
    keys::Digest,
    order::{GapWhy, WorkKind},
    status::{Denial, Refusal, UnknownWhy},
};
use serde::{Deserialize, Serialize};

use super::{Refused, keys::json, limits};

/// 同样的错在同一类工作上连着出了几次。
///
/// 按“哪类工作、哪种错”数，不按窗口和章数：不然换一章又从头数，会一直错下去。要存下来，重启不清零。
/// 密钥被拒这些由发送那边的断路器先停整道，这里是另一道。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Errors(BTreeMap<String, u32>);

/// 一步没有做成，是哪一种错。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Failure {
    /// 服务商没有受理，或者只写出半截。
    Refused(Refusal),
    /// 结果不明。
    Unknown(UnknownWhy),
    /// 答得不合格式。
    BadAnswer,
}

impl Failure {
    /// 过一会儿自己会好、或者另有办法接着做的，不算同样的错。
    const fn counts(self) -> bool {
        match self {
            Self::BadAnswer | Self::Refused(Refusal::ContextTooLong) => true,
            // 限流等一会儿再发；额度和余额用尽，停下等重置或者等编辑；半截的，补缺的那几处。
            Self::Refused(
                Refusal::RateLimited
                | Refusal::BalanceExhausted
                | Refusal::WindowExhausted
                | Refusal::Truncated,
            ) => false,
            // 连不上、断了，归断路器：冷却以后自己再试，几次不行才停。软件关掉不是谁的错。
            Self::Unknown(why) => !matches!(
                why,
                UnknownWhy::NotConnected | UnknownWhy::NoEnding | UnknownWhy::AppStopped
            ),
        }
    }
}

impl Errors {
    /// 又错了一次。
    pub fn failed(&mut self, work: WorkKind, failure: Failure) {
        if failure.counts() {
            let times = self.0.entry(what(work, failure)).or_default();
            *times = times.saturating_add(1);
        }
    }

    /// 做成了一次：这类工作的错从头数。
    pub fn succeeded(&mut self, work: WorkKind) {
        let its = prefix(work);
        self.0.retain(|what, _| !what.starts_with(&its));
    }

    /// 编辑点了“继续试”。
    pub fn try_again(&mut self) {
        self.0.clear();
    }

    /// 这类工作还能不能发。同样的错连着出够了，后面排着的一条也不发。
    pub fn allow(&self, work: WorkKind) -> Result<(), Refused> {
        let its = prefix(work);
        let mut its = self.0.iter().filter(|(what, _)| what.starts_with(&its));
        if its.any(|(_, times)| *times >= limits::SAME_ERRORS) {
            return Err(Refused::told(Denial::SameError, GapWhy::SameError {}));
        }
        Ok(())
    }
}

fn what(work: WorkKind, failure: Failure) -> String {
    prefix(work) + &json(&failure)
}

fn prefix(work: WorkKind) -> String {
    json(&work) + " "
}

/// 模型自己取一次材料：要了什么，得到什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Call {
    pub asked: Digest,
    pub got: Digest,
    /// 旧材料清理掉了才再取的，不算重复，也不算打转。
    pub refetch: bool,
}

impl Call {
    fn same(&self, other: &Self) -> bool {
        self.asked == other.asked && self.got == other.got
    }
}

/// 最后这一次，以前是不是一模一样地取过：是的话不把结果再给一遍，只回“和上次一样”。
pub fn same_as_before(calls: &[Call]) -> bool {
    let Some((last, before)) = calls.split_last() else {
        return false;
    };
    !last.refetch && before.iter().any(|one| one.same(last))
}

/// 一共打转了几次：同一样连着取四次算一次，两样来回取三轮算一次，数过的不再数。
pub fn spins(calls: &[Call]) -> u32 {
    let mut times = 0;
    let mut run: Vec<&Call> = Vec::new();
    for call in calls.iter().filter(|call| !call.refetch) {
        run.push(call);
        if repeats(&run, 1, limits::SAME_CALLS) || repeats(&run, 2, limits::ROUNDS_OF_TWO) {
            times += 1;
            run.clear();
        }
    }
    times
}

/// 末尾是不是每 `every` 次一轮、重复了 `rounds` 轮。
fn repeats(run: &[&Call], every: usize, rounds: usize) -> bool {
    let Some(from) = run.len().checked_sub(every * rounds) else {
        return false;
    };
    let tail = &run[from..];
    tail.iter()
        .zip(&tail[every..])
        .all(|(one, next)| one.same(next))
}
