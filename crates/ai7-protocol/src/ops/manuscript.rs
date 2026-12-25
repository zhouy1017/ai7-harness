//! 稿件：读段落、提交编辑、撤销、查找替换、目录。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    ids::{BookId, ChapterId, IntentId, ManuscriptId, ParagraphId, WriteId},
    message::DataVersion,
    page::{Cursor, Page},
    position::Position,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Part {
    /// 正文。
    #[default]
    Body,
    Footnote,
    Endnote,
}

/// 按先后取一部稿件里的段落，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadParagraphs {
    pub manuscript: ManuscriptId,
    /// 正文、脚注、尾注各排各的。
    pub part: Part,
    /// 跳过前面多少段。
    pub skip: u32,
}

/// 一页段落。应答里的版本号是“正文与结构”分区的；各页版本不同，说明中途改过，要从头再取。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ParagraphPage {
    /// 这一部分一共多少段。
    pub total: u32,
    pub paragraphs: Vec<Paragraph>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Paragraph {
    pub id: ParagraphId,
    pub text: String,
    /// 标题层级，0 是普通段落。
    pub level: u32,
    /// 从这一段开始的那一章。
    pub chapter: Option<Chapter>,
    /// 夹在文字中间、编辑器不能改的东西，按位置排。改字以后由服务挪，前端不用报。
    pub anchors: Vec<Anchor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Chapter {
    pub id: ChapterId,
    /// 空的就用开头那一段的文字。
    pub title: Option<String>,
}

/// 段内的一处锚点，`at` 是第几个 UTF-16 码元以前。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Anchor {
    pub at: u32,
    #[serde(flatten)]
    pub what: Anchored,
}

/// 锚点上是什么。`source` 是它在原件里的编号，导出时照它写回去。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "what", rename_all = "snake_case")]
pub enum Anchored {
    /// 脚注或尾注的引用，注文是 `note` 那一段。
    Note {
        note: ParagraphId,
    },
    /// 图片。
    Image {
        source: String,
    },
    /// 域，如页码、目录。`end` 以前是它显示的文字。
    Field {
        end: u32,
    },
    /// 书签从这里开始、到这里结束，可以跨段。
    BookmarkStart {
        source: String,
    },
    BookmarkEnd {
        source: String,
    },
    /// 原件自带的批注从这里开始、到这里结束，可以跨段。
    CommentStart {
        source: String,
    },
    CommentEnd {
        source: String,
    },
    /// 别的认不出或不能编辑的，如文本框、公式。
    Other {
        source: String,
    },
}

/// 提交编辑：要么都写下，要么都不写。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CommitEdit {
    pub manuscript: ManuscriptId,
    /// 改之前看到的“正文与结构”分区版本。对不上就报 `EDIT_STALE`。
    pub base: DataVersion,
    /// 属于哪一步。连着打字分几次交的，用同一个号，撤销时一起退。
    pub intent: IntentId,
    /// 按顺序执行，后一项看到的是前一项做完的样子。
    pub changes: Vec<EditChange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EditChange {
    Text(TextChange),
    /// 在 `at` 处拆成两段。`kept` 那一半沿用原来的段号，另一半用新的。
    Split {
        paragraph: ParagraphId,
        at: u32,
        new: ParagraphId,
        kept: Half,
    },
    /// 两段并成一段，要紧挨着。`kept` 那一段的号留下，另一个停用。
    Merge {
        front: ParagraphId,
        rear: ParagraphId,
        kept: Half,
    },
    /// 依次加在 `after` 后面，没有 `after` 就加在最前面。一次粘贴几段用它。
    Insert {
        after: Option<ParagraphId>,
        paragraphs: Vec<NewParagraph>,
    },
    Remove {
        paragraph: ParagraphId,
    },
    Move {
        paragraph: ParagraphId,
        after: Option<ParagraphId>,
    },
    /// 改标题层级，0 是普通段落。
    Level {
        paragraph: ParagraphId,
        level: u32,
    },
    /// 从这一段开始一章，或者改这一章的名字。空的是不再从这里开始，并进前一章。
    Chapter {
        paragraph: ParagraphId,
        chapter: Option<Chapter>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Half {
    Front,
    Rear,
}

/// 把一段里 `start..end` 的文字换成 `text`。位置按 UTF-16 码元数。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct TextChange {
    pub paragraph: ParagraphId,
    pub start: u32,
    pub end: u32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct NewParagraph {
    pub id: ParagraphId,
    pub text: String,
    pub level: u32,
}

/// 撤销一整步。撤销自己也是一步，再撤销它就是重做。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UndoEdit {
    pub manuscript: ManuscriptId,
    pub base: DataVersion,
    /// 这一次撤销自己的号。
    pub intent: IntentId,
    /// 撤销哪一步，见 [`EditHistory`]。
    pub undoes: IntentId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadEditHistory {
    pub manuscript: ManuscriptId,
}

/// 现在能撤销什么、能重做什么。应答里的版本号是“正文与结构”分区的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct EditHistory {
    pub undo: Option<EditStep>,
    pub redo: Option<EditStep>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct EditStep {
    pub intent: IntentId,
    pub kind: EditKind,
    /// Unix 秒。
    pub at: i64,
}

/// 一步做的是什么，撤销按钮上要写。库里存的就是这些名字。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum EditKind {
    /// 打字和拆并段。
    Type,
    ReplaceAll,
    /// 处置标记，一条或者一批。
    Decide,
    Undo,
}

/// 查什么。按字面查，不认通配符。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FindText {
    pub text: String,
    /// 英文分不分大小写。
    pub match_case: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FindInManuscript {
    pub manuscript: ManuscriptId,
    pub find: FindText,
    pub after: Option<Cursor>,
}

/// 找到的一页。应答里的版本号就是全部替换要带的 `base`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FoundInManuscript {
    /// 全书一共几处。
    pub total: u32,
    pub page: Page<FoundText>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FoundText {
    pub position: Position,
    /// 前后各一小截，列在结果里给编辑看。
    pub before: String,
    pub text: String,
    pub after: String,
}

/// 全书替换，算一步。换以前服务自动留一版。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReplaceAll {
    pub manuscript: ManuscriptId,
    /// 查找时看到的版本，所以处数和预览的一样。
    pub base: DataVersion,
    pub intent: IntentId,
    pub find: FindText,
    pub with: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadOutline {
    pub manuscript: ManuscriptId,
    pub after: Option<Cursor>,
}

/// 目录里的一行：一章，或者一个标题。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct OutlineItem {
    pub paragraph: ParagraphId,
    /// 正文里的第几段，从 0 起。跳过去时用它算取哪一页。
    pub number: u32,
    /// 从这里开始一章的，是哪一章。
    pub chapter: Option<ChapterId>,
    pub title: String,
    pub level: u32,
    /// 到下一行为止有多少字。
    pub characters: u32,
}

/// 从某个版本到现在改了哪几段。撤销、处置、恢复以后靠它只刷新动过的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadTextChanges {
    pub manuscript: ManuscriptId,
    pub since: DataVersion,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TextChanges {
    /// 依次做完就和服务里一样：先去掉 `removed`，再按先后把 `changed` 放到位。
    Some {
        removed: Vec<ParagraphId>,
        changed: Vec<PlacedParagraph>,
    },
    /// 改得太多，或者说不清，从头再读。
    Everything,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct PlacedParagraph {
    pub part: Part,
    /// 前一段是哪一段，空的是最前面。
    pub after: Option<ParagraphId>,
    pub paragraph: Paragraph,
}

/// 本机草稿现在是第几版写法。认不得的写法不能猜着读，也不能删。
pub const LOCAL_DRAFT_FORMAT: u32 = 1;

/// 还没收到回执的一次编辑，由前端存在本机，收到回执才删。不进库，也不进备份。
///
/// 重开以后按 `at` 先后逐条用原来的写号再交一次：服务收过的会拿回原来的回执；
/// 没收过、依据的版本没变的，这次写下；变了的报 `EDIT_STALE`，拿 `before` 按段合并。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LocalDraft {
    pub format: u32,
    pub book: BookId,
    pub write_id: WriteId,
    pub edit: CommitEdit,
    /// 动到的各段改之前的文字。
    pub before: Vec<DraftParagraph>,
    /// Unix 毫秒。
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DraftParagraph {
    pub id: ParagraphId,
    pub text: String,
}
