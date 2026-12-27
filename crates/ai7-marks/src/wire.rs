//! 照协议读标记。一页标记、下一条、计数、一条标记的决定和回复。
//!
//! 组里几条、几条写进了稿件、几条回复、是不是恢复旧版退回来的、改上去的字里哪几处原来看不见，在这里和标记
//! 一起读出来。
//!
//! 这里报的位置是给人看的：整段删掉的标记报在附近（`read::shown_at`）。要真位置的用
//! [`crate::get`] 和 [`crate::page`]。

use ai7_manuscript::record::{self, Page};
use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, MarkId, ReplyId},
    message::{Area, DataVersion},
    ops::marks as ops,
};
use ai7_store::{parse, queue::version, unreadable};
use rusqlite::{Connection, OptionalExtension};

use crate::{Filter, Kind, Mark, Reply, State, read, word};

pub fn page(
    connection: &mut Connection,
    asked: &ops::ReadMarks,
) -> Result<(Page<ops::Mark>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let filter = match &asked.which {
        ops::WhichMarks::Paragraphs { paragraphs } => Filter::On(paragraphs),
        ops::WhichMarks::Matching { filter } => Filter::Matching(filter),
        ops::WhichMarks::Unplaced => Filter::Unplaced,
        ops::WhichMarks::Conflicts => Filter::Conflicts,
        ops::WhichMarks::Unreviewed => Filter::Unreviewed,
    };
    let found = read::page_in(&now, asked.manuscript, filter, asked.after.as_ref())?;
    let version = version(&now, None, Area::Marks)?;
    let mut items = Vec::with_capacity(found.items.len());
    for mark in found.items {
        items.push(full(&now, mark)?);
    }
    let page = Page {
        items,
        unreadable: found.unreadable,
        next: found.next,
    };
    Ok((page, version))
}

pub fn next(
    connection: &mut Connection,
    asked: &ops::ReadNextMark,
) -> Result<(Option<ops::Mark>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Marks)?;
    let found = read::next(
        &now,
        asked.manuscript,
        &asked.filter,
        &asked.from,
        asked.backwards,
    )?;
    let found = found.map(|mark| full(&now, mark)).transpose()?;
    Ok((found, version))
}

pub fn counts(
    connection: &mut Connection,
    asked: &ops::ReadMarkCounts,
) -> Result<(ops::MarkCounts, DataVersion), ServiceError> {
    let (counts, version) = crate::counts(connection, asked.manuscript)?;
    let marks = counts
        .marks
        .into_iter()
        .map(|(state, kind, origin, count)| ops::MarkCount {
            state,
            kind,
            origin,
            count,
        });
    let counts = ops::MarkCounts {
        marks: marks.collect(),
        unplaced: counts.unplaced,
        conflicts: counts.conflicts,
        unreviewed: counts.unreviewed,
    };
    Ok((counts, version))
}

pub fn decisions(
    connection: &mut Connection,
    asked: &ops::ReadMarkThread,
) -> Result<(Page<ops::MarkDecision>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Marks)?;
    mine(&now, asked.manuscript, asked.mark)?;
    let found = crate::decisions(&now, asked.mark, asked.after.as_ref())?;
    let items = found.items.into_iter().map(|one| ops::MarkDecision {
        id: one.id,
        state: one.state,
        reason: one.reason,
        applied: one.applied,
        at: one.at.unwrap_or_default(),
    });
    let page = Page {
        items: items.collect(),
        unreadable: found.unreadable,
        next: found.next,
    };
    Ok((page, version))
}

/// 一组的回复都在头一条下面。
pub fn replies(
    connection: &mut Connection,
    asked: &ops::ReadMarkThread,
) -> Result<(Page<ops::MarkReply>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Marks)?;
    mine(&now, asked.manuscript, asked.mark)?;
    let head = head(&now, asked.mark)?;
    let found = crate::replies(&now, head, asked.after.as_ref())?;
    let mut bad = found.unreadable;
    let mut items = Vec::new();
    for Reply {
        id,
        author,
        body,
        at,
        ..
    } in found.items
    {
        match id.parse::<ReplyId>() {
            Ok(parsed) => items.push(ops::MarkReply {
                id: parsed,
                author,
                body,
                at: at.unwrap_or_default(),
            }),
            Err(_) => bad.push(id),
        }
    }
    let page = Page {
        items,
        unreadable: bad,
        next: found.next,
    };
    Ok((page, version))
}

const MINE: &str = "SELECT manuscript = ?2 FROM marks WHERE id = ?1";

/// 别的稿件的标记当作没有。删掉的标记，决定和回复仍可以读。
fn mine(
    connection: &Connection,
    manuscript: ManuscriptId,
    mark: MarkId,
) -> Result<(), ServiceError> {
    let found: Option<bool> = connection
        .prepare_cached(MINE)
        .and_then(|mut query| {
            query
                .query_row([mark.to_string(), manuscript.to_string()], |row| row.get(0))
                .optional()
        })
        .map_err(unreadable)?;
    match found {
        Some(false) => Err(ai7_protocol::error::ErrorKind::NotFound(
            ai7_protocol::error::NotFound::Mark,
        )
        .into()),
        _ => Ok(()),
    }
}

const HEAD: &str = "SELECT id FROM marks
     WHERE bundle = (SELECT bundle FROM marks WHERE id = ?1)
     ORDER BY bundle_place, id LIMIT 1";
const SIZE: &str = "SELECT count(*) FROM marks
     WHERE bundle = (SELECT bundle FROM marks WHERE id = ?1)";
/// 一组里写进了稿件的。
const WRITTEN: &str = "SELECT count(*) FROM marks
     WHERE bundle = (SELECT bundle FROM marks WHERE id = ?1)
         AND kind = 'suggestion' AND state = 'accepted'";
const REPLY_COUNT: &str = "SELECT count(*) FROM mark_replies WHERE mark = ?1";

fn head(connection: &Connection, mark: MarkId) -> Result<MarkId, ServiceError> {
    let found: Option<String> = connection
        .prepare_cached(HEAD)
        .and_then(|mut query| {
            query
                .query_row([mark.to_string()], |row| row.get(0))
                .optional()
        })
        .map_err(unreadable)?;
    found.as_deref().map_or(Ok(mark), parse)
}

fn count(connection: &Connection, sql: &str, mark: MarkId) -> Result<u32, ServiceError> {
    connection
        .prepare_cached(sql)
        .and_then(|mut query| query.query_row([mark.to_string()], |row| row.get(0)))
        .map_err(unreadable)
}

fn full(connection: &Connection, mark: Mark) -> Result<ops::Mark, ServiceError> {
    let (bundle, replies) = match mark.bundle {
        Some(bundle) => {
            let head = head(connection, mark.id)?;
            let bundle = ops::MarkBundle {
                id: bundle.id,
                place: bundle.place,
                size: count(connection, SIZE, mark.id)?,
                written: count(connection, WRITTEN, mark.id)?,
            };
            (Some(bundle), count(connection, REPLY_COUNT, head)?)
        }
        None => (None, count(connection, REPLY_COUNT, mark.id)?),
    };
    let returned = if mark.state == State::Open {
        returned(connection, mark.id)?
    } else {
        None
    };
    let hidden = match mark.kind {
        Kind::Suggestion => word::hidden_words(connection, mark.id)?,
        _ => Vec::new(),
    };
    let hidden = hidden.into_iter().map(|one| ops::HiddenWords {
        start: one.start,
        end: one.end,
        why: one.why,
    });
    let hidden: Vec<_> = hidden.collect();
    Ok(ops::Mark {
        id: mark.id,
        kind: mark.kind,
        position: read::shown_at(connection, &mark)?,
        placed: mark.placed,
        conflict: mark.conflict,
        quote: mark.quote,
        replacement: mark.replacement,
        hidden: (!hidden.is_empty()).then_some(hidden),
        body: mark.body,
        state: mark.state,
        source: mark.source,
        finding: mark.finding,
        round: mark.round,
        bundle,
        returned,
        replies,
        created_at: mark.created_at,
    })
}

/// 最近一次还没返回、把它退回来重新处置的恢复。
const RETURNED: &str = "SELECT m.effect, r.kept, r.last_decision
     FROM restore_marks AS m CROSS JOIN restores AS r ON r.id = m.restore
     WHERE m.mark = ?1 AND m.effect IN ('reopened', 'edited') AND r.kind = 'restore'
         AND NOT EXISTS (SELECT 1 FROM restores AS back WHERE back.returns = r.id)
     ORDER BY r.seq DESC LIMIT 1";
const LAST_SINCE: &str = "SELECT decision FROM mark_decisions
     WHERE mark = ?1 AND seq > ?2 ORDER BY seq DESC LIMIT 1";

/// 恢复以后又处置过的不再算。撤销不删决定的记录，只把状态退回去，所以看现在的状态是不是最后那次定的：
/// 不是，那次就已经撤掉了。
fn returned(
    connection: &Connection,
    mark: MarkId,
) -> Result<Option<ops::MarkReturned>, ServiceError> {
    let found: Option<(String, String, i64)> = connection
        .prepare_cached(RETURNED)
        .and_then(|mut query| {
            query
                .query_row([mark.to_string()], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .optional()
        })
        .map_err(unreadable)?;
    let Some((effect, kept, last_decision)) = found else {
        return Ok(None);
    };
    let since: Option<String> = connection
        .prepare_cached(LAST_SINCE)
        .and_then(|mut query| {
            query
                .query_row(rusqlite::params![mark.to_string(), last_decision], |row| {
                    row.get(0)
                })
                .optional()
        })
        .map_err(unreadable)?;
    if since.is_some_and(|state| state == record::name(&State::Open)) {
        return Ok(None);
    }
    let why = if effect == "reopened" {
        ops::ReturnedWhy::Accepted
    } else {
        ops::ReturnedWhy::Edited
    };
    Ok(Some(ops::MarkReturned {
        why,
        kept: parse(&kept)?,
    }))
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[MINE, HEAD, SIZE, WRITTEN, REPLY_COUNT, RETURNED, LAST_SINCE];
