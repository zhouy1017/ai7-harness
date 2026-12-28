//! 请求、应答、事件、取消。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::ServiceError,
    fixed::named,
    handshake::{Heartbeat, Hello, Refused, Welcome},
    ids::{BookId, FileToken, OperationId, RequestId, ServiceEpoch, WriteId},
    operation::Operation,
    ops::{
        ActData, ActOp, ReadData, ReadOp, WriteOp, clients::OperationOutput, tasks::TaskSummary,
        workspace::TalkPiece,
    },
};

/// 客户端发给服务的消息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMessage {
    Hello(Hello),
    Ping(Heartbeat),
    Request(ServiceRequest),
    Cancel(Cancel),
}

/// 服务从壳那里收到的：转发页面的，加上只有壳能说的。
///
/// 两样分成两个类型：壳按 [`ClientMessage`] 认页面发来的话，认不出 `file`，也就转不出去，
/// 页面没法自己把一条路径说成是编辑选的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ShellMessage {
    Page(ClientMessage),
    Own(OwnMessage),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum OwnMessage {
    /// 编辑在系统对话框里选好了一个文件。
    File(FileGrant),
}

/// 把一个文件令牌对上路径。用它办成一件事以后就作废，没办成的可以再来。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FileGrant {
    pub token: FileToken,
    pub path: String,
    pub access: FileAccess,
}

/// 选来读的不能拿去写。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileAccess {
    Read,
    Write,
}

/// 服务发给客户端的消息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    Welcome(Welcome),
    Refused(Refused),
    Pong(Heartbeat),
    Response(ServiceResponse),
    Event(ServiceEvent),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ServiceRequest {
    pub id: RequestId,
    /// 时限。超时只取消这一个请求。
    pub timeout_ms: u32,
    pub call: Call,
}

/// 读、写、办事分道处理。写入一定带写入标识。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum Call {
    Read {
        op: ReadOp,
        /// 手里数据的版本号。没变就只回 `Unchanged`。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        known: Option<DataVersion>,
    },
    Write {
        op: WriteOp,
        write_id: WriteId,
    },
    /// 见 [`ActOp`]。`timeout_ms` 不管它：要停就发取消。
    Act {
        op: ActOp,
        /// 永远不带。办事没有“手里的版本”，写在这里只为前端按方式分开时类型对得上。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        known: Option<Never>,
    },
}

/// 没有任何值的类型。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub enum Never {}

impl Call {
    /// 操作的名字。日志和退出记录里只写它，不写参数。
    pub fn name(&self) -> &'static str {
        match self {
            Self::Read { op, .. } => op.name(),
            Self::Write { op, .. } => op.name(),
            Self::Act { op, .. } => op.name(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Cancel {
    pub target: CancelTarget,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", content = "id", rename_all = "snake_case")]
pub enum CancelTarget {
    Request(RequestId),
    Operation(OperationId),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ServiceResponse {
    pub id: RequestId,
    pub outcome: Outcome,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Outcome {
    /// 读到了数据。
    Read {
        data: ReadData,
        version: DataVersion,
    },
    /// 手里的数据就是最新的。
    Unchanged {
        version: DataVersion,
    },
    /// 已经写稳。
    Written {
        receipt: WriteReceipt,
    },
    /// 事办完了。
    Done {
        data: ActData,
    },
    Failed {
        error: ServiceError,
    },
}

/// 写入的回执，与业务数据在同一个事务里存下。同一个写入标识再来，原样返回它。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct WriteReceipt {
    pub write_id: WriteId,
    /// 受影响的分区和它们的新版本号。
    pub changed: Vec<PartitionVersion>,
}

/// 数据分区的版本号，每次写入加一。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(transparent)]
pub struct DataVersion(pub u64);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct PartitionVersion {
    /// 哪本书的。空的是本社共用的。
    pub book: Option<BookId>,
    pub area: Area,
    pub version: DataVersion,
}

named! {
    /// 数据按什么分区。书目和设置只有本社一份；规则、任务、资料、技能和学习本社和每本书各有一份，
    /// 其余每本书一份。
    ///
    /// 恢复和合并按 `ALL` 把每个分区的版本号都往前推，所以加一个分区不用另外登记。
    Area {
        /// 正文与结构。
        Text,
        /// 标记与处置。
        Marks,
        /// 稿次与版本。
        Versions,
        /// 规则、本书简报和审阅标准。
        Rules,
        /// 书目、书系和人物。
        Catalog,
        /// 任务。本社的那一份是各本书任务的摘要，照书库重算得出来。
        Tasks,
        /// 发现与覆盖，连同改这段的草稿和提问的回答。
        Findings,
        /// 文档。
        Documents,
        /// 设置：账号、三档、审阅方案、评估方案、搜索服务和几个开关。
        Settings,
        /// 资料、规范文件和范例。
        Materials,
        /// 技能的草稿、各版和启用。
        Skills,
        /// 规则建议、习惯、对照和升级卡。
        Learning,
        /// 工作区的对话、工作文件和修改建议。
        Talks,
    }
}

impl Area {
    /// 每本书自己有没有这一份。以后加的不写明就算有：多通知一次只是多核对一次，漏了会拿旧的当新的。
    pub const fn in_book(self) -> bool {
        !matches!(self, Self::Catalog | Self::Settings)
    }
}

/// 服务推给前端的事件。代号不同的丢掉；序号不连续说明漏了，要重新读数据。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ServiceEvent {
    pub epoch: ServiceEpoch,
    /// 在同一个进程代号里从 1 起，每条加一。
    pub seq: u64,
    pub body: EventBody,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum EventBody {
    /// 某个分区变了，前端按需再读。
    DataChanged(PartitionVersion),
    /// 长操作的进度或状态变了。
    Operation(Operation),
    /// 一个任务的进度或状态变了，带着它现在的样子。和“数据变化”分开：做得快的时候一秒几条，
    /// 不必为它重读清单。清单里增减了任务、换了组，另有“任务”分区的数据变化。
    Task(TaskSummary),
    /// 安装、登录官方客户端时，它说的一行，遮过的。漏了几行不碍事，结果看那一次操作的回话。
    Output(OperationOutput),
    /// 工作区里 AI7 边写边推的一截。不算数，写完以“工作区”分区里读到的为准。
    Talk(TalkPiece),
}
