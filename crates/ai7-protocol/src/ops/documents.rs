//! 文档：审稿报告、专项报告和衍生文章，用同一种数据保存。写作和续改见 [`tasks`](super::tasks)。
//!
//! 应答里的版本号是“文档”和“正文与结构”两个分区的版本之和：写成以后稿件改没改过，跟着稿件变。
//! 只有 [`ReadDocumentVersions`] 不看稿件，单是“文档”的。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    fixed::named,
    ids::{
        ChapterId, DocumentId, ExportId, FileToken, FindingId, ManuscriptId, RoundId, TaskId,
        VersionId,
    },
    page::Cursor,
    position::Position,
    work::{
        standard::{Quoted, SetBy},
        terms::{Channel, DocumentKind},
    },
};

named! {
    /// 文档清单按它分组。
    DocumentGroup {
        /// 报告。
        Report,
        /// 给作者。
        Author,
        /// 宣传文案。
        Publicity,
    }
}

named! {
    /// 一版是怎么来的。
    DocumentSource {
        /// AI 写的。
        Ai7,
        /// 编辑存的，写“我改的”。
        Editor,
        /// 从旧版恢复来的。
        Restored,
        /// 从 0.8.2 带过来的。
        Legacy,
    }
}

named! {
    /// 写成以后，稿件改过没有。
    DocumentStanding {
        /// 没有改动。
        Current,
        /// 有小改，不影响。
        MinorChange,
        /// 此后稿件有改动。
        Changed,
        /// 牵涉的地方改了，要更新。
        NeedsUpdate,
    }
}

/// 哪一版，和这一版上手改到了第几次。拿它认编辑看到的是不是最新的。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DocumentAt {
    /// 第几版，从 1 起。
    pub version: u32,
    /// 这一版以后手改自动保存过几次。没有手改是 0。
    pub edits: u32,
}

/// 取一页文档，按组再按新旧。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadDocuments {
    pub manuscript: ManuscriptId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DocumentSummary {
    pub id: DocumentId,
    pub kind: DocumentKind,
    pub group: DocumentGroup,
    pub title: String,
    pub channel: Channel,
    /// 给谁看，编辑填的。
    pub audience: Option<String>,
    /// 最新到哪里。
    pub at: DocumentAt,
    /// 最新一版是谁写的，有没存成版的手改就是编辑。
    pub last_by: DocumentSource,
    /// 依据哪一稿，第几稿。旧版带来的可能没有。
    pub round: Option<RoundId>,
    pub round_number: Option<u32>,
    pub standing: DocumentStanding,
    /// 正在写它的任务。有的时候不收新的要求。
    pub writing: Option<TaskId>,
    /// 旧版带来的：只能看和导出，不能接着写。
    pub read_only: bool,
    pub changed_at: i64,
}

/// 读一份文档的一版。`version` 空的是最新的，连同还没存成版的手改。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadDocument {
    pub manuscript: ManuscriptId,
    pub document: DocumentId,
    pub version: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DocumentDetail {
    pub summary: DocumentSummary,
    /// 读到的是哪一版。
    pub version: DocumentVersion,
    /// 上面带着这么多次没有存成版的手改。
    pub edits: u32,
    pub body: DocumentBody,
    /// 只有审稿报告有。给作者的那一种也有，不写进正文。
    pub score: Option<ScoreSheet>,
}

/// 版本清单里的一版。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DocumentVersion {
    pub number: u32,
    pub name: Option<String>,
    pub source: DocumentSource,
    /// 从哪一版恢复来的。
    pub restored_from: Option<u32>,
    /// 开写那一刻依据的稿次和稿件版本。恢复、手改存版、接着改，都沿用来源那一版的。旧版带来的没有。
    pub round: Option<RoundId>,
    pub manuscript_version: Option<VersionId>,
    /// 怎么写出来的。编辑写的没有。
    pub made: Option<MadeWith>,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MadeWith {
    pub task: TaskId,
    /// 用了哪些技能，各是第几版。
    pub skills: Vec<UsedSkill>,
    pub model: String,
    /// 打分方法的名字和版本。没有打分的没有。
    pub method: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct UsedSkill {
    pub name: String,
    pub version: u32,
}

/// 文档的内容，一节一节的。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DocumentBody {
    pub sections: Vec<Section>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Section {
    /// 这份文档里不重，AI 重写时靠它认出是哪一节。
    pub key: String,
    pub title: Option<String>,
    /// 编辑改定的，重写时原样留着。
    pub set_by: SetBy,
    pub blocks: Vec<Block>,
}

/// 一节里的一块。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Block {
    Paragraph {
        text: String,
    },
    /// 一条一条列的。
    List {
        items: Vec<String>,
    },
    /// 稿件原文，由程序回稿件取。`verified` 是假的，就是核不上，要标出来，不当原文给人看。
    Quote {
        text: String,
        at: Option<Position>,
        verified: bool,
    },
    /// 专项报告的一条。
    Item {
        finding: FindingId,
        seen: Option<Quoted>,
        text: String,
    },
    Table {
        columns: Vec<String>,
        rows: Vec<Vec<String>>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadDocumentVersions {
    pub manuscript: ManuscriptId,
    pub document: DocumentId,
    pub after: Option<Cursor>,
}

/// 写成以后稿件改过的、它牵涉到的地方，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadAffected {
    pub manuscript: ManuscriptId,
    pub document: DocumentId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct AffectedPlace {
    pub why: AffectedWhy,
    pub chapter: Option<ChapterId>,
    /// 当时的原文。
    pub then: Option<String>,
    /// 现在的原文和位置。已经不在稿件里的没有。
    pub now: Option<Quoted>,
    /// 在文档的哪一节用到它。
    pub section: Option<String>,
}

named! {
    /// 为什么说它受牵连。
    AffectedWhy {
        /// 引的原文改了。
        QuoteChanged,
        /// 引的原文不在了。
        QuoteGone,
        /// 依据的发现不成立了。
        FindingWithdrawn,
        /// 依据的那几章内容有变。
        ChapterChanged,
    }
}

/// 手改自动保存，不增版。`base` 不是最新的就不存，报 `DOCUMENT_REFUSED` 的 `moved`，编辑写的留在界面上。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveDocument {
    pub manuscript: ManuscriptId,
    pub document: DocumentId,
    pub base: DocumentAt,
    pub title: String,
    pub body: DocumentBody,
}

/// 把手改存成一版。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveDocumentVersion {
    pub manuscript: ManuscriptId,
    pub document: DocumentId,
    pub base: DocumentAt,
    pub name: Option<String>,
}

/// 恢复旧版：照那一版另起一版。没有存成版的手改先存成一版，不丢。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RestoreDocument {
    pub manuscript: ManuscriptId,
    pub document: DocumentId,
    pub base: DocumentAt,
    /// 恢复哪一版。
    pub version: u32,
}

/// 让 AI 改已有的一篇，改法。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Revision {
    /// 照编辑的话接着改。有没存成版的手改，先自动存成一版。
    Continue { asked: String },
    /// 按稿件的改动更新。
    Update {},
    /// 整篇重写。
    Rewrite { asked: Option<String> },
    /// 照编辑改过的分数和依据重写评语，不重新打分。只有审稿报告能用。
    Comments {},
}

/// 一份报告的评分。换打分方式，换的是方法名、格式号和里面的项目，类型不变。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ScoreSheet {
    /// 哪一种打分方法，如 `EVALUATION_PROFILE_V1`。
    pub method: String,
    /// 它的第几版格式。
    pub format: u32,
    pub items: Vec<ScoreItem>,
    /// 只标高低、不计分的风险。
    pub risks: Vec<Risk>,
    /// 程序加起来的。有一项还没有分就是空的。
    pub total: Option<u32>,
    pub grade: Option<Grade>,
    pub conclusion: Option<Conclusion>,
    /// 结论是谁定的。
    pub concluded_by: SetBy,
    /// 旧版带来、和现在的项目对不上的，原样列着等编辑看。
    pub unmatched: Vec<UnmatchedScore>,
}

/// 评分的一项。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ScoreItem {
    /// 这种打分方法里的代号。
    pub key: String,
    pub name: String,
    /// 满分多少。
    pub full: u32,
    /// 模型给的档位，和程序照固定刻度算出的分。
    pub grade: Option<Grade>,
    pub computed: Option<u32>,
    /// 编辑定的分。有它就以它为准，重写以后也留着。
    pub edited: Option<u32>,
    pub comment: String,
    pub evidence: Vec<ScoreEvidence>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ScoreEvidence {
    /// 这一项里的第几条，不变。
    pub number: u32,
    /// 真的是优点，假的是扣分的。
    pub good: bool,
    pub says: String,
    pub seen: Vec<Quoted>,
    /// 编辑推翻了它，扣的分还了回去。
    pub overruled: bool,
}

named! {
    /// 五档。
    Grade {
        /// 不宜。
        Unfit,
        /// 薄弱。
        Weak,
        /// 合格。
        Adequate,
        /// 优秀。
        Good,
        /// 卓越。
        Outstanding,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Risk {
    pub key: String,
    pub name: String,
    pub level: RiskLevel,
    pub note: String,
    /// 编辑复核过。高风险没有复核，不能定成推荐出版。
    pub reviewed: bool,
}

named! {
    /// 风险高低。
    RiskLevel {
        Low,
        Medium,
        High,
    }
}

named! {
    /// 审读结论。
    Conclusion {
        /// 推荐出版。
        Recommend,
        /// 修改后再议。
        ReviseFirst,
        /// 暂缓。
        Postpone,
        /// 不推荐。
        Decline,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UnmatchedScore {
    pub name: String,
    pub score: Option<String>,
    pub comment: Option<String>,
}

/// 编辑改分、推翻依据、复核风险、定结论。重写评语以后也留着。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeScore {
    pub manuscript: ManuscriptId,
    pub document: DocumentId,
    pub base: DocumentAt,
    pub changes: Vec<ScoreChange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ScoreChange {
    /// `score` 空的是退回程序算的。
    Score {
        item: String,
        score: Option<u32>,
    },
    Evidence {
        item: String,
        number: u32,
        overruled: bool,
    },
    Risk {
        risk: String,
        reviewed: bool,
    },
    Conclude {
        conclusion: Conclusion,
    },
}

named! {
    /// 导出成什么。
    ExportFormat {
        Word,
        /// 纯文本。
        Text,
    }
}

/// 导出一版文档。不改变文档的版本。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExportDocument {
    /// 发起方定的号。
    pub export: ExportId,
    pub manuscript: ManuscriptId,
    pub document: DocumentId,
    /// 导出的是看到的这一版，连同这么多次手改。
    pub at: DocumentAt,
    pub format: ExportFormat,
    pub to: FileToken,
    /// 编辑所在的地方比世界时早几秒，国内是 28800。
    pub utc_offset: i32,
}
