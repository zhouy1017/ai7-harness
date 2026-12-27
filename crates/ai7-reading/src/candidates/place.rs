//! 地点：同一个人按书中时间排好，只比相邻两处。写明是同一天（或同一个“三天后”）、地方却不同的出一条。
//!
//! 差了一天，或者写明是两个时段（一个下午一个晚上），就当来得及，不猜路程。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai7_protocol::work::archive::Attribute;

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger, Versus},
    number::tidy,
    table::{Entry, Table, What},
    time::Clock,
    timeline::Moment,
    words::{COMPARED, has},
};

/// 正在路上，不算在哪一处。
const MOVING: &[&str] = &[
    "路上", "途中", "离开", "动身", "启程", "出发", "前往", "赶往", "启航", "赴", "开往",
];

/// 一条事实、一件事里，一个人在哪里。
struct Stay {
    at: usize,
    person: usize,
    place: String,
    clock: Option<Clock>,
    moment: Moment,
}

impl Stay {
    fn hour(&self) -> Option<(i64, i64, bool)> {
        self.clock.map(Clock::order)
    }
}

/// 同一个人同一个时候在同一处，写了几遍都是一处。
struct Spot<'s> {
    first: &'s Stay,
    all: Vec<usize>,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut narrated = Vec::new();
    let mut told = Vec::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(place) = place_of(entry) else {
            continue;
        };
        let Some(moment) = table.times.moment(at) else {
            // 只写到哪一年、哪个月，或者写着“两年后”的，不知道是不是同一天。
            let shift = entry.read.ok().and_then(|reading| reading.shift);
            let loose = shift.is_some_and(|shift| shift.days.closed());
            let linked = table.times.web(at).is_some() && loose;
            let reason = if linked || table.times.closed(at).is_some() {
                Reason::Coarse
            } else {
                table.no_time(at)
            };
            ledger.skip(Rule::Place, reason, at);
            continue;
        };
        let list = if entry.narrated {
            &mut narrated
        } else {
            &mut told
        };
        list.extend(entry.who.iter().map(|&person| Stay {
            at,
            person,
            place: place.clone(),
            clock: table.times.clock(at),
            moment,
        }));
    }
    narrated.sort_by(|one: &Stay, other: &Stay| {
        let key = |stay: &Stay| (stay.person, stay.moment, stay.hour());
        key(one)
            .cmp(&key(other))
            .then_with(|| one.place.cmp(&other.place))
            .then_with(|| one.at.cmp(&other.at))
    });
    let mut spots: Vec<Spot> = Vec::new();
    for stay in &narrated {
        let key = |stay: &Stay| (stay.person, stay.moment, stay.hour());
        match spots.last_mut().filter(|spot| {
            let first = spot.first;
            key(first) == key(stay) && first.place == stay.place
        }) {
            Some(spot) => spot.all.push(stay.at),
            None => spots.push(Spot {
                first: stay,
                all: vec![stay.at],
            }),
        }
    }
    let mut days: HashMap<(usize, Moment), BTreeMap<_, &Spot>> = HashMap::new();
    for spot in &spots {
        let Spot { first, .. } = spot;
        let known = days.entry((first.person, first.moment)).or_default();
        known.insert((first.place.as_str(), first.hour()), spot);
    }
    // 只写了哪一天的，那天又写明几时在同一处，说的就是那一回。
    let vague = |stay: &Stay| {
        let known = &days[&(stay.person, stay.moment)];
        known.get(&(stay.place.as_str(), None)).copied()
    };
    let everywhere = |spot: &Spot| {
        let mut all = spot.all.clone();
        if let Some(vague) = vague(spot.first).filter(|_| spot.first.clock.is_some()) {
            all.extend(&vague.all);
        }
        all
    };
    let mut before: Option<&Spot> = None;
    for spot in &spots {
        let stay = spot.first;
        let known = &days[&(stay.person, stay.moment)];
        let mut spelled = known.range((stay.place.as_str(), None)..);
        if stay.clock.is_none()
            && spelled.any(|one| one.0.0 == stay.place && one.1.first.clock.is_some())
        {
            continue;
        }
        if let Some(before) = before
            && (before.first.person, before.first.moment) == (stay.person, stay.moment)
            && !apart(before.first, stay)
            && !together(before.first, stay)
        {
            let (note, kept) = clash(table, stay, before.first);
            let items = spot.all.clone();
            let side = ledger.side(everywhere(before));
            ledger.hang(Draft {
                rule: Rule::Place,
                tier: Tier::Narrated,
                key: key(table, stay, &items),
                person: Some(stay.person),
                items,
                versus: vec![Versus {
                    against: before.all.clone(),
                    side: vec![side],
                }],
                note,
                kept,
            });
        }
        before = Some(spot);
    }
    let mut heard: BTreeMap<usize, (&Stay, &Spot)> = BTreeMap::new();
    for stay in &told {
        let Some(known) = days.get(&(stay.person, stay.moment)) else {
            continue;
        };
        // 时候错开的说不上合不合，只和同一时候的比。
        let near = || known.values().filter(|one| !apart(one.first, stay));
        let same = known
            .range((stay.place.as_str(), None)..)
            .take_while(|one| one.0.0 == stay.place)
            .any(|one| !apart(one.1.first, stay));
        let agrees = same || near().take(COMPARED).any(|one| together(one.first, stay));
        if let Some(first) = near().next().filter(|_| !agrees) {
            heard.entry(stay.at).or_insert((stay, first));
        }
    }
    for (stay, spot) in heard.into_values() {
        let (note, kept) = clash(table, stay, spot.first);
        let kept: Vec<Kept> = kept.into_iter().collect();
        let side = ledger.side(everywhere(spot));
        let against = vec![spot.first.at];
        ledger.hang_one(Rule::Place, stay.at, against, vec![side], note, &kept);
    }
}

/// 键：谁、哪一天、挂出来的是哪一处。那一处又写了一遍、写成一件事都不变。
/// 不知道是哪一天的，拿这几条里指纹最小的顶替。
fn key(table: &Table, stay: &Stay, items: &[usize]) -> String {
    let entries = || items.iter().map(|&at| &table.entries[at]);
    let names = entries().filter_map(|entry| Some(entry.fact()?.subject.as_str()));
    let day = match stay.moment {
        Moment::Day(day) => day.to_string(),
        Moment::Since(..) => {
            let tags = entries().map(|entry| entry.tag.as_str());
            tags.min().unwrap_or_default().to_owned()
        }
    };
    format!("{}|{day}|{}", names.min().unwrap_or_default(), stay.place)
}

fn clash(table: &Table, stay: &Stay, against: &Stay) -> (String, BTreeSet<Kept>) {
    let time = |at: usize| table.entries[at].time();
    let note = format!(
        "同一个时候在两个地方：“{}”在{}，“{}”在{}。",
        time(stay.at),
        stay.place,
        time(against.at),
        against.place
    );
    let mut kept = BTreeSet::from([Kept::PerhapsInside]);
    if let (Some(one), Some(other)) = (stay.clock, against.clock)
        && one.loose(other)
    {
        kept.insert(Kept::LooseTime);
    }
    (note, kept)
}

/// 写明了是一先一后。
fn apart(one: &Stay, other: &Stay) -> bool {
    matches!((one.clock, other.clock), (Some(one), Some(other)) if one.apart(other))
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
