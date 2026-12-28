//! 要存下来的几样计数：同样的错、取用不了的应答、停滞，还有数进展用的账。重启不清零。

use ai7_protocol::{
    error::ServiceError,
    ids::{AttemptId, TaskId},
    work::order::{OrderKey, WorkOrder},
};
use ai7_store::queue::Write;
use rusqlite::{Connection, params};

use super::{Now, all, broken, changed, facts::Shelf, go, json, one, read_json};
use crate::gate::{Ask, Checked, Errors, Para, Tally};

/// 这个任务里同样的错各连着几次。按任务数，不按书数。
pub(super) fn errors(book: &Connection, task: TaskId) -> Result<Errors, ServiceError> {
    // 同一张表里还记着取用不了的应答，“同样的错”都以引号打头。
    let rows = all(
        book,
        "SELECT what, times FROM failure_counts WHERE scope = ?1 AND substr(what, 1, 1) = '\"'",
        [task.to_string()],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?)),
        |(what, times)| Ok((what, times.into())),
    )?;
    let map: serde_json::Map<_, _> = rows.into_iter().collect();
    serde_json::from_value(map.into()).map_err(|_| broken())
}

/// 改这个任务的计数。
pub(super) fn count(
    write: &mut Write<'_>,
    task: TaskId,
    change: impl FnOnce(&mut Errors),
) -> Result<(), ServiceError> {
    let before = errors(write, task)?;
    let mut after = before.clone();
    change(&mut after);
    if after == before {
        return Ok(());
    }
    let scope = task.to_string();
    let after = json(&after);
    go(
        write,
        "DELETE FROM failure_counts WHERE scope = ?1 AND substr(what, 1, 1) = '\"'
            AND what NOT IN (SELECT key FROM json_each(?2))",
        [&scope, &after],
    )?;
    go(
        write,
        "INSERT INTO failure_counts (scope, what, times) SELECT ?1, key, value FROM json_each(?2) WHERE true
            ON CONFLICT DO UPDATE SET times = excluded.times, at = excluded.at WHERE times <> excluded.times",
        [&scope, &after],
    )?;
    Ok(())
}

/// 这一次的应答取用不了。以前记过的不再记，交回是不是头一次。
pub(super) fn mark_unusable(
    write: &mut Write<'_>,
    task: TaskId,
    attempt: AttemptId,
) -> Result<bool, ServiceError> {
    let new = go(
        write,
        "INSERT INTO failure_counts (scope, what, times) SELECT ?1, 'unusable ' || ?2, 1
            WHERE NOT EXISTS (SELECT 1 FROM failure_counts
                WHERE scope = ?1 AND what IN ('unusable ' || ?2, 'forgiven ' || ?2))",
        [task.to_string(), attempt.to_string()],
    )?;
    Ok(new > 0)
}

/// 一张单的停滞账。还没有记过的是空的。
pub fn tally(book: &Connection, task: TaskId, order: &OrderKey) -> Result<Tally, ServiceError> {
    let progress = one(
        book,
        "SELECT progress FROM work_orders WHERE task = ?1 AND key = ?2",
        [&task.to_string(), &order.0],
        |row| row.get::<_, Option<String>>(0),
    )?;
    let progress = progress.ok_or_else(broken)?;
    progress.map_or(Ok(Tally::default()), |text| read_json(&text))
}

/// 一批收齐、判过以后存下，和这一批的结果在同一个事务里。做完了的单不再动。
pub fn save_tally(
    write: &mut Write<'_>,
    task: TaskId,
    order: &OrderKey,
    tally: &Tally,
) -> Result<(), ServiceError> {
    go(
        write,
        "UPDATE work_orders SET stalled = ?3, progress = ?4, at = unixepoch()
            WHERE task = ?1 AND key = ?2 AND state <> 'done'",
        params![task.to_string(), order.0, tally.stalled(), json(tally)],
    )?;
    changed(write)
}

/// 编辑点了“继续试”：停滞、同样的错、取用不了的应答一起放开，只管这一个任务。
pub fn try_again(write: &mut Write<'_>, task: TaskId) -> Result<(), ServiceError> {
    count(write, task, Errors::try_again)?;
    // 记着它取用不了，免得又叫人去取；只是不再算进重问过几次。
    go(
        write,
        "UPDATE failure_counts SET what = 'forgiven ' || substr(what, 10), at = unixepoch()
            WHERE scope = ?1 AND what LIKE 'unusable %'",
        [task.to_string()],
    )?;
    let stalled = all(
        write,
        "SELECT key FROM work_orders WHERE task = ?1 AND stalled > 0 AND state <> 'done' ORDER BY place, key",
        [task.to_string()],
        |row| row.get::<_, String>(0),
        |key| Ok(OrderKey(key)),
    )?;
    for order in stalled {
        let mut its = tally(write, task, &order)?;
        its.try_again();
        save_tally(write, task, &order, &its)?;
    }
    changed(write)
}

/// 数进展用的账：这个任务里，同一类工作、同一个目标，已经核过哪里。不分标准和问法：换个问法、换个切法再核
/// 一遍不算进展。
///
/// 只从库里的外发记录排，重启以后排出来的一样；作废了的、还没有比过的不算。以前的任务核过的不接进来，所以
/// 每一支开工时都是空的。新做成一份，用 [`Checked::add`] 接着记。
pub fn progress(
    book: &Connection,
    order: &WorkOrder,
    draft: &[Para],
    now: &Now,
) -> Result<Checked, ServiceError> {
    let mut checked = Checked::default();
    let found = Shelf::new(book, order, draft, None, now).of_this_branch(order)?;
    for past in found {
        let ask = Ask {
            task: order.task,
            purpose: &past.kept.purpose,
            grounds: &past.kept.grounds,
            redo: false,
            frozen: &order.grant,
            now: &order.grant,
            at: now.at,
            kept: None,
            sent: &[],
            agreed: &[],
        };
        if past.kept.still_counts(&ask) {
            past.add_to(&mut checked);
        }
    }
    Ok(checked)
}
