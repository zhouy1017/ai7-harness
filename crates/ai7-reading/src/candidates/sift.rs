//! 收尾：和模型提的合并，和以前出过的对上，排先后，分批，看数目对不对劲。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use ai7_protocol::{ids::ParagraphId, work::archive::Place};

use super::{
    Alarm, Candidate, Item, Kept, Known, Reason, Report, Rule, Tier, Unchecked,
    ledger::{Draft, Ledger, Versus},
    table::{Table, tag},
    tuning::*,
};

/// 一条候选，和认它要用的几样。里面的数是在 [`Table::entries`] 里的序号。
struct Sifted {
    candidate: Candidate,
    person: Option<usize>,
    /// 挂出来的那一头。只有模型提的是空的。
    own: Vec<usize>,
    /// 拿来对照的那一头。
    beside: Vec<usize>,
    /// 参照那一边的全部事实，在哪几份名单里。
    side: Vec<usize>,
    /// 接不上的各回，各拿哪几条对照。
    versus: Vec<Versus>,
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
    let ground = Ground::new(table);
    for lone in take_in(&ground, &sides, &mut found) {
        let why = (table.input.proposals[lone].rule, Reason::OneEnd);
        unchecked.entry(why).or_default().push(Item::Proposal(lone));
    }
    let gone = recall(&ground, &sides, &mut found);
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
        let versus = || draft.versus.iter();
        let mut against: Vec<usize> = versus().flat_map(|one| &one.against).copied().collect();
        let mut side: Vec<usize> = versus().flat_map(|one| &one.side).copied().collect();
        side.sort_unstable();
        side.dedup();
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
        let ends = [vec![ruled(draft.rule)], tags(&items), tags(&against)].concat();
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
            person: draft.person,
            own: items,
            beside: against,
            side,
            versus: draft.versus,
        });
    }
    found
}

/// 程序照哪条规则对出来的，写在 [`Candidate::ends`] 的头一个。
fn ruled(rule: Rule) -> String {
    format!("规则|{rule:?}")
}

/// 哪一段的第几个字到第几个字。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Spot {
    paragraph: ParagraphId,
    start: u32,
    end: u32,
}

impl From<&Place> for Spot {
    fn from(place: &Place) -> Self {
        Self {
            paragraph: place.paragraph,
            start: place.start,
            end: place.end,
        }
    }
}

impl std::fmt::Display for Spot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}:{}-{}", self.paragraph, self.start, self.end)
    }
}

impl Spot {
    /// 模型圈的一处和事实的指纹一起存在 [`Candidate::ends`] 里，是一处位置的就读回来。
    fn read(end: &str) -> Option<Self> {
        let (paragraph, range) = end.rsplit_once(':')?;
        let (start, last) = range.split_once('-')?;
        Some(Self {
            paragraph: paragraph.parse().ok()?,
            start: start.parse().ok()?,
            end: last.parse().ok()?,
        })
    }

    fn overlaps(self, other: Self) -> bool {
        let empty = self.start == self.end || other.start == other.end;
        let crossed = self.start < other.end && other.start < self.end;
        let inside = empty && self.start <= other.end && other.start <= self.end;
        self.paragraph == other.paragraph && (crossed || inside)
    }
}

fn overlap(one: &Place, other: &Place) -> bool {
    Spot::from(one).overlaps(other.into())
}

/// 哪一段里有哪几条，哪个指纹是哪几条。
struct Ground<'t, 'a> {
    table: &'t Table<'a>,
    near: HashMap<ParagraphId, Vec<usize>>,
    tags: HashMap<&'t str, Vec<usize>>,
}

impl<'t, 'a> Ground<'t, 'a> {
    fn new(table: &'t Table<'a>) -> Self {
        let mut near: HashMap<ParagraphId, Vec<usize>> = HashMap::new();
        let mut tags: HashMap<&str, Vec<usize>> = HashMap::new();
        if !table.input.proposals.is_empty() || !table.input.known.is_empty() {
            for (at, entry) in table.entries.iter().enumerate() {
                if let Some(place) = entry.place() {
                    near.entry(place.paragraph).or_default().push(at);
                }
                tags.entry(&entry.tag).or_default().push(at);
            }
        }
        Self { table, near, tags }
    }

    fn spot(&self, at: usize) -> Option<Spot> {
        self.table.entries[at].place().map(Spot::from)
    }

    /// 这一处压着哪几条。
    fn under(&self, spot: Spot) -> Vec<usize> {
        let near = self.near.get(&spot.paragraph).into_iter().flatten();
        let crossed = |at: &usize| self.spot(*at).is_some_and(|own| own.overlaps(spot));
        near.copied().filter(crossed).collect()
    }
}

/// 每条事实站在哪几条候选里：挂出来的那一头，还是参照那一边。
struct Seats {
    own: HashMap<usize, Vec<usize>>,
    /// 参照那一边：直接写在候选里的，和同一边的别的事实。
    beside: HashMap<usize, HashSet<usize>>,
    grouped: HashMap<usize, HashSet<usize>>,
}

impl Seats {
    fn new(sides: &[Vec<usize>], found: &[Sifted]) -> Self {
        let mut own: HashMap<usize, Vec<usize>> = HashMap::new();
        let mut beside: HashMap<usize, HashSet<usize>> = HashMap::new();
        let mut used = BTreeSet::new();
        for (at, one) in found.iter().enumerate() {
            for &item in &one.own {
                own.entry(item).or_default().push(at);
            }
            for &item in &one.beside {
                beside.entry(item).or_default().insert(at);
            }
            used.extend(&one.side);
        }
        let mut grouped: HashMap<usize, HashSet<usize>> = HashMap::new();
        for side in used {
            for &member in &sides[side] {
                grouped.entry(member).or_default().insert(side);
            }
        }
        Self {
            own,
            beside,
            grouped,
        }
    }

    fn hung(&self, item: usize, at: usize) -> bool {
        self.own.get(&item).is_some_and(|all| all.contains(&at))
    }

    /// 这一条在不在这条候选的参照那一边。
    fn stands(&self, item: usize, at: usize, side: &[usize]) -> bool {
        let grouped = self.grouped.get(&item);
        self.beside.get(&item).is_some_and(|all| all.contains(&at))
            || grouped.is_some_and(|all| side.iter().any(|side| all.contains(side)))
    }

    /// 两头都落在同一条候选里的是哪些：至少一头是挂出来的，另一头也在里面、又不是同一条。
    /// 每一头可以对上几条事实。
    fn matching(&self, ends: &[Vec<usize>], found: &[Sifted]) -> Vec<usize> {
        let mut hits = BTreeSet::new();
        for (nth, end) in ends.iter().enumerate() {
            for item in end {
                for &at in self.own.get(item).into_iter().flatten() {
                    let inside = |one: &usize| {
                        one != item
                            && (self.stands(*one, at, &found[at].side) || self.hung(*one, at))
                    };
                    let mut others = ends.iter().enumerate();
                    if others.any(|(other, end)| other != nth && end.iter().any(inside)) {
                        hits.insert(at);
                    }
                }
            }
        }
        hits.into_iter().collect()
    }
}

/// 模型提的并进来：和程序对出来的说的是同一处的只留一条，剩下的自成一条。给出只有一头的那些。
fn take_in(ground: &Ground, sides: &[Vec<usize>], found: &mut Vec<Sifted>) -> Vec<usize> {
    let table = ground.table;
    let mut lone = Vec::new();
    let mut joined: Vec<(usize, usize)> = Vec::new();
    let mut fresh: Vec<(Vec<&Place>, usize)> = Vec::new();
    let seats = Seats::new(sides, found);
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
        let hits: Vec<Vec<usize>> = ends.iter().map(|&end| ground.under(end.into())).collect();
        let same = seats.matching(&hits, found);
        // 同样两处，优先并进同一条规则的。
        let best = same
            .iter()
            .find(|&&one| found[one].candidate.rule == proposal.rule)
            .or(same.first());
        if let Some(&best) = best {
            joined.push((best, at));
        } else {
            fresh.push((ends, at));
        }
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
    // 模型圈的地方也存下来：事实重读没了，靠它还认得出。
    for one in found {
        for &at in &one.candidate.proposals {
            for end in &table.input.proposals[at].ends {
                let end = Spot::from(end).to_string();
                if !one.candidate.ends.contains(&end) {
                    one.candidate.ends.push(end);
                }
            }
        }
    }
    lone
}

/// 模型自己提了几遍的同一处并成一条。
///
/// 键只照它圈的地方算。压着哪几条事实不写进键里：那句话里多记一条不相干的，键不该变。
fn group(table: &Table, fresh: Vec<(Vec<&Place>, usize)>, found: &mut Vec<Sifted>) {
    let mut buckets: HashMap<(Rule, Vec<ParagraphId>), Vec<usize>> = HashMap::new();
    for (ends, at) in fresh {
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
        let spots: Vec<String> = ends
            .iter()
            .map(|&end| Spot::from(end).to_string())
            .collect();
        let mut sorted = spots.clone();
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
                ends: spots,
                known: false,
                changed: false,
            },
            person: None,
            own: Vec::new(),
            beside: Vec::new(),
            side: Vec::new(),
            versus: Vec::new(),
        });
    }
}

/// 存着的一条的一头，现在是哪几条事实、在哪几处。
#[derive(Default)]
struct End {
    items: Vec<usize>,
    spots: Vec<Spot>,
}

/// 存着的一条。
struct Old<'k> {
    key: &'k str,
    /// 各条的指纹，和照哪条规则出的。
    tags: HashSet<&'k str>,
    /// 模型圈过的各处。
    circled: Vec<Spot>,
    /// 照指纹认出来的各是哪几条事实。
    exact: Vec<Vec<usize>>,
    /// 指纹、圈过的地方都算上，挨在一起的是一头。
    ends: Vec<End>,
}

impl<'k> Old<'k> {
    fn new(ground: &Ground, known: &'k Known) -> Self {
        let mut tags = HashSet::new();
        let mut circled = Vec::new();
        let mut ends: Vec<End> = Vec::new();
        for end in &known.ends {
            let Some(spot) = Spot::read(end) else {
                tags.insert(end.as_str());
                continue;
            };
            circled.push(spot);
            let near = |one: &End| one.spots.iter().any(|one| one.overlaps(spot));
            let at = ends.iter().position(near).unwrap_or(ends.len());
            if at == ends.len() {
                ends.push(End::default());
            }
            ends[at].spots.push(spot);
        }
        for end in &mut ends {
            let all = end.spots.iter().flat_map(|&spot| ground.under(spot));
            end.items = all.collect::<BTreeSet<_>>().into_iter().collect();
        }
        let exact: Vec<Vec<usize>> = known
            .ends
            .iter()
            .filter_map(|end| ground.tags.get(end.as_str()).cloned())
            .collect();
        for items in &exact {
            let spots = items.iter().filter_map(|&at| ground.spot(at));
            let inside = |one: &&mut End| items.iter().any(|at| one.items.contains(at));
            match ends.iter_mut().find(inside) {
                Some(end) => end.spots.extend(spots),
                None => ends.push(End {
                    spots: spots.collect(),
                    items: items.clone(),
                }),
            }
        }
        Self {
            key: &known.key,
            tags,
            circled,
            exact,
            ends,
        }
    }

    /// 两回都是程序对出来的，得是同一条规则：先后对不上的处置过，不等于生死对不上的也处置过。
    /// 模型不照规则提，和哪条规则的都认。
    fn same_rule(&self, one: &Sifted) -> bool {
        let program = self.tags.iter().any(|tag| tag.starts_with("规则|"));
        let same = self.tags.contains(ruled(one.candidate.rule).as_str());
        !program || one.own.is_empty() || same
    }

    fn items(&self) -> impl Iterator<Item = usize> {
        self.ends.iter().flat_map(|end| &end.items).copied()
    }

    /// 只有模型提的那条，圈的几处里有两处在这条的两头上。
    fn holds(&self, places: &[Place]) -> bool {
        let on = |end: &End, place: &Place| {
            let mut spots = end.spots.iter();
            spots.any(|one| one.overlaps(place.into()))
        };
        let covered = places
            .iter()
            .filter(|place| self.ends.iter().any(|end| on(end, place)));
        let used = self
            .ends
            .iter()
            .filter(|end| places.iter().any(|place| on(end, place)));
        covered.count() > 1 && used.count() > 1
    }

    /// 添了新的位置，或者有一回接不上是以前没见过的：和它站在一边的，以前一条都不在里面。
    fn changed(&self, ground: &Ground, seats: &Seats, at: usize, one: &Sifted) -> bool {
        if one.own.is_empty() {
            let known = |place: &Place| {
                let mut spots = self.ends.iter().flat_map(|end| &end.spots);
                spots.any(|one| one.overlaps(place.into()))
            };
            return !one.candidate.places.iter().all(known);
        }
        let known = |&item: &usize| {
            let spot = ground.spot(item);
            let circled = |spot: Spot| self.circled.iter().any(|one| one.overlaps(spot));
            self.tags.contains(ground.table.entries[item].tag.as_str()) || spot.is_some_and(circled)
        };
        let seen: HashSet<usize> = self.items().filter(|&item| !seats.hung(item, at)).collect();
        let grouped = seen.iter().filter_map(|item| seats.grouped.get(item));
        let sides: HashSet<usize> = grouped.flatten().copied().collect();
        let fresh = |one: &Versus| {
            let mut against = one.against.iter().filter(|&&item| !seats.hung(item, at));
            against.clone().next().is_some()
                && !against.any(|item| seen.contains(item))
                && !one.side.iter().any(|side| sides.contains(side))
        };
        !one.own.iter().all(known) || one.versus.iter().any(fresh)
    }
}

/// 以前出过的还用原来的键，别的各给一个没用过的。给出这次没有再出的那些。
///
/// 同名的两个人会算出一样的键，所以不能见键就认：先看两头还是不是那几条事实、那几处原文。
fn recall(ground: &Ground, sides: &[Vec<usize>], found: &mut [Sifted]) -> Vec<String> {
    let mut known: Vec<&Known> = ground.table.input.known.iter().collect();
    known.sort_by(|one, other| (&one.key, &one.ends).cmp(&(&other.key, &other.ends)));
    known.dedup_by(|one, other| one.key == other.key);
    let old: Vec<Old> = known.iter().map(|one| Old::new(ground, one)).collect();
    let keys: HashMap<&str, usize> = old
        .iter()
        .enumerate()
        .map(|(nth, one)| (one.key, nth))
        .collect();
    let mut families: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (at, one) in found.iter().enumerate() {
        let family = families.entry(one.candidate.key.clone()).or_default();
        family.push(at);
    }
    // 存着的哪一条是哪几条候选本来的键，或者那个键加了序号。
    let mut kin: HashMap<usize, &[usize]> = HashMap::new();
    for (base, family) in &families {
        let family = family.as_slice();
        kin.extend(keys.get(base.as_str()).map(|&nth| (nth, family)));
        let mut misses = 0;
        for count in 2.. {
            match keys.get(numbered(base, count).as_str()) {
                Some(&nth) => {
                    kin.insert(nth, family);
                }
                None => misses += 1,
            }
            // 序号是挨着给的，隔了这么多没有，后面也不会有。
            if misses > family.len() {
                break;
            }
        }
    }
    let seats = Seats::new(sides, found);
    // 只有模型提的那些，圈的各处在哪一段。
    let mut circled: HashMap<ParagraphId, BTreeSet<usize>> = HashMap::new();
    // 叫这个名字的有哪几个人。
    let mut names: HashMap<&str, HashSet<usize>> = HashMap::new();
    if !old.is_empty() {
        for (at, one) in found.iter().enumerate().filter(|one| one.1.own.is_empty()) {
            for place in &one.candidate.places {
                circled.entry(place.paragraph).or_default().insert(at);
            }
        }
        for entry in &ground.table.entries {
            if let Some(fact) = entry.fact() {
                names.entry(&fact.subject).or_default().extend(&entry.who);
            }
        }
    }
    // 两头的原文都重写过、一条旧的都认不出：只有一个人叫这个名字，才敢说还是他。
    let alone = |old: &Old, at: usize| {
        let Some(person) = found[at].person else {
            return false;
        };
        let entries = &ground.table.entries;
        let mut left = old.items().peekable();
        if left.peek().is_some() {
            return left.all(|item| entries[item].who.contains(&person));
        }
        let own = found[at].own.iter().chain(&found[at].beside);
        let mut subjects = own.filter_map(|&item| entries[item].fact());
        subjects.all(|fact| names[fact.subject.as_str()].len() == 1)
    };
    // 一遍比一遍宽：前面几遍认定了的，后面不再动。
    let look = |pass: usize, nth: usize| -> Vec<usize> {
        let one = &old[nth];
        let all = kin.get(&nth).copied().unwrap_or_default();
        let family = all.iter().copied();
        match pass {
            // 键没变，挂出来的还是那几条；对照的还是那几条；模型圈的还是那几处。
            // 同名的人可能很多，从事实找到候选，不把同名的全翻一遍。
            0 => {
                let hung = one.items().filter_map(|item| seats.own.get(&item));
                let hung: BTreeSet<usize> = hung.flatten().copied().collect();
                let same = |at: &usize| all.binary_search(at).is_ok();
                hung.into_iter().filter(same).collect()
            }
            1 => family
                .filter(|&at| {
                    let side = &found[at].side;
                    one.items().any(|item| seats.stands(item, at, side))
                })
                .collect(),
            2 => family.filter(|&at| found[at].own.is_empty()).collect(),
            // 参照和挂出来的颠倒过来了，说的还是这两头。
            3 => {
                let same = seats.matching(&one.exact, found).into_iter();
                same.filter(|&at| one.same_rule(&found[at])).collect()
            }
            // 程序和模型换了一路提，圈的还是这两头。
            4 => {
                let ends: Vec<Vec<usize>> = one.ends.iter().map(|end| end.items.clone()).collect();
                let spots = one.ends.iter().flat_map(|end| &end.spots);
                let near = spots.filter_map(|spot| circled.get(&spot.paragraph));
                let near: BTreeSet<usize> = near.flatten().copied().collect();
                let same = |at: &usize| one.holds(&found[*at].candidate.places);
                let mut all = seats.matching(&ends, found);
                all.extend(near.into_iter().filter(same));
                all.retain(|&at| one.same_rule(&found[at]));
                all
            }
            _ => family.filter(|&at| alone(one, at)).collect(),
        }
    };
    let mut owner: Vec<Option<usize>> = vec![None; old.len()];
    let mut taken: BTreeMap<usize, usize> = BTreeMap::new();
    for pass in 0..=5 {
        for (nth, owner) in owner.iter_mut().enumerate() {
            if owner.is_none()
                && let Some(at) = look(pass, nth)
                    .into_iter()
                    .find(|at| !taken.contains_key(at))
            {
                *owner = Some(at);
                taken.insert(at, nth);
            }
        }
    }
    let lost = old.iter().zip(&owner).filter(|one| one.1.is_none());
    let gone = lost.map(|one| one.0.key.to_owned()).collect();
    let changed: Vec<bool> = found
        .iter()
        .enumerate()
        .map(|(at, one)| {
            let old = taken.get(&at).map(|&nth| &old[nth]);
            old.is_some_and(|old| old.changed(ground, &seats, at, one))
        })
        .collect();
    // 每个本来的键用到第几号了，免得同名的人多时每个都从头找。
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut used: HashSet<String> = old.iter().map(|one| one.key.to_owned()).collect();
    for (at, one) in found.iter_mut().enumerate() {
        let candidate = &mut one.candidate;
        if let Some(&nth) = taken.get(&at) {
            candidate.key = old[nth].key.to_owned();
            candidate.known = true;
            candidate.changed = changed[at];
            continue;
        }
        // 同名的两个人出了一模一样的一条，键也一样：从第二个起加上序号。
        let base = candidate.key.clone();
        let count = counts.entry(base.clone()).or_insert(1);
        while !used.insert(candidate.key.clone()) {
            *count += 1;
            candidate.key = numbered(&base, *count);
        }
    }
    gone
}

fn numbered(key: &str, count: usize) -> String {
    tag(&format!("{key}|{count}"))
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
