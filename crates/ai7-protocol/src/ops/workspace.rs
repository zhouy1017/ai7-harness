//! 工作区：对话、做过的每一步、七个目录、等同意的修改建议。每本书一份，归“工作区”分区。
//!
//! 说一句话是一个任务，见 [`TaskRequest::Converse`](super::tasks::TaskRequest::Converse)。边写边推的字
//! 用 [`EventBody::Talk`](crate::message::EventBody::Talk)，不算数，以这里读到的为准。
//! 不直接改稿：建议编辑同意了才变成标记，接受还是在标记上做。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    settings::Route,
    tasks::{SentContent, TierRoute},
};
use crate::{
    fixed::named,
    ids::{
        ConversationId, DocumentId, FindingId, ManuscriptId, MarkId, ProposalId, TaskId, TurnId,
    },
    message::DataVersion,
    page::Cursor,
    work::{
        order::{GapWhy, OrderKey},
        standard::Quoted,
    },
};

/// 取一页对话，新动过的在前。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadConversations {
    pub manuscript: ManuscriptId,
    /// 真的是收起来的，假的是还开着的。
    pub archived: bool,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Conversation {
    pub id: ConversationId,
    pub title: String,
    pub archived: bool,
    /// 正在做的那一句。有的时候不收新的一句，可以补充要求。
    pub running: Option<TaskId>,
    /// 等编辑看的：修改建议几条，要不要联网的问题几个。
    pub proposals: u32,
    pub questions: u32,
    pub changed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeConversation {
    pub manuscript: ManuscriptId,
    pub conversation: ConversationId,
    pub change: ConversationChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ConversationChange {
    /// 新开一段。同一个号再来一次只有一段。
    Open {
        title: String,
    },
    Rename {
        title: String,
    },
    /// 收起来，或者重新打开。内容都在。
    Archive {
        on: bool,
    },
}

/// 一段对话，新的在前，往回翻，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadTurns {
    pub manuscript: ManuscriptId,
    pub conversation: ConversationId,
    pub after: Option<Cursor>,
}

named! {
    /// 谁说的。
    Speaker {
        Editor,
        Ai7,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Turn {
    pub id: TurnId,
    pub by: Speaker,
    pub task: Option<TaskId>,
    pub body: TurnBody,
    pub at: i64,
}

named! {
    /// 一步做的是什么。
    StepTool {
        /// 读材料。
        Read,
        /// 在稿件里找。
        SearchBook,
        /// 在资料库里找。
        SearchMaterials,
        /// 联网找。
        SearchWeb,
        /// 派一件活出去。
        Dispatch,
        /// 写一份文档。
        WriteDocument,
        /// 写工作文件。
        WriteFile,
        /// 提修改建议。
        Propose,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum TurnBody {
    /// 说的话。
    Said { text: String },
    /// 做的一步，和它的结果，一句话。档案只写读了哪一部分，不写内容。
    Step {
        tool: StepTool,
        says: String,
        /// 派出去的那个任务。
        task: Option<TaskId>,
        why: Option<GapWhy>,
    },
    /// 写成的文档，点开就是那一版。
    Document {
        document: DocumentId,
        version: u32,
        title: String,
    },
    /// 找到的都进了发现，这里只写几条。
    Findings { task: TaskId, found: u32 },
    /// 一组修改建议，等编辑同意。
    Proposals { batch: TurnId, count: u32 },
    /// 读了外来的文字以后冒出来的问题，编辑确认了才联网查。
    Questions { questions: Vec<WebQuestion> },
    /// 总管排好的新工单。确认只对本轮这批有效，换了内容或收件方必须重新请示。
    ConfirmOrders {
        orders: Vec<OrderKey>,
        summary: String,
        sending: Vec<SentContent>,
        routes: Vec<TierRoute>,
        others: Vec<Route>,
        confirmed: bool,
    },
    /// 停下了。
    Stopped { why: Option<GapWhy> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct WebQuestion {
    pub text: String,
    /// 空的是编辑还没有说。
    pub allowed: Option<bool>,
}

/// 编辑说“可以开始”。服务核实对话、任务、轮和工单仍匹配。不能替代联网或重发确认。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ConfirmOrders {
    pub manuscript: ManuscriptId,
    pub conversation: ConversationId,
    pub task: TaskId,
    pub turn: TurnId,
    /// 空的照本轮展示的线路。改选限于本轮列出的备选，只管这批工单。
    pub routes: Vec<TierRoute>,
}

/// 边写边推的一截。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct TalkPiece {
    pub manuscript: ManuscriptId,
    pub conversation: ConversationId,
    pub task: TaskId,
    /// 从第几个字起，按 UTF-16 数。对不上就等写完再读。
    pub from: u32,
    pub text: String,
}

/// 一组问题一起答。没有同意的不查。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AllowSearch {
    pub manuscript: ManuscriptId,
    pub conversation: ConversationId,
    pub turn: TurnId,
    /// 同意查哪几个，照原文写。
    pub allowed: Vec<String>,
}

named! {
    /// 这本书的材料，分七个目录。
    WorkFolder {
        /// 稿件。只能读，改只能提建议。
        Manuscript,
        /// 档案。只能读。
        Archive,
        /// 规则和字表。只能读。
        Rules,
        /// 资料。只能读。
        Materials,
        /// 发现和标记。
        Findings,
        /// 文档。
        Documents,
        /// 工作文件。
        WorkFiles,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadFolders {
    pub manuscript: ManuscriptId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FolderNow {
    pub folder: WorkFolder,
    pub items: u32,
    /// AI7 能不能往里写。
    pub writable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadWorkFiles {
    pub manuscript: ManuscriptId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct WorkFile {
    pub conversation: ConversationId,
    /// 这段对话里的名字。
    pub path: String,
    pub characters: u32,
    /// 里面有外来的文字。
    pub foreign: bool,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadWorkFile {
    pub manuscript: ManuscriptId,
    pub conversation: ConversationId,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct WorkFileText {
    pub file: WorkFile,
    pub text: String,
}

named! {
    /// 一条修改建议怎样了。
    ProposalFate {
        /// 等编辑看。
        Waiting,
        /// 同意了，成了稿件上的标记。
        Agreed,
        /// 不要。
        Dropped,
        /// 那段原文后来改过，这一条用不上了。
        Stale,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadProposals {
    pub manuscript: ManuscriptId,
    pub conversation: ConversationId,
    /// 只要这一组。空的是这段对话的全部。
    pub batch: Option<TurnId>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Proposal {
    pub id: ProposalId,
    pub batch: TurnId,
    /// 位置和原文，程序回稿件逐字核过。
    pub seen: Quoted,
    /// 建议改成什么。空的是只提意见。
    pub becomes: Option<String>,
    pub reason: String,
    /// 依据。空的要标“未核实”。
    pub basis: Option<String>,
    pub finding: Option<FindingId>,
    pub fate: ProposalFate,
    pub mark: Option<MarkId>,
}

/// 同意或者不要。同意的落成稿件上的标记，接受还是在标记上做。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SettleProposals {
    pub manuscript: ManuscriptId,
    /// 改之前看到的“标记与处置”分区版本。
    pub base: DataVersion,
    pub agreed: Vec<ProposalId>,
    pub dropped: Vec<ProposalId>,
}
