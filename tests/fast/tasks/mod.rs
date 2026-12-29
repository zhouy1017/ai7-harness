//! 闸门接上回放走一遍全程：登记、出站、回执，六种故障各一次。

mod desk;
mod restart;

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ai7_lab::ledger::FileLedger;
use ai7_model::{
    cli::OfficialClient,
    http::{Format, Request, Secret},
    send::{Attempt, SendKey, Timeouts, register},
};
use ai7_replay::{FakeClock, Fault, Library, Parts, Player, RequestSnapshot};
use ai7_tasks::engine::{Blocked, Gate, Lane, Next, Track};

const WINDOW: &str = "他把那封信压在镇纸底下。";
const ANSWER: &str = "没有发现错字。";

fn lane(track: Track) -> Lane {
    Lane {
        track,
        provider: "replay".into(),
        site: "local".into(),
        account: "pool".into(),
        model: "m-1".into(),
    }
}

fn request() -> Request {
    Request {
        format: Format::ChatCompletions,
        endpoint: "http://127.0.0.1:1/v1".into(),
        key: Secret::new("fake-no-key".into()),
        model: "m-1".into(),
        fixed: String::new(),
        text: WINDOW.into(),
        max_output_tokens: 100,
        timeouts: Timeouts::default(),
        session: None,
    }
}

fn now() -> Duration {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap()
}

/// 每种故障过一遍产品的闸门、三步发送态和回放。返回该怎么办、同一道接着能不能发。
async fn send_with(fault: Fault, process: &str) -> (Next, Option<Blocked>) {
    let snapshot = RequestSnapshot::new(Parts {
        kind: "proofread",
        skills: &[],
        windows: &[WINDOW],
        prompt: "找出错别字。",
        fixed: "",
        text: WINDOW,
        model: "m-1",
        output_format: 1,
        upstream: None,
        tools: false,
    });
    let player = Player::new(Library::default(), FakeClock::at(0));
    player.inject(&snapshot, 1, fault).unwrap();
    let served = player.ask_or_synthetic(&snapshot, ANSWER).unwrap();

    let work = ai7_tests::new_data_dir();
    let ledger = FileLedger::open(&work).unwrap();
    let gate = Gate::new();
    let attempt = Attempt {
        key: SendKey("k".into()),
        step: "s".into(),
        process: process.into(),
        number: 1,
    };
    let permit = gate.acquire(&lane(Track::Direct), now()).unwrap();
    let registered = register(&ledger, attempt.clone()).await.unwrap();
    let departure = registered.depart().await.map_err(|(error, _)| error);
    let arrived = served.send(request(), departure.unwrap()).await.unwrap();
    let settled = arrived.settle().await.map_err(|(error, _)| error).unwrap();
    let next = permit.settle(&attempt, &settled.outcome, now());
    let after = gate.acquire(&lane(Track::Direct), now()).err();
    drop(ledger);
    std::fs::remove_dir_all(work).unwrap();
    (next, after)
}

#[tokio::test(flavor = "multi_thread")]
async fn each_of_the_six_faults_gets_the_right_handling() {
    let cooling = |after: Option<Blocked>| matches!(after, Some(Blocked::Cooling { .. }));

    let (next, after) = send_with(Fault::Truncate { keep_chars: 2 }, "p1").await;
    assert_eq!((next, after), (Next::MissingPartOnly, None));

    let (next, after) = send_with(Fault::Disconnect { keep_chars: 2 }, "p2").await;
    assert_eq!((next, after), (Next::Never, None));

    let asked = now();
    let fault = Fault::RateLimit {
        wait_seconds: Some(30),
    };
    let (next, after) = send_with(fault, "p3").await;
    assert!(
        matches!(next, Next::RetryAt(at) if at >= asked + Duration::from_secs(30)),
        "{next:?}"
    );
    assert!(cooling(after), "{after:?}");

    let (next, after) = send_with(Fault::RateLimit { wait_seconds: None }, "p4").await;
    assert!(matches!(next, Next::RetryAt(_)), "{next:?}");
    assert!(cooling(after), "{after:?}");

    // 回执里的重置时间来自真钟，只到整秒，留一点余量。
    let asked = now();
    let fault = Fault::WindowExhausted {
        reset_after: Some(3_600),
    };
    let (next, after) = send_with(fault, "p5").await;
    assert!(
        matches!(next, Next::ScheduleAt(at)
            if at.as_secs() >= asked.as_secs() + 3_600 && at.as_secs() <= asked.as_secs() + 3_660),
        "{next:?}"
    );
    assert!(cooling(after), "{after:?}");

    let fault = Fault::WindowExhausted { reset_after: None };
    let (next, after) = send_with(fault, "p6").await;
    assert_eq!((next, after), (Next::WaitForEditor, Some(Blocked::Halted)));
}

#[test]
fn the_product_gate_refuses_every_official_client() {
    let gate = Gate::new();
    for client in [
        OfficialClient::Claude,
        OfficialClient::Codex,
        OfficialClient::Agy,
    ] {
        assert_eq!(
            gate.acquire(&lane(Track::Client(client)), now())
                .unwrap_err(),
            Blocked::ClientNotProven
        );
    }
}
