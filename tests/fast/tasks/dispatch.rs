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

fn fake(status: u16, body: &str, counter: &Arc<AtomicUsize>) -> http::Prepared {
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
            "HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
    });
    http::prepare(req).unwrap()
}
#[tokio::test]
async fn receipt_failure_allows_only_another_local_write() {
    let d = Desk::new();
    let calls = Arc::new(AtomicUsize::new(0));
    let line = through("m-1");
    let p = d.whole(&d.open(1));
    let e = Engine::new(d.machine.shelf().library(), d.process);
    d.sql("CREATE TRIGGER lost BEFORE UPDATE ON attempts WHEN NEW.stage='received' BEGIN SELECT RAISE(ABORT,'合成丢写'); END");
    let http = fake(500, "{}", &calls);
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
    let mut p = d.whole(&d.open(3));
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
    assert_eq!(
        e.blocked(&line, &p, Duration::from_secs(100)).unwrap(),
        Some(Blocked::SameError)
    );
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
    let p = d.whole(&d.open(2));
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
        e.blocked(&line, &p, Duration::from_secs(100)).unwrap(),
        Some(Blocked::Cooling { .. })
    ));
    assert_eq!(
        e.blocked(&through("m-2"), &p, Duration::from_secs(100))
            .unwrap(),
        None
    );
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
