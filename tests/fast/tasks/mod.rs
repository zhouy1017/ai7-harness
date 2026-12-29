//! 闸门接上回放走一遍全程：登记、出站、回执，六种故障各一次。

pub(crate) mod desk;
mod dispatch;
mod restart;
mod tree;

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
    let mut line = desk::through("m-1");
    if let Track::Client(client) = track {
        line.route.track = ai7_protocol::ops::settings::Track::OfficialClient;
        line.site = client.program_name().to_string();
    }
    Lane::of(&line).unwrap()
}
#[test]
fn every_refusal_fixture_goes_through_the_gate() {
    use ai7_model::send::Outcome;
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures09/faults/refusals");
    let mut n = 0;
    for file in std::fs::read_dir(dir).unwrap() {
        let path = file.unwrap().path();
        if path.extension().is_none_or(|ext| ext != "json") {
            continue;
        }
        let doc: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let expected = &doc["expected"];
        let outcome: Outcome = serde_json::from_value(expected["outcome"].clone()).unwrap();
        let now = Duration::from_secs(doc["input"]["now"].as_u64().unwrap_or(1787184000));
        let gate = Gate::new();
        let attempt = Attempt {
            key: SendKey("key".into()),
            step: "step".into(),
            process: "p".into(),
            number: 1,
        };
        let next = gate
            .acquire(&lane(Track::Direct), now)
            .unwrap()
            .settle(&attempt, &outcome, now);
        let class = expected["outcome"]["class"].as_str().unwrap();
        match class {
            "rate_limited" => assert!(matches!(next,Next::RetryAt(at) if at>=now)),
            "window_exhausted" => {
                if let Some(reset) = expected["outcome"]["resets_at"].as_u64() {
                    assert_eq!(next, Next::ScheduleAt(Duration::from_secs(reset)));
                } else {
                    assert_eq!(next, Next::WaitForEditor)
                }
            }
            "balance_exhausted" => assert_eq!(next, Next::NextPoolOrPause),
            "context_too_long" => assert_eq!(next, Next::LessInput),
            "truncated" => assert_eq!(next, Next::MissingPartOnly),
            "unknown" => assert_eq!(next, Next::Never),
            _ => panic!("新的拒单种类"),
        }
        n += 1;
    }
    assert!(n >= 16);
}

#[tokio::test(flavor = "multi_thread")]
async fn guarded_http_saves_the_receipt_once_without_error_text() {
    use std::io::{Read, Write};
    let d = desk::Desk::new();
    let piece = d.whole(&d.open(1));
    let line = desk::through("m-1");
    let listener = ai7_tests::local_listener();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut bytes = [0; 8192];
        let n = stream.read(&mut bytes).unwrap();
        assert!(bytes[..n].starts_with(b"POST /v1/chat/completions "));
        let body = format!(r#"{{"error":{{"code":"odd_error","message":"{WINDOW}"}}}}"#);
        write!(stream,"HTTP/1.1 400 Bad\r\nx-request-id: req-7\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",body.len()).unwrap();
    });
    let mut input = request();
    input.endpoint = ai7_model::http::ConfirmedAddress::confirm(&base).unwrap();
    let prepared = ai7_model::http::prepare(input).unwrap();
    let departed = d.send(&piece, &line);
    let id = departed.attempt();
    let (returned, noted) = prepared.send_noting(departed).await;
    server.join().unwrap();
    assert!(!format!("{noted:?}").contains(WINDOW));
    assert_eq!(noted.error.unwrap().code.as_deref(), Some("odd_error"));
    d.receive(id, returned.receipt());
    d.receive(id, returned.receipt());
    returned.record(&d.store());
    assert_eq!(d.count("SELECT count(*) FROM attempts WHERE received_at IS NOT NULL AND json_extract(note,'$.request')='req-7'"),1);
    assert_eq!(
        d.count(&format!(
            "SELECT count(*) FROM attempts WHERE instr(receipt||note,'{WINDOW}')>0"
        )),
        0
    );
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 0);
}

#[test]
fn neither_observation_changes_dispatch_cooling_rotation_or_resume() {
    use ai7_model::{
        probe::{Cooling, Member, PoolId, QuotaSnapshot, Recovery, RotationPool, Same},
        send::{Ended, Outcome, Refusal, Tokens, UsageEntry},
    };
    use ai7_tasks::recovery::{self, Ending, Event};
    let d = desk::Desk::new();
    let p = d.whole(&d.open(1));
    let line = desk::through("m-1");
    let attempt = Attempt {
        step: "s".into(),
        number: 1,
        key: SendKey("k".into()),
        process: "p".into(),
    };
    let decide = || {
        assert!(matches!(
            ai7_runtime::guard::look(&d.store().read().unwrap(), &p, &line, &d.now()).unwrap(),
            ai7_runtime::guard::Answered::Go(_)
        ));
        let now = Duration::from_secs(10);
        let gate = Gate::new();
        let lane = lane(Track::Direct);
        let refusal = Refusal::WindowExhausted {
            resets_at: Some(400),
        };
        let outcome = Outcome::Refused(refusal.clone());
        let next = gate
            .acquire(&lane, now)
            .unwrap()
            .settle(&attempt, &outcome, now);
        let after = gate.acquire(&lane, now).unwrap_err();
        let members = ["a", "b"].map(|a| Member {
            account: a.into(),
            quota_pool_id: Some(PoolId(a.into())),
            same: Same {
                provider: "p".into(),
                site: "s".into(),
                recipient: "r".into(),
                deployment: "m".into(),
                billing: "payg".into(),
            },
        });
        let pool = RotationPool::new(members.into()).unwrap();
        let rotation = Recovery::new(&pool).after("a", &refusal, &mut Cooling::default(), 10);
        let turn = recovery::step(
            None,
            "p",
            &Event::Refused {
                ending: Ending {
                    outcome: &outcome,
                    pool: "a",
                    exhausted: None,
                    received_at: 10,
                },
                wanted: true,
                switch_on: true,
            },
        );
        (next, after, rotation, turn)
    };
    let baseline = decide();
    for amount in [0, 100, 1_000_000] {
        let usage = UsageEntry {
            attempt: attempt.clone(),
            ended: Ended::Completed,
            sent_chars: amount,
            elapsed_ms: amount,
            first_byte_ms: None,
            tokens: Tokens {
                fresh: Some(amount),
                ..Default::default()
            },
        };
        let quota = QuotaSnapshot {
            usable: Some(amount > 0),
            amounts: vec![],
            windows: vec![],
            fetched_at: amount,
        };
        d.sql(&format!("INSERT OR REPLACE INTO usage_journal(id,kind,task,work,sent_characters,fresh) VALUES('test','sent','{}','check',{}, {})",p.order.task,usage.sent_chars,usage.tokens.fresh.unwrap()));
        d.machine.catalog(&format!(
            "INSERT OR REPLACE INTO quota_snapshots(account,bucket,body) VALUES('{}','test','{}')",
            line.route.account,
            serde_json::to_string(&quota).unwrap()
        ));
        assert_eq!(decide(), baseline);
    }
}

fn request() -> Request {
    Request {
        format: Format::ChatCompletions,
        endpoint: ai7_model::http::ConfirmedAddress::confirm("http://127.0.0.1/v1").unwrap(),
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
