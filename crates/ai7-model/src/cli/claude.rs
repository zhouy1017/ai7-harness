//! `claude -p` 的参数和流式输出。
//!
//! 依据（2026-12-25 查，2026-12-28 又核了一遍）：
//! - 参数：<https://code.claude.com/docs/en/cli-reference>、<https://code.claude.com/docs/en/headless>
//! - 环境变量：<https://code.claude.com/docs/en/env-vars>
//! - 换模型：<https://code.claude.com/docs/en/model-config>
//! - 工具名：<https://code.claude.com/docs/en/tools-reference>
//! - 登录状态：<https://code.claude.com/docs/en/cli-reference> 的 `claude auth status`
//! - 消息格式：<https://code.claude.com/docs/en/agent-sdk/typescript>，
//!   限额消息的字段取自同一套 SDK 公开的类型文件 `sdk.d.ts`

use serde_json::Value;

use super::{
    Behaviour, Read,
    behaviour::{Compaction, Tally, ToolKind},
    unknown,
};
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
    // 编辑自己的设置里可能配了备用模型，这里盖掉。文档：高一级的设置整个顶替低一级的。【待验】
    "--settings",
    r#"{"fallbackModel":[]}"#,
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
    // 账号用不了这个模型、或者内容被拦下时，也不许它自己换一个模型。
    ("CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK", "1"),
    ("CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK", "1"),
    ("DISABLE_AUTO_COMPACT", "1"),
    ("CLAUDE_CODE_SKIP_PROMPT_HISTORY", "1"),
    ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
];

pub(super) struct Reader {
    asked: String,
    model: Option<String>,
    text: String,
    thinking_chars: Option<u64>,
    /// 重试过，但没说几次。
    retried: bool,
    /// 它自己数的第几次重试。
    retries: u32,
    compacted: bool,
    tools_left_on: Option<u32>,
    tools: Tally,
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
            retries: 0,
            compacted: false,
            tools_left_on: None,
            tools: Tally::default(),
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
            return self.tool(&line["parent_tool_use_id"], &Value::Null);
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
        let mut used = Ok(());
        for block in blocks {
            match block["type"].as_str() {
                Some("text") => self.text.push_str(block["text"].as_str().unwrap_or("")),
                Some("thinking") => {
                    let thinking = block["thinking"].as_str().unwrap_or("");
                    *self.thinking_chars.get_or_insert(0) += chars(thinking);
                }
                Some(kind) if kind.ends_with("tool_use") => {
                    used = self.tool(&block["id"], &block["name"]);
                }
                _ => {}
            }
        }
        used
    }

    fn tool(&mut self, id: &Value, name: &Value) -> Result<(), UnknownReason> {
        let kind = tool_kind(name.as_str().unwrap_or_default());
        self.tools.add(id.as_str(), kind);
        Err(UnknownReason::ToolUsed)
    }

    fn system(&mut self, line: &Value) -> Result<(), UnknownReason> {
        match line["subtype"].as_str() {
            Some("init") => {
                let Some(tools) = line["tools"].as_array() else {
                    return Ok(());
                };
                self.tools_left_on = Some(u32::try_from(tools.len()).unwrap_or(u32::MAX));
            }
            Some("compact_boundary") => self.compacted = true,
            Some("status") if line["status"] == "compacting" => self.compacted = true,
            Some("api_retry") => {
                let attempt = line["attempt"].as_u64().unwrap_or(0);
                let attempt = u32::try_from(attempt).unwrap_or(u32::MAX);
                self.retries = attempt.max(self.retries.saturating_add(1));
                // 说好不重试的，前一次也说不清受理没有。不让它接着试。
                return Err(UnknownReason::ClientRetried);
            }
            Some("model_refusal_fallback") => return Err(UnknownReason::WrongModel),
            // 它想用工具，被拦下了。
            Some("permission_denied") => {
                return self.tool(&line["tool_use_id"], &line["tool_name"]);
            }
            _ => {}
        }
        if self.compacted {
            // 反正作废，不等它写完。
            return Err(UnknownReason::Compacted);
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

fn tool_kind(name: &str) -> ToolKind {
    match name {
        "Read" | "Glob" | "Grep" | "LSP" => ToolKind::ReadFile,
        "Write" | "Edit" | "NotebookEdit" => ToolKind::ChangeFile,
        "Bash" | "PowerShell" | "Monitor" | "REPL" | "code_execution" => ToolKind::Command,
        "WebFetch" | "WebSearch" | "web_fetch" | "web_search" => ToolKind::Web,
        _ if name.starts_with("mcp__") => ToolKind::External,
        _ => ToolKind::Other,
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
            "system" => self.system(line)?,
            // 边写边报的片段里，工具一开头就看得到，不用等它用完。
            "stream_event" => {
                let block = &line["event"]["content_block"];
                if block["type"]
                    .as_str()
                    .is_some_and(|kind| kind.ends_with("tool_use"))
                {
                    return self.tool(&block["id"], &block["name"]);
                }
            }
            "tool_progress" => return self.tool(&line["tool_use_id"], &line["tool_name"]),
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
                // 被拦下的工具在这里列得最全。
                let mut used = Ok(());
                for denied in line["permission_denials"].as_array().into_iter().flatten() {
                    used = self.tool(&denied["tool_use_id"], &denied["tool_name"]);
                }
                return used;
            }
            // 提示等，都不影响结论。
            _ => {}
        }
        Ok(())
    }

    fn outcome(&mut self) -> Outcome {
        let Some(result) = &self.result else {
            return Outcome::unknown(UnknownReason::NoEnding);
        };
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
            // 最后那次也许还没来得及发，按发了算。
            internal_requests: (self.retries > 0 && !self.retried)
                .then(|| self.retries.saturating_add(1)),
            ..reported
        }
    }

    fn behaviour(&self) -> Behaviour {
        Behaviour {
            tools_left_on: self.tools_left_on,
            tools_used: self.tools.used(),
            compaction: if self.compacted {
                Compaction::Happened
            } else {
                Compaction::NotReported
            },
        }
    }
}
