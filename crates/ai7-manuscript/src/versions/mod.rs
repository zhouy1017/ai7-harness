//! 稿次、版本与比较。
//!
//! 版本是整部稿件在某一刻的样子。段落内容和没动过的章只存一份，存下就不改。
//! 每一稿（[`rounds`]）收到时的样子也是一个版本。

pub mod rounds;

use std::collections::HashMap;

pub use ai7_protocol::ops::versions::VersionKind;
use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, ParagraphId, RoundId, VersionId},
    message::{Area, DataVersion},
};
use ai7_store::{
    digest::{Digest, Hash},
    not_written, parse,
    queue::{Write, version},
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::{
    books::book_of,
    paragraphs::{self, Chapter, Paragraph, Part},
    record::{self, Cursor, FETCH, Page, expect, json, known_format, name, named, refused},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VersionInfo {
    pub id: VersionId,
    pub kind: VersionKind,
    pub name: String,
    pub note: Option<String>,
    /// 从哪一版改来的。那一版可能已经删掉。
    pub previous: Option<VersionId>,
    /// 属于哪一稿。
    pub round: Option<RoundId>,
    /// 其余的，如旧库里谁在什么时候签过。
    pub detail: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NewVersion {
    pub manuscript: ManuscriptId,
    /// 存之前看到的“稿次与版本”分区版本。
    pub base: DataVersion,
    pub info: VersionInfo,
    pub content: Content,
    /// Unix 秒，空的是现在。
    pub created_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Content {
    /// 现在的稿件。`text` 是看到的“正文与结构”分区版本，变了就不存，免得存下的不是编辑看到的。
    Current { text: DataVersion },
    /// 给出全部的段，按先后，正文和脚注各排各的。旧库的版本用它。
    Given(Vec<Paragraph>),
}

/// 存下的一个版本，不含内容。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    pub info: VersionInfo,
    /// 正文的字数和段数。
    pub characters: u32,
    pub paragraphs: u32,
    pub created_at: i64,
}

pub fn save(write: &mut Write<'_>, new: &NewVersion) -> Result<(), ServiceError> {
    let book = book_of(write, new.manuscript)?;
    expect(write, Area::Versions, new.base)?;
    store(
        write,
        new.manuscript,
        &new.info,
        &new.content,
        new.created_at,
    )?;
    write.touch(book, Area::Versions)
}

/// 返回每一段的内容摘要。
fn store(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    info: &VersionInfo,
    content: &Content,
    created_at: Option<i64>,
) -> Result<HashMap<ParagraphId, Hash>, ServiceError> {
    let current;
    let all = match content {
        Content::Current { text } => {
            expect(write, Area::Text, *text)?;
            current = paragraphs::all(write, manuscript)?;
            &current
        }
        Content::Given(all) => all,
    };
    let (characters, count) = paragraphs::count(all);
    write
        .execute(
            "INSERT INTO versions (id, manuscript, kind, name, note, previous, round, detail,
                                   characters, paragraphs, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, coalesce(?11, unixepoch()))",
            params![
                info.id.to_string(),
                manuscript.to_string(),
                name(&info.kind),
                info.name,
                info.note,
                info.previous.map(|previous| previous.to_string()),
                info.round.map(|round| round.to_string()),
                Value::Object(info.detail.clone()).to_string(),
                characters,
                count,
                created_at
            ],
        )
        .map_err(not_written)?;

    let mut hashes = HashMap::with_capacity(all.len());
    for (place, (chapter, paragraphs)) in chapters(all).into_iter().enumerate() {
        let mut list = Digest::default();
        let mut items = Vec::with_capacity(paragraphs.len());
        for paragraph in paragraphs {
            let hash = paragraph.content_hash();
            if hashes.insert(paragraph.id, hash).is_some() {
                return Err(refused("the same paragraph twice in one version"));
            }
            write
                .prepare_cached(
                    "INSERT INTO paragraph_contents (hash, part, level, text, attrs)
                     VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING",
                )
                .and_then(|mut insert| {
                    insert.execute(params![
                        hash,
                        name(&paragraph.part),
                        paragraph.level,
                        paragraph.text,
                        paragraph.attrs
                    ])
                })
                .map_err(not_written)?;
            list = list.text(&paragraph.id.to_string()).hash(&hash);
            items.push((paragraph.id.to_string(), hash));
        }
        let list = list.done();
        let new = write
            .execute(
                "INSERT INTO chapter_lists (hash, paragraphs) VALUES (?1, ?2)
                 ON CONFLICT DO NOTHING",
                params![list, items.len() as i64],
            )
            .map_err(not_written)?;
        if new > 0 {
            let mut insert = write
                .prepare_cached(
                    "INSERT INTO chapter_list_items (list, place, paragraph, content)
                     VALUES (?1, ?2, ?3, ?4)",
                )
                .map_err(not_written)?;
            for (place, (paragraph, hash)) in items.iter().enumerate() {
                insert
                    .execute(params![list, place as i64 + 1, paragraph, hash])
                    .map_err(not_written)?;
            }
        }
        // 第一章以前的段没有章号，记成稿件自己的号。
        let id = chapter.map_or(manuscript.to_string(), |chapter| chapter.id.to_string());
        write
            .execute(
                "INSERT INTO version_chapters (version, place, chapter, title, list)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    info.id.to_string(),
                    place as i64 + 1,
                    id,
                    chapter.and_then(|chapter| chapter.title.as_ref()),
                    list
                ],
            )
            .map_err(not_written)?;
    }
    Ok(hashes)
}

/// 按章分开。脚注不知道属于哪一章，都放在最后一章的后面。一段正文也没有，也有一章。
fn chapters(all: &[Paragraph]) -> Vec<(Option<&Chapter>, Vec<&Paragraph>)> {
    let mut found: Vec<(Option<&Chapter>, Vec<&Paragraph>)> = Vec::new();
    for paragraph in all.iter().filter(|one| one.part == Part::Body) {
        if paragraph.chapter.is_some() || found.is_empty() {
            found.push((paragraph.chapter.as_ref(), Vec::new()));
        }
        found.last_mut().expect("刚加过").1.push(paragraph);
    }
    if found.is_empty() {
        found.push((None, Vec::new()));
    }
    let notes = all.iter().filter(|one| one.part != Part::Body);
    found.last_mut().expect("至少有一章").1.extend(notes);
    found
}

const PAGE_OF: &str = "SELECT id, kind, name, note, previous, round, detail, characters,
            paragraphs, created_at, format, seq FROM versions
     WHERE manuscript = ?1 AND (created_at, seq) < (?2, ?3)
     ORDER BY created_at DESC, seq DESC LIMIT ?4";

/// 一页版本，新的在前。
pub fn page(
    connection: &mut Connection,
    manuscript: ManuscriptId,
    after: Option<&Cursor>,
) -> Result<(Page<Version>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, manuscript)?;
    let version = version(&now, None, Area::Versions)?;
    let (time, seq): (i64, i64) = record::from(after, (i64::MAX, i64::MAX))?;
    let mut query = now.prepare_cached(PAGE_OF).map_err(unreadable)?;
    let rows = query
        .query(params![manuscript.to_string(), time, seq, FETCH])
        .map_err(unreadable)?;
    let key = |row: &Row<'_>| Ok((row.get::<_, i64>(9)?, row.get::<_, i64>(11)?));
    let page = record::page(rows, read, key, |_| 0)?;
    drop(query);
    Ok((page, version))
}

fn read(row: &Row<'_>) -> Result<Version, ServiceError> {
    known_format(row.get(10).map_err(unreadable)?)?;
    let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
    let maybe = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
    Ok(Version {
        info: VersionInfo {
            id: parse(&text(0)?)?,
            kind: named(&text(1)?)?,
            name: text(2)?,
            note: maybe(3)?,
            previous: maybe(4)?.as_deref().map(parse).transpose()?,
            round: maybe(5)?.as_deref().map(parse).transpose()?,
            detail: json(&text(6)?)?,
        },
        characters: row.get(7).map_err(unreadable)?,
        paragraphs: row.get(8).map_err(unreadable)?,
        created_at: row.get(9).map_err(unreadable)?,
    })
}

const CONTENT: &str = "SELECT item.paragraph, body.part, body.level, body.text, body.attrs,
            body.format, item.place, chapter.place, chapter.title,
            CASE WHEN chapter.chapter <> versions.manuscript THEN chapter.chapter END
     FROM versions
     JOIN version_chapters AS chapter ON chapter.version = versions.id
     JOIN chapter_list_items AS item ON item.list = chapter.list
     JOIN paragraph_contents AS body ON body.hash = item.content
     WHERE versions.id = ?1 AND chapter.place >= ?2
         AND item.place > CASE WHEN chapter.place = ?2 THEN ?3 ELSE 0 END
     ORDER BY chapter.place, item.place LIMIT ?4";

/// 一个版本里的段，一次一页，和存进去时一样。版本存下就不改，所以没有分区版本。
pub fn content(
    connection: &Connection,
    version: VersionId,
    after: Option<&Cursor>,
) -> Result<Page<Paragraph>, ServiceError> {
    let (chapter, place): (i64, i64) = record::from(after, (0, 0))?;
    let mut query = connection.prepare_cached(CONTENT).map_err(unreadable)?;
    let rows = query
        .query(params![version.to_string(), chapter, place, FETCH])
        .map_err(unreadable)?;
    let read = |row: &Row<'_>| {
        known_format(row.get(5).map_err(unreadable)?)?;
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        // 一章的头一段是这一章开始的地方。
        let opens = row.get::<_, i64>(6).map_err(unreadable)? == 1;
        let chapter: Option<String> = row.get(9).map_err(unreadable)?;
        Ok(Paragraph {
            id: parse(&text(0)?)?,
            part: named(&text(1)?)?,
            level: row.get(2).map_err(unreadable)?,
            text: text(3)?,
            attrs: text(4)?,
            chapter: match chapter.filter(|_| opens) {
                Some(id) => Some(Chapter {
                    id: parse(&id)?,
                    title: row.get(8).map_err(unreadable)?,
                }),
                None => None,
            },
        })
    };
    let key = |row: &Row<'_>| Ok((row.get::<_, i64>(7)?, row.get::<_, i64>(6)?));
    record::page(rows, read, key, |one| one.text.len() + one.attrs.len())
}

// 从头扫：一本书定稿不过几次，不值得为它建索引，所以不在 `QUERIES` 里。
const FINAL: &str = "SELECT version FROM final_versions AS final
     WHERE NOT EXISTS (SELECT 1 FROM final_versions WHERE replaces = final.id)
     ORDER BY at DESC, id DESC LIMIT 1";

/// 这本书的哪一版算发稿，读书库。还没有定过的是空的。
///
/// 不看哪一行在最后：合并会把另一台电脑更早定的补在后面。没有被别的行顶替的才算；两台各定了一版的，
/// 用后定的。定新的一版时 `replaces` 写这里认出的那一行，`at` 要比已有的都大：两台电脑的钟不一样准。
pub fn final_version(connection: &Connection) -> Result<Option<VersionId>, ServiceError> {
    let found: Option<String> = connection
        .query_row(FINAL, [], |row| row.get(0))
        .optional()
        .map_err(unreadable)?;
    found.as_deref().map(parse).transpose()
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[PAGE_OF, CONTENT];
