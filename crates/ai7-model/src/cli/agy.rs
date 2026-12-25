//! `agy` 的参数和流式输出。
//!
//! 依据：<https://antigravity.google/docs/cli/headless>（2026-12-25 查）。
//!
//! - 文档说带 `-p` 时稿件要写在命令行里，走标准输入就不能带，所以这里没有 `-p`。
//! - 它报错时只有一段话，没有错误码，所以失败一律归结果不明。
//! - 它不说是不是写到上限停的，也没有关工具、关会话记录的开关。

use serde_json::Value;

use super::Read;
use crate::send::{Outcome, Tokens, UnknownReason, chars, same_model};

pub(super) const BEFORE_MODEL: &[&str] = &[
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--sandbox",
    "--model",
];
pub(super) const AFTER_MODEL: &[&str] = &[];

pub(super) struct Reader {
    asked: String,
    model: Option<String>,
    result: Option<Value>,
}

impl Reader {
    pub(super) fn new(asked: String) -> Self {
        Self {
            asked,
            model: None,
            result: None,
        }
    }
}

impl Read for Reader {
    fn line(&mut self, line: &Value) -> Result<(), UnknownReason> {
        match line["event"].as_str().ok_or(UnknownReason::Malformed)? {
            "init" => {
                let model = line["init"]["model"].as_str().unwrap_or_default();
                if !same_model(&self.asked, model) {
                    return Err(UnknownReason::WrongModel);
                }
                self.model = Some(model.to_owned());
            }
            "step_update" => {
                let step = &line["step_update"];
                let used = ["tool_name", "tool_info", "subagent_info"]
                    .iter()
                    .any(|field| !step[field].is_null());
                if used || step["step_type"] == "tool" {
                    return Err(UnknownReason::ToolUsed);
                }
            }
            "result" => {
                // 只问了一次，就只该有一个结果。
                if self.result.replace(line["result"].clone()).is_some() {
                    return Err(UnknownReason::Malformed);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn outcome(&mut self) -> Outcome {
        let Some(result) = &self.result else {
            return Outcome::unknown(UnknownReason::NoEnding);
        };
        if result["status"] != "SUCCESS" || !result["error"].is_null() {
            return Outcome::unknown(UnknownReason::OtherRefusal { status: None });
        }
        if self.model.is_none() {
            return Outcome::unknown(UnknownReason::WrongModel);
        }
        match result["response"].as_str() {
            Some(response) if result["num_turns"] == 1 => {
                Outcome::completed(response.to_owned(), self.model.clone())
            }
            _ => Outcome::unknown(UnknownReason::Malformed),
        }
    }

    fn tokens(&self) -> Tokens {
        let Some(result) = &self.result else {
            return Tokens::default();
        };
        // 失败时报的全是 0，那不是服务商说的。
        let usage = if result["status"] == "SUCCESS" {
            &result["usage"]
        } else {
            &Value::Null
        };
        let total = usage["input_tokens"].as_u64();
        let cached = usage["cache_read_tokens"].as_u64();
        Tokens {
            received_chars: result["response"].as_str().map(chars),
            input_total: total,
            cache_read: cached,
            fresh: total
                .zip(cached)
                .and_then(|(total, cached)| total.checked_sub(cached)),
            output: usage["output_tokens"].as_u64(),
            ..Tokens::default()
        }
    }
}
