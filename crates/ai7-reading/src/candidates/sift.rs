//! 收尾：和模型提的合并，和以前出过的对上，排先后，分批，看数目对不对劲。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use ai7_protocol::{ids::ParagraphId, work::archive::Place};

use super::{
    Alarm, Candidate, Item, Kept, Known, Reason, Report, Rule, Tier, Unchecked,
    ledger::{Draft, Ledger},
    table::{Table, tag},
    tuning::*,
};

/// 定了键的一条，和认它要用的几样。
struct Sifted {
    candidate: Candidate,
    side: Option<usize>,
    /// 挂出来的那一头各是什么。
    own: Vec<String>,
}

pub(super) fn finish(table: &Table, ledger: Ledger) -> Report {
    let Ledger {
        drafts,
        sides,
        mut unchecked,
        unfinished,
        ..
    } = ledger;
    for (at, entry) in table.entries.iter().enumerate() {
        if entry
            .fact()
            .is_some_and(|fact| WITHOUT_RULE.contains(&fact.attribute))
        {
            unchecked
                .entry((Rule::Other, Reason::NoRule))
                .or_default()
                .insert(at);
        }
    }
    let mut unchecked: BTreeMap<(Rule, Reason), Vec<Item>> = unchecked
        .into_iter()
        .map(|(why, all)| {
            (
                why,
                all.into_iter().map(|at| table.entries[at].item).collect(),
            )
        })
        .collect();
    let alarms = alarms(table, &drafts);
    let mut found = keyed(table, drafts);
    for lone in take_in(table, &sides, &mut found) {
        let why = (table.input.proposals[lone].rule, Reason::OneEnd);
        unchecked.entry(why).or_default().push(Item::Proposal(lone));
    }
    tell_apart(&mut found);
    let gone = recall(table, &sides, &mut found);
    let mut candidates: Vec<Candidate> = found.into_iter().map(|one| one.candidate).collect();
    sort(table, &mut candidates);
    let batches = batches(table, &candidates);
    Report {
        candidates,
        batches,
        unchecked: unchecked
            .into_iter()
            .map(|((rule, reason), items)| Unchecked {
                rule,
                reason,
                items,
            })
            .collect(),
        alarms,
        unfinished: unfinished.into_iter().collect(),
        gone,
    }
}

/// 只看程序自己对出来的：模型提多提少和归一没有关系。
fn alarms(table: &Table, drafts: &[Draft]) -> Vec<Alarm> {
    let total = drafts.len();
    if total < JUDGE_FROM {
        return Vec::new();
    }
    let mut counts: BTreeMap<Rule, usize> = BTreeMap::new();
    for draft in drafts {
        *counts.entry(draft.rule).or_default() += 1;
    }
    let mut alarms: Vec<Alarm> = counts
        .into_iter()
        .filter(|(_, count)| count * 2 >= total)
        .map(|(rule, count)| Alarm::OneRule { rule, count, total })
        .collect();
    let chars: usize = table
        .input
        .chapters
        .iter()
        .flat_map(|chapter| &chapter.paragraphs)
        .map(|one| one.1)
        .sum();
    let expected = chars * EXPECTED_PER_100K_CHARS / 100_000;
    // 没给稿子多长时，说不上预计多少条。
    if chars > 0 && total * 100_000 > chars * EXPECTED_PER_100K_CHARS * TOO_MANY_TIMES {
        alarms.push(Alarm::TooMany { total, expected });
    }
    alarms
}

fn keyed(table: &Table, drafts: Vec<Draft>) -> Vec<Sifted> {
    let mut found = Vec::with_capacity(drafts.len());
    for draft in drafts {
        let key = tag(&format!("{:?}|{:?}|{}", draft.rule, draft.tier, draft.key));
        let mut items = draft.items;
        let mut against = draft.against;
        items.sort_unstable();
        items.dedup();
        against.sort_unstable();
        against.dedup();
        against.retain(|at| items.binary_search(at).is_err());
        let tags = |all: &[usize]| {
            all.iter()
                .map(|&at| table.entries[at].tag.clone())
                .collect::<Vec<_>>()
        };
        let own = tags(&items);
        let mut ends = own.clone();
        ends.extend(tags(&against));
        let mut places: Vec<Place> = Vec::new();
        let mut placed = HashSet::new();
        let mut unplaced = 0;
        for &at in items.iter().chain(&against) {
            match table.entries[at].place() {
                Some(place) if placed.insert(place) => places.push(place.clone()),
                Some(_) => {}
                None => unplaced += 1,
            }
        }
        let original = |all: &[usize]| all.iter().map(|&at| table.entries[at].item).collect();
        found.push(Sifted {
            candidate: Candidate {
                key,
                rule: draft.rule,
                tier: draft.tier,
                items: original(&items),
                against: original(&against),
                proposals: Vec::new(),
                places,
                unplaced,
                note: draft.note,
                kept: draft.kept.into_iter().collect(),
                ends,
                known: false,
                changed: false,
            },
            side: draft.side,
            own,
        });
    }
    found
}

fn overlap(one: &Place, other: &Place) -> bool {
    let empty = one.start == one.end || other.start == other.end;
    let crossed = one.start < other.end && other.start < one.end;
    let inside = empty && one.start <= other.end && other.start <= one.end;
    one.paragraph == other.paragraph && (crossed || inside)
}

/// 每一头站在哪几条候选里：挂出来的那一头，还是参照那一边。
struct Seats<'a> {
    own: HashMap<&'a str, Vec<usize>>,
    /// 参照那一边：直接写在候选里的，和同一边的别的事实。
    beside: HashMap<&'a str, HashSet<usize>>,
    grouped: HashMap<&'a str, HashSet<usize>>,
}

impl<'a> Seats<'a> {
    fn new(table: &'a Table, sides: &[Vec<usize>], found: &'a [Sifted]) -> Self {
        let mut own: HashMap<&str, Vec<usize>> = HashMap::new();
        let mut beside: HashMap<&str, HashSet<usize>> = HashMap::new();
        let mut used = BTreeSet::new();
        for (at, one) in found.iter().enumerate() {
            for tag in &one.own {
                own.entry(tag).or_default().push(at);
            }
            for tag in &one.candidate.ends[one.own.len()..] {
                beside.entry(tag).or_default().insert(at);
            }
            used.extend(one.side);
        }
        let mut grouped: HashMap<&str, HashSet<usize>> = HashMap::new();
        for side in used {
            for &member in &sides[side] {
                grouped
                    .entry(&table.entries[member].tag)
                    .or_default()
                    .insert(side);
            }
        }
        Self {
            own,
            beside,
            grouped,
        }
    }

    /// 这一头在不在这条候选的参照那一边。
    fn stands(&self, tag: &str, at: usize, side: Option<usize>) -> bool {
        self.beside.get(tag).is_some_and(|all| all.contains(&at))
            || side.is_some_and(|side| self.grouped.get(tag).is_some_and(|all| all.contains(&side)))
    }

    /// 两头都落在同一条候选里的是哪些：至少一头是挂出来的，另一头也在里面。
    /// 每一头可以对上几条事实。
    fn matching(&self, ends: &[Vec<&str>], found: &[Sifted]) -> Vec<usize> {
        let mut hits = BTreeSet::new();
        for (nth, end) in ends.iter().enumerate() {
            for tag in end {
                for &at in self.own.get(tag).into_iter().flatten() {
                    let inside = |tag: &&str| {
                        self.stands(tag, at, found[at].side)
                            || self.own.get(tag).is_some_and(|all| all.contains(&at))
                    };
                    let other = ends
                        .iter()
                        .enumerate()
                        .any(|(other, end)| other != nth && end.iter().any(inside));
                    if other {
                        hits.insert(at);
                    }
                }
            }
        }
        hits.into_iter().collect()
    }
}

/// 模型提的并进来：和程序对出来的说的是同一处的只留一条，剩下的自成一条。给出只有一头的那些。
fn take_in(table: &Table, sides: &[Vec<usize>], found: &mut Vec<Sifted>) -> Vec<usize> {
    let mut near: HashMap<ParagraphId, Vec<usize>> = HashMap::new();
    if !table.input.proposals.is_empty() {
        for (at, entry) in table.entries.iter().enumerate() {
            if let Some(place) = entry.place() {
                near.entry(place.paragraph).or_default().push(at);
            }
        }
    }
    let mut lone = Vec::new();
    let mut joined: Vec<(usize, usize)> = Vec::new();
    let mut fresh: Vec<(Vec<&Place>, Vec<String>, usize)> = Vec::new();
    let seats = Seats::new(table, sides, found);
    // 换了先后结果不变：照内容排好再并。
    let mut order: Vec<usize> = (0..table.input.proposals.len()).collect();
    let content = |at: usize| {
        let one = &table.input.proposals[at];
        let mut ends: Vec<_> = one
            .ends
            .iter()
            .map(|end| (end.paragraph, end.start, end.end))
            .collect();
        ends.sort_unstable();
        (one.rule, ends, one.reason.as_str())
    };
    order.sort_by_cached_key(|&at| content(at));
    for at in order {
        let proposal = &table.input.proposals[at];
        let mut ends: Vec<&Place> = Vec::new();
        for end in &proposal.ends {
            if !ends.iter().any(|known| overlap(known, end)) {
                ends.push(end);
            }
        }
        ends.sort_by_key(|end| {
            (
                table.paragraphs.get(&end.paragraph),
                end.paragraph,
                end.start,
            )
        });
        if ends.len() < 2 {
            lone.push(at);
            continue;
        }
        let hits: Vec<Vec<&str>> = ends
            .iter()
            .map(|end| {
                let all = near
                    .get(&end.paragraph)
                    .into_iter()
                    .flatten()
                    .map(|&at| &table.entries[at]);
                let hit =
                    all.filter(|entry| entry.place().is_some_and(|place| overlap(place, end)));
                hit.map(|entry| entry.tag.as_str()).collect()
            })
            .collect();
        let same = seats.matching(&hits, found);
        // 同样两处，优先并进同一条规则的。
        let best = same
            .iter()
            .find(|&&one| found[one].candidate.rule == proposal.rule)
            .or(same.first());
        if let Some(&best) = best {
            joined.push((best, at));
            continue;
        }
        let tags = ends
            .iter()
            .zip(&hits)
            .map(|(end, hit)| match hit.iter().min() {
                Some(tag) => (*tag).to_owned(),
                None => tag(&format!("{}|{}|{}", end.paragraph, end.start, end.end)),
            });
        let tags = tags.collect();
        fresh.push((ends, tags, at));
    }
    lone.sort_unstable();
    for (one, at) in joined {
        let candidate = &mut found[one].candidate;
        candidate.proposals.push(at);
        for end in &table.input.proposals[at].ends {
            if !candidate.places.iter().any(|place| overlap(place, end)) {
                candidate.places.push(end.clone());
            }
        }
    }
    group(table, fresh, found);
    lone
}

/// 模型自己提了几遍的同一处并成一条。
fn group(table: &Table, fresh: Vec<(Vec<&Place>, Vec<String>, usize)>, found: &mut Vec<Sifted>) {
    let mut buckets: HashMap<(Rule, Vec<ParagraphId>), Vec<usize>> = HashMap::new();
    for (ends, tags, at) in fresh {
        let proposal = &table.input.proposals[at];
        let mut paragraphs: Vec<ParagraphId> = ends.iter().map(|end| end.paragraph).collect();
        paragraphs.sort_unstable();
        paragraphs.dedup();
        let bucket = buckets.entry((proposal.rule, paragraphs)).or_default();
        let same = bucket.iter().copied().find(|&one| {
            let places = &found[one].candidate.places;
            ends.iter()
                .all(|end| places.iter().any(|place| overlap(place, end)))
        });
        if let Some(same) = same {
            found[same].candidate.proposals.push(at);
            continue;
        }
        bucket.push(found.len());
        let mut sorted = tags.clone();
        sorted.sort_unstable();
        found.push(Sifted {
            candidate: Candidate {
                key: tag(&format!("读稿|{:?}|{}", proposal.rule, sorted.join("|"))),
                rule: proposal.rule,
                tier: Tier::Narrated,
                items: Vec::new(),
                against: Vec::new(),
                proposals: vec![at],
                places: ends.into_iter().cloned().collect(),
                unplaced: 0,
                note: proposal.reason.clone(),
                kept: Vec::new(),
                ends: tags.clone(),
                known: false,
                changed: false,
            },
            side: None,
            own: tags,
        });
    }
}

/// 同名的两个人出了一模一样的一条，键也一样：从第二个起加上序号。
fn tell_apart(found: &mut [Sifted]) {
    let mut used: HashMap<String, usize> = HashMap::new();
    for one in found {
        let count = used.entry(one.candidate.key.clone()).or_default();
        *count += 1;
        if *count > 1 {
            one.candidate.key = tag(&format!("{}|{count}", one.candidate.key));
        }
    }
}

/// 以前出过的还用原来的键。给出这次没有再出的那些。
fn recall(table: &Table, sides: &[Vec<usize>], found: &mut [Sifted]) -> Vec<String> {
    let mut known: Vec<&Known> = table.input.known.iter().collect();
    known.sort_by(|one, other| (&one.key, &one.ends).cmp(&(&other.key, &other.ends)));
    known.dedup_by(|one, other| one.key == other.key);
    let keys: HashMap<String, usize> = found
        .iter()
        .enumerate()
        .map(|(at, one)| (one.candidate.key.clone(), at))
        .collect();
    let mut taken: HashMap<usize, &Known> = HashMap::new();
    let mut left = Vec::new();
    for one in known {
        match keys.get(&one.key) {
            Some(&at) => {
                taken.insert(at, one);
            }
            None => left.push(one),
        }
    }
    let seats = Seats::new(table, sides, found);
    let mut gone = Vec::new();
    for one in left {
        // 参照和挂出来的颠倒过来了，说的还是这两头。
        let ends: Vec<Vec<&str>> = one.ends.iter().map(|end| vec![end.as_str()]).collect();
        let same = seats.matching(&ends, found);
        match same.into_iter().find(|at| !taken.contains_key(at)) {
            Some(at) => {
                taken.insert(at, one);
            }
            None => gone.push(one.key.clone()),
        }
    }
    let changed: Vec<(usize, String, bool)> = taken
        .iter()
        .map(|(&at, one)| {
            let ends: HashSet<&str> = one.ends.iter().map(String::as_str).collect();
            let new = found[at].own.iter().any(|tag| !ends.contains(tag.as_str()));
            let own: HashSet<&str> = found[at].own.iter().map(String::as_str).collect();
            let others = |tag: &&&str| !own.contains(**tag);
            let kept = ends
                .iter()
                .filter(others)
                .any(|tag| seats.stands(tag, at, found[at].side));
            let lost = !kept && !found[at].candidate.against.is_empty();
            (at, one.key.clone(), new || lost)
        })
        .collect();
    for (at, key, changed) in changed {
        let candidate = &mut found[at].candidate;
        candidate.key = key;
        candidate.known = true;
        candidate.changed = changed;
    }
    gone
}

/// 叙述对叙述的在前；两路都提了的在前；规则拿不太准的在后；再照规则和稿中先后。
fn sort(table: &Table, candidates: &mut [Candidate]) {
    candidates.sort_by_cached_key(|one| {
        let first = one.places.iter().map(|place| {
            let known = table.paragraphs.get(&place.paragraph).copied();
            (
                known.unwrap_or((usize::MAX, 0)),
                place.paragraph,
                place.start,
            )
        });
        let both = !one.items.is_empty() && !one.proposals.is_empty();
        let unsure = one.kept.iter().any(|kept| *kept != Kept::Told);
        (
            one.tier,
            !both,
            unsure,
            one.rule,
            first.min(),
            one.key.clone(),
        )
    });
}

/// 一批不超过几条、多少字；一条自己就超过的单独一批，不拆也不丢。
fn batches(table: &Table, candidates: &[Candidate]) -> Vec<std::ops::Range<usize>> {
    let mut batches = Vec::new();
    let (mut start, mut chars) = (0, 0);
    for (at, one) in candidates.iter().enumerate() {
        let more = original_chars(table, one);
        if at > start && (at - start == BATCH_CANDIDATES || chars + more > BATCH_CHARS) {
            batches.push(start..at);
            (start, chars) = (at, 0);
        }
        chars += more;
    }
    if start < candidates.len() {
        batches.push(start..candidates.len());
    }
    batches
}

/// 一条候选要取多少字的原文：每处带上前后几段，重复的只算一遍。
fn original_chars(table: &Table, candidate: &Candidate) -> usize {
    let mut windows = BTreeSet::new();
    let mut guessed = 0;
    for place in &candidate.places {
        match table.paragraphs.get(&place.paragraph) {
            Some(&(chapter, nth)) => {
                let last = table.input.chapters[chapter].paragraphs.len() - 1;
                let around =
                    nth.saturating_sub(CONTEXT_PARAGRAPHS)..=(nth + CONTEXT_PARAGRAPHS).min(last);
                windows.extend(around.map(|nth| (chapter, nth)));
            }
            None => guessed += GUESSED_PARAGRAPH_CHARS * (2 * CONTEXT_PARAGRAPHS + 1),
        }
    }
    let known: usize = windows
        .iter()
        .map(|&(chapter, nth)| table.input.chapters[chapter].paragraphs[nth].1)
        .sum();
    known + guessed
}
