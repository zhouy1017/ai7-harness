//! 导入和导出共用的中间结构：一份 Word 文件读出来的样子。
//!
//! 照原件的先后记，修订一处也不先采纳：插入的和删掉的字都在，各自说明是哪一处修订。
//! 要稿件用的段落，按一种读法用 [`Document::lay_out`] 排出来。没有字的段也在里面，排的时候才去掉。
//!
//! 导出靠它找回原件里的位置：同一版 [`PARSER`] 重读原件，得到的和导入时一样，再按字节改写。

mod lay_out;

use std::ops::Range;

pub use ai7_protocol::ops::{
    import::{HiddenWhy, ImportHow, ImportWhat},
    manuscript::{ImageType, NotShownWhy, OriginalImage, Part, TableCell},
};

pub use lay_out::{Laid, Place, View};

/// 读文件的程序是第几版。读法一变、同一份原件读出来的字或者先后不一样了，就加一。
pub const PARSER: u32 = 1;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Document {
    pub styles: Vec<Style>,
    /// 先正文，再脚注，再尾注，各按先后。
    pub paragraphs: Vec<Paragraph>,
    pub revisions: Vec<Revision>,
    pub comments: Vec<Comment>,
    /// 会变样或者进不来的，一处一条。
    pub findings: Vec<Finding>,
    /// 认不出、没有读的部件。导出时原样拷。
    pub unknown_parts: Vec<UnknownPart>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Style {
    pub id: String,
    pub name: String,
    /// 字符样式，不是段落样式。
    pub inline: bool,
    /// 标题层级，0 是普通段落。
    pub level: u32,
}

/// 原件里的一个 `w:p`。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Paragraph {
    pub part: Part,
    /// 在这一部分里第几个，从 0 数起，空段也数。
    pub number: u32,
    /// 整个 `w:p` 在部件里的字节，部件是解开以后的。旧版 .doc 指转换出来的那一份。
    pub bytes: Range<usize>,
    /// 原件里的段落编号 `w14:paraId`。
    pub para_id: Option<String>,
    /// 是哪一条注文的，写注的编号 `w:id`。正文没有。
    pub note: Option<String>,
    /// 在哪个表格的哪一格。表格里再套的表格，按外层的那一格。
    pub cell: Option<TableCell>,
    pub style: Option<String>,
    /// 标题层级，0 是普通段落。
    pub level: u32,
    /// 自动编号显示出来的字，如“第一章”“1.”。不在 `content` 里。
    pub numbering: Option<String>,
    pub content: Vec<Inline>,
    /// 段落标记自己的修订。插入的，不采纳就和后一段连着；删掉的，采纳了就和后一段连着。
    pub mark: Revised,
}

/// 一段里按先后排的东西。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Inline {
    Text(Run),
    Anchor(Anchor),
}

/// 格式和修订都一样的一截字。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Run {
    /// 稿件里用的字：换行是 `\n`，制表符换成了空格，拆开写的字合上了。
    pub text: String,
    /// 整个 `w:r` 在部件里的字节，格式就在里面，导出时照抄。
    pub bytes: Range<usize>,
    /// 读的时候换过字，`text` 和原件里写的不一样长。
    pub converted: bool,
    /// 字符样式。
    pub style: Option<String>,
    pub revised: Revised,
    pub hidden: Option<HiddenWhy>,
}

/// 属于哪一处修订，是 [`Document::revisions`] 里的第几个。一个人插入、另一个人又删掉的，两样都有。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Revised {
    pub inserted: Option<usize>,
    pub deleted: Option<usize>,
}

/// 夹在字中间、不能编辑的。`source` 是它在原件里的编号。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Anchor {
    /// 脚注或尾注的引用，写注的编号。
    Note {
        part: Part,
        id: String,
    },
    /// 图片，`source` 是 `r:embed` 或 `r:link` 的编号，在这一部分自己的关系表里查。
    /// 是哪一份原件，到写进稿件时才加上。
    Image {
        source: String,
    },
    /// 域显示的字从这里开始、到这里结束。
    FieldStart,
    FieldEnd,
    BookmarkStart {
        source: String,
    },
    BookmarkEnd {
        source: String,
    },
    /// 批注的范围，是 [`Document::comments`] 里的第几个。可以跨段。
    CommentStart(usize),
    CommentEnd(usize),
    /// 批注没有范围，只有一个引用点。
    CommentPoint(usize),
    /// 别的认不出或不能编辑的。
    Other {
        source: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Revision {
    /// 原件里的 `w:id`。一处修订可以由几个标记合成，如一删一插是一处替换。
    pub ids: Vec<String>,
    pub kind: RevisionKind,
    pub author: Option<String>,
    /// 原件里写的时间，照抄。
    pub at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevisionKind {
    Insert,
    Delete,
    Replace,
    /// 从一处移到另一处。移走的字算删，移来的算插，都指着这一处修订。
    Move,
    /// 只改了格式，字没有变。
    RunFormat,
    ParagraphFormat,
}

/// 原件自带的批注。范围在各段的 [`Anchor`] 里，回复没有自己的范围。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Comment {
    /// `w:id`，同一个文件里认它。
    pub id: String,
    /// 批注最后一段的 `w14:paraId`，回复靠它连上。
    pub para_id: Option<String>,
    /// `w16cid:durableId`。
    pub durable_id: Option<String>,
    /// 回的是第几条批注。
    pub parent: Option<usize>,
    pub author: Option<String>,
    /// 原件里写的时间，照抄。
    pub at: Option<String>,
    /// 有几段的用 `\n` 连着。
    pub text: String,
    pub resolved: bool,
}

/// 一处会变样或者进不来的东西。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    pub what: ImportWhat,
    pub how: ImportHow,
    /// 在哪一段，是 [`Document::paragraphs`] 里的第几个。整个文件的事没有。
    pub paragraph: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnknownPart {
    /// 包里的路径，如 `customXml/item1.xml`。
    pub name: String,
    pub media_type: String,
}
