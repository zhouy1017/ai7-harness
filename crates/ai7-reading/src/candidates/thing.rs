//! 物件与伤病：东西丢了、毁了还在手里；没了的手脚、治不好的眼睛又好了、又伤了。
//!
//! 同一个人的同一样东西（同一处身体）按书中时间排好，丢了以后、找回来以前又在手的，丢一回出一条。
//! 是不是同一样，只看规范值里的名字是不是一模一样。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, HashMap},
};

use ai7_protocol::work::norm::{Body, Hold, Said};

use super::{
    Kept, Rule, Tier,
    ledger::{Draft, Ledger, Versus},
    table::Table,
    time::{Span, Spans},
    timeline::Timeline,
    tuning::MAX_TOGETHER,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    /// 丢了、毁了；没了、好不了了。
    Lost,
    /// 找回来了。
    Back,
    /// 又有了一件同样的。
    Another,
    /// 还在手；伤着、好了、完好，总之那一处还在。
    Held,
}

/// 哪一条、怎么样了。
type Record = (usize, State);

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut tracks: BTreeMap<(usize, bool, &str), Vec<Record>> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let (limb, name, state) = match entry.norm.as_ref().map(|norm| &norm.said) {
            Some(Said::Hold(name, hold)) => {
                let state = match hold {
                    Hold::Has => State::Held,
                    Hold::Lost => State::Lost,
                    Hold::Back => State::Back,
                    Hold::Another => State::Another,
                };
                (false, name, state)
            }
            Some(Said::Body(name, body)) => {
                let state = match body {
                    Body::Lost => State::Lost,
                    Body::Hurt | Body::Healed | Body::Whole => State::Held,
                };
                (true, name, state)
            }
            _ => continue,
        };
        let track = tracks.entry((entry.who[0], limb, name)).or_default();
        track.push((at, state));
    }
    for mut track in tracks.into_values() {
        let stale = |old: &Record, new: &Record| old.1 != new.1 && !table.times.apart(old.0, new.0);
        ledger.correct(Rule::Thing, &mut track, |one| one.0, stale);
        follow(table, ledger, &track);
    }
}

/// 接不上的两处：丢了的，和丢了以后又在用的。
type Clash = (usize, usize);

/// 丢了的、又有了的、还在手的各是哪几条，和丢以前就另有的一件（`spare`）。
struct Track<'a> {
    lost: &'a [usize],
    backs: &'a [usize],
    held: &'a [usize],
    spare: &'a [usize],
}

/// 丢了以后、没找回来又在用的，每一处在用的（`by_use`），或者每一处丢了的，各给一对。
/// 写的是一段时间的，只要可能找回来过就不算。
///
/// 只看各自写着的日子，一遍扫完：一处在用的，拿在它以前丢完的里面丢得最晚的那处来比，
/// 中间隔得最短，别的比得出的它一定比得出；反过来也一样。
fn dated(times: &Timeline, track: &Track, by_use: bool) -> Vec<Clash> {
    let spans = |all: &[usize]| -> Vec<(Span, usize)> {
        let known = all.iter().filter(|&&at| times.span(at).is_some());
        known.map(|&at| (times.hours(at), at)).collect()
    };
    let (mut lost, mut held) = (spans(track.lost), spans(track.held));
    let spare = spans(track.spare).iter().map(|one| one.0.from).min();
    held.retain(|one| spare.is_none_or(|spare| one.0.to < spare));
    let backs = Spans::new(spans(track.backs));
    let missing = |&(lost, _): &(Span, usize), &(used, _): &(Span, usize)| {
        let between = Span {
            from: lost.from,
            to: used.to,
        };
        backs.touch(between).is_none()
    };
    let mut found = Vec::new();
    if by_use {
        lost.sort_by_key(|&(span, at)| (span.to, at));
        // 到这里为止，丢得最晚的那处。
        let mut last = Vec::with_capacity(lost.len());
        for one in &lost {
            let old = last
                .last()
                .copied()
                .filter(|old: &(Span, usize)| old.0.from >= one.0.from);
            last.push(old.unwrap_or(*one));
        }
        for used in &held {
            let before = lost.partition_point(|one| one.0.to < used.0.from);
            let loss = before.checked_sub(1).map(|nth| last[nth]);
            let loss = loss.filter(|loss| missing(loss, used));
            found.extend(loss.map(|loss| (loss.1, used.1)));
        }
    } else {
        held.sort_by_key(|&(span, at)| (Reverse(span.from), at));
        // 从这里往后，用完得最早的那处。
        let mut next = Vec::with_capacity(held.len());
        for one in &held {
            let old = next
                .last()
                .copied()
                .filter(|old: &(Span, usize)| old.0.to <= one.0.to);
            next.push(old.unwrap_or(*one));
        }
        for loss in &lost {
            let after = held.partition_point(|one| one.0.from > loss.0.to);
            let used = after.checked_sub(1).map(|nth| next[nth]);
            let used = used.filter(|used| missing(loss, used));
            found.extend(used.map(|used| (loss.1, used.1)));
        }
    }
    found
}

/// 有“三天后”牵着的，两两照实际隔的时间比，接不上的全给出来。
/// 找回来的那处和两头都说不上先后的，不当成找回来过。
fn linked(times: &Timeline, track: &Track) -> Vec<Clash> {
    // 每一处和每一回找回来：找回来的那回可不可能在中间，说不说得上隔了多久。
    let around = |all: &[usize], clear: &dyn Fn(usize, usize) -> bool| -> Vec<Vec<_>> {
        let one = |at: usize, back: usize| (!clear(at, back), times.near(at, back));
        let row = |&at: &usize| track.backs.iter().map(|&back| one(at, back)).collect();
        all.iter().map(row).collect()
    };
    let losses: Vec<Vec<(bool, bool)>> = around(track.lost, &|at, back| times.before(back, at));
    let uses: Vec<Vec<(bool, bool)>> = around(track.held, &|at, back| times.before(at, back));
    let mut found = Vec::new();
    for (&used, after) in track.held.iter().zip(&uses) {
        let spared = |&one: &usize| times.near(one, used) && !times.before(used, one);
        if track.spare.iter().any(spared) {
            continue;
        }
        for (&loss, before) in track.lost.iter().zip(&losses) {
            let mut both = before.iter().zip(after);
            if times.before(loss, used)
                && !both.any(|(one, other)| one.0 && other.0 && (one.1 || other.1))
            {
                found.push((loss, used));
            }
        }
    }
    found
}

fn follow(table: &Table, ledger: &mut Ledger, track: &[Record]) {
    let times = &table.times;
    let of = |narrated: bool, states: &[State]| -> Vec<usize> {
        let same = track
            .iter()
            .filter(|one| states.contains(&one.1) && table.entries[one.0].narrated == narrated);
        let mut same: Vec<usize> = same.map(|one| one.0).collect();
        same.sort_by_key(|&at| (times.hours(at).to, at));
        same
    };
    let recovered = [State::Back, State::Another];
    let (lost, told_lost) = (of(true, &[State::Lost]), of(false, &[State::Lost]));
    let (held, told_held) = (of(true, &[State::Held]), of(false, &[State::Held]));
    let (backs, told_backs) = (of(true, &recovered), of(false, &recovered));
    if lost.is_empty() && told_lost.is_empty() || lost.len() + backs.len() + held.len() == 0 {
        return;
    }
    let mut together = times.linked(track.iter().map(|one| one.0));
    if together && track.len() > MAX_TOGETHER {
        ledger.unfinished.insert(Rule::Thing);
        together = false;
    }
    // 还没丢过就又有了一件的，丢了一件还有一件。
    let another = of(true, &[State::Another]);
    let late = times.reach(&lost, &another, true);
    let early = |one: &(&usize, _)| -> bool {
        let reach: Option<(i64, usize)> = one.1;
        reach.is_none_or(|reach| reach.0 < 0)
    };
    let spare: Vec<usize> = another
        .iter()
        .zip(late)
        .filter(early)
        .map(|one| *one.0)
        .collect();
    let strays = strays(times, [&lost, &told_lost], &backs, [&held, &told_held]);
    for &at in &strays {
        ledger.skip(Rule::Thing, table.no_time(at), at);
    }
    let unclear = !told_backs.is_empty() || backs.iter().any(|at| strays.contains(at));
    let kept: &[Kept] = if unclear {
        &[Kept::PerhapsRecovered]
    } else {
        &[]
    };
    // 每一处在用的（丢了的）只留头一对。
    let clashes = |lost: &[usize], held: &[usize], by_use: bool| -> BTreeMap<usize, usize> {
        let track = Track {
            lost,
            backs: &backs,
            held,
            spare: &spare,
        };
        let all = if together {
            linked(times, &track)
        } else {
            dated(times, &track, by_use)
        };
        let mut found = BTreeMap::new();
        for (loss, used) in all {
            let (at, against) = if by_use { (used, loss) } else { (loss, used) };
            found.entry(at).or_insert(against);
        }
        found
    };
    // 两次“丢了”中间没有找回来的，说的是同一回。
    let mut ends: Vec<i64> = backs.iter().map(|&at| times.hours(at).to).collect();
    ends.sort_unstable();
    let mut spells: BTreeMap<Vec<usize>, Vec<usize>> = BTreeMap::new();
    for &at in &lost {
        let nth = if together {
            let before = backs.iter().filter(|&&back| times.before(back, at));
            before.copied().collect()
        } else {
            vec![ends.partition_point(|&end| end < times.hours(at).from)]
        };
        spells.entry(nth).or_default().push(at);
    }
    // 一回写过几处的都算参照那一边：重算时换了哪一处打头，也认得出是同一回。
    let mut spell_of = HashMap::new();
    let spells: Vec<(Vec<usize>, usize)> = spells
        .into_values()
        .zip(0..)
        .map(|(all, nth)| {
            spell_of.extend(all.iter().map(|&at| (at, nth)));
            (all.clone(), ledger.side(all))
        })
        .collect();
    // 对照的是这一回里最早丢完、又说得清在它前面的那处。
    let first = |loss: usize, at: usize| {
        let mut all = spells[spell_of[&loss]].0.iter().copied();
        all.find(|&one| times.before(one, at)).unwrap_or(loss)
    };
    let mut again: BTreeMap<usize, (Vec<usize>, BTreeSet<usize>)> = BTreeMap::new();
    for (at, loss) in clashes(&lost, &held, true) {
        let (items, against) = again.entry(spell_of[&loss]).or_default();
        items.push(at);
        against.insert(first(loss, at));
    }
    for (nth, (items, against)) in again {
        let (all, side) = &spells[nth];
        let against = all.iter().copied().filter(|at| against.contains(at));
        hang(table, ledger, items, (against.collect(), *side), kept);
    }
    // 嘴里说还在用的，和叙述里丢了的比；嘴里说丢了的，和叙述里后来在用的比。
    let mut told: Vec<(usize, usize, usize)> = Vec::new();
    for (at, loss) in clashes(&lost, &told_held, true) {
        told.push((at, first(loss, at), spells[spell_of[&loss]].1));
    }
    let used = clashes(&told_lost, &held, false);
    let side = ledger.side(held);
    told.extend(used.into_iter().map(|(at, used)| (at, used, side)));
    told.sort_unstable();
    for (at, against, side) in told {
        let name = |at: usize| table.entries[at].name();
        let note = format!("按书中时间排，{}和{}接不上。", name(at), name(against));
        ledger.hang_one(Rule::Thing, at, vec![against], vec![side], note, kept);
    }
}

/// 和要对的那一头都说不上隔了多久的。没有可对的，只算压根没有时间的。
fn strays(
    times: &Timeline,
    [lost, told_lost]: [&[usize]; 2],
    backs: &[usize],
    [held, told_held]: [&[usize]; 2],
) -> BTreeSet<usize> {
    let any_lost = [lost, told_lost].concat();
    let any_held = [held, told_held].concat();
    let any = [&any_lost[..], &any_held].concat();
    let pairs: [(&[usize], &[usize]); 5] = [
        (lost, &any_held),
        (held, &any_lost),
        (backs, &any),
        (told_lost, held),
        (told_held, lost),
    ];
    let strays = pairs.map(|(all, others)| times.strays(all, others));
    strays.into_iter().flatten().collect()
}

/// 丢了的这一回以后又在用的几处，出一条。
fn hang(
    table: &Table,
    ledger: &mut Ledger,
    items: Vec<usize>,
    (losses, side): (Vec<usize>, usize),
    kept: &[Kept],
) {
    let first = &table.entries[losses[0]];
    ledger.hang(Draft {
        rule: Rule::Thing,
        tier: Tier::Narrated,
        // 键是丢的这一回，后面又添了几处在用都不变。
        key: first.tag.clone(),
        person: first.who.first().copied(),
        notes: vec![format!(
            "按书中时间排，{}之后又有{}。",
            table.names(&losses),
            table.names(&items)
        )],
        items,
        versus: vec![Versus {
            against: losses,
            side: vec![side],
        }],
        kept: kept.iter().copied().collect(),
    });
}
