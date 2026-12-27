//! 年龄：每处换成生年区间，被最多区间盖住的那一年作参照，不在里面的各出一条。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, BinaryHeap},
};

use ai7_protocol::work::archive::{AgeBasis, Attribute};

use super::{
    Reason, Rule,
    calendar::{self, Day},
    ledger::Ledger,
    number::{self, leading, tidy},
    table::{Entry, Table},
    time::{self, OPEN, Span},
    timeline::{ANY, Timeline},
    tuning::*,
    words::{corrects, has},
};

/// 一处说的岁数：从几岁到几岁，自己写明的是周岁还是虚岁。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Years {
    from: i64,
    to: i64,
    basis: Option<AgeBasis>,
}

/// 一条事实推出来的出生日子。
#[derive(Clone, Copy)]
struct Claim {
    at: usize,
    /// 在哪天到哪天出生。书中时间不全的，有一头很远。
    born: Span,
    /// 在这一条的时候以前多少天出生。自己写着出生日子的没有。
    ago: Option<Span>,
}

impl Claim {
    /// 两处推出来的凑不到一起。日子写得粗、没写日子的，照两处之间实际隔了多久算。
    fn clashes(&self, other: &Self, times: &Timeline) -> bool {
        // `one` 至少比 `two` 晚这么久，照岁数算却到不了那么久。
        let late = |one: &Self, two: &Self| {
            let (Some(one_ago), Some(two_ago)) = (one.ago, two.ago) else {
                return false;
            };
            let days = times.least(two.at, one.at);
            days.is_some_and(|days| days > one_ago.to - two_ago.from)
        };
        !self.born.touches(other.born) || late(self, other) || late(other, self)
    }
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut people: BTreeMap<usize, (Vec<Claim>, Vec<Claim>)> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        match born(table, at) {
            None => {}
            Some(Err(reason)) => ledger.skip(Rule::Age, reason, at),
            Some(Ok(claim)) => {
                let (narrated, told) = people.entry(entry.who[0]).or_default();
                if entry.narrated { narrated } else { told }.push(claim);
            }
        }
    }
    for (narrated, told) in people.values() {
        // 只有人物嘴里的说法，没有叙述可以对。
        if !narrated.is_empty() {
            compare(table, ledger, narrated, told);
        }
    }
}

fn compare(table: &Table, ledger: &mut Ledger, narrated: &[Claim], told: &[Claim]) {
    // 书里更正过的，以最后一次更正为准。
    let corrected = narrated.iter().rev().find(|claim| {
        let fact = table.entries[claim.at].fact();
        fact.is_some_and(|fact| corrects(&fact.value))
    });
    let superseded = |claim: &Claim| corrected.is_some_and(|corrected| claim.at < corrected.at);
    let dated = |all: &[Claim]| -> Vec<Claim> {
        all.iter()
            .filter(|claim| claim.born.closed())
            .copied()
            .collect()
    };
    let within = corrected.map(|claim| claim.born);
    let point = most_covered(table, &dated(narrated), within.filter(|born| born.closed()));
    let holds = |claim: &Claim| claim.born.from <= point && point <= claim.born.to;
    let agree: Vec<Claim> = dated(narrated).into_iter().filter(holds).collect();
    // 和参照年份对不上的，和这两条里靠它那边的一条一定没有重合。
    let first = agree.iter().min_by_key(|claim| claim.born.to);
    let last = agree
        .iter()
        .max_by_key(|claim| (claim.born.from, Reverse(claim.at)));
    if let (Some(first), Some(last)) = (first, last) {
        let side = ledger.side(agree.iter().map(|claim| claim.at).collect());
        for claim in narrated.iter().chain(told).filter(|claim| !holds(claim)) {
            let against = if claim.born.from > point { first } else { last };
            if claim.born.touches(against.born) {
                continue;
            }
            if superseded(claim) {
                ledger.skip(Rule::Age, Reason::Corrected, claim.at);
                continue;
            }
            let note = format!(
                "同一个人的年龄推出来的出生时间对不上：这一处{}，对照的那一处{}。拿来对照的只是和别处合得上的最多，不表示它对。",
                describe(claim.born),
                describe(against.born),
            );
            ledger.hang_one(Rule::Age, claim.at, vec![against.at], vec![side], note, &[]);
        }
    }
    let all = || narrated.iter().chain(told);
    if !table.times.linked(all().map(|claim| claim.at)) && all().all(|claim| claim.born.closed()) {
        return;
    }
    strays(table, ledger, narrated, told);
    // 有“三天后”牵着的，再两两照实际隔的时间比。上面挂了的不再拿来对照。
    let mut rest: Vec<Claim> = narrated
        .iter()
        .filter(|claim| !ledger.is_hung(Rule::Age, claim.at))
        .copied()
        .collect();
    if rest.len() > MAX_TOGETHER {
        ledger.unfinished.insert(Rule::Age);
        rest.truncate(MAX_TOGETHER);
    }
    let clashes = |one: &Claim, other: &Claim| one.clashes(other, &table.times);
    let support = |one: &Claim| rest.iter().filter(|other| !clashes(one, other)).count();
    let mut order: Vec<(_, Claim)> = rest
        .iter()
        .map(|claim| {
            let first = corrected.is_some_and(|corrected| corrected.at == claim.at);
            let known = agree.iter().any(|one| one.at == claim.at);
            let tag = table.entries[claim.at].tag.as_str();
            (
                (!first, !known, Reverse(support(claim)), tag, claim.at),
                *claim,
            )
        })
        .collect();
    order.sort_by_key(|one| one.0);
    // 合得上的留下作参照，和留下的哪一条合不上就挂出来。
    let mut kept: Vec<Claim> = Vec::new();
    let mut hung: Vec<(Claim, Claim)> = Vec::new();
    for (_, claim) in order {
        match kept.iter().find(|one| clashes(one, &claim)) {
            Some(against) => hung.push((claim, *against)),
            None => kept.push(claim),
        }
    }
    for claim in told
        .iter()
        .filter(|claim| !ledger.is_hung(Rule::Age, claim.at))
    {
        let against = kept.iter().find(|one| clashes(one, claim));
        hung.extend(against.map(|against| (*claim, *against)));
    }
    let side = ledger.side(kept.iter().map(|claim| claim.at).collect());
    for (claim, against) in hung {
        if superseded(&claim) {
            ledger.skip(Rule::Age, Reason::Corrected, claim.at);
            continue;
        }
        let note = format!(
            "同一个人的年龄和中间隔的时间对不上：“{}”和“{}”。拿来对照的只是和别处合得上的最多，不表示它对。",
            table.entries[claim.at].name(),
            table.entries[against.at].name(),
        );
        ledger.hang_one(Rule::Age, claim.at, vec![against.at], vec![side], note, &[]);
    }
}

/// 没有日子、和这个人别的岁数又都不在一条线上的，没法对。
fn strays(table: &Table, ledger: &mut Ledger, narrated: &[Claim], told: &[Claim]) {
    let all: Vec<usize> = narrated.iter().chain(told).map(|claim| claim.at).collect();
    let mut webs: BTreeMap<usize, usize> = BTreeMap::new();
    for web in all.iter().filter_map(|&at| table.times.web(at)) {
        *webs.entry(web).or_default() += 1;
    }
    for claim in narrated.iter().chain(told) {
        let known = claim.born.from > -OPEN / 2 || claim.born.to < OPEN / 2;
        let linked = table.times.web(claim.at).is_some_and(|web| webs[&web] > 1);
        if !linked && !(known && all.len() > 1) && !claim.born.closed() {
            ledger.skip(Rule::Age, table.no_time(claim.at), claim.at);
        }
    }
}

fn describe(born: Span) -> String {
    let (from, to) = (calendar::year_of(born.from), calendar::year_of(born.to));
    if from == to {
        format!("推到{from}年")
    } else {
        format!("推到{from}至{to}年")
    }
}

/// 被最多区间盖住的一天。一样多时取盖着指纹最小那条的，免得换了先后参照就变。
fn most_covered(table: &Table, claims: &[Claim], within: Option<Span>) -> Day {
    let mut order: Vec<Claim> = claims
        .iter()
        .filter(|claim| within.is_none_or(|within| claim.born.touches(within)))
        .map(|claim| Claim {
            born: Span {
                from: within.map_or(claim.born.from, |within| claim.born.from.max(within.from)),
                to: claim.born.to,
            },
            ..*claim
        })
        .collect();
    order.sort_by_key(|claim| claim.born.from);
    let tag = |claim: &Claim| (table.entries[claim.at].tag.as_str(), claim.at);
    let mut open = BinaryHeap::new();
    let mut covering = BTreeSet::new();
    let mut best = (0, Reverse(("", 0)), 0);
    for (at, claim) in order.iter().enumerate() {
        open.push(Reverse((claim.born.to, at)));
        covering.insert(tag(claim));
        while let Some(&Reverse((to, over))) = open.peek()
            && to < claim.born.from
        {
            open.pop();
            covering.remove(&tag(&order[over]));
        }
        let smallest = covering.first().copied().unwrap_or_default();
        let found = (covering.len(), Reverse(smallest), claim.born.from);
        if (found.0, found.1) > (best.0, best.1) {
            best = found;
        }
    }
    best.2
}

/// 这条事实说的是哪天到哪天出生。和年龄无关的是 `None`。
fn born(table: &Table, at: usize) -> Option<Result<Claim, Reason>> {
    let entry = &table.entries[at];
    let fact = entry.fact()?;
    let ago = match fact.attribute {
        Attribute::Birth => {
            let read = |text: &str| time::parse(text).ok()?.at.filter(|at| at.closed());
            let said = read(&fact.value).or_else(|| read(fact.normalized.as_deref()?));
            if let Some(span) = said {
                let born = birthday(span);
                return Some(Ok(Claim {
                    at,
                    born,
                    ago: None,
                }));
            }
            Span { from: 0, to: 0 }
        }
        Attribute::Age => match stated(entry) {
            Ok(years) => days_ago(years, fact.age_basis),
            Err(reason) => return Some(Err(reason)),
        },
        _ => return None,
    };
    let when = table.times.span(at);
    if when.is_none() && table.times.web(at).is_none() {
        return Some(Err(table.no_time(at)));
    }
    let born = match table.times.closed(at) {
        Some(when) if fact.attribute == Attribute::Birth => birthday(when),
        // 上面认得出岁数，这里也认得出。
        Some(when) => {
            let written = entry.read.ok().is_some_and(|reading| reading.at.is_some());
            counted_back(when, written, stated(entry).ok()?, fact.age_basis)
        }
        None => when.map_or(ANY, |when| Span {
            from: (when.from - ago.to).max(-OPEN),
            to: (when.to - ago.from).min(OPEN),
        }),
    };
    Some(Ok(Claim {
        at,
        born,
        ago: Some(ago),
    }))
}

/// 写到年初那一两个月、还没过年的，按农历算是头一年生的。
fn birthday(span: Span) -> Span {
    let year = calendar::year_of(span.to);
    if span.to >= calendar::new_year(year).1 {
        return span;
    }
    Span {
        from: span.from.min(calendar::day(year, 1, 1) - 1),
        to: span.to,
    }
}

/// 这么大的人是多少天以前生的。
///
/// 周岁：过没过生日差一年；虚岁：生下来一岁，过年长一岁；没写明的两样都算。
fn days_ago(years: Years, declared: AgeBasis) -> Span {
    let full = Span {
        from: years.from * YEAR_DAYS.0,
        to: (years.to + 1) * YEAR_DAYS.1,
    };
    let nominal = Span {
        from: (years.from - 2).max(0) * YEAR_DAYS.0,
        to: years.to * YEAR_DAYS.1,
    };
    by_basis(basis(years, declared), full, nominal)
}

/// 自己写明的比没标的作准；两边说得不一样，两样都算。
fn basis(years: Years, declared: AgeBasis) -> AgeBasis {
    match (years.basis, declared) {
        (Some(said), AgeBasis::Unknown) => said,
        (Some(said), declared) if said != declared => AgeBasis::Unknown,
        (_, declared) => declared,
    }
}

/// 写着日子的，照公历、农历的年头算是哪些年生的。
///
/// `written` 说明日子是自己写的，不是从“两年后”推的。
fn counted_back(when: Span, written: bool, years: Years, declared: AgeBasis) -> Span {
    let Span { from, to } = when;
    let (mut first, mut last) = (calendar::year_of(from), calendar::year_of(to));
    let (mut lunar_first, mut lunar_last) = (
        calendar::lunar_year_of(from).0,
        calendar::lunar_year_of(to).1,
    );
    if written && to - from >= 300 {
        // 只写到哪一年的就按那一年算，不管年头年尾那一两个月。
        if last > first && to < calendar::new_year(last).1 {
            last -= 1;
        }
        first = first.min(last);
        (lunar_first, lunar_last) = (first, last);
    }
    let year = |from: i64, to: i64| Span {
        from: calendar::day(from, 1, 1),
        to: calendar::day(to, 12, 31),
    };
    by_basis(
        basis(years, declared),
        year(first - years.to - 1, last - years.from),
        year(lunar_first - years.to + 1, lunar_last - years.from + 1),
    )
}

fn by_basis(basis: AgeBasis, full: Span, nominal: Span) -> Span {
    match basis {
        AgeBasis::Full => full,
        AgeBasis::Nominal => nominal,
        AgeBasis::Unknown => Span {
            from: full.from.min(nominal.from),
            to: full.to.max(nominal.to),
        },
    }
}

/// 一段话里认出几处岁数。
enum Said {
    Nothing,
    One(Years),
    Many,
}

/// 以原话为准；原话认不出才看规范值。原话说得含糊、规范值却是确数的，不当确数。
fn stated(entry: &Entry) -> Result<Years, Reason> {
    let fact = entry.fact().ok_or(Reason::Value)?;
    let normalized = fact.normalized.as_deref().map_or(Said::Nothing, read);
    let vague = |text: &str| {
        let (_, ahead, ago) = other_years(&tidy(text));
        has(text, VAGUE) || has(text, SOMEWHERE) || ahead + ago > 0
    };
    match (read(&fact.value), normalized) {
        (Said::One(raw), Said::One(normal)) if raw.to < normal.from || normal.to < raw.from => {
            Err(Reason::Mismatch)
        }
        (Said::One(raw), _) => Ok(raw),
        (_, Said::One(normal)) if vague(&fact.value) => Ok(about(normal)),
        (_, Said::One(normal)) => Ok(normal),
        _ => Err(Reason::Value),
    }
}

/// 本身就是岁数的词。
const AGE_WORDS: &[(&[&str], i64, i64)] = &[
    (&["天命之年", "知天命", "知命之年", "半百"], 50, 50),
    (&["花甲", "耳顺", "甲子之年"], 60, 60),
    (&["古稀"], 70, 70),
    (&["而立"], 30, 30),
    (&["不惑"], 40, 40),
    (&["弱冠"], 20, 20),
    (&["及笄", "束发"], 15, 15),
    (&["豆蔻"], 13, 14),
    (&["耄耋"], 80, 90),
    (&["期颐"], 100, 100),
    (&["垂髫", "总角"], 5, 12),
];
/// 写在岁数前面的：不到、超过、大约。长的写在前面。
const NEARLY: &[&str] = &[
    "不超过",
    "没超过",
    "没过",
    "未过",
    "没有",
    "还没",
    "年近",
    "将近",
    "接近",
    "临近",
    "快要",
    "眼看",
    "就要",
    "即将",
    "快到",
    "将满",
    "快满",
    "差一点",
    "差点",
    "眼瞅",
    "眼见",
    "不到",
    "未到",
    "没到",
    "未满",
    "不满",
    "不足",
    "未及",
    "顶多",
    "最多",
    "至多",
    "近",
    "快",
    "奔",
];
const OVER: &[&str] = &[
    "不止", "不只", "年过", "年逾", "已过", "超过", "过了", "刚过", "已逾", "少说", "至少", "起码",
    "逾", "过", "足",
];
const ROUGHLY: &[&str] = &[
    "大约",
    "大概",
    "约莫",
    "约摸",
    "差不多",
    "估摸",
    "估计",
    "看上去",
    "看起来",
    "看去",
    "看来",
    "看着",
    "瞧着",
    "像是",
    "好像",
    "似乎",
    "仿佛",
    "也许",
    "可能",
    "恐怕",
    "貌似",
    "好似",
    "看似",
    "想来",
    "看样子",
    "看模样",
    "看面相",
    "瞧样子",
    "瞧模样",
    "模样",
    "样子",
    "约",
    "像",
    "怕",
    "总",
];
/// 隔着别的话也管得到岁数的：“看模样这人有四十岁”“看上去是条四十岁的汉子”。
/// 单个字的“约”“快”不算：“约好”“快步”。
const SOMEWHERE: &[&str] = &[
    "大约",
    "大概",
    "约莫",
    "约摸",
    "差不多",
    "估摸",
    "估计",
    "好像",
    "似乎",
    "仿佛",
    "也许",
    "恐怕",
    "貌似",
    "好似",
    "像是",
    "像个",
    "看上",
    "看起",
    "看来",
    "看去",
    "看着",
    "看样",
    "看模",
    "看面",
    "看相",
    "看年",
    "看神",
    "看外",
    "看身",
    "看打扮",
    "看穿",
    "看似",
    "看他",
    "看她",
    "看这",
    "看那",
    "瞧着",
    "瞧他",
    "瞧她",
    "瞧上",
    "瞧样",
    "瞧模",
    "年近",
    "将近",
    "接近",
    "快要",
    "眼看",
    "眼瞅",
];
/// 说的不是他现在多大：“不像四十岁”“离四十岁还有两年”“活不到四十岁”。
const NOT_HIS: &[&str] = &[
    "不像",
    "看不出",
    "哪有",
    "哪像",
    "不是",
    "并非",
    "要是",
    "如果",
    "假如",
    "倘若",
    "活到",
    "活不",
    "活过",
    "谎称",
    "谎报",
    "虚报",
    "自称",
    "号称",
    "冒充",
];
/// 夹在“大约”“快”和岁数中间，或者只是起头，不改岁数的意思。
const FILLERS: &[&str] = &[
    "不过", "其实", "那年", "当时", "已经", "刚刚", "整整", "他", "她", "也", "就", "都", "才",
    "只", "刚", "正", "有", "是", "了", "着", "得", "的", "要", "该", "已", "还", "这", "那", "人",
    "一个", "一位", "一条", "个", "位", "条", "再",
];
/// 说的就是年纪。
const AGED: &[(&str, Option<AgeBasis>)] = &[
    ("虚岁", Some(AgeBasis::Nominal)),
    ("虚龄", Some(AgeBasis::Nominal)),
    ("虚", Some(AgeBasis::Nominal)),
    ("周岁", Some(AgeBasis::Full)),
    ("年满", Some(AgeBasis::Full)),
    ("已满", Some(AgeBasis::Full)),
    ("刚满", Some(AgeBasis::Full)),
    ("刚刚满", Some(AgeBasis::Full)),
    ("年方", None),
    ("年届", None),
    ("年已", None),
    ("今年", None),
    ("时年", None),
    ("现年", None),
    ("享年", None),
    ("年纪", None),
    ("年龄", None),
];
/// 写在岁数后面的。
const NOT_YET: &[&str] = &["不到", "未到", "没到", "未满", "不满", "不足"];
const JUST: &[&str] = &["出头", "挂零", "冒头"];
const MORE: &[&str] = &[
    "开外", "以上", "往上", "朝上", "不止", "不只", "好几", "过了", "刚过", "已过", "有余", "多",
];
const ABOUT: &[&str] = &[
    "怕是",
    "怕有",
    "恐怕",
    "总有",
    "大概",
    "大约",
    "估计",
    "差不多",
    "上下",
    "左右",
    "光景",
    "模样",
    "样子",
    "前后",
    "左近",
    "边上",
];
/// 隔着别的话写在句末的：“四十岁的人模样”。数字后面没写着“岁”的不算：“一副老人模样”。
const LAST: &[&str] = &["模样", "样子", "光景", "上下", "左右", "左近", "前后"];
const TRAILING: &[&str] = &[
    "要", "有", "了", "的", "还", "都", "也", "早", "就", "刚", "已", "年纪",
];
/// 原话里有这些，就不是确数。
const VAGUE: &[&str] = &[
    "近",
    "快",
    "奔",
    "眼看",
    "不到",
    "没到",
    "未满",
    "不满",
    "过",
    "逾",
    "约",
    "大概",
    "差不多",
    "估",
    "看上去",
    "看起来",
    "看着",
    "像",
    "似乎",
    "仿佛",
    "怕",
    "上下",
    "左右",
    "光景",
    "模样",
    "样子",
    "出头",
    "开外",
    "多",
    "几",
    "来岁",
    "余",
    "顶多",
    "至少",
    "少说",
];

fn about(years: Years) -> Years {
    let slack = |age: i64| (age * ABOUT_PERCENT / 100).max(ROUND_AGE_SLACK);
    Years {
        from: (years.from - slack(years.from)).max(0),
        to: years.to + slack(years.to),
        ..years
    }
}

fn read(text: &str) -> Said {
    let mut found: Vec<Years> = Vec::new();
    // “看着老相，其实才四十岁”：前半句的“看着”管不到后半句。
    // “再过两年，就四十岁了”“看样子，四十岁”：前半句只说了这个的，管得到。
    let mut ahead: Vec<char> = Vec::new();
    for clause in text.split(['，', '。', '；', '！', '？', ',', ';', '!', '?', '\n']) {
        let mut chars = std::mem::take(&mut ahead);
        chars.extend(tidy(clause));
        let hedge = Hedge::before(&chars);
        if hedge.plain && hedge.any() {
            ahead = chars;
            continue;
        }
        let mut at = 0;
        while at < chars.len() {
            let word = AGE_WORDS
                .iter()
                .find_map(|(words, from, to)| Some((leading(&chars[at..], words)?, *from, *to)));
            if let Some((len, from, to)) = word {
                let mut hedge = Hedge::before(&chars[..at]);
                hedge.after(&chars[at + len..], true);
                hedge.word = true;
                let basis = None;
                if !hedge.not_his {
                    found.push(hedge.shade(Years { from, to, basis }));
                }
                at += len;
            } else if let Some(count) = number::read(&chars, at) {
                found.extend(counted(&chars, at, count));
                at = count.end;
            } else {
                at += 1;
            }
        }
    }
    found.dedup();
    match found[..] {
        [] => Said::Nothing,
        [one] => Said::One(one),
        _ => Said::Many,
    }
}

/// 这个数是不是岁数，是就带上前后的“约”“近”“出头”。
fn counted(chars: &[char], at: usize, mut count: number::Count) -> Option<Years> {
    let (before, mut after) = (&chars[..at], &chars[count.end..]);
    // “四旬”是四十岁上下。“三旬后”是三十天以后。
    let tens = (2..10).contains(&count.to) && after.first() == Some(&'旬');
    let tens = tens && !matches!(after.get(1), Some('后' | '前' | '之' | '以' | '内'));
    if tens {
        after = &after[1..];
    }
    // “奔四的人”说的是奔四十。
    let short = matches!(before.last(), Some('奔')) && after.first() != Some(&'岁');
    if tens || short && count.to < 10 {
        (count.from, count.to) = (count.from * 10, count.to * 10);
    }
    // “大他三岁”是差几岁。“约”前面的“大”不是。
    let mut lead = before;
    while let [rest @ .., '他' | '她' | '它' | '你' | '我' | '了'] = lead {
        lead = rest;
    }
    if matches!(lead.last(), Some('大' | '小' | '长' | '差' | '第')) {
        return None;
    }
    let marked = |chars: &[char]| match chars {
        ['周' | '足' | '整', '岁', ..] => Some((2, Some(AgeBasis::Full))),
        ['虚', '岁', ..] => Some((2, Some(AgeBasis::Nominal))),
        ['岁', ..] => Some((1, None)),
        _ => None,
    };
    let mut hedge = Hedge::before(before);
    if hedge.not_his || matches!(lead.last(), Some('离' | '距')) {
        return None;
    }
    let mut basis = hedge.basis;
    if let Some((len, said)) = marked(after) {
        let rest = &after[len..];
        // “三十岁以下”从几岁起不知道；“五十岁差两岁”不是五十。
        let open = [
            "以下", "以内", "差", "还差", "欠", "以前", "以后", "之前", "之后",
        ];
        if leading(rest, &open).is_some() {
            return None;
        }
        hedge.after(rest, true);
        basis = basis.or(said);
    } else if tens {
        hedge.after(after, true);
        hedge.rough |= !(hedge.nearly || hedge.over || hedge.just);
    } else {
        // 没写“岁”的，要么自己成句，要么紧跟着“出头”“上下”。
        let shaded = hedge.after(after, false);
        let alone = [&[][..], &['了'], &['的', '人'], &['的', '人', '了']].contains(&after);
        if !shaded && !(alone && hedge.plain) {
            return None;
        }
    }
    // “二十出头岁”少见，“十七岁出头”常见，两处都看。
    Some(hedge.shade(Years {
        from: count.from,
        to: count.to,
        basis,
    }))
}

/// 岁数前后的“约”“近”“出头”“以上”。
#[derive(Debug, Clone, Copy, Default)]
struct Hedge {
    nearly: bool,
    over: bool,
    just: bool,
    rough: bool,
    /// “半百”“花甲”这样的说法。
    word: bool,
    /// 说的不是他现在多大。
    not_his: bool,
    /// “明年四十岁”“五年前四十岁”：眼下可能还差几岁、可能已经多了几岁。
    /// 这一条写的时间是说话那天，还是到了岁数那天，分不清，两样都算。
    ahead: i64,
    ago: i64,
    basis: Option<AgeBasis>,
    /// 前面没有别的话，或者说明了讲的是年纪。
    plain: bool,
}

impl Hedge {
    /// 有没有说不是正好这么大。
    fn any(self) -> bool {
        self.nearly || self.over || self.rough || self.ahead > 0 || self.ago > 0
    }

    /// 从岁数往前一个词一个词地认，中间隔着“有”“是”也认得到。
    fn before(chars: &[char]) -> Self {
        let (text, ahead, ago) = other_years(chars);
        let mut found = Self {
            ahead,
            ago,
            ..Self::default()
        };
        if has(&text, NOT_HIS) {
            found.not_his = true;
            return found;
        }
        let mut rest = text.as_str();
        let mut aged = false;
        fn cut<'t>(text: &'t str, words: &[&str]) -> Option<&'t str> {
            words.iter().find_map(|word| text.strip_suffix(word))
        }
        loop {
            let basis = AGED
                .iter()
                .filter_map(|(word, basis)| Some((rest.strip_suffix(word)?, *basis)))
                .min_by_key(|one| one.0.len());
            rest = if let Some((rest, basis)) = basis {
                aged = true;
                found.basis = found.basis.or(basis);
                rest
            } else if let Some(rest) = cut(rest, NEARLY) {
                found.nearly = true;
                rest
            } else if let Some(rest) = cut(rest, &FILLERS[..1]) {
                // “不过四十岁”是才四十岁，不是“过四十岁”。
                rest
            } else if let Some(rest) = cut(rest, OVER) {
                found.over = true;
                rest
            } else if let Some(rest) = cut(rest, ROUGHLY) {
                found.rough = true;
                rest
            } else if let Some(rest) = cut(rest, FILLERS) {
                rest
            } else {
                break;
            };
        }
        found.plain = aged || rest.is_empty();
        if !found.nearly && !found.over {
            found.rough |= has(rest, SOMEWHERE);
        }
        found
    }

    /// 岁数后面紧跟着的。`aged` 说明前面写明了是岁数，那么隔着别的话、写在句末的也算。给出有没有。
    fn after(&mut self, chars: &[char], aged: bool) -> bool {
        let text: String = chars.iter().collect();
        let text = text.trim_end_matches('了');
        let mut any = aged && LAST.iter().any(|word| text.ends_with(word));
        self.rough |= any;
        let mut rest = chars;
        loop {
            let kinds = [
                (NOT_YET, &mut self.nearly),
                (JUST, &mut self.just),
                (MORE, &mut self.over),
                (ABOUT, &mut self.rough),
            ];
            let mut len = None;
            for (words, found) in kinds {
                if let Some(found_len) = leading(rest, words) {
                    *found = true;
                    len = Some(found_len);
                    break;
                }
            }
            any |= len.is_some();
            let Some(len) = len.or_else(|| leading(rest, TRAILING)) else {
                return any;
            };
            rest = &rest[len..];
        }
    }

    /// 把岁数放宽。
    fn shade(self, years: Years) -> Years {
        let Years { from, to, basis } = years;
        let (from, to) = if self.nearly {
            (
                from - (from * NEARLY_PERCENT / 100).max(ROUND_AGE_SLACK),
                to,
            )
        } else if self.over {
            (from, to + if from % 10 == 0 { WELL_OVER } else { 1 })
        } else if self.just {
            (from, to + JUST_OVER)
        } else if self.word && !self.rough {
            (from - ROUND_AGE_SLACK, to + ROUND_AGE_SLACK)
        } else {
            (from, to)
        };
        let years = Years {
            from: (from - self.ahead).max(0),
            to: to + self.ago,
            basis,
        };
        if self.rough { about(years) } else { years }
    }
}

/// 岁数说的不是眼下：“明年四十岁”“再过两年四十岁”“差几个月四十岁”“五年前四十岁”。
/// 给出去掉这些以后的话，眼下最多还差几岁，最多已经多了几岁。
fn other_years(before: &[char]) -> (String, i64, i64) {
    const YEARS: &[(&str, i64, i64)] = &[
        ("大后年", 3, 0),
        ("后年", 2, 0),
        ("明年", 1, 0),
        ("来年", 1, 0),
        ("转年", 1, 0),
        ("过了年", 1, 0),
        ("过完年", 1, 0),
        ("过年", 1, 0),
        ("开年", 1, 0),
        ("半年", 1, 0),
        ("大前年", 0, 3),
        ("前年", 0, 2),
        ("去年", 0, 1),
    ];
    const TO_COME: &[&str] = &["过", "等", "还有", "再有", "差", "不出", "缺", "欠"];
    let (mut ahead, mut ago) = (0, 0);
    let mut chars = before.to_vec();
    let mut at = 0;
    while at < chars.len() {
        let Some(count) = number::read(&chars, at) else {
            at += 1;
            continue;
        };
        let mut end = count.end;
        if chars.get(end) == Some(&'个') {
            end += 1;
        }
        let unit = [
            ("年", true),
            ("岁", true),
            ("月", false),
            ("天", false),
            ("日", false),
        ];
        let unit = unit
            .iter()
            .find(|one| number::starts_with(&chars[end..], one.0));
        let Some(&(_, whole)) = unit else {
            at = count.end;
            continue;
        };
        end += 1;
        let later = leading(&chars[end..], &["以后", "之后", "后"]);
        let earlier = leading(&chars[end..], &["以前", "之前", "前"]);
        let text: String = chars[..at].iter().collect();
        let to_come = TO_COME.iter().find(|word| text.ends_with(*word));
        let years = if whole { count.to } else { 1 };
        if later.is_some() || to_come.is_some() {
            ahead += years;
        } else if earlier.is_some() {
            ago += years;
        } else {
            at = count.end;
            continue;
        }
        let start = at - to_come.map_or(0, |word| word.chars().count());
        chars.drain(start..end + later.or(earlier).unwrap_or(0));
        at = start;
    }
    let mut text: String = chars.iter().collect();
    for &(word, later, earlier) in YEARS {
        if text.contains(word) {
            text = text.replacen(word, "", 1);
            (ahead, ago) = (ahead + later, ago + earlier);
        }
    }
    (text, ahead, ago)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(text: &str) -> Option<(i64, i64, Option<AgeBasis>)> {
        match read(text) {
            Said::One(years) => Some((years.from, years.to, years.basis)),
            _ => None,
        }
    }

    #[test]
    fn ages_said_exactly_and_loosely() {
        for (text, from, to) in [
            ("十七岁", 17, 17),
            ("17", 17, 17),
            ("十九", 19, 19),
            ("他那年才十七岁", 17, 17),
            ("十七八岁", 17, 18),
            ("享年七十三", 73, 73),
            // 约数不当确数。
            ("约三十岁", 24, 36),
            ("大约三十岁", 24, 36),
            ("三十岁上下", 24, 36),
            ("年近五十", 45, 50),
            ("不到五十岁", 45, 50),
            ("二十出头", 20, 24),
            ("二十岁出头", 20, 24),
            ("三十多岁", 30, 39),
            ("四十开外", 40, 49),
            ("年过五十", 50, 59),
            ("年过半百", 50, 59),
            ("年近半百", 45, 50),
            ("半百", 48, 52),
            ("花甲之年", 58, 62),
            ("几十岁", 20, 99),
            ("看上去有四十岁", 32, 48),
            ("四十岁的样子", 32, 48),
            ("五十岁还不到", 45, 50),
            ("眼看就要五十岁了", 45, 50),
            ("奔五十的人了", 45, 50),
            ("看上去不过四十岁", 32, 48),
            ("看上去四十出头", 32, 52),
            ("四十岁早过了", 40, 49),
            ("不止四十岁", 40, 49),
            ("不超过五十岁", 45, 50),
            ("没过五十岁", 45, 50),
            ("四十岁不止", 40, 49),
            ("四十岁还要多", 40, 49),
            ("四十岁怕是有了", 32, 48),
            ("不过四十岁", 40, 40),
            ("看着老相，其实才四十岁", 40, 40),
            ("四十岁的人", 40, 40),
        ] {
            assert_eq!(
                one(text).map(|one| (one.0, one.1)),
                Some((from, to)),
                "{text}"
            );
        }
        let basis = |text| one(text).and_then(|one| one.2);
        assert_eq!(basis("虚岁十八"), Some(AgeBasis::Nominal));
        assert_eq!(basis("十八虚岁"), Some(AgeBasis::Nominal));
        assert_eq!(basis("十八周岁"), Some(AgeBasis::Full));
        assert_eq!(basis("年满十八岁"), Some(AgeBasis::Full));
        assert_eq!(basis("十八岁"), None);
        for text in [
            "大他三岁",
            "比她小两岁",
            "十七年前",
            "第十七",
            "老了",
            "十七岁的他和十九岁的她",
            "三十岁以下",
            "五十岁差两岁",
        ] {
            assert_eq!(one(text), None, "{text}");
        }
    }
}
