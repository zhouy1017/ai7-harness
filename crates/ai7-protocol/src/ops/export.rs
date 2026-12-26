//! 导出 Word。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{import::ImportItem, marks::MarkKind};
use crate::ids::{ExportId, FileToken, ManuscriptId, MarkId, ParagraphId, VersionId};

/// 带什么出去。高亮从不导出。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExportOptions {
    /// 还没处置的修改建议，成为 Word 修订。
    pub suggestions: bool,
    pub comments: bool,
    /// 编辑自己的备注。
    pub notes: bool,
    /// 编辑已改的地方显示为修订。不写就是开。
    #[serde(default = "shown")]
    pub show_edits: bool,
}

fn shown() -> bool {
    true
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            suggestions: true,
            comments: true,
            notes: false,
            show_edits: true,
        }
    }
}

impl ExportOptions {
    /// 净稿：不留任何修订和批注的痕迹。
    pub const CLEAN: Self = Self {
        suggestions: false,
        comments: false,
        notes: false,
        show_edits: false,
    };
}

/// 导出以前看一眼会带多少、哪些做不到原样。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PreviewExport {
    pub manuscript: ManuscriptId,
    /// 哪一版。空的是现在的稿件。
    pub version: Option<VersionId>,
    pub options: ExportOptions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ExportPreview {
    /// 由内容算出的导出号，确认导出时原样带回来。稿件、标记、带什么有一样变了，号就不同。
    pub number: String,
    pub suggestions: u32,
    pub comments: u32,
    pub notes: u32,
    /// 编辑改过、会显示成修订的有几处。
    pub edits: u32,
    /// 位置待确认、带不出去的标记。
    pub unplaced: u32,
    pub items: Vec<ImportItem>,
    /// 没有照原样带出去的标记，一条一条列给编辑看。
    pub left_out: Vec<LeftOutMark>,
    /// 原件里作者的批注，圈着的字已经删光，跟着没有了的。
    pub lost: Vec<LostComment>,
}

/// 一条带不出去、或者换了带法的标记。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LeftOutMark {
    pub mark: MarkId,
    /// 它最后一次认得的那一段，可能已经不在稿件里。
    pub paragraph: ParagraphId,
    pub kind: MarkKind,
    /// 当时的原文，长的只给开头。
    pub quote: String,
    pub why: LeftOutWhy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum LeftOutWhy {
    /// 和另一条建议改的是同一处，改成批注带出去。
    AsComment,
    /// 和另一条建议改的是同一处，又没有选带批注，不带。
    Overlapping,
    /// 那一段已经不在了，或者位置待确认，不带。导出旧版本时，在那一版里认不准的也算。
    NoPlace,
}

/// 作者的一条批注，没有留在导出的文件里。它没有别的号，只能把写了什么给编辑看。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LostComment {
    pub author: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExportWord {
    /// 发起方定的号，导出账里用它。
    pub export: ExportId,
    pub manuscript: ManuscriptId,
    pub version: Option<VersionId>,
    pub to: FileToken,
    pub options: ExportOptions,
    /// 编辑看过的那份预览的导出号。做出来的和它不同，就是这期间又改过，不写文件，
    /// 报 `EXPORT_FAILED` 的 `changed`，请编辑重看一遍。
    pub seen: String,
    /// 编辑所在的地方比世界时早几秒，国内是 28800。写进文件的时间照它算。
    pub utc_offset: i32,
}

/// 写好、核对过、交出去了。导出账在同一刻存下。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ExportedWord {
    pub export: ExportId,
    /// 由内容算出的导出号。同一稿本导出两次，号相同。
    pub number: String,
    pub suggestions: u32,
    pub comments: u32,
    pub edits: u32,
}
