//! `codex exec --json` 的参数和流式输出。
//!
//! 依据（2026-12-25 查，2026-12-28 又核了一遍）：
//! - 用法：<https://learn.chatgpt.com/docs/non-interactive-mode>
//! - 配置项：<https://learn.chatgpt.com/docs/config-file/config-reference>
//! - 消息格式：公开源码 `openai/codex` 的 `codex-rs/exec/src/exec_events.rs` 和
//!   `event_processor_with_jsonl_output.rs`
//! - 登录状态：公开源码 `codex-rs/cli/src/login.rs` 的 `run_login_status`
//!
//! 压缩过前文它不说：输出时把那一条丢掉了（同上，`ContextCompaction` 对应 `None`）。
//!
//! 它的失败一律归结果不明：断线后第一次重连是不吭声的（公开源码
//! `codex-rs/core/src/responses_retry.rs`），等它报错时，前一次可能已经受理。

use serde_json::Value;

use super::{
    Behaviour, Read,
    behaviour::{Compaction, Tally, ToolKind},
    unknown,
};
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

/// 断线重连最多这么多次，等于它自己的默认数。自带的服务商改不了这个数，只能在这里看着。
const MOST_RETRIES: u32 = 5;

#[derive(Default)]
pub(super) struct Reader {
    /// 模型写的话，和它属于哪个阶段。
    messages: Vec<(String, Option<String>)>,
    thinking_chars: Option<u64>,
    usage: Value,
    ending: Option<Ending>,
    tools: Tally,
    /// 它自己说重连到第几次。
    retries: u32,
}

enum Ending {
    Completed,
    Failed(UnknownReason),
}

impl Reader {
    /// 不是动用工具的，返回它的种类。
    fn not_a_tool<'a>(&mut self, item: &'a Value) -> Result<&'a str, UnknownReason> {
        let kind = item["type"].as_str().ok_or(UnknownReason::Malformed)?;
        match kind {
            // `error` 是警告，`todo_list` 是计划，不碰本机的东西。
            "agent_message" | "reasoning" | "error" | "todo_list" => Ok(kind),
            // 其余都是动用工具。不认得的也这么算。
            _ => {
                self.tools.add(item["id"].as_str(), tool_kind(kind, item));
                Err(UnknownReason::ToolUsed)
            }
        }
    }

    fn item(&mut self, item: &Value) -> Result<(), UnknownReason> {
        let text = item["text"].as_str();
        match self.not_a_tool(item)? {
            "agent_message" => {
                let text = text.ok_or(UnknownReason::Malformed)?.to_owned();
                let phase = item["phase"].as_str().map(str::to_owned);
                self.messages.push((text, phase));
            }
            "reasoning" => {
                *self.thinking_chars.get_or_insert(0) += chars(text.unwrap_or(""));
            }
            // 服务商给换了模型。
            "error"
                if item["message"]
                    .as_str()
                    .is_some_and(|message| message.starts_with("model rerouted: ")) =>
            {
                return Err(UnknownReason::WrongModel);
            }
            _ => {}
        }
        Ok(())
    }

    /// `Reconnecting... 2/5`。第一次重连它常常不说，但这里的数把那一次也算上了。
    fn reconnecting(&mut self, message: &str) -> Result<(), UnknownReason> {
        let Some(rest) = message.strip_prefix("Reconnecting... ") else {
            return Ok(());
        };
        let count = rest.split('/').next().and_then(|count| count.parse().ok());
        // 没带数的，是网络不通在等。
        self.retries = count.map_or(self.retries.saturating_add(1), |count: u32| {
            count.max(self.retries)
        });
        if self.retries > MOST_RETRIES {
            return Err(UnknownReason::ClientRetried);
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

fn tool_kind(kind: &str, item: &Value) -> ToolKind {
    match (kind, item["tool"].as_str().unwrap_or_default()) {
        ("command_execution", _) => ToolKind::Command,
        ("file_change", _) | ("tool_call", "apply_patch") => ToolKind::ChangeFile,
        ("tool_call", "view_image") => ToolKind::ReadFile,
        ("web_search", _) => ToolKind::Web,
        ("mcp_tool_call", _) => ToolKind::External,
        _ => ToolKind::Other,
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
            // 工具一开始用就看得到，不等它用完。
            "item.started" | "item.updated" => {
                return self.not_a_tool(&line["item"]).map(|_| ());
            }
            // 多半是正在重连，不是结尾。
            "error" => {
                return self.reconnecting(line["message"].as_str().unwrap_or_default());
            }
            "item.completed" => {
                let item = self.item(&line["item"]);
                if self.ending.is_some() {
                    return Err(UnknownReason::Malformed);
                }
                return item;
            }
            "turn.completed" => {
                self.usage = line["usage"].clone();
                Ending::Completed
            }
            "turn.failed" => {
                let message = line["error"]["message"].as_str().unwrap_or("");
                Ending::Failed(why_failed(message))
            }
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
            internal_requests: (self.retries > 0).then(|| self.retries.saturating_add(1)),
            ..Tokens::default()
        }
    }

    fn behaviour(&self) -> Behaviour {
        Behaviour {
            tools_left_on: None,
            tools_used: self.tools.used(),
            compaction: Compaction::CannotTell,
        }
    }
}
