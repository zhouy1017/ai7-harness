//! 要问模型的三件事：读一章、这几个是不是同一个人、旧结论照改动怎么办；和收到应答以后认什么。
//!
//! 这里只组请求内容、核应答、落库，不发请求。应答里认不出的、核不过的条目丢掉，不猜。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai7_protocol::{
    error::ServiceError,
    ids::{ChapterId, ParagraphId},
    work::{
        archive::{DecidedBy, Verdict},
        inputs::{Input, Seen, Weight},
    },
};
use ai7_runtime::gate::text_digest;
use ai7_store::queue::Write;
use ai7_text::{QuoteMatch, find_quote, fingerprint, utf16_len};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{
    AgeBasis, Attribute, BookTime, Chapter, ChapterOrder, Conclusion, ConclusionKind, Event, Fact,
    Fate, Judged, Layer, MentionKey, NewPerson, Paragraph, Place, Reason, Record, Reveal, Table,
    Thread,
    book::{NewLink, decide, rows},
    names::normal_name,
};

// ---- 读一章 ----

/// 带段号的一段。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Numbered {
    /// 从 1 数。
    pub p: u32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChapterQuestion {
    pub paragraphs: Vec<Numbered>,
}

pub fn chapter_question(chapter: &Chapter) -> ChapterQuestion {
    let numbered = (1..).zip(&chapter.paragraphs);
    ChapterQuestion {
        paragraphs: numbered
            .map(|(p, one)| Numbered {
                p,
                text: one.text.to_owned(),
            })
            .collect(),
    }
}

/// 读这一章看了哪些段落，记进条目的输入表。组 `gate` 的问题时，这几段放 `Question::spans`，不放 `read`。
pub fn chapter_inputs(chapter: &Chapter) -> Vec<Input> {
    let paragraphs = chapter.paragraphs.iter();
    paragraphs
        .map(|one| Input {
            read: Seen::Paragraph {
                paragraph: one.id,
                digest: text_digest(one.text),
            },
            weight: Weight::Decisive,
        })
        .collect()
}

/// 一章的应答核过以后。
#[derive(Debug, Clone, PartialEq)]
pub struct Parsed {
    /// 章条目的正文部分：概要、口语豁免线索、可引用段落的位置。
    pub body: Value,
    /// 评估笔记：每条是哪一项、正例还是反例、在哪里。不带对错的结论。
    pub notes: Value,
    pub people: Vec<NewPerson>,
    pub facts: Vec<Fact>,
    pub events: Vec<Event>,
    pub threads: Vec<Thread>,
    pub reveals: Vec<Reveal>,
    /// 出处在原文里找不到、丢掉的条数。
    pub unlocated: usize,
}

#[derive(Deserialize)]
struct Spot {
    p: u32,
    #[serde(default)]
    quote: String,
}

#[derive(Deserialize)]
struct TimeSaid {
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    to: Option<String>,
}

#[derive(Deserialize)]
struct PersonSaid {
    key: String,
    names: Vec<String>,
}

#[derive(Deserialize)]
struct FactSaid {
    #[serde(default)]
    who: Option<String>,
    subject: String,
    attr: String,
    value: String,
    #[serde(default)]
    normalized: Option<String>,
    #[serde(default)]
    voice: Option<String>,
    #[serde(default)]
    said_by: Option<String>,
    #[serde(default)]
    age_basis: Option<String>,
    #[serde(default)]
    time: Option<TimeSaid>,
    #[serde(flatten)]
    spot: Spot,
}

#[derive(Deserialize)]
struct EventSaid {
    gist: String,
    #[serde(default)]
    who: Vec<String>,
    #[serde(default)]
    place: Option<String>,
    #[serde(default)]
    time: Option<TimeSaid>,
    #[serde(flatten)]
    spot: Spot,
}

#[derive(Deserialize)]
struct ThreadSaid {
    gist: String,
    #[serde(default)]
    open: Option<Spot>,
    #[serde(default)]
    close: Option<Spot>,
}

#[derive(Deserialize)]
struct RevealSaid {
    secret: String,
    #[serde(flatten)]
    spot: Spot,
}

#[derive(Deserialize)]
struct Pointed {
    p: u32,
    #[serde(default, alias = "reason")]
    note: String,
}

#[derive(Deserialize)]
struct NoteSaid {
    item: String,
    good: bool,
    p: u32,
}

/// 数组里一条一条地认，一条坏了不连累别的。
fn each<T: DeserializeOwned>(answer: &Value, key: &str) -> Vec<T> {
    let found = answer.get(key).and_then(Value::as_array);
    let found = found.map(Vec::as_slice).unwrap_or_default();
    found
        .iter()
        .filter_map(|one| serde_json::from_value(one.clone()).ok())
        .collect()
}

fn known(text: Option<String>) -> Option<String> {
    text.filter(|one| !one.trim().is_empty() && one != "不明")
}

fn book_time(time: Option<TimeSaid>) -> BookTime {
    time.map_or_else(BookTime::default, |time| BookTime {
        text: known(time.text),
        from: known(time.from),
        to: known(time.to),
    })
}

/// 在本章里指一处。
struct Spots<'c, 't> {
    chapter: &'c Chapter<'t>,
    unlocated: usize,
}

impl Spots<'_, '_> {
    fn paragraph(&self, p: u32) -> Option<&Paragraph<'_>> {
        self.chapter.paragraphs.get((p as usize).checked_sub(1)?)
    }

    fn place(&self, paragraph: &Paragraph, start: u32, end: u32) -> Place {
        Place {
            chapter: self.chapter.id,
            paragraph: paragraph.id,
            start,
            end,
            fingerprint: format!("{:032x}", fingerprint(paragraph.text)),
        }
    }

    fn whole(&mut self, p: u32) -> Option<Place> {
        let found = self
            .paragraph(p)
            .map(|one| self.place(one, 0, utf16_len(one.text)));
        self.unlocated += usize::from(found.is_none());
        found
    }

    /// `Err` 是找不到，这一条不要；`Ok(None)` 是不止一处，条目留着、位置空着，不取第一处。
    fn quoted(&mut self, spot: &Spot) -> Result<Option<Place>, ()> {
        let found = self
            .paragraph(spot.p)
            .map(|one| match find_quote(one.text, &spot.quote) {
                QuoteMatch::Once(at) => Ok(Some(self.place(one, at.start, at.end))),
                QuoteMatch::Many(_) => Ok(None),
                QuoteMatch::Missing => Err(()),
            });
        let found = found.unwrap_or(Err(()));
        self.unlocated += usize::from(found.is_err());
        found
    }
}

/// 认一章的应答。整个不是 JSON 对象的算格式不对，什么都不落库。
pub fn read_chapter_answer(chapter: &Chapter, answer: &str) -> Option<Parsed> {
    let answer: Value = serde_json::from_str(answer).ok().filter(Value::is_object)?;
    let mut spots = Spots {
        chapter,
        unlocated: 0,
    };

    let mut numbers = HashMap::new();
    let mut people = Vec::new();
    for one in each::<PersonSaid>(&answer, "people") {
        let names: Vec<String> = one.names.into_iter().filter(|n| !n.is_empty()).collect();
        if names.is_empty() || numbers.contains_key(&one.key) {
            continue;
        }
        let number = people.len() as u32 + 1;
        numbers.insert(one.key, number);
        people.push(NewPerson { number, names });
    }
    let key = |who: &str| {
        numbers.get(who).map(|&number| MentionKey {
            chapter: chapter.id,
            number,
        })
    };

    let mut facts = Vec::new();
    for one in each::<FactSaid>(&answer, "facts") {
        let Ok(at) = spots.quoted(&one.spot) else {
            continue;
        };
        facts.push(Fact {
            mention: one.who.as_deref().and_then(key).unwrap_or(MentionKey {
                chapter: chapter.id,
                number: 0,
            }),
            subject: one.subject,
            attribute: Attribute::from_name(&one.attr),
            value: one.value,
            normalized: known(one.normalized),
            time: book_time(one.time),
            said_by: known(one.said_by),
            // 没说清的算不明，不当成叙述事实。
            layer: match one.voice.as_deref() {
                Some("叙述") => Layer::Narration,
                Some("人物口中" | "对白") => Layer::Dialogue,
                Some("回忆") => Layer::Memory,
                Some("梦或设想" | "梦或假设") => Layer::Dream,
                _ => Layer::Unknown,
            },
            age_basis: match one.age_basis.as_deref() {
                Some("周岁") => AgeBasis::Full,
                Some("虚岁") => AgeBasis::Nominal,
                _ => AgeBasis::Unknown,
            },
            at,
        });
    }
    let mut events = Vec::new();
    for one in each::<EventSaid>(&answer, "events") {
        let Ok(at) = spots.quoted(&one.spot) else {
            continue;
        };
        events.push(Event {
            gist: one.gist,
            who: one.who.iter().filter_map(|who| key(who)).collect(),
            place: known(one.place),
            time: book_time(one.time),
            at,
        });
    }
    let mut threads = Vec::new();
    for one in each::<ThreadSaid>(&answer, "threads") {
        let opened = one.open.map(|spot| spots.quoted(&spot));
        let closed = one.close.map(|spot| spots.quoted(&spot));
        if matches!(opened, Some(Err(()))) || matches!(closed, Some(Err(()))) {
            continue;
        }
        let held = |found: Option<Result<Option<Place>, ()>>| found.and_then(|one| one.ok()?);
        threads.push(Thread {
            gist: one.gist,
            opened: held(opened),
            closed: held(closed),
        });
    }
    let mut reveals = Vec::new();
    for one in each::<RevealSaid>(&answer, "reveals") {
        let Ok(at) = spots.quoted(&one.spot) else {
            continue;
        };
        reveals.push(Reveal {
            secret: one.secret,
            chapter: chapter.id,
            at,
        });
    }

    let mut pointed = |key: &str| -> Vec<Value> {
        each::<Pointed>(&answer, key)
            .into_iter()
            .filter_map(|one| Some(json!({ "note": one.note, "place": spots.whole(one.p)? })))
            .collect()
    };
    let (quotable, style) = (pointed("quotable"), pointed("style"));
    let notes: Vec<Value> = each::<NoteSaid>(&answer, "notes")
        .into_iter()
        .filter_map(|one| {
            let side = if one.good { "positive" } else { "negative" };
            Some(json!({ "item": one.item, "example": side, "place": spots.whole(one.p)? }))
        })
        .collect();
    let summary = answer.get("summary").and_then(Value::as_str);
    Some(Parsed {
        body: json!({
            "summary": summary.unwrap_or_default(),
            "style": style,
            "quotable": quotable,
        }),
        notes: json!({ "items": notes }),
        people,
        facts,
        events,
        threads,
        reveals,
        unlocated: spots.unlocated,
    })
}

// ---- 是不是同一个人 ----

/// 一组要模型看的人。两边各章的记录都列出来，让它能单挑出一章。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MergeGroup {
    pub people: Vec<Vec<Record>>,
    /// 说过不是同一个人的，`people` 里的序号对。
    pub ruled_out: Vec<(usize, usize)>,
}

pub fn merge_question(table: &Table) -> Vec<MergeGroup> {
    let group = |one: &crate::Candidate| {
        let place = |at: &usize| one.people.iter().position(|other| other == at);
        MergeGroup {
            people: one
                .people
                .iter()
                .map(|&at| table.people[at].records.clone())
                .collect(),
            ruled_out: one
                .ruled_out
                .iter()
                .filter_map(|(a, b)| Some((place(a)?, place(b)?)))
                .collect(),
        }
    };
    table.candidates.iter().map(group).collect()
}

/// 模型对一对记录的回答。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct MergeAnswer {
    /// 记录的号。
    pub first: String,
    pub second: String,
    pub verdict: Verdict,
    /// 凭哪几段。
    #[serde(default)]
    pub evidence: Vec<ParagraphId>,
    /// 身份揭示：从哪一段起说破。
    #[serde(default)]
    pub revealed: Option<ParagraphId>,
    #[serde(default)]
    pub basis: String,
}

/// 应答里认得出的几条。认不出的当漏答，漏答按拿不准。
pub fn read_merge_answer(answer: &str) -> Vec<MergeAnswer> {
    let answer: Value = serde_json::from_str(answer).unwrap_or(Value::Null);
    each(&answer, "pairs")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Applied {
    /// 记下的决定。
    pub saved: Vec<String>,
    /// 核不过、没记的。
    pub refused: usize,
}

/// 核过依据以后记账。依据段落要在现稿里，而且含两边某一个称呼；问的里面没有的号、说过不是的对不记。
pub fn apply_merge(
    write: &Write<'_>,
    now: i64,
    book: &[Chapter],
    groups: &[MergeGroup],
    answers: &[MergeAnswer],
) -> Result<Applied, ServiceError> {
    let paragraphs: HashMap<ParagraphId, (ChapterId, &str)> = book
        .iter()
        .flat_map(|chapter| {
            let all = chapter.paragraphs.iter();
            all.map(|one| (one.id, (chapter.id, one.text)))
        })
        .collect();
    let mut records: HashMap<&str, (usize, usize, &Record)> = HashMap::new();
    for (group, one) in groups.iter().enumerate() {
        for (person, held) in one.people.iter().enumerate() {
            for record in held {
                records.insert(&record.id, (group, person, record));
            }
        }
    }
    let mut done: BTreeSet<(String, String, String)> = rows(write)?
        .into_iter()
        .filter(|row| !row.revoked)
        .map(|row| (row.first, row.second, crate::book::written(&row.verdict)))
        .collect();
    let mut applied = Applied {
        saved: Vec::new(),
        refused: 0,
    };
    for answer in answers {
        let checked = (|| {
            let &(group, a, one) = records.get(answer.first.as_str())?;
            let &(same, b, other) = records.get(answer.second.as_str())?;
            let ruled = &groups[group].ruled_out;
            if group != same || a == b || ruled.iter().any(|&pair| pair == (a, b) || pair == (b, a))
            {
                return None;
            }
            let names: Vec<String> = one
                .names
                .iter()
                .chain(&other.names)
                .map(|name| normal_name(name))
                .collect();
            let mut evidence = Vec::new();
            for id in &answer.evidence {
                let (_, text) = paragraphs.get(id)?;
                let folded = normal_name(text);
                if !names.iter().any(|name| folded.contains(name)) {
                    return None;
                }
                evidence.push((*id, text_digest(text)));
            }
            // 拿不准不用给依据，别的说法要有。
            if evidence.is_empty() && answer.verdict != Verdict::Unsure {
                return None;
            }
            let revealed = match (answer.verdict, answer.revealed) {
                (Verdict::SameFrom, Some(id)) => {
                    let &(chapter, text) = paragraphs.get(&id)?;
                    Some(Place {
                        chapter,
                        paragraph: id,
                        start: 0,
                        end: utf16_len(text),
                        fingerprint: format!("{:032x}", fingerprint(text)),
                    })
                }
                (Verdict::SameFrom, None) => return None,
                _ => None,
            };
            Some((revealed, evidence))
        })();
        let Some((revealed, evidence)) = checked else {
            applied.refused += 1;
            continue;
        };
        let written = crate::book::written(&answer.verdict);
        if !done.insert((answer.first.clone(), answer.second.clone(), written)) {
            continue;
        }
        let link = NewLink {
            first: answer.first.clone(),
            second: answer.second.clone(),
            verdict: answer.verdict,
            by: DecidedBy::Model,
            basis: answer.basis.clone(),
            revealed,
            evidence,
        };
        applied.saved.push(decide(write, now, &link)?);
    }
    Ok(applied)
}

// ---- 旧结论照改动怎么办 ----

/// 要更新的一条旧结论。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UpdateItem {
    pub key: u64,
    pub text: String,
    /// 它引用的段落里改了或删了的。
    pub cited: Vec<ParagraphId>,
}

/// 一段的旧文和新文。新加的没有旧文，删掉的没有新文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ParagraphChange {
    pub paragraph: ParagraphId,
    pub before: Option<String>,
    pub after: Option<String>,
}

/// 只发旧结论、改动段落的旧文新文和挪动前后的章序，不发没改的正文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UpdateQuestion {
    pub items: Vec<UpdateItem>,
    pub changes: Vec<ParagraphChange>,
    pub order: Vec<ChapterOrder>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    /// 没有可问的就不问。
    pub ask: Option<UpdateQuestion>,
    /// 照旧。
    pub keep: Vec<u64>,
    /// 依据的事实变了、可是没有改动可发：标待复核。
    pub review: Vec<u64>,
    /// 自己已经作废的，从头问。
    pub redo: Vec<u64>,
}

/// `judged` 是 [`assess`](crate::assess) 给的去留，`texts` 是各条旧结论的话。
pub fn plan_update(
    conclusions: &[Conclusion],
    texts: &BTreeMap<u64, String>,
    judged: &[Judged],
    before: &[Chapter],
    after: &[Chapter],
) -> Plan {
    let by_id = |book: &[Chapter<'_>]| {
        let all = book.iter().flat_map(|chapter| {
            let paragraphs = chapter.paragraphs.iter();
            paragraphs.map(move |one| (one.id, (chapter.id, one.text.to_owned())))
        });
        all.collect::<HashMap<_, _>>()
    };
    let (old, new) = (by_id(before), by_id(after));
    // 按现稿先后，删掉的跟在后面。
    let mut seen = BTreeSet::new();
    let ids = after.iter().chain(before).flat_map(|one| &one.paragraphs);
    let changes: Vec<(ParagraphChange, BTreeSet<ChapterId>)> = ids
        .filter(|one| seen.insert(one.id))
        .filter_map(|one| {
            let (was, is) = (old.get(&one.id), new.get(&one.id));
            let text = |side: Option<&(ChapterId, String)>| side.map(|one| one.1.clone());
            let (before, after) = (text(was), text(is));
            let chapters = was.into_iter().chain(is).map(|side| side.0).collect();
            let change = ParagraphChange {
                paragraph: one.id,
                before,
                after,
            };
            (change.before != change.after).then_some((change, chapters))
        })
        .collect();

    let mut plan = Plan {
        ask: None,
        keep: Vec::new(),
        review: Vec::new(),
        redo: Vec::new(),
    };
    let mut items = Vec::new();
    let mut wanted = BTreeSet::new();
    let mut order: Vec<ChapterOrder> = Vec::new();
    for judged in judged {
        let Some(one) = conclusions.iter().find(|one| one.key == judged.key) else {
            continue;
        };
        match judged.fate {
            Fate::Keep => plan.keep.push(one.key),
            Fate::Redo => plan.redo.push(one.key),
            Fate::Update => {
                let whole = matches!(
                    one.kind,
                    ConclusionKind::BookLayer | ConclusionKind::Judgment
                );
                let mut chapters: BTreeSet<ChapterId> = one.chapters.iter().copied().collect();
                let homes = one.paragraphs.iter().filter_map(|id| old.get(id));
                chapters.extend(homes.map(|side| side.0));
                let scope: Vec<usize> = (0..changes.len())
                    .filter(|&at| whole || !changes[at].1.is_disjoint(&chapters))
                    .collect();
                if scope.is_empty() && judged.order.is_empty() {
                    if judged.reasons.contains(&Reason::FactChanged) {
                        plan.review.push(one.key);
                    } else {
                        plan.keep.push(one.key);
                    }
                    continue;
                }
                wanted.extend(scope);
                for moved in &judged.order {
                    if !order.iter().any(|one| one.chapter == moved.chapter) {
                        order.push(*moved);
                    }
                }
                let cited = one.paragraphs.iter().copied();
                items.push(UpdateItem {
                    key: one.key,
                    text: texts.get(&one.key).cloned().unwrap_or_default(),
                    cited: cited
                        .filter(|id| old.get(id).map(|a| &a.1) != new.get(id).map(|a| &a.1))
                        .collect(),
                });
            }
        }
    }
    if !items.is_empty() {
        order.sort_by_key(|one| one.after);
        plan.ask = Some(UpdateQuestion {
            items,
            changes: wanted.iter().map(|&at| changes[at].0.clone()).collect(),
            order,
        });
    }
    plan
}

/// 模型对一条旧结论的说法。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stance {
    Keep,
    Change,
    Withdraw,
    /// 依据不足。
    Insufficient,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct UpdateAnswer {
    pub key: u64,
    pub stance: Stance,
    /// 新依据的段落。
    #[serde(default)]
    pub evidence: Vec<ParagraphId>,
}

pub fn read_update_answer(answer: &str) -> Vec<UpdateAnswer> {
    let answer: Value = serde_json::from_str(answer).unwrap_or(Value::Null);
    each(&answer, "items")
}

/// 问过的每一条给一个说法。漏答的算依据不足；引用的段落改了删了，没给改动里的新依据就不能维持。
pub fn settle_update(question: &UpdateQuestion, answers: &[UpdateAnswer]) -> Vec<(u64, Stance)> {
    let fresh: BTreeSet<ParagraphId> = question
        .changes
        .iter()
        .filter(|one| one.after.is_some())
        .map(|one| one.paragraph)
        .collect();
    question
        .items
        .iter()
        .map(|item| {
            let answer = answers.iter().find(|one| one.key == item.key);
            let stance = match answer {
                Some(one)
                    if one.stance == Stance::Keep
                        && !item.cited.is_empty()
                        && !one.evidence.iter().any(|id| fresh.contains(id)) =>
                {
                    Stance::Insufficient
                }
                Some(one) => one.stance,
                None => Stance::Insufficient,
            };
            (item.key, stance)
        })
        .collect()
}
