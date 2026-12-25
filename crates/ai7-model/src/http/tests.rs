//! 应答由本机的假服务发出。样例标了出处：“文档”是照抄官方页面，“合成”是照文档写的格式自拟。

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

use super::*;
use crate::send::{
    Answer, LedgerError, Settled, Stage, Text,
    fake_ledger::{FakeLedger, Step, attempt},
    register,
};

const KEY: &str = "sk-假的-不是真钥匙";
const HEADER_KEY: &str = "sk-fake-for-test";
const MANUSCRIPT: &str = "他把那封信压在镇纸底下，谁也没告诉。";
const MODEL: &str = "m-1";

/// 收到请求以后怎么办。
#[derive(Clone)]
enum Then {
    Close,
    Hang,
}

struct Server {
    address: String,
    requests: Arc<Mutex<Vec<String>>>,
}

impl Server {
    /// 每来一个请求都回同样的字节。
    async fn start(reply: impl Into<Vec<u8>>, then: Then) -> Self {
        let listener = ai7_tests::local_listener();
        listener.set_nonblocking(true).unwrap();
        let address = format!("http://{}/v1", listener.local_addr().unwrap());
        let listener = TcpListener::from_std(listener).unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let (seen, reply) = (Arc::clone(&requests), reply.into());
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let request = read_request(&mut stream).await;
                seen.lock().unwrap().push(request);
                stream.write_all(&reply).await.unwrap();
                match then {
                    Then::Close => stream.shutdown().await.unwrap(),
                    Then::Hang => std::future::pending().await,
                }
            }
        });
        Self { address, requests }
    }

    fn requests(&self) -> Vec<String> {
        self.requests.lock().unwrap().clone()
    }
}

async fn read_request(stream: &mut TcpStream) -> String {
    let mut got = Vec::new();
    let mut piece = [0; 4096];
    loop {
        let size = stream.read(&mut piece).await.unwrap();
        got.extend_from_slice(&piece[..size]);
        let text = String::from_utf8_lossy(&got).into_owned();
        let Some((head, _)) = text.split_once("\r\n\r\n") else {
            continue;
        };
        let length: usize = head
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length: ")?
                    .parse()
                    .ok()
            })
            .unwrap();
        if got.len() >= head.len() + 4 + length {
            return text;
        }
    }
}

fn stream(events: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{events}"
    )
}

fn error(status: u16, headers: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status} X\r\n{headers}content-length: {}\r\n\r\n{body}",
        body.len()
    )
}

fn request(format: Format, endpoint: &str) -> Request {
    Request {
        format,
        endpoint: endpoint.to_owned(),
        key: Secret(HEADER_KEY.into()),
        model: MODEL.into(),
        fixed: "找出错字。".into(),
        text: MANUSCRIPT.into(),
        max_output_tokens: 100,
        timeouts: Timeouts::default(),
        session: None,
    }
}

async fn send(request: Request) -> Settled {
    let ledger = FakeLedger::new("p1");
    let prepared = prepare(request).unwrap();
    let registered = register(&ledger, attempt("p1", 1)).await.unwrap();
    let departure = registered.depart().await.unwrap();
    prepared.send(departure).await.settle().await.unwrap()
}

async fn receive(format: Format, reply: impl Into<Vec<u8>>) -> Settled {
    let server = Server::start(reply, Then::Close).await;
    let settled = send(request(format, &server.address)).await;
    assert_eq!(server.requests().len(), 1);
    settled
}

fn answer(text: &str) -> Answer {
    Answer {
        text: Text(text.into()),
        model: Some(MODEL.into()),
    }
}

fn why(settled: &Settled) -> UnknownReason {
    match settled.outcome {
        Outcome::Refused(Refusal::Unknown { reason }) => reason,
        ref other => panic!("应当是结果不明，却是 {other:?}"),
    }
}

/// 合成，格式照 DeepSeek 文档的流式示例。
fn chat(text: &str, finish: &str) -> String {
    [
        r#"{"id":"1","object":"chat.completion.chunk","model":"m-1","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}],"usage":null}"#.to_owned(),
        r#"{"id":"1","model":"m-1","choices":[{"index":0,"delta":{"reasoning_content":"想一想"},"finish_reason":null}]}"#.to_owned(),
        json!({"id":"1","model":"m-1","choices":[{"index":0,"delta":{"content":text},"finish_reason":null}]}).to_string(),
        json!({"id":"1","model":"m-1","choices":[{"index":0,"delta":{"content":""},"finish_reason":finish}],
            "usage":{"prompt_tokens":30,"completion_tokens":7,"prompt_cache_hit_tokens":10,"prompt_cache_miss_tokens":20}}).to_string(),
        "[DONE]".to_owned(),
    ]
    .map(|data| format!("data: {data}\n\n"))
    .join(": keep-alive\n\n")
}

/// 合成，格式照 Anthropic 文档的流式示例。
fn anthropic(text: &str, stop: &str) -> String {
    let events = [
        json!({"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"m-1","stop_reason":null,
            "usage":{"input_tokens":25,"cache_creation_input_tokens":5,"cache_read_input_tokens":100,"output_tokens":1}}}),
        json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}),
        json!({"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"想一想"}}),
        json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"x"}}),
        json!({"type":"content_block_stop","index":0}),
        json!({"type":"ping"}),
        json!({"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}),
        json!({"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":text}}),
        json!({"type":"content_block_stop","index":1}),
        json!({"type":"message_delta","delta":{"stop_reason":stop,"stop_sequence":null},"usage":{"output_tokens":15}}),
        json!({"type":"message_stop"}),
    ];
    events
        .iter()
        .map(|event| {
            format!(
                "event: {}\ndata: {event}\n\n",
                event["type"].as_str().unwrap()
            )
        })
        .collect()
}

#[tokio::test]
async fn a_complete_chat_answer_is_accepted() {
    let settled = receive(Format::ChatCompletions, stream(&chat("第一条。", "stop"))).await;
    assert_eq!(settled.outcome, Outcome::Completed(answer("第一条。")));
    let tokens = settled.usage.tokens;
    assert_eq!(tokens.received_chars, Some(4));
    assert_eq!(tokens.thinking_chars, Some(3));
    assert_eq!(tokens.input_total, Some(30));
    assert_eq!(tokens.cache_read, Some(10));
    assert_eq!(tokens.fresh, Some(20));
    assert_eq!(tokens.output, Some(7));
    assert_eq!(tokens.searches, None);
    assert_eq!(tokens.internal_requests, Some(1));
}

#[tokio::test]
async fn a_complete_anthropic_answer_is_accepted() {
    let settled = receive(
        Format::AnthropicMessages,
        stream(&anthropic("第一条。", "end_turn")),
    )
    .await;
    assert_eq!(settled.outcome, Outcome::Completed(answer("第一条。")));
    let tokens = settled.usage.tokens;
    assert_eq!(tokens.received_chars, Some(4));
    assert_eq!(tokens.thinking_chars, Some(3));
    assert_eq!(tokens.input_total, Some(130));
    assert_eq!(tokens.cache_read, Some(100));
    assert_eq!(tokens.fresh, Some(30));
    assert_eq!(tokens.output, Some(15));
    assert_eq!(tokens.searches, None);
}

#[tokio::test]
async fn usage_may_come_alone_or_not_at_all() {
    // 合成。用量单独一条，`choices` 为空；没报缓存命中。
    let events = "data: {\"model\":\"m-1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}]}\n\n\
        data: {\"model\":\"m-1\",\"choices\":[],\"usage\":{\"prompt_tokens\":9,\"completion_tokens\":1}}\n\n\
        data: [DONE]\n\n";
    let settled = receive(Format::ChatCompletions, stream(events)).await;
    assert_eq!(settled.outcome, Outcome::Completed(answer("好")));
    assert_eq!(settled.usage.tokens.input_total, Some(9));
    assert_eq!(settled.usage.tokens.cache_read, None);
    assert_eq!(settled.usage.tokens.fresh, None);
}

#[tokio::test]
async fn truncation_needs_a_trusted_ending() {
    let partial = Outcome::Refused(Refusal::Truncated {
        partial: answer("第一条。"),
    });
    let long = chat("第一条。", "length");
    let settled = receive(Format::ChatCompletions, stream(&long)).await;
    assert_eq!(settled.outcome, partial);
    for stop in ["max_tokens", "model_context_window_exceeded"] {
        let settled = receive(
            Format::AnthropicMessages,
            stream(&anthropic("第一条。", stop)),
        )
        .await;
        assert_eq!(settled.outcome, partial, "{stop}");
    }
    // 说了写到上限，但没等到结尾标记。
    let cut = long.replace("data: [DONE]\n\n", "");
    let settled = receive(Format::ChatCompletions, stream(&cut)).await;
    assert_eq!(why(&settled), UnknownReason::NoEnding);
}

/// 从第一条正文断到最后一条收尾，断在哪里都不算数。
#[tokio::test]
async fn a_stream_cut_anywhere_is_unknown() {
    for (format, whole) in [
        (Format::ChatCompletions, chat("第一条。", "stop")),
        (Format::AnthropicMessages, anthropic("第一条。", "end_turn")),
    ] {
        let ends: Vec<_> = whole.match_indices("\n\n").map(|(at, _)| at).collect();
        // 每条消息的末尾各断一次；最后一条只差收尾的空行。
        for end in ends {
            let settled = receive(format, stream(&whole[..end + 1])).await;
            assert_eq!(why(&settled), UnknownReason::NoEnding, "{format:?} {end}");
        }
    }
}

#[tokio::test]
async fn a_dropped_connection_is_unknown() {
    // 长度没收够就断了。
    let short = format!(
        "HTTP/1.1 200 OK\r\ncontent-length: 9999\r\n\r\n{}",
        &chat("好", "stop")[..200]
    );
    for reply in [
        String::new(),
        short,
        "HTTP/1.1 429 X\r\ncontent-length: 999\r\n\r\n{\"error\"".into(),
    ] {
        let settled = receive(Format::ChatCompletions, reply).await;
        assert_eq!(why(&settled), UnknownReason::NoEnding);
    }
}

#[tokio::test]
async fn contradictory_or_broken_streams_are_unknown() {
    let done = "data: [DONE]\n\n";
    let head = r#"data: {"model":"m-1","choices":[{"index":0,"delta":{"content":"好"},"finish_reason":"stop"}]}"#;
    let bad_chat = [
        ("data: {坏的\n\n".to_owned(), UnknownReason::Malformed),
        (
            "data: {\"model\":\"m-1\"}\n\n".into(),
            UnknownReason::Malformed,
        ),
        // 说写完了又接着写。
        (
            format!("{head}\n\n{head}\n\n{done}"),
            UnknownReason::Malformed,
        ),
        (
            chat("好", "stop").replace("\"index\":0", "\"index\":1"),
            UnknownReason::Malformed,
        ),
        (
            chat("好", "stop").replace("m-1", "m-2"),
            UnknownReason::WrongModel,
        ),
        (
            chat("好", "stop").replace("\"model\"", "\"x\""),
            UnknownReason::WrongModel,
        ),
        (
            chat("好", "stop").replace("\"finish_reason\":\"stop\"", "\"finish_reason\":null"),
            UnknownReason::NoEnding,
        ),
        (
            chat("好", "content_filter"),
            UnknownReason::StoppedOtherwise,
        ),
        (
            chat("好", "insufficient_system_resource"),
            UnknownReason::StoppedOtherwise,
        ),
        (
            chat("好", "stop").replace("\"reasoning_content\"", "\"refusal\""),
            UnknownReason::StoppedOtherwise,
        ),
        (
            format!("{head}\n\ndata: {{\"error\":{{\"message\":\"x\"}}}}\n\n{done}"),
            UnknownReason::FailedMidway,
        ),
        ("{\"choices\":[]}".into(), UnknownReason::NoEnding),
    ];
    for (events, reason) in bad_chat {
        let settled = receive(Format::ChatCompletions, stream(&events)).await;
        assert_eq!(why(&settled), reason, "{events}");
    }

    let whole = anthropic("好", "end_turn");
    let without = |kind: &str, nth: usize| -> String {
        let mut left = nth;
        whole
            .split_inclusive("\n\n")
            .filter(|event| {
                let hit = event.starts_with(&format!("event: {kind}\n"));
                let drop = hit && left == 0;
                left -= usize::from(hit && left > 0);
                !drop
            })
            .collect()
    };
    let bad_anthropic = [
        (without("message_start", 0), UnknownReason::Malformed),
        (without("content_block_start", 1), UnknownReason::Malformed),
        (without("content_block_stop", 1), UnknownReason::Malformed),
        (without("message_delta", 0), UnknownReason::NoEnding),
        (whole.replace("m-1", "m-2"), UnknownReason::WrongModel),
        (anthropic("好", "refusal"), UnknownReason::StoppedOtherwise),
        (anthropic("好", "tool_use"), UnknownReason::StoppedOtherwise),
        (anthropic("好", "将来新加的"), UnknownReason::StoppedOtherwise),
        // 文档：流里的错误事件。已经回了 200，不能当作没受理。
        (
            "event: error\ndata: {\"type\": \"error\", \"error\": {\"type\": \"overloaded_error\", \"message\": \"Overloaded\"}}\n\n".into(),
            UnknownReason::FailedMidway,
        ),
    ];
    for (events, reason) in bad_anthropic {
        let settled = receive(Format::AnthropicMessages, stream(&events)).await;
        assert_eq!(why(&settled), reason, "{events}");
    }
}

/// 时刻取 2026-08-20 00:00 UTC。
const NOW: u64 = 1_787_184_000;
/// 2026-09-01 00:00 UTC。
const SEPTEMBER: u64 = 1_788_220_800;

fn limited(wait_seconds: Option<u64>) -> Refusal {
    Refusal::RateLimited { wait_seconds }
}

fn window(resets_at: Option<u64>) -> Refusal {
    Refusal::WindowExhausted { resets_at }
}

fn other(status: u16) -> Refusal {
    unknown(UnknownReason::OtherRefusal {
        status: Some(status),
    })
}

#[test]
fn chat_refusals_follow_the_documented_codes() {
    let body = |code: &str, kind: &str| {
        json!({"error":{"message":"x","type":kind,"param":null,"code":code}}).to_string()
    };
    // 错误码出自 OpenAI、DeepSeek 文档，外层结构按文档写的字段名合成。
    let cases = [
        (
            429,
            Some(20),
            body("rate_limit_exceeded", "requests"),
            limited(Some(20)),
        ),
        (
            429,
            None,
            body("slow_down", "rate_limit_error"),
            limited(None),
        ),
        // 等得太久，不算短时限流。
        (
            429,
            Some(7200),
            body("rate_limit_exceeded", "requests"),
            window(Some(NOW + 7200)),
        ),
        // 不认得错误码，但说了等多久。
        (429, Some(5), body("9999", "x"), limited(Some(5))),
        (
            429,
            None,
            body("credit_balance_exhausted", "insufficient_quota"),
            Refusal::BalanceExhausted,
        ),
        (
            429,
            Some(5),
            body("insufficient_quota", "insufficient_quota"),
            Refusal::BalanceExhausted,
        ),
        (402, None, body("x", "x"), Refusal::BalanceExhausted),
        (
            429,
            None,
            body("organization_spend_limit_exceeded", "insufficient_quota"),
            window(None),
        ),
        (
            429,
            None,
            body("api_key_spend_limit_exceeded", "x"),
            window(None),
        ),
        (
            400,
            None,
            body("context_length_exceeded", "invalid_request_error"),
            Refusal::ContextTooLong,
        ),
        // 分不清的。
        (429, None, body("9999", "x"), other(429)),
        (
            429,
            Some(5),
            "<html>Too Many Requests</html>".into(),
            other(429),
        ),
        (429, Some(5), String::new(), other(429)),
        (402, None, "null".into(), other(402)),
        (400, None, body("x", "invalid_request_error"), other(400)),
        (401, None, body("invalid_api_key", "x"), other(401)),
        (413, None, body("x", "x"), other(413)),
        // 状态码和错误码对不上。
        (500, None, body("rate_limit_exceeded", "x"), other(500)),
        (500, None, body("context_length_exceeded", "x"), other(500)),
        (
            503,
            Some(5),
            body("server_is_overloaded", "service_unavailable_error"),
            other(503),
        ),
        (504, None, body("x", "x"), other(504)),
    ];
    for (status, retry_after, body, expected) in cases {
        let got = refusal::classify(
            Format::ChatCompletions,
            status,
            retry_after,
            body.as_bytes(),
            NOW,
        );
        assert_eq!(got, expected, "{status} {body}");
    }
}

#[test]
fn anthropic_refusals_follow_the_documented_types() {
    let body = |kind: &str, message: &str| {
        json!({"type":"error","error":{"type":kind,"message":message},"request_id":"req_1"})
            .to_string()
    };
    // 文档：用到本档每月上限。
    let monthly = r#"{"type":"error","error":{"type":"rate_limit_error","message":"You have reached your API usage limits: your organization has crossed its monthly API usage threshold, set based on your organization's API tier. You will regain access on 2026-09-01 at 00:00 UTC.","details":{"error_code":"enforced_spend_limit_reached"}},"request_id":"req_018EeWyXxfu5pfWkrYcMdjWG"}"#;
    // 其余是合成，类型和关键句出自文档。
    let cases = [
        (429, None, monthly.to_owned(), window(Some(SEPTEMBER))),
        (
            429,
            None,
            monthly.replace("2026-09-01", "2026-19-01"),
            window(None),
        ),
        (
            429,
            None,
            monthly.replace("2026-09-01", "2027-09-01"),
            window(None),
        ),
        (
            400,
            None,
            body(
                "invalid_request_error",
                "You have reached your specified API usage limits. You will regain access on 2026-09-01 at 00:00 UTC.",
            ),
            window(Some(SEPTEMBER)),
        ),
        (
            429,
            Some(30),
            body("rate_limit_error", "x"),
            limited(Some(30)),
        ),
        (429, None, body("rate_limit_error", "x"), limited(None)),
        (
            402,
            None,
            body("billing_error", "x"),
            Refusal::BalanceExhausted,
        ),
        (
            400,
            None,
            body(
                "invalid_request_error",
                "prompt is too long: 9 tokens > 8 maximum",
            ),
            Refusal::ContextTooLong,
        ),
        (
            413,
            None,
            body("request_too_large", "x"),
            Refusal::ContextTooLong,
        ),
        // 分不清的。
        (
            400,
            None,
            body("invalid_request_error", "messages: x"),
            other(400),
        ),
        (401, None, body("authentication_error", "x"), other(401)),
        (404, None, body("not_found_error", "x"), other(404)),
        (500, None, body("api_error", "x"), other(500)),
        (504, None, body("timeout_error", "x"), other(504)),
        (
            529,
            Some(3),
            body("overloaded_error", "Overloaded"),
            other(529),
        ),
        (429, Some(3), "error code: 1015".into(), other(429)),
        // 状态码和类型对不上。
        (500, None, body("rate_limit_error", "x"), other(500)),
    ];
    for (status, retry_after, body, expected) in cases {
        let got = refusal::classify(
            Format::AnthropicMessages,
            status,
            retry_after,
            body.as_bytes(),
            NOW,
        );
        assert_eq!(got, expected, "{status} {body}");
    }
}

#[tokio::test]
async fn a_refusal_is_read_off_the_wire_and_sent_once() {
    let body = r#"{"error":{"message":"x","type":"requests","code":"rate_limit_exceeded"}}"#;
    let settled = receive(
        Format::ChatCompletions,
        error(429, "retry-after: 20\r\n", body),
    )
    .await;
    assert_eq!(settled.outcome, Outcome::Refused(limited(Some(20))));
    assert_eq!(settled.usage.tokens.output, None);
}

#[tokio::test]
async fn a_redirect_is_not_followed() {
    let elsewhere = Server::start(stream(&chat("好", "stop")), Then::Close).await;
    let location = format!("location: {}\r\n", elsewhere.address);
    let settled = receive(Format::ChatCompletions, error(307, &location, "")).await;
    assert_eq!(settled.outcome, Outcome::Refused(other(307)));
    assert!(elsewhere.requests().is_empty());
}

#[tokio::test]
async fn silence_and_deadlines_are_unknown() {
    let short = Duration::from_millis(200);
    let head = stream("data: {\"model\":\"m-1\",\"choices\":[]}\n\n");
    let normal = Timeouts::default();
    for (reply, timeouts, reason) in [
        (
            String::new(),
            Timeouts {
                first_byte: short,
                ..normal
            },
            UnknownReason::FirstByteTimeout,
        ),
        (
            head.clone(),
            Timeouts {
                silence: short,
                ..normal
            },
            UnknownReason::SilenceTimeout,
        ),
        (
            head,
            Timeouts {
                total: short,
                ..normal
            },
            UnknownReason::TotalTimeout,
        ),
    ] {
        let server = Server::start(reply, Then::Hang).await;
        let request = Request {
            timeouts,
            ..request(Format::ChatCompletions, &server.address)
        };
        assert_eq!(why(&send(request).await), reason);
        assert_eq!(server.requests().len(), 1);
    }
}

#[tokio::test]
async fn an_unreachable_server_is_unknown() {
    let address = ai7_tests::local_listener().local_addr().unwrap();
    let settled = send(request(
        Format::ChatCompletions,
        &format!("http://{address}/v1"),
    ))
    .await;
    assert_eq!(why(&settled), UnknownReason::NotConnected);
}

#[tokio::test]
async fn nothing_leaves_before_the_step_is_saved() {
    let server = Server::start(stream(&chat("好", "stop")), Then::Close).await;
    for step in [Step::Register, Step::MaybeSent] {
        let ledger = FakeLedger::new("p1");
        ledger.break_at(Some(step));
        // 照正式的写法走一遍，写不成就拿不到放行条。
        let result: Result<(), LedgerError> = async {
            let prepared = prepare(request(Format::ChatCompletions, &server.address)).unwrap();
            let registered = register(&ledger, attempt("p1", 1)).await?;
            let departure = registered.depart().await.map_err(|(error, _)| error)?;
            prepared.send(departure).await;
            Ok(())
        }
        .await;
        assert_eq!(result, Err(LedgerError::NotSaved));
    }
    assert!(server.requests().is_empty());
}

#[tokio::test]
async fn cancelling_midway_leaves_it_maybe_sent() {
    let server = Server::start(String::new(), Then::Hang).await;
    let ledger = FakeLedger::new("p1");
    let one = attempt("p1", 1);
    let key = one.key.clone();
    let prepared = prepare(request(Format::ChatCompletions, &server.address)).unwrap();
    let departure = register(&ledger, one)
        .await
        .unwrap()
        .depart()
        .await
        .unwrap();
    let arrived = async {
        while server.requests().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::select! {
        _ = prepared.send(departure) => panic!("不该有结果"),
        () = arrived => {}
    }
    assert_eq!(ledger.stage(&key), Some(Stage::MaybeSent));
}

#[tokio::test]
async fn requests_match_each_format() {
    let whole = [
        (Format::ChatCompletions, stream(&chat("好", "stop"))),
        (
            Format::AnthropicMessages,
            stream(&anthropic("好", "end_turn")),
        ),
    ];
    for (format, reply) in whole {
        let server = Server::start(reply, Then::Close).await;
        send(request(format, &server.address)).await;
        let sent = server.requests().remove(0);
        let (head, body) = sent.split_once("\r\n\r\n").unwrap();
        let body: Value = serde_json::from_str(body).unwrap();
        assert_eq!(body["model"], MODEL);
        assert_eq!(body["stream"], true);
        assert!(!head.contains(MANUSCRIPT));
        match format {
            Format::ChatCompletions => {
                assert!(head.contains(&format!("authorization: Bearer {HEADER_KEY}")));
                assert_eq!(body["messages"][0]["content"], "找出错字。");
                assert_eq!(body["messages"][1]["content"], MANUSCRIPT);
                assert_eq!(body["stream_options"]["include_usage"], true);
            }
            Format::AnthropicMessages => {
                assert!(head.contains(&format!("x-api-key: {HEADER_KEY}")));
                assert!(head.contains("anthropic-version: "));
                assert_eq!(body["system"][0]["cache_control"]["type"], "ephemeral");
                assert_eq!(body["messages"][0]["content"], MANUSCRIPT);
            }
        }
    }
}

#[test]
fn unsafe_addresses_and_keys_are_stopped_before_sending() {
    let refused = |endpoint: &str, key: &str| {
        let request = Request {
            key: Secret(key.into()),
            ..request(Format::AnthropicMessages, endpoint)
        };
        prepare(request).unwrap_err()
    };
    for endpoint in [
        "http://example.com/v1",
        "http://127.0.0.1.example.com/v1",
        "ftp://127.0.0.1/v1",
        "不是地址",
    ] {
        assert_eq!(refused(endpoint, HEADER_KEY), NotSendable::BadAddress);
    }
    let broken = refused("https://example.com/v1", "sk\nx: y");
    assert_eq!(broken, NotSendable::BadKey);
}

#[test]
fn debug_output_hides_manuscript_key_and_address() {
    let shown = format!("{:?}", Secret(KEY.into()));
    assert!(!shown.contains(KEY));
    let prepared = prepare(request(
        Format::ChatCompletions,
        "https://example.com/account-1",
    ))
    .unwrap();
    let shown = format!("{prepared:?}");
    for hidden in [HEADER_KEY, MANUSCRIPT, "example.com", "account-1"] {
        assert!(!shown.contains(hidden), "{shown}");
    }
}

/// 请求头逐项列出来，名字按字母排。
fn sent_headers(request: &str) -> Vec<(String, String)> {
    let (head, _) = request.split_once("\r\n\r\n").unwrap();
    let mut headers: Vec<_> = head
        .lines()
        .skip(1)
        .map(|line| {
            let (name, value) = line.split_once(": ").unwrap();
            (name.to_ascii_lowercase(), value.to_owned())
        })
        // 这两项每次不同。
        .filter(|(name, _)| name != "host" && name != "content-length")
        .collect();
    headers.sort();
    headers
}

#[tokio::test]
async fn a_request_carries_these_headers_and_nothing_else() {
    let program = concat!("ai7/", env!("CARGO_PKG_VERSION"));
    let id = Session::random_id();
    assert_ne!(id, Session::random_id());
    for format in [Format::ChatCompletions, Format::AnthropicMessages] {
        for with in [false, true] {
            let server = Server::start(String::new(), Then::Close).await;
            let session = with.then(|| Session::new("x-opencode-session", &id).unwrap());
            send(Request {
                session,
                ..request(format, &server.address)
            })
            .await;
            let mut expected = vec![
                ("accept", "text/event-stream".to_owned()),
                ("content-type", "application/json".to_owned()),
                ("user-agent", program.to_owned()),
            ];
            match format {
                Format::ChatCompletions => {
                    expected.push(("authorization", format!("Bearer {HEADER_KEY}")));
                }
                Format::AnthropicMessages => {
                    expected.push(("x-api-key", HEADER_KEY.to_owned()));
                    expected.push(("anthropic-version", anthropic::VERSION.to_owned()));
                }
            }
            if with {
                expected.push(("x-opencode-session", id.clone()));
            }
            let mut expected: Vec<_> = expected
                .into_iter()
                .map(|(name, value)| (name.to_owned(), value))
                .collect();
            expected.sort();
            assert_eq!(sent_headers(&server.requests()[0]), expected);
        }
    }
}

#[test]
fn only_openai_itself_gets_the_new_name_for_the_output_limit() {
    for (endpoint, name) in [
        (
            "https://api.openai.com/v1/chat/completions",
            "max_completion_tokens",
        ),
        ("https://api.deepseek.com/chat/completions", "max_tokens"),
        // 域名里带这几个字的别家不算。
        ("https://notopenai.com/v1/chat/completions", "max_tokens"),
    ] {
        let body = body(&request(Format::ChatCompletions, endpoint));
        let sent: Vec<_> = ["max_tokens", "max_completion_tokens"]
            .into_iter()
            .filter(|name| !body[*name].is_null())
            .collect();
        assert_eq!(sent, [name], "{endpoint}");
        assert_eq!(body[name], 100);
    }
}

#[test]
fn a_session_cannot_carry_book_text_or_take_over_other_headers() {
    let long = "a".repeat(65);
    for id in ["", "书名", "a b", "a\r\nx: y", &long] {
        assert_eq!(Session::new("x-opencode-session", id), None, "{id}");
    }
    assert_eq!(Session::new("authorization", "a"), None);
    assert_eq!(Session::new("x- y", "a"), None);
}

#[tokio::test]
async fn refusal_words_reach_the_caller_and_nothing_printable() {
    // 合成。服务商把稿件和密钥都回显了。
    let body = format!("{MANUSCRIPT} {HEADER_KEY} {}", "长".repeat(3000));
    let settled = receive(Format::ChatCompletions, error(400, "", &body)).await;
    assert_eq!(settled.outcome, Outcome::Refused(other(400)));
    let said = settled.refusal_text.as_ref().unwrap().reveal();
    assert!(said.starts_with(MANUSCRIPT));
    assert!(!said.contains(HEADER_KEY));
    assert!(said.len() <= 4096 && said.len() > 4090, "{}", said.len());
    for shown in [
        format!("{settled:?}"),
        serde_json::to_string(&settled.usage).unwrap(),
        serde_json::to_string(&settled.outcome).unwrap(),
    ] {
        assert!(!shown.contains("镇纸"), "{shown}");
    }
    assert_eq!(settled.usage.first_byte_ms, None);
    let empty = receive(Format::ChatCompletions, error(307, "", "")).await;
    assert_eq!(empty.refusal_text, None);
}

#[tokio::test]
async fn first_byte_is_the_first_piece_of_content() {
    for (format, reply) in [
        (Format::ChatCompletions, stream(&chat("好", "stop"))),
        (
            Format::AnthropicMessages,
            stream(&anthropic("好", "end_turn")),
        ),
    ] {
        let settled = receive(format, reply).await;
        let first = settled.usage.first_byte_ms.unwrap();
        assert!(first <= settled.usage.elapsed_ms);
        assert_eq!(settled.refusal_text, None);
    }
    // 只来了开头的空消息，内容一直没到。
    let head = chat("好", "stop");
    let head = &head[..head.find("\n\n").unwrap() + 2];
    let server = Server::start(stream(head), Then::Hang).await;
    let settled = send(Request {
        timeouts: Timeouts {
            silence: Duration::from_millis(200),
            ..Timeouts::default()
        },
        ..request(Format::ChatCompletions, &server.address)
    })
    .await;
    assert_eq!(why(&settled), UnknownReason::SilenceTimeout);
    assert_eq!(settled.usage.first_byte_ms, None);
}
