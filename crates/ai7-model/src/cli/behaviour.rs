//! 客户端这一次自己做了什么：动没动自带的工具，压没压缩过前文。
//!
//! 只有种类和次数，不带内容，可以整份记进运行记录。

use std::collections::{BTreeMap, HashSet};

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Behaviour {
    /// 它开头自报还带着几样工具。不报的留空，不当作没有。
    pub tools_left_on: Option<u32>,
    /// 动用了哪几类工具、各几次。空的只说明没看见。
    pub tools_used: BTreeMap<ToolKind, u32>,
    pub compaction: Compaction,
}

/// 自带工具的种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    ReadFile,
    ChangeFile,
    Command,
    Web,
    /// 外接的工具（MCP）。
    External,
    /// 子任务、待办这些，和名字认不得的。
    Other,
}

/// 上下文快满时，客户端会把前文压成摘要再往下写。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Compaction {
    /// 压缩过。这一次作废，不算读完。
    Happened,
    /// 它压缩时会说，这一次没说。
    NotReported,
    /// 它压缩了也不说。只能靠事先算好放得下，见 [`super::check_room`]。
    CannotTell,
}

impl ToolKind {
    pub fn for_editor(self) -> &'static str {
        match self {
            Self::ReadFile => "读电脑上的文件",
            Self::ChangeFile => "改电脑上的文件",
            Self::Command => "运行命令",
            Self::Web => "上网",
            Self::External => "用外接的工具",
            Self::Other => "用别的自带工具",
        }
    }
}

impl Behaviour {
    pub fn used_any_tool(&self) -> bool {
        !self.tools_used.is_empty()
    }
}

/// 数动用了几次工具。同一次在输出里会出现好几遍（开始、进行中、结束），按编号只算一次。
#[derive(Default)]
pub(super) struct Tally {
    seen: HashSet<String>,
    used: BTreeMap<ToolKind, u32>,
}

impl Tally {
    pub(super) fn add(&mut self, id: Option<&str>, kind: ToolKind) {
        if id.is_none_or(|id| self.seen.insert(id.to_owned())) {
            *self.used.entry(kind).or_default() += 1;
        }
    }

    pub(super) fn used(&self) -> BTreeMap<ToolKind, u32> {
        self.used.clone()
    }
}
