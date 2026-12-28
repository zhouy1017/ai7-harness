//! 人物归并（落地约定 A12）。
//!
//! 分两步算。先是程序自己的看法：只看记录、事实和程序自己记过的账，不看编辑和模型说了什么。
//! 再把编辑和模型没撤的话盖上去，次序是编辑、程序、模型。
//! 程序要记的账只出自第一步，编辑和模型的话加不加、撤不撤，账都一个样；
//! 所以撤掉一条重算，就和从没有过它一样。
//! 拿不准就不合。

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::LazyLock,
};

use ai7_text::Lexicon;

use crate::{
    Attribute, Candidate, DecidedBy, Fact, Hints, Link, Mention, MentionKey, MergeDecision, Person,
    Resolution, Verdict, Why,
    names::{NameKind, classify_all, is_common, normal_name},
    tuning::MAX_SAME_SURNAME,
};

/// 程序记账时写的依据，后面跟着凭的那个全名。
pub(crate) const SAME_NAME: &str = "全名相同：";

/// 记录在 `mentions` 里的序号对，小的在前。
type Pair = (usize, usize);
type Pairs = BTreeSet<Pair>;
/// 全书的称呼各属哪一类。
type Kinds<'a> = HashMap<&'a str, NameKind<'a>>;

fn ordered(one: usize, other: usize) -> Pair {
    (one.min(other), one.max(other))
}

/// 一个记录身上定得住身份的叙述事实。
pub(crate) type Identity = BTreeSet<(Attribute, String)>;

/// 一条事实定不定得住身份：叙述里说的出生、籍贯、身份。
pub(crate) fn identifying(fact: &Fact) -> Option<(Attribute, String)> {
    let decisive = matches!(
        fact.attribute,
        Attribute::Birth | Attribute::Origin | Attribute::Role
    );
    let value = fact.normalized.as_ref().unwrap_or(&fact.value);
    (decisive && fact.is_narrated()).then(|| (fact.attribute, value.clone()))
}

/// 两边都说了同一项、说的没有一个相同。
pub(crate) fn conflict(one: &Identity, other: &Identity) -> bool {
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
    resolve_with(mentions, facts, together, decisions, &Hints::default())
}

/// 和 [`resolve`] 一样，另外带上规则指定的标准名和原文写明的别名。
pub fn resolve_with(
    mentions: &[Mention],
    facts: &[Fact],
    together: &[Vec<MentionKey>],
    decisions: &[MergeDecision],
    hints: &Hints,
) -> Resolution {
    resolve_reopening(mentions, facts, together, decisions, hints, &[])
}

/// 和 [`resolve_with`] 一样，`reopened` 是依据过时、要重问的几对，没说过“不是”的列成候选。
pub(crate) fn resolve_reopening(
    mentions: &[Mention],
    facts: &[Fact],
    together: &[Vec<MentionKey>],
    decisions: &[MergeDecision],
    hints: &Hints,
    reopened: &[(MentionKey, MentionKey)],
) -> Resolution {
    let places: HashMap<MentionKey, usize> =
        (0..).zip(mentions).map(|(at, one)| (one.key, at)).collect();
    let pair_of = |a: &MentionKey, b: &MentionKey| Some(ordered(*places.get(a)?, *places.get(b)?));

    let mut identities = vec![Identity::new(); mentions.len()];
    for fact in facts {
        if let (Some(held), Some(&at)) = (identifying(fact), places.get(&fact.mention)) {
            identities[at].insert(held);
        }
    }

    // 程序记过的账，和其中没撤的（连同它是第几条）。
    let (mut known, mut recorded) = (Pairs::new(), Vec::new());
    // 事实和程序自己的账说明不能合的。撤掉程序合的，要拦住它下次又合上。
    let mut apart = Pairs::new();
    // 编辑和模型没撤的话，各带它是第几条。撤掉的当没有过。
    let mut editor: BTreeMap<Pair, (usize, bool)> = BTreeMap::new();
    // 模型对一对的话以最后一条为准（先前拿不准，不挡后来的“同一人”）；说过“不是”的一直算。
    let mut model: BTreeMap<Pair, (usize, Verdict)> = BTreeMap::new();
    let mut ruled_out = Pairs::new();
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
            // 编辑说拿不准，当没说过：不算说过“不是”。
            DecidedBy::Editor if decision.verdict == Verdict::Unsure => {}
            DecidedBy::Editor => {
                // 同一句说两遍，从头一遍算起；改了口才以后一条为准。
                let said = editor.entry(pair).or_insert((at, same));
                if said.1 != same {
                    *said = (at, same);
                }
            }
            DecidedBy::Model => {
                let said = model.entry(pair).or_insert((at, decision.verdict));
                if said.1 != Verdict::Different && said.1 != decision.verdict {
                    *said = (at, decision.verdict);
                }
            }
        }
    }
    let mut model_no: BTreeMap<Pair, usize> = BTreeMap::new();
    let mut model_same = Vec::new();
    for (pair, (at, verdict)) in model {
        if verdict == Verdict::Same {
            model_same.push((at, pair));
            continue;
        }
        model_no.insert(pair, at);
        if verdict != Verdict::Unsure {
            ruled_out.insert(pair);
        }
    }
    model_same.sort_unstable();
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
                basis: format!("{SAME_NAME}{name}"),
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
    for (_, (one, other)) in model_same {
        clusters.join(one, other, cannot);
    }

    ruled_out.extend(editor_no);
    let reopened: Vec<Pair> = reopened.iter().filter_map(|(a, b)| pair_of(a, b)).collect();
    Resolution {
        people: people(mentions, facts, &places, &clusters, &kinds, hints),
        candidates: candidates(
            mentions, facts, &places, &clusters, &ruled_out, &kinds, hints, &reopened,
        ),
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
    hints: &Hints,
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
            let members: Vec<&Mention> = members.iter().map(|&at| &mentions[at]).collect();
            let names = members.iter().flat_map(|one| &one.names).cloned().collect();
            Person {
                name: standard_name(&members, kinds, hints),
                names,
                mentions: members.iter().map(|one| one.key).collect(),
                facts,
            }
        })
        .collect()
}

/// 标准名：规则指定的；没有就取出现章数最多的拿得准的全名（并列取先出现的）；再没有就用最早的称呼。
fn standard_name(members: &[&Mention], kinds: &Kinds, hints: &Hints) -> String {
    let used = |name: &str| {
        members
            .iter()
            .any(|one| one.names.iter().any(|n| n == name))
    };
    if let Some(name) = hints.standard.iter().find(|name| used(name)) {
        return name.clone();
    }
    let mut chapters: Vec<(&str, BTreeSet<_>)> = Vec::new();
    for mention in members {
        for name in &mention.names {
            if !matches!(kinds[name.as_str()], NameKind::Full { sure: true, .. }) {
                continue;
            }
            let chapter = mention.key.chapter;
            match chapters.iter_mut().find(|one| one.0 == name) {
                Some(one) => {
                    one.1.insert(chapter);
                }
                None => chapters.push((name, [chapter].into())),
            }
        }
    }
    let most = chapters.iter().rev().max_by_key(|one| one.1.len());
    let first = members
        .first()
        .and_then(|one| one.names.first())
        .map(String::as_str);
    most.map(|one| one.0)
        .or(first)
        .unwrap_or_default()
        .to_owned()
}

/// 只给了记录时的标准名。归并后又拿掉了几条记录的，照剩下的重取。
pub(crate) fn name_of(members: &[&Mention], hints: &Hints) -> String {
    let names = members.iter().flat_map(|one| &one.names);
    let kinds = classify_all(names.map(String::as_str));
    standard_name(members, &kinds, hints)
}

/// 没合上、但可能是同一个人的，连得起来的算一组。
#[allow(clippy::too_many_arguments)]
fn candidates(
    mentions: &[Mention],
    facts: &[Fact],
    places: &HashMap<MentionKey, usize>,
    clusters: &Clusters,
    ruled_out: &Pairs,
    kinds: &Kinds,
    hints: &Hints,
    reopened: &[Pair],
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

    // 下面几样只列候选，从不自动合。写法不同只是全半角、简繁的。
    let mut normal: BTreeMap<String, Vec<(&str, usize)>> = BTreeMap::new();
    for &(name, _, ref people) in &names {
        let held = normal.entry(normal_name(name)).or_default();
        held.extend(people.iter().map(|&one| (name, one)));
    }
    for held in normal.values() {
        for (place, &(name, one)) in held.iter().enumerate() {
            for &(other, two) in &held[place + 1..] {
                if name != other {
                    link(one, two, Why::Variant, false);
                }
            }
        }
    }
    // 去掉头一两个字正好是另一个称呼（两字以上，代词和称谓不算），不靠姓氏表。
    let plain: BTreeMap<&str, &BTreeSet<usize>> = names
        .iter()
        .filter(|one| !matches!(one.1, NameKind::Titled { .. }))
        .map(|one| (one.0, &one.2))
        .collect();
    for (&name, &people) in &plain {
        for (start, _) in name.char_indices().skip(1).take(2) {
            let rest = &name[start..];
            let Some(others) = plain.get(rest).filter(|_| rest.chars().count() >= 2) else {
                continue;
            };
            for &one in people {
                for &two in *others {
                    link(one, two, Why::Suffix, false);
                }
            }
        }
    }
    for (one, other) in &hints.aliases {
        let (Some(first), Some(second)) = (named.get(one.as_str()), named.get(other.as_str()))
        else {
            continue;
        };
        for &a in first {
            for &b in second {
                link(person(a), person(b), Why::Alias, false);
            }
        }
    }
    shared_rare(facts, places, &names, person, &mut link);
    for &(one, other) in reopened {
        link(person(one), person(other), Why::Reopened, true);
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

/// 不带书里名称的分词词典，只用来切身份的说法。
static WORDS: LazyLock<Lexicon> = LazyLock::new(|| Lexicon::new([""; 0]));

/// 称呼里有同一个不常见的字，两边身份、籍贯、亲属的说法里又有同一个词的。
fn shared_rare(
    facts: &[Fact],
    places: &HashMap<MentionKey, usize>,
    names: &[(&str, NameKind, BTreeSet<usize>)],
    person: impl Fn(usize) -> usize,
    link: &mut impl FnMut(usize, usize, Why, bool) -> bool,
) {
    let mut said: HashMap<usize, BTreeSet<&str>> = HashMap::new();
    for fact in facts.iter().filter(|fact| fact.is_narrated()) {
        let identity = matches!(
            fact.attribute,
            Attribute::Role | Attribute::Origin | Attribute::Kinship
        );
        let (true, Some(&at)) = (identity, places.get(&fact.mention)) else {
            continue;
        };
        let value = fact.normalized.as_ref().unwrap_or(&fact.value);
        let words = WORDS.words(value).into_iter();
        let words = words.filter_map(|range| range.slice(value).ok());
        let words = words.filter(|word| word.chars().count() > 1);
        said.entry(person(at)).or_default().extend(words);
    }
    let mut rare: BTreeMap<char, BTreeSet<usize>> = BTreeMap::new();
    for (name, _, people) in names {
        for c in name.chars().filter(|&c| !is_common(c)) {
            rare.entry(c).or_default().extend(people);
        }
    }
    for people in rare.values().filter(|one| one.len() <= MAX_SAME_SURNAME) {
        for (place, &one) in people.iter().enumerate() {
            for &two in people.iter().skip(place + 1) {
                let alike = |at| said.get(&at);
                if let (Some(a), Some(b)) = (alike(one), alike(two))
                    && !a.is_disjoint(b)
                {
                    link(one, two, Why::SharedRare, false);
                }
            }
        }
    }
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
