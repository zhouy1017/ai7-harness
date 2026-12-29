use super::*;

fn normal(d: &Desk, l: &Through) -> (Piece, Piece) {
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let mut p = plan(d, &e, l, Shape::Normal);
    let c = p.pop().unwrap();
    let a = p.pop().unwrap();
    assert_eq!(a.order.steps.len(), 7);
    assert!(!close(d, &c, Some(GapWhy::BadAnswer {})));
    for id in ["notes", "text", "rules"] {
        local(d, &a, id);
    }
    assert_eq!(take(d, 100), Some(format!("{}/a/find/0", a.order.task)));
    (a, c)
}

pub(super) async fn malformed(
    d: &Desk,
    a: &Piece,
    l: &Through,
    calls: &Arc<AtomicUsize>,
    want: Delivery,
) {
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let id = attempt(
        run(
            &e,
            d,
            a.clone(),
            l,
            fake(200, &SUCCESS.replace("[]", "["), calls),
        )
        .await,
    );
    assert_eq!(collect(d, a, l, id), want);
}

async fn twice(d: &Desk, a: &Piece, l: &Through, calls: &Arc<AtomicUsize>) {
    malformed(d, a, l, calls, Delivery::AskAgain).await;
    assert_eq!(take(d, 100), Some(format!("{}/a/find/0", a.order.task)));
    malformed(d, a, l, calls, Delivery::Paused).await;
}

pub(super) async fn success(d: &Desk, part: &Piece, l: &Through, calls: &Arc<AtomicUsize>) {
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let id = attempt(run(&e, d, part.clone(), l, fake(200, SUCCESS, calls)).await);
    assert_eq!(collect(d, part, l, id), Delivery::Done);
}

async fn gap(unknown: bool) {
    let mut d = Desk::new();
    let l = through("m-1");
    let calls = Arc::new(AtomicUsize::new(0));
    let (a, c) = normal(&d, &l);
    let (why, count) = if unknown {
        let e = Engine::new(d.machine.shelf().library(), d.process);
        attempt(run(&e, &d, a.clone(), &l, fake(200, "data: {", &calls)).await);
        (GapWhy::ResultUnknown {}, 1)
    } else {
        twice(&d, &a, &l, &calls).await;
        (GapWhy::BadAnswer {}, 2)
    };
    reset(&mut d);
    assert!(take(&d, 100).is_none());
    assert!(!close(&d, &a, None));
    assert!(!close(&d, &a, Some(GapWhy::OutsideGrant {})));
    assert!(!close(&d, &c, Some(why.clone())));
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE order_key='a' AND state='blocked'"),
        3
    );
    assert!(close(&d, &a, Some(why.clone())));
    reset(&mut d);
    assert_eq!(d.count("SELECT count(*) FROM run_steps WHERE order_key='a' AND state='cancelled' AND step IN ('seam','rank','save')"),3);
    assert_eq!(
        d.count(
            "SELECT count(*) FROM run_steps WHERE step='find' AND state IN ('parked','unknown')"
        ),
        1
    );
    assert_eq!(take(&d, 100), Some(format!("{}/c/find/0", a.order.task)));
    let gaps = engine::prior_gaps(&d.store().read().unwrap(), a.order.task, &c.order.key).unwrap();
    assert_eq!(gaps.len(), 1);
    assert_eq!(gaps[0].why, why);
    assert_eq!(gaps[0].step.as_deref(), Some("find"));
    success(&d, &c, &l, &calls).await;
    assert!(close(&d, &c, None));
    assert_eq!(
        d.count("SELECT count(*) FROM tasks WHERE state='done_with_gaps' AND page='finished'"),
        1
    );
    assert_eq!(calls.load(Ordering::SeqCst), count + 1);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), count as i64 + 1);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
}

#[tokio::test]
async fn seven_step_gap_after_restart() {
    gap(false).await;
}

#[tokio::test]
async fn seven_step_unknown_after_restart() {
    gap(true).await;
}

pub(super) fn change_line(d: &Desk, p: &Piece, l: &Through) {
    let task = p.order.task;
    let new = l.clone();
    assert!(d.write(move |w| engine::change_routes(
        w,
        task,
        &routes(&new),
        std::slice::from_ref(&new)
    )));
}

#[tokio::test]
async fn reroute_retries_format_then_runs_descendants() {
    let mut d = Desk::new();
    let l = through("m-1");
    let calls = Arc::new(AtomicUsize::new(0));
    let (a, c) = normal(&d, &l);
    twice(&d, &a, &l, &calls).await;
    let other = through("m-1");
    // 换回同一发送键也重新计数，不能重新领取旧的坏答。
    change_line(&d, &a, &other);
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE step='find' AND state='ready'"),
        1
    );
    change_line(&d, &a, &l);
    reset(&mut d);
    let find = format!("{}/a/find/0", a.order.task);
    assert_eq!(take(&d, 100), Some(find.clone()));
    malformed(&d, &a, &l, &calls, Delivery::AskAgain).await;
    assert_eq!(take(&d, 100), Some(find));
    success(&d, &a, &l, &calls).await;
    assert!(!close(&d, &a, Some(GapWhy::BadAnswer {})));
    for id in ["seam", "rank", "save"] {
        local(&d, &a, id);
    }
    assert!(close(&d, &a, None));
    assert_eq!(take(&d, 100), Some(format!("{}/c/find/0", a.order.task)));
    success(&d, &c, &l, &calls).await;
    assert!(close(&d, &c, None));
    assert_eq!(d.count("SELECT count(*) FROM tasks WHERE state='done'"), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='done'"),
        8
    );
    assert_eq!(calls.load(Ordering::SeqCst), 5);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 5);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 2);
}

#[tokio::test]
async fn reroute_wakes_same_error_only_before_departure() {
    let d = Desk::new();
    let l = through("m-1");
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let calls = Arc::new(AtomicUsize::new(0));
    let mut p = d.whole(&d.open_with(2, &[&l]));
    for i in 0..2 {
        p.place = i;
        p.spans[0].from.paragraph = p.draft[i as usize].id;
        p.spans[0].to.paragraph = p.draft[i as usize].id;
        attempt(
            run(
                &e,
                &d,
                p.clone(),
                &l,
                fake(400, r#"{"error":{"code":"bad_option"}}"#, &calls),
            )
            .await,
        );
    }
    let a = start_one(&d, &e, &l, vec![]);
    assert!(matches!(
        run(&e, &d, a.clone(), &l, http::prepare(request()).unwrap()).await,
        Dispatch::Paused(GapWhy::SameError {})
    ));
    let mut other = through("m-1");
    other.pool = "other".into();
    change_line(&d, &a, &other);
    assert!(e.pick(&d.store()).unwrap().is_some());
    success(&d, &a, &other, &calls).await;
    assert!(close(&d, &a, None));
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE outcome='unknown'"),
        2
    );
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 3);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
}

#[tokio::test]
async fn full_lane_yields_until_one_slot_returns() {
    let d = Desk::new();
    let l = through("m-1");
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let active = d.open_with(2, &[&l]);
    let target = start_one(&d, &e, &l, vec![]);
    let picked = e.pick(&d.store()).unwrap().unwrap();
    let mut held = Vec::new();
    for i in 0..2 {
        let mut p = d.whole(&active);
        p.place = i as u32;
        p.spans[0].from.paragraph = p.draft[i].id;
        p.spans[0].to.paragraph = p.draft[i].id;
        let listener = ai7_tests::local_listener();
        listener.set_nonblocking(true).unwrap();
        let mut req = request();
        req.endpoint =
            ConfirmedAddress::confirm(&format!("http://{}/v1", listener.local_addr().unwrap()))
                .unwrap();
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        let mut future = Box::pin(run(&e, &d, p, &l, http::prepare(req).unwrap()));
        let socket =
            tokio::select! { r=&mut future=>panic!("{r:?}"), s=listener.accept()=>s.unwrap().0 };
        held.push((future, socket));
    }
    assert!(matches!(
        run(&e, &d, target, &l, http::prepare(request()).unwrap()).await,
        Dispatch::Blocked(Blocked::LaneFull)
    ));
    let mut other = through("m-1");
    other.pool = "other".into();
    let b = start_one(&d, &e, &other, vec![]);
    assert_eq!(
        e.pick(&d.store()).unwrap(),
        Some(format!("{}/{}/find/0", b.order.task, b.order.key.0))
    );
    assert!(e.pick(&d.store()).unwrap().is_none());
    assert_eq!(held.len(), 2);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='maybe_sent'"),
        2
    );
    drop(held.pop());
    assert_eq!(e.pick(&d.store()).unwrap(), Some(picked));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
}
