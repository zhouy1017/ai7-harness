//! 公开查额接本机假服务，和“额度只给人看”。

use std::{
    io::{Read, Write},
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

use ai7_model::{
    http::{ConfirmedAddress, Secret},
    probe::{
        Amount, AmountKind, Cooling, Member, PoolId, QueryFailure, QuotaApi, QuotaReading,
        QuotaRequest, QuotaSnapshot, Recovery, ResetTime, RotationPool, Same, Step, WindowSpan,
        WindowState, query_quota,
    },
    send::Refusal,
};

fn reply(status: u16, headers: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status} X\r\n{headers}content-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    )
}

fn ok(body: &str) -> String {
    reply(200, "", body)
}

/// 按先后回给定的几份应答。返回基础地址和收到的请求。
fn serve(replies: Vec<String>) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = ai7_tests::local_listener();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let requests = Arc::clone(&seen);
    thread::spawn(move || {
        for reply in replies {
            let (mut stream, _) = listener.accept().unwrap();
            let mut got = Vec::new();
            let mut piece = [0; 4096];
            while !got.windows(4).any(|end| end == b"\r\n\r\n") {
                let size = stream.read(&mut piece).unwrap();
                assert!(size > 0, "请求头没收全");
                got.extend_from_slice(&piece[..size]);
            }
            requests
                .lock()
                .unwrap()
                .push(String::from_utf8_lossy(&got).into_owned());
            stream.write_all(reply.as_bytes()).unwrap();
        }
    });
    (base, seen)
}

async fn query(api: QuotaApi, base: &str, previous: Option<QuotaSnapshot>) -> QuotaReading {
    query_quota(QuotaRequest {
        api: Some(api),
        base: ConfirmedAddress::confirm(base).unwrap(),
        current: base.to_owned(),
        key: Secret::new("fake-no-key".into()),
        timeout: Duration::from_secs(20),
        previous,
    })
    .await
}

async fn read(api: QuotaApi, body: &str) -> QuotaReading {
    let (base, _) = serve(vec![ok(body)]);
    query(api, &base, None).await
}

fn values(amounts: &[Amount]) -> Vec<(AmountKind, Option<&str>, Option<&str>)> {
    amounts
        .iter()
        .map(|a| (a.kind, a.value.as_deref(), a.unit.as_deref()))
        .collect()
}

#[tokio::test]
async fn amounts_are_listed_as_given() {
    let body = r#"{"is_available":true,"balance_infos":[
        {"currency":"CNY","total_balance":"110.00","granted_balance":"10.00","topped_up_balance":"99.00"},
        {"currency":"USD","total_balance":"0.00"}]}"#;
    let (base, seen) = serve(vec![ok(body)]);
    let snapshot = query(QuotaApi::DeepSeek, &base, None)
        .await
        .snapshot
        .unwrap();
    use AmountKind::{Granted, ToppedUp, Total};
    // 不相加、不换算；没给的是未知，给了零的才是零。
    assert_eq!(
        values(&snapshot.amounts),
        [
            (Total, Some("110.00"), Some("CNY")),
            (Granted, Some("10.00"), Some("CNY")),
            (ToppedUp, Some("99.00"), Some("CNY")),
            (Total, Some("0.00"), Some("USD")),
            (Granted, None, Some("USD")),
            (ToppedUp, None, Some("USD")),
        ]
    );
    assert_eq!(snapshot.usable, Some(true));
    let stored = serde_json::to_string(&snapshot).unwrap();
    assert_eq!(
        serde_json::from_str::<QuotaSnapshot>(&stored).unwrap(),
        snapshot
    );

    let request = seen.lock().unwrap().concat();
    assert!(request.starts_with("GET /user/balance "), "{request}");
    assert!(request.contains("authorization: Bearer fake-no-key"));
}

#[tokio::test]
async fn moonshot_keeps_a_negative_balance_and_guesses_no_currency() {
    let body = r#"{"code":0,"data":{"available_balance":46.58893,"voucher_balance":46.58893,
        "cash_balance":-3.5},"status":true}"#;
    let snapshot = read(QuotaApi::Moonshot, body).await.snapshot.unwrap();
    assert_eq!(
        values(&snapshot.amounts)[2],
        (AmountKind::Cash, Some("-3.5"), None)
    );
    let failed = read(QuotaApi::Moonshot, r#"{"code":7}"#).await;
    assert_eq!(failed.failed, Some(QueryFailure::Rejected(7)));
    assert_eq!(failed.snapshot, None);
}

#[tokio::test]
async fn windows_from_the_two_plans() {
    let body = r#"{"model_remains":[{"model_name":"general",
        "current_interval_used_percent":"8%","current_interval_status":1,"end_time":1800000000000,
        "current_weekly_used_percent":"100%","current_weekly_status":2}],
        "base_resp":{"status_code":0,"status_msg":"success"}}"#;
    let windows = read(QuotaApi::MiniMax, body)
        .await
        .snapshot
        .unwrap()
        .windows;
    assert_eq!(windows[0].used_percent.as_deref(), Some("8"));
    assert_eq!(
        windows[0].resets_at,
        Some(ResetTime::UnixMillis(1_800_000_000_000))
    );
    assert_eq!(windows[1].state, Some(WindowState::Exhausted));
    assert_eq!(windows[1].resets_at, None);
    let refused = r#"{"base_resp":{"status_code":1016}}"#;
    assert_eq!(
        read(QuotaApi::MiniMax, refused).await.failed,
        Some(QueryFailure::Rejected(1016))
    );

    let body = r#"{"usage":{"rolling":{"status":"ok","percent":30,"resetsAt":"2026-11-21T15:00:00.000Z"},
        "weekly":{"status":"rate-limited","percent":100}}}"#;
    let windows = read(QuotaApi::OpenCodeGo, body)
        .await
        .snapshot
        .unwrap()
        .windows;
    assert_eq!(windows[0].span, WindowSpan::FiveHours);
    assert_eq!(windows[0].used_percent.as_deref(), Some("30"));
    // 没给的那个窗口是未知，不是零。
    assert_eq!(windows[2].used_percent, None);
    assert_eq!(windows[2].state, None);
}

#[tokio::test]
async fn a_failed_query_keeps_the_last_one_with_its_time() {
    let previous = QuotaSnapshot {
        usable: None,
        amounts: Vec::new(),
        windows: Vec::new(),
        fetched_at: 123,
    };
    // 余额是读得懂的，只有超大这一点让它作废。
    let big = format!(
        r#"{{"balance_infos":[{{"total_balance":"5"}}],"x":"{}"}}"#,
        "a".repeat(300 * 1024)
    );
    for (answer, failure) in [
        (reply(401, "", "{}"), QueryFailure::Refused(401)),
        (ok("<html>"), QueryFailure::Unreadable),
        // 格式变了，一个认得的数都没有。
        (
            ok(r#"{"balance_infos":[{"amount":"5"}]}"#),
            QueryFailure::Unreadable,
        ),
        (ok(r#"{"balance_infos":[]}"#), QueryFailure::Unreadable),
        (ok(&big), QueryFailure::Unreadable),
    ] {
        let (base, _) = serve(vec![answer]);
        let got = query(QuotaApi::DeepSeek, &base, Some(previous.clone())).await;
        assert_eq!(got.failed, Some(failure));
        assert_eq!(got.snapshot, Some(previous.clone()));
    }
}

#[tokio::test]
async fn redirects_are_not_followed_and_a_changed_address_gets_no_key() {
    let (other, elsewhere) = serve(vec![ok("{}")]);
    let moved = reply(302, &format!("location: {other}/user/balance\r\n"), "");
    let (base, _) = serve(vec![moved]);
    let got = query(QuotaApi::DeepSeek, &base, None).await;
    assert_eq!(got.failed, Some(QueryFailure::Refused(302)));

    let request = |api, current: &str| QuotaRequest {
        api,
        base: ConfirmedAddress::confirm(&base).unwrap(),
        current: current.to_owned(),
        key: Secret::new("fake-no-key".into()),
        timeout: Duration::from_secs(20),
        previous: None,
    };
    let got = query_quota(request(Some(QuotaApi::DeepSeek), &other)).await;
    assert_eq!(got.failed, Some(QueryFailure::NeedsConfirmation));
    // 没写查额种类的：厂商未提供，什么都不发。
    let got = query_quota(request(None, &base)).await;
    assert_eq!(got.failed, Some(QueryFailure::NotProvided));
    assert_eq!(got.snapshot, None);
    assert!(elsewhere.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_silent_server_times_out() {
    let listener = ai7_tests::local_listener();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let got = query_quota(QuotaRequest {
        api: Some(QuotaApi::DeepSeek),
        base: ConfirmedAddress::confirm(&base).unwrap(),
        current: base,
        key: Secret::new("fake-no-key".into()),
        timeout: Duration::from_millis(200),
        previous: None,
    })
    .await;
    assert_eq!(got.failed, Some(QueryFailure::TimedOut));
}

/// 三个账号各一份额度，连着被拒，记下派给了谁。
fn dispatched() -> Vec<String> {
    let member = |account: &str| Member {
        account: account.into(),
        same: Same {
            provider: "deepseek".into(),
            site: "cn".into(),
            recipient: "org".into(),
            deployment: "m".into(),
            billing: "payg".into(),
        },
        quota_pool_id: Some(PoolId(format!("pool-{account}"))),
    };
    let pool = RotationPool::new(vec![member("a"), member("b"), member("c")]).unwrap();
    let mut cooling = Cooling::default();
    let mut recovery = Recovery::new(&pool);
    let mut account = pool.pick("a", &cooling, 10).unwrap().to_owned();
    let mut order = vec![account.clone()];
    let refusals = [
        Refusal::WindowExhausted {
            resets_at: Some(100),
        },
        Refusal::BalanceExhausted,
        Refusal::BalanceExhausted,
    ];
    for refusal in refusals {
        match recovery.after(&account, &refusal, &mut cooling, 10) {
            Step::SwitchTo(next) => account = next,
            Step::Stop(_) => break,
        }
        order.push(account.clone());
    }
    order.extend(pool.pick("b", &cooling, 100).map(str::to_owned));
    order
}

/// 黄金用例：查到的额度放大百倍、改成零、改成未知，派发次序一个字不变。
#[tokio::test]
async fn quota_numbers_change_no_dispatch() {
    let baseline = dispatched();
    assert_eq!(baseline, ["a", "b", "c", "a"]);
    let bodies = [
        r#"{"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"5.00"}]}"#,
        r#"{"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"500.00"}]}"#,
        r#"{"is_available":false,"balance_infos":[{"currency":"CNY","total_balance":"0.00"}]}"#,
        r#"{"balance_infos":[]}"#,
    ];
    for body in bodies {
        let reading = read(QuotaApi::DeepSeek, body).await;
        assert_eq!(dispatched(), baseline, "{reading:?}");
    }
}
