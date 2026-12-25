//! 操作日志里的一步一步：哪几步还算数，现在能撤销、能重做哪一步。

use std::collections::HashSet;

use ai7_protocol::{
    error::ServiceError,
    ids::{IntentId, ManuscriptId},
    message::DataVersion,
    ops::manuscript::{EditHistory, EditKind, EditStep, ReadEditHistory},
};
use ai7_store::{parse, queue::Write, unreadable};
use rusqlite::{Connection, OptionalExtension};

use super::history_version;
use crate::{
    books::book_of,
    record::{corrupt, named},
};

/// 一步：`intent` 相同、挨着的几次提交。
pub(super) struct Group {
    pub intent: IntentId,
    pub kind: EditKind,
    /// 撤销的是哪一步。
    pub undoes: Option<IntentId>,
    /// 现在顶的是谁。重做把原来那一步又做了一遍，顶的是原来那一步；别的都是自己。
    pub stands_for: IntentId,
    pub at: i64,
    /// 日志里的行号，早的在前。
    pub rows: Vec<i64>,
}

const LOG: &str = "SELECT seq, coalesce(intent, id), kind, undoes, at, text_version, marks_version
     FROM edits WHERE manuscript = ?1 ORDER BY seq DESC";
const NEWEST: &str = "SELECT coalesce(intent, id), kind, text_version, marks_version
     FROM edits WHERE manuscript = ?1 ORDER BY seq DESC LIMIT 1";
// 合并备份带来的恢复是在别的电脑上做的，版本号写的是 0，不是这个库的界。
const RESTORED: &str = "SELECT text_version, marks_version FROM restores
     WHERE manuscript = ?1 AND text_version > 0 ORDER BY seq DESC LIMIT 1";
const STEP: &str = "SELECT kind, undoes, at FROM (
         SELECT kind, undoes, at, seq FROM edits WHERE intent = ?1
         UNION ALL
         SELECT kind, undoes, at, seq FROM edits WHERE id = ?1 AND intent IS NULL)
     ORDER BY seq DESC LIMIT 1";

/// 从最近的一步往回，一步一步交给 `each`，另说它还算不算数：撤销过的、重做过的那次撤销，都不算了。
/// `each` 答 `false` 就停。恢复过旧版的，只到最近一次恢复为止：再往前的，动的已经不是现在这份稿子。
pub(super) fn newest_first(
    connection: &Connection,
    manuscript: ManuscriptId,
    mut each: impl FnMut(Group, bool) -> Result<bool, ServiceError>,
) -> Result<(), ServiceError> {
    let restored = restored(connection, manuscript)?;
    let mut gone = HashSet::new();
    let mut take = |mut group: Group| {
        group.rows.reverse();
        let counts = !gone.contains(&group.stands_for);
        // 撤销过的重做，它撤掉的那次撤销也早就不算了。
        if (counts || group.stands_for != group.intent)
            && let Some(undone) = group.undoes
        {
            gone.insert(undone);
        }
        each(group, counts)
    };
    let mut query = connection.prepare_cached(LOG).map_err(unreadable)?;
    let mut rows = query.query([manuscript.to_string()]).map_err(unreadable)?;
    let mut group: Option<Group> = None;
    while let Some(row) = rows.next().map_err(unreadable)? {
        let versions: (i64, Option<i64>) = (
            row.get(5).map_err(unreadable)?,
            row.get(6).map_err(unreadable)?,
        );
        if restored.is_some_and(|(text, marks)| versions <= (text, Some(marks))) {
            break;
        }
        let seq = row.get(0).map_err(unreadable)?;
        let intent = parse(&row.get::<_, String>(1).map_err(unreadable)?)?;
        if let Some(group) = &mut group
            && group.intent == intent
        {
            group.rows.push(seq);
            continue;
        }
        let undoes: Option<String> = row.get(3).map_err(unreadable)?;
        let undoes: Option<IntentId> = undoes.as_deref().map(parse).transpose()?;
        let again = match undoes {
            Some(undone) => step(connection, undone)?.ok_or_else(corrupt)?.1,
            None => None,
        };
        let next = Group {
            intent,
            kind: named(&row.get::<_, String>(2).map_err(unreadable)?)?,
            undoes,
            stands_for: again.unwrap_or(intent),
            at: row.get(4).map_err(unreadable)?,
            rows: vec![seq],
        };
        if let Some(done) = group.replace(next)
            && !take(done)?
        {
            return Ok(());
        }
    }
    group.map_or(Ok(()), |last| take(last).map(drop))
}

/// 一步做的是什么，撤销的是谁，什么时候做的。没有这一步就是空的。
fn step(
    connection: &Connection,
    intent: IntentId,
) -> Result<Option<(EditKind, Option<IntentId>, i64)>, ServiceError> {
    let found: Option<(String, Option<String>, i64)> = connection
        .prepare_cached(STEP)
        .and_then(|mut query| {
            query
                .query_row([intent.to_string()], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .optional()
        })
        .map_err(unreadable)?;
    found
        .map(|(kind, undoes, at)| {
            Ok((named(&kind)?, undoes.as_deref().map(parse).transpose()?, at))
        })
        .transpose()
}

/// 这一次提交记在哪一步名下：接着最后一步的就是同一步；同一个号中间隔了别的，另起一步。
pub(super) fn own_step(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    intent: IntentId,
    kind: EditKind,
) -> Result<IntentId, ServiceError> {
    // 只看最后一行：一批里每记一行都来问一次，把这一步读一遍就按平方变慢了。
    if kind != EditKind::Undo && last_is(write, manuscript, intent, kind)? {
        return Ok(intent);
    }
    Ok(match step(write, intent)? {
        None => intent,
        Some(_) => IntentId::random(),
    })
}

/// 操作日志最后一行是不是这一步、这一种，而且记在最近一次恢复以后。
fn last_is(
    connection: &Connection,
    manuscript: ManuscriptId,
    intent: IntentId,
    kind: EditKind,
) -> Result<bool, ServiceError> {
    type Last = (String, String, i64, Option<i64>);
    let last: Option<Last> = connection
        .prepare_cached(NEWEST)
        .and_then(|mut query| {
            query
                .query_row([manuscript.to_string()], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                })
                .optional()
        })
        .map_err(unreadable)?;
    let Some((last_intent, last_kind, text, marks)) = last else {
        return Ok(false);
    };
    let restored = restored(connection, manuscript)?;
    Ok(
        !restored.is_some_and(|(at, then)| (text, marks) <= (at, Some(then)))
            && parse::<IntentId>(&last_intent)? == intent
            && named::<EditKind>(&last_kind)? == kind,
    )
}

/// 最近一次在这个库里恢复旧版时，正文和标记各是第几版。
fn restored(
    connection: &Connection,
    manuscript: ManuscriptId,
) -> Result<Option<(i64, i64)>, ServiceError> {
    connection
        .prepare_cached(RESTORED)
        .and_then(|mut query| {
            query
                .query_row([manuscript.to_string()], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .optional()
        })
        .map_err(unreadable)
}

/// 现在能撤销什么、能重做什么。打过新的字以后，先前撤掉的就不能再重做。
pub fn history(
    connection: &mut Connection,
    read: &ReadEditHistory,
) -> Result<(EditHistory, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, read.manuscript)?;
    let (mut undo, mut redo) = (None, None);
    newest_first(&now, read.manuscript, |group, counts| {
        if !counts {
            return Ok(true);
        }
        let Some(undone) = group.undoes else {
            undo.get_or_insert(EditStep {
                intent: group.intent,
                kind: group.kind,
                at: group.at,
            });
            return Ok(false);
        };
        let again = group.stands_for != group.intent;
        let original = if again { group.stands_for } else { undone };
        let (kind, _, at) = step(&now, original)?.ok_or_else(corrupt)?;
        if again {
            let intent = group.stands_for;
            undo.get_or_insert(EditStep { intent, kind, at });
        } else {
            let intent = group.intent;
            redo.get_or_insert(EditStep { intent, kind, at });
        }
        Ok(undo.is_none() || redo.is_none())
    })?;
    Ok((EditHistory { undo, redo }, history_version(&now)?))
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[LOG, NEWEST, RESTORED, STEP];
