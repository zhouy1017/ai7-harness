//! 书和稿件的增删改查。
//!
//! 书名、卷次这类书目信息在本社库，稿件在书库。读本社库的和读书库的，各在说明里写着。

use std::path::Path;

pub use ai7_protocol::ops::library::BookStage as Stage;
use ai7_protocol::{
    error::{ErrorKind, NotFound, NotImplemented, ServiceError},
    ids::{BookId, ManuscriptId, SeriesId},
    message::{Area, DataVersion},
    ops::{
        library::{
            self, BookCredits, BookDetail, BookFilter, BookOrder, BookPerson, BookShelf,
            BookSummary, PersonRole, ReadBooks,
        },
        manuscript::{Paragraph, ParagraphPage, ReadParagraphs},
    },
};
use ai7_store::{
    digest::Hash,
    not_written, parse,
    queue::{Write, version},
    shelf::Shelf,
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;

use crate::{
    paragraphs,
    record::{self, FETCH, Page, expect, json, known_format, name, named},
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
        return Err(ErrorKind::NotFound(NotFound::Book).into());
    }
    write.touch(None, Area::Catalog)
}

macro_rules! book_columns {
    () => {
        "SELECT b.id, b.manuscript, b.title, b.number, b.series, b.volume, b.stage, b.characters,
                b.paragraphs, b.touched_at, b.created_at, b.format, b.title_key, s.name,
                c.authors, c.editors,
                (SELECT json_group_array(json_object('person', p.id, 'name', p.name,
                                                     'role', w.role) ORDER BY w.place, w.id)
                 FROM book_people AS w JOIN people AS p ON p.id = w.person
                 WHERE w.book = b.id)
         FROM books AS b LEFT JOIN series AS s ON s.id = b.series
              LEFT JOIN book_credits AS c ON c.book = b.id "
    };
}

const FIRST_RECENT: &str = concat!(
    book_columns!(),
    "WHERE b.state = 'ready' ORDER BY b.touched_at DESC, b.id DESC LIMIT ?1"
);
const NEXT_RECENT: &str = concat!(
    book_columns!(),
    "WHERE b.state = 'ready' AND (b.touched_at, b.id) < (?2, ?3)
     ORDER BY b.touched_at DESC, b.id DESC LIMIT ?1"
);
// 拼音相同的再看书名本来的写法，都相同的看编号，所以先后总是定的。
const BY_TITLE: &str = concat!(
    book_columns!(),
    "WHERE b.state = 'ready' AND (b.title_key, b.title, b.id) > (?2, ?3, ?4)
     ORDER BY b.title_key, b.title, b.id LIMIT ?1"
);
const ONE: &str = concat!(book_columns!(), "WHERE b.id = ?1 AND b.state = 'ready'");

/// 一页书目，读本社库。搜索、筛选和删掉的书由 T-206 做，在那以前照实说还没有做，不当成没有给。
pub fn page(
    library: &mut Connection,
    request: &ReadBooks,
) -> Result<(Page<BookSummary>, DataVersion), ServiceError> {
    let narrowed = request.search.is_some() || request.filter != BookFilter::default();
    if narrowed || request.shelf == BookShelf::Removed {
        return Err(ErrorKind::NotImplemented(NotImplemented::Stub).into());
    }
    let after = request.after.as_ref();
    let now = library.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Catalog)?;
    let read = |row: &Row<'_>| Ok(read(row)?.summary);
    let none = |_: &BookSummary| 0;
    let found = match request.order {
        BookOrder::Recent => {
            let key = |row: &Row<'_>| Ok((row.get::<_, i64>(9)?, row.get::<_, String>(0)?));
            let sql = if after.is_some() {
                NEXT_RECENT
            } else {
                FIRST_RECENT
            };
            let mut query = now.prepare_cached(sql).map_err(unreadable)?;
            let rows = if after.is_some() {
                let (time, id): (i64, String) = record::from(after, (0, String::new()))?;
                query.query(params![FETCH, time, id])
            } else {
                query.query([FETCH])
            };
            record::page(rows.map_err(unreadable)?, read, key, none)?
        }
        BookOrder::Title => {
            let text = |row: &Row<'_>, at: usize| row.get::<_, String>(at);
            let key = |row: &Row<'_>| Ok((text(row, 12)?, text(row, 2)?, text(row, 0)?));
            let first = (String::new(), String::new(), String::new());
            let (pinyin, title, id) = record::from(after, first)?;
            let mut query = now.prepare_cached(BY_TITLE).map_err(unreadable)?;
            let rows = query
                .query(params![FETCH, pinyin, title, id])
                .map_err(unreadable)?;
            record::page(rows, read, key, none)?
        }
    };
    Ok((found, version))
}

/// 一本书的书目信息，读本社库。
pub fn get(library: &Connection, book: BookId) -> Result<BookDetail, ServiceError> {
    let mut query = library.prepare_cached(ONE).map_err(unreadable)?;
    let mut rows = query.query([book.to_string()]).map_err(unreadable)?;
    match rows.next().map_err(unreadable)? {
        Some(row) => read(row),
        None => Err(ErrorKind::NotFound(NotFound::Book).into()),
    }
}

fn read(row: &Row<'_>) -> Result<BookDetail, ServiceError> {
    known_format(row.get(11).map_err(unreadable)?)?;
    let text = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
    let number = |at: usize| row.get::<_, Option<u32>>(at).map_err(unreadable);
    let people: Vec<BookPerson> = json(&row.get::<_, String>(16).map_err(unreadable)?)?;
    let credits = text(14)?.zip(text(15)?);
    let named_as = |role: PersonRole, raw: Option<&str>| {
        let names = people.iter().filter(|one| one.role == role);
        let names: Vec<_> = names.map(|one| one.name.clone()).collect();
        match raw.filter(|raw| names.is_empty() && !raw.is_empty()) {
            Some(raw) => vec![raw.to_owned()],
            None => names,
        }
    };
    let raw = credits.as_ref();
    let authors = named_as(PersonRole::Author, raw.map(|raw| raw.0.as_str()));
    let editors = named_as(PersonRole::Editor, raw.map(|raw| raw.1.as_str()));
    Ok(BookDetail {
        summary: BookSummary {
            id: parse(&row.get::<_, String>(0).map_err(unreadable)?)?,
            manuscript: parse(&row.get::<_, String>(1).map_err(unreadable)?)?,
            info: library::BookInfo {
                title: row.get(2).map_err(unreadable)?,
                number: text(3)?,
                series: text(4)?.as_deref().map(parse).transpose()?,
                volume: number(5)?,
                stage: text(6)?.as_deref().map(named).transpose()?,
            },
            series_name: text(13)?,
            authors,
            editors,
            characters: number(7)?,
            paragraphs: number(8)?,
            touched_at: row.get(9).map_err(unreadable)?,
        },
        people,
        credits: credits.map(|(authors, editors)| BookCredits { authors, editors }),
        created_at: row.get(10).map_err(unreadable)?,
    })
}

const FIND: &str = "SELECT id FROM books WHERE manuscript = ?1 AND state = 'ready'";

/// 稿件在哪本书的库里，读本社库。
pub fn find(library: &Connection, manuscript: ManuscriptId) -> Result<BookId, ServiceError> {
    only_book(library.query_row(FIND, [manuscript.to_string()], |row| row.get(0)))
}

// 列的先后和 `paragraphs::page` 的一样，由同一个函数读。
const FROM_PLACE: &str = "SELECT p.id, p.part, p.level, p.text, p.attrs, p.format, c.id, c.title
     FROM paragraphs AS p LEFT JOIN chapters AS c ON c.opens = p.id
     WHERE p.manuscript = ?1 AND p.part = ?2 ORDER BY p.place, p.id LIMIT ?3 OFFSET ?4";
const TOTAL: &str = "SELECT count(*) FROM paragraphs WHERE manuscript = ?1 AND part = ?2";

/// 从第几段起的一页，和它的版本，取自同一时刻，读书库。
///
/// 有一段读不出来就整页报错：编辑器里悄悄少一段，编辑会以为稿件就是那样。
pub fn paragraphs(
    connection: &mut Connection,
    request: &ReadParagraphs,
) -> Result<(ParagraphPage, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let version = version(&now, book_of(&now, request.manuscript)?, Area::Text)?;
    let (manuscript, part) = (request.manuscript.to_string(), name(&request.part));
    let total = now
        .prepare_cached(TOTAL)
        .and_then(|mut query| query.query_row([&manuscript, &part], |row| row.get(0)))
        .map_err(unreadable)?;
    let mut query = now.prepare_cached(FROM_PLACE).map_err(unreadable)?;
    let mut rows = query
        .query(params![manuscript, part, PAGE_PARAGRAPHS, request.skip])
        .map_err(unreadable)?;
    let mut found: Vec<Paragraph> = Vec::new();
    let mut bytes = 0;
    while let Some(row) = rows.next().map_err(unreadable)? {
        let one = paragraphs::read(row)?;
        bytes += one.text.len();
        if bytes > PAGE_BYTES && !found.is_empty() {
            break;
        }
        found.push(Paragraph {
            id: one.id,
            anchors: one.anchors()?,
            cell: one.cell()?,
            level: one.level,
            chapter: one.chapter,
            text: one.text,
        });
    }
    let paragraphs = found;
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
pub(crate) const QUERIES: &[&str] = &[FIRST_RECENT, NEXT_RECENT, BY_TITLE, ONE, FIND];
#[cfg(test)]
pub(crate) const BOOK_QUERIES: &[&str] = &[FROM_PLACE, TOTAL];
