//! 本机假接口。外发次数在这一头数：收到一个完整请求算一次。只说对话补全格式。

use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{Arc, Mutex},
    thread,
};

use serde_json::json;

pub enum Answer {
    Text(String),
    /// 报错状态码。429 带 `retry-after: 0`。
    Status(u16),
    /// 收完请求就断开，什么也不回。
    Drop,
}

pub struct Fake {
    pub endpoint: String,
    received: Arc<Mutex<Vec<String>>>,
}

impl Fake {
    /// `answer(第几次（从 1 数）, 请求正文)`。`model` 要和请求里的一致。
    pub fn start(
        model: &str,
        answer: impl Fn(usize, &str) -> Answer + Send + 'static,
    ) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let endpoint = format!("http://{}/v1", listener.local_addr()?);
        let received = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&received);
        let model = model.to_owned();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                // 对方半路走了不用管。
                let _ = serve(&stream, &model, &seen, &answer);
            }
        });
        Ok(Self { endpoint, received })
    }

    pub fn count(&self) -> usize {
        self.received.lock().unwrap().len()
    }

    pub fn bodies(&self) -> Vec<String> {
        self.received.lock().unwrap().clone()
    }
}

fn serve(
    mut stream: &TcpStream,
    model: &str,
    seen: &Mutex<Vec<String>>,
    answer: &impl Fn(usize, &str) -> Answer,
) -> io::Result<()> {
    let mut reading = BufReader::new(stream);
    let mut length = 0;
    loop {
        let mut line = String::new();
        if reading.read_line(&mut line)? == 0 {
            return Ok(());
        }
        if line == "\r\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("content-length")
        {
            length = value.trim().parse().unwrap_or(0);
        }
    }
    let mut body = vec![0; length];
    reading.read_exact(&mut body)?;
    let body = String::from_utf8_lossy(&body).into_owned();
    let number = {
        let mut seen = seen.lock().unwrap();
        seen.push(body.clone());
        seen.len()
    };
    let reply = match answer(number, &body) {
        Answer::Drop => return Ok(()),
        Answer::Status(status) => {
            let wait = if status == 429 {
                "retry-after: 0\r\n"
            } else {
                ""
            };
            let code = if status == 429 {
                "rate_limit_exceeded"
            } else {
                "error"
            };
            let body = json!({"error": {"code": code}}).to_string();
            format!(
                "HTTP/1.1 {status} X\r\n{wait}content-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            )
        }
        Answer::Text(text) => {
            let chunk = |content: &str, finish: serde_json::Value| {
                let choice =
                    json!({"index": 0, "delta": {"content": content}, "finish_reason": finish});
                format!("data: {}\n\n", json!({"model": model, "choices": [choice]}))
            };
            format!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{}{}data: [DONE]\n\n",
                chunk(&text, serde_json::Value::Null),
                chunk("", "stop".into())
            )
        }
    };
    stream.write_all(reply.as_bytes())
}
