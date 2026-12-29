//! 一次恢复持有同一份已尝试名单。轮换只选账号，换号仍须重新登记、核验、出站。
use super::{Blocked, Next};
use crate::recovery::{self, Checked, Event, Frozen, No, Plan, Then, Ticket, Turn};
use ai7_model::{
    probe::{Cooling, Recovery, RotationPool, Step, StopReason},
    send::{Outcome, Refusal},
};
use ai7_protocol::{ids::AccountId, ops::settings::Track, work::order::Grant};
use ai7_runtime::guard::Through;
use std::time::Duration;

/// 交给到点继续的候选。只从拒单决定时间和池，不在这里起定时器。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Schedule {
    pub pool: String,
    pub at: u64,
    pub frozen: Frozen,
}

pub struct Rotation<'a> {
    recovery: Recovery<'a>,
    cooling: &'a mut Cooling,
    lines: Vec<Through>,
    current: Option<usize>,
    schedule: Option<Schedule>,
}

impl<'a> Rotation<'a> {
    pub fn start(
        pool: &'a RotationPool,
        cooling: &'a mut Cooling,
        lines: Vec<Through>,
        bound: AccountId,
        now: u64,
    ) -> Result<Self, Blocked> {
        let members = pool.members();
        if lines.len() != members.len()
            || lines.iter().zip(members).any(|(l, m)| {
                l.route.track != Track::Direct
                    || l.route.account.to_string() != m.account
                    || l.route.provider != m.same.provider
                    || l.site != m.same.site
                    || l.route.model != lines[0].route.model
                    || l.route.effort != lines[0].route.effort
                    || m.quota_pool_id.as_ref().is_none_or(|p| p.0 != l.pool)
            })
        {
            return Err(Blocked::WrongRoute);
        }
        let picked = pool
            .pick(&bound.to_string(), cooling, now)
            .ok_or(Blocked::Halted)?;
        let current = members.iter().position(|m| m.account == picked);
        Ok(Self {
            recovery: Recovery::new(pool),
            cooling,
            lines,
            current,
            schedule: None,
        })
    }
    pub fn line(&self) -> Option<&Through> {
        self.current.map(|i| &self.lines[i])
    }
    pub fn scheduled(&self) -> Option<&Schedule> {
        self.schedule.as_ref()
    }

    pub(super) fn after(&mut self, outcome: &Outcome, now: u64, grant: &Grant, next: Next) -> Next {
        let Outcome::Refused(
            refusal @ (Refusal::BalanceExhausted | Refusal::WindowExhausted { .. }),
        ) = outcome
        else {
            return next;
        };
        let Some(line) = self.line() else {
            return Next::WaitForEditor;
        };
        let account = line.route.account.to_string();
        self.current = None;
        match self.recovery.after(&account, refusal, self.cooling, now) {
            Step::SwitchTo(account) => {
                self.current = self
                    .lines
                    .iter()
                    .position(|l| l.route.account.to_string() == account);
                self.line()
                    .map_or(Next::WaitForEditor, |l| Next::SwitchTo(l.route.account))
            }
            Step::Stop(StopReason::AllExhausted {
                resets_at: Some(at),
            }) => {
                let Some(pool) = self.recovery.earliest_pool() else {
                    return Next::WaitForEditor;
                };
                let Some(line) = self.lines.iter().find(|l| l.pool == pool.0) else {
                    return Next::WaitForEditor;
                };
                self.schedule = Some(Schedule {
                    pool: line.pool.clone(),
                    at,
                    frozen: Frozen {
                        grant: grant.epoch,
                        revocation: grant.revocation,
                        round: grant.round,
                        route: line.route.clone(),
                        login: line.credential,
                        client: None,
                    },
                });
                Next::ScheduleAt(Duration::from_secs(at))
            }
            Step::Stop(_) => Next::WaitForEditor,
        }
    }
}

/// 同一路从抢到凭条到复查。编辑中途点击时保留答复通道。
pub struct Trying<F> {
    ticket: Ticket,
    reply: F,
}

impl<F: FnMut(No)> Trying<F> {
    pub fn new(ticket: Ticket, reply: F) -> Self {
        Self { ticket, reply }
    }
    pub fn asked(&mut self) {
        self.ticket = self.ticket.asked();
        (self.reply)(No::AlreadyTrying)
    }
    pub fn checked(
        &mut self,
        plan: Option<&Plan>,
        process: &str,
        found: Checked,
        late: i64,
    ) -> Turn {
        let turn = recovery::step(
            plan,
            process,
            &Event::Checked {
                ticket: self.ticket,
                found,
                late,
            },
        );
        if let Then::Refuse(no) = turn.then {
            (self.reply)(no);
        }
        turn
    }
}
