//! 两步自检：每一步答得出过、没过、没做和为什么。

use super::*;
use Answer::{Failed, NotDone, Passed};

fn answers(report: &Report) -> Vec<(What, Answer)> {
    for step in &report.0 {
        assert!(!step.why.is_empty());
        for jargon in ["token", "stdin", "JSON", "参数", "--", "error", "MCP"] {
            assert!(!step.why.contains(jargon), "{}", step.why);
        }
    }
    report.0.iter().map(|one| (one.what, one.answer)).collect()
}

fn why_of(report: &Report, what: What) -> &str {
    let step = report.0.iter().find(|one| one.what == what).unwrap();
    &step.why
}

/// 帮助里把要用的参数都列上。
fn help(client: OfficialClient) -> String {
    let arguments = client.arguments(MODEL);
    let long = arguments.iter().filter(|one| one.starts_with("--"));
    long.map(|one| format!("  {one} <x>  说明\n")).collect()
}

fn help_question(client: OfficialClient) -> &'static str {
    match client {
        OfficialClient::Codex => "exec --help",
        _ => "--help",
    }
}

async fn installed(fake: &Fake) -> Report {
    let found = fake.found().await;
    check_installed(fake.client, Some(&found), &fake.around()).await
}

#[tokio::test]
async fn a_good_install_passes() {
    for (client, version) in [
        (OfficialClient::Claude, "2.1.285"),
        (OfficialClient::Codex, "0.180.0-alpha.1"),
        (OfficialClient::Agy, "1.7.0"),
    ] {
        let fake = Fake::new(client, "", 0).versioned(version);
        fake.answers(help_question(client), &help(client), "", 0);
        let report = installed(&fake).await;
        assert_eq!(
            answers(&report),
            [
                (What::Installed, Passed),
                (What::Version, Passed),
                (What::Arguments, Passed)
            ]
        );
        assert!(report.passed());
        // 没有登录，也没有真正调用。
        assert_eq!(
            fake.seen("asked"),
            format!("--version\n{}\n", help_question(client))
        );
    }
}

#[tokio::test]
async fn a_missing_client_says_so() {
    for client in ALL {
        let fake = Fake::new(client, "", 0);
        let report = check_installed(client, None, &fake.around()).await;
        assert_eq!(
            answers(&report),
            [
                (What::Installed, Failed),
                (What::Version, NotDone),
                (What::Arguments, NotDone)
            ]
        );
        assert!(!report.passed());
        assert!(!fake.started());
    }
}

#[tokio::test]
async fn an_old_version_fails() {
    for (client, version) in [
        (OfficialClient::Claude, "2.1.99"),
        (OfficialClient::Codex, "0.178.9"),
        (OfficialClient::Agy, "1.6.0"),
    ] {
        let fake = Fake::new(client, "", 0).versioned(version);
        fake.answers(help_question(client), &help(client), "", 0);
        let report = installed(&fake).await;
        assert_eq!(answers(&report)[1], (What::Version, Failed));
        assert!(!report.passed());
        let why = why_of(&report, What::Version);
        assert!(why.contains(version) && why.contains("升级"), "{why}");
    }
}

#[tokio::test]
async fn an_argument_it_does_not_know_fails() {
    for client in ALL {
        let fake = Fake::new(client, "", 0).versioned("9.0.0");
        // 名字更长的那个不算。
        let short = help(client).replace("--sandbox <", "--sandbox-mode <");
        let short = short.replace("--safe-mode <", "--safe-mode-x <");
        fake.answers(help_question(client), &short, "", 0);
        let report = installed(&fake).await;
        // 这一家的帮助本来就列不全，看不出来，留到登录以后试。
        let expected = match client {
            OfficialClient::Claude => NotDone,
            _ => Failed,
        };
        assert_eq!(answers(&report)[2], (What::Arguments, expected));
        assert_eq!(report.passed(), client == OfficialClient::Claude);
    }
    // 帮助都问不出来。
    let fake = Fake::new(OfficialClient::Codex, "", 0).versioned("9.0.0");
    let report = installed(&fake).await;
    assert_eq!(answers(&report)[2], (What::Arguments, Failed));
}

#[tokio::test]
async fn a_client_that_will_not_start_fails() {
    let fake = Fake::new(OfficialClient::Claude, "", 0);
    fs::remove_file(&fake.program).unwrap();
    fs::write(&fake.program, "不是程序").unwrap();
    let report = installed(&fake).await;
    assert_eq!(
        answers(&report),
        [
            (What::Installed, Passed),
            (What::Version, Failed),
            (What::Arguments, NotDone)
        ]
    );
    assert!(!report.passed());
}

fn account(identity: bool, billing: Billing) -> Account {
    let identity = identity.then(|| Identity {
        shown: "w***@example.com".into(),
        mark: "m".into(),
    });
    Account { billing, identity }
}

fn behaviour(tools_left_on: Option<u32>, used: &[(ToolKind, u32)]) -> Behaviour {
    Behaviour {
        tools_left_on,
        tools_used: used.iter().copied().collect(),
        compaction: Compaction::NotReported,
    }
}

/// 登录以后不带稿试一次，整个走一遍。额度读不到，不挡。
#[tokio::test]
async fn a_self_test_carries_no_manuscript() {
    for client in ALL {
        let said = "好的。\n```json\n{\"ready\": true}\n```";
        let fake = Fake::new(client, &lines(&good(client, said)), 0)
            .versioned("9.0.0")
            .signed_in();
        let found = fake.found().await;
        // 没有证明过没有工具的，也能自测。
        assert!(may_receive_manuscript(&found).is_err());
        let seat = Seat::take(found, &Login::Existing, fake.around())
            .await
            .unwrap();
        let signed_in = seat.check_login(None).await.unwrap();
        let account = signed_in.account().clone();
        let prepared = signed_in
            .prepare_self_test(MODEL.into(), Timeouts::default())
            .unwrap();
        let (settled, did) = depart(prepared).await;
        let sent = fake.seen("stdin");
        assert!(sent.contains("这是一次连通测试"));
        assert!(!sent.contains(MANUSCRIPT));

        let report = check_signed_in(client, Ok(&account), Some((&settled.outcome, &did)));
        let identity = match client {
            OfficialClient::Claude => Passed,
            _ => NotDone,
        };
        assert_eq!(
            answers(&report),
            [
                (What::SignedIn, Passed),
                (What::Identity, identity),
                (What::Model, Passed),
                (What::Format, Passed),
                (What::Tools, Passed),
                (What::Quota, NotDone)
            ]
        );
        assert!(report.passed());
    }
}

#[test]
fn a_bad_login_stops_the_self_test() {
    let client = OfficialClient::Claude;
    for (problem, signed_in, identity) in [
        (LoginProblem::SignedOut, Failed, NotDone),
        (LoginProblem::NoAnswer(NoAnswer::TooSlow), Failed, NotDone),
        (LoginProblem::SomeoneElse, Passed, Failed),
        (LoginProblem::NoLongerSaysWho, Passed, Failed),
        (LoginProblem::OtherBilling, Passed, Failed),
    ] {
        let report = check_signed_in(client, Err(problem), None);
        assert_eq!(
            answers(&report),
            [
                (What::SignedIn, signed_in),
                (What::Identity, identity),
                (What::Model, NotDone),
                (What::Format, NotDone),
                (What::Tools, NotDone),
                (What::Quota, NotDone)
            ]
        );
        assert!(!report.passed());
    }
    // 登录好了，还没试，不算过。
    let account = account(true, Billing::Subscription);
    assert!(!check_signed_in(client, Ok(&account), None).passed());
}

#[test]
fn a_login_that_costs_extra_is_pointed_out() {
    let clean = behaviour(Some(0), &[]);
    let ready = Outcome::completed("{\"ready\":true}".into(), None);
    let account = account(false, Billing::ApiKey);
    let report = check_signed_in(OfficialClient::Codex, Ok(&account), Some((&ready, &clean)));
    assert!(report.passed());
    assert!(why_of(&report, What::SignedIn).contains("另外收费"));
}

#[test]
fn each_failed_try_says_why() {
    let account = account(true, Billing::Subscription);
    let judge = |outcome: &Outcome, did: &Behaviour| {
        let report = check_signed_in(OfficialClient::Agy, Ok(&account), Some((outcome, did)));
        let [.., model, format, tools, _] = answers(&report)[..] else {
            panic!("少了几步");
        };
        assert!(!report.passed() || (format.1, tools.1) == (Passed, Passed));
        ([model.1, format.1, tools.1], report)
    };
    let said = |text: &str| Outcome::completed(text.into(), None);
    let clean = behaviour(None, &[]);
    for text in ["", "好的", "{\"ready\":false}", "{\"ready\":true", "}{"] {
        let (steps, _) = judge(&said(text), &clean);
        assert_eq!(steps, [Passed, Failed, Passed], "{text}");
    }
    // 它动了工具：说得出哪几样、几次。
    let used = behaviour(Some(3), &[(ToolKind::ReadFile, 2), (ToolKind::Web, 1)]);
    let void = Outcome::unknown(UnknownReason::ToolUsed);
    let (steps, report) = judge(&void, &used);
    assert_eq!(steps, [Failed, NotDone, Failed]);
    let why = why_of(&report, What::Tools);
    assert!(
        why.contains("读电脑上的文件 2 次") && why.contains("上网 1 次"),
        "{why}"
    );
    // 开着没用，自测过得去，话要说清楚。
    let (steps, report) = judge(&said("{\"ready\":true}"), &behaviour(Some(3), &[]));
    assert_eq!(steps, [Passed, Passed, Passed]);
    assert!(why_of(&report, What::Tools).contains("不能给它书稿"));
    // 有总开关的那一家，关了还说有，不算过。
    let ready = said("{\"ready\":true}");
    let left_on = behaviour(Some(3), &[]);
    let tried = Some((&ready, &left_on));
    let report = check_signed_in(OfficialClient::Claude, Ok(&account), tried);
    assert_eq!(answers(&report)[4], (What::Tools, Failed));
    assert!(!report.passed());

    use UnknownReason as Why;
    let refused = |refusal| Outcome::Refused(refusal);
    for (outcome, hint) in [
        (refused(Refusal::BalanceExhausted), "额度"),
        (
            refused(Refusal::WindowExhausted { resets_at: None }),
            "额度",
        ),
        (refused(Refusal::RateLimited { wait_seconds: None }), "太忙"),
        (Outcome::unknown(Why::ClientSaysLimit), "额度"),
        (Outcome::unknown(Why::TotalTimeout), "网络"),
        (Outcome::unknown(Why::NoEnding), "网络"),
        (Outcome::unknown(Why::ClientNotStarted), "重新安装"),
        (Outcome::unknown(Why::WrongModel), "换一个模型"),
        (
            Outcome::unknown(Why::OtherRefusal { status: Some(401) }),
            "重新登录",
        ),
        (
            Outcome::unknown(Why::OtherRefusal { status: None }),
            "换一个模型",
        ),
    ] {
        let (steps, report) = judge(&outcome, &clean);
        assert_eq!(steps, [Failed, NotDone, NotDone]);
        assert!(why_of(&report, What::Model).contains(hint), "{outcome:?}");
    }
}
