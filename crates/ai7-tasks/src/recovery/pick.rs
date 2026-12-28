//! 同一个额度池同时只放一条探路。

use ai7_model::send::{Outcome, Refusal};
use ai7_protocol::ids::TaskId;

use super::{By, Ticket};

/// 想探同一个池的一个。先各自过一遍 [`step`](super::step)，得了 [`Then::Go`](super::Then::Go) 的才算。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Claim {
    pub task: TaskId,
    pub ticket: Ticket,
    /// 在队里排第几，小的在前。
    pub queue: u32,
}

/// 给每一个的答复。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reply {
    /// 就是它，去写库、复查、发。
    Go,
    /// 同一个任务已经有一路在试，这一路不另开，也不写库。编辑点的，把在试的那一路换成
    /// [`Ticket::asked`]，不然成了也可能不接上。
    Already,
    /// 同池的这个任务在试。照样写库、复查，只是不发，等它的结局。自己已经有一路在等的，同
    /// [`Already`](Self::Already) 一样办。
    ///
    /// [`shared`] 说能共用的，拿来当自己的结局，交给 [`Event::Probed`](super::Event::Probed)。不能共用的，
    /// 或者它没有发成，等着的几个拿原来的凭条再 [`pick`] 一次：选中的占住锁，重新复查，交给
    /// [`Event::Checked`](super::Event::Checked)，得了 [`Then::Send`](super::Then::Send) 就发。不再敲门，它已经
    /// 是“触发中”，敲不开。这一个也没有发成，就接着叫下一个，直到没有等着的。
    Share { with: TaskId },
}

/// 选一个。答复和 `claims` 一一对着；选中谁和它们的先后无关。
///
/// 编辑点的先，再看队里的先后。`holding` 是已经在探这个池的任务，有它就一个也不选。
/// 查有没有人在探、选、占上，要在同一把锁里。
pub fn pick(holding: Option<TaskId>, claims: &[Claim]) -> Vec<Reply> {
    let rank = |claim: &Claim| {
        let by = claim.ticket.by;
        (by != By::Editor, claim.queue, claim.task, by)
    };
    let chosen = (0..claims.len())
        .filter(|_| holding.is_none())
        .min_by_key(|at| rank(&claims[*at]));
    let Some(with) = holding.or(chosen.map(|at| claims[at].task)) else {
        return Vec::new();
    };
    let reply = |(at, claim): (usize, &Claim)| {
        if chosen == Some(at) {
            Reply::Go
        } else if claim.task == with {
            Reply::Already
        } else {
            Reply::Share { with }
        }
    };
    claims.iter().enumerate().map(reply).collect()
}

/// 这个结局说的是整个池，还是只说那一条请求。说整个池的，等着的都能用。
pub fn shared(outcome: &Outcome) -> bool {
    match outcome {
        Outcome::Completed(_) => true,
        Outcome::Refused(refusal) => match refusal {
            Refusal::Truncated { .. }
            | Refusal::WindowExhausted { .. }
            | Refusal::BalanceExhausted => true,
            Refusal::RateLimited { .. } | Refusal::ContextTooLong | Refusal::Unknown { .. } => {
                false
            }
        },
    }
}
