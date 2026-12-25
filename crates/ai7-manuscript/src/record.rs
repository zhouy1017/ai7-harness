//! 记录怎么读、怎么分页、怎么拦住过期的写入。标记包也用这一套。
//!
//! 一页里有一条读不出来，只少这一条，并说出是哪一条；别的照常。

use std::fmt;

use ai7_protocol::{
    error::{EditStale, ErrorKind, PositionProblem, ServiceError, StorageFailed},
    message::{Area, DataVersion},
};
use ai7_store::{
    queue::{Write, version},
    unreadable,
};
use ai7_text::PositionError;
use rusqlite::{Row, Rows};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;

/// 一页最多多少条、多少字节文字。先到哪个算哪个，但至少有一条。初值，待测。
pub const PAGE: usize = 200;
const PAGE_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page<T> {
    pub items: Vec<T>,
    /// 这一页里读不出来的，只有编号。
    pub unreadable: Vec<String>,
    /// 后面还有。拿它取下一页。
    pub next: Option<Cursor>,
}

/// 取到了哪里。内容只有给出它的那个查询看得懂。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Cursor(String);

impl Cursor {
    /// 从哪里接着取。没有给，就从 `start`。
    pub fn or<K: DeserializeOwned>(after: Option<&Self>, start: K) -> Result<K, ServiceError> {
        after.map_or(Ok(start), |cursor| json(&cursor.0))
    }
}

/// 一次多取一条，才知道后面还有没有。
pub const FETCH: i64 = PAGE as i64 + 1;

/// 把查到的收成一页。每行第一列要是编号；`key` 是接着取时要用的，按查询的先后递进。
pub fn page<T, K: Serialize>(
    mut rows: Rows<'_>,
    read: impl Fn(&Row<'_>) -> Result<T, ServiceError>,
    key: impl Fn(&Row<'_>) -> rusqlite::Result<K>,
    bytes: impl Fn(&T) -> usize,
) -> Result<Page<T>, ServiceError> {
    let mut page = Page {
        items: Vec::new(),
        unreadable: Vec::new(),
        next: None,
    };
    let (mut last, mut size) = (None, 0);
    while let Some(row) = rows.next().map_err(unreadable)? {
        let one = read(row);
        size += one.as_ref().map_or(0, &bytes);
        let taken = page.items.len() + page.unreadable.len();
        if taken == PAGE || (size > PAGE_BYTES && taken > 0) {
            page.next = last.map(|key| {
                Cursor(serde_json::to_string::<K>(&key).expect("排序用的值都能写成 JSON"))
            });
            break;
        }
        match one {
            Ok(one) => page.items.push(one),
            Err(_) => page.unreadable.push(row.get(0).unwrap_or_default()),
        }
        last = Some(key(row).map_err(unreadable)?);
    }
    Ok(page)
}

/// 没有内容的枚举，在库里的写法和它的 serde 名字一样。
pub fn name(value: &impl Serialize) -> String {
    match serde_json::to_value(value) {
        Ok(Value::String(name)) => name,
        _ => unreachable!("只给没有内容的枚举用"),
    }
}

pub fn named<T: DeserializeOwned>(name: &str) -> Result<T, ServiceError> {
    serde_json::from_value(Value::String(name.to_owned())).map_err(|_| corrupt())
}

pub fn json<T: DeserializeOwned>(text: &str) -> Result<T, ServiceError> {
    serde_json::from_str(text).map_err(|_| corrupt())
}

/// 这一行的 JSON 是第几版写法。比认得的新，就不能猜着读。
pub fn known_format(format: i64) -> Result<(), ServiceError> {
    if format == 1 { Ok(()) } else { Err(corrupt()) }
}

pub fn corrupt() -> ServiceError {
    ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
}

/// 调用方给的东西用不上，什么也没有写。`why` 是固定的说明，不能带稿件文字。
pub fn refused(why: impl fmt::Display) -> ServiceError {
    ServiceError {
        detail: Some(why.to_string()),
        ..ErrorKind::StorageFailed(StorageFailed::NothingWritten).into()
    }
}

/// 写以前先核对：这个分区还是调用方看到的那一版。不是就报冲突，不覆盖。
pub fn expect(write: &Write<'_>, area: Area, base: DataVersion) -> Result<(), ServiceError> {
    let current = version(write, None, area)?;
    if base == current {
        return Ok(());
    }
    Err(ErrorKind::EditStale(EditStale::TextChanged { base, current }).into())
}

pub fn position_problem(error: PositionError) -> PositionProblem {
    match error {
        PositionError::Reversed => PositionProblem::Reversed,
        PositionError::OutOfBounds => PositionProblem::OutOfBounds,
        PositionError::SplitsSurrogate => PositionProblem::SplitsSurrogate,
    }
}
