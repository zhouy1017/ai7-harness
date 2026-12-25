//! 从一次恢复返回：只逆转那一次。
//!
//! 三个样子逐段对：恢复刚做完的（那次的 `target`）、恢复以前的（那次的 `kept`）、现在的。
//!
//! - 恢复没有动过的段，现在什么样就什么样，之后写的字都在；
//! - 恢复动过、之后没有再动的，回到恢复以前；
//! - 两头都动过的，回到恢复以前，之后写的字留在返回以前自动留的那一版里，逐段说出来。
//!
//! 有几样不能一段一段分开看：拆过并过的几段、一章的开头、一条脚注的注号。它们合成一处，整处一起定，
//! 不然会丢半段字、多半段字，或者一章有两个开头。

use std::collections::{HashMap, HashSet};

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::{ChapterId, ManuscriptId, MarkId, ParagraphId, RestoreId, VersionId},
    ops::{
        manuscript::Anchored,
        versions::{ReadReturnPreview, ReturnConflict, ReturnFromRestore, ReturnPreview},
    },
};
use ai7_store::{parse, queue::Write, unreadable};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::{
    order::{Groups, moved, woven},
    places::{Places, Spot, When},
    restore::{Change, Plan, What, basis, keep, made_at, open_restores, unchanged},
    settling::{self, Effect, Look, Settled, settle},
    whole,
};
use crate::{
    books::book_of,
    paragraphs::{self, PARTS, Paragraph, Part},
    record::json,
};

/// 那一次恢复。
struct Done {
    id: RestoreId,
    target: VersionId,
    kept: VersionId,
    text_version: i64,
    last_decision: i64,
}

const DONE: &str = "SELECT target, kept, text_version, last_decision FROM restores WHERE id = ?1";

/// 要从最后一次恢复开始返回，别的都不行。
fn done(
    connection: &Connection,
    manuscript: ManuscriptId,
    restore: RestoreId,
) -> Result<Done, ServiceError> {
    let last = open_restores(connection, manuscript)?
        .first()
        .map(|one| one.restore);
    if last != Some(restore) {
        return Err(ErrorKind::NotFound(NotFound::Restore).into());
    }
    let (target, kept, text_version, last_decision): (String, String, _, _) = connection
        .prepare_cached(DONE)
        .and_then(|mut query| {
            query.query_row([restore.to_string()], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
        })
        .map_err(unreadable)?;
    Ok(Done {
        id: restore,
        target: parse(&target)?,
        kept: parse(&kept)?,
        text_version,
        last_decision,
    })
}

const SEAMS_SINCE: &str = "SELECT s.seam FROM edits AS e JOIN edit_steps AS s ON s.edit = e.seq
     WHERE e.manuscript = ?1 AND s.kind IN ('split', 'merge') AND e.seq > (
         SELECT coalesce(max(seq), 0) FROM edits WHERE manuscript = ?1 AND text_version <= ?2)";

/// 那次恢复以后拆过、并过的：哪两段曾经是一段。
fn seams_since(
    connection: &Connection,
    manuscript: ManuscriptId,
    text_version: i64,
) -> Result<Vec<(ParagraphId, ParagraphId)>, ServiceError> {
    let mut query = connection.prepare_cached(SEAMS_SINCE).map_err(unreadable)?;
    let mut rows = query
        .query(params![manuscript.to_string(), text_version])
        .map_err(unreadable)?;
    let mut found = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let seam: Value = json(&row.get::<_, String>(0).map_err(unreadable)?)?;
        let id = |key: &str| parse(seam[key].as_str().unwrap_or_default());
        found.push((id("whole")?, id("other")?));
    }
    Ok(found)
}

/// 一个样子里的每一段。
struct Shape<'a> {
    all: &'a [Paragraph],
    by_id: HashMap<ParagraphId, &'a Paragraph>,
    /// 注文的每一段跟着哪一条注。一条注有几段时，注号只指头一段。
    notes: HashMap<ParagraphId, ParagraphId>,
}

/// 正文里的注号各指哪一段。
fn references<'a>(
    all: impl IntoIterator<Item = &'a Paragraph>,
) -> Result<Vec<(ParagraphId, ParagraphId)>, ServiceError> {
    let mut found = Vec::new();
    for one in all {
        // 绝大多数段没有锚点，不用逐段拆 JSON。
        if one.part != Part::Body || !one.attrs.contains("note") {
            continue;
        }
        for anchor in one.anchors()? {
            if let Anchored::Note { note } = anchor.what {
                found.push((one.id, note));
            }
        }
    }
    Ok(found)
}

impl<'a> Shape<'a> {
    fn new(all: &'a [Paragraph]) -> Result<Self, ServiceError> {
        let referred: HashSet<_> = references(all)?.into_iter().map(|one| one.1).collect();
        let mut notes = HashMap::new();
        let mut owner = None;
        for one in all.iter().filter(|one| one.part != Part::Body) {
            if referred.contains(&one.id) {
                owner = Some((one.id, one.part));
            }
            if let Some((owner, part)) = owner
                && part == one.part
            {
                notes.insert(one.id, owner);
            }
        }
        Ok(Self {
            all,
            by_id: all.iter().map(|one| (one.id, one)).collect(),
            notes,
        })
    }

    fn get(&self, id: ParagraphId) -> Option<&'a Paragraph> {
        self.by_id.get(&id).copied()
    }

    fn order(&self, part: Part) -> Vec<ParagraphId> {
        let these = self.all.iter().filter(|one| one.part == part);
        these.map(|one| one.id).collect()
    }
}

/// 只逆转从 `kept` 到 `target` 的变化，`now` 里别的都留着。返回换成的样子，和说不圆的那几段。
fn reversed(
    target: &[Paragraph],
    kept: &[Paragraph],
    now: &[Paragraph],
    seams: &[(ParagraphId, ParagraphId)],
) -> Result<(Vec<Paragraph>, Vec<ParagraphId>), ServiceError> {
    let (target, kept, now) = (Shape::new(target)?, Shape::new(kept)?, Shape::new(now)?);
    let sides = [&target, &kept, &now];
    let mut groups = Groups::new();
    for (one, other) in seams {
        groups.join(*one, *other);
    }
    let mut opens: HashMap<ChapterId, ParagraphId> = HashMap::new();
    let mut refers: HashMap<ParagraphId, ParagraphId> = HashMap::new();
    for side in sides {
        for one in side.all {
            if let Some(chapter) = &one.chapter {
                groups.join(one.id, *opens.entry(chapter.id).or_insert(one.id));
            }
        }
        for (one, note) in references(side.all)? {
            groups.join(one, *refers.entry(note).or_insert(one));
        }
    }

    // 每一处：恢复动过没有，之后又动过没有。
    let mut ids: Vec<ParagraphId> = Vec::new();
    let mut seen = HashSet::new();
    for side in [&now, &target, &kept] {
        ids.extend(
            side.all
                .iter()
                .map(|one| one.id)
                .filter(|id| seen.insert(*id)),
        );
    }
    let mut state: HashMap<ParagraphId, (bool, bool)> = HashMap::new();
    for id in &ids {
        let state = state.entry(groups.of(*id)).or_default();
        state.0 |= kept.get(*id) != target.get(*id);
        state.1 |= now.get(*id) != target.get(*id);
    }
    let mut all: HashMap<ParagraphId, &Paragraph> = HashMap::new();
    let mut conflicts = HashSet::new();
    for id in &ids {
        let (reverted, since) = state[&groups.of(*id)];
        let one = if reverted {
            kept.get(*id)
        } else {
            now.get(*id)
        };
        if reverted && since && now.get(*id) != target.get(*id) && now.get(*id) != kept.get(*id) {
            conflicts.insert(*id);
        }
        all.extend(one.map(|one| (*id, one)));
    }

    // 注号在，注文就在；注号没有了，注文也不留。
    let bodies: Vec<_> = all.values().copied().collect();
    let referred: HashSet<_> = references(bodies)?.into_iter().map(|one| one.1).collect();
    let owner = |id| {
        let mut owners = [&now, &kept, &target].into_iter();
        owners.find_map(|side| side.notes.get(id).copied())
    };
    for id in &ids {
        let Some(owner) = owner(id) else { continue };
        if !referred.contains(&owner) {
            if all.remove(id).is_some() && now.get(*id) != target.get(*id) {
                conflicts.insert(*id);
            }
        } else if !all.contains_key(&owner) {
            // 这条注的几段都从同一边拿。
            let from = [&kept, &now]
                .into_iter()
                .find(|side| side.get(owner).is_some());
            if let Some(from) = from
                && from.notes.get(id) == Some(&owner)
            {
                all.extend(from.get(*id).filter(|_| *id != owner).map(|one| (*id, one)));
            }
        }
    }
    for note in &referred {
        if !all.contains_key(note)
            && let Some(one) = kept.get(*note).or_else(|| now.get(*note))
        {
            all.insert(*note, one);
        }
    }

    let mut result = Vec::with_capacity(all.len());
    for part in PARTS {
        let (before, after) = (kept.order(part), target.order(part));
        let restored = moved(&after, &before);
        let since = moved(&after, &now.order(part));
        conflicts.extend(restored.intersection(&since).copied());
        let mut base = now.order(part);
        base.retain(|id| all.contains_key(id) && !restored.contains(id));
        let mut wanted = before;
        wanted.retain(|id| all.contains_key(id));
        result.extend(woven(&base, &wanted).iter().map(|id| all[id].clone()));
    }
    let mut named: Vec<_> = ids
        .into_iter()
        .filter(|id| conflicts.contains(id))
        .collect();
    named.dedup();
    Ok((result, named))
}

const MARKS_OF: &str = "SELECT mark, before, after FROM restore_marks WHERE restore = ?1";
const DECIDED_SINCE: &str = "SELECT decision FROM mark_decisions
     WHERE mark = ?1 AND seq > ?2 ORDER BY seq DESC LIMIT 1";

/// 恢复以后又定过、而且和恢复以前不是一回事。撤销掉的那次不算。
fn redecided(
    connection: &Connection,
    done: &Done,
    mark: MarkId,
    [before, after, now]: [Option<&str>; 3],
) -> Result<bool, ServiceError> {
    let last: Option<String> = connection
        .prepare_cached(DECIDED_SINCE)
        .and_then(|mut query| {
            query
                .query_row(params![mark.to_string(), done.last_decision], |row| {
                    row.get(0)
                })
                .optional()
        })
        .map_err(unreadable)?;
    Ok(now != before && last.is_some_and(|last| now != after || now == Some(last.as_str())))
}

struct Return {
    plan: Plan,
    done: Done,
    conflicts: Vec<ReturnConflict>,
}

fn plan(
    connection: &Connection,
    manuscript: ManuscriptId,
    restore: RestoreId,
) -> Result<Return, ServiceError> {
    let done = done(connection, manuscript, restore)?;
    for version in [done.target, done.kept] {
        made_at(connection, manuscript, version)?;
    }
    let now = paragraphs::all(connection, manuscript)?;
    let kept = whole(connection, done.kept)?;
    let target = whole(connection, done.target)?;
    let seams = seams_since(connection, manuscript, done.text_version)?;
    let (then, conflicts) = reversed(&target, &kept, &now, &seams)?;
    let mut conflicts: Vec<_> = conflicts
        .into_iter()
        .map(|paragraph| ReturnConflict::Text { paragraph })
        .collect();

    let places = settling::places(connection, manuscript, &now, &then)?;
    let mut touched = marks_of(connection, restore)?;
    let near = |mark, paragraph| touched.contains_key(&mark) || places.near(paragraph);
    let found = settling::marks(connection, manuscript, near)?;
    // 恢复以前的样子，在哪几段里可以原样放回去。
    let old: HashMap<ParagraphId, &str> =
        kept.iter().map(|one| (one.id, one.text.as_str())).collect();
    let whole_again: HashSet<ParagraphId> = then
        .iter()
        .filter(|one| old.get(&one.id) == Some(&one.text.as_str()))
        .map(|one| one.id)
        .collect();
    let when = |_, seq| {
        if seq > done.last_decision {
            When::After
        } else {
            When::Before
        }
    };
    let mut taken = Vec::new();
    let mut marks = Vec::new();
    for (mark, paragraph, now) in found {
        let state = Look(&now).text("state");
        let before = touched.remove(&mark);
        let mut again = false;
        if let Some((before, after)) = &before {
            let states = [Look(before).text("state"), Look(after).text("state"), state];
            again = redecided(connection, &done, mark, states)?;
        }
        let settled = match before {
            Some((before, after)) if !again => {
                let then = put_back(&places, &now, &before, &after, &whole_again)?;
                (then != now).then_some((then, Effect::Back))
            }
            // 恢复没有动过它，或者以后来的处置为准：只对着新的稿面过一遍。恢复以前就定下的处置，
            // 说的就是恢复以前的稿面，回去以后不用再判。
            _ => {
                let decided = match state {
                    None | Some("open") => Vec::new(),
                    Some(state) => settling::decided(connection, mark, state, when)?,
                };
                let since = decided.first().is_some_and(|last| last.when == When::After);
                let decided = if since { decided } else { Vec::new() };
                settle(&places, &now, &decided, &mut taken)?
            }
        };
        // 后来接受的，改上去的字跟着那一段退掉了，就不能还说它接受着，也就没有以谁为准的事；
        // 那一段的字在上面已经说过了。
        let reopened = settled
            .as_ref()
            .is_some_and(|(then, _)| then["state"] != now["state"]);
        if again && !reopened {
            conflicts.push(ReturnConflict::Decision { mark });
        }
        if let Some((then, effect)) = settled {
            marks.push(Settled {
                mark,
                paragraph,
                now,
                then: Some(then),
                effect,
            });
        }
    }
    Ok(Return {
        plan: Plan { now, then, marks },
        done,
        conflicts,
    })
}

type BeforeAndAfter = HashMap<MarkId, (Value, Value)>;

/// 那次恢复动过哪些标记，前后各是什么样子。
fn marks_of(connection: &Connection, restore: RestoreId) -> Result<BeforeAndAfter, ServiceError> {
    let mut query = connection.prepare_cached(MARKS_OF).map_err(unreadable)?;
    let mut rows = query.query([restore.to_string()]).map_err(unreadable)?;
    let mut found = HashMap::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        found.insert(parse(&text(0)?)?, (json(&text(1)?)?, json(&text(2)?)?));
    }
    Ok(found)
}

/// 恢复改过的那几样回到恢复以前，之后编辑自己改过的（内容、另选的位置）不动。
fn put_back(
    places: &Places,
    now: &Value,
    before: &Value,
    after: &Value,
    whole_again: &HashSet<ParagraphId>,
) -> Result<Value, ServiceError> {
    const PLACE: [&str; 5] = ["paragraph", "range_start", "range_end", "placed", "quote"];
    let mut then = now.clone();
    for key in ["state", "source"] {
        if now[key] == after[key] {
            then[key] = before[key].clone();
        }
    }
    let was: Spot = Look(before).spot()?;
    // 之后编辑另外指过位置的，原文会跟着换。
    let own_place = now["quote"] != after["quote"];
    if !own_place && (whole_again.contains(&was.paragraph) || !Look(before).placed()) {
        for key in PLACE {
            then[key] = before[key].clone();
        }
        return Ok(then);
    }
    let last = Look(now).spot()?;
    let around = places.around(last.paragraph);
    let found = match around {
        Some(around) => around.follow(last, Look(now).placed(), Look(now).quote()),
        None => Look(now).placed().then_some(last),
    };
    match found {
        Some(spot) => settling::put(&mut then, spot, Look(now).quote()),
        None => then["placed"] = 0.into(),
    }
    Ok(then)
}

/// 从这次恢复返回会怎样。
pub fn return_preview(
    connection: &mut Connection,
    asked: &ReadReturnPreview,
) -> Result<ReturnPreview, ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let Return {
        plan, conflicts, ..
    } = plan(&now, asked.manuscript, asked.restore)?;
    Ok(ReturnPreview {
        basis: basis(&now, asked.manuscript)?,
        paragraphs: plan.paragraphs(),
        conflicts,
    })
}

/// 返回到恢复以前。现在的样子也先留一版。
pub fn return_back(
    write: &mut Write<'_>,
    asked: &ReturnFromRestore,
) -> Result<Change, ServiceError> {
    book_of(write, asked.manuscript)?;
    unchanged(write, asked.manuscript, &asked.basis)?;
    let Return { plan, done, .. } = plan(write, asked.manuscript, asked.returns)?;
    let what = What::Restore {
        id: asked.restore,
        target: done.kept,
        kept: keep(write, asked.manuscript, &plan.now)?,
        returns: Some(done.id),
    };
    plan.carry_out(write, asked.manuscript, what)
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[DONE, SEAMS_SINCE, MARKS_OF, DECIDED_SINCE];
