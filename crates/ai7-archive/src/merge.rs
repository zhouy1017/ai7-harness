//! 人物归并（落地约定 A12）。
//!
//! 结果只由传进来的记录、事实和决定算出，撤掉一条决定重算，就和从没有过它一样。
//! 拿不准就不合。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::{
    Attribute, Candidate, DecidedBy, Fact, Mention, MentionKey, MergeDecision, Person, Resolution,
    Verdict, Why,
    names::{NameKind, classify},
    tuning::MAX_SAME_SURNAME,
};

/// 记录在 `mentions` 里的序号对，小的在前。
type Pairs = BTreeSet<(usize, usize)>;

fn ordered(one: usize, other: usize) -> (usize, usize) {
    (one.min(other), one.max(other))
}

/// 一个记录身上定得住身份的叙述事实。
type Identity = BTreeSet<(Attribute, String)>;

/// 两边都说了同一项、说的没有一个相同。
fn conflict(one: &Identity, other: &Identity) -> bool {
    one.iter().any(|(attribute, _)| {
        let values = |all: &Identity| -> BTreeSet<String> {
            let same = all.iter().filter(|(a, _)| a == attribute);
            same.map(|(_, value)| value.clone()).collect()
        };
        let (mine, theirs) = (values(one), values(other));
        !theirs.is_empty() && mine.is_disjoint(&theirs)
    })
}

struct Clusters {
    of: Vec<usize>,
    members: Vec<Vec<usize>>,
}

impl Clusters {
    fn new(count: usize) -> Self {
        Self {
            of: (0..count).collect(),
            members: (0..count).map(|one| vec![one]).collect(),
        }
    }

    /// 两簇之间没有任何“不能合”才并，防止甲等于乙、乙等于丙串出甲等于丙。
    fn join(&mut self, one: usize, other: usize, barred: impl Fn(usize, usize) -> bool) -> bool {
        let (keep, drop) = ordered(self.of[one], self.of[other]);
        if keep == drop {
            return false;
        }
        let clash = self.members[keep]
            .iter()
            .any(|&a| self.members[drop].iter().any(|&b| barred(a, b)));
        if clash {
            return false;
        }
        let moved = std::mem::take(&mut self.members[drop]);
        moved.iter().for_each(|&at| self.of[at] = keep);
        self.members[keep].extend(moved);
        self.members[keep].sort_unstable();
        true
    }
}

/// 归并。`mentions` 按书中先后排列；`together` 是同一场事件或对话里作为不同的人同时出现的几组记录。
pub fn resolve(
    mentions: &[Mention],
    facts: &[Fact],
    together: &[Vec<MentionKey>],
    decisions: &[MergeDecision],
) -> Resolution {
    let places: HashMap<MentionKey, usize> =
        (0..).zip(mentions).map(|(at, one)| (one.key, at)).collect();
    let pair_of = |a: &MentionKey, b: &MentionKey| Some(ordered(*places.get(a)?, *places.get(b)?));

    let mut identities = vec![Identity::new(); mentions.len()];
    for fact in facts.iter().filter(|fact| fact.is_narrated()) {
        let decisive = matches!(
            fact.attribute,
            Attribute::Birth | Attribute::Origin | Attribute::Role
        );
        if let (true, Some(&at)) = (decisive, places.get(&fact.mention)) {
            let value = fact.normalized.as_ref().unwrap_or(&fact.value);
            identities[at].insert((fact.attribute, value.clone()));
        }
    }

    // 编辑对同一对以最后一次为准。
    let mut editor: BTreeMap<(usize, usize), Verdict> = BTreeMap::new();
    let (mut barred, mut model_barred, mut model_same) = (Pairs::new(), Pairs::new(), Vec::new());
    let (mut recorded, mut program_same) = (Pairs::new(), Vec::new());
    for decision in decisions {
        let Some(pair) = pair_of(&decision.first, &decision.second) else {
            continue;
        };
        if decision.by == DecidedBy::Program {
            recorded.insert(pair);
        }
        // 撤掉的当没有过；只有撤掉程序自己合的，才要拦住它下次又合上。
        if decision.revoked {
            if decision.by == DecidedBy::Program {
                barred.insert(pair);
            }
            continue;
        }
        match (decision.by, decision.verdict) {
            (DecidedBy::Editor, verdict) => {
                editor.insert(pair, verdict);
            }
            (_, Verdict::Unsure) => {
                barred.insert(pair);
            }
            (DecidedBy::Model, Verdict::Same) => model_same.push(pair),
            (DecidedBy::Model, Verdict::Different) => {
                model_barred.insert(pair);
            }
            (DecidedBy::Program, Verdict::Same) => program_same.push(pair),
            (DecidedBy::Program, Verdict::Different) => {}
        }
    }
    for group in together {
        let seen: Vec<usize> = group
            .iter()
            .filter_map(|key| places.get(key).copied())
            .collect();
        for (at, &one) in seen.iter().enumerate() {
            seen[at + 1..].iter().for_each(|&other| {
                barred.insert(ordered(one, other));
            });
        }
    }
    let editor_no: Pairs = editor
        .iter()
        .filter(|&(_, &verdict)| verdict != Verdict::Same)
        .map(|(&pair, _)| pair)
        .collect();

    let mut clusters = Clusters::new(mentions.len());
    for (&(one, other), &verdict) in &editor {
        if verdict == Verdict::Same {
            clusters.join(one, other, |a, b| editor_no.contains(&ordered(a, b)));
        }
    }
    let cannot = |a: usize, b: usize| {
        let pair = ordered(a, b);
        editor_no.contains(&pair)
            || barred.contains(&pair)
            || model_barred.contains(&pair)
            || conflict(&identities[a], &identities[b])
    };

    let mut full: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (at, mention) in mentions.iter().enumerate() {
        for name in &mention.names {
            if matches!(classify(name), NameKind::Full { sure: true, .. }) {
                full.entry(name).or_default().push(at);
            }
        }
    }
    // 记过账、没撤的程序决定照样算数，撤一处只拆那一处。当初凭的全名现在对不上的不算。
    for (one, other) in program_same {
        let same_name = |name: &String| {
            full.get(name.as_str())
                .is_some_and(|at| at.contains(&one) && at.contains(&other))
        };
        if mentions[one].names.iter().any(same_name) {
            clusters.join(one, other, cannot);
        }
    }
    let mut program = Vec::new();
    for (name, group) in &full {
        // 同名记录现在分在哪几簇，每簇记下它第一处用这个名字的记录。
        let mut held: BTreeMap<usize, usize> = BTreeMap::new();
        for &at in group {
            held.entry(clusters.of[at]).or_insert(at);
        }
        let any = |a: usize, b: usize, test: &dyn Fn(usize, usize) -> bool| {
            let others = &clusters.members[b];
            clusters.members[a]
                .iter()
                .any(|&x| others.iter().any(|&y| test(x, y)))
        };
        let clash = |all: &[usize]| {
            let mut pairs = (0..).zip(all);
            pairs.any(|(at, &a)| all[..at].iter().any(|&b| any(a, b, &cannot)))
        };
        // 同名里已经看得出不止一个人时，只有身份对得上的才连在一起；说不清的归谁都不归。
        let mut left: Vec<usize> = held.keys().copied().collect();
        let split = clash(&left);
        let mut parts = Vec::new();
        while !left.is_empty() {
            let mut part = vec![left.remove(0)];
            let mut seen = 0;
            while seen < part.len() {
                let from = part[seen];
                seen += 1;
                let (near, far): (Vec<usize>, Vec<usize>) = left.into_iter().partition(|&to| {
                    !split || any(from, to, &|x, y| !identities[x].is_disjoint(&identities[y]))
                });
                part.extend(near);
                left = far;
            }
            // 一片里还有不能合的，先合哪两处只能看记录先后：整片都不合。
            if !clash(&part) {
                parts.push(part);
            }
        }
        for part in parts {
            let one = held[&part[0]];
            for other in part[1..].iter().map(|cluster| held[cluster]) {
                if clusters.join(one, other, cannot) && !recorded.contains(&ordered(one, other)) {
                    program.push(MergeDecision {
                        id: 0,
                        first: mentions[one].key,
                        second: mentions[other].key,
                        verdict: Verdict::Same,
                        by: DecidedBy::Program,
                        basis: format!("全名相同：{name}"),
                        revoked: false,
                    });
                }
            }
        }
    }
    for (one, other) in model_same {
        clusters.join(one, other, cannot);
    }

    let mut ruled_out = editor_no;
    ruled_out.extend(model_barred);
    let candidates = candidates(mentions, &clusters, &ruled_out);
    Resolution {
        people: people(mentions, facts, &places, &clusters),
        candidates,
        decisions: program,
    }
}

fn people(
    mentions: &[Mention],
    facts: &[Fact],
    places: &HashMap<MentionKey, usize>,
    clusters: &Clusters,
) -> Vec<Person> {
    let mut held: Vec<Vec<usize>> = vec![Vec::new(); mentions.len()];
    for (at, fact) in facts.iter().enumerate() {
        if let Some(&mention) = places.get(&fact.mention) {
            held[clusters.of[mention]].push(at);
        }
    }
    let filled = clusters.members.iter().zip(held);
    filled
        .filter(|(members, _)| !members.is_empty())
        .map(|(members, facts)| {
            // 出现章数最多的全名，并列取先出现的；没有全名就用最早的称呼。
            let mut chapters: Vec<(&str, BTreeSet<_>)> = Vec::new();
            let mut names = BTreeSet::new();
            for &at in members {
                for name in &mentions[at].names {
                    names.insert(name.clone());
                    if !matches!(classify(name), NameKind::Full { .. }) {
                        continue;
                    }
                    let chapter = mentions[at].key.chapter;
                    match chapters.iter_mut().find(|one| one.0 == name) {
                        Some(one) => {
                            one.1.insert(chapter);
                        }
                        None => chapters.push((name, [chapter].into())),
                    }
                }
            }
            let most = chapters.iter().rev().max_by_key(|one| one.1.len());
            let first = mentions[members[0]].names.first().map(String::as_str);
            Person {
                name: most
                    .map(|one| one.0)
                    .or(first)
                    .unwrap_or_default()
                    .to_owned(),
                names,
                mentions: members.iter().map(|&at| mentions[at].key).collect(),
                facts,
            }
        })
        .collect()
}

/// 没合上、但可能是同一个人的。按称呼分组比，每对簇只列一次。
fn candidates(mentions: &[Mention], clusters: &Clusters, ruled_out: &Pairs) -> Vec<Candidate> {
    let mut named: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (at, mention) in mentions.iter().enumerate() {
        for name in &mention.names {
            named.entry(name).or_default().push(at);
        }
    }
    let mut surnames: BTreeMap<&str, usize> = BTreeMap::new();
    for name in named.keys() {
        if let NameKind::Full { surname, .. } = classify(name) {
            *surnames.entry(surname).or_default() += 1;
        }
    }

    let mut found: BTreeMap<(usize, usize), Why> = BTreeMap::new();
    let mut add = |one: usize, other: usize, why: Why| {
        let (a, b) = (clusters.of[one], clusters.of[other]);
        if a == b {
            return;
        }
        let barred = clusters.members[a].iter().any(|&x| {
            let others = &clusters.members[b];
            others.iter().any(|&y| ruled_out.contains(&ordered(x, y)))
        });
        if !barred {
            found.entry(ordered(a, b)).or_insert(why);
        }
    };

    let names: Vec<(&str, NameKind, &[usize])> = named
        .iter()
        .map(|(&name, at)| (name, classify(name), at.as_slice()))
        .collect();
    for (number, &(name, kind, at)) in names.iter().enumerate() {
        if kind == NameKind::Pronoun {
            continue;
        }
        for (place, &one) in at.iter().enumerate() {
            for &other in &at[place + 1..] {
                // 无姓称谓只在同一章里认。
                let same_chapter = mentions[one].key.chapter == mentions[other].key.chapter;
                if kind != NameKind::Title || same_chapter {
                    add(one, other, Why::SameName);
                }
            }
        }
        for &(other, other_kind, others) in &names[number + 1..] {
            let why = match (kind, other_kind) {
                (NameKind::Full { given, .. }, NameKind::Other) if given == other => {
                    Some(Why::FullAndGiven)
                }
                (NameKind::Other, NameKind::Full { given, .. }) if given == name => {
                    Some(Why::FullAndGiven)
                }
                (NameKind::Full { surname, .. }, NameKind::Titled { surname: titled })
                | (NameKind::Titled { surname: titled }, NameKind::Full { surname, .. })
                    if surname == titled && surnames[surname] <= MAX_SAME_SURNAME =>
                {
                    Some(Why::SurnameTitle)
                }
                (NameKind::Full { .. }, NameKind::Full { .. }) if one_off(name, other) => {
                    Some(Why::Spelling)
                }
                _ => None,
            };
            // 单字的名太容易撞上别的称呼。
            let short = |text: &str| text.chars().count() < 2;
            if let Some(why) = why.filter(|_| !short(name) && !short(other)) {
                for &one in at {
                    others.iter().for_each(|&two| add(one, two, why));
                }
            }
        }
    }
    found
        .into_iter()
        .map(|((a, b), why)| Candidate {
            first: mentions[clusters.members[a][0]].key,
            second: mentions[clusters.members[b][0]].key,
            why,
        })
        .collect()
}

/// 三个字以上、等长、只差一个字。
fn one_off(one: &str, other: &str) -> bool {
    let length = one.chars().count();
    length >= 3
        && length == other.chars().count()
        && one
            .chars()
            .zip(other.chars())
            .filter(|(a, b)| a != b)
            .count()
            == 1
}
