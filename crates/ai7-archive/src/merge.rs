//! 人物归并（落地约定 A12）。
//!
//! 分两步算。先是程序自己的看法：只看记录、事实和程序自己记过的账，不看编辑和模型说了什么。
//! 再把编辑和模型没撤的话盖上去，次序是编辑、程序、模型。
//! 程序要记的账只出自第一步，编辑和模型的话加不加、撤不撤，账都一个样；
//! 所以撤掉一条重算，就和从没有过它一样。
//! 拿不准就不合。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::{
    Attribute, Candidate, DecidedBy, Fact, Link, Mention, MentionKey, MergeDecision, Person,
    Resolution, Verdict, Why,
    names::{NameKind, classify_all},
    tuning::MAX_SAME_SURNAME,
};

/// 记录在 `mentions` 里的序号对，小的在前。
type Pair = (usize, usize);
type Pairs = BTreeSet<Pair>;
/// 全书的称呼各属哪一类。
type Kinds<'a> = HashMap<&'a str, NameKind<'a>>;

fn ordered(one: usize, other: usize) -> Pair {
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

#[derive(Clone)]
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

    /// 两簇各出一条记录，有没有哪一对合得上 `test`。
    fn any(&self, one: usize, other: usize, test: impl Fn(usize, usize) -> bool) -> bool {
        self.members[one]
            .iter()
            .any(|&a| self.members[other].iter().any(|&b| test(a, b)))
    }

    /// 两簇之间没有任何“不能合”才并，防止甲等于乙、乙等于丙串出甲等于丙。
    fn join(&mut self, one: usize, other: usize, barred: impl Fn(usize, usize) -> bool) -> bool {
        let (keep, drop) = ordered(self.of[one], self.of[other]);
        if keep == drop || self.any(keep, drop, barred) {
            return false;
        }
        let moved = std::mem::take(&mut self.members[drop]);
        moved.iter().for_each(|&at| self.of[at] = keep);
        self.members[keep].extend(moved);
        self.members[keep].sort_unstable();
        true
    }

    /// 不管能不能合，都算到一起。
    fn lump(&mut self, (one, other): Pair) -> bool {
        self.join(one, other, |_, _| false)
    }
}

/// 归并。`mentions` 按书中先后排列；`together` 是同一场事件或对话里作为不同的人同时出现的几组记录。
///
/// `decisions` 是记过的全部决定，撤掉的也在内，**按记账先后传**：编辑对同一对改了口，以后一条为准；
/// 程序的一条账，要记在编辑和模型说“不是”的前头，才算当时已经合上、现在只拆那一处。
///
/// 交出的 `decisions` 接在后面存下来，下次一起传进来；存了再算，结果不变。
/// 靠编辑的“同一人”才顺势合上的同名记录不另记账，它们跟着编辑那一条走：那条撤了就散，
/// 要单拆一处，就加一条“不是同一人”。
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

    // 程序记过的账，和其中没撤的（连同它是第几条）。
    let (mut known, mut recorded) = (Pairs::new(), Vec::new());
    // 事实和程序自己的账说明不能合的。撤掉程序合的，要拦住它下次又合上。
    let mut apart = Pairs::new();
    // 编辑和模型没撤的话，各带它是第几条。撤掉的当没有过。
    let mut editor: BTreeMap<Pair, (usize, bool)> = BTreeMap::new();
    let mut model_no: BTreeMap<Pair, usize> = BTreeMap::new();
    let (mut model_same, mut ruled_out) = (Vec::new(), Pairs::new());
    for (at, decision) in decisions.iter().enumerate() {
        let Some(pair) = pair_of(&decision.first, &decision.second) else {
            continue;
        };
        let same = decision.verdict == Verdict::Same;
        match decision.by {
            DecidedBy::Program => {
                known.insert(pair);
                if same && !decision.revoked {
                    recorded.push((at, pair));
                } else {
                    apart.insert(pair);
                }
            }
            _ if decision.revoked => {}
            DecidedBy::Editor => {
                // 同一句说两遍，从头一遍算起；改了口才以后一条为准。
                let said = editor.entry(pair).or_insert((at, same));
                if said.1 != same {
                    *said = (at, same);
                }
            }
            DecidedBy::Model if same => model_same.push(pair),
            DecidedBy::Model => {
                model_no.entry(pair).or_insert(at);
                if decision.verdict == Verdict::Different {
                    ruled_out.insert(pair);
                }
            }
        }
    }
    for group in together {
        let seen: Vec<usize> = group
            .iter()
            .filter_map(|key| places.get(key).copied())
            .collect();
        for (at, &one) in seen.iter().enumerate() {
            seen[at + 1..].iter().for_each(|&other| {
                apart.insert(ordered(one, other));
            });
        }
    }

    let names = mentions.iter().flat_map(|one| &one.names);
    let kinds = classify_all(names.map(String::as_str));
    let mut full: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (at, mention) in mentions.iter().enumerate() {
        for name in &mention.names {
            if matches!(kinds[name.as_str()], NameKind::Full { sure: true, .. }) {
                full.entry(name).or_default().push(at);
            }
        }
    }

    // 第一步，程序自己的看法。记过账、没撤的照样算数，撤一处只拆那一处；当初凭的全名现在对不上的不算。
    recorded.retain(|&(_, (one, other))| {
        let mut names = mentions[one].names.iter();
        names.any(|name| {
            full.get(name.as_str())
                .is_some_and(|at| at.contains(&one) && at.contains(&other))
        })
    });
    let program_no = |a: usize, b: usize| {
        apart.contains(&ordered(a, b)) || conflict(&identities[a], &identities[b])
    };
    let mut own = Clusters::new(mentions.len());
    for &(_, (one, other)) in &recorded {
        own.join(one, other, program_no);
    }
    let mut program = Vec::new();
    for (one, other, name) in join_namesakes(&mut own, &full, &identities, program_no) {
        // 刚合的和存过再传进来的一样看，都排在已有的话后面。
        recorded.push((decisions.len(), ordered(one, other)));
        if !known.contains(&ordered(one, other)) {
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

    // 第二步，编辑先说了算。模型说的“不是”，编辑认定同一人的就不再管。
    let editor_said = |wanted: bool| {
        let said = editor.iter().filter(move |(_, one)| one.1 == wanted);
        said.map(|(&pair, _)| pair).collect::<Pairs>()
    };
    let editor_no = editor_said(false);
    let mut clusters = Clusters::new(mentions.len());
    for (one, other) in editor_said(true) {
        clusters.join(one, other, |a, b| editor_no.contains(&ordered(a, b)));
    }
    model_no.retain(|&(one, other), _| clusters.of[one] != clusters.of[other]);

    let mut said: Vec<(usize, Pair, bool)> = Vec::new();
    said.extend(editor.iter().map(|(&pair, &(at, same))| (at, pair, same)));
    said.extend(model_no.iter().map(|(&pair, &at)| (at, pair, false)));
    said.sort_unstable();
    let since = doubted_since(own, &known, &said, program_no);
    let cannot = |a: usize, b: usize| {
        let pair = ordered(a, b);
        editor_no.contains(&pair) || model_no.contains_key(&pair) || program_no(a, b)
    };
    for (at, (one, other)) in recorded {
        if at < since[one] {
            clusters.join(one, other, cannot);
        }
    }
    join_namesakes(&mut clusters, &full, &identities, cannot);
    for (one, other) in model_same {
        clusters.join(one, other, cannot);
    }

    ruled_out.extend(editor_no);
    Resolution {
        people: people(mentions, facts, &places, &clusters, &kinds),
        candidates: candidates(mentions, &clusters, &ruled_out, &kinds),
        decisions: program,
    }
}

/// 每条记录所属的那个人，从第几条决定起说不清了：有人说其中两处不是同一人，
/// 或者编辑把合不到一起的人算了进来。那以后程序记的账，记的时候就没有照着合，不能当成合过。
///
/// `said` 是编辑认定的“同一人”（`true`）和各方说的“不是”，按记账先后。
fn doubted_since(
    own: Clusters,
    known: &Pairs,
    said: &[(usize, Pair, bool)],
    program_no: impl Fn(usize, usize) -> bool,
) -> Vec<usize> {
    let mut since = vec![usize::MAX; own.of.len()];
    // 程序合过、后来又拆开的也算在一起：拆开以前说的“不是”照样管着他们。
    let mut whole = own.clone();
    known.iter().for_each(|&pair| {
        whole.lump(pair);
    });
    let mut together = own;
    let mut waiting: Vec<Pair> = Vec::new();
    for &(at, pair, same) in said {
        let mut doubt = false;
        if same {
            let (a, b) = (together.of[pair.0], together.of[pair.1]);
            doubt = a != b && together.any(a, b, &program_no);
            together.lump(pair);
            whole.lump(pair);
        } else {
            waiting.push(pair);
        }
        // 说“不是”的两处要在一个人身上，才让这个人说不清。
        waiting.retain(|&(a, b)| {
            let apart = whole.of[a] != whole.of[b];
            doubt |= !apart;
            apart
        });
        if doubt {
            for &one in &whole.members[whole.of[pair.0]] {
                since[one] = since[one].min(at);
            }
        }
    }
    since
}

/// 全名相同的合起来，直到再也合不动。交出每一次合的是哪两条记录、凭哪个名字。
fn join_namesakes<'a>(
    clusters: &mut Clusters,
    full: &BTreeMap<&'a str, Vec<usize>>,
    identities: &[Identity],
    cannot: impl Fn(usize, usize) -> bool,
) -> Vec<(usize, usize, &'a str)> {
    let mut joined = Vec::new();
    loop {
        let before = joined.len();
        for (&name, group) in full {
            // 同名记录现在分在哪几簇，每簇记下它第一处用这个名字的记录。
            let mut held: BTreeMap<usize, usize> = BTreeMap::new();
            for &at in group {
                held.entry(clusters.of[at]).or_insert(at);
            }
            let clash = |all: &[usize]| {
                let mut pairs = (0..).zip(all);
                pairs.any(|(at, &a)| all[..at].iter().any(|&b| clusters.any(a, b, &cannot)))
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
                        let alike = |x: usize, y: usize| !identities[x].is_disjoint(&identities[y]);
                        !split || clusters.any(from, to, alike)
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
                    if clusters.join(one, other, &cannot) {
                        joined.push((one, other, name));
                    }
                }
            }
        }
        if joined.len() == before {
            return joined;
        }
    }
}

fn people(
    mentions: &[Mention],
    facts: &[Fact],
    places: &HashMap<MentionKey, usize>,
    clusters: &Clusters,
    kinds: &Kinds,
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
                    if !matches!(kinds[name.as_str()], NameKind::Full { .. }) {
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

/// 没合上、但可能是同一个人的，连得起来的算一组。
fn candidates(
    mentions: &[Mention],
    clusters: &Clusters,
    ruled_out: &Pairs,
    kinds: &Kinds,
) -> Vec<Candidate> {
    let mut named: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (at, mention) in mentions.iter().enumerate() {
        for name in &mention.names {
            named.entry(name).or_default().push(at);
        }
    }
    let mut surnames: BTreeMap<&str, usize> = BTreeMap::new();
    for kind in kinds.values() {
        if let NameKind::Full { surname, .. } = kind {
            *surnames.entry(surname).or_default() += 1;
        }
    }

    // 从这里起按人算，不按记录算：簇的号就是它最早那条记录。
    let person = |at: usize| clusters.of[at];
    let ruled_out: Pairs = ruled_out
        .iter()
        .map(|&(one, other)| ordered(person(one), person(other)))
        .collect();
    let mut groups = Clusters::new(mentions.len());
    let mut links: Vec<(Pair, Why)> = Vec::new();
    // 连得起来就不再多列；`always` 的已经连着也列。
    let mut link = |one: usize, other: usize, why: Why, always: bool| {
        let pair = ordered(one, other);
        let open = one != other && !ruled_out.contains(&pair);
        let listed = open && (groups.lump(pair) || always);
        if listed {
            links.push((pair, why));
        }
        listed
    };

    let mut names: Vec<(&str, NameKind, BTreeSet<usize>)> = Vec::new();
    for (&name, at) in &named {
        let kind = kinds[name];
        let people: BTreeSet<usize> = at.iter().map(|&one| person(one)).collect();
        match kind {
            NameKind::Pronoun => {}
            // 无姓称谓只在同一章里认。
            NameKind::Title => {
                let chapter = |at: usize| mentions[at].key.chapter;
                for (place, &one) in at.iter().enumerate() {
                    let near = at[place + 1..].iter();
                    for &other in near.take_while(|&&other| chapter(one) == chapter(other)) {
                        link(person(one), person(other), Why::SameName, false);
                    }
                }
            }
            _ => {
                for (place, &one) in people.iter().enumerate() {
                    for &other in people.iter().skip(place + 1) {
                        link(one, other, Why::SameName, false);
                    }
                }
                names.push((name, kind, people));
            }
        }
    }
    for (number, &(name, kind, ref people)) in names.iter().enumerate() {
        for &(other, other_kind, ref others) in &names[number + 1..] {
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
                let mut listed = false;
                for &one in people {
                    for &two in others {
                        listed |= link(one, two, why, !listed);
                    }
                }
            }
        }
    }

    // 簇的号换成在 `people` 里排第几。
    let mut order = vec![0; mentions.len()];
    let filled = clusters.members.iter().enumerate();
    let filled = filled.filter(|(_, members)| !members.is_empty());
    for (place, (cluster, _)) in filled.enumerate() {
        order[cluster] = place;
    }
    let numbered = |(one, other): Pair| (order[one], order[other]);
    let grouped = groups.members.iter().enumerate();
    grouped
        .filter(|(_, people)| people.len() > 1)
        .map(|(group, people)| Candidate {
            people: people.iter().map(|&one| order[one]).collect(),
            links: links
                .iter()
                .filter(|(pair, _)| groups.of[pair.0] == group)
                .map(|&(pair, why)| {
                    let (first, second) = numbered(pair);
                    Link { first, second, why }
                })
                .collect(),
            ruled_out: ruled_out
                .iter()
                .filter(|&&(a, b)| a != b && groups.of[a] == group && groups.of[b] == group)
                .map(|&pair| numbered(pair))
                .collect(),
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
