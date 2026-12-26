//! 作者交来的每一稿：收到时的样子、它的 Word 原件，和原件里第几段是哪一段。

use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, ParagraphId, RoundId, SourceId, VersionId},
    message::{Area, DataVersion},
    ops::{
        import::RevisionChoice,
        versions::{self as listed, ReadRounds},
    },
};
use ai7_store::{
    digest::Hash,
    not_written, parse,
    queue::{Write, version},
    unreadable,
};
use rusqlite::{Connection, Row, params};
use serde::Serialize;
use serde_json::{Map, Value};

use super::{Content, VersionInfo, VersionKind, store};
use crate::{
    books::book_of,
    record::{self, Cursor, FETCH, Page, corrupt, expect, json, known_format, name, refused},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RoundInfo {
    pub id: RoundId,
    pub name: Option<String>,
    pub source: Option<Source>,
    /// 收到时的样子存成的版本。
    pub version: VersionId,
    /// 导入时没能保住的东西。
    pub report: Map<String, Value>,
}

/// 收到的一份原件。文件要先用 [`crate::books::keep_original`] 放好。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Source {
    pub id: SourceId,
    /// 原件的 SHA-256。
    pub original: Hash,
    /// 先转换过的（如 .doc），转换后真正读的那一份。
    pub converted: Option<Hash>,
    /// 当时的文件名，不含所在目录。
    pub name: String,
    /// 怎么来的：什么格式、哪个程序转换的。带修订的稿件按哪种读法也在这里，
    /// 只用 [`Source::set_revisions`] 写、[`Source::revisions`] 读。
    pub detail: Map<String, Value>,
    /// 哪一版读文件的程序读出来的（`ai7_docx::model::PARSER`）。旧库带来的是空的。
    pub parser: Option<u32>,
}

/// 修订的读法在 [`Source::detail`] 里叫这个名字。
const REVISIONS: &str = "revisions";

impl Source {
    /// 记下导入时编辑选的：修订并入正文，还是转成修改建议和批注。原件里没有修订的也记。
    pub fn set_revisions(&mut self, choice: RevisionChoice) {
        self.detail.insert(REVISIONS.into(), name(&choice).into());
    }

    /// 导入时编辑选的是哪一种，导出照它重读原件。旧库带来的没有记过，是空的；认不得的报错，不猜：
    /// 并入正文的当成转过标记的，作者的批注会被当成编辑删掉了。
    pub fn revisions(&self) -> Result<Option<RevisionChoice>, ServiceError> {
        let choice = self.detail.get(REVISIONS).cloned();
        choice
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| corrupt())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NewRound {
    pub manuscript: ManuscriptId,
    /// 收稿之前看到的“稿次与版本”分区版本。
    pub base: DataVersion,
    pub info: RoundInfo,
    /// 第几稿。空的就接着最后一稿往下排。
    pub number: Option<u32>,
    pub content: Content,
    /// Unix 秒，空的是现在。
    pub received_at: Option<i64>,
    pub origins: Vec<Origin>,
}

/// 原件里的一段（或一截）对应哪一段。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Origin {
    /// 原件里的哪一块：正文、脚注、第几个文本框。
    pub part: String,
    pub number: u32,
    /// 原件的一段拆成几段导入的，从 1 排起。
    pub piece: u32,
    /// 从原件那一段的第几个 UTF-16 单位起。
    pub starts_at: u32,
    pub paragraph: ParagraphId,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Round {
    pub info: RoundInfo,
    pub number: u32,
    pub received_at: i64,
}

const LAST: &str = "SELECT coalesce(max(number), 0) FROM rounds WHERE manuscript = ?1";

/// 收下一稿。只记这一稿，不动现在的稿件。标记在它后面才写的，写完再叫 [`super::record_marks`] 补记。
pub fn add(write: &mut Write<'_>, new: &NewRound) -> Result<(), ServiceError> {
    let book = book_of(write, new.manuscript)?;
    expect(write, Area::Versions, new.base)?;
    let manuscript = new.manuscript.to_string();
    let number = match new.number {
        Some(number) => number,
        None => {
            let last: u32 = write
                .query_row(LAST, [&manuscript], |row| row.get(0))
                .map_err(not_written)?;
            last + 1
        }
    };
    let info = &new.info;
    let received = VersionInfo {
        id: info.version,
        kind: VersionKind::Received,
        name: info.name.clone().unwrap_or(format!("第 {number} 稿")),
        note: None,
        previous: None,
        round: Some(info.id),
        detail: Map::new(),
    };
    let (all, marks) = new.content.read(write, new.manuscript)?;
    let marks = marks.as_deref();
    let hashes = store(
        write,
        new.manuscript,
        &received,
        &all,
        marks,
        new.received_at,
    )?;
    if let Some(source) = &info.source {
        write
            .execute(
                "INSERT INTO sources (id, original, converted, name, detail, parser, at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, coalesce(?7, unixepoch()))",
                params![
                    source.id.to_string(),
                    source.original,
                    source.converted,
                    source.name,
                    Value::Object(source.detail.clone()).to_string(),
                    source.parser,
                    new.received_at
                ],
            )
            .map_err(not_written)?;
    }
    write
        .execute(
            "INSERT INTO rounds (id, manuscript, number, name, source, content, report, received_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, coalesce(?8, unixepoch()))",
            params![
                info.id.to_string(),
                manuscript,
                number,
                info.name,
                info.source.as_ref().map(|source| source.id.to_string()),
                info.version.to_string(),
                Value::Object(info.report.clone()).to_string(),
                new.received_at
            ],
        )
        .map_err(not_written)?;
    for origin in &new.origins {
        let content = hashes
            .get(&origin.paragraph)
            .ok_or_else(|| refused("an origin points outside this round"))?;
        write
            .prepare_cached(
                "INSERT INTO round_paragraphs
                     (round, part, number, piece, starts_at, paragraph, content)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .and_then(|mut insert| {
                insert.execute(params![
                    info.id.to_string(),
                    origin.part,
                    origin.number,
                    origin.piece,
                    origin.starts_at,
                    origin.paragraph.to_string(),
                    content
                ])
            })
            .map_err(not_written)?;
    }
    write.touch(book, Area::Versions)
}

const PAGE_OF: &str = "SELECT r.id, r.number, r.name, r.content, r.report, r.received_at, r.format,
            s.id, s.original, s.converted, s.name, s.detail, s.format, s.parser
     FROM rounds AS r LEFT JOIN sources AS s ON s.id = r.source
     WHERE r.manuscript = ?1 AND r.number > ?2 ORDER BY r.number LIMIT ?3";

/// 一页稿次，从第一稿起。
pub fn page(
    connection: &mut Connection,
    manuscript: ManuscriptId,
    after: Option<&Cursor>,
) -> Result<(Page<Round>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, manuscript)?;
    let version = version(&now, None, Area::Versions)?;
    let number: i64 = record::from(after, i64::MIN)?;
    let mut query = now.prepare_cached(PAGE_OF).map_err(unreadable)?;
    let rows = query
        .query(params![manuscript.to_string(), number, FETCH])
        .map_err(unreadable)?;
    let page = record::page(rows, read, |row| row.get::<_, i64>(1), |_| 0)?;
    drop(query);
    Ok((page, version))
}

/// 给前端看的一页稿次。
pub fn list(
    connection: &mut Connection,
    asked: &ReadRounds,
) -> Result<(Page<listed::Round>, DataVersion), ServiceError> {
    let (found, version) = page(connection, asked.manuscript, asked.after.as_ref())?;
    let shown = |one: Round| listed::Round {
        id: one.info.id,
        number: one.number,
        name: one.info.name,
        version: one.info.version,
        source: one.info.source.map(|source| listed::RoundSource {
            id: source.id,
            name: source.name,
        }),
        received_at: one.received_at,
    };
    let page = Page {
        items: found.items.into_iter().map(shown).collect(),
        unreadable: found.unreadable,
        next: found.next,
    };
    Ok((page, version))
}

fn read(row: &Row<'_>) -> Result<Round, ServiceError> {
    known_format(row.get(6).map_err(unreadable)?)?;
    let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
    let source: Option<String> = row.get(7).map_err(unreadable)?;
    let source = match source {
        Some(id) => {
            known_format(row.get(12).map_err(unreadable)?)?;
            Some(Source {
                id: parse(&id)?,
                original: row.get(8).map_err(unreadable)?,
                converted: row.get(9).map_err(unreadable)?,
                name: text(10)?,
                detail: json(&text(11)?)?,
                parser: row.get(13).map_err(unreadable)?,
            })
        }
        None => None,
    };
    Ok(Round {
        info: RoundInfo {
            id: parse(&text(0)?)?,
            name: row.get(2).map_err(unreadable)?,
            source,
            version: parse(&text(3)?)?,
            report: json(&text(4)?)?,
        },
        number: row.get(1).map_err(unreadable)?,
        received_at: row.get(5).map_err(unreadable)?,
    })
}

const KEPT: &str = "SELECT coalesce(converted, original), format FROM sources WHERE id = ?1";

/// 这份原件要读的是哪个文件，先转换过的是转换后那一份。这本书没有收过它的，是空的。
pub fn kept(connection: &Connection, source: SourceId) -> Result<Option<Hash>, ServiceError> {
    let mut query = connection.prepare_cached(KEPT).map_err(unreadable)?;
    let mut rows = query.query([source.to_string()]).map_err(unreadable)?;
    let Some(row) = rows.next().map_err(unreadable)? else {
        return Ok(None);
    };
    known_format(row.get(1).map_err(unreadable)?)?;
    row.get(0).map(Some).map_err(unreadable)
}

const ORIGINS: &str = "SELECT paragraph, part, number, piece, starts_at, content
     FROM round_paragraphs WHERE round = ?1 AND (part, number, piece) > (?2, ?3, ?4)
     ORDER BY part, number, piece LIMIT ?5";

/// 原件里各段对应哪一段，和收到时的内容摘要。和现在的
/// [`content_hash`](crate::paragraphs::Paragraph::content_hash) 相同，就是没有改过。
pub fn origins(
    connection: &Connection,
    round: RoundId,
    after: Option<&Cursor>,
) -> Result<Page<(Origin, Hash)>, ServiceError> {
    let (part, number, piece): (String, i64, i64) = record::from(after, (String::new(), 0, 0))?;
    let mut query = connection.prepare_cached(ORIGINS).map_err(unreadable)?;
    let rows = query
        .query(params![round.to_string(), part, number, piece, FETCH])
        .map_err(unreadable)?;
    let read = |row: &Row<'_>| {
        let origin = Origin {
            paragraph: parse(&row.get::<_, String>(0).map_err(unreadable)?)?,
            part: row.get(1).map_err(unreadable)?,
            number: row.get(2).map_err(unreadable)?,
            piece: row.get(3).map_err(unreadable)?,
            starts_at: row.get(4).map_err(unreadable)?,
        };
        Ok((origin, row.get(5).map_err(unreadable)?))
    };
    let key = |row: &Row<'_>| {
        Ok((
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, i64>(3)?,
        ))
    };
    record::page(rows, read, key, |_| 0)
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[LAST, PAGE_OF, KEPT, ORIGINS];
