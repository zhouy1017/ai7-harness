//! 地点：同一个人按书中时间排好，只比相邻两处。写明是同一天（或同一个“三天后”）、地方却不同的出一条。
//!
//! 差了一天，或者写明一个上午一个下午，就当来得及，不猜路程。

use std::collections::{BTreeMap, HashMap};

use ai7_protocol::work::archive::Attribute;

use super::{
    Kept, Reason, Rule,
    ledger::Ledger,
    number::tidy,
    table::{Entry, Table, What, When},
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
    narrated.sort_by(|one: &Stay, other: &Stay| {
        let key = |stay: &Stay| (stay.person, stay.moment, stay.when.clock);
        let tag = |stay: &Stay| &table.entries[stay.at].tag;
        key(one)
            .cmp(&key(other))
            .then_with(|| one.place.cmp(&other.place))
            .then_with(|| tag(one).cmp(tag(other)))
    });
    let mut stays: HashMap<(usize, Moment), BTreeMap<&str, &Stay>> = HashMap::new();
    for (at, stay) in narrated.iter().enumerate() {
        let known = stays.entry((stay.person, stay.moment)).or_default();
        known.entry(&stay.place).or_insert(stay);
        if let Some(before) = at.checked_sub(1).map(|before| &narrated[before])
            && (before.person, before.moment) == (stay.person, stay.moment)
            && clash(before, stay)
        {
            hang(table, ledger, stay, before);
        }
    }
    let mut heard: BTreeMap<usize, (&Stay, &Stay)> = BTreeMap::new();
    for stay in &told {
        let Some(known) = stays.get(&(stay.person, stay.moment)) else {
            continue;
        };
        let agrees = known.contains_key(stay.place.as_str())
            || known.values().take(COMPARED).any(|one| !clash(one, stay));
        if let Some(first) = known.values().next().filter(|_| !agrees) {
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
    ledger.hang_one(
        Rule::Place,
        stay.at,
        vec![against.at],
        None,
        note,
        &[Kept::PerhapsInside],
    );
}

fn moment(when: &When) -> Option<Moment> {
    let day = when.day().map(|day| Moment::Day(when.line, day));
    day.or(when
        .moment
        .map(|(from, low, high)| Moment::Gap(from, low, high)))
}

/// 地方不同，写明的钟点又没有错开。
fn clash(one: &Stay, other: &Stay) -> bool {
    let apart = matches!((one.when.clock, other.when.clock), (Some(one), Some(other)) if one.1 <= other.0 || other.1 <= one.0);
    !apart && !one.place.contains(&other.place) && !other.place.contains(&one.place)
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
