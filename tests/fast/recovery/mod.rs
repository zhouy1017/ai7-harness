//! 自动继续怎么走：跨重启的故障样本逐份喂，真的轮换池给时间。只算，不落库、不外发。

use std::{collections::BTreeMap, fs, path::Path};

use ai7_model::{
    probe::{Cooling, Member, PoolId, Recovery, RotationPool, Same, Step, StopReason},
    send::{Attempt, Outcome, Refusal, Stage, UnknownReason, after_restart, may_register},
};
use ai7_protocol::{
    ids::{AccountId, RoundId, TaskId},
    ops::settings::{Route, Track},
    work::{
        order::GapWhy,
        status::{PlanState, PlanStopped, Refusal as Kind},
    },
};
use ai7_tasks::recovery::{
    By, Checked, Claim, Client, Countdown, Ending, Event, Frozen, Local, Now, Plan, Reply,
    Revocation, Standing, Then, Ticket, Turn, Write, pick, recheck, step,
};
use serde_json::{Value, json};

const ME: &str = "p2";

fn number(value: &Value) -> i64 {
    value
        .as_i64()
        .unwrap_or_else(|| panic!("不是整数：{value}"))
}

fn small(value: &Value) -> u32 {
    u32::try_from(number(value)).unwrap()
}

fn text(value: &Value) -> String {
    value
        .as_str()
        .unwrap_or_else(|| panic!("不是文字：{value}"))
        .to_owned()
}

fn is(value: &Value) -> bool {
    value
        .as_bool()
        .unwrap_or_else(|| panic!("不是是否：{value}"))
}

fn plan(from: &Value) -> Plan {
    let standing = match from["state"].as_str().unwrap() {
        "已排程" => Standing::Scheduled,
        "已取消" => Standing::Cancelled,
        "触发中" => Standing::Triggering {
            process: text(&from["process"]),
        },
        other => panic!("没见过的状态 {other}"),
    };
    let resets_at = number(&from["resets_at"]);
    let plan = Plan {
        standing,
        pool: text(&from["frozen"]["binding"]["account_or_pool"]),
        resets_at,
        // 样本没有写什么时候得知的，按 5 小时的窗口算。
        since: resets_at - 5 * 3600,
        rescheduled: u32::from(is(&from["rescheduled"])),
        idle: small(&from["consecutive_no_progress"]),
    };
    assert_eq!(plan.continue_at(), number(&from["continue_at"]));
    assert_eq!(plan.grace_until(), number(&from["grace_until"]));
    plan
}

/// 样本里的冻结值，和照它凑出来的本机这一侧。
fn sides(from: &Value) -> (Frozen, Local) {
    let (old, binding) = (&from["frozen"], &from["frozen"]["binding"]);
    let track = match binding["site_or_track"].as_str().unwrap() {
        "official_client" => Track::OfficialClient,
        _ => Track::Direct,
    };
    let frozen = Frozen {
        grant: small(&old["authorization_generation"]),
        revocation: small(&old["revocation_generation"]),
        // 样本的稿次是数，协议里是号。
        round: format!("{:032x}", number(&old["draft_generation"]))
            .parse::<RoundId>()
            .unwrap(),
        route: Route {
            provider: text(&binding["provider"]),
            track,
            account: AccountId::random(),
            model: text(&binding["model_or_deployment"]),
            effort: Some(text(&binding["effort"])),
        },
        login: small(&old["account_generation"]),
        client: (track == Track::OfficialClient).then(|| "1.0".into()),
    };
    let local = Local {
        wanted: Some(!is(&from["task"]["cancelled"]) && !is(&from["task"]["paused"])),
        grant: Some(frozen.grant),
        revocation: Some(Revocation {
            epoch: frozen.revocation,
            of_grant: false,
        }),
        round: Some(frozen.round),
        left: Some(true),
        free: Some(!is(&from["login_or_upgrade_busy"])),
        route: Some(frozen.route.clone()),
        login: Some(frozen.login),
        client: frozen.client.clone().map(|version| Client {
            version,
            passed: false,
        }),
    };
    (frozen, local)
}

/// 一份样本从头走到尾，记下计划经过了哪几步、发了几条。
struct Run {
    plan: Plan,
    late: i64,
    /// 样本写的那种说法，如“触发中（p2）”。
    path: Vec<String>,
    probes: u64,
    last: Then,
}

fn called(standing: &Standing) -> String {
    match standing {
        Standing::Scheduled => "已排程".into(),
        Standing::Triggering { process } => format!("触发中（{process}）"),
        Standing::Done => "已完成".into(),
        Standing::Cancelled => "已取消".into(),
        Standing::Stopped(_) => "未能继续".into(),
    }
}

impl Run {
    fn new(input: &Value) -> Self {
        let plan = plan(&input["plan"]);
        let now = Now {
            wall: number(&input["now"]),
            steady: 0,
        };
        Self {
            late: Countdown::start(&plan, now).late(0),
            path: vec![called(&plan.standing)],
            probes: 0,
            last: Then::Nothing,
            plan,
        }
    }

    fn meet(&mut self, event: Event<'_>) -> Then {
        let Turn { write, then } = step(Some(&self.plan), ME, &event);
        match write {
            Write::Keep => {}
            Write::Update(plan) => {
                if plan.standing != self.plan.standing {
                    self.path.push(called(&plan.standing));
                }
                self.plan = plan;
            }
            Write::Insert(plan) => panic!("不该另开一份：{plan:?}"),
        }
        self.probes += u64::from(then == Then::Send);
        self.last = then.clone();
        then
    }

    fn knock(&mut self, by: By) -> Option<Ticket> {
        let event = Event::Knock {
            by,
            late: self.late,
            switch_on: true,
        };
        match self.meet(event) {
            Then::Go(ticket) => Some(ticket),
            _ => None,
        }
    }

    fn check(&mut self, ticket: Ticket, input: &Value) -> Checked {
        let (frozen, local) = sides(&input["plan"]);
        let found = recheck(&frozen, &local);
        self.meet(Event::Checked {
            found,
            ticket,
            late: self.late,
        });
        found
    }

    /// 抢、查、发，能走到哪一步就走到哪一步。
    fn go(&mut self, by: By, input: &Value) -> Option<Ticket> {
        let ticket = self.knock(by)?;
        self.check(ticket, input);
        Some(ticket)
    }

    fn hear(&mut self, ticket: Ticket, outcome: &Outcome, at: i64) {
        let pool = self.plan.pool.clone();
        self.meet(Event::Probed {
            ending: Ending {
                outcome,
                pool: &pool,
                exhausted: None,
                received_at: at,
            },
            ticket,
            wanted: true,
            left: true,
            switch_on: true,
        });
    }
}

/// 样本里计划一上来就是我们自己在试：照原来那张已排程的抢一次，拿到凭条。
fn holding(input: &Value) -> (Run, Ticket) {
    let mut run = Run::new(input);
    let trying = run.plan.clone();
    run.plan.standing = Standing::Scheduled;
    let ticket = run.knock(By::Timer).unwrap();
    assert_eq!(run.plan, trying);
    (Run::new(input), ticket)
}

/// 探路收到的 429，照发送层分好的类。
fn answered(input: &Value, expected: &Value) -> Outcome {
    let reply = &input["probe_response"];
    let wait = reply["headers"]["retry-after"].as_str();
    let resets_at = wait.map(|wait| input["now"].as_u64().unwrap() + wait.parse::<u64>().unwrap());
    let outcome = Outcome::Refused(Refusal::WindowExhausted { resets_at });
    if let Some(class) = expected.get("probe_outcome") {
        assert_eq!(*class, serde_json::to_value(&outcome).unwrap());
    }
    outcome
}

/// 样本写的是大白话，对到协议里的那一种。
fn reason(words: &str) -> PlanStopped {
    match words {
        "关闭期间错过超过 24 小时" => PlanStopped::TooLate,
        "根任务已暂停" => PlanStopped::GrantChanged,
        "重置时间未知" => PlanStopped::NoResetTime,
        "连续 3 次到点无进展哨兵止损" => PlanStopped::NoProgress,
        other => panic!("没见过的原因 {other}"),
    }
}

/// 哪几项能接着做，哪几项接着挂着。
fn items(input: &Value, expected: &Value) {
    let no_ending = UnknownReason::NoEnding;
    let received = |refusal| Stage::Received(Outcome::Refused(refusal));
    let mut sorted = BTreeMap::from([(true, Vec::new()), (false, Vec::new())]);
    for list in ["pending_items", "unknown_items"] {
        for item in input[list].as_array().into_iter().flatten() {
            let stage = match item["send_state"].as_str().unwrap() {
                "未发" => None,
                "已落盘明确未受理" => {
                    Some(received(Refusal::WindowExhausted { resets_at: None }))
                }
                "结果不明" => Some(received(Refusal::Unknown { reason: no_ending })),
                other => panic!("没见过的 {other}"),
            };
            let go = may_register(stage.as_ref(), true);
            sorted.get_mut(&go).unwrap().push(item["id"].clone());
        }
    }
    if let Some(go_on) = expected.get("continue_items") {
        assert_eq!(*go_on, json!(sorted[&true]));
    }
    if input.get("unknown_items").is_some() {
        let hanging = expected.get("keep_hanging_items").cloned();
        assert_eq!(hanging.unwrap_or(json!([])), json!(sorted[&false]));
    }
}

/// 走完以后，对样本写了的每一样。
fn compare(run: &Run, expected: &Value) {
    if let Some(path) = expected.get("plan_transition") {
        let mut walked = run.path.clone();
        if walked.len() == 1 {
            walked.push(walked[0].clone());
        }
        // 样本只写它要说的那一步，前面几步不写。
        let path: Vec<_> = path.as_array().unwrap().iter().map(text).collect();
        assert!(walked.windows(2).any(|two| two == path), "{walked:?}");
    }
    let probes = expected.get("probes").or(expected["probe"].get("probes"));
    assert_eq!(probes.and_then(Value::as_u64), Some(run.probes));
    let stopped = match &run.plan.standing {
        Standing::Stopped(why) => Some(*why),
        _ => None,
    };
    let why = expected.get("stop_reason").map(|why| reason(&text(why)));
    assert_eq!(stopped, why);
}

#[test]
fn every_restart_sample_goes_the_way_it_says() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures09/faults/restart");
    let mut fed = 0;
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let sample: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let id = text(&sample["id"]);
        eprintln!("{id}");
        let (input, expected) = (&sample["input"], &sample["expected"]);
        feed(id.trim_start_matches("restart/"), input, expected);
        fed += 1;
    }
    assert_eq!(fed, 17);
}

/// 加了样本，这里会停在最后一行：写上怎么喂。
fn feed(id: &str, input: &Value, expected: &Value) {
    match &id[..5] {
        "rs-01" | "rs-02" | "rs-03" => leftover_attempt(input, expected),
        "rs-04" | "rs-05" | "rs-16" => {
            let mut run = Run::new(input);
            let ticket = run.go(By::Timer, input).unwrap();
            assert_eq!(run.last, Then::Send);
            compare(&run, expected);
            items(input, expected);
            // 探通了就恢复并发。
            let answer = json!({ "kind": "completed", "text": "好", "model": "m-1" });
            let outcome = serde_json::from_value(answer).unwrap();
            run.hear(ticket, &outcome, number(&input["now"]) + 30);
            assert_eq!(run.last, Then::Resume);
            assert_eq!(run.plan.standing, Standing::Done);
        }
        "rs-06" | "rs-17" => {
            let mut run = Run::new(input);
            assert_eq!(run.late, number(&input["missed_seconds"]));
            assert_eq!(run.go(By::Patrol, input), None);
            compare(&run, expected);
            // 编辑点了另开一次，旧的那一条不动。
            let old = run.plan.clone();
            assert!(run.knock(By::Editor).is_some());
            assert_eq!(run.plan, old);
        }
        "rs-07" => {
            let (mut run, ticket) = holding(input);
            run.check(ticket, input);
            compare(&run, expected);
        }
        "rs-08" => {
            let (mut run, ticket) = holding(input);
            assert_eq!(run.check(ticket, input), Checked::Busy);
            assert_eq!(run.last, Then::CheckAgain);
            assert_eq!(run.plan.grace_until(), number(&expected["wait_until"]));
            compare(&run, expected);
            // 占用结束了再查一遍，才发。
            let mut free = input.clone();
            free["plan"]["login_or_upgrade_busy"] = json!(false);
            run.check(ticket, &free);
            assert_eq!(run.last, Then::Send);
        }
        "rs-09" => stale_triggering(input, expected),
        "rs-10" | "rs-11" => {
            let (mut run, ticket) = holding(input);
            run.check(ticket, input);
            run.hear(ticket, &answered(input, expected), number(&input["now"]));
            let refusal = Kind::WindowExhausted;
            assert_eq!(run.last, Then::Halt(GapWhy::Refused { refusal }));
            if id.starts_with("rs-10") {
                assert_eq!(run.probes, 1);
                assert_eq!(run.path, ["触发中（p2）", "已排程"]);
                assert_eq!(run.plan.resets_at, number(&expected["new_resets_at"]));
                assert_eq!(run.plan.continue_at(), number(&expected["new_continue_at"]));
                assert_eq!(
                    run.plan.rescheduled,
                    u32::from(is(&expected["rescheduled"]))
                );
                let idle = small(&expected["consecutive_no_progress_after"]);
                assert_eq!(run.plan.idle, idle);
            } else {
                compare(&run, expected);
            }
        }
        "rs-12" => {
            let mut run = Run::new(input);
            let ticket = run.go(By::Editor, input).unwrap();
            run.hear(ticket, &answered(input, expected), number(&input["now"]));
            compare(&run, expected);
            let shown = number(&expected["display_updated"]["resets_at"]);
            assert_eq!(run.plan.resets_at, shown);
        }
        "rs-13" => {
            let mut run = Run::new(input);
            assert_eq!(run.go(By::Timer, input), None);
            assert_eq!(run.last, Then::Nothing);
            compare(&run, expected);
        }
        "rs-14" => one_probe_for_two_tasks(input, expected),
        "rs-15" => {
            let (mut run, ticket) = holding(input);
            // 没有一条拿到完整的回执，这里用又被拒、改了期的那一种。
            let now = number(&input["now"]);
            let resets_at = Some(u64::try_from(now + 3600).unwrap());
            let shut = Outcome::Refused(Refusal::WindowExhausted { resets_at });
            run.hear(ticket, &shut, now);
            assert_eq!(run.path, ["触发中（p2）", "未能继续"]);
            let why = reason(&text(&expected["stop_reason"]));
            assert_eq!(run.plan.standing, Standing::Stopped(why));
            let idle = small(&expected["consecutive_no_progress_after"]);
            assert_eq!(run.plan.idle, idle);
            // 不会有第四次。
            run.late = 0;
            assert_eq!(run.go(By::Patrol, input), None);
        }
        _ => panic!("不知道怎么喂 {id}"),
    }
}

/// 只看那一次发送的三份：和发送记录自己的说法对一遍，再看挂着它的计划怎么走。
fn leftover_attempt(input: &Value, expected: &Value) {
    let stage: Stage = serde_json::from_value(input["stage_on_disk"].clone()).unwrap();
    let gone = is(&input["sender_is_gone"]);
    let after = format!("{:?}", after_restart(&stage, gone));
    let named = text(&expected["after_restart"]).replace('_', "");
    assert_eq!(after.to_lowercase(), named);
    let again = is(&expected["may_register"]);
    assert_eq!(may_register(Some(&stage), gone), again);

    let attempt: Attempt = serde_json::from_value(input["attempt"].clone()).unwrap();
    let heard = 1_787_180_000;
    let trying = Plan {
        standing: Standing::Triggering {
            process: attempt.process,
        },
        pool: "pool".into(),
        resets_at: heard + 3600,
        since: heard,
        rescheduled: 0,
        idle: 0,
    };
    let event = Event::TakeOver {
        gone,
        probe: Some(&stage),
        received_at: heard + 3700,
        wanted: true,
        left: false,
        switch_on: true,
    };
    let Write::Update(next) = step(Some(&trying), ME, &event).write else {
        panic!("计划还停在“触发中”");
    };
    let expected = match &stage {
        Stage::Registered => PlanState::Scheduled,
        Stage::MaybeSent => PlanState::Stopped,
        _ => PlanState::Done,
    };
    assert_eq!(next.standing.state(), expected);
}

fn stale_triggering(input: &Value, expected: &Value) {
    let old = &input["associated_attempt"];
    let stage: Stage = serde_json::from_value(old["stage_on_disk"].clone()).unwrap();
    let left = input["pending_items"].as_array().unwrap();
    let take_over = |left| Event::TakeOver {
        gone: is(&old["sender_is_gone"]),
        probe: Some(&stage),
        received_at: 0,
        wanted: true,
        left,
        switch_on: true,
    };
    let mut run = Run::new(input);
    // 旧进程的凭条拿不到，它那份“触发中”也不能拿来接着抢。
    assert_eq!(run.knock(By::Timer), None);
    assert_eq!(run.knock(By::Editor), None);
    run.meet(take_over(!left.is_empty()));
    assert_eq!(run.path, ["触发中（p1）", "已排程"]);
    assert_eq!(
        run.path,
        serde_json::from_value::<Vec<String>>(expected["plan_transition"].clone(),).unwrap()
    );
    let probes = expected["probes_with_stale_claim"].as_u64();
    assert_eq!(Some(run.probes), probes);
    assert!(!may_register(Some(&stage), true), "那一条绝不重发");
    // 重新抢、重新查，换别的那一条去试。
    run.go(By::Timer, input).unwrap();
    assert_eq!((run.last.clone(), run.probes), (Then::Send, 1));
    items(input, expected);

    let mut none = Run::new(input);
    none.meet(take_over(false));
    let stopped = Standing::Stopped(PlanStopped::ResultUnknown);
    assert_eq!(none.plan.standing, stopped);
}

fn one_probe_for_two_tasks(input: &Value, expected: &Value) {
    let now = number(&input["now"]);
    let pool = text(&input["quota_pool_id"]);
    let mut names = Vec::new();
    let mut runs = Vec::new();
    let mut claims = Vec::new();
    for task in input["tasks"].as_array().unwrap() {
        assert_eq!(task["plan_state"], "已排程");
        let resets_at = number(&task["continue_at"]) - 60;
        let plan = Plan {
            standing: Standing::Scheduled,
            pool: pool.clone(),
            resets_at,
            since: resets_at - 3600,
            rescheduled: 0,
            idle: 0,
        };
        let started = Now {
            wall: now,
            steady: 0,
        };
        let mut run = Run {
            late: Countdown::start(&plan, started).late(0),
            path: Vec::new(),
            probes: 0,
            last: Then::Nothing,
            plan,
        };
        let ticket = run.knock(By::Patrol).unwrap();
        let queue = small(&task["queue_position"]);
        claims.push(Claim {
            // 排得越后，号越小：不看队序、照号挑，下面就红。
            task: format!("{:032x}", 9 - queue).parse::<TaskId>().unwrap(),
            ticket,
            queue,
        });
        names.push(text(&task["task"]));
        runs.push(run);
    }
    let replies = pick(None, &claims);
    let chosen = replies.iter().position(|one| *one == Reply::Go).unwrap();
    assert_eq!(names[chosen], text(&expected["probe_owner"]));
    let going = replies.iter().filter(|one| **one == Reply::Go).count();
    assert_eq!(Some(going as u64), expected["probes"].as_u64());
    let with = claims[chosen].task;
    assert_eq!(replies[1 - chosen], Reply::Share { with });
    assert!(text(&expected["waiting_task"]).starts_with(&names[1 - chosen]));
    // 一条探通，两个都接上。
    let answer = json!({ "kind": "completed", "text": "好", "model": "m-1" });
    let outcome = serde_json::from_value(answer).unwrap();
    for (run, claim) in runs.iter_mut().zip(&claims) {
        run.hear(claim.ticket, &outcome, now + 30);
        assert_eq!(run.last, Then::Resume);
    }
}

const NOW: u64 = 1_787_191_300;

/// 两个账号，各是一份额度。
fn two_accounts() -> RotationPool {
    let member = |account: &str| Member {
        account: account.into(),
        same: Same {
            provider: "provider".into(),
            site: "cn".into(),
            recipient: "org".into(),
            deployment: "m-1".into(),
            billing: "bundle".into(),
        },
        quota_pool_id: Some(PoolId(format!("quota-{account}"))),
    };
    RotationPool::new(vec![member("a"), member("b")]).unwrap()
}

fn shut(after: u64) -> Refusal {
    Refusal::WindowExhausted {
        resets_at: Some(NOW + after),
    }
}

/// 平常的一条被拒，两个账号都用尽了，照 [`Ending::pool`] 说的填。
fn refused_everywhere(
    plan: Option<&Plan>,
    pool: &RotationPool,
    account: &str,
    last: Refusal,
    cooling: &mut Cooling,
) -> Write {
    let mut recovery = Recovery::new(pool);
    let Step::Stop(exhausted) = recovery.after(account, &last, cooling, NOW) else {
        panic!("还有可换的");
    };
    let StopReason::AllExhausted { resets_at } = exhausted else {
        panic!("没有全用尽");
    };
    let first = pool.pick(account, cooling, resets_at.unwrap()).unwrap();
    let owner = pool_of(pool, first);
    let ending = Ending {
        outcome: &Outcome::Refused(last),
        pool: &owner,
        exhausted: Some(exhausted),
        received_at: i64::try_from(NOW).unwrap(),
    };
    let event = Event::Refused {
        ending,
        wanted: true,
        switch_on: true,
    };
    step(plan, ME, &event).write
}

fn pool_of(pool: &RotationPool, account: &str) -> String {
    let member = pool.members().iter().find(|one| one.account == account);
    member.unwrap().quota_pool_id.clone().unwrap().0
}

/// 两个账号先后用尽：排的是最早的那个时间，池也写那一个的，不写最后被拒的那个。不然两个任务等的是同一个账号，
/// 拿的却是两把锁，到点各发一条。
#[test]
fn a_real_pool_hands_over_its_earliest_reset() {
    let pool = two_accounts();
    for last in [shut(7200), Refusal::BalanceExhausted] {
        let mut cooling = Cooling::default();
        let first = Recovery::new(&pool).after("a", &shut(3600), &mut cooling, NOW);
        assert_eq!(first, Step::SwitchTo("b".into()));
        // 一个任务最后被拒的是 b，另一个任务路上那一条被拒的是 a。
        for (account, refusal) in [("b", last), ("a", shut(3600))] {
            let write = refused_everywhere(None, &pool, account, refusal, &mut cooling);
            let Write::Insert(plan) = write else {
                panic!("没有排上");
            };
            assert_eq!(plan.resets_at, i64::try_from(NOW).unwrap() + 3600);
            assert_eq!(plan.standing, Standing::Scheduled);
            assert_eq!(plan.pool, "quota-a", "{account} 最后被拒");
            // 到点能用的就是它。
            let next = pool.pick("b", &cooling, NOW + 3600).unwrap();
            assert_eq!(pool_of(&pool, next), plan.pool);
        }
    }
}

/// 排好了等 a，a 又说还要更久，b 先空出来：改等 b。照旧的时间去试，一个能用的账号也没有。
#[test]
fn a_plan_follows_the_account_that_frees_up_first() {
    let pool = two_accounts();
    let mut cooling = Cooling::default();
    Recovery::new(&pool).after("a", &shut(3600), &mut cooling, NOW);
    let write = refused_everywhere(None, &pool, "b", shut(7200), &mut cooling);
    let Write::Insert(plan) = write else {
        panic!("没有排上");
    };
    let write = refused_everywhere(Some(&plan), &pool, "a", shut(9000), &mut cooling);
    let Write::Update(plan) = write else {
        panic!("没有改");
    };
    let at = i64::try_from(NOW).unwrap() + 7200;
    assert_eq!((plan.pool.as_str(), plan.resets_at), ("quota-b", at));
}
