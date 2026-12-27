//! 任务页靠本社库里的 `task_list`。书库里的才算数，这里照书库算出那一行，经 `outbox` 送过去。
//!
//! 任务的状态、步数、缺口、计划，或者还没处理的“结果不明”变了，就在同一个事务里 [`post`]，再由
//! [`relay::deliver`](ai7_store::relay::deliver) 送、[`apply`] 收。单本退回、两台电脑合并、从备份恢复以后，那边
//! 可能是旧的：打开一本书时 [`relist`] 一遍。

use std::collections::BTreeMap;

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{BookId, TaskId},
    message::Area,
};
use ai7_store::{
    not_written, parse,
    queue::{Store, Target, Write, identity},
    relay::Event,
    unreadable,
};
use rusqlite::{Connection, Params, Row, params};
use serde::{Deserialize, Serialize};

/// 这件事在 `outbox` 里的名字。
pub const LISTED: &str = "task.listed";

#[derive(Debug, Serialize, Deserialize)]
struct Told {
    book: BookId,
    task: TaskId,
    /// 书库里没有这个任务了的，是空的。
    row: Option<Listed>,
}

/// `task_list` 的一行。
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Listed {
    kind: String,
    title: String,
    state: String,
    why: Option<String>,
    page: String,
    done_steps: i64,
    all_steps: Option<i64>,
    continue_at: Option<i64>,
    started_at: i64,
    changed_at: i64,
    detail: String,
}

/// 照书库算。每一格从哪里来，和 `tests/fast/store/listing.rs` 的 `FROM_BOOK` 一样，只多一条：恢复计划只在任务
/// 停着的时候列，接着做起来以后，以前那一条和它没有关系了。
const FROM_BOOK: &str = "
SELECT task.id, task.kind, task.title, task.state, task.why, task.page,
    (SELECT count(*) FROM run_steps WHERE task = task.id AND state = 'done'),
    CASE WHEN NOT EXISTS (SELECT 1 FROM work_orders AS one WHERE one.task = task.id
            AND one.state IN ('waiting', 'running', 'interrupted') AND NOT EXISTS (
                SELECT 1 FROM run_steps WHERE task = one.task AND order_key = one.key))
        THEN (SELECT count(*) FROM run_steps WHERE task = task.id) END,
    CASE WHEN plan.state IN ('scheduled', 'triggering') THEN plan.continue_at END,
    task.at,
    coalesce((SELECT max(at) FROM task_events WHERE task = task.id), task.at),
    json_patch('{}', json_object(
        'now', json((SELECT json_object('work', one.kind, 'chapter', json_extract(one.body, '$.target.chapter'),
                'number', (SELECT nullif(count(*), 0) FROM chapters AS up
                    JOIN paragraphs AS opens ON opens.id = up.opens
                    WHERE opens.place <= (SELECT place FROM chapters AS this JOIN paragraphs AS its
                        ON its.id = this.opens WHERE this.id = json_extract(one.body, '$.target.chapter'))))
            FROM run_steps AS step JOIN work_orders AS one ON one.task = step.task AND one.key = step.order_key
            WHERE step.task = task.id AND step.state = 'running' ORDER BY step.at DESC, step.id LIMIT 1)),
        'plan', json(CASE WHEN plan.id IS NOT NULL THEN json_object('plan', plan.id, 'state', plan.state,
            'why', json(plan.why), 'window', plan.window, 'resets_at', plan.resets_at,
            'continue_at', plan.continue_at, 'rescheduled', plan.rescheduled) END),
        'gaps', (SELECT coalesce(sum(json_array_length(receipt, '$.ending.gaps')), 0) FROM work_orders
            WHERE task = task.id),
        'unknown', (SELECT count(*) FROM attempts INDEXED BY attempts_unknown
            JOIN run_steps AS step ON step.id = attempts.step
            WHERE step.task = task.id AND attempts.outcome = 'unknown' AND NOT EXISTS (
                SELECT 1 FROM attempts_replaced AS again WHERE again.id = attempts.id))))
FROM tasks AS task LEFT JOIN recovery_plans AS plan ON task.state = 'interrupted' AND plan.id = (
    SELECT id FROM recovery_plans WHERE task = task.id ORDER BY at DESC, id DESC LIMIT 1)";

/// 这个任务看得见的变了：照现在的样子记下一件要送去本社库的事，和这次改动一起生效。
pub fn post(write: &mut Write<'_>, task: TaskId) -> Result<(), ServiceError> {
    let book = parse(&identity(write)?)?;
    let sql = format!("{FROM_BOOK} WHERE task.id = ?1");
    let row = rows(write, &sql, [task.to_string()])?.remove(&task);
    let event = Told { book, task, row };
    write.post(Target::Library, LISTED, &event).map(drop)
}

/// 在本社库里收下。书目里已经没有这本书的，不用管。
pub fn apply(write: &mut Write<'_>, event: &Event) -> Result<(), ServiceError> {
    let unknown = || ServiceError::from(ErrorKind::StorageFailed(StorageFailed::UnknownFormat));
    let Told { book, task, row } = serde_json::from_str(&event.body).map_err(|_| unknown())?;
    let (book, task) = (book.to_string(), task.to_string());
    let done = match row {
        None => write.execute(
            "DELETE FROM task_list WHERE task = ?1 AND book = ?2",
            [&task, &book],
        ),
        Some(row) => write.execute(
            "INSERT INTO task_list (task, book, kind, title, state, why, page, done_steps, all_steps,
                    continue_at, started_at, changed_at, detail)
                SELECT ?1, id, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13 FROM books WHERE id = ?2
                ON CONFLICT DO UPDATE SET book = excluded.book, kind = excluded.kind, title = excluded.title,
                    state = excluded.state, why = excluded.why, page = excluded.page,
                    done_steps = excluded.done_steps, all_steps = excluded.all_steps,
                    continue_at = excluded.continue_at, started_at = excluded.started_at,
                    changed_at = excluded.changed_at, detail = excluded.detail",
            params![
                task,
                book,
                row.kind,
                row.title,
                row.state,
                row.why,
                row.page,
                row.done_steps,
                row.all_steps,
                row.continue_at,
                row.started_at,
                row.changed_at,
                row.detail,
            ],
        ),
    };
    if done.map_err(not_written)? > 0 {
        write.touch(None, Area::Tasks)?;
    }
    Ok(())
}

/// 打开一本书时叫：本社库里它的那几行和书库对一遍，对不上的重算、重送，多出来的去掉。交回重送了几行；
/// 送到还要调用方接着 `relay::deliver`。
///
/// 重送的在书库的写线程里重算，和别的改动排着先后，所以不会拿旧的盖掉新的。不能在写线程里叫。
pub fn relist(library: &Store, store: &Store, book: BookId) -> Result<usize, ServiceError> {
    const IN_LIBRARY: &str = "SELECT task, kind, title, state, why, page, done_steps, all_steps,
        continue_at, started_at, changed_at, detail FROM task_list WHERE book = ?1";
    let listed = rows(&*library.read()?, IN_LIBRARY, [book.to_string()])?;
    let mut now = rows(&*store.read()?, FROM_BOOK, [])?;
    let mut wrong: Vec<TaskId> = Vec::new();
    for (task, row) in &listed {
        if now.remove(task).as_ref() != Some(row) {
            wrong.push(*task);
        }
    }
    wrong.extend(now.into_keys());
    let count = wrong.len();
    if count > 0 {
        store.finish(move |write| wrong.iter().try_for_each(|task| post(write, *task)))?;
    }
    Ok(count)
}

fn rows(
    connection: &Connection,
    sql: &str,
    params: impl Params,
) -> Result<BTreeMap<TaskId, Listed>, ServiceError> {
    let mut query = connection.prepare_cached(sql).map_err(unreadable)?;
    let found = query.query_map(params, listed).map_err(unreadable)?;
    found
        .map(|row| {
            let (task, row) = row.map_err(unreadable)?;
            Ok((parse(&task)?, row))
        })
        .collect()
}

fn listed(row: &Row<'_>) -> rusqlite::Result<(String, Listed)> {
    Ok((
        row.get(0)?,
        Listed {
            kind: row.get(1)?,
            title: row.get(2)?,
            state: row.get(3)?,
            why: row.get(4)?,
            page: row.get(5)?,
            done_steps: row.get(6)?,
            all_steps: row.get(7)?,
            continue_at: row.get(8)?,
            started_at: row.get(9)?,
            changed_at: row.get(10)?,
            detail: row.get(11)?,
        },
    ))
}
