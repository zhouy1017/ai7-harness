//! 能不能给书稿：没有证据就不给，放不下也不给。

use super::*;
use proven::{NotProven as Why, judge, launch_mark};

/// 只在测试里用的一份登记，写着这一个验过。正式的登记是空的。
pub(super) fn register_of(installed: &Installed) -> String {
    json!({"format":"ai7.no_tools/1","proven":[proof_of(installed)]}).to_string()
}

fn proof_of(installed: &Installed) -> Value {
    json!({
        "client": installed.client.program_name(),
        "version": installed.version.as_ref().unwrap().text,
        "fingerprint": installed.fingerprint.as_ref().unwrap().as_str(),
        "launch": launch_mark(installed.client),
        "checked_on": "2026-12-28",
        "evidence": "测试里自拟的",
    })
}

async fn signed_in(fake: &Fake, installed: &Installed) -> SignedIn {
    let seat = Seat::take(installed.clone(), &Login::Existing, fake.around())
        .await
        .unwrap();
    seat.check_login(None).await.unwrap()
}

/// 随软件发的登记现在是空的，三家一律不给，连启动都不启动。
#[tokio::test]
async fn nothing_is_proven_yet() {
    let shipped = proven::read(proven::SHIPPED).expect("随软件发的登记读不懂");
    assert_eq!(shipped.proven.len(), 0, "加了证据，这条用例要跟着改");
    for client in ALL {
        let fake = Fake::new(client, &lines(&good(client, "好")), 0)
            .versioned("9.0.0")
            .signed_in();
        let installed = fake.found().await;
        assert_eq!(may_receive_manuscript(&installed), Err(Why::NeverTested));
        let refused = signed_in(&fake, &installed)
            .await
            .prepare_manuscript(manuscript())
            .await
            .unwrap_err();
        assert_eq!(refused, NotGiven::NotProven(Why::NeverTested));
        assert!(refused.for_editor(client).contains("不把书稿给它"));
        assert!(!fake.home.join("seen/args").exists());
        assert!(!fake.home.join("seen/stdin").exists());
    }
}

/// 有一样对不上，就是没有证明。
#[tokio::test]
async fn proof_is_tied_to_version_and_program_and_launch() {
    let client = OfficialClient::Claude;
    let fake = Fake::new(client, "", 0).versioned("2.1.300");
    let installed = fake.found().await;
    let good = proof_of(&installed);
    let with = |changes: &[(&str, &str)]| {
        let mut proof = good.clone();
        for (field, value) in changes {
            proof[*field] = json!(value);
        }
        proof
    };
    let judged = |proofs: &[&Value]| {
        let register = json!({"format":"ai7.no_tools/1","proven":proofs});
        judge(&register.to_string(), &installed)
    };
    assert_eq!(judged(&[&good]), Ok(()));
    assert_eq!(judged(&[]), Err(Why::NeverTested));
    let codex = with(&[("client", "codex")]);
    assert_eq!(judged(&[&codex]), Err(Why::NeverTested));
    let version = with(&[("version", "2.1.301")]);
    assert_eq!(judged(&[&version]), Err(Why::OtherVersion));
    let program = with(&[("fingerprint", "00")]);
    assert_eq!(judged(&[&program]), Err(Why::OtherProgram));
    let launch = with(&[("launch", "00")]);
    assert_eq!(judged(&[&launch]), Err(Why::OtherLaunch));
    // 说最接近的那个原因，和先后无关。
    assert_eq!(
        judged(&[&launch, &program, &version]),
        Err(Why::OtherLaunch)
    );
    assert_eq!(judged(&[&version, &program]), Err(Why::OtherProgram));
    assert_eq!(judged(&[&version, &launch, &good]), Ok(()));

    // 看不出是哪个版本、哪个程序的，不猜。
    let register = register_of(&installed);
    for unknown in [
        Installed {
            version: Err(NoAnswer::TooSlow),
            ..installed.clone()
        },
        Installed {
            fingerprint: None,
            ..installed.clone()
        },
    ] {
        assert_eq!(judge(&register, &unknown), Err(Why::CannotTell));
    }

    // 登记读不懂、说不出哪天验的、写了不认得的字段，都当作没有。
    let mut undated = good.clone();
    undated["checked_on"] = json!("");
    let mut baseless = good.clone();
    baseless.as_object_mut().unwrap().remove("evidence");
    let mut extra = good.clone();
    extra["note"] = json!("x");
    for proof in [undated, baseless, extra] {
        assert_eq!(judged(&[&proof]), Err(Why::NeverTested));
    }
    let other_format = register.replace("ai7.no_tools/1", "ai7.no_tools/2");
    for register in ["", "[]", &register[1..], &other_format] {
        assert_eq!(judge(register, &installed), Err(Why::NeverTested));
    }
}

#[test]
fn launch_marks_differ_between_clients() {
    let marks = ALL.map(launch_mark);
    assert!(marks[0] != marks[1] && marks[1] != marks[2] && marks[0] != marks[2]);
}

/// 证明过、放得下的，才真的给它。
#[tokio::test]
async fn a_proven_client_gets_the_manuscript() {
    for client in ALL {
        let fake = Fake::new(client, &lines(&toolless(client, "好")), 0)
            .versioned("9.0.0")
            .signed_in();
        let installed = fake.found().await;
        let prepared = signed_in(&fake, &installed)
            .await
            .prepare_manuscript_by(&register_of(&installed), manuscript())
            .await
            .unwrap();
        let (settled, _) = depart(prepared).await;
        assert_eq!(settled.outcome, completed(client, "好"));
        assert!(fake.seen("stdin").contains(MANUSCRIPT));
    }
}

/// 找到以后它自己升级了：记着的指纹还对得上，程序已经不是那个。
#[tokio::test]
async fn a_client_that_changed_since_is_refused() {
    let client = OfficialClient::Codex;
    let fake = Fake::new(client, "", 0).versioned("0.180.0").signed_in();
    let installed = fake.found().await;
    let register = register_of(&installed);
    let signed_in = signed_in(&fake, &installed).await;
    // 先挪走再写，不然连共用的那一份也改了。
    fs::rename(&fake.program, fake.home.join("old")).unwrap();
    fs::write(&fake.program, "新的").unwrap();
    let refused = signed_in.prepare_manuscript_by(&register, manuscript());
    let refused = refused.await.unwrap_err();
    assert_eq!(refused, NotGiven::NotProven(Why::OtherProgram));
    assert!(!fake.home.join("seen/args").exists());
}

#[tokio::test]
async fn a_manuscript_that_does_not_fit_is_not_started() {
    let client = OfficialClient::Claude;
    let fake = Fake::new(client, "", 0).versioned("2.1.300").signed_in();
    let installed = fake.found().await;
    let long = Manuscript {
        text: "长".repeat(300_001),
        ..manuscript()
    };
    let refused = signed_in(&fake, &installed)
        .await
        .prepare_manuscript_by(&register_of(&installed), long)
        .await
        .unwrap_err();
    assert!(matches!(refused, NotGiven::DoesNotFit(_)), "{refused:?}");
    assert!(!fake.home.join("seen/args").exists());
    // 名字不对的，也在启动以前拦下。
    let bad = Manuscript {
        model: "--help".into(),
        ..manuscript()
    };
    let refused = signed_in(&fake, &installed)
        .await
        .prepare_manuscript_by(&register_of(&installed), bad)
        .await
        .unwrap_err();
    assert_eq!(refused, NotGiven::NotRunnable(NotRunnable::BadModelName));
}

#[test]
fn room_counts_the_reserved_output_and_the_compaction_line() {
    use OfficialClient::{Agy, Claude, Codex};
    let fits = |client, chars, window, reserved_output| {
        let room = Room {
            window,
            reserved_output,
        };
        check_room(client, chars, room)
    };
    // 窗口、留出来的输出、装到多满会压缩，刚好和多一个字。
    for (client, chars, window, reserved) in [
        (Claude, 200_000 - 33_000 - 10_000 - 32_000, 200_000, 32_000),
        (Codex, 200_000 / 10 * 9 - 20_000 - 16_000, 200_000, 16_000),
        (Agy, 90_000 - 40_000 - 8_000, 100_000, 8_000),
        // 窗口再大，也只用到验过的长度。
        (Claude, 300_000 - 10_000 - 64_000, 1_000_000, 64_000),
        (Codex, 200_000 - 20_000, 1_000_000, 0),
        (Agy, 100_000 - 40_000, 1_000_000, 0),
    ] {
        assert_eq!(fits(client, chars, window, reserved), Ok(()), "{client:?}");
        let over = fits(client, chars + 1, window, reserved).unwrap_err();
        assert_eq!(over.needed, over.limit + 1);
        assert!(fits(client, chars, window, reserved + 1).is_err());
        assert!(fits(client, chars, window.min(200_000) / 2, reserved).is_err());
    }
    // 离谱的数不能绕回去变成放得下。
    for client in ALL {
        assert!(fits(client, 0, 0, 0).is_err());
        assert!(fits(client, u64::MAX, u64::MAX, u64::MAX).is_err());
        assert!(fits(client, 1, 1_000_000, u64::MAX).is_err());
    }
}

#[tokio::test]
async fn version_is_checked_before_preparing_and_sending() {
    let fake = Fake::new(OfficialClient::Codex, "", 0)
        .versioned("9.0.0")
        .signed_in();
    let installed = fake.found().await;
    let register = register_of(&installed);
    let prepared = signed_in(&fake, &installed)
        .await
        .prepare_manuscript_by(&register, manuscript())
        .await
        .unwrap();
    let fake = fake.versioned("9.0.1");
    let (settled, _) = depart(prepared).await;
    assert_eq!(why(&settled.outcome), UnknownReason::ClientNotStarted);
    assert!(!fake.home.join("seen/stdin").exists());
    let refused = signed_in(&fake, &installed)
        .await
        .prepare_manuscript_by(&register, manuscript())
        .await
        .unwrap_err();
    assert_eq!(refused, NotGiven::NotProven(Why::OtherVersion));
}

#[tokio::test]
async fn replacing_a_prepared_client_blocks_delivery() {
    use std::io::Write;
    let fake = Fake::new(OfficialClient::Codex, "", 0)
        .versioned("9.0.0")
        .signed_in();
    let installed = fake.found().await;
    let prepared = signed_in(&fake, &installed)
        .await
        .prepare_manuscript_by(&register_of(&installed), manuscript())
        .await
        .unwrap();
    let old = fake.home.join("old");
    fs::rename(&fake.program, &old).unwrap();
    fs::copy(old, &fake.program).unwrap();
    fs::OpenOptions::new()
        .append(true)
        .open(&fake.program)
        .unwrap()
        .write_all(b"changed")
        .unwrap();
    let (settled, _) = depart(prepared).await;
    assert!(!fake.home.join("seen/stdin").exists());
    assert_eq!(why(&settled.outcome), UnknownReason::ClientNotStarted);
}
