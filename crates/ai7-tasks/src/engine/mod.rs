//! 任务的派发、节流和取消。
//!
//! [`Engine`] 共用一个闸门：同时发几条、被限流和出错后怎么退、哪些客户端不许给书稿。
//!
//! 1. 发之前 [`Gate::acquire`]。拿不到就按 [`Blocked`] 等或者停。
//! 2. 有了结局 [`ThrottleSlot::settle`]，照 [`Next`] 办。没发成、取消了，丢掉 [`ThrottleSlot`] 就行。
//!
//! 引擎统一取钟，闸门使用从 Unix 纪元起的时长。失败计数由引擎保存到本社库。

mod account;
mod book;
mod dispatch;
mod tree;
pub use book::{Delivery, Restart, cancel, deliver, deliver_list, restart, withdraw};
pub use dispatch::{Dispatch, Engine};
pub use tree::{
    Start, change_routes, finish_batch, finish_order, prior_gaps, reorder, require_complete,
    resume_restored,
};
mod limits;
mod rotation;
pub use rotation::{Rotation, Schedule, Trying};
#[cfg(test)]
mod tests;

use std::{
    hash::{BuildHasher, RandomState},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use ai7_model::{
    cli::OfficialClient,
    send::{Attempt, Outcome, Refusal, UnknownReason},
};

/// 实测证明过“工具全关”的官方客户端。现在一家也没有。
const PROVEN: &[OfficialClient] = &[];

/// 能不能把书稿交给这个官方客户端。不看任何设置。
pub fn may_receive_manuscript(client: OfficialClient) -> bool {
    PROVEN.contains(&client)
}

/// 走哪条轨。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Track {
    Direct,
    Client(OfficialClient),
}

/// 一道。节流、冷却和断路都按道算。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lane {
    track: Track,
    provider: String,
    site: String,
    /// 额度池号；官方客户端填登录槽。
    account: String,
    model: String,
}

/// 现在为什么不能发。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Blocked {
    SameError,
    Storage,
    WrongRoute,
    ConfirmAddress,
    /// 这家客户端没证明过工具全关，不给书稿。等不来，要换别的办法。
    ClientNotProven,
    /// 这一道停了，等编辑处理以后 [`Gate::resume`]。
    Halted,
    /// 整道冷却中，到这个时刻再来。
    Cooling {
        until: Duration,
    },
    /// 这一道在途的已经到上限。
    LaneFull,
    /// 这个客户端登录正在跑另一条。
    LoginBusy,
    /// 整个软件在途的已经到上限。
    GlobalFull,
}

/// 有了结局以后该怎么办。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Next {
    Done,
    /// 到这个时刻自动再发一次。
    RetryAt(Duration),
    /// 自动次数用完了，挂起。
    Suspend,
    /// 要等很久：排到这个时刻继续，或者挂起。
    ScheduleAt(Duration),
    /// 换同一家同一个模型的下一个额度池，没有就停。
    NextPoolOrPause,
    SwitchTo(ai7_protocol::ids::AccountId),
    /// 只能等编辑处理。
    WaitForEditor,
    /// 缩小这一段再发。
    LessInput,
    /// 只补缺的部分。
    MissingPartOnly,
    /// 结果不明，永不自动重发。
    Never,
    /// 同 `Never`，而且这一道断开多次仍不成功，发它的那一支该停了。
    StopBranch,
}

/// 整个软件共用一个。
#[derive(Debug)]
pub struct Gate {
    state: Arc<Mutex<State>>,
    proven: &'static [OfficialClient],
}

/// 占着一个在途名额，丢掉就让出来。
#[derive(Debug)]
pub struct ThrottleSlot {
    state: Arc<Mutex<State>>,
    lane: usize,
    /// 第几张。用来分清是哪一波。
    number: u64,
}

#[derive(Debug, Default)]
struct State {
    /// 只增不删，下标就是道的编号。
    lanes: Vec<(Lane, LaneState)>,
    in_flight: u32,
    issued: u64,
}

#[derive(Debug)]
struct LaneState {
    limit: u32,
    in_flight: u32,
    successes: u32,
    not_before: Duration,
    halted: bool,
    /// 这个编号以前发出的，减上限时已经算过了。
    halved_at: u64,
    /// 这个编号以前发出的，断路器不再看。
    opened_at: u64,
    failures: Vec<Duration>,
    timeouts: usize,
    probe: bool,
    last: Duration,
    /// 断路器连续打开了几次。不是 0 就是还没好，一次只试一条。
    openings: u32,
}

impl LaneState {
    fn full(&self) -> bool {
        let limit = if self.probe || self.openings > 0 {
            1
        } else {
            self.limit
        };
        self.in_flight >= limit
    }

    fn new(track: Track) -> Self {
        Self {
            limit: match track {
                Track::Direct => limits::DIRECT_START,
                Track::Client(_) => limits::CLIENT,
            },
            in_flight: 0,
            successes: 0,
            not_before: Duration::ZERO,
            halted: false,
            halved_at: 0,
            opened_at: 0,
            failures: Vec::new(),
            timeouts: 0,
            probe: false,
            last: Duration::ZERO,
            openings: 0,
        }
    }
}

fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
    // 里面只是计数，持锁时不会恐慌。
    state.lock().expect("节流的锁不该坏")
}

impl Default for Gate {
    fn default() -> Self {
        Self::new()
    }
}

impl Gate {
    pub fn new() -> Self {
        Self::trusting(PROVEN)
    }

    fn trusting(proven: &'static [OfficialClient]) -> Self {
        Self {
            state: Arc::default(),
            proven,
        }
    }

    /// 要发一条带书稿的请求。不等待，发不了就说为什么。
    pub fn acquire(&self, lane: &Lane, now: Duration) -> Result<ThrottleSlot, Blocked> {
        if let Track::Client(client) = lane.track
            && !self.proven.contains(&client)
        {
            return Err(Blocked::ClientNotProven);
        }
        let mut state = lock(&self.state);
        let index = state
            .lanes
            .iter()
            .position(|(one, _)| one == lane)
            .unwrap_or_else(|| {
                let new = (lane.clone(), LaneState::new(lane.track));
                state.lanes.push(new);
                state.lanes.len() - 1
            });
        let here = &mut state.lanes[index].1;
        here.advance(now);
        if here.halted {
            return Err(Blocked::Halted);
        }
        if now < here.not_before {
            return Err(Blocked::Cooling {
                until: here.not_before,
            });
        }
        if here.full() {
            return Err(Blocked::LaneFull);
        }
        // 一个登录可能分在几个模型的道上。
        let login_busy = matches!(lane.track, Track::Client(_))
            && state.lanes.iter().any(|(one, its)| {
                one.track == lane.track && one.account == lane.account && its.in_flight > 0
            });
        if login_busy {
            return Err(Blocked::LoginBusy);
        }
        if state.in_flight >= limits::GLOBAL {
            return Err(Blocked::GlobalFull);
        }
        state.in_flight += 1;
        state.lanes[index].1.in_flight += 1;
        state.issued += 1;
        Ok(ThrottleSlot {
            state: Arc::clone(&self.state),
            lane: index,
            number: state.issued,
        })
    }

    /// 编辑处理过了（换了密钥、充了值、点了立即重试）。解开停着和冷却中的道。
    pub fn resume(&self, lane: &Lane) {
        let mut state = lock(&self.state);
        let issued = state.issued;
        if let Some((_, here)) = state.lanes.iter_mut().find(|(one, _)| one == lane) {
            here.halted = false;
            here.not_before = Duration::ZERO;
            here.failures.clear();
            here.openings = 0;
            here.timeouts = 0;
            here.probe = true;
            here.opened_at = issued;
        }
    }
}

impl ThrottleSlot {
    /// 交回结局。`attempt` 是这次发送的身份，尝试号决定还能不能自动再发。
    pub fn settle(self, attempt: &Attempt, outcome: &Outcome, now: Duration) -> Next {
        self.settle_noted(attempt, outcome, now, None)
    }

    pub fn settle_noted(
        self,
        attempt: &Attempt,
        outcome: &Outcome,
        now: Duration,
        retry_after: Option<u64>,
    ) -> Next {
        self.finish(attempt.number, outcome, now, retry_after)
    }
    fn finish(
        self,
        number: u32,
        outcome: &Outcome,
        now: Duration,
        retry_after: Option<u64>,
    ) -> Next {
        let mut state = lock(&self.state);
        let issued = state.issued;
        let (lane, here) = &mut state.lanes[self.lane];
        here.advance(now);
        if !matches!(outcome, Outcome::Refused(Refusal::Unknown { .. })) {
            here.timeouts = 0;
            here.failures.clear();
        }
        match outcome {
            Outcome::Completed(_) => {
                here.answered(lane.track, self.number);
                Next::Done
            }
            Outcome::Refused(refusal) => match refusal {
                Refusal::Truncated { .. } => {
                    here.answered(lane.track, self.number);
                    Next::MissingPartOnly
                }
                // 不算成功，也不算服务商出了毛病。
                Refusal::ContextTooLong => {
                    here.successes = 0;
                    Next::LessInput
                }
                Refusal::RateLimited { wait_seconds } => {
                    here.successes = 0;
                    here.halve(self.number, issued);
                    let told = wait_seconds.map(Duration::from_secs);
                    let at = now.saturating_add(backoff(told));
                    here.not_before = here.not_before.max(at);
                    if told.is_some_and(|wait| wait.as_secs() > ai7_model::send::LONGEST_SHORT_WAIT)
                    {
                        here.probe = true;
                        here.opened_at = issued;
                        Next::ScheduleAt(here.not_before)
                    } else if number <= limits::AUTOMATIC_RETRIES {
                        Next::RetryAt(here.not_before)
                    } else {
                        Next::Suspend
                    }
                }
                Refusal::BalanceExhausted => {
                    here.halt();
                    Next::NextPoolOrPause
                }
                Refusal::WindowExhausted { resets_at: None } => {
                    here.halt();
                    Next::WaitForEditor
                }
                Refusal::WindowExhausted {
                    resets_at: Some(at),
                } => {
                    here.successes = 0;
                    let at = Duration::from_secs(*at);
                    if at.saturating_sub(now) > Duration::from_secs(31 * 86400) {
                        here.halt();
                        return Next::WaitForEditor;
                    }
                    here.not_before = here.not_before.max(at);
                    here.probe = true;
                    here.opened_at = issued;
                    Next::ScheduleAt(here.not_before)
                }
                Refusal::Unknown { reason } => {
                    here.successes = 0;
                    if matches!(reason, UnknownReason::OtherRefusal { status: Some(429) }) {
                        let wait = backoff(
                            retry_after
                                .filter(|&s| s <= 31 * 86400)
                                .map(Duration::from_secs),
                        );
                        here.not_before = here.not_before.max(now.saturating_add(wait));
                    }
                    here.unclear(*reason, self.number, issued, now)
                }
            },
        }
    }
}

impl Drop for ThrottleSlot {
    fn drop(&mut self) {
        let mut state = lock(&self.state);
        state.in_flight -= 1;
        state.lanes[self.lane].1.in_flight -= 1;
    }
}

impl LaneState {
    fn advance(&mut self, now: Duration) {
        if now < self.last {
            let by = self.last - now;
            self.not_before = self.not_before.saturating_sub(by);
            for time in &mut self.failures {
                *time = time.saturating_sub(by);
            }
        }
        self.last = now;
    }

    /// 服务商正常处理了。上一波晚到的不算数。
    fn answered(&mut self, track: Track, number: u64) {
        if number > self.opened_at {
            self.failures.clear();
            self.timeouts = 0;
            if self.probe || self.openings > 0 {
                self.limit = Self::new(track).limit;
                self.successes = 0;
                self.probe = false;
                self.openings = 0;
                return;
            }
        }
        if number > self.halved_at && number > self.opened_at {
            self.successes += 1;
            if self.successes >= self.limit * limits::GROW_AFTER_TIMES {
                self.successes = 0;
                if track == Track::Direct {
                    self.limit = (self.limit + 1).min(limits::GLOBAL);
                }
            }
        }
    }

    /// 同一波只减一次。
    fn halve(&mut self, number: u64, issued: u64) {
        if number > self.halved_at {
            self.limit = (self.limit / 2).max(1);
            self.halved_at = issued;
        }
    }

    fn halt(&mut self) {
        self.successes = 0;
        self.halted = true;
    }

    /// 结果不明的几种。都不重发，只决定这一道接下来怎么样。
    fn unclear(&mut self, reason: UnknownReason, number: u64, issued: u64, now: Duration) -> Next {
        use UnknownReason as Why;
        let status = match reason {
            Why::OtherRefusal { status } => status,
            _ => None,
        };
        let timeout = matches!(
            reason,
            Why::FirstByteTimeout | Why::SilenceTimeout | Why::TotalTimeout
        );
        self.timeouts = if timeout {
            self.timeouts.saturating_add(1)
        } else {
            0
        };
        if matches!(status, Some(401..=404)) || reason == Why::ClientSaysLimit {
            self.halt();
            return Next::WaitForEditor;
        }
        if matches!(status, Some(429 | 503 | 529)) {
            self.halve(number, issued);
        }
        let server_failed = matches!(status, Some(500 | 502 | 503 | 504 | 529))
            || matches!(
                reason,
                Why::NotConnected
                    | Why::NoEnding
                    | Why::FirstByteTimeout
                    | Why::SilenceTimeout
                    | Why::TotalTimeout
            );
        if !server_failed {
            self.failures.clear();
        }
        if !server_failed || number <= self.opened_at {
            return Next::Never;
        }
        self.failures
            .retain(|at| now.saturating_sub(*at) <= limits::FAILURE_WINDOW);
        self.failures.push(now);
        if self.openings == 0 && self.failures.len().max(self.timeouts) < limits::FAILURES_TO_OPEN {
            return Next::Never;
        }
        // 打开。半开时试的那一条失败，也是再打开一次。
        let doubled = 1 << self.openings.min(10);
        let cooldown = (limits::COOLDOWN * doubled).min(limits::LONGEST_COOLDOWN);
        self.not_before = self.not_before.max(now.saturating_add(cooldown));
        self.openings = self.openings.saturating_add(1);
        self.opened_at = issued;
        self.failures.clear();
        if self.openings > limits::OPENINGS_BEFORE_STOP {
            Next::StopBranch
        } else {
            Next::Never
        }
    }
}

/// 限流以后等多久。给了时间就绝不早于它。
fn backoff(told: Option<Duration>) -> Duration {
    match told {
        Some(wait) => wait.saturating_add(random_up_to(limits::JITTER.min(wait / 10))),
        None => {
            let (least, most) = limits::UNTOLD_WAIT;
            least + random_up_to(most - least)
        }
    }
}

/// 只为错开重试，用标准库带随机种子的散列就够了。
fn random_up_to(most: Duration) -> Duration {
    let dice = RandomState::new().hash_one(0_u8);
    let span = u64::try_from(most.as_millis()).unwrap_or(u64::MAX);
    Duration::from_millis(dice % span.saturating_add(1))
}
