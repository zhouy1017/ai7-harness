//! 请求快照：只有种类、名字和摘要，没有正文。

use std::fmt;

use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

/// sha256 的十六进制写法。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Digest(pub(crate) String);

impl Digest {
    pub fn of(text: &str) -> Self {
        Self(digest_bytes(text.as_bytes()))
    }

    pub(crate) fn is_well_formed(&self) -> bool {
        self.0.len() == 64
            && self
                .0
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    }

    /// 只露开头，够人对照。
    pub(crate) fn short(&self) -> &str {
        self.0.get(..12).unwrap_or(&self.0)
    }
}

impl fmt::Debug for Digest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.short())
    }
}

pub fn digest_bytes(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// 组一份快照要用的东西。带正文，只在内存里过一下。
#[derive(Clone, Copy)]
pub struct Parts<'a> {
    /// 调用种类。
    pub kind: &'a str,
    /// 所用技能的编号，不分先后。版本不放这里，版本变了体现在提示词上。
    pub skills: &'a [&'a str],
    /// 所读窗口的原文，按读的顺序。
    pub windows: &'a [&'a str],
    /// 提示词模板（不含稿件）。
    pub prompt: &'a str,
    /// 实际发出的固定说明和这一次的内容。
    pub fixed: &'a str,
    pub text: &'a str,
    pub model: &'a str,
    /// 输出格式版本。
    pub output_format: u32,
    /// 这次用到的上游结果。没有上游就不填。
    pub upstream: Option<&'a str>,
    /// 带工具往返。这种只许逐字回放。
    pub tools: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RequestSnapshot {
    pub kind: String,
    pub skills: Vec<String>,
    /// 窗口内容标记。
    pub content: Vec<Digest>,
    pub model: String,
    pub prompt: Digest,
    /// 整个请求的指纹：模型、发出的文字、输出格式、带不带工具。
    pub request: Digest,
    pub output_format: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream: Option<Digest>,
    #[serde(default)]
    pub tools: bool,
}

impl RequestSnapshot {
    pub fn new(parts: Parts<'_>) -> Self {
        let mut skills: Vec<String> = parts.skills.iter().map(|&skill| skill.to_owned()).collect();
        skills.sort();
        skills.dedup();
        // 每一段前面写长度，挪动分界不会撞出同一个指纹。
        let mut whole = Sha256::new();
        let format = parts.output_format.to_string();
        let tools = if parts.tools { "tools" } else { "" };
        for piece in [parts.model, parts.fixed, parts.text, &format, tools] {
            whole.update((piece.len() as u64).to_le_bytes());
            whole.update(piece);
        }
        Self {
            kind: parts.kind.to_owned(),
            skills,
            content: parts
                .windows
                .iter()
                .map(|window| Digest::of(window))
                .collect(),
            model: parts.model.to_owned(),
            prompt: Digest::of(parts.prompt),
            request: Digest(
                whole
                    .finalize()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect(),
            ),
            output_format: parts.output_format,
            upstream: parts.upstream.map(Digest::of),
            tools: parts.tools,
        }
    }
}
