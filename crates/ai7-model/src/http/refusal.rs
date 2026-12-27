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
    let class = errors.order.iter().find(|class| {
        body.is_object() && rules(errors, **class).any(|rule| hit(rule, status, &body))
    });
    match class {
        Some(Class::Balance) => Refusal::BalanceExhausted,
        Some(Class::ContextTooLong) => Refusal::ContextTooLong,
        Some(Class::Window) => {
            let told = regain_time(body["error"]["message"].as_str().unwrap_or(""));
            match Refusal::wait(retry_after, now) {
                long @ Refusal::WindowExhausted { .. } if told.is_none() => long,
                // 只说过几秒再来的不采信：额度没了，过几秒再发还是被拒。
                _ => Refusal::window(told, now),
            }
        }
        Some(Class::RateLimit)
            if retry_after.is_some() || surely_limited(errors, status, &body) =>
        {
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

/// 限流只写了状态码、额度或余额用完又没写清是什么样的，光凭状态码分不开：
/// 服务商没说等多久，就不当限流。
fn surely_limited(errors: &Errors, status: u16, body: &Value) -> bool {
    let told_apart = |class| !matches!(errors.rules(class), Stated::Unknown);
    told_apart(Class::Window) && told_apart(Class::Balance)
        || rules(errors, Class::RateLimit)
            .any(|rule| rule.field.is_some() && hit(rule, status, body))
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
    // 把 1、2 月算到上一年末尾，闰日就总在一年的最后。
    let (year, month) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let days = 365 * year + year / 4 - year / 100 + year / 400 + (153 * month + 2) / 5 + day - 1;
    // 公元 0 年 3 月 1 日到 1970 年 1 月 1 日的天数。
    let days = days.checked_sub(719_468)?;
    Some(((days * 24 + hour) * 60 + minute) * 60)
}
