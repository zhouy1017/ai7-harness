//! 书和稿件的增删改查。
//!
//! 书名、卷次这类书目信息在本社库，稿件在书库。读本社库的和读书库的，各在说明里写着。

use std::path::Path;

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::{BookId, ManuscriptId, SeriesId},
    message::{Area, DataVersion},
    ops::manuscript::{ManuscriptSummary, Paragraph, ParagraphPage, ReadParagraphs},
};
use ai7_store::{
    digest::Hash,
    not_written, parse,
    queue::{Write, version},
    shelf::Shelf,
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::{
    paragraphs,
    record::{self, Cursor, FETCH, Page, expect, known_format, name, named},
};

/// 一页最多多少段、多少字节文字。先到哪个算哪个，但至少有一段。
const PAGE_PARAGRAPHS: u32 = 200;
const PAGE_BYTES: usize = 1024 * 1024;

/// 书目上编辑能改的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BookInfo {
    pub id: BookId,
    pub title: String,
    /// 出版社自己编的书号，不是 ISBN。
    pub number: Option<String>,
    pub series: Option<SeriesId>,
    pub volume: Option<u32>,
    pub stage: Option<Stage>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    Editing,
    Published,
}

/// 书目里的一本书。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Book {
    pub info: BookInfo,
    pub manuscript: ManuscriptId,
    /// 正文的字数和段数，离开这本书或者停手一阵后才更新，见 [`crate::tally`]。
    pub characters: Option<u32>,
    pub paragraphs: Option<u32>,
    /// 最近处理时间，Unix 秒。
    pub touched_at: i64,
    pub created_at: i64,
}

/// 要建的一本书。编号由调用方定。
pub struct NewBook<'a> {
    pub info: BookInfo,
    pub manuscript: ManuscriptId,
    /// 正文、脚注和分章，各按先后。
    pub paragraphs: &'a [paragraphs::Paragraph],
    /// Word 原件。
    pub original: Option<&'a Path>,
}

/// 用几段文字新建一本书和它的一部稿件。写稳了才返回。
pub fn create(
    shelf: &Shelf,
    title: &str,
    paragraphs: &[String],
) -> Result<ManuscriptId, ServiceError> {
    let manuscript = ManuscriptId::random();
    let paragraphs: Vec<_> = paragraphs.iter().map(paragraphs::Paragraph::body).collect();
    let book = NewBook {
        info: BookInfo {
            id: BookId::random(),
            title: title.to_owned(),
            number: None,
            series: None,
            volume: None,
            stage: None,
        },
        manuscript,
        paragraphs: &paragraphs,
        original: None,
    };
    create_with(shelf, &book, |_| Ok(()))?;
    Ok(manuscript)
}

/// 新建一本书，写稳了才返回；中途出错就当没有建过。
///
/// 稿件写好以后，在同一个事务里做 `more`：写这本书的稿次、标记和规则。不要再改段落，字数已经算好了。
pub fn create_with(
    shelf: &Shelf,
    new: &NewBook<'_>,
    more: impl FnOnce(&mut Write<'_>) -> Result<(), ServiceError>,
) -> Result<(), ServiceError> {
    let (info, manuscript) = (new.info.clone(), new.manuscript.to_string());
    let (characters, paragraphs) = paragraphs::count(new.paragraphs);
    let register = move |write: &mut Write<'_>| {
        write
            .execute(
                "INSERT INTO books (id, manuscript, title, number, series, volume, stage,
                                    characters, paragraphs, counted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1)",
                params![
                    info.id.to_string(),
                    manuscript,
                    info.title,
                    info.number,
                    info.series.map(|series| series.to_string()),
                    info.volume,
                    info.stage.as_ref().map(name),
                    characters,
                    paragraphs
                ],
            )
            .map(drop)
            .map_err(not_written)
    };
    let (book, manuscript) = (new.info.id, new.manuscript);
    let fill = |write: &mut Write<'_>| {
        write
            .execute(
                "INSERT INTO manuscripts (id, book) VALUES (?1, ?2)",
                params![manuscript.to_string(), book.to_string()],
            )
            .map_err(not_written)?;
        paragraphs::insert(write, manuscript, None, new.paragraphs)?;
        write.touch(book, Area::Text)?;
        more(write)
    };
    shelf.create_book(book, new.original, register, fill, &mut |_| {})
}

/// 给已有的书多存一份 Word 原件，如返稿。`hash` 是文件内容的 SHA-256。
///
/// 要在书库里加稿次以前做：先登记、再放文件，断在中间只会多一份没人用的，不会缺。
pub fn keep_original(
    shelf: &Shelf,
    book: BookId,
    from: &Path,
    hash: &Hash,
) -> Result<(), ServiceError> {
    let original = *hash;
    shelf.library().run(move |write| {
        write
            .execute(
                "INSERT INTO original_uses (original, book) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
                params![original, book.to_string()],
            )
            .map(drop)
            .map_err(not_written)
    })?;
    shelf.keep_original(from, hash)
}

/// 改一本书的书目信息，写本社库。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChangeBook {
    /// 改之前看到的“书目”分区版本。
    pub base: DataVersion,
    pub info: BookInfo,
}

pub fn change(write: &mut Write<'_>, change: &ChangeBook) -> Result<(), ServiceError> {
    expect(write, Area::Catalog, change.base)?;
    let info = &change.info;
    let changed = write
        .execute(
            "UPDATE books SET title = ?2, number = ?3, series = ?4, volume = ?5, stage = ?6
             WHERE id = ?1 AND state = 'ready'",
            params![
                info.id.to_string(),
                info.title,
                info.number,
                info.series.map(|series| series.to_string()),
                info.volume,
                info.stage.as_ref().map(name)
            ],
        )
        .map_err(not_written)?;
    if changed == 0 {
        return Err(ErrorKind::NotFound(NotFound::Manuscript).into());
    }
    write.touch(None, Area::Catalog)
}

/// 书目按什么排。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Order {
    /// 最近处理过的在前。
    Recent,
    /// 按书名的文字编码，不是拼音。
    Title,
}

macro_rules! book_columns {
    () => {
        "SELECT id, manuscript, title, number, series, volume, stage, characters, paragraphs,
                touched_at, created_at, format FROM books "
    };
}

const FIRST_RECENT: &str = concat!(
    book_columns!(),
    "WHERE state = 'ready' ORDER BY touched_at DESC, id DESC LIMIT ?1"
);
const NEXT_RECENT: &str = concat!(
    book_columns!(),
    "WHERE state = 'ready' AND (touched_at, id) < (?2, ?3)
     ORDER BY touched_at DESC, id DESC LIMIT ?1"
);
const BY_TITLE: &str = concat!(
    book_columns!(),
    "WHERE state = 'ready' AND (title, id) > (?2, ?3) ORDER BY title, id LIMIT ?1"
);
const ONE: &str = concat!(book_columns!(), "WHERE id = ?1 AND state = 'ready'");

/// 一页书目，读本社库。
pub fn page(
    library: &mut Connection,
    order: Order,
    after: Option<&Cursor>,
) -> Result<(Page<Book>, DataVersion), ServiceError> {
    let now = library.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Catalog)?;
    let none = |_: &Book| 0;
    let found = match order {
        Order::Recent => {
            let key = |row: &Row<'_>| Ok((row.get::<_, i64>(9)?, row.get::<_, String>(0)?));
            let sql = if after.is_some() {
                NEXT_RECENT
            } else {
                FIRST_RECENT
            };
            let mut query = now.prepare_cached(sql).map_err(unreadable)?;
            let rows = if after.is_some() {
                let (time, id): (i64, String) = Cursor::or(after, (0, String::new()))?;
                query.query(params![FETCH, time, id])
            } else {
                query.query([FETCH])
            };
            record::page(rows.map_err(unreadable)?, read, key, none)?
        }
        Order::Title => {
            let key = |row: &Row<'_>| Ok((row.get::<_, String>(2)?, row.get::<_, String>(0)?));
            let (title, id) = Cursor::or(after, (String::new(), String::new()))?;
            let mut query = now.prepare_cached(BY_TITLE).map_err(unreadable)?;
            let rows = query.query(params![FETCH, title, id]).map_err(unreadable)?;
            record::page(rows, read, key, none)?
        }
    };
    Ok((found, version))
}

/// 一本书的书目信息，读本社库。
pub fn get(library: &Connection, book: BookId) -> Result<Book, ServiceError> {
    let mut query = library.prepare_cached(ONE).map_err(unreadable)?;
    let mut rows = query.query([book.to_string()]).map_err(unreadable)?;
    match rows.next().map_err(unreadable)? {
        Some(row) => read(row),
        None => Err(ErrorKind::NotFound(NotFound::Manuscript).into()),
    }
}

fn read(row: &Row<'_>) -> Result<Book, ServiceError> {
    known_format(row.get(11).map_err(unreadable)?)?;
    let text = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
    let number = |at: usize| row.get::<_, Option<u32>>(at).map_err(unreadable);
    Ok(Book {
        info: BookInfo {
            id: parse(&row.get::<_, String>(0).map_err(unreadable)?)?,
            title: row.get(2).map_err(unreadable)?,
            number: text(3)?,
            series: text(4)?.as_deref().map(parse).transpose()?,
            volume: number(5)?,
            stage: text(6)?.as_deref().map(named).transpose()?,
        },
        manuscript: parse(&row.get::<_, String>(1).map_err(unreadable)?)?,
        characters: number(7)?,
        paragraphs: number(8)?,
        touched_at: row.get(9).map_err(unreadable)?,
        created_at: row.get(10).map_err(unreadable)?,
    })
}

const LIST: &str = "SELECT manuscript, id, title FROM books INDEXED BY books_by_time
     WHERE state = 'ready' ORDER BY rowid";

/// 建好的全部稿件，读本社库。版本号是书目分区的。不分页：协议里现在这个操作一次要全部，新的用 [`page`]。
pub fn list(
    library: &mut Connection,
) -> Result<(Vec<ManuscriptSummary>, DataVersion), ServiceError> {
    let now = library.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Catalog)?;
    let mut query = now.prepare(LIST).map_err(unreadable)?;
    let rows = query
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .map_err(unreadable)?;
    let mut found = Vec::new();
    for row in rows {
        let (id, book, title): (String, String, String) = row.map_err(unreadable)?;
        found.push(ManuscriptSummary {
            id: parse(&id)?,
            book: parse(&book)?,
            title,
        });
    }
    Ok((found, version))
}

const FIND: &str = "SELECT id FROM books WHERE manuscript = ?1 AND state = 'ready'";

/// 稿件在哪本书的库里，读本社库。
pub fn find(library: &Connection, manuscript: ManuscriptId) -> Result<BookId, ServiceError> {
    only_book(library.query_row(FIND, [manuscript.to_string()], |row| row.get(0)))
}

/// 一页正文和它的版本，取自同一时刻，读书库。
pub fn paragraphs(
    connection: &mut Connection,
    request: &ReadParagraphs,
) -> Result<(ParagraphPage, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let version = version(&now, book_of(&now, request.manuscript)?, Area::Text)?;
    let manuscript = request.manuscript.to_string();
    let total = now
        .query_row(
            "SELECT count(*) FROM paragraphs WHERE manuscript = ?1 AND part = 'body'",
            [&manuscript],
            |row| row.get(0),
        )
        .map_err(unreadable)?;
    let mut query = now
        .prepare(
            "SELECT id, text FROM paragraphs WHERE manuscript = ?1 AND part = 'body'
             ORDER BY place, id LIMIT ?2 OFFSET ?3",
        )
        .map_err(unreadable)?;
    let mut rows = query
        .query(params![manuscript, PAGE_PARAGRAPHS, request.skip])
        .map_err(unreadable)?;
    let mut paragraphs: Vec<Paragraph> = Vec::new();
    let mut bytes = 0;
    while let Some(row) = rows.next().map_err(unreadable)? {
        let id: String = row.get(0).map_err(unreadable)?;
        let text: String = row.get(1).map_err(unreadable)?;
        bytes += text.len();
        if bytes > PAGE_BYTES && !paragraphs.is_empty() {
            break;
        }
        paragraphs.push(Paragraph {
            id: parse(&id)?,
            text,
        });
    }
    Ok((ParagraphPage { total, paragraphs }, version))
}

/// 稿件属于哪本书，读书库。
pub fn book_of(connection: &Connection, manuscript: ManuscriptId) -> Result<BookId, ServiceError> {
    only_book(connection.query_row(
        "SELECT book FROM manuscripts WHERE id = ?1",
        [manuscript.to_string()],
        |row| row.get(0),
    ))
}

fn only_book(found: rusqlite::Result<String>) -> Result<BookId, ServiceError> {
    let book = found.optional().map_err(unreadable)?;
    parse(&book.ok_or(ErrorKind::NotFound(NotFound::Manuscript))?)
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[FIRST_RECENT, NEXT_RECENT, BY_TITLE, ONE, LIST, FIND];
