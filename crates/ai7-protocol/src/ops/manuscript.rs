//! 稿件：读段落、提交编辑、撤销、查找替换、目录。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::import::HiddenWhy;
use crate::{
    ids::{BookId, ChapterId, IntentId, ManuscriptId, ParagraphId, SourceId, WriteId},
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
    /// 在哪个表格的哪一格。空的是不在表格里。表格只读，改它报 `EDIT_INVALID` 的 `read_only`。
    pub cell: Option<TableCell>,
}

/// 表格里的一格。同一格的几段，这里都一样；表格的几段在稿件里总是挨着的。
///
/// 没有字也没有图的格子不成段，所以这里带着表格一共几行几列，前端照着把空格子补上。
/// 表格里再套的表格，不另算，按外层的那一格。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct TableCell {
    /// 原件的这一部分里第几个表格，从 0 起。
    pub table: u32,
    pub rows: u32,
    pub columns: u32,
    /// 第几行、第几列，从 0 起。合并过的格子，是左上角那一格。
    pub row: u32,
    pub column: u32,
    /// 占几行、几列，没有合并的是 1。
    pub row_span: u32,
    pub column_span: u32,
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
    /// 图片。`original` 是在哪一份原件里：稿次不止一个时，各稿的编号会重。内容用 [`ReadImage`] 取。
    ///
    /// `nth`：同一份原件的正文、脚注或尾注里，同一个 `source` 的第几处，从 0 数。同一张图可以用好几处，大小、裁剪
    /// 各不相同，导出时照它认回原来的那一处。收稿时编好，以后谁也不改。空着的是编号以前收的稿。
    Image {
        source: String,
        original: SourceId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        nth: Option<u32>,
    },
    /// 域，如页码、目录。`end` 以前是它显示的文字。
    Field {
        end: u32,
    },
    /// 原件里看不见的字，到 `end` 以前。字在 `text` 里，编辑也能改；稿面上要标出来。
    /// 改字时位置怎么跟着走，和 [`Field`](Self::Field) 一样。从中间拆段时不一样：域截到接缝为止，看不见的
    /// 字两半都还标着，不然后一半就成了看得见的普通字；并回去又接成一截。
    Hidden {
        end: u32,
        why: HiddenWhy,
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
    /// 别的认不出或不能编辑的，如文本框、公式。`original` 和 `nth` 同 [`Image`](Self::Image)。
    Other {
        source: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        original: Option<SourceId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        nth: Option<u32>,
    },
}

/// 从收下的原件里取一张图。只读那一张，不解开别的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadImage {
    pub manuscript: ManuscriptId,
    /// 和 `source` 一起，照锚点里的给。
    pub original: SourceId,
    /// 锚点所在的那一段属于哪一部分：正文和脚注的图各编各的号。
    pub part: Part,
    pub source: String,
}

/// 一张图最大多少字节。写成 base64 以后，连同外面的几个字，还装得进一帧。
pub const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;

/// 显示不了不算出错：稿件照样能看能改，图的位置写一句为什么，导出时原样保留。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OriginalImage {
    /// `data` 是 base64，前端拼成 `data:` 地址就能显示。
    Shown {
        media_type: ImageType,
        data: String,
    },
    NotShown {
        why: NotShownWhy,
    },
}

/// 页面能直接显示的几种。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub enum ImageType {
    #[serde(rename = "image/png")]
    Png,
    #[serde(rename = "image/jpeg")]
    Jpeg,
    #[serde(rename = "image/gif")]
    Gif,
    #[serde(rename = "image/bmp")]
    Bmp,
    #[serde(rename = "image/webp")]
    Webp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum NotShownWhy {
    /// 超过 [`MAX_IMAGE_BYTES`]。
    TooLarge,
    /// 不是页面能显示的那几种，如 WMF、EMF。
    Format,
    /// 图不在文件里，只记着一个地址。没有去取。
    Outside,
    /// 原件里找不到这张图。
    Missing,
}

impl OriginalImage {
    /// 太大的不装进来，说明原因。
    pub fn of(media_type: ImageType, bytes: &[u8]) -> Self {
        if bytes.len() > MAX_IMAGE_BYTES {
            return Self::NotShown {
                why: NotShownWhy::TooLarge,
            };
        }
        Self::Shown {
            media_type,
            data: base64(bytes),
        }
    }
}

/// 只有这一处用，不为它加依赖。
fn base64(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for three in bytes.chunks(3) {
        let bits = (0..3).fold(0, |bits, nth| {
            bits << 8 | u32::from(three.get(nth).copied().unwrap_or(0))
        });
        for nth in 0..4 {
            let digit = DIGITS[(bits >> (18 - 6 * nth)) as usize & 63];
            text.push(if nth <= three.len() {
                digit as char
            } else {
                '='
            });
        }
    }
    text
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
        /// 正好停在 `at` 的注号和图片归后一半。`false` 就留在前一半。
        before_anchors: bool,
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
    /// 正好停在 `start` 的注号和图片，新字写在它们前面。`false` 就写在后面。
    pub before_anchors: bool,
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
    /// 读 [`EditHistory`] 时的版本号。对不上就报 `EDIT_STALE` 的 `history_changed`：
    /// 只动标记的一步也算，不会把编辑没打算撤的那一步撤掉。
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

/// 现在能撤销什么、能重做什么。
///
/// 应答里的版本号是“正文与结构”和“标记与处置”两个分区的版本之和：两个都只增不减，
/// 哪个动了它都会变，和没变时一定不同。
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
    /// 加上、改动或者删掉标记。
    Mark,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_image_is_written_as_base64() {
        for (bytes, text) in [
            (&b""[..], ""),
            (b"f", "Zg=="),
            (b"fo", "Zm8="),
            (b"foo", "Zm9v"),
            (b"\xfb\xff\xfe\x00", "+//+AA=="),
        ] {
            assert_eq!(base64(bytes), text);
        }
    }

    /// 最大的一张也装得进一帧，再大一个字节就不装。
    #[test]
    fn the_largest_image_fits_in_a_frame() {
        let mut bytes = vec![0xff; MAX_IMAGE_BYTES];
        let largest = OriginalImage::of(ImageType::Png, &bytes);
        assert!(matches!(largest, OriginalImage::Shown { .. }));
        let frame = crate::frame::encode(&largest).unwrap();
        assert!(frame.len() + 1024 < crate::frame::MAX_FRAME_BYTES as usize);
        bytes.push(0);
        let why = NotShownWhy::TooLarge;
        let over = OriginalImage::of(ImageType::Png, &bytes);
        assert_eq!(over, OriginalImage::NotShown { why });
    }
}
