//! 从一次恢复返回：只逆转那一次。
//!
//! 三个样子逐段对：恢复刚做完的（那次的 `target`）、恢复以前的（那次的 `kept`）、现在的。
//!
//! - 恢复没有动过的段，现在什么样就什么样，之后写的字都在；
//! - 恢复动过、之后没有再动的，回到恢复以前；
//! - 两头都动过的，回到恢复以前，之后写的字留在返回以前自动留的那一版里，逐段说出来。
//!
//! 有几样不能一段一段分开看：拆过并过的几段、一句话从一段剪到了另一段的两段、一章的开头、一条脚注的
//! 注号。它们合成一处，整处一起定，不然会丢半段字、多半段字，或者一章有两个开头。
//!
//! 恢复退掉的一处接受，之后又改判了的，那几个字照后来的处置，不照恢复以前。

use std::collections::{HashMap, HashSet};

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::{ChapterId, ManuscriptId, MarkId, ParagraphId, RestoreId, VersionId},
    ops::{
        manuscript::{Anchor, Anchored},
        versions::{ReadReturnPreview, ReturnConflict, ReturnFromRestore, ReturnPreview},
    },
};
use ai7_store::{parse, queue::Write, unreadable};
use ai7_text::utf16_len;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::{
    order::{Arranging, Groups, moved},
    places::{Places, Spot, When},
    restore::{Change, Plan, What, basis, keep, made_at, open_restores, unchanged},
    reworded::{Reworded, Rewordings},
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

impl Done {
    /// 一次处置在那次恢复以前还是以后。
    fn when(&self) -> impl Fn(i64, i64) -> When {
        let last = self.last_decision;
        move |_, seq| {
            if seq > last {
                When::After
            } else {
                When::Before
            }
        }
    }
}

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

const RETYPED_SINCE: &str = "SELECT s.paragraph, s.removed, s.inserted
     FROM edits AS e JOIN edit_steps AS s ON s.edit = e.seq
     WHERE e.manuscript = ?1 AND s.kind = 'text' AND e.undoes IS NULL AND e.seq > (
         SELECT coalesce(max(seq), 0) FROM edits WHERE manuscript = ?1 AND text_version <= ?2)
     ORDER BY s.edit, s.step";

/// 那次恢复以后，从一段去掉、紧接着又原样加进另一段的字，或者反过来。
fn pasted_since(
    connection: &Connection,
    manuscript: ManuscriptId,
    text_version: i64,
) -> Result<Vec<(String, [ParagraphId; 2])>, ServiceError> {
    let mut query = connection
        .prepare_cached(RETYPED_SINCE)
        .map_err(unreadable)?;
    let mut rows = query
        .query(params![manuscript.to_string(), text_version])
        .map_err(unreadable)?;
    let mut found = Vec::new();
    let mut last: Option<[String; 3]> = None;
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        let next = [text(0)?, text(1)?, text(2)?];
        if let Some([paragraph, removed, inserted]) = last {
            let quote = if removed == next[2] {
                removed
            } else {
                inserted
            };
            // 只有一个字的，或者只有标点的，多半是碰巧。
            let words = quote.chars().nth(1).is_some() && quote.contains(char::is_alphanumeric);
            if words && paragraph != next[0] && (quote == next[1] || quote == next[2]) {
                found.push((quote, [parse(&paragraph)?, parse(&next[0])?]));
            }
        }
        last = Some(next);
    }
    Ok(found)
}

/// 至少连着这么多个字一样，才算是同一句话。再少的，各写各的也常常碰上。
const SENTENCE: usize = 4;

/// 哪几段之间挪过字：一段里比恢复刚做完时少了的，另一段里多了。剪下来以后隔一会儿再贴、贴上又接着
/// 写的，也认得出。只看之后动过的段，每个字看一遍。
fn carried(
    target: &Shape<'_>,
    now: &Shape<'_>,
    pasted: &[(String, [ParagraphId; 2])],
) -> Vec<[ParagraphId; 2]> {
    fn windows(text: &str) -> impl Iterator<Item = &str> {
        let starts = text.char_indices().map(|(at, _)| at);
        let ends = starts.clone().chain([text.len()]).skip(SENTENCE);
        let all = starts.zip(ends).map(|(from, to)| &text[from..to]);
        all.filter(|one| one.chars().filter(|one| one.is_alphanumeric()).count() > 1)
    }
    // 每一串字，少了它的和多了它的各是哪几段。
    let mut seen: HashMap<&str, [Vec<ParagraphId>; 2]> = HashMap::new();
    let mut ids = HashSet::new();
    let every = target.all.iter().chain(now.all).map(|one| one.id);
    for id in every.filter(|id| ids.insert(*id)) {
        if target.get(id) == now.get(id) {
            continue;
        }
        let mut counts: HashMap<&str, i64> = HashMap::new();
        for one in windows(target.text(id)) {
            *counts.entry(one).or_default() -= 1;
        }
        for one in windows(now.text(id)) {
            *counts.entry(one).or_default() += 1;
        }
        for (one, more) in counts.into_iter().filter(|(_, more)| *more != 0) {
            seen.entry(one).or_default()[usize::from(more > 0)].push(id);
        }
    }
    let mut found = Vec::new();
    for [fewer, more] in seen.values() {
        // 牵涉的段再多，就是全部替换之类，不是剪了又贴。
        if let ([one, ..], [other, ..]) = (&fewer[..], &more[..])
            && fewer.len() + more.len() <= 3
        {
            found.extend(fewer.iter().map(|id| [*id, *other]));
            found.extend(more.iter().map(|id| [*id, *one]));
        }
    }
    let change = |quote: &str, id| {
        let count = |shape: &Shape<'_>| shape.text(id).matches(quote).count();
        count(now).cmp(&count(target))
    };
    for (quote, [one, other]) in pasted {
        let (mine, theirs) = (change(quote, *one), change(quote, *other));
        if mine.is_ne() && mine == theirs.reverse() {
            found.push([*one, *other]);
        }
    }
    found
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

    /// 没有这一段的是空的。
    fn text(&self, id: ParagraphId) -> &'a str {
        self.get(id).map_or("", |one| &one.text)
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
    pasted: &[(String, [ParagraphId; 2])],
) -> Result<(Vec<Paragraph>, Vec<ParagraphId>), ServiceError> {
    let (target, kept, now) = (Shape::new(target)?, Shape::new(kept)?, Shape::new(now)?);
    let sides = [&target, &kept, &now];
    let mut groups = Groups::new();
    // 只算拆过并过的，排先后时用。
    let mut pieces = Groups::new();
    for (one, other) in seams {
        groups.join(*one, *other);
        pieces.join(*one, *other);
    }
    let carried = carried(&target, &now, pasted);
    for [one, other] in &carried {
        groups.join(*one, *other);
    }
    // 挪过字的两段一起点名：只说一段，编辑不知道另一段也少了、或者多了一句。
    let carried: HashSet<ParagraphId> = carried.into_iter().flatten().collect();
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
        let changed = now.get(*id) != target.get(*id);
        if reverted && since && changed && (now.get(*id) != kept.get(*id) || carried.contains(id)) {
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

    let seamed: HashSet<_> = seams
        .iter()
        .flat_map(|(one, other)| [*one, *other])
        .collect();
    let mut piece_of = HashMap::new();
    let mut merged = HashSet::new();
    for id in seamed {
        if !state.get(&groups.of(id)).is_some_and(|state| state.0) {
            piece_of.insert(id, pieces.of(id));
            if !all.contains_key(&id) {
                merged.insert(pieces.of(id));
            }
        }
    }
    let mut result = Vec::with_capacity(all.len());
    for part in PARTS {
        let (before, after) = (kept.order(part), target.order(part));
        let restored = moved(&after, &before);
        let (order, unsure) = Arranging {
            before: &before,
            after: &after,
            now: &now.order(part),
            stays: &|id| all.contains_key(&id),
            opens: &|id| all.get(&id).is_some_and(|one| one.chapter.is_some()),
            pieces: &|id| piece_of.get(&id).copied(),
            merged: &merged,
        }
        .arranged();
        conflicts.extend(restored.intersection(&moved(&after, &now.order(part))));
        conflicts.extend(unsure);
        result.extend(order.iter().map(|id| all[id].clone()));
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

/// 恢复以后又定过，而且和恢复以前不是一回事。撤销掉的那次不算。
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

/// 恢复以后改判过的，和它们的字在恢复以前的稿面上要换成什么。
struct Later {
    marks: HashSet<MarkId>,
    words: Rewordings,
}

impl Later {
    fn read(
        connection: &Connection,
        manuscript: ManuscriptId,
        done: &Done,
        touched: &BeforeAndAfter,
        [target, kept, now]: [&[Paragraph]; 3],
    ) -> Result<Self, ServiceError> {
        let mut marks = HashSet::new();
        let mut words = Vec::new();
        let mut places = None;
        let found = settling::marks(connection, manuscript, |mark, _| {
            touched.contains_key(&mark)
        })?;
        for (mark, _, look) in &found {
            let (before, after) = &touched[mark];
            let look = Look(look);
            let states = [Look(before), Look(after), Look(look.0)].map(|one| one.text("state"));
            let mut again = redecided(connection, done, *mark, states)?;
            // 恢复退掉的接受，才有字要换。
            if let ([Some("accepted"), Some("open"), state], Some(replacement)) =
                (states, Look(before).text("replacement"))
            {
                let decided = settling::decided(connection, *mark, "accepted", done.when())?;
                let quote = Look(after).quote();
                let since = decided.iter().find(|one| one.when == When::After);
                let own = since.map(|one| one.applied.as_deref().or(look.text("replacement")));
                let text = match state {
                    Some("accepted") => own.flatten().unwrap_or(replacement),
                    _ => quote,
                };
                let earlier = decided.iter().filter(|one| one.when != When::After);
                let mut was: Vec<_> = earlier
                    .map(|one| one.applied.as_deref().unwrap_or(replacement))
                    .collect();
                // 旧库带来的没有写明用的是哪几个字，原文记的就是改后的字。
                was.extend((Look(before).quote() != quote).then_some(Look(before).quote()));
                was.push(replacement);
                again |= state == Some("accepted") && since.is_some() && was[0] != text;
                if again && was[0] != text {
                    if places.is_none() {
                        places = Some(settling::places(connection, manuscript, target, kept)?);
                    }
                    let places = places.as_ref().expect("刚算好");
                    let at = was
                        .iter()
                        .find_map(|was| written(kept, places, before, after, was));
                    if let Some(at) = at {
                        words.push(Reworded {
                            mark: *mark,
                            at,
                            text: text.to_owned(),
                            inside: inside(now, &look)?,
                        });
                    }
                }
            }
            if again {
                marks.insert(*mark);
            }
        }
        Ok(Self {
            marks,
            words: Rewordings::new(words),
        })
    }
}

/// 接受时改上去的字 `text`，在恢复以前的稿面上是哪一处。原来那一段里没有的，可能剪到了别处，
/// 全书只有一处的才算。
fn written(
    kept: &[Paragraph],
    places: &Places,
    before: &Value,
    after: &Value,
    text: &str,
) -> Option<Spot> {
    let (before, after) = (Look(before).spot().ok()?, Look(after));
    let there = after.spot().ok()?;
    let turned = |spot: Spot| places.around(spot.paragraph)?.turned(spot, text);
    let nearest = |spot: Spot| places.around(spot.paragraph)?.nearest(text, spot, &[]);
    after
        .placed()
        .then(|| turned(there))
        .flatten()
        .or_else(|| nearest(before))
        .or_else(|| {
            text.chars().nth(1)?;
            let mut all = kept.iter().flat_map(|one| {
                let found = one.text.match_indices(text);
                found.map(move |(at, _)| (one, utf16_len(&one.text[..at])))
            });
            let (one, start) = all.next()?;
            all.next().is_none().then_some(Spot {
                paragraph: one.id,
                start,
                end: start + utf16_len(text),
            })
        })
}

/// 夹在这条标记的原文里面的注号和图。
fn inside(now: &[Paragraph], look: &Look<'_>) -> Result<Vec<Anchor>, ServiceError> {
    let spot = look.spot()?;
    let one = now.iter().find(|one| one.id == spot.paragraph);
    let Some(one) = one.filter(|_| look.placed()) else {
        return Ok(Vec::new());
    };
    let mut anchors = one.anchors()?;
    anchors.retain(|anchor| spot.start < anchor.at && anchor.at < spot.end);
    for anchor in &mut anchors {
        anchor.at -= spot.start;
    }
    Ok(anchors)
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
    let mut kept = whole(connection, done.kept)?;
    let target = whole(connection, done.target)?;
    let mut touched = marks_of(connection, restore)?;
    let later = {
        let sides = [&target[..], &kept, &now];
        Later::read(connection, manuscript, &done, &touched, sides)?
    };
    later.words.apply(&mut kept)?;
    let seams = seams_since(connection, manuscript, done.text_version)?;
    let pasted = pasted_since(connection, manuscript, done.text_version)?;
    let (then, conflicts) = reversed(&target, &kept, &now, &seams, &pasted)?;
    let mut conflicts: Vec<_> = conflicts
        .into_iter()
        .map(|paragraph| ReturnConflict::Text { paragraph })
        .collect();

    let places = settling::places(connection, manuscript, &now, &then)?;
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
    let mut taken = Vec::new();
    let mut marks = Vec::new();
    for (mark, paragraph, now) in found {
        let state = Look(&now).text("state");
        let before = touched.remove(&mark);
        let again = later.marks.contains(&mark);
        let reworded = later.words.of(mark);
        let reworded = reworded.filter(|spot| whole_again.contains(&spot.paragraph));
        let settled = match (before, reworded) {
            (Some((before, after)), _) if !again => {
                let back = Back {
                    places: &places,
                    words: &later.words,
                    whole_again: &whole_again,
                };
                let then = back.put(&now, &before, &after)?;
                (then != now).then_some((then, Effect::Back))
            }
            // 字照后来的处置换过了：接受着的，字已经是改后的，只跟着走；别的指着那几个字。
            (Some(_), Some(_)) if state == Some("accepted") => {
                settle(&places, &now, &[], &mut taken)?
            }
            (Some((_, after)), Some(spot)) if now["quote"] == after["quote"] => {
                let mut then = now.clone();
                settling::put(&mut then, spot, Look(&now).quote());
                (then != now).then_some((then, Effect::Moved))
            }
            // 恢复没有动过它，或者以后来的处置为准：只对着新的稿面过一遍。恢复以前就定下的处置，
            // 说的就是恢复以前的稿面，回去以后不用再判。
            _ => {
                let decided = match state {
                    None | Some("open") => Vec::new(),
                    Some(state) => settling::decided(connection, mark, state, done.when())?,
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

/// 把恢复动过、之后没有改判的标记放回去。
struct Back<'a> {
    places: &'a Places,
    words: &'a Rewordings,
    /// 字全回到了恢复以前的段。
    whole_again: &'a HashSet<ParagraphId>,
}

impl Back<'_> {
    /// 恢复改过的那几样回到恢复以前，之后编辑自己改过的（内容、另选的位置）不动。
    fn put(&self, now: &Value, before: &Value, after: &Value) -> Result<Value, ServiceError> {
        const PLACE: [&str; 5] = ["paragraph", "range_start", "range_end", "placed", "quote"];
        let mut then = now.clone();
        for key in ["state", "source"] {
            if now[key] == after[key] {
                then[key] = before[key].clone();
            }
        }
        let was: Spot = Look(before).spot()?;
        let there = self.words.shifted(was);
        let there = there.filter(|_| self.whole_again.contains(&was.paragraph));
        // 之后编辑另外指过位置的，原文会跟着换。
        let own_place = now["quote"] != after["quote"];
        if !own_place && (there.is_some() || !Look(before).placed()) {
            for key in PLACE {
                then[key] = before[key].clone();
            }
            if let Some(there) = there {
                then["range_start"] = there.start.into();
                then["range_end"] = there.end.into();
            }
            return Ok(then);
        }
        let last = Look(now).spot()?;
        let found = match self.places.around(last.paragraph) {
            Some(around) => around.follow(last, Look(now).placed(), Look(now).quote()),
            None => Look(now).placed().then_some(last),
        };
        match found {
            Some(spot) => settling::put(&mut then, spot, Look(now).quote()),
            None => then["placed"] = 0.into(),
        }
        Ok(then)
    }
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
pub(super) const QUERIES: &[&str] = &[DONE, SEAMS_SINCE, RETYPED_SINCE, MARKS_OF, DECIDED_SINCE];
