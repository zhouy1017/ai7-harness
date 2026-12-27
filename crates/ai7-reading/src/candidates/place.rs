//! 地点：同一个人按书中时间排好，只比相邻两处。写明是同一天（或同一个“三天后”）、地方却不同的出一条。
//!
//! 差了一天，或者写明是两个时段（一个下午一个晚上），就当来得及，不猜路程。

use std::collections::{BTreeMap, HashMap, HashSet};

use ai7_protocol::work::archive::Attribute;

use super::{
    Kept, Reason, Rule,
    ledger::Ledger,
    number::tidy,
    table::{Entry, Table, What, When},
    time::Clock,
    words::{COMPARED, has},
};

/// 正在路上，不算在哪一处。
const MOVING: &[&str] = &[
    "路上", "途中", "离开", "动身", "启程", "出发", "前往", "赶往", "启航", "赴", "开往",
];

/// 同一个时候：真的哪一天，或者从同一件事算起的同一句“三天后”。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
enum Moment {
    Day(usize, i64),
    Gap(usize, i64, i64),
}

struct Stay {
    at: usize,
    person: usize,
    place: String,
    when: When,
    moment: Moment,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut narrated = Vec::new();
    let mut told = Vec::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(place) = place_of(entry) else {
            continue;
        };
        let found = match entry.when {
            Some(when) if when.span.closed() => moment(&when)
                .map(|moment| (when, moment))
                .ok_or(Reason::Coarse),
            _ => Err(entry.no_time()),
        };
        match found {
            Err(reason) => ledger.skip(Rule::Place, reason, at),
            Ok((when, moment)) => {
                let list = if entry.narrated {
                    &mut narrated
                } else {
                    &mut told
                };
                list.extend(entry.who.iter().map(|&person| Stay {
                    at,
                    person,
                    place: place.clone(),
                    when,
                    moment,
                }));
            }
        }
    }
    let clock = |stay: &Stay| stay.when.clock.map(Clock::order);
    narrated.sort_by(|one: &Stay, other: &Stay| {
        let key = |stay: &Stay| (stay.person, stay.moment, clock(stay));
        let tag = |stay: &Stay| &table.entries[stay.at].tag;
        key(one)
            .cmp(&key(other))
            .then_with(|| one.place.cmp(&other.place))
            .then_with(|| tag(one).cmp(tag(other)))
    });
    let timed: HashSet<(usize, Moment, &str)> = narrated
        .iter()
        .filter(|stay| stay.when.clock.is_some())
        .map(|stay| (stay.person, stay.moment, stay.place.as_str()))
        .collect();
    let mut stays: HashMap<(usize, Moment), BTreeMap<_, &Stay>> = HashMap::new();
    let mut before: Option<&Stay> = None;
    for stay in &narrated {
        let known = stays.entry((stay.person, stay.moment)).or_default();
        known.entry((&stay.place, clock(stay))).or_insert(stay);
        // 只写了哪一天的，那天又写明几时在同一处，说的就是那一回，不单拿来比。
        let spelled = (stay.person, stay.moment, stay.place.as_str());
        if stay.when.clock.is_none() && timed.contains(&spelled) {
            continue;
        }
        if let Some(before) = before
            && (before.person, before.moment) == (stay.person, stay.moment)
            && !apart(before, stay)
            && !together(before, stay)
        {
            hang(table, ledger, stay, before);
        }
        before = Some(stay);
    }
    let mut heard: BTreeMap<usize, (&Stay, &Stay)> = BTreeMap::new();
    for stay in &told {
        let Some(known) = stays.get(&(stay.person, stay.moment)) else {
            continue;
        };
        // 时候错开的说不上合不合，只和同一时候的比。
        let near = || known.values().filter(|one| !apart(one, stay));
        let same = known
            .range((&stay.place, None)..)
            .take_while(|one| *one.0.0 == stay.place)
            .any(|one| !apart(one.1, stay));
        let agrees = same || near().take(COMPARED).any(|one| together(one, stay));
        if let Some(first) = near().next().filter(|_| !agrees) {
            heard.entry(stay.at).or_insert((stay, first));
        }
    }
    for (stay, against) in heard.into_values() {
        hang(table, ledger, stay, against);
    }
}

fn hang(table: &Table, ledger: &mut Ledger, stay: &Stay, against: &Stay) {
    let time = |at: usize| table.entries[at].time();
    let note = format!(
        "同一个时候在两个地方：“{}”在{}，“{}”在{}。",
        time(stay.at),
        stay.place,
        time(against.at),
        against.place
    );
    let mut kept = vec![Kept::PerhapsInside];
    if let (Some(one), Some(other)) = (stay.when.clock, against.when.clock)
        && one.loose(other)
    {
        kept.push(Kept::LooseTime);
    }
    ledger.hang_one(Rule::Place, stay.at, vec![against.at], None, note, &kept);
}

fn moment(when: &When) -> Option<Moment> {
    let day = when.day().map(|day| Moment::Day(when.line, day));
    day.or(when
        .moment
        .map(|(from, low, high)| Moment::Gap(from, low, high)))
}

/// 写明了是一先一后。
fn apart(one: &Stay, other: &Stay) -> bool {
    matches!((one.when.clock, other.when.clock), (Some(one), Some(other)) if one.apart(other))
}

/// 是同一处，或者一处说得更细。
fn together(one: &Stay, other: &Stay) -> bool {
    one.place.contains(&other.place) || other.place.contains(&one.place)
}

/// 这一条说人在哪里。不说地方、正在路上的是 `None`。
fn place_of(entry: &Entry) -> Option<String> {
    let text = match entry.what {
        What::Fact(fact) if fact.attribute == Attribute::Whereabouts => entry.said.clone(),
        What::Fact(_) => return None,
        What::Event(event) => tidy(event.place.as_deref()?).into_iter().collect(),
    };
    if has(&text, MOVING) {
        return None;
    }
    let mut place = text.as_str();
    for lead in [
        "人在", "住在", "身在", "回到", "来到", "到达", "抵达", "在", "到",
    ] {
        place = place.strip_prefix(lead).unwrap_or(place);
    }
    (!place.is_empty()).then(|| place.to_owned())
}
