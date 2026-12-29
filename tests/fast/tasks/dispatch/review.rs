use super::*;
mod fourth;
use ai7_protocol::{ids::AttemptId, work::terms::Artifact};
use ai7_runtime::guard::Answered;
use ai7_tasks::engine::{self, Delivery};

fn take(d: &Desk, at: i64) -> Option<String> {
    Engine::using_clock(d.machine.shelf().library(), d.process, &|| {
        Duration::from_secs(at as u64)
    })
    .pick(&d.store())
    .unwrap()
}
fn reset(d: &mut Desk) -> engine::Restart {
    d.restart();
    let process = d.process;
    d.write(move |w| engine::restart(w, process))
}
fn collect(d: &Desk, p: &Piece, l: &Through, id: AttemptId) -> Delivery {
    let (p, l, now) = (p.clone(), l.clone(), d.now());
    d.write(move |w| {
        engine::deliver_list(w, &p, &l, &now, id, Artifact::FindingList, |item| {
            serde_json::from_value(item.clone()).ok()
        })
    })
}
fn attempt(r: Dispatch) -> AttemptId {
    let Dispatch::Sent { attempt, .. } = r else {
        panic!("{r:?}")
    };
    attempt
}

#[tokio::test]
async fn picked_or_awaiting_a_format_retry_is_claimable_after_restart() {
    for malformed in [false, true] {
        let mut d = Desk::new();
        let l = through("m-1");
        let p = d.whole(&d.open_with(1, &[&l]));
        let calls = Arc::new(AtomicUsize::new(0));
        d.sql("UPDATE run_steps SET state='ready'");
        let picked = take(&d, 100).unwrap();
        if malformed {
            let e = Engine::new(d.machine.shelf().library(), d.process);
            let id = attempt(
                run(
                    &e,
                    &d,
                    p.clone(),
                    &l,
                    fake(200, &SUCCESS.replace("[]", "["), &calls),
                )
                .await,
            );
            assert_eq!(collect(&d, &p, &l, id), Delivery::AskAgain);
        }
        let r = reset(&mut d);
        assert!(r.collect.is_empty());
        assert_eq!(take(&d, 100), Some(picked));
        let e = Engine::new(d.machine.shelf().library(), d.process);
        let id = attempt(run(&e, &d, p.clone(), &l, fake(200, SUCCESS, &calls)).await);
        assert_eq!(collect(&d, &p, &l, id), Delivery::Done);
        assert_eq!(calls.load(Ordering::SeqCst), 1 + usize::from(malformed));
        assert_eq!(
            d.count("SELECT count(*) FROM attempts"),
            1 + i64::from(malformed)
        );
        assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
    }
}

#[tokio::test]
async fn pick_follows_clock_rollback() {
    let d = Desk::new();
    let l = through("m-1");
    let p = d.whole(&d.open_with(1, &[&l]));
    let calls = Arc::new(AtomicUsize::new(0));
    let clock = std::sync::atomic::AtomicU64::new(1_000_000);
    let tick = || Duration::from_secs(clock.load(Ordering::SeqCst));
    let e = Engine::using_clock(d.machine.shelf().library(), d.process, &tick);
    let first = fake_with_header(
        429,
        r#"{"error":{"code":"slow_down"}}"#,
        "retry-after: 30\r\n",
        &calls,
    );
    let got = timed(&e, &d, &p, &l, first, 1_000_000).await.unwrap();
    assert!(matches!(
        got,
        Dispatch::Sent {
            next: Next::RetryAt(_),
            ..
        }
    ));
    clock.store(990000, Ordering::SeqCst);
    assert!(e.pick(&d.store()).unwrap().is_none());
    clock.store(990040, Ordering::SeqCst);
    assert!(e.pick(&d.store()).unwrap().is_some());
    let id = attempt(
        timed(&e, &d, &p, &l, fake(200, SUCCESS, &calls), 990040)
            .await
            .unwrap(),
    );
    assert_eq!(collect(&d, &p, &l, id), Delivery::Done);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
}

#[test]
fn registered_owner_cancelled_releases_the_other_task_now() {
    let d = Desk::new();
    let l = through("m-1");
    let a = d.whole(&d.open(1));
    let b = d.whole(&d.open(1));
    let ticket = crate::tasks::desk::go(d.register(&a, &l));
    assert!(matches!(d.register(&b, &l), Answered::Wait { .. }));
    let task = a.order.task;
    d.write(move |w| engine::cancel(w, task));
    assert!(
        ticket
            .depart(&d.store(), &l, &crate::tasks::desk::request(), 0)
            .is_err()
    );
    assert!(
        take(&d, 100)
            .unwrap()
            .starts_with(&b.order.task.to_string())
    );
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='cancelled'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='maybe_sent'"),
        0
    );
}

#[test]
fn sleeping_subscriber_also_sees_unknown_on_restart() {
    use ai7_protocol::work::status::SendOutcome;
    let mut d = Desk::new();
    let l = through("m-1");
    let a = d.whole(&d.open(1));
    let b = d.whole(&d.open(1));
    let id = d.send(&a, &l).attempt();
    assert!(matches!(d.register(&b, &l), Answered::Wait { .. }));
    d.receive(id, crate::tasks::desk::receipt(SendOutcome::RateLimited));
    d.sql("UPDATE run_steps SET state='held',not_before=130");
    let first = take(&d, 140).unwrap();
    let _sent = d.send(
        if first.starts_with(&a.order.task.to_string()) {
            &a
        } else {
            &b
        },
        &l,
    );
    let r = reset(&mut d);
    assert_eq!(r.unknown, 2);
    assert!(r.held.is_empty());
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='unknown'"),
        2
    );
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 0);
}

#[tokio::test]
async fn rejected_claims_are_not_lost_by_a_restart() {
    for reason in [
        Blocked::LaneFull,
        Blocked::GlobalFull,
        Blocked::Cooling {
            until: Duration::ZERO,
        },
    ] {
        let mut d = Desk::new();
        let mut lanes = vec![through("m-1"); 5];
        if reason == Blocked::GlobalFull {
            for (i, l) in lanes.iter_mut().enumerate() {
                l.pool = format!("bucket-{i}");
            }
        }
        let target = lanes[4].clone();
        let p = d.whole(&d.open_with(1, &[&target]));
        let calls = Arc::new(AtomicUsize::new(0));
        let clock = std::sync::atomic::AtomicU64::new(1000);
        let tick = || Duration::from_secs(clock.load(Ordering::SeqCst));
        let e = Engine::using_clock(d.machine.shelf().library(), d.process, &tick);
        d.sql("UPDATE run_steps SET state='ready'");
        let picked = take(&d, 1000).unwrap();
        let mut work = Vec::new();
        let mut requests = Vec::new();
        let count = match reason {
            Blocked::GlobalFull => 4,
            Blocked::LaneFull => 2,
            _ => 1,
        };
        for (i, l) in lanes.iter().take(count).enumerate() {
            let mut other = d.whole(&d.open_with(1, &[l]));
            other.spans[0].from.paragraph = other.draft[i].id;
            other.spans[0].to.paragraph = other.draft[i].id;
            work.push(other);
        }
        for (other, l) in work.iter().zip(&lanes) {
            if matches!(reason, Blocked::Cooling { .. }) {
                let other_calls = Arc::new(AtomicUsize::new(0));
                let http = fake_with_header(
                    429,
                    r#"{"error":{"code":"slow_down"}}"#,
                    "retry-after: 10\r\n",
                    &other_calls,
                );
                let got = timed(&e, &d, other, l, http, 1000).await.unwrap();
                assert!(matches!(
                    got,
                    Dispatch::Sent {
                        next: Next::RetryAt(_),
                        ..
                    }
                ));
                assert_eq!(other_calls.load(Ordering::SeqCst), 1);
                let task = other.order.task;
                d.write(move |w| engine::cancel(w, task));
            } else {
                let listener = ai7_tests::local_listener();
                listener.set_nonblocking(true).unwrap();
                let mut req = request();
                req.endpoint = ConfirmedAddress::confirm(&format!(
                    "http://{}/v1",
                    listener.local_addr().unwrap()
                ))
                .unwrap();
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                let mut f = Box::pin(timed(&e, &d, other, l, http::prepare(req).unwrap(), 1000));
                let socket =
                    tokio::select! {r=&mut f=>panic!("{r:?}"),s=listener.accept()=>s.unwrap().0};
                requests.push((f, socket));
            }
        }
        let got = timed(&e, &d, &p, &target, http::prepare(request()).unwrap(), 1000)
            .await
            .unwrap();
        let Dispatch::Blocked(actual) = got else {
            panic!("{got:?}")
        };
        assert_eq!(
            std::mem::discriminant(&reason),
            std::mem::discriminant(&actual)
        );
        drop(requests);
        drop(e);
        reset(&mut d);
        clock.store(1040, Ordering::SeqCst);
        assert_eq!(take(&d, 1040), Some(picked));
        let e = Engine::using_clock(d.machine.shelf().library(), d.process, &tick);
        let id = attempt(
            timed(&e, &d, &p, &target, fake(200, SUCCESS, &calls), 1040)
                .await
                .unwrap(),
        );
        assert_eq!(collect(&d, &p, &target, id), Delivery::Done);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(
            d.count("SELECT count(*) FROM attempts WHERE outcome='completed'"),
            1
        );
        assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
    }
}

fn list_receipt(d: &Desk, id: AttemptId, text: String, cut: bool) {
    use ai7_model::send::{Answer, Outcome, Refusal, Text};
    use ai7_protocol::work::status::SendOutcome;
    let a = Answer {
        text: Text(text),
        model: Some("m-1".into()),
    };
    let (result, kind) = if cut {
        (
            Outcome::Refused(Refusal::Truncated { partial: a }),
            SendOutcome::Truncated,
        )
    } else {
        (Outcome::Completed(a), SendOutcome::Completed)
    };
    let mut r = crate::tasks::desk::receipt(kind);
    r.text = serde_json::to_string(&result).unwrap();
    d.receive(id, r);
}

#[test]
fn both_list_subscribers_finish_once() {
    let d = Desk::new();
    let l = through("m-1");
    let a = d.whole(&d.open(1));
    let b = d.whole(&d.open(1));
    let id = d.send(&a, &l).attempt();
    assert!(matches!(d.register(&b, &l), Answered::Wait { .. }));
    list_receipt(&d, id, "[]".into(), false);
    for p in [&a, &b] {
        assert_eq!(collect(&d, p, &l, id), Delivery::Done);
    }
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='done'"),
        2
    );
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
        1
    );
}

#[test]
fn both_list_subscribers_share_one_format_retry() {
    let d = Desk::new();
    let l = through("m-1");
    let a = d.whole(&d.open(1));
    let b = d.whole(&d.open(1));
    for (sender, other, want) in [(&a, &b, Delivery::AskAgain), (&b, &a, Delivery::Paused)] {
        let id = d.send(sender, &l).attempt();
        assert!(matches!(d.register(other, &l), Answered::Wait { .. }));
        list_receipt(&d, id, "[".into(), false);
        assert_eq!(collect(&d, sender, &l, id), want);
        assert_eq!(collect(&d, other, &l, id), want);
    }
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='parked'"),
        2
    );
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
        2
    );
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 0);
}

#[test]
fn list_rejects_one_item_without_losing_nine() {
    let d = Desk::new();
    let l = through("m-1");
    let a = d.whole(&d.open(1));
    let mut items = vec![serde_json::json!(a.spans[0]); 9];
    items.push(serde_json::Value::Null);
    let id = d.send(&a, &l).attempt();
    list_receipt(&d, id, serde_json::to_string(&items).unwrap(), false);
    let got = collect(&d, &a, &l, id);
    assert_eq!(got, Delivery::DoneWithGaps { rejected: 1 });
    assert_eq!(
        d.count("SELECT count(*) FROM artifacts WHERE json_array_length(body)=9"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM checkpoints WHERE json_extract(body,'$.rejected')=1"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
        1
    );
}

#[test]
fn fenced_list_and_fully_covered_cutoff_are_done() {
    for cut in [false, true] {
        let d = Desk::new();
        let l = through("m-1");
        let a = d.whole(&d.open(1));
        let item = serde_json::to_string(&a.spans[0]).unwrap();
        let id = d.send(&a, &l).attempt();
        list_receipt(
            &d,
            id,
            if cut {
                format!("[{item},")
            } else {
                format!("```json\n[{item}]\n```")
            },
            cut,
        );
        assert_eq!(collect(&d, &a, &l, id), Delivery::Done);
        assert_eq!(
            d.count("SELECT count(*) FROM run_steps WHERE state='done'"),
            1
        );
        assert_eq!(
            d.count("SELECT count(*) FROM artifacts WHERE json_array_length(body)=1"),
            1
        );
        assert_eq!(
            d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
            1
        );
    }
}

async fn without_confirmation(e: &Engine<'_>, d: &Desk, p: Piece, l: &Through) -> Dispatch {
    let http = http::prepare(request()).unwrap();
    let sending = Sending {
        request: http.digest(),
        sent: vec![],
        used: vec![],
    };
    e.send(&d.store(), p, l.clone(), sending, d.now(), http)
        .await
        .unwrap()
}

#[tokio::test]
async fn first_local_reuse_finishes_after_restart_without_confirmation() {
    let mut d = Desk::new();
    let l = through("m-1");
    let a = d.whole(&d.open_with(1, &[&l]));
    let id = d.send(&a, &l).attempt();
    list_receipt(&d, id, "[]".into(), false);
    let e = Engine::new(d.machine.shelf().library(), d.process);
    assert!(matches!(
        without_confirmation(&e, &d, a.clone(), &l).await,
        Dispatch::Local(Answered::Collect { .. })
    ));
    assert_eq!(collect(&d, &a, &l, id), Delivery::Done);
    drop(e);
    let b = d.whole(&d.open_with(1, &[&l]));
    assert!(matches!(d.register(&b, &l), Answered::Reuse { .. }));
    assert_eq!(reset(&mut d).ready.len(), 1);
    assert!(take(&d, 100).is_some());
    let e = Engine::new(d.machine.shelf().library(), d.process);
    assert!(matches!(
        without_confirmation(&e, &d, b, &l).await,
        Dispatch::Local(Answered::Reuse { .. })
    ));
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='done' AND result IS NOT NULL"),
        2
    );
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
}

fn routes(l: &Through) -> Vec<ai7_protocol::ops::tasks::TierRoute> {
    use ai7_protocol::ops::{marks::ModelTier, tasks::TierRoute};
    vec![TierRoute {
        tier: ModelTier::High,
        route: Some(l.route.clone()),
    }]
}

fn start_one(d: &Desk, e: &Engine<'_>, l: &Through, consent: Vec<AttemptId>) -> Piece {
    start_named(d, e, l, consent, false)
}
fn start_named(
    d: &Desk,
    e: &Engine<'_>,
    l: &Through,
    consent: Vec<AttemptId>,
    other: bool,
) -> Piece {
    use ai7_protocol::{
        ops::tasks::{TaskKind, TaskRequest},
        work::order::Need,
    };
    use ai7_runtime::gate::text_digest;
    let mut o = d.order();
    o.steps.retain(|s| s.id == "find");
    o.steps[0].takes.clear();
    if other {
        o.key.0.push_str("-second");
    }
    let root = engine::Start {
        kind: TaskKind::Scan,
        request: TaskRequest::Scan {
            asked: "合成专项".into(),
            chapters: vec![],
        },
        orders: vec![o.clone()],
        routes: routes(l),
        lines: vec![l.clone()],
        versions: vec![text_digest("技能版本")],
        bundle: None,
        resend: consent.clone(),
        rules: vec![text_digest("规则甲")],
        missing: vec![Need::ToolLoop],
        experience: Some(text_digest("经验甲")),
    };
    e.start(&d.store(), |_, _| Ok(root)).unwrap();
    let mut p = d.whole(&o);
    p.rules.insert(text_digest("规则甲"));
    p.agreed = consent;
    p
}

#[tokio::test]
async fn new_rules_cannot_replace_frozen_rules() {
    let d = Desk::new();
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let l = through("m-1");
    let mut p = start_one(&d, &e, &l, vec![]);
    assert_eq!(d.count("SELECT count(*) FROM tasks WHERE json_array_length(frozen,'$.rules')=1 AND json_array_length(frozen,'$.missing')=1 AND json_extract(frozen,'$.experience') IS NOT NULL"),1);
    p.rules = [ai7_runtime::gate::text_digest("规则乙")].into();
    let calls = Arc::new(AtomicUsize::new(0));
    let got = run(&e, &d, p, &l, fake(200, SUCCESS, &calls)).await;
    assert!(matches!(
        got,
        Dispatch::Paused(ai7_protocol::work::order::GapWhy::OutsideGrant {})
    ));
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 0);
}

#[tokio::test]
async fn editor_can_replace_the_binding_but_not_the_freeze() {
    let d = Desk::new();
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let a = through("m-1");
    let mut b = a.clone();
    b.credential += 1;
    let p = start_one(&d, &e, &a, vec![]);
    let task = p.order.task;
    let calls = Arc::new(AtomicUsize::new(0));
    let got = without_confirmation(&e, &d, p.clone(), &b).await;
    assert!(matches!(
        got,
        Dispatch::Paused(ai7_protocol::work::order::GapWhy::OutsideGrant {})
    ));
    let new = b.clone();
    assert!(d.write(move |w| engine::change_routes(
        w,
        task,
        &routes(&new),
        std::slice::from_ref(&new)
    )));
    assert_eq!(
        d.count("SELECT count(*) FROM tasks WHERE json_extract(frozen,'$.lines[0].credential')=1"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM task_events WHERE kind='routes' AND json_extract(detail,'$.lines[0].credential')=2"),1);
    assert!(e.pick(&d.store()).unwrap().is_some());
    let id = attempt(run(&e, &d, p.clone(), &b, fake(200, SUCCESS, &calls)).await);
    assert_eq!(collect(&d, &p, &b, id), Delivery::Done);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
        1
    );
}

#[tokio::test]
async fn wrong_model_stays_unknown_even_after_route_change() {
    let d = Desk::new();
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let a = through("m-1");
    let p = start_one(&d, &e, &a, vec![]);
    let task = p.order.task;
    let calls = Arc::new(AtomicUsize::new(0));
    let got = run(
        &e,
        &d,
        p.clone(),
        &a,
        fake(200, &SUCCESS.replace("m-1", "m-2"), &calls),
    )
    .await;
    assert!(
        matches!(
            got,
            Dispatch::Sent {
                next: Next::Never,
                ..
            }
        ),
        "{got:?}"
    );
    let b = through("m-1");
    assert!(!d.write(move |w| engine::change_routes(
        w,
        task,
        &routes(&b),
        std::slice::from_ref(&b)
    )));
    assert!(matches!(
        without_confirmation(&e, &d, p, &a).await,
        Dispatch::Blocked(Blocked::Halted)
    ));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE outcome='unknown'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM task_events WHERE kind='routes'"),
        0
    );
}

#[tokio::test]
async fn one_resend_requires_the_same_step_and_request_and_unused_consent() {
    use ai7_protocol::work::order::GapWhy;
    let d = Desk::new();
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let l = through("m-1");
    let p = start_one(&d, &e, &l, vec![]);
    let listener = ai7_tests::local_listener();
    let address =
        ConfirmedAddress::confirm(&format!("http://{}/v1", listener.local_addr().unwrap()))
            .unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let counted = calls.clone();
    std::thread::spawn(move || {
        for body in [SUCCESS.replace("m-1", "m-2"), SUCCESS.to_string()] {
            let (mut s, _) = listener.accept().unwrap();
            let mut bytes = [0u8; 8192];
            assert!(s.read(&mut bytes).unwrap() > 0);
            counted.fetch_add(1, Ordering::SeqCst);
            write!(
                s,
                "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    let ask = |changed: bool| {
        let mut r = request();
        r.endpoint = address.clone();
        if changed {
            r.text.push('改');
        }
        http::prepare(r).unwrap()
    };
    let id = attempt(run(&e, &d, p, &l, ask(false)).await);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE outcome='unknown'"),
        1
    );
    for other_step in [true, false] {
        let next = start_named(&d, &e, &l, vec![id], other_step);
        let got = run(&e, &d, next, &l, ask(!other_step)).await;
        assert!(
            matches!(got, Dispatch::Paused(GapWhy::OutsideGrant {})),
            "{got:?}"
        );
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let next = start_one(&d, &e, &l, vec![id]);
    let retry = attempt(run(&e, &d, next.clone(), &l, ask(false)).await);
    assert_eq!(collect(&d, &next, &l, retry), Delivery::Done);
    let again = start_one(&d, &e, &l, vec![id]);
    assert!(matches!(
        run(&e, &d, again, &l, ask(false)).await,
        Dispatch::Paused(GapWhy::OutsideGrant {})
    ));
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
    assert_eq!(d.count("SELECT count(*) FROM attempts_replaced"), 1);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
}

#[tokio::test]
async fn editor_may_select_a_different_account_for_a_ready_order() {
    let d = Desk::new();
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let a = through("m-1");
    let b = through("m-1");
    let p = start_one(&d, &e, &a, vec![]);
    let task = p.order.task;
    let new = b.clone();
    assert!(d.write(move |w| engine::change_routes(
        w,
        task,
        &routes(&new),
        std::slice::from_ref(&new)
    )));
    assert_eq!(d.count("SELECT count(*) FROM tasks WHERE json_extract(routes,'$[0].route.account')<>json_extract(frozen,'$.routes[0].route.account')"),1);
    let calls = Arc::new(AtomicUsize::new(0));
    let id = attempt(run(&e, &d, p.clone(), &b, fake(200, SUCCESS, &calls)).await);
    assert_eq!(collect(&d, &p, &b, id), Delivery::Done);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
        1
    );
}

#[tokio::test]
async fn separate_results_can_cover_one_new_order() {
    let d = Desk::new();
    let l = through("m-1");
    for first in [true, false] {
        let mut p = d.whole(&d.open(1));
        if first {
            p.spans[0].to.paragraph = p.draft[4].id;
        } else {
            p.spans[0].from.paragraph = p.draft[5].id;
        }
        let id = d.send(&p, &l).attempt();
        list_receipt(&d, id, "[]".into(), false);
        assert_eq!(collect(&d, &p, &l, id), Delivery::Done);
    }
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let p = d.whole(&d.open_with(1, &[&l]));
    let got = without_confirmation(&e, &d, p, &l).await;
    assert!(
        matches!(got, Dispatch::Local(Answered::Covered { .. })),
        "{got:?}"
    );
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='done'"),
        3
    );
    assert_eq!(
        d.count(
            "SELECT count(*) FROM checkpoints WHERE kind='covered' AND json_array_length(body)=2"
        ),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
        2
    );
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 2);
}

#[test]
fn changing_routes_cannot_overtake_a_registered_send() {
    let d = Desk::new();
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let a = through("m-1");
    let b = through("m-1");
    let p = start_one(&d, &e, &a, vec![]);
    let task = p.order.task;
    let ticket = crate::tasks::desk::go(d.register(&p, &a));
    assert!(!d.write(move |w| engine::change_routes(
        w,
        task,
        &routes(&b),
        std::slice::from_ref(&b)
    )));
    ticket.cancel(&d.store()).unwrap();
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='cancelled'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='maybe_sent'"),
        0
    );
    assert_eq!(
        d.count("SELECT count(*) FROM task_events WHERE kind='routes'"),
        0
    );
}
