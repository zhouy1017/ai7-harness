use super::*;
mod chain;
mod recovery;
use ai7_protocol::work::order::{Ending, Gap, GapWhy, OrderKey};
use ai7_runtime::gate::text_digest;
use std::sync::atomic::AtomicU64;

fn orders(d: &Desk, e: &Engine<'_>, l: &Through) -> Vec<Piece> {
    plan(d, e, l, Shape::Single)
}

enum Shape {
    Single,
    Linked,
    Normal,
}

fn plan(d: &Desk, e: &Engine<'_>, l: &Through, shape: Shape) -> Vec<Piece> {
    let o = d.order();
    let orders: Vec<_> = ["a", "b", "c"]
        .into_iter()
        .enumerate()
        .filter(|(_, key)| !matches!(shape, Shape::Normal) || *key != "b")
        .map(|(i, key)| {
            let mut next = o.clone();
            if !matches!(shape, Shape::Normal) || key != "a" {
                next.steps.retain(|s| {
                    s.id == "find" || (matches!(shape, Shape::Linked) && s.id == "save")
                });
                next.steps[0].takes.clear();
                if matches!(shape, Shape::Linked) {
                    next.steps[1].takes = vec!["find".into()];
                }
            }
            next.key = OrderKey(key.into());
            next.spans[0].from.paragraph = d.whole(&o).draft[i].id;
            next.spans[0].to.paragraph = d.whole(&o).draft[i].id;
            if i == 2 {
                next.depends_on = vec![OrderKey("a".into())];
            }
            next
        })
        .collect();
    start_orders(d, e, l, orders)
}

fn start_orders(
    d: &Desk,
    e: &Engine<'_>,
    l: &Through,
    orders: Vec<ai7_protocol::work::order::WorkOrder>,
) -> Vec<Piece> {
    use ai7_protocol::ops::tasks::{TaskKind, TaskRequest};
    let parts = orders.iter().map(|o| d.whole(o)).collect();
    let plan = engine::Start {
        kind: TaskKind::Scan,
        request: TaskRequest::Scan {
            asked: "合成".into(),
            chapters: vec![],
        },
        orders,
        routes: routes(l),
        lines: vec![l.clone()],
        versions: vec![text_digest("技能版本")],
        rules: vec![],
        missing: vec![],
        experience: None,
        bundle: None,
        resend: vec![],
    };
    e.start(&d.store(), |_, _| Ok(plan)).unwrap();
    parts
}

// 本地算子替身只交付实际领到的那一步，不代替引擎解依赖或收尾。
fn local(d: &Desk, p: &Piece, name: &str) {
    let id = format!("{}/{}/{name}/0", p.order.task, p.order.key.0);
    assert_eq!(take(d, 100), Some(id.clone()));
    assert_eq!(
        d.write(move |w| {
            Ok(w.execute(
                "UPDATE run_steps SET state='done' WHERE id=?1 AND state='running' AND step<>'find'",
                [&id],
            ).unwrap())
        }),
        1
    );
}

fn close(d: &Desk, p: &Piece, why: Option<GapWhy>) -> bool {
    let o = &p.order;
    let mut r = ai7_protocol::work::samples::sample("normal").receipt;
    r.task = o.task;
    r.order = o.key.clone();
    r.round = o.grant.round;
    r.version = o.grant.version;
    r.target = o.target;
    r.work = o.work.clone();
    r.ending = if let Some(why) = why {
        Ending::DoneWithGaps {
            gaps: vec![Gap {
                step: Some(p.step.clone()),
                spans: p.spans.clone(),
                why,
            }],
        }
    } else {
        Ending::Done {}
    };
    d.write(move |w| engine::finish_order(w, &r))
}

fn ok(d: &Desk, p: &Piece, l: &Through) {
    let id = d.send(p, l).attempt();
    list_receipt(d, id, "[]".into(), false);
    assert_eq!(collect(d, p, l, id), Delivery::Done);
}

fn wrong(d: &Desk, p: &Piece, l: &Through) {
    for expected in [Delivery::AskAgain, Delivery::Paused] {
        let id = d.send(p, l).attempt();
        list_receipt(d, id, "[".into(), false);
        assert_eq!(collect(d, p, l, id), expected);
    }
}

#[test]
fn independent_orders_and_gaps_keep_the_right_root_state() {
    for order in 0..3 {
        let d = Desk::new();
        let l = through("m-1");
        let e = Engine::new(d.machine.shelf().library(), d.process);
        let p = orders(&d, &e, &l);
        let [a, b, c] = &p[..] else { unreachable!() };
        assert!(!close(&d, a, Some(GapWhy::BadAnswer {})));
        if order == 0 {
            wrong(&d, b, &l);
        }
        ok(&d, a, &l);
        if order == 1 {
            wrong(&d, b, &l);
        }
        assert!(close(&d, a, None));
        if order == 2 {
            wrong(&d, b, &l);
        }
        assert_eq!(
            d.count("SELECT count(*) FROM tasks WHERE state='running'"),
            1
        );
        assert!(e.pick(&d.store()).unwrap().unwrap().contains("/c/"));
        ok(&d, c, &l);
        assert!(close(&d, c, None));
        assert_eq!(d.count("SELECT count(*) FROM tasks WHERE state='interrupted' AND page='needs_editor' AND json_extract(why,'$.kind')='bad_answer'"),1);
        assert!(close(&d, b, Some(GapWhy::BadAnswer {})));
        assert_eq!(
            d.count("SELECT count(*) FROM tasks WHERE state='done_with_gaps' AND page='finished'"),
            1
        );
        assert_eq!(d.count("SELECT count(*) FROM attempts"), 4);
        assert_eq!(d.count("SELECT count(*) FROM artifacts"), 2);
    }
}

#[test]
fn bad_format_can_be_closed_only_with_its_gap() {
    let d = Desk::new();
    let l = through("m-1");
    let p = d.whole(&d.open(1));
    wrong(&d, &p, &l);
    assert!(!close(&d, &p, None));
    assert!(!close(&d, &p, Some(GapWhy::ResultUnknown {})));
    assert!(close(&d, &p, Some(GapWhy::BadAnswer {})));
    assert_eq!(
        d.count("SELECT count(*) FROM work_orders WHERE state='done_with_gaps'"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
}

#[tokio::test]
async fn unknown_does_not_prevent_other_work_changing_route() {
    let d = Desk::new();
    let l = through("m-1");
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let p = orders(&d, &e, &l);
    let [a, b, c] = &p[..] else { unreachable!() };
    let calls = Arc::new(AtomicUsize::new(0));
    let task = a.order.task;
    attempt(
        run(
            &e,
            &d,
            a.clone(),
            &l,
            fake(200, &SUCCESS.replace("m-1", "other"), &calls),
        )
        .await,
    );
    let other = through("m-1");
    let new = other.clone();
    assert!(d.write(move |w| engine::change_routes(
        w,
        task,
        &routes(&new),
        std::slice::from_ref(&new)
    )));
    assert_eq!(
        d.count("SELECT count(*) FROM subscriptions WHERE delivery='waiting'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='unknown'"),
        1
    );
    assert!(e.pick(&d.store()).unwrap().unwrap().contains("/b/"));
    let id = attempt(run(&e, &d, b.clone(), &other, fake(200, SUCCESS, &calls)).await);
    assert_eq!(collect(&d, b, &other, id), Delivery::Done);
    assert!(close(&d, b, None));
    assert!(!close(&d, a, None));
    let mut wrong_span = a.clone();
    wrong_span.spans = b.spans.clone();
    assert!(!close(&d, &wrong_span, Some(GapWhy::ResultUnknown {})));
    assert!(close(&d, a, Some(GapWhy::ResultUnknown {})));
    let gaps = engine::prior_gaps(&d.store().read().unwrap(), task, &c.order.key).unwrap();
    assert_eq!(gaps.len(), 1);
    assert_eq!(gaps[0].why, GapWhy::ResultUnknown {});
    assert!(e.pick(&d.store()).unwrap().unwrap().contains("/c/"));
    ok(&d, c, &other);
    assert!(close(&d, c, None));
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 3);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE outcome='unknown'"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 2);
}

#[tokio::test]
async fn late_old_route_returns_to_queue() {
    let d = Desk::new();
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let a = through("m-1");
    let b = through("m-1");
    let p = start_one(&d, &e, &a, vec![]);
    let task = p.order.task;
    let claimed = e.pick(&d.store()).unwrap().unwrap();
    assert!(d.write(move |w| engine::change_routes(
        w,
        task,
        &routes(&b),
        std::slice::from_ref(&b)
    )));
    assert!(matches!(
        without_confirmation(&e, &d, p, &a).await,
        Dispatch::Blocked(Blocked::WrongRoute)
    ));
    assert_eq!(e.pick(&d.store()).unwrap(), Some(claimed));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 0);
}

#[tokio::test]
async fn cold_step_without_subscription_follows_clock_and_resume() {
    for resume in [false, true] {
        let d = Desk::new();
        let l = through("m-1");
        let clock = AtomicU64::new(1_000_000);
        let tick = || Duration::from_secs(clock.load(Ordering::SeqCst));
        let e = Engine::using_clock(d.machine.shelf().library(), d.process, &tick);
        let p = orders(&d, &e, &l);
        let calls = Arc::new(AtomicUsize::new(0));
        let rate = fake_with_header(
            429,
            r#"{"error":{"code":"slow_down"}}"#,
            "retry-after: 30\r\n",
            &calls,
        );
        assert!(e.pick(&d.store()).unwrap().unwrap().contains("/a/"));
        attempt(run(&e, &d, p[0].clone(), &l, rate).await);
        assert!(e.pick(&d.store()).unwrap().unwrap().contains("/b/"));
        assert!(matches!(
            run(&e, &d, p[1].clone(), &l, http::prepare(request()).unwrap()).await,
            Dispatch::Blocked(Blocked::Cooling { .. })
        ));
        assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
        assert!(!close(&d, &p[1], Some(GapWhy::BadAnswer {})));
        if resume {
            e.resume(&l).unwrap();
        } else {
            clock.store(990000, Ordering::SeqCst);
            assert!(e.pick(&d.store()).unwrap().is_none());
            clock.store(990040, Ordering::SeqCst);
        }
        for part in &p[..2] {
            assert!(
                e.pick(&d.store())
                    .unwrap()
                    .unwrap()
                    .contains(&format!("/{}/", part.order.key.0))
            );
            let id = attempt(run(&e, &d, part.clone(), &l, fake(200, SUCCESS, &calls)).await);
            assert_eq!(collect(&d, part, &l, id), Delivery::Done);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        assert_eq!(d.count("SELECT count(*) FROM attempts"), 3);
        assert_eq!(d.count("SELECT count(*) FROM artifacts"), 2);
    }
}

#[tokio::test]
async fn blocked_lane_does_not_starve_another_account() {
    for halted in [false, true] {
        let d = Desk::new();
        let l = through("m-1");
        let mut other = through("m-1");
        other.pool = "second".into();
        let e = Engine::new(d.machine.shelf().library(), d.process);
        let calls = Arc::new(AtomicUsize::new(0));
        if halted {
            let mut old = d.whole(&d.open_with(1, &[&l]));
            old.spans[0].to.paragraph = old.draft[0].id;
            attempt(run(&e, &d, old, &l, fake(402, "{}", &calls)).await);
        }
        let p = start_one(&d, &e, &l, vec![]);
        let id = e.pick(&d.store()).unwrap().unwrap();
        let rejected = if halted {
            run(&e, &d, p.clone(), &l, http::prepare(request()).unwrap()).await
        } else {
            without_confirmation(&e, &d, p.clone(), &l).await
        };
        assert!(matches!(
            rejected,
            Dispatch::Blocked(Blocked::Halted | Blocked::ConfirmAddress)
        ));
        let b = start_one(&d, &e, &other, vec![]);
        assert!(
            e.pick(&d.store())
                .unwrap()
                .unwrap()
                .starts_with(&b.order.task.to_string())
        );
        assert!(e.pick(&d.store()).unwrap().is_none());
        if halted {
            e.resume(&l).unwrap()
        } else {
            confirm(&d, &e, &l, &http::prepare(request()).unwrap());
        }
        assert_eq!(e.pick(&d.store()).unwrap(), Some(id));
        assert_eq!(calls.load(Ordering::SeqCst), usize::from(halted));
        assert_eq!(d.count("SELECT count(*) FROM attempts"), i64::from(halted));
    }
}

#[tokio::test]
async fn lost_local_result_releases_registration() {
    let d = Desk::new();
    let l = through("m-1");
    let a = d.whole(&d.open_with(1, &[&l]));
    let b = d.whole(&d.open_with(1, &[&l]));
    let _ticket = crate::tasks::desk::go(d.register(&a, &l));
    d.sql(
        "CREATE TRIGGER lose BEFORE UPDATE OF state ON run_steps WHEN NEW.state='running'
        BEGIN UPDATE attempts SET stage='cancelled' WHERE stage='registered'; END",
    );
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let task = b.order.task;
    assert!(matches!(
        without_confirmation(&e, &d, b, &l).await,
        Dispatch::Blocked(Blocked::LaneFull)
    ));
    let ready = [
        e.pick(&d.store()).unwrap().unwrap(),
        e.pick(&d.store()).unwrap().unwrap(),
    ];
    assert!(ready.iter().any(|step| step.starts_with(&task.to_string())));
    assert_ne!(ready[0], ready[1]);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='cancelled'"),
        2
    );
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='maybe_sent'"),
        0
    );
}

#[tokio::test]
async fn shared_truncation_survives_restart() {
    for end in [4, 8, 9] {
        let mut d = Desk::new();
        let l = through("m-1");
        let full = end == 9;
        let mut a = d.whole(&d.open_with(1, &[&l]));
        let mut b = d.whole(&d.open_with(1, &[&l]));
        let id = d.send(&a, &l).attempt();
        assert!(matches!(d.register(&b, &l), Answered::Wait { .. }));
        let mut part = a.spans[0];
        if !full {
            part.to.paragraph = a.draft[end].id;
        }
        list_receipt(
            &d,
            id,
            format!("[{},", serde_json::to_string(&part).unwrap()),
            true,
        );
        let first = collect(&d, &a, &l, id);
        assert_eq!(reset(&mut d).collect.len(), 1);
        let e = Engine::new(d.machine.shelf().library(), d.process);
        let got = without_confirmation(&e, &d, b.clone(), &l).await;
        assert!(
            matches!(got, Dispatch::Local(Answered::Collect{attempt}) if attempt==id),
            "end={end} {got:?}"
        );
        let second = collect(&d, &b, &l, id);
        assert_eq!(second, first);
        if full {
            assert_eq!(first, Delivery::Done)
        } else {
            let Delivery::Missing(left) = first else {
                panic!()
            };
            assert!(!left.is_empty());
            a.spans = left.clone();
            b.spans = left;
            let id = d.send(&a, &l).attempt();
            assert!(matches!(d.register(&b, &l), Answered::Wait { .. }));
            list_receipt(&d, id, "[]".into(), false);
            assert_eq!(collect(&d, &a, &l, id), Delivery::Done);
            assert_eq!(collect(&d, &b, &l, id), Delivery::Done);
        }
        assert_eq!(
            d.count("SELECT count(*) FROM run_steps WHERE state='done'"),
            2
        );
        assert_eq!(
            d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
            if full { 1 } else { 2 }
        );
        assert_eq!(
            d.count("SELECT count(*) FROM artifacts"),
            if full { 1 } else { 2 }
        );
    }
}

#[test]
fn edited_text_keeps_the_frozen_result() {
    let mut d = Desk::new();
    let l = through("m-1");
    let p = d.whole(&d.open(1));
    let id = d.send(&p, &l).attempt();
    d.edit(3, "修改后的合成段");
    list_receipt(&d, id, "[]".into(), false);
    assert_eq!(reset(&mut d).collect.len(), 1);
    assert_ne!(collect(&d, &p, &l, id), Delivery::Inactive);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='done'"),
        1
    );
}

#[test]
fn strict_dependencies_stay_blocked() {
    let d = Desk::new();
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let l = through("m-1");
    let p = orders(&d, &e, &l);
    let task = p[0].order.task;
    assert!(d.write(move |w| engine::require_complete(
        w,
        task,
        &OrderKey("c".into()),
        &OrderKey("a".into())
    )));
    wrong(&d, &p[0], &l);
    assert!(close(&d, &p[0], Some(GapWhy::BadAnswer {})));
    ok(&d, &p[1], &l);
    assert!(close(&d, &p[1], None));
    assert!(e.pick(&d.store()).unwrap().is_none());
    assert_eq!(
        d.count("SELECT count(*) FROM tasks WHERE page='needs_editor'"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 3);
    assert!(!close(&d, &p[2], Some(GapWhy::ResultUnknown {})));
    assert!(close(&d, &p[2], Some(GapWhy::BadAnswer {})));
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE order_key='c' AND state='cancelled'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM tasks WHERE state='done_with_gaps'"),
        1
    );
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Fault {
    Rate,
    Lost,
    Bad,
    Edit,
    Cancel,
    Switch,
    Restart,
    Plain,
}

fn audit(d: &Desk, calls: &AtomicUsize, paid: i64) {
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
        calls.load(Ordering::SeqCst) as i64
    );
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), paid);
    assert_eq!(
        d.count(
            "SELECT count(*) FROM attempts a JOIN attempts b ON a.send_key=b.send_key
        WHERE a.outcome='unknown' AND b.number>a.number AND b.stage<>'cancelled'"
        ),
        0
    );
    // 每张单 save 等本单 find，c 的 find 另等 a 收尾。独立核对页面。
    let work=d.count("SELECT count(*) FROM run_steps s WHERE s.state IN ('ready','running','held')
        OR (s.state='blocked' AND ((s.step='find' AND s.order_key='c'
          AND EXISTS(SELECT 1 FROM work_orders WHERE key='a' AND state IN ('done','done_with_gaps')))
          OR (s.step='save' AND EXISTS(SELECT 1 FROM run_steps x WHERE x.order_key=s.order_key AND x.step='find' AND x.state='done'))))");
    assert_eq!(
        d.count("SELECT count(*) FROM tasks WHERE page='running'"),
        i64::from(work > 0)
    );
}

#[tokio::test]
async fn seeded_task_walk() {
    use Fault::*;
    let mut seed = 0x0402_0214_u64;
    let mut random = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    // 每轮打散故障袋，固定种子保证重放；让取消落在最后一个任务内的随机位置。
    let mut bag = [
        Rate, Lost, Bad, Edit, Switch, Restart, Plain, Lost, Edit, Rate, Bad, Restart,
    ];
    for i in (1..bag.len()).rev() {
        bag.swap(i, random() as usize % (i + 1));
    }
    // 恢复会替换整库。每次切换场景重建书库，打散恢复、共享订阅和分支中断的顺序。
    let mut cases = [0, 1, 2, 3, 4, 5, 6];
    for i in (1..cases.len()).rev() {
        cases.swap(i, random() as usize % (i + 1));
    }
    for case in cases {
        match case {
            0 => recovery::restore_once().await,
            1 => recovery::versions(false, true).await,
            2 => recovery::versions(random().is_multiple_of(2), false).await,
            3 => wait_for_editor(random().is_multiple_of(2)).await,
            4 => recovery::consent().await,
            5 => recovery::last_window(false).await,
            _ => recovery::last_window(true).await,
        }
    }
    recovery::sibling_window().await;
    recovery::interrupted_with_stale_ready();
    for round in 0..5 {
        let mut d = Desk::new();
        let calls = Arc::new(AtomicUsize::new(0));
        let clock = AtomicU64::new(1_000_000);
        let tick = || Duration::from_secs(clock.load(Ordering::SeqCst));
        let accounts = [through("m-1"), through("m-1")];
        let mut account = 0;
        let mut paid = 0;
        let p = plan(
            &d,
            &Engine::using_clock(d.machine.shelf().library(), d.process, &tick),
            &accounts[0],
            Shape::Linked,
        );
        let task = p[0].order.task;
        let cancel_at = random() as usize % 3;
        let mut finished = 0;
        let mut tries = 0;
        let mut retry = false;
        while finished < 3 {
            tries += 1;
            assert!(tries <= 9);
            audit(&d, &calls, paid);
            let event = if retry {
                Plain
            } else if round == 4 {
                if finished == cancel_at { Cancel } else { Plain }
            } else {
                bag[round * 3 + finished]
            };
            retry = false;
            if event == Switch || random().is_multiple_of(5) {
                account = 1 - account;
                let new = accounts[account].clone();
                assert!(d.write(move |w| engine::change_routes(
                    w,
                    task,
                    &routes(&new),
                    std::slice::from_ref(&new)
                )));
                audit(&d, &calls, paid);
            }
            let l = &accounts[account];
            let engine = Engine::using_clock(d.machine.shelf().library(), d.process, &tick);
            let step = engine.pick(&d.store()).unwrap().expect("还有可做的单子");
            assert!(step.ends_with("/find/0"));
            let i = p
                .iter()
                .position(|part| step.contains(&format!("/{}/", part.order.key.0)))
                .unwrap();
            let part = &p[i];
            if event == Cancel {
                d.write(move |w| engine::cancel(w, task));
                reset(&mut d);
                break;
            }
            let http = match event {
                Rate => fake_with_header(
                    429,
                    r#"{"error":{"code":"slow_down"}}"#,
                    "retry-after: 30\r\n",
                    &calls,
                ),
                Lost => fake(200, "data: {", &calls),
                Bad => fake(200, &SUCCESS.replace("[]", "["), &calls),
                _ => fake(200, SUCCESS, &calls),
            };
            let id = attempt(run(&engine, &d, part.clone(), l, http).await);
            drop(engine);
            if event == Edit {
                d.edit(i, "合成新稿");
            }
            if event == Restart || random().is_multiple_of(3) {
                let restored = reset(&mut d);
                if !matches!(event, Rate | Lost) {
                    assert_eq!(restored.collect.len(), 1);
                }
            }
            match event {
                Rate => {
                    assert_eq!(
                        d.count("SELECT count(*) FROM run_steps WHERE state='held'"),
                        1
                    );
                    let deadline =
                        d.count("SELECT max(not_before) FROM run_steps WHERE state='held'");
                    clock.store(deadline as u64, Ordering::SeqCst);
                    retry = true;
                }
                Bad => {
                    assert_eq!(collect(&d, part, l, id), Delivery::AskAgain);
                    retry = true;
                }
                Lost => {
                    assert!(!close(&d, part, None));
                    reset(&mut d);
                    audit(&d, &calls, paid);
                    assert_eq!(d.count(&format!("SELECT count(*) FROM run_steps WHERE order_key='{}' AND step='find' AND state='unknown'",part.order.key.0)),1);
                    assert!(close(&d, part, Some(GapWhy::ResultUnknown {})));
                    assert_eq!(d.count(&format!("SELECT count(*) FROM run_steps WHERE order_key='{}' AND step='save' AND state='cancelled'",part.order.key.0)),1);
                    finished += 1;
                }
                _ => {
                    let got = if event == Edit {
                        crate::tasks::restart::deliver_to(&d, part, l, id)
                    } else {
                        collect(&d, part, l, id)
                    };
                    if event == Edit {
                        assert!(matches!(got, Delivery::Relocate { .. }));
                        assert_eq!(
                            d.count(&format!(
                                "SELECT count(*) FROM coverage WHERE unit='{}'",
                                part.draft[i].id
                            )),
                            0
                        );
                    } else {
                        assert_eq!(got, Delivery::Done);
                    }
                    paid += 1;
                    audit(&d, &calls, paid);
                    assert!(!close(&d, part, Some(GapWhy::BadAnswer {})));
                    local(&d, part, "save");
                    assert!(close(&d, part, None));
                    finished += 1;
                }
            }
            audit(&d, &calls, paid);
        }
        audit(&d, &calls, paid);
        assert_eq!(
            d.count("SELECT count(*) FROM tasks WHERE page='finished'"),
            1
        );
        assert_eq!(d.count("SELECT count(*) FROM work_orders WHERE state IN ('done','done_with_gaps','cancelled')"),3);
        assert_eq!(
            d.count("SELECT count(*) FROM attempts WHERE stage IN ('registered','maybe_sent')"),
            0
        );
        assert!(
            Engine::using_clock(d.machine.shelf().library(), d.process, &tick)
                .pick(&d.store())
                .unwrap()
                .is_none()
        );
    }
}

#[tokio::test]
async fn edited_text_on_reuse_also_needs_relocation() {
    let mut d = Desk::new();
    let l = through("m-1");
    let a = d.whole(&d.open_with(1, &[&l]));
    let b = d.whole(&d.open_with(1, &[&l]));
    ok(&d, &a, &l);
    d.edit(3, "正文已改");
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let got = without_confirmation(&e, &d, b.clone(), &l).await;
    assert!(matches!(got,Dispatch::Relocate{changed,..} if changed==vec![b.draft[3].id]));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='done'"),
        2
    );
    assert_eq!(d.count("SELECT count(*) FROM coverage"), 0);
}

#[test]
fn late_after_revocation_or_round_change_only_records_receipt() {
    for round in [true, false] {
        let d = Desk::new();
        let l = through("m-1");
        let p = d.whole(&d.open(1));
        let id = d.send(&p, &l).attempt();
        let mut now = d.now();
        if round {
            let r = ai7_protocol::ids::RoundId::random();
            let v = ai7_protocol::ids::VersionId::random();
            d.sql(&format!("INSERT INTO versions(id,manuscript,kind,name,characters,paragraphs) SELECT '{v}',id,'manual','合成',0,0 FROM manuscripts LIMIT 1;
                INSERT INTO rounds(id,manuscript,number,content) SELECT '{r}',id,1,'{v}' FROM manuscripts LIMIT 1"));
        } else {
            now.revocation += 1;
        }
        list_receipt(&d, id, "[]".into(), false);
        assert_eq!(
            d.write(move |w| engine::deliver_list(
                w,
                &p,
                &l,
                &now,
                id,
                Artifact::FindingList,
                |_| None
            )),
            Delivery::Inactive
        );
        assert_eq!(
            d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
            1
        );
        assert_eq!(
            d.count("SELECT count(*) FROM run_steps WHERE state='parked'"),
            1
        );
        assert_eq!(
            d.count("SELECT count(*) FROM subscriptions WHERE delivery='waiting'"),
            0
        );
        assert_eq!(d.count("SELECT count(*) FROM artifacts"), 0);
        assert_eq!(
            d.count("SELECT count(*) FROM tasks WHERE page='needs_editor'"),
            1
        );
    }
}

// 第一单失联后先做另一张单，检查改线和重启都不会使未明的步骤重新出队。
async fn wait_for_editor(restart_before: bool) {
    let mut d = Desk::new();
    let l = through("m-1");
    let p = plan(
        &d,
        &Engine::new(d.machine.shelf().library(), d.process),
        &l,
        Shape::Linked,
    );
    let [a, b, c] = &p[..] else { unreachable!() };
    let calls = Arc::new(AtomicUsize::new(0));
    let first = take(&d, 100).unwrap();
    assert!(first.contains("/a/find/"));
    let e = Engine::new(d.machine.shelf().library(), d.process);
    attempt(run(&e, &d, a.clone(), &l, fake(200, "data: {", &calls)).await);
    drop(e);
    if restart_before {
        reset(&mut d);
    }
    audit(&d, &calls, 0);
    assert!(take(&d, 100).unwrap().contains("/b/find/"));
    chain::success(&d, b, &l, &calls).await;
    if !restart_before {
        reset(&mut d);
    }
    audit(&d, &calls, 1);
    local(&d, b, "save");
    assert!(close(&d, b, None));
    audit(&d, &calls, 1);
    let other = through("m-1");
    chain::change_line(&d, a, &other);
    assert!(take(&d, 100).is_none());
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let mut again = a.order.clone();
    again.task = ai7_protocol::ids::TaskId::random();
    let q = start_orders(&d, &e, &other, vec![again]).pop().unwrap();
    assert!(matches!(
        without_confirmation(&e, &d, q.clone(), &other).await,
        Dispatch::Paused(GapWhy::ResultUnknown {})
    ));
    assert!(close(&d, &q, Some(GapWhy::ResultUnknown {})));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
    assert!(close(&d, a, Some(GapWhy::ResultUnknown {})));
    assert!(take(&d, 100).unwrap().contains("/c/find/"));
    chain::success(&d, c, &other, &calls).await;
    local(&d, c, "save");
    assert!(close(&d, c, None));
    assert_eq!(
        d.count("SELECT count(*) FROM tasks WHERE state='done_with_gaps'"),
        2
    );
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 3);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 2);
}
