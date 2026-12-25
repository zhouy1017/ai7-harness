//! 命令行实验台。只在开发时用，不进发布包。
//!
//! 分工：[`materials`] 读埋错清单和稿件；[`recipe`] 读工序配方（数据）；[`run`] 照配方跑；
//! [`engine`] 是最小编排，所有外发都走它；[`ledger`] 是落盘的发送登记；
//! [`score`]、[`stats`] 算分；[`report`] 出脱敏报告和核查报告；[`keys`] 管密钥；[`offline`] 是不发调用的实测；
//! [`probe`] 量通道装得下多少、验官方客户端；[`blind`] 出盲评材料；[`standard`] 开工前定审阅标准；[`forecast`] 数一遍要发多少。
//!
//! 书稿、模型原话和发送登记只放在工作目录（必须在 `.runtime/` 下），报告里只有编号、数字和摘要。

pub mod blind;
pub mod cli;
pub mod engine;
pub mod fake;
pub mod fields;
pub mod forecast;
pub mod keys;
pub mod ledger;
pub mod materials;
pub mod offline;
pub mod probe;
pub mod recipe;
pub mod repeats;
pub mod report;
pub mod run;
pub mod score;
pub mod shim;
pub mod standard;
pub mod stats;
pub mod update;
pub mod uses;

#[cfg(test)]
use ai7_tests as _;

use std::fmt;

/// 错误带错误码、原因、下一步。原因里不放稿件文字。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    pub code: &'static str,
    pub reason: String,
    pub next: &'static str,
}

impl Error {
    pub fn new(code: &'static str, reason: impl Into<String>, next: &'static str) -> Self {
        Self {
            code,
            reason: reason.into(),
            next,
        }
    }

    pub(crate) fn io(what: &str, error: &std::io::Error) -> Self {
        Self::new(
            "LAB_IO",
            format!("{what}失败（{:?}）", error.kind()),
            "看目录在不在、能不能写",
        )
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}：{}。下一步：{}。", self.code, self.reason, self.next)
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

pub(crate) fn digest(text: &str) -> String {
    ai7_replay::digest_bytes(text.as_bytes())
}

pub(crate) fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}
