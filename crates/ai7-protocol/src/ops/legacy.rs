//! 从旧版导入。文件夹只出现在请求和应答里，不进错误和日志。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FindLegacy {
    /// 编辑指定的文件夹。不给就看旧版默认放数据的地方。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub folder: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LegacyFound {
    /// 有旧库的数据文件夹。没找到是空的。
    pub found: Option<String>,
    /// 上次没导完的是哪个文件夹：可以接着导。
    pub unfinished: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct LegacyFolder {
    pub folder: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LegacyLine {
    /// 旧表名。
    pub table: String,
    /// 会带的说是什么，不带的说为什么。
    pub what: String,
    /// 空的是不许诺条数。
    pub count: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LegacyPreview {
    pub revision: i64,
    pub books: u64,
    pub manuscripts: u64,
    pub marks: u64,
    /// 新库里已经有的书，这次不动。
    pub books_present: u64,
    /// 在新版里删掉了的书，这次不再建。
    pub books_deleted: u64,
    pub needed_bytes: u64,
    pub enough_room: bool,
    pub coming: Vec<LegacyLine>,
    pub staying: Vec<LegacyLine>,
}

/// 原因到条数。
pub type LegacyReasons = BTreeMap<String, u64>;

/// 一类旧数据各去了哪里。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LegacyCategory {
    pub table: String,
    pub stage: String,
    pub action: String,
    pub what: String,
    pub total: u64,
    pub imported: u64,
    pub merged: u64,
    pub rebuilt: u64,
    /// 以前带过来、旧版后来删掉或改过的。
    pub gone: u64,
    /// 留在原件里的，为什么。
    pub kept: LegacyReasons,
    /// 带不过来的，为什么。
    pub unmapped: LegacyReasons,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LegacyReport {
    pub source: String,
    pub revision: i64,
    pub categories: Vec<LegacyCategory>,
    /// 要告诉编辑的事，带次数。
    pub notes: LegacyReasons,
}
