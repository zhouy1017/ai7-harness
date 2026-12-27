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
    table::{Entry, Table, When},
    time::{self, Span},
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
    born: Span,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut people: BTreeMap<(usize, usize), (Vec<Claim>, Vec<Claim>)> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        match born(entry) {
            None => {}
            Some(Err(reason)) => ledger.skip(Rule::Age, reason, at),
            Some(Ok((line, born))) => {
                let (narrated, told) = people.entry((entry.who[0], line)).or_default();
                let list = if entry.narrated { narrated } else { told };
                list.push(Claim { at, born });
            }
        }
    }
    for ((_, line), (narrated, told)) in &people {
        // 只有人物嘴里的说法，没有叙述可以对。
        if !narrated.is_empty() {
            compare(table, ledger, *line, narrated, told);
        }
    }
}

fn compare(table: &Table, ledger: &mut Ledger, line: usize, narrated: &[Claim], told: &[Claim]) {
    // 书里更正过的，以最后一次更正为准。
    let corrected = narrated.iter().rev().find(|claim| {
        let fact = table.entries[claim.at].fact();
        fact.is_some_and(|fact| corrects(&fact.value))
    });
    let point = most_covered(table, narrated, corrected.map(|claim| claim.born));
    let holds = |claim: &&Claim| claim.born.from <= point && point <= claim.born.to;
    let agree: Vec<Claim> = narrated.iter().filter(holds).copied().collect();
    // 和参照年份对不上的，和这两条里靠它那边的一条一定没有重合。
    let (Some(first), Some(last)) = (
        agree.iter().min_by_key(|claim| claim.born.to),
        agree
            .iter()
            .max_by_key(|claim| (claim.born.from, Reverse(claim.at))),
    ) else {
        return;
    };
    let side = ledger.side(agree.iter().map(|claim| claim.at).collect());
    for claim in narrated.iter().chain(told).filter(|claim| !holds(claim)) {
        let against = if claim.born.from > point { first } else { last };
        let superseded = corrected.is_some_and(|corrected| claim.at < corrected.at);
        if superseded || claim.born.touches(against.born) {
            continue;
        }
        let note = format!(
            "同一个人的年龄推出来的出生时间对不上：这一处{}，对照的那一处{}。拿来对照的只是和别处合得上的最多，不表示它对。",
            describe(line, claim.born),
            describe(line, against.born),
        );
        ledger.hang_one(Rule::Age, claim.at, vec![against.at], side, note, &[]);
    }
}

fn describe(line: usize, born: Span) -> String {
    if line > 0 {
        let years = |days: i64| -days / 365;
        return format!(
            "推到书里那个时候的{}到{}年前",
            years(born.to),
            years(born.from)
        );
    }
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
fn born(entry: &Entry) -> Option<Result<(usize, Span), Reason>> {
    let fact = entry.fact()?;
    let when = || match entry.when {
        Some(when) if when.span.closed() => Ok(when),
        _ => Err(entry.no_time()),
    };
    match fact.attribute {
        Attribute::Birth => {
            let read = |text: &str| time::parse(text).ok()?.at.filter(|at| at.closed());
            let said = read(&fact.value).or_else(|| read(fact.normalized.as_deref()?));
            let when = match said {
                Some(span) => Ok((0, span)),
                None => when().map(|when| (when.line, when.span)),
            };
            Some(when.map(|(line, span)| (line, birthday(line, span))))
        }
        Attribute::Age => Some(stated(entry).and_then(|years| {
            let when = when()?;
            Ok((when.line, counted_back(when, years, fact.age_basis)))
        })),
        _ => None,
    }
}

/// 写到年初那一两个月、还没过年的，按农历算是头一年生的。
fn birthday(line: usize, span: Span) -> Span {
    let year = calendar::year_of(span.to);
    if line > 0 || span.to >= calendar::new_year(year).1 {
        return span;
    }
    Span {
        from: span.from.min(calendar::day(year, 1, 1) - 1),
        to: span.to,
    }
}

/// 某个时候几岁，是哪些年生的。
///
/// 周岁：过没过生日差一年；虚岁：生下来一岁，过年长一岁；没写明的两样都算。
fn counted_back(when: When, years: Years, declared: AgeBasis) -> Span {
    let basis = match (years.basis, declared) {
        (Some(said), AgeBasis::Unknown) => said,
        (Some(said), declared) if said != declared => AgeBasis::Unknown,
        (_, declared) => declared,
    };
    let Span { from, to } = when.span;
    if when.line > 0 {
        let full = Span {
            from: from - (years.to + 1) * YEAR_DAYS.1,
            to: to - years.from * YEAR_DAYS.0,
        };
        let nominal = Span {
            from: from - years.to * YEAR_DAYS.1,
            to: to - (years.from - 2).max(0) * YEAR_DAYS.0,
        };
        return by_basis(basis, full, nominal);
    }
    let (mut first, mut last) = (calendar::year_of(from), calendar::year_of(to));
    let (mut lunar_first, mut lunar_last) = (
        calendar::lunar_year_of(from).0,
        calendar::lunar_year_of(to).1,
    );
    if to - from >= 300 {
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
        basis,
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
    match (read(&fact.value), normalized) {
        (Said::One(raw), Said::One(normal)) if raw.to < normal.from || normal.to < raw.from => {
            Err(Reason::Mismatch)
        }
        (Said::One(raw), _) => Ok(raw),
        (_, Said::One(normal)) if has(&fact.value, VAGUE) => Ok(about(normal)),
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
const NEARLY: &[&str] = &[
    "年近", "将近", "接近", "快到", "不到", "未到", "未满", "不满", "不足", "未及", "近", "快",
];
const OVER: &[&str] = &[
    "年过", "年逾", "已过", "超过", "过了", "刚过", "已逾", "逾", "过",
];
const ROUGHLY: &[&str] = &[
    "大约",
    "大概",
    "约莫",
    "约摸",
    "差不多",
    "估摸",
    "看上去",
    "看去",
    "像是",
    "似乎",
    "约",
    "上下",
    "左右",
    "光景",
    "模样",
    "前后",
];
const JUST: &[&str] = &["出头", "挂零", "冒头"];
const MORE: &[&str] = &["开外", "以上", "好几", "多"];
/// 原话里有这些，就不是确数。
const VAGUE: &[&str] = &[
    "近",
    "快",
    "不到",
    "未满",
    "不满",
    "过",
    "逾",
    "约",
    "大概",
    "差不多",
    "估摸",
    "看上去",
    "像",
    "似乎",
    "上下",
    "左右",
    "光景",
    "模样",
    "出头",
    "开外",
    "多",
    "几",
    "来岁",
    "余",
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
    let chars = tidy(text);
    let mut found: Vec<Years> = Vec::new();
    let mut at = 0;
    while at < chars.len() {
        let word = AGE_WORDS
            .iter()
            .find_map(|(words, from, to)| Some((leading(&chars[at..], words)?, *from, *to)));
        if let Some((len, from, to)) = word {
            found.push(shade(
                &chars[..at],
                &chars[at + len..],
                Years {
                    from,
                    to,
                    basis: None,
                },
                true,
            ));
            at += len;
        } else if let Some(count) = number::read(&chars, at) {
            found.extend(counted(&chars, at, count));
            at = count.end;
        } else {
            at += 1;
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
fn counted(chars: &[char], at: usize, count: number::Count) -> Option<Years> {
    let (before, after) = (&chars[..at], &chars[count.end..]);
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
    let text: String = before.iter().collect();
    let ends = |words: &[&str]| words.iter().any(|word| text.ends_with(word));
    let (mut rest, mut basis) = (after, None);
    if let Some((len, said)) = marked(after) {
        rest = &after[len..];
        basis = said;
    } else {
        // 没写“岁”的，要么自己成句，要么跟着“出头”“上下”。
        let shaded = [JUST, ROUGHLY, &["开外", "好几"]]
            .iter()
            .any(|words| leading(after, words).is_some());
        let plain = before.is_empty()
            || ends(&[
                "虚岁", "虚", "周岁", "年方", "今年", "时年", "现年", "年满", "享年", "年纪",
                "年龄",
            ])
            || [NEARLY, OVER, ROUGHLY]
                .iter()
                .any(|words| words.contains(&text.as_str()));
        if !shaded && !(after.is_empty() && plain) {
            return None;
        }
    }
    if ends(&["虚岁", "虚龄", "虚"]) {
        basis = Some(AgeBasis::Nominal);
    } else if ends(&["周岁", "年满", "已满", "刚满", "刚刚满"]) {
        basis = Some(AgeBasis::Full);
    }
    // “二十出头岁”少见，“十七岁出头”常见，两处都看。
    let years = Years {
        from: count.from,
        to: count.to,
        basis,
    };
    Some(shade(before, rest, years, false))
}

/// 前后的“约”“近”“出头”“以上”把岁数放宽。
fn shade(before: &[char], after: &[char], years: Years, word: bool) -> Years {
    let text: String = before.iter().collect();
    let ends = |words: &[&str]| words.iter().any(|word| text.ends_with(word));
    let Years { from, to, basis } = years;
    let (from, to) = if ends(NEARLY) {
        (
            from - (from * NEARLY_PERCENT / 100).max(ROUND_AGE_SLACK),
            to,
        )
    } else if ends(OVER) || leading(after, MORE).is_some() {
        (from, to + if from % 10 == 0 { WELL_OVER } else { 1 })
    } else if leading(after, JUST).is_some() {
        (from, to + JUST_OVER)
    } else if ends(ROUGHLY) || leading(after, ROUGHLY).is_some() {
        return about(years);
    } else if word {
        (from - ROUND_AGE_SLACK, to + ROUND_AGE_SLACK)
    } else {
        (from, to)
    };
    Years {
        from: from.max(0),
        to,
        basis,
    }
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
        ] {
            assert_eq!(one(text), None, "{text}");
        }
    }
}
