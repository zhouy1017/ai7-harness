//! 中间结构到 Word：把现在的稿件写回收到的那份原件里。
//!
//! 只改要改的地方，别的字节照抄。“要改”的比对对象是用同一版 [`PARSER`] 重读原件得到的稿件，
//! 不是库里另记的东西。写好以后自检：全部接受修订等于现在的稿件（带建议的，加上那些建议），
//! 全部拒绝等于原稿，注号、图片和批注都落在该在的地方；对不上就不交文件。
//!
//! 不碰数据库：要的东西由 [`Request`] 交进来，导出账作为数据交出去。入口是 [`build`]，
//! 写盘是 [`save`]。

mod build;
mod check;
mod compose;
mod flatten;
mod leaves;
mod marks;
mod package;
mod pair;
mod plan;
mod save;
mod write;
mod xml;

use ai7_protocol::{
    ids::{BundleId, MarkId, ParagraphId},
    ops::{
        import::RevisionChoice,
        manuscript::{Anchor, Part, TableCell},
        marks::{MarkKind, MarkSource, MarkState},
    },
};

pub use ai7_protocol::{error::ExportFailed, ops::export::ExportOptions};
pub use build::build;
pub use save::save;

#[cfg(doc)]
use crate::model::PARSER;

/// 稿件里现在的一段。交进来时照稿件的先后：正文，脚注，尾注。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paragraph {
    pub id: ParagraphId,
    pub part: Part,
    pub level: u32,
    pub text: String,
    pub anchors: Vec<Anchor>,
    pub cell: Option<TableCell>,
}

/// 原件里的一段（或一截）是哪一段：照最后一稿的记录给。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Origin {
    pub part: Part,
    pub number: u32,
    pub piece: u32,
    pub starts_at: u32,
    pub paragraph: ParagraphId,
}

/// 一条标记。稿件里还在的都交进来，处置过的、位置待确认的也交：
/// 原作者的批注没有交进来，就当编辑删掉了，从文件里去掉。
/// 原作者的批注和建议靠署名、内容和位置认回原件里的那一条。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mark {
    pub id: MarkId,
    pub kind: MarkKind,
    pub state: MarkState,
    pub paragraph: ParagraphId,
    /// 位置是认准的。没认准的不往外写；原件自带的批注照原样留着。
    pub placed: bool,
    /// UTF-16 码元。
    pub start: u32,
    pub end: u32,
    pub replacement: Option<String>,
    pub body: Option<String>,
    pub source: MarkSource,
    /// Unix 秒。
    pub at: i64,
    /// 同一组的批注（跨段的一条）写成一条。
    pub group: Option<BundleId>,
    pub replies: Vec<Reply>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub author: String,
    pub body: String,
    pub at: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct Request<'a> {
    /// 最后一稿的原件；旧版 .doc 给转换出来的那一份。
    pub original: &'a [u8],
    /// 这一稿是哪一版读文件的程序读的。
    pub parser: u32,
    /// 导入时带修订和批注的稿子是怎么带进来的。
    pub choice: RevisionChoice,
    pub paragraphs: &'a [Paragraph],
    pub origins: &'a [Origin],
    pub marks: &'a [Mark],
    pub options: ExportOptions,
    /// 导出的时间，Unix 秒。写在编辑的修订上。
    pub at: i64,
    /// 编辑所在的地方比世界时早几秒，国内是 28800。Word 自己就把当地时间写成带 `Z` 的，
    /// 照它的写法，不然审阅窗格里显示的时间差几个小时。只管写进文件的时间，账里仍是 Unix 秒。
    pub offset: i32,
}

/// 写好并核对过的文件和它的账。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Built {
    pub bytes: Vec<u8>,
    /// 导出号。同一稿本同样的选项，号相同。
    pub number: String,
    pub ledger: Vec<Entry>,
    /// 写成了修订的建议、批注（含回复）、编辑改过的地方，各几处。
    pub suggestions: u32,
    pub comments: u32,
    pub edits: u32,
    /// 带不出去或者换了带法的标记。
    pub left_out: Vec<(MarkId, LeftOut)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeftOut {
    /// 和另一条建议改的是同一处，改成了批注。
    AsComment,
    /// 和另一条建议改的是同一处，又没有带批注，没有带出去。
    Overlapping,
    /// 所在的段落已经不在了，或者位置待确认。
    NoParagraph,
}

/// 导出账里的一行：一条写出去的建议，或者一条批注、回复。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub mark: MarkId,
    pub paragraph: ParagraphId,
    pub comment: Option<Written>,
    /// 锚定的原文和前后各 12 个字。
    pub quote: String,
    pub before: String,
    pub after: String,
    /// 修订去掉和换上的字。
    pub removed: Option<String>,
    pub inserted: Option<String>,
}

/// 写进文件的一条批注。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Written {
    /// `w:id`。`paraId` 和 `durableId` 是它写成八位十六进制。
    pub number: u32,
    /// 批注末尾看得见的短号，不带括号。
    pub code: String,
    pub signed_by: String,
    pub signed_at: i64,
    /// [`comment_digest`] 算的。
    pub digest: Vec<u8>,
}

impl Written {
    /// `paraId` 和 `durableId`。
    pub fn hex(&self) -> String {
        format!("{:08X}", self.number)
    }
}

/// 批注全文的摘要：和 [`crate::import::Preview::mark_own`] 要的 `digest` 是同一个。
/// 算的是导入读出来的全文（含末尾短号），128 位 FNV-1a，大端。
pub fn comment_digest(text: &str) -> Vec<u8> {
    ai7_text::fingerprint(text).to_be_bytes().to_vec()
}

/// 为什么没有导出成。没有交出任何文件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failed {
    Cancelled,
    /// `detail` 是给日志的一句话，不带稿件内容。
    Refused {
        why: ExportFailed,
        detail: String,
    },
    /// 稿件里有一处写不回 Word。再导一次还是这样，编辑得先改那一段。
    Blocked(Blocked),
}

/// 稿件里的哪一处写不回去。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blocked {
    pub why: BlockedWhy,
    /// 已经不在稿件里的段没有号；毛病在批注里的也没有。
    pub paragraph: Option<ParagraphId>,
    /// 那一段开头的几个字。空的是没有字的段。
    pub words: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockedWhy {
    /// 表格里的段改过、删过、挪过，或者往表格里加了段。
    Table,
    /// Word 存不下的控制字符。
    Character(char),
    /// 有一处注号、图片或公式，原件里没有这一个。
    Stranger,
    /// 只改了一半的地方和图或注号是一个整体，拆不开。
    Mixed,
    /// 注文里新加了段，原件里却没有这种注。
    Nowhere,
    /// 写出来核对，这一段和稿件对不上。带着哪一样对不上，给日志看。
    Mismatch(&'static str),
}

impl Blocked {
    fn new(why: BlockedWhy, paragraph: Option<ParagraphId>, text: &str) -> Self {
        let words = text.trim().chars().take(12);
        let words = words.map(|one| if one.is_control() { ' ' } else { one });
        Self {
            why,
            paragraph,
            words: words.collect(),
        }
    }

    /// 给编辑看的：哪一段、出了什么事、怎么绕开。
    pub fn message(&self) -> String {
        let place = match (&*self.words, self.paragraph) {
            ("", None) => "有一条批注、回复或者署名".to_string(),
            ("", _) => "一个没有字的段落".to_string(),
            (words, Some(_)) => format!("“{words}”开头的那一段"),
            (words, None) => format!("原来“{words}”开头的那一段"),
        };
        match self.why {
            BlockedWhy::Table => format!(
                "{place}在表格里，表格里的字现在写不回 Word。请把这一格恢复成原来的样子，想改的地方写成批注，再导出。"
            ),
            BlockedWhy::Character(one) => format!(
                "{place}里有一个 Word 存不下的控制字符（U+{:04X}）。请删掉它，再导出。",
                u32::from(one)
            ),
            BlockedWhy::Stranger => format!(
                "{place}里有一处注号、图片或公式，在 Word 原件里找不到。请撤销这一段最近的改动，或者删掉那一处，再导出。"
            ),
            BlockedWhy::Mixed => format!(
                "{place}里改到了一处带图或注号的特殊排版，拆不开。请撤销这一处改动，或者把整处删掉重打，再导出。"
            ),
            BlockedWhy::Nowhere => format!(
                "{place}是新加的注文，Word 原件里没有这种注。请把它移到正文里或者写成批注，再导出。"
            ),
            BlockedWhy::Mismatch(_) => format!(
                "{place}写进 Word 以后和稿件对不上，没有交出文件。请撤销这一段最近的改动，或者把改动写成批注，再导出。"
            ),
        }
    }
}

impl Failed {
    fn refused(why: ExportFailed, detail: impl Into<String>) -> Self {
        Self::Refused {
            why,
            detail: detail.into(),
        }
    }

    /// 写出来的和稿件对不上，或者认不准原件，不交。
    fn broken(detail: impl Into<String>) -> Self {
        Self::refused(ExportFailed::CheckFailed, detail)
    }

    fn original(detail: impl Into<String>) -> Self {
        Self::refused(ExportFailed::OriginalMissing, detail)
    }

    /// 协议里最接近的那一种。
    pub fn why(&self) -> Option<ExportFailed> {
        match self {
            Self::Cancelled => None,
            Self::Refused { why, .. } => Some(why.clone()),
            Self::Blocked(_) => Some(ExportFailed::CheckFailed),
        }
    }
}
