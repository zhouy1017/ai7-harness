//! 对话补全格式的流式应答。
//!
//! 依据 <https://api-docs.deepseek.com/api/create-chat-completion>（2026-12-25 查）：
//! 每条是一个 `chat.completion.chunk`，写完给 `finish_reason`，最后一条是 `[DONE]`。
//! 用量可能跟在最后一条正文上，也可能单独一条、`choices` 为空，两种都收。
//!
//! `delta.content` 多数是字符串。Mistral 会思考的模型先给数组，转到正文的那一条数组里
//! 带着第一段正文，之后才是字符串。依据（均为 2026-12-27 查）：
//! - <https://docs.mistral.ai/inference/conversations/reasoning>
//! - <https://docs.mistral.ai/api/endpoint/chat>
//!
//! 数组里只认 `text` 和 `thinking`。别的形状读不懂，跳过去可能丢正文，按结果不明。

use serde_json::Value;

use super::Read;
use crate::send::{Outcome, Tokens, UnknownReason, chars, same_model};

pub(super) struct Reader {
    asked: String,
    model: Option<String>,
    text: String,
    finish: Option<String>,
    /// 模型用专门的字段表示拒答。
    declined: bool,
    usage: Value,
    thinking_chars: Option<u64>,
}

impl Reader {
    pub(super) fn new(asked: String) -> Self {
        Self {
            asked,
            model: None,
            text: String::new(),
            finish: None,
            declined: false,
            usage: Value::Null,
            thinking_chars: None,
        }
    }

    fn choice(&mut self, choice: &Value) -> Result<(), UnknownReason> {
        if choice["index"].as_u64().is_some_and(|index| index != 0) {
            return Err(UnknownReason::Malformed);
        }
        let delta = &choice["delta"];
        if !choice.is_object()
            || choice
                .get("delta")
                .is_some_and(|v| !v.is_null() && !v.is_object())
        {
            return Err(UnknownReason::Malformed);
        }
        match &delta["content"] {
            Value::Null => {}
            Value::String(text) => self.write(text)?,
            Value::Array(pieces) => {
                for piece in pieces {
                    self.piece(piece)?;
                }
            }
            _ => return Err(UnknownReason::Malformed),
        }
        if let Some(thinking) = delta["reasoning_content"].as_str() {
            *self.thinking_chars.get_or_insert(0) += chars(thinking);
        }
        self.declined |= delta["refusal"]
            .as_str()
            .is_some_and(|text| !text.is_empty());
        if let Some(finish) = choice["finish_reason"].as_str() {
            if self.finish.as_deref().is_some_and(|last| last != finish) {
                return Err(UnknownReason::Malformed);
            }
            self.finish = Some(finish.to_owned());
        }
        Ok(())
    }

    fn write(&mut self, text: &str) -> Result<(), UnknownReason> {
        // 说了写完又接着写，前后矛盾。
        if !text.is_empty() && self.finish.is_some() {
            return Err(UnknownReason::Malformed);
        }
        self.text.push_str(text);
        Ok(())
    }

    /// `content` 是数组时的一项。
    fn piece(&mut self, piece: &Value) -> Result<(), UnknownReason> {
        match piece["type"].as_str() {
            Some("text") => self.write(piece["text"].as_str().ok_or(UnknownReason::Malformed)?),
            Some("thinking") => {
                // 里面还可能夹着引用，只数文字。
                let thought = piece["thinking"]
                    .as_array()
                    .ok_or(UnknownReason::Malformed)?;
                for text in thought.iter().filter_map(|item| item["text"].as_str()) {
                    *self.thinking_chars.get_or_insert(0) += chars(text);
                }
                Ok(())
            }
            _ => Err(UnknownReason::Malformed),
        }
    }
}

impl Read for Reader {
    fn event(&mut self, data: &str) -> Result<bool, UnknownReason> {
        if data == "[DONE]" {
            return Ok(true);
        }
        let chunk: Value = serde_json::from_str(data).map_err(|_| UnknownReason::Malformed)?;
        if !chunk["error"].is_null() {
            return Err(UnknownReason::FailedMidway);
        }
        if let Some(model) = chunk["model"].as_str().filter(|model| !model.is_empty()) {
            if !same_model(&self.asked, model) {
                return Err(UnknownReason::WrongModel);
            }
            self.model = Some(model.to_owned());
        }
        if chunk["usage"].is_object() {
            self.usage = chunk["usage"].clone();
        }
        let choices = chunk["choices"]
            .as_array()
            .ok_or(UnknownReason::Malformed)?;
        for choice in choices {
            self.choice(choice)?;
        }
        Ok(false)
    }

    fn outcome(&mut self) -> Outcome {
        if self.model.is_none() {
            return Outcome::unknown(UnknownReason::WrongModel);
        }
        let Some(finish) = &self.finish else {
            return Outcome::unknown(UnknownReason::NoEnding);
        };
        match finish.as_str() {
            _ if self.declined => Outcome::unknown(UnknownReason::StoppedOtherwise),
            "stop" => Outcome::completed(self.text.clone(), self.model.take()),
            "length" => Outcome::truncated(self.text.clone(), self.model.take()),
            _ => Outcome::unknown(UnknownReason::StoppedOtherwise),
        }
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
            ..Tokens::default()
        }
    }
}
