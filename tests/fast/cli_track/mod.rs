//! 官方客户端整条走一遍，发送记录用真的落盘那一种；反例用 `tests/fixtures09/faults/environment/` 里的。
//!
//! 只启动自己编的假客户端，不碰本机真的那几家。

use std::{ffi::OsString, fs, path::Path};

use ai7_lab::ledger::FileLedger;
use ai7_model::{
    cli::{
        Answer, Behaviour, Channel, Installed, Login, Manuscript, NotGiven, NotProven,
        OfficialClient, Prepared, Request, Room, Seat, SignedIn, Surroundings, ToolKind, Version,
        What, check_installed, check_signed_in, prepare,
    },
    send::{Attempt, SendKey, Settled, Timeouts, register},
};
use serde_json::{Value, json};

#[path = "../../../crates/ai7-model/src/cli/tests/fake.rs"]
mod fake;

use fake::Fake;

const MANUSCRIPT: &str = "他把那封信压在镇纸底下。";
const MODEL: &str = "m-1";

#[tokio::test]
async fn production_rejects_a_direct_departure_without_launching_a_client() {
    use crate::tasks::desk::{Desk, through};
    use ai7_model::send::{Outcome, Refusal, UnknownReason};
    let fake = Fake::new("claude");
    let d = Desk::new();
    let p = d.whole(&d.open(1));
    let sent = d.send(&p, &through(MODEL));
    let (reply, _) = prepare(request(OfficialClient::Claude, &fake))
        .unwrap()
        .run_and_watch(sent)
        .await;
    assert!(matches!(
        reply.outcome(),
        Outcome::Refused(Refusal::Unknown {
            reason: UnknownReason::ClientNotStarted
        })
    ));
    assert!(!fake.started());
    d.receive(reply.sent().attempt(), reply.receipt());
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE outcome='unknown'"),
        1
    );
}

fn fault(name: &str) -> Value {
    let file = ai7_tests::fixture("faults/environment").join(name.to_owned() + ".json");
    serde_json::from_str(&fs::read_to_string(file).unwrap()).unwrap()
}

fn texts(list: &Value) -> Vec<&str> {
    let list = list.as_array().unwrap();
    list.iter().map(|one| one.as_str().unwrap()).collect()
}

fn client_of(fault: &Value) -> OfficialClient {
    match fault["input"]["client"].as_str().unwrap() {
        "claude" => OfficialClient::Claude,
        "codex" => OfficialClient::Codex,
        "agy" => OfficialClient::Agy,
        other => panic!("不认得 {other}"),
    }
}

fn request(client: OfficialClient, fake: &Fake) -> Request {
    Request {
        client,
        program: fake.program.clone(),
        model: MODEL.into(),
        text: MANUSCRIPT.into(),
        work_root: fake.home.join("work"),
        environment: fake.environment(),
        timeouts: Timeouts::default(),
    }
}

async fn run(home: &Path, prepared: Prepared) -> (Settled, Behaviour) {
    let ledger = FileLedger::open(&home.join("ledger")).unwrap();
    let attempt = Attempt {
        key: SendKey("k".into()),
        step: "s".into(),
        process: "p".into(),
        number: 1,
    };
    let registered = register(&ledger, attempt).await.unwrap();
    let departure = registered.depart().await.unwrap();
    let (arrived, behaviour) = prepared.run_lab_and_watch(departure).await;
    (arrived.settle().await.unwrap(), behaviour)
}

/// 不管带来什么，客户端只拿到白名单里的。
#[tokio::test(flavor = "multi_thread")]
async fn no_key_or_address_reaches_the_client() {
    const VALUE: &str = "合成-不是真的";
    for name in [
        "en-01-api-key-leak",
        "en-02-base-url-leak",
        "en-03-suffix-case-variants",
        "en-04-non-whitelisted-vars-dropped",
        "en-09-missing-env-clear-leaks-all",
    ] {
        let fault = fault(name);
        let fake = Fake::new("claude");
        let parent = fault["input"]["parent_environment"].as_array().unwrap();
        let environment = parent
            .iter()
            .map(|one| {
                let text = |field: &str| OsString::from(one[field].as_str().unwrap());
                (text("name"), text("value"))
            })
            .collect();
        let request = Request {
            environment,
            ..request(OfficialClient::Claude, &fake)
        };
        run(&fake.home, prepare(request).unwrap()).await;

        let given = fake.seen("env");
        let given: Vec<_> = given
            .split('\0')
            .filter_map(|one| one.split_once('='))
            .map(|(name, value)| (name.to_ascii_uppercase(), value))
            .collect();
        let expected = &fault["expected"];
        for dropped in texts(&expected["child_environment_dropped"]) {
            let dropped = dropped.to_ascii_uppercase();
            assert!(
                given.iter().all(|(name, _)| *name != dropped),
                "{name}：{dropped}"
            );
        }
        let mut kept: Vec<_> = given
            .iter()
            .filter(|(_, value)| value.contains(VALUE))
            .map(|(name, _)| name.as_str())
            .collect();
        kept.sort_unstable();
        assert_eq!(kept, texts(&expected["child_environment_kept"]), "{name}");
        for ending in ["_API_KEY", "_BASE_URL"] {
            assert!(given.iter().all(|(name, _)| !name.ends_with(ending)));
        }
    }
}

/// 动用了工具：结果作废，另交一条记录。
#[tokio::test(flavor = "multi_thread")]
async fn a_tool_event_voids_the_answer_and_is_recorded() {
    for (name, kind) in [
        ("en-07-tool-event-invalidates-answer", ToolKind::ReadFile),
        ("en-08-readonly-read-event-recorded", ToolKind::ReadFile),
    ] {
        let fault = fault(name);
        let client = client_of(&fault);
        let fake = Fake::new(client.program_name());
        let output = fault["input"]["output_lines"].as_array().unwrap();
        let output: String = output.iter().map(|line| format!("{line}\n")).collect();
        fake.set("output", &output);
        let (settled, behaviour) = run(&fake.home, prepare(request(client, &fake)).unwrap()).await;
        let outcome = serde_json::to_value(&settled.outcome).unwrap();
        assert_eq!(outcome, fault["expected"]["outcome"], "{name}");
        assert!(behaviour.used_any_tool());
        assert_eq!(behaviour.tools_used.get(&kind), Some(&1), "{name}");
    }
}

/// 在它自己那台“电脑”上装好、登录好的一家。
fn installed(client: OfficialClient) -> (Fake, Installed, Surroundings) {
    let fake = Fake::new(client.program_name());
    match client {
        OfficialClient::Claude => {
            let said = json!({"loggedIn":true,"authMethod":"claude.ai"}).to_string();
            fake.answers("auth status", &said, "", 0);
        }
        OfficialClient::Codex => {
            fake.answers("login status", "", "Logged in using ChatGPT\n", 0);
        }
        OfficialClient::Agy => fake.answers("login --status", "", "", 0),
    }
    // 正式的查找在 Mac 上还会看几个公用目录，那里可能有真的，所以不在这里叫。
    let installed = Installed {
        client,
        program: fake.program.clone(),
        channel: Channel::Unknown,
        is_shell: false,
        version: Ok(Version {
            numbers: [9, 0, 0],
            text: "9.0.0".into(),
        }),
        fingerprint: None,
    };
    let around = Surroundings {
        work_root: fake.home.join("work"),
        environment: fake.environment(),
    };
    (fake, installed, around)
}

async fn sign_in(installed: &Installed, around: &Surroundings) -> SignedIn {
    let seat = Seat::take(installed.clone(), &Login::Existing, around.clone())
        .await
        .unwrap();
    seat.check_login(None).await.unwrap()
}

/// 只读模式、逐项关过，都不算证明。没有证据，稿件连启动都到不了。
#[tokio::test(flavor = "multi_thread")]
async fn a_client_without_proof_never_gets_a_manuscript() {
    for name in [
        "en-05-readonly-flag-still-has-tools",
        "en-06-readonly-client-cannot-prove-no-tools",
    ] {
        let fault = fault(name);
        assert_eq!(fault["expected"]["allowed_to_send_manuscript"], false);
        let client = client_of(&fault);
        let (fake, installed, around) = installed(client);
        let manuscript = Manuscript {
            model: MODEL.into(),
            text: MANUSCRIPT.into(),
            room: Room {
                window: 1_000_000,
                reserved_output: 1_000,
            },
            timeouts: Timeouts::default(),
        };
        let refused = sign_in(&installed, &around)
            .await
            .prepare_manuscript(manuscript)
            .await
            .unwrap_err();
        assert_eq!(refused, NotGiven::NotProven(NotProven::NeverTested));
        assert!(!fake.home.join("seen/args").exists(), "{name}");
    }
}

/// 自测走的是同一条登记和放行的路，稿件一个字也没有。
#[tokio::test(flavor = "multi_thread")]
async fn a_self_test_goes_through_the_ledger() {
    let client = OfficialClient::Codex;
    let (fake, installed, around) = installed(client);
    let help: String = ["json", "ephemeral", "sandbox", "skip-git-repo-check"]
        .into_iter()
        .chain(["ignore-user-config", "ignore-rules", "model"])
        .map(|one| format!("  --{one}\n"))
        .collect();
    fake.answers("exec --help", &help, "", 0);
    let report = check_installed(client, Some(&installed), &around).await;
    assert!(report.passed(), "{report:?}");

    let output = [
        json!({"type":"turn.started"}),
        json!({"type":"item.completed","item":{"id":"i","type":"agent_message","text":"{\"ready\":true}"}}),
        json!({"type":"turn.completed","usage":{"input_tokens":1,"cached_input_tokens":0,"output_tokens":1}}),
    ];
    let output: String = output.iter().map(|line| format!("{line}\n")).collect();
    fake.set("output", &output);
    let signed_in = sign_in(&installed, &around).await;
    let account = signed_in.account().clone();
    let prepared = signed_in
        .prepare_self_test(MODEL.into(), Timeouts::default())
        .unwrap();
    let (settled, behaviour) = run(&fake.home, prepared).await;
    let report = check_signed_in(client, Ok(&account), Some((&settled.outcome, &behaviour)));
    assert!(report.passed(), "{report:?}");
    // 说不出是谁、读不到额度，都不挡。
    let not_done = report.0.iter().filter(|one| one.answer == Answer::NotDone);
    let not_done: Vec<_> = not_done.map(|one| one.what).collect();
    assert_eq!(not_done, [What::Identity, What::Quota]);

    let sent = fake.seen("stdin");
    assert!(sent.contains("连通测试") && !sent.contains(MANUSCRIPT));
    let ledger = fs::read_to_string(fake.home.join("ledger/sends.jsonl")).unwrap();
    assert_eq!(ledger.lines().count(), 3, "登记、放行、结局各一行");
}
