//! 照档案认服务商报的错。
//!
//! 按档案写的先后一类一类比，先中的算数。档案没写的、应答读不懂的，一律归结果不明。
//! 编辑自己填的网关用 [`crate::profile`] 里那份保守的默认。

use serde_json::Value;

use super::unknown;
use crate::{
    profile::{Class, Errors, Rule, Stated},
    send::{Refusal, UnknownReason},
};

pub(super) fn classify(
    errors: &Errors,
    status: u16,
    retry_after: Option<u64>,
    body: &[u8],
    now: u64,
) -> Refusal {
    // 不是服务商那种应答的，比如半路代理回的网页，只看状态码说明不了什么。
    let body: Value = serde_json::from_slice(body).unwrap_or_default();
    if matches!(status, 400 | 402 | 429)
        && body["error"]["code"] == "billing_not_active"
        && rules(errors, Class::RateLimit)
            .any(|r| r.equals.as_deref() == Some("rate_limit_exceeded"))
    {
        return Refusal::BalanceExhausted;
    }
    let class = errors.order.iter().find(|class| {
        body.is_object() && rules(errors, **class).any(|rule| hit(rule, status, &body))
    });
    match class {
        Some(Class::Balance) => Refusal::BalanceExhausted,
        Some(Class::ContextTooLong) => Refusal::ContextTooLong,
        Some(Class::Window) => {
            let told = regain_time(body["error"]["message"].as_str().unwrap_or(""))
                .or_else(|| opencode_reset(errors, &body));
            match Refusal::wait(retry_after, now) {
                long @ Refusal::WindowExhausted { .. } if told.is_none() => long,
                // 只说过几秒再来的不采信：额度没了，过几秒再发还是被拒。
                _ => Refusal::window(told, now),
            }
        }
        Some(Class::RateLimit) if retry_after.is_some() || told_apart(errors, status, &body) => {
            Refusal::wait(retry_after, now)
        }
        _ => unknown(UnknownReason::OtherRefusal {
            status: Some(status),
        }),
    }
}

fn rules(errors: &Errors, class: Class) -> impl Iterator<Item = &Rule> {
    errors.rules(class).known().into_iter().flatten()
}

/// 服务商没说等多久，也能断定是短时限流：额度和余额用完各是什么样，档案都写清了，
/// 中的这条限流规则也没写明按天、按月的量用完同样报它。
fn told_apart(errors: &Errors, status: u16, body: &Value) -> bool {
    let listed = [Class::Window, Class::Balance]
        .iter()
        .all(|class| !matches!(errors.rules(*class), Stated::Unknown));
    listed
        && !rules(errors, Class::RateLimit).any(|rule| rule.needs_wait && hit(rule, status, body))
}

fn hit(rule: &Rule, status: u16, body: &Value) -> bool {
    rule.status == status
        && rule.field.as_deref().is_none_or(|field| {
            texts(body, field).iter().any(|text| {
                rule.equals.as_ref() == Some(text)
                    // 是给人看的句子，开头的大小写不较真。
                    || rule.starts_with.as_ref().is_some_and(|start| {
                        text.get(..start.len())
                            .is_some_and(|head| head.eq_ignore_ascii_case(start))
                    })
            })
        })
}

/// `field` 指到的值，数字也转成文字。`[]` 是数组里的每一项。
fn texts(body: &Value, field: &str) -> Vec<String> {
    let mut found = vec![body];
    for name in field.split('.') {
        let (name, each) = match name.strip_suffix("[]") {
            Some(name) => (name, true),
            None => (name, false),
        };
        found = found
            .into_iter()
            .filter_map(|value| value.get(name))
            .flat_map(|value| match value {
                Value::Array(items) if each => items.iter().collect(),
                _ if each => Vec::new(),
                _ => vec![value],
            })
            .collect();
    }
    found
        .into_iter()
        .filter_map(|value| match value {
            Value::String(text) => Some(text.clone()),
            Value::Number(number) => Some(number.to_string()),
            _ => None,
        })
        .collect()
}

/// 从 `You will regain access on 2026-09-01 at 00:00 UTC.` 里取时间。取不出就当不知道。
fn regain_time(message: &str) -> Option<u64> {
    let (_, rest) = message.split_once("regain access on ")?;
    let (date, rest) = rest.split_once(" at ")?;
    let (time, _) = rest.split_once(" UTC")?;
    let number = |text: &str| text.parse::<u64>().ok();
    let mut date = date.splitn(3, '-').map(number);
    let (year, month, day) = (date.next()??, date.next()??, date.next()??);
    let (hour, minute) = time.split_once(':')?;
    let (hour, minute) = (number(hour)?, number(minute)?);
    if !(1970..3000).contains(&year)
        || !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
    {
        return None;
    }
    timestamp(year, month, day, hour, minute, 0)
}

fn opencode_reset(errors: &Errors, body: &Value) -> Option<u64> {
    if !rules(errors, Class::Window).any(|r| r.equals.as_deref() == Some("GoUsageLimitError")) {
        return None;
    }
    let reset = body
        .pointer("/error/resetsAt")
        .or_else(|| body.pointer("/error/resetAt"))
        .or_else(|| body.get("resetsAt"))?;
    if let Some(n) = reset.as_u64() {
        return Some(if n > 1_000_000_000_000 {
            n.div_ceil(1000)
        } else {
            n
        });
    }
    let (date, time) = reset.as_str()?.strip_suffix('Z')?.split_once('T')?;
    let mut d = date.split('-').map(|n| n.parse().ok());
    let mut t = time.split(':');
    let h = t.next()?.parse().ok()?;
    let m = t.next()?.parse().ok()?;
    let (sec, frac) = t
        .next()?
        .split_once('.')
        .unwrap_or_else(|| (time.rsplit(':').next().unwrap_or(""), ""));
    let at = timestamp(d.next()??, d.next()??, d.next()??, h, m, sec.parse().ok()?)?;
    if d.next().is_some() || t.next().is_some() || !frac.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(at + u64::from(frac.bytes().any(|b| b != b'0')))
}

fn timestamp(year: u64, month: u64, day: u64, hour: u64, minute: u64, second: u64) -> Option<u64> {
    if !(1970..3000).contains(&year)
        || !(1..=12).contains(&month)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if !(1..=days[(month - 1) as usize]).contains(&day) {
        return None;
    }
    // 把 1、2 月算到上一年末尾，闰日就总在一年的最后。
    let (year, month) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let days = 365 * year + year / 4 - year / 100 + year / 400 + (153 * month + 2) / 5 + day - 1;
    // 公元 0 年 3 月 1 日到 1970 年 1 月 1 日的天数。
    let days = days.checked_sub(719_468)?;
    Some(((days * 24 + hour) * 60 + minute) * 60 + second)
}

/// HTTP 日期只作为共用冷却的下限，不能单凭一个日期认定网关明确未受理。
pub(super) fn retry_after(headers: &reqwest::header::HeaderMap, now: u64) -> (Option<u64>, bool) {
    let header = |name: &str| headers.get(name)?.to_str().ok().map(str::trim);
    if let Some(ms) = header("retry-after-ms").and_then(|s| s.parse::<u64>().ok()) {
        return (Some(ms.div_ceil(1000)), false);
    }
    let Some(s) = header("retry-after") else {
        return (None, false);
    };
    if let Ok(n) = s.parse::<u64>() {
        return (Some(n), false);
    }
    (http_date(s).and_then(|at| at.checked_sub(now)), true)
}
fn http_date(s: &str) -> Option<u64> {
    let parts: Vec<_> = s.split_ascii_whitespace().collect();
    let [week, d, m, y, t, "GMT"] = parts.as_slice() else {
        return None;
    };
    if !week.ends_with(',') {
        return None;
    }
    let months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let month = months.iter().position(|name| name == m)? as u64 + 1;
    let mut time = t.split(':').map(|n| n.parse().ok());
    let at = timestamp(
        y.parse().ok()?,
        month,
        d.parse().ok()?,
        time.next()??,
        time.next()??,
        time.next()??,
    )?;
    time.next().is_none().then_some(at)
}
