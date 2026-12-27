//! 盯住会出事的地方：提前试、一直不试、多发一条、把说不清的再发一次、编辑取消了又自己开起来。

use std::{collections::BTreeSet, fs, path::Path};

use ai7_model::{
    probe::StopReason,
    send::{Answer, Outcome, Refusal, Stage, Text, UnknownReason, after_restart},
};
use ai7_protocol::{
    ids::{AccountId, RoundId, TaskId},
    ops::settings::{Route, Track},
    work::{
        order::GapWhy,
        status::{PlanState, PlanStopped, Refusal as Kind},
    },
};

use super::*;

const ME: &str = "p2";
/// 拿到回执的那一刻。
const HEARD: i64 = 1_787_180_000;
const RESET: i64 = HEARD + 3 * HOUR;
const MINUTE: i64 = 60;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

fn plan(standing: Standing) -> Plan {
    Plan {
        standing,
        pool: "pool-1".into(),
        resets_at: RESET,
        since: HEARD,
        rescheduled: 0,
        idle: 0,
    }
}

fn scheduled() -> Plan {
    plan(Standing::Scheduled)
}

fn mine() -> Plan {
    plan(Standing::Triggering { process: ME.into() })
}

fn stopped(why: PlanStopped) -> Plan {
    plan(Standing::Stopped(why))
}

fn done() -> Outcome {
    Outcome::Completed(Answer {
        text: Text("好".into()),
        model: None,
    })
}

fn cut_off() -> Outcome {
    Outcome::Refused(Refusal::Truncated {
        partial: Answer {
            text: Text("好".into()),
            model: None,
        },
    })
}

fn window(resets_at: Option<i64>) -> Outcome {
    let resets_at = resets_at.map(|at| u64::try_from(at).unwrap());
    Outcome::Refused(Refusal::WindowExhausted { resets_at })
}

fn unknown(reason: UnknownReason) -> Outcome {
    Outcome::Refused(Refusal::Unknown { reason })
}

fn status(status: u16) -> Outcome {
    unknown(UnknownReason::OtherRefusal {
        status: Some(status),
    })
}

fn no_ending() -> Outcome {
    unknown(UnknownReason::NoEnding)
}

fn ending(outcome: &Outcome, received_at: i64) -> Ending<'_> {
    Ending {
        outcome,
        pool: "pool-1",
        exhausted: None,
        received_at,
    }
}

const fn refusal(refusal: Kind) -> GapWhy {
    GapWhy::Refused { refusal }
}

const WINDOW_GAP: GapWhy = refusal(Kind::WindowExhausted);

/// 写死的任务号，数小的号也小。
fn task(number: u32) -> TaskId {
    format!("{number:032x}").parse().unwrap()
}

fn knock(by: By, late: i64) -> Event<'static> {
    Event::Knock {
        by,
        late,
        switch_on: true,
    }
}

/// 抢一次，拿凭条。
fn ticket(from: Option<&Plan>, by: By, late: i64) -> Ticket {
    match step(from, ME, &knock(by, late)).then {
        Then::Go(ticket) => ticket,
        other => panic!("没有抢到：{other:?}"),
    }
}

/// 到点以后定时器抢到的那一张。
fn on_time() -> Ticket {
    ticket(Some(&scheduled()), By::Timer, 0)
}

fn probed(outcome: &Outcome, ticket: Ticket, left: bool) -> Event<'_> {
    Event::Probed {
        ending: ending(outcome, RESET + 2 * MINUTE),
        ticket,
        wanted: true,
        left,
        switch_on: true,
    }
}

/// 改过的那一行。
fn updated(turn: Turn) -> Plan {
    match turn.write {
        Write::Update(plan) => plan,
        other => panic!("没有改那一行：{other:?}"),
    }
}

fn inserted(turn: Turn) -> Plan {
    match turn.write {
        Write::Insert(plan) => plan,
        other => panic!("没有另开一行：{other:?}"),
    }
}

/// 写成一行好对着看：写了什么，然后做什么。
fn show(turn: &Turn) -> String {
    let state = |plan: &Plan| match &plan.standing {
        Standing::Stopped(why) => format!("{why:?}"),
        other => format!("{:?}", other.state()),
    };
    let write = match &turn.write {
        Write::Keep => String::new(),
        Write::Update(plan) => format!("{} ", state(plan)),
        Write::Insert(plan) => format!("+{} ", state(plan)),
    };
    let then = match &turn.then {
        Then::Go(_) => "Go".to_owned(),
        Then::Halt(GapWhy::Refused { refusal }) => format!("Halt({refusal:?})"),
        other => format!("{other:?}"),
    };
    write + &then
}

/// 状态乘事件，一格不落。横着的次序见 `columns`。
#[test]
fn every_state_meets_every_event() {
    let theirs = plan(Standing::Triggering {
        process: "p1".into(),
    });
    let columns = [
        None,
        Some(plan(Standing::Done)),
        Some(stopped(PlanStopped::NoResetTime)),
        Some(scheduled()),
        Some(mine()),
        Some(theirs),
        Some(plan(Standing::Cancelled)),
    ];
    let anew = ticket(None, By::Editor, 0);
    let clicked = ticket(Some(&scheduled()), By::Editor, 0);
    let (good, shut, unclear) = (done(), window(Some(RESET + 5 * HOUR)), no_ending());
    let checked = |found, ticket| Event::Checked {
        found,
        ticket,
        late: 0,
    };
    let taken = |probe| Event::TakeOver {
        gone: true,
        probe,
        received_at: RESET + 2 * MINUTE,
        wanted: true,
        left: true,
        switch_on: true,
    };
    let round = Checked::Changed(PlanStopped::RoundChanged);
    const N: &str = "Nothing";
    const NO: &str = "Refuse(NoPlan)";
    const NEW: &str = "+Scheduled Halt(WindowExhausted)";
    const LATER: &str = "Scheduled Halt(WindowExhausted)";
    const TOLD: &str = "Cancelled Halt(WindowExhausted)";
    const TRYING: &str = "Refuse(AlreadyTrying)";
    const BUSY: &str = "Refuse(Busy)";
    const ROUND: &str = "Refuse(Changed(RoundChanged))";
    const HUNG: &str = "Halt(ResultUnknown)";
    const GONE: &str = "GrantChanged Nothing";
    #[rustfmt::skip]
    let table: Vec<(&str, Event<'_>, [&str; 7])> = vec![
        // 事件                                                没有   做完了  停了    已排程             触发中（我）        触发中（别的）  已取消
        ("定时",       knock(By::Timer, 0),                    [N,    N,     N,     "Triggering Go",   N,                 N,             N]),
        ("巡查",       knock(By::Patrol, 0),                   [N,    N,     N,     "Triggering Go",   N,                 N,             N]),
        ("编辑点",     knock(By::Editor, 0),                   ["Go", "Go",  "Go",  "Triggering Go",   TRYING,            TRYING,        "Go"]),
        ("查过",       checked(Checked::Fits, on_time()),      [N,    N,     N,     N,                 "Send",            N,             N]),
        ("占着",       checked(Checked::Busy, on_time()),      [N,    N,     N,     N,                 "CheckAgain",      N,             N]),
        ("变了",       checked(round, on_time()),              [N,    N,     N,     N,                 "RoundChanged Nothing", N,        N]),
        ("点的，查过", checked(Checked::Fits, clicked),        ["Send", "Send", "Send", "Send",        "Send",            N,             "Send"]),
        ("点的，占着", checked(Checked::Busy, clicked),        [BUSY, BUSY,  BUSY,  BUSY,              "Scheduled Refuse(Busy)", N,      BUSY]),
        ("点的，变了", checked(round, clicked),                [ROUND, ROUND, ROUND, ROUND,            "RoundChanged Refuse(Changed(RoundChanged))", N, ROUND]),
        ("另开，查过", checked(Checked::Fits, anew),           ["Send", "Send", "Send", "Send",        "Send",            N,             "Send"]),
        ("另开，占着", checked(Checked::Busy, anew),           [BUSY, BUSY,  BUSY,  BUSY,              "Scheduled Refuse(Busy)", N,      BUSY]),
        ("另开，变了", checked(round, anew),                   [ROUND, ROUND, ROUND, ROUND,           "RoundChanged Refuse(Changed(RoundChanged))", N, ROUND]),
        ("探通",       probed(&good, on_time(), true),         [N,    N,     N,     "Done Resume",     "Done Resume",     N,             N]),
        ("点的，探通", probed(&good, clicked, true),           ["Resume", "Resume", "Resume", "Done Resume", "Done Resume", N,         "Resume"]),
        ("另开，探通", probed(&good, anew, true),              ["Resume", "Resume", "Resume", "Done Resume", "Done Resume", N,         "Resume"]),
        ("又用尽",     probed(&shut, on_time(), true),         [N,    N,     N,     LATER,             LATER,             N,             TOLD]),
        ("点的又用尽", probed(&shut, clicked, true),           [NEW,  NEW,   NEW,   LATER,             LATER,             N,             TOLD]),
        ("另开又用尽", probed(&shut, anew, true),              [NEW,  NEW,   NEW,   LATER,             LATER,             N,             TOLD]),
        ("没有答完",   probed(&unclear, on_time(), true),      [N,    N,     N,     "Scheduled Nothing", "Scheduled Nothing", N,         HUNG]),
        ("点的没答完", probed(&unclear, clicked, true),        [HUNG, HUNG,  HUNG,  "Scheduled Nothing", "Scheduled Nothing", N,         HUNG]),
        ("另开没答完", probed(&unclear, anew, true),           [HUNG, HUNG,  HUNG,  "Scheduled Nothing", "Scheduled Nothing", N,         HUNG]),
        ("平常的用尽", Event::Refused { ending: ending(&shut, HEARD), wanted: true, switch_on: true },
                                                               [NEW,  NEW,   NEW,   "Scheduled Nothing", N,               N,             TOLD]),
        ("平常的不明", Event::Refused { ending: ending(&unclear, HEARD), wanted: true, switch_on: true },
                                                               [HUNG, HUNG,  HUNG,  N,                 N,                 N,             HUNG]),
        ("探通，不要了", Event::Probed { ending: ending(&good, HEARD), ticket: clicked, wanted: false, left: true, switch_on: true },
                                                               [N,    N,     N,     GONE,              GONE,              GONE,          N]),
        ("被拒，不要了", Event::Refused { ending: ending(&shut, HEARD), wanted: false, switch_on: true },
                                                               [N,    N,     N,     GONE,              GONE,              GONE,          N]),
        ("取消",       Event::Cancel,                          [NO,   NO,    NO,    "Cancelled Nothing", "Cancelled Nothing", "Cancelled Nothing", N]),
        ("恢复",       Event::Restore { switch_on: true },     [NO,   NO,    NO,    N,                 N,                 N,             "Scheduled Nothing"]),
        ("恢复不了",   Event::Restore { switch_on: false },    [NO,   NO,    NO,    N,                 N,                 N,             "Refuse(SwitchedOff)"]),
        ("关总开关",   Event::SwitchOff,                       [N,    N,     N,     "Cancelled Nothing", "Cancelled Nothing", "Cancelled Nothing", N]),
        ("不等了",     Event::GiveUp(PlanStopped::NothingLeft), [N,   N,     N,     "NothingLeft Nothing", "NothingLeft Nothing", "NothingLeft Nothing", N]),
        ("重启，没发", taken(None),                            [N,    N,     N,     N,                 "Scheduled Nothing", "Scheduled Nothing", N]),
        ("重启，不明", taken(Some(&Stage::MaybeSent)),         [N,    N,     N,     N,                 "Scheduled Nothing", "Scheduled Nothing", N]),
        ("重启，不要了", Event::TakeOver { gone: true, probe: None, received_at: 0, wanted: false, left: true, switch_on: true },
                                                               [N,    N,     N,     GONE,              GONE,              GONE,          N]),
    ];
    for (name, event, expected) in &table {
        for (at, (from, expected)) in columns.iter().zip(expected).enumerate() {
            let turn = step(from.as_ref(), ME, event);
            assert_eq!(show(&turn), *expected, "{name}，第 {} 列", at + 1);
            assert_eq!(turn, step(from.as_ref(), ME, event), "同样的输入");
            // 库里只有这几种改法：结束的不再动，取消了的只能还是取消或者重新排上。
            let next = match &turn.write {
                Write::Keep | Write::Insert(_) => continue,
                Write::Update(next) => next.standing.state(),
            };
            let from = from.as_ref().unwrap().standing.state();
            assert!(!matches!(from, PlanState::Done | PlanState::Stopped));
            let reopened = matches!(next, PlanState::Cancelled | PlanState::Scheduled);
            assert!(from != PlanState::Cancelled || reopened, "{name}");
        }
    }
    let states = columns.iter().flatten().map(|one| one.standing.state());
    let states: BTreeSet<_> = states.collect();
    assert_eq!(states, PlanState::ALL.into());
    // 加了一种事件，这里编译不过：表里补上它那几行。
    let covered = table.iter().map(|(_, event, _)| match event {
        Event::Knock { .. } => 0,
        Event::Checked { .. } => 1,
        Event::Probed { .. } => 2,
        Event::Refused { .. } => 3,
        Event::Cancel => 4,
        Event::Restore { .. } => 5,
        Event::SwitchOff => 6,
        Event::GiveUp(_) => 7,
        Event::TakeOver { .. } => 8,
    });
    let covered: BTreeSet<_> = covered.collect();
    assert_eq!(covered.len(), 9);
}

/// 每一种“未能继续”都走得到，而且说的就是那一样。协议里加了一种，这里编译不过：写上它从哪里来。
#[test]
fn every_way_of_stopping_is_reached() {
    let (account, probe) = (AccountId::random(), on_time());
    let frozen = frozen(account, Track::OfficialClient);
    let same = local(&frozen);
    let differs = |changed: Local| {
        let found = recheck(&frozen, &changed);
        let event = Event::Checked {
            found,
            ticket: probe,
            late: 0,
        };
        step(Some(&mine()), ME, &event)
    };
    let after = |outcome: Outcome, left| step(Some(&mine()), ME, &probed(&outcome, probe, left));
    for why in PlanStopped::ALL {
        let turn = match why {
            PlanStopped::TooLate => step(Some(&scheduled()), ME, &knock(By::Patrol, DAY + 1)),
            PlanStopped::GrantChanged => differs(Local {
                grant: Some(8),
                ..same.clone()
            }),
            PlanStopped::RoundChanged => differs(Local {
                round: Some(RoundId::random()),
                ..same.clone()
            }),
            PlanStopped::AccountChanged => differs(Local {
                login: Some(4),
                ..same.clone()
            }),
            PlanStopped::ClientChanged => differs(Local {
                client: Some(client("2.0", false)),
                ..same.clone()
            }),
            PlanStopped::RolledBack => differs(Local {
                revocation: Some(Revocation {
                    epoch: 3,
                    of_grant: false,
                }),
                ..same.clone()
            }),
            PlanStopped::NothingLeft => differs(Local {
                left: Some(false),
                ..same.clone()
            }),
            PlanStopped::StillBusy => {
                let event = Event::Checked {
                    found: Checked::Busy,
                    ticket: probe,
                    late: 10 * MINUTE + 1,
                };
                step(Some(&mine()), ME, &event)
            }
            PlanStopped::NoProgress => {
                let third = Plan { idle: 2, ..mine() };
                let shut = window(Some(RESET + 5 * HOUR));
                step(Some(&third), ME, &probed(&shut, probe, true))
            }
            PlanStopped::NoResetTime => after(window(None), true),
            PlanStopped::ProbeRefused => after(Outcome::Refused(Refusal::BalanceExhausted), true),
            PlanStopped::ResultUnknown => after(no_ending(), false),
            // 不从这张表里来：装备份时写下的，见 ai7-store 的 backup/staging.rs。
            PlanStopped::Restored => continue,
        };
        assert_eq!(updated(turn).standing, Standing::Stopped(why));
    }
}

/// 三个条件缺哪一个都不排，各说各的原因。
#[test]
fn only_a_dated_refusal_for_quota_is_scheduled() {
    let ask = |outcome: &Outcome| {
        let event = Event::Refused {
            ending: ending(outcome, HEARD),
            wanted: true,
            switch_on: true,
        };
        step(None, ME, &event)
    };
    let longest = HEARD + 31 * DAY;
    for at in [HEARD + 1, RESET, longest] {
        let turn = ask(&window(Some(at)));
        assert_eq!(turn.then, Then::Halt(WINDOW_GAP));
        let new = inserted(turn);
        assert_eq!(new.standing, Standing::Scheduled);
        assert_eq!((new.resets_at, new.since), (at, HEARD));
        assert_eq!(new.continue_at(), at + 60);
        assert_eq!(new.grace_until(), at + 60 + 600);
        assert_eq!((new.rescheduled, new.idle), (0, 0));
    }
    let not = [
        // 没有给，超过 31 天，已经过了。
        (window(None), WINDOW_GAP),
        (window(Some(longest + 1)), WINDOW_GAP),
        (window(Some(HEARD)), WINDOW_GAP),
        (
            Outcome::Refused(Refusal::WindowExhausted {
                resets_at: Some(u64::MAX),
            }),
            WINDOW_GAP,
        ),
        (
            Outcome::Refused(Refusal::BalanceExhausted),
            refusal(Kind::BalanceExhausted),
        ),
        (
            Outcome::Refused(Refusal::RateLimited {
                wait_seconds: Some(20),
            }),
            refusal(Kind::RateLimited),
        ),
        (
            Outcome::Refused(Refusal::ContextTooLong),
            refusal(Kind::ContextTooLong),
        ),
        (no_ending(), GapWhy::ResultUnknown {}),
        (unknown(UnknownReason::ClientSaysLimit), WINDOW_GAP),
        (status(401), GapWhy::KeyRejected {}),
        (status(403), GapWhy::KeyRejected {}),
        (status(404), GapWhy::ModelMissing {}),
        (status(503), GapWhy::ProviderError { status: Some(503) }),
        (
            unknown(UnknownReason::StoppedOtherwise),
            GapWhy::WouldNotAnswer {},
        ),
    ];
    for (outcome, why) in not {
        let turn = ask(&outcome);
        assert_eq!(turn, keep(Then::Halt(why)), "{outcome:?}");
    }
    // 总开关关着：记下时间给编辑看，不自己继续。
    let shut = window(Some(RESET));
    let event = Event::Refused {
        ending: ending(&shut, HEARD),
        wanted: true,
        switch_on: false,
    };
    let new = inserted(step(None, ME, &event));
    assert_eq!((new.standing, new.resets_at), (Standing::Cancelled, RESET));
}

/// 几个账号全用尽，时间听池里最早的那个，连最后那个是余额用尽的也一样。没有全用尽的，听它自己的。
#[test]
fn a_whole_pool_waits_for_its_earliest_reset() {
    let late = window(Some(RESET + 5 * HOUR));
    let broke = Outcome::Refused(Refusal::BalanceExhausted);
    let all = |resets_at: Option<i64>| StopReason::AllExhausted {
        resets_at: resets_at.map(|at| u64::try_from(at).unwrap()),
    };
    let ask = |outcome: &Outcome, exhausted| {
        let ending = Ending {
            exhausted: Some(exhausted),
            ..ending(outcome, HEARD)
        };
        let event = Event::Refused {
            ending,
            wanted: true,
            switch_on: true,
        };
        step(None, ME, &event)
    };
    for outcome in [&late, &broke] {
        let turn = ask(outcome, all(Some(RESET)));
        assert_eq!(turn.then, Then::Halt(WINDOW_GAP));
        assert_eq!(inserted(turn).resets_at, RESET);
    }
    assert_eq!(ask(&late, all(None)), keep(Then::Halt(WINDOW_GAP)));
    let no_money = refusal(Kind::BalanceExhausted);
    assert_eq!(ask(&broke, all(None)), keep(Then::Halt(no_money.clone())));
    assert_eq!(
        ask(&broke, all(Some(HEARD + 31 * DAY + 1))),
        keep(Then::Halt(no_money))
    );
    let alone = inserted(ask(&late, StopReason::NotAMember));
    assert_eq!(alone.resets_at, RESET + 5 * HOUR);
    // 结果不明的，池子说什么都不排。
    let turn = ask(&no_ending(), all(Some(RESET)));
    assert_eq!(turn, keep(Then::Halt(GapWhy::ResultUnknown {})));
}

/// 同时在路上的几条接连被拒，还是一份计划：同一个池取晚的，别的池先空出来就等它。
#[test]
fn siblings_refused_together_share_one_plan() {
    let hear = |pool, at| {
        let outcome = window(Some(at));
        let ending = Ending {
            pool,
            ..ending(&outcome, HEARD + 2)
        };
        let event = Event::Refused {
            ending,
            wanted: true,
            switch_on: true,
        };
        step(Some(&scheduled()), ME, &event).write
    };
    for (pool, at) in [("pool-1", RESET + 2), ("pool-2", RESET - HOUR)] {
        let Write::Update(next) = hear(pool, at) else {
            panic!("{pool} 没有改");
        };
        assert_eq!((next.pool.as_str(), next.resets_at), (pool, at));
        assert_eq!((next.since, next.rescheduled), (HEARD + 2, 0));
        assert_eq!(next.standing, Standing::Scheduled);
    }
    for (pool, at) in [
        ("pool-1", RESET),
        ("pool-1", RESET - 2),
        ("pool-2", RESET + HOUR),
    ] {
        assert_eq!(hear(pool, at), Write::Keep, "{pool} {at}");
    }
}

/// 说的是全部账号的，时间只会往后，哪怕换成了别的池：早先那个池后来又被拒了更久，照旧的时间去试，
/// 一个能用的账号也没有。
#[test]
fn an_answer_for_every_account_moves_the_plan_later() {
    let hear = |pool, at| {
        let outcome = window(Some(RESET + 9 * HOUR));
        let resets_at = Some(u64::try_from(at).unwrap());
        let ending = Ending {
            pool,
            exhausted: Some(StopReason::AllExhausted { resets_at }),
            ..ending(&outcome, HEARD + 2)
        };
        let event = Event::Refused {
            ending,
            wanted: true,
            switch_on: true,
        };
        step(Some(&scheduled()), ME, &event).write
    };
    for pool in ["pool-1", "pool-2"] {
        let Write::Update(next) = hear(pool, RESET + HOUR) else {
            panic!("{pool} 没有改");
        };
        let told = (pool, RESET + HOUR);
        assert_eq!((next.pool.as_str(), next.resets_at), told);
        // 迟到的旧答复不许把时间往前拨。
        assert_eq!(hear(pool, RESET - HOUR), Write::Keep);
    }
}

/// 继续时刻、24 小时，边界前后各一秒。编辑自己点的不受这两条管。
#[test]
fn it_goes_when_due_and_gives_up_after_a_day() {
    let after = |by, late| show(&step(Some(&scheduled()), ME, &knock(by, late)));
    for by in [By::Timer, By::Patrol] {
        assert_eq!(after(by, -1), "Nothing");
        assert_eq!(after(by, 0), "Triggering Go");
        assert_eq!(after(by, DAY), "Triggering Go");
        assert_eq!(after(by, DAY + 1), "TooLate Nothing");
        // 总开关关着，到没到点都不自己试，也不留着“已排程”骗人。
        for late in [-1, 0, DAY + 1] {
            let off = Event::Knock {
                by,
                late,
                switch_on: false,
            };
            let turn = step(Some(&scheduled()), ME, &off);
            assert_eq!(show(&turn), "Cancelled Nothing");
        }
    }
    for late in [-3 * HOUR, 0, DAY + 1] {
        assert_eq!(after(By::Editor, late), "Triggering Go");
    }
    let turn = step(Some(&scheduled()), ME, &knock(By::Timer, 0));
    let process = ME.to_owned();
    assert_eq!(updated(turn).standing, Standing::Triggering { process });
}

/// 被占着的等到宽限用完，正好 10 分钟还等。
#[test]
fn a_busy_account_is_waited_for_ten_minutes() {
    let after = |late| {
        let event = Event::Checked {
            found: Checked::Busy,
            ticket: on_time(),
            late,
        };
        show(&step(Some(&mine()), ME, &event))
    };
    assert_eq!(after(0), "CheckAgain");
    assert_eq!(after(10 * MINUTE), "CheckAgain");
    assert_eq!(after(10 * MINUTE + 1), "StillBusy Nothing");
}

/// 软件开着的时候改系统时间：往前跳不提前试，往回拨不拖着不试。
#[test]
fn changing_the_system_clock_moves_nothing() {
    let plan = scheduled();
    let began = Now {
        wall: HEARD,
        steady: 500,
    };
    let countdown = Countdown::start(&plan, began);
    let wait = 3 * HOUR + 60;
    let at = |steady| step(Some(&plan), ME, &knock(By::Patrol, countdown.late(steady)));
    assert_eq!(countdown.late(500), -wait);
    assert_eq!(show(&at(500 + wait - 1)), "Nothing");
    assert_eq!(show(&at(500 + wait)), "Triggering Go");
    // 重启后重开一个：照系统时间算还差多久，关着的时候过了点的算迟到。
    let again = |wall| Countdown::start(&plan, Now { wall, steady: 7 }).late(7);
    assert_eq!(again(RESET), -60);
    assert_eq!(again(RESET + 60), 0);
    assert_eq!(again(RESET + 60 + DAY), DAY);
}

/// 开软件那一刻系统时间错在过去：等的不比原来久，错的时间不写进计划。时间改对了再开，还是原来那一刻。
#[test]
fn a_wrong_clock_at_startup_is_never_written_down() {
    let late = |plan: &Plan, wall| Countdown::start(plan, Now { wall, steady: 0 }).late(0);
    let mine = mine();
    for wrong in [HEARD - 400 * DAY, HEARD - 8 * HOUR, HEARD] {
        for from in [scheduled(), plan(Standing::Cancelled), mine.clone()] {
            let event = Event::TakeOver {
                gone: true,
                probe: None,
                received_at: 0,
                wanted: true,
                left: true,
                switch_on: true,
            };
            let kept = match step(Some(&from), ME, &event).write {
                Write::Update(plan) => plan,
                _ => from,
            };
            assert_eq!((kept.resets_at, kept.since), (RESET, HEARD));
            assert_eq!(late(&kept, wrong), -(3 * HOUR + 60));
            // 改对了，真实只过了两个钟头：还差一个钟头多，不提前试，也不当成错过太久。
            assert_eq!(late(&kept, HEARD + 2 * HOUR), -(HOUR + 60));
            assert_eq!(late(&kept, RESET + 60), 0);
        }
    }
}

/// 再被拒：改期、记次数，连着三次就停；中间接上过一次就从头数。
#[test]
fn three_fruitless_tries_in_a_row_stop_it() {
    let mut plan = scheduled();
    for round in 1..=3 {
        let ticket = ticket(Some(&plan), By::Timer, 0);
        plan = updated(step(Some(&plan), ME, &knock(By::Timer, 0)));
        let heard = plan.continue_at() + 5;
        let shut = window(Some(heard + 5 * HOUR));
        let event = Event::Probed {
            ending: ending(&shut, heard),
            ticket,
            wanted: true,
            left: true,
            switch_on: true,
        };
        let turn = step(Some(&plan), ME, &event);
        assert_eq!(turn.then, Then::Halt(WINDOW_GAP));
        plan = updated(turn);
        assert_eq!((plan.idle, plan.rescheduled), (round, round));
        assert_eq!((plan.resets_at, plan.since), (heard + 5 * HOUR, heard));
        let expected = if round < 3 {
            Standing::Scheduled
        } else {
            Standing::Stopped(PlanStopped::NoProgress)
        };
        assert_eq!(plan.standing, expected, "第 {round} 次");
    }
    let twice = Plan { idle: 2, ..mine() };
    for outcome in [done(), cut_off()] {
        let turn = step(Some(&twice), ME, &probed(&outcome, on_time(), true));
        assert_eq!(turn.then, Then::Resume, "{outcome:?}");
        let next = updated(turn);
        assert_eq!((next.standing, next.idle), (Standing::Done, 0));
    }
    // 说不清的那一条挂着，换别的再试，也算没有进展。
    let turn = step(Some(&twice), ME, &probed(&no_ending(), on_time(), true));
    assert_eq!(show(&turn), "NoProgress Nothing");
    let once = updated(step(
        Some(&mine()),
        ME,
        &probed(&no_ending(), on_time(), true),
    ));
    assert_eq!((once.standing, once.idle), (Standing::Scheduled, 1));
    assert_eq!((once.resets_at, once.rescheduled), (RESET, 0));
}

/// 还没到点，编辑自己点了几下，不算“到点没有进展”，说的时间没变也不算改期。
#[test]
fn impatient_clicks_do_not_use_up_the_tries() {
    let mut tired = Plan {
        idle: 2,
        ..scheduled()
    };
    for click in 1..=5 {
        let ticket = ticket(Some(&tired), By::Editor, -HOUR);
        tired = updated(step(Some(&tired), ME, &knock(By::Editor, -HOUR)));
        let shut = window(Some(RESET));
        let event = Event::Probed {
            ending: ending(&shut, HEARD + click),
            ticket,
            wanted: true,
            left: true,
            switch_on: true,
        };
        tired = updated(step(Some(&tired), ME, &event));
        assert_eq!(tired.standing, Standing::Scheduled);
        assert_eq!((tired.idle, tired.rescheduled), (2, 0));
    }
    // 试到一半计划才排上、才恢复的，算不算也看敲门那一刻到点没有。
    let cancelled = plan(Standing::Cancelled);
    let click = |from, late| ticket(from, By::Editor, late);
    for (ticket, idle) in [
        (click(None, HOUR), 0),
        (click(Some(&cancelled), -HOUR), 0),
        (click(Some(&cancelled), HOUR), 1),
        (on_time().asked(), 1),
    ] {
        let shut = window(Some(RESET + 5 * HOUR));
        let turn = step(Some(&scheduled()), ME, &probed(&shut, ticket, true));
        assert_eq!(updated(turn).idle, idle, "{ticket:?}");
    }
}

/// 探路被拒，缘故不是时段额度：停下，任务写真正的原因。
#[test]
fn a_probe_refused_for_another_reason_says_so() {
    let refused = |refusal| Outcome::Refused(refusal);
    let cases = [
        (
            refused(Refusal::BalanceExhausted),
            refusal(Kind::BalanceExhausted),
        ),
        (
            refused(Refusal::RateLimited { wait_seconds: None }),
            refusal(Kind::RateLimited),
        ),
        (
            refused(Refusal::ContextTooLong),
            refusal(Kind::ContextTooLong),
        ),
        (status(401), GapWhy::KeyRejected {}),
        (status(402), GapWhy::ProviderError { status: Some(402) }),
        (status(403), GapWhy::KeyRejected {}),
        (status(404), GapWhy::ModelMissing {}),
    ];
    for (outcome, why) in cases {
        let turn = step(Some(&mine()), ME, &probed(&outcome, on_time(), true));
        assert_eq!(turn.then, Then::Halt(why), "{outcome:?}");
        let standing = updated(turn).standing;
        assert_eq!(standing, Standing::Stopped(PlanStopped::ProbeRefused));
    }
    // 又说额度用尽、没有能用的时间：停，任务写的还是额度用尽。
    let limit = unknown(UnknownReason::ClientSaysLimit);
    for outcome in [window(None), window(Some(RESET)), limit] {
        let turn = step(Some(&mine()), ME, &probed(&outcome, on_time(), true));
        assert_eq!(show(&turn), "NoResetTime Halt(WindowExhausted)");
    }
}

/// 编辑取消过的、总开关关着的，点了“现在就继续”再被拒，只换显示的时间。
#[test]
fn a_cancelled_plan_is_never_quietly_reopened() {
    let cancelled = Plan {
        rescheduled: 1,
        idle: 1,
        ..plan(Standing::Cancelled)
    };
    let clicked = ticket(Some(&cancelled), By::Editor, HOUR);
    let later = window(Some(RESET + 5 * HOUR));
    for switch_on in [true, false] {
        for event in [
            Event::Probed {
                ending: ending(&later, RESET + HOUR),
                ticket: clicked,
                wanted: true,
                left: true,
                switch_on,
            },
            // 接上以后又做了一阵，再用尽，也还是取消着。
            Event::Refused {
                ending: ending(&later, RESET + HOUR),
                wanted: true,
                switch_on,
            },
        ] {
            let expected = Plan {
                resets_at: RESET + 5 * HOUR,
                since: RESET + HOUR,
                ..cancelled.clone()
            };
            let turn = step(Some(&cancelled), ME, &event);
            assert_eq!(turn, update(expected, Then::Halt(WINDOW_GAP)));
        }
    }
    // 没有新时间的，计划不动，可是要停下，告诉编辑为什么。
    let no_money = Outcome::Refused(Refusal::BalanceExhausted);
    for (outcome, why) in [
        (window(None), WINDOW_GAP),
        (status(401), GapWhy::KeyRejected {}),
        (no_money, refusal(Kind::BalanceExhausted)),
        (no_ending(), GapWhy::ResultUnknown {}),
    ] {
        let running = Event::Refused {
            ending: ending(&outcome, RESET + HOUR),
            wanted: true,
            switch_on: true,
        };
        for event in [probed(&outcome, clicked, true), running] {
            let turn = step(Some(&cancelled), ME, &event);
            assert_eq!(turn, keep(Then::Halt(why.clone())), "{event:?}");
        }
    }
    // 原来排着、试的时候总开关关了：换上新时间，不再排。
    for trying in [mine(), scheduled()] {
        let event = Event::Probed {
            ending: ending(&later, RESET + HOUR),
            ticket: on_time(),
            wanted: true,
            left: true,
            switch_on: false,
        };
        let next = updated(step(Some(&trying), ME, &event));
        assert_eq!(next.standing, Standing::Cancelled);
        assert_eq!(next.resets_at, RESET + 5 * HOUR);
    }
    // 编辑自己恢复的才重新排上，没有进展的次数从头数。
    let restore = Event::Restore { switch_on: true };
    let restored = updated(step(Some(&cancelled), ME, &restore));
    assert_eq!((restored.standing, restored.idle), (Standing::Scheduled, 0));
}

/// 自己试到一半，编辑取消了自动继续：迟到的结局不开新的一份，也不接着发。
#[test]
fn a_late_answer_does_not_bring_a_plan_back() {
    let ticket = on_time();
    let later = window(Some(RESET + 5 * HOUR));
    for from in [
        stopped(PlanStopped::GrantChanged),
        plan(Standing::Cancelled),
    ] {
        let turn = step(Some(&from), ME, &probed(&done(), ticket, true));
        assert_eq!(turn, keep(Then::Nothing));
        let turn = step(Some(&from), ME, &probed(&later, ticket, true));
        assert!(!matches!(turn.write, Write::Insert(_)));
        assert!(turn.then != Then::Resume);
    }
}

/// 任务取消以后才回来的结局，不管是谁点的、哪一条的，都不让它接着跑，也不替它新排一份。
#[test]
fn an_answer_for_a_cancelled_task_restarts_nothing() {
    let outcomes = [
        done(),
        cut_off(),
        window(Some(RESET + 5 * HOUR)),
        window(None),
        no_ending(),
        status(401),
    ];
    let before = [
        None,
        Some(stopped(PlanStopped::TooLate)),
        Some(plan(Standing::Done)),
        Some(plan(Standing::Cancelled)),
        Some(scheduled()),
    ];
    for from in before {
        // 编辑点了“现在就继续”，发出去了，还没答完又取消了任务。
        let clicked = step(from.as_ref(), ME, &knock(By::Editor, 0));
        let Then::Go(ticket) = clicked.then else {
            panic!("没有抢到");
        };
        let trying = match clicked.write {
            Write::Update(plan) => Some(plan),
            _ => from,
        };
        let give_up = Event::GiveUp(PlanStopped::GrantChanged);
        let given_up = match step(trying.as_ref(), ME, &give_up).write {
            Write::Update(plan) => Some(plan),
            _ => trying.clone(),
        };
        for outcome in &outcomes {
            let ending = ending(outcome, RESET + 2 * MINUTE);
            let events = [
                Event::Probed {
                    ending,
                    ticket,
                    wanted: false,
                    left: true,
                    switch_on: true,
                },
                Event::Refused {
                    ending,
                    wanted: false,
                    switch_on: true,
                },
            ];
            for event in &events {
                let turn = step(given_up.as_ref(), ME, event);
                assert_eq!(turn, keep(Then::Nothing), "{given_up:?} {event:?}");
                // 就算计划那一行还没有跟着停，也是停下，不接着走。
                let turn = step(trying.as_ref(), ME, event);
                assert_eq!(turn.then, Then::Nothing, "{trying:?} {event:?}");
                if let Write::Update(next) = turn.write {
                    let why = PlanStopped::GrantChanged;
                    assert_eq!(next.standing, Standing::Stopped(why));
                } else {
                    assert_eq!(turn.write, Write::Keep, "{trying:?} {event:?}");
                }
            }
        }
    }
    // 重启时才发现的也一样。
    for left in [true, false] {
        let event = Event::TakeOver {
            gone: true,
            probe: Some(&Stage::Received(done())),
            received_at: RESET + 2 * MINUTE,
            wanted: false,
            left,
            switch_on: true,
        };
        let turn = step(Some(&mine()), ME, &event);
        assert_eq!(show(&turn), "GrantChanged Nothing");
    }
}

/// 到点时账号被占着，一条还没有发，编辑关了总开关：账号空出来也不发。编辑自己点的那一次照样试完。
#[test]
fn the_switch_also_stops_a_try_still_waiting_for_the_account() {
    let check = |plan: &Plan, found, ticket| {
        let event = Event::Checked {
            found,
            ticket,
            late: 8 * MINUTE,
        };
        step(Some(plan), ME, &event)
    };
    let waiting = on_time();
    let turn = check(&mine(), Checked::Busy, waiting);
    assert_eq!(turn, keep(Then::CheckAgain));
    let off = updated(step(Some(&mine()), ME, &Event::SwitchOff));
    assert_eq!(off.standing, Standing::Cancelled);
    assert_eq!(check(&off, Checked::Fits, waiting), keep(Then::Nothing));
    let good = done();
    let answer = probed(&good, waiting, true);
    assert_eq!(step(Some(&off), ME, &answer), keep(Then::Nothing));

    let clicked = ticket(Some(&scheduled()), By::Editor, 0);
    assert_eq!(check(&off, Checked::Fits, clicked), keep(Then::Send));
    let answer = probed(&good, clicked, true);
    assert_eq!(step(Some(&off), ME, &answer), keep(Then::Resume));
}

/// 重启接手：没有发出去的重新排，说不清的只挂那一条，有回执的照回执办。哪一种都不直接接着发。
#[test]
fn a_leftover_try_is_settled_by_how_far_it_got() {
    let theirs = |idle| Plan {
        idle,
        ..plan(Standing::Triggering {
            process: "p1".into(),
        })
    };
    let restart = |idle, gone, probe: Option<&Stage>, left| {
        let event = Event::TakeOver {
            gone,
            probe,
            received_at: RESET + 2 * MINUTE,
            wanted: true,
            left,
            switch_on: true,
        };
        step(Some(&theirs(idle)), ME, &event)
    };
    let received = |outcome| Stage::Received(outcome);
    let sent = Stage::MaybeSent;
    #[rustfmt::skip]
    let table = [
        // 盘上到了哪一步                         还有别的  结果                                        没有进展的次数
        (None,                                    true,  "Scheduled Nothing",                         1),
        (Some(Stage::Registered),                 false, "Scheduled Nothing",                         1),
        (Some(Stage::Cancelled),                  false, "Scheduled Nothing",                         1),
        (Some(sent.clone()),                      true,  "Scheduled Nothing",                         2),
        (Some(sent.clone()),                      false, "ResultUnknown Halt(ResultUnknown)",         2),
        (Some(received(no_ending())),             true,  "Scheduled Nothing",                         2),
        (Some(received(done())),                  true,  "Scheduled Nothing",                         0),
        (Some(received(done())),                  false, "Done Resume",                               0),
        // 照回执到的那一刻看重置时间，不照现在：重启时早过了也认。
        (Some(received(window(Some(RESET + HOUR)))), true, "Scheduled Halt(WindowExhausted)",         2),
        (Some(received(window(None))),            true,  "NoResetTime Halt(WindowExhausted)",         2),
        (Some(received(status(401))),             true,  "ProbeRefused Halt(KeyRejected)",            2),
    ];
    for (probe, left, expected, idle) in table {
        let turn = restart(1, true, probe.as_ref(), left);
        assert_eq!(show(&turn), expected, "{probe:?}");
        assert_eq!(updated(turn).idle, idle, "{probe:?}");
        // 原来那个还在，什么也不动。
        let alive = restart(1, false, probe.as_ref(), left);
        assert_eq!(alive, keep(Then::Nothing));
        // 和发送记录自己的接手说法对得上：只有肯定没有发出去的，才说成没有试过。
        if let Some(stage) = &probe {
            use ai7_model::send::AfterRestart as A;
            let not_sent = matches!(after_restart(stage, true), A::TakeOver | A::Nothing);
            assert_eq!(not_sent, idle == 1, "{stage:?}");
        }
    }
    // 总开关关着的，不重新排上。
    let event = Event::TakeOver {
        gone: true,
        probe: None,
        received_at: 0,
        wanted: true,
        left: true,
        switch_on: false,
    };
    let turn = step(Some(&theirs(1)), ME, &event);
    assert_eq!(show(&turn), "Cancelled Nothing");
    // 每次一发软件就崩：第三次停下，不把整本书一条条都挂起来。
    let turn = restart(2, true, Some(&sent), true);
    assert_eq!(show(&turn), "NoProgress Nothing");
}

/// 照 `mod.rs` 写的用法接起来的一个任务。
#[derive(Debug, Clone)]
struct World {
    plan: Option<Plan>,
    task: Task,
    switch_on: bool,
    /// 在试的那一次的凭条，和发出去了没有。
    trying: Option<(Ticket, bool)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Task {
    Halted,
    Running,
    Cancelled,
}

impl World {
    /// 过一遍，计划和任务一起改。放行了不该放的，在这里红。
    fn meet(&self, event: &Event<'_>) -> (Self, Then) {
        let Turn { write, then } = step(self.plan.as_ref(), ME, event);
        let said = format!("{self:#?}\n{event:#?}\n{write:#?}\n{then:?}");
        let goes = matches!(then, Then::Send | Then::Resume);
        let starts = goes || matches!(then, Then::Halt(_)) || matches!(write, Write::Insert(_));
        assert!(
            self.task != Task::Cancelled || !starts,
            "任务取消了\n{said}"
        );
        let asked = self
            .trying
            .is_some_and(|(ticket, _)| ticket.by == By::Editor);
        let by_itself = self.switch_on && self.pending();
        assert!(!goes || asked || by_itself, "没有人叫它做\n{said}");

        let wrote = write != Write::Keep;
        let mut next = self.clone();
        if let Write::Update(plan) | Write::Insert(plan) = write {
            // 时间在这里不要紧，写成一样的，走得完。
            next.plan = Some(Plan {
                resets_at: RESET,
                since: HEARD,
                rescheduled: 0,
                ..plan
            });
        }
        match then {
            Then::Resume => next.task = Task::Running,
            Then::Halt(_) => next.task = Task::Halted,
            _ => {}
        }
        // 编辑点的那一次，查完一定有答复；有了结局，要么接上、说为什么，要么写在计划上。
        let told = match event {
            Event::Checked { .. } => then != Then::Nothing,
            Event::Probed { .. } => then != Then::Nothing || wrote,
            _ => true,
        };
        let wanted = self.task != Task::Cancelled;
        assert!(told || !asked || !wanted, "编辑点了，没有下文\n{said}");
        (next, then)
    }

    /// 编辑停着看的一个任务，计划是这一份。
    fn halted(plan: Plan) -> Self {
        Self {
            plan: Some(plan),
            task: Task::Halted,
            switch_on: true,
            trying: None,
        }
    }

    /// 敲一次门。已经有一路的不另开，得了 `Go` 也不写；编辑点的，那一路算他点的。
    fn knock(&self, by: By, late: i64) -> Self {
        let event = Event::Knock {
            by,
            late,
            switch_on: self.switch_on,
        };
        let (world, then) = self.meet(&event);
        match (self.trying, then) {
            (None, Then::Go(ticket)) => world.over(Some((ticket, false))),
            (None, _) => world,
            (Some((trying, sent)), then) => {
                let world = if let Then::Go(ticket) = then {
                    let again = Claim {
                        task: task(1),
                        ticket,
                        queue: 1,
                    };
                    assert_eq!(pick(Some(task(1)), &[again]), [Reply::Already]);
                    self.clone()
                } else {
                    world
                };
                let ticket = if by == By::Editor {
                    trying.asked()
                } else {
                    trying
                };
                world.over(Some((ticket, sent)))
            }
        }
    }

    /// 在试的那一路复查完了。
    fn check(&self, found: Checked) -> Self {
        let Some((ticket, false)) = self.trying else {
            panic!("没有要复查的\n{self:#?}");
        };
        let event = Event::Checked {
            found,
            ticket,
            late: 0,
        };
        let (world, then) = self.meet(&event);
        match then {
            Then::Send => world.over(Some((ticket, true))),
            Then::CheckAgain => world,
            _ => world.over(None),
        }
    }

    /// 发出去的那一条有了结局。
    fn hear(&self, outcome: &Outcome) -> Self {
        let Some((ticket, true)) = self.trying else {
            panic!("没有发出去\n{self:#?}");
        };
        let event = Event::Probed {
            ending: ending(outcome, RESET + 2 * MINUTE),
            ticket,
            wanted: self.task != Task::Cancelled,
            left: true,
            switch_on: self.switch_on,
        };
        self.meet(&event).0.over(None)
    }

    fn switched_off(&self) -> Self {
        Self {
            switch_on: false,
            ..self.meet(&Event::SwitchOff).0
        }
    }

    fn restored(&self) -> Self {
        let switch_on = self.switch_on;
        self.meet(&Event::Restore { switch_on }).0
    }

    fn state(&self) -> Option<PlanState> {
        Some(self.plan.as_ref()?.standing.state())
    }

    /// 计划还会自己动。
    fn pending(&self) -> bool {
        use PlanState::{Scheduled, Triggering};
        matches!(self.state(), Some(Scheduled | Triggering))
    }

    fn over(self, trying: Option<(Ticket, bool)>) -> Self {
        Self { trying, ..self }
    }

    /// 接下来可能出的每一件事。
    fn futures(&self) -> Vec<Self> {
        let wanted = self.task != Task::Cancelled;
        let switch_on = self.switch_on;
        let [good, shut, unclear, no_key] = [
            done(),
            window(Some(RESET + 5 * HOUR)),
            no_ending(),
            status(401),
        ];
        let mut next = vec![self.knock(By::Timer, 0), self.knock(By::Patrol, DAY + 1)];
        // 正在做的任务，页面上没有“现在就继续”。
        if self.task != Task::Running {
            next.push(self.knock(By::Editor, 0));
        }
        match self.trying {
            None => {}
            Some((_, false)) => {
                next.push(self.check(Checked::Changed(PlanStopped::GrantChanged)));
                if wanted {
                    next.extend([Checked::Fits, Checked::Busy].map(|found| self.check(found)));
                }
            }
            Some((_, true)) => {
                next.extend([&good, &shut, &unclear, &no_key].map(|outcome| self.hear(outcome)));
            }
        }
        // 路上还有平常的几条，随时会被拒。
        let refused = Event::Refused {
            ending: ending(&shut, RESET + 2 * MINUTE),
            wanted,
            switch_on,
        };
        next.push(self.meet(&refused).0);
        if self.task == Task::Halted {
            next.push(self.meet(&Event::Cancel).0);
            next.push(self.restored());
        }
        next.push(self.switched_off());
        next.push(Self {
            switch_on: true,
            ..self.clone()
        });
        let give_up = Event::GiveUp(PlanStopped::GrantChanged);
        let mut cancelled = self.meet(&give_up).0;
        cancelled.task = Task::Cancelled;
        next.push(cancelled);
        // 断电，再开软件。
        let received = Stage::Received(good.clone());
        let on_disk = match self.trying {
            Some((_, true)) => vec![Some(&Stage::MaybeSent), Some(&received)],
            _ => vec![None, Some(&Stage::Registered)],
        };
        for (probe, left) in on_disk.iter().flat_map(|one| [(*one, true), (*one, false)]) {
            let event = Event::TakeOver {
                gone: true,
                probe,
                received_at: RESET + 2 * MINUTE,
                wanted,
                left,
                switch_on,
            };
            let restarted = self.clone().over(None);
            next.push(restarted.meet(&event).0);
        }
        next
    }
}

/// 编辑点了“现在就继续”，那一路还没有结局，计划先变了：照样试完，成了就接上，又用尽就另排一份，不成的都
/// 有个说法。计划变在发出去以前、以后都一样。
#[test]
fn a_click_is_seen_through_whatever_becomes_of_the_plan() {
    let either = |world: World| [world.clone(), world.check(Checked::Fits)];
    let cancelled = World::halted(plan(Standing::Cancelled));
    let mut clicked = Vec::new();
    // 几天前取消过的，点了又恢复自动继续：还没有巡查到的，和巡查说错过太久、停了的。
    for trying in either(cancelled.knock(By::Editor, 2 * DAY)) {
        let restored = trying.restored();
        assert_eq!(restored.state(), Some(PlanState::Scheduled));
        let too_late = restored.knock(By::Patrol, 2 * DAY);
        assert_eq!(too_late.plan, Some(stopped(PlanStopped::TooLate)));
        clicked.extend([restored, too_late]);
    }
    // 定时器那一路在试，编辑关了总开关，或者取消了自动继续；点在这以前、以后都算他点的。
    for trying in either(World::halted(scheduled()).knock(By::Timer, 0)) {
        let stop = |world: &World| [world.switched_off(), world.meet(&Event::Cancel).0];
        for off in stop(&trying) {
            assert_eq!(off.state(), Some(PlanState::Cancelled));
            clicked.push(off.knock(By::Editor, 0));
        }
        clicked.extend(stop(&trying.knock(By::Editor, 0)));
    }
    // 后来恢复了，巡查又敲门，也不把它换回巡查的。
    let again = |world: &World| world.restored().knock(By::Patrol, 0);
    let patrolled: Vec<_> = clicked.iter().map(again).collect();
    clicked.extend(patrolled);
    assert_eq!(clicked.len(), 24);

    for world in clicked {
        let sent = if let Some((_, true)) = world.trying {
            world
        } else {
            // 不发的，`meet` 里看有没有答复。
            world.check(Checked::Busy);
            world.check(Checked::Changed(PlanStopped::RoundChanged));
            world.check(Checked::Fits)
        };
        assert!(matches!(sent.trying, Some((_, true))), "没有发\n{sent:#?}");
        assert_eq!(sent.hear(&done()).task, Task::Running, "{sent:#?}");
        let shut = sent.hear(&window(Some(RESET + 5 * HOUR)));
        assert_eq!(shut.task, Task::Halted);
        // 自动继续开着的接着排，取消着的不悄悄重开。
        let expected = match sent.state() {
            Some(PlanState::Cancelled) => PlanState::Cancelled,
            _ => PlanState::Scheduled,
        };
        assert_eq!(shut.state(), Some(expected), "{sent:#?}");
    }
}

/// 点、查、答、取消、关开关、断电，先后怎么凑都走一遍：取消了的任务不再动，没有人叫的不发，编辑点了的都有
/// 下文，也没有停在半路上再也没人管的。
#[test]
fn no_order_of_events_restarts_or_strands_a_task() {
    let mut todo = vec![World {
        plan: None,
        task: Task::Running,
        switch_on: true,
        trying: None,
    }];
    let mut seen = BTreeSet::new();
    while let Some(world) = todo.pop() {
        if !seen.insert(format!("{world:?}")) {
            continue;
        }
        let quiet = !world.pending();
        assert!(quiet || world.task != Task::Cancelled, "{world:#?}");
        assert!(quiet || world.switch_on, "开关关了还排着\n{world:#?}");
        if world.trying.is_none() {
            assert_ne!(world.state(), Some(PlanState::Triggering), "{world:#?}");
            let stranded = world.task == Task::Halted && world.state() == Some(PlanState::Done);
            assert!(!stranded, "说接上了，任务还停着\n{world:#?}");
        }
        todo.extend(world.futures());
    }
    assert!(seen.len() > 100, "只走到 {} 种", seen.len());
}

/// 三路同时来只放一条，谁先谁后都是同一个；选不上的都有答复。
#[test]
fn three_knocks_at_once_let_one_through() {
    let task = TaskId::random();
    let claim = |by, queue, task| Claim {
        task,
        ticket: ticket(Some(&scheduled()), by, 0),
        queue,
    };
    let three = [By::Editor, By::Timer, By::Patrol].map(|by| claim(by, 1, task));
    for order in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ] {
        let claims = order.map(|at| three[at]);
        for (claim, reply) in claims.iter().zip(pick(None, &claims)) {
            let expected = if claim.ticket.by == By::Editor {
                Reply::Go
            } else {
                Reply::Already
            };
            assert_eq!(reply, expected);
        }
        // 一个接一个来的，先到的占住，后到的照样只有答复。
        let mut holding = None;
        let mut went = 0;
        for one in claims {
            match pick(holding, &[one])[..] {
                [Reply::Go] => {
                    holding = Some(one.task);
                    went += 1;
                }
                [Reply::Already] => {}
                ref other => panic!("{other:?}"),
            }
        }
        assert_eq!(went, 1);
    }
    assert_eq!(pick(None, &[]), []);
}

/// 同一个池的几个任务：按队里的先后放一条，编辑点的先，别的等它的结局。
#[test]
fn tasks_on_one_pool_wait_for_one_probe() {
    // 号的大小和队里的先后是反的：照号挑，在这里红。
    let [c, b, a] = [1, 2, 3].map(task);
    let claim = |by, queue, task| Claim {
        task,
        ticket: ticket(Some(&scheduled()), by, 0),
        queue,
    };
    let share = |with| Reply::Share { with };
    // 队序一样的，谁写在前面都是同一个。
    let tied = [claim(By::Timer, 1, a), claim(By::Timer, 1, b)];
    assert_eq!(pick(None, &tied), [share(b), Reply::Go]);
    let [first, second] = tied;
    assert_eq!(pick(None, &[second, first]), [Reply::Go, share(b)]);
    let claims = [claim(By::Timer, 2, b), claim(By::Patrol, 1, a)];
    assert_eq!(pick(None, &claims), [share(a), Reply::Go]);
    assert_eq!(pick(None, &[claims[1], claims[0]]), [Reply::Go, share(a)]);
    let mut claims = claims.to_vec();
    claims.push(claim(By::Editor, 9, c));
    assert_eq!(pick(None, &claims), [share(c), share(c), Reply::Go]);
    assert_eq!(pick(Some(b), &claims), [Reply::Already, share(b), share(b)]);

    // 说的是整个池的才共用；说不清的、只怪那一条的，等着的再选一个去试。
    for outcome in [done(), cut_off(), window(None), window(Some(RESET))] {
        assert!(shared(&outcome), "{outcome:?}");
    }
    assert!(shared(&Outcome::Refused(Refusal::BalanceExhausted)));
    let limited = Refusal::RateLimited { wait_seconds: None };
    for outcome in [
        no_ending(),
        status(401),
        Outcome::Refused(limited),
        Outcome::Refused(Refusal::ContextTooLong),
    ] {
        assert!(!shared(&outcome), "{outcome:?}");
    }
}

/// 前一个的结局不能共用，等着的再选一个：它早就是“触发中”，再敲门敲不开，拿原来的凭条复查了就能发。
#[test]
fn a_waiting_one_goes_on_with_the_ticket_it_has() {
    let [first, next] = [(); 2].map(|()| TaskId::random());
    for by in [By::Timer, By::Patrol, By::Editor] {
        let ticket = ticket(Some(&scheduled()), by, 0);
        let waiting = Claim {
            task: next,
            ticket,
            queue: 2,
        };
        assert_eq!(
            pick(Some(first), &[waiting]),
            [Reply::Share { with: first }]
        );
        let trying = updated(step(Some(&scheduled()), ME, &knock(by, 0)));
        assert!(!shared(&no_ending()));
        assert_eq!(pick(None, &[waiting]), [Reply::Go]);
        let again = step(Some(&trying), ME, &knock(by, 0));
        assert!(!matches!(again.then, Then::Go(_)));
        let event = Event::Checked {
            found: Checked::Fits,
            ticket,
            late: MINUTE,
        };
        assert_eq!(step(Some(&trying), ME, &event), keep(Then::Send));
    }
}

fn client(version: &str, passed: bool) -> Client {
    Client {
        version: version.into(),
        passed,
    }
}

fn frozen(account: AccountId, track: Track) -> Frozen {
    Frozen {
        grant: 7,
        revocation: 2,
        round: RoundId::random(),
        route: Route {
            provider: "provider".into(),
            track,
            account,
            model: "m-1".into(),
            effort: Some("high".into()),
        },
        login: 3,
        client: (track == Track::OfficialClient).then(|| "1.0".into()),
    }
}

/// 什么都没有变。
fn local(frozen: &Frozen) -> Local {
    Local {
        wanted: Some(true),
        grant: Some(frozen.grant),
        revocation: Some(Revocation {
            epoch: frozen.revocation,
            of_grant: false,
        }),
        round: Some(frozen.round),
        left: Some(true),
        free: Some(true),
        route: Some(frozen.route.clone()),
        login: Some(frozen.login),
        client: frozen
            .client
            .as_deref()
            .map(|version| client(version, false)),
    }
}

/// 每一样变了、查不到，都停，说的是那一样。
#[test]
fn anything_changed_or_unreadable_stops_it() {
    use PlanStopped as P;
    let frozen = frozen(AccountId::random(), Track::OfficialClient);
    let same = local(&frozen);
    assert_eq!(recheck(&frozen, &same), Checked::Fits);
    type Edit = fn(&mut Local);
    let cases: [(Edit, PlanStopped); 23] = [
        (|now| now.wanted = Some(false), P::GrantChanged),
        (|now| now.wanted = None, P::GrantChanged),
        (|now| now.grant = Some(8), P::GrantChanged),
        (|now| now.grant = Some(6), P::GrantChanged),
        (|now| now.grant = None, P::GrantChanged),
        (|now| revoke(now, 3, true), P::GrantChanged),
        (|now| revoke(now, 3, false), P::RolledBack),
        (|now| revoke(now, 1, false), P::RolledBack),
        (|now| now.revocation = None, P::GrantChanged),
        (|now| now.round = Some(RoundId::random()), P::RoundChanged),
        (|now| now.round = None, P::RoundChanged),
        (|now| now.left = Some(false), P::NothingLeft),
        (|now| now.left = None, P::NothingLeft),
        (|now| now.login = Some(4), P::AccountChanged),
        (|now| now.login = None, P::AccountChanged),
        (|now| now.route = None, P::AccountChanged),
        (
            |now| route(now).account = AccountId::random(),
            P::AccountChanged,
        ),
        (|now| route(now).model = "m-2".into(), P::AccountChanged),
        (|now| route(now).effort = None, P::AccountChanged),
        (|now| route(now).track = Track::Direct, P::AccountChanged),
        (
            |now| route(now).provider = "other".into(),
            P::AccountChanged,
        ),
        (
            |now| now.client = Some(client("2.0", false)),
            P::ClientChanged,
        ),
        (|now| now.client = None, P::ClientChanged),
    ];
    for (at, (edit, why)) in cases.into_iter().enumerate() {
        let mut now = same.clone();
        edit(&mut now);
        assert_eq!(
            recheck(&frozen, &now),
            Checked::Changed(why),
            "第 {} 种",
            at + 1
        );
    }
    assert_eq!(
        recheck(&frozen, &Local::default()),
        Checked::Changed(P::GrantChanged),
        "什么都查不到"
    );
}

fn revoke(now: &mut Local, epoch: u32, of_grant: bool) {
    now.revocation = Some(Revocation { epoch, of_grant });
}

fn route(now: &mut Local) -> &mut Route {
    now.route.as_mut().unwrap()
}

/// 占着、查不出占没占着的，先等；等不回来的几样变了就不等。升级好了又过了检查的，照样继续。
#[test]
fn waiting_and_upgrading_are_not_changes() {
    let frozen = frozen(AccountId::random(), Track::OfficialClient);
    let same = local(&frozen);
    for free in [Some(false), None] {
        // 正在升级，版本已经是新的，检查还没有跑完。
        let upgrading = Local {
            free,
            client: Some(client("2.0", false)),
            login: Some(4),
            ..same.clone()
        };
        assert_eq!(recheck(&frozen, &upgrading), Checked::Busy);
        let moved = Local {
            round: Some(RoundId::random()),
            ..upgrading
        };
        let changed = Checked::Changed(PlanStopped::RoundChanged);
        assert_eq!(recheck(&frozen, &moved), changed);
    }
    let upgraded = Local {
        client: Some(client("2.0", true)),
        ..same
    };
    assert_eq!(recheck(&frozen, &upgraded), Checked::Fits);
    // 接口直连的没有客户端可查。
    let direct = self::frozen(AccountId::random(), Track::Direct);
    assert_eq!(recheck(&direct, &local(&direct)), Checked::Fits);
}

/// 额度快照、用量日志、钟、库、网络都递不进来，也没有自己去拿。
#[test]
fn nothing_but_plain_values_gets_in() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/recovery");
    let mut read = 0;
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.ends_with("tests.rs") {
            continue;
        }
        read += 1;
        let source = fs::read_to_string(&path).unwrap();
        for word in [
            "QuotaSnapshot",
            "QuotaReading",
            "UsageEntry",
            "Settled",
            "Instant",
            "SystemTime",
            "RandomState",
            "HashMap",
            "HashSet",
            "random()",
            "std::env",
            "std::fs",
            "std::thread",
            "ai7_store",
            "rusqlite",
            "tokio",
            "async ",
        ] {
            assert!(!source.contains(word), "{} 用了 {word}", path.display());
        }
    }
    assert!(read >= 6, "没有读到源码");
}
