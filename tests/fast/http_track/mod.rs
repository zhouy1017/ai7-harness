//! 接口直连和实验台接起来：本机假接口回一份回显了稿件的拒单，看它落在哪。

use std::{
    fs,
    io::{Read, Write},
    net::TcpStream,
    thread,
};

use ai7_lab::{
    engine::{Channel, Engine, FileJournal, Job},
    ledger::FileLedger,
};
use ai7_model::http::{Format, Secret};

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
