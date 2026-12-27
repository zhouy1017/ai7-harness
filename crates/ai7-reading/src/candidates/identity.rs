//! 称谓身份：身份职务、籍贯出身、带排行的称呼。几种不同的说法里以最早那种作参照，其余各出一条。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap},
};

use ai7_protocol::work::archive::Attribute;

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger},
    number::tidy,
    table::{Entry, Table},
    time::{Span, Spans},
    words::{COMPARED, corrects, has},
};

/// 哪几条放在一起比：职务、籍贯、祖籍、家世，或者“几叔”“几哥”这一种称呼。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum About {
    Role,
    Native,
    Ancestral,
    Family,
    Called(String),
}

/// 说的是换了职务，或者冒充、化名：不是说不到一块儿。
const CHANGING: &[&str] = &[
    "曾", "原任", "前任", "原来", "从前", "以前", "过去", "早年", "当过", "做过", "干过", "退休",
    "离休", "卸任", "改行", "辞", "升", "调任", "调到", "调往", "转任", "提拔", "当上", "成了",
    "成为", "改任", "接任", "后来", "新任", "如今", "现在", "冒充", "假扮", "化名", "伪装", "扮作",
    "扮成", "自称", "冒名",
];
/// 多了这几个字就是另一种职务，不是说得更细。
const QUALIFIERS: &str = "副前代原准候助伪未";
const FAMILY: &[&str] = &["出身", "家庭", "世家", "门第", "子弟", "人家", "书香"];
const ANCESTRAL: &[&str] = &["祖籍", "原籍", "祖上"];
const RELATIVES: &[&str] = &[
    "哥", "兄", "弟", "姐", "妹", "叔", "伯", "姑", "姨", "舅", "婶", "爷", "奶", "嫂", "少爷",
    "小姐", "娃", "丫头",
];

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut people: BTreeMap<(usize, About), (Vec<Said>, Vec<Said>)> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(fact) = entry.fact() else {
            continue;
        };
        let read = match fact.attribute {
            Attribute::Role if has(&fact.value, CHANGING) => continue,
            Attribute::Role => role(&stated(entry)).map(|said| (About::Role, said)),
            Attribute::Origin => origin(&stated(entry)),
            // 没有排行的称呼各叫各的，不对。
            Attribute::Address => match ranked(&entry.said) {
                Some((kind, said)) => Some((About::Called(kind), said)),
                None => continue,
            },
            _ => continue,
        };
        let Some((about, said)) = read else {
            ledger.skip(Rule::Identity, Reason::Value, at);
            continue;
        };
        let (narrated, told) = people.entry((entry.who[0], about)).or_default();
        if entry.narrated { narrated } else { told }.push((at, said));
    }
    for ((person, about), (narrated, told)) in &people {
        compare(table, ledger, *person, about, narrated, told);
    }
}

/// 说的是什么。“教员，先前写错了”只留前半句。
fn stated(entry: &Entry) -> String {
    let raw = entry
        .fact()
        .filter(|fact| fact.normalized.is_none() && corrects(&fact.value));
    let kept: String = raw
        .iter()
        .flat_map(|fact| fact.value.split(['，', '。', '；', '！', ',', ';']))
        .filter(|part| !corrects(part))
        .flat_map(tidy)
        .collect();
    if kept.is_empty() {
        entry.said.clone()
    } else {
        kept
    }
}

fn compare(
    table: &Table,
    ledger: &mut Ledger,
    person: usize,
    about: &About,
    narrated: &[(usize, String)],
    told: &[(usize, String)],
) {
    let entries = &table.entries;
    // 书里更正过的，以更正后的说法作参照。
    let corrected = narrated.iter().rev().find(|(at, _)| {
        let fact = entries[*at].fact();
        fact.is_some_and(|fact| corrects(&fact.value))
    });
    let Some((reference, said)) = corrected.or(narrated.first()) else {
        return;
    };
    let agree: Vec<usize> = narrated
        .iter()
        .filter(|(_, other)| same(about, said, other))
        .map(|one| one.0)
        .collect();
    let times = Times::of(table, &agree);
    let side = ledger.side(agree);
    // 籍贯、排行不会变，不看时间；职务会变，写明是先后两段日子的说的是两回事。
    let meets = |at: usize| match about {
        About::Role => times
            .meets(&entries[at], *reference)
            .map(|(against, kept)| (against, Some(kept))),
        _ => Some((*reference, None)),
    };
    let superseded = |at: usize| corrected.is_some_and(|(corrected, _)| at < *corrected);
    // 键：人名、哪一类、这种说法。参照换了，还是这一条。
    let mut names: HashMap<&str, &str> = HashMap::new();
    for (at, other) in narrated {
        let name = entries[*at].fact().map_or("", |fact| fact.subject.as_str());
        let least = names.entry(other).or_insert(name);
        *least = name.min(*least);
    }
    let draft = |one: &Said, (against, kept): (usize, Option<Kept>), said: &str| {
        let (at, other) = (one.0, one.1.as_str());
        Draft {
            rule: Rule::Identity,
            tier: Tier::Narrated,
            key: format!("{}|{about:?}|{other}", names[other]),
            person: Some(person),
            items: vec![at],
            against: vec![against],
            side: None,
            note: format!(
                "同一个人有两种说法：“{other}”和“{said}”。后一种只是拿来对照，不表示它对。"
            ),
            kept: kept.into_iter().collect(),
        }
    };
    let mut standing: Vec<&Said> = Vec::new();
    let mut later: Vec<&Said> = Vec::new();
    for one in narrated {
        let at = one.0;
        if same(about, said, &one.1) {
            standing.push(one);
            continue;
        }
        match meets(at) {
            Some(_) if superseded(at) => ledger.skip(Rule::Identity, Reason::Corrected, at),
            Some(against) => {
                standing.push(one);
                ledger.hang(Draft {
                    side,
                    ..draft(one, against, said)
                });
            }
            None => {
                standing.push(one);
                later.push(one);
            }
        }
    }
    // 换过差事的，每一段日子里各有各的参照。
    for (one, against) in overlapping(table, ledger, about, &later) {
        let kept = Some(Kept::LooseTime);
        ledger.hang(draft(one, (against.0, kept), &against.1));
    }
    let known = Known::new(table, about, &standing);
    for (at, other) in told {
        let agrees = same(about, said, other);
        if superseded(*at) && !agrees && meets(*at).is_some() {
            ledger.skip(Rule::Identity, Reason::Corrected, *at);
            continue;
        }
        let against = match about {
            About::Role => match known.against(&entries[*at], other) {
                Against::Agrees => None,
                Against::Differs(against) => Some((against, Some(Kept::LooseTime))),
                Against::Apart => meets(*at).filter(|_| !agrees),
            },
            _ if agrees || known.finds(other).next().is_some() => None,
            _ => Some((*reference, None)),
        };
        let Some((against, kept)) = against else {
            continue;
        };
        let written = known.said.get(&against).copied().unwrap_or(said);
        let note = format!("叙述里写的是“{written}”，这里说的是“{other}”。");
        let side = side.filter(|_| same(about, said, written));
        let kept: Vec<Kept> = kept.into_iter().collect();
        ledger.hang_one(Rule::Identity, *at, vec![against], side, note, &kept);
    }
}

/// 哪一条、说的是什么。
type Said = (usize, String);

/// 时候碰得上、说法又不同的，两处里挂出一处，给出它和拿来对照的那处。已经挂了的不再挂，也不再拿来对照。
///
/// 照开头先后扫过去，手上只留还没完、没挂的：它们都碰着眼下这一天，所以彼此说法都合得上。
fn overlapping<'a>(
    table: &Table,
    ledger: &mut Ledger,
    about: &About,
    all: &[&'a Said],
) -> Vec<(&'a Said, &'a Said)> {
    let mut order: Vec<(&Said, Span)> = all
        .iter()
        .filter_map(|&one| Some((one, table.entries[one.0].when?.span)))
        .collect();
    order.sort_by_key(|(one, span)| (span.from, one.0));
    let mut open: BTreeMap<&str, BTreeMap<usize, (&Said, i64)>> = BTreeMap::new();
    let mut ending: BinaryHeap<Reverse<(i64, usize, &str)>> = BinaryHeap::new();
    let mut found = Vec::new();
    for (one, span) in order {
        while let Some(&Reverse((to, at, said))) = ending.peek()
            && to < span.from
        {
            ending.pop();
            if let Some(kind) = open.get_mut(said) {
                kind.remove(&at);
                if kind.is_empty() {
                    open.remove(said);
                }
            }
        }
        if open.len() > COMPARED {
            ledger.unfinished.insert(Rule::Identity);
        }
        let other: Vec<&str> = open
            .keys()
            .take(COMPARED)
            .copied()
            .filter(|said| !same(about, said, &one.1))
            .collect();
        // 稿中写在前面的作参照。
        let first = other.iter().filter_map(|said| open[said].values().next());
        let first = first.map(|one| one.0).min_by_key(|one| one.0);
        if let Some(first) = first.filter(|first| first.0 < one.0) {
            found.push((one, first));
            continue;
        }
        for said in other {
            let hung = open.remove(said).into_iter().flatten();
            found.extend(hung.map(|(_, (hung, _))| (hung, one)));
        }
        open.entry(&one.1)
            .or_default()
            .insert(one.0, (one, span.to));
        ending.push(Reverse((span.to, one.0, &one.1)));
    }
    found
}

/// 嘴里说的一种，和叙述对得怎么样。
enum Against {
    Agrees,
    /// 同一段日子里叙述写的是别的，是哪一条。
    Differs(usize),
    /// 没有同一段日子的。
    Apart,
}

/// 叙述里有过的几种说法，各在什么时候。
struct Known<'a> {
    about: &'a About,
    kinds: BTreeMap<&'a str, Times>,
    all: Times,
    said: HashMap<usize, &'a str>,
}

impl<'a> Known<'a> {
    fn new(table: &Table, about: &'a About, standing: &[&'a Said]) -> Self {
        let mut kinds: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for (at, said) in standing {
            kinds.entry(said).or_default().push(*at);
        }
        let all: Vec<usize> = standing.iter().map(|one| one.0).collect();
        Self {
            about,
            kinds: kinds
                .into_iter()
                .map(|(said, all)| (said, Times::of(table, &all)))
                .collect(),
            all: Times::of(table, &all),
            said: standing.iter().map(|one| (one.0, one.1.as_str())).collect(),
        }
    }

    /// 和这种说法合得上的几种：一样的，和前面几种里说得更粗、更细的。
    fn finds(&self, other: &str) -> impl Iterator<Item = &Times> {
        let exact = self.kinds.get(other);
        let near = self.kinds.iter().take(COMPARED);
        exact.into_iter().chain(
            near.filter(move |(said, _)| **said != other && same(self.about, said, other))
                .map(|one| one.1),
        )
    }

    fn against(&self, entry: &Entry, other: &str) -> Against {
        let touches = |times: &Times| times.touch(entry);
        if self.finds(other).any(|times| touches(times).is_some()) {
            return Against::Agrees;
        }
        if let Some(at) = touches(&self.all).filter(|at| !same(self.about, self.said[at], other)) {
            return Against::Differs(at);
        }
        // 没写时间的，叙述里有过这种说法就算合得上。
        let known = self
            .finds(other)
            .any(|times| times.meets(entry, 0).is_some());
        if known {
            Against::Agrees
        } else {
            Against::Apart
        }
    }
}

/// 一种说法各在什么时候说的。
struct Times {
    undated: bool,
    lines: BTreeMap<usize, Spans>,
}

impl Times {
    fn of(table: &Table, members: &[usize]) -> Self {
        let mut undated = false;
        let mut lines: BTreeMap<usize, Vec<_>> = BTreeMap::new();
        for &at in members {
            match table.entries[at].when {
                Some(when) => lines.entry(when.line).or_default().push((when.span, at)),
                None => undated = true,
            }
        }
        let lines = lines
            .into_iter()
            .map(|(line, spans)| (line, Spans::new(spans)));
        Self {
            undated,
            lines: lines.collect(),
        }
    }

    /// 时候碰得上的是哪一条。
    fn touch(&self, entry: &Entry) -> Option<usize> {
        let when = entry.when?;
        self.lines.get(&when.line)?.touch(when.span)
    }

    /// 可能是同一段日子的，给出拿哪一条对照、为什么还留着；写明了是先后两段日子的是 `None`。
    fn meets(&self, entry: &Entry, reference: usize) -> Option<(usize, Kept)> {
        if let Some(at) = self.touch(entry) {
            return Some((at, Kept::LooseTime));
        }
        let line = entry.when.and_then(|when| self.lines.get(&when.line));
        let apart = line.is_some() && !self.undated && self.lines.len() == 1;
        (!apart).then_some((reference, Kept::NoTime))
    }
}

/// 两种说法说的是一回事：一样，或者一种说得更细。
fn same(about: &About, one: &str, other: &str) -> bool {
    match about {
        About::Called(_) => one == other,
        About::Role => {
            let parts = |text: &str| -> BTreeSet<String> {
                text.split(['、', '兼', '/'])
                    .filter(|part| !part.is_empty())
                    .map(str::to_owned)
                    .collect()
            };
            let (one, other) = (parts(one), parts(other));
            one.iter().any(|one| {
                other
                    .iter()
                    .any(|other| finer(one, other) || finer(other, one))
            })
        }
        _ => one.contains(other) || other.contains(one),
    }
}

/// “语文老师”是说得更细的“老师”，“副局长”不是“局长”。
fn finer(fine: &str, plain: &str) -> bool {
    fine.match_indices(plain)
        .any(|(at, _)| !fine[..at].ends_with(|c| QUALIFIERS.contains(c)))
}

fn role(said: &str) -> Option<String> {
    let mut text = said;
    for lead in [
        "其实", "实际", "应该", "应当", "应", "担任", "是", "任", "当", "为", "做", "一名", "一位",
        "一个", "名",
    ] {
        text = text.strip_prefix(lead).unwrap_or(text);
    }
    (!text.is_empty()).then(|| text.to_owned())
}

fn origin(said: &str) -> Option<(About, String)> {
    let about = if has(said, FAMILY) {
        About::Family
    } else if has(said, ANCESTRAL) {
        About::Ancestral
    } else {
        About::Native
    };
    let mut text = said.to_owned();
    for word in [
        "祖籍",
        "原籍",
        "祖上",
        "籍贯",
        "出生于",
        "生于",
        "出身",
        "家庭",
        "其实",
        "实际",
        "应该",
        "应当",
        "应是",
        "应为",
        "是",
        "人",
    ] {
        text = text.replace(word, "");
    }
    (!text.is_empty()).then_some((about, text))
}

/// “二叔”是（叔，二）。“大叔”“小妹”常是客气话，不算排行。
fn ranked(said: &str) -> Option<(String, String)> {
    let chars: Vec<char> = said.chars().collect();
    let at = chars.iter().position(|c| "二三四五六七八九".contains(*c))?;
    let kind: String = chars[at + 1..].iter().collect();
    let plain = RELATIVES.contains(&kind.as_str());
    // “周家二姐”和“二姐”是一回事，“二表哥”不和“三哥”比。
    plain.then(|| (kind, chars[at].to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finer_is_not_different() {
        let same = |one: &str, other: &str| super::same(&About::Role, one, other);
        assert!(same("老师", "语文老师"));
        assert!(same("医生、教授", "教授"));
        assert!(!same("局长", "副局长"));
        assert!(!same("语文老师", "数学老师"));
        assert_eq!(ranked("周家二姐"), Some(("姐".into(), "二".into())));
        assert_eq!(ranked("大叔"), None);
        assert_eq!(ranked("二表哥"), None);
        assert_eq!(origin("祖籍绍兴"), Some((About::Ancestral, "绍兴".into())));
        assert_eq!(origin("苏州人"), Some((About::Native, "苏州".into())));
    }
}
