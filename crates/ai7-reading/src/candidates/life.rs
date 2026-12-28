//! 生死：叙述里写明死了，书中时间更晚的地方仍在场，或者两处死期凑不到一起，整个人出一条，附全部位置。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::work::norm::{Hold, Life, Norm, Said};

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger, Versus},
    table::{Entry, Table},
    timeline::{Reach, Timeline},
    tuning::MAX_TOGETHER,
};

/// 一个人的几类记录，都照稿中先后。
#[derive(Default)]
struct Person {
    deaths: Vec<usize>,
    present: Vec<usize>,
    told_deaths: Vec<usize>,
    told_present: Vec<usize>,
    /// 说破没死的，不管写在哪一层。
    revealed: Vec<usize>,
    /// 看不出他在不在场的。
    unsure: Vec<usize>,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut said: BTreeMap<usize, Vec<(usize, Life)>> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        if let Some(life) = life(entry) {
            said.entry(entry.who[0]).or_default().push((at, life));
        }
    }
    let mut people: BTreeMap<usize, Person> = BTreeMap::new();
    for (who, mut said) in said {
        let stale = |old: &(usize, Life), new: &(usize, Life)| stale(&table.times, *old, *new);
        ledger.correct(Rule::Life, &mut said, |one| one.0, stale);
        let mut person = Person::default();
        for (at, life) in said {
            let list = match (life, table.entries[at].narrated) {
                (Life::Dead, true) => &mut person.deaths,
                (Life::Dead, false) => &mut person.told_deaths,
                (Life::Alive, true) => &mut person.present,
                (Life::Alive, false) => &mut person.told_present,
                (Life::NotDead, _) => &mut person.revealed,
                // 没有当真写死，也没有写他在。
                (Life::Missing | Life::SaidDead, _) => continue,
            };
            list.push(at);
        }
        // 没写过他死了的，在不在场都不用看。
        if !person.deaths.is_empty() || !person.told_deaths.is_empty() {
            people.insert(who, person);
        }
    }
    for (at, entry) in table.entries.iter().enumerate() {
        for who in &entry.who {
            let Some(person) = people.get_mut(who) else {
                continue;
            };
            let list = match present(entry) {
                Some(true) if entry.narrated => &mut person.present,
                Some(true) => &mut person.told_present,
                Some(false) => &mut person.unsure,
                None => continue,
            };
            list.push(at);
        }
    }
    // 几个死了的人都在场的那件事，归死亡记录的人物编号排在前面的：不照出场先后，免得添一条不相干的就换了人。
    let mut order: Vec<_> = people.into_iter().collect();
    order.sort_by_cached_key(|(who, person)| {
        let deaths = || person.deaths.iter().chain(&person.told_deaths);
        let entries = || deaths().map(|&at| &table.entries[at]);
        let name = entries().map(|entry| entry.mention.as_str()).min();
        (name, entries().map(|entry| &entry.tag).min(), *who)
    });
    for (who, person) in &mut order {
        person.present.sort_unstable();
        person.told_present.sort_unstable();
        check_one(table, ledger, *who, person);
    }
}

fn life(entry: &Entry) -> Option<Life> {
    match &entry.norm {
        Some(Norm {
            said: Said::Life(life),
            ..
        }) => Some(*life),
        _ => None,
    }
}

/// 更正以前的旧说法，和更正合不上的：人只死一回。
fn stale(times: &Timeline, old: (usize, Life), new: (usize, Life)) -> bool {
    match (old.1, new.1) {
        (Life::Dead, Life::Dead) => times.apart(old.0, new.0),
        (Life::Dead, Life::Alive | Life::NotDead) => !times.before(new.0, old.0),
        (Life::Alive, Life::Dead) => !times.before(old.0, new.0),
        _ => false,
    }
}

/// 不是说生死，但看得出人还在（`true`），或者看不出在不在（`false`）。和在不在不相干的是 `None`。
fn present(entry: &Entry) -> Option<bool> {
    if entry.fact().is_none() {
        // 事件里列的都是当时在场的。
        return Some(true);
    };
    let said = entry.norm.as_ref().map(|norm| &norm.said);
    match said {
        Some(Said::Where(_) | Said::Hold(_, Hold::Has)) => Some(true),
        None => Some(false),
        _ => None,
    }
}

/// `ends` 里比 `starts` 里哪一处晚的，和是哪一处。
fn after(times: &Timeline, starts: &[usize], ends: &[usize]) -> Vec<(usize, usize)> {
    reached(times, starts, ends, true)
}

fn reached(times: &Timeline, starts: &[usize], ends: &[usize], later: bool) -> Vec<(usize, usize)> {
    let reached = times.reach(starts, ends, later);
    let far = ends.iter().zip(reached);
    far.filter_map(|(&at, reach)| Some((at, reach.filter(|one| one.0 >= 0)?.1)))
        .collect()
}

fn check_one(table: &Table, ledger: &mut Ledger, who: usize, person: &Person) {
    let times = &table.times;
    // 书中时间比这次死晚的时候说破了没死，这次死不算。写在第几章没有关系。
    let real = |deaths: &[usize]| -> Vec<usize> {
        let undone = times.reach(&person.revealed, deaths, false);
        let real = |one: &(&usize, Reach)| one.1.is_none_or(|reach| reach.0 < 0);
        let all = deaths.iter().zip(undone).filter(real);
        all.map(|one| *one.0).collect()
    };
    let (deaths, told_deaths) = (real(&person.deaths), real(&person.told_deaths));
    for (at, _) in after(times, &deaths, &person.unsure) {
        ledger.skip(Rule::Life, Reason::Value, at);
    }
    let others = [&person.present[..], &person.told_present].concat();
    let mut pairs = vec![(&told_deaths, &person.present)];
    if !deaths.is_empty() {
        pairs.extend([(&deaths, &others), (&others, &deaths)]);
    }
    for (all, others) in pairs {
        for at in times.strays(all, others) {
            ledger.skip(Rule::Life, table.no_time(at), at);
        }
    }
    let hang = |ledger: &mut Ledger, tier, items, versus: &[_]| {
        hang(table, ledger, (who, person), tier, items, versus);
    };
    // 死了以后还在的；两处写明的死期凑不到一起的。
    let still = after(times, &deaths, &person.present);
    let twice = after(times, &deaths, &deaths);
    let (mut items, against): (Vec<usize>, Vec<usize>) = still.into_iter().chain(twice).unzip();
    items.sort_unstable();
    hang(ledger, Tier::Narrated, items.clone(), &[(against, &deaths)]);
    // 对白、回忆里的：叙述写他死了，嘴里说后来还在；嘴里说他死了，叙述写后来还在，或者死的不是那个时候。
    let still = after(times, &deaths, &person.told_present);
    // 叙述里已经写他死了的，嘴里也说他死了，说的是一回事，不再出一条。
    let present = person.present.iter().copied();
    let present: Vec<usize> = present
        .filter(|at| items.binary_search(at).is_err())
        .collect();
    let (dead, alive): (Vec<usize>, Vec<usize>) = reached(times, &present, &told_deaths, false)
        .into_iter()
        .unzip();
    let (mut told, mut against): (Vec<usize>, Vec<usize>) = still.into_iter().unzip();
    for later in [true, false] {
        for (at, death) in reached(times, &deaths, &told_deaths, later) {
            told.push(at);
            against.push(death);
        }
    }
    told.extend(dead);
    let versus = [(against, &deaths), (alive, &person.present)];
    hang(ledger, Tier::Told, told, &versus);
}

/// 一个人在一档里出一条。没有对不上的就不出。`versus` 是拿哪几条对照，和同样说他死了、说他还在的全部几条。
fn hang(
    table: &Table,
    ledger: &mut Ledger,
    (who, person): (usize, &Person),
    tier: Tier,
    mut items: Vec<usize>,
    versus: &[(Vec<usize>, &Vec<usize>)],
) {
    if items.is_empty() {
        return;
    }
    items.sort_unstable();
    items.dedup();
    let against: BTreeSet<usize> = versus.iter().flat_map(|one| &one.0).copied().collect();
    let other = |at: &usize| items.binary_search(at).is_err();
    let against: Vec<usize> = against.into_iter().filter(other).collect();
    let dead = |at: &usize| life(&table.entries[*at]) == Some(Life::Dead);
    let deaths = items.iter().chain(&against).copied();
    let deaths: Vec<usize> = deaths.filter(|at| dead(at)).collect();
    // 键只用写着死的那几条里的人物编号：在场的地方添多少处都不变。
    let names = deaths.iter().map(|&at| table.entries[at].mention.as_str());
    let key = names.min().unwrap_or_default().to_owned();
    let note = format!(
        "按书中时间，生死接不上：{}；对照{}。",
        table.names(&items),
        table.names(&against)
    );
    let mut kept = BTreeSet::new();
    if tier == Tier::Told {
        kept.insert(Kept::Told);
    }
    if deaths.len() == items.len() + against.len() {
        kept.insert(Kept::PerhapsDeadAlready);
    }
    // 有一处说破没写时间，或者写得粗，分不清是在这次死以前还是以后。多得逐个看不过来的，当成分不清。
    let unclear = |&at: &usize| {
        let mut deaths = deaths.iter();
        deaths.any(|&death| !table.times.before(at, death))
    };
    let many = person.revealed.len() * deaths.len() > MAX_TOGETHER * MAX_TOGETHER;
    if many || person.revealed.iter().any(unclear) {
        kept.insert(Kept::PerhapsNotDead);
    }
    let versus = versus.iter().map(|(against, all)| Versus {
        against: against.clone(),
        side: vec![ledger.side(all.to_vec())],
    });
    let versus = versus.collect();
    ledger.hang(Draft {
        rule: Rule::Life,
        tier,
        key,
        person: Some(who),
        items,
        versus,
        notes: vec![note],
        kept,
    });
}
