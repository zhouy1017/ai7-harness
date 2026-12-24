//! 书和稿件的增删改查。

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError, StorageFailed},
    ids::{BookId, ManuscriptId, ParagraphId},
    message::{Area, DataVersion},
    ops::manuscript::{ManuscriptSummary, Paragraph, ParagraphPage, ReadParagraphs},
};
use ai7_store::{
    not_written,
    queue::{Write, version},
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, params};

/// 一页最多多少段、多少字节文字。先到哪个算哪个，但至少有一段。
const PAGE_PARAGRAPHS: u32 = 200;
const PAGE_BYTES: usize = 1024 * 1024;

/// 新建一本书和它的一部稿件。
pub fn create(
    write: &mut Write<'_>,
    title: &str,
    paragraphs: &[String],
) -> Result<ManuscriptId, ServiceError> {
    let (book, manuscript) = (BookId::random(), ManuscriptId::random());
    write
        .execute(
            "INSERT INTO books (id, title) VALUES (?1, ?2)",
            params![book.to_string(), title],
        )
        .and_then(|_| {
            write.execute(
                "INSERT INTO manuscripts (id, book) VALUES (?1, ?2)",
                params![manuscript.to_string(), book.to_string()],
            )
        })
        .and_then(|_| {
            let mut insert = write.prepare(
                "INSERT INTO paragraphs (id, manuscript, place, text) VALUES (?1, ?2, ?3, ?4)",
            )?;
            for (place, text) in paragraphs.iter().enumerate() {
                insert.execute(params![
                    ParagraphId::random().to_string(),
                    manuscript.to_string(),
                    place as i64,
                    text
                ])?;
            }
            Ok(())
        })
        .map_err(not_written)?;
    write.touch(book, Area::Text)?;
    Ok(manuscript)
}

/// 全部稿件。版本号就是部数：现在只会加书，加一本就变一次。
pub fn list(
    connection: &Connection,
) -> Result<(Vec<ManuscriptSummary>, DataVersion), ServiceError> {
    let mut query = connection
        .prepare(
            "SELECT manuscripts.id, books.id, books.title
             FROM manuscripts JOIN books ON books.id = manuscripts.book
             ORDER BY manuscripts.rowid",
        )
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
    let version = DataVersion(found.len() as u64);
    Ok((found, version))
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
            "SELECT count(*) FROM paragraphs WHERE manuscript = ?1",
            [&manuscript],
            |row| row.get(0),
        )
        .map_err(unreadable)?;
    let mut query = now
        .prepare(
            "SELECT id, text FROM paragraphs WHERE manuscript = ?1
             ORDER BY place LIMIT ?2 OFFSET ?3",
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

/// 稿件属于哪本书。
pub(crate) fn book_of(
    connection: &Connection,
    manuscript: ManuscriptId,
) -> Result<BookId, ServiceError> {
    let book: Option<String> = connection
        .query_row(
            "SELECT book FROM manuscripts WHERE id = ?1",
            [manuscript.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(unreadable)?;
    parse(&book.ok_or(ErrorKind::NotFound(NotFound::Manuscript))?)
}

fn parse<T: std::str::FromStr>(id: &str) -> Result<T, ServiceError> {
    id.parse()
        .map_err(|_| ErrorKind::StorageFailed(StorageFailed::Unreadable).into())
}
