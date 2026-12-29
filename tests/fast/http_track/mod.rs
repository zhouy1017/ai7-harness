//! 接口直连和实验台接起来：本机假接口回一份回显了稿件的拒单，看它落在哪。

use std::{
    fs,
    io::{Read, Write},
    net::TcpStream,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

use ai7_lab::{
    engine::{Channel, Engine, FileJournal, Job},
    ledger::FileLedger,
};
use ai7_model::{
    http::{
        ConfirmedAddress, Format, ListFailure, ListRequest, Listing, ModelList, NotSendable,
        ProviderListRequest, Request, Secret, prepare, refresh_models, refresh_provider_models,
    },
    send::{Attempt, SendKey, Timeouts, register},
};

const MANUSCRIPT: &str = "他把那封信压在镇纸底下。";

/// 收一个请求，回固定的字节。返回接口地址和收到的请求。
fn serve_once(reply: String) -> (String, thread::JoinHandle<String>) {
    let listener = ai7_tests::local_listener();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let seen = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let request = read_request(&mut stream);
        stream.write_all(reply.as_bytes()).unwrap();
        request
    });
    (endpoint, seen)
}

fn read_request(stream: &mut TcpStream) -> String {
    let mut got = Vec::new();
    let mut piece = [0; 4096];
    loop {
        let size = stream.read(&mut piece).unwrap();
        got.extend_from_slice(&piece[..size]);
        let text = String::from_utf8_lossy(&got).into_owned();
        let Some((head, body)) = text.split_once("\r\n\r\n") else {
            assert!(size > 0, "请求头没收全");
            continue;
        };
        // 取列表是 `GET`，没有正文。
        if head.starts_with("GET ") {
            return text;
        }
        let length = head
            .lines()
            .find_map(|line| line.strip_prefix("content-length: ")?.parse().ok());
        if length.is_some_and(|length: usize| body.len() >= length) || size == 0 {
            return text;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn refusal_words_stay_in_the_work_directory() {
    let body = format!("bad input: {MANUSCRIPT}");
    let (endpoint, seen) = serve_once(format!(
        "HTTP/1.1 400 X\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    ));
    let work = ai7_tests::new_data_dir();
    let channel = Channel::Http {
        format: Format::ChatCompletions,
        endpoint,
        model: "m".into(),
        provider: "fake".into(),
        key: Secret::new("fake-no-key".into()),
        max_output_tokens: 10,
    };
    let journal = Box::new(FileJournal(work.join("usage.jsonl")));
    let mut engine = Engine::new(FileLedger::open(&work).unwrap(), channel, journal, "g", 1);
    let job = Job {
        kind: "review".into(),
        target: "c1".into(),
        fixed: String::new(),
        text: MANUSCRIPT.into(),
        windows: vec![MANUSCRIPT.into()],
        skills: Vec::new(),
        upstream: None,
        vote: 1,
    };
    engine.call(&job).await.unwrap();

    let request = seen.join().unwrap();
    assert!(request.contains("user-agent: ai7/"), "{request}");
    // 地址不在那一家，不带会话编号。
    assert!(!request.contains("session"), "{request}");

    let read = |name: &str| fs::read_to_string(work.join(name)).unwrap();
    assert!(read("refusals.jsonl").contains("镇纸"));
    for name in ["sends.jsonl", "usage.jsonl"] {
        assert!(!read(name).contains("镇纸"), "{name}");
    }
    assert!(read("usage.jsonl").contains("\"first_byte_ms\":null"));
}

fn reply(status: u16, headers: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status} X\r\n{headers}content-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// 按先后回给定的几份应答，回完就不再接。返回基础地址和收到的请求。
fn serve(replies: Vec<String>) -> (ConfirmedAddress, Arc<Mutex<Vec<String>>>) {
    let listener = ai7_tests::local_listener();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let requests = Arc::clone(&seen);
    thread::spawn(move || {
        for reply in replies {
            let (mut stream, _) = listener.accept().unwrap();
            requests.lock().unwrap().push(read_request(&mut stream));
            stream.write_all(reply.as_bytes()).unwrap();
        }
    });
    (ConfirmedAddress::confirm(&base).unwrap(), seen)
}

#[tokio::test]
async fn empty_slow_and_oversized_lists_preserve_the_last_good_one() {
    let last = ModelList {
        models: vec!["old".into()],
        fetched_at: 123,
    };
    for raw in [
        r#"{"data":[]}"#.into(),
        format!(
            r#"{{"data":[{{"id":"a"}}],"x":"{}"}}"#,
            "x".repeat(4 * 1024 * 1024)
        ),
    ] {
        let (addr, seen) = serve(vec![reply(200, "", &raw)]);
        let got = list(&addr, Format::ChatCompletions, Some(last.clone())).await;
        assert_eq!(got.list.as_ref(), Some(&last));
        assert_eq!(got.failed, Some(ListFailure::Unreadable));
        assert_eq!(seen.lock().unwrap().len(), 1);
    }
    let listener = ai7_tests::local_listener();
    let got = refresh_models(ListRequest {
        format: Format::ChatCompletions,
        url: format!("http://{}/models", listener.local_addr().unwrap()),
        key: Secret::new("fake-no-key".into()),
        timeout: Duration::from_millis(200),
        previous: Some(last.clone()),
    })
    .await;
    assert_eq!(got.failed, Some(ListFailure::TimedOut));
    assert_eq!(got.list, Some(last));
}

async fn list(address: &ConfirmedAddress, format: Format, previous: Option<ModelList>) -> Listing {
    refresh_models(ListRequest {
        format,
        url: address.models_url(address.as_str(), format).unwrap(),
        key: Secret::new("fake-no-key".into()),
        timeout: Duration::from_secs(20),
        previous,
    })
    .await
}

#[tokio::test(flavor = "multi_thread")]
async fn model_lists_are_read_page_by_page_in_each_format() {
    let openai = vec![reply(
        200,
        "",
        r#"{"object":"list","data":[{"id":"a"},{"id":"b"}],"has_more":false}"#,
    )];
    let anthropic = vec![
        reply(
            200,
            "",
            r#"{"data":[{"id":"a"}],"has_more":true,"last_id":"a"}"#,
        ),
        reply(
            200,
            "",
            r#"{"data":[{"id":"b"}],"has_more":false,"last_id":"b"}"#,
        ),
    ];
    let gemini = vec![
        reply(
            200,
            "",
            r#"{"models":[{"name":"models/a","supportedGenerationMethods":["generateContent"]},{"name":"models/e","supportedGenerationMethods":["embedContent"]}],"nextPageToken":"t 2"}"#,
        ),
        reply(200, "", r#"{"models":[{"name":"models/b"}]}"#),
    ];
    for (format, pages, first, second) in [
        (Format::ChatCompletions, openai.clone(), "GET /models ", ""),
        (Format::Responses, openai, "GET /models ", ""),
        (
            Format::AnthropicMessages,
            anthropic,
            "GET /v1/models?limit=1000 ",
            "after_id=a",
        ),
        (
            Format::Gemini,
            gemini,
            "GET /v1beta/models?pageSize=1000 ",
            "pageToken=t+2",
        ),
    ] {
        let count = pages.len();
        let (address, seen) = serve(pages);
        let listing = list(&address, format, None).await;
        assert_eq!(listing.failed, None, "{format:?}");
        let got = listing.list.unwrap();
        assert_eq!(got.models, ["a", "b"], "{format:?}");
        assert!(got.fetched_at > 0);
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), count);
        assert!(seen[0].starts_with(first), "{}", seen[0]);
        assert!(
            seen.get(1).is_none_or(|next| next.contains(second)),
            "{seen:?}"
        );
        // 每一页都要带这一家的密钥头，密钥不进地址。
        let wanted: &[&str] = match format {
            Format::ChatCompletions | Format::Responses => &["authorization: Bearer fake-no-key"],
            Format::AnthropicMessages => {
                &["x-api-key: fake-no-key", "anthropic-version: 2023-06-01"]
            }
            Format::Gemini => &["x-goog-api-key: fake-no-key"],
        };
        for request in seen.iter() {
            let (line, head) = request.split_once("\r\n").unwrap();
            assert!(!line.contains("fake-no-key"), "{line}");
            for header in wanted {
                assert!(head.lines().any(|line| line == *header), "{request}");
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_refresh_keeps_the_last_list_and_its_time() {
    let last = ModelList {
        models: vec!["old".into()],
        fetched_at: 1_787_184_000,
    };
    let more = r#"{"data":[{"id":"a"}],"has_more":true,"last_id":"a"}"#;
    for (pages, why) in [
        (vec![reply(500, "", "{}")], ListFailure::Refused(500)),
        (vec![reply(200, "", "<html>")], ListFailure::Unreadable),
        (
            vec![reply(200, "", r#"{"data":[{}]}"#)],
            ListFailure::Unreadable,
        ),
        // 第二页没拿到，不能拿半份顶替整份。
        (
            vec![reply(200, "", more), reply(503, "", "")],
            ListFailure::Refused(503),
        ),
        (vec![String::new()], ListFailure::NotReached),
    ] {
        let (address, _) = serve(pages);
        let listing = list(&address, Format::AnthropicMessages, Some(last.clone())).await;
        assert_eq!(listing.failed, Some(why));
        assert_eq!(listing.list, Some(last.clone()), "{why:?}");
    }
    let (address, _) = serve(vec![reply(401, "", "")]);
    assert_eq!(list(&address, Format::Gemini, None).await.list, None);
}

/// 有档案的家没有列表接口、或者没有这家，都不出站，上次的列表还在。
#[tokio::test(flavor = "multi_thread")]
async fn a_provider_without_a_list_keeps_the_last_one() {
    let last = ModelList {
        models: vec!["old".into()],
        fetched_at: 1_787_184_000,
    };
    for (provider, why) in [
        ("zhipu-bigmodel", ListFailure::NotOffered),
        ("zhipu-zai", ListFailure::NotOffered),
        (
            "no-such-provider",
            ListFailure::NotSendable(NotSendable::NotOffered),
        ),
    ] {
        let listing = refresh_provider_models(ProviderListRequest {
            provider: provider.into(),
            key: Secret::new("fake-no-key".into()),
            timeout: Duration::from_secs(20),
            previous: Some(last.clone()),
        })
        .await;
        assert_eq!(listing.failed, Some(why), "{provider}");
        assert_eq!(listing.list, Some(last.clone()), "{provider}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_redirect_never_carries_the_key_elsewhere() {
    let formats = [
        Format::ChatCompletions,
        Format::AnthropicMessages,
        Format::Responses,
        Format::Gemini,
    ];
    for format in formats {
        let (elsewhere, seen) = serve(vec![reply(200, "", r#"{"data":[],"models":[]}"#)]);
        let location = format!("location: {}/models\r\n", elsewhere.as_str());
        let (address, _) = serve(vec![reply(302, &location, "")]);
        let listing = list(&address, format, None).await;
        assert_eq!(listing.failed, Some(ListFailure::Refused(302)));
        assert!(seen.lock().unwrap().is_empty(), "{format:?}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unrecognized_error_leaves_no_manuscript_on_disk() {
    let body = format!(r#"{{"error":{{"code":"odd_thing","message":"{MANUSCRIPT}"}}}}"#);
    let (address, _) = serve(vec![reply(400, "x-request-id: req_9\r\n", &body)]);
    let work = ai7_tests::new_data_dir();
    let ledger = FileLedger::open(&work).unwrap();
    let prepared = prepare(Request {
        format: Format::Responses,
        endpoint: address,
        key: Secret::new("fake-no-key".into()),
        model: "m".into(),
        fixed: String::new(),
        text: MANUSCRIPT.into(),
        max_output_tokens: 100,
        timeouts: Timeouts::default(),
        session: None,
    })
    .unwrap();
    let attempt = Attempt {
        key: SendKey("k".into()),
        step: "s".into(),
        process: ledger.process().into(),
        number: 1,
    };
    let departure = register(&ledger, attempt).await.unwrap().depart().await;
    let (arrived, noted) = prepared.send_lab_noting(departure.unwrap()).await;
    arrived.settle().await.unwrap();
    let note = serde_json::to_string(&noted.error.unwrap()).unwrap();
    assert_eq!(
        note,
        r#"{"status":400,"code":"odd_thing","request_id":"req_9"}"#
    );
    let saved = fs::read_to_string(ledger.path()).unwrap();
    assert!(!saved.contains("镇纸"), "{saved}");
    drop(ledger);
    fs::remove_dir_all(work).unwrap();
}
