//! 不属于哪本书的活（译本社的资料、转技能、整理字表、跨书归纳）记在这一本里：编号固定、正文空着的一本书。
//!
//! 它是一个真的书库文件，任务、外发、防重、备份、恢复都照别的书一样走。`books` 里它那一行的状态是 `house`，
//! 不是 `ready`，所以书目、计数和合并的清单里都没有它。时间写死，两台电脑各建的一本一字不差，合并时就是同一本。

use std::sync::{Arc, PoisonError};

use ai7_protocol::{
    error::ServiceError,
    ids::{BookId, ManuscriptId, RoundId, VersionId},
};
use rusqlite::{OptionalExtension, params};

use crate::{
    not_written,
    queue::{Store, Write},
    shelf::{Making, Shelf, publish},
    unreadable,
};

/// 说到它时叫什么。
pub(crate) const TITLE: &str = "本社";

/// 本社那一本的书库。第一次用到时才建，写稳了才返回。
pub fn open(shelf: &Shelf) -> Result<Arc<Store>, ServiceError> {
    open_watched(shelf, &mut |_| {})
}

/// 同 [`open`]，建到哪一步告诉 `on`。
pub fn open_watched(shelf: &Shelf, on: &mut dyn FnMut(Making)) -> Result<Arc<Store>, ServiceError> {
    // 两处同时头一次用到，只建一次。
    let _one = shelf.house.lock().unwrap_or_else(PoisonError::into_inner);
    let id = BookId::HOUSE.to_string();
    let state: Option<String> = shelf
        .library()
        .read()?
        .query_row("SELECT state FROM books WHERE id = ?1", [&id], |row| {
            row.get(0)
        })
        .optional()
        .map_err(unreadable)?;
    match state.as_deref() {
        Some("house") => {}
        // 文件在，本社库却没有登记它：里面发过什么、做过什么都还算数，登记上接着用，不能盖掉重来。
        None if shelf.dir().book(BookId::HOUSE).exists() => {
            shelf.library().run(|write| {
                register(write)?;
                publish(write, BookId::HOUSE)
            })?;
        }
        _ => shelf.create_book(BookId::HOUSE, None, register, fill, on)?,
    }
    let house = shelf.book(BookId::HOUSE);
    house.opened()?;
    Ok(house)
}

fn register(write: &mut Write<'_>) -> Result<(), ServiceError> {
    write
        .execute(
            "INSERT INTO books (id, manuscript, title, touched_at, created_at) VALUES (?1, ?2, ?3, 0, 0)",
            params![
                BookId::HOUSE.to_string(),
                ManuscriptId::HOUSE.to_string(),
                TITLE
            ],
        )
        .map(drop)
        .map_err(not_written)
}

/// 任务要对着一个版本、一个稿次记，所以各有一个，里面是空的。
fn fill(write: &mut Write<'_>) -> Result<(), ServiceError> {
    let [manuscript, version, round] = [
        ManuscriptId::HOUSE.to_string(),
        VersionId::HOUSE.to_string(),
        RoundId::HOUSE.to_string(),
    ];
    write
        .execute(
            "INSERT INTO manuscripts (id, book, created_at) VALUES (?1, ?2, 0)",
            params![manuscript, BookId::HOUSE.to_string()],
        )
        .and_then(|_| {
            write.execute(
                "INSERT INTO versions (id, manuscript, kind, name, round, characters, paragraphs, created_at)
                 VALUES (?1, ?2, 'received', ?3, ?4, 0, 0, 0)",
                params![version, manuscript, TITLE, round],
            )
        })
        .and_then(|_| {
            write.execute(
                "INSERT INTO rounds (id, manuscript, number, content, received_at)
                 VALUES (?1, ?2, 1, ?3, 0)",
                params![round, manuscript, version],
            )
        })
        .map(drop)
        .map_err(not_written)
}
