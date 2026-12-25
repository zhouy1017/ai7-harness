//! 回放录好的模型应答。只用于测试和实验台，不进发布包。
//!
//! 用法：[`Library::load`] 读进录制，[`Player::ask`] 按内容找应答并注明级别，
//! [`Served::send`] 拿着放行条走完和真发一样的路。规则在 ADR 0022。

mod library;
mod player;
mod request;
mod snapshot;
mod wire;

#[cfg(test)]
use ai7_tests as _;
#[cfg(test)]
mod tests;

use std::fmt;

pub use library::{ADMITTED, Library, Recording, RecordingFile, Source};
pub use player::{FakeClock, Fault, Player, Report, Served};
pub use request::{Digest, Parts, RequestSnapshot, digest_bytes};
pub use snapshot::{check_snapshot, update_snapshot};
pub use wire::Reply;

/// 回放级别，从弱到强排。整链取最弱的一个。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Level {
    /// 没有可用录制，用的是手写的应答。
    Synthetic,
    /// 从旧录制离线转换出来的。
    Derived,
    /// 旧格式的应答经升级函数转成新格式。
    FormatUpgraded,
    /// 提示词、模型、请求正文或上游结果和录制时不一样。
    PromptChanged,
    /// 逐字相同。只有这一级能说明“这个提示词在这个模型上”的表现。
    Verbatim,
}

impl Level {
    pub fn label(self) -> &'static str {
        match self {
            Self::Synthetic => "没有可用录制（合成应答）",
            Self::Derived => "派生",
            Self::FormatUpgraded => "经过格式升级",
            Self::PromptChanged => "提示词有改动",
            Self::Verbatim => "逐字相同",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    BadFile,
    NotAdmitted,
    SecretFound,
    NoMatch,
    Ambiguous,
    CannotUpgrade,
    BadScript,
    SnapshotChanged,
}

impl Code {
    fn name_and_next_step(self) -> (&'static str, &'static str) {
        match self {
            Self::BadFile => ("REPLAY_BAD_FILE", "修好录制文件再读"),
            Self::NotAdmitted => ("REPLAY_NOT_ADMITTED", "只录公开样书和自拟内容"),
            Self::SecretFound => ("REPLAY_SECRET_FOUND", "删掉这条录制，换掉那把密钥"),
            Self::NoMatch => ("REPLAY_NO_MATCH", "补录，或由测试声明用合成应答"),
            Self::Ambiguous => ("REPLAY_AMBIGUOUS", "删掉多余的录制"),
            Self::CannotUpgrade => ("REPLAY_CANNOT_UPGRADE", "补升级函数，或者重录"),
            Self::BadScript => ("REPLAY_BAD_SCRIPT", "改脚本"),
            Self::SnapshotChanged => (
                "REPLAY_SNAPSHOT_CHANGED",
                "看过改动没问题，再调用 update_snapshot",
            ),
        }
    }
}

/// 说明里只有编号、字段名、摘要和行列号，不带稿件文字。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    pub code: Code,
    pub reason: String,
}

impl Error {
    fn new(code: Code, reason: impl Into<String>) -> Self {
        Self {
            code,
            reason: reason.into(),
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (name, next) = self.code.name_and_next_step();
        write!(f, "{name}：{}。下一步：{next}。", self.reason)
    }
}

impl std::error::Error for Error {}
