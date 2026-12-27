//! 按服务商报的错误分类。
//!
//! 只认文档写明的状态码加错误码。文档没写的、应答读不懂的，一律归结果不明。
//!
//! 依据（均为 2026-12-25 查）：
//! - <https://platform.claude.com/docs/en/api/errors>
//! - <https://platform.claude.com/docs/en/api/rate-limits>
//! - <https://platform.claude.com/docs/en/build-with-claude/context-windows>
//! - <https://developers.openai.com/api/docs/guides/error-codes>
//! - <https://developers.openai.com/api/docs/guides/rate-limits>
//! - <https://api-docs.deepseek.com/quick_start/error_codes>
//!
//! Responses 格式和对话补全是同一套 OpenAI 错误码。
//!
//! Gemini（2026-12-27 查 <https://aistudio.google.com/docs/troubleshooting>）：官方页面只说
//! 402 是预付款用尽。`generateContent` 的错误结构没有官方参考页（那里的错误页写的是另一套
//! Interactions 接口），所以装不下、按天的额度都认不出，归结果不明；429 只认等待时间。
//! 拿到真实样例再加。

use serde_json::Value;

use super::{Format, unknown};
use crate::send::{Refusal, UnknownReason};

pub(super) fn classify(
    format: Format,
    status: u16,
    retry_after: Option<u64>,
    body: &[u8],
    now: u64,
) -> Refusal {
    let body: Value = serde_json::from_slice(body).unwrap_or_default();
    let error = &body["error"];
    let known = error.is_object().then(|| match format {
        Format::ChatCompletions | Format::Responses => chat(status, retry_after, error, now),
        Format::Gemini => gemini(status, retry_after, now),
        Format::AnthropicMessages => anthropic(status, retry_after, error, now),
    });
    known
        .flatten()
        .unwrap_or(unknown(UnknownReason::OtherRefusal {
            status: Some(status),
        }))
}

fn chat(status: u16, retry_after: Option<u64>, error: &Value, now: u64) -> Option<Refusal> {
    let code = error["code"].as_str().unwrap_or("");
    match (status, code) {
        (402, _) | (429, "credit_balance_exhausted") => Some(Refusal::BalanceExhausted),
        // 按月的花费上限。应答里不说哪天恢复。
        (
            429,
            "organization_spend_limit_exceeded"
            | "project_spend_limit_exceeded"
            | "api_key_spend_limit_exceeded"
            | "organization_usage_limit_exceeded",
        ) => Some(Refusal::window(None, now)),
        (429, _) if code == "insufficient_quota" || error["type"] == "insufficient_quota" => {
            Some(Refusal::BalanceExhausted)
        }
        (429, "rate_limit_exceeded" | "slow_down") => Some(Refusal::wait(retry_after, now)),
        // 不认得错误码，但明说了等多久再来。欠费不会带这一项。
        (429, _) if retry_after.is_some() => Some(Refusal::wait(retry_after, now)),
        (400 | 413, "context_length_exceeded") => Some(Refusal::ContextTooLong),
        _ => None,
    }
}

fn gemini(status: u16, retry_after: Option<u64>, now: u64) -> Option<Refusal> {
    match status {
        402 => Some(Refusal::BalanceExhausted),
        429 if retry_after.is_some() => Some(Refusal::wait(retry_after, now)),
        _ => None,
    }
}

fn anthropic(status: u16, retry_after: Option<u64>, error: &Value, now: u64) -> Option<Refusal> {
    let message = error["message"].as_str().unwrap_or("");
    match (status, error["type"].as_str()?) {
        (402, "billing_error") => Some(Refusal::BalanceExhausted),
        (429, "rate_limit_error") => {
            if error["details"]["error_code"] == "enforced_spend_limit_reached" {
                Some(Refusal::window(regain_time(message), now))
            } else {
                Some(Refusal::wait(retry_after, now))
            }
        }
        // 编辑自己设的花费上限走 400，文档写明了开头这两种说法。
        (400, "invalid_request_error")
            if message.starts_with("You have reached your specified API usage limits")
                || message
                    .starts_with("You have reached your specified workspace API usage limits") =>
        {
            Some(Refusal::window(regain_time(message), now))
        }
        (400, "invalid_request_error")
            if message
                .to_ascii_lowercase()
                .starts_with("prompt is too long") =>
        {
            Some(Refusal::ContextTooLong)
        }
        (413, "request_too_large") => Some(Refusal::ContextTooLong),
        _ => None,
    }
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
