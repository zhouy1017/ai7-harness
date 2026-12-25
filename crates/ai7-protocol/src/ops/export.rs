//! 导出 Word。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::import::ImportItem;
use crate::ids::{ExportId, FileToken, ManuscriptId, VersionId};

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
pub struct ReadExportPreview {
    pub manuscript: ManuscriptId,
    /// 哪一版。空的是现在的稿件。
    pub version: Option<VersionId>,
    pub options: ExportOptions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ExportPreview {
    pub suggestions: u32,
    pub comments: u32,
    pub notes: u32,
    /// 编辑改过、会显示成修订的有几处。
    pub edits: u32,
    /// 位置待确认、带不出去的标记。
    pub unplaced: u32,
    pub items: Vec<ImportItem>,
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
