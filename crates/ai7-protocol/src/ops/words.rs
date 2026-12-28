//! 字表：自带的四张和本社自己的。都在本社库，归“规则和本书简报”分区。
//!
//! 导入分三步：读文件出草稿，看过草稿，确认成一版。规整的表格在本机就读得准；不规整的可以请模型整理，
//! 那是一个任务，见 [`TaskRequest::ArrangeWords`](super::tasks::TaskRequest::ArrangeWords)。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::norms::NotRead;
use crate::{
    fixed::named,
    ids::{FileToken, WordListId},
    message::DataVersion,
    page::Cursor,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct WordList {
    pub id: WordListId,
    pub name: String,
    /// 自带的。可以停用、改，也可以退回原样。
    pub built_in: bool,
    pub enabled: bool,
    /// 第几版。空的是还只有草稿。
    pub version: Option<u32>,
    pub entries: u32,
    /// 有一份草稿等着确认。
    pub draft: bool,
    pub at: i64,
}

/// 一张字表里的条目，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadWordEntries {
    pub list: WordListId,
    /// 空的是在用的那一版。
    pub version: Option<u32>,
    pub search: Option<String>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct WordEntry {
    /// 推荐写法。
    pub preferred: String,
    /// 不用的写法。
    pub variants: Vec<String>,
    /// 什么时候才算，空的是不分情形。
    pub condition: Option<String>,
    /// 依据。
    pub note: Option<String>,
    /// 每一处都要编辑自己看。
    pub ask: bool,
}

/// 读一份字表文件，出草稿。只在本机读。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OpenWordFile {
    /// 号见过的，是给那一张换新的一版。
    pub list: WordListId,
    pub name: String,
    pub file: FileToken,
}

named! {
    /// 文件里的一列是什么。
    ListColumn {
        /// 不用的写法。
        Wrong,
        /// 推荐的写法。
        Right,
        /// 说明。
        Note,
        /// 用不上。
        Unused,
        /// 拿不准，等编辑说。
        Unsure,
    }
}

named! {
    /// 一行为什么没有用上。
    RowTrouble {
        /// 没有推荐的写法。
        NoRight,
        /// 没有不用的写法。
        NoWrong,
        /// 两边一样。
        Same,
        /// 和前面的重了。
        Repeated,
        /// 看不出哪个对哪个错。
        Unclear,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadWordDraft {
    pub list: WordListId,
    pub after: Option<Cursor>,
}

/// 草稿：各列是什么、和现在这一版差在哪里，再逐行列出。没用上的行也在里面。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct WordDraft {
    pub list: WordListId,
    pub file_name: String,
    pub columns: Vec<ListColumn>,
    /// 有一列还拿不准，要编辑说，或者请模型整理。
    pub unsure: bool,
    /// 和在用的那一版比：加几条、去掉几条、改了几条。
    pub added: u32,
    pub removed: u32,
    pub changed: u32,
    /// 没用上的几行。
    pub unused: u32,
    pub not_read: Vec<NotRead>,
    pub rows: Vec<WordRow>,
    pub next: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct WordRow {
    /// 文件里的第几行，从 1 数。
    pub number: u32,
    /// 原样。
    pub cells: Vec<String>,
    /// 读成了什么。没用上的没有。
    pub entry: Option<WordEntry>,
    pub trouble: Option<RowTrouble>,
}

/// 编辑看过草稿，存成一版。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ConfirmWords {
    /// 改之前看到的“规则和本书简报”分区版本。
    pub base: DataVersion,
    pub list: WordListId,
    /// 各列是什么，照编辑最后定的。
    pub columns: Vec<ListColumn>,
    /// 编辑自己改过、补上的行。没有写的照草稿，草稿里没用上的不要。
    pub fixed: Vec<FixedRow>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FixedRow {
    pub number: u32,
    /// 空的是这一行不要。
    pub entry: Option<WordEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeWordList {
    pub base: DataVersion,
    pub list: WordListId,
    pub change: WordListChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum WordListChange {
    /// 新建一张空的，或者改名。
    Rename {
        name: String,
    },
    Enable {
        on: bool,
    },
    /// 加几条、改几条、去掉几条，另起一版。`remove` 写的是推荐写法。
    Edit {
        put: Vec<WordEntry>,
        remove: Vec<String>,
    },
    /// 自带的退回原样。
    Reset {},
    /// 草稿不要了。
    DropDraft {},
    /// 删除本社自己的一张。自带的删了可以用 `reset` 找回来。
    Remove {},
}
