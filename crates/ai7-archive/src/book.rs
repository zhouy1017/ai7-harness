//! 档案存进书库、读出来。表见 `0026_archive.sql`。
//!
//! 条目、归并决定只追加。用哪一条看 `at` 最晚的，同一刻看 `seq`；写的时候 `at` 不比已有的小。
//! 章删了不删行：读的时候按现稿的章清单看，不在清单里的章当作没有条目。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{ChapterId, ParagraphId, TaskId},
    work::{
        archive::{DecidedBy as SaidBy, Verdict as Said},
        inputs::{Input, ResultRef, Seen, Weight},
        keys::Digest,
    },
};
use ai7_runtime::gate::text_digest;
use ai7_store::{not_written, parse, queue::Write, unreadable};
use ai7_text::fingerprint;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use crate::{
    Attribute, BookTime, Event, Fact, Held, Layer, MentionKey, Place, Reading, Reveal, Thread,
    people::{Who, pair_up},
};

/// 条目的四种。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    /// 章条目。
    Chapter,
    /// 评估笔记。
    Notes,
    /// 全书层。
    Book,
    /// 全书的判断。
    Judgment,
}

impl EntryKind {
    fn name(self) -> &'static str {
        match self {
            Self::Chapter => "chapter",
            Self::Notes => "notes",
            Self::Book => "book",
            Self::Judgment => "judgment",
        }
    }

    /// 对着一章的。
    fn per_chapter(self) -> bool {
        matches!(self, Self::Chapter | Self::Notes)
    }
}

/// 这一章里提到的一个人。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewPerson {
    /// 这一章里的号，事实和事件用它指人。
    pub number: u32,
    pub names: Vec<String>,
}

/// 要写进去的一条。
#[derive(Debug, Clone, PartialEq)]
pub struct NewEntry {
    pub kind: EntryKind,
    pub chapter: Option<ChapterId>,
    /// 这次更新和上次整章读过，各依据哪个稿件版本。
    pub version: String,
    pub read_version: String,
    pub model: String,
    pub skills: Vec<String>,
    pub task: TaskId,
    /// 章节概要、口语豁免、笔记这些；下面几样不重复写进来。
    pub body: Value,
    pub people: Vec<NewPerson>,
    /// 说的是人的，`mention.number` 是 `people` 里的号；`mention.chapter` 不看。
    pub facts: Vec<Fact>,
    pub events: Vec<Event>,
    pub threads: Vec<Thread>,
    pub reveals: Vec<Reveal>,
    /// 读过什么。
    pub inputs: Vec<Input>,
}

/// 写成了。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Saved {
    pub id: String,
    /// 结构化的部分和上一条不一样。一样的不再往下传。
    pub changed: bool,
    /// `NewPerson::number` 到档案里的人号。
    pub people: BTreeMap<u32, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredPerson {
    pub number: u32,
    pub person: String,
    pub names: Vec<String>,
}

/// 读出来的一条。
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub id: String,
    pub kind: EntryKind,
    pub chapter: Option<ChapterId>,
    pub version: String,
    pub read_version: String,
    pub model: String,
    pub format: u32,
    pub body: Value,
    pub people: Vec<StoredPerson>,
    /// 事实和它说的人号（说的不是人的没有）。
    pub facts: Vec<(Option<String>, Fact)>,
    pub events: Vec<(Vec<String>, Event)>,
    pub threads: Vec<Thread>,
    pub reveals: Vec<Reveal>,
}

/// 给的东西对不上，什么也没有写。
fn invalid() -> ServiceError {
    ErrorKind::StorageFailed(StorageFailed::NothingWritten).into()
}

/// 固定取值在库里的写法。
pub(crate) fn written(one: &impl Serialize) -> String {
    let value = serde_json::to_value(one).expect("固定取值都写得成 JSON");
    value.as_str().unwrap_or_default().to_owned()
}

fn json(of: &impl Serialize) -> String {
    serde_json::to_string(of).expect("档案的内容都写得成 JSON")
}

fn read_json<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, ServiceError> {
    serde_json::from_str(text)
        .map_err(|_| ErrorKind::StorageFailed(StorageFailed::Unreadable).into())
}

fn new_id(connection: &Connection) -> Result<String, ServiceError> {
    connection
        .query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))
        .map_err(not_written)
}

/// 协议里的地点、事实和这里算账用的一项对一项，靠同样的字段名换。
fn layer_name(layer: Layer) -> &'static str {
    match layer {
        Layer::Narration => "narration",
        Layer::Dialogue => "dialogue",
        Layer::Memory => "memory",
        Layer::Dream => "dream",
        Layer::Unknown => "unknown",
    }
}

fn attribute_name(attribute: Attribute) -> &'static str {
    match attribute {
        Attribute::Age => "age",
        Attribute::Birth => "birth",
        Attribute::Role => "role",
        Attribute::Kinship => "kinship",
        Attribute::Address => "address",
        Attribute::Whereabouts => "whereabouts",
        Attribute::Alive => "alive",
        Attribute::Health => "health",
        Attribute::Possession => "possession",
        Attribute::Appearance => "appearance",
        Attribute::Origin => "origin",
        Attribute::Knowledge => "knowledge",
        Attribute::Other => "other",
    }
}

fn layer_of(name: &str) -> Layer {
    [
        Layer::Narration,
        Layer::Dialogue,
        Layer::Memory,
        Layer::Dream,
    ]
    .into_iter()
    .find(|&one| layer_name(one) == name)
    .unwrap_or(Layer::Unknown)
}

pub(crate) fn attribute_of(name: &str) -> Attribute {
    [
        Attribute::Age,
        Attribute::Birth,
        Attribute::Role,
        Attribute::Kinship,
        Attribute::Address,
        Attribute::Whereabouts,
        Attribute::Alive,
        Attribute::Health,
        Attribute::Possession,
        Attribute::Appearance,
        Attribute::Origin,
        Attribute::Knowledge,
    ]
    .into_iter()
    .find(|&one| attribute_name(one) == name)
    .unwrap_or(Attribute::Other)
}

/// 写一条档案。`now` 是现在的时刻（Unix 秒），`live` 是现稿的章清单。
///
/// 章条目里的人沿用原来的号：和上一条里（以及删掉的章里）称呼对得上、只有一个对得上的那一个。
/// 说不清的给新号，编辑以前说过的话靠 [`table`] 认回来。
pub fn save(
    write: &Write<'_>,
    now: i64,
    live: &[ChapterId],
    entry: &NewEntry,
) -> Result<Saved, ServiceError> {
    let kind = entry.kind;
    if kind.per_chapter() != entry.chapter.is_some() {
        return Err(invalid());
    }
    let chapter = entry.chapter.map(|id| id.to_string());
    let latest: Option<(Vec<u8>, i64)> = write
        .query_row(
            "SELECT digest, at FROM archive_entries WHERE kind = ?1 AND chapter IS ?2
             ORDER BY at DESC, seq DESC LIMIT 1",
            params![kind.name(), chapter],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(unreadable)?;
    let at = latest.as_ref().map_or(now, |(_, at)| now.max(*at));
    let id = new_id(write)?;

    let people = match kind {
        EntryKind::Chapter => numbered(write, live, entry)?,
        _ => BTreeMap::new(),
    };
    let person = |key: &MentionKey| people.get(&key.number).cloned();

    let digest = digest_of(entry, &people);
    let changed = latest.is_none_or(|(old, _)| old != digest_bytes(digest));
    write
        .execute(
            "INSERT INTO archive_entries
                 (id, kind, chapter, version, read_version, model, skills, task, digest, at, body)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                id,
                kind.name(),
                chapter,
                entry.version,
                entry.read_version,
                entry.model,
                json(&entry.skills),
                entry.task.to_string(),
                digest_bytes(digest),
                at,
                json(&entry.body),
            ],
        )
        .map_err(not_written)?;
    for one in &entry.people {
        let Some(person) = people.get(&one.number) else {
            continue;
        };
        write
            .execute(
                "INSERT INTO archive_people (entry, number, person, names) VALUES (?1, ?2, ?3, ?4)",
                params![id, one.number, person, json(&one.names)],
            )
            .map_err(not_written)?;
    }
    for (number, fact) in (1..).zip(&entry.facts) {
        write
            .execute(
                "INSERT INTO facts (entry, number, person, subject, attribute, value, normalized,
                     time, time_from, time_to, said_by, layer, age_basis, place)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    id,
                    number,
                    person(&fact.mention),
                    fact.subject,
                    attribute_name(fact.attribute),
                    fact.value,
                    fact.normalized,
                    fact.time.text,
                    fact.time.from,
                    fact.time.to,
                    fact.said_by,
                    layer_name(fact.layer),
                    written(&fact.age_basis),
                    fact.at.as_ref().map(json),
                ],
            )
            .map_err(not_written)?;
    }
    for (number, event) in (1..).zip(&entry.events) {
        let who: Vec<String> = event.who.iter().filter_map(person).collect();
        write
            .execute(
                "INSERT INTO events
                     (entry, number, gist, who, setting, time, time_from, time_to, place)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    id,
                    number,
                    event.gist,
                    json(&who),
                    event.place,
                    event.time.text,
                    event.time.from,
                    event.time.to,
                    event.at.as_ref().map(json),
                ],
            )
            .map_err(not_written)?;
    }
    for (number, thread) in (1..).zip(&entry.threads) {
        write
            .execute(
                "INSERT INTO threads (entry, number, gist, opened, closed)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    id,
                    number,
                    thread.gist,
                    thread.opened.as_ref().map(json),
                    thread.closed.as_ref().map(json),
                ],
            )
            .map_err(not_written)?;
    }
    for (number, reveal) in (1..).zip(&entry.reveals) {
        write
            .execute(
                "INSERT INTO reveals (entry, number, secret, chapter, place)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    id,
                    number,
                    reveal.secret,
                    reveal.chapter.to_string(),
                    reveal.at.as_ref().map(json),
                ],
            )
            .map_err(not_written)?;
    }
    record_inputs(write, &id, &entry.inputs)?;
    Ok(Saved {
        id,
        changed,
        people,
    })
}

/// 结构化部分的摘要：人、事实、事件、线索、泄底。概要和措辞不算。别的几种条目全文都算。
fn digest_of(entry: &NewEntry, people: &BTreeMap<u32, String>) -> Digest {
    use crate::Structured;
    if entry.kind != EntryKind::Chapter {
        return text_digest(&json(&entry.body));
    }
    let person = |number: &u32| people.get(number);
    let mut parts: Vec<String> = Vec::new();
    for one in &entry.people {
        let names: BTreeSet<&String> = one.names.iter().collect();
        parts.push(json(&("person", person(&one.number), names)));
    }
    for fact in &entry.facts {
        parts.push(json(&(
            "fact",
            person(&fact.mention.number),
            fact.content(),
        )));
    }
    for event in &entry.events {
        let (_, place, time, paragraph) = event.content();
        let who: BTreeSet<_> = event.who.iter().map(|one| person(&one.number)).collect();
        parts.push(json(&("event", who, place, time, paragraph)));
    }
    parts.extend(
        entry
            .threads
            .iter()
            .map(|one| json(&("thread", one.content()))),
    );
    parts.extend(
        entry
            .reveals
            .iter()
            .map(|one| json(&("reveal", one.content()))),
    );
    parts.sort_unstable();
    text_digest(&json(&parts))
}

/// 给这一章里的人定号。
///
/// 先和本章上一条配对，配不上的再去删掉的章里找：删过一章以后，重读别的章不会两头打平、号号都换。删掉的
/// 章里几个号并列、编辑早说过是同一个人的，取最后出现的。
fn numbered(
    write: &Write<'_>,
    live: &[ChapterId],
    entry: &NewEntry,
) -> Result<BTreeMap<u32, String>, ServiceError> {
    let chapter = entry.chapter.ok_or_else(invalid)?;
    let current = current_entries(write, EntryKind::Chapter)?;
    let alive: BTreeSet<ChapterId> = live.iter().copied().collect();
    let known = |one: &Entry, person: &StoredPerson| {
        let facts = one.facts.iter();
        let facts = facts.filter(|(who, _)| who.as_deref() == Some(&*person.person));
        Who::new(&person.names, facts.map(|(_, fact)| fact))
    };
    let mut after: Vec<Who> = entry
        .people
        .iter()
        .map(|one| {
            let facts = entry.facts.iter();
            Who::new(
                &one.names,
                facts.filter(|fact| fact.mention.number == one.number),
            )
        })
        .collect();
    Who::crowd(&mut after);

    let mut ids: Vec<String> = Vec::new();
    let mut mine: Vec<Who> = Vec::new();
    let mut taken = BTreeSet::new();
    for one in &current {
        if one.chapter == Some(chapter) {
            for person in &one.people {
                ids.push(person.person.clone());
                mine.push(known(one, person));
            }
        } else if one.chapter.is_some_and(|at| alive.contains(&at)) {
            taken.extend(one.people.iter().map(|person| person.person.clone()));
        }
    }
    Who::crowd(&mut mine);
    let paired = pair_up(&mine, &after, true, |_, _| false);
    let mut found: Vec<Option<String>> = paired
        .into_iter()
        .map(|at| at.map(|at| ids[at].clone()))
        .collect();

    // 本章上一条里的号不管配没配上，都不再从删掉的章里认。
    taken.extend(ids);
    let mut ids = Vec::new();
    let mut gone = Vec::new();
    for one in &current {
        if one.chapter.is_some_and(|at| !alive.contains(&at)) {
            for person in &one.people {
                if taken.insert(person.person.clone()) {
                    ids.push(person.person.clone());
                    gone.push(known(one, person));
                }
            }
        }
    }
    let left: Vec<usize> = (0..after.len()).filter(|&at| found[at].is_none()).collect();
    let others: Vec<Who> = left.iter().map(|&at| after[at].clone()).collect();
    let mut seen = Vec::new();
    for (id, who) in ids.into_iter().zip(gone) {
        seen.push((last_read(write, &id)?, id, who));
    }
    seen.sort_by_key(|one| one.0);
    let (ids, gone): (Vec<String>, Vec<Who>) = seen.into_iter().map(|one| (one.1, one.2)).unzip();
    let decided = rows(write)?;
    let by_editor = decided.iter().filter(|row| row.by == SaidBy::Editor);
    let same = Linked::new(&words(by_editor));
    let paired = pair_up(&gone, &others, false, |a, b| same.holds(&ids[a], &ids[b]));
    for (&at, old) in left.iter().zip(paired) {
        found[at] = old.map(|old| ids[old].clone());
    }

    let mut people = BTreeMap::new();
    for (one, old) in entry.people.iter().zip(found) {
        let id = match old {
            Some(id) => id,
            None => new_id(write)?,
        };
        if people.insert(one.number, id).is_some() {
            return Err(invalid());
        }
    }
    Ok(people)
}

/// 一个号最后一次出现在哪一条：时刻和先后。
fn last_read(connection: &Connection, person: &str) -> Result<(i64, i64), ServiceError> {
    connection
        .query_row(
            "SELECT e.at, e.seq FROM archive_people p JOIN archive_entries e ON e.id = p.entry
             WHERE p.person = ?1 ORDER BY e.at DESC, e.seq DESC LIMIT 1",
            [person],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(unreadable)
}

/// 每一种、每一章现在用的那一条。
pub(crate) fn current_entries(
    connection: &Connection,
    kind: EntryKind,
) -> Result<Vec<Entry>, ServiceError> {
    let mut statement = connection
        .prepare(
            "SELECT id, chapter, version, read_version, model, format, body
             FROM archive_entries WHERE kind = ?1 ORDER BY at, seq",
        )
        .map_err(unreadable)?;
    let rows = statement
        .query_map([kind.name()], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, u32>(5)?,
                row.get::<_, String>(6)?,
            ))
        })
        .map_err(unreadable)?;
    // 后写的盖掉先写的。
    let mut latest = BTreeMap::new();
    for row in rows {
        let row = row.map_err(unreadable)?;
        latest.insert(row.1.clone(), row);
    }
    latest
        .into_values()
        .map(
            |(id, chapter, version, read_version, model, format, body)| {
                let chapter = chapter.as_deref().map(parse::<ChapterId>).transpose()?;
                let mut entry = Entry {
                    people: people_of(connection, &id)?,
                    facts: facts_of(connection, &id, chapter)?,
                    events: events_of(connection, &id)?,
                    threads: threads_of(connection, &id)?,
                    reveals: reveals_of(connection, &id)?,
                    body: read_json(&body)?,
                    id,
                    kind,
                    chapter,
                    version,
                    read_version,
                    model,
                    format,
                };
                link_keys(&mut entry);
                Ok(entry)
            },
        )
        .collect()
}

/// 事实和事件里的人号换回这一章里的号。
fn link_keys(entry: &mut Entry) {
    let Some(chapter) = entry.chapter else { return };
    let numbers: HashMap<&str, u32> = entry
        .people
        .iter()
        .map(|one| (one.person.as_str(), one.number))
        .collect();
    for (person, fact) in &mut entry.facts {
        let number = person.as_deref().and_then(|id| numbers.get(id));
        fact.mention = MentionKey {
            chapter,
            number: number.copied().unwrap_or(0),
        };
    }
    for (who, event) in &mut entry.events {
        let found = who.iter().filter_map(|id| numbers.get(id.as_str()));
        event.who = found
            .map(|&number| MentionKey { chapter, number })
            .collect();
    }
}

fn people_of(connection: &Connection, entry: &str) -> Result<Vec<StoredPerson>, ServiceError> {
    let mut statement = connection
        .prepare(
            "SELECT number, person, names FROM archive_people WHERE entry = ?1 ORDER BY number",
        )
        .map_err(unreadable)?;
    let rows = statement
        .query_map([entry], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get::<_, String>(2)?))
        })
        .map_err(unreadable)?;
    rows.map(|row| {
        let (number, person, names) = row.map_err(unreadable)?;
        Ok(StoredPerson {
            number,
            person,
            names: read_json(&names)?,
        })
    })
    .collect()
}

fn facts_of(
    connection: &Connection,
    entry: &str,
    chapter: Option<ChapterId>,
) -> Result<Vec<(Option<String>, Fact)>, ServiceError> {
    let mut statement = connection
        .prepare(
            "SELECT person, subject, attribute, value, normalized, time, time_from, time_to,
                    said_by, layer, age_basis, place
             FROM facts WHERE entry = ?1 ORDER BY number",
        )
        .map_err(unreadable)?;
    let rows = statement
        .query_map([entry], |row| {
            let text = |at| row.get::<_, Option<String>>(at);
            Ok((
                text(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                text(4)?,
                BookTime {
                    text: text(5)?,
                    from: text(6)?,
                    to: text(7)?,
                },
                text(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, String>(10)?,
                text(11)?,
            ))
        })
        .map_err(unreadable)?;
    rows.map(|row| {
        let (person, subject, attribute, value, normalized, time, said_by, layer, basis, place) =
            row.map_err(unreadable)?;
        let age_basis = match basis.as_str() {
            "full" => crate::AgeBasis::Full,
            "nominal" => crate::AgeBasis::Nominal,
            _ => crate::AgeBasis::Unknown,
        };
        let fact = Fact {
            // 章号和章内号由 link_keys 补。
            mention: MentionKey {
                chapter: chapter.ok_or_else(invalid)?,
                number: 0,
            },
            subject,
            attribute: attribute_of(&attribute),
            value,
            normalized,
            time,
            said_by,
            layer: layer_of(&layer),
            age_basis,
            at: place.as_deref().map(read_json).transpose()?,
        };
        Ok((person, fact))
    })
    .collect()
}

fn events_of(
    connection: &Connection,
    entry: &str,
) -> Result<Vec<(Vec<String>, Event)>, ServiceError> {
    let mut statement = connection
        .prepare(
            "SELECT gist, who, setting, time, time_from, time_to, place
             FROM events WHERE entry = ?1 ORDER BY number",
        )
        .map_err(unreadable)?;
    let rows = statement
        .query_map([entry], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                BookTime {
                    text: row.get(3)?,
                    from: row.get(4)?,
                    to: row.get(5)?,
                },
                row.get::<_, Option<String>>(6)?,
            ))
        })
        .map_err(unreadable)?;
    rows.map(|row| {
        let (gist, who, setting, time, place) = row.map_err(unreadable)?;
        let event = Event {
            gist,
            who: Vec::new(),
            place: setting,
            time,
            at: place.as_deref().map(read_json).transpose()?,
        };
        Ok((read_json(&who)?, event))
    })
    .collect()
}

fn threads_of(connection: &Connection, entry: &str) -> Result<Vec<Thread>, ServiceError> {
    let mut statement = connection
        .prepare("SELECT gist, opened, closed FROM threads WHERE entry = ?1 ORDER BY number")
        .map_err(unreadable)?;
    let rows = statement
        .query_map([entry], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(unreadable)?;
    let place = |text: Option<String>| text.as_deref().map(read_json::<Place>).transpose();
    rows.map(|row| {
        let (gist, opened, closed) = row.map_err(unreadable)?;
        Ok(Thread {
            gist,
            opened: place(opened)?,
            closed: place(closed)?,
        })
    })
    .collect()
}

fn reveals_of(connection: &Connection, entry: &str) -> Result<Vec<Reveal>, ServiceError> {
    let mut statement = connection
        .prepare("SELECT secret, chapter, place FROM reveals WHERE entry = ?1 ORDER BY number")
        .map_err(unreadable)?;
    let rows = statement
        .query_map([entry], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(unreadable)?;
    rows.map(|row| {
        let (secret, chapter, place) = row.map_err(unreadable)?;
        Ok(Reveal {
            secret,
            chapter: parse(&chapter)?,
            at: place.as_deref().map(read_json).transpose()?,
        })
    })
    .collect()
}

/// 现稿各章现在用的条目，按现稿先后。删掉的章没有。
pub fn entries(
    connection: &Connection,
    _reading: &Reading,
    kind: EntryKind,
    live: &[ChapterId],
) -> Result<Held<Vec<Entry>>, ServiceError> {
    Ok(Held::new(live_entries(connection, kind, live)?))
}

pub(crate) fn live_entries(
    connection: &Connection,
    kind: EntryKind,
    live: &[ChapterId],
) -> Result<Vec<Entry>, ServiceError> {
    let mut found = current_entries(connection, kind)?;
    if kind.per_chapter() {
        let order: HashMap<ChapterId, usize> = live.iter().copied().zip(0..).collect();
        found.retain(|one| one.chapter.is_some_and(|at| order.contains_key(&at)));
        found.sort_by_key(|one| one.chapter.map(|at| order[&at]));
    }
    Ok(found)
}

// ---- 归并决定 ----

/// 一条归并决定。两处用档案里的人号指。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewLink {
    pub first: String,
    pub second: String,
    pub verdict: Said,
    pub by: SaidBy,
    /// 凭什么，一句话。
    pub basis: String,
    /// 身份揭示从哪里起说破。别的没有。
    pub revealed: Option<Place>,
    /// 模型指出、程序核过的依据段落，和核时的摘要。
    pub evidence: Vec<(ParagraphId, Digest)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Row {
    pub(crate) seq: u64,
    pub(crate) first: String,
    pub(crate) second: String,
    pub(crate) verdict: Said,
    pub(crate) revealed: Option<Place>,
    pub(crate) by: SaidBy,
    pub(crate) basis: String,
    pub(crate) revoked: bool,
    pub(crate) evidence: Vec<(ParagraphId, Vec<u8>)>,
}

impl Row {
    /// 模型说的“同一人”和身份揭示，依据的段落改了、删了就不再作数，要重问。“不是”照旧挡着。
    pub(crate) fn outdated<'t>(&self, text: impl Fn(&ParagraphId) -> Option<&'t str>) -> bool {
        if self.by != SaidBy::Model || !matches!(self.verdict, Said::Same | Said::SameFrom) {
            return false;
        }
        let evidence = self.evidence.iter().any(|(paragraph, digest)| {
            text(paragraph).is_none_or(|one| digest_bytes(text_digest(one)) != *digest)
        });
        evidence || self.unrevealed(text)
    }

    /// 说破的那一段删了或改了。
    pub(crate) fn unrevealed<'t>(&self, text: impl Fn(&ParagraphId) -> Option<&'t str>) -> bool {
        self.revealed.as_ref().is_some_and(|at| {
            text(&at.paragraph)
                .is_none_or(|one| format!("{:032x}", fingerprint(one)) != at.fingerprint)
        })
    }
}

fn link_time(write: &Write<'_>, now: i64) -> Result<i64, ServiceError> {
    let latest: Option<i64> = write
        .query_row("SELECT max(at) FROM person_links", [], |row| row.get(0))
        .map_err(unreadable)?;
    Ok(latest.map_or(now, |at| now.max(at)))
}

/// 记一条归并决定，交出它的号。
pub fn decide(write: &Write<'_>, now: i64, link: &NewLink) -> Result<String, ServiceError> {
    if link.first == link.second || (link.verdict == Said::SameFrom) != link.revealed.is_some() {
        return Err(invalid());
    }
    let id = new_id(write)?;
    write
        .execute(
            "INSERT INTO person_links
                 (id, first, second, verdict, revealed, decided_by, basis, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                id,
                link.first,
                link.second,
                written(&link.verdict),
                link.revealed.as_ref().map(json),
                written(&link.by),
                link.basis,
                link_time(write, now)?,
            ],
        )
        .map_err(not_written)?;
    let inputs: Vec<Input> = link
        .evidence
        .iter()
        .map(|&(paragraph, digest)| Input {
            read: Seen::Paragraph { paragraph, digest },
            weight: Weight::Decisive,
        })
        .collect();
    record_inputs(write, &id, &inputs)?;
    Ok(id)
}

/// 撤掉一条。撤掉以后的人物表和从没有过它一样。
pub fn revoke(write: &Write<'_>, now: i64, link: &str) -> Result<(), ServiceError> {
    revoke_link(write, now, link).map(drop)
}

/// 更正的撤销行要引用同一事务写下的这条撤销，不能取最后一条来猜。
pub(crate) fn revoke_link(write: &Write<'_>, now: i64, link: &str) -> Result<String, ServiceError> {
    let at = link_time(write, now)?;
    let id = new_id(write)?;
    let done = write
        .execute(
            "INSERT INTO person_links (id, first, second, decided_by, basis, revokes, at)
             SELECT ?1, first, second, 'editor', '', id, ?3 FROM person_links
             WHERE id = ?2 AND revokes IS NULL",
            params![id, link, at],
        )
        .map_err(not_written)?;
    if done == 1 { Ok(id) } else { Err(invalid()) }
}

/// 全部决定，按说的先后：`at`，同一刻看 `seq`。`seq` 只是抄进这个库的先后，合并进来的行排在后面，不能单凭
/// 它认先后。撤掉的标上，撤掉那一行本身不算一条。
pub(crate) fn rows(connection: &Connection) -> Result<Vec<Row>, ServiceError> {
    let mut statement = connection
        .prepare(
            "SELECT seq, id, first, second, verdict, revealed, decided_by, basis, revokes
             FROM person_links ORDER BY at, seq",
        )
        .map_err(unreadable)?;
    let found = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, Option<String>>(8)?,
            ))
        })
        .map_err(unreadable)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(unreadable)?;
    let revoked: BTreeSet<&String> = found.iter().filter_map(|row| row.8.as_ref()).collect();
    let mut all = Vec::new();
    for (seq, id, first, second, verdict, revealed, by, basis, revokes) in &found {
        let (None, Some(verdict)) = (revokes, verdict) else {
            continue;
        };
        let verdict = Said::ALL
            .into_iter()
            .find(|one| written(one) == *verdict)
            .ok_or_else(invalid)?;
        let by = SaidBy::ALL
            .into_iter()
            .find(|one| written(one) == *by)
            .ok_or_else(invalid)?;
        let mut evidence = connection
            .prepare_cached(
                "SELECT input, digest FROM result_inputs
                 WHERE result = ?1 AND input_kind = 'paragraph'",
            )
            .map_err(unreadable)?;
        let evidence = evidence
            .query_map([id], |row| Ok((row.get::<_, String>(0)?, row.get(1)?)))
            .map_err(unreadable)?
            .map(|row| {
                let (paragraph, digest) = row.map_err(unreadable)?;
                Ok((parse(&paragraph)?, digest))
            })
            .collect::<Result<Vec<_>, ServiceError>>()?;
        all.push(Row {
            seq: *seq as u64,
            first: first.clone(),
            second: second.clone(),
            verdict,
            revealed: revealed.as_deref().map(read_json).transpose()?,
            by,
            basis: basis.clone(),
            revoked: revoked.contains(id),
            evidence,
        });
    }
    Ok(all)
}

/// 两个号，小的在前。
pub(crate) fn either_way<'a>(one: &'a str, other: &'a str) -> (&'a str, &'a str) {
    (one.min(other), one.max(other))
}

/// 每一对号现在算数的那句话：编辑的最后一句（“拿不准”当没说过）；编辑没说的听模型的，说过“不是”的一直
/// 算，别的以最后一句为准。`said` 按说的先后，过时的话由调用方先滤掉。
pub(crate) fn words<'r>(said: impl Iterator<Item = &'r Row>) -> BTreeMap<(&'r str, &'r str), Said> {
    let mut held: BTreeMap<(&str, &str), (SaidBy, Said)> = BTreeMap::new();
    for row in said.filter(|row| !row.revoked && row.by != SaidBy::Program) {
        if row.by == SaidBy::Editor && row.verdict == Said::Unsure {
            continue;
        }
        let word = held
            .entry(either_way(&row.first, &row.second))
            .or_insert((row.by, row.verdict));
        let newer = match row.by {
            SaidBy::Editor => true,
            _ => word.0 != SaidBy::Editor && word.1 != Said::Different,
        };
        if newer {
            *word = (row.by, row.verdict);
        }
    }
    held.into_iter().map(|(pair, one)| (pair, one.1)).collect()
}

/// 靠“同一人”连在一起的号。
pub(crate) struct Linked<'r>(HashMap<&'r str, &'r str>);

impl<'r> Linked<'r> {
    pub(crate) fn new(words: &BTreeMap<(&'r str, &'r str), Said>) -> Self {
        let mut held = Self(HashMap::new());
        let same = words.iter().filter(|one| *one.1 == Said::Same);
        for (&(first, second), _) in same {
            let (first, second) = (held.root(first), held.root(second));
            if first != second {
                held.0.insert(first, second);
            }
        }
        held
    }

    fn root<'a>(&self, mut id: &'a str) -> &'a str
    where
        'r: 'a,
    {
        while let Some(&next) = self.0.get(id) {
            id = next;
        }
        id
    }

    pub(crate) fn holds(&self, one: &str, other: &str) -> bool {
        self.root(one) == self.root(other)
    }
}

// ---- 输入表 ----

/// 输入表里的一行：读的哪一种、是哪一个、当时的摘要。
fn row_of(seen: &Seen) -> (String, String, Option<Digest>) {
    let kind = written(&seen.kind());
    let whole = kind.clone();
    let (input, digest) = match seen {
        Seen::Paragraph { paragraph, digest } => (paragraph.to_string(), Some(*digest)),
        Seen::Rule { rule, digest } => (rule.to_string(), Some(*digest)),
        Seen::Exemption { mark, digest } => (mark.to_string(), Some(*digest)),
        Seen::Claim {
            claim: fact,
            digest,
        }
        | Seen::Excerpt {
            excerpt: fact,
            digest,
        }
        | Seen::Material {
            material: fact,
            digest,
        }
        | Seen::Habit {
            habit: fact,
            digest,
        }
        | Seen::Feedback {
            event: fact,
            digest,
        }
        | Seen::Fact { fact, digest } => (fact.clone(), Some(*digest)),
        Seen::Result { result, digest } => (result_name(result), Some(*digest)),
        Seen::Person { name, digest } => (name.clone(), Some(*digest)),
        Seen::Word { word, digest } => (word.clone(), Some(*digest)),
        Seen::NotFound { word } => (word.clone(), None),
        Seen::Standard { digest }
        | Seen::Brief { digest }
        | Seen::Request { digest }
        | Seen::ChapterList { digest } => (whole, Some(*digest)),
    };
    (kind, input, digest)
}

fn result_name(result: &ResultRef) -> String {
    match result {
        ResultRef::Artifact { artifact } => format!("artifact/{artifact}"),
        ResultRef::Finding { finding } => format!("finding/{finding}"),
        ResultRef::Archive { entry } => format!("archive/{entry}"),
        ResultRef::Document { document, version } => format!("document/{document}/{version}"),
        ResultRef::Conflict { conflict } => format!("conflict/{conflict}"),
        ResultRef::Entry { document, entry } => format!("entry/{document}/{entry}"),
        ResultRef::Aside { aside } => format!("aside/{aside}"),
    }
}

fn record_inputs(write: &Write<'_>, result: &str, inputs: &[Input]) -> Result<(), ServiceError> {
    // 只合并完全相同的依据。同一输入给了不同的摘要或权重，让主键冲突中止整个事务。
    let rows: BTreeSet<_> = inputs
        .iter()
        .map(|one| (row_of(&one.read), written(&one.weight)))
        .collect();
    for ((kind, input, digest), weight) in rows {
        write
            .execute(
                "INSERT INTO result_inputs
                     (result, result_kind, input_kind, input, digest, weight)
                 VALUES (?1, 'archive', ?2, ?3, ?4, ?5)",
                params![result, kind, input, digest.map(digest_bytes), weight],
            )
            .map_err(not_written)?;
    }
    Ok(())
}

/// 摘要在库里存 32 个字节。
pub(crate) fn digest_bytes(digest: Digest) -> Vec<u8> {
    let text = digest.to_string();
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).expect("摘要是十六进制"))
        .collect()
}

/// 现稿里人物的全部称呼。分级时它们都当名称传进去，不只标准名。
pub fn names(
    connection: &Connection,
    _reading: &Reading,
    live: &[ChapterId],
) -> Result<Held<Vec<String>>, ServiceError> {
    let found = live_entries(connection, EntryKind::Chapter, live)?;
    let names: BTreeSet<String> = found
        .into_iter()
        .flat_map(|one| one.people)
        .flat_map(|person| person.names)
        .collect();
    Ok(Held::new(names.into_iter().collect()))
}

/// 一次对账。rule 是这次使用的规则，原始规则留在 conflicts.rule。
#[derive(Clone, PartialEq, Eq)]
pub struct ConflictReview {
    pub key: String,
    pub rule: String,
    pub sides: Value,
    pub verdict: String,
    pub reason: String,
    pub finding: Option<String>,
    pub step: String,
    pub model: String,
}

/// 两边的内容和重看结论共用书库写事务。写失败交给队列回滚。
pub fn review_conflict(
    write: &Write<'_>,
    now: i64,
    review: &ConflictReview,
) -> Result<(), ServiceError> {
    let sides = json(&serde_json::json!({"rule":review.rule,"sides":review.sides}));
    let reason =
        json(&serde_json::json!({"sides_digest":text_digest(&sides),"reason":review.reason}));
    let id = new_id(write)?;
    write
        .execute(
            "INSERT INTO conflicts(key,rule,sides,at) VALUES (?1,?2,?3,?4)
        ON CONFLICT(key) DO UPDATE SET sides=excluded.sides",
            params![review.key, review.rule, sides, now],
        )
        .map_err(not_written)?;
    write.execute("INSERT INTO conflict_verdicts(id,conflict,verdict,reason,finding,step,model,at)
        VALUES (?1,?2,?3,?4,?5,?6,?7,max(?8,coalesce((SELECT max(at) FROM conflict_verdicts WHERE conflict=?2),?8)))",
        params![id,review.key,review.verdict,reason,review.finding,review.step,review.model,now]).map_err(not_written)?;
    Ok(())
}

/// 只看最新一次结论。合并后摘要不合、旧结论没有摘要，都要重看。
pub fn conflict_review(
    connection: &Connection,
    _reading: &Reading,
    key: &str,
) -> Result<Held<Option<ConflictReview>>, ServiceError> {
    let found = connection
        .query_row(
            "SELECT c.sides,v.verdict,v.reason,v.finding,v.step,v.model
        FROM conflicts c JOIN conflict_verdicts v ON v.conflict=c.key
        WHERE c.key=?1 ORDER BY v.at DESC,v.seq DESC LIMIT 1",
            [key],
            |row| {
                let sides: String = row.get(0)?;
                let reason: String = row.get(2)?;
                let parsed = serde_json::from_str::<Value>(&reason).ok();
                if parsed.as_ref().and_then(|v| v.get("sides_digest"))
                    != Some(&serde_json::json!(text_digest(&sides)))
                {
                    return Ok(None);
                }
                let content = serde_json::from_str::<Value>(&sides).ok();
                let verdict = row.get(1)?;
                let finding = row.get(3)?;
                let step = row.get(4)?;
                let model = row.get(5)?;
                Ok(content.and_then(|data| {
                    Some(ConflictReview {
                        key: key.into(),
                        rule: data.get("rule")?.as_str()?.into(),
                        sides: data.get("sides")?.clone(),
                        verdict,
                        reason: parsed?.get("reason")?.as_str()?.into(),
                        finding,
                        step,
                        model,
                    })
                }))
            },
        )
        .optional()
        .map_err(unreadable)?;
    Ok(Held::new(found.flatten()))
}
