//! 本机假接口。回放只替掉“真的去问模型”这一下：放行条、解析和回执走的都是真代码。
//!
//! 只说对话补全格式。时间上的事由假钟定：发出去的是“还要等多少秒”。

use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpListener},
    thread,
};

use ai7_model::{
    http::{self, Format, Secret},
    send::{Arrived, Departure, Outcome, Refusal},
};
use serde_json::{Value, json};

use crate::Served;

/// 要回给客户端的整段字节。
pub struct Reply(Vec<u8>);

impl Served {
    /// 这次回放在网络上长什么样。`model` 照请求里的写，解析那边要核对。
    pub fn reply(&self, model: &str) -> Reply {
        let chunk = |content: &str, finish: Value| {
            let choice =
                json!({"index": 0, "delta": {"content": content}, "finish_reason": finish});
            format!("data: {}\n\n", json!({"model": model, "choices": [choice]}))
        };
        let stream = |body: String| {
            format!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{body}"
            )
        };
        let ended = |text: &str, finish: &str| {
            stream(chunk(text, Value::Null) + &chunk("", finish.into()) + "data: [DONE]\n\n")
        };
        let refused = |status: u16, code: &str, wait: Option<u64>| {
            let body = json!({"error": {"code": code}}).to_string();
            let wait = wait.map_or(String::new(), |wait| format!("retry-after: {wait}\r\n"));
            format!(
                "HTTP/1.1 {status} Refused\r\n{wait}content-type: application/json\r\n\
                 content-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            )
        };
        let text = match &self.outcome {
            Outcome::Completed(answer) => ended(&answer.text.0, "stop"),
            Outcome::Refused(Refusal::Truncated { partial }) => ended(&partial.text.0, "length"),
            // 没有结尾就关掉。
            Outcome::Refused(Refusal::Unknown { .. }) => {
                stream(chunk(&self.partial.0, Value::Null))
            }
            Outcome::Refused(Refusal::RateLimited { wait_seconds }) => refused(
                429,
                if wait_seconds.is_some() {
                    "rate_limit_exceeded"
                } else {
                    "slow_down"
                },
                *wait_seconds,
            ),
            Outcome::Refused(Refusal::WindowExhausted { resets_at: Some(_) }) => {
                refused(429, "rate_limit_exceeded", self.reset_after)
            }
            Outcome::Refused(Refusal::WindowExhausted { resets_at: None }) => {
                refused(429, "organization_spend_limit_exceeded", None)
            }
            // 脚本出不了这两类，写上是为了不漏。
            Outcome::Refused(Refusal::BalanceExhausted) => {
                refused(402, "credit_balance_exhausted", None)
            }
            Outcome::Refused(Refusal::ContextTooLong) => {
                refused(400, "context_length_exceeded", None)
            }
        };
        Reply(text.into_bytes())
    }

    /// 代替 `http::prepare(request)?.send(departure)`。要在 tokio 里调。
    ///
    /// 地址、密钥和格式换成假接口的，真密钥不会发出去；其余照请求原样。
    ///
    /// 解析那边算重置时间用的是真钟：回执里的 `resets_at` 是真实的现在加上脚本秒数，
    /// [`Served::outcome`] 里的才是假钟时间。
    pub async fn send<L>(
        self,
        mut request: http::Request,
        departure: Departure<'_, L>,
    ) -> io::Result<Arrived<'_, L>> {
        let address = self.reply(&request.model).serve()?;
        request.endpoint = http::ConfirmedAddress::confirm(&format!("http://{address}/v1"))
            .map_err(|_| io::Error::other("回放地址无效"))?;
        request.key = Secret::new("replay-no-key".into());
        request.format = Format::ChatCompletions;
        // 本机地址和固定的假密钥，只有网络组件起不来才会失败。
        let prepared =
            http::prepare(request).map_err(|error| io::Error::other(format!("{error:?}")))?;
        Ok(prepared.send_lab(departure).await)
    }
}

impl Reply {
    /// 在系统分配的本机端口上等一个请求，回完就关。
    pub fn serve(self) -> io::Result<SocketAddr> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let address = listener.local_addr()?;
        thread::spawn(move || {
            // 对方半路走了，它那边自然按断开算，这里不用管。
            let _ = self.answer(&listener);
        });
        Ok(address)
    }

    fn answer(self, listener: &TcpListener) -> io::Result<()> {
        let (stream, _) = listener.accept()?;
        let mut reading = BufReader::new(&stream);
        let mut length = 0;
        loop {
            let mut line = String::new();
            if reading.read_line(&mut line)? == 0 || line == "\r\n" {
                break;
            }
            if let Some((name, value)) = line.split_once(':')
                && name.eq_ignore_ascii_case("content-length")
            {
                length = value.trim().parse().unwrap_or(0);
            }
        }
        // 请求要收完再回，不然关连接时对方可能收到重置。
        io::copy(&mut reading.take(length), &mut io::sink())?;
        (&stream).write_all(&self.0)
    }
}
