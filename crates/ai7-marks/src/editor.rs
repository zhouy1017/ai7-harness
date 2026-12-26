//! 编辑在标记栏上做的事：加标记，处置和改动。一个请求是一次写入，要么全成要么全不成，算一步。
//!
//! 接受修改建议时，改稿和记决定在同一次写入里：每条先核 `placed`，对不上整单不做；改完依次叫
//! [`follow`]、[`clash`]、[`edit::log`]。同一组的一起处置，处置其中一条就是处置整组。
//!
//! 交上来的批注和回复带着自己的号。没等到回音就断了的，前端会换一个写号再交一遍：号和内容都一样的，
//! 就是收下过的那一条，什么也不写，照样算办成；号一样、内容不一样的不收。两种都不能落到库里去撞号：
//! 撞出来的错像是盘没写成，前端会一直原样重试，后面的字都存不进。旧库导入走的是 [`crate::add`]，
//! 那里撞了号照旧报错。

use std::collections::{HashMap, HashSet};

use ai7_manuscript::{
    books::book_of,
    edit::{self, Edited, MarkStep},
    record::{expect, json, name, refused},
    versions::{self, Content, NewVersion, VersionInfo, VersionKind},
};
use ai7_protocol::{
    error::{EditInvalid, ErrorKind, MarkRefused, ServiceError, WriteIdReused},
    ids::{DecisionId, IntentId, ManuscriptId, MarkId, VersionId},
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
use ai7_text::{TextRange, utf16_len};
use rusqlite::{OptionalExtension, params};
use serde_json::{Map, Value};

use crate::{
    AddMarks, Anchor, ChangeMarks, Decision, Kind, Mark, MarkChange, NewMark, Reply, Source, State,
    add as insert, bundle, change as alter, clash, follow, from_word, get, snapshot,
};

/// 编辑署在回复上的名字。
const EDITOR: &str = "编辑";

/// 编辑自己加标记。跨段的给 `bundle`，按先后就是第几部分。
pub fn add(write: &mut Write<'_>, asked: &ops::AddMarks) -> Result<(), ServiceError> {
    let manuscript = asked.manuscript;
    book_of(write, manuscript)?;
    if already_added(write, asked)? {
        return Ok(());
    }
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

/// 这一批是不是早就收下过。跨几段的一条批注，只有几部分收下过的也不收：补上剩下的，就成了两条。
fn already_added(write: &Write<'_>, asked: &ops::AddMarks) -> Result<bool, ServiceError> {
    let mut known = 0;
    for one in &asked.marks {
        if let Some(now) = snapshot(write, one.id)? {
            if !same_mark(write, one, &now)? {
                return Err(id_used());
            }
            known += 1;
        }
    }
    if known > 0 && known < asked.marks.len() {
        return Err(id_used());
    }
    Ok(known > 0)
}

fn id_used() -> ServiceError {
    ErrorKind::WriteIdReused(WriteIdReused::DifferentParams).into()
}

const ADDED: &str = "SELECT after FROM edit_steps
     WHERE mark = ?1 AND before IS NULL ORDER BY edit DESC, step DESC LIMIT 1";

/// 再交来的和库里的是不是同一条。收下以后可能改写过、跟着稿件挪过，所以和现在的、刚加上时的都对。
/// 操作日志清空过的，只对得上现在的。
fn same_mark(write: &Write<'_>, asked: &ops::NewMark, now: &Value) -> Result<bool, ServiceError> {
    let added: Option<String> = write
        .prepare_cached(ADDED)
        .and_then(|mut query| {
            query
                .query_row([asked.id.to_string()], |row| row.get(0))
                .optional()
        })
        .map_err(not_written)?;
    let added: Option<Value> = added.as_deref().map(json).transpose()?;
    let says = |one: &Value| {
        one["kind"] == name(&asked.kind)
            && one["replacement"].as_str() == asked.replacement.as_deref()
            && one["body"].as_str() == asked.body.as_deref()
    };
    let there = |one: &Value| {
        one["paragraph"] == asked.position.paragraph.to_string()
            && covers(one, asked.position.start, asked.position.end)
    };
    let kept = || std::iter::once(now).chain(&added);
    Ok(kept().any(says) && kept().any(there))
}

/// 选的是 `start..end`，收下时扩到完整的字，是不是正好成了这一条的原文。
fn covers(kept: &Value, start: u32, end: u32) -> bool {
    let (Some(from), Some(quote)) = (kept["range_start"].as_u64(), kept["quote"].as_str()) else {
        return false;
    };
    let within = |at: u32| u64::from(at).checked_sub(from).map(|at| at as u32);
    let (Some(start), Some(end)) = (within(start), within(end)) else {
        return false;
    };
    TextRange::new(start, end).expand(quote) == Ok(TextRange::new(0, utf16_len(quote)))
}

const SAID: &str = "SELECT mark, body FROM mark_replies WHERE id = ?1";

/// 这句回复是不是早就收下过。回复只加不改，标记后来怎么样都不影响。
fn already_said(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    change: &ops::MarkChange,
) -> Result<bool, ServiceError> {
    let ops::MarkChange::Reply { reply, mark, body } = change else {
        return Ok(false);
    };
    let found: Option<(String, String)> = write
        .prepare_cached(SAID)
        .and_then(|mut query| {
            query
                .query_row([reply.to_string()], |row| Ok((row.get(0)?, row.get(1)?)))
                .optional()
        })
        .map_err(not_written)?;
    let Some((on, said)) = found else {
        return Ok(false);
    };
    let group = together(write, manuscript, *mark)?;
    if said != *body || !group.iter().any(|one| one.to_string() == on) {
        return Err(id_used());
    }
    Ok(true)
}

/// 处置和改动。只回复的请求不算一步，撤销历史里没有它：回复只加不改。
///
/// 一次处置几条、里面有接受的，先留一版改以前的样子。只是拒绝、办完的，稿件没有变，不留。
pub fn change(write: &mut Write<'_>, asked: &ops::ChangeMarks) -> Result<(), ServiceError> {
    let book = book_of(write, asked.manuscript)?;
    // 收下过的回复不再做一遍，也不挡着一起交来的别的事。
    let mut changes = Vec::with_capacity(asked.changes.len());
    for one in &asked.changes {
        if !already_said(write, asked.manuscript, one)? {
            changes.push(one);
        }
    }
    if changes.is_empty() && !asked.changes.is_empty() {
        return Ok(());
    }
    expect(write, Area::Marks, asked.base)?;
    expect(write, Area::Text, asked.text)?;
    let kind = if changes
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
    let (mut handled, mut accepts) = (HashSet::new(), false);
    for one in &changes {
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
            for member in together(write, asked.manuscript, *mark)? {
                if mine(write, asked.manuscript, member)?.state != *state {
                    handled.insert(member);
                    accepts |= *state == State::Accepted;
                }
            }
        }
    }
    if accepts && handled.len() > 1 {
        keep_a_version(write, asked)?;
    }
    let mut decided = HashSet::new();
    for one in changes {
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
                    if replacement.is_some() && *replacement != now.replacement {
                        nothing_hidden(write, member)?;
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

/// 批量接受以前自动留的一版。和处置在同一次写入里，处置不成，它也不在。
fn keep_a_version(write: &mut Write<'_>, asked: &ops::ChangeMarks) -> Result<(), ServiceError> {
    let kept = NewVersion {
        manuscript: asked.manuscript,
        base: current(write, Area::Versions)?,
        info: VersionInfo {
            id: VersionId::random(),
            kind: VersionKind::BeforeAccept,
            name: "批量接受以前".into(),
            note: None,
            previous: None,
            round: None,
            detail: Map::new(),
        },
        content: Content::Current { text: asked.text },
        created_at: None,
    };
    versions::save(write, &kept)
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
        if accepts {
            nothing_hidden(write, mark)?;
        }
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

/// 换上去的字里有原来就看不见的，不写进稿件：它们会变成看得见的。
///
/// 编辑改过几个字的也一样，接受时改的、事先改写的都算：没动到的那几个还在里面，编辑看不出它们原来
/// 看不见；哪几个字看不见是照原来那句话记的，字一改就对不上了。
fn nothing_hidden(write: &Write<'_>, mark: MarkId) -> Result<(), ServiceError> {
    if from_word(write, mark)?.hidden.is_empty() {
        return Ok(());
    }
    Err(ErrorKind::MarkRefused(MarkRefused::HiddenText).into())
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
pub(crate) const QUERIES: &[&str] = &[MINE, TOGETHER, ADDED, SAID];
