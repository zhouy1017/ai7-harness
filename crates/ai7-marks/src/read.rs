use ai7_manuscript::{
    books::book_of,
    record::{self, Cursor, FETCH, Page, corrupt, json, known_format, name, named, refused},
};
use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, MarkId, ParagraphId},
    message::{Area, DataVersion},
    position::Position,
};
use ai7_store::{parse, queue::version, unreadable};
use rusqlite::{Connection, Row, params};

use crate::{Decision, Kind, Mark, Reply, State, still_there, text_ids};

/// 要哪些标记。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Filter<'a> {
    /// 稿件窗口里这几段上的，按给出的段的先后，再按位置。取下一页时要给同样的几段。
    On(&'a [ParagraphId]),
    /// 某种状态的某一类，按编号。
    Of(State, Kind),
    /// 全部待重定位的，按编号。改稿以后没有叫 [`recheck`](crate::recheck) 的不在里面。
    Unplaced,
}

macro_rules! mark_columns {
    () => {
        "SELECT m.id, m.kind, m.paragraph, m.range_start, m.range_end, m.placed, m.quote,
                m.replacement, m.body, m.state, m.finding, m.round, m.source, m.created_at,
                m.format, p.text"
    };
}

const ON: &str = concat!(
    mark_columns!(),
    ", wanted.key FROM json_each(?2) AS wanted
     CROSS JOIN marks AS m ON m.paragraph = wanted.value
     LEFT JOIN paragraphs AS p ON p.id = m.paragraph
     WHERE m.manuscript = ?1 AND (wanted.key, m.range_start, m.id) > (?3, ?4, ?5)
     ORDER BY wanted.key, m.range_start, m.id LIMIT ?6"
);
const OF: &str = concat!(
    mark_columns!(),
    " FROM marks AS m LEFT JOIN paragraphs AS p ON p.id = m.paragraph
     WHERE m.manuscript = ?1 AND m.state = ?2 AND m.kind = ?3 AND m.id > ?4
     ORDER BY m.id LIMIT ?5"
);
const UNPLACED: &str = concat!(
    mark_columns!(),
    " FROM marks AS m LEFT JOIN paragraphs AS p ON p.id = m.paragraph
     WHERE m.manuscript = ?1 AND m.placed = 0 AND m.id > ?2
     ORDER BY m.id LIMIT ?3"
);
const ONE: &str = concat!(
    mark_columns!(),
    " FROM marks AS m LEFT JOIN paragraphs AS p ON p.id = m.paragraph WHERE m.id = ?1"
);

/// 一页标记和“标记与处置”分区的版本，取自同一时刻。
pub fn page(
    connection: &mut Connection,
    manuscript: ManuscriptId,
    filter: Filter<'_>,
    after: Option<&Cursor>,
) -> Result<(Page<Mark>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, manuscript)?;
    let version = version(&now, None, Area::Marks)?;
    let manuscript = manuscript.to_string();
    let id = |row: &Row<'_>| row.get::<_, String>(0);
    let page = match filter {
        Filter::On(paragraphs) => {
            let (nth, start, last): (i64, i64, String) = Cursor::or(after, (-1, 0, String::new()))?;
            let mut query = now.prepare_cached(ON).map_err(unreadable)?;
            let rows = query
                .query(params![
                    manuscript,
                    text_ids(paragraphs),
                    nth,
                    start,
                    last,
                    FETCH
                ])
                .map_err(unreadable)?;
            let key = |row: &Row<'_>| Ok((row.get::<_, i64>(16)?, row.get::<_, i64>(3)?, id(row)?));
            record::page(rows, read, key, |_| 0)?
        }
        Filter::Of(state, kind) => {
            let last = Cursor::or(after, String::new())?;
            let mut query = now.prepare_cached(OF).map_err(unreadable)?;
            let rows = query
                .query(params![manuscript, name(&state), name(&kind), last, FETCH])
                .map_err(unreadable)?;
            record::page(rows, read, id, |_| 0)?
        }
        Filter::Unplaced => {
            let last = Cursor::or(after, String::new())?;
            let mut query = now.prepare_cached(UNPLACED).map_err(unreadable)?;
            let rows = query
                .query(params![manuscript, last, FETCH])
                .map_err(unreadable)?;
            record::page(rows, read, id, |_| 0)?
        }
    };
    Ok((page, version))
}

/// 一条标记。应用修改建议以前，在改稿的那次写入里用它再核一遍。
pub fn get(connection: &Connection, mark: MarkId) -> Result<Mark, ServiceError> {
    let mut query = connection.prepare_cached(ONE).map_err(unreadable)?;
    let mut rows = query.query([mark.to_string()]).map_err(unreadable)?;
    match rows.next().map_err(unreadable)? {
        Some(row) => read(row),
        None => Err(refused("no such mark")),
    }
}

fn read(row: &Row<'_>) -> Result<Mark, ServiceError> {
    known_format(row.get(14).map_err(unreadable)?)?;
    let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
    let maybe = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
    let placed: bool = row.get(5).map_err(unreadable)?;
    let mark = Mark {
        id: parse(&text(0)?)?,
        kind: named(&text(1)?)?,
        position: Position {
            paragraph: parse(&text(2)?)?,
            start: row.get(3).map_err(unreadable)?,
            end: row.get(4).map_err(unreadable)?,
        },
        placed: placed && there(row, 3, 4, 6, 15).map_err(unreadable)?,
        quote: text(6)?,
        replacement: maybe(7)?,
        body: maybe(8)?,
        state: named(&text(9)?)?,
        finding: maybe(10)?.as_deref().map(parse).transpose()?,
        round: maybe(11)?.as_deref().map(parse).transpose()?,
        source: json(&text(12)?)?,
        created_at: row.get(13).map_err(unreadable)?,
    };
    if (mark.kind == Kind::Suggestion) != mark.replacement.is_some() {
        return Err(corrupt());
    }
    Ok(mark)
}

/// 这一行的原文，在这一行带着的段落文字里还对不对得上。给出各自在第几列；段落停用了就对不上。
pub(crate) fn there(
    row: &Row<'_>,
    start: usize,
    end: usize,
    quote: usize,
    text: usize,
) -> rusqlite::Result<bool> {
    let (start, end) = (row.get(start)?, row.get(end)?);
    let quote = row.get_ref(quote)?.as_str()?;
    let text = row.get_ref(text)?.as_str_or_null()?;
    Ok(text.is_some_and(|text| still_there(text, start, end, quote)))
}

/// 标记栏上的各项计数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Counts {
    /// 每种状态每一类各几条，没有的不列。
    pub marks: Vec<(State, Kind, u32)>,
    /// 其中待重定位的，和 [`Filter::Unplaced`] 是同一批。
    pub unplaced: u32,
}

const COUNTS: &str =
    "SELECT state, kind, count(*) FROM marks WHERE manuscript = ?1 GROUP BY state, kind";
const UNPLACED_COUNT: &str = "SELECT count(*) FROM marks WHERE manuscript = ?1 AND placed = 0";

pub fn counts(
    connection: &mut Connection,
    manuscript: ManuscriptId,
) -> Result<(Counts, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, manuscript)?;
    let version = version(&now, None, Area::Marks)?;
    let id = manuscript.to_string();
    let mut query = now.prepare_cached(COUNTS).map_err(unreadable)?;
    let mut rows = query.query([&id]).map_err(unreadable)?;
    let mut marks = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        // 状态坏了的，列出来时会说是哪一条，这里数不进任何一类。
        if let (Ok(state), Ok(kind)) = (named(&text(0)?), named(&text(1)?)) {
            marks.push((state, kind, row.get(2).map_err(unreadable)?));
        }
    }
    let unplaced = now
        .query_row(UNPLACED_COUNT, [&id], |row| row.get(0))
        .map_err(unreadable)?;
    Ok((Counts { marks, unplaced }, version))
}

const DECISIONS: &str = "SELECT id, mark, decision, reason, applied, at, format, seq
     FROM mark_decisions WHERE mark = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3";

/// 对一条标记做过的决定，按先后。
pub fn decisions(
    connection: &Connection,
    mark: MarkId,
    after: Option<&Cursor>,
) -> Result<Page<Decision>, ServiceError> {
    let seq: i64 = Cursor::or(after, 0)?;
    let mut query = connection.prepare_cached(DECISIONS).map_err(unreadable)?;
    let rows = query
        .query(params![mark.to_string(), seq, FETCH])
        .map_err(unreadable)?;
    let read = |row: &Row<'_>| {
        known_format(row.get(6).map_err(unreadable)?)?;
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        Ok(Decision {
            id: parse(&text(0)?)?,
            mark: parse(&text(1)?)?,
            state: named(&text(2)?)?,
            reason: row.get(3).map_err(unreadable)?,
            applied: row.get(4).map_err(unreadable)?,
            at: row.get(5).map_err(unreadable)?,
        })
    };
    record::page(rows, read, |row| row.get::<_, i64>(7), |_| 0)
}

const REPLIES: &str = "SELECT id, mark, author, body, at, format, seq
     FROM mark_replies WHERE mark = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3";

/// 一条标记下面的回复，按先后。
pub fn replies(
    connection: &Connection,
    mark: MarkId,
    after: Option<&Cursor>,
) -> Result<Page<Reply>, ServiceError> {
    let seq: i64 = Cursor::or(after, 0)?;
    let mut query = connection.prepare_cached(REPLIES).map_err(unreadable)?;
    let rows = query
        .query(params![mark.to_string(), seq, FETCH])
        .map_err(unreadable)?;
    let read = |row: &Row<'_>| {
        known_format(row.get(5).map_err(unreadable)?)?;
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        Ok(Reply {
            id: text(0)?,
            mark: parse(&text(1)?)?,
            author: text(2)?,
            body: text(3)?,
            at: row.get(4).map_err(unreadable)?,
        })
    };
    record::page(rows, read, |row| row.get::<_, i64>(6), |_| 0)
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[
    ON,
    OF,
    UNPLACED,
    ONE,
    COUNTS,
    UNPLACED_COUNT,
    DECISIONS,
    REPLIES,
];
