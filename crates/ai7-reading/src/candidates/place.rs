//! 地点：同一个人按书中时间排好，只比相邻两处。写明是同一天（或同一个“三天后”）、地方却不同的出一条。
//!
//! 差了一天，或者写明是两个时段（一个下午一个晚上），就当来得及，不猜路程。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai7_protocol::work::norm::Said;

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger, Versus},
    table::{Entry, Table, What},
    time::{Clock, Reading},
    timeline::When,
    tuning::MAX_TOGETHER,
};

/// 一条事实、一件事里，一个人在哪里。
struct Stay {
    at: usize,
    person: usize,
    /// 从大到小。
    place: Vec<String>,
    /// 事件的地点没有固定写法，只写一句话。
    loose: bool,
    clock: Option<Clock>,
    when: When,
}

impl Stay {
    fn moment(&self) -> (usize, When) {
        (self.person, self.when)
    }

    fn name(&self) -> String {
        self.place.join("/")
    }
}

/// 同一个人同一个时候在同一处，写了几遍都是一处。
struct Spot<'s> {
    first: &'s Stay,
    all: Vec<usize>,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut people: BTreeMap<usize, Vec<Stay>> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some((place, loose)) = place_of(entry) else {
            continue;
        };
        let Some(when) = table.times.moment(at) else {
            // 只写到哪一年、哪个月，或者写着“两年后”的，不知道是不是同一天。
            let shift = entry.read.ok().and_then(Reading::shift);
            let roughly = shift.is_some_and(|shift| shift.days.closed());
            let linked = table.times.web(at).is_some() && roughly;
            let reason = if linked || table.times.closed(at).is_some() {
                Reason::Coarse
            } else {
                table.no_time(at)
            };
            ledger.skip(Rule::Place, reason, at);
            continue;
        };
        for &person in &entry.who {
            people.entry(person).or_default().push(Stay {
                at,
                person,
                place: place.clone(),
                loose,
                clock: table.times.clock(at),
                when,
            });
        }
    }
    let mut narrated = Vec::new();
    let mut told = Vec::new();
    for mut stays in people.into_values() {
        let stale = |old: &Stay, new: &Stay| {
            old.when == new.when && !apart(old, new) && !together(old, new)
        };
        ledger.correct(Rule::Place, &mut stays, |stay| stay.at, stale);
        for stay in stays {
            let list = if table.entries[stay.at].narrated {
                &mut narrated
            } else {
                &mut told
            };
            list.push(stay);
        }
    }
    let key = |stay: &Stay| (stay.moment(), stay.clock);
    narrated.sort_by(|one: &Stay, other: &Stay| {
        (key(one), &one.place, one.at).cmp(&(key(other), &other.place, other.at))
    });
    let mut spots: Vec<Spot> = Vec::new();
    for stay in &narrated {
        let same =
            |spot: &&mut Spot| key(spot.first) == key(stay) && spot.first.place == stay.place;
        match spots.last_mut().filter(same) {
            Some(spot) => spot.all.push(stay.at),
            None => spots.push(Spot {
                first: stay,
                all: vec![stay.at],
            }),
        }
    }
    type Stops<'a> = BTreeMap<(&'a [String], Option<Clock>), &'a Spot<'a>>;
    let mut days: HashMap<(usize, When), Stops> = HashMap::new();
    for spot in &spots {
        let known = days.entry(spot.first.moment()).or_default();
        known.insert((&spot.first.place, spot.first.clock), spot);
    }
    // 同日同地但没写时段的记录可用于去重，不能证明人在某个具体时段就在这里。
    let same_side = |spot: &Spot| {
        let mut all = spot.all.clone();
        let known = &days[&spot.first.moment()];
        let vague = known.get(&(&spot.first.place[..], None));
        all.extend(
            vague
                .filter(|_| spot.first.clock.is_some())
                .into_iter()
                .flat_map(|one| &one.all),
        );
        all
    };
    let mut found: Vec<(Draft, Vec<usize>)> = Vec::new();
    let mut before: Option<&Spot> = None;
    for spot in &spots {
        let stay = spot.first;
        let spelled = days[&stay.moment()].range((&stay.place[..], None)..);
        if stay.clock.is_none()
            && spelled
                .take_while(|one| one.0.0 == stay.place)
                .any(|one| one.1.first.clock.is_some())
        {
            continue;
        }
        if let Some(before) = before
            && before.first.moment() == stay.moment()
            && !apart(before.first, stay)
            && !together(before.first, stay)
        {
            let draft = Draft {
                rule: Rule::Place,
                tier: Tier::Narrated,
                key: name(table, stay, &spot.all),
                person: Some(stay.person),
                items: spot.all.clone(),
                versus: vec![Versus {
                    against: before.all.clone(),
                    side: Vec::new(),
                }],
                notes: vec![note(table, stay, before.first)],
                kept: BTreeSet::from([Kept::PerhapsInside]),
            };
            found.push((draft, same_side(before)));
        }
        before = Some(spot);
    }
    // 几个人都在的那件事只挂一回。照键排好再挂，挂在谁名下和别的人、别的事不相干。
    found.sort_by_cached_key(|(draft, side)| {
        let tags = side.iter().map(|&at| &table.entries[at].tag);
        (draft.key.clone(), tags.min().cloned())
    });
    for (mut draft, side) in found {
        draft.versus[0].side = vec![ledger.side(side)];
        ledger.hang(draft);
    }
    let mut heard: BTreeMap<usize, (&Stay, &Spot)> = BTreeMap::new();
    for stay in &told {
        let Some(known) = days.get(&stay.moment()) else {
            continue;
        };
        // 时候错开的说不上合不合，只和同一时候的比。
        let near = || known.values().filter(|one| !apart(one.first, stay));
        if near().nth(MAX_TOGETHER).is_some() {
            ledger.unfinished.insert(Rule::Place);
        }
        let agrees = near()
            .take(MAX_TOGETHER)
            .any(|one| together(one.first, stay));
        if let Some(first) = near().next().filter(|_| !agrees) {
            heard.entry(stay.at).or_insert((stay, first));
        }
    }
    for (stay, spot) in heard.into_values() {
        let side = ledger.side(same_side(spot));
        let note = note(table, stay, spot.first);
        let against = vec![spot.first.at];
        let kept = &[Kept::PerhapsInside];
        ledger.hang_one(Rule::Place, stay.at, against, vec![side], note, kept);
    }
}

/// 键：谁、哪一天、挂出来的是哪一处。那一处又写了一遍、写成一件事都不变。
/// 不知道是哪一天的，拿这几条里指纹最小的顶替。
fn name(table: &Table, stay: &Stay, items: &[usize]) -> String {
    let entries = || items.iter().map(|&at| &table.entries[at]);
    let day = match stay.when {
        When::Day(day) => day.to_string(),
        When::Written(from, to) => format!("{from}~{to}"),
        When::Since(..) | When::Hour(..) => {
            let tags = entries().map(|entry| entry.tag.as_str());
            tags.min().unwrap_or_default().to_owned()
        }
    };
    format!("{day}|{}", stay.name())
}

fn note(table: &Table, stay: &Stay, against: &Stay) -> String {
    let time = |at: usize| table.entries[at].time();
    format!(
        "同一个时候在两个地方：“{}”在{}，“{}”在{}。",
        time(stay.at),
        stay.name(),
        time(against.at),
        against.name()
    )
}

/// 写明了是一先一后。
fn apart(one: &Stay, other: &Stay) -> bool {
    matches!((one.clock, other.clock), (Some(one), Some(other)) if one.apart(other))
}

/// 是同一处，或者一处在另一处里面：一头是另一头的开头。
fn together(one: &Stay, other: &Stay) -> bool {
    if one.loose || other.loose {
        let (one, other) = (one.place.concat(), other.place.concat());
        return one.starts_with(&other) || other.starts_with(&one);
    }
    one.place.starts_with(&other.place) || other.place.starts_with(&one.place)
}

/// 这一条说人在哪里，是不是照固定写法写的。不说地方的是 `None`。
fn place_of(entry: &Entry) -> Option<(Vec<String>, bool)> {
    if let What::Event(event) = entry.what {
        let cells = event.place.as_deref()?.split('/').map(str::trim);
        let cells: Vec<String> = cells
            .filter(|cell| !cell.is_empty())
            .map(str::to_owned)
            .collect();
        return (!cells.is_empty()).then_some((cells, true));
    }
    match &entry.norm.as_ref()?.said {
        Said::Where(places) => Some((places.clone(), false)),
        _ => None,
    }
}
