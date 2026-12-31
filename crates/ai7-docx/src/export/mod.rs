//! 中间结构到 Word：把现在的稿件写回收到的那份原件里。
//!
//! 只改要改的地方，别的字节照抄。“要改”的比对对象是用同一版 [`PARSER`] 重读原件得到的稿件，
//! 不是库里另记的东西。写好以后自检：全部接受修订等于现在的稿件（带建议的，加上那些建议），
//! 全部拒绝等于原稿，注号、图片和批注都落在该在的地方；对不上就不交文件。
//!
//! 不碰数据库：要的东西由 [`Request`] 交进来，导出账作为数据交出去。入口是 [`build`]，
//! 写盘是 [`save`]；上回写好了、没来得及记账的，用 [`same`] 认出来。

mod again;
mod build;
mod check;
mod circle;
mod claim;
mod compose;
mod copies;
mod dress;
mod flatten;
mod leaves;
mod marks;
mod package;
mod pair;
mod plan;
mod printed;
mod said;
mod save;
mod seen;
mod veil;
mod ways;
mod write;
mod xml;

use std::collections::HashMap;

use ai7_protocol::{
    error::BlockedAt,
    ids::{BundleId, MarkId, ParagraphId, ReplyId, SourceId},
    ops::{
        import::RevisionChoice,
        manuscript::{Anchor, Part, TableCell},
        marks::{MarkKind, MarkSource, MarkState},
    },
};

pub use again::same;
pub use ai7_protocol::{error::ExportFailed, ops::export::ExportOptions};
pub use build::build;
pub use save::save;

#[cfg(doc)]
use crate::model::PARSER;

/// 带不出去的标记，原文给编辑看几个字。
pub const OPENING: usize = 40;

/// 稿件里现在的一段。交进来时照稿件的先后：正文，脚注，尾注。
#[derive(Clone, PartialEq, Eq)]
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
/// 原作者的批注和建议靠 [`Imported`] 认回原件里的那一条。
#[derive(Clone, PartialEq, Eq)]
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
    /// 作者的一定要有，别的一定没有：没有、填错的都不导，不猜。
    pub imported: Option<Imported>,
    /// Unix 秒。
    pub at: i64,
    /// 同一组的批注（跨段的一条）写成一条。
    pub group: Option<BundleId>,
    pub replies: Vec<Reply>,
}

/// 导入时带进来的一条是原件里的哪一条。两样都在导入时算好存下，以后标记怎么改，它都不变。
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Imported {
    pub which: Which,
    /// [`Imported::new`] 照刚导入的标记算的。导出时重读原件，照 `which` 指着的那一条再算一遍，
    /// 不一样就是编号填错了。编辑可以改写作者的标记，所以不能拿现在的内容去比。
    pub digest: [u8; 16],
}

/// 导入时是 [`Manuscript`](crate::import::Manuscript) 里的第几条，从 0 数。
/// 同一份原件用同一版程序重读，号不变。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Which {
    Suggestion(u32),
    Comment(u32),
}

#[derive(Clone, PartialEq, Eq)]
pub struct Reply {
    /// 原件里带来的，是 [`old_reply`](crate::import::old_reply) 算的那个号；收的时候去掉了短号的，是
    /// [`own_reply`](crate::import::own_reply) 算的。
    pub id: ReplyId,
    pub author: String,
    pub body: String,
    pub at: i64,
}

#[derive(Clone, Copy)]
pub struct Request<'a> {
    /// 最后一稿的原件；旧版 .doc 给转换出来的那一份。
    pub original: &'a [u8],
    /// 收下这一稿时的来源号。收回来的自己的批注和回复照它认是原件里的哪一条，见
    /// [`own_mark`](crate::import::own_mark)。
    pub source: SourceId,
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
#[derive(Clone, PartialEq, Eq)]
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
    /// 稿子里有藏着的字的，这些标记圈着的原文引给人看时这样说。没有列的，照标记里存着的引。
    pub unsaid: HashMap<MarkId, String>,
    /// 原件里的批注，圈着的字或所在的文本框没有了，一起去掉了。并入正文的稿子里它没有标记，
    /// 只能这样说。一个字也没有的脚注、尾注，注号没地方放的，也在这里说。
    pub lost: Vec<Lost>,
}

/// 原件里的一条批注，没有留在文件里。没有字的注没有作者，`author` 是空的，`body` 说它原来在哪里。
#[derive(Clone, PartialEq, Eq)]
pub struct Lost {
    pub author: String,
    pub body: String,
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
#[derive(Clone, PartialEq, Eq)]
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
#[derive(Clone, PartialEq, Eq)]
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

/// 稿件里的哪一处写不回去。错误会进日志，所以只说是哪一段，不带那一段的文字。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blocked {
    pub why: BlockedWhy,
    /// 那一段已经不在稿件里的，给它前面最近的一段；一段也没有就是空的。
    pub paragraph: Option<ParagraphId>,
    /// 给日志看的：核对时哪一样对不上。不带稿件内容。
    pub detail: &'static str,
    /// 毛病在哪一条标记。[`BlockedWhy::Imported`]、[`BlockedWhy::MarkCharacter`] 给，
    /// [`BlockedWhy::Comments`] 说得出是哪一条的也给：它那一段不在稿件里了的，`paragraph` 是空的，
    /// 靠这个号去找。
    pub mark: Option<MarkId>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockedWhy {
    /// 表格里的段改过、删过、挪过，或者往表格里加了段。采纳作者自己的建议不算。
    Table,
    /// 这一段里有 Word 存不下的控制字符。
    Character(char),
    /// 这一段上的建议、批注、回复或者署名里，有 Word 存不下的控制字符。
    MarkCharacter(char),
    /// 这一段里有一处注号、图片或公式，原件里没有这一个，或者有几个长得一样的、分不清是哪一个。
    Stranger,
    /// 改了的地方和图或注号是一个整体，拆不开。
    Mixed,
    /// 这一段是新加的注文，原件里却没有这种注。
    Nowhere,
    /// 写出来核对，这一段的字、层级、注号或图和稿件对不上。
    Text,
    /// 写出来核对，这一段上的批注没落在该在的字上。
    Comments,
    /// 写出来核对，全部拒绝以后回不到原件，毛病在这一段。
    Original,
    /// 这一段上有一条作者的批注或建议，导入编号没有，或者和原件里的那一条对不上。
    Imported,
}

impl Blocked {
    /// 给编辑看的，接在“……开头的那一段”后面：出了什么事、怎么绕开。照着做就能导出。
    pub fn message(&self) -> String {
        match self.why {
            BlockedWhy::Table => {
                "在表格里，表格里的改动现在写不回 Word。请把这张表恢复成原来的样子，想改的地方写成建议或批注，再导出。".into()
            }
            BlockedWhy::Character(one) => format!(
                "里有一个 Word 存不下的控制字符（U+{:04X}）。请把这一段重新打一遍，删掉原来那一段，再导出。不要复制，复制会把它一起带过去。",
                u32::from(one)
            ),
            BlockedWhy::MarkCharacter(one) => format!(
                "上的建议、批注、回复或者署名里，有一个 Word 存不下的控制字符（U+{:04X}）。请把那一条删掉重写，再导出。",
                u32::from(one)
            ),
            BlockedWhy::Stranger => {
                "里有一处注号、图片或公式，在 Word 原件里找不到，或者有几个长得一样的，分不清是哪一个。请先撤销对这一段和前后几段的合并、拆开或挪动；还不行，就把这一段的字另打成一段，删掉原来这一段，再导出。".into()
            }
            BlockedWhy::Mixed => {
                "里有一处字和图（或注号）排在一起的特殊排版，改了写不回 Word。请撤销这处改动，想改的地方写成批注，再导出。".into()
            }
            BlockedWhy::Nowhere => {
                "是新加的注文，Word 原件里没有这种注。请删掉这一段，把字写进正文或者批注，再导出。".into()
            }
            BlockedWhy::Text => {
                "写进 Word 以后和稿件对不上，没有交出文件。请把这一段的字另打成一段，删掉原来这一段，再导出。".into()
            }
            BlockedWhy::Comments => {
                "上的批注写进 Word 以后位置不对，没有交出文件。请删掉这一段上的批注，或者导出时不带批注。".into()
            }
            BlockedWhy::Original => {
                "写进 Word 以后，全部拒绝修订回不到原件，没有交出文件。请关掉“显示改动”，再导出。".into()
            }
            BlockedWhy::Imported => {
                "上有一条作者的批注或建议，和 Word 原件里的对不上号。请记下它写了什么，把它删掉，自己另写一条，再导出。".into()
            }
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

    /// 协议里的哪一种。带的只有段落号和标记号。取消的没有。
    pub fn why(&self) -> Option<ExportFailed> {
        let blocked = match self {
            Self::Cancelled => return None,
            Self::Refused { why, .. } => return Some(why.clone()),
            Self::Blocked(blocked) => blocked,
        };
        let why = match blocked.why {
            BlockedWhy::Table => ExportFailed::Table,
            BlockedWhy::Character(_) => ExportFailed::Character,
            BlockedWhy::MarkCharacter(_) => ExportFailed::MarkCharacter,
            BlockedWhy::Stranger => ExportFailed::Stranger,
            BlockedWhy::Mixed => ExportFailed::Mixed,
            BlockedWhy::Nowhere => ExportFailed::Nowhere,
            BlockedWhy::Text => ExportFailed::Text,
            BlockedWhy::Comments => ExportFailed::Comments,
            BlockedWhy::Original => ExportFailed::Original,
            BlockedWhy::Imported => ExportFailed::Imported,
        };
        Some(why(BlockedAt {
            paragraph: blocked.paragraph,
            mark: blocked.mark,
        }))
    }
}
