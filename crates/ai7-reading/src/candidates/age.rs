//! 年龄：每处换成生年区间，被最多区间盖住的那一年作参照，不在里面的各出一条。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, BinaryHeap},
};

use ai7_protocol::work::{
    archive::AgeBasis,
    norm::{Date, Said},
};

use super::{
    Reason, Rule,
    calendar::{self, Day},
    ledger::Ledger,
    table::Table,
    time::{self, OPEN, Span},
    timeline::{ANY, Timeline},
    tuning::{LUNAR_YEAR_DRIFT, MAX_TOGETHER},
};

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
    let mut people: BTreeMap<usize, Vec<Claim>> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        match born(table, at) {
            None => {}
            Some(Err(reason)) => ledger.skip(Rule::Age, reason, at),
            Some(Ok(claim)) => people.entry(entry.who[0]).or_default().push(claim),
        }
    }
    for mut claims in people.into_values() {
        let clashes = |old: &Claim, new: &Claim| old.clashes(new, &table.times);
        ledger.correct(Rule::Age, &mut claims, |claim| claim.at, clashes);
        let (narrated, told): (Vec<Claim>, Vec<Claim>) = claims
            .iter()
            .partition(|claim| table.entries[claim.at].narrated);
        // 只有人物嘴里的说法，没有叙述可以对。
        if !narrated.is_empty() {
            compare(table, ledger, &narrated, &told);
        }
    }
}

fn compare(table: &Table, ledger: &mut Ledger, narrated: &[Claim], told: &[Claim]) {
    // 书里更正过的，以最后一次更正为准。
    let mut corrected = narrated.iter().rev();
    let corrected = corrected.find(|claim| table.entries[claim.at].corrects());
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
        let note = format!(
            "同一个人的年龄和中间隔的时间对不上：{}和{}。拿来对照的只是和别处合得上的最多，不表示它对。",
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
    let (from, to) = match &entry.norm.as_ref()?.said {
        Said::Born(from, to) => {
            let born = birth(from, to);
            return Some(born.map(|born| Claim {
                at,
                born,
                ago: None,
            }));
        }
        Said::Age(from, to) => (i64::from(*from), i64::from(*to)),
        _ => return None,
    };
    let basis = entry.fact()?.age_basis;
    let ago = days_ago((from, to), basis);
    let when = table.times.span(at);
    if when.is_none() && table.times.web(at).is_none() {
        return Some(Err(table.no_time(at)));
    }
    let born = match table.times.closed(at) {
        Some(when) => counted_back(when, (from, to), basis),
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

fn birth(from: &Date, to: &Date) -> Result<Span, Reason> {
    let (from, to) = (time::span(from), time::span(to));
    let (from, to) = (from.ok_or(Reason::Uncertain)?, to.ok_or(Reason::Uncertain)?);
    let span = Span {
        from: from.from,
        to: to.to,
    };
    (span.from <= span.to)
        .then_some(span)
        .ok_or(Reason::Backwards)
}

/// 这么大的人是多少天以前生的。
///
/// 周岁：过没过生日差一年；虚岁：生下来一岁，过年长一岁；没写明的两样都算。
fn days_ago((from, to): (i64, i64), basis: AgeBasis) -> Span {
    let full = Span {
        from: from * 365,
        to: (to + 1) * 366,
    };
    let nominal = Span {
        from: ((from - 2) * 365 - LUNAR_YEAR_DRIFT).max(0),
        to: to * 366 + LUNAR_YEAR_DRIFT,
    };
    by_basis(basis, full, nominal)
}

/// 写着日子的，照公历、农历的年头算是哪些年生的。真的生日一定在里面。
fn counted_back(when: Span, (young, old): (i64, i64), basis: AgeBasis) -> Span {
    let full = Span {
        from: calendar::day(calendar::year_of(when.from) - old - 1, 1, 1),
        to: calendar::day(calendar::year_of(when.to) - young, 12, 31),
    };
    // 虚岁照农历的年头数。过年以前生的算头一年的人，书里却常照公历的年份数，那一两个月两年都算。
    let first = calendar::lunar_year_of(when.from).0 - old + 1;
    let last = calendar::lunar_year_of(when.to).1 - young + 1;
    let nominal = Span {
        from: calendar::day(first, 1, 1),
        to: calendar::new_year(last + 1).1 - 1,
    };
    by_basis(basis, full, nominal)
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
