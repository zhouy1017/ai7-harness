//! 接口直连。
//!
//! 一次 [`Prepared::send`] 只发一个请求：不自动重试，不跟随跳转，不复用旧连接。
//! 应答格式的出处写在各解析文件的开头。

mod anthropic;
mod chat;
mod refusal;
mod sse;

#[cfg(test)]
mod tests;

pub(crate) use anthropic::{by_stop_reason, tokens as anthropic_tokens};

use std::{fmt, time::Duration};

use ai7_protocol::ids::RequestId;
use reqwest::{
    Client, Url,
    header::{
        ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue, RETRY_AFTER,
        USER_AGENT,
    },
    redirect, retry,
};
use serde_json::{Value, json};

use crate::send::{
    Arrived, Departure, Outcome, Refusal, RefusalText, Timeouts, Tokens, UnknownReason, Watch,
    chars, unix_now,
};

/// 报给服务商的程序名。
const PROGRAM: &str = concat!("ai7/", env!("CARGO_PKG_VERSION"));

/// 报错的应答最多读这么多。
const ERROR_BODY_LIMIT: usize = 64 * 1024;

/// 请求格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    /// 对话补全格式，国内多数模型共用。
    ChatCompletions,
    /// Anthropic 消息格式。
    AnthropicMessages,
}

/// 密钥。不能打印，也不能序列化。别的包只能拿着它往下传，看不到里面。
#[derive(Clone)]
pub struct Secret(pub(crate) String);

impl Secret {
    pub fn new(text: String) -> Self {
        Self(text)
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(已隐藏)")
    }
}

/// 会话编号，和带它用的请求头。同一件事的几次请求用同一个。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Session {
    header: HeaderName,
    id: HeaderValue,
}

impl Session {
    /// 一个新的随机编号。不许拿书名、书号、任务号去算。
    pub fn random_id() -> String {
        RequestId::random().to_string()
    }

    /// `header` 是服务商认的请求头，只收 `x-` 开头的。
    /// 编号只许字母、数字和 `-`，最长 64，书名之类的混不进来。
    pub fn new(header: &str, id: &str) -> Option<Self> {
        let plain = !id.is_empty()
            && id.len() <= 64
            && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if !(plain && header.starts_with("x-")) {
            return None;
        }
        Some(Self {
            header: HeaderName::from_bytes(header.as_bytes()).ok()?,
            id: HeaderValue::from_str(id).ok()?,
        })
    }
}

/// 这个接口地址是不是 `domain` 或它的子域名。
pub fn served_by(endpoint: &str, domain: &str) -> bool {
    Url::parse(endpoint).is_ok_and(|url| {
        url.host_str().is_some_and(|host| {
            host.strip_suffix(domain)
                .is_some_and(|left| left.is_empty() || left.ends_with('.'))
        })
    })
}

pub struct Request {
    pub format: Format,
    /// 完整的接口地址，含路径。
    pub endpoint: String,
    pub key: Secret,
    /// 具体的模型名。用别名的话，应答报的名字对不上，会按结果不明处理。
    pub model: String,
    /// 各次请求都相同的说明，放在最前面，好让服务商缓存。可以为空。
    pub fixed: String,
    /// 这一次的内容，含稿件文字。
    pub text: String,
    pub max_output_tokens: u32,
    pub timeouts: Timeouts,
    /// 给了才带。
    pub session: Option<Session>,
}

/// 还没发就能看出发不了。这时什么都没登记，也没有出站。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotSendable {
    /// 地址不对。必须是 `https`，只有本机地址可以用 `http`。
    BadAddress,
    /// 密钥里有不能用的字符。
    BadKey,
    /// 本机的网络组件起不来。
    NoNetworkStack,
}

/// 准备好的请求。先准备，再登记和取放行条，最后发。
pub struct Prepared {
    client: Client,
    request: reqwest::Request,
    format: Format,
    model: String,
    sent_chars: u64,
    timeouts: Timeouts,
    /// 拒单原话里万一回显了密钥，要抹掉。
    key: Secret,
}

impl fmt::Debug for Prepared {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Prepared")
            .field("format", &self.format)
            .field("model", &self.model)
            .field("sent_chars", &self.sent_chars)
            .finish_non_exhaustive()
    }
}

pub fn prepare(request: Request) -> Result<Prepared, NotSendable> {
    let url = Url::parse(&request.endpoint).map_err(|_| NotSendable::BadAddress)?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if !(url.scheme() == "https" || url.scheme() == "http" && local) {
        return Err(NotSendable::BadAddress);
    }
    let mut builder = Client::builder()
        // 原样重发由任务引擎决定，网络库不许自作主张。
        .retry(retry::never())
        .redirect(redirect::Policy::none())
        // 旧连接可能已被对方关掉，那时网络库会悄悄换一条重发，所以每次都用新连接。
        .pool_max_idle_per_host(0);
    if local {
        builder = builder.no_proxy();
    }
    let client = builder.build().map_err(|_| NotSendable::NoNetworkStack)?;
    let built = client
        .post(url)
        .headers(headers(
            request.format,
            &request.key,
            request.session.as_ref(),
        )?)
        .body(body(&request).to_string())
        .build()
        .map_err(|_| NotSendable::BadAddress)?;
    Ok(Prepared {
        client,
        request: built,
        format: request.format,
        model: request.model,
        sent_chars: chars(&request.fixed) + chars(&request.text),
        timeouts: request.timeouts,
        key: request.key,
    })
}

fn headers(
    format: Format,
    key: &Secret,
    session: Option<&Session>,
) -> Result<HeaderMap, NotSendable> {
    let mut headers = HeaderMap::new();
    // 放在最前面，下面固定的几项盖得过它。
    if let Some(session) = session {
        headers.insert(session.header.clone(), session.id.clone());
    }
    headers.insert(USER_AGENT, HeaderValue::from_static(PROGRAM));
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(ACCEPT, HeaderValue::from_static("text/event-stream"));
    let (name, value) = match format {
        Format::ChatCompletions => (AUTHORIZATION.as_str(), format!("Bearer {}", key.0)),
        Format::AnthropicMessages => {
            headers.insert(
                "anthropic-version",
                HeaderValue::from_static(anthropic::VERSION),
            );
            ("x-api-key", key.0.clone())
        }
    };
    let mut value = HeaderValue::from_str(&value).map_err(|_| NotSendable::BadKey)?;
    value.set_sensitive(true);
    headers.insert(name, value);
    Ok(headers)
}

fn body(request: &Request) -> Value {
    let mut body = json!({"model": request.model, "stream": true});
    // OpenAI 自家的新模型不认 `max_tokens`，退回 400；别家的对话接口多半只认它。
    let limit = if served_by(&request.endpoint, "openai.com") {
        "max_completion_tokens"
    } else {
        "max_tokens"
    };
    body[limit] = json!(request.max_output_tokens);
    let user = json!({"role": "user", "content": request.text});
    match request.format {
        Format::ChatCompletions => {
            body["stream_options"] = json!({"include_usage": true});
            body["messages"] = if request.fixed.is_empty() {
                json!([user])
            } else {
                json!([{"role": "system", "content": request.fixed}, user])
            };
        }
        Format::AnthropicMessages => {
            if !request.fixed.is_empty() {
                // 这家要明写缓存标记才会缓存。
                body["system"] = json!([{
                    "type": "text",
                    "text": request.fixed,
                    "cache_control": {"type": "ephemeral"},
                }]);
            }
            body["messages"] = json!([user]);
        }
    }
    body
}

impl Prepared {
    /// 发出去，等到有结局为止。中途丢掉这个 future，盘上停在“可能已出站”。
    pub async fn send<L>(self, departure: Departure<'_, L>) -> Arrived<'_, L> {
        let sent_chars = self.sent_chars;
        let mut watch = Watch::start(self.timeouts);
        let mut aside = Aside::default();
        let (outcome, tokens) = self.exchange(&mut watch, &mut aside).await;
        let tokens = Tokens {
            internal_requests: Some(1),
            ..tokens
        };
        departure
            .arrive(outcome, sent_chars, watch.elapsed(), tokens)
            .heard(aside.first_content, aside.refusal_text)
    }

    async fn exchange(self, watch: &mut Watch, aside: &mut Aside) -> (Outcome, Tokens) {
        let nothing = |reason| (Outcome::unknown(reason), Tokens::default());
        let response = match watch.next(self.client.execute(self.request)).await {
            Ok(Ok(response)) => response,
            Ok(Err(error)) if error.is_connect() => return nothing(UnknownReason::NotConnected),
            Ok(Err(_)) => return nothing(UnknownReason::NoEnding),
            Err(reason) => return nothing(reason),
        };
        let status = response.status().as_u16();
        if status != 200 {
            return match read_refusal(response, watch).await {
                Ok((retry_after, body)) => {
                    let mut said = String::from_utf8_lossy(&body).into_owned();
                    if !self.key.0.is_empty() {
                        said = said.replace(&self.key.0, "（密钥已抹掉）");
                    }
                    aside.refusal_text = RefusalText::new(said);
                    let refusal =
                        refusal::classify(self.format, status, retry_after, &body, unix_now());
                    (Outcome::Refused(refusal), Tokens::default())
                }
                Err(reason) => nothing(reason),
            };
        }
        match self.format {
            Format::ChatCompletions => {
                read_stream(response, watch, aside, chat::Reader::new(self.model)).await
            }
            Format::AnthropicMessages => {
                let reader = anthropic::Reader::new(self.model);
                read_stream(response, watch, aside, reader).await
            }
        }
    }
}

/// 结局和用量之外，顺路记下的。
#[derive(Default)]
struct Aside {
    first_content: Option<Duration>,
    refusal_text: Option<RefusalText>,
}

async fn read_refusal(
    mut response: reqwest::Response,
    watch: &mut Watch,
) -> Result<(Option<u64>, Vec<u8>), UnknownReason> {
    let retry_after = response
        .headers()
        .get(RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse().ok());
    let mut body = Vec::new();
    while let Some(piece) = watch
        .next(response.chunk())
        .await?
        .map_err(|_| UnknownReason::NoEnding)?
    {
        body.extend_from_slice(&piece);
        if body.len() > ERROR_BODY_LIMIT {
            return Err(UnknownReason::Malformed);
        }
    }
    Ok((retry_after, body))
}

/// 一种流式应答的读法。
trait Read {
    /// 读一条消息的数据。返回 `true` 表示见到了约定的结尾，后面不用再收。
    fn event(&mut self, data: &str) -> Result<bool, UnknownReason>;
    /// 已经见到结尾，判定结局。
    fn outcome(&mut self) -> Outcome;
    /// 模型写的内容（正文或思考）到过没有。
    fn has_content(&self) -> bool;
    fn tokens(self) -> Tokens;
}

async fn read_stream<R: Read>(
    mut response: reqwest::Response,
    watch: &mut Watch,
    aside: &mut Aside,
    mut reader: R,
) -> (Outcome, Tokens) {
    let mut events = sse::Events::default();
    let ended = loop {
        let piece = match watch.next(response.chunk()).await {
            Ok(Ok(Some(piece))) => piece,
            // 连接正常关掉、半路断开都一样：没见到结尾就不算数。
            Ok(Ok(None) | Err(_)) => break Err(UnknownReason::NoEnding),
            Err(reason) => break Err(reason),
        };
        let pushed = events.push(&piece, &mut reader);
        if aside.first_content.is_none() && reader.has_content() {
            aside.first_content = Some(watch.elapsed());
        }
        match pushed {
            Ok(false) => {}
            Ok(true) => break Ok(()),
            Err(reason) => break Err(reason),
        }
    };
    let outcome = match ended {
        Ok(()) => reader.outcome(),
        Err(reason) => Outcome::unknown(reason),
    };
    (outcome, reader.tokens())
}

fn unknown(reason: UnknownReason) -> Refusal {
    Refusal::Unknown { reason }
}
