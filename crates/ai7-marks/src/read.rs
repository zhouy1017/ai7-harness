use ai7_manuscript::{
    books::book_of,
    record::{self, Cursor, FETCH, Page, corrupt, json, known_format, name, named},
};
use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::{ManuscriptId, MarkId, ParagraphId},
    message::{Area, DataVersion},
    ops::marks::MarkFilter,
    position::Position,
};
use ai7_store::{parse, queue::version, unreadable};
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::{Bundle, Decision, Kind, Mark, Origin, Reply, State, still_there};

/// 要哪些标记。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Filter<'a> {
    /// 稿件窗口里这几段上的，按给出的段的先后，再按位置。取下一页时要给同样的几段。
    On(&'a [ParagraphId]),
    /// 某种状态的某一类，按编号。
    Of(State, Kind),
    /// 按条件，按在稿件里的先后。
    Matching(&'a MarkFilter),
    /// 全部待重定位的，按编号，只有还没处置的，不含冲突的。改稿以后没有叫 [`recheck`](crate::recheck) 的不在里面。
    Unplaced,
    /// 还没处置、和已经接受的另一条冲突的，按编号。
    Conflicts,
    /// 旧库带来、没经过复审的本地检查结果，按编号。别的取法和各项计数都不算它们（FR-REV-035）。
    Unreviewed,
}

macro_rules! mark_columns {
    () => {
        "SELECT m.id, m.kind, m.paragraph, m.range_start, m.range_end, m.placed, m.quote,
                m.replacement, m.body, m.state, m.finding, m.round, m.source, m.created_at,
                m.format, p.text, m.bundle, m.bundle_place, m.conflict"
    };
}

/// `?2` 是 `[段号, 停用了没有]` 的清单，见 [`with_gone`]。停用段上的只带还没处置的。
const ON: &str = concat!(
    mark_columns!(),
    ", wanted.key FROM json_each(?2) AS wanted
     CROSS JOIN marks AS m ON m.paragraph = wanted.value ->> 0
     LEFT JOIN paragraphs AS p ON p.id = m.paragraph
     WHERE m.manuscript = ?1 AND (wanted.key, m.range_start, m.id) > (?3, ?4, ?5)
         AND NOT m.unreviewed AND (wanted.value ->> 1 = 0 OR m.state = 'open')
     ORDER BY wanted.key, m.range_start, m.id LIMIT ?6"
);
/// 原处在这一段后面、下一段前面的停用段。
const GONE_AFTER: &str = "SELECT r.id FROM paragraphs AS p
     CROSS JOIN retired_paragraphs AS r ON r.manuscript = p.manuscript AND r.part = p.part
         AND r.place >= p.place
         AND r.place <= coalesce((SELECT n.place FROM paragraphs AS n
             WHERE n.manuscript = p.manuscript AND n.part = p.part AND (n.place, n.id) > (p.place, p.id)
             ORDER BY n.place, n.id LIMIT 1), 9223372036854775807)
     WHERE p.id = ?1 AND p.manuscript = ?2 AND (r.place, r.id) > (p.place, p.id)
         AND coalesce((r.place, r.id) < (SELECT n.place, n.id FROM paragraphs AS n
             WHERE n.manuscript = p.manuscript AND n.part = p.part AND (n.place, n.id) > (p.place, p.id)
             ORDER BY n.place, n.id LIMIT 1), 1)
     ORDER BY r.place, r.id";
/// 这一段前面再没有段时，原处在它前面的停用段。
const GONE_BEFORE: &str = "SELECT r.id FROM paragraphs AS p
     CROSS JOIN retired_paragraphs AS r ON r.manuscript = p.manuscript AND r.part = p.part
         AND r.place <= p.place
     WHERE p.id = ?1 AND p.manuscript = ?2 AND (r.place, r.id) < (p.place, p.id)
         AND NOT EXISTS (SELECT 1 FROM paragraphs AS b
             WHERE b.manuscript = p.manuscript AND b.part = p.part AND (b.place, b.id) < (p.place, p.id))
     ORDER BY r.place, r.id";

/// 要看的几段，加上整段删掉了、原处挨着它们的那些段：那些段上的标记跟着原处读出来，前面没有段的跟着
/// 后面那一段。按读的先后。
fn with_gone(
    connection: &Connection,
    manuscript: &str,
    paragraphs: &[ParagraphId],
) -> Result<String, ServiceError> {
    let mut all: Vec<(String, u8)> = Vec::with_capacity(paragraphs.len());
    for paragraph in paragraphs {
        let paragraph = paragraph.to_string();
        let gone = |sql: &str, all: &mut Vec<(String, u8)>| -> Result<(), ServiceError> {
            let mut query = connection.prepare_cached(sql).map_err(unreadable)?;
            let mut rows = query
                .query(params![paragraph, manuscript])
                .map_err(unreadable)?;
            while let Some(row) = rows.next().map_err(unreadable)? {
                all.push((row.get(0).map_err(unreadable)?, 1));
            }
            Ok(())
        };
        gone(GONE_BEFORE, &mut all)?;
        all.push((paragraph.clone(), 0));
        gone(GONE_AFTER, &mut all)?;
    }
    Ok(serde_json::to_string(&all).expect("都能写成 JSON"))
}

const OF: &str = concat!(
    mark_columns!(),
    " FROM marks AS m LEFT JOIN paragraphs AS p ON p.id = m.paragraph
     WHERE m.manuscript = ?1 AND m.state = ?2 AND m.kind = ?3 AND m.id > ?4
         AND NOT m.unreviewed
     ORDER BY m.id LIMIT ?5"
);
const UNPLACED: &str = concat!(
    mark_columns!(),
    " FROM marks AS m LEFT JOIN paragraphs AS p ON p.id = m.paragraph
     WHERE m.manuscript = ?1 AND m.placed = 0 AND m.id > ?2
         AND m.conflict IS NULL AND m.state = 'open' AND NOT m.unreviewed
     ORDER BY m.id LIMIT ?3"
);
const CONFLICTS: &str = concat!(
    mark_columns!(),
    " FROM marks AS m LEFT JOIN paragraphs AS p ON p.id = m.paragraph
     WHERE m.manuscript = ?1 AND m.conflict IS NOT NULL AND m.id > ?2
         AND m.state = 'open' AND NOT m.unreviewed
     ORDER BY m.id LIMIT ?3"
);
const UNREVIEWED: &str = concat!(
    mark_columns!(),
    " FROM marks AS m LEFT JOIN paragraphs AS p ON p.id = m.paragraph
     WHERE m.manuscript = ?1 AND m.id > ?2 AND m.unreviewed
     ORDER BY m.id LIMIT ?3"
);
const ONE: &str = concat!(
    mark_columns!(),
    " FROM marks AS m LEFT JOIN paragraphs AS p ON p.id = m.paragraph WHERE m.id = ?1"
);

/// 标记在稿件里排在哪里：正文、脚注、尾注，再按段的次序。停用的段按停用时的位置。
macro_rules! rank {
    () => {
        "CASE coalesce(p.part, r.part) WHEN 'body' THEN 0 WHEN 'footnote' THEN 1
              WHEN 'endnote' THEN 2 ELSE 3 END"
    };
}

macro_rules! matching {
    ($tail:expr) => {
        concat!(
            mark_columns!(),
            ", ",
            rank!(),
            ", coalesce(p.place, r.place, 0) FROM marks AS m
             LEFT JOIN paragraphs AS p ON p.id = m.paragraph
             LEFT JOIN retired_paragraphs AS r ON r.id = m.paragraph
             WHERE m.manuscript = ?1
                 AND m.state IN (SELECT wanted.value FROM json_each(?2) AS wanted)
                 AND m.kind IN (SELECT wanted.value FROM json_each(?3) AS wanted)
                 AND coalesce(m.origin, '') IN (SELECT wanted.value FROM json_each(?4) AS wanted)
                 AND NOT m.unreviewed ",
            $tail
        )
    };
}

const MATCHING: &str = matching!(concat!(
    "AND (",
    rank!(),
    ", coalesce(p.place, r.place, 0), m.paragraph, m.range_start, m.id) > (?5, ?6, ?7, ?8, ?9)
     ORDER BY 20, 21, m.paragraph, m.range_start, m.id LIMIT ?10"
));
const AFTER: &str = matching!(concat!(
    "AND (",
    rank!(),
    ", coalesce(p.place, r.place, 0), m.paragraph, m.range_start) > (?5, ?6, ?7, ?8)
     ORDER BY 20, 21, m.paragraph, m.range_start, m.id"
));
const BEFORE_IT: &str = matching!(concat!(
    "AND (",
    rank!(),
    ", coalesce(p.place, r.place, 0), m.paragraph, m.range_start) < (?5, ?6, ?7, ?8)
     ORDER BY 20 DESC, 21 DESC, m.paragraph DESC, m.range_start DESC, m.id DESC"
));
const WHERE_IS: &str =
    "SELECT CASE part WHEN 'body' THEN 0 WHEN 'footnote' THEN 1 ELSE 2 END, place
     FROM paragraphs WHERE id = ?1
     UNION ALL
     SELECT CASE part WHEN 'body' THEN 0 WHEN 'footnote' THEN 1 ELSE 2 END, place
     FROM retired_paragraphs WHERE id = ?1 LIMIT 1";

/// 条件里的三项，写成查询认得的样子。空的是都要。
fn wanted(filter: &MarkFilter) -> [String; 3] {
    fn list<T: serde::Serialize + Copy>(given: &[T], all: &[T]) -> Vec<String> {
        let given = if given.is_empty() { all } else { given };
        given.iter().map(|one| name(one)).collect()
    }
    let states = list(
        &filter.states,
        &[
            State::Open,
            State::Accepted,
            State::Rejected,
            State::Resolved,
        ],
    );
    let kinds = list(
        &filter.kinds,
        &[Kind::Suggestion, Kind::Comment, Kind::Note, Kind::Highlight],
    );
    let mut origins = list(
        &filter.origins,
        &[Origin::Editor, Origin::Model, Origin::Author],
    );
    // 来源读不出来的，只在不挑来源时列。
    if filter.origins.is_empty() {
        origins.push(String::new());
    }
    [states, kinds, origins].map(|one| serde_json::to_string(&one).expect("都能写成 JSON"))
}

/// 一页标记和“标记与处置”分区的版本，取自同一时刻。位置是库里真正记着的，段删掉了也不挪。
pub fn page(
    connection: &mut Connection,
    manuscript: ManuscriptId,
    filter: Filter<'_>,
    after: Option<&Cursor>,
) -> Result<(Page<Mark>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Marks)?;
    Ok((page_in(&now, manuscript, filter, after)?, version))
}

pub(crate) fn page_in(
    now: &Connection,
    manuscript: ManuscriptId,
    filter: Filter<'_>,
    after: Option<&Cursor>,
) -> Result<Page<Mark>, ServiceError> {
    book_of(now, manuscript)?;
    let manuscript = manuscript.to_string();
    let id = |row: &Row<'_>| row.get::<_, String>(0);
    let page = match filter {
        Filter::On(paragraphs) => {
            let (nth, start, last): (i64, i64, String) =
                record::from(after, (-1, 0, String::new()))?;
            let wanted = with_gone(now, &manuscript, paragraphs)?;
            let mut query = now.prepare_cached(ON).map_err(unreadable)?;
            let rows = query
                .query(params![manuscript, wanted, nth, start, last, FETCH])
                .map_err(unreadable)?;
            let key = |row: &Row<'_>| Ok((row.get::<_, i64>(19)?, row.get::<_, i64>(3)?, id(row)?));
            record::page(rows, read, key, |_| 0)?
        }
        Filter::Matching(filter) => {
            let (rank, place, paragraph, start, last): (i64, i64, String, i64, String) =
                record::from(after, (-1, 0, String::new(), 0, String::new()))?;
            let [states, kinds, origins] = wanted(filter);
            let mut query = now.prepare_cached(MATCHING).map_err(unreadable)?;
            let rows = query
                .query(params![
                    manuscript, states, kinds, origins, rank, place, paragraph, start, last, FETCH
                ])
                .map_err(unreadable)?;
            let key = |row: &Row<'_>| {
                Ok((
                    row.get::<_, i64>(19)?,
                    row.get::<_, i64>(20)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    id(row)?,
                ))
            };
            record::page(rows, read, key, |_| 0)?
        }
        Filter::Of(state, kind) => {
            let last = record::from(after, String::new())?;
            let mut query = now.prepare_cached(OF).map_err(unreadable)?;
            let rows = query
                .query(params![manuscript, name(&state), name(&kind), last, FETCH])
                .map_err(unreadable)?;
            record::page(rows, read, id, |_| 0)?
        }
        Filter::Unplaced | Filter::Conflicts | Filter::Unreviewed => {
            let sql = match filter {
                Filter::Unplaced => UNPLACED,
                Filter::Conflicts => CONFLICTS,
                _ => UNREVIEWED,
            };
            let last = record::from(after, String::new())?;
            let mut query = now.prepare_cached(sql).map_err(unreadable)?;
            let rows = query
                .query(params![manuscript, last, FETCH])
                .map_err(unreadable)?;
            record::page(rows, read, id, |_| 0)?
        }
    };
    Ok(page)
}

/// 排在这一处之后（`backwards` 是之前）的头一条。段号不认得的，当作没有下一条。
pub(crate) fn next(
    now: &Connection,
    manuscript: ManuscriptId,
    filter: &MarkFilter,
    from: &Position,
    backwards: bool,
) -> Result<Option<Mark>, ServiceError> {
    book_of(now, manuscript)?;
    let paragraph = from.paragraph.to_string();
    let found: Option<(i64, i64)> = now
        .prepare_cached(WHERE_IS)
        .and_then(|mut query| {
            query
                .query_row([&paragraph], |row| Ok((row.get(0)?, row.get(1)?)))
                .optional()
        })
        .map_err(unreadable)?;
    let Some((rank, place)) = found else {
        return Ok(None);
    };
    let [states, kinds, origins] = wanted(filter);
    let sql = if backwards { BEFORE_IT } else { AFTER };
    let mut query = now.prepare_cached(sql).map_err(unreadable)?;
    let mut rows = query
        .query(params![
            manuscript.to_string(),
            states,
            kinds,
            origins,
            rank,
            place,
            paragraph,
            from.start
        ])
        .map_err(unreadable)?;
    // 读不出来的跳过，找下一条。报出去的位置和出发处一样的也跳过：整段删掉的标记报在原处旁边，
    // 不跳过就总是找回它自己。
    while let Some(row) = rows.next().map_err(unreadable)? {
        if let Ok(mark) = read(row)
            && shown_at(now, &mark)? != *from
        {
            return Ok(Some(mark));
        }
    }
    Ok(None)
}

const RETIRED_SPOT: &str = "SELECT manuscript, part, place FROM retired_paragraphs WHERE id = ?1";
const LIVE_BEFORE: &str = "SELECT id, text FROM paragraphs
     WHERE manuscript = ?1 AND part = ?2 AND (place, id) < (?3, ?4)
     ORDER BY place DESC, id DESC LIMIT 1";
const LIVE_AFTER: &str = "SELECT id FROM paragraphs
     WHERE manuscript = ?1 AND part = ?2 AND (place, id) > (?3, ?4)
     ORDER BY place, id LIMIT 1";

/// 读出去时这条标记报在哪里。整段删掉的，页面上没有那一段：报在原处前面那一段的末尾，前面没有段的
/// 报在后面那一段的开头。`placed` 仍是假的，库里记的不动。只给 [`wire`](crate::wire) 用，导出和合并
/// 不能用它。
pub(crate) fn shown_at(connection: &Connection, mark: &Mark) -> Result<Position, ServiceError> {
    if mark.placed {
        return Ok(mark.position);
    }
    let paragraph = mark.position.paragraph.to_string();
    let gone: Option<(String, String, i64)> = connection
        .prepare_cached(RETIRED_SPOT)
        .and_then(|mut query| {
            query
                .query_row([&paragraph], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .optional()
        })
        .map_err(unreadable)?;
    let Some((manuscript, part, place)) = gone else {
        return Ok(mark.position);
    };
    let spot = params![manuscript, part, place, paragraph];
    let before: Option<(String, String)> = connection
        .prepare_cached(LIVE_BEFORE)
        .and_then(|mut query| {
            query
                .query_row(spot, |row| Ok((row.get(0)?, row.get(1)?)))
                .optional()
        })
        .map_err(unreadable)?;
    let (paragraph, at) = match before {
        Some((id, text)) => (id, ai7_text::utf16_len(&text)),
        None => {
            let after: Option<String> = connection
                .prepare_cached(LIVE_AFTER)
                .and_then(|mut query| {
                    query
                        .query_row(params![manuscript, part, place, paragraph], |row| {
                            row.get(0)
                        })
                        .optional()
                })
                .map_err(unreadable)?;
            match after {
                Some(id) => (id, 0),
                None => return Ok(mark.position),
            }
        }
    };
    Ok(Position {
        paragraph: parse(&paragraph)?,
        start: at,
        end: at,
    })
}

/// 一条标记，位置是库里真正记着的。应用修改建议以前，在改稿的那次写入里用它再核一遍。
pub fn get(connection: &Connection, mark: MarkId) -> Result<Mark, ServiceError> {
    let mut query = connection.prepare_cached(ONE).map_err(unreadable)?;
    let mut rows = query.query([mark.to_string()]).map_err(unreadable)?;
    match rows.next().map_err(unreadable)? {
        Some(row) => read(row),
        None => Err(ErrorKind::NotFound(NotFound::Mark).into()),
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
        conflict: maybe(18)?.as_deref().map(parse).transpose()?,
        quote: text(6)?,
        replacement: maybe(7)?,
        body: maybe(8)?,
        state: named(&text(9)?)?,
        finding: maybe(10)?.as_deref().map(parse).transpose()?,
        round: maybe(11)?.as_deref().map(parse).transpose()?,
        source: json(&text(12)?)?,
        bundle: match maybe(16)? {
            Some(id) => Some(Bundle {
                id: parse(&id)?,
                place: row.get(17).map_err(unreadable)?,
            }),
            None => None,
        },
        created_at: row.get(13).map_err(unreadable)?,
    };
    if (mark.kind == Kind::Suggestion) != mark.replacement.is_some() {
        return Err(corrupt());
    }
    Ok(mark)
}

const BEFORE: &str = "SELECT CASE WHEN json_valid(source) THEN
         nullif(json_extract(source, '$.legacy.before'), quote) END FROM marks WHERE id = ?1";

/// 改前的原文。只有旧库带来、[`Mark::quote`] 记的已经是改后文字的建议才有：旧版把写进稿件的建议的原文
/// 改记成了改后的。别的标记，改前的原文就是 `quote`。
pub fn before(connection: &Connection, mark: MarkId) -> Result<Option<String>, ServiceError> {
    connection
        .query_row(BEFORE, [mark.to_string()], |row| row.get(0))
        .map_err(unreadable)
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
    /// 每种状态、每一类、谁提的各几条，没有的不列。来源读不出来的，谁提的是空的。
    pub marks: Vec<(State, Kind, Option<Origin>, u32)>,
    /// 其中待重定位的，和 [`Filter::Unplaced`] 是同一批。处置完的原文换掉是正常的，不算。
    pub unplaced: u32,
    /// 其中冲突的，和 [`Filter::Conflicts`] 是同一批。
    pub conflicts: u32,
    /// 没经过复审、上面几项都没算进去的，和 [`Filter::Unreviewed`] 是同一批。
    pub unreviewed: u32,
}

/// 几项计数一遍数完，只走 `marks_by_count` 索引，不碰标记本身。
const COUNTS: &str = "SELECT state, kind, origin, unreviewed, placed = 0, count(*),
         conflict IS NOT NULL
     FROM marks
     WHERE manuscript = ?1 GROUP BY state, kind, origin, unreviewed, placed, conflict IS NOT NULL";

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
    let mut marks: Vec<(State, Kind, Option<Origin>, u32)> = Vec::new();
    let (mut unplaced, mut conflicts, mut unreviewed) = (0, 0, 0);
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        let flag = |at: usize| row.get::<_, bool>(at).map_err(unreadable);
        let count: u32 = row.get(5).map_err(unreadable)?;
        if flag(3)? {
            unreviewed += count;
            continue;
        }
        let state = named(&text(0)?);
        match (flag(6)?, flag(4)?) {
            (true, _) if state == Ok(State::Open) => conflicts += count,
            (false, true) if state == Ok(State::Open) => unplaced += count,
            _ => {}
        }
        let origin: Option<String> = row.get(2).map_err(unreadable)?;
        let origin = origin.and_then(|origin| named(&origin).ok());
        // 状态坏了的，列出来时会说是哪一条，这里数不进任何一类。
        if let (Ok(state), Ok(kind)) = (state, named(&text(1)?)) {
            // 同样的按放没放好、冲不冲突分成了几行，挨在一起。
            match marks.last_mut() {
                Some(last) if (last.0, last.1, last.2) == (state, kind, origin) => last.3 += count,
                _ => marks.push((state, kind, origin, count)),
            }
        }
    }
    Ok((
        Counts {
            marks,
            unplaced,
            conflicts,
            unreviewed,
        },
        version,
    ))
}

const DECISIONS: &str = "SELECT id, mark, decision, reason, applied, at, format, seq
     FROM mark_decisions WHERE mark = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3";

/// 对一条标记做过的决定，按先后。
pub fn decisions(
    connection: &Connection,
    mark: MarkId,
    after: Option<&Cursor>,
) -> Result<Page<Decision>, ServiceError> {
    let seq: i64 = record::from(after, 0)?;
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
    let seq: i64 = record::from(after, 0)?;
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
    RETIRED_SPOT,
    LIVE_BEFORE,
    LIVE_AFTER,
    ON,
    GONE_AFTER,
    GONE_BEFORE,
    OF,
    UNPLACED,
    CONFLICTS,
    UNREVIEWED,
    ONE,
    BEFORE,
    COUNTS,
    DECISIONS,
    REPLIES,
    MATCHING,
    AFTER,
    BEFORE_IT,
    WHERE_IS,
];
