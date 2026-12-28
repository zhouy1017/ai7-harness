//! 从备份包恢复，和把一个包合并进来。
//!
//! 先打开包看预览。预览和合并的中间结果放在临时目录里，由 [`PackageId`] 指着，换上去以前不动现在的库。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::backup::{BackupBook, BackupDamage, BackupScope};
use crate::{
    ids::{BookId, FileToken, PackageId},
    page::Cursor,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OpenBackup {
    /// 发起方定的号，后面都用它。
    pub package: PackageId,
    pub file: FileToken,
}

/// 包里有什么，和现在的库差在哪里。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BackupPreview {
    pub package: PackageId,
    pub scope: BackupScope,
    /// Unix 秒。
    pub created_at: i64,
    /// 用哪个版本的软件做的。
    pub program: String,
    pub books: Vec<BackupPreviewBook>,
    /// 做包时就坏了、没带上的。恢复整个库时这些书会没有。
    pub missing: Vec<BackupDamage>,
    /// 现在库里有、包里没有的书。恢复整个库时会换掉。
    pub only_here: Vec<BackupBook>,
    /// 现在的总库读不出来：`only_here` 不全，逐本的比较也做不了，只能整库恢复。
    pub library_unreadable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BackupPreviewBook {
    pub book: BackupBook,
    pub here: BookHere,
    /// 现在收在“删掉的书”里。恢复会让它回到书库。
    pub removed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum BookHere {
    /// 现在的库里没有。
    Absent,
    Same,
    /// 现在库里的更新。
    NewerHere,
    /// 包里的更新。
    NewerInPackage,
    /// 两边都改过。
    BothChanged,
    /// 现在库里有这一本，但是读不出来，没法比。
    Unreadable,
}

/// 用包里的换掉现在的。`Library` 换整个库，`Book` 只换这一本。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RestoreBackup {
    pub package: PackageId,
    pub scope: BackupScope,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RestoredBackup {
    pub books: u32,
    /// 换下来的那一份放在哪个文件夹。
    pub replaced: String,
    /// 整个库换过了，服务马上会重启，页面要全部重读。
    pub restarting: bool,
}

/// 关掉打开的包，清掉临时文件。本来就没有也算成。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ClosePackage {
    pub package: PackageId,
}

/// 比出合并会改什么。用一个已经打开的包。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OpenMerge {
    pub package: PackageId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MergePreview {
    pub package: PackageId,
    pub lines: Vec<MergeLine>,
    pub conflicts: u32,
    /// 不随合并过来的，如只留本机的设置。
    pub left_out: Vec<MergeWhat>,
}

/// 一类记录各有多少。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MergeLine {
    pub what: MergeWhat,
    pub added: u32,
    pub same: u32,
    /// 只有包里改过，会取包里的。
    pub updated: u32,
    /// 只有这边改过，保持不动。
    pub kept: u32,
    pub conflicts: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum MergeWhat {
    Books,
    BookInfo,
    People,
    Series,
    Text,
    Marks,
    Rounds,
    Versions,
    Rules,
    WordLists,
    Settings,
    /// 导出账和操作记录。
    Records,
    /// 文档的各版和评分。
    Documents,
    /// 发现、核查过的断言和证据。
    Findings,
    /// 全书资料。
    Archive,
    /// 规范文件、资料和范例。
    Materials,
    Skills,
    /// 规则建议、习惯和升级卡。
    Learning,
    /// 发稿版本、交付包和维护记录。
    Delivery,
    /// 工作区的对话。
    Talks,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadMerge {
    pub package: PackageId,
    pub after: Option<Cursor>,
}

/// 逐本说会怎样。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MergeBook {
    pub book: BackupBook,
    pub result: MergeBookResult,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum MergeBookResult {
    Added,
    Same,
    /// 会取包里的新改动。
    Updated,
    /// 只有这边改过或删过，保持不动。
    Kept,
    /// 包里删掉了，这边没有改过：合并以后收进“删掉的书”。
    Removed,
    /// 现在库里的这一本读不出来，不动它。
    Unreadable,
    Conflicts {
        count: u32,
    },
    /// 和库里的一本同名，不是同一本，跳过。
    SameTitle {
        here: BookId,
    },
    /// 做包时就坏了，包里没有它。
    Missing,
}

/// 两边都改过、要编辑选的一处。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MergeConflict {
    /// 记录的编号，选的时候用它。
    pub record: String,
    pub what: MergeWhat,
    /// 哪本书的。空的是本社共用的。
    pub book: Option<BackupBook>,
    /// 两边现在的样子，给编辑看的文字。空的是删掉了。
    pub ours: Option<String>,
    pub theirs: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ApplyMerge {
    pub package: PackageId,
    pub choices: Vec<MergeChoice>,
    /// 没有逐条选的一律用哪边。空的就要求每一条都选过。
    pub others: Option<MergeSide>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MergeChoice {
    pub record: String,
    pub take: MergeSide,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum MergeSide {
    Ours,
    Theirs,
}

/// 合并做完了，各类实际动了多少。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MergeReport {
    pub lines: Vec<MergeLine>,
    /// 换下来的那一份放在哪个文件夹。
    pub replaced: String,
    /// 服务马上会重启，页面要全部重读。
    pub restarting: bool,
}
