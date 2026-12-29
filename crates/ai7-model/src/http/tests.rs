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

mod providers;

#[tokio::test]
async fn malformed_envelopes_and_an_inconsistent_cutoff_are_unknown() {
    let bad = responses("whole", "max_output_tokens")
        .replace("\"text\":\"whole\"", "\"text\":\"different\"");
    for (format, events) in [
        (Format::Responses, bad),
        (
            Format::Gemini,
            format!("data: []\n\n{}", gemini("x", "STOP")),
        ),
        (
            Format::ChatCompletions,
            format!(
                "data: {{\"choices\":[{{\"delta\":42}}]}}\n\n{}",
                chat("x", "stop")
            ),
        ),
        (
            Format::AnthropicMessages,
            format!("data: null\n\n{}", anthropic("x", "end_turn")),
        ),
    ] {
        assert_eq!(
            why(&receive(format, stream(&events)).await),
            UnknownReason::Malformed
        );
    }
    let huge = error(429, "", &"x".repeat(ERROR_BODY_LIMIT + 1));
    assert_eq!(
        why(&receive(Format::ChatCompletions, huge).await),
        UnknownReason::Malformed
    );
}

#[test]
fn opencode_reset_time_comes_from_the_refusal() {
    let errors = &profile::find("opencode-go")
        .unwrap()
        .endpoint(Format::ChatCompletions)
        .unwrap()
        .errors;
    let body=br#"{"error":{"type":"GoUsageLimitError","message":"Go usage limit exceeded","resetsAt":"2026-09-01T00:00:00.000Z"}}"#;
    assert_eq!(
        refusal::classify(errors, 429, None, body, 1788220700),
        window(Some(1788220800))
    );
}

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
    worker: tokio::task::JoinHandle<()>,
    address: String,
    requests: Arc<Mutex<Vec<String>>>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.worker.abort();
    }
}

impl Server {
    /// 每来一个请求都回同样的字节。
    async fn start(reply: impl Into<Vec<u8>>, then: Then) -> Self {
        Self::replying(vec![reply.into()], then).await
    }

    /// 按先后回，回到最后一份就一直是它。
    async fn replying(replies: Vec<Vec<u8>>, then: Then) -> Self {
        let listener = ai7_tests::local_listener();
        listener.set_nonblocking(true).unwrap();
        let address = format!("http://{}/v1", listener.local_addr().unwrap());
        let listener = TcpListener::from_std(listener).unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&requests);
        let worker = tokio::spawn(async move {
            let (mut replies, mut reply) = (replies.into_iter(), Vec::new());
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let request = read_request(&mut stream).await;
                seen.lock().unwrap().push(request);
                reply = replies.next().unwrap_or(reply);
                if stream.write_all(&reply).await.is_err() {
                    continue;
                }
                match then {
                    Then::Close => {
                        let _ = stream.shutdown().await;
                    }
                    Then::Hang => std::future::pending().await,
                }
            }
        });
        Self {
            worker,
            address,
            requests,
        }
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
        // 取列表是 `GET`，没有正文。
        let length: usize = if head.starts_with("GET ") {
            0
        } else {
            head.lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length: ")?
                        .parse()
                        .ok()
                })
                .unwrap()
        };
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
        endpoint: ConfirmedAddress::confirm(endpoint.trim_end_matches("?alt=sse")).unwrap(),
        key: Secret(HEADER_KEY.into()),
        model: MODEL.into(),
        fixed: "找出错字。".into(),
        text: MANUSCRIPT.into(),
        max_output_tokens: 100,
        timeouts: Timeouts::default(),
        session: None,
    }
}

fn sent_body(prepared: &Prepared) -> &str {
    let body = prepared.request.body().unwrap().as_bytes().unwrap();
    std::str::from_utf8(body).unwrap()
}

async fn send(request: Request) -> Settled {
    let ledger = FakeLedger::new("p1");
    let prepared = prepare(request).unwrap();
    let registered = register(&ledger, attempt("p1", 1)).await.unwrap();
    let departure = registered.depart().await.unwrap();
    prepared.send_lab(departure).await.settle().await.unwrap()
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

/// 合成，格式照 DeepSeek 文档的流式示例，用量照 OpenAI 的写法：网关普遍跟它。
fn chat(text: &str, finish: &str) -> String {
    [
        r#"{"id":"1","object":"chat.completion.chunk","model":"m-1","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}],"usage":null}"#.to_owned(),
        r#"{"id":"1","model":"m-1","choices":[{"index":0,"delta":{"reasoning_content":"想一想"},"finish_reason":null}]}"#.to_owned(),
        json!({"id":"1","model":"m-1","choices":[{"index":0,"delta":{"content":text},"finish_reason":null}]}).to_string(),
        json!({"id":"1","model":"m-1","choices":[{"index":0,"delta":{"content":""},"finish_reason":finish}],
            "usage":{"prompt_tokens":30,"completion_tokens":7,"prompt_tokens_details":{"cached_tokens":10}}}).to_string(),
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

/// 合成，事件和字段照 OpenAI Responses 流式事件页的示例。
fn responses(text: &str, stop: &str) -> String {
    let (kind, status, details) = match stop {
        "completed" => ("response.completed", "completed", Value::Null),
        reason => (
            "response.incomplete",
            "incomplete",
            json!({ "reason": reason }),
        ),
    };
    let head = json!({"id":"resp_1","status":"in_progress","model":"m-1","output":[],"usage":null});
    let events = [
        json!({"type":"response.created","response":head.clone()}),
        json!({"type":"response.in_progress","response":head}),
        json!({"type":"response.output_item.added","output_index":0,"item":{"type":"reasoning","summary":[]}}),
        json!({"type":"response.reasoning_summary_text.delta","delta":"想一想"}),
        json!({"type":"response.output_item.added","output_index":1,"item":{"type":"message","role":"assistant","content":[]}}),
        json!({"type":"response.output_text.delta","delta":text}),
        json!({"type":kind,"response":{"id":"resp_1","status":status,"model":"m-1","error":null,"incomplete_details":details,
            "output":[{"type":"message","content":[{"type":"output_text","text":text}]}],
            "usage":{"input_tokens":130,"input_tokens_details":{"cached_tokens":100},"output_tokens":15,
                "output_tokens_details":{"reasoning_tokens":8}}}}),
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

/// 合成，字段照 Gemini `streamGenerateContent` 参考页的示例。没有单独的结尾标记。
fn gemini(text: &str, finish: &str) -> String {
    [
        json!({"candidates":[{"content":{"parts":[{"text":"想一想","thought":true}],"role":"model"},"index":0}],"modelVersion":"m-1"}),
        json!({"candidates":[{"content":{"parts":[{"text":text}],"role":"model"},"index":0}],"modelVersion":"m-1"}),
        json!({"candidates":[{"content":{"parts":[{"text":""}],"role":"model"},"finishReason":finish,"index":0}],"modelVersion":"m-1",
            "usageMetadata":{"promptTokenCount":130,"cachedContentTokenCount":100,"candidatesTokenCount":7,"thoughtsTokenCount":8,"totalTokenCount":145}}),
    ]
    .map(|data| format!("data: {data}\r\n\r\n"))
    .concat()
}

const ALL: [Format; 4] = [
    Format::ChatCompletions,
    Format::AnthropicMessages,
    Format::Responses,
    Format::Gemini,
];

/// 每种格式正常写完、写到上限的样例。
fn finished(format: Format, text: &str) -> String {
    match format {
        Format::ChatCompletions => chat(text, "stop"),
        Format::AnthropicMessages => anthropic(text, "end_turn"),
        Format::Responses => responses(text, "completed"),
        Format::Gemini => gemini(text, "STOP"),
    }
}

fn cut_off(format: Format, text: &str) -> String {
    match format {
        Format::ChatCompletions => chat(text, "length"),
        Format::AnthropicMessages => anthropic(text, "max_tokens"),
        Format::Responses => responses(text, "max_output_tokens"),
        Format::Gemini => gemini(text, "MAX_TOKENS"),
    }
}

#[tokio::test]
async fn the_two_later_formats_give_the_same_result() {
    for format in [Format::Responses, Format::Gemini] {
        let settled = receive(format, stream(&finished(format, "第一条。"))).await;
        assert_eq!(settled.outcome, Outcome::Completed(answer("第一条。")));
        let tokens = settled.usage.tokens;
        assert_eq!(tokens.received_chars, Some(4), "{format:?}");
        assert_eq!(tokens.thinking_chars, Some(3), "{format:?}");
        assert_eq!(tokens.input_total, Some(130), "{format:?}");
        assert_eq!(tokens.cache_read, Some(100), "{format:?}");
        assert_eq!(tokens.fresh, Some(30), "{format:?}");
        // Gemini 把思考单列，加回去才和别家一个口径。
        assert_eq!(tokens.output, Some(15), "{format:?}");
    }
}

#[tokio::test]
async fn contradictory_or_broken_later_streams_are_unknown() {
    let whole = responses("好", "completed");
    let cases = [
        ("data: {坏的\n\n".to_owned(), UnknownReason::Malformed),
        (whole.replace("m-1", "m-2"), UnknownReason::WrongModel),
        (whole.replace("\"model\"", "\"x\""), UnknownReason::WrongModel),
        // 结尾给的全文和一路收到的对不上，说明丢了一截。
        (whole.replace("\"delta\":\"好\"", "\"delta\":\"\""), UnknownReason::Malformed),
        (whole.replace("\"status\":\"completed\"", "\"status\":\"failed\""), UnknownReason::Malformed),
        (responses("好", "content_filter"), UnknownReason::StoppedOtherwise),
        (responses("好", "max_messages"), UnknownReason::StoppedOtherwise),
        (whole.replace("response.output_text.delta", "response.refusal.delta").replace("output_text", "refusal"), UnknownReason::StoppedOtherwise),
        (whole.replace("\"type\":\"reasoning\"", "\"type\":\"function_call\""), UnknownReason::StoppedOtherwise),
        ("data: {\"type\":\"error\",\"code\":\"server_error\",\"message\":\"x\"}\n\n".into(), UnknownReason::FailedMidway),
        ("data: {\"type\":\"response.failed\",\"response\":{\"status\":\"failed\",\"error\":{\"code\":\"rate_limit_exceeded\"}}}\n\n".into(), UnknownReason::FailedMidway),
        // 有的网关末尾多一个 `[DONE]`，但没有终态事件。
        ("data: [DONE]\n\n".into(), UnknownReason::NoEnding),
    ];
    for (events, reason) in cases {
        let settled = receive(Format::Responses, stream(&events)).await;
        assert_eq!(why(&settled), reason, "{events}");
    }

    let whole = gemini("好", "STOP");
    let cases = [
        ("data: {坏的\n\n".to_owned(), UnknownReason::Malformed),
        (whole.replace("m-1", "m-2"), UnknownReason::WrongModel),
        (
            whole.replace("modelVersion", "x"),
            UnknownReason::WrongModel,
        ),
        (
            whole.replace("\"index\":0", "\"index\":1"),
            UnknownReason::Malformed,
        ),
        (gemini("好", "SAFETY"), UnknownReason::StoppedOtherwise),
        (gemini("好", "RECITATION"), UnknownReason::StoppedOtherwise),
        // 一次请求的上限，不是我们设的那个。
        (
            gemini("好", "CONTINUATION"),
            UnknownReason::StoppedOtherwise,
        ),
        (gemini("好", "将来新加的"), UnknownReason::StoppedOtherwise),
        (gemini("好", ""), UnknownReason::NoEnding),
        (
            whole.replace("\"text\":\"好\"", "\"functionCall\":{}"),
            UnknownReason::StoppedOtherwise,
        ),
        (
            "data: {\"modelVersion\":\"m-1\",\"promptFeedback\":{\"blockReason\":\"SAFETY\"}}\n\n"
                .into(),
            UnknownReason::StoppedOtherwise,
        ),
        (
            "data: {\"error\":{\"code\":500,\"status\":\"INTERNAL\"}}\n\n".into(),
            UnknownReason::FailedMidway,
        ),
    ];
    for (events, reason) in cases {
        let settled = receive(Format::Gemini, stream(&events)).await;
        assert_eq!(why(&settled), reason, "{events}");
    }
}

/// Gemini 没有单独的结尾标记：`finishReason` 之后要读到流正常结束，来的东西照样算数。
#[tokio::test]
async fn gemini_is_read_to_the_end_of_the_stream() {
    let data = |value: Value| format!("data: {value}\r\n\r\n");
    let chunk = |text: &str, finish: &str| {
        data(
            json!({"candidates":[{"content":{"parts":[{"text":text}]},"finishReason":finish}],
            "modelVersion":"m-1"}),
        )
    };
    let failed = data(json!({"error":{"code":499,"status":"CANCELLED"}}));
    for finish in ["STOP", "MAX_TOKENS"] {
        let first = gemini("第一条。", finish);
        for (after, reason) in [
            (chunk("第二条。", finish), UnknownReason::Malformed),
            (chunk("第二条。", ""), UnknownReason::Malformed),
            (chunk("", "SAFETY"), UnknownReason::Malformed),
            (failed.clone(), UnknownReason::FailedMidway),
            // 后面还有东西，却没收成一条完整的消息。
            (failed.trim_end().to_owned(), UnknownReason::NoEnding),
            ("data: {".to_owned(), UnknownReason::NoEnding),
            // 报错没套事件流的格式，直接写了出来。
            (
                "{\n  \"error\": {\"code\": 499}\n}\n".to_owned(),
                UnknownReason::NoEnding,
            ),
        ] {
            let events = format!("{first}{after}");
            let settled = receive(Format::Gemini, stream(&events)).await;
            assert_eq!(why(&settled), reason, "{events}");
        }
    }
    // 收尾的空消息、保活的注释、网关多发的 `[DONE]` 都不碍事。
    let events = format!(
        "{}{}: keep-alive\n\ndata: [DONE]\n\n",
        gemini("第一条。", "STOP"),
        chunk("", "STOP")
    );
    let settled = receive(Format::Gemini, stream(&events)).await;
    assert_eq!(settled.outcome, Outcome::Completed(answer("第一条。")));
    // 说了写完，连接却没有正常结束。
    let events = gemini("第一条。", "STOP");
    let short = format!("HTTP/1.1 200 OK\r\ncontent-length: 9999\r\n\r\n{events}");
    let settled = receive(Format::Gemini, short).await;
    assert_eq!(why(&settled), UnknownReason::NoEnding);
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
    for format in [Format::Responses, Format::Gemini] {
        let settled = receive(format, stream(&cut_off(format, "第一条。"))).await;
        assert_eq!(settled.outcome, partial, "{format:?}");
    }
    // 说了写到上限，但没等到结尾标记。
    let cut = long.replace("data: [DONE]\n\n", "");
    let settled = receive(Format::ChatCompletions, stream(&cut)).await;
    assert_eq!(why(&settled), UnknownReason::NoEnding);
}

/// 从第一条正文断到最后一条收尾，断在哪里都不算数。
#[tokio::test]
async fn a_stream_cut_anywhere_is_unknown() {
    for (format, whole) in ALL.map(|format| (format, finished(format, "第一条。"))) {
        let whole = whole.replace("\r\n", "\n");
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

/// 合成，形状照 Mistral 文档：思考时 `content` 是数组，转到正文的那一条里带着第一段正文，
/// 之后是字符串。
fn chat_pieces(deltas: &[Value], finish: &str) -> String {
    let event = |delta: Value, finish: Value| {
        let chunk =
            json!({"model":"m-1","choices":[{"index":0,"delta":delta,"finish_reason":finish}]});
        format!("data: {chunk}\n\n")
    };
    let mut events: String = deltas
        .iter()
        .map(|content| event(json!({ "content": content }), Value::Null))
        .collect();
    events.push_str(&event(json!({}), json!(finish)));
    events + "data: [DONE]\n\n"
}

#[tokio::test]
async fn chat_text_that_comes_in_pieces_is_kept() {
    let thinking = json!({"type":"thinking","thinking":[{"type":"text","text":"想一想"}]});
    let closing = json!({"type":"thinking","thinking":[],"closed":true});
    let first = json!({"type":"text","text":"第一条。"});
    let deltas = [
        json!([thinking]),
        json!([closing, first]),
        json!("第二条。"),
        Value::Null,
    ];
    let settled = receive(
        Format::ChatCompletions,
        stream(&chat_pieces(&deltas, "stop")),
    )
    .await;
    assert_eq!(
        settled.outcome,
        Outcome::Completed(answer("第一条。第二条。"))
    );
    assert_eq!(settled.usage.tokens.received_chars, Some(8));
    assert_eq!(settled.usage.tokens.thinking_chars, Some(3));

    let settled = receive(
        Format::ChatCompletions,
        stream(&chat_pieces(&deltas, "length")),
    )
    .await;
    assert_eq!(
        settled.outcome,
        Outcome::truncated("第一条。第二条。".into(), Some(MODEL.into()))
    );

    // 说了写完，又在数组里接着写。
    let events = chat_pieces(&[json!("好")], "stop").replace(
        "data: [DONE]",
        r#"data: {"model":"m-1","choices":[{"index":0,"delta":{"content":[{"type":"text","text":"又"}]}}]}"#,
    );
    let settled = receive(Format::ChatCompletions, stream(&events)).await;
    assert_eq!(why(&settled), UnknownReason::Malformed);
}

/// 正文的位置上来了不认得的东西，不能跳过去还说写完了。四种格式一样。
#[tokio::test]
async fn body_text_in_an_unrecognized_shape_is_unknown() {
    let mut cases: Vec<(Format, String)> = [
        json!(5),
        json!({"type":"text","text":"丢"}),
        json!(["丢"]),
        json!([{"text":"丢"}]),
        json!([{"type":"将来新加的","text":"丢"}]),
        json!([{"type":"text","text":["丢"]}]),
        json!([{"type":"thinking","thinking":"丢"}]),
    ]
    .into_iter()
    .map(|content| {
        (
            Format::ChatCompletions,
            chat_pieces(&[content, json!("好")], "stop"),
        )
    })
    .collect();
    let broken = r#""text":["丢"]"#;
    cases.extend([
        // 开块时带的正文。
        (
            Format::AnthropicMessages,
            anthropic("好", "end_turn").replacen(r#""text":"""#, broken, 1),
        ),
        (
            Format::AnthropicMessages,
            anthropic("好", "end_turn").replace(r#""text":"好""#, broken),
        ),
        (
            Format::Responses,
            responses("好", "completed").replace(r#""delta":"好""#, r#""delta":["好"]"#),
        ),
        (
            Format::Gemini,
            gemini("好", "STOP").replace(r#""text":"好""#, broken),
        ),
        (
            Format::Gemini,
            gemini("好", "STOP").replace(r#"[{"text":"好"}]"#, r#"{"text":"好"}"#),
        ),
    ]);
    for (format, events) in cases {
        assert_ne!(events, finished(format, "好"), "样例没改到：{format:?}");
        let settled = receive(format, stream(&events)).await;
        assert_eq!(why(&settled), UnknownReason::Malformed, "{events}");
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
        (
            429,
            None,
            body("rate_limit_exceeded", "requests"),
            other(429),
        ),
        (
            429,
            None,
            body("billing_not_active", "x"),
            Refusal::BalanceExhausted,
        ),
        // 等得太久，不算短时限流。
        (
            429,
            Some(7200),
            body("rate_limit_exceeded", "requests"),
            window(Some(NOW + 7200)),
        ),
        // 不认得错误码的，说了等多久也不猜：可能是额度用完了。
        (429, Some(5), body("9999", "x"), other(429)),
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
            &gateway(Format::ChatCompletions).errors,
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
            &gateway(Format::AnthropicMessages).errors,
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
    for format in ALL {
        let elsewhere = Server::start(stream(&finished(format, "好")), Then::Close).await;
        let location = format!("location: {}\r\n", elsewhere.address);
        let settled = receive(format, error(307, &location, "")).await;
        assert_eq!(settled.outcome, Outcome::Refused(other(307)));
        assert!(elsewhere.requests().is_empty(), "{format:?}");
    }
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
            prepared.send_lab(departure).await;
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
        _ = prepared.send_lab(departure) => panic!("不该有结果"),
        () = arrived => {}
    }
    assert_eq!(ledger.stage(&key), Some(Stage::MaybeSent));
}

#[tokio::test]
async fn requests_match_each_format() {
    for format in ALL {
        let server = Server::start(stream(&finished(format, "好")), Then::Close).await;
        send(request(format, &server.address)).await;
        let sent = server.requests().remove(0);
        let (head, body) = sent.split_once("\r\n\r\n").unwrap();
        let body: Value = serde_json::from_str(body).unwrap();
        // Gemini 的模型名和是否流式都在地址里。
        if format != Format::Gemini {
            assert_eq!(body["model"], MODEL);
            assert_eq!(body["stream"], true);
        }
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
                assert_eq!(body["system"][0]["text"], "找出错字。");
                // 不知道网关认不认缓存标记，不带。
                assert!(body["system"][0]["cache_control"].is_null());
                assert_eq!(body["messages"][0]["content"], MANUSCRIPT);
            }
            Format::Responses => {
                assert!(head.contains(&format!("authorization: Bearer {HEADER_KEY}")));
                assert_eq!(body["input"][0]["role"], "developer");
                assert_eq!(body["input"][0]["content"], "找出错字。");
                assert_eq!(body["input"][1]["content"], MANUSCRIPT);
                assert_eq!(body["max_output_tokens"], 100);
                // 不让服务商替我们存稿件。
                assert_eq!(body["store"], false);
            }
            Format::Gemini => {
                assert!(head.contains(&format!("x-goog-api-key: {HEADER_KEY}")));
                assert!(
                    head.starts_with("POST /v1/v1beta/models/m-1:streamGenerateContent?alt=sse "),
                    "{head}"
                );
                assert_eq!(body["systemInstruction"]["parts"][0]["text"], "找出错字。");
                assert_eq!(body["contents"][0]["parts"][0]["text"], MANUSCRIPT);
                assert_eq!(body["generationConfig"]["maxOutputTokens"], 100);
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
        // 账号写在地址里会变成另一个密钥头。
        "https://user:pw@example.com/v1",
    ] {
        assert_eq!(ConfirmedAddress::confirm(endpoint), Err(AddressError::Bad));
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
    for format in ALL {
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
                Format::ChatCompletions | Format::Responses => {
                    expected.push(("authorization", format!("Bearer {HEADER_KEY}")));
                }
                Format::Gemini => expected.push(("x-goog-api-key", HEADER_KEY.to_owned())),
                Format::AnthropicMessages => {
                    expected.push(("x-api-key", HEADER_KEY.to_owned()));
                    expected.push(("anthropic-version", "2023-06-01".to_owned()));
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
        let prepared = prepare(request(
            Format::ChatCompletions,
            endpoint.strip_suffix("/chat/completions").unwrap(),
        ))
        .unwrap();
        let body: Value = serde_json::from_str(sent_body(&prepared)).unwrap();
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
    for format in ALL {
        let reply = stream(&finished(format, "好"));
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

/// OpenAI 的两种格式是同一套错误码。
#[test]
fn responses_refusals_use_the_openai_codes() {
    let body = |code: &str| json!({"error":{"message":"x","type":"x","code":code}}).to_string();
    let cases = [
        (
            429,
            Some(20),
            body("rate_limit_exceeded"),
            limited(Some(20)),
        ),
        (
            429,
            None,
            body("credit_balance_exhausted"),
            Refusal::BalanceExhausted,
        ),
        (
            429,
            None,
            body("project_spend_limit_exceeded"),
            window(None),
        ),
        (
            400,
            None,
            body("context_length_exceeded"),
            Refusal::ContextTooLong,
        ),
        (429, None, body("x"), other(429)),
    ];
    for (status, retry_after, body, expected) in cases {
        let errors = &gateway(Format::Responses).errors;
        let got = refusal::classify(errors, status, retry_after, body.as_bytes(), NOW);
        assert_eq!(got, expected, "{status} {body}");
    }
}

/// 官方页面只给了余额用尽的状态码；别的只认服务商给的等待时间。
#[test]
fn gemini_refusals_only_use_what_is_documented() {
    let body = |status: u16, name: &str, message: &str| {
        json!({"error":{"code":status,"message":message,"status":name}}).to_string()
    };
    let exhausted = body(429, "RESOURCE_EXHAUSTED", "x");
    let cases = [
        (
            402,
            None,
            body(402, "FAILED_PRECONDITION", "x"),
            Refusal::BalanceExhausted,
        ),
        (429, Some(20), exhausted.clone(), limited(Some(20))),
        (429, Some(7200), exhausted.clone(), window(Some(NOW + 7200))),
        // 没有等待时间的不猜是限流还是当天额度用完。
        (429, None, exhausted, other(429)),
        // 装不下没有可信的认法，原样挂起。
        (
            400,
            None,
            body(
                400,
                "INVALID_ARGUMENT",
                "The input token count exceeds the maximum",
            ),
            other(400),
        ),
        (403, None, body(403, "PERMISSION_DENIED", "x"), other(403)),
        (503, Some(5), body(503, "UNAVAILABLE", "x"), other(503)),
    ];
    for (status, retry_after, body, expected) in cases {
        let errors = &gateway(Format::Gemini).errors;
        let got = refusal::classify(errors, status, retry_after, body.as_bytes(), NOW);
        assert_eq!(got, expected, "{status} {body}");
    }
}

async fn deliver(prepared: Prepared) -> (Settled, Noted) {
    let ledger = FakeLedger::new("p1");
    let registered = register(&ledger, attempt("p1", 1)).await.unwrap();
    let departure = registered.depart().await.unwrap();
    let (arrived, noted) = prepared.send_lab_noting(departure).await;
    (arrived.settle().await.unwrap(), noted)
}

async fn noted(format: Format, reply: String) -> (Settled, Option<ErrorNote>) {
    let server = Server::start(reply, Then::Close).await;
    let prepared = prepare(request(format, &server.address)).unwrap();
    let (settled, noted) = deliver(prepared).await;
    (settled, noted.error)
}

fn note(status: u16, code: Option<&str>, request_id: Option<&str>) -> Option<ErrorNote> {
    Some(ErrorNote {
        status,
        code: code.map(Into::into),
        request_id: request_id.map(Into::into),
    })
}

#[tokio::test]
async fn an_unrecognized_error_keeps_only_status_code_and_request_id() {
    let echo = |code: &str| {
        json!({"error":{"type":"invalid_request_error","code":code,"message":MANUSCRIPT},"request_id":"req_body"})
            .to_string()
    };
    let cases = [
        (
            error(400, "x-request-id: req_1\r\n", &echo("bad_thing")),
            note(400, Some("bad_thing"), Some("req_1")),
        ),
        (
            error(400, "request-id: req_2\r\n", &echo("bad_thing")),
            note(400, Some("bad_thing"), Some("req_2")),
        ),
        // 头里没有就取应答里的。
        (
            error(404, "", &echo("gone")),
            note(404, Some("gone"), Some("req_body")),
        ),
        // 原因码里塞了稿件或密钥的，整个不要，退到下一项。
        (
            error(400, "", &echo(MANUSCRIPT)),
            note(400, Some("invalid_request_error"), Some("req_body")),
        ),
        (
            error(400, &format!("x-request-id: {HEADER_KEY}\r\n"), MANUSCRIPT),
            note(400, None, None),
        ),
        // 合成，照 Mistral 和智谱的写法：原因码在最外层，或者是数字。
        (
            error(400, "", r#"{"object":"error","code":"3051","message":"x"}"#),
            note(400, Some("3051"), None),
        ),
        (
            error(400, "", r#"{"error":{"code":1214,"message":"x"}}"#),
            note(400, Some("1214"), None),
        ),
        // Gemini 的 `code` 只是状态码。
        (
            error(
                400,
                "",
                r#"{"error":{"code":400,"message":"x","status":"INVALID_ARGUMENT"}}"#,
            ),
            note(400, Some("INVALID_ARGUMENT"), None),
        ),
        (
            stream(&format!(
                "data: {}\n\n",
                json!({"type":"error","code":"server_error","message":MANUSCRIPT})
            )),
            note(200, Some("server_error"), None),
        ),
    ];
    for (reply, expected) in cases {
        let (settled, got) = noted(Format::Responses, reply).await;
        assert_eq!(got, expected);
        let kept = format!(
            "{got:?}{}",
            serde_json::to_string(&settled.outcome).unwrap()
        );
        assert!(!kept.contains("镇纸"), "{kept}");
    }
    // 认得的拒单和正常写完的都不用记。
    let limited = error(429, "retry-after: 3\r\n", &echo("rate_limit_exceeded"));
    assert_eq!(noted(Format::Responses, limited).await.1, None);
    let fine = stream(&finished(Format::Responses, "好"));
    assert_eq!(noted(Format::Responses, fine).await.1, None);
}

#[test]
fn a_confirmed_address_is_used_only_while_it_stays_the_same() {
    let confirmed = ConfirmedAddress::confirm("https://Gate.example.com:443/v1/").unwrap();
    assert_eq!(confirmed.as_str(), "https://gate.example.com/v1");
    let endpoint = |current: &str, format| confirmed.endpoint(current, format, MODEL);
    for (format, expected) in [
        (
            Format::ChatCompletions,
            "https://gate.example.com/v1/chat/completions",
        ),
        (Format::Responses, "https://gate.example.com/v1/responses"),
        (
            Format::AnthropicMessages,
            "https://gate.example.com/v1/v1/messages",
        ),
        (
            Format::Gemini,
            "https://gate.example.com/v1/v1beta/models/m-1:streamGenerateContent?alt=sse",
        ),
    ] {
        assert_eq!(
            endpoint("https://gate.example.com/v1", format).unwrap(),
            expected
        );
    }
    for changed in [
        "https://gate.example.com/v2",
        "https://gate.example.com/V1",
        "https://gate.example.com:8443/v1",
        "https://evil.example.com/v1",
    ] {
        assert_eq!(
            endpoint(changed, Format::Responses),
            Err(AddressError::NeedsConfirmation),
            "{changed}"
        );
    }
    for bad in [
        "http://gate.example.com/v1",
        "https://user@gate.example.com/v1",
        "https://gate.example.com/v1?key=1",
        "https://gate.example.com/v1#x",
    ] {
        assert_eq!(
            ConfirmedAddress::confirm(bad),
            Err(AddressError::Bad),
            "{bad}"
        );
    }
    // 存盘再读回来也过同样的检查。
    let saved = serde_json::to_string(&confirmed).unwrap();
    assert_eq!(
        serde_json::from_str::<ConfirmedAddress>(&saved).unwrap(),
        confirmed
    );
    assert!(serde_json::from_str::<ConfirmedAddress>("\"http://example.com\"").is_err());
    for model in ["", "a/b", "a?b", "..", "a:b"] {
        assert_eq!(
            confirmed.endpoint(confirmed.as_str(), Format::Gemini, model),
            Err(AddressError::Bad),
            "{model}"
        );
    }
}
#[tokio::test]
async fn gateway_without_numeric_retry_seconds_is_never_retried_blindly() {
    let body = r#"{"error":{"code":"rate_limit_exceeded"}}"#;
    for header in ["", "retry-after: Sun, 06 Nov 2095 08:49:37 GMT\r\n"] {
        let settled = receive(Format::ChatCompletions, error(429, header, body)).await;
        assert_eq!(settled.outcome, Outcome::Refused(other(429)));
    }
    let settled = receive(
        Format::ChatCompletions,
        error(429, "retry-after-ms: 1250\r\nretry-after: 40\r\n", body),
    )
    .await;
    assert_eq!(settled.outcome, Outcome::Refused(limited(Some(2))));
}

#[tokio::test]
async fn nullable_stream_parts_are_absent() {
    for (format, events) in [
        (
            Format::ChatCompletions,
            chat("ok", "stop").replace(r#""delta":{"content":""}"#, r#""delta":null"#),
        ),
        (
            Format::Gemini,
            gemini("ok", "STOP").replace(
                r#""content":{"parts":[{"text":""}],"role":"model"}"#,
                r#""content":null"#,
            ),
        ),
    ] {
        assert!(events.contains(":null,\"finish"));
        let settled = receive(format, stream(&events)).await;
        assert_eq!(settled.outcome, Outcome::Completed(answer("ok")));
    }
}
