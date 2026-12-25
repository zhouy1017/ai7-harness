//! 服务状态。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SystemStatus {
    pub service_version: String,
    /// 这个版本的本社库是第几版格式。
    pub library_format: u32,
    pub data: DataState,
}

/// 本机的数据能不能用了。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum DataState {
    /// 正在打开，或者正在换成新格式。
    Preparing,
    Ready,
    /// 打不开。为什么，看任何一个读操作返回的错误。
    Unavailable,
}
