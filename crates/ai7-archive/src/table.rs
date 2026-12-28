//! 人物表：现稿各章条目里的人，照记过的归并决定重算。事实不动。
//!
//! 决定记的是档案里的人号。重读以后号换了、两台电脑各给了一个号的，照称呼和身份认回来；认不回来的
//! （章删了、章里同名的两个分不清）留作一个不露面的记录，带着原来的称呼参加归并：
//!
//! - 编辑和模型说过的话照样算：“不是”挡着，“同一人”连着；章还在的，“不是”也落到这一章同名的新号上。
//!   身份和同一场里出现过的人跟着它走，同名的新来者不会悄悄合回去。
//! - 程序自己的账只替它凭的那一个全名连着：没人说过“同一人”的，按全名拆成几个记录，互不相连。
//!
//! 删章以后号给新章接着用、后来又撤销删章的，同一个号在几章里：当同一个人，决定作用到每一处。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai7_protocol::{
    error::ServiceError,
    ids::{ChapterId, ParagraphId},
    work::archive::{DecidedBy as SaidBy, Verdict as Said},
};
use ai7_store::{queue::Write, unreadable};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::{
    Candidate, Chapter, DecidedBy, Fact, Held, Hints, Mention, MentionKey, MergeDecision, Place,
    Reading, Resolution, Verdict, aliases,
    book::{EntryKind, Linked, NewLink, Row, current_entries, decide, either_way, rows, words},
    merge::{SAME_NAME, name_of, resolve_reopening},
    names::{NameKind, classify_all, normal_name},
    people::Who,
};

/// 不露面的记录从这里起编号，撞不上章里的号。
const UNSEEN: u32 = 1_000_000;

/// 一章里的一个人。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Record {
    /// 档案里的人号。
    pub id: String,
    pub chapter: ChapterId,
    pub names: Vec<String>,
    pub facts: Vec<Fact>,
}

/// 归并出来的一个人。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TablePerson {
    /// 标准名。
    pub name: String,
    pub names: BTreeSet<String>,
    /// 各章的记录，按现稿先后。
    pub records: Vec<Record>,
}

/// 身份揭示：`first`、`second` 是 [`Table::people`] 里的序号。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Revealed {
    pub first: usize,
    pub second: usize,
    pub from: Place,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Table {
    pub people: Vec<TablePerson>,
    /// 没合、要人或模型看的。数字是 `people` 里的序号。
    pub candidates: Vec<Candidate>,
    pub revealed: Vec<Revealed>,
}

struct Computed {
    table: Table,
    /// 程序这次新认定、还没记账的，两个人号。
    fresh: Vec<(String, String, String)>,
}

/// 现稿的人物表。`standard` 是术语和专名规则指定的标准名。
pub fn table(
    connection: &Connection,
    _reading: &Reading,
    book: &[Chapter],
    standard: &[String],
) -> Result<Held<Table>, ServiceError> {
    Ok(Held::new(compute(connection, book, standard)?.table))
}

/// 把程序自己认定的同名合并记下账，交出记了几条。撤一处时只拆那一处，靠的是这本账。
pub fn settle(write: &Write<'_>, now: i64, book: &[Chapter]) -> Result<usize, ServiceError> {
    let fresh = compute(write, book, &[])?.fresh;
    for (first, second, basis) in &fresh {
        let link = NewLink {
            first: first.clone(),
            second: second.clone(),
            verdict: Said::Same,
            by: SaidBy::Program,
            basis: basis.clone(),
            revealed: None,
            evidence: Vec::new(),
        };
        decide(write, now, &link)?;
    }
    Ok(fresh.len())
}

fn compute(
    connection: &Connection,
    book: &[Chapter],
    standard: &[String],
) -> Result<Computed, ServiceError> {
    let live: Vec<ChapterId> = book.iter().map(|one| one.id).collect();
    let order: HashMap<_, _> = live.iter().copied().zip(0..).collect();
    let (mut entries, deleted): (Vec<_>, Vec<_>) = current_entries(connection, EntryKind::Chapter)?
        .into_iter()
        .partition(|e| e.chapter.is_some_and(|id| order.contains_key(&id)));
    entries.sort_by_key(|entry| entry.chapter.map(|id| order[&id]));

    let mut mentions = Vec::new();
    let mut facts = Vec::new();
    let mut ids: BTreeMap<MentionKey, String> = BTreeMap::new();
    // 一个号在现稿里的各处。撤销删章、合并另一台以后，同一个号可以同时在几章里。
    let mut keys: HashMap<String, Vec<MentionKey>> = HashMap::new();
    // 各章现有的记录，认人用。
    let mut present: HashMap<ChapterId, (Vec<MentionKey>, Vec<Who>)> = HashMap::new();
    let mut together = Vec::new();
    for entry in &entries {
        let Some(chapter) = entry.chapter else {
            continue;
        };
        let held = present.entry(chapter).or_default();
        for person in &entry.people {
            let key = MentionKey {
                chapter,
                number: person.number,
            };
            mentions.push(Mention {
                key,
                names: person.names.clone(),
            });
            ids.insert(key, person.person.clone());
            keys.entry(person.person.clone()).or_default().push(key);
            let said = entry.facts.iter().map(|one| &one.1);
            let said = said.filter(|fact| fact.mention == key);
            held.0.push(key);
            held.1.push(Who::new(&person.names, said));
        }
        Who::crowd(&mut held.1);
        let said = entry.facts.iter().filter(|one| one.0.is_some());
        facts.extend(said.map(|one| one.1.clone()));
        let scenes = entry.events.iter().filter(|one| one.1.who.len() > 1);
        together.extend(scenes.map(|one| one.1.who.clone()));
    }

    let paragraphs: HashMap<ParagraphId, (ChapterId, &str)> = book
        .iter()
        .flat_map(|chapter| {
            chapter
                .paragraphs
                .iter()
                .map(move |p| (p.id, (chapter.id, p.text)))
        })
        .collect();
    let text = |id: &ParagraphId| paragraphs.get(id).map(|p| p.1);
    let mut decided = rows(connection)?;
    decided.retain(|row| row.by != SaidBy::Editor || row.verdict != Said::Unsure);
    for at in decided.iter_mut().filter_map(|row| row.revealed.as_mut()) {
        if let Some(&(chapter, _)) = paragraphs.get(&at.paragraph) {
            at.chapter = chapter;
        }
    }

    // 决定里提到、现在各章没有的号。没撤的话和账要认回来：说过“不是”的挡着人，说过“同一人”的连着人；
    // 撤掉的程序合并也要认回来，撤掉它就是要分开。编辑和模型撤掉的话当没有过。
    let counts = |row: &&Row| !row.revoked || row.by == SaidBy::Program;
    let mut wanted = Vec::new();
    let mut seen = BTreeSet::new();
    for row in decided.iter().filter(counts) {
        for id in [&row.first, &row.second] {
            if !keys.contains_key(id) && seen.insert(id) {
                wanted.push(id);
            }
        }
    }
    // 另一台读同一章给出的新号，可能已经被重建的章沿用。沿旧章最后一条
    // 追到这个号，只认现稿实际沿用的号，不跨章凭称呼猜。
    let mut inherited = HashMap::new();
    for entry in deleted {
        let Some(chapter) = entry.chapter else {
            continue;
        };
        if !entry.people.iter().any(|p| keys.contains_key(&p.person)) {
            continue;
        }
        let mut people: Vec<_> = entry
            .people
            .iter()
            .map(|p| {
                Who::new(
                    &p.names,
                    entry
                        .facts
                        .iter()
                        .filter(|(id, _)| id.as_ref() == Some(&p.person))
                        .map(|(_, fact)| fact),
                )
            })
            .collect();
        Who::crowd(&mut people);
        inherited.insert(chapter, (entry.people, people));
    }
    let mut ghosts = Vec::new();
    for id in wanted {
        let Some(ghost) = last_seen(connection, id)? else {
            continue;
        };
        let found = present
            .get(&ghost.chapter)
            .and_then(|(at, others)| Some(at[ghost.who.best(others, true)?]))
            .or_else(|| {
                let (records, others) = inherited.get(&ghost.chapter)?;
                let record = &records[ghost.who.best(others, true)?];
                keys.get(&record.person)?.first().copied()
            });
        ghosts.push((id, ghost, found));
    }
    // 现在算数的话。依据过时的“同一人”当没有；过时的身份揭示照旧把两个人分着。
    let said = words(
        decided
            .iter()
            .filter(|row| !(row.verdict == Said::Same && row.outdated(text))),
    );
    let same = Linked::new(&said);
    // 看得出是两个人的两个号：说过不是同一个；没人把它们说成一个人的，撤过程序的合并，或同一条里出现过。
    let apart = |one: &str, other: &str| -> Result<bool, ServiceError> {
        let pair = either_way(one, other);
        Ok(match said.get(&pair) {
            Some(Said::Different | Said::SameFrom) => true,
            _ if same.holds(one, other) => false,
            _ => {
                let undone = decided.iter().any(|row| {
                    row.by == SaidBy::Program
                        && row.revoked
                        && either_way(&row.first, &row.second) == pair
                });
                undone || met(connection, one, other)?
            }
        })
    };
    // 认到同一处的几个旧号，和那里现在的号、彼此之间有看得出是两个人的，都不认。
    let mut refused = BTreeSet::new();
    for (number, (id, _, found)) in ghosts.iter().enumerate() {
        let Some(found) = found else {
            continue;
        };
        if apart(id, &ids[found])? {
            refused.insert(number);
        }
        for (other, (second, _, there)) in ghosts.iter().enumerate().skip(number + 1) {
            if *there == Some(*found) && apart(id, second)? {
                refused.extend([number, other]);
            }
        }
    }
    let mut unseen = Vec::new();
    let mut unseen_facts = Vec::new();
    // 按全名拆开的号：每个记录凭哪个名字。
    let mut split: HashMap<&str, Vec<(String, MentionKey)>> = HashMap::new();
    // 认不回来、那一章还在的号：这一章里可能就是它的新记录。
    let mut shadows: HashMap<&str, Vec<MentionKey>> = HashMap::new();
    let mut scenes = Vec::new();
    for (number, (id, ghost, found)) in ghosts.into_iter().enumerate() {
        scenes.push((id, ghost.scene));
        if let Some(found) = found.filter(|_| !refused.contains(&number)) {
            keys.insert(id.clone(), vec![found]);
            continue;
        }
        let about = || {
            decided
                .iter()
                .filter(|row| row.first == *id || row.second == *id)
        };
        let heard = about().any(|row| !row.revoked && row.by != SaidBy::Program);
        let whole = said.iter().any(|(pair, &verdict)| {
            verdict == Said::Same && (pair.0 == id.as_str() || pair.1 == id.as_str())
        });
        let kinds = classify_all(ghost.names.iter().map(String::as_str));
        let mut full: BTreeSet<&str> = kinds
            .iter()
            .filter(|one| matches!(one.1, NameKind::Full { sure: true, .. }))
            .map(|one| *one.0)
            .collect();
        full.extend(
            about()
                .filter(|row| row.by == SaidBy::Program)
                .filter_map(|row| row.basis.strip_prefix(SAME_NAME))
                .filter(|name| ghost.names.iter().any(|one| one == name)),
        );
        let parts: Vec<Vec<String>> = match !whole && full.len() > 1 {
            true => full.iter().map(|&name| vec![name.to_owned()]).collect(),
            false => vec![ghost.names.clone()],
        };
        let mut made = Vec::new();
        for names in parts {
            let key = MentionKey {
                chapter: ghost.chapter,
                number: UNSEEN + unseen.len() as u32,
            };
            made.push((names[0].clone(), key));
            unseen.push(Mention { key, names });
            // 身份跟着记录走：原来因身份分开的同名人，记录不露面了也还分开。只因程序的账留下的不带：
            // 书里已经没有的话不能再把现在的人分开。
            if heard {
                unseen_facts.extend(ghost.facts.iter().cloned().map(|mut fact| {
                    fact.mention = key;
                    fact
                }));
            }
        }
        keys.insert(id.clone(), made.iter().map(|one| one.1).collect());
        if made.len() > 1 {
            split.insert(id, made);
        }
        let called: BTreeSet<String> = ghost.names.iter().map(|one| normal_name(one)).collect();
        for mention in &mentions {
            let near = mention.key.chapter == ghost.chapter
                && mention
                    .names
                    .iter()
                    .any(|one| called.contains(&normal_name(one)));
            // 和它同一条里出现过的是另一个人。
            if near && ids[&mention.key] != *id && !met(connection, id, &ids[&mention.key])? {
                shadows.entry(id).or_default().push(mention.key);
            }
        }
    }
    // 同一场里出现过的，不露面了也还是两个人。
    for (id, scene) in scenes {
        for other in scene {
            let (Some(mine), Some(theirs)) = (keys.get(id), keys.get(&other)) else {
                continue;
            };
            for &a in mine {
                for &b in theirs {
                    if a != b && a.number.max(b.number) >= UNSEEN {
                        together.push(vec![a, b]);
                    }
                }
            }
        }
    }

    // 同一个号就是同一个人。
    let mut decisions: Vec<MergeDecision> = ids
        .iter()
        .filter(|&(&key, id)| keys[id][0] != key)
        .map(|(&key, id)| MergeDecision {
            id: 0,
            first: keys[id][0],
            second: key,
            verdict: Verdict::Same,
            by: DecidedBy::Editor,
            basis: String::new(),
            revoked: false,
        })
        .collect();
    // 依据过时、要重问的几对。后来对同一对又说过话的，问过了。
    let mut reopened = Vec::new();
    for (number, row) in decided.iter().enumerate() {
        let outdated = row.outdated(text);
        // 过时的“同一人”当没有；过时的身份揭示当拿不准，不许凭同名悄悄合回去。
        let verdict = match (row.verdict, &row.revealed) {
            _ if outdated => Verdict::Unsure,
            (Said::Same, _) => Verdict::Same,
            (Said::Different, _) => Verdict::Different,
            (Said::SameFrom, Some(at)) => Verdict::SameFrom {
                chapter: at.chapter,
                paragraph: at.paragraph,
            },
            _ => Verdict::Unsure,
        };
        let by = match row.by {
            SaidBy::Program => DecidedBy::Program,
            SaidBy::Model => DecidedBy::Model,
            SaidBy::Editor => DecidedBy::Editor,
        };
        let (Some(first), Some(second)) = (keys.get(&row.first), keys.get(&row.second)) else {
            continue;
        };
        let answered = || {
            decided[number + 1..].iter().any(|later| {
                !later.revoked
                    && later.by != SaidBy::Program
                    && !later.outdated(text)
                    && either_way(&later.first, &later.second)
                        == either_way(&row.first, &row.second)
            })
        };
        if outdated && !row.revoked && !answered() {
            reopened.push((first[0], second[0]));
        }
        if outdated && row.verdict == Said::Same {
            continue;
        }
        let decision = |first, second, verdict| MergeDecision {
            id: row.seq,
            first,
            second,
            verdict,
            by,
            basis: row.basis.clone(),
            revoked: row.revoked,
        };
        // 一个号在几章里的，决定作用到每一处；拆开了的号，程序的账只连它凭的那个名字。
        let side = |id: &str, every: &Vec<MentionKey>| match split.get(id) {
            Some(parts) if row.by == SaidBy::Program && !row.revoked => {
                let name = row.basis.strip_prefix(SAME_NAME);
                let found = parts.iter().filter(|one| Some(&*one.0) == name);
                found.map(|one| one.1).collect()
            }
            _ => every.clone(),
        };
        let seconds = side(&row.second, second);
        for a in side(&row.first, first) {
            for &b in &seconds {
                if a != b {
                    decisions.push(decision(a, b, verdict));
                }
            }
        }
        // “不是”落到认不回来的号在本章的同名新记录上。
        let no = match row.by {
            SaidBy::Program => row.revoked,
            _ => matches!(row.verdict, Said::Different | Said::SameFrom),
        };
        let near = |id: &String| shadows.get(id.as_str()).map_or(&[][..], Vec::as_slice);
        let (mine, theirs) = (near(&row.first), near(&row.second));
        if no && !(mine.is_empty() && theirs.is_empty()) {
            let verdict = match row.by {
                SaidBy::Program => verdict,
                _ => Verdict::Different,
            };
            for &a in first.iter().chain(mine) {
                for &b in second.iter().chain(theirs) {
                    if a != b && (mine.contains(&a) || theirs.contains(&b)) {
                        decisions.push(decision(a, b, verdict));
                    }
                }
            }
        }
    }

    let used: Vec<&str> = mentions
        .iter()
        .flat_map(|one| &one.names)
        .map(String::as_str)
        .collect();
    let texts = book.iter().flat_map(|one| &one.paragraphs);
    let hints = Hints {
        standard: standard.to_vec(),
        aliases: aliases(texts.map(|one| one.text), &used),
    };
    let by_key: HashMap<MentionKey, Mention> =
        mentions.iter().map(|one| (one.key, one.clone())).collect();
    mentions.extend(unseen);
    let mut all = facts.clone();
    all.extend(unseen_facts);
    let found = resolve_reopening(&mentions, &all, &together, &decisions, &hints, &reopened);

    let mut recorded = BTreeSet::new();
    let fresh = found
        .decisions
        .iter()
        .filter_map(|one| {
            let first = ids.get(&one.first)?;
            let second = ids.get(&one.second)?;
            // 两头同一个号的本来就是一个人，不记账。
            let new = first != second && recorded.insert((first.min(second), first.max(second)));
            new.then(|| (first.clone(), second.clone(), one.basis.clone()))
        })
        .collect();
    let (mut table, place) = shown_table(&found, &facts, &by_key, &ids, &hints);
    table.revealed = revealed(&place, &decided, &keys, text);
    Ok(Computed { table, fresh })
}

/// 身份揭示只照最后算数的话列：编辑对这两个人有说法的听编辑最后一句，没有的听模型最后一句还作数的。
/// 说破处改了、删了的不列。
fn revealed<'t>(
    place: &HashMap<MentionKey, usize>,
    decided: &[Row],
    keys: &HashMap<String, Vec<MentionKey>>,
    text: impl Fn(&ParagraphId) -> Option<&'t str> + Copy,
) -> Vec<Revealed> {
    // 不露面的记录归在它所在的那个人身上：记揭示的那一章删了，人还在，揭示就还在。
    let of = |id: &str| {
        let mut held = keys.get(id)?.iter();
        held.find_map(|key| place.get(key).copied())
    };
    let mut said: BTreeMap<(usize, usize), &Row> = BTreeMap::new();
    for row in decided {
        if row.revoked || row.by == SaidBy::Program || row.outdated(text) {
            continue;
        }
        let (Some(first), Some(second)) = (of(&row.first), of(&row.second)) else {
            continue;
        };
        if first != second {
            let held = said
                .entry((first.min(second), first.max(second)))
                .or_insert(row);
            if held.by != SaidBy::Editor || row.by == SaidBy::Editor {
                *held = row;
            }
        }
    }
    said.into_iter()
        .filter(|(_, row)| !row.unrevealed(text))
        .filter_map(|((first, second), row)| {
            Some(Revealed {
                first,
                second,
                from: row.revealed.clone()?,
            })
        })
        .collect()
}

/// 拿掉不露面的记录，换回人号。另外交出每个记录（连同不露面的）归在表里第几个人。
fn shown_table(
    found: &Resolution,
    facts: &[Fact],
    mentions: &HashMap<MentionKey, Mention>,
    ids: &BTreeMap<MentionKey, String>,
    hints: &Hints,
) -> (Table, HashMap<MentionKey, usize>) {
    let mut people = Vec::new();
    // 归并结果里的序号换成表里的序号。
    let mut place = HashMap::new();
    let mut homes = HashMap::new();
    for (at, person) in found.people.iter().enumerate() {
        let members: Vec<&Mention> = person
            .mentions
            .iter()
            .filter_map(|key| mentions.get(key))
            .collect();
        if members.is_empty() {
            continue;
        }
        place.insert(at, people.len());
        homes.extend(person.mentions.iter().map(|&key| (key, people.len())));
        let records = members
            .iter()
            .map(|one| Record {
                id: ids[&one.key].clone(),
                chapter: one.key.chapter,
                names: one.names.clone(),
                facts: facts
                    .iter()
                    .filter(|fact| fact.mention == one.key)
                    .cloned()
                    .collect(),
            })
            .collect();
        people.push(TablePerson {
            name: name_of(&members, hints),
            names: members.iter().flat_map(|one| one.names.clone()).collect(),
            records,
        });
    }
    let pair = |one: usize, other: usize| Some((*place.get(&one)?, *place.get(&other)?));
    let candidates = found
        .candidates
        .iter()
        .filter_map(|one| {
            let group: Vec<usize> = one
                .people
                .iter()
                .filter_map(|at| place.get(at).copied())
                .collect();
            (group.len() > 1).then(|| Candidate {
                people: group,
                links: one
                    .links
                    .iter()
                    .filter_map(|link| {
                        let (first, second) = pair(link.first, link.second)?;
                        Some(crate::Link {
                            first,
                            second,
                            why: link.why,
                        })
                    })
                    .collect(),
                ruled_out: one
                    .ruled_out
                    .iter()
                    .filter_map(|&(one, other)| pair(one, other))
                    .collect(),
            })
        })
        .collect();
    let table = Table {
        people,
        candidates,
        revealed: Vec::new(),
    };
    (table, homes)
}

/// 现在各章没有的一个号，最后一次出现时的样子。
struct Ghost {
    chapter: ChapterId,
    names: Vec<String>,
    facts: Vec<Fact>,
    who: Who,
    /// 在那一条里和它同一场出现过的号。
    scene: Vec<String>,
}

fn last_seen(connection: &Connection, person: &str) -> Result<Option<Ghost>, ServiceError> {
    let found: Option<(String, String)> = connection
        .query_row(
            "SELECT e.id, e.chapter FROM archive_people p
             JOIN archive_entries e ON e.id = p.entry
             WHERE p.person = ?1 ORDER BY e.at DESC, e.seq DESC LIMIT 1",
            [person],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(unreadable)?;
    let Some((entry, chapter)) = found else {
        return Ok(None);
    };
    let chapter: ChapterId = ai7_store::parse(&chapter)?;
    let mut statement = connection
        .prepare_cached("SELECT person, names FROM archive_people WHERE entry = ?1")
        .map_err(unreadable)?;
    let everyone = statement
        .query_map([&entry], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(unreadable)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(unreadable)?;
    let mut said = connection
        .prepare_cached(
            "SELECT attribute, value, normalized FROM facts
             WHERE entry = ?1 AND person = ?2 AND layer = 'narration'",
        )
        .map_err(unreadable)?;
    let said = said
        .query_map(params![entry, person], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(unreadable)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(unreadable)?;
    let facts: Vec<Fact> = said
        .into_iter()
        .map(|(attribute, value, normalized)| Fact {
            mention: MentionKey { chapter, number: 0 },
            subject: String::new(),
            attribute: crate::book::attribute_of(&attribute),
            value,
            normalized,
            time: crate::BookTime::default(),
            said_by: None,
            layer: crate::Layer::Narration,
            age_basis: crate::AgeBasis::Unknown,
            at: None,
        })
        .collect();
    // 同一条里别人的称呼也要看：撞名的才拿身份来分。
    let mut mine = None;
    let mut all = Vec::new();
    for (at, (id, names)) in everyone.into_iter().enumerate() {
        let names: Vec<String> = serde_json::from_str(&names).unwrap_or_default();
        if id == person {
            all.push(Who::new(&names, facts.iter()));
            mine = Some((at, names));
        } else {
            all.push(Who::new(&names, std::iter::empty()));
        }
    }
    let Some((at, names)) = mine else {
        return Ok(None);
    };
    Who::crowd(&mut all);
    let mut events = connection
        .prepare_cached("SELECT who FROM events WHERE entry = ?1")
        .map_err(unreadable)?;
    let events = events
        .query_map([&entry], |row| row.get::<_, String>(0))
        .map_err(unreadable)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(unreadable)?;
    let mut scene = BTreeSet::new();
    for who in events {
        let who: Vec<String> = serde_json::from_str(&who).unwrap_or_default();
        if who.iter().any(|one| one == person) {
            scene.extend(who.into_iter().filter(|one| one != person));
        }
    }
    Ok(Some(Ghost {
        scene: scene.into_iter().collect(),
        chapter,
        names,
        who: all.swap_remove(at),
        facts,
    }))
}

/// 两个号在同一条里出现过。
fn met(connection: &Connection, one: &str, other: &str) -> Result<bool, ServiceError> {
    connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM archive_people a JOIN archive_people b USING (entry)
             WHERE a.person = ?1 AND b.person = ?2)",
            params![one, other],
            |row| row.get(0),
        )
        .map_err(unreadable)
}
