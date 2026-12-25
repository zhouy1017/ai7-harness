//! `claude -p` 的参数和流式输出。
//!
//! 依据（均为 2026-12-25 查）：
//! - 参数：<https://code.claude.com/docs/en/cli-reference>、<https://code.claude.com/docs/en/headless>
//! - 环境变量：<https://code.claude.com/docs/en/env-vars>
//! - 消息格式：<https://code.claude.com/docs/en/agent-sdk/typescript>，
//!   限额消息的字段取自同一套 SDK 公开的类型文件 `sdk.d.ts`

use serde_json::Value;

use super::{Read, unknown};
use crate::{
    http::{anthropic_tokens, by_stop_reason},
    send::{Outcome, Refusal, Tokens, UnknownReason, chars, same_model, unix_now},
};

/// 不用 `--bare`：它不认订阅登录。
pub(super) const BEFORE_MODEL: &[&str] = &[
    "-p",
    "--input-format",
    "text",
    "--output-format",
    "stream-json",
    "--verbose",
    // 有了它，写的过程中一直有动静，静默时限才有意义。
    "--include-partial-messages",
    "--no-session-persistence",
    // 不加载编辑自己装的钩子、插件和说明文件，免得稿件被它们拿走。
    "--safe-mode",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--permission-mode",
    "dontAsk",
    "--disallowedTools",
    "mcp__*",
    "--model",
];
pub(super) const AFTER_MODEL: &[&str] = &["--tools", ""];

pub(super) const ENVIRONMENT: &[(&str, &str)] = &[
    // 不许它自己重试，也不许流断了悄悄改用另一种方式再要一次。
    ("CLAUDE_CODE_MAX_RETRIES", "0"),
    ("CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK", "1"),
    ("DISABLE_AUTO_COMPACT", "1"),
    ("CLAUDE_CODE_SKIP_PROMPT_HISTORY", "1"),
    ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
];

pub(super) struct Reader {
    asked: String,
    model: Option<String>,
    text: String,
    thinking_chars: Option<u64>,
    retried: bool,
    compacted: bool,
    /// 限额消息，只留明说被拒的。
    limit: Option<Value>,
    result: Option<Value>,
}

impl Reader {
    pub(super) fn new(asked: String) -> Self {
        // 名字末尾的 `[1m]` 是给客户端看的，应答里没有。
        let asked = asked.split('[').next().unwrap_or_default().to_owned();
        Self {
            asked,
            model: None,
            text: String::new(),
            thinking_chars: None,
            retried: false,
            compacted: false,
            limit: None,
            result: None,
        }
    }

    fn assistant(&mut self, line: &Value) -> Result<(), UnknownReason> {
        if self.result.is_some() {
            return Err(UnknownReason::Malformed);
        }
        // 没开工具，就不该有子任务。
        if !line["parent_tool_use_id"].is_null() {
            return Err(UnknownReason::ToolUsed);
        }
        let replaces_older = line["supersedes"]
            .as_array()
            .is_some_and(|older| !older.is_empty());
        self.retried |= replaces_older || line["aborted"] == true;
        // 这时的文字是客户端写的报错，不是模型的应答。
        if !line["error"].is_null() {
            return Ok(());
        }
        let message = &line["message"];
        let model = message["model"].as_str().unwrap_or_default();
        if !same_model(&self.asked, model) {
            return Err(UnknownReason::WrongModel);
        }
        self.model = Some(model.to_owned());
        let blocks = message["content"]
            .as_array()
            .ok_or(UnknownReason::Malformed)?;
        for block in blocks {
            match block["type"].as_str() {
                Some("text") => self.text.push_str(block["text"].as_str().unwrap_or("")),
                Some("thinking") => {
                    let thinking = block["thinking"].as_str().unwrap_or("");
                    *self.thinking_chars.get_or_insert(0) += chars(thinking);
                }
                Some(kind) if kind.ends_with("tool_use") => return Err(UnknownReason::ToolUsed),
                _ => {}
            }
        }
        Ok(())
    }

    fn succeeded(&self, result: &Value) -> Outcome {
        let Some(stop) = result["stop_reason"].as_str() else {
            return Outcome::unknown(UnknownReason::NoEnding);
        };
        if self.model.is_none() {
            return Outcome::unknown(UnknownReason::WrongModel);
        }
        if self.retried {
            return Outcome::unknown(UnknownReason::ClientRetried);
        }
        // 总结里的文字是最后一段。对不上就说明中间漏了东西。
        let last = result["result"].as_str().map(str::trim_end);
        if !last.is_some_and(|last| self.text.trim_end().ends_with(last)) {
            return Outcome::unknown(UnknownReason::Malformed);
        }
        by_stop_reason(stop, self.text.clone(), self.model.clone())
    }

    fn failed(&self, result: &Value) -> Outcome {
        if self.retried {
            return Outcome::unknown(UnknownReason::ClientRetried);
        }
        if !self.text.is_empty() || self.thinking_chars.is_some() {
            // 已经写了一部分。只有明说写到上限的才算截断。
            return match by_stop_reason(
                result["stop_reason"].as_str().unwrap_or(""),
                self.text.clone(),
                self.model.clone(),
            ) {
                truncated @ Outcome::Refused(Refusal::Truncated { .. }) => truncated,
                _ => Outcome::unknown(UnknownReason::FailedMidway),
            };
        }
        Outcome::Refused(self.refused(result))
    }

    /// 一个字都没写就失败了。
    fn refused(&self, result: &Value) -> Refusal {
        let status = result["api_error_status"]
            .as_u64()
            .and_then(|status| u16::try_from(status).ok());
        if status == Some(402) {
            return Refusal::BalanceExhausted;
        }
        if status == Some(429) {
            let limit = self.limit.as_ref().and_then(refused_by_limit);
            return limit.unwrap_or(unknown(UnknownReason::ClientSaysLimit));
        }
        if matches!(status, None | Some(400 | 413))
            && result["terminal_reason"] == "prompt_too_long"
        {
            return Refusal::ContextTooLong;
        }
        unknown(UnknownReason::OtherRefusal { status })
    }
}

fn refused_by_limit(limit: &Value) -> Option<Refusal> {
    if limit["errorCode"] == "credits_required" {
        return Some(Refusal::BalanceExhausted);
    }
    match limit["rateLimitType"].as_str()? {
        "overage" => Some(Refusal::BalanceExhausted),
        "five_hour"
        | "seven_day"
        | "seven_day_opus"
        | "seven_day_sonnet"
        | "seven_day_overage_included" => {
            Some(Refusal::window(limit["resetsAt"].as_u64(), unix_now()))
        }
        _ => None,
    }
}

impl Read for Reader {
    fn line(&mut self, line: &Value) -> Result<(), UnknownReason> {
        match line["type"].as_str().ok_or(UnknownReason::Malformed)? {
            "assistant" => self.assistant(line)?,
            "system" => match line["subtype"].as_str() {
                Some("compact_boundary") => self.compacted = true,
                Some("api_retry") => self.retried = true,
                _ => {}
            },
            "rate_limit_event" => {
                let limit = &line["rate_limit_info"];
                if limit["status"] == "rejected" {
                    self.limit = Some(limit.clone());
                }
            }
            "result" => {
                let older = self.result.replace(line.clone());
                if older.is_some() {
                    return Err(UnknownReason::Malformed);
                }
            }
            // 边写边报的片段、提示等，都不影响结论。
            _ => {}
        }
        Ok(())
    }

    fn outcome(&mut self) -> Outcome {
        let Some(result) = &self.result else {
            return Outcome::unknown(UnknownReason::NoEnding);
        };
        if self.compacted {
            return Outcome::unknown(UnknownReason::Compacted);
        }
        match (result["is_error"].as_bool(), result["subtype"].as_str()) {
            (Some(false), Some("success")) => self.succeeded(result),
            (Some(_), Some(_)) => self.failed(result),
            _ => Outcome::unknown(UnknownReason::Malformed),
        }
    }

    fn tokens(&self) -> Tokens {
        // 失败时客户端常常全报 0，那不是服务商说的。
        let reported = match &self.result {
            Some(result) if result["is_error"] == false => anthropic_tokens(&result["usage"]),
            _ => Tokens::default(),
        };
        Tokens {
            received_chars: self.result.is_some().then(|| chars(&self.text)),
            thinking_chars: self.thinking_chars,
            ..reported
        }
    }
}
