//! Gemini `streamGenerateContent`（`alt=sse`）的流式应答。
//!
//! 依据（均为 2026-12-27 查）：
//! - <https://aistudio.google.com/api-reference/generate-content/stream-generate-content>
//! - <https://aistudio.google.com/api-reference/generate-content>（`finishReason` 的取值）
//!
//! 没有单独的结尾标记：给过 `finishReason`、流又正常结束，才算终态。服务商和网关都可能
//! 在它后面接着发，所以一直读到底。之后又来正文按前后矛盾算，又来报错按中途失败算。
//! 写到上限只认 `MAX_TOKENS`。
//! `CONTINUATION` 是服务商单次请求的上限，要拿续写号接着要，这里不做，按结果不明。

use serde_json::Value;

use super::{Read, body_text};
use crate::send::{Outcome, Tokens, UnknownReason, chars, same_model};

pub(super) struct Reader {
    asked: String,
    model: Option<String>,
    text: String,
    finish: Option<String>,
    /// 提问被拦下，或者动用了我们没给的工具。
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

    fn candidate(&mut self, candidate: &Value) -> Result<(), UnknownReason> {
        if candidate["index"].as_u64().is_some_and(|index| index != 0) {
            return Err(UnknownReason::Malformed);
        }
        if !candidate.is_object()
            || candidate
                .get("content")
                .is_some_and(|v| !v.is_null() && !v.is_object())
        {
            return Err(UnknownReason::Malformed);
        }
        let parts = match &candidate["content"]["parts"] {
            Value::Null => &[][..],
            Value::Array(parts) => parts,
            _ => return Err(UnknownReason::Malformed),
        };
        for part in parts {
            if !part.is_object() {
                return Err(UnknownReason::Malformed);
            }
            self.declined |= !part["functionCall"].is_null();
            let text = body_text(&part["text"])?;
            if part["thought"] == true {
                *self.thinking_chars.get_or_insert(0) += chars(text);
            } else if !text.is_empty() {
                // 说了写完又接着写，前后矛盾。
                if self.finish.is_some() {
                    return Err(UnknownReason::Malformed);
                }
                self.text.push_str(text);
            }
        }
        if let Some(finish) = candidate["finishReason"]
            .as_str()
            .filter(|finish| !finish.is_empty() && *finish != "FINISH_REASON_UNSPECIFIED")
        {
            if self.finish.as_deref().is_some_and(|last| last != finish) {
                return Err(UnknownReason::Malformed);
            }
            self.finish = Some(finish.to_owned());
        }
        Ok(())
    }
}

impl Read for Reader {
    fn event(&mut self, data: &str) -> Result<bool, UnknownReason> {
        // 有的网关照对话补全的习惯多发一条，它不算终态。
        if data == "[DONE]" {
            return Ok(false);
        }
        let chunk: Value = serde_json::from_str(data).map_err(|_| UnknownReason::Malformed)?;
        if !chunk.is_object() || chunk.get("candidates").is_some_and(|v| !v.is_array()) {
            return Err(UnknownReason::Malformed);
        }
        if !chunk["error"].is_null() {
            return Err(UnknownReason::FailedMidway);
        }
        if let Some(model) = chunk["modelVersion"]
            .as_str()
            .filter(|model| !model.is_empty())
        {
            if !same_model(&self.asked, model) {
                return Err(UnknownReason::WrongModel);
            }
            self.model = Some(model.to_owned());
        }
        if chunk["usageMetadata"].is_object() {
            self.usage = chunk["usageMetadata"].clone();
        }
        for candidate in chunk["candidates"].as_array().into_iter().flatten() {
            self.candidate(candidate)?;
        }
        if !chunk["promptFeedback"]["blockReason"].is_null() {
            self.declined = true;
            return Ok(true);
        }
        Ok(false)
    }

    fn ends_at_close(&self) -> bool {
        self.finish.is_some()
    }

    fn outcome(&mut self) -> Outcome {
        if self.model.is_none() {
            return Outcome::unknown(UnknownReason::WrongModel);
        }
        match self.finish.as_deref() {
            _ if self.declined => Outcome::unknown(UnknownReason::StoppedOtherwise),
            None => Outcome::unknown(UnknownReason::NoEnding),
            Some("STOP") => Outcome::completed(self.text.clone(), self.model.take()),
            Some("MAX_TOKENS") => Outcome::truncated(self.text.clone(), self.model.take()),
            Some(_) => Outcome::unknown(UnknownReason::StoppedOtherwise),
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
