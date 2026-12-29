//! 要问模型的三件事：读一章、这几个是不是同一个人、旧结论照改动怎么办；和收到应答以后认什么。
//!
//! 这里只组请求内容、核应答、落库，不发请求。事实的规范值核不过仍留原话。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai7_protocol::{
    error::ServiceError,
    ids::{ChapterId, ParagraphId},
    work::{
        archive::{DecidedBy, Verdict},
        inputs::{Input, InputKind, Seen, Weight},
    },
};
use ai7_runtime::gate::text_digest;
use ai7_store::queue::Write;
use ai7_text::{QuoteMatch, find_quote, fingerprint, utf16_len};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{
    AgeBasis, Attribute, Baselines, BookTime, Chapter, ChapterOrder, Conclusion, ConclusionKind,
    Event, Fact, Fate, Judged, Layer, MentionKey, NewPerson, Paragraph, Place, Reason, Record,
    Reveal, Table, Thread,
    book::{NewLink, decide, rows},
    compare::folded,
    format::{FORMAT, complete},
    names::normal_name,
    normalize::{Anchors, ExtractionReceipt},
};

// ---- 读一章 ----

#[cfg(test)]
#[test]
fn never_store_model_supplied_normalized_strings() {
    let chapter = Chapter {
        id: ChapterId::random(),
        level: 1,
        paragraphs: vec![Paragraph {
            id: ParagraphId::random(),
            text: "三天后他死了。",
        }],
    };
    let answer = json!({"facts": [{
        "subject":"他","attr":"生死","value":"死了","normalized":"死了",
        "time":{"text":"三天后","from":"+3天@99","to":"+3天@99"},
        "p":1,"quote":"三天后他死了"
    }]});
    let parsed = read_chapter_answer(&chapter, &answer.to_string()).unwrap();
    let fact = &parsed.facts[0];
    assert_eq!(fact.value, "死了");
    assert_eq!(fact.normalized, None);
    assert_eq!(fact.time.text.as_deref(), Some("三天后"));
    assert_eq!((&fact.time.from, &fact.time.to), (&None, &None));
}

/// 带段号的一段。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Numbered {
    /// 从 1 数。
    pub p: u32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChapterQuestion {
    pub instructions: &'static str,
    pub schema: &'static Value,
    pub paragraphs: Vec<Numbered>,
}

/// 固定格式和编号正文。组书库请求用 [`crate::chapter_request`]，带上编辑的有效更正。
pub fn chapter_question(chapter: &Chapter) -> ChapterQuestion {
    let numbered = (1..).zip(&chapter.paragraphs);
    ChapterQuestion {
        instructions: &FORMAT.0,
        schema: &FORMAT.1,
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
    pub receipt: ExtractionReceipt,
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
struct PersonSaid {
    key: String,
    names: Vec<String>,
}

#[derive(Deserialize)]
struct ThreadSaid {
    gist: String,
    #[serde(default)]
    open: Option<Value>,
    #[serde(default)]
    close: Option<Value>,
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

fn known(text: &Value) -> Option<String> {
    text.as_str()
        .filter(|one| !one.trim().is_empty() && *one != "不明")
        .map(str::to_owned)
}

fn endpoint(value: Option<Value>) -> Result<Option<Spot>, ()> {
    match value {
        None => Ok(None),
        Some(v) if v["p"] == -1 && v["quote"] == "" => Ok(None),
        Some(v) => serde_json::from_value(v).map(Some).map_err(|_| ()),
    }
}

/// 在本章里指一处。
struct Spots<'c, 't> {
    chapter: &'c Chapter<'t>,
    unlocated: usize,
}

impl Spots<'_, '_> {
    /// 段号写错类型时保留原话，不把字符串硬转成段号。能定位的仍须核对引文。
    fn row(
        &mut self,
        raw: &Value,
        field: &str,
        receipt: &mut ExtractionReceipt,
    ) -> Option<(String, Option<Place>)> {
        let text = match &raw[field] {
            Value::String(s) if !s.trim().is_empty() => s.clone(),
            Value::Number(n) => n.to_string(),
            _ => {
                receipt.count(true);
                return None;
            }
        };
        let Ok(spot) = Spot::deserialize(raw) else {
            return Some((text, None));
        };
        if spot.p == 0 || spot.quote.trim().is_empty() {
            return Some((text, None));
        }
        match self.quoted(&spot) {
            Ok(at) => Some((text, at)),
            Err(()) => {
                receipt.count(true);
                None
            }
        }
    }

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
    let mut used = BTreeSet::new();
    let mut repeated = BTreeSet::new();
    for key in answer["people"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["key"].as_str())
    {
        if !used.insert(key) {
            repeated.insert(key);
        }
    }
    let mut people = Vec::new();
    for one in each::<PersonSaid>(&answer, "people") {
        let names: Vec<String> = one.names.into_iter().filter(|n| !n.is_empty()).collect();
        if names.is_empty() || one.key.trim().is_empty() {
            continue;
        }
        let number = people.len() as u32 + 1;
        if !repeated.contains(one.key.as_str()) {
            numbers.insert(one.key, number);
        }
        people.push(NewPerson { number, names });
    }
    let key = |who: &str| {
        numbers.get(who).map(|&number| MentionKey {
            chapter: chapter.id,
            number,
        })
    };

    // 先记原数组序号，不让未定位、格式坏的条目挤掉后面的号。允许向后指。
    let mut anchors = Anchors::default();
    let mut receipt = ExtractionReceipt {
        incomplete: !complete(&answer),
        ..Default::default()
    };
    let mut facts = Vec::new();
    let mut fact_indices = Vec::new();
    for (index, raw) in answer["facts"].as_array().into_iter().flatten().enumerate() {
        let Some((value, at)) = spots.row(raw, "value", &mut receipt) else {
            continue;
        };
        anchors.add('f', index, at.as_ref());
        fact_indices.push(index);
        facts.push(Fact {
            mention: raw["who"].as_str().and_then(key).unwrap_or(MentionKey {
                chapter: chapter.id,
                number: 0,
            }),
            subject: raw["subject"].as_str().unwrap_or_default().into(),
            attribute: Attribute::from_name(raw["attr"].as_str().unwrap_or_default()),
            value,
            normalized: None,
            time: BookTime::default(),
            said_by: known(&raw["said_by"]),
            // 没说清的算不明，不当成叙述事实。
            layer: match raw["voice"].as_str() {
                Some("叙述") => Layer::Narration,
                Some("人物口中" | "对白") => Layer::Dialogue,
                Some("回忆") => Layer::Memory,
                Some("梦或设想" | "梦或假设") => Layer::Dream,
                _ => Layer::Unknown,
            },
            age_basis: match raw["age_basis"].as_str() {
                Some("周岁") => AgeBasis::Full,
                Some("虚岁") => AgeBasis::Nominal,
                _ => AgeBasis::Unknown,
            },
            at,
        });
    }
    let mut events = Vec::new();
    let mut event_indices = Vec::new();
    for (index, raw) in answer["events"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        let Some((gist, at)) = spots.row(raw, "gist", &mut receipt) else {
            continue;
        };
        anchors.add('e', index, at.as_ref());
        event_indices.push(index);
        events.push(Event {
            gist,
            who: raw["who"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|who| key(who.as_str()?))
                .collect(),
            place: known(&raw["place"]),
            time: BookTime::default(),
            at,
        });
    }
    let unknown = |who: &Value| {
        who.as_str()
            .is_some_and(|s| !s.is_empty() && key(s).is_none())
    };
    for (f, i) in facts.iter_mut().zip(fact_indices) {
        let raw = &answer["facts"][i];
        (f.normalized, f.time) = anchors.read(
            raw,
            Some(f.attribute),
            i,
            unknown(&raw["who"]),
            &mut receipt,
        );
    }
    for (e, i) in events.iter_mut().zip(event_indices) {
        let raw = &answer["events"][i];
        let missing = raw["who"].as_array().is_some_and(|a| a.iter().any(unknown));
        e.time = anchors.read(raw, None, i, missing, &mut receipt).1;
    }
    let mut threads = Vec::new();
    for one in each::<ThreadSaid>(&answer, "threads") {
        let (Ok(open), Ok(close)) = (endpoint(one.open), endpoint(one.close)) else {
            continue;
        };
        let opened = open.map(|spot| spots.quoted(&spot));
        let closed = close.map(|spot| spots.quoted(&spot));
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
        receipt,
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
    // 每一对现在算数的那句话。依据过时的不算：重问以后同样的话要照记。
    let text = |id: &ParagraphId| paragraphs.get(id).map(|one| one.1);
    let pair = |one: &str, other: &str| (one.min(other).to_owned(), one.max(other).to_owned());
    let mut done: BTreeMap<(String, String), Verdict> = rows(write)?
        .into_iter()
        .filter(|row| !row.revoked && !row.outdated(text))
        .filter(|row| !(row.by == DecidedBy::Editor && row.verdict == Verdict::Unsure))
        .map(|row| (pair(&row.first, &row.second), row.verdict))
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
        let pair = pair(&answer.first, &answer.second);
        if done.insert(pair, answer.verdict) == Some(answer.verdict) {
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
    /// 它说的是哪几章。说全书的空着。
    pub chapters: Vec<ChapterId>,
    /// 它引用的段落里改了或删了的。
    pub cited: Vec<ParagraphId>,
}

/// 一段的旧文和新文。新加的没有旧文，删掉的没有新文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ParagraphChange {
    pub paragraph: ParagraphId,
    pub before: Option<String>,
    pub after: Option<String>,
    /// 挪到别的章的：原来在哪一章、现在在哪一章。
    pub moved: Option<(ChapterId, ChapterId)>,
}

/// 新增或删掉的一章，排第几（从 1 数）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ListChange {
    pub chapter: ChapterId,
    /// 新增的没有。
    pub before: Option<u32>,
    /// 删掉的没有。
    pub after: Option<u32>,
}

/// 只发旧结论、改动段落的旧文新文、增删了哪几章和挪动前后的章序，不发没改的正文。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct UpdateQuestion {
    /// 交给 gate::Question::read 的决定性输入，不发给模型。
    #[serde(skip)]
    pub read: Vec<Input>,
    pub items: Vec<UpdateItem>,
    pub changes: Vec<ParagraphChange>,
    pub listed: Vec<ListChange>,
    pub order: Vec<ChapterOrder>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    /// 一层一张：章条目和发现、全书层、全书判断各自从自己的起点算，改动和章序不混在一起。没有可问的那层
    /// 没有；都没有就不问。
    pub ask: Vec<UpdateQuestion>,
    /// 照旧。
    pub keep: Vec<u64>,
    /// 凭的事实或别的输入变了，或要更新却挑不出可发的改动：标待复核。
    pub review: Vec<u64>,
    /// 自己已经作废的，从头问。
    pub redo: Vec<u64>,
}

/// 一段在哪一章、写的什么。
type Placed<'t> = HashMap<ParagraphId, (ChapterId, &'t str)>;

fn placed<'t>(book: &[Chapter<'t>]) -> Placed<'t> {
    book.iter()
        .flat_map(|chapter| {
            let paragraphs = chapter.paragraphs.iter();
            paragraphs.map(move |one| (one.id, (chapter.id, one.text)))
        })
        .collect()
}

/// 一段改动，连同它前后在哪一章。
struct Change {
    said: ParagraphChange,
    chapters: [Option<ChapterId>; 2],
}

/// 现稿和一个起点差在哪里。
struct Since<'t> {
    old: Placed<'t>,
    /// 改了字的和换了章的，按现稿先后，删掉的跟在后面。
    changes: Vec<Change>,
    listed: Vec<ListChange>,
    /// 层级没变、还是那几段那些字的章，至多章内换了先后。
    still: BTreeSet<ChapterId>,
    /// 全书的章一个不多一个不少，而且都在 `still` 里。
    all_still: bool,
}

fn since<'t>(before: &[Chapter<'t>], after: &[Chapter<'t>]) -> Since<'t> {
    let (old, new) = (placed(before), placed(after));
    let mut seen = BTreeSet::new();
    let ids = after.iter().chain(before).flat_map(|one| &one.paragraphs);
    let changes = ids
        .filter(|one| seen.insert(one.id))
        .filter_map(|one| {
            let (was, is) = (old.get(&one.id), new.get(&one.id));
            let text = |side: Option<&(ChapterId, &str)>| side.map(|one| one.1.to_owned());
            let moved = was
                .zip(is)
                .map(|(was, is)| (was.0, is.0))
                .filter(|(was, is)| was != is);
            let said = ParagraphChange {
                paragraph: one.id,
                before: text(was),
                after: text(is),
                moved,
            };
            let chapters = [was.map(|side| side.0), is.map(|side| side.0)];
            (said.before != said.after || moved.is_some()).then_some(Change { said, chapters })
        })
        .collect();
    let places = |book: &[Chapter]| {
        let numbered = (1..).zip(book);
        numbered
            .map(|(at, one)| (one.id, at))
            .collect::<BTreeMap<ChapterId, u32>>()
    };
    let (was, is) = (places(before), places(after));
    let all: BTreeSet<&ChapterId> = was.keys().chain(is.keys()).collect();
    let listed = all
        .into_iter()
        .map(|id| ListChange {
            chapter: *id,
            before: was.get(id).copied(),
            after: is.get(id).copied(),
        })
        .filter(|one| one.before.is_none() || one.after.is_none())
        .collect();
    let held = |book: &[Chapter<'t>]| {
        let chapters = book.iter().map(|one| {
            let paragraphs = one.paragraphs.iter();
            let mut paragraphs: Vec<(ParagraphId, &str)> =
                paragraphs.map(|one| (one.id, one.text)).collect();
            paragraphs.sort_unstable();
            (one.id, (one.level, paragraphs))
        });
        chapters.collect::<BTreeMap<_, _>>()
    };
    let (was, is) = (held(before), held(after));
    let still: BTreeSet<ChapterId> = is
        .iter()
        .filter(|(id, one)| was.get(id) == Some(one))
        .map(|one| *one.0)
        .collect();
    Since {
        old,
        changes,
        listed,
        all_still: still.len() == is.len() && was.len() == is.len(),
        still,
    }
}

/// `judged` 是 [`assess`](crate::assess) 给的去留，`texts` 是各条旧结论的话。`baselines` 和判去留时用的是
/// 同一份：每一种结论的改动从它那一层的起点算。
///
/// `changed` 是各条旧结论整份输入表里变了的决定性输入（[`changed_inputs`](crate::changed_inputs) 的结果，按
/// `key`）。正文段落的改动由 [`assess`](crate::assess) 判过了；别的变了而问题里带不出来的，标待复核。
pub fn plan_update(
    conclusions: &[Conclusion],
    texts: &BTreeMap<u64, String>,
    judged: &[Judged],
    baselines: &Baselines,
    after: &[Chapter],
    changed: &BTreeMap<u64, Vec<(InputKind, String)>>,
) -> Plan {
    let entries = since(baselines.updated, after);
    let layer = since(baselines.layer_updated, after);
    let judgment = since(baselines.judgment_updated, after);
    let now = placed(after);

    let mut plan = Plan {
        ask: Vec::new(),
        keep: Vec::new(),
        review: Vec::new(),
        redo: Vec::new(),
    };
    // 章一级、全书层、全书判断。
    let mut asks: [UpdateQuestion; 3] = Default::default();
    for judged in judged {
        let Some(one) = conclusions.iter().find(|one| one.key == judged.key) else {
            continue;
        };
        let moved = changed.get(&one.key).map(Vec::as_slice).unwrap_or_default();
        // 除了正文段落和 `carried` 以外还有别的输入变了。
        let beyond = |carried: &[InputKind]| {
            let mut kinds = moved.iter().map(|one| one.0);
            kinds.any(|kind| kind != InputKind::Paragraph && !carried.contains(&kind))
        };
        match judged.fate {
            Fate::Keep if beyond(&[]) => plan.review.push(one.key),
            Fate::Keep => plan.keep.push(one.key),
            Fate::Redo => plan.redo.push(one.key),
            Fate::Update => {
                let (base, whole, ask) = match one.kind {
                    ConclusionKind::ChapterEntry | ConclusionKind::Finding => {
                        (&entries, false, &mut asks[0])
                    }
                    ConclusionKind::BookLayer => (&layer, true, &mut asks[1]),
                    ConclusionKind::Judgment => (&judgment, true, &mut asks[2]),
                };
                let because = |reason| judged.reasons.contains(&reason);
                let mut chapters: BTreeSet<ChapterId> = one.chapters.iter().copied().collect();
                let homes = one.paragraphs.iter().filter_map(|id| base.old.get(id));
                chapters.extend(homes.map(|side| side.0));

                // 当时没搜到的词，现在写着它的新段和改过的段不管在哪一章都带上。
                let terms: Vec<String> = one.not_found.iter().map(|term| folded(term)).collect();
                let has = |change: &Change| {
                    let text = change.said.after.as_ref();
                    text.filter(|_| change.said.before != change.said.after)
                        .is_some_and(|text| {
                            let text = folded(text);
                            terms.iter().any(|term| text.contains(term))
                        })
                };
                let found = because(Reason::NowFound);
                let touches = |change: &Change| {
                    let mut at = change.chapters.iter().flatten();
                    whole || at.any(|id| chapters.contains(id)) || found && has(change)
                };
                let scope: Vec<&Change> = base
                    .changes
                    .iter()
                    .filter(|change| touches(change))
                    .collect();
                let relisted = whole
                    && (because(Reason::ChapterList) || because(Reason::ChapterRemoved))
                    && !base.listed.is_empty();

                // 问题里带得出的：章序和章节清单，改动里写着的那个词。
                let mut carried = Vec::new();
                if relisted || !judged.order.is_empty() {
                    carried.push(InputKind::ChapterList);
                }
                if found {
                    carried.push(InputKind::NotFound);
                }
                // 事实变了的，问题里带不出新旧事实，模型答维持不能算核过；别的结果、标准这些也一样。
                if because(Reason::FactChanged)
                    || beyond(&carried)
                    || found && !scope.iter().any(|one| has(one))
                {
                    plan.review.push(one.key);
                    continue;
                }
                if scope.is_empty() && !relisted && judged.order.is_empty() {
                    // 只有同一章里挪了段的算照旧：和这一层的起点比，相关各章的段落、文字和层级都没变。
                    let moved = |reason: &Reason| {
                        matches!(reason, Reason::ChapterChanged | Reason::TextChanged)
                    };
                    let shuffled = match whole {
                        true => base.all_still,
                        false => chapters.iter().all(|id| base.still.contains(id)),
                    };
                    match shuffled && judged.reasons.iter().all(moved) {
                        true => plan.keep.push(one.key),
                        false => plan.review.push(one.key),
                    }
                    continue;
                }
                for change in scope {
                    if !ask.changes.contains(&change.said) {
                        ask.changes.push(change.said.clone());
                    }
                }
                if relisted {
                    for change in &base.listed {
                        if !ask.listed.contains(change) {
                            ask.listed.push(*change);
                        }
                    }
                }
                for moved in &judged.order {
                    if !ask.order.iter().any(|one| one.chapter == moved.chapter) {
                        ask.order.push(*moved);
                    }
                }
                let text = |id: &ParagraphId| base.old.get(id).map(|one| one.1);
                let cited = one.paragraphs.iter().copied();
                ask.items.push(UpdateItem {
                    key: one.key,
                    text: texts.get(&one.key).cloned().unwrap_or_default(),
                    chapters: if whole {
                        Vec::new()
                    } else {
                        chapters.iter().copied().collect()
                    },
                    cited: cited
                        .filter(|id| text(id) != now.get(id).map(|one| one.1))
                        .collect(),
                });
            }
        }
    }
    for mut ask in asks {
        if !ask.items.is_empty() {
            ask.order.sort_by_key(|one| one.after);
            if !ask.order.is_empty() || !ask.listed.is_empty() {
                ask.read.push(crate::chapter_list_input(after));
            }
            plan.ask.push(ask);
        }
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
