//! 人物表：现稿各章条目里的人，照记过的归并决定重算。事实不动。
//!
//! 决定记的是档案里的人号。重读以后号换了、两台电脑各给了一个号的，照称呼和身份认回来；认不回来的
//! （章删了、章里同名的两个分不清）留作一个不露面的记录参加归并，所以说过“不是”的照样挡着，
//! 同名的新来者不会悄悄合回去。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai7_protocol::{
    error::ServiceError,
    ids::{ChapterId, ParagraphId},
    work::archive::{DecidedBy as SaidBy, Verdict as Said},
};
use ai7_runtime::gate::text_digest;
use ai7_store::{queue::Write, unreadable};
use rusqlite::{Connection, params};
use serde::Serialize;

use crate::{
    Candidate, Chapter, DecidedBy, Fact, Held, Hints, Mention, MentionKey, MergeDecision, Place,
    Reading, Resolution, Verdict, aliases,
    book::{EntryKind, NewLink, Row, decide, digest_bytes, live_entries, rows},
    merge::name_of,
    people::Who,
    resolve_with,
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
    let entries = live_entries(connection, EntryKind::Chapter, &live)?;

    let mut mentions = Vec::new();
    let mut facts = Vec::new();
    let mut ids: BTreeMap<MentionKey, String> = BTreeMap::new();
    let mut keys: HashMap<String, MentionKey> = HashMap::new();
    // 各章现有的记录，认人用。
    let mut present: HashMap<ChapterId, Vec<(MentionKey, Who)>> = HashMap::new();
    let mut together = Vec::new();
    for entry in &entries {
        let Some(chapter) = entry.chapter else {
            continue;
        };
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
            keys.entry(person.person.clone()).or_insert(key);
            let said = entry.facts.iter().map(|one| &one.1);
            let said = said.filter(|fact| fact.mention == key);
            let held = present.entry(chapter).or_default();
            held.push((key, Who::new(&person.names, said)));
        }
        let said = entry.facts.iter().filter(|one| one.0.is_some());
        facts.extend(said.map(|one| one.1.clone()));
        let scenes = entry.events.iter().filter(|one| one.1.who.len() > 1);
        together.extend(scenes.map(|one| one.1.who.clone()));
    }

    let paragraphs: HashMap<ParagraphId, &str> = book
        .iter()
        .flat_map(|one| &one.paragraphs)
        .map(|one| (one.id, one.text))
        .collect();
    let decided = rows(connection)?;
    // 模型说的“同一人”，依据的段落改了就不再作数，要重问。说“不是”的照旧挡着。
    let stale = |row: &Row| {
        row.by == SaidBy::Model
            && row.verdict == Said::Same
            && row.evidence.iter().any(|(paragraph, digest)| {
                paragraphs
                    .get(paragraph)
                    .is_none_or(|text| digest_bytes(text_digest(text)) != *digest)
            })
    };

    // 决定里提到、现在各章没有的号。要认回来的是挡着人的那几种：编辑和模型没撤的话，和撤掉的程序合并
    // （撤掉它就是要分开）。程序没撤的账不用认，归并时会重新算出来。
    let mut unseen = Vec::new();
    let held = |row: &&Row| (row.by == SaidBy::Program) == row.revoked;
    for row in decided.iter().filter(held) {
        for id in [&row.first, &row.second] {
            if keys.contains_key(id) {
                continue;
            }
            let Some((chapter, names, who)) = last_seen(connection, id)? else {
                continue;
            };
            let known = present.get(&chapter).map(Vec::as_slice).unwrap_or_default();
            let others: Vec<Who> = known.iter().map(|one| one.1.clone()).collect();
            let mut found = who.best(&others).map(|at| known[at].0);
            // 同一条里出现过的两个号是两个人，不能认成一个。
            if let Some(key) = found
                && met(connection, id, &ids[&key])?
            {
                found = None;
            }
            let key = found.unwrap_or_else(|| {
                let key = MentionKey {
                    chapter,
                    number: UNSEEN + unseen.len() as u32,
                };
                unseen.push(Mention { key, names });
                key
            });
            keys.insert(id.clone(), key);
        }
    }

    let decisions: Vec<MergeDecision> = decided
        .iter()
        .filter(|row| !stale(row))
        .filter_map(|row| {
            let (first, second) = (*keys.get(&row.first)?, *keys.get(&row.second)?);
            if first == second {
                return None;
            }
            let verdict = match (row.verdict, &row.revealed) {
                (Said::Same, _) => Verdict::Same,
                (Said::Different, _) => Verdict::Different,
                (Said::SameFrom, Some(at)) => Verdict::SameFrom {
                    chapter: at.chapter,
                    paragraph: at.paragraph,
                },
                _ => Verdict::Unsure,
            };
            Some(MergeDecision {
                id: row.seq,
                first,
                second,
                verdict,
                by: match row.by {
                    SaidBy::Program => DecidedBy::Program,
                    SaidBy::Model => DecidedBy::Model,
                    SaidBy::Editor => DecidedBy::Editor,
                },
                basis: row.basis.clone(),
                revoked: row.revoked,
            })
        })
        .collect();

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
    let found = resolve_with(&mentions, &facts, &together, &decisions, &hints);

    let fresh = found
        .decisions
        .iter()
        .filter_map(|one| {
            let first = ids.get(&one.first)?;
            let second = ids.get(&one.second)?;
            Some((first.clone(), second.clone(), one.basis.clone()))
        })
        .collect();
    let table = shown_table(&found, &facts, &by_key, &ids, &hints, &decided, &keys);
    Ok(Computed { table, fresh })
}

/// 拿掉不露面的记录，换回人号。
fn shown_table(
    found: &Resolution,
    facts: &[Fact],
    mentions: &HashMap<MentionKey, Mention>,
    ids: &BTreeMap<MentionKey, String>,
    hints: &Hints,
    decided: &[Row],
    keys: &HashMap<String, MentionKey>,
) -> Table {
    let mut people = Vec::new();
    // 归并结果里的序号换成表里的序号。
    let mut place = HashMap::new();
    let mut at_key = HashMap::new();
    for (at, person) in found.people.iter().enumerate() {
        let members: Vec<&Mention> = person
            .mentions
            .iter()
            .filter_map(|key| mentions.get(key))
            .collect();
        for key in &person.mentions {
            at_key.insert(*key, at);
        }
        if members.is_empty() {
            continue;
        }
        place.insert(at, people.len());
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
    let revealed = decided
        .iter()
        .filter(|row| !row.revoked)
        .filter_map(|row| {
            let person = |id| place.get(at_key.get(keys.get(id)?)?).copied();
            let (first, second) = (person(&row.first)?, person(&row.second)?);
            let from = row.revealed.clone()?;
            (first != second).then_some(Revealed {
                first,
                second,
                from,
            })
        })
        .collect();
    Table {
        people,
        candidates,
        revealed,
    }
}

/// 一个号最后一次出现时在哪一章、叫什么、身份是什么。
fn last_seen(
    connection: &Connection,
    person: &str,
) -> Result<Option<(ChapterId, Vec<String>, Who)>, ServiceError> {
    let mut statement = connection
        .prepare_cached(
            "SELECT e.id, e.chapter, p.names FROM archive_people p
             JOIN archive_entries e ON e.id = p.entry
             WHERE p.person = ?1 ORDER BY e.at DESC, e.seq DESC LIMIT 1",
        )
        .map_err(unreadable)?;
    let mut found = statement
        .query_map([person], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(unreadable)?;
    let Some(row) = found.next() else {
        return Ok(None);
    };
    let (entry, chapter, names) = row.map_err(unreadable)?;
    let chapter: ChapterId = ai7_store::parse(&chapter)?;
    let names: Vec<String> = serde_json::from_str(&names).unwrap_or_default();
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
    let identity: Vec<Fact> = said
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
    let who = Who::new(&names, identity.iter());
    Ok(Some((chapter, names, who)))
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
