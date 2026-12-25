//! 备份包：写和核对。路径只出现在请求里，不进错误和日志。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ids::BookId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BackupScope {
    Library,
    Book { book: BookId },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct WriteBackup {
    pub scope: BackupScope,
    /// 包写成哪个文件，已经有的换掉。
    pub to: String,
    /// 有书或原件坏了也照样备份其余的。编辑看过是哪几本、明确同意了才给真。
    pub back_up_damaged: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct VerifyBackup {
    pub package: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BackupBook {
    pub id: BookId,
    pub title: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum BackupWhy {
    /// 文件不在。
    Missing,
    /// 读不出来，或者根本不是这本书的。
    Unreadable,
    /// 原件内容变了。
    DigestMismatch,
    /// 内容损坏。
    Corrupt,
}

/// 一样坏了、带不上的东西。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "what", rename_all = "snake_case")]
pub enum BackupDamage {
    Book {
        book: BackupBook,
        why: BackupWhy,
    },
    /// 一份 Word 原件，和用着它的书。
    Original {
        books: Vec<BackupBook>,
        why: BackupWhy,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum BackupResult {
    /// 写好并读回核对过了。`missing` 不空说明缺着东西，包里记着。
    Written {
        books: u32,
        missing: Vec<BackupDamage>,
    },
    /// 有坏的，什么也没写。
    Damaged { missing: Vec<BackupDamage> },
}

/// 核对通过的一个包里有什么。通过只说明没有损坏。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct CheckedBackup {
    pub scope: BackupScope,
    /// Unix 秒。
    pub created_at: i64,
    pub books: Vec<BackupBook>,
    /// 做包时就坏了、没带上的。
    pub missing: Vec<BackupDamage>,
}
