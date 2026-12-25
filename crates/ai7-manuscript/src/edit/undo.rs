//! 撤销一整步，再撤销一次就是重做。
//!
//! 要么整步退回，要么一个字也不动：后来的编辑动过其中一处，就说明原因，不退一半。

use std::collections::HashMap;

use ai7_protocol::{
    error::{EditStale, ErrorKind, ServiceError, UndoRefused},
    ids::MarkId,
    message::Area,
    ops::manuscript::{EditKind, UndoEdit},
    position::Position,
};
use ai7_store::{parse, queue::Write, unreadable};
use ai7_text::{TextRange, utf16_len};
use rusqlite::Connection;
use serde_json::Value;

use super::{
    Edited, MarkStep, Undone, follow,
    history::{Group, newest_first, own_step},
    history_version,
    step::{Step, live, load},
    touched,
};
use crate::{
    books::book_of,
    paragraphs::previous_even_retired,
    record::{corrupt, json},
};

/// 撤销 `asked.undoes` 那一步。正文在这里退回；交出的标记，由调用方在 `follow` 以后用 `put_back` 放回去，
/// 见[模块说明](super)。`snapshot` 是 `ai7_marks::snapshot`。
pub fn undo(
    write: &mut Write<'_>,
    asked: &UndoEdit,
    snapshot: impl Fn(&Write<'_>, MarkId) -> Result<Option<Value>, ServiceError>,
) -> Result<(Edited, Vec<MarkStep>), ServiceError> {
    let book = book_of(write, asked.manuscript)?;
    let (base, current) = (asked.base, history_version(write)?);
    if base != current {
        return Err(ErrorKind::EditStale(EditStale::HistoryChanged { base, current }).into());
    }
    let (undone, since) = find(write, asked)?;
    let mut original = Vec::new();
    for row in &undone.rows {
        original.extend(load(write, *row)?);
    }
    let mut later = Vec::new();
    for row in since.iter().flat_map(|group| &group.rows) {
        later.extend(load(write, *row)?);
    }

    let mut steps = Vec::with_capacity(original.len());
    let mut across = later.clone();
    for step in original.iter().rev() {
        let mut back = step.inverse();
        // 记下现在挨在谁后面，停用的段也算：那一步挪完以后加过的段，这时已经停用在它旁边。
        // 重做要回到同一处，那些段加回来才不会错开。
        if let Step::Move {
            paragraph, before, ..
        } = &mut back
            && live(write, asked.manuscript, *paragraph)?.is_some()
        {
            *before = previous_even_retired(write, asked.manuscript, *paragraph)?;
        }
        let clear = across.iter_mut().all(|later| cross(&mut back, later));
        if !clear || !back.apply(write, asked.manuscript)? {
            return Err(refused(UndoRefused::ChangedSince));
        }
        steps.push(back);
    }
    if !steps.is_empty() {
        write.touch(book, Area::Text)?;
    }
    let edited = Edited {
        manuscript: asked.manuscript,
        intent: own_step(write, asked.manuscript, asked.intent, EditKind::Undo)?,
        kind: EditKind::Undo,
        undoes: Some(asked.undoes),
        steps,
        undone: Some(Undone {
            touched_since: touched(&later).collect(),
            steps: original,
        }),
    };

    let mut marks = Vec::new();
    for changed in marks_of(write, &undone.rows)? {
        let now = snapshot(write, changed.mark)?;
        marks.extend(mark_back(write, &edited, &later, changed, now)?);
    }
    Ok((edited, marks))
}

/// 要撤销的那一步，和它以后还算数的各步，早的在前。
fn find(write: &Write<'_>, asked: &UndoEdit) -> Result<(Group, Vec<Group>), ServiceError> {
    let (mut found, mut after) = (None, Vec::new());
    newest_first(write, asked.manuscript, |group, counts| {
        if counts && group.stands_for == asked.undoes {
            found = Some(group);
            return Ok(false);
        }
        after.push(group);
        Ok(true)
    })?;
    let found = found.ok_or_else(|| refused(UndoRefused::NoSuchStep))?;
    // 挨着的一做一撤，等于没有动过。中间隔了别的不能这样抵：那次撤销退的位置已经挪过。
    let mut since: Vec<Group> = Vec::new();
    for group in after.into_iter().rev() {
        if group.undoes.is_some() && since.last().map(|last| last.stands_for) == group.undoes {
            since.pop();
        } else {
            since.push(group);
        }
    }
    Ok((found, since))
}

/// `back` 和 `later` 都是对着同一份稿子说的。换成先做 `later` 再做 `back`、先做 `back` 再做 `later` 各该
/// 怎么说。两件动的是同一处，就换不了，返回 `false`。
fn cross(back: &mut Step, later: &mut Step) -> bool {
    let (one, other) = later.paragraphs();
    if !back.touches(one) && !other.is_some_and(|other| back.touches(other)) {
        return true;
    }
    match (back, later) {
        // 改字不管这一段在哪里、开着哪一章。
        (Step::Text { .. }, Step::Move { .. } | Step::Chapter { .. })
        | (Step::Move { .. } | Step::Chapter { .. }, Step::Text { .. }) => true,
        (
            Step::Text {
                start: back,
                removed: back_old,
                inserted: back_new,
                ..
            },
            Step::Text {
                start: later,
                removed: later_old,
                inserted: later_new,
                ..
            },
        ) => {
            let (back_end, later_end) =
                (*back + utf16_len(back_old), *later + utf16_len(later_old));
            // 两件都是在同一处加字，说不清谁在前。
            let gap = u32::from(back_old.is_empty() && later_old.is_empty());
            if later_end + gap <= *back {
                *back = *back - utf16_len(later_old) + utf16_len(later_new);
                true
            } else if back_end + gap <= *later {
                *later = *later - utf16_len(back_old) + utf16_len(back_new);
                true
            } else {
                false
            }
        }
        _ => false,
    }
}

const MARKS: &str = "SELECT mark, paragraph, before, after FROM edit_steps
     WHERE edit = ?1 AND kind = 'mark' ORDER BY step";

/// 这一步动过哪些标记。同一条动过几次的合成一次：最早的样子，和最后的样子。
fn marks_of(connection: &Connection, rows: &[i64]) -> Result<Vec<MarkStep>, ServiceError> {
    let mut marks: Vec<MarkStep> = Vec::new();
    let mut at = HashMap::new();
    let mut query = connection.prepare_cached(MARKS).map_err(unreadable)?;
    for edit in rows {
        let mut found = query.query([edit]).map_err(unreadable)?;
        while let Some(row) = found.next().map_err(unreadable)? {
            let state = |column: usize| -> Result<Option<Value>, ServiceError> {
                let text: Option<String> = row.get(column).map_err(unreadable)?;
                text.as_deref().map(json).transpose()
            };
            let mark = parse(&row.get::<_, String>(0).map_err(unreadable)?)?;
            match at.get(&mark) {
                Some(nth) => {
                    let one: &mut MarkStep = &mut marks[*nth];
                    one.after = state(3)?;
                }
                None => {
                    at.insert(mark, marks.len());
                    marks.push(MarkStep {
                        mark,
                        paragraph: parse(&row.get::<_, String>(1).map_err(unreadable)?)?,
                        before: state(2)?,
                        after: state(3)?,
                    });
                }
            }
        }
    }
    Ok(marks)
}

const PLACE: [&str; 4] = ["paragraph", "range_start", "range_end", "placed"];

/// 这条标记该回到什么样子。`now` 是它眼下的样子，还没有跟着这次撤销走。不用另外放回去的是空的。
///
/// 那一步改过的每一项，现在还是那一步改成的样子才退；后来又改过的，整步都不退。
/// 只有位置例外：改字时标记本来就跟着走，照它原来的位置算出现在该在哪里。
fn mark_back(
    write: &Write<'_>,
    edited: &Edited,
    later: &[Step],
    changed: MarkStep,
    now: Option<Value>,
) -> Result<Option<MarkStep>, ServiceError> {
    let MarkStep {
        mark,
        paragraph,
        before,
        after,
    } = changed;
    let changed_since = || refused(UndoRefused::ChangedSince);
    let back = |target| {
        Ok(Some(MarkStep {
            mark,
            paragraph,
            before: target,
            after: now.clone(),
        }))
    };
    let (before, after) = match (before, after) {
        (None, None) => return Ok(None),
        // 那一步加上的：去掉。已经没有了就不用管。
        (None, Some(after)) => {
            return match &now {
                None => Ok(None),
                Some(now) if differ(now, &after).next().is_none() => back(None),
                Some(_) => Err(changed_since()),
            };
        }
        // 那一步删掉的：加回来。
        (Some(before), None) => {
            if now.is_some() {
                return Err(changed_since());
            }
            let place = place_back(edited, later, &before)?;
            return back(Some(placed(write, edited, before, place)?));
        }
        (Some(before), Some(after)) => (before, after),
    };
    let fields: Vec<String> = differ(&before, &after).cloned().collect();
    let Some(current) = &now else {
        // 只是跟着挪过位置，后来删掉了：不用管。
        return if fields.is_empty() {
            Ok(None)
        } else {
            Err(changed_since())
        };
    };
    let mut target = current.clone();
    for field in &fields {
        if current.get(field) != after.get(field) {
            return Err(changed_since());
        }
        target[field] = before.get(field).cloned().unwrap_or(Value::Null);
    }
    let moved = PLACE.iter().any(|one| before.get(one) != after.get(one));
    // 后来编辑自己重新指过地方的，听后来的。
    let settled = match place_of(current)? {
        (_, false) => true,
        (at, true) => match place_of(&after)? {
            (then, true) => follow(later, then) == Some(at),
            (_, false) => false,
        },
    };
    let place = if moved && settled {
        place_back(edited, later, &before)?
    } else if fields.is_empty() {
        return Ok(None);
    } else {
        match place_of(current)? {
            (at, true) => edited.follow(at).map_or((at, false), |at| (at, true)),
            lost => lost,
        }
    };
    back(Some(placed(write, edited, target, place)?))
}

/// 那一步以前的位置，撤销以后在哪里。
fn place_back(
    edited: &Edited,
    later: &[Step],
    before: &Value,
) -> Result<(Position, bool), ServiceError> {
    let (then, was_placed) = place_of(before)?;
    let undone = edited.undone.as_ref().expect("是撤销");
    let (original, back) = (&undone.steps, &edited.steps);
    // 后来没有动过这一段，撤销以后它和那时一个字不差，位置原样就对。
    if !was_placed || !undone.touched_since.contains(&then.paragraph) {
        return Ok((then, was_placed));
    }
    let mut at = then;
    for (nth, step) in original.iter().enumerate() {
        match step.follow(at) {
            Some(next) => at = next,
            None => {
                // 在这一件上断的。它撤回来的字挪了多远，位置就挪多远。
                let nth = original.len() - 1 - nth;
                let shift = match (step, &back[nth]) {
                    (Step::Text { start: then, .. }, Step::Text { start: now, .. }) => {
                        i64::from(*now) - i64::from(*then)
                    }
                    _ => 0,
                };
                let shifted = |one: u32| u32::try_from(i64::from(one) + shift).unwrap_or(0);
                at.start = shifted(at.start);
                at.end = shifted(at.end);
                let rest = follow(&back[nth + 1..], at);
                return Ok(rest.map_or((then, false), |at| (at, true)));
            }
        }
    }
    let now = follow(later.iter().chain(back), at);
    Ok(now.map_or((then, false), |at| (at, true)))
}

/// 除了位置，还有哪几项不一样。
fn differ<'a>(one: &'a Value, other: &'a Value) -> impl Iterator<Item = &'a String> {
    let keys = one.as_object().into_iter().flat_map(|fields| fields.keys());
    keys.filter(move |key| !PLACE.contains(&key.as_str()) && one.get(key) != other.get(key))
}

fn place_of(mark: &Value) -> Result<(Position, bool), ServiceError> {
    let number = |name: &str| {
        let number = mark.get(name).and_then(Value::as_u64);
        number
            .and_then(|number| u32::try_from(number).ok())
            .ok_or_else(corrupt)
    };
    let paragraph = mark.get("paragraph").and_then(Value::as_str);
    let position = Position {
        paragraph: parse(paragraph.ok_or_else(corrupt)?)?,
        start: number("range_start")?,
        end: number("range_end")?,
    };
    Ok((position, number("placed")? != 0))
}

/// 放到 `place`。原文不在那里就记成位置待确认，不硬放。
fn placed(
    write: &Write<'_>,
    edited: &Edited,
    mut mark: Value,
    (at, there): (Position, bool),
) -> Result<Value, ServiceError> {
    let there = there
        && live(write, edited.manuscript, at.paragraph)?.is_some_and(|paragraph| {
            TextRange::new(at.start, at.end).slice(&paragraph.text).ok()
                == mark.get("quote").and_then(Value::as_str)
        });
    mark["paragraph"] = at.paragraph.to_string().into();
    mark["range_start"] = at.start.into();
    mark["range_end"] = at.end.into();
    mark["placed"] = u32::from(there).into();
    Ok(mark)
}

fn refused(why: UndoRefused) -> ServiceError {
    ErrorKind::UndoRefused(why).into()
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[MARKS];
