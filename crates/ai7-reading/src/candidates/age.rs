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
        if claim.born.touches(against.born) {
            continue;
        }
        if superseded {
            ledger.skip(Rule::Age, Reason::Corrected, claim.at);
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
    "约",
    "像",
    "怕",
    "总",
];
/// 夹在“大约”“快”和岁数中间，或者只是起头，不改岁数的意思。
const FILLERS: &[&str] = &[
    "不过", "其实", "那年", "当时", "已经", "刚刚", "整整", "他", "她", "也", "就", "都", "才",
    "只", "刚", "正", "有", "是", "了", "着", "得", "的", "要", "该", "已", "还",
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
];
const TRAILING: &[&str] = &[
    "要", "有", "了", "的", "还", "都", "也", "早", "就", "刚", "已",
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
    for clause in text.split(['，', '。', '；', '！', '？', ',', ';', '!', '?', '\n']) {
        let chars = tidy(clause);
        let mut at = 0;
        while at < chars.len() {
            let word = AGE_WORDS
                .iter()
                .find_map(|(words, from, to)| Some((leading(&chars[at..], words)?, *from, *to)));
            if let Some((len, from, to)) = word {
                let mut hedge = Hedge::before(&chars[..at]);
                hedge.after(&chars[at + len..]);
                hedge.word = true;
                let basis = None;
                found.push(hedge.shade(Years { from, to, basis }));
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
    let mut hedge = Hedge::before(before);
    let mut basis = hedge.basis;
    if let Some((len, said)) = marked(after) {
        let rest = &after[len..];
        // “三十岁以下”从几岁起不知道；“五十岁差两岁”不是五十。
        if leading(rest, &["以下", "以内", "差", "还差", "欠"]).is_some() {
            return None;
        }
        hedge.after(rest);
        basis = basis.or(said);
    } else {
        // 没写“岁”的，要么自己成句，要么跟着“出头”“上下”。
        let shaded = hedge.after(after);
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
    basis: Option<AgeBasis>,
    /// 前面没有别的话，或者说明了讲的是年纪。
    plain: bool,
}

impl Hedge {
    /// 从岁数往前一个词一个词地认，中间隔着“有”“是”也认得到。
    fn before(chars: &[char]) -> Self {
        let text: String = chars.iter().collect();
        let mut found = Self::default();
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
        found
    }

    /// 岁数后面紧跟着的。给出有没有。
    fn after(&mut self, chars: &[char]) -> bool {
        let mut rest = chars;
        let mut any = false;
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
            from: from.max(0),
            to,
            basis,
        };
        if self.rough { about(years) } else { years }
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
