//! 书和稿件的增删改查。
//!
//! 书名、卷次这类书目信息在本社库，稿件在书库。读本社库的和读书库的，各在说明里写着。

mod catalog;
mod keep;
mod sha256;

pub use catalog::{
    change_entry, create_empty, credits, people, removal_impact, rename_person, series, shelve,
};
pub use keep::keep_text;

use std::{fs, io, path::Path};

pub use ai7_protocol::ops::library::BookStage as Stage;
use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError, StorageFailed},
    ids::{BookId, ManuscriptId, SeriesId},
    message::{Area, DataVersion},
    ops::{
        library::{
            self, BookCredits, BookDetail, BookFilter, BookOrder, BookPerson, BookShelf,
            BookSummary, Credited, PersonRole, ReadBooks,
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
use rusqlite::{Connection, OptionalExtension, Row, params, params_from_iter, types::Value};
use serde::Serialize;

use crate::{
    paragraphs,
    record::{self, FETCH, Page, expect, json, known_format, name, named},
};

/// 一页最多多少段、写成 JSON 以后多少字节。先到哪个算哪个，但至少有一段。
///
/// 好几段的一页，整个应答不超过 512 KB（quality.md 的 NFR-PERF-03），差的那些留给外面那一层和段间的
/// 逗号。一段自己就超过的拆不开，单独一页，这一页可以比 512 KB 大：通道真正的上限是一帧 8 MiB
/// （`ai7_protocol::frame::MAX_FRAME_BYTES`），导入的一段最多 8000 字，到不了。
const PAGE_PARAGRAPHS: u32 = 1000;
const PAGE_BYTES: usize = 384 * 1024;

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

/// 同 [`keep_original`]，原件在内存里：预览时读到的那一份，或者转换出来的。返回它的 SHA-256。
///
/// 先写成一个临时文件再存，名字是定死的：断在中间留下的，下一次就盖掉。所以同时只能有一个在做。
pub fn keep_bytes(shelf: &Shelf, book: BookId, bytes: &[u8]) -> Result<Hash, ServiceError> {
    let hash = sha256::sha256(bytes);
    shelf.dir().check_room(bytes.len() as u64)?;
    let temporary = shelf.dir().library().with_file_name("import.part");
    let kept = fs::write(&temporary, bytes)
        .map_err(file_failed)
        .and_then(|()| keep_original(shelf, book, &temporary, &hash));
    // 删不掉也不要紧，下一次会盖掉它。
    let _ = fs::remove_file(&temporary);
    kept.map(|()| hash)
}

/// 没有写成。只说系统的错误号，没有路径。
fn file_failed(error: io::Error) -> ServiceError {
    ServiceError {
        detail: error.raw_os_error().map(|code| format!("os {code}")),
        ..ErrorKind::StorageFailed(StorageFailed::NothingWritten).into()
    }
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
    set_info(write, &change.info)?;
    write.touch(None, Area::Catalog)
}

/// 把在用的一本书的书目信息换成这一份。
fn set_info(write: &mut Write<'_>, info: &BookInfo) -> Result<(), ServiceError> {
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
    Ok(())
}

macro_rules! book_columns {
    () => {
        "SELECT b.id, b.manuscript, b.title, b.number, b.series, b.volume, b.stage, b.characters,
                b.paragraphs, b.touched_at, b.created_at, b.format, b.title_key, s.name,
                c.authors, c.editors,
                (SELECT json_group_array(json_object('person', p.id, 'name', p.name,
                                                     'role', w.role) ORDER BY w.place, w.id)
                 FROM book_people AS w JOIN people AS p ON p.id = w.person
                 WHERE w.book = b.id),
                b.round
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

/// 一页书目，读本社库。
pub fn page(
    library: &mut Connection,
    request: &ReadBooks,
) -> Result<(Page<BookSummary>, DataVersion), ServiceError> {
    let after = request.after.as_ref();
    let search = catalog::needle(request.search.as_deref());
    let narrowed = search.is_some()
        || request.filter != BookFilter::default()
        || request.shelf == BookShelf::Removed;
    let now = library.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Catalog)?;
    let read = |row: &Row<'_>| Ok(read(row)?.summary);
    let none = |_: &BookSummary| 0;
    let found = match request.order {
        BookOrder::Recent => {
            let key = |row: &Row<'_>| Ok((row.get::<_, i64>(9)?, row.get::<_, String>(0)?));
            let next = after
                .map(|_| record::from(after, (0i64, String::new())))
                .transpose()?;
            let next = next.map(|(time, id)| vec![Value::from(time), Value::from(id)]);
            let (sql, values) = if narrowed {
                narrow(request, search, next)
            } else {
                match next {
                    Some(mut values) => {
                        values.insert(0, Value::from(FETCH));
                        (NEXT_RECENT.to_owned(), values)
                    }
                    None => (FIRST_RECENT.to_owned(), vec![Value::from(FETCH)]),
                }
            };
            let mut query = now.prepare_cached(&sql).map_err(unreadable)?;
            let rows = query.query(params_from_iter(values)).map_err(unreadable)?;
            record::page(rows, read, key, none)?
        }
        BookOrder::Title => {
            let text = |row: &Row<'_>, at: usize| row.get::<_, String>(at);
            let key = |row: &Row<'_>| Ok((text(row, 12)?, text(row, 2)?, text(row, 0)?));
            let first = (String::new(), String::new(), String::new());
            let (pinyin, title, id) = record::from(after, first)?;
            let next = vec![Value::from(pinyin), Value::from(title), Value::from(id)];
            let (sql, values) = if narrowed {
                narrow(request, search, Some(next))
            } else {
                let mut values = vec![Value::from(FETCH)];
                values.extend(next);
                (BY_TITLE.to_owned(), values)
            };
            let mut query = now.prepare_cached(&sql).map_err(unreadable)?;
            let rows = query.query(params_from_iter(values)).map_err(unreadable)?;
            record::page(rows, read, key, none)?
        }
    };
    Ok((found, version))
}

/// 带搜索、筛选，或者要删掉的书时的查询。条件全给了就都要符合。
fn narrow(
    request: &ReadBooks,
    search: Option<String>,
    next: Option<Vec<Value>>,
) -> (String, Vec<Value>) {
    let mut values = Vec::new();
    let mut bind = |value: Value| {
        values.push(value);
        format!("?{}", values.len())
    };
    let state = match request.shelf {
        BookShelf::InUse => "ready",
        BookShelf::Removed => "removed",
    };
    let mut sql = format!(
        "{}WHERE b.state = {}",
        book_columns!(),
        bind(Value::from(state.to_owned()))
    );
    if let Some(next) = next {
        let marks: Vec<_> = next.into_iter().map(&mut bind).collect();
        sql += &match request.order {
            BookOrder::Recent => format!(" AND (b.touched_at, b.id) < ({})", marks.join(", ")),
            BookOrder::Title => {
                format!(" AND (b.title_key, b.title, b.id) > ({})", marks.join(", "))
            }
        };
    }
    if let Some(search) = search {
        let n = bind(Value::from(search));
        sql += &format!(
            " AND (instr(lower(b.title), {n}) > 0 OR instr(lower(coalesce(s.name, '')), {n}) > 0
              OR instr(lower(coalesce(c.authors, '')), {n}) > 0
              OR instr(lower(coalesce(c.editors, '')), {n}) > 0
              OR b.id IN (SELECT w.book FROM book_people AS w
                  WHERE w.role IN ('author', 'editor') AND w.person IN (
                      SELECT id FROM people WHERE instr(lower(name), {n}) > 0
                      UNION SELECT person FROM person_former_names
                          WHERE instr(lower(name), {n}) > 0)))"
        );
    }
    let BookFilter {
        author,
        editor,
        series,
    } = &request.filter;
    for (who, role, column) in [(author, "author", "authors"), (editor, "editor", "editors")] {
        match who {
            Some(Credited::Person { person }) => {
                let n = bind(Value::from(person.to_string()));
                sql += &format!(
                    " AND b.id IN
                      (SELECT book FROM book_people WHERE role = '{role}' AND person = {n})"
                );
            }
            Some(Credited::Text { text }) => {
                let n = bind(Value::from(text.clone()));
                sql += &format!(
                    " AND b.id IN (SELECT book FROM book_credits WHERE {column} = {n})
                      AND NOT EXISTS (SELECT 1 FROM book_people AS w
                          WHERE w.book = b.id AND w.role = '{role}')"
                );
            }
            None => {}
        }
    }
    if let Some(series) = series {
        sql += &format!(" AND b.series = {}", bind(Value::from(series.to_string())));
    }
    sql += match request.order {
        BookOrder::Recent => " ORDER BY b.touched_at DESC, b.id DESC",
        BookOrder::Title => " ORDER BY b.title_key, b.title, b.id",
    };
    sql += &format!(" LIMIT {}", bind(Value::from(FETCH)));
    (sql, values)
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
            round: number(17)?,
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
        let one = Paragraph {
            id: one.id,
            anchors: one.anchors()?,
            cell: one.cell()?,
            level: one.level,
            chapter: one.chapter,
            text: one.text,
        };
        // 只数文字不够：引号、控制符要转义，锚点和表格位置常比文字还长。
        bytes += serde_json::to_vec(&one).expect("段落都能写成 JSON").len();
        if bytes > PAGE_BYTES && !found.is_empty() {
            break;
        }
        found.push(one);
    }
    let paragraphs = found;
    Ok((ParagraphPage { total, paragraphs }, version))
}

const HAS_CONTENT: &str = "SELECT EXISTS (SELECT 1 FROM paragraphs WHERE manuscript = ?1)
     OR EXISTS (SELECT 1 FROM rounds WHERE manuscript = ?1)";

/// 这部稿件还没有内容：一段也没有，也没有收过稿。读书库。
pub fn is_empty(connection: &Connection, manuscript: ManuscriptId) -> Result<bool, ServiceError> {
    connection
        .query_row(HAS_CONTENT, [manuscript.to_string()], |row| row.get(0))
        .map(|has: bool| !has)
        .map_err(unreadable)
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
pub(crate) const QUERIES: &[&str] = &[
    FIRST_RECENT,
    NEXT_RECENT,
    BY_TITLE,
    ONE,
    FIND,
    catalog::QUERIES[0],
];
#[cfg(test)]
pub(crate) const BOOK_QUERIES: &[&str] = &[FROM_PLACE, TOTAL, HAS_CONTENT];

#[cfg(test)]
mod tests;
