//! 每一条在书中的什么时候，两条之间至少隔多久。
//!
//! 写着的日子、“从哪一条算起三天后”连成一张网，先后一律照网上两条之间实际隔的算：
//! 日子写得粗、压根没有日子，三天后还是三天后；绕几条才推得出来的也算。谁写在前面没有关系。
//!
//! 叙述只从叙述推。对白、回忆里的挂在它算起的那一条下面，不反过来影响叙述。
//! 连起来说不通的那几句“三天后”，[`order`](super::order) 已经挑出来了，这里不用。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
};

use super::{
    table::Table,
    time::{Clock, OPEN, Reading, Shift, Span},
    tuning::MAX_DETOURS,
};

/// 说不上至少隔多久。
const NEVER: i64 = i64::MIN / 4;
const HOURS: i64 = 24;
/// 什么时候都有可能。
pub(super) const ANY: Span = Span {
    from: -OPEN,
    to: OPEN,
};

/// 同一个时候。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(super) enum When {
    /// 真的哪一天。
    Day(i64),
    /// 写到了哪一天，换算出来却是一段（早年的农历）：写的一样，换出来的也一样，不一样的不会一样。
    Written(i64, i64),
    /// 不知道是哪一天，只知道比哪一条晚几天到几天。
    Since(usize, i64, i64),
    /// 比哪一条晚几个钟头。
    Hour(usize, i64),
}

/// `to` 比 `from` 晚这么久。
#[derive(Clone, Copy)]
struct Link {
    from: usize,
    to: usize,
    shift: Shift,
}

impl Link {
    /// 后一条至少比前一条晚几天，前一条至少比后一条晚几天（多半是负数）。
    fn least(self) -> (i64, i64) {
        let Span { from, to } = self.shift.days;
        let known = |days: i64| if days > -OPEN / 2 { days } else { NEVER };
        (known(from), known(-to))
    }
}

/// 互相牵着的一串。
struct Web {
    /// 除了打头的，每一条都排在牵着它的那条后面。
    members: Vec<usize>,
    links: Vec<Link>,
    /// 不靠它们也都连着的几句，从哪一条算起。
    detours: Vec<usize>,
    /// 从每个岔口到各处，照 `members` 的先后。
    passes: Vec<Pass>,
}

/// 各处至少比岔口晚几天、早几天。绕路的一定经过岔口。
struct Pass {
    later: Vec<i64>,
    earlier: Vec<i64>,
}

/// 从树根一路下来，至少隔几天，有几段说不上。
#[derive(Clone, Copy, Default)]
struct Sum {
    days: i64,
    unknown: usize,
}

impl Sum {
    fn add(self, days: i64) -> Self {
        if days <= NEVER {
            Self {
                unknown: self.unknown + 1,
                ..self
            }
        } else {
            Self {
                days: self.days + days,
                ..self
            }
        }
    }

    /// 从 `above` 到这里。
    fn since(self, above: Self) -> i64 {
        if self.unknown > above.unknown {
            NEVER
        } else {
            self.days - above.days
        }
    }
}

/// 一条在网上的位置：每条只留一句牵着它的，连成树。
#[derive(Clone, Copy)]
struct Knot {
    web: usize,
    nth: usize,
    parent: usize,
    /// 往上跳一大步到谁，找两条的分岔处用。
    jump: usize,
    depth: usize,
    down: Sum,
    up: Sum,
}

#[derive(Default)]
pub(super) struct Timeline {
    spans: Vec<Span>,
    /// 几点到几点，没写的是整天。
    hours: Vec<(i64, i64)>,
    clocks: Vec<Option<Clock>>,
    moments: Vec<Option<When>>,
    /// 一串“两个小时后”连着的：从哪一条算起，晚几个钟头。
    chains: Vec<Option<(usize, i64)>>,
    knots: Vec<Option<Knot>>,
    webs: Vec<Web>,
    /// 有一串里绕路的太多，只看了前面一些。
    pub capped: bool,
}

/// 隔得最久的那一处：至少隔几个钟点（不到零就说不上先后），是哪一处。
pub(super) type Reach = Option<(i64, usize)>;

impl Timeline {
    /// `loose` 是不用的几句：哪一条、从哪一条算起。
    pub fn new(table: &Table, loose: &HashSet<(usize, usize)>) -> Self {
        let entries = &table.entries;
        let count = entries.len();
        let read = |at: usize| entries[at].read.ok();
        let clock = |at: usize| match read(at)? {
            Reading::At { clock, .. } => clock,
            Reading::After(_) => None,
        };
        let clocks: Vec<Option<Clock>> = (0..count).map(clock).collect();
        let hours = clocks.iter().map(|clock| {
            let clock = clock.unwrap_or(Clock::ALL_DAY);
            (clock.from, clock.to)
        });
        let own = |at: usize| read(at).and_then(Reading::at).unwrap_or(ANY);
        let mut line = Self {
            spans: (0..count).map(own).collect(),
            hours: hours.collect(),
            clocks,
            moments: vec![None; count],
            chains: vec![None; count],
            knots: vec![None; count],
            ..Self::default()
        };
        let mut links = Vec::new();
        let mut near: Vec<Vec<usize>> = vec![Vec::new(); count];
        // 嘴里说的只认头一条，多认了会把两边的叙述牵到一起。
        let mut heard: Vec<Vec<Link>> = vec![Vec::new(); count];
        let mut anchored = vec![false; count];
        for (to, from, shift) in table.gaps() {
            let link = Link { from, to, shift };
            if !entries[to].narrated {
                if !std::mem::replace(&mut anchored[to], true) {
                    heard[from].push(link);
                }
            } else if !loose.contains(&(to, from)) {
                near[from].push(links.len());
                near[to].push(links.len());
                links.push(link);
            }
        }
        line.weave(&links, &near);
        for web in 0..line.webs.len() {
            line.narrow(web);
        }
        line.hear(&heard, &anchored);
        line.count_hours();
        for web in 0..line.webs.len() {
            line.detour(web);
            line.meet(web);
        }
        for (at, span) in line.spans.iter().enumerate() {
            let hour = line.chains[at].map(|(first, hours)| When::Hour(first, hours));
            line.moments[at] = match read(at) {
                _ if span.from == span.to => Some(When::Day(span.from)),
                Some(Reading::At {
                    span, day: true, ..
                }) => Some(When::Written(span.from, span.to)),
                _ => line.moments[at].or(hour),
            };
        }
        line
    }

    /// 写着正好几个钟头的，另连成一串，同一天里也分得出先后。
    fn count_hours(&mut self) {
        let mut near: BTreeMap<usize, Vec<(usize, i64)>> = BTreeMap::new();
        for link in self.webs.iter().flat_map(|web| &web.links) {
            if let Some(hours) = link.shift.hours {
                near.entry(link.from).or_default().push((link.to, hours));
                near.entry(link.to).or_default().push((link.from, -hours));
            }
        }
        for &start in near.keys() {
            let mut waiting = Vec::new();
            if self.chains[start].is_none() {
                self.chains[start] = Some((start, 0));
                waiting.push((start, 0));
            }
            while let Some((at, hours)) = waiting.pop() {
                for &(next, more) in &near[&at] {
                    if self.chains[next].is_none() {
                        self.chains[next] = Some((start, hours + more));
                        waiting.push((next, hours + more));
                    }
                }
            }
        }
    }

    /// 从头一条起一层层往外连。
    fn weave(&mut self, links: &[Link], near: &[Vec<usize>]) {
        let mut seen = vec![false; links.len()];
        for start in 0..near.len() {
            if near[start].is_empty() || self.knots[start].is_some() {
                continue;
            }
            let web = self.root(start);
            let mut waiting = VecDeque::from([start]);
            while let Some(at) = waiting.pop_front() {
                for &nth in &near[at] {
                    if std::mem::replace(&mut seen[nth], true) {
                        continue;
                    }
                    let link = links[nth];
                    let next = if link.from == at { link.to } else { link.from };
                    if self.knots[next].is_none() {
                        self.hook(next, at, link);
                        waiting.push_back(next);
                    } else {
                        self.webs[web].links.push(link);
                        self.webs[web].detours.push(link.from);
                    }
                }
            }
        }
    }

    fn root(&mut self, at: usize) -> usize {
        let web = self.webs.len();
        self.knots[at] = Some(Knot {
            web,
            nth: 0,
            parent: at,
            jump: at,
            depth: 0,
            down: Sum::default(),
            up: Sum::default(),
        });
        self.webs.push(Web {
            members: vec![at],
            links: Vec::new(),
            detours: Vec::new(),
            passes: Vec::new(),
        });
        web
    }

    /// 把 `at` 挂到 `parent` 下面，`link` 是牵着这两条的那一句。
    fn hook(&mut self, at: usize, parent: usize, link: Link) {
        let above = match self.knots[parent] {
            Some(knot) => knot,
            None => {
                self.root(parent);
                return self.hook(at, parent, link);
            }
        };
        let (ahead, back) = link.least();
        let (down, up) = if link.from == parent {
            (ahead, back)
        } else {
            (back, ahead)
        };
        let far = self.knot(above.jump);
        let further = self.knot(far.jump);
        let even = above.depth - far.depth == far.depth - further.depth;
        let web = &mut self.webs[above.web];
        self.knots[at] = Some(Knot {
            web: above.web,
            nth: web.members.len(),
            parent,
            jump: if even { far.jump } else { parent },
            depth: above.depth + 1,
            down: above.down.add(down),
            up: above.up.add(up),
        });
        web.members.push(at);
        web.links.push(link);
    }

    fn knot(&self, at: usize) -> Knot {
        self.knots[at].expect("牵着的都在网上")
    }

    /// 写着的日子顺着“三天后”推到别的，来回推到不再变窄为止。
    fn narrow(&mut self, web: usize) {
        let links = std::mem::take(&mut self.webs[web].links);
        let known = |span: &Span| *span != ANY;
        let any = self.webs[web].members.iter();
        if any.clone().any(|&at| known(&self.spans[at])) {
            // 说得通的一串最多推这么多遍，多半两遍就完。
            for _ in 0..=any.len() {
                let mut changed = false;
                for link in links.iter().rev().chain(&links) {
                    let after = link.shift.after(self.spans[link.from]);
                    changed |= self.shrink(link.to, after);
                    let before = link.shift.before(self.spans[link.to]);
                    changed |= self.shrink(link.from, before);
                }
                if !changed {
                    break;
                }
            }
        }
        self.webs[web].links = links;
    }

    fn shrink(&mut self, at: usize, span: Span) -> bool {
        let old = self.spans[at];
        // 按年头算的可能差出几天，凑不到一起的不管它。
        self.spans[at] = old.common(span).unwrap_or(old);
        self.spans[at] != old
    }

    /// 对白、回忆里的只从别处推过来。自己写着日子、和推出来的对不上的，照自己写的。
    fn hear(&mut self, heard: &[Vec<Link>], anchored: &[bool]) {
        let mut done: Vec<bool> = anchored.iter().map(|anchored| !anchored).collect();
        let mut waiting: VecDeque<usize> = (0..done.len()).filter(|&at| done[at]).collect();
        let mut next = 0;
        loop {
            while let Some(from) = waiting.pop_front() {
                for &link in &heard[from] {
                    if std::mem::replace(&mut done[link.to], true) {
                        continue;
                    }
                    let after = link.shift.after(self.spans[from]);
                    if let Some(span) = self.spans[link.to].common(after) {
                        self.spans[link.to] = span;
                        self.hook(link.to, from, link);
                    }
                    waiting.push_back(link.to);
                }
            }
            // 剩下的互相从对方算起，从头一条起。
            let Some(at) = (next..done.len()).find(|&at| !done[at]) else {
                break;
            };
            next = at + 1;
            done[at] = true;
            waiting.push_back(at);
        }
    }

    fn detour(&mut self, nth: usize) {
        let web = &self.webs[nth];
        let mut forks = web.detours.clone();
        forks.sort_unstable();
        forks.dedup();
        let passes = forks.iter().take(MAX_DETOURS).map(|&fork| {
            let days = |later: bool| {
                let all = self.flood(web, &[(fork, 0)], later, 1);
                all.into_iter().map(|one| one.0).collect()
            };
            Pass {
                later: days(true),
                earlier: days(false),
            }
        });
        let passes = passes.collect();
        self.capped |= forks.len() > MAX_DETOURS;
        self.webs[nth].passes = passes;
    }

    /// 从给定的几处起推到整串：至少比其中一处晚多少（`later` 是假时：早多少），取最多的，和是从哪一处推的。
    /// 一天算 `unit`。
    fn flood(
        &self,
        web: &Web,
        starts: &[(usize, i64)],
        later: bool,
        unit: i64,
    ) -> Vec<(i64, usize)> {
        let nth = |at: usize| self.knot(at).nth;
        let mut most = vec![(NEVER, Reverse(usize::MAX)); web.members.len()];
        for &(at, days) in starts {
            most[nth(at)] = most[nth(at)].max((days, Reverse(at)));
        }
        let links: Vec<(usize, usize, i64, i64)> = web
            .links
            .iter()
            .map(|link| {
                let (ahead, back) = link.least();
                let (from, to) = (nth(link.from), nth(link.to));
                if later {
                    (from, to, ahead, back)
                } else {
                    (from, to, back, ahead)
                }
            })
            .collect();
        for _ in 0..=web.members.len() {
            let mut changed = false;
            for &(from, to, ahead, back) in links.iter().rev().chain(&links) {
                for (from, to, days) in [(from, to, ahead), (to, from, back)] {
                    let (reached, start) = most[from];
                    if reached > NEVER && days > NEVER {
                        let new = (reached + days * unit, start);
                        changed |= new > most[to];
                        most[to] = most[to].max(new);
                    }
                }
            }
            if !changed {
                break;
            }
        }
        most.into_iter().map(|one| (one.0, one.1.0)).collect()
    }

    /// 隔了整天数的几条是同一串日子；“三天后”前后差不到两天，两处都这么写就是同一天。
    fn meet(&mut self, web: usize) {
        let web = &self.webs[web];
        let mut fixed: HashMap<usize, Vec<(usize, i64)>> = HashMap::new();
        let mut narrow = Vec::new();
        for link in &web.links {
            let Span { from, to } = link.shift.days;
            if from == to {
                fixed.entry(link.from).or_default().push((link.to, from));
                fixed.entry(link.to).or_default().push((link.from, -from));
            } else if to - from <= 2 && link.shift.hours.is_none() {
                narrow.push((link, from, to));
            }
        }
        // 归在谁名下，比它晚几天。
        let mut under: HashMap<usize, (usize, i64)> = HashMap::new();
        for &start in &web.members {
            if under.contains_key(&start) {
                continue;
            }
            under.insert(start, (start, 0));
            let mut waiting = vec![start];
            while let Some(at) = waiting.pop() {
                let days = under[&at].1;
                for &(next, more) in fixed.get(&at).into_iter().flatten() {
                    under.entry(next).or_insert_with(|| {
                        waiting.push(next);
                        (start, days + more)
                    });
                }
            }
        }
        let mut since: BTreeMap<usize, (usize, i64, i64)> = BTreeMap::new();
        for (link, from, to) in narrow {
            let ((above, days), (own, less)) = (under[&link.from], under[&link.to]);
            let one = (above, days + from - less, days + to - less);
            let old = since.entry(own).or_insert(one);
            *old = one.min(*old);
        }
        // 和哪一条都说不准隔几天的，没有和它同一个时候的。
        let mut met: HashSet<usize> = since.values().map(|one| one.0).collect();
        met.extend(fixed.keys().map(|at| under[at].0));
        for &at in &web.members {
            let (own, days) = under[&at];
            let sure = met.contains(&own).then_some((own, 0, 0));
            let found = since.get(&own).copied().or(sure);
            self.moments[at] =
                found.map(|(above, from, to)| When::Since(above, from + days, to + days));
        }
    }

    /// 推得出的日子，没有边的那头很远。一头也没有的是 `None`。
    pub fn span(&self, at: usize) -> Option<Span> {
        let span = self.spans[at];
        (span.from > -OPEN / 2 || span.to < OPEN / 2).then_some(span)
    }

    /// 从哪个钟点到哪个钟点，两头都算：一处的结尾小于另一处的开头，就一定在它前面。
    pub fn hours(&self, at: usize) -> Span {
        let (span, hours) = (self.spans[at], self.hours[at]);
        Span {
            from: span.from * HOURS + hours.0,
            to: span.to * HOURS + hours.1 - 1,
        }
    }

    /// 两头都有的日子。
    pub fn closed(&self, at: usize) -> Option<Span> {
        Some(self.spans[at]).filter(|span| span.closed())
    }

    pub fn clock(&self, at: usize) -> Option<Clock> {
        self.clocks[at]
    }

    pub fn moment(&self, at: usize) -> Option<When> {
        self.moments[at]
    }

    /// 和哪些牵在一串上。
    pub fn web(&self, at: usize) -> Option<usize> {
        self.knots[at].map(|knot| knot.web)
    }

    /// 里面有两条牵在一串上，光看各自的日子不够。
    pub fn linked(&self, all: impl IntoIterator<Item = usize>) -> bool {
        let mut seen = HashSet::new();
        let mut webs = all.into_iter().filter_map(|at| self.web(at));
        webs.any(|web| !seen.insert(web))
    }

    /// `later` 至少比 `earlier` 晚几天。
    pub fn least(&self, earlier: usize, later: usize) -> Option<i64> {
        let (one, other) = (self.spans[earlier], self.spans[later]);
        let dated = one.to < OPEN / 2 && other.from > -OPEN / 2;
        let dated = if dated { other.from - one.to } else { NEVER };
        let days = dated.max(self.along(earlier, later));
        (days > NEVER).then_some(days)
    }

    /// 一定在前面。
    pub fn before(&self, one: usize, other: usize) -> bool {
        let days = self.least(one, other);
        let sooner = match (self.chains[one], self.chains[other]) {
            (Some(one), Some(other)) => one.0 == other.0 && one.1 < other.1,
            _ => false,
        };
        sooner || days.is_some_and(|days| self.margin(days, one, other) >= 0)
    }

    /// 写明了一先一后。
    pub fn apart(&self, one: usize, other: usize) -> bool {
        self.before(one, other) || self.before(other, one)
    }

    /// 说得上隔了多久，哪怕只有一头。
    pub fn near(&self, one: usize, other: usize) -> bool {
        self.least(one, other).is_some() || self.least(other, one).is_some()
    }

    /// 最少、最多隔多久都说得上。
    pub fn bounded(&self, one: usize, other: usize) -> bool {
        self.least(one, other).is_some() && self.least(other, one).is_some()
    }

    /// 后一条开头比前一条完的时候至少晚几个钟点。
    fn margin(&self, days: i64, earlier: usize, later: usize) -> i64 {
        days * HOURS + self.hours[later].0 - self.hours[earlier].1
    }

    /// 只顺着网走，至少隔几天。
    fn along(&self, earlier: usize, later: usize) -> i64 {
        let (Some(one), Some(other)) = (self.knots[earlier], self.knots[later]) else {
            return NEVER;
        };
        if one.web != other.web {
            return NEVER;
        }
        let fork = self.fork(earlier, later);
        let (up, down) = (one.up.since(fork.up), other.down.since(fork.down));
        let sum = |one: i64, other: i64| {
            if one > NEVER && other > NEVER {
                one + other
            } else {
                NEVER
            }
        };
        let passes = self.webs[one.web].passes.iter();
        let round = passes.map(|pass| sum(pass.earlier[one.nth], pass.later[other.nth]));
        round.fold(sum(up, down), i64::max)
    }

    /// 两条往上走，在哪里碰头。
    fn fork(&self, one: usize, other: usize) -> Knot {
        let (mut one, mut other) = (one, other);
        if self.knot(one).depth < self.knot(other).depth {
            (one, other) = (other, one);
        }
        let depth = self.knot(other).depth;
        while self.knot(one).depth > depth {
            let knot = self.knot(one);
            let far = self.knot(knot.jump).depth >= depth;
            one = if far { knot.jump } else { knot.parent };
        }
        while one != other {
            let (up, across) = (self.knot(one), self.knot(other));
            (one, other) = if up.jump == across.jump {
                (up.parent, across.parent)
            } else {
                (up.jump, across.jump)
            };
        }
        self.knot(one)
    }

    /// `ends` 里每一条，至少比 `starts` 里的哪一条晚最多（`later` 是假时：早最多）。
    /// 说不上隔多久的是 `None`。
    pub fn reach(&self, starts: &[usize], ends: &[usize], later: bool) -> Vec<Reach> {
        // 先看各自的日子：完得最早的那处，隔得最久。
        let edge = |at: usize, earlier: bool| {
            let (span, hours) = (self.spans[at], self.hours[at]);
            if earlier {
                (span.to < OPEN / 2).then_some(-(span.to * HOURS + hours.1))
            } else {
                (span.from > -OPEN / 2).then_some(span.from * HOURS + hours.0)
            }
        };
        let first = starts
            .iter()
            .filter_map(|&at| Some((edge(at, later)?, Reverse(at))))
            .max();
        let mut found: Vec<Reach> = ends
            .iter()
            .map(|&at| {
                let ((most, Reverse(start)), own) = (first?, edge(at, !later)?);
                Some((most + own, start))
            })
            .collect();
        let mut add = |nth: usize, hours: i64, start: usize| {
            let old = found[nth].map(|(hours, start)| (hours, Reverse(start)));
            if old.is_none_or(|old| (hours, Reverse(start)) > old) {
                found[nth] = Some((hours, start));
            }
        };
        // 隔着几个钟头的，拿一串里最靠边的那处来比。
        let sign = if later { 1 } else { -1 };
        let mut edges: HashMap<usize, (i64, usize)> = HashMap::new();
        for &at in starts {
            if let Some((first, hours)) = self.chains[at] {
                let one = (hours * sign, at);
                let edge = edges.entry(first).or_insert(one);
                *edge = one.min(*edge);
            }
        }
        for (nth, &at) in ends.iter().enumerate() {
            if let Some((first, hours)) = self.chains[at]
                && let Some(&(start_hours, start)) = edges.get(&first)
                && hours * sign > start_hours
            {
                add(nth, hours * sign - start_hours, start);
            }
        }
        // 再顺着网走。
        let mut webs: BTreeMap<usize, (Vec<usize>, Vec<usize>)> = BTreeMap::new();
        for &at in starts {
            if let Some(web) = self.web(at) {
                webs.entry(web).or_default().0.push(at);
            }
        }
        for (nth, &at) in ends.iter().enumerate() {
            if let Some(all) = self.web(at).and_then(|web| webs.get_mut(&web)) {
                all.1.push(nth);
            }
        }
        for (web, (starts, all)) in webs {
            let web = &self.webs[web];
            // 两两看比整串推一遍还慢的，整串推。
            if starts.len() * all.len() > 4 * web.members.len() {
                let hour = |at: usize, end: bool| {
                    let (from, to) = self.hours[at];
                    if end { -to } else { from }
                };
                let starts: Vec<(usize, i64)> =
                    starts.iter().map(|&at| (at, hour(at, later))).collect();
                let most = self.flood(web, &starts, later, HOURS);
                for nth in all {
                    let (hours, start) = most[self.knot(ends[nth]).nth];
                    if hours > NEVER {
                        add(nth, hours + hour(ends[nth], !later), start);
                    }
                }
                continue;
            }
            for nth in all {
                for &start in &starts {
                    let (one, other) = if later {
                        (start, ends[nth])
                    } else {
                        (ends[nth], start)
                    };
                    let days = self.along(one, other);
                    if start != ends[nth] && days > NEVER {
                        add(nth, self.margin(days, one, other), start);
                    }
                }
            }
        }
        found
    }

    /// `all` 里和 `others` 哪一条都说不上隔多久的。`others` 是空的，只算压根没有时间的。
    pub fn strays(&self, all: &[usize], others: &[usize]) -> Vec<usize> {
        if others.is_empty() {
            let lost = |at: &usize| self.span(*at).is_none() && self.web(*at).is_none();
            return all.iter().copied().filter(lost).collect();
        }
        let later = self.reach(others, all, true);
        let earlier = self.reach(others, all, false);
        let found = later.iter().zip(&earlier).zip(all);
        let found = found.filter(|((later, earlier), _)| later.is_none() && earlier.is_none());
        found.map(|(_, &at)| at).collect()
    }
}
