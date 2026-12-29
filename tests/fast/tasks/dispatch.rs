use super::{
    desk::{Desk, through},
    request,
};
use ai7_model::http::{self, ConfirmedAddress};
use ai7_runtime::guard::{Piece, Sending, Through};
use ai7_tasks::engine::{Blocked, Dispatch, Engine, Next};
use std::{
    io::{Read, Write},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

mod review;
const SUCCESS: &str = "data: {\"model\":\"m-1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"[]\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
async fn timed(
    e: &Engine<'_>,
    d: &Desk,
    p: &Piece,
    line: &Through,
    http: http::Prepared,
    at: i64,
) -> Result<Dispatch, ai7_protocol::error::ServiceError> {
    confirm(d, e, line, &http);
    let sending = Sending {
        request: http.digest(),
        sent: vec![],
        used: vec![],
    };
    let mut now = d.now();
    now.at = at;
    e.send(&d.store(), p.clone(), line.clone(), sending, now, http)
        .await
}

#[tokio::test]
async fn second_departure_after_rate_limit_can_finish_or_restart() {
    use ai7_tasks::engine::{Delivery, restart};
    for point in 0..4 {
        let mut d = Desk::new();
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
        assert!(
            matches!(
                got,
                Dispatch::Sent {
                    next: Next::RetryAt(_),
                    ..
                }
            ),
            "{got:?}"
        );
        assert_eq!(
            d.count("SELECT count(*) FROM run_steps WHERE state='held'"),
            1
        );
        let at = if point == 3 {
            clock.store(990000, Ordering::SeqCst);
            assert!(matches!(
                e.blocked(&l, &p).unwrap(),
                Some(Blocked::Cooling { .. })
            ));
            990040
        } else {
            1_000_040
        };
        clock.store(at as u64, Ordering::SeqCst);
        if point == 1 {
            d.sql("CREATE TRIGGER lost BEFORE UPDATE ON attempts WHEN NEW.stage='received' BEGIN SELECT RAISE(ABORT,'合成丢写'); END");
        }
        let second = timed(
            &e,
            &d,
            &p,
            &l,
            fake(200, SUCCESS, &calls),
            if point == 3 { 990040 } else { 999900 },
        )
        .await;
        drop(e);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
        if point == 1 {
            assert!(second.is_err());
            d.sql("DROP TRIGGER lost");
        } else {
            assert!(
                matches!(
                    second,
                    Ok(Dispatch::Sent {
                        next: Next::Done,
                        ..
                    })
                ),
                "{second:?}"
            );
        }
        if point == 1 || point == 2 {
            d.restart();
            let process = d.process;
            let after = d.write(move |w| restart(w, process));
            assert_eq!(after.unknown, usize::from(point == 1));
            assert_eq!(after.collect.len(), usize::from(point == 2));
        }
        if let Ok(Dispatch::Sent { attempt, .. }) = second {
            assert_eq!(
                super::restart::deliver_to(&d, &p, &l, attempt),
                Delivery::Done
            );
        }
        let done = i64::from(point != 1);
        assert_eq!(d.count("SELECT count(*) FROM artifacts"), done);
        assert_eq!(
            d.count("SELECT count(*) FROM run_steps WHERE state='done' AND not_before IS NULL"),
            done
        );
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }
}

#[tokio::test]
async fn dropping_transport_records_unknown_instead_of_waiting_forever() {
    let d = Desk::new();
    let l = through("m-1");
    let p = d.whole(&d.open_with(1, &[&l]));
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let listener = ai7_tests::local_listener();
    listener.set_nonblocking(true).unwrap();
    let mut r = request();
    r.endpoint =
        ConfirmedAddress::confirm(&format!("http://{}/v1", listener.local_addr().unwrap()))
            .unwrap();
    let http = http::prepare(r).unwrap();
    let listener = tokio::net::TcpListener::from_std(listener).unwrap();
    {
        let f = timed(&e, &d, &p, &l, http, 100);
        tokio::pin!(f);
        tokio::select! {
            result=&mut f=>panic!("没有等到登记 {result:?}"),
            client=listener.accept()=>{let (_sock,_)=client.unwrap();}
        }
    }
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE outcome='unknown'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='unknown'"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
}

#[tokio::test]
async fn cancelled_sender_leaves_a_second_subscriber_able_to_retry() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut d = Desk::new();
    let l = through("m-1");
    let p = d.whole(&d.open_with(1, &[&l]));
    let q = d.whole(&d.open_with(1, &[&l]));
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let listener = ai7_tests::local_listener();
    listener.set_nonblocking(true).unwrap();
    let mut r = request();
    r.endpoint =
        ConfirmedAddress::confirm(&format!("http://{}/v1", listener.local_addr().unwrap()))
            .unwrap();
    let http = http::prepare(r).unwrap();
    let listener = tokio::net::TcpListener::from_std(listener).unwrap();
    let (got, ()) = tokio::join!(timed(&e, &d, &p, &l, http, 100), async {
        let (mut s, _) = listener.accept().await.unwrap();
        let mut buf = [0; 4096];
        assert!(s.read(&mut buf).await.unwrap() > 0);
        assert!(matches!(
            d.register(&q, &l),
            ai7_runtime::guard::Answered::Wait { .. }
        ));
        let id = p.order.task;
        assert!(
            d.write(move |w| ai7_tasks::engine::cancel(w, id))
                .is_empty()
        );
        let body = r#"{"error":{"code":"slow_down"}}"#;
        s.write_all(format!("HTTP/1.1 429 X\r\nretry-after: 30\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
    });
    assert!(matches!(
        got.unwrap(),
        Dispatch::Sent {
            next: Next::RetryAt(_),
            ..
        }
    ));
    drop(e);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='held'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='cancelled'"),
        1
    );
    d.restart();
    let proc = d.process;
    let restarted = d.write(move |w| ai7_tasks::engine::restart(w, proc));
    assert_eq!(restarted.held.len(), 1);
}

#[tokio::test]
async fn stored_receipt_can_be_collected_during_cooling() {
    use ai7_runtime::guard::Answered;
    let d = Desk::new();
    let l = through("m-1");
    let mut p = d.whole(&d.open_with(2, &[&l]));
    p.spans[0].to.paragraph = p.draft[2].id;
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let calls = Arc::new(AtomicUsize::new(0));
    let sent = run(&e, &d, p.clone(), &l, fake(200, SUCCESS, &calls)).await;
    let Dispatch::Sent { attempt, .. } = sent else {
        panic!()
    };
    let mut other = p.clone();
    other.place = 1;
    other.spans[0].from.paragraph = other.draft[5].id;
    other.spans[0].to.paragraph = other.draft[8].id;
    let limited = run(
        &e,
        &d,
        other,
        &l,
        fake_with_header(
            429,
            r#"{"error":{"code":"slow_down"}}"#,
            "retry-after: 50\r\n",
            &calls,
        ),
    )
    .await;
    assert!(
        matches!(
            limited,
            Dispatch::Sent {
                next: Next::RetryAt(_),
                ..
            }
        ),
        "{limited:?}"
    );
    let result = run(&e, &d, p, &l, http::prepare(request()).unwrap()).await;
    assert!(
        matches!(result,Dispatch::Local(Answered::Collect{attempt:a}) if a==attempt),
        "{result:?}"
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
}

#[tokio::test]
async fn failure_count_write_error_identifies_the_receipt_to_rewrite() {
    let d = Desk::new();
    let l = through("m-1");
    let p = d.whole(&d.open_with(1, &[&l]));
    let lib = d.machine.shelf().library();
    let e = Engine::new(lib, d.process);
    lib.run(|w|{w.execute_batch("CREATE TRIGGER full BEFORE INSERT ON failure_counts BEGIN SELECT RAISE(ABORT,'合成丢写'); END;").unwrap();Ok(())}).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    assert!(
        timed(&e, &d, &p, &l, fake(503, "{}", &calls), 100)
            .await
            .is_err()
    );
    let ids = e.pending_writes(&d.store()).unwrap();
    assert_eq!(ids.len(), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
        1
    );
    lib.run(|w| {
        w.execute_batch("DROP TRIGGER full").unwrap();
        Ok(())
    })
    .unwrap();
    e.retry_write(&d.store(), ids[0]).unwrap();
    assert!(e.pending_writes(&d.store()).unwrap().is_empty());
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
}

#[tokio::test]
async fn a_different_gateway_cannot_borrow_this_account() {
    let d = Desk::new();
    let l = through("m-1");
    let p = d.whole(&d.open_with(1, &[&l]));
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let first = http::prepare(request()).unwrap();
    confirm(&d, &e, &l, &first);
    let listener = ai7_tests::local_listener();
    listener.set_nonblocking(true).unwrap();
    let mut r = request();
    r.endpoint =
        ConfirmedAddress::confirm(&format!("http://{}/v1", listener.local_addr().unwrap()))
            .unwrap();
    let other = http::prepare(r).unwrap();
    let sending = Sending {
        request: other.digest(),
        sent: vec![],
        used: vec![],
    };
    assert!(matches!(
        e.send(&d.store(), p, l, sending, d.now(), other)
            .await
            .unwrap(),
        Dispatch::Blocked(Blocked::ConfirmAddress)
    ));
    assert!(listener.accept().is_err());
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 0);
}

#[tokio::test]
async fn stale_request_time_does_not_advance_the_engines_clock() {
    let d = Desk::new();
    let line = through("m-1");
    let p = d.whole(&d.open_with(1, &[&line]));
    let calls = Arc::new(AtomicUsize::new(0));
    let e = Engine::using_clock(d.machine.shelf().library(), d.process, &|| {
        Duration::from_secs(200)
    });
    let got = timed(
        &e,
        &d,
        &p,
        &line,
        fake_with_header(
            429,
            r#"{"error":{"code":"slow_down"}}"#,
            "retry-after: 90\r\n",
            &calls,
        ),
        200,
    )
    .await
    .unwrap();
    assert!(matches!(
        got,
        Dispatch::Sent {
            next: Next::RetryAt(_),
            ..
        }
    ));
    let next = timed(&e, &d, &p, &line, http::prepare(request()).unwrap(), 100)
        .await
        .unwrap();
    assert!(matches!(next,Dispatch::Blocked(Blocked::Cooling{until}) if until.as_secs()>=290));
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='held' AND not_before>=290"),
        1
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
}

#[tokio::test]
async fn losing_the_retry_before_departure_can_take_over_the_last_refusal() {
    let mut d = Desk::new();
    let line = through("m-1");
    let p = d.whole(&d.open_with(1, &[&line]));
    let calls = Arc::new(AtomicUsize::new(0));
    let e = Engine::using_clock(d.machine.shelf().library(), d.process, &|| {
        Duration::from_secs(200)
    });
    let got = timed(
        &e,
        &d,
        &p,
        &line,
        fake_with_header(
            429,
            r#"{"error":{"code":"slow_down"}}"#,
            "retry-after: 10\r\n",
            &calls,
        ),
        200,
    )
    .await
    .unwrap();
    assert!(matches!(
        got,
        Dispatch::Sent {
            next: Next::RetryAt(_),
            ..
        }
    ));
    drop(e);
    d.sql("UPDATE run_steps SET state='running',not_before=NULL WHERE state='held'");
    assert!(matches!(
        d.register(&p, &line),
        ai7_runtime::guard::Answered::Go(_)
    ));
    d.restart();
    let process = d.process;
    let r = d.write(move |w| ai7_tasks::engine::restart(w, process));
    assert_eq!(r.ready.len(), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='cancelled'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='ready'"),
        1
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

fn fake(status: u16, body: &str, counter: &Arc<AtomicUsize>) -> http::Prepared {
    fake_with_header(status, body, "", counter)
}
fn fake_with_header(
    status: u16,
    body: &str,
    header: &'static str,
    counter: &Arc<AtomicUsize>,
) -> http::Prepared {
    let listener = ai7_tests::local_listener();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let body = body.to_string();
    let calls = counter.clone();
    let mut req = request();
    req.endpoint = ConfirmedAddress::confirm(&url).unwrap();
    std::thread::spawn(move || {
        let (mut s, _) = listener.accept().unwrap();
        let mut bytes = [0u8; 8192];
        let n = s.read(&mut bytes).unwrap();
        assert!(n > 0);
        calls.fetch_add(1, Ordering::SeqCst);
        write!(
            s,
            "HTTP/1.1 {status} X\r\n{header}content-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
    });
    http::prepare(req).unwrap()
}

#[tokio::test]
async fn rotation_asks_before_parking_and_freezes_the_first_pool_to_recover() {
    use ai7_model::probe::{Cooling, Member, PoolId, RotationPool, Same};
    use ai7_tasks::engine::Rotation;
    let d = Desk::new();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = through("m-1");
    let mut b = through("m-1");
    b.pool = "other".into();
    b.credential = 7;
    let member = |l: &Through| Member {
        account: l.route.account.to_string(),
        same: Same {
            provider: "test".into(),
            site: "site".into(),
            recipient: "org".into(),
            deployment: "m-1".into(),
            billing: "payg".into(),
        },
        quota_pool_id: Some(PoolId(l.pool.clone())),
    };
    let pool = RotationPool::new(vec![member(&a), member(&b)]).unwrap();
    let mut cooling = Cooling::default();
    let mut official = b.clone();
    official.route.track = ai7_protocol::ops::settings::Track::OfficialClient;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    assert!(
        Rotation::start(
            &pool,
            &mut cooling,
            vec![a.clone(), official],
            a.route.account,
            now
        )
        .is_err()
    );
    let mut rotation = Rotation::start(
        &pool,
        &mut cooling,
        vec![a.clone(), b.clone()],
        a.route.account,
        now,
    )
    .unwrap();
    let p = d.whole(&d.open_with(1, &[&a, &b]));
    let e = Engine::new(d.machine.shelf().library(), d.process);
    for (i, (status, body)) in [
        (
            429,
            r#"{"error":{"code":"organization_spend_limit_exceeded"}}"#,
        ),
        (402, "{}"),
    ]
    .into_iter()
    .enumerate()
    {
        let http = fake_with_header(status, body, "retry-after: 600\r\n", &calls);
        confirm(&d, &e, rotation.line().unwrap(), &http);
        let sending = Sending {
            request: http.digest(),
            sent: vec![],
            used: vec![],
        };
        let mut tick = d.now();
        tick.at = now as i64;
        let result = e
            .send_in_pool(&d.store(), p.clone(), &mut rotation, sending, tick, http)
            .await
            .unwrap();
        if i == 0 {
            assert!(
                matches!(result, Dispatch::Sent{next:Next::SwitchTo(id),..} if id==b.route.account),
                "{result:?}"
            );
            assert_eq!(rotation.line(), Some(&b));
            assert_eq!(
                d.count("SELECT count(*) FROM tasks WHERE state='running'"),
                1
            );
        } else {
            assert!(
                matches!(result, Dispatch::Sent{next:Next::ScheduleAt(at),..} if at.as_secs()>=now+598),
                "{result:?}"
            );
            let plan = rotation.scheduled().unwrap();
            assert_eq!(
                (&plan.frozen.route, plan.frozen.login, &plan.pool),
                (&a.route, a.credential, &a.pool)
            );
            assert_eq!(
                d.count("SELECT count(*) FROM tasks WHERE state='interrupted'"),
                1
            );
            assert_eq!(rotation.line(), None);
            assert_eq!(d.count("SELECT count(*) FROM run_steps WHERE state='parked' AND json_extract(why,'$.refusal')='window_exhausted'"),1);
        }
        assert_eq!(calls.load(Ordering::SeqCst), i + 1);
        assert_eq!(
            d.count("SELECT count(*) FROM attempts WHERE received_at IS NOT NULL"),
            (i + 1) as i64
        );
    }
}

#[test]
fn after_already_trying_busy_still_reaches_the_editor() {
    use ai7_tasks::{
        engine::Trying,
        recovery::{self, By, Checked, Event, No, Plan, Standing, Then},
    };
    let mut out = Vec::new();
    let plan = Plan {
        pool: "a".into(),
        resets_at: 100,
        since: 1,
        standing: Standing::Scheduled,
        rescheduled: 0,
        idle: 0,
    };
    let Then::Go(t) = recovery::step(
        Some(&plan),
        "p",
        &Event::Knock {
            by: By::Timer,
            late: 0,
            switch_on: true,
        },
    )
    .then
    else {
        panic!()
    };
    let plan = Plan {
        standing: Standing::Triggering {
            process: "p".into(),
        },
        ..plan
    };
    {
        let mut trying = Trying::new(t, |answer| out.push(answer));
        trying.asked();
        let turn = trying.checked(Some(&plan), "p", Checked::Busy, 0);
        assert_eq!(turn.then, Then::Refuse(No::Busy));
    }
    assert_eq!(out, [No::AlreadyTrying, No::Busy]);
}
#[tokio::test]
async fn receipt_failure_allows_only_another_local_write() {
    let d = Desk::new();
    let calls = Arc::new(AtomicUsize::new(0));
    let line = through("m-1");
    let p = d.whole(&d.open_with(1, &[&line]));
    let e = Engine::new(d.machine.shelf().library(), d.process);
    d.sql("CREATE TRIGGER lost BEFORE UPDATE ON attempts WHEN NEW.stage='received' BEGIN SELECT RAISE(ABORT,'合成丢写'); END");
    let http = fake(500, "{}", &calls);
    confirm(&d, &e, &line, &http);
    let sending = Sending {
        request: http.digest(),
        sent: vec![],
        used: vec![],
    };
    assert!(
        e.send(&d.store(), p, line, sending, d.now(), http)
            .await
            .is_err()
    );
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='maybe_sent'"),
        1
    );
    assert!(!e.recheck_storage(&d.store()).unwrap());
    d.sql("DROP TRIGGER lost");
    let id = d.machine.in_book(0, "SELECT id FROM attempts")[0]
        .parse()
        .unwrap();
    assert!(matches!(
        e.retry_write(&d.store(), id).unwrap(),
        Dispatch::Sent {
            next: Next::Never,
            ..
        }
    ));
    assert!(e.recheck_storage(&d.store()).unwrap());
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE stage='received'"),
        1
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

async fn run(e: &Engine<'_>, d: &Desk, p: Piece, line: &Through, http: http::Prepared) -> Dispatch {
    confirm(d, e, line, &http);
    let sending = Sending {
        request: http.digest(),
        sent: vec![],
        used: vec![],
    };
    e.send(&d.store(), p, line.clone(), sending, d.now(), http)
        .await
        .unwrap()
}

#[tokio::test]
async fn two_matching_400s_stop_only_the_same_kind_across_restart() {
    let mut d = Desk::new();
    let calls = Arc::new(AtomicUsize::new(0));
    let line = through("m-1");
    let body = r#"{"error":{"code":"bad_option","message":"合成保密片段"}}"#;
    let mut p = d.whole(&d.open_with(3, &[&line]));
    for i in 0..2 {
        p.place = i;
        p.spans[0].from.paragraph = p.draft[i as usize].id;
        p.spans[0].to.paragraph = p.draft[i as usize].id;
        let e = Engine::new(d.machine.shelf().library(), d.process);
        let dispatched = run(&e, &d, p.clone(), &line, fake(400, body, &calls)).await;
        assert!(matches!(dispatched, Dispatch::Sent { .. }));
        drop(e);
        d.restart();
    }
    let e = Engine::new(d.machine.shelf().library(), d.process);
    p.place = 2;
    assert_eq!(e.blocked(&line, &p).unwrap(), Some(Blocked::SameError));
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE outcome='unknown'"),
        2
    );
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 0);
    assert!(
        d.machine
            .in_library("SELECT what FROM failure_counts WHERE instr(what||scope,'合成保密片段')>0")
            .is_empty()
    );
}

#[tokio::test]
async fn unknown_rate_limit_stops_the_whole_lane_but_not_another_model() {
    let d = Desk::new();
    let calls = Arc::new(AtomicUsize::new(0));
    let line = through("m-1");
    let p = d.whole(&d.open_with(2, &[&line]));
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let reply = run(&e, &d, p.clone(), &line, fake(429, "{}", &calls)).await;
    assert!(matches!(
        reply,
        Dispatch::Sent {
            next: Next::Never,
            ..
        }
    ));
    assert!(matches!(
        e.blocked(&line, &p).unwrap(),
        Some(Blocked::Cooling { .. })
    ));
    assert_eq!(e.blocked(&through("m-2"), &p).unwrap(), None);
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='unknown'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM tasks WHERE state='running'"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}
fn confirm(d: &Desk, e: &Engine<'_>, line: &Through, http: &http::Prepared) {
    let address = http.address().as_str().to_string();
    let l = line.clone();
    d.machine
        .shelf()
        .library()
        .run(move |w| {
            w.execute(
                "INSERT OR REPLACE INTO model_accounts(id,name,provider,site,pool,address,epoch)
            VALUES(?1,'假账号',?2,?3,?4,?5,?6)",
                (
                    l.route.account.to_string(),
                    &l.route.provider,
                    &l.site,
                    &l.pool,
                    &address,
                    l.credential,
                ),
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    assert!(e.confirm_address(line, http.address()).unwrap());
}

#[tokio::test]
async fn restore_invalidates_local_confirmation_before_any_registration() {
    let d = Desk::new();
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let line = through("m-1");
    let p = d.whole(&d.open_with(1, &[&line]));
    let calls = Arc::new(AtomicUsize::new(0));
    let http = fake(402, "{}", &calls);
    confirm(&d, &e, &line, &http);
    d.machine.shelf().library().run(|w|{
        w.execute("INSERT INTO partition_versions(area,version) VALUES('text',1) ON CONFLICT DO UPDATE SET version=version+1",[]).unwrap();Ok(())
    }).unwrap();
    let sending = Sending {
        request: http.digest(),
        sent: vec![],
        used: vec![],
    };
    assert!(matches!(
        e.send(&d.store(), p, line, sending, d.now(), http)
            .await
            .unwrap(),
        Dispatch::Blocked(Blocked::ConfirmAddress)
    ));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 0);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}
