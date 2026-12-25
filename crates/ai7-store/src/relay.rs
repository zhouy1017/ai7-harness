//! 跨库动作的补投。
//!
//! 一个动作要改两个库时，先在来源库的业务事务里用 [`Write::post`] 记下一件事，再由 [`deliver`] 送到对方库。
//! 对方库在同一个事务里记下“来源加事件号”并做完它，所以送两次和送一次结果相同。
//! 哪一步断了，重新送一遍就行：没送到的会送到，送到了还没标记的，对方认得出来。

use ai7_protocol::{error::ServiceError, ids::EventId};
use rusqlite::{Connection, params};

use crate::{
    not_written, parse,
    queue::{Store, Target, Write, identity},
    unreadable,
};

/// 一次从来源库取多少件。
const PAGE: usize = 64;

/// 一件要在对方库里做的事。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    pub id: EventId,
    pub kind: String,
    /// 正文，JSON。
    pub body: String,
}

/// 把 `source` 里要送到 `target` 的，按先后全部送完，返回这一次送了几件。
///
/// `apply` 在对方库里做这件事，只会对每件事真正生效一次。有一件做不成就停在它前面并报错：
/// 后面的可能要靠它，不能跳过。
pub fn deliver(
    source: &Store,
    (target, name): (&Store, Target),
    apply: impl Fn(&mut Write<'_>, &Event) -> Result<(), ServiceError> + Clone + Send + 'static,
) -> Result<usize, ServiceError> {
    let from = identity(&*source.read()?)?;
    let mut sent = 0;
    loop {
        let events = waiting(&*source.read()?, name)?;
        if events.is_empty() {
            return Ok(sent);
        }
        let mut done = Vec::new();
        let mut stopped = None;
        for event in events {
            let id = event.id;
            let (from, apply) = (from.clone(), apply.clone());
            match target.finish(move |write| apply_once(write, &from, &event, &apply)) {
                Ok(()) => done.push(id),
                Err(error) => {
                    stopped = Some(error);
                    break;
                }
            }
        }
        sent += done.len();
        source.finish(move |write| mark_delivered(write, &done))?;
        if let Some(error) = stopped {
            return Err(error);
        }
    }
}

fn waiting(source: &Connection, target: Target) -> Result<Vec<Event>, ServiceError> {
    let mut query = source
        .prepare_cached(
            "SELECT id, kind, body FROM outbox
             WHERE target = ?1 AND delivered_at IS NULL ORDER BY seq LIMIT ?2",
        )
        .map_err(unreadable)?;
    let rows = query
        .query_map(params![target.name(), PAGE as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?))
        })
        .map_err(unreadable)?;
    rows.map(|row| {
        let (id, kind, body) = row.map_err(unreadable)?;
        Ok(Event {
            id: parse(&id)?,
            kind,
            body,
        })
    })
    .collect()
}

fn apply_once(
    write: &mut Write<'_>,
    source: &str,
    event: &Event,
    apply: &impl Fn(&mut Write<'_>, &Event) -> Result<(), ServiceError>,
) -> Result<(), ServiceError> {
    let new = write
        .execute(
            "INSERT OR IGNORE INTO applied_events (source, event) VALUES (?1, ?2)",
            [source, &event.id.to_string()],
        )
        .map_err(not_written)?;
    if new == 0 {
        return Ok(());
    }
    apply(write, event)
}

fn mark_delivered(write: &mut Write<'_>, events: &[EventId]) -> Result<(), ServiceError> {
    for event in events {
        write
            .execute(
                "UPDATE outbox SET delivered_at = unixepoch() WHERE id = ?1",
                [event.to_string()],
            )
            .map_err(not_written)?;
    }
    Ok(())
}
