//! 评分随文档版本保存。给页面的评分表和程序重算用的记录一起读写。

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::{BookId, DocumentId, VersionId},
    message::Area,
    ops::documents::{DocumentSource, ScoreSheet},
};
use ai7_store::{not_written, queue::Write, unreadable};
use rusqlite::{Connection, OptionalExtension, params};

use crate::calc::Scored;

pub fn read_score(book: &Connection, version: VersionId) -> Result<Option<Scored>, ServiceError> {
    let raw: Option<String> = book
        .query_row(
            "SELECT body FROM scores WHERE version = ?1 ORDER BY at DESC, seq DESC LIMIT 1",
            [version.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(unreadable)?;
    raw.map(|raw| {
        serde_json::from_str::<Scored>(&raw)
            .or_else(|_| serde_json::from_str::<ScoreSheet>(&raw).map(Scored::from_sheet))
            .map_err(|_| ai7_manuscript::record::corrupt())
    })
    .transpose()
}

pub fn record_score(
    write: &mut Write<'_>,
    book: BookId,
    document: DocumentId,
    version: VersionId,
    by: DocumentSource,
    score: &Scored,
    now: i64,
) -> Result<(), ServiceError> {
    let body = serde_json::to_string(score).expect("评分可存");
    let changed = write
        .execute(
            "INSERT INTO scores (id, document, version, made_by, method, format, body, at)
         SELECT ?1, document, id, ?4, ?5, ?6, ?7,
                max(?8, coalesce((SELECT max(at) FROM scores WHERE version = ?3), ?8))
         FROM document_versions WHERE document = ?2 AND id = ?3",
            params![
                VersionId::random().to_string(),
                document.to_string(),
                version.to_string(),
                ai7_manuscript::record::name(&by),
                score.sheet.method,
                score.sheet.format,
                body,
                now,
            ],
        )
        .map_err(not_written)?;
    if changed == 0 {
        return Err(ErrorKind::NotFound(NotFound::Version).into());
    }
    write.touch(book, Area::Documents)
}
