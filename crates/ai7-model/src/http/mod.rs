//! 接口直连。
//!
//! 一次 [`Prepared::send`] 只发一个请求：不自动重试，不跟随跳转，不复用旧连接。
//! 应答格式的出处写在各解析文件的开头。
//!
//! 各家不一样的地方全在档案（[`crate::profile`]）里，这里不按域名认人：
//! 有档案的家用 [`prepare_for`]，编辑自己填的网关用 [`prepare`]。

mod address;
mod anthropic;
mod chat;
mod gemini;
mod models;
mod note;
mod refusal;
mod responses;
mod sse;
mod usage;

#[cfg(test)]
mod tests;

pub use address::{AddressError, ConfirmedAddress};
pub(crate) use anthropic::{by_stop_reason, tokens as anthropic_tokens};
pub use models::{
    ListFailure, ListRequest, Listing, ModelList, ProviderListRequest, refresh_models,
    refresh_provider_models,
};
pub use note::ErrorNote;

use std::{fmt, time::Duration};

#[cfg(any(test, feature = "lab-raw-cli"))]
use crate::send::{Arrived, Departure};
use ai7_protocol::ids::RequestId;
use ai7_runtime::guard::Departed;
use reqwest::{
    Client, Url,
    header::{ACCEPT, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue, USER_AGENT},
    redirect, retry,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    profile::{self, Endpoint, Header, Marker, Model, gateway},
    send::{
        Outcome, Refusal, RefusalText, Returned, Timeouts, Tokens, UnknownReason, Watch, chars,
        unix_now,
    },
};

/// 报给服务商的程序名。
const PROGRAM: &str = concat!("ai7/", env!("CARGO_PKG_VERSION"));

/// 报错的应答最多读这么多。
const ERROR_BODY_LIMIT: usize = 64 * 1024;

/// 请求格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Format {
    /// 对话补全格式，国内多数模型共用。
    ChatCompletions,
    /// Anthropic 消息格式。
    AnthropicMessages,
    /// OpenAI Responses 格式。
    Responses,
    /// Gemini 格式。
    Gemini,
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
        if !header.starts_with("x-") {
            return None;
        }
        Some(Self {
            header: HeaderName::from_bytes(header.as_bytes()).ok()?,
            id: session_id(id)?,
        })
    }
}

fn session_id(id: &str) -> Option<HeaderValue> {
    let plain = !id.is_empty()
        && id.len() <= 64
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    plain.then(|| HeaderValue::from_str(id).ok())?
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
    /// 编辑确认的基础地址，格式规定的路径由 prepare 添加。
    pub endpoint: ConfirmedAddress,
    pub key: Secret,
    /// 具体的模型名。用别名的话，应答报的名字对不上，会按结果不明处理。
    pub model: String,
    /// 各次请求都相同的说明，放在最前面，好让服务商缓存。可以为空。
    pub fixed: String,
    /// 这一次的内容，含稿件文字。
    pub text: String,
    pub max_output_tokens: u32,
    pub timeouts: Timeouts,
    /// 给了才带。地址是某份档案的，那份档案要才带。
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
    /// 没有这家的档案，或者这家在这种格式上没有这个模型。
    NotOffered,
    /// 官方没写清密钥放哪个请求头，不拿着密钥去试。
    AuthUnknown,
    /// 这个模型没有这一档思考强度。
    BadEffort,
    /// 会话编号没给，或者不合规矩。
    BadSession,
}

/// 准备好的请求。先准备，再登记和取放行条，最后发。
pub struct Prepared {
    address: ConfirmedAddress,
    client: Client,
    request: reqwest::Request,
    /// 应答照它认。
    endpoint: &'static Endpoint,
    model: String,
    sent_chars: u64,
    cache_session: bool,
    timeouts: Timeouts,
    /// 拒单原话里万一回显了密钥，要抹掉。
    key: Secret,
}

impl fmt::Debug for Prepared {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Prepared")
            .field("format", &self.endpoint.format)
            .field("model", &self.model)
            .field("sent_chars", &self.sent_chars)
            .finish_non_exhaustive()
    }
}

fn is_local(url: &Url) -> bool {
    matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}

/// 能带着密钥去的地址：`https`，本机可以用 `http`。
/// 地址里写账号会变成另一个密钥头，不收。
fn checked_url(text: &str) -> Option<Url> {
    let url = Url::parse(text).ok()?;
    let safe = url.scheme() == "https" || url.scheme() == "http" && is_local(&url);
    (safe && url.username().is_empty() && url.password().is_none()).then_some(url)
}

fn client(local: bool) -> Result<Client, NotSendable> {
    let mut builder = Client::builder()
        // 原样重发由任务引擎决定，网络库不许自作主张。
        .retry(retry::never())
        .redirect(redirect::Policy::none())
        // 旧连接可能已被对方关掉，那时网络库会悄悄换一条重发，所以每次都用新连接。
        .pool_max_idle_per_host(0);
    if local {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|_| NotSendable::NoNetworkStack)
}

/// 照档案发的一次请求。地址、鉴权和请求头都由档案定，这里没有地方填地址。
pub struct ProviderRequest {
    /// 档案的 `id`。密钥要按这份档案的 `credential` 取。
    pub provider: String,
    pub format: Format,
    pub key: Secret,
    /// 具体的模型名。档案里没登记的也发，只是不带要逐个模型核实的参数。
    pub model: String,
    /// 思考强度，只许填档案给这个模型列的值。不填就由服务商自己定。
    /// 档案写“未知”的、没登记的模型，填了也不带。
    pub effort: Option<String>,
    /// 同 [`Request::fixed`]。
    pub fixed: String,
    /// 同 [`Request::text`]。
    pub text: String,
    pub max_output_tokens: u32,
    pub timeouts: Timeouts,
    /// 同一个对话的几次请求用同一个，由 [`Session::random_id`] 来。档案说要才带出去。
    pub session_id: String,
}

/// 这一次照着什么发。
struct Plan {
    endpoint: &'static Endpoint,
    marker: Marker,
    /// 思考强度的字段和取值。
    effort: Option<(&'static str, String)>,
    /// 填在档案要会话编号的地方。
    session: Option<HeaderValue>,
}

/// 照档案准备。有档案的家走这里。
pub fn prepare_for(request: ProviderRequest) -> Result<Prepared, NotSendable> {
    let profile = profile::find(&request.provider).ok_or(NotSendable::NotOffered)?;
    let endpoint = profile
        .endpoint(request.format)
        .ok_or(NotSendable::NotOffered)?;
    let model = profile.model(&request.model);
    if model.is_some_and(|model| !model.formats.contains(&request.format)) {
        return Err(NotSendable::NotOffered);
    }
    let plan = Plan {
        endpoint,
        marker: profile.marker(endpoint, &request.model),
        effort: effort(model, request.format, request.effort)?,
        session: Some(session_id(&request.session_id).ok_or(NotSendable::BadSession)?),
    };
    let address = endpoint
        .url(&request.model)
        .ok_or(NotSendable::BadAddress)?;
    let url = checked_url(&address).ok_or(NotSendable::BadAddress)?;
    let request = Request {
        format: request.format,
        // 档案决定接口路径和模型段。自定义网关走 prepare，仍须核对完整的自定义前缀。
        endpoint: ConfirmedAddress::confirm(&url.origin().ascii_serialization())
            .map_err(|_| NotSendable::BadAddress)?,
        key: request.key,
        model: request.model,
        fixed: request.fixed,
        text: request.text,
        max_output_tokens: request.max_output_tokens,
        timeouts: request.timeouts,
        session: None,
    };
    build(request, url, &plan)
}

/// 网关根据已确认的基础地址和请求格式拼接路径。
pub fn prepare(request: Request) -> Result<Prepared, NotSendable> {
    let address = request
        .endpoint
        .endpoint(request.endpoint.as_str(), request.format, &request.model)
        .map_err(|_| NotSendable::BadAddress)?;
    prepare_at(request, &address)
}

/// 实验台的旧记录保存的是完整接口地址，不能重复追加路径。
#[cfg(any(test, feature = "lab-raw-cli"))]
pub fn prepare_lab(request: Request) -> Result<Prepared, NotSendable> {
    let address = request.endpoint.as_str().to_owned();
    prepare_at(request, &address)
}

fn prepare_at(mut request: Request, address: &str) -> Result<Prepared, NotSendable> {
    let mut url = checked_url(address).ok_or(NotSendable::BadAddress)?;
    // 不带它，Gemini 回的不是事件流，钱花了却读不出。
    if request.format == Format::Gemini && url.query_pairs().all(|(name, _)| name != "alt") {
        url.query_pairs_mut().append_pair("alt", "sse");
    }
    let plan = match profile::at(request.format, &request.model, url.as_str()) {
        Some((profile, endpoint)) => Plan {
            endpoint,
            marker: profile.marker(endpoint, &request.model),
            effort: None,
            session: request.session.take().map(|session| session.id),
        },
        None => Plan {
            endpoint: gateway(request.format),
            marker: Marker::None,
            effort: None,
            session: None,
        },
    };
    build(request, url, &plan)
}

fn effort(
    model: Option<&'static Model>,
    format: Format,
    wanted: Option<String>,
) -> Result<Option<(&'static str, String)>, NotSendable> {
    let (Some(wanted), Some(model)) = (wanted, model) else {
        return Ok(None);
    };
    let Some(efforts) = model.effort.known() else {
        return Ok(None);
    };
    let own = efforts.iter().find(|one| one.format == format);
    // 登记过、又没列这种格式的，是没有强度可调。
    let own = own.ok_or(NotSendable::BadEffort)?;
    match (own.field.known(), own.values.known()) {
        (Some(field), Some(values)) if values.contains(&wanted) => Ok(Some((field, wanted))),
        (Some(_), Some(_)) => Err(NotSendable::BadEffort),
        _ => Ok(None),
    }
}

fn build(request: Request, url: Url, plan: &Plan) -> Result<Prepared, NotSendable> {
    if plan.endpoint.wants_session() && plan.session.is_none() {
        return Err(NotSendable::BadSession);
    }
    let mut headers = headers(plan.endpoint, &request.key, plan.session.as_ref())?;
    // 网关的编号由调用方说了算，但盖不过固定的几项。
    if let Some(session) = &request.session
        && !headers.contains_key(&session.header)
    {
        headers.insert(session.header.clone(), session.id.clone());
    }
    let client = client(is_local(&url))?;
    let built = client
        .post(url)
        .headers(headers)
        .body(body(&request, plan).to_string())
        .build()
        .map_err(|_| NotSendable::BadAddress)?;
    Ok(Prepared {
        address: request.endpoint,
        client,
        request: built,
        endpoint: plan.endpoint,
        model: request.model,
        sent_chars: chars(&request.fixed) + chars(&request.text),
        cache_session: plan.marker == Marker::Key,
        timeouts: request.timeouts,
        key: request.key,
    })
}

/// 档案要会话编号而没给 `session` 的，那一项不带。
fn headers(
    endpoint: &Endpoint,
    key: &Secret,
    session: Option<&HeaderValue>,
) -> Result<HeaderMap, NotSendable> {
    let auth = endpoint.auth.known().ok_or(NotSendable::AuthUnknown)?;
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(PROGRAM));
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(ACCEPT, HeaderValue::from_static("text/event-stream"));
    // 名字和值在读档案时校验过，这里不会不合法。
    let name =
        |name: &str| HeaderName::from_bytes(name.as_bytes()).map_err(|_| NotSendable::NotOffered);
    for fixed in &endpoint.headers {
        let value = match (fixed.value.as_str(), session) {
            (Header::SESSION, None) => continue,
            (Header::SESSION, Some(id)) => id.clone(),
            (Header::PROGRAM, _) => HeaderValue::from_static(PROGRAM),
            (text, _) => HeaderValue::from_str(text).map_err(|_| NotSendable::NotOffered)?,
        };
        headers.insert(name(&fixed.name)?, value);
    }
    let mut value = HeaderValue::from_str(&format!("{}{}", auth.prefix, key.0))
        .map_err(|_| NotSendable::BadKey)?;
    value.set_sensitive(true);
    headers.insert(name(&auth.header)?, value);
    Ok(headers)
}

/// 固定说明那一块，和它带没带上缓存标记。标记只挂在这里，每次不同的内容不进缓存。
fn fixed_block(kind: &str, text: &str, marker: Marker) -> (Value, bool) {
    let mut block = json!({"type": kind, "text": text});
    match marker {
        Marker::CacheControl => block["cache_control"] = json!({"type": "ephemeral"}),
        Marker::Breakpoint => block["prompt_cache_breakpoint"] = json!({"mode": "explicit"}),
        // `caching` 要服务商把内容存下来、下次凭编号接着用。稿件不让存，所以不写；
        // 这家自己的缓存不受影响。
        Marker::None | Marker::Key | Marker::Stored => return (block, false),
    }
    (block, true)
}

fn body(request: &Request, plan: &Plan) -> Value {
    let fixed = (!request.fixed.is_empty()).then_some(request.fixed.as_str());
    // 不用标记时写成一整段文字，这是各家都认的写法。
    let content = |kind: &str, text: &str| match fixed_block(kind, text, plan.marker) {
        (block, true) => json!([block]),
        (_, false) => json!(text),
    };
    let user = json!({"role": "user", "content": request.text});
    let mut body = match request.format {
        Format::ChatCompletions => {
            let system =
                fixed.map(|text| json!({"role": "system", "content": content("text", text)}));
            json!({
                "model": request.model,
                "stream": true,
                "stream_options": {"include_usage": true},
                "messages": system.into_iter().chain([user]).collect::<Value>(),
            })
        }
        // 固定说明放进 `input` 开头而不是 `instructions`：后者排在内容后面，缓存不到。
        // <https://developers.openai.com/api/docs/guides/prompt-caching>，2026-12-27 查。
        Format::Responses => {
            let developer = fixed
                .map(|text| json!({"role": "developer", "content": content("input_text", text)}));
            json!({
                "model": request.model,
                "stream": true,
                // 默认是让服务商存下来，稿件不存。
                "store": false,
                "input": developer.into_iter().chain([user]).collect::<Value>(),
            })
        }
        Format::AnthropicMessages => {
            let mut body = json!({"model": request.model, "stream": true, "messages": [user]});
            if let Some(text) = fixed {
                body["system"] = json!([fixed_block("text", text, plan.marker).0]);
            }
            body
        }
        // 模型名和是否流式都在地址里。
        Format::Gemini => {
            let mut body = json!({
                "contents": [{"role": "user", "parts": [{"text": request.text}]}],
            });
            if let Some(text) = fixed {
                body["systemInstruction"] = json!({"parts": [{"text": text}]});
            }
            body
        }
    };
    // 档案没写清参数名的不带，由服务商自己定上限。
    if let Some(field) = plan.endpoint.output_limit_field.known() {
        set(&mut body, field, json!(request.max_output_tokens));
    }
    if let Some((field, value)) = &plan.effort {
        set(&mut body, field, json!(value));
    }
    // 官方建议用会话编号，不许放能认出人的东西；我们的编号是随机的。
    if plan.marker == Marker::Key
        && let Some(id) = plan.session.as_ref().and_then(|id| id.to_str().ok())
    {
        body["prompt_cache_key"] = json!(id);
    }
    body
}

/// `path` 用点隔开，一层套一层。
fn set(body: &mut Value, path: &str, value: Value) {
    let place = path.split('.').fold(body, |at, name| &mut at[name]);
    *place = value;
}

impl Prepared {
    /// 实际请求的摘要，不含鉴权头。登记和出站前各核对一次。
    pub fn digest(&self) -> ai7_protocol::work::keys::Digest {
        let bytes = self
            .request
            .body()
            .and_then(reqwest::Body::as_bytes)
            .expect("已编码成 JSON");
        ai7_store::digest::Digest::default()
            .text(self.request.url().as_str())
            .hash(bytes)
            .done()
            .into()
    }

    /// 编辑同意重发时只略去由本模块生成的随机缓存会话号。
    /// 登记与出站核对仍使用完整的 digest。
    pub fn consent_digest(&self) -> ai7_protocol::work::keys::Digest {
        if !self.cache_session {
            return self.digest();
        }
        let bytes = self
            .request
            .body()
            .and_then(reqwest::Body::as_bytes)
            .expect("已编码成 JSON");
        let mut body: Value = serde_json::from_slice(bytes).expect("已编码成 JSON");
        if let Some(obj) = body.as_object_mut()
            && obj.remove("prompt_cache_key").is_some()
        {
            return ai7_store::digest::Digest::default()
                .text(self.request.url().as_str())
                .hash(&serde_json::to_vec(&body).expect("已编码成 JSON"))
                .done()
                .into();
        }
        self.digest()
    }

    pub fn address(&self) -> &ConfirmedAddress {
        &self.address
    }

    pub fn matches(&self, line: &ai7_runtime::guard::Through) -> bool {
        line.route.track == ai7_protocol::ops::settings::Track::Direct
            && line.route.model == self.model
            && match profile::at(
                self.endpoint.format,
                &self.model,
                self.request.url().as_str(),
            ) {
                Some((profile, _)) => profile.id == line.route.provider,
                None => profile::find(&line.route.provider).is_none(),
            }
    }

    /// 发出去，等到有结局为止。中途丢掉这个 future，盘上停在“可能已出站”。
    pub async fn send(self, departure: Departed) -> Returned {
        self.send_noting(departure).await.0
    }

    pub async fn send_noting(self, departure: Departed) -> (Returned, Noted) {
        let through = departure.through();
        if !self.matches(through) {
            return (
                Returned::new(
                    departure,
                    Outcome::unknown(UnknownReason::NotConnected),
                    0,
                    Duration::ZERO,
                    Tokens::default(),
                ),
                Noted::default(),
            );
        }
        let chars = self.sent_chars;
        let (outcome, tokens, elapsed, aside) = self.once().await;
        let note = aside
            .note
            .as_ref()
            .map(|e| ai7_protocol::ops::tasks::ProviderNote {
                status: Some(e.status),
                code: e.code.clone(),
                request: e.request_id.clone(),
            });
        let arrived = Returned::new(departure, outcome, chars, elapsed, tokens)
            .heard(aside.first_content, note);
        (
            arrived,
            Noted {
                error: aside.note,
                retry_after: aside.retry_after,
                bad_request: aside.bad_request,
                thinking_tokens: aside.thinking_tokens,
            },
        )
    }

    #[cfg(any(test, feature = "lab-raw-cli"))]
    pub async fn send_lab<L>(self, departure: Departure<'_, L>) -> Arrived<'_, L> {
        self.send_lab_noting(departure).await.0
    }

    /// 同 [`Prepared::send`]，另外交出回执里没有的几样。
    #[cfg(any(test, feature = "lab-raw-cli"))]
    pub async fn send_lab_noting<L>(self, departure: Departure<'_, L>) -> (Arrived<'_, L>, Noted) {
        let sent_chars = self.sent_chars;
        let (outcome, tokens, elapsed, aside) = self.once().await;
        let arrived = departure
            .arrive(outcome, sent_chars, elapsed, tokens)
            .heard(aside.first_content, aside.refusal_text);
        let noted = Noted {
            error: aside.note,
            retry_after: aside.retry_after,
            bad_request: aside.bad_request,
            thinking_tokens: aside.thinking_tokens,
        };
        (arrived, noted)
    }

    async fn once(self) -> (Outcome, Tokens, Duration, Aside) {
        let mut watch = Watch::start(self.timeouts);
        let mut aside = Aside::default();
        let (outcome, tokens) = self.exchange(&mut watch, &mut aside).await;
        (
            outcome,
            Tokens {
                internal_requests: Some(1),
                ..tokens
            },
            watch.elapsed(),
            aside,
        )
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
        let request_id = note::request_id(response.headers(), &self.key);
        if status != 200 {
            let (retry_after, date) = refusal::retry_after(response.headers(), unix_now());
            aside.retry_after = retry_after;
            let retry_after = if date && self.endpoint.base_url.is_empty() {
                None
            } else {
                retry_after
            };
            return match read_refusal(response, watch).await {
                Ok(body) => {
                    let mut said = String::from_utf8_lossy(&body).into_owned();
                    if !self.key.0.is_empty() {
                        said = said.replace(&self.key.0, "（密钥已抹掉）");
                    }
                    if status == 400 {
                        let value: Value = serde_json::from_slice(&body).unwrap_or_default();
                        let reason = value
                            .pointer("/error/message")
                            .or_else(|| value.get("message"))
                            .and_then(Value::as_str)
                            .unwrap_or(&said);
                        if !reason.is_empty() {
                            aside.bad_request = Some(ai7_runtime::gate::text_digest(reason));
                        }
                    }
                    aside.refusal_text = RefusalText::new(said);
                    let refusal = refusal::classify(
                        &self.endpoint.errors,
                        status,
                        retry_after,
                        &body,
                        unix_now(),
                    );
                    if matches!(refusal, Refusal::Unknown { .. }) {
                        aside.note = Some(ErrorNote::read(status, request_id, &body, &self.key));
                    }
                    (Outcome::Refused(refusal), Tokens::default())
                }
                Err(reason) => {
                    aside.note = Some(ErrorNote::read(status, request_id, &[], &self.key));
                    nothing(reason)
                }
            };
        }
        let endpoint = self.endpoint;
        let read = match endpoint.format {
            Format::ChatCompletions => {
                let reader = chat::Reader::new(self.model);
                read_stream(response, watch, aside, endpoint, reader).await
            }
            Format::AnthropicMessages => {
                let reader = anthropic::Reader::new(self.model);
                read_stream(response, watch, aside, endpoint, reader).await
            }
            Format::Responses => {
                let reader = responses::Reader::new(self.model);
                read_stream(response, watch, aside, endpoint, reader).await
            }
            Format::Gemini => {
                let reader = gemini::Reader::new(self.model);
                read_stream(response, watch, aside, endpoint, reader).await
            }
        };
        // 回了 200 以后流里报的错。
        if let Some(said) = aside.failed.take() {
            aside.note = Some(ErrorNote::read(
                status,
                request_id,
                said.as_bytes(),
                &self.key,
            ));
        }
        read
    }
}

/// 回执以外的。都可以落盘和进日志，拒单原话不行。
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Noted {
    /// 同类 400 错误的摘要，绝不保存原话。
    pub bad_request: Option<ai7_protocol::work::keys::Digest>,
    pub retry_after: Option<u64>,
    /// 认不出的报错留下的几样。
    pub error: Option<ErrorNote>,
    /// 服务商报的思考用量，已经算在输出里。没报、档案没写在哪的，留空。
    pub thinking_tokens: Option<u64>,
}

/// 结局和用量之外，顺路记下的。
#[derive(Default)]
struct Aside {
    bad_request: Option<ai7_protocol::work::keys::Digest>,
    retry_after: Option<u64>,
    first_content: Option<Duration>,
    refusal_text: Option<RefusalText>,
    /// 流里那条报错的原文，只用来取原因码。
    failed: Option<String>,
    note: Option<ErrorNote>,
    thinking_tokens: Option<u64>,
}

async fn read_refusal(
    mut response: reqwest::Response,
    watch: &mut Watch,
) -> Result<Vec<u8>, UnknownReason> {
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
    Ok(body)
}

/// 放正文的字段：没给就是没有；给了却不是字符串，跳过去会丢字，算读不懂。
fn body_text(value: &Value) -> Result<&str, UnknownReason> {
    match value {
        Value::Null => Ok(""),
        Value::String(text) => Ok(text),
        _ => Err(UnknownReason::Malformed),
    }
}

/// 一种流式应答的读法。
trait Read {
    /// 读一条消息的数据。返回 `true` 表示见到了约定的结尾，后面不用再收。
    fn event(&mut self, data: &str) -> Result<bool, UnknownReason>;
    /// 没有单独结尾标记的格式：流正常结束时，手里的东西够不够判定结局。
    fn ends_at_close(&self) -> bool {
        false
    }
    /// 已经见到结尾，判定结局。
    fn outcome(&mut self) -> Outcome;
    /// 模型写的内容（正文或思考）到过没有。
    fn has_content(&self) -> bool;
    /// 服务商报的用量，原样。哪个字段算什么由档案定。
    fn usage(&self) -> &Value;
    /// 本机数的字数，和档案不管的几项。
    fn tokens(&self) -> Tokens;
}

async fn read_stream<R: Read>(
    mut response: reqwest::Response,
    watch: &mut Watch,
    aside: &mut Aside,
    endpoint: &Endpoint,
    mut reader: R,
) -> (Outcome, Tokens) {
    let mut events = sse::Events::default();
    let ended = loop {
        let piece = match watch.next(response.chunk()).await {
            Ok(Ok(Some(piece))) => piece,
            // 靠流结束收尾的，要正常结束、收到的也都读完了才算。
            Ok(Ok(None)) if reader.ends_at_close() && events.all_read() => break Ok(()),
            // 别的连接正常关掉、半路断开都一样：没见到结尾就不算数。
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
        Err(reason) => {
            if reason == UnknownReason::FailedMidway {
                aside.failed = Some(events.failed());
            }
            Outcome::unknown(reason)
        }
    };
    let (counted, thinking) = usage::count(&endpoint.usage, endpoint.format, reader.usage());
    aside.thinking_tokens = thinking;
    let tokens = Tokens {
        input_total: counted.input_total,
        fresh: counted.fresh,
        cache_read: counted.cache_read,
        output: counted.output,
        ..reader.tokens()
    };
    (outcome, tokens)
}

fn unknown(reason: UnknownReason) -> Refusal {
    Refusal::Unknown { reason }
}
