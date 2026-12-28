//! 稿次、版本与比较。
//!
//! 版本是整部稿件在某一刻的样子，连同当时每条标记在哪里、处置到哪一步。段落内容和没动过的章只存一份，
//! 存下就不改。
//! 每一稿（[`rounds`]）收到时的样子也是一个版本。
//!
//! 恢复、返回和删掉导错的稿次怎么接，见 [`Change`] 所在的模块。

mod compare;
mod order;
mod places;
mod recorded;
mod removal;
mod restore;
mod returning;
mod reworded;
mod rewrite;
pub mod rounds;
mod settling;
#[cfg(test)]
mod tests;
mod written;

use std::{borrow::Cow, collections::HashMap};

pub use ai7_protocol::ops::versions::VersionKind;
use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, ParagraphId, RoundId, VersionId},
    message::{Area, DataVersion},
    ops::{
        manuscript as wire,
        versions::{self as listed, ReadVersionText, ReadVersions, SaveVersion},
    },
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
    record::{
        self, Cursor, FETCH, Page, corrupt, expect, json, known_format, name, named, refused,
    },
};
pub use compare::{compare, compare_chapter};
pub use recorded::{MarkThen, record_marks};
pub use removal::{remove_round, round_removal};
pub use restore::{
    Change, finish, keep, keep_seen, marks_once_restored, restore, restore_preview, restores,
};
pub use returning::{return_back, return_preview};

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
    /// 现在的稿件，连同现在的标记。`text` 是看到的“正文与结构”分区版本，变了就不存，免得存下的不是编辑
    /// 看到的。
    Current { text: DataVersion },
    /// 给出全部的段，按先后，正文和脚注各排各的。旧库的版本用它。那时的标记是什么样子不知道，不记。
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
    let (all, marks) = new.content.read(write, new.manuscript)?;
    let marks = marks.as_deref();
    store(
        write,
        new.manuscript,
        &new.info,
        &all,
        marks,
        new.created_at,
    )?;
    write.touch(book, Area::Versions)
}

/// 编辑起名存一版。总会存下，哪怕和上一版一样；存的是编辑看到的那一版正文，途中变了就不存。
pub fn save_named(write: &mut Write<'_>, asked: &SaveVersion) -> Result<(), ServiceError> {
    if asked.name.trim().is_empty() {
        return Err(refused("a version needs a name"));
    }
    let new = NewVersion {
        manuscript: asked.manuscript,
        base: asked.base,
        info: VersionInfo {
            id: asked.version,
            kind: VersionKind::Milestone,
            name: asked.name.clone(),
            note: asked.note.clone(),
            previous: None,
            round: restore::round(write, asked.manuscript)?,
            detail: Map::new(),
        },
        content: Content::Current { text: asked.text },
        created_at: None,
    };
    save(write, &new)
}

/// 要存的段，和知道的话，那时的标记。
type Read<'a> = (Cow<'a, [Paragraph]>, Option<Vec<MarkThen>>);

impl Content {
    fn read<'a>(
        &'a self,
        write: &Write<'_>,
        manuscript: ManuscriptId,
    ) -> Result<Read<'a>, ServiceError> {
        match self {
            Self::Current { text } => {
                expect(write, Area::Text, *text)?;
                let all = paragraphs::all(write, manuscript)?;
                let marks = recorded::now(write, manuscript, &all)?;
                Ok((Cow::Owned(all), Some(marks)))
            }
            Self::Given(all) => Ok((Cow::Borrowed(all), None)),
        }
    }
}

/// 一章存成的样子。`list` 由每一段的号和内容依次算出：相同就是一个字也没有变。
struct Laid<'a> {
    chapter: String,
    title: Option<&'a str>,
    list: Hash,
    items: Vec<(&'a Paragraph, Hash)>,
}

fn laid_out(manuscript: ManuscriptId, all: &[Paragraph]) -> Vec<Laid<'_>> {
    let laid = chapters(all).into_iter().map(|(chapter, paragraphs)| {
        let mut list = Digest::default();
        let mut items = Vec::with_capacity(paragraphs.len());
        for paragraph in paragraphs {
            let hash = paragraph.content_hash();
            list = list.text(&paragraph.id.to_string()).hash(&hash);
            items.push((paragraph, hash));
        }
        Laid {
            // 第一章以前的段没有章号，记成稿件自己的号。
            chapter: chapter.map_or(manuscript.to_string(), |chapter| chapter.id.to_string()),
            title: chapter.and_then(|chapter| chapter.title.as_deref()),
            list: list.done(),
            items,
        }
    });
    laid.collect()
}

/// 返回每一段的内容摘要。`marks` 是这时的标记，空的是不知道。
fn store(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    info: &VersionInfo,
    all: &[Paragraph],
    marks: Option<&[MarkThen]>,
    created_at: Option<i64>,
) -> Result<HashMap<ParagraphId, Hash>, ServiceError> {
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
    let chapters = laid_out(manuscript, all);
    let marks = marks.map(|marks| recorded::by_chapter(&chapters, marks));
    for (place, laid) in chapters.into_iter().enumerate() {
        for (paragraph, hash) in &laid.items {
            if hashes.insert(paragraph.id, *hash).is_some() {
                return Err(refused("the same paragraph twice in one version"));
            }
        }
        let new = write
            .execute(
                "INSERT INTO chapter_lists (hash, paragraphs) VALUES (?1, ?2)
                 ON CONFLICT DO NOTHING",
                params![laid.list, laid.items.len() as i64],
            )
            .map_err(not_written)?;
        if new > 0 {
            // 章的清单按段号和内容摘要去重。已有清单的段和内容也都在，不必把整章正文再交给数据库。
            let mut contents = write
                .prepare_cached(
                    "INSERT INTO paragraph_contents (hash, part, level, text, attrs)
                     VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING",
                )
                .map_err(not_written)?;
            for (paragraph, hash) in &laid.items {
                contents
                    .execute(params![
                        hash,
                        name(&paragraph.part),
                        paragraph.level,
                        paragraph.text,
                        paragraph.attrs
                    ])
                    .map_err(not_written)?;
            }
            let mut insert = write
                .prepare_cached(
                    "INSERT INTO chapter_list_items (list, place, paragraph, content)
                     VALUES (?1, ?2, ?3, ?4)",
                )
                .map_err(not_written)?;
            for (place, (paragraph, hash)) in laid.items.iter().enumerate() {
                insert
                    .execute(params![
                        laid.list,
                        place as i64 + 1,
                        paragraph.id.to_string(),
                        hash
                    ])
                    .map_err(not_written)?;
            }
        }
        write
            .execute(
                "INSERT INTO version_chapters (version, place, chapter, title, list, marks)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    info.id.to_string(),
                    place as i64 + 1,
                    laid.chapter,
                    laid.title,
                    laid.list,
                    marks.as_ref().map(|marks| &marks[place])
                ],
            )
            .map_err(not_written)?;
    }
    Ok(hashes)
}

const CHAPTERS_OF: &str =
    "SELECT chapter, title, list FROM version_chapters WHERE version = ?1 ORDER BY place";

/// 存下的一章：章号、章名和内容摘要。
type Kept = (String, Option<String>, Hash);

/// 一个版本的每一章。两个版本的都相同，字就是一模一样。
fn chapters_of(connection: &Connection, version: VersionId) -> Result<Vec<Kept>, ServiceError> {
    let mut query = connection.prepare_cached(CHAPTERS_OF).map_err(unreadable)?;
    let rows = query
        .query_map([version.to_string()], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .map_err(unreadable)?;
    rows.collect::<Result<_, _>>().map_err(unreadable)
}

fn same_text(kept: &[Kept], laid: &[Laid<'_>]) -> bool {
    let same = |(kept, laid): (&Kept, &Laid<'_>)| {
        (kept.0.as_str(), kept.1.as_deref(), kept.2)
            == (laid.chapter.as_str(), laid.title, laid.list)
    };
    kept.len() == laid.len() && kept.iter().zip(laid).all(same)
}

const STARTS_LIKE: &str = "SELECT v.id FROM versions AS v
     JOIN version_chapters AS c ON c.version = v.id AND c.place = 1
     WHERE v.manuscript = ?1 AND c.list = ?2 ORDER BY v.created_at DESC, v.seq DESC";

/// 和这个样子一模一样的一版，连标记也一样，有几版的给最近的。`marks` 是每一章要记下的标记。
fn twin(
    connection: &Connection,
    manuscript: ManuscriptId,
    laid: &[Laid<'_>],
    marks: &[String],
) -> Result<Option<VersionId>, ServiceError> {
    let alike: Vec<String> = {
        let mut query = connection.prepare_cached(STARTS_LIKE).map_err(unreadable)?;
        let rows = query
            .query_map(params![manuscript.to_string(), laid[0].list], |row| {
                row.get(0)
            })
            .map_err(unreadable)?;
        rows.collect::<Result<_, _>>().map_err(unreadable)?
    };
    for id in alike {
        let id = parse(&id)?;
        if same_text(&chapters_of(connection, id)?, laid) && recorded::same(connection, id, marks)?
        {
            return Ok(Some(id));
        }
    }
    Ok(None)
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

/// 列的先后和 [`PAGE_OF`] 一样。没有写是哪一稿的（早先的程序留的、旧库带来的），或者那一稿删掉了的，
/// 算在当时收到的那一稿里。
const LISTED: &str = "SELECT * FROM (
         SELECT v.id, v.kind, v.name, v.note, v.previous, coalesce(
                    (SELECT id FROM rounds WHERE id = v.round),
                    (SELECT r.id FROM rounds AS r JOIN versions AS got ON got.id = r.content
                     WHERE r.manuscript = v.manuscript
                         AND (got.created_at, got.seq) <= (v.created_at, v.seq)
                     ORDER BY got.created_at DESC, got.seq DESC LIMIT 1)) AS round,
                v.detail, v.characters, v.paragraphs, v.created_at, v.format, v.seq
         FROM versions AS v
         WHERE v.manuscript = ?1 AND (v.created_at, v.seq) < (?2, ?3))
     WHERE ?5 IS NULL OR round = ?5
     ORDER BY created_at DESC, seq DESC LIMIT ?4";

/// 一页版本，新的在前，标出哪一版算发稿。
pub fn list(
    connection: &mut Connection,
    asked: &ReadVersions,
) -> Result<(Page<listed::Version>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let version = version(&now, None, Area::Versions)?;
    let last = final_version(&now)?;
    let (time, seq): (i64, i64) = record::from(asked.after.as_ref(), (i64::MAX, i64::MAX))?;
    let mut query = now.prepare_cached(LISTED).map_err(unreadable)?;
    let rows = query
        .query(params![
            asked.manuscript.to_string(),
            time,
            seq,
            FETCH,
            asked.round.map(|round| round.to_string())
        ])
        .map_err(unreadable)?;
    let key = |row: &Row<'_>| Ok((row.get::<_, i64>(9)?, row.get::<_, i64>(11)?));
    let read = |row: &Row<'_>| {
        let one = read(row)?;
        Ok(listed::Version {
            id: one.info.id,
            kind: one.info.kind,
            name: one.info.name,
            note: one.info.note,
            round: one.info.round,
            is_final: last == Some(one.info.id),
            characters: one.characters,
            paragraphs: one.paragraphs,
            created_at: one.created_at,
        })
    };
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

/// 一个版本的全部段。有一段读不出来就不能拿来恢复或者比较，免得悄悄少一段。
fn whole(connection: &Connection, version: VersionId) -> Result<Vec<Paragraph>, ServiceError> {
    let (mut all, mut after) = (Vec::new(), None);
    loop {
        let page = content(connection, version, after.as_ref())?;
        if !page.unreadable.is_empty() {
            return Err(corrupt());
        }
        all.extend(page.items);
        after = page.next;
        if after.is_none() {
            return Ok(all);
        }
    }
}

/// 只读地看一版，正文在前，注文在后。
pub fn text(
    connection: &mut Connection,
    asked: &ReadVersionText,
) -> Result<Page<wire::Paragraph>, ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    restore::made_at(&now, asked.manuscript, asked.version)?;
    let page = content(&now, asked.version, asked.after.as_ref())?;
    Ok(Page {
        items: page.items.iter().map(shown).collect::<Result<_, _>>()?,
        unreadable: page.unreadable,
        next: page.next,
    })
}

/// 给前端看的一段。
fn shown(one: &Paragraph) -> Result<wire::Paragraph, ServiceError> {
    Ok(wire::Paragraph {
        id: one.id,
        text: one.text.clone(),
        level: one.level,
        chapter: one.chapter.clone(),
        anchors: one.anchors()?,
        cell: one.cell()?,
    })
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
pub(crate) const QUERIES: &[&str] = &[PAGE_OF, CONTENT, LISTED, CHAPTERS_OF, STARTS_LIKE];
