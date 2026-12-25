//! 编辑在标记栏上做的事：加标记，处置和改动。一个请求是一次写入，要么全成要么全不成，算一步。
//!
//! 接受修改建议时，改稿和记决定在同一次写入里：每条先核 `placed`，对不上整单不做；改完依次叫
//! [`follow`]、[`clash`]、[`edit::log`]。同一组的一起处置，处置其中一条就是处置整组。

use std::collections::{HashMap, HashSet};

use ai7_manuscript::{
    books::book_of,
    edit::{self, Edited, MarkStep},
    record::{expect, refused},
};
use ai7_protocol::{
    error::{EditInvalid, ErrorKind, MarkRefused, ServiceError},
    ids::{DecisionId, IntentId, ManuscriptId, MarkId},
    message::{Area, DataVersion},
    ops::{
        manuscript::{CommitEdit, EditChange, EditKind, TextChange},
        marks as ops,
    },
};
use ai7_store::{
    not_written, parse,
    queue::{Write, version},
};
use rusqlite::{OptionalExtension, params};

use crate::{
    AddMarks, Anchor, ChangeMarks, Decision, Kind, Mark, MarkChange, NewMark, Reply, Source, State,
    add as insert, bundle, change as alter, clash, follow, get, snapshot,
};

/// 编辑署在回复上的名字。
const EDITOR: &str = "编辑";

/// 编辑自己加标记。跨段的给 `bundle`，按先后就是第几部分。
pub fn add(write: &mut Write<'_>, asked: &ops::AddMarks) -> Result<(), ServiceError> {
    let manuscript = asked.manuscript;
    let marks = asked.marks.iter().map(|one| NewMark {
        id: one.id,
        kind: one.kind,
        anchor: Anchor::At(one.position),
        replacement: one.replacement.clone(),
        body: one.body.clone(),
        finding: None,
        round: None,
        source: Source::Editor,
        created_at: None,
    });
    let marks: Vec<NewMark> = marks.collect();
    for one in &marks {
        one_line(one.replacement.as_deref())?;
    }
    insert(
        write,
        &AddMarks {
            manuscript,
            text: asked.text,
            marks,
        },
    )?;
    if let Some(id) = asked.bundle {
        let parts: Vec<_> = asked
            .marks
            .iter()
            .enumerate()
            .map(|(nth, one)| (one.id, Some(nth as u32 + 1)))
            .collect();
        bundle(write, manuscript, id, &parts)?;
    }
    let mut steps = Vec::with_capacity(asked.marks.len());
    for one in &asked.marks {
        steps.push(MarkStep {
            mark: one.id,
            paragraph: one.position.paragraph,
            before: None,
            after: snapshot(write, one.id)?,
        });
    }
    let edited = Edited::marks_only(write, manuscript, asked.intent, EditKind::Mark)?;
    edit::log(write, &edited, &steps)
}

/// 处置和改动。只回复的请求不算一步，撤销历史里没有它：回复只加不改。
pub fn change(write: &mut Write<'_>, asked: &ops::ChangeMarks) -> Result<(), ServiceError> {
    let book = book_of(write, asked.manuscript)?;
    expect(write, Area::Marks, asked.base)?;
    expect(write, Area::Text, asked.text)?;
    let kind = if asked
        .changes
        .iter()
        .any(|one| matches!(one, ops::MarkChange::Decide { .. }))
    {
        EditKind::Decide
    } else {
        EditKind::Mark
    };
    let mut doing = Doing {
        manuscript: asked.manuscript,
        intent: asked.intent,
        kind,
        steps: Vec::new(),
        written: false,
    };
    // 同一条在一个请求里写明了几次，只能说同一个结果。
    let mut explicit: HashMap<MarkId, Verdict<'_>> = HashMap::new();
    for one in &asked.changes {
        if let ops::MarkChange::Decide {
            decision,
            mark,
            state,
            reason,
            applied,
        } = one
        {
            let verdict = Verdict {
                decision: *decision,
                state: *state,
                reason: reason.as_deref(),
                applied: applied.as_deref(),
            };
            if explicit
                .insert(*mark, verdict)
                .is_some_and(|other| other.state != *state)
            {
                return Err(refused("one mark cannot be decided two ways at once"));
            }
        }
    }
    let mut decided = HashSet::new();
    for one in &asked.changes {
        match one {
            ops::MarkChange::Decide {
                mark,
                state,
                reason,
                ..
            } => {
                for member in together(write, asked.manuscript, *mark)? {
                    if !decided.insert(member) {
                        continue;
                    }
                    let verdict = match explicit.get(&member) {
                        Some(said) if said.state != *state => {
                            return Err(refused("a group is decided one way"));
                        }
                        Some(said) => *said,
                        None => Verdict {
                            decision: DecisionId::random(),
                            state: *state,
                            reason: reason.as_deref(),
                            applied: None,
                        },
                    };
                    doing.decide(write, member, verdict)?;
                }
            }
            ops::MarkChange::Reply { reply, mark, body } => {
                if body.trim().is_empty() {
                    return Err(ErrorKind::EditInvalid(EditInvalid::NoChanges).into());
                }
                // 一组的回复都记在头一条下面。
                let head = together(write, asked.manuscript, *mark)?[0];
                let reply = Reply {
                    id: reply.to_string(),
                    mark: head,
                    author: EDITOR.into(),
                    body: body.clone(),
                    at: None,
                };
                one_change(write, asked.manuscript, MarkChange::Reply(reply))?;
                doing.written = true;
            }
            ops::MarkChange::Rewrite {
                mark,
                kind,
                replacement,
                body,
            } => {
                one_line(replacement.as_deref())?;
                let members = together(write, asked.manuscript, *mark)?;
                for &member in &members {
                    let now = mine(write, asked.manuscript, member)?;
                    applied_stays(&now)?;
                    if members.len() > 1 && now.kind != *kind {
                        return Err(refused("a group cannot turn into one suggestion"));
                    }
                    let alteration = MarkChange::Rewrite {
                        mark: member,
                        kind: *kind,
                        replacement: replacement.clone(),
                        body: body.clone(),
                    };
                    doing.recorded(write, &now, alteration)?;
                }
            }
            ops::MarkChange::Place { mark, position } => {
                let now = mine(write, asked.manuscript, *mark)?;
                applied_stays(&now)?;
                let alteration = MarkChange::Place {
                    mark: *mark,
                    position: *position,
                    text: current(write, Area::Text)?,
                };
                doing.recorded(write, &now, alteration)?;
            }
            ops::MarkChange::Remove { mark } => {
                for member in together(write, asked.manuscript, *mark)? {
                    if decided.insert(member) {
                        let now = mine(write, asked.manuscript, member)?;
                        doing.recorded(write, &now, MarkChange::Remove(member))?;
                    }
                }
            }
        }
    }
    if !doing.written {
        return Err(ErrorKind::EditInvalid(EditInvalid::NoChanges).into());
    }
    write.touch(book, Area::Marks)?;
    doing.flush(write)
}

#[derive(Clone, Copy)]
struct Verdict<'a> {
    decision: DecisionId,
    state: State,
    reason: Option<&'a str>,
    applied: Option<&'a str>,
}

/// 做到一半的一个请求。
struct Doing {
    manuscript: ManuscriptId,
    intent: IntentId,
    kind: EditKind,
    /// 只动了标记、还没记进日志的。
    steps: Vec<MarkStep>,
    written: bool,
}

impl Doing {
    fn decide(
        &mut self,
        write: &mut Write<'_>,
        mark: MarkId,
        verdict: Verdict<'_>,
    ) -> Result<(), ServiceError> {
        let now = mine(write, self.manuscript, mark)?;
        if now.state == verdict.state {
            return Ok(());
        }
        applied_stays(&now)?;
        let suggests = now.kind == Kind::Suggestion;
        let accepts = verdict.state == State::Accepted;
        if (accepts && !suggests)
            || (verdict.state == State::Resolved && suggests)
            || (verdict.applied.is_some() && !accepts)
        {
            return Err(ErrorKind::MarkRefused(MarkRefused::NotASuggestion).into());
        }
        if accepts && !now.placed {
            return Err(ErrorKind::MarkRefused(MarkRefused::Unplaced).into());
        }
        one_line(verdict.applied)?;
        let decision = MarkChange::Decide(Decision {
            id: verdict.decision,
            mark,
            state: verdict.state,
            reason: verdict.reason.map(Into::into),
            applied: verdict.applied.map(Into::into),
            at: None,
        });
        if !accepts {
            return self.recorded(write, &now, decision);
        }

        // 只动标记的那几步先记下，日志里的先后和做的先后一样。
        self.flush(write)?;
        let step = self.step(write, &now, decision)?;
        let replacement = now.replacement.as_deref().expect("修改建议一定有改法");
        let edit = CommitEdit {
            manuscript: self.manuscript,
            base: current(write, Area::Text)?,
            intent: self.intent,
            changes: vec![EditChange::Text(TextChange {
                paragraph: now.position.paragraph,
                start: now.position.start,
                end: now.position.end,
                text: verdict.applied.unwrap_or(replacement).into(),
                // 正好在注号处插字的，写在注号后面：和光标默认停的那一边一样。
                before_anchors: false,
            })],
        };
        let edited = edit::change(write, &edit, self.kind)?;
        self.intent = edited.intent;
        let moved = follow(write, &edited)?;
        let moved = clash(write, mark, moved)?;
        let mut steps = vec![step];
        steps.extend(moved);
        edit::log(write, &edited, &steps)
    }

    /// 改一条标记，返回它前后的样子。
    fn step(
        &mut self,
        write: &mut Write<'_>,
        now: &Mark,
        alteration: MarkChange,
    ) -> Result<MarkStep, ServiceError> {
        let before = snapshot(write, now.id)?;
        one_change(write, self.manuscript, alteration)?;
        self.written = true;
        Ok(MarkStep {
            mark: now.id,
            paragraph: now.position.paragraph,
            before,
            after: snapshot(write, now.id)?,
        })
    }

    fn recorded(
        &mut self,
        write: &mut Write<'_>,
        now: &Mark,
        alteration: MarkChange,
    ) -> Result<(), ServiceError> {
        let step = self.step(write, now, alteration)?;
        self.steps.push(step);
        Ok(())
    }

    fn flush(&mut self, write: &mut Write<'_>) -> Result<(), ServiceError> {
        if self.steps.is_empty() {
            return Ok(());
        }
        let edited = Edited::marks_only(write, self.manuscript, self.intent, self.kind)?;
        self.intent = edited.intent;
        edit::log(write, &edited, &std::mem::take(&mut self.steps))
    }
}

/// 写进稿件的建议，记录不能单独改回去：改过的字要靠撤销退回。
fn applied_stays(mark: &Mark) -> Result<(), ServiceError> {
    if mark.kind == Kind::Suggestion && mark.state == State::Accepted {
        return Err(refused("an applied suggestion is taken back with undo"));
    }
    Ok(())
}

/// 改法要落进一段里，不能带换行。
fn one_line(text: Option<&str>) -> Result<(), ServiceError> {
    if text.is_some_and(|text| text.contains(['\n', '\r', '\u{2028}', '\u{2029}'])) {
        return Err(refused("a replacement stays inside its paragraph"));
    }
    Ok(())
}

fn current(write: &Write<'_>, area: Area) -> Result<DataVersion, ServiceError> {
    version(write, None, area)
}

fn one_change(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    change: MarkChange,
) -> Result<(), ServiceError> {
    let change = ChangeMarks {
        manuscript,
        base: current(write, Area::Marks)?,
        changes: vec![change],
    };
    alter(write, &change)
}

const MINE: &str = "SELECT 1 FROM marks WHERE id = ?1 AND manuscript = ?2";

/// 这部稿件的一条标记。
fn mine(write: &Write<'_>, manuscript: ManuscriptId, mark: MarkId) -> Result<Mark, ServiceError> {
    let found = write
        .prepare_cached(MINE)
        .and_then(|mut query| {
            query
                .query_row(
                    params![mark.to_string(), manuscript.to_string()],
                    |_| Ok(()),
                )
                .optional()
        })
        .map_err(not_written)?;
    match found {
        Some(()) => get(write, mark),
        None => Err(ErrorKind::NotFound(ai7_protocol::error::NotFound::Mark).into()),
    }
}

// 加号不让它挑稿件打头的索引，组号的索引只走一组。
pub(crate) const TOGETHER: &str = "SELECT id FROM marks
     WHERE bundle = (SELECT bundle FROM marks WHERE id = ?1) AND +manuscript = ?2
     ORDER BY bundle_place, id";

/// 和这一条同一组的全部，按第几部分；不成组的只有它自己。
pub(crate) fn together(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    mark: MarkId,
) -> Result<Vec<MarkId>, ServiceError> {
    let mut query = write.prepare_cached(TOGETHER).map_err(not_written)?;
    let mut rows = query
        .query(params![mark.to_string(), manuscript.to_string()])
        .map_err(not_written)?;
    let mut members = Vec::new();
    while let Some(row) = rows.next().map_err(not_written)? {
        members.push(parse(&row.get::<_, String>(0).map_err(not_written)?)?);
    }
    if members.is_empty() {
        members.push(mark);
    }
    Ok(members)
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[MINE, TOGETHER];
