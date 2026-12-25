//! 书和稿件的增删改查。

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::{BookId, ManuscriptId, ParagraphId},
    message::{Area, DataVersion},
    ops::manuscript::{ManuscriptSummary, Paragraph, ParagraphPage, ReadParagraphs},
};
use ai7_store::{
    not_written, parse,
    queue::{Write, version},
    shelf::Shelf,
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, params};

/// 一页最多多少段、多少字节文字。先到哪个算哪个，但至少有一段。
const PAGE_PARAGRAPHS: u32 = 200;
const PAGE_BYTES: usize = 1024 * 1024;

/// 段落之间隔开多少。中间加段时取两边的中间，不用动别的段。
const PLACE_STEP: i64 = 1 << 32;

/// 新建一本书和它的一部稿件。写稳了才返回。
pub fn create(
    shelf: &Shelf,
    title: &str,
    paragraphs: &[String],
) -> Result<ManuscriptId, ServiceError> {
    let (book, manuscript) = (BookId::random(), ManuscriptId::random());
    let title = title.to_owned();
    let characters: usize = paragraphs.iter().map(|text| text.chars().count()).sum();
    let counts = (characters as i64, paragraphs.len() as i64);
    let register = move |write: &mut Write<'_>| {
        write
            .execute(
                "INSERT INTO books (id, manuscript, title, characters, paragraphs, counted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 1)",
                params![
                    book.to_string(),
                    manuscript.to_string(),
                    title,
                    counts.0,
                    counts.1
                ],
            )
            .map(drop)
            .map_err(not_written)
    };
    let fill = |write: &mut Write<'_>| {
        write
            .execute(
                "INSERT INTO manuscripts (id, book) VALUES (?1, ?2)",
                params![manuscript.to_string(), book.to_string()],
            )
            .and_then(|_| {
                let mut insert = write.prepare(
                    "INSERT INTO paragraphs (id, manuscript, place, text) VALUES (?1, ?2, ?3, ?4)",
                )?;
                for (place, text) in paragraphs.iter().enumerate() {
                    insert.execute(params![
                        ParagraphId::random().to_string(),
                        manuscript.to_string(),
                        (place as i64 + 1) * PLACE_STEP,
                        text
                    ])?;
                }
                Ok(())
            })
            .map_err(not_written)?;
        write.touch(book, Area::Text)
    };
    shelf.create_book(book, None, register, fill, &mut |_| {})?;
    Ok(manuscript)
}

/// 建好的全部稿件，读本社库。版本号是书目分区的。
pub fn list(
    library: &mut Connection,
) -> Result<(Vec<ManuscriptSummary>, DataVersion), ServiceError> {
    let now = library.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Catalog)?;
    let mut query = now
        .prepare("SELECT manuscript, id, title FROM books WHERE state = 'ready' ORDER BY rowid")
        .map_err(unreadable)?;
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

/// 稿件在哪本书的库里，读本社库。
pub fn find(library: &Connection, manuscript: ManuscriptId) -> Result<BookId, ServiceError> {
    only_book(library.query_row(
        "SELECT id FROM books WHERE manuscript = ?1 AND state = 'ready'",
        [manuscript.to_string()],
        |row| row.get(0),
    ))
}

/// 一页段落和它们的版本，取自同一时刻。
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
pub(crate) fn book_of(
    connection: &Connection,
    manuscript: ManuscriptId,
) -> Result<BookId, ServiceError> {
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
