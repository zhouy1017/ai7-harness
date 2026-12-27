//! OpenAI Responses 格式的流式应答。
//!
//! 依据（均为 2026-12-27 查）：
//! - 事件和字段：<https://developers.openai.com/api/reference/resources/responses/streaming-events>
//! - 请求字段（`store` 默认是存）：<https://developers.openai.com/api/reference/resources/responses/methods/create>
//! - 写到上限：<https://developers.openai.com/api/docs/guides/reasoning>
//!   `status` 为 `incomplete` 且 `incomplete_details.reason` 为 `max_output_tokens`。
//!
//! 只有 `response.completed` 和 `response.incomplete` 算终态。页面列出的别的原因
//! （`content_filter`、`max_messages` 等）都不是写到上限。

use serde_json::Value;

use super::Read;
use crate::send::{Outcome, Tokens, UnknownReason, chars, same_model};

pub(super) struct Reader {
    asked: String,
    model: Option<String>,
    text: String,
    /// 终态事件里的结局。`Ok(true)` 是正常写完，`Ok(false)` 是写到上限。
    ended: Option<Result<bool, UnknownReason>>,
    /// 模型拒答，或者动用了我们没给的工具。
    declined: bool,
    tokens: Tokens,
}

impl Reader {
    pub(super) fn new(asked: String) -> Self {
        Self {
            asked,
            model: None,
            text: String::new(),
            ended: None,
            declined: false,
            tokens: Tokens::default(),
        }
    }

    fn model(&mut self, response: &Value) -> Result<(), UnknownReason> {
        if let Some(model) = response["model"].as_str().filter(|model| !model.is_empty()) {
            if !same_model(&self.asked, model) {
                return Err(UnknownReason::WrongModel);
            }
            self.model = Some(model.to_owned());
        }
        Ok(())
    }

    fn end(&mut self, status: &str, response: &Value) -> Result<(), UnknownReason> {
        if response["status"] != status {
            return Err(UnknownReason::Malformed);
        }
        self.model(response)?;
        self.usage(&response["usage"]);
        let mut whole = String::new();
        for item in response["output"].as_array().into_iter().flatten() {
            for part in item["content"].as_array().into_iter().flatten() {
                match part["type"].as_str() {
                    Some("output_text") => whole.push_str(part["text"].as_str().unwrap_or("")),
                    Some("refusal") => self.declined = true,
                    _ => {}
                }
            }
        }
        self.ended = Some(if status == "completed" {
            // 终态带了全文就核对，对不上说明路上丢了一截。
            if !whole.is_empty() && whole != self.text {
                return Err(UnknownReason::Malformed);
            }
            Ok(true)
        } else if response["incomplete_details"]["reason"] == "max_output_tokens" {
            Ok(false)
        } else {
            Err(UnknownReason::StoppedOtherwise)
        });
        Ok(())
    }

    fn usage(&mut self, usage: &Value) {
        let total = usage["input_tokens"].as_u64();
        let cached = usage["input_tokens_details"]["cached_tokens"].as_u64();
        self.tokens.input_total = total;
        self.tokens.cache_read = cached;
        self.tokens.fresh = total
            .zip(cached)
            .and_then(|(total, cached)| total.checked_sub(cached));
        self.tokens.output = usage["output_tokens"].as_u64();
    }
}

impl Read for Reader {
    fn event(&mut self, data: &str) -> Result<bool, UnknownReason> {
        // 有的网关照对话补全的习惯多发一条，它不算终态。
        if data == "[DONE]" {
            return Ok(false);
        }
        let event: Value = serde_json::from_str(data).map_err(|_| UnknownReason::Malformed)?;
        match event["type"].as_str().ok_or(UnknownReason::Malformed)? {
            "response.created" | "response.in_progress" => self.model(&event["response"])?,
            "response.output_item.added" => {
                self.declined |= event["item"]["type"]
                    .as_str()
                    .is_some_and(|kind| kind.ends_with("_call"));
            }
            "response.output_text.delta" => {
                let text = event["delta"].as_str().ok_or(UnknownReason::Malformed)?;
                self.text.push_str(text);
            }
            "response.reasoning_text.delta" | "response.reasoning_summary_text.delta" => {
                let thinking = event["delta"].as_str().unwrap_or("");
                *self.tokens.thinking_chars.get_or_insert(0) += chars(thinking);
            }
            "response.refusal.delta" => self.declined = true,
            "response.completed" => {
                self.end("completed", &event["response"])?;
                return Ok(true);
            }
            "response.incomplete" => {
                self.end("incomplete", &event["response"])?;
                return Ok(true);
            }
            "response.failed" | "error" => return Err(UnknownReason::FailedMidway),
            _ => {}
        }
        Ok(false)
    }

    fn outcome(&mut self) -> Outcome {
        if self.model.is_none() {
            return Outcome::unknown(UnknownReason::WrongModel);
        }
        let text = self.text.clone();
        match self.ended {
            None => Outcome::unknown(UnknownReason::NoEnding),
            Some(_) if self.declined => Outcome::unknown(UnknownReason::StoppedOtherwise),
            Some(Ok(true)) => Outcome::completed(text, self.model.take()),
            Some(Ok(false)) => Outcome::truncated(text, self.model.take()),
            Some(Err(reason)) => Outcome::unknown(reason),
        }
    }

    fn has_content(&self) -> bool {
        !self.text.is_empty() || self.tokens.thinking_chars > Some(0)
    }

    fn tokens(mut self) -> Tokens {
        self.tokens.received_chars = Some(chars(&self.text));
        self.tokens
    }
}
