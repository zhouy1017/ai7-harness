//! 稿件旁边的两样：改这段的草稿，和提问的回答。发起见 [`tasks`](super::tasks)。
//!
//! 都跟着书保存，换页、换书再回来还在。没有采用的草稿不算待处置的标记。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    fixed::named,
    ids::{
        AsideId, ChapterId, DecisionId, IntentId, ManuscriptId, MarkId, ParagraphId, RoundId,
        TaskId,
    },
    message::DataVersion,
    page::Cursor,
    position::Position,
    work::standard::Quoted,
};

named! {
    /// 哪一样。
    AsideKind {
        /// 改这段。
        Rewrite,
        /// 提问。
        Ask,
    }
}

/// 问的是什么。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "on", rename_all = "snake_case", deny_unknown_fields)]
pub enum AskAbout {
    /// 选中的文字。
    Selection {
        at: Position,
        /// 位置是按哪一版“正文与结构”给的。
        text: DataVersion,
    },
    /// 一条标记。
    Mark { mark: MarkId },
    /// 整本书。
    Book {},
}

/// 取一页，新的在前。应答里的版本号是“发现与覆盖”和“正文与结构”两个分区的版本之和：
/// 草稿对着的原文改了，它也变。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadAsides {
    pub manuscript: ManuscriptId,
    pub kind: AsideKind,
    /// 只要对着这一段的。空的是全书的。
    pub paragraph: Option<ParagraphId>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Aside {
    pub id: AsideId,
    pub task: TaskId,
    /// 选中的文字：当时的位置和原文。问标记、问整本书的没有。
    pub seen: Option<Quoted>,
    pub mark: Option<MarkId>,
    /// 编辑的要求或问题，原话。改写没有另外说要求的是空的。
    pub asked: Option<String>,
    pub content: AsideContent,
    /// 依据哪一稿，第几稿。
    pub round: RoundId,
    pub round_number: u32,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AsideContent {
    Rewrite {
        /// 模型写的改稿。
        text: String,
        reason: Option<String>,
        state: DraftState,
        /// 编辑动过笔的，见 [`SaveRewrite`]。没动过的空着；有就接着它改，不看上面那一份。
        edited: Option<EditedRewrite>,
    },
    Answer {
        text: String,
        /// 引到的稿件原文，都是程序取回来的。
        sources: Vec<AnswerSource>,
    },
}

/// 编辑在改稿上动到一半留下的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct EditedRewrite {
    pub text: String,
    /// 改过、还没有再发的要求。
    pub asked: Option<String>,
    /// 存过几次。下一次存带着它来，见 [`SaveRewrite`]。
    pub edits: u32,
}

/// 草稿现在能不能采用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum DraftState {
    /// 可以采用。`at` 是那段原文现在在哪里。
    Ready { at: Position },
    /// 对着的原文变了，置灰。原文恢复以后又能用。
    SourceChanged {},
    /// 采用了，成了这条标记。
    Adopted { mark: MarkId },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct AnswerSource {
    pub seen: Quoted,
    pub chapter: Option<ChapterId>,
}

/// 改稿动到一半的字和改过的要求，随时自动保存。稿件不变，也不算采用。原文变了、置灰了的也照样存。
///
/// 别处先存过就不存，编辑写的留在界面上，报 `DOCUMENT_REFUSED` 的 `moved`，和手改文档一样说：`current` 的
/// `version` 总是 1（改稿不分版），`edits` 是现在存过几次。采用过的报 `ASIDE_REFUSED` 的 `already_adopted`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveRewrite {
    pub manuscript: ManuscriptId,
    pub aside: AsideId,
    /// 看到的是存过几次的：[`EditedRewrite`] 的 `edits`，没有存过的写 0。
    pub base: u32,
    pub text: String,
    /// 没有写要求的空着。
    pub asked: Option<String>,
}

/// 采用一份改稿：换掉稿件里那一段文字，记成一条来自“改这段”、已接受的修改建议，算一步，可以撤销。
///
/// 服务先核一遍原文，变了就不写，报 `ASIDE_REFUSED` 的 `source_changed`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AdoptRewrite {
    pub manuscript: ManuscriptId,
    /// 看到的“正文与结构”分区版本。
    pub text: DataVersion,
    pub intent: IntentId,
    pub aside: AsideId,
    /// 新的标记和决定的号，由发起方定。
    pub mark: MarkId,
    pub decision: DecisionId,
    /// 真正写进稿件的文字。编辑在改稿上动过笔的，和草稿不同。
    pub words: String,
}

/// 丢弃一份没有采用的草稿，以后不再列出来。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DiscardAside {
    pub manuscript: ManuscriptId,
    pub aside: AsideId,
}
