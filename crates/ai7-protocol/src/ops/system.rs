//! 服务状态。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::ActData;
use crate::operation::Operation;

/// 任何时候都读得到，不经过库。应答里的版本号每有一点变化就加一。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SystemStatus {
    pub service_version: String,
    /// 这个版本的本社库是第几版格式。
    pub library_format: u32,
    pub data: DataState,
    /// 有几本书的文件在，书目里却没有它：别的书照常用，要跟编辑说一声。没有这样的书是空的。
    pub unlisted: Option<UnlistedBooks>,
    /// 正在做的长操作，和这个进程里最近结束的几个，按开始的先后。
    /// 页面刷新以后，进度、损坏的提示和没等到的回话都从这里补上。
    pub operations: Vec<OperationReport>,
}

/// 书目里没有列出来的书。没有动它们。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct UnlistedBooks {
    pub count: u32,
    /// 它们在哪个文件夹里。
    pub folder: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct OperationReport {
    pub operation: Operation,
    /// 办事办成了的结果，和当时的回话一样。
    pub result: Option<ActData>,
}

/// 本机的数据能不能用了。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum DataState {
    /// 正在打开，或者正在换成新格式。
    Preparing,
    Ready,
    /// 总库坏了，只能从备份恢复整个书库：只收 `backup.open`、整库的 `backup.restore` 和 `backup.close`。
    RestoreOnly,
    /// 打不开。为什么，看任何一个读操作返回的错误。
    Unavailable,
}
