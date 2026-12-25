//! 盯住会出事的地方：拿相近的顶替、级别报高、错误里漏稿件、录制里混进密钥或私稿。
//!
//! 这里没有异步运行时，只验到假接口发出的字节。
//! 从放行条走到回执的一整趟，要在带 tokio 的测试里做（`tests/fast`）。

use std::{
    io::{Read, Write},
    net::TcpStream,
};

use ai7_model::send::{Answer, Outcome, Refusal, Text, UnknownReason};
use serde_json::{Value, json};

use super::*;

const WINDOW: &str = "他把那封信压在镇纸底下。";
const PROMPT: &str = "找出错别字。";
const ANSWER: &str = "没有发现错字。";

fn parts<'a>() -> Parts<'a> {
    Parts {
        kind: "proofread",
        skills: &["typo"],
        windows: &[WINDOW],
        prompt: PROMPT,
        fixed: PROMPT,
        text: WINDOW,
        model: "m-1",
        output_format: 1,
        upstream: None,
        tools: false,
    }
}

fn call() -> RequestSnapshot {
    RequestSnapshot::new(parts())
}

fn recording(id: &str, request: &RequestSnapshot) -> Value {
    json!({"id": id, "request": request, "answer": ANSWER})
}

fn file(recordings: Vec<Value>) -> String {
    json!({"format": "ai7.replay/1", "source": {"kind": "synthetic"}, "recordings": recordings})
        .to_string()
}

fn library(recordings: Vec<Value>) -> Library {
    let mut library = Library::default();
    let mut file: Value = serde_json::from_str(&file(recordings)).unwrap();
    file["source"] = json!({"kind": "public_sample", "sha256": SAMPLE1});
    library.load(&file.to_string()).unwrap();
    library
}

const SAMPLE1: &str = "b8a3dbde0aa8a1ec7265f9ae3fe47877759e7947c5ab69682cd0a8f424a8d483";

fn clock() -> FakeClock {
    FakeClock::at(1_000_000)
}

fn player() -> Player {
    Player::new(library(vec![recording("r1", &call())]), clock())
}

fn completed(text: &str) -> Outcome {
    Outcome::Completed(Answer {
        text: Text(text.into()),
        model: Some("m-1".into()),
    })
}

#[test]
fn the_same_request_replays_as_verbatim() {
    let served = player().ask(&call()).unwrap();
    assert_eq!(served.level, Level::Verbatim);
    assert_eq!(served.outcome, completed(ANSWER));
    assert_eq!(served.recording.as_deref(), Some("r1"));
    assert!(served.differences.is_empty());
}

#[test]
fn an_edited_prompt_still_replays_but_says_so() {
    let edited = RequestSnapshot::new(Parts {
        prompt: "请找出错别字。",
        fixed: "请找出错别字。",
        ..parts()
    });
    let served = player().ask(&edited).unwrap();
    assert_eq!(served.level, Level::PromptChanged);
    assert_eq!(served.differences, ["提示词", "请求正文"]);
    assert_eq!(served.outcome, completed(ANSWER));
}

#[test]
fn another_model_is_not_verbatim() {
    let other = RequestSnapshot::new(Parts {
        model: "m-2",
        ..parts()
    });
    let served = player().ask(&other).unwrap();
    assert_eq!(served.level, Level::PromptChanged);
    assert_eq!(served.differences, ["模型", "请求正文"]);
}

#[test]
fn a_different_kind_skill_or_window_is_never_substituted() {
    let cases = [
        (
            Parts {
                kind: "summarize",
                ..parts()
            },
            "调用种类",
        ),
        (
            Parts {
                skills: &["style"],
                ..parts()
            },
            "技能",
        ),
        (
            Parts {
                windows: &["他把那封信压在镇纸下面。"],
                ..parts()
            },
            "窗口内容",
        ),
    ];
    for (changed, field) in cases {
        let error = player().ask(&RequestSnapshot::new(changed)).unwrap_err();
        assert_eq!(error.code, Code::NoMatch);
        let text = error.to_string();
        assert!(text.contains(field), "{text}");
        assert!(!text.contains("那封信"), "{text}");
    }
}

#[test]
fn two_equally_good_candidates_are_not_picked_between() {
    let one = RequestSnapshot::new(Parts {
        fixed: "版本一",
        ..parts()
    });
    let two = RequestSnapshot::new(Parts {
        fixed: "版本二",
        ..parts()
    });
    let player = Player::new(
        library(vec![recording("r1", &one), recording("r2", &two)]),
        clock(),
    );
    assert_eq!(player.ask(&call()).unwrap_err().code, Code::Ambiguous);
    assert_eq!(player.ask(&two).unwrap().recording.as_deref(), Some("r2"));
}

#[test]
fn tool_calls_replay_only_verbatim() {
    let recorded = RequestSnapshot::new(Parts {
        tools: true,
        ..parts()
    });
    let player = Player::new(library(vec![recording("r1", &recorded)]), clock());
    assert_eq!(player.ask(&recorded).unwrap().level, Level::Verbatim);
    let edited = RequestSnapshot::new(Parts {
        tools: true,
        fixed: "改过",
        ..parts()
    });
    assert_eq!(player.ask(&edited).unwrap_err().code, Code::NoMatch);
    let mut derived = recording("r1", &recorded);
    derived["derived"] = json!(true);
    let player = Player::new(library(vec![derived]), clock());
    assert_eq!(player.ask(&recorded).unwrap_err().code, Code::NoMatch);
}

#[test]
fn a_changed_upstream_drags_the_whole_chain_down() {
    let first = call();
    let second = |upstream| {
        RequestSnapshot::new(Parts {
            kind: "report",
            upstream: Some(upstream),
            ..parts()
        })
    };
    let player = Player::new(
        library(vec![
            recording("r1", &first),
            recording("r2", &second("旧的上游结果")),
        ]),
        clock(),
    );
    assert_eq!(player.ask(&first).unwrap().level, Level::Verbatim);
    let served = player.ask(&second("新的上游结果")).unwrap();
    assert_eq!(served.level, Level::PromptChanged);
    assert_eq!(served.differences, ["上游依赖"]);
    let report = player.report();
    assert_eq!(report.chain, Some(Level::PromptChanged));
    assert_eq!(report.counts[&Level::Verbatim], 1);
    assert_eq!(report.counts[&Level::PromptChanged], 1);
}

#[test]
fn a_missing_recording_is_a_failure_unless_the_test_supplies_a_stand_in() {
    let player = Player::new(Library::default(), clock());
    assert_eq!(player.ask(&call()).unwrap_err().code, Code::NoMatch);
    let served = player.ask_or_synthetic(&call(), "编的应答").unwrap();
    assert_eq!(served.level, Level::Synthetic);
    assert_eq!(served.recording, None);
    assert_eq!(player.report().missing, 2);
    assert_eq!(player.report().chain, Some(Level::Synthetic));
}

#[test]
fn handwritten_and_derived_recordings_are_labelled() {
    let mut library = Library::default();
    library.load(&file(vec![recording("r1", &call())])).unwrap();
    let served = Player::new(library, clock()).ask(&call()).unwrap();
    assert_eq!(served.level, Level::Synthetic);

    let mut derived = recording("r1", &call());
    derived["derived"] = json!(true);
    let player = Player::new(self::library(vec![derived]), clock());
    assert_eq!(player.ask(&call()).unwrap().level, Level::Derived);
}

#[test]
fn a_new_output_format_needs_an_upgrade_function() {
    let newer = RequestSnapshot::new(Parts {
        output_format: 3,
        ..parts()
    });
    let mut player = player();
    assert_eq!(player.ask(&newer).unwrap_err().code, Code::CannotUpgrade);
    player.add_upgrade("proofread", 1, |old| Some(format!("二版：{old}")));
    player.add_upgrade("proofread", 2, |old| Some(format!("三版：{old}")));
    let served = player.ask(&newer).unwrap();
    assert_eq!(served.level, Level::FormatUpgraded);
    assert_eq!(served.outcome, completed(&format!("三版：二版：{ANSWER}")));
    player.add_upgrade("proofread", 2, |_| None);
    assert_eq!(player.ask(&newer).unwrap_err().code, Code::CannotUpgrade);
}

#[test]
fn scripted_faults_hit_the_named_attempt_and_repeat_exactly() {
    let run = || {
        let player = player();
        let on = call();
        player
            .inject(
                &on,
                1,
                Fault::RateLimit {
                    wait_seconds: Some(5),
                },
            )
            .unwrap();
        player
            .inject(
                &on,
                2,
                Fault::WindowExhausted {
                    reset_after: Some(7200),
                },
            )
            .unwrap();
        player
            .inject(&on, 3, Fault::Truncate { keep_chars: 2 })
            .unwrap();
        player
            .inject(&on, 4, Fault::Disconnect { keep_chars: 2 })
            .unwrap();
        let outcomes: Vec<_> = (0..5).map(|_| player.ask(&on).unwrap().outcome).collect();
        assert_eq!(player.report().unused_faults, 0);
        outcomes
    };
    let refused = Outcome::Refused;
    let expected = [
        refused(Refusal::RateLimited {
            wait_seconds: Some(5),
        }),
        refused(Refusal::WindowExhausted {
            resets_at: Some(1_007_200),
        }),
        refused(Refusal::Truncated {
            partial: Answer {
                text: Text("没有".into()),
                model: Some("m-1".into()),
            },
        }),
        refused(Refusal::Unknown {
            reason: UnknownReason::NoEnding,
        }),
        completed(ANSWER),
    ];
    assert_eq!(run(), expected);
    assert_eq!(run(), expected);
}

#[test]
fn the_fake_clock_decides_the_reset_time() {
    let clock = clock();
    let player = Player::new(library(vec![recording("r1", &call())]), clock.clone());
    clock.advance(100);
    player
        .inject(
            &call(),
            1,
            Fault::WindowExhausted {
                reset_after: Some(700),
            },
        )
        .unwrap();
    assert_eq!(
        player.ask(&call()).unwrap().outcome,
        Outcome::Refused(Refusal::WindowExhausted {
            resets_at: Some(1_000_800)
        })
    );
}

#[test]
fn a_script_the_real_parser_would_read_differently_is_refused() {
    let player = player();
    for fault in [
        Fault::RateLimit {
            wait_seconds: Some(601),
        },
        Fault::WindowExhausted {
            reset_after: Some(600),
        },
        Fault::WindowExhausted {
            reset_after: Some(32 * 24 * 3600),
        },
    ] {
        let error = player.inject(&call(), 1, fault).unwrap_err();
        assert_eq!(error.code, Code::BadScript);
    }
    let fault = Fault::Truncate { keep_chars: 1 };
    assert_eq!(
        player.inject(&call(), 0, fault).unwrap_err().code,
        Code::BadScript
    );
    player.inject(&call(), 2, fault).unwrap();
    assert_eq!(player.report().unused_faults, 1);
}

fn load(text: &str) -> Result<(), Error> {
    Library::default().load(text)
}

#[test]
fn recordings_from_unadmitted_sources_are_refused() {
    let with = |source: Value| {
        let mut bad: Value = serde_json::from_str(&file(vec![recording("r1", &call())])).unwrap();
        bad["source"] = source;
        load(&bad.to_string()).unwrap_err().code
    };
    let other = "0".repeat(64);
    assert_eq!(
        with(json!({"kind": "public_sample", "sha256": other})),
        Code::NotAdmitted
    );
    assert_eq!(with(json!({"kind": "editor_manuscript"})), Code::BadFile);
    assert_eq!(with(Value::Null), Code::BadFile);
}

#[test]
fn the_admitted_list_matches_the_sample_books() {
    // 只按名字读这五个，不列目录。
    let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../SampleBooks");
    for (name, digest) in ADMITTED {
        let bytes = std::fs::read(folder.join(name)).unwrap();
        assert_eq!(digest_bytes(&bytes), digest, "{name}");
    }
}

#[test]
fn a_file_with_anything_like_a_secret_is_refused_whole() {
    // 一眼假的字串，拼出来写，免得被仓库的密钥扫描当真。
    let fakes = [
        format!("sk-{}", "FAKE".repeat(6)),
        format!("Bearer {}", "FAKE".repeat(6)),
        format!("AKIA{}", "FAKE".repeat(4)),
        format!("-----BEGIN {} KEY-----", "PRIVATE"),
    ];
    for fake in fakes {
        let mut second = recording("r2", &call());
        second["request"]["model"] = json!("m-2");
        second["answer"] = json!(format!("前面 {fake} 后面"));
        let mut library = Library::default();
        let text = file(vec![recording("r1", &call()), second]);
        // 换成转义写法也要认出来。
        let escaped = text.replace("sk-", "\\u0073k-");
        for text in [text, escaped] {
            let error = library.load(&text).unwrap_err();
            assert_eq!(error.code, Code::SecretFound);
            assert!(!error.to_string().contains("FAKE"), "{error}");
        }
        assert!(library.is_empty());
    }
    load(&file(vec![recording(
        "risk-assessment-of-a-long-hyphenated-name",
        &call(),
    )]))
    .unwrap();
}

#[test]
fn broken_files_are_refused_without_quoting_them() {
    let mut extra = recording("r1", &call());
    extra[WINDOW] = json!(1);
    let mut bad_id = recording("r1", &call());
    bad_id["id"] = json!(WINDOW);
    let mut wrong_type = recording("r1", &call());
    wrong_type["derived"] = json!(WINDOW);
    for text in [
        file(vec![extra]),
        file(vec![bad_id]),
        file(vec![wrong_type]),
        file(vec![recording("r1", &call()), recording("r1", &call())]),
        file(vec![recording("r1", &call()), recording("r2", &call())]),
        file(vec![]).replace("ai7.replay/1", "ai7.replay/2"),
        format!("{{ {WINDOW}"),
    ] {
        let error = load(&text).unwrap_err();
        assert_eq!(error.code, Code::BadFile, "{error}");
        assert!(!error.to_string().contains("那封信"), "{error}");
    }
}

#[test]
fn request_snapshots_change_only_when_updated_on_purpose() {
    let path = ai7_tests::new_data_dir().join("snapshot.json");
    let edited = RequestSnapshot::new(Parts {
        fixed: "改过",
        ..parts()
    });
    let missing = check_snapshot(&path, &[("first", &call())]).unwrap_err();
    assert_eq!(missing.code, Code::SnapshotChanged);
    assert!(!path.exists());
    update_snapshot(&path, &[("first", &call())]).unwrap();
    check_snapshot(&path, &[("first", &call())]).unwrap();
    let written = std::fs::read_to_string(&path).unwrap();
    assert!(!written.contains("那封信") && !written.contains(PROMPT));
    let error = check_snapshot(&path, &[("first", &edited)]).unwrap_err();
    assert!(error.to_string().contains("first"), "{error}");
    assert!(check_snapshot(&path, &[]).is_err());
}

/// 当一回客户端，把假接口发回来的整段收下。
fn fetch(reply: Reply) -> String {
    let address = reply.serve().unwrap();
    let mut stream = TcpStream::connect(address).unwrap();
    stream
        .write_all(b"POST /v1 HTTP/1.1\r\ncontent-length: 2\r\n\r\n{}")
        .unwrap();
    let mut got = String::new();
    stream.read_to_string(&mut got).unwrap();
    got
}

#[test]
fn the_local_endpoint_speaks_the_scripted_bytes() {
    let player = player();
    player
        .inject(&call(), 2, Fault::Disconnect { keep_chars: 2 })
        .unwrap();
    player
        .inject(
            &call(),
            3,
            Fault::WindowExhausted {
                reset_after: Some(7200),
            },
        )
        .unwrap();
    let ask = || fetch(player.ask(&call()).unwrap().reply("m-1"));

    let whole = ask();
    assert!(whole.starts_with("HTTP/1.1 200"), "{whole}");
    assert!(whole.contains(ANSWER) && whole.contains("\"stop\"") && whole.ends_with("[DONE]\n\n"));
    let cut = ask();
    assert!(cut.contains("没有") && !cut.contains("发现") && !cut.contains("[DONE]"));
    let spent = ask();
    assert!(spent.starts_with("HTTP/1.1 429") && spent.contains("retry-after: 7200\r\n"));
}
