//! 存储：单写队列、迁移、来历、建书、换库、跨库补投、丢写。
//!
//! 强杀和丢写各留一个代表在这里，逐个断点的在 `tests/extended/store/`，两边用同一份代码。

mod books;
mod bypass;
mod carry;
mod full_text;
mod history;
mod house;
mod kill;
mod listing;
mod lossy;
mod merge;
mod migrations;
mod paths;
mod plans;
mod queue;
mod relay;
mod replace;
mod revoked;
pub mod rows;
mod runs;
mod stage_four;
mod tables;
mod upgrades;
mod values;
mod versions;

use std::sync::Arc;

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{BookId, ManuscriptId, ParagraphId},
};
use ai7_store::{
    not_written,
    queue::{DataDir, Store, Write},
    shelf::Shelf,
};
use rusqlite::params;

/// 一个数据目录和里面的一本书，写了几段字。
struct Fixture {
    shelf: Shelf,
    book: Arc<Store>,
    id: BookId,
    paragraphs: Vec<ParagraphId>,
}

impl Fixture {
    fn new(texts: &[&str]) -> Self {
        let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
        let shelf = Shelf::open(dir, |_| Ok(()));
        let id = BookId::random();
        let paragraphs: Vec<_> = texts.iter().map(|_| ParagraphId::random()).collect();
        make_book(&shelf, id, None, |write| {
            fill(write, id, texts, &paragraphs)
        })
        .unwrap();
        Self {
            book: shelf.book(id),
            shelf,
            id,
            paragraphs,
        }
    }

    /// 在书库里执行一句，等它写稳。
    fn sql(&self, sql: &str) -> Result<(), ServiceError> {
        let sql = sql.to_owned();
        self.book
            .run(move |write| write.execute_batch(&sql).map_err(not_written))
    }

    fn one<T: rusqlite::types::FromSql>(&self, sql: &str) -> T {
        one(&self.book, sql)
    }
}

/// 从一个库里读一个值。
fn one<T: rusqlite::types::FromSql>(store: &Store, sql: &str) -> T {
    let reader = store.read().unwrap();
    reader.query_row(sql, [], |row| row.get(0)).unwrap()
}

/// 按正式的次序建一本书。
fn make_book(
    shelf: &Shelf,
    book: BookId,
    original: Option<&std::path::Path>,
    fill: impl FnOnce(&mut Write<'_>) -> Result<(), ServiceError>,
) -> Result<(), ServiceError> {
    shelf.create_book(
        book,
        original,
        move |write| register(write, book),
        fill,
        &mut |_| {},
    )
}

fn register(write: &mut Write<'_>, book: BookId) -> Result<(), ServiceError> {
    write
        .execute(
            "INSERT INTO books (id, manuscript, title) VALUES (?1, ?2, '自拟')",
            params![book.to_string(), ManuscriptId::random().to_string()],
        )
        .map(drop)
        .map_err(not_written)
}

fn fill(
    write: &mut Write<'_>,
    book: BookId,
    texts: &[&str],
    paragraphs: &[ParagraphId],
) -> Result<(), ServiceError> {
    write
        .execute(
            "INSERT INTO manuscripts (id, book) VALUES ('稿', ?1)",
            [book.to_string()],
        )
        .map_err(not_written)?;
    for (place, (text, id)) in texts.iter().zip(paragraphs).enumerate() {
        write
            .execute(
                "INSERT INTO paragraphs (id, manuscript, place, text) VALUES (?1, '稿', ?2, ?3)",
                params![id.to_string(), place as i64, text],
            )
            .map_err(not_written)?;
    }
    Ok(())
}

fn failure() -> ServiceError {
    ErrorKind::StorageFailed(StorageFailed::NothingWritten).into()
}
