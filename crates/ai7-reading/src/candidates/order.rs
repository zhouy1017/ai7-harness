//! 日期先后：每条写着的日子、每句“三天后”是一条约束，连起来说不通的一个环出一条。

use std::collections::{BTreeSet, HashSet, VecDeque};

use super::{
    Reason, Rule,
    ledger::Ledger,
    network::{Edge, find_loop},
    table::{Table, listed},
    time::{OPEN, Reading, Shift, Span},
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
    let mut told_shifts: BTreeSet<(usize, usize)> = BTreeSet::new();
    for (at, from, _) in table.gaps() {
        usable[at] = true;
        if !table.entries[at].narrated {
            told_shifts.insert((at, from));
        }
    }
    let mut seen_told = HashSet::new();
    for (at, _) in told_shifts {
        if seen_told.insert(at)
            && let Ok(Reading::After(shift)) = table.entries[at].read
        {
            hearsay(table, ledger, at, shift);
        }
    }
    for (at, entry) in table.entries.iter().enumerate() {
        match entry.read {
            Err(Reason::NoTime) => {}
            Err(reason) => ledger.skip(Rule::Order, reason, at),
            Ok(reading) if reading.shift().is_some() => {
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
    let own = |at: usize| table.entries[at].read.ok().and_then(Reading::at);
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
    for &at in bunch {
        for &(from, shift) in &gaps[at] {
            let number = statements.len();
            statements.push(Statement {
                owner: at,
                since: Some(from),
                number,
                doubt: if shift.days.from == shift.days.to {
                    3
                } else if shift.days.to - shift.days.from <= 2 {
                    4
                } else {
                    5
                },
            });
            let (early, late) = (place[&from], place[&at]);
            edges.extend(bind(early, late, shift.days, (number, number)));
            // “次年”：前一件写着日子的，照年头算得更准。
            if let Some(span) = own(from).and_then(|span| shift.by_calendar(span)) {
                edges.extend(bind(0, late, span, (number, dated[early])));
            }
        }
    }
    let doubt = |number: usize| {
        let one = &statements[number];
        (one.doubt, table.entries[one.owner].tag.as_str(), number)
    };
    let mut rounds = 0;
    while let Some(found) = find_loop(bunch.len() + 1, &edges) {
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
    let quote = |at: usize| table.entries[at].name();
    let said = circle.iter().map(|one| {
        let time = table.entries[one.owner].time();
        match one.since {
            Some(since) => format!("{}写着“{time}”，从{}算起", quote(one.owner), quote(since)),
            None => format!("{}写着“{time}”", quote(one.owner)),
        }
    });
    let note = format!(
        "这几处的时间连起来说不通：{}。也可能是“从哪件事算起”认错了。",
        listed(said, "；")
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

/// 对白、回忆里从叙述里两件凑不到一起的事算起，直接拿来对。
fn hearsay(table: &Table, ledger: &mut Ledger, at: usize, shift: Shift) {
    let entry = &table.entries[at];
    let anchors: Vec<usize> = entry
        .since
        .iter()
        .copied()
        .filter(|&from| table.entries[from].narrated)
        .collect();
    if anchors.len() < 2 {
        return;
    }
    let max_diff = shift.days.to.saturating_sub(shift.days.from);
    let clash = |one: usize, other: usize| {
        let spans = match (table.times.span(one), table.times.span(other)) {
            (Some(a), Some(b)) => !shift.after(a).touches(shift.after(b)),
            _ => false,
        };
        let far = |a: usize, b: usize| table.times.least(a, b).is_some_and(|days| days > max_diff);
        spans || (shift.days.closed() && (far(one, other) || far(other, one)))
    };
    for (nth, &one) in anchors.iter().enumerate() {
        if let Some(&other) = anchors[nth + 1..].iter().find(|&&other| clash(one, other)) {
            let note = format!(
                "{}的时间，和从{}、{}算起的对不上。",
                entry.name(),
                table.entries[one].name(),
                table.entries[other].name()
            );
            ledger.hang_one(Rule::Order, at, vec![one, other], Vec::new(), note, &[]);
            return;
        }
    }
}
