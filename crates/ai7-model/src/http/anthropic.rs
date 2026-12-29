//! Anthropic 消息格式的流式应答。
//!
//! 依据（均为 2026-12-25 查）：
//! - 事件顺序：<https://platform.claude.com/docs/en/build-with-claude/streaming>
//! - 停止原因：<https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons>

use serde_json::Value;

use super::{Read, body_text};
use crate::send::{Outcome, Tokens, UnknownReason, chars, same_model};

pub(super) struct Reader {
    asked: String,
    model: Option<String>,
    text: String,
    /// 正在写的那一块的序号。
    open: Option<u64>,
    stop: Option<String>,
    usage: Value,
    thinking_chars: Option<u64>,
}

impl Reader {
    pub(super) fn new(asked: String) -> Self {
        Self {
            asked,
            model: None,
            text: String::new(),
            open: None,
            stop: None,
            usage: Value::Null,
            thinking_chars: None,
        }
    }

    fn start(&mut self, message: &Value) -> Result<(), UnknownReason> {
        if !message.is_object() || self.model.is_some() {
            return Err(UnknownReason::Malformed);
        }
        let model = message["model"].as_str().unwrap_or_default();
        if !same_model(&self.asked, model) {
            return Err(UnknownReason::WrongModel);
        }
        self.model = Some(model.to_owned());
        self.usage = message["usage"].clone();
        Ok(())
    }

    fn open_block(&mut self, event: &Value) -> Result<(), UnknownReason> {
        let block = &event["content_block"];
        if !block.is_object() {
            return Err(UnknownReason::Malformed);
        }
        // 服务商中途换了模型。
        if block["type"] == "fallback" {
            return Err(UnknownReason::WrongModel);
        }
        let index = event["index"].as_u64().ok_or(UnknownReason::Malformed)?;
        if self.model.is_none() || self.open.replace(index).is_some() {
            return Err(UnknownReason::Malformed);
        }
        if block["type"] == "text" {
            self.text.push_str(body_text(&block["text"])?);
        }
        Ok(())
    }

    fn in_open_block(&self, event: &Value) -> Result<(), UnknownReason> {
        if self.open.is_some() && self.open == event["index"].as_u64() {
            Ok(())
        } else {
            Err(UnknownReason::Malformed)
        }
    }

    fn delta(&mut self, delta: &Value) -> Result<(), UnknownReason> {
        if !delta.is_object() {
            return Err(UnknownReason::Malformed);
        }
        match delta["type"].as_str() {
            Some("text_delta") => {
                let text = delta["text"].as_str().ok_or(UnknownReason::Malformed)?;
                self.text.push_str(text);
            }
            Some("thinking_delta") => {
                let thinking = delta["thinking"].as_str().unwrap_or("");
                *self.thinking_chars.get_or_insert(0) += chars(thinking);
            }
            _ => {}
        }
        Ok(())
    }

    /// 收尾消息里的用量是累计值，盖掉开头的。
    fn add_usage(&mut self, usage: &Value) {
        let Some(newer) = usage.as_object() else {
            return;
        };
        if let Some(older) = self.usage.as_object_mut() {
            older.extend(newer.clone());
        } else {
            self.usage = usage.clone();
        }
    }
}

impl Read for Reader {
    fn event(&mut self, data: &str) -> Result<bool, UnknownReason> {
        let event: Value = serde_json::from_str(data).map_err(|_| UnknownReason::Malformed)?;
        match event["type"].as_str().ok_or(UnknownReason::Malformed)? {
            "message_start" => self.start(&event["message"])?,
            "content_block_start" => self.open_block(&event)?,
            "content_block_delta" => {
                self.in_open_block(&event)?;
                self.delta(&event["delta"])?;
            }
            "content_block_stop" => {
                self.in_open_block(&event)?;
                self.open = None;
            }
            "message_delta" => {
                if let Some(stop) = event["delta"]["stop_reason"].as_str() {
                    self.stop = Some(stop.to_owned());
                }
                self.add_usage(&event["usage"]);
            }
            "message_stop" => return Ok(true),
            "error" => return Err(UnknownReason::FailedMidway),
            // 文档说会加新的事件，不认得的略过。
            _ => {}
        }
        Ok(false)
    }

    fn outcome(&mut self) -> Outcome {
        if self.model.is_none() || self.open.is_some() {
            return Outcome::unknown(UnknownReason::Malformed);
        }
        let Some(stop) = &self.stop else {
            return Outcome::unknown(UnknownReason::NoEnding);
        };
        by_stop_reason(stop, self.text.clone(), self.model.take())
    }

    fn has_content(&self) -> bool {
        !self.text.is_empty() || self.thinking_chars > Some(0)
    }

    fn usage(&self) -> &Value {
        &self.usage
    }

    fn tokens(&self) -> Tokens {
        Tokens {
            received_chars: Some(chars(&self.text)),
            thinking_chars: self.thinking_chars,
            searches: self.usage["server_tool_use"]["web_search_requests"].as_u64(),
            ..Tokens::default()
        }
    }
}

/// 官方客户端报的停止原因也是这一套。
pub(crate) fn by_stop_reason(stop: &str, text: String, model: Option<String>) -> Outcome {
    match stop {
        "end_turn" | "stop_sequence" => Outcome::completed(text, model),
        // 后一个是写着写着把上下文写满了，文档说同样按截断处理。
        "max_tokens" | "model_context_window_exceeded" => Outcome::truncated(text, model),
        _ => Outcome::unknown(UnknownReason::StoppedOtherwise),
    }
}

/// 官方客户端报的用量。`input_tokens` 不含缓存，三项加起来才是总数。
pub(crate) fn tokens(usage: &Value) -> Tokens {
    let fresh = usage["input_tokens"]
        .as_u64()
        .zip(usage["cache_creation_input_tokens"].as_u64())
        .map(|(input, written)| input + written);
    let cache_read = usage["cache_read_input_tokens"].as_u64();
    Tokens {
        input_total: fresh.zip(cache_read).map(|(fresh, read)| fresh + read),
        fresh,
        cache_read,
        output: usage["output_tokens"].as_u64(),
        searches: usage["server_tool_use"]["web_search_requests"].as_u64(),
        ..Tokens::default()
    }
}
