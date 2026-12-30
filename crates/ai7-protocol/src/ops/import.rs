//! 导入 Word：打开、预览、调整章节、确认。确认以前不写库。
//!
//! 段落在这里按“第几段”说，从 0 数起：还没有写库，没有段号。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    ids::{BookId, FileToken, ImportId, ManuscriptId, RoundId},
    page::Cursor,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OpenImport {
    /// 发起方定的号，后面都用它。
    pub import: ImportId,
    pub file: FileToken,
}

/// 预览的总账。每次调整章节都回一份新的，各页要重新取。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ImportPreview {
    pub import: ImportId,
    /// 不含所在目录。
    pub file_name: String,
    /// 建议的书名。
    pub title: String,
    /// 是旧版 .doc 转换来的。
    pub converted: bool,
    pub chapters: u32,
    pub paragraphs: u32,
    pub characters: u32,
    /// 原件里有几处修订、几条批注。都没有就不用问怎么带进来。
    pub revisions: u32,
    pub comments: u32,
    /// 其中从本机导出去的批注。
    pub own_comments: u32,
    pub issues: u32,
    /// 哪些东西会变样或者进不来。
    pub items: Vec<ImportItem>,
    /// 查批注是不是从本机导出去的时候，有几条导出记录读不出来。都读得出就没有这一项。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unread_sources: Option<UnreadSources>,
}

/// 读不出来的导出记录。它们可能和这份稿子不相干：只说认不全，不说这份稿里丢了几条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct UnreadSources {
    pub total: u32,
    /// 前面的几条，至多 [`UNREAD_SOURCES_SHOWN`] 条。
    pub first: Vec<UnreadSource>,
}

/// 一次至多逐条列出多少条读不出来的导出记录。
pub const UNREAD_SOURCES_SHOWN: usize = 20;

/// 哪一条读不出来、为什么。不带批注和稿件里的字。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct UnreadSource {
    pub book: BookId,
    /// 书名。
    pub title: String,
    /// 哪一次导出的，1970 年起的秒数。连这个也读不出来就没有。
    pub exported_at: Option<i64>,
    /// 那一次导出里的第几条，从 1 数起。读不出来就没有。
    pub entry: Option<u32>,
    pub why: UnreadSourceWhy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum UnreadSourceWhy {
    /// 导出记录这一行读不懂：认不出这条批注是从这里导出去的。
    Entry,
    /// 记录读得懂，它指着的那条标记读不懂：认得出是从这里导出去的，说不清当时是谁写的。
    Mark,
}

/// 一类东西怎么处理、有几处。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ImportItem {
    pub what: ImportWhat,
    pub how: ImportHow,
    pub count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ImportWhat {
    InlineFormat,
    Footnotes,
    Tables,
    Images,
    TextBoxes,
    Formulas,
    Fields,
    Links,
    Bookmarks,
    ContentControls,
    /// 自动编号。
    Numbering,
    /// 注音。
    Ruby,
    Tabs,
    /// 拆开写的字，如 e 加声调符号。
    CombinedCharacters,
    HeadersAndFooters,
    Sections,
    /// 嵌在里面的别的文件。
    EmbeddedFiles,
    /// 外来的内容块。
    ForeignParts,
    /// 只改格式的修订。
    FormatRevisions,
    /// 移动、合并段落、整段删除这几种修订，转成批注说明。
    StructureRevisions,
    HiddenText,
    /// 太长、分成几段导入的段落。
    LongParagraphs,
    /// 旧版 .doc 里转换不了的。
    OldFormat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ImportHow {
    /// 能编辑，或者导出时原样还在。
    Kept,
    /// 稿件里的样子会变，没改过的段导出时还是原样。
    Changed,
    /// 不进稿件。原件里还有。
    LeftOut,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadImport {
    pub import: ImportId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ImportChapter {
    /// 从第几段开始。
    pub paragraph: u32,
    pub title: String,
    pub paragraphs: u32,
    pub characters: u32,
    /// 原件里就是标题样式；不是的，是按文字认出来的。
    pub styled: bool,
}

/// 要编辑看一眼的一处。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ImportIssue {
    pub paragraph: u32,
    #[serde(flatten)]
    pub kind: ImportIssueKind,
    /// 那一处的几个字。
    pub excerpt: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ImportIssueKind {
    /// 和第几段的章号重复。
    RepeatedChapter {
        first: u32,
    },
    /// 这一章以前缺了哪一章。
    MissingChapter {
        missing: String,
    },
    EmptyChapter,
    /// 乱码。
    Garbled,
    HiddenText {
        why: HiddenWhy,
    },
    /// Word 里显示着一个自动的序号，文件里没有存那几个字，带不过来。
    NumberLost,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum HiddenWhy {
    /// 设成了隐藏。
    Hidden,
    /// 和底色一样。
    SameColour,
    /// 字小得看不见。
    TooSmall,
    /// 夹着看不见的字符。
    ZeroWidth,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadImportText {
    pub import: ImportId,
    pub skip: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ImportText {
    pub total: u32,
    pub paragraphs: Vec<ImportParagraph>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ImportParagraph {
    pub text: String,
    pub level: u32,
    /// 从这一段开始一章。
    pub opens: bool,
}

/// 调整章节，依次做。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AdjustImport {
    pub import: ImportId,
    pub changes: Vec<ImportChange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ImportChange {
    /// 从这一段开始新的一章，就是把一章拆开。
    Open { paragraph: u32 },
    /// 不从这一段开始，并进前一章。
    Join { paragraph: u32 },
    /// 改章名。只改章名，不改正文。
    Rename { paragraph: u32, title: String },
    /// 设为或取消标题，0 是普通段落。
    Level { paragraph: u32, level: u32 },
    /// 整本作为一章。
    OneChapter,
}

/// 确认导入。书号由发起方定，同样的请求再来一次只有一本书。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ConfirmImport {
    pub import: ImportId,
    pub into: ImportInto,
    /// 原件里有修订或批注时才有用。
    pub revisions: RevisionChoice,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ImportInto {
    NewBook {
        book: BookId,
        manuscript: ManuscriptId,
        title: String,
    },
    /// 已经建好、还没有稿件内容的书。
    EmptyBook { manuscript: ManuscriptId },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum RevisionChoice {
    /// 修订直接并入正文，批注不带。
    IntoText,
    /// 转为修改建议和批注。
    AsMarks,
}

/// 放弃一个还没确认的导入。本来就没有也算成。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CloseImport {
    pub import: ImportId,
}

/// 导入的回执。存在稿次里，以后还能看。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ImportReceipt {
    pub book: BookId,
    pub manuscript: ManuscriptId,
    pub round: RoundId,
    pub chapters: u32,
    pub paragraphs: u32,
    pub characters: u32,
    /// 转成了几条修改建议、几条批注。
    pub suggestions: u32,
    pub comments: u32,
    pub items: Vec<ImportItem>,
    /// 和 [`ImportPreview::unread_sources`] 一样，跟着稿次存下来。以前存的回执里没有。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unread_sources: Option<UnreadSources>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadImportReceipt {
    pub manuscript: ManuscriptId,
    pub round: RoundId,
}
