//! 盯住会出事的地方：多发、早发、重发、把稿件交给没证明过的客户端。时间全是给定的，不睡。

use std::time::Duration;

use ai7_model::{
    cli::OfficialClient,
    send::{Answer, Attempt, Outcome, Refusal, SendKey, Text, UnknownReason},
};

use super::*;

const NOW: Duration = Duration::from_secs(1_000_000);

fn secs(n: u64) -> Duration {
    Duration::from_secs(n)
}

fn direct(model: &str) -> Lane {
    Lane {
        track: Track::Direct,
        provider: "provider".into(),
        site: "site".into(),
        account: "pool".into(),
        model: model.into(),
    }
}

fn client(client: OfficialClient, login: &str, model: &str) -> Lane {
    Lane {
        track: Track::Client(client),
        account: login.into(),
        ..direct(model)
    }
}

fn attempt(number: u32) -> Attempt {
    Attempt {
        key: SendKey("k".into()),
        step: "s".into(),
        process: "p".into(),
        number,
    }
}

fn answer() -> Answer {
    Answer {
        text: Text("好".into()),
        model: None,
    }
}

fn done() -> Outcome {
    Outcome::Completed(answer())
}

fn limited(wait_seconds: Option<u64>) -> Outcome {
    Outcome::Refused(Refusal::RateLimited { wait_seconds })
}

fn unknown(reason: UnknownReason) -> Outcome {
    Outcome::Refused(Refusal::Unknown { reason })
}

fn status(status: u16) -> Outcome {
    unknown(UnknownReason::OtherRefusal {
        status: Some(status),
    })
}

/// 发一条，马上按这个结局交回。
fn once(gate: &Gate, lane: &Lane, outcome: &Outcome, now: Duration) -> Next {
    let permit = gate.acquire(lane, now).unwrap();
    permit.settle(&attempt(1), outcome, now)
}

/// 这一道现在最多能同时拿几张。拿完就还。
fn room(gate: &Gate, lane: &Lane, now: Duration) -> usize {
    std::iter::from_fn(|| gate.acquire(lane, now).ok())
        .take(10)
        .collect::<Vec<_>>()
        .len()
}

#[test]
fn a_lane_starts_at_two_and_the_program_stops_at_four() {
    let gate = Gate::new();
    let held: Vec<_> = ["a", "a", "b", "b"]
        .into_iter()
        .map(|model| gate.acquire(&direct(model), NOW).unwrap())
        .collect();
    assert_eq!(
        gate.acquire(&direct("a"), NOW).unwrap_err(),
        Blocked::LaneFull
    );
    assert_eq!(
        gate.acquire(&direct("c"), NOW).unwrap_err(),
        Blocked::GlobalFull
    );
    // 丢掉放行条（取消、任务被丢弃）要把位置让出来。
    drop(held);
    assert_eq!(room(&gate, &direct("c"), NOW), 2);
}

#[test]
fn smooth_sends_add_one_after_twice_the_limit() {
    let gate = Gate::new();
    let lane = direct("a");
    for _ in 0..3 {
        once(&gate, &lane, &done(), NOW);
    }
    assert_eq!(room(&gate, &lane, NOW), 2);
    once(&gate, &lane, &done(), NOW);
    assert_eq!(room(&gate, &lane, NOW), 3);
    for _ in 0..40 {
        once(&gate, &lane, &done(), NOW);
    }
    assert_eq!(room(&gate, &lane, NOW), 4);
}

#[test]
fn an_interruption_restarts_the_count() {
    let gate = Gate::new();
    let lane = direct("a");
    for _ in 0..3 {
        once(&gate, &lane, &done(), NOW);
    }
    once(&gate, &lane, &unknown(UnknownReason::Malformed), NOW);
    once(&gate, &lane, &done(), NOW);
    assert_eq!(room(&gate, &lane, NOW), 2);
}

fn grown(gate: &Gate, lane: &Lane) {
    for _ in 0..40 {
        once(gate, lane, &done(), NOW);
    }
}

#[test]
fn one_wave_of_rate_limits_halves_once_and_cools_the_whole_lane() {
    let gate = Gate::new();
    let lane = direct("a");
    grown(&gate, &lane);
    let wave: Vec<_> = (0..4).map(|_| gate.acquire(&lane, NOW).unwrap()).collect();
    for permit in wave {
        permit.settle(&attempt(1), &limited(Some(10)), NOW);
    }
    let Blocked::Cooling { until } = gate.acquire(&lane, NOW + secs(9)).unwrap_err() else {
        panic!("整道都该停着");
    };
    assert_eq!(room(&gate, &lane, until), 2);
    // 下一波再被限流，才再减，最低 1。
    once(&gate, &lane, &limited(Some(10)), until);
    once(&gate, &lane, &limited(Some(10)), until + secs(20));
    assert_eq!(room(&gate, &lane, until + secs(40)), 1);
    // 别的道不受影响。
    assert_eq!(room(&gate, &direct("b"), NOW), 2);
}

#[test]
fn the_wait_is_never_shorter_than_the_provider_asked() {
    // (服务商给的秒数, 最早, 最晚)
    for (wait, least, most) in [
        (Some(1), secs(1), Duration::from_millis(1_100)),
        (Some(120), secs(120), secs(125)),
        (None, secs(2), secs(16)),
    ] {
        for _ in 0..200 {
            let next = once(&Gate::new(), &direct("a"), &limited(wait), NOW);
            let Next::RetryAt(at) = next else {
                panic!("{next:?}");
            };
            assert!(at >= NOW + least && at <= NOW + most, "{wait:?} {at:?}");
        }
    }
}

#[test]
fn only_one_automatic_retry_and_only_for_short_waits() {
    let gate = Gate::new();
    let permit = gate.acquire(&direct("a"), NOW).unwrap();
    assert_eq!(
        permit.settle(&attempt(2), &limited(Some(1)), NOW),
        Next::Suspend
    );
    // 超过 120 秒不算短时：排到那个时刻，之前不发。
    let lane = direct("b");
    let next = once(&gate, &lane, &limited(Some(121)), NOW);
    let Next::ScheduleAt(at) = next else {
        panic!("{next:?}");
    };
    assert!(at >= NOW + secs(121));
    assert_eq!(
        gate.acquire(&lane, NOW + secs(120)).unwrap_err(),
        Blocked::Cooling { until: at }
    );
}

#[test]
fn an_unknown_result_is_never_sent_again() {
    for reason in [
        UnknownReason::NotConnected,
        UnknownReason::NoEnding,
        UnknownReason::TotalTimeout,
        UnknownReason::AbnormalExit,
        UnknownReason::WrongModel,
        UnknownReason::OtherRefusal { status: Some(500) },
    ] {
        let next = once(&Gate::new(), &direct("a"), &unknown(reason), NOW);
        assert_eq!(next, Next::Never, "{reason:?}");
    }
}

#[test]
fn the_other_refusals_follow_their_class() {
    let next = |refusal| once(&Gate::new(), &direct("a"), &Outcome::Refused(refusal), NOW);
    assert_eq!(next(Refusal::ContextTooLong), Next::LessInput);
    assert_eq!(
        next(Refusal::Truncated { partial: answer() }),
        Next::MissingPartOnly
    );
    assert_eq!(next(Refusal::BalanceExhausted), Next::NextPoolOrPause);
    assert_eq!(
        next(Refusal::WindowExhausted { resets_at: None }),
        Next::WaitForEditor
    );
    assert_eq!(
        next(Refusal::WindowExhausted {
            resets_at: Some(2_000_000)
        }),
        Next::ScheduleAt(secs(2_000_000))
    );
}

#[test]
fn a_used_up_window_holds_the_lane_until_it_resets() {
    let gate = Gate::new();
    let lane = direct("a");
    let reset = NOW + secs(3_600);
    let refusal = Refusal::WindowExhausted {
        resets_at: Some(reset.as_secs()),
    };
    once(&gate, &lane, &Outcome::Refused(refusal), NOW);
    assert_eq!(
        gate.acquire(&lane, reset - secs(1)).unwrap_err(),
        Blocked::Cooling { until: reset }
    );
    assert_eq!(room(&gate, &lane, reset), 1);
    once(&gate, &lane, &done(), reset);
    assert_eq!(room(&gate, &lane, reset), 2);
}

#[test]
fn what_only_the_editor_can_fix_stops_the_lane_at_once() {
    for outcome in [
        status(401),
        status(403),
        status(404),
        status(402),
        unknown(UnknownReason::ClientSaysLimit),
        Outcome::Refused(Refusal::BalanceExhausted),
        Outcome::Refused(Refusal::WindowExhausted { resets_at: None }),
    ] {
        let gate = Gate::new();
        let lane = direct("a");
        let other = gate.acquire(&lane, NOW).unwrap();
        once(&gate, &lane, &outcome, NOW);
        // 停着的道不设半开，晚到的成功也解不开。
        other.settle(&attempt(1), &done(), NOW);
        assert_eq!(
            gate.acquire(&lane, NOW + secs(86_400)).unwrap_err(),
            Blocked::Halted,
            "{outcome:?}"
        );
        gate.resume(&lane);
        assert_eq!(room(&gate, &lane, NOW), 1);
        once(&gate, &lane, &done(), NOW);
        assert_eq!(room(&gate, &lane, NOW), 2);
    }
}

/// 冷却到什么时候。没在冷却就是空的。
fn cooling(gate: &Gate, lane: &Lane, now: Duration) -> Option<Duration> {
    match gate.acquire(lane, now) {
        Err(Blocked::Cooling { until }) => Some(until),
        _ => None,
    }
}

#[test]
fn three_server_failures_within_five_minutes_open_the_breaker() {
    let gate = Gate::new();
    let lane = direct("a");
    for (at, outcome) in [
        (0, status(500)),
        (100, unknown(UnknownReason::NotConnected)),
        // 离第一次超过 5 分钟，不算连续三次。
        (301, unknown(UnknownReason::SilenceTimeout)),
    ] {
        once(&gate, &lane, &outcome, NOW + secs(at));
    }
    assert_eq!(cooling(&gate, &lane, NOW + secs(301)), None);
    // 中间成功一次，重新数。
    once(&gate, &lane, &done(), NOW + secs(302));
    once(&gate, &lane, &status(502), NOW + secs(303));
    once(&gate, &lane, &status(502), NOW + secs(304));
    assert_eq!(cooling(&gate, &lane, NOW + secs(304)), None);
    once(&gate, &lane, &status(502), NOW + secs(305));
    assert_eq!(
        cooling(&gate, &lane, NOW + secs(305)),
        Some(NOW + secs(335))
    );
}

#[test]
fn a_half_open_lane_probes_one_at_a_time_and_backs_off_further() {
    let gate = Gate::new();
    let lane = direct("a");
    grown(&gate, &lane);
    // 同一波四条一起失败，只算打开一次。
    let wave: Vec<_> = (0..4).map(|_| gate.acquire(&lane, NOW).unwrap()).collect();
    for permit in wave {
        assert_eq!(permit.settle(&attempt(1), &status(500), NOW), Next::Never);
    }
    let mut now = NOW;
    let probes = [
        (30, 60, Next::Never),
        (60, 120, Next::Never),
        // 已经打开三次，再不成功就停这一支。
        (120, 240, Next::StopBranch),
        (240, 480, Next::StopBranch),
        (480, 600, Next::StopBranch),
        (600, 600, Next::StopBranch),
    ];
    for (wait, then, verdict) in probes {
        assert_eq!(cooling(&gate, &lane, now), Some(now + secs(wait)));
        now += secs(wait);
        let probe = gate.acquire(&lane, now).unwrap();
        assert_eq!(gate.acquire(&lane, now).unwrap_err(), Blocked::LaneFull);
        assert_eq!(probe.settle(&attempt(1), &status(500), now), verdict);
        assert_eq!(cooling(&gate, &lane, now), Some(now + secs(then)));
    }
    now += secs(600);
    once(&gate, &lane, &done(), now);
    assert!(room(&gate, &lane, now) > 1);
    // 好了以后从头数。
    once(&gate, &lane, &status(500), now);
    assert_eq!(cooling(&gate, &lane, now), None);
}

#[test]
fn an_overloaded_or_throttled_reply_lowers_the_limit() {
    for code in [429, 503, 529] {
        let gate = Gate::new();
        let lane = direct("a");
        once(&gate, &lane, &status(code), NOW);
        let at = if code == 429 {
            let until = cooling(&gate, &lane, NOW).unwrap();
            assert!((NOW + secs(2)..=NOW + secs(16)).contains(&until));
            until
        } else {
            NOW
        };
        assert_eq!(room(&gate, &lane, at), 1, "{code}");
    }
    let gate = Gate::new();
    once(&gate, &direct("a"), &status(500), NOW);
    assert_eq!(room(&gate, &direct("a"), NOW), 2);
}

#[test]
fn no_official_client_gets_the_manuscript() {
    let gate = Gate::new();
    for one in [
        OfficialClient::Claude,
        OfficialClient::Codex,
        OfficialClient::Agy,
    ] {
        assert!(!may_receive_manuscript(one));
        assert_eq!(
            gate.acquire(&client(one, "login", "m"), NOW).unwrap_err(),
            Blocked::ClientNotProven
        );
    }
}

/// 只给测试用：假装三家都证明过了，好验并发。
fn all_proven() -> Gate {
    Gate::trusting(&[
        OfficialClient::Claude,
        OfficialClient::Codex,
        OfficialClient::Agy,
    ])
}

#[test]
fn a_client_login_runs_one_at_a_time_across_models() {
    let gate = all_proven();
    let claude = |login, model| client(OfficialClient::Claude, login, model);
    let held = gate.acquire(&claude("one", "m"), NOW).unwrap();
    assert_eq!(
        gate.acquire(&claude("one", "m"), NOW).unwrap_err(),
        Blocked::LaneFull
    );
    assert_eq!(
        gate.acquire(&claude("one", "n"), NOW).unwrap_err(),
        Blocked::LoginBusy
    );
    // 另一个登录、另一家各算各的。
    let _other = gate.acquire(&claude("two", "m"), NOW).unwrap();
    let _codex = gate
        .acquire(&client(OfficialClient::Codex, "one", "m"), NOW)
        .unwrap();
    // 再顺利也不涨。
    drop(held);
    for _ in 0..10 {
        once(&gate, &claude("one", "m"), &done(), NOW);
    }
    assert_eq!(room(&gate, &claude("one", "m"), NOW), 1);
}
#[test]
fn unknown_429_cools_everyone_and_never_retries() {
    let gate = Gate::new();
    let lane = direct("a");
    let a = gate.acquire(&lane, NOW).unwrap();
    let b = gate.acquire(&lane, NOW).unwrap();
    assert_eq!(
        a.settle_noted(&attempt(1), &status(429), NOW, Some(90)),
        Next::Never
    );
    assert_eq!(
        b.settle_noted(&attempt(1), &status(429), NOW, Some(5)),
        Next::Never
    );
    assert!(cooling(&gate, &lane, NOW).unwrap() >= NOW + secs(90));
    gate.resume(&lane);
    assert_eq!(cooling(&gate, &lane, NOW), None);
    assert_eq!(room(&gate, &lane, NOW), 1);
    once(&gate, &lane, &done(), NOW);
    assert_eq!(room(&gate, &lane, NOW), 2);
}

#[test]
fn a_wait_over_31_days_on_an_unknown_429_uses_default_backoff() {
    let gate = Gate::new();
    let lane = direct("a");
    gate.acquire(&lane, NOW)
        .unwrap()
        .settle_noted(&attempt(1), &status(429), NOW, Some(u64::MAX));
    let until = cooling(&gate, &lane, NOW).unwrap();
    assert!((NOW + secs(2)..=NOW + secs(16)).contains(&until));
}
#[test]
fn slow_timeouts_and_overloads_open_the_breaker() {
    for reason in [
        UnknownReason::TotalTimeout,
        UnknownReason::SilenceTimeout,
        UnknownReason::FirstByteTimeout,
        UnknownReason::OtherRefusal { status: Some(503) },
        UnknownReason::OtherRefusal { status: Some(529) },
    ] {
        let gate = Gate::new();
        let lane = direct("a");
        let gap = if matches!(reason, UnknownReason::OtherRefusal { .. }) {
            10
        } else {
            610
        };
        for i in 0..3 {
            once(&gate, &lane, &unknown(reason), NOW + secs(i * gap));
        }
        let at = NOW + secs(2 * gap);
        assert_eq!(cooling(&gate, &lane, at), Some(at + secs(30)));
        assert_eq!(cooling(&gate, &lane, at - secs(100)), Some(at - secs(70)));
    }
}

#[test]
fn a_reset_more_than_thirty_one_days_away_needs_the_editor() {
    let lane = direct("a");
    let gate = Gate::new();
    let reset = NOW + secs(31 * 86400 + 1);
    assert_eq!(
        once(
            &gate,
            &lane,
            &Outcome::Refused(Refusal::WindowExhausted {
                resets_at: Some(reset.as_secs())
            }),
            NOW
        ),
        Next::WaitForEditor
    );
    assert_eq!(gate.acquire(&lane, reset).unwrap_err(), Blocked::Halted);
}
