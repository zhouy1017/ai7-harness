//! 返稿后的补查。
//!
//! 这里是只算的那一半（T-439）：章归哪一类、上一轮的标记落在哪里和作者怎么回应、作者的批注、回复和
//! 修订各对着哪一条标记。只收普通值，不读写书库，不发请求，不看时钟；同样的输入永远同样的输出。
//!
//! 分两步走，段落配对在中间，由调用方决定什么时候做（整本书要几十秒）：
//!
//! 1. [`Draft::new`] 从返稿排出新稿次的段落：我们导出去、作者还没处理的建议不采纳（盖着编辑自己
//!    打的字、删过的字也一样；只点了一半的，删的那一半也不采纳），别的修订都采纳。紧挨着的几条
//!    建议在文件里合成一处，照账拆开各算各的。账上没有编辑直接改的字那几行，删掉的字不是某条
//!    建议要删的、或者旧稿里本来就是改完的样子，才算直接改的。作者在建议换上的字中间改过的，
//!    是另改；作者连着前后的字、整句、整段删掉的，原字跟着删。署名整份换掉以后，字和账上一条
//!    建议对得上的照样留原字、说不准。
//! 2. 用 `ai7_text::pair` 配旧稿和 [`Draft::texts`]。
//! 3. [`reconcile`] 出结果。所有位置都是 [`Draft::texts`] 里第几段的第几个 UTF-16 码元。
//!
//! 一条都不丢：返稿的每条批注、每处修订，账上每条建议，调用方给的每条标记和约定，在 [`Report`] 里
//! 各占恰好一项。文字不抄进结果，按序号到返稿里取。

use std::ops::Range;

use ai7_docx::import::Exported;
use ai7_protocol::ids::{DecisionId, MarkId, ParagraphId, ReplyId};
use ai7_text::{Pairing, TextRange};

mod carry;
mod chapters;
mod comments;
mod draft;
mod originals;
mod preview;
mod reuse;
pub mod versions;

pub use preview::{
    Decision, Impact, Issue, ManualAnswer, Preview, Question, ReviewError, VersionReasons,
};

pub use draft::Draft;

/// 导出账的一行，只取对回要用的几样。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    /// 空的是编辑直接改的字。
    pub mark: Option<MarkId>,
    /// 空的是标记自己。
    pub reply: Option<ReplyId>,
    pub paragraph: ParagraphId,
    pub comment: Option<Sent>,
    /// 锚定的原文和前后各一小段。
    pub quote: String,
    pub before: String,
    pub after: String,
    /// 修订去掉和换上的字。
    pub removed: Option<String>,
    pub inserted: Option<String>,
}

/// 账里写进文件的一条批注。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Sent {
    /// 批注末尾看得见的短号，不带括号。
    pub code: String,
    pub written: Exported,
}

/// 旧稿（导出的那一版）的一段。
#[derive(Debug, Clone, Copy)]
pub struct OldParagraph<'a> {
    pub id: ParagraphId,
    pub text: &'a str,
}

/// 一章占哪几段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chapter {
    /// 章号，认不出的空着。
    pub number: Option<u32>,
    /// 第几卷，不分卷的是 0。章号每卷各数各的。
    pub volume: u32,
    pub paragraphs: Range<usize>,
}

/// 一章改动的等级（ADR 0012 的甲乙丙丁），由调用方判。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Grade {
    Unchanged,
    Minor,
    Changed,
    Rewritten,
}

/// 旧稿里的一处字。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Span {
    pub paragraph: ParagraphId,
    pub range: TextRange,
    pub quote: String,
}

/// 上一轮留下、要带到新稿的一样东西。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeldId {
    Mark(MarkId),
    /// 和作者谈定的约定。
    Agreement(DecisionId),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Held {
    pub id: HeldId,
    pub at: Span,
    /// 意见的前提、约定的依据。
    pub basis: Vec<Span>,
}

/// [`reconcile`] 的输入。
pub struct Input<'a> {
    /// 按先后：正文，脚注，尾注。
    pub old: &'a [OldParagraph<'a>],
    pub old_chapters: &'a [Chapter],
    /// 段号是 [`Draft::texts`] 里的。
    pub new_chapters: &'a [Chapter],
    pub held: &'a [Held],
    /// 记账用的批注摘要算法。
    pub digest: fn(&str) -> Vec<u8>,
    /// 旧稿第几章配上新稿第几章时，这一章改动的等级。
    pub grade: &'a dyn Fn(usize, usize) -> Grade,
}

/// 新稿里的位置。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct At {
    pub paragraph: usize,
    pub range: TextRange,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChapterKind {
    Same,
    /// 一字没改，只是先后变了。
    Moved,
    Minor,
    Changed,
    Rewritten,
    Added,
    Removed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChapterChange {
    pub old: Option<usize>,
    pub new: Option<usize>,
    pub kind: ChapterKind,
    /// 挪了位置。改过字又挪了的，`kind` 说改，这里说挪。
    pub moved: bool,
}

/// 新稿章号的毛病。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Numbering {
    /// 卷、章号、用这个号的几章。
    pub repeated: Vec<(u32, u32, Vec<usize>)>,
    /// 卷、缺的头一个号和末一个号。
    pub missing: Vec<(u32, u32, u32)>,
}

/// 凭哪一条认下来的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum By {
    IdAndText,
    CodeAndText,
    TextAndAuthor,
    Paragraph,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// 编号对得上，文字改过了。
    TextChanged,
    /// 带着我们的短号和署名，账上对不上。
    LooksOurs,
    /// 几条一样的，分不清哪条是哪条。
    Ambiguous,
    /// 和已经认下的那一条一样。
    AlreadyTaken,
    /// 没有父子关系，但和我们的批注锚在同一处。
    MaybeReply,
    /// 回的那条批注自己还没对上。
    ParentUnsettled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommentFate {
    /// 我们自己导出去的那一条。
    Own {
        mark: MarkId,
        reply: Option<ReplyId>,
        by: By,
    },
    /// 作者回我们那条标记的话。
    Answer { mark: MarkId, at: Option<At> },
    /// 作者的新意见。`reply_to` 是回的作者自己的哪条批注。
    New {
        at: Option<At>,
        reply_to: Option<usize>,
    },
    /// 待对回。
    Unsettled {
        why: Why,
        candidates: Vec<(MarkId, Option<ReplyId>)>,
        at: Option<At>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RevisionFate {
    /// 我们导出去的。`marks` 是这一处里的几条建议（紧挨着的会合成一处），空的是编辑直接改的字。
    Own { marks: Vec<MarkId> },
    /// 作者的修改，和它重叠的标记。
    Author { marks: Vec<MarkId>, at: Option<At> },
    /// 待对回。
    Unsettled { why: Why, at: Option<At> },
}

/// 编辑确认一处匿名删除来自哪里。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevisionOrigin {
    Suggestion,
    Author,
}

/// 作者怎么回应一条修改建议。只说回应，不改编辑的处置。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// 作者没处理。
    Pending,
    /// 已照改。
    Done,
    /// 没有改。
    Kept,
    /// 另改。
    Other {
        was: String,
        suggested: String,
        now: String,
    },
    /// 原处已删。
    Gone,
    /// 说不准。
    Unsure,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Response {
    pub mark: MarkId,
    pub answer: Answer,
    pub at: Option<At>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// 引文原样还在。
    Kept(At),
    /// 待重定位。`near` 是那一处现在大概在哪里，说不清的空着。
    Relocate { near: Option<At> },
    /// 原处已删。
    Gone,
}

/// 一处前提或依据没了原样。和原来的引文并排给编辑看。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lost {
    /// [`Held::basis`] 里的第几个。
    pub basis: usize,
    pub place: Place,
    /// 那一处现在的字。
    pub now: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Carried {
    pub id: HeldId,
    pub place: Place,
    pub lost: Vec<Lost>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub chapters: Vec<ChapterChange>,
    pub numbering: Numbering,
    /// 第几项是返稿里的第几条批注。
    pub comments: Vec<CommentFate>,
    /// 第几项是返稿里的第几处修订。
    pub revisions: Vec<RevisionFate>,
    /// 这些返稿修订的归属未定。当前正文只供预览。
    pub pending_revisions: Vec<usize>,
    /// 账上每条建议一项，照账的先后。
    pub responses: Vec<Response>,
    /// 照 [`Input::held`] 的先后。
    pub held: Vec<Carried>,
}

/// 对回。`pairing` 是旧稿各段和 `draft.texts()` 的配对。
pub fn reconcile(input: &Input<'_>, draft: &Draft<'_>, pairing: &Pairing<'_>) -> Report {
    let carry = carry::Carry::new(input.old, draft, pairing);
    let chapters = chapters::changes(input, &carry.new, pairing);
    let numbering = chapters::numbering(input.new_chapters);
    let comments = comments::fates(&carry, input.digest);
    let (responses, revisions, held) = carry.settle(input.held, &comments, input.digest);
    Report {
        chapters,
        numbering,
        comments,
        revisions,
        pending_revisions: draft.pending_revisions().to_vec(),
        responses,
        held,
    }
}
