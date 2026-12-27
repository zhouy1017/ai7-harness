//! 称谓身份：身份职务、籍贯出身、带排行的称呼。几种不同的说法里以最早那种作参照，其余各出一条。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap, HashSet},
};

use ai7_protocol::work::archive::{Attribute, Fact};

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger, Versus},
    native::{Within, located, within},
    number::tidy,
    table::{Entry, Table},
    time::{Span, Spans},
    timeline::Timeline,
    tuning::{MAX_TOGETHER, MONTH_DAYS},
    words::{COMPARED, clauses, corrects, has},
};

/// 哪几条放在一起比：职务、籍贯、出生地、祖籍、家世、哪一族，或者“几叔”“几哥”这一种称呼。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum About {
    Role,
    Native,
    Birthplace,
    Ancestral,
    Family,
    People,
    Called(String),
}

/// 说的是从前的、别人眼里的、还没当上的，不是眼下的差事。
const NOT_NOW: &[&str] = &[
    "曾任",
    "曾当",
    "曾做",
    "曾是",
    "曾为",
    "曾在",
    "曾担任",
    "曾干",
    "曾经",
    "原任",
    "前任",
    "原来",
    "原先",
    "从前",
    "以前",
    "过去",
    "早年",
    "当过",
    "做过",
    "干过",
    "任过",
    "退休",
    "离休",
    "卸任",
    "离任",
    "辞去",
    "辞了",
    "辞掉",
    "辞职",
    "改行",
    "撤职",
    "免去",
    "开除",
    "后来",
    "冒充",
    "假扮",
    "化名",
    "伪装",
    "扮作",
    "扮成",
    "自称",
    "冒名",
    "即将",
    "将要",
    "准备",
    "想当",
    "候任",
    "不再",
    "不是",
    "并非",
    "不当",
    "没当",
    "未任",
];
/// 说的是眼下。
const NOW: &[&str] = &[
    "现在", "如今", "眼下", "目前", "当前", "现", "已经", "已", "仍然", "仍", "还",
];
/// 刚换上的。只写到哪一年的，那一年里先前是别的差事不奇怪。
const BECAME: &[&str] = &[
    "升任",
    "升为",
    "升作",
    "升了",
    "调任",
    "转任",
    "改任",
    "接任",
    "新任",
    "出任",
    "就任",
    "继任",
    "调为",
    "提升为",
    "提拔为",
    "提拔成",
    "提为",
    "任命为",
    "委任为",
    "聘为",
    "当选为",
    "当选",
    "选为",
    "当上了",
    "当上",
    "当了",
    "成了",
    "成为",
    "做了",
    "改当",
    "改做",
    "晋升为",
    "晋升",
    "荣升",
    "擢升",
];
/// 只说调去了哪里。
const MOVED: &[&str] = &["调到", "调往", "调去", "派到", "派往"];
/// 多了这几个字就是另一种职务，不是说得更细。
const QUALIFIERS: &str = "副前代原准候助伪未";
const FAMILY: &[&str] = &[
    "出身",
    "家庭",
    "世家",
    "门第",
    "子弟",
    "人家",
    "书香",
    "贵族",
    "望族",
    "官宦",
    "农民",
    "贫农",
    "雇农",
    "佃农",
    "中农",
    "富农",
    "农家",
    "农户",
    "务农",
    "佃户",
    "长工",
    "地主",
    "乡绅",
    "财主",
    "商人",
    "商户",
    "商贩",
    "商家",
    "小商",
    "富商",
    "经商",
    "买卖人",
    "资本家",
    "工人",
    "手艺人",
    "猎户",
];
/// 说的是家里还有没有人，和别的都不相干。
const ORPHAN: &[&str] = &["孤儿", "弃婴", "父母双亡", "无父无母"];
/// 说的是和说话的人比，不是哪个地方。
const RELATIVE: &[&str] = &[
    "本地", "外地", "本乡", "外乡", "同乡", "老乡", "乡下", "城里",
];
const ANCESTRAL: &[&str] = &["祖籍", "原籍", "祖上"];
const RELATIVES: &[&str] = &[
    "哥", "兄", "弟", "姐", "妹", "叔", "伯", "姑", "姨", "舅", "婶", "爷", "奶", "嫂", "少爷",
    "小姐", "娃", "丫头",
];

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut people: BTreeMap<(usize, About), (Vec<Said>, Vec<Said>)> = BTreeMap::new();
    // 刚换上的差事，另外对。
    let mut fresh: BTreeMap<usize, (Vec<Said>, Vec<Said>)> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(fact) = entry.fact() else {
            continue;
        };
        let read = match fact.attribute {
            Attribute::Role => match job(entry, fact) {
                Some(Job::Now(said)) => Some((About::Role, said)),
                Some(Job::Fresh(said)) => {
                    match table.times.span(at) {
                        Some(span) if short(span) => {
                            let (narrated, told) = fresh.entry(entry.who[0]).or_default();
                            if entry.narrated { narrated } else { told }.push((at, said));
                        }
                        Some(_) => ledger.skip(Rule::Identity, Reason::Coarse, at),
                        None => ledger.skip(Rule::Identity, table.no_time(at), at),
                    }
                    continue;
                }
                None => None,
            },
            Attribute::Origin if has(&stated(entry), ORPHAN) => {
                ledger.skip(Rule::Identity, Reason::NoRule, at);
                continue;
            }
            Attribute::Origin => {
                origin(&stated(entry)).map(|(about, said)| match origin(&around(fact, &said)) {
                    Some((raw, _)) if about == About::Native => (raw, said),
                    _ => (about, said),
                })
            }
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
    let none = (Vec::new(), Vec::new());
    for (person, (narrated, told)) in &fresh {
        let held = people.get(&(*person, About::Role)).unwrap_or(&none);
        just_changed(table, ledger, *person, &held.0, narrated, told);
    }
}

/// 写到了哪个月、哪一天。
fn short(span: Span) -> bool {
    span.closed() && span.to - span.from <= MONTH_DAYS.1
}

/// 刚换上的差事，和同一个月里写的别的差事对。
fn just_changed(
    table: &Table,
    ledger: &mut Ledger,
    person: usize,
    held: &[Said],
    fresh: &[Said],
    told: &[Said],
) {
    let near = |one: &&Said| table.times.span(one.0).is_some_and(short);
    // 上面已经挂出来的不再拿来对照。
    let mut all: Vec<&Said> = held
        .iter()
        .filter(near)
        .filter(|one| !ledger.is_hung(Rule::Identity, one.0))
        .chain(fresh)
        .collect();
    all.sort_unstable();
    let mut both = all.iter().copied().chain(told).map(|one| one.0);
    if all.len() + told.len() > MAX_TOGETHER && table.times.linked(&mut both) {
        ledger.unfinished.insert(Rule::Identity);
    }
    let names = names(table, all.iter().copied());
    let about = &About::Role;
    let sides = sides(ledger, &all);
    for (one, against) in overlapping(table, ledger, about, &all) {
        let kept = Some(Kept::LooseTime);
        let (at, said) = against;
        let person = (person, about);
        ledger.hang(draft(
            person,
            &names,
            one,
            (*at, kept),
            said,
            sides[said.as_str()],
        ));
    }
    all.retain(|one| !ledger.is_hung(Rule::Identity, one.0));
    let known = Known::new(table, about, &all);
    for (at, other) in told {
        if let Against::Differs(against) = known.against(*at, other) {
            let note = told_note(known.said[&against], other);
            let kept = &[Kept::LooseTime];
            ledger.hang_one(Rule::Identity, *at, vec![against], Vec::new(), note, kept);
        }
    }
}

fn told_note(written: &str, other: &str) -> String {
    format!("叙述里写的是“{written}”，这里说的是“{other}”。")
}

/// 每种说法出现在哪些人名底下，取最小的那个：键里用它，换了先后不变。
fn names<'a>(table: &'a Table, all: impl Iterator<Item = &'a Said>) -> HashMap<&'a str, &'a str> {
    let mut names: HashMap<&str, &str> = HashMap::new();
    for (at, other) in all {
        let fact = table.entries[*at].fact();
        let name = fact.map_or("", |fact| fact.subject.as_str());
        let least = names.entry(other).or_insert(name);
        *least = name.min(*least);
    }
    names
}

/// 每种说法各写在哪几条里。拿来对照的换成同一种说法的另一条，说的还是那一回。
fn sides<'a>(ledger: &mut Ledger, all: &[&'a Said]) -> HashMap<&'a str, usize> {
    let mut kinds: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (at, said) in all {
        kinds.entry(said).or_default().push(*at);
    }
    let kinds = kinds.into_iter();
    kinds.map(|(said, all)| (said, ledger.side(all))).collect()
}

/// 键：人名、哪一类、这种说法。参照换了，还是这一条。
fn draft(
    (person, about): (usize, &About),
    names: &HashMap<&str, &str>,
    (at, other): &Said,
    (against, kept): (usize, Option<Kept>),
    said: &str,
    side: usize,
) -> Draft {
    Draft {
        rule: Rule::Identity,
        tier: Tier::Narrated,
        key: format!("{}|{about:?}|{other}", names[other.as_str()]),
        person: Some(person),
        items: vec![*at],
        versus: vec![Versus {
            against: vec![against],
            side: vec![side],
        }],
        note: format!("同一个人有两种说法：“{other}”和“{said}”。后一种只是拿来对照，不表示它对。"),
        kept: kept.into_iter().collect(),
    }
}

/// 原话里提到它的那半句：规范值只留了“局长”“上海”，原话说的是“从前的局长”“生于上海”。
/// 原话换了说法、没提到的，给出整句。
fn around(fact: &Fact, said: &str) -> String {
    let parts = || clauses(&fact.value).filter(|part| !corrects(part));
    let found = parts().find(|part| part.contains(said));
    let found = found.map_or_else(|| parts().collect(), str::to_owned);
    tidy(&found).into_iter().collect()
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
    let Some(first) = corrected.or(narrated.first()) else {
        return;
    };
    // “江苏人”挡不住后面的“苏州人”“无锡人”：有说得更细的，拿它来对照。
    let finer = |one: &&Said| corrected.is_none() && about.place() && inside(&one.1, &first.1);
    let (reference, said) = narrated.iter().find(finer).unwrap_or(first);
    let count = narrated.len() + told.len();
    let mut all = narrated.iter().chain(told).map(|one| one.0);
    if *about == About::Role && count > MAX_TOGETHER && table.times.linked(&mut all) {
        ledger.unfinished.insert(Rule::Identity);
    }
    let agree: Vec<usize> = narrated
        .iter()
        .filter(|(_, other)| same(about, said, other))
        .map(|one| one.0)
        .collect();
    let times = Days::of(table, &agree);
    let side = ledger.side(agree);
    // 籍贯、排行不会变，不看时间；职务会变，写明是先后两段日子的说的是两回事。
    let meets = |at: usize, other: &str| match about {
        About::Role => times
            .meets(at, *reference)
            .map(|(against, kept)| (against, Some(kept))),
        _ if about.place() && within(said, other) == Within::Unsure => {
            Some((*reference, Some(Kept::PerhapsInside)))
        }
        _ => Some((*reference, None)),
    };
    let superseded = |at: usize| corrected.is_some_and(|(corrected, _)| at < *corrected);
    let names = names(table, narrated.iter());
    let draft = |one: &Said, against, said: &str, side| {
        draft((person, about), &names, one, against, said, side)
    };
    let mut standing: Vec<&Said> = Vec::new();
    let mut later: Vec<&Said> = Vec::new();
    for one in narrated {
        let at = one.0;
        if same(about, said, &one.1) {
            standing.push(one);
            continue;
        }
        match meets(at, &one.1) {
            Some(_) if superseded(at) => ledger.skip(Rule::Identity, Reason::Corrected, at),
            Some(against) => {
                standing.push(one);
                ledger.hang(draft(one, against, said, side));
            }
            None => {
                standing.push(one);
                later.push(one);
            }
        }
    }
    // 换过差事的，每一段日子里各有各的参照。
    let sides = sides(ledger, &later);
    for (one, (at, said)) in overlapping(table, ledger, about, &later) {
        let kept = Some(Kept::LooseTime);
        ledger.hang(draft(one, (*at, kept), said, sides[said.as_str()]));
    }
    let known = Known::new(table, about, &standing);
    for (at, other) in told {
        let agrees = same(about, said, other);
        if superseded(*at) && !agrees && meets(*at, other).is_some() {
            ledger.skip(Rule::Identity, Reason::Corrected, *at);
            continue;
        }
        let against = match about {
            About::Role => match known.against(*at, other) {
                Against::Agrees => None,
                Against::Differs(against) => Some((against, Some(Kept::LooseTime))),
                Against::Apart => meets(*at, other).filter(|_| !agrees),
            },
            _ if agrees || known.finds(other).next().is_some() => None,
            _ => meets(*at, other),
        };
        let Some((against, kept)) = against else {
            continue;
        };
        let written = known.said.get(&against).copied().unwrap_or(said);
        let note = told_note(written, other);
        let side = if same(about, said, written) {
            vec![side]
        } else {
            Vec::new()
        };
        let kept: Vec<Kept> = kept.into_iter().collect();
        ledger.hang_one(Rule::Identity, *at, vec![against], side, note, &kept);
    }
}

/// 哪一条、说的是什么。
type Said = (usize, String);

/// 一处，和拿来对照的那处。
type Pair<'a> = (&'a Said, &'a Said);

/// 时候碰得上、说法又不同的，两处里挂出一处，给出它和拿来对照的那处。已经挂了的不再挂，也不再拿来对照。
///
/// 有“三天后”牵着的，碰着同一天也可能是先后两段日子，得两两照实际隔的时间比。太多了只比前面一些；
/// 自己写着日子的先照日子扫一遍，再多也一处不漏。
fn overlapping<'a>(
    table: &Table,
    ledger: &mut Ledger,
    about: &About,
    all: &[&'a Said],
) -> Vec<Pair<'a>> {
    let times = &table.times;
    if !times.linked(all.iter().map(|one| one.0)) {
        return by_date(times, ledger, about, all.to_vec(), |_, _| false);
    }
    let mut rest = all.to_vec();
    let mut found = Vec::new();
    if all.len() > MAX_TOGETHER {
        let own = |one: &&Said| {
            let read = table.entries[one.0].read;
            read.is_ok_and(|read| read.at.is_some())
        };
        let own = all.iter().copied().filter(own).collect();
        let apart = |one: usize, other: usize| times.apart(one, other);
        found = by_date(times, ledger, about, own, apart);
        let hung: HashSet<usize> = found.iter().map(|pair| pair.0.0).collect();
        rest.retain(|one| !hung.contains(&one.0));
        rest.truncate(MAX_TOGETHER);
    }
    let mut kept: Vec<&Said> = Vec::new();
    for one in rest {
        let clash = |other: &&&Said| {
            let met = times.near(one.0, other.0) && !times.apart(one.0, other.0);
            met && !same(about, &one.1, &other.1)
        };
        match kept.iter().find(clash) {
            Some(against) => found.push((one, *against)),
            None => kept.push(one),
        }
    }
    found
}

/// 照开头先后扫过去，手上只留还没完、没挂的：它们都碰着眼下这一天，所以彼此说法都合得上。
/// `apart` 是日子碰得上、却另写明了一先一后的。
fn by_date<'a>(
    times: &Timeline,
    ledger: &mut Ledger,
    about: &About,
    all: Vec<&'a Said>,
    apart: impl Fn(usize, usize) -> bool,
) -> Vec<Pair<'a>> {
    let mut order: Vec<(&Said, Span)> = all
        .into_iter()
        .filter_map(|one| Some((one, times.span(one.0)?)))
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
        let meets = |other: &usize| !apart(one.0, *other);
        let first = other.iter().filter_map(|said| {
            let mut all = open[said].iter();
            all.find(|(at, _)| meets(at)).map(|(_, one)| one.0)
        });
        let first = first.min_by_key(|one| one.0);
        if let Some(first) = first.filter(|first| first.0 < one.0) {
            found.push((one, first));
            continue;
        }
        for said in other {
            let all = open.remove(said).into_iter().flatten();
            let (hung, left): (BTreeMap<_, _>, BTreeMap<_, _>) = all.partition(|(at, _)| meets(at));
            found.extend(hung.into_values().map(|(hung, _)| (hung, one)));
            if !left.is_empty() {
                open.insert(said, left);
            }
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
struct Known<'t> {
    about: &'t About,
    kinds: BTreeMap<&'t str, Days<'t>>,
    all: Days<'t>,
    said: HashMap<usize, &'t str>,
}

impl<'t> Known<'t> {
    fn new(table: &'t Table, about: &'t About, standing: &[&'t Said]) -> Self {
        let mut kinds: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for (at, said) in standing {
            kinds.entry(said).or_default().push(*at);
        }
        let all: Vec<usize> = standing.iter().map(|one| one.0).collect();
        Self {
            about,
            kinds: kinds
                .into_iter()
                .map(|(said, all)| (said, Days::of(table, &all)))
                .collect(),
            all: Days::of(table, &all),
            said: standing.iter().map(|one| (one.0, one.1.as_str())).collect(),
        }
    }

    /// 和这种说法合得上的几种：一样的，和前面几种里说得更粗、更细的。
    fn finds(&self, other: &str) -> impl Iterator<Item = &Days<'t>> {
        let exact = self.kinds.get(other);
        let near = self.kinds.iter().take(COMPARED);
        exact.into_iter().chain(
            near.filter(move |(said, _)| **said != other && same(self.about, said, other))
                .map(|one| one.1),
        )
    }

    fn against(&self, at: usize, other: &str) -> Against {
        if self.finds(other).any(|days| days.touch(at).is_some()) {
            return Against::Agrees;
        }
        let touched = self.all.touch(at);
        if let Some(at) = touched.filter(|at| !same(self.about, self.said[at], other)) {
            return Against::Differs(at);
        }
        // 没写时间的，叙述里有过这种说法就算合得上。
        if self.finds(other).any(|days| days.meets(at, 0).is_some()) {
            Against::Agrees
        } else {
            Against::Apart
        }
    }
}

/// 一种说法各在什么时候说的。
struct Days<'t> {
    times: &'t Timeline,
    members: Vec<usize>,
    spans: Spans,
    /// 牵在哪几串上。
    webs: HashSet<usize>,
    /// 都有起止。
    closed: bool,
}

impl<'t> Days<'t> {
    fn of(table: &'t Table, members: &[usize]) -> Self {
        let times = &table.times;
        let spans = members.iter().filter_map(|&at| Some((times.span(at)?, at)));
        Self {
            times,
            spans: Spans::new(spans.collect()),
            webs: members.iter().filter_map(|&at| times.web(at)).collect(),
            closed: members.iter().all(|&at| times.closed(at).is_some()),
            members: members.to_vec(),
        }
    }

    /// 时候碰得上的是哪一条。
    fn touch(&self, at: usize) -> Option<usize> {
        let times = self.times;
        let span = times.span(at);
        let found = span.and_then(|span| self.spans.touch(span));
        let linked = times.web(at).is_some_and(|web| self.webs.contains(&web));
        if !linked {
            return found;
        }
        // 日子碰得上，照“三天后”算却是一先一后的，不算碰上；没写日子的，靠它才知道碰得上。
        let meets = |one: &usize| times.near(*one, at) && !times.apart(*one, at);
        let mut members = self.members.iter().copied().take(MAX_TOGETHER);
        found.filter(meets).or_else(|| members.find(meets))
    }

    /// 可能是同一段日子的，给出拿哪一条对照、为什么还留着；写明了是先后两段日子的是 `None`。
    fn meets(&self, at: usize, reference: usize) -> Option<(usize, Kept)> {
        if let Some(at) = self.touch(at) {
            return Some((at, Kept::LooseTime));
        }
        let mut members = self.members.iter().take(MAX_TOGETHER);
        let dated = self.closed && self.times.closed(at).is_some();
        let apart = dated || members.all(|&one| self.times.near(one, at));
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
        _ if about.place() => within(one, other) == Within::Same,
        // “农民家庭”没说是哪一等，和“贫农”“地主”都合得上。
        About::Family => {
            let loose = |text: &str| text.contains("农民") || text.contains("农家");
            let land = |text: &str| text.contains('农') || text.contains("地主");
            one.contains(other)
                || other.contains(one)
                || land(one) && land(other) && (loose(one) || loose(other))
        }
        _ => one.contains(other) || other.contains(one),
    }
}

impl About {
    /// 说的是哪个地方。
    fn place(&self) -> bool {
        matches!(self, Self::Native | Self::Birthplace | Self::Ancestral)
    }
}

/// `fine` 说的是 `plain` 里头的哪一处。“江苏苏州”和“苏州”一样细。
fn inside(fine: &str, plain: &str) -> bool {
    let bare = located(plain).is_some_and(|one| one.1.is_none());
    let more = fine.len() > plain.len() && fine.starts_with(plain);
    let city = bare && located(fine).is_some_and(|one| one.1.is_some());
    (more || city) && within(fine, plain) == Within::Same
}

/// “语文老师”是说得更细的“老师”，“副局长”不是“局长”。
fn finer(fine: &str, plain: &str) -> bool {
    fine.match_indices(plain)
        .any(|(at, _)| !fine[..at].ends_with(|c| QUALIFIERS.contains(c)))
}

/// 眼下是什么差事，还是刚换上的。
enum Job {
    Now(String),
    Fresh(String),
}

/// 说的不是眼下的差事、认不出是什么差事的是 `None`。
fn job(entry: &Entry, fact: &Fact) -> Option<Job> {
    let said = match job_in(&stated(entry))? {
        Job::Now(said) => said,
        fresh => return Some(fresh),
    };
    Some(match job_in(&around(fact, &said))? {
        Job::Now(_) => Job::Now(said),
        Job::Fresh(_) => Job::Fresh(said),
    })
}

fn job_in(said: &str) -> Option<Job> {
    // “前局长”“原教员”。“前敌总指挥”“原料员”不是。
    let was = said.strip_prefix(['前', '原']);
    let was = was.is_some_and(|rest| !rest.starts_with(['敌', '锋', '台', '线', '卫', '料']));
    if was || has(said, NOT_NOW) {
        return None;
    }
    let mut text = said;
    for word in NOW {
        text = text.strip_prefix(word).unwrap_or(text);
    }
    let after = |words: &[&str]| {
        let ends = words
            .iter()
            .filter_map(|word| Some(text.rfind(word)? + word.len()));
        ends.max()
    };
    if let Some(at) = after(BECAME) {
        return role(&text[at..]).map(Job::Fresh);
    }
    // “升连长”。“升旗手”是差事。
    let raised = text.strip_prefix('升');
    if let Some(rest) = raised.filter(|rest| !rest.starts_with(['旗', '降', '学'])) {
        return role(rest).map(Job::Fresh);
    }
    if has(text, MOVED) {
        let at = after(&["当", "任", "做"])?;
        return role(&text[at..]).map(Job::Fresh);
    }
    role(text).map(Job::Now)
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

/// 说的是籍贯、出生地、家世、哪一族里的哪一样，是什么。
fn origin(said: &str) -> Option<(About, String)> {
    if has(said, RELATIVE) {
        return None;
    }
    let about = if has(said, FAMILY) {
        About::Family
    } else if has(said, ANCESTRAL) {
        About::Ancestral
    } else if has(said, &["生于", "生在", "出生"]) {
        About::Birthplace
    } else if said.trim_end_matches('人').ends_with('族') {
        About::People
    } else {
        About::Native
    };
    let mut text = said.to_owned();
    for word in [
        "祖籍",
        "原籍",
        "祖上",
        "籍贯",
        "出生地",
        "出生于",
        "出生在",
        "出生",
        "生于",
        "生在",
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
