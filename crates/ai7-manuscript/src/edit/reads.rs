//! 目录，和“从某一版到现在改了哪几段”。

use std::collections::HashSet;

use ai7_protocol::{
    error::ServiceError,
    ids::ParagraphId,
    message::{Area, DataVersion},
    ops::manuscript::{
        self as wire, OutlineItem, Part, PlacedParagraph, ReadOutline, ReadTextChanges, TextChanges,
    },
    page::Page,
};
use ai7_store::{parse, queue::version, unreadable};
use rusqlite::{Connection, params};

use super::{step, touched};
use crate::{
    books::book_of,
    paragraphs::{self, PARTS, Paragraph},
    record::{FETCH, from, page},
};

// 字数按字符数，和一本书的总字数是一个数法。
const OUTLINE: &str = "WITH body AS (
         SELECT p.id, p.level, p.text, c.id AS chapter, c.title,
                row_number() OVER spot - 1 AS number,
                sum(length(p.text)) OVER spot - length(p.text) AS before
         FROM paragraphs AS p LEFT JOIN chapters AS c ON c.opens = p.id
         WHERE p.manuscript = ?1 AND p.part = 'body'
         WINDOW spot AS (ORDER BY p.place, p.id)
     ), listed AS (
         SELECT *, lead(before) OVER (ORDER BY number) AS until FROM body
         WHERE level > 0 OR chapter IS NOT NULL
     )
     SELECT id, number, chapter, coalesce(title, text), level,
            coalesce(until, (SELECT sum(length(text)) FROM paragraphs
                             WHERE manuscript = ?1 AND part = 'body')) - before
     FROM listed WHERE number > ?2 ORDER BY number LIMIT ?3";

/// 一页目录：每一章，和每一个标题，按先后。
pub fn outline(
    connection: &mut Connection,
    read: &ReadOutline,
) -> Result<(Page<OutlineItem>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, read.manuscript)?;
    let version = version(&now, None, Area::Text)?;
    let after: i64 = from(read.after.as_ref(), -1)?;
    let mut query = now.prepare_cached(OUTLINE).map_err(unreadable)?;
    let rows = query
        .query(params![read.manuscript.to_string(), after, FETCH])
        .map_err(unreadable)?;
    let item = |row: &rusqlite::Row<'_>| {
        let chapter: Option<String> = row.get(2).map_err(unreadable)?;
        Ok(OutlineItem {
            paragraph: parse(&row.get::<_, String>(0).map_err(unreadable)?)?,
            number: row.get(1).map_err(unreadable)?,
            chapter: chapter.as_deref().map(parse).transpose()?,
            title: row.get(3).map_err(unreadable)?,
            level: row.get(4).map_err(unreadable)?,
            characters: row.get(5).map_err(unreadable)?,
        })
    };
    let key = |row: &rusqlite::Row<'_>| row.get::<_, i64>(1);
    let found = page(rows, item, key, |one| one.title.len())?;
    drop(query);
    Ok((found, version))
}

/// 最多列多少段、多少字节文字。再多就让前端从头读，那样更快，也装得进一帧。
const MOST: usize = 200;
const MOST_BYTES: usize = 1024 * 1024;

const NEWEST: &str = "SELECT seq, text_version FROM edits WHERE manuscript = ?1 ORDER BY seq DESC";

/// 从 `since` 那一版到现在，动过的是哪几段，现在各是什么样子、在哪里。
///
/// 只有每一版都记在操作日志里才说得清；恢复旧版、收返稿不记，这时让前端从头读。
pub fn changes(
    connection: &mut Connection,
    read: &ReadTextChanges,
) -> Result<(TextChanges, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, read.manuscript)?;
    let version = version(&now, None, Area::Text)?;
    Ok((
        since(&now, read, version)?.unwrap_or(TextChanges::Everything),
        version,
    ))
}

fn since(
    now: &Connection,
    read: &ReadTextChanges,
    version: DataVersion,
) -> Result<Option<TextChanges>, ServiceError> {
    let mut query = now.prepare_cached(NEWEST).map_err(unreadable)?;
    let mut rows = query
        .query([read.manuscript.to_string()])
        .map_err(unreadable)?;
    let mut at = version.0;
    // 正在数的是哪一版。一次写入可以记几行（一批接受，一条一行），版本只涨一次。
    let mut counting = None;
    let mut found = HashSet::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let steps = step::load(now, row.get(0).map_err(unreadable)?)?;
        if steps.is_empty() {
            // 只动了标记。
            continue;
        }
        let of = row.get::<_, i64>(1).map_err(unreadable)? as u64;
        if counting != Some(of) {
            if at <= read.since.0 {
                break;
            }
            if of != at {
                return Ok(None);
            }
            at -= 1;
            counting = Some(of);
        }
        found.extend(touched(&steps));
        if found.len() > MOST {
            return Ok(None);
        }
    }
    if at != read.since.0 {
        return Ok(None);
    }

    let mut removed = Vec::new();
    let mut placed: Vec<(Part, i64, Paragraph)> = Vec::new();
    let mut bytes = 0;
    for id in found {
        match paragraphs::placed(now, read.manuscript, id)? {
            Some((place, one)) => {
                bytes += one.text.len() + one.attrs.len();
                placed.push((one.part, place, one));
            }
            None => removed.push(id),
        }
    }
    if bytes > MOST_BYTES {
        return Ok(None);
    }
    removed.sort_unstable_by_key(ParagraphId::to_string);
    let order = |part: &Part| PARTS.iter().position(|one| one == part);
    placed.sort_by_cached_key(|(part, place, one)| (order(part), *place, one.id.to_string()));
    let changed = placed
        .into_iter()
        .map(|(part, _, one)| {
            Ok(PlacedParagraph {
                part,
                after: paragraphs::previous(now, read.manuscript, one.id)?,
                paragraph: shown(one)?,
            })
        })
        .collect::<Result<_, ServiceError>>()?;
    Ok(Some(TextChanges::Some { removed, changed }))
}

fn shown(one: Paragraph) -> Result<wire::Paragraph, ServiceError> {
    Ok(wire::Paragraph {
        id: one.id,
        anchors: one.anchors()?,
        cell: one.cell()?,
        level: one.level,
        chapter: one.chapter,
        text: one.text,
    })
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[NEWEST];
