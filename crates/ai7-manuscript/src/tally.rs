//! 书目上的字数、段数、第几稿和最近处理时间。
//!
//! 正文在书库，这几个数在本社库，所以是一件跨库的事：[`post`] 在书库里数好、记下，由补投送去
//! [`apply`]。什么时候做由服务定，不能每次保存都做。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ids::{BookId, ManuscriptId},
    message::{Area, DataVersion},
};
use ai7_store::{
    not_written, parse,
    queue::{DataDir, Target, Write, version},
    relay::Event,
    unreadable,
};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::record::json;

/// 这件事在 `outbox` 里的名字。
pub const COUNTED: &str = "book.counted";

#[derive(Serialize, Deserialize)]
struct Counted {
    book: BookId,
    characters: i64,
    paragraphs: i64,
    /// 现在是第几稿。没有收过稿的是空的；旧版留下没送完的那几件里没有这一项。
    #[serde(default)]
    round: Option<u32>,
    /// 数的是正文的哪一版。
    text: DataVersion,
    /// 最近一次写这本书是什么时候。
    at: Option<i64>,
}

const COUNTED_AT: &str =
    "SELECT manuscript, counted_at, round FROM books WHERE id = ?1 AND state = 'ready'";
const ROUND: &str = "SELECT max(number) FROM rounds WHERE manuscript = ?1";

/// 书目上的字数或者第几稿旧了的话，要重新数哪部稿件。书目里没有这本书，就不用管。
///
/// 收稿、删稿次不一定动正文，所以稿次另外比。
pub fn due(
    library: &Connection,
    store: &Connection,
    book: BookId,
) -> Result<Option<ManuscriptId>, ServiceError> {
    let found: Option<(String, Option<i64>, Option<u32>)> = library
        .query_row(COUNTED_AT, [book.to_string()], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .optional()
        .map_err(unreadable)?;
    let Some((manuscript, counted, listed)) = found else {
        return Ok(None);
    };
    let text = version(store, book, Area::Text)?;
    if counted == Some(text.0 as i64) && listed == round(store, &manuscript)? {
        return Ok(None);
    }
    parse(&manuscript).map(Some)
}

fn round(store: &Connection, manuscript: &str) -> Result<Option<u32>, ServiceError> {
    store
        .query_row(ROUND, [manuscript], |row| row.get(0))
        .map_err(unreadable)
}

const COUNT: &str = "SELECT coalesce(sum(length(text)), 0), count(*) FROM paragraphs
     WHERE manuscript = ?1 AND part = 'body'";
const LAST_WRITE: &str = "SELECT max(at) FROM writes";

/// 在书库里数一遍，记下要送去本社库的结果。
pub fn post(
    write: &mut Write<'_>,
    book: BookId,
    manuscript: ManuscriptId,
) -> Result<(), ServiceError> {
    let (characters, paragraphs) = write
        .query_row(COUNT, [manuscript.to_string()], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(unreadable)?;
    let at = write
        .query_row(LAST_WRITE, [], |row| row.get(0))
        .map_err(unreadable)?;
    let counted = Counted {
        book,
        characters,
        paragraphs,
        round: round(write, &manuscript.to_string())?,
        text: version(write, book, Area::Text)?,
        at,
    };
    write.post(Target::Library, COUNTED, &counted).map(drop)
}

/// 在本社库里记下送来的结果。
pub fn apply(write: &mut Write<'_>, event: &Event) -> Result<(), ServiceError> {
    let counted: Counted = json(&event.body)?;
    write
        .execute(
            "UPDATE books SET characters = ?2, paragraphs = ?3, counted_at = ?4, round = ?6,
                    touched_at = max(touched_at, coalesce(?5, touched_at))
             WHERE id = ?1",
            params![
                counted.book.to_string(),
                counted.characters,
                counted.paragraphs,
                counted.text.0 as i64,
                counted.at,
                counted.round
            ],
        )
        .map_err(not_written)?;
    write.touch(None, Area::Catalog)
}

/// 编辑打开了这本书，写本社库。只用来排书目，不算书目变了，所以不动分区版本，丢了也不要紧。
pub fn opened(write: &mut Write<'_>, book: BookId) -> Result<(), ServiceError> {
    write
        .execute(
            "UPDATE books SET touched_at = max(touched_at, unixepoch()) WHERE id = ?1",
            [book.to_string()],
        )
        .map(drop)
        .map_err(not_written)
}

const READY: &str = "SELECT id FROM books WHERE state = 'ready'";
const WAITING: &str = "SELECT EXISTS (
         SELECT 1 FROM outbox WHERE target = 'library' AND delivered_at IS NULL)";

/// 开机时用：哪些书还有事没有送到本社库。`unclean` 是上次没有关好的，不看里面，都算有。
///
/// 只看一眼，不正式打开：几百本书一本本打开太慢，旧格式的还要先升级。看不了的也算有，正式打开时会说为什么。
/// 只能在还没有人用书的时候叫。
pub fn undelivered(
    dir: &DataDir,
    library: &Connection,
    unclean: &[BookId],
) -> Result<Vec<BookId>, ServiceError> {
    let mut query = library.prepare(READY).map_err(unreadable)?;
    let ready = query
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(unreadable)?;
    let mut found = Vec::new();
    for book in ready {
        // 编号坏了的这一行打不开，不影响别的书。
        let Ok(book) = parse(&book.map_err(unreadable)?) else {
            continue;
        };
        if unclean.contains(&book) || peek(&dir.book(book)).unwrap_or(true) {
            found.push(book);
        }
    }
    Ok(found)
}

/// 关好了的库只有一个文件，按“不会再变”来读：不上锁，也不在旁边留下日志文件。
fn peek(path: &Path) -> rusqlite::Result<bool> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY
        | OpenFlags::SQLITE_OPEN_NO_MUTEX
        | OpenFlags::SQLITE_OPEN_URI;
    Connection::open_with_flags(uri(path), flags)?.query_row(WAITING, [], |row| row.get(0))
}

fn uri(path: &Path) -> String {
    let mut path = path.to_string_lossy().into_owned();
    if cfg!(windows) {
        path = path.replace('\\', "/");
    }
    // 盘符前面要再加一条斜杠。
    let mut uri = String::from(if path.starts_with('/') {
        "file://"
    } else {
        "file:///"
    });
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"/:-._~".contains(&byte) {
            uri.push(byte.into());
        } else {
            uri.push_str(&format!("%{byte:02X}"));
        }
    }
    uri + "?immutable=1"
}

#[cfg(test)]
pub(crate) const LIBRARY_QUERIES: &[&str] = &[COUNTED_AT, READY];
#[cfg(test)]
pub(crate) const BOOK_QUERIES: &[&str] = &[COUNT, ROUND, LAST_WRITE, WAITING];
