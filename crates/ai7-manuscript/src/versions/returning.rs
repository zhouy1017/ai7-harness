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
        manuscript::Anchored,
        versions::{ReadReturnPreview, ReturnConflict, ReturnFromRestore, ReturnPreview},
    },
};
use ai7_store::{parse, queue::Write, unreadable};
use ai7_text::{TextRange, utf16_len};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::{
    order::{Arranging, Groups, Held, moved},
    places::{Places, Spot, When},
    recorded::{self, MarkThen},
    restore::{Change, Plan, What, basis, keep_before, made_at, open_restores, unchanged},
    reworded::{Quoted, Reworded, Rewordings},
    settling::{self, Decided, Effect, Look, Marks, Settled, Settling},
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

/// 哪两段要合在一起看。
type Pairs = Vec<(ParagraphId, ParagraphId)>;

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
) -> Result<Pairs, ServiceError> {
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

const WHOLE_OF: &str = "SELECT kept_paragraph FROM seams WHERE other_paragraph = ?1";

/// 有的样子里没有的段，和哪一段曾经是一段。恢复以前拆过、并过的也在里面：操作日志清空了，这笔账还在。
///
/// 拆出来的、并没了的都记在“另一段”上，顺着它找整段用的号，找到每个样子里都有的一段为止。
fn seams_between(connection: &Connection, sides: [&[Paragraph]; 3]) -> Result<Pairs, ServiceError> {
    let sides = sides.map(|side| -> HashSet<_> { side.iter().map(|one| one.id).collect() });
    let always = |id: &ParagraphId| sides.iter().all(|side| side.contains(id));
    let mut seen: HashSet<_> = sides.iter().flatten().copied().collect();
    seen.retain(|id| !always(id));
    let mut left: Vec<_> = seen.iter().copied().collect();
    let mut query = connection.prepare_cached(WHOLE_OF).map_err(unreadable)?;
    let mut found = Vec::new();
    while let Some(other) = left.pop() {
        let mut rows = query.query([other.to_string()]).map_err(unreadable)?;
        while let Some(row) = rows.next().map_err(unreadable)? {
            let whole = parse(&row.get::<_, String>(0).map_err(unreadable)?)?;
            found.push((other, whole));
            if !always(&whole) && seen.insert(whole) {
                left.push(whole);
            }
        }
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
            // 先剪再贴，或者先贴上再把原处的去掉。
            for (quote, again) in [(removed, &next[2]), (inserted, &next[1])] {
                // 只有一个字的，或者只有标点的，多半是碰巧。
                let words = quote.chars().nth(1).is_some() && quote.contains(char::is_alphanumeric);
                if words && paragraph != next[0] && quote == *again {
                    found.push((quote, [parse(&paragraph)?, parse(&next[0])?]));
                }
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

/// 恢复把挨着的两段中间那道界挪了不到 `SENTENCE` 个字：在一边是前一段的末尾，在另一边是后一段的开头。
fn nudged(target: &Shape<'_>, kept: &Shape<'_>, front: ParagraphId, rear: ParagraphId) -> bool {
    [(kept, target), (target, kept)].iter().any(|(one, other)| {
        let text = one.text(front);
        let mut few = text.char_indices().rev().take(SENTENCE - 1);
        few.any(|(at, _)| {
            let few = &text[at..];
            let fewer = || other.text(front).matches(few).count() < text.matches(few).count();
            other.text(rear).starts_with(few) && fewer()
        })
    })
}

/// 一个样子里的每一段。
struct Shape<'a> {
    all: &'a [Paragraph],
    by_id: HashMap<ParagraphId, &'a Paragraph>,
    /// 注文的每一段跟着哪一条注。一条注有几段时，注号只指头一段。
    notes: HashMap<ParagraphId, ParagraphId>,
}

/// 正文里的注号各指哪一段。
fn references<'a>(all: impl IntoIterator<Item = &'a Paragraph>) -> Result<Pairs, ServiceError> {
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

/// 现在的每一段，字在恢复以前的哪几段里。只看拆过、并过的那几伙，`seams` 是哪两段曾经是一段。
///
/// 两边都有的段就是它自己；只在一边有的，看哪几段里有它的一句话，都没有的取一样的字最多的。
fn held(
    seams: &[(ParagraphId, ParagraphId)],
    kept: &[&Paragraph],
    now: &[&Paragraph],
) -> HashMap<ParagraphId, Held<ParagraphId>> {
    let mut kin = Groups::new();
    let mut known = HashSet::new();
    for (one, other) in seams {
        kin.join(*one, *other);
        known.extend([*one, *other]);
    }
    let mut families: HashMap<ParagraphId, [Vec<&Paragraph>; 2]> = HashMap::new();
    for (nth, side) in [now, kept].into_iter().enumerate() {
        for one in side.iter().filter(|one| known.contains(&one.id)) {
            families.entry(kin.of(one.id)).or_default()[nth].push(one);
        }
    }
    // 哪几伙里有恢复以前和现在都没有的一截。
    let there: HashSet<_> = now.iter().chain(kept).map(|one| one.id).collect();
    let gone: HashSet<_> = known
        .iter()
        .filter(|one| !there.contains(one))
        .map(|one| kin.of(*one))
        .collect();
    let mut held = HashMap::new();
    for (kin, [now, kept]) in families {
        let ids = |side: &[&Paragraph]| -> HashSet<_> { side.iter().map(|one| one.id).collect() };
        let both: HashSet<_> = ids(&now).intersection(&ids(&kept)).copied().collect();
        for one in &now {
            let by = both.get(&one.id).copied().into_iter().collect();
            let vague = false;
            held.insert(one.id, Held { by, vague });
        }
        // 恢复以前的字有几个对不上去处：这一伙的哪一段里都可能有。有一截没有了、别的段又不止一段的，
        // 它的字并进了哪一段也说不清。
        let mut lost = gone.contains(&kin) && ids(&now).union(&ids(&kept)).nth(1).is_some();
        for (ours, theirs, forth) in [(&now, &kept, true), (&kept, &now, false)] {
            // 几段里都有的，取前面紧挨着的那一段。
            let mut beside = None;
            let mut index = None;
            for one in ours {
                if both.contains(&one.id) {
                    beside = Some(one.id);
                    continue;
                }
                // 空的一段没有字可找。
                if theirs.is_empty() || one.text.is_empty() {
                    continue;
                }
                let index = index.get_or_insert_with(|| Index::new(theirs));
                let same = index.alike(&one.text);
                let most = *same.iter().max().expect("不是空的");
                let near = |nth: &usize| beside == Some(theirs[*nth].id);
                let mut best = (0..same.len()).filter(|nth| same[*nth] == most);
                let many = best.clone().count() > 1;
                let first = best.clone().find(near).or_else(|| best.next());
                // 零碎对上的不算找到了。
                let counts = |nth: &usize| Some(*nth) == first || same[*nth] >= SENTENCE;
                let found: usize = (0..same.len()).filter(counts).map(|nth| same[nth]).sum();
                let whole = found >= one.text.chars().count();
                let vague = theirs.len() > 1 && (many || !whole);
                lost |= vague && !forth;
                for (nth, other) in theirs.iter().enumerate() {
                    if !counts(&nth) {
                        continue;
                    }
                    let (from, to) = if forth {
                        (one.id, other.id)
                    } else {
                        (other.id, one.id)
                    };
                    let held = held.get_mut(&from).expect("现在的每一段都放进去了");
                    held.by.push(to);
                    held.vague |= vague;
                }
            }
        }
        for one in now.iter().filter(|_| lost) {
            held.get_mut(&one.id).expect("现在的每一段都放进去了").vague = true;
        }
    }
    held
}

/// 几段里各有哪些连着 `SENTENCE` 个的字。一段拆成几千截的，也不用一对一对地比。
struct Index<'a> {
    all: &'a [&'a Paragraph],
    found: HashMap<Vec<char>, Vec<usize>>,
}

/// 哪里都有的几个字，认不出是哪一段。
const COMMON: usize = 16;

fn windows(text: &str) -> Vec<Vec<char>> {
    let all: Vec<char> = text.chars().collect();
    all.windows(SENTENCE).map(<[char]>::to_vec).collect()
}

impl<'a> Index<'a> {
    fn new(all: &'a [&'a Paragraph]) -> Self {
        let mut found: HashMap<_, Vec<usize>> = HashMap::new();
        for (nth, one) in all.iter().enumerate() {
            for four in windows(&one.text) {
                let all = found.entry(four).or_default();
                if all.last() != Some(&nth) {
                    all.push(nth);
                }
            }
        }
        Self { all, found }
    }

    /// 和每一段各有多少个字是一样的。不到 `SENTENCE` 个字的，要整个都在才算。
    fn alike(&self, text: &str) -> Vec<usize> {
        let mut same = vec![0; self.all.len()];
        for four in windows(text) {
            for nth in self
                .found
                .get(&four)
                .filter(|all| all.len() <= COMMON)
                .into_iter()
                .flatten()
            {
                same[*nth] += if same[*nth] == 0 { SENTENCE } else { 1 };
            }
        }
        for (nth, one) in self.all.iter().enumerate() {
            let (short, long) = if one.text.len() < text.len() {
                (one.text.as_str(), text)
            } else {
                (text, one.text.as_str())
            };
            let length = short.chars().take(SENTENCE).count();
            if length < SENTENCE && long.contains(short) {
                same[nth] = length;
            }
        }
        same
    }
}

/// 只逆转从 `kept` 到 `target` 的变化，`now` 里别的都留着。返回换成的样子，和说不圆的那几段。
fn reversed(
    [target, kept, now]: [&Shape<'_>; 3],
    [seams, between, words]: [&Pairs; 3],
    pasted: &[(String, [ParagraphId; 2])],
) -> Result<(Vec<Paragraph>, Vec<ParagraphId>), ServiceError> {
    let sides = [target, kept, now];
    let mut groups = Groups::new();
    // 只算拆过并过的，排先后时用。
    let mut pieces = Groups::new();
    for (one, other) in seams {
        groups.join(*one, *other);
        pieces.join(*one, *other);
    }
    let mut carried = carried(target, now, pasted);
    carried.extend(words.iter().map(|(one, other)| [*one, *other]));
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
    let stays = |id: ParagraphId| all.contains_key(&id);
    // 之后新写、返回以后还在的，跟着别的段走，不在这里认。
    let known = |one: &&Paragraph| {
        !stays(one.id) || target.get(one.id).is_some() || kept.get(one.id).is_some()
    };
    let present: Vec<_> = now.all.iter().filter(known).collect();
    let mut held = HashMap::new();
    let mut shared = HashSet::new();
    if present.len() < now.all.len() {
        let returned: Vec<_> = kept.all.iter().filter(|one| stays(one.id)).collect();
        // 后来拆过并过的，跟着退回去的才算：不退的，字还在原处。
        let mut between = between.to_vec();
        let mut undone = |id| state.get(&groups.of(id)).is_some_and(|state| state.0);
        between.extend(seams.iter().filter(|(one, _)| undone(*one)));
        held = self::held(&between, &returned, &present);
        // 恢复自己挪过的，后来改碎了也还是挪过。
        for from in [&now, &target] {
            let pairs = self::carried(from, kept, &[]).into_iter();
            shared.extend(pairs.flat_map(|[one, other]| [(one, other), (other, one)]));
        }
        for side in [&target, &kept] {
            let pairs = side.all.windows(2).map(|two| (two[0].id, two[1].id));
            shared.extend(pairs.filter(|(front, rear)| nudged(target, kept, *front, *rear)));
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
            stays: &stays,
            opens: &|id| all.get(&id).is_some_and(|one| one.chapter.is_some()),
            pieces: &|id| piece_of.get(&id).copied(),
            merged: &merged,
            held: &held,
            shared: &shared,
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
    /// 改判过，字却照恢复以前的：转成了批注的，怎么处置都不动稿面。
    only_said: HashSet<MarkId>,
    words: Rewordings,
}

impl Later {
    fn read(
        connection: &Connection,
        manuscript: ManuscriptId,
        done: &Done,
        (marked, touched): (&Marks, &BeforeAndAfter),
        [target, kept, now]: [&Shape<'_>; 3],
        written: &HashMap<MarkId, Written>,
    ) -> Result<Self, ServiceError> {
        let mut marks = HashSet::new();
        let mut only_said = HashSet::new();
        let mut words = Vec::new();
        let mut places = None;
        // 恢复以前的稿面上是哪几个字，那时留的一版记着。
        let applied = recorded::applied(connection, done.kept)?.unwrap_or_default();
        for (mark, _, look) in marked {
            let Some((before, after)) = touched.get(mark) else {
                continue;
            };
            let look = Look(look);
            let states = [Look(before), Look(after), Look(look.0)].map(|one| one.text("state"));
            let mut again = redecided(connection, done, *mark, states)?;
            let comment = look.text("replacement").is_none() && !look.wrote();
            // 恢复退掉的接受，要改判过；恢复到的那时也接受着的，要字变过。
            let changed = match Look(after) {
                then if then.wrote() => !look.wrote() || look.words() != then.words(),
                _ => again || look.wrote(),
            };
            if comment && states[2] != Some("rejected") {
                only_said.insert(*mark);
            } else if Look(before).wrote() && changed {
                again |= !look.wrote();
                let decided = settling::decided(connection, *mark, "accepted", done.when())?;
                let replacement = Look(before).text("replacement").unwrap_or_default();
                let quote = Look(after).quote();
                // 现在写进了稿件的。恢复以后另选了一处再接受的，不在原来这里。
                let own = written.get(mark);
                let same_place = look.quote() == quote;
                let text = own.filter(|_| same_place);
                let text = text.map_or(quote, |own| own.words.as_str());
                let was = match applied.get(mark) {
                    Some(words) => vec![words.as_str()],
                    // 没有记过的，看稿面上有的是哪一次用的。从恢复返回过的，可能还是更早一种改法。
                    None => {
                        let earlier = decided.iter().filter(|one| one.when != When::After);
                        let mut was: Vec<_> = earlier
                            .map(|one| one.applied.as_deref().unwrap_or(replacement))
                            .collect();
                        // 旧库带来的没有写明用的是哪几个字，原文记的就是改后的字。
                        was.extend((Look(before).quote() != quote).then_some(Look(before).quote()));
                        was.push(replacement);
                        was
                    }
                };
                if places.is_none() {
                    places = Some(settling::places(
                        connection, manuscript, target.all, kept.all,
                    )?);
                }
                let places = places.as_ref().expect("刚算好");
                let found = was
                    .iter()
                    .find_map(|was| Some((*was, shown(kept.all, places, before, after, was)?)));
                again |= found.map_or(was[0], |found| found.0) != text;
                if let Some((was, at)) = found {
                    let here = quoted(now, &look, quote)?;
                    let last = look.spot()?.paragraph;
                    let there = match own {
                        Some(own) => own.to,
                        None => here.as_ref().filter(|_| !quote.is_empty()).map(|_| last),
                    };
                    words.push(Reworded {
                        mark: *mark,
                        at,
                        text: text.to_owned(),
                        changes: was != text,
                        back: text == quote,
                        // 后来又在这几个字里打过字的，标记没了位置，看恢复刚做完的时候。
                        quoted: match here {
                            Some(here) => Some(here),
                            None => quoted(target, &Look(after), quote)?,
                        },
                        elsewhere: there.filter(|there| same_place && *there != at.paragraph),
                    });
                }
            }
            if again {
                marks.insert(*mark);
            }
        }
        Ok(Self {
            marks,
            only_said,
            words: Rewordings::new(words),
        })
    }
}

/// 接受时改上去的字 `text`，在恢复以前的稿面上是哪一处。原来那一段里没有的，可能剪到了别处，
/// 全书只有一处的才算。
fn shown(
    kept: &[Paragraph],
    places: &Places<'_>,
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

/// 接受着的一条写进稿件的字。
struct Written {
    words: String,
    /// 恢复刚做完时在哪一段，那时还没有的是标记所在的那一段；现在在哪一段，找不到的是空的。不是同一段的，是
    /// 剪过去的。
    from: ParagraphId,
    to: Option<ParagraphId>,
}

fn written(target: &Shape<'_>, now: &Shape<'_>, marks: Vec<MarkThen>) -> HashMap<MarkId, Written> {
    let all = marks.into_iter();
    let all = all.filter_map(|one| Some((one.mark, one.position.paragraph, one.applied?)));
    let all: Vec<_> = all.collect();
    let places = [now, target].map(|side| {
        let wanted: Vec<_> = all.iter().map(|one| (one.1, one.2.as_str())).collect();
        holders(side, &wanted)
    });
    let [to, from] = places.map(Vec::into_iter);
    let all = all.into_iter().zip(to.zip(from));
    all.map(|((mark, home, words), (to, from))| {
        let from = from.unwrap_or(home);
        (mark, Written { words, from, to })
    })
    .collect()
}

/// 写进稿件的这几个字各在哪一段：先看标记所在的那一段，剪到了别处的，全书只有一处的才算。
fn holders(side: &Shape<'_>, wanted: &[(ParagraphId, &str)]) -> Vec<Option<ParagraphId>> {
    let home = |(last, words): &(ParagraphId, &str)| {
        let there = !words.is_empty() && side.text(*last).contains(words);
        there.then_some(*last)
    };
    let mut found: Vec<_> = wanted.iter().map(home).collect();
    // 剪走了的一起找，全书只过一遍：先对头两个字。只有一个字的到处都有，说明不了什么。
    let mut away: HashMap<[char; 2], Vec<usize>> = HashMap::new();
    for (nth, (_, words)) in wanted.iter().enumerate() {
        let mut few = words.chars();
        if let (None, Some(one), Some(two)) = (found[nth], few.next(), few.next()) {
            away.entry([one, two]).or_default().push(nth);
        }
    }
    if away.is_empty() {
        return found;
    }
    let mut times = vec![0; wanted.len()];
    for one in side.all {
        let starts = one.text.char_indices();
        for ((at, first), (_, second)) in starts.clone().zip(starts.skip(1)) {
            for nth in away.get(&[first, second]).into_iter().flatten() {
                if one.text[at..].starts_with(wanted[*nth].1) {
                    times[*nth] += 1;
                    found[*nth] = Some(one.id);
                }
            }
        }
    }
    for nth in away.into_values().flatten() {
        found[nth] = found[nth].filter(|_| times[nth] == 1);
    }
    found
}

/// 原文现在在 `now` 的哪里，和碰到它的锚点。那里已经不是原文的，是空的。
fn quoted(now: &Shape<'_>, look: &Look<'_>, quote: &str) -> Result<Option<Quoted>, ServiceError> {
    let spot = look.spot()?;
    let one = now.get(spot.paragraph);
    let reads = |one: &&Paragraph| {
        let there = TextRange::new(spot.start, spot.end).slice(&one.text);
        look.placed() && !look.wrote() && there == Ok(quote)
    };
    one.filter(reads)
        .map(|one| Quoted::new(one, spot))
        .transpose()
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
    let before = whole(connection, done.kept)?;
    let target = whole(connection, done.target)?;
    let mut touched = marks_of(connection, restore)?;
    let (restored, present) = (Shape::new(&target)?, Shape::new(&now)?);
    let sides = [&restored, &Shape::new(&before)?, &present];
    let marked = settling::marks(connection, manuscript, |_, _| true)?;
    let written = written(&restored, &present, recorded::now(connection, manuscript)?);
    let told = (&marked, &touched);
    let mut later = Later::read(connection, manuscript, &done, told, sides, &written)?;
    let seams = seams_since(connection, manuscript, done.text_version)?;
    let between = seams_between(connection, [&target, &before, &now])?;
    let pasted = pasted_since(connection, manuscript, done.text_version)?;
    // 剪过的两段一起定。只退一段的，字跟着没了，顶掉的原文却没有回来。
    let moved = written.values().filter_map(|one| Some((one.from, one.to?)));
    let moved: Pairs = moved.filter(|(from, to)| from != to).collect();
    let reverse = |words: &Rewordings| {
        let mut kept = before.clone();
        words.apply(&mut kept)?;
        let pairs = [&seams, &between, &moved];
        let sides = [&restored, &Shape::new(&kept)?, &present];
        let reversed = reversed(sides, pairs, &pasted)?;
        Ok::<_, ServiceError>((kept, reversed))
    };
    let (mut kept, (mut then, mut conflicts)) = reverse(&later.words)?;
    // 这一段返回以后还是现在这样，或者正是恢复以前那样。
    let same = |one: &[Paragraph], id| {
        let [one, then] = [one, &then].map(|side| side.iter().find(|one| one.id == id));
        one.is_some() && one == then
    };
    let back = |id| same(&kept, id) && !same(&now, id);
    let left = later.words.leave(|id| same(&now, id), back);
    if !left.is_empty() {
        (kept, (then, conflicts)) = reverse(&later.words)?;
    }
    let mut conflicts: Vec<_> = conflicts
        .into_iter()
        .map(|paragraph| ReturnConflict::Text { paragraph })
        .collect();

    // 改上去的字现在在的那一段，返回以后里头少了的：跟着那一段退掉了，或者回到了恢复以前的那一处。
    let after = Shape::new(&then)?;
    let gone = written.iter().filter_map(|(mark, one)| {
        let to = one.to?;
        let count = |side: &Shape<'_>| side.text(to).matches(&one.words).count();
        (count(&after) < count(&present)).then_some(*mark)
    });
    let gone: HashSet<MarkId> = gone.collect();
    let fewer = |mark: &MarkId| {
        let words = &written[mark].words;
        let count = |side: &Shape<'_>| -> usize {
            let all = side.all.iter();
            all.map(|one| one.text.matches(words).count()).sum()
        };
        count(&after) < count(&present)
    };
    let places = settling::places(connection, manuscript, &now, &then)?;
    let mut found = marked;
    found.retain(|(mark, paragraph, _)| {
        touched.contains_key(mark) || gone.contains(mark) || places.near(*paragraph)
    });
    // 恢复以前的样子，在哪几段里可以原样放回去。
    let old: HashMap<ParagraphId, &str> =
        kept.iter().map(|one| (one.id, one.text.as_str())).collect();
    let whole_again: HashSet<ParagraphId> = then
        .iter()
        .filter(|one| old.get(&one.id) == Some(&one.text.as_str()))
        .map(|one| one.id)
        .collect();
    let spots = later.words.places();
    let mut settling = Settling::returning(&places);
    let mut marks = Vec::new();
    for (mark, paragraph, look) in found {
        let before = touched.remove(&mark);
        let again = later.marks.contains(&mark) || left.contains_key(&mark);
        let spot = spots.get(&mark).copied();
        let reworded = spot.filter(|spot| whole_again.contains(&spot.paragraph));
        // 写进稿件的字是恢复以后才有的。恢复以前就写着同样几个的，没有再改判就照那时的，那时稿面上没有也一样。
        let came = before.as_ref().is_some_and(|(before, _)| {
            let before = Look(before);
            !before.wrote() || before.words() != Look(&look).words()
        });
        let settled = match (before, reworded) {
            (Some((before, after)), _) if !again || later.only_said.contains(&mark) => {
                let back = Back {
                    places: &places,
                    words: &later.words,
                    whole_again: &whole_again,
                };
                let then = back.put(&look, &before, &after)?;
                (then != look).then_some((then, Effect::Back))
            }
            // 后来定的字和标记都在留着的那一段里，不用动。
            (Some(_), Some(_)) if left.get(&mark) == Some(&paragraph) => None,
            // 字照后来的处置换过了：接受着的，字已经是改后的，只跟着走；别的指着那几个字。
            (Some(_), Some(_)) if Look(&look).wrote() || left.contains_key(&mark) => {
                settling.settle(&look, |_| Ok(Vec::new()))?
            }
            (Some((_, after)), Some(spot)) if look["quote"] == after["quote"] => {
                let mut then = look.clone();
                settling::put(&mut then, spot, Look(&look).quote());
                (then != look).then_some((then, Effect::Moved))
            }
            // 恢复没有动过它，或者以后来的处置为准：只对着新的稿面过一遍。恢复以前就定下的处置，
            // 说的就是恢复以前的稿面，回去以后不用再判。
            _ => settling.settle(&look, |look| {
                let decided = match Look(look).text("state") {
                    None | Some("open") => Vec::new(),
                    Some(state) => settling::decided(connection, mark, state, done.when())?,
                };
                let since = decided.first().is_some_and(|last| last.when == When::After);
                // 恢复以前也写着这几个字的，可能是回到了那时的那一处，全书少了才算。
                let gone = gone.contains(&mark) && (came || fewer(&mark));
                Ok(match Look(look).words() {
                    _ if !since && !(came && gone) => Vec::new(),
                    // 早先的程序接受的，没有记着是哪几个字。
                    None => decided,
                    Some(words) => vec![Decided {
                        applied: Some(words),
                        when: When::After,
                        gone,
                    }],
                })
            })?,
        };
        // 后来接受的，改上去的字跟着那一段退掉了，就不能还说它接受着，也就没有以谁为准的事；
        // 那一段的字在上面已经说过了。
        let reopened = settled
            .as_ref()
            .is_some_and(|(then, _)| then["state"] != look["state"]);
        if again && !reopened {
            conflicts.push(ReturnConflict::Decision { mark });
        }
        if let Some((then, effect)) = settled {
            marks.push(Settled {
                mark,
                paragraph,
                now: look,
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
    places: &'a Places<'a>,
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
        // 稿面回到恢复以前，写进稿件的字也是那时的，不管来源里别的变没变。早先的程序接受的没有记着，看现在的。
        let wrote = Look(before).wrote();
        let words = Look(before).words();
        let words = words.or_else(|| Look(now).words().filter(|_| wrote));
        settling::say(&mut then, words.as_deref());
        // 批注转成了建议的，字在稿面上就是接受着的，字跟着退掉了的不是。
        if Look(now).text("replacement").is_some() {
            if words.is_some() {
                then["state"] = "accepted".into();
            } else if Look(now).wrote() && !wrote {
                then["state"] = match before["state"].as_str() {
                    Some("accepted") => "open".into(),
                    _ => before["state"].clone(),
                };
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
        kept: keep_before(write, asked.manuscript, &plan.now)?,
        returns: Some(done.id),
    };
    plan.carry_out(write, asked.manuscript, what)
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[
    DONE,
    SEAMS_SINCE,
    WHOLE_OF,
    RETYPED_SINCE,
    MARKS_OF,
    DECIDED_SINCE,
];
