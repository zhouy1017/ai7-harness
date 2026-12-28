//! 称谓身份：眼下的职务按时间分段比；籍贯、出生地、家世各比各的；称呼只比排行。
//!
//! 说法一模一样才算一种，不认哪种职务包着哪种。一种的字全在另一种里头的，写明可能是一回事。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap, HashSet},
};

use ai7_protocol::work::norm::{Root, Said, Tense};

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger, Versus},
    table::{Table, quoted},
    time::{Span, Spans},
    timeline::Timeline,
    tuning::{MAX_TOGETHER, MONTH_DAYS},
};

/// 比的是哪一样。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum About {
    Role,
    Root(Root),
    Rank,
}

/// 哪一条、说的是什么。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct Claim {
    at: usize,
    said: String,
    /// 刚换上的职务。
    fresh: bool,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let times = &table.times;
    let mut people: BTreeMap<(usize, About), Vec<Claim>> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let mut fresh = false;
        let (about, said) = match entry.norm.as_ref().map(|norm| &norm.said) {
            Some(Said::Role(said, None)) => (About::Role, said.clone()),
            Some(Said::Role(said, Some(Tense::JustNow))) => {
                fresh = true;
                match times.span(at) {
                    Some(span) if short(span) => (About::Role, said.clone()),
                    Some(_) => {
                        ledger.skip(Rule::Identity, Reason::Coarse, at);
                        continue;
                    }
                    None => {
                        ledger.skip(Rule::Identity, table.no_time(at), at);
                        continue;
                    }
                }
            }
            Some(Said::Role(..)) => {
                ledger.skip(Rule::Identity, Reason::NotNow, at);
                continue;
            }
            Some(Said::Root(root, said)) => (About::Root(*root), said.clone()),
            Some(Said::Called(_, Some(rank))) => (About::Rank, rank.to_string()),
            _ => continue,
        };
        let claims = people.entry((entry.who[0], about)).or_default();
        claims.push(Claim { at, said, fresh });
    }
    for ((person, about), mut claims) in people {
        let stale = |old: &Claim, new: &Claim| match about {
            About::Role => old.said != new.said && !times.apart(old.at, new.at),
            _ => !alike(about, &old.said, &new.said),
        };
        ledger.correct(Rule::Identity, &mut claims, |claim| claim.at, stale);
        let (narrated, told): (Vec<Claim>, Vec<Claim>) = claims
            .into_iter()
            .partition(|claim| table.entries[claim.at].narrated);
        if narrated.is_empty() {
            for claim in &told {
                ledger.skip(Rule::Identity, Reason::NoNarration, claim.at);
            }
            continue;
        }
        let one = One {
            table,
            person,
            about,
        };
        if about == About::Role {
            one.jobs(ledger, &narrated, &told);
        } else {
            one.unchanging(ledger, &narrated, &told);
        }
    }
}

/// 写到了哪个月、哪一天。
fn short(span: Span) -> bool {
    span.closed() && span.to - span.from <= MONTH_DAYS.1
}

/// 不随时间变的两种说法合得上：一样，或者一种说得更细（“绍兴”和“浙江绍兴”）。
fn alike(about: About, one: &str, other: &str) -> bool {
    one == other || about != About::Rank && inside(one, other)
}

fn inside(one: &str, other: &str) -> bool {
    one.contains(other) || other.contains(one)
}

/// 一个人的一样事。
#[derive(Clone, Copy)]
struct One<'t, 'a> {
    table: &'t Table<'a>,
    person: usize,
    about: About,
}

/// 每种说法各写在哪几条里：换成同一种说法的另一条，说的还是那一回；和写它的几条里最小的人物编号，键里用。
struct Kinds<'c, 't>(HashMap<&'c str, (usize, &'t str)>);

impl<'t> One<'t, '_> {
    fn kinds<'c>(self, ledger: &mut Ledger, all: &[&'c Claim]) -> Kinds<'c, 't> {
        let mut kinds: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for claim in all {
            kinds.entry(&claim.said).or_default().push(claim.at);
        }
        let one = |(said, all): (&'c str, Vec<usize>)| {
            let names = all
                .iter()
                .map(|&at| self.table.entries[at].mention.as_str());
            let name = names.min().unwrap_or_default();
            (said, (ledger.side(all), name))
        };
        Kinds(kinds.into_iter().map(one).collect())
    }

    /// 挂出一条。键是人物编号、哪一类、这种说法：参照换了，还是这一条。
    fn hang(
        self,
        ledger: &mut Ledger,
        kinds: &Kinds,
        claim: &Claim,
        against: &Claim,
        kept: Option<Kept>,
    ) {
        let (said, other) = (claim.said.as_str(), against.said.as_str());
        let mut kept: BTreeSet<Kept> = kept.into_iter().collect();
        if self.about == About::Role && inside(said, other) {
            kept.insert(Kept::PerhapsSame);
        }
        let side: Vec<usize> = kinds.0.get(other).map(|one| one.0).into_iter().collect();
        if !self.table.entries[claim.at].narrated {
            let (written, told) = (quoted(other), quoted(said));
            let note = format!("叙述里写的是{written}，这里说的是{told}。");
            let kept: Vec<Kept> = kept.into_iter().collect();
            let against = vec![against.at];
            ledger.hang_one(Rule::Identity, claim.at, against, side, note, &kept);
            return;
        }
        ledger.hang(Draft {
            rule: Rule::Identity,
            tier: Tier::Narrated,
            key: format!("{}|{:?}|{said}", kinds.0[said].1, self.about),
            person: Some(self.person),
            items: vec![claim.at],
            versus: vec![Versus {
                against: vec![against.at],
                side,
            }],
            notes: vec![format!(
                "同一个人有两种说法：{}和{}。后一种只是拿来对照，不表示它对。",
                quoted(said),
                quoted(other)
            )],
            kept,
        });
    }

    /// 籍贯、出生地、家世、排行：不看时间，最早的那种作参照，更正过的先算。
    fn unchanging(self, ledger: &mut Ledger, narrated: &[Claim], told: &[Claim]) {
        let kept = match self.about {
            About::Root(Root::Family) => Some(Kept::PerhapsSame),
            About::Root(_) => Some(Kept::PerhapsInside),
            _ => None,
        };
        let mut order: Vec<&Claim> = narrated.iter().collect();
        order.sort_by_key(|claim| (!self.table.entries[claim.at].corrects(), claim.at));
        let kinds = self.kinds(ledger, &order);
        let mut seen = HashSet::new();
        let first: Vec<&Claim> = order
            .iter()
            .copied()
            .filter(|claim| seen.insert(claim.said.as_str()))
            .collect();
        if first.len() > MAX_TOGETHER {
            ledger.unfinished.insert(Rule::Identity);
        }
        let few = &first[..first.len().min(MAX_TOGETHER)];
        // “江苏”和“苏州”，另有一处写着“江苏苏州”的，说的是一处。
        let clashes = |one: &str, other: &str| {
            let both = |claim: &&Claim| claim.said.contains(one) && claim.said.contains(other);
            !alike(self.about, one, other) && (self.about == About::Rank || !few.iter().any(both))
        };
        let mut standing: Vec<&Claim> = Vec::new();
        let mut against: HashMap<&str, &Claim> = HashMap::new();
        for claim in &first {
            match standing.iter().find(|one| clashes(&one.said, &claim.said)) {
                Some(one) => {
                    against.insert(&claim.said, one);
                }
                None => standing.push(claim),
            }
        }
        for claim in order {
            if let Some(against) = against.get(claim.said.as_str()) {
                self.hang(ledger, &kinds, claim, against, kept);
            }
        }
        for claim in told {
            let known = kinds.0.contains_key(claim.said.as_str());
            if !known
                && !few
                    .iter()
                    .any(|one| alike(self.about, &one.said, &claim.said))
            {
                self.hang(ledger, &kinds, claim, standing[0], kept);
            }
        }
    }

    /// 职务会变，只和同一段日子里的比。
    fn jobs(self, ledger: &mut Ledger, narrated: &[Claim], told: &[Claim]) {
        let times = &self.table.times;
        let of = |all: &'_ [Claim], fresh: bool| -> Vec<Claim> {
            all.iter()
                .filter(|claim| claim.fresh == fresh)
                .cloned()
                .collect()
        };
        let (held, just) = (of(narrated, false), of(narrated, true));
        self.held(ledger, &held, &of(told, false));
        // 刚换上的，和同一个月里写的别的职务对。上面已经挂出来的不再拿来对照。
        let near = |claim: &&Claim| {
            times.span(claim.at).is_some_and(short) && !ledger.is_hung(Rule::Identity, claim.at)
        };
        let mut all: Vec<&Claim> = held.iter().filter(near).chain(&just).collect();
        let told = of(told, true);
        if just.is_empty() && told.is_empty() {
            return;
        }
        all.sort_unstable();
        self.too_many(ledger, all.iter().copied().chain(&told));
        let kinds = self.kinds(ledger, &all);
        for (one, against) in self.overlapping(ledger, &all) {
            self.hang(ledger, &kinds, one, against, Some(Kept::LooseTime));
        }
        all.retain(|claim| !ledger.is_hung(Rule::Identity, claim.at));
        let known = Known::new(self.table, &all);
        for claim in &told {
            if let Some(against) = known.differs(claim) {
                self.hang(ledger, &kinds, claim, against, Some(Kept::LooseTime));
            }
        }
    }

    fn held(self, ledger: &mut Ledger, narrated: &[Claim], told: &[Claim]) {
        let times = &self.table.times;
        let all: Vec<&Claim> = narrated.iter().collect();
        self.too_many(ledger, all.iter().copied().chain(told));
        let kinds = self.kinds(ledger, &all);
        let mut webs: HashMap<usize, usize> = HashMap::new();
        for web in all.iter().filter_map(|claim| times.web(claim.at)) {
            *webs.entry(web).or_default() += 1;
        }
        let shared = |at: usize| times.web(at).is_some_and(|web| webs[&web] > 1);
        let (timed, loose): (Vec<&Claim>, Vec<&Claim>) = all
            .iter()
            .partition(|claim| times.span(claim.at).is_some() || shared(claim.at));
        for (one, against) in self.overlapping(ledger, &timed) {
            self.hang(ledger, &kinds, one, against, Some(Kept::LooseTime));
        }
        // 没写时间的、只写了一头的，不知道是不是先后变过。别处写过这种说法的就算合得上。
        let mut said: HashSet<&str> = timed.iter().map(|claim| claim.said.as_str()).collect();
        let hung = |ledger: &Ledger, claim: &Claim| ledger.is_hung(Rule::Identity, claim.at);
        let mut standing: Vec<&Claim> = timed
            .into_iter()
            .filter(|claim| !hung(ledger, claim))
            .take(MAX_TOGETHER)
            .collect();
        for claim in &loose {
            if said.contains(claim.said.as_str()) {
                continue;
            }
            let mut others = standing.iter();
            match others.find(|one| !times.apart(one.at, claim.at)) {
                Some(against) => {
                    self.hang(ledger, &kinds, claim, against, Some(Kept::NoTime));
                }
                None => {
                    said.insert(&claim.said);
                    standing.push(claim);
                }
            }
        }
        let known = Known::new(self.table, &all);
        for claim in told {
            if let Some(against) = known.differs(claim) {
                self.hang(ledger, &kinds, claim, against, Some(Kept::LooseTime));
            } else if times.closed(claim.at).is_none()
                && !kinds.0.contains_key(claim.said.as_str())
                && let Some(against) = standing.iter().find(|one| !times.apart(one.at, claim.at))
            {
                self.hang(ledger, &kinds, claim, against, Some(Kept::NoTime));
            }
        }
    }

    /// 有“三天后”牵着的要两两比，太多了比不完。
    fn too_many<'c>(self, ledger: &mut Ledger, all: impl Iterator<Item = &'c Claim>) {
        let all: Vec<usize> = all.map(|claim| claim.at).collect();
        if all.len() > MAX_TOGETHER && self.table.times.linked(all) {
            ledger.unfinished.insert(Rule::Identity);
        }
    }

    /// 时候碰得上、说法又不同的，两处里挂出一处，给出它和拿来对照的那处。已经挂了的不再挂，也不再拿来对照。
    ///
    /// 有“三天后”牵着的，碰着同一天也可能是先后两段日子，得两两照实际隔的时间比。太多了只比前面一些；
    /// 自己写着日子的先照日子扫一遍，再多也一处不漏。
    fn overlapping<'c>(self, ledger: &mut Ledger, all: &[&'c Claim]) -> Vec<Pair<'c>> {
        let times = &self.table.times;
        if !times.linked(all.iter().map(|claim| claim.at))
            && all.iter().all(|claim| times.closed(claim.at).is_some())
        {
            return by_date(times, ledger, all.to_vec(), |_, _| false);
        }
        let mut rest = all.to_vec();
        let mut found = Vec::new();
        if all.len() > MAX_TOGETHER {
            let own = |claim: &&Claim| {
                let read = self.table.entries[claim.at].read;
                read.is_ok_and(|read| read.at().is_some())
            };
            let own = all.iter().copied().filter(own).collect();
            found = by_date(times, ledger, own, |one, other| times.apart(one, other));
            let hung: HashSet<usize> = found.iter().map(|pair| pair.0.at).collect();
            rest.retain(|claim| !hung.contains(&claim.at));
            rest.truncate(MAX_TOGETHER);
        }
        let mut standing: Vec<&Claim> = Vec::new();
        for claim in rest {
            let clash = |other: &&&Claim| {
                claim.said != other.said
                    && times.near(claim.at, other.at)
                    && !times.apart(claim.at, other.at)
            };
            match standing.iter().find(clash) {
                Some(against) => found.push((claim, *against)),
                None => standing.push(claim),
            }
        }
        found
    }
}

/// 一处，和拿来对照的那处。
type Pair<'c> = (&'c Claim, &'c Claim);

/// 照开头先后扫过去，手上只留还没完、没挂的：它们都碰着眼下这一天，所以彼此说法都一样。
/// `apart` 是日子碰得上、却另写明了一先一后的。
fn by_date<'c>(
    times: &Timeline,
    ledger: &mut Ledger,
    all: Vec<&'c Claim>,
    apart: impl Fn(usize, usize) -> bool,
) -> Vec<Pair<'c>> {
    let mut order: Vec<(&Claim, Span)> = all
        .into_iter()
        .filter_map(|claim| Some((claim, times.closed(claim.at)?)))
        .collect();
    order.sort_by_key(|(claim, span)| (span.from, claim.at));
    let mut open: BTreeMap<&str, BTreeMap<usize, &Claim>> = BTreeMap::new();
    let mut ending: BinaryHeap<Reverse<(i64, usize, &str)>> = BinaryHeap::new();
    let mut found = Vec::new();
    for (claim, span) in order {
        while let Some(&Reverse((to, at, said))) = ending.peek()
            && to < span.from
        {
            ending.pop();
            if let Some(kind) = open.get_mut(said) {
                kind.remove(&at);
                if kind.is_empty() {
                    open.remove(said);
                }
            }
        }
        if open.len() > MAX_TOGETHER {
            ledger.unfinished.insert(Rule::Identity);
        }
        let others: Vec<&str> = open
            .keys()
            .take(MAX_TOGETHER)
            .copied()
            .filter(|said| *said != claim.said)
            .collect();
        // 稿中写在前面的作参照。
        let meets = |other: &usize| !apart(claim.at, *other);
        let first = others.iter().filter_map(|said| {
            let mut all = open[said].iter();
            all.find(|(at, _)| meets(at)).map(|(_, one)| *one)
        });
        let first = first.min_by_key(|one| one.at);
        if let Some(first) = first.filter(|first| first.at < claim.at) {
            found.push((claim, first));
            continue;
        }
        for said in others {
            let all = open.remove(said).into_iter().flatten();
            let (hung, left): (BTreeMap<_, _>, BTreeMap<_, _>) = all.partition(|(at, _)| meets(at));
            found.extend(hung.into_values().map(|hung| (hung, claim)));
            if !left.is_empty() {
                open.insert(said, left);
            }
        }
        let same = open.entry(&claim.said).or_default();
        same.insert(claim.at, claim);
        ending.push(Reverse((span.to, claim.at, &claim.said)));
    }
    found
}

/// 叙述里有过的几种职务，各在什么时候。
struct Known<'t, 'c> {
    kinds: HashMap<&'c str, Days<'t>>,
    all: Days<'t>,
    claims: HashMap<usize, &'c Claim>,
}

impl<'t, 'c> Known<'t, 'c> {
    fn new(table: &'t Table, all: &[&'c Claim]) -> Self {
        let mut kinds: HashMap<&str, Vec<usize>> = HashMap::new();
        for claim in all {
            kinds.entry(&claim.said).or_default().push(claim.at);
        }
        let days = |all: Vec<usize>| Days::of(&table.times, all);
        Self {
            kinds: kinds
                .into_iter()
                .map(|(said, all)| (said, days(all)))
                .collect(),
            all: days(all.iter().map(|claim| claim.at).collect()),
            claims: all.iter().map(|claim| (claim.at, *claim)).collect(),
        }
    }

    /// 嘴里说的这一种，同一段日子里叙述写的却是别的，是哪一条。
    fn differs(&self, told: &Claim) -> Option<&'c Claim> {
        let same = self.kinds.get(told.said.as_str());
        if same.is_some_and(|days| days.touch(told.at).is_some()) {
            return None;
        }
        Some(self.claims[&self.all.touch(told.at)?])
    }
}

/// 一种说法各在什么时候说的。
struct Days<'t> {
    times: &'t Timeline,
    members: Vec<usize>,
    spans: Spans,
    /// 牵在哪几串上。
    webs: HashSet<usize>,
}

impl<'t> Days<'t> {
    fn of(times: &'t Timeline, members: Vec<usize>) -> Self {
        let spans = members
            .iter()
            .filter_map(|&at| Some((times.closed(at)?, at)));
        Self {
            times,
            spans: Spans::new(spans.collect()),
            webs: members.iter().filter_map(|&at| times.web(at)).collect(),
            members,
        }
    }

    /// 时候碰得上的是哪一条。
    fn touch(&self, at: usize) -> Option<usize> {
        let times = self.times;
        let span = times.closed(at);
        let found = span.and_then(|span| self.spans.touch(span));
        let linked = times.web(at).is_some_and(|web| self.webs.contains(&web));
        if !linked {
            return found;
        }
        // 日子碰得上，照“三天后”算却是一先一后的，不算碰上；没写日子的，靠它才知道碰得上。
        let meets = |one: &usize| times.bounded(*one, at) && !times.apart(*one, at);
        let mut members = self.members.iter().copied().take(MAX_TOGETHER);
        found.filter(meets).or_else(|| members.find(meets))
    }
}
