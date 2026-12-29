//! 公开查额。只接官方公开文档写明、用调用模型的那把密钥就能查的接口。查到的数只给人看。
//!
//! 一次查额不带稿件，不自动重试，不跟随跳转，密钥只发给这一家自己的域名。
//!
//! 接了的四家（均为 2026-12-27 查）：
//! - DeepSeek `GET https://api.deepseek.com/user/balance`
//!   <https://api-docs.deepseek.com/api/get-user-balance>
//! - 月之暗面 `GET /v1/users/me/balance`，国内站记人民币，国际站记美元
//!   <https://platform.kimi.com/docs/api/balance.md>、<https://platform.kimi.ai/docs/api/balance.md>
//! - MiniMax `GET /backend/account/token_plan/remains_percent`，只认套餐的订阅密钥
//!   <https://platform.minimax.cn/docs/m-plan/usage-rules.md>、
//!   <https://platform.minimax.io/docs/m-plan/usage-rules.md>
//! - OpenCode Go `GET https://opencode.ai/inference/go/v1/usage`
//!   <https://opencode.ai/docs/go/>
//!
//! 别家一律“厂商未提供”。MiniMax 按量余额要另一把管理密钥
//! （<https://platform.minimax.io/docs/api-reference/admin/account/balance>），AI7 不收。

use std::time::Duration;

use reqwest::{
    Client, Url,
    header::{ACCEPT, AUTHORIZATION, HeaderValue, USER_AGENT},
    redirect, retry,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    http::{ConfirmedAddress, NotSendable, Secret},
    send::unix_now,
};

/// 应答最多读这么多。
const BODY_LIMIT: usize = 256 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum QuotaApi {
    #[serde(rename = "deepseek-balance")]
    DeepSeek,
    #[serde(rename = "moonshot-kimi-balance")]
    Moonshot,
    #[serde(rename = "minimax-plan-usage")]
    MiniMax,
    #[serde(rename = "opencode-go-balance")]
    OpenCodeGo,
}

impl QuotaApi {
    /// 服务商档案里写的查额种类。不认识的就是厂商未提供。
    pub fn named(kind: &str) -> Option<Self> {
        serde_json::from_value(Value::from(kind)).ok()
    }

    fn hosts(self) -> &'static [&'static str] {
        match self {
            Self::DeepSeek => &["api.deepseek.com"],
            Self::Moonshot => &["api.moonshot.cn", "api.moonshot.ai"],
            Self::MiniMax => &["api.minimax.cn", "api.minimax.io"],
            Self::OpenCodeGo => &["opencode.ai"],
        }
    }

    fn path(self) -> &'static str {
        match self {
            Self::DeepSeek => "/user/balance",
            Self::Moonshot => "/v1/users/me/balance",
            Self::MiniMax => "/backend/account/token_plan/remains_percent",
            Self::OpenCodeGo => "/inference/go/v1/usage",
        }
    }

    /// 查额地址。基础地址不是这一家官方域名（自定义网关、转售）就没有。
    /// 本机地址放行，和发请求一样。
    pub fn url(self, base: &ConfirmedAddress) -> Option<String> {
        let mut url = Url::parse(base.as_str()).ok()?;
        let host = url.host_str()?;
        let official =
            url.scheme() == "https" && url.port().is_none() && self.hosts().contains(&host);
        if !(official || is_local(&url)) {
            return None;
        }
        url.set_path(self.path());
        Some(url.into())
    }
}

fn is_local(url: &Url) -> bool {
    matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AmountKind {
    Total,
    Granted,
    ToppedUp,
    Available,
    Voucher,
    Cash,
}

/// 一个金额，数和单位都照接口原样，不换算、不相加。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Amount {
    pub kind: AmountKind,
    /// 接口没给就是空，不是零。
    pub value: Option<String>,
    pub unit: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WindowSpan {
    FiveHours,
    Weekly,
    Monthly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WindowState {
    Active,
    Exhausted,
    /// 这个窗口不设限。
    Unlimited,
}

/// 接口给的重置时间，原样留着。只用来显示；到点继续的时间只认拒单回执。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ResetTime {
    UnixMillis(u64),
    Iso8601(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Window {
    pub span: WindowSpan,
    /// 接口给的额度组名。
    pub group: Option<String>,
    /// 已用百分比，不带百分号。
    pub used_percent: Option<String>,
    pub state: Option<WindowState>,
    pub resets_at: Option<ResetTime>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuotaSnapshot {
    /// 服务商说现在还能不能调用。
    pub usable: Option<bool>,
    pub amounts: Vec<Amount>,
    pub windows: Vec<Window>,
    /// 查到它的时间，Unix 秒。
    pub fetched_at: u64,
}

/// 这一次为什么没查到。不带服务商的原话。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueryFailure {
    /// 厂商未提供。
    NotProvided,
    /// 地址和确认过的不是同一个。
    NeedsConfirmation,
    NotSendable(NotSendable),
    NotReached,
    TimedOut,
    /// 服务商回了别的状态码，跳转也算。
    Refused(u16),
    /// 状态码正常，应答里自报失败。
    Rejected(i64),
    Unreadable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuotaReading {
    /// 查到了是新的；没查到是上次的，时间还是上次的。空的显示“未知”。
    pub snapshot: Option<QuotaSnapshot>,
    /// 空的表示 `snapshot` 是这一次查到的。
    pub failed: Option<QueryFailure>,
}

pub struct QuotaRequest {
    /// 档案没写查额种类就是空。
    pub api: Option<QuotaApi>,
    pub base: ConfirmedAddress,
    /// 现在设置里填的地址。
    pub current: String,
    pub key: Secret,
    pub timeout: Duration,
    /// 这个账号上次查到的，由调用方按账号和地址存。
    pub previous: Option<QuotaSnapshot>,
}

pub async fn query_quota(mut request: QuotaRequest) -> QuotaReading {
    let previous = request.previous.take();
    let fetched = tokio::time::timeout(request.timeout, fetch(&request))
        .await
        .unwrap_or(Err(QueryFailure::TimedOut));
    match fetched {
        Ok(snapshot) => QuotaReading {
            snapshot: Some(snapshot),
            failed: None,
        },
        Err(failed) => QuotaReading {
            snapshot: previous,
            failed: Some(failed),
        },
    }
}

async fn fetch(request: &QuotaRequest) -> Result<QuotaSnapshot, QueryFailure> {
    let api = request.api.ok_or(QueryFailure::NotProvided)?;
    if ConfirmedAddress::confirm(&request.current).as_ref() != Ok(&request.base) {
        return Err(QueryFailure::NeedsConfirmation);
    }
    let url = api.url(&request.base).ok_or(QueryFailure::NotProvided)?;
    let url = Url::parse(&url).map_err(|_| QueryFailure::NotProvided)?;
    let site = url.host_str().unwrap_or_default().to_owned();

    let mut key = HeaderValue::from_str(&format!("Bearer {}", request.key.0))
        .map_err(|_| QueryFailure::NotSendable(NotSendable::BadKey))?;
    key.set_sensitive(true);
    let mut builder = Client::builder()
        .retry(retry::never())
        .redirect(redirect::Policy::none())
        .pool_max_idle_per_host(0);
    if is_local(&url) {
        builder = builder.no_proxy();
    }
    let mut response = builder
        .build()
        .map_err(|_| QueryFailure::NotSendable(NotSendable::NoNetworkStack))?
        .get(url)
        .header(USER_AGENT, concat!("ai7/", env!("CARGO_PKG_VERSION")))
        .header(ACCEPT, "application/json")
        .header(AUTHORIZATION, key)
        .send()
        .await
        .map_err(|_| QueryFailure::NotReached)?;
    let status = response.status().as_u16();
    if status != 200 {
        return Err(QueryFailure::Refused(status));
    }
    let mut body = Vec::new();
    while let Some(piece) = response
        .chunk()
        .await
        .map_err(|_| QueryFailure::NotReached)?
    {
        body.extend_from_slice(&piece);
        if body.len() > BODY_LIMIT {
            return Err(QueryFailure::Unreadable);
        }
    }
    let body: Value = serde_json::from_slice(&body).map_err(|_| QueryFailure::Unreadable)?;
    read(api, &site, &body)
}

fn read(api: QuotaApi, site: &str, body: &Value) -> Result<QuotaSnapshot, QueryFailure> {
    let mut snapshot = QuotaSnapshot {
        usable: None,
        amounts: Vec::new(),
        windows: Vec::new(),
        fetched_at: unix_now(),
    };
    match api {
        QuotaApi::DeepSeek => deepseek(body, &mut snapshot)?,
        QuotaApi::Moonshot => moonshot(site, body, &mut snapshot)?,
        QuotaApi::MiniMax => minimax(body, &mut snapshot)?,
        QuotaApi::OpenCodeGo => opencode_go(body, &mut snapshot)?,
    }
    // 一个认得的数都没有，多半是格式变了，别拿空的盖掉上次的。
    let nothing = snapshot.amounts.iter().all(|a| a.value.is_none())
        && snapshot
            .windows
            .iter()
            .all(|w| w.used_percent.is_none() && w.state.is_none());
    if nothing {
        return Err(QueryFailure::Unreadable);
    }
    Ok(snapshot)
}

/// 数或写成字符串的数。别的都当没给。
fn number(value: &Value) -> Option<String> {
    match value {
        Value::Number(number) => Some(number.to_string()),
        Value::String(text) if text.parse::<f64>().is_ok_and(f64::is_finite) => Some(text.clone()),
        _ => None,
    }
}

fn amount(kind: AmountKind, value: &Value, unit: Option<&str>) -> Amount {
    Amount {
        kind,
        value: number(value),
        unit: unit.map(str::to_owned),
    }
}

fn deepseek(body: &Value, snapshot: &mut QuotaSnapshot) -> Result<(), QueryFailure> {
    snapshot.usable = body["is_available"].as_bool();
    let infos = body["balance_infos"]
        .as_array()
        .ok_or(QueryFailure::Unreadable)?;
    for info in infos {
        let unit = info["currency"].as_str();
        for (kind, field) in [
            (AmountKind::Total, "total_balance"),
            (AmountKind::Granted, "granted_balance"),
            (AmountKind::ToppedUp, "topped_up_balance"),
        ] {
            snapshot.amounts.push(amount(kind, &info[field], unit));
        }
    }
    Ok(())
}

fn moonshot(site: &str, body: &Value, snapshot: &mut QuotaSnapshot) -> Result<(), QueryFailure> {
    if let Some(code) = body["code"].as_i64().filter(|code| *code != 0) {
        return Err(QueryFailure::Rejected(code));
    }
    // 应答里没有币种，按站点定；认不出站点就不写单位。
    let unit = match site {
        "api.moonshot.cn" => Some("CNY"),
        "api.moonshot.ai" => Some("USD"),
        _ => None,
    };
    for (kind, field) in [
        (AmountKind::Available, "available_balance"),
        (AmountKind::Voucher, "voucher_balance"),
        (AmountKind::Cash, "cash_balance"),
    ] {
        snapshot
            .amounts
            .push(amount(kind, &body["data"][field], unit));
    }
    Ok(())
}

fn minimax(body: &Value, snapshot: &mut QuotaSnapshot) -> Result<(), QueryFailure> {
    let code = body["base_resp"]["status_code"].as_i64();
    if let Some(code) = code.filter(|code| *code != 0) {
        return Err(QueryFailure::Rejected(code));
    }
    let groups = body["model_remains"]
        .as_array()
        .ok_or(QueryFailure::Unreadable)?;
    for group in groups {
        for (span, used, state, resets) in [
            (
                WindowSpan::FiveHours,
                "current_interval_used_percent",
                "current_interval_status",
                "end_time",
            ),
            (
                WindowSpan::Weekly,
                "current_weekly_used_percent",
                "current_weekly_status",
                "weekly_end_time",
            ),
        ] {
            let used = group[used]
                .as_str()
                .map(|text| Value::from(text.trim_end_matches('%')));
            snapshot.windows.push(Window {
                span,
                group: group["model_name"].as_str().map(str::to_owned),
                used_percent: used.as_ref().and_then(number),
                state: match group[state].as_i64() {
                    Some(1) => Some(WindowState::Active),
                    Some(2) => Some(WindowState::Exhausted),
                    Some(3) => Some(WindowState::Unlimited),
                    _ => None,
                },
                resets_at: group[resets].as_u64().map(ResetTime::UnixMillis),
            });
        }
    }
    Ok(())
}

fn opencode_go(body: &Value, snapshot: &mut QuotaSnapshot) -> Result<(), QueryFailure> {
    let usage = body["usage"].as_object().ok_or(QueryFailure::Unreadable)?;
    for (span, name) in [
        (WindowSpan::FiveHours, "rolling"),
        (WindowSpan::Weekly, "weekly"),
        (WindowSpan::Monthly, "monthly"),
    ] {
        let meter = usage.get(name).unwrap_or(&Value::Null);
        snapshot.windows.push(Window {
            span,
            group: None,
            used_percent: number(&meter["percent"]),
            state: match meter["status"].as_str() {
                Some("ok") => Some(WindowState::Active),
                Some("rate-limited") => Some(WindowState::Exhausted),
                _ => None,
            },
            resets_at: meter["resetsAt"]
                .as_str()
                .map(|text| ResetTime::Iso8601(text.to_owned())),
        });
    }
    Ok(())
}
