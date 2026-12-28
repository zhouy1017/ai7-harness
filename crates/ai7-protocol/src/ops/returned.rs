//! 返稿：作者改回来的 Word 和现在这一稿逐章比，编辑看过再收成新的一稿。
//!
//! 和新书的导入分开：入口在书里，只收进这一本。比对全在本机，不发请求；收下以后告诉编辑哪几章要更新、
//! 哪几章要重读，编辑点了审阅才发。确认以前不写库，读到的版本号是第几次调整。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::findings::{Standing, WholeBook};
use crate::{
    fixed::named,
    ids::{
        AgreementId, ChapterId, DocumentId, FileToken, ImportId, ManuscriptId, MarkId,
        ReturnedNoteId, RoundId,
    },
    message::DataVersion,
    page::Cursor,
    work::standard::Quoted,
};

/// 读一份返稿，和这本书现在的一稿比。正在审的报 `IMPORT_REFUSED` 的 `review_running`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OpenReturned {
    /// 发起方定的号，后面都用它。
    pub import: ImportId,
    pub manuscript: ManuscriptId,
    pub file: FileToken,
}

/// 比下来的总账。每次调整都回一份新的，各页要重新取。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ReturnedPreview {
    pub import: ImportId,
    pub file_name: String,
    /// 和第几稿比的，收下以后是第几稿。
    pub against: u32,
    pub becomes: u32,
    /// 各种程度各几章。没有的不列。
    pub grades: Vec<GradeCount>,
    /// 章号有重的、缺的，各列一句。
    pub numbering: Vec<String>,
    /// 位置待确认的旧标记。
    pub unplaced: u32,
    /// 作者的批注和修订：几条，其中没对上的几条。
    pub notes: u32,
    pub unmatched: u32,
    /// 以前的意见凭的那段话没了、改了的。
    pub premises: u32,
    /// 收下以后不能再撤销的几步。界面照它说撤销记录会清空。
    pub history: u32,
}

named! {
    /// 一章改到什么程度。
    ChapterGrade {
        /// 一字没改。
        Same,
        /// 只挪了位置。
        Moved,
        /// 小改。
        Minor,
        /// 内容有变。
        Changed,
        /// 重写。
        Rewritten,
        /// 新增。
        Added,
        /// 删除。
        Removed,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct GradeCount {
    pub grade: ChapterGrade,
    pub chapters: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadReturned {
    pub import: ImportId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ReturnedChapter {
    /// 返稿里的第几章，从 0 数。删掉的没有。
    pub place: Option<u32>,
    pub title: String,
    /// 对着以前的哪一章。新增的没有。
    pub before: Option<ChapterId>,
    pub before_title: Option<String>,
    pub grade: ChapterGrade,
    pub changed_characters: u32,
}

/// 收下以前定不了位置的一条旧标记。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ReturnedUnplaced {
    pub mark: MarkId,
    /// 当时标的原文。
    pub quote: String,
    pub body: Option<String>,
    /// 新稿里像的几处，照原文摘。一处也没有就是空的。
    pub maybe: Vec<String>,
}

/// 哪一章对哪一章，编辑说了算。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AdjustReturned {
    pub import: ImportId,
    /// 返稿里的第几章。
    pub place: u32,
    /// 空的是当成新增的一章。
    pub before: Option<ChapterId>,
}

/// 收成新的一稿。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ConfirmReturned {
    pub import: ImportId,
    /// 发起方定的号。同一份再来一次，只有一稿。
    pub round: RoundId,
    pub name: Option<String>,
    /// 编辑看过说明，知道以前的撤销记录会清空。不是真的不收，报 `RETURNED_REFUSED`。
    pub clears_history: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CloseReturned {
    pub import: ImportId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadReturnedResult {
    pub manuscript: ManuscriptId,
    /// 空的是最近收下的一次。
    pub round: Option<RoundId>,
}

/// 收下以后，以前的结论各属于哪一档。什么也没有发，编辑点了才更新。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ReturnedResult {
    pub round: RoundId,
    pub number: u32,
    pub grades: Vec<GradeCount>,
    /// 不影响结论的小改几处。
    pub minor: u32,
    /// 按改动更新几章、重读几章、一字没动照旧用的几章。
    pub updated: u32,
    pub reread: u32,
    pub kept: u32,
    /// 全书的结论属于哪一档，现在写着什么。
    pub whole: Standing,
    pub whole_now: WholeBook,
    pub documents: Vec<TieredDocument>,
    pub unplaced: u32,
    pub unmatched: u32,
    /// 约定凭的那段话改了的几条。
    pub agreements: u32,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct TieredDocument {
    pub document: DocumentId,
    pub title: String,
    pub tier: Standing,
}

named! {
    /// 作者在返稿里留的是什么。
    ReturnedNoteKind {
        /// 批注。
        Comment,
        /// 对我们批注的回复。
        Reply,
        /// 加了字的修订。
        Insertion,
        /// 删了字的修订。
        Deletion,
    }
}

named! {
    /// 凭什么对回我们的哪一条。
    MatchedBy {
        /// 编号和文字都对上。
        Number,
        /// 批注里的短号加文字。
        ShortNumber,
        /// 文字加署名，只有这一条。
        Author,
        /// 在同一段。
        Paragraph,
        /// 编辑指认的。
        Editor,
    }
}

named! {
    /// 看作者的意思。只作提示，不改编辑的处置。
    AuthorSaid {
        /// 接受了。
        Accepted,
        /// 没有接受。
        Rejected,
        /// 回了话。
        Replied,
        /// 没有表示。
        Silent,
    }
}

named! {
    /// 没对上的一条，编辑怎么办的。
    NoteFate {
        /// 指认了是哪一条。
        Assigned,
        /// 看过了。
        Seen,
        /// 不管它。
        Ignored,
    }
}

/// 作者的批注和修订。确认以前给 `import`，以后给 `round`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadReturnedNotes {
    pub of: ReturnedAt,
    /// 只要没对上、还没有办的。
    pub unmatched_only: bool,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ReturnedAt {
    /// 还没有确认的。
    Import { import: ImportId },
    Round {
        manuscript: ManuscriptId,
        round: RoundId,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ReturnedNote {
    pub id: ReturnedNoteId,
    pub kind: ReturnedNoteKind,
    /// 作者的署名。
    pub author: Option<String>,
    pub text: String,
    /// 标在哪几个字上。
    pub quote: Option<String>,
    /// 收下以后才有位置。
    pub at: Option<crate::position::Position>,
    /// 对回了哪一条，凭什么。没对上是空的。
    pub mark: Option<MarkId>,
    pub matched_by: Option<MatchedBy>,
    pub said: AuthorSaid,
    pub fate: Option<NoteFate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SettleNote {
    pub manuscript: ManuscriptId,
    pub base: DataVersion,
    pub note: ReturnedNoteId,
    pub how: NoteSettled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum NoteSettled {
    Assign { mark: MarkId },
    Seen {},
    Ignore {},
}

/// 以前的意见凭的那段话，新稿里没了、改了的。以前的决定照留。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadPremises {
    pub manuscript: ManuscriptId,
    pub round: RoundId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct PremiseChanged {
    pub mark: MarkId,
    pub reason: Option<String>,
    pub then: String,
    /// 空的是新稿里没有了。
    pub now: Option<Quoted>,
}

named! {
    /// 和作者说好的一件事现在怎样。
    AgreementState {
        /// 照作者的保留。
        Kept,
        /// 两边各退一步。
        Compromised,
        /// 不作数了。
        Dropped,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadAgreements {
    pub manuscript: ManuscriptId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Agreement {
    pub entry: AgreementEntry,
    /// 凭的那段话在新稿里改过了，要编辑再看一眼。
    pub basis_changed: bool,
    /// 现在在哪里。
    pub seen: Option<Quoted>,
    pub at: i64,
}

/// 约定管着的地方，同一类的意见不再提。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AgreementEntry {
    pub id: AgreementId,
    pub text: String,
    pub state: AgreementState,
    /// 从哪几条标记谈来的。
    pub marks: Vec<MarkId>,
    /// 写在提纲的哪一条里。
    pub outline: Option<OutlineEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OutlineEntry {
    pub document: DocumentId,
    pub entry: String,
}

/// 记一条约定，或者改一条：没有见过的号就加上，见过的整条换掉。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveAgreement {
    pub manuscript: ManuscriptId,
    pub base: DataVersion,
    pub entry: AgreementEntry,
}
