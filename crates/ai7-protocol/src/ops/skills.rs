//! 技能：清单、草稿、收外来的包、存成一版、在哪里启用。归“技能”分区。
//!
//! 技能只有文字，从不运行里面的东西，也不能给自己加工具。自己写的、导入的、转来的、从工作区存下的，都先是草稿；
//! 编辑看过才存成一版，存了也不等于启用。转写由模型做，是一个任务，
//! 见 [`TaskRequest::DraftSkill`](super::tasks::TaskRequest::DraftSkill)。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::layers::LayerOf;
use crate::{
    fixed::named,
    ids::{ConversationId, FileToken, ManuscriptId, SchemeId, SkillDraftId, TaskId},
    message::DataVersion,
    page::Cursor,
    work::terms::Mount,
};

named! {
    /// 技能是怎么来的。
    SkillOrigin {
        /// 随软件带的。
        BuiltIn,
        /// 自己写的。
        Written,
        /// 照别的抄一份再改的。
        Copied,
        /// 从外面收来的技能包。
        Imported,
        /// 请模型从别的功能、插件转来的。
        Converted,
        /// 从工作区里跑通的做法存下的。
        Captured,
        /// 旧版带来的。
        Legacy,
    }
}

named! {
    /// 启用以后什么时候用。
    SkillUseMode {
        /// 用得上就用。
        Automatic,
        /// 编辑点名才用。
        OnRequest,
    }
}

/// 取一页技能，自带的在后。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSkills {
    /// 只要能挂在这里的。空的是全部。
    pub mount: Option<Mount>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SkillSummary {
    pub name: String,
    /// 做什么用的，一句话。
    pub purpose: String,
    pub mounts: Vec<Mount>,
    /// 现在第几版。
    pub version: u32,
    pub origin: SkillOrigin,
    /// 在哪几处启用。换了版本以后要重新确认的，`version` 还是旧的。
    pub uses: Vec<SkillUse>,
    /// 停用了整项，哪里都不能用。
    pub retired: bool,
    pub at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SkillUse {
    pub of: LayerOf,
    pub mode: SkillUseMode,
    /// 确认启用的是第几版。和现在的不同，就是还没有重新确认，不给任务用。
    pub version: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSkill {
    pub skill: String,
    /// 空的是现在这一版。
    pub version: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SkillDetail {
    pub skill: SkillSummary,
    pub version: SkillVersion,
    /// 正文，全部是文字。
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSkillVersions {
    pub skill: String,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SkillVersion {
    pub number: u32,
    pub origin: SkillOrigin,
    pub from: Option<SkillSource>,
    pub at: i64,
}

/// 外来的写明从哪里来。没有本机路径。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SkillSource {
    /// 包名、文件名或者公开的网址。
    pub from: String,
    /// 包里写的许可。没有写是空的。
    pub license: Option<String>,
}

/// 停用、删除以前看一眼。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SkillImpact {
    pub uses: Vec<SkillUse>,
    /// 哪几个审阅方案用着它。
    pub schemes: Vec<SchemeName>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SchemeName {
    pub id: SchemeId,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSkillDrafts {
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SkillDraftSummary {
    pub id: SkillDraftId,
    pub name: String,
    pub origin: SkillOrigin,
    pub conversion: Conversion,
    /// 正在转写它的任务。
    pub writing: Option<TaskId>,
    pub at: i64,
}

named! {
    /// 外来的东西转成了没有。
    Conversion {
        /// 还没有请模型转，或者用不着转。
        NotYet,
        /// 全部转成。
        Whole,
        /// 部分转成。没转成的逐项写着原因。
        Partial,
        /// 要编辑先答一个问题。
        Asks,
        /// 转不成。
        Cannot,
    }
}

named! {
    /// 文字里标出来的一处，编辑看过才能存。标出来不等于能做到：技能给不了工具和权限。
    SkillFlag {
        /// 命令或脚本。
        Command,
        /// 安装别的东西。
        Install,
        /// 要用工具。
        Tool,
        /// 要联网。
        Network,
        /// 要写库、写文件。
        WriteStore,
        /// 网址。
        Address,
        /// 本机路径。
        LocalPath,
        /// 网页脚本。
        Script,
        /// 要密钥。
        Secret,
        /// 要靠原来的软件换掉的占位。
        Placeholder,
        /// 在这里不起作用的声明。
        HostField,
        /// 看不见的字。
        Hidden,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FlaggedLine {
    /// 这份草稿里第几处，从 1 数。存的时候照它说看过。
    pub number: u32,
    pub flag: SkillFlag,
    /// 草稿正文的第几行。来源里的、草稿里已经没有的，是空的。
    pub line: Option<u32>,
    pub text: String,
}

named! {
    /// 包里的一个文件为什么没有收。
    LeftOutFile {
        /// 是链接或快捷方式。
        Link,
        /// 指到包的外面。
        Outside,
        /// 名字不能用。
        BadName,
        Encrypted,
        /// 包里套着的压缩包。
        Nested,
        /// 不是文字，如图片。
        NotText,
        TooLarge,
        Unreadable,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SkippedFile {
    pub name: String,
    pub why: LeftOutFile,
}

/// 没有转成的一步，和原因。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct NotConverted {
    pub step: String,
    pub why: String,
}

named! {
    /// 和已有的一项像到什么程度。只提示，不合并，也不拦着存。
    SkillLikeness {
        /// 一字不差。
        Same,
        /// 做的是同一件事。
        SameJob,
        /// 有些像。
        Close,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SimilarSkill {
    pub skill: String,
    pub how: SkillLikeness,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSkillDraft {
    pub draft: SkillDraftId,
}

/// 一份草稿，连同编辑存它以前要看的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SkillDraft {
    pub draft: SkillDraftSummary,
    /// 改的是已有的哪一项。新的没有。
    pub skill: Option<String>,
    pub text: String,
    pub from: Option<SkillSource>,
    /// 来源里的文字，和草稿并排看。外来的才有。
    pub sources: Vec<SourceText>,
    pub skipped: Vec<SkippedFile>,
    pub flagged: Vec<FlaggedLine>,
    pub not_converted: Vec<NotConverted>,
    /// 等编辑答的问题。
    pub question: Option<String>,
    pub similar: Vec<SimilarSkill>,
    /// 从工作区存下来的，有没有试跑过。别的没有。
    pub tried: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SourceText {
    pub name: String,
    pub text: String,
}

/// 从外面收一份，成为草稿。只读文字，不运行。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OpenSkill {
    /// 发起方定的号。
    pub draft: SkillDraftId,
    pub from: SkillFrom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SkillFrom {
    /// 压缩包，或者一份说明文档。
    File {
        file: FileToken,
    },
    Folder {
        folder: FileToken,
    },
    /// 公开的代码托管网址。只把这个网址发给它，不带别的。
    Address {
        address: String,
    },
}

/// 收到了什么。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct OpenedSkill {
    pub draft: SkillDraftId,
    /// 把网址发给了哪个网站。从本机收的没有。
    pub asked: Option<String>,
    pub files: u32,
    pub skipped: u32,
    pub flagged: u32,
}

/// 新建、改、抄一份，都先存成草稿。没有见过的号就加上，见过的整份换掉。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveSkillDraft {
    pub base: DataVersion,
    pub draft: SkillDraftId,
    /// 改的、抄的是哪一项。新写的没有。
    pub skill: Option<String>,
    /// 抄一份的是真的：存下来是另一项。
    pub copy: bool,
    pub name: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DiscardSkillDraft {
    pub base: DataVersion,
    pub draft: SkillDraftId,
}

/// 把草稿存成一版。标出来的几处没有全看过，报 `SKILL_REFUSED` 的 `not_seen`。存了不等于启用。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct KeepSkill {
    pub base: DataVersion,
    pub draft: SkillDraftId,
    pub mounts: Vec<Mount>,
    /// 编辑看过哪几处。
    pub seen: Vec<u32>,
}

/// 在一层里启用、换用法或者停用。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SetSkillUse {
    pub of: LayerOf,
    pub base: DataVersion,
    pub skill: String,
    /// 看过的是第几版。
    pub version: u32,
    /// 空的是这一层不用了。
    pub mode: Option<SkillUseMode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeSkill {
    pub base: DataVersion,
    pub skill: String,
    pub change: SkillChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SkillChange {
    /// 整项停用，或者找回来。找回来以后要一层一层重新启用。
    Retire { on: bool },
    /// 删除自己的一项。以前的任务记录照样写着用的是哪一版。
    Remove {},
}

/// 导出成技能包，里面只有这一版的文字。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExportSkill {
    pub skill: String,
    pub version: u32,
    pub to: FileToken,
}

/// 把工作区里跑通的做法存成草稿。步骤由程序照实际做过的写，稿件的字不成段写进去。
///
/// 读的是这本书的对话，草稿写在本社库，两个库的事，所以是办事。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CaptureSkill {
    pub draft: SkillDraftId,
    pub manuscript: ManuscriptId,
    pub conversation: ConversationId,
    /// 只取这个任务的做法。空的是整段对话的。
    pub task: Option<TaskId>,
    pub name: String,
}
