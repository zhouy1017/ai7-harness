//! 日期先后：每条写着的日子、每句“三天后”是一条约束，连起来说不通的一个环出一条。

use std::collections::{BTreeSet, HashSet, VecDeque};

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger, Versus},
    network::{Edge, find_loop},
    table::Table,
    time::{OPEN, Shift, Span},
    tuning::{MAX_CUTS, MAX_LOOPS},
};

/// 一条约束：谁写的，写着日子，还是写着从哪一条算起隔了多久。
#[derive(Debug, Clone, Copy)]
struct Statement {
    owner: usize,
    since: Option<usize>,
    /// 写在第几个，照稿中先后。
    number: usize,
    /// 越大越不可靠：先看是不是“从哪儿算起”（最容易认错），再看写得有多宽。
    doubt: u8,
}

/// 一条边是哪两条约束合起来给的，只有一条时两个一样。
type Why = (usize, usize);

/// `later` 比 `earlier` 晚这么多天。没有边的那一头不建。
fn bind(earlier: usize, later: usize, span: Span, why: Why) -> impl Iterator<Item = Edge<Why>> {
    [(earlier, later, span.to), (later, earlier, -span.from)]
        .into_iter()
        .filter(|one| one.2 < OPEN / 2)
        .map(move |(from, to, weight)| Edge {
            from,
            to,
            weight,
            why,
        })
}

/// 连起来说不通的各处。
#[derive(Default)]
pub(super) struct Tangles {
    /// 每一圈是哪几条约束，最不可靠的在最前。
    circles: Vec<Vec<Statement>>,
    /// 不拿来推时间的几句：哪一条、从哪一条算起。
    pub loose: HashSet<(usize, usize)>,
    unfinished: bool,
}

/// 各条叙述从哪几条算起、隔了多久。
type Gaps = [Vec<(usize, Shift)>];

/// 把叙述里的日子和“三天后”连起来，找出说不通的各圈。每圈去掉最不可靠的一句，剩下的说得通。
pub(super) fn tangles(table: &Table) -> Tangles {
    let count = table.entries.len();
    let mut near: Vec<Vec<usize>> = vec![Vec::new(); count];
    let mut gaps: Vec<Vec<(usize, Shift)>> = vec![Vec::new(); count];
    for (at, from, shift) in table.gaps() {
        if table.entries[at].narrated {
            near[at].push(from);
            near[from].push(at);
            gaps[at].push((from, shift));
        }
    }
    let mut found = Tangles::default();
    let mut seen = vec![false; count];
    for start in 0..count {
        if seen[start] || near[start].is_empty() {
            continue;
        }
        // 从头一条起一层层往外排。只有一条约束连着的两串，互不相干，分开找。
        let mut bunch = Vec::new();
        let mut waiting = VecDeque::from([start]);
        seen[start] = true;
        while let Some(at) = waiting.pop_front() {
            bunch.push(at);
            for &next in &near[at] {
                if !seen[next] {
                    seen[next] = true;
                    waiting.push_back(next);
                }
            }
        }
        untangle(table, &bunch, &gaps, &mut found);
    }
    found
}

pub(super) fn check(table: &Table, tangles: &Tangles, ledger: &mut Ledger) {
    let mut usable = vec![false; table.entries.len()];
    for (at, from, shift) in table.gaps() {
        usable[at] = true;
        if !table.entries[at].narrated {
            hearsay(table, ledger, at, from, shift);
        }
    }
    for (at, entry) in table.entries.iter().enumerate() {
        match entry.read {
            Err(Reason::NoTime) => {}
            Err(reason) => ledger.skip(Rule::Order, reason, at),
            Ok(reading) if reading.shift.is_some() => {
                if entry.since.is_empty() {
                    ledger.skip(Rule::Order, Reason::NoAnchor, at);
                } else if !usable[at] {
                    ledger.skip(Rule::Order, Reason::Apart, at);
                }
            }
            Ok(_) => {}
        }
    }
    if tangles.unfinished {
        ledger.unfinished.insert(Rule::Order);
    }
    for circle in &tangles.circles {
        // 挂在最不可靠那条的名下；它已经挂过了，就挂在环上还没挂过的一条名下。
        let mut owners = circle.iter().map(|one| one.owner);
        let free = owners.find(|&owner| !ledger.is_hung(Rule::Order, owner));
        hang(table, ledger, free.unwrap_or(circle[0].owner), circle);
    }
}

fn untangle(table: &Table, bunch: &[usize], gaps: &Gaps, tangles: &mut Tangles) {
    let mut place = std::collections::HashMap::new();
    for (at, &member) in bunch.iter().enumerate() {
        // 0 是所有日子的原点。
        place.insert(member, at + 1);
    }
    let mut statements: Vec<Statement> = Vec::new();
    let mut edges: Vec<Edge<Why>> = Vec::new();
    let own = |at: usize| table.entries[at].read.ok().and_then(|reading| reading.at);
    let mut dated = vec![usize::MAX; bunch.len() + 1];
    for &at in bunch {
        if let Some(span) = own(at) {
            let wide = [0, 31, 366]
                .iter()
                .filter(|days| span.to - span.from > **days)
                .count();
            let number = statements.len();
            dated[place[&at]] = number;
            statements.push(Statement {
                owner: at,
                since: None,
                number,
                doubt: wide as u8,
            });
            edges.extend(bind(0, place[&at], span, (number, number)));
        }
    }
    // 只隔着一句“三天后”、两头又都写着日子的，先单独看：两处原文就说得清，不绕到别处去。
    let mut short: VecDeque<Vec<Why>> = VecDeque::new();
    for &at in bunch {
        for &(from, shift) in &gaps[at] {
            let number = statements.len();
            statements.push(Statement {
                owner: at,
                since: Some(from),
                number,
                doubt: if shift.days.to - shift.days.from <= 2 {
                    4
                } else {
                    5
                },
            });
            let (early, late) = (place[&from], place[&at]);
            let mut around: Vec<Edge<Why>> =
                bind(early, late, shift.days, (number, number)).collect();
            // “次年”：前一件写着日子的，照年头算得更准。
            if let Some(span) = own(from).and_then(|span| shift.by_calendar(span)) {
                around.extend(bind(0, late, span, (number, dated[early])));
            }
            edges.extend(&around);
            for (end, at) in [(early, from), (late, at)] {
                let written = own(at).map(|span| bind(0, end, span, (dated[end], dated[end])));
                around.extend(written.into_iter().flatten());
            }
            for edge in &mut around {
                let near = |node: usize| match node {
                    0 => 0,
                    node if node == early => 1,
                    _ => 2,
                };
                (edge.from, edge.to) = (near(edge.from), near(edge.to));
            }
            short.extend(find_loop(3, &around));
        }
    }
    let doubt = |number: usize| {
        let one = &statements[number];
        (one.doubt, table.entries[one.owner].tag.as_str(), number)
    };
    let mut rounds = 0;
    while let Some(found) = short
        .pop_front()
        .or_else(|| find_loop(bunch.len() + 1, &edges))
    {
        // 到了顶的不再出候选，剩下的接着去掉，免得整串的时间都不能用。
        tangles.unfinished |= rounds == MAX_LOOPS;
        if rounds == MAX_CUTS {
            let rest = statements
                .iter()
                .filter_map(|one| Some((one.owner, one.since?)));
            tangles.loose.extend(rest);
            break;
        }
        let circle: BTreeSet<usize> = found.iter().flat_map(|why| [why.0, why.1]).collect();
        let mut ranked: Vec<usize> = circle.into_iter().collect();
        ranked.sort_by_key(|&number| std::cmp::Reverse(doubt(number)));
        let worst = ranked[0];
        edges.retain(|edge| edge.why.0 != worst && edge.why.1 != worst);
        let one = &statements[worst];
        tangles
            .loose
            .extend(one.since.map(|since| (one.owner, since)));
        if rounds < MAX_LOOPS {
            let circle = ranked.iter().map(|&number| statements[number]);
            tangles.circles.push(circle.collect());
        }
        rounds += 1;
    }
}

fn hang(table: &Table, ledger: &mut Ledger, item: usize, circle: &[Statement]) {
    let mut circle = circle.to_vec();
    circle.sort_by_key(|one| one.number);
    let mut others: BTreeSet<usize> = circle
        .iter()
        .flat_map(|one| [Some(one.owner), one.since])
        .flatten()
        .collect();
    others.remove(&item);
    let quote = |at: usize| format!("“{}”", table.entries[at].name());
    let said: Vec<String> = circle
        .iter()
        .map(|one| {
            let time = table.entries[one.owner].time();
            match one.since {
                Some(since) => format!("{}写着“{time}”，从{}算起", quote(one.owner), quote(since)),
                None => format!("{}写着“{time}”", quote(one.owner)),
            }
        })
        .collect();
    let note = format!(
        "这几处的时间连起来说不通：{}。也可能是“从哪件事算起”认错了。",
        said.join("；")
    );
    ledger.hang_one(
        Rule::Order,
        item,
        others.into_iter().collect(),
        Vec::new(),
        note,
        &[],
    );
}

/// 对白、回忆里又写了日子、又说了从叙述里哪件事算起的，直接拿来对。
fn hearsay(table: &Table, ledger: &mut Ledger, at: usize, from: usize, shift: Shift) {
    let entry = &table.entries[at];
    let anchor = &table.entries[from];
    let own = entry.read.ok().and_then(|reading| reading.at);
    if let (Some(own), Some(when)) = (own, table.times.span(from))
        && anchor.narrated
        && !own.touches(shift.after(when, true))
    {
        let note = format!(
            "“{}”的时间，和从“{}”算起的对不上。",
            entry.name(),
            anchor.name()
        );
        ledger.hang(Draft {
            rule: Rule::Order,
            tier: Tier::Told,
            key: entry.tag.clone(),
            person: entry.who.first().copied(),
            items: vec![at],
            versus: vec![Versus {
                against: vec![from],
                ..Versus::default()
            }],
            note,
            kept: BTreeSet::from([Kept::Told]),
        });
    }
}
