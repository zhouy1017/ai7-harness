//! `codex exec --json` 的参数和流式输出。
//!
//! 依据（均为 2026-12-25 查）：
//! - 用法：<https://learn.chatgpt.com/docs/non-interactive-mode>
//! - 配置项：<https://learn.chatgpt.com/docs/config-file/config-reference>
//! - 消息格式：公开源码 `openai/codex` 的 `codex-rs/exec/src/exec_events.rs`
//!
//! 它的失败一律归结果不明：断线后第一次重连是不吭声的（公开源码
//! `codex-rs/core/src/responses_retry.rs`），等它报错时，前一次可能已经受理。

use serde_json::Value;

use super::{Read, unknown};
use crate::send::{Outcome, Tokens, UnknownReason, chars};

pub(super) const BEFORE_MODEL: &[&str] = &[
    "exec",
    "--json",
    "--ephemeral",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    // 不读编辑自己的配置，登录状态不受影响。
    "--ignore-user-config",
    "--ignore-rules",
    // 没有关掉全部工具的总开关，只能逐项关。
    "-c",
    "web_search=disabled",
    "-c",
    "features.shell_tool=false",
    "-c",
    "features.view_image=false",
    "-c",
    "features.multi_agent=false",
    "-c",
    "features.apps=false",
    "-c",
    "features.hooks=false",
    "-c",
    "features.memories=false",
    "-c",
    "features.goals=false",
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    "history.persistence=none",
    "--model",
];
/// 末尾的 `-` 是让它从标准输入读。
pub(super) const AFTER_MODEL: &[&str] = &["-"];

#[derive(Default)]
pub(super) struct Reader {
    /// 模型写的话，和它属于哪个阶段。
    messages: Vec<(String, Option<String>)>,
    thinking_chars: Option<u64>,
    usage: Value,
    ending: Option<Ending>,
}

enum Ending {
    Completed,
    Failed(UnknownReason),
}

impl Reader {
    fn item(&mut self, item: &Value) -> Result<(), UnknownReason> {
        let text = item["text"].as_str();
        match item["type"].as_str().ok_or(UnknownReason::Malformed)? {
            "agent_message" => {
                let text = text.ok_or(UnknownReason::Malformed)?.to_owned();
                let phase = item["phase"].as_str().map(str::to_owned);
                self.messages.push((text, phase));
            }
            "reasoning" => {
                *self.thinking_chars.get_or_insert(0) += chars(text.unwrap_or(""));
            }
            // 警告和计划，不碰本机的东西。
            "error" | "todo_list" => {}
            // 其余都是动用工具。不认得的也这么算。
            _ => return Err(UnknownReason::ToolUsed),
        }
        Ok(())
    }

    /// 最后的正文。说了好几段又没标明哪段是正文，就不猜。
    fn answer(&self) -> Option<&str> {
        if let [(only, _)] = self.messages.as_slice() {
            return Some(only);
        }
        let mut finals = self
            .messages
            .iter()
            .filter(|(_, phase)| phase.as_deref() == Some("final_answer"));
        let (answer, _) = finals.next()?;
        finals.next().is_none().then_some(answer)
    }
}

/// 从报错的原话里只认两种，好告诉编辑为什么停。原话不往外带。
fn why_failed(message: &str) -> UnknownReason {
    let message = message.replace('’', "'");
    let says = |start: &str| message.starts_with(start);
    if says("You've hit your usage limit")
        || says("You hit your spend cap")
        || says("Quota exceeded.")
    {
        UnknownReason::ClientSaysLimit
    } else if says("Codex ran out of room in the model's context window") {
        UnknownReason::ClientSaysTooLong
    } else {
        UnknownReason::OtherRefusal { status: None }
    }
}

impl Read for Reader {
    fn line(&mut self, line: &Value) -> Result<(), UnknownReason> {
        let kind = line["type"].as_str().ok_or(UnknownReason::Malformed)?;
        let ending = match kind {
            "item.completed" => {
                if self.ending.is_some() {
                    return Err(UnknownReason::Malformed);
                }
                return self.item(&line["item"]);
            }
            "turn.completed" => {
                self.usage = line["usage"].clone();
                Ending::Completed
            }
            "turn.failed" => {
                let message = line["error"]["message"].as_str().unwrap_or("");
                Ending::Failed(why_failed(message))
            }
            // `error` 多半是正在重连，不是结尾。
            _ => return Ok(()),
        };
        if self.ending.replace(ending).is_some() {
            return Err(UnknownReason::Malformed);
        }
        Ok(())
    }

    fn outcome(&mut self) -> Outcome {
        match &self.ending {
            None => Outcome::unknown(UnknownReason::NoEnding),
            Some(Ending::Failed(reason)) => Outcome::Refused(unknown(*reason)),
            // 它不报实际用的是哪个模型，如实留空。
            Some(Ending::Completed) => match self.answer() {
                Some(answer) => Outcome::completed(answer.to_owned(), None),
                None => Outcome::unknown(UnknownReason::Malformed),
            },
        }
    }

    fn tokens(&self) -> Tokens {
        let total = self.usage["input_tokens"].as_u64();
        let cached = self.usage["cached_input_tokens"].as_u64();
        Tokens {
            received_chars: self.answer().map(chars),
            thinking_chars: self.thinking_chars,
            input_total: total,
            cache_read: cached,
            fresh: total
                .zip(cached)
                .and_then(|(total, cached)| total.checked_sub(cached)),
            output: self.usage["output_tokens"].as_u64(),
            ..Tokens::default()
        }
    }
}
