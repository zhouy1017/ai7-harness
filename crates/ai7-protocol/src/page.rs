//! 分页。列表一律一页一页取。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// 取到了哪里。内容只有给出它的那个操作看得懂，前端原样交回来取下一页。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(transparent)]
pub struct Cursor(pub String);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Page<T> {
    pub items: Vec<T>,
    /// 这一页里读不出来的，只有编号。别的照常。
    pub unreadable: Vec<String>,
    /// 后面还有。拿它取下一页。
    pub next: Option<Cursor>,
}
