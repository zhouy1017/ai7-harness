//! 亲属辈分：同两个人的关系前后不同；几条关系连起来辈分对不上；长幼成环；同一个人有男有女。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, HashMap, VecDeque},
};

use ai7_protocol::work::norm::{Kin, Said, Sex};

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger, Versus},
    network::{Edge, find_loop},
    relation::{self, Fit, Group},
    table::Table,
    tuning::{MAX_KIN_STEPS, MAX_LOOPS},
};

/// 一条已经知道两头是谁的关系：`person` 是 `other` 的 `kin`。
#[derive(Clone, Copy)]
struct Tie {
    at: usize,
    person: usize,
    other: usize,
    kin: Kin,
}

/// 说到男女的一条记录。
#[derive(Clone, Copy)]
struct SexClaim {
    at: usize,
    male: bool,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut ties: Vec<Tie> = Vec::new();
    let mut told: Vec<Tie> = Vec::new();
    let mut sexes: BTreeMap<usize, Vec<SexClaim>> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(norm) = &entry.norm else {
            continue;
        };
        let person = entry.who[0];
        match &norm.said {
            Said::Called(Some(sex), _) => {
                sexes.entry(person).or_default().push(SexClaim {
                    at,
                    male: *sex == Sex::Male,
                });
            }
            Said::Kin(kin, _) => {
                let kin = *kin;
                match entry.other {
                    Some(other) if other != person => {
                        let list = if entry.narrated { &mut ties } else { &mut told };
                        list.push(Tie {
                            at,
                            person,
                            other,
                            kin,
                        });
                    }
                    _ => {
                        ledger.skip(Rule::Kin, Reason::NoOther, at);
                        if let Some(male) = relation::traits(kin).male {
                            sexes.entry(person).or_default().push(SexClaim { at, male });
                        }
                    }
                }
            }
            _ => {}
        }
    }
    let (settled, kept_ties) = pairs(table, ledger, &ties, &told);
    // 更正以前的旧亲属说法不再用来判男女。
    for tie in &kept_ties {
        let own = relation::traits(tie.kin);
        if let Some(male) = own.male {
            sexes
                .entry(tie.person)
                .or_default()
                .push(SexClaim { at: tie.at, male });
        }
        if let Some(male) = own.other_male {
            sexes
                .entry(tie.other)
                .or_default()
                .push(SexClaim { at: tie.at, male });
        }
    }
    let ties: Vec<Tie> = ties
        .into_iter()
        .filter(|tie| settled.contains(&tie.at))
        .collect();
    // 嘴里说的不进关系图，等叙述里的全连好了再拿来比。
    let active: BTreeSet<_> = kept_ties.iter().map(|tie| tie.at).collect();
    told.retain(|tie| active.contains(&tie.at) && !ledger.is_hung(Rule::Kin, tie.at));
    generations(table, ledger, &ties, &told);
    seniority(table, ledger, &ties, &told);
    for (person, mut claims) in sexes {
        claims.sort_by_key(|one| one.at);
        ledger.correct(
            Rule::Kin,
            &mut claims,
            |one| one.at,
            |old, new| old.male != new.male,
        );
        sex(table, ledger, person, &claims);
    }
}

/// 同两个人之间，从同一头写的同一种说法。
struct Form<'t> {
    tie: Tie,
    /// 各是哪几条，照稿中先后。
    all: Vec<usize>,
    tag: &'t str,
}

/// 说的是同两个人，不管从哪一头写的，合不合得上。
fn fit_ties(one: &Tie, other: &Tie) -> Fit {
    if one.person == other.person {
        relation::fit(one.kin, other.kin)
    } else {
        relation::answers(one.kin, other.kin)
    }
}

fn agree(one: &Tie, other: &Tie) -> bool {
    fit_ties(one, other) == Fit::Same
}

/// 两个人之间说过的几种关系。
#[derive(Default)]
struct Couple<'t> {
    forms: BTreeMap<(usize, Kin), Form<'t>>,
    told: Vec<Tie>,
    /// 书里自己更正过的，以最后一次更正为准。
    corrected: Option<Tie>,
}

impl<'t> Couple<'t> {
    fn add(&mut self, table: &'t Table, tie: &Tie) {
        let tag = table.entries[tie.at].tag.as_str();
        let form = self.forms.entry((tie.person, tie.kin)).or_insert(Form {
            tie: *tie,
            all: Vec::new(),
            tag,
        });
        form.all.push(tie.at);
        form.tag = form.tag.min(tag);
    }

    /// 有几条和这种说法合得上。
    fn support(&self, one: &Form) -> usize {
        let same = self.forms.values().filter(|two| agree(&one.tie, &two.tie));
        same.map(|two| two.all.len()).sum()
    }

    fn at_peace(&self) -> bool {
        let mut all = self.forms.values();
        all.all(|one| self.forms.values().all(|two| agree(&one.tie, &two.tie)))
    }
}

/// 同两个人的关系，合得上的最多的那种作参照。
/// 返回：没有被挂出来的叙述条目序号集合，和没被更正淘汰的全部亲属条目。
///
/// 一种一种往里添，和已经留下的哪一种合不上就挂出来。
/// 一样多时，看从没有争议的那些推出来的辈分合哪一种；还分不出，取指纹最小的。
fn pairs(
    table: &Table,
    ledger: &mut Ledger,
    ties: &[Tie],
    told: &[Tie],
) -> (BTreeSet<usize>, Vec<Tie>) {
    let both = |tie: &Tie| (tie.person.min(tie.other), tie.person.max(tie.other));
    let mut grouped: BTreeMap<(usize, usize), Vec<Tie>> = BTreeMap::new();
    for &tie in ties.iter().chain(told) {
        grouped.entry(both(&tie)).or_default().push(tie);
    }
    let mut couples: BTreeMap<(usize, usize), Couple> = BTreeMap::new();
    let mut active_ties = Vec::new();
    let mut kept_all = Vec::new();
    for (pair, mut all) in grouped {
        all.sort_by_key(|tie| tie.at);
        ledger.correct(
            Rule::Kin,
            &mut all,
            |tie| tie.at,
            |old, new| !agree(old, new),
        );
        let couple = couples.entry(pair).or_default();
        for tie in all {
            kept_all.push(tie);
            if table.entries[tie.at].narrated {
                if table.entries[tie.at].corrects() {
                    couple.corrected = Some(tie);
                }
                couple.add(table, &tie);
                active_ties.push(tie);
            } else {
                couple.told.push(tie);
            }
        }
    }
    let peaceful = |tie: &&Tie| couples[&both(tie)].at_peace();
    let mut tree = Tree::new(active_ties.iter().filter(peaceful));
    let mut settled = BTreeSet::new();
    for couple in couples.values() {
        let mut order: Vec<(bool, Reverse<usize>, bool, &Form)> = couple
            .forms
            .values()
            .map(|form| {
                let corrected = couple.corrected.as_ref();
                let first = corrected.is_some_and(|tie| form.all.contains(&tie.at));
                let support = Reverse(couple.support(form));
                (!first, support, tree.denies(&form.tie), form)
            })
            .collect();
        order.sort_by_key(|one| (one.0, one.1, one.2, one.3.tag));
        let mut kept: Vec<(Reverse<usize>, &Form)> = Vec::new();
        let mut hung: Vec<(usize, &Form, Fit, Option<Vec<usize>>)> = Vec::new();
        for (_, support, denied, form) in order {
            let Some(&(more, against)) = kept.iter().find(|one| !agree(&one.1.tie, &form.tie))
            else {
                kept.push((support, form));
                continue;
            };
            // 一样多，是靠别的几条推出来的辈分才分出来的，就拿那几条对照。
            let path = (denied && more == support).then(|| tree.path(&form.tie));
            let path = path.flatten();
            let fit = fit_ties(&form.tie, &against.tie);
            hung.extend(form.all.iter().map(|&at| (at, against, fit, path.clone())));
        }
        for tie in &couple.told {
            if let Some(one) = kept.iter().find(|one| !agree(&one.1.tie, tie)) {
                let fit = fit_ties(tie, &one.1.tie);
                hung.push((tie.at, one.1, fit, None));
            }
        }
        let all: Vec<usize> = kept.iter().flat_map(|one| &one.1.all).copied().collect();
        settled.extend(&all);
        let side = ledger.side(all);
        for (at, against, fit, path) in hung {
            if let Some(path) = path {
                broken(table, ledger, at, path, vec![side]);
                continue;
            }
            let first = against.all[0];
            let (note, kept_flags): (String, &[Kept]) = if fit == Fit::Loose {
                (
                    format!(
                        "同两个人的关系说法不同：{}和{}。也可能是换了个叫法，或跟着别人叫。",
                        table.entries[at].name(),
                        table.entries[first].name()
                    ),
                    &[Kept::PerhapsSame],
                )
            } else {
                (
                    format!(
                        "同两个人的关系有两种说法：{}和{}。",
                        table.entries[at].name(),
                        table.entries[first].name()
                    ),
                    &[],
                )
            };
            ledger.hang_one(Rule::Kin, at, vec![first], vec![side], note, kept_flags);
        }
    }
    (settled, kept_all)
}

/// 能定准差几辈的才拿来推别人；“长辈亲戚”“晚辈亲戚”只知道高低，不知道差几辈。
fn exact_up(kin: Kin) -> Option<i64> {
    match kin {
        Kin::OtherElder | Kin::OtherYounger => None,
        _ => Some(relation::traits(kin).up),
    }
}

/// 推出来高这么多辈，这种说法合不合得上。
fn allows_up(kin: Kin, up: i64) -> bool {
    match kin {
        Kin::OtherElder => up > 0,
        Kin::OtherYounger => up < 0,
        _ => relation::traits(kin).up == up,
    }
}

/// 谁比谁高几辈连起来算，后来的一条和前面连出来的对不上就出一条。
///
/// 只知高低不知差几辈的不拿来推别人，嘴里说的也不拿来推，只看和推出来的合不合。
fn generations(table: &Table, ledger: &mut Ledger, ties: &[Tie], told: &[Tie]) {
    let mut tree = Tree::new(ties.iter());
    for tie in ties.iter().chain(told) {
        if !tree.denies(tie) {
            continue;
        }
        match tree.path(tie) {
            Some(path) => broken(table, ledger, tie.at, path, Vec::new()),
            None => ledger.skip(Rule::Kin, Reason::TooFar, tie.at),
        }
    }
}

fn broken(table: &Table, ledger: &mut Ledger, item: usize, path: Vec<usize>, side: Vec<usize>) {
    let note = format!(
        "{}和这几条连起来辈分对不上：{}。",
        table.entries[item].name(),
        table.names(&path)
    );
    ledger.hang_one(Rule::Kin, item, path, side, note, &[]);
}

/// 几条关系连起来，各比谁高几辈。
struct Tree {
    roots: HashMap<usize, (usize, i64)>,
    forest: Forest,
}

impl Tree {
    fn new<'a>(ties: impl Iterator<Item = &'a Tie>) -> Self {
        let mut near: BTreeMap<usize, Vec<(usize, usize)>> = BTreeMap::new();
        let mut roots: HashMap<usize, (usize, i64)> = HashMap::new();
        for tie in ties {
            let Some(diff) = exact_up(tie.kin) else {
                continue;
            };
            let (one, up) = root(&mut roots, tie.person);
            let (other, down) = root(&mut roots, tie.other);
            if one != other {
                roots.insert(one, (other, diff + down - up));
                let mut link = |from: usize, to: usize| {
                    near.entry(from).or_default().push((to, tie.at));
                };
                link(tie.person, tie.other);
                link(tie.other, tie.person);
            }
        }
        Self {
            roots,
            forest: Forest::new(&near),
        }
    }

    /// 连得到一起，推出来的辈分却不是这么说的。
    fn denies(&mut self, tie: &Tie) -> bool {
        let (one, up) = root(&mut self.roots, tie.person);
        let (other, down) = root(&mut self.roots, tie.other);
        one == other && !allows_up(tie.kin, up - down)
    }

    fn path(&self, tie: &Tie) -> Option<Vec<usize>> {
        self.forest.path(tie.person, tie.other)
    }
}

/// 这个人归在谁名下，比他高几辈。
fn root(roots: &mut HashMap<usize, (usize, i64)>, person: usize) -> (usize, i64) {
    let mut steps = Vec::new();
    let (mut at, mut up) = (person, 0);
    while let Some(&(next, more)) = roots.get(&at) {
        steps.push((at, up));
        at = next;
        up += more;
    }
    // 走过的都直接归到最上面，下次一步就到。
    for (step, before) in steps {
        roots.insert(step, (at, up - before));
    }
    (at, up)
}

/// 连成的几棵树：每个人往上是谁、靠哪一条、在第几层。
struct Forest(HashMap<usize, (usize, usize, usize)>);

impl Forest {
    fn new(near: &BTreeMap<usize, Vec<(usize, usize)>>) -> Self {
        let mut above = HashMap::new();
        for &start in near.keys() {
            if above.contains_key(&start) {
                continue;
            }
            above.insert(start, (start, usize::MAX, 0));
            let mut waiting = VecDeque::from([(start, 0)]);
            while let Some((person, level)) = waiting.pop_front() {
                for &(next, tie) in &near[&person] {
                    above.entry(next).or_insert_with(|| {
                        waiting.push_back((next, level + 1));
                        (person, tie, level + 1)
                    });
                }
            }
        }
        Self(above)
    }

    /// 从一个人连到另一个人要经过哪几条关系。太远的不找了。
    fn path(&self, one: usize, other: usize) -> Option<Vec<usize>> {
        let (mut one, mut other) = (one, other);
        let mut found = Vec::new();
        while one != other {
            if found.len() == MAX_KIN_STEPS {
                return None;
            }
            // 哪个在下面就从哪个往上走一步。
            if self.0.get(&one)?.2 < self.0.get(&other)?.2 {
                (one, other) = (other, one);
            }
            let (next, tie, _) = self.0[&one];
            found.push(tie);
            one = next;
        }
        Some(found)
    }
}

/// 谁大、谁小、是哪一条说的。
fn elders(ledger: &Ledger, ties: &[Tie]) -> Vec<(usize, usize, usize)> {
    ties.iter()
        .filter(|tie| !ledger.is_hung(Rule::Kin, tie.at))
        // 只有亲兄弟姐妹、堂表兄弟姐妹说的是年纪大小；嫂子、姐夫、小叔子照配偶排，不排年纪。
        .filter_map(|tie| {
            let own = relation::traits(tie.kin);
            if !matches!(own.group, Group::Sibling | Group::Cousin) {
                return None;
            }
            match own.elder? {
                true => Some((tie.person, tie.other, tie.at)),
                false => Some((tie.other, tie.person, tie.at)),
            }
        })
        .collect()
}

/// 甲是乙的哥哥、乙是丙的哥哥、丙又是甲的哥哥。
fn seniority(table: &Table, ledger: &mut Ledger, ties: &[Tie], told: &[Tie]) {
    let mut near: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    let ordered = elders(ledger, ties);
    for (nth, &(elder, younger, _)) in ordered.iter().enumerate() {
        near.entry(elder).or_default().push(nth);
        near.entry(younger).or_default().push(nth);
    }
    let mut seen: HashMap<usize, usize> = HashMap::new();
    for &start in near.keys() {
        if seen.contains_key(&start) {
            continue;
        }
        seen.insert(start, 0);
        let mut waiting = VecDeque::from([start]);
        let mut used = BTreeSet::new();
        let mut count = 1;
        while let Some(person) = waiting.pop_front() {
            for &nth in &near[&person] {
                used.insert(nth);
                let (elder, younger, _) = ordered[nth];
                for next in [elder, younger] {
                    seen.entry(next).or_insert_with(|| {
                        waiting.push_back(next);
                        count += 1;
                        count - 1
                    });
                }
            }
        }
        // 大的出生早：至多比小的早到差一天。
        let mut edges: Vec<Edge<usize>> = used
            .iter()
            .map(|&nth| {
                let (elder, younger, at) = ordered[nth];
                Edge {
                    from: seen[&younger],
                    to: seen[&elder],
                    weight: -1,
                    why: at,
                }
            })
            .collect();
        let mut rounds = 0;
        while let Some(mut found) = find_loop(count, &edges) {
            if rounds == MAX_LOOPS {
                ledger.unfinished.insert(Rule::Kin);
                break;
            }
            rounds += 1;
            found.sort_by_key(|&at| &table.entries[at].tag);
            let Some(item) = found.pop() else {
                break;
            };
            edges.retain(|edge| edge.why != item);
            circle(table, ledger, item, found);
        }
    }
    // 嘴里说他大的，叙述连起来却是他小。
    let mut younger: BTreeMap<usize, Vec<(usize, usize)>> = BTreeMap::new();
    for (elder, small, at) in elders(ledger, ties) {
        younger.entry(elder).or_default().push((small, at));
    }
    let mut below: HashMap<usize, Below> = HashMap::new();
    for (elder, small, at) in elders(ledger, told) {
        let all = below
            .entry(small)
            .or_insert_with(|| Below::new(&younger, small));
        match all.path(elder) {
            Some(path) => circle(table, ledger, at, path),
            None if all.more => ledger.skip(Rule::Kin, Reason::TooFar, at),
            None => {}
        }
    }
}

fn circle(table: &Table, ledger: &mut Ledger, item: usize, rest: Vec<usize>) {
    let note = format!(
        "{}和这几条连起来，长幼转了一圈：{}。",
        table.entries[item].name(),
        table.names(&rest)
    );
    ledger.hang_one(Rule::Kin, item, rest, Vec::new(), note, &[]);
}

/// 比一个人小的有哪些，各是从谁、靠哪一条连过来的。
struct Below {
    from: HashMap<usize, (usize, usize)>,
    start: usize,
    /// 太远的没再往下找。
    more: bool,
}

impl Below {
    fn new(younger: &BTreeMap<usize, Vec<(usize, usize)>>, start: usize) -> Self {
        let mut from = HashMap::new();
        let mut waiting = VecDeque::from([(start, 0)]);
        let mut more = false;
        while let Some((person, steps)) = waiting.pop_front() {
            for &(next, at) in younger.get(&person).into_iter().flatten() {
                if next == start || from.contains_key(&next) {
                    continue;
                }
                if steps == MAX_KIN_STEPS {
                    more = true;
                    break;
                }
                from.insert(next, (person, at));
                waiting.push_back((next, steps + 1));
            }
        }
        Self { from, start, more }
    }

    fn path(&self, person: usize) -> Option<Vec<usize>> {
        let mut found = Vec::new();
        let mut person = person;
        while person != self.start {
            let &(next, at) = self.from.get(&person)?;
            found.push(at);
            person = next;
        }
        Some(found)
    }
}

/// 说男说女都有的，整个人出一条，少的那一边挂出来。更正过的那一边作参照。嘴里说的和叙述对。
fn sex(table: &Table, ledger: &mut Ledger, person: usize, claims: &[SexClaim]) {
    let (narrated, told): (Vec<SexClaim>, Vec<SexClaim>) = claims
        .iter()
        .copied()
        .partition(|one| table.entries[one.at].narrated);
    let of = |male: bool| -> Vec<usize> {
        narrated
            .iter()
            .filter(|one| one.male == male)
            .map(|one| one.at)
            .collect()
    };
    let tag = |all: &[usize]| all.iter().map(|&at| &table.entries[at].tag).min().cloned();
    let (men, women) = (of(true), of(false));
    if men.is_empty() || women.is_empty() {
        let known = !men.is_empty();
        let all = if known { men } else { women };
        let Some(&first) = all.first() else {
            return;
        };
        let side = ledger.side(all);
        for claim in told {
            if claim.male == known || ledger.is_hung(Rule::Kin, claim.at) {
                continue;
            }
            let note = format!(
                "同一个人有男有女：{}和{}。",
                table.entries[claim.at].name(),
                table.entries[first].name()
            );
            ledger.hang_one(Rule::Kin, claim.at, vec![first], vec![side], note, &[]);
        }
        return;
    }
    let corrected = narrated
        .iter()
        .rev()
        .find(|one| table.entries[one.at].corrects())
        .map(|one| one.male);
    let fewer = match corrected {
        Some(male) => !male,
        None => (men.len(), tag(&men)) < (women.len(), tag(&women)),
    };
    let (items, against) = if fewer { (men, women) } else { (women, men) };
    let name = |at: usize| {
        let entry = &table.entries[at];
        if entry.who.first() == Some(&person) {
            return Some(entry.mention.as_str());
        }
        match &entry.norm.as_ref()?.said {
            Said::Kin(_, other) if entry.other == Some(person) => Some(other.as_str()),
            _ => None,
        }
    };
    let name = narrated
        .iter()
        .filter_map(|one| name(one.at))
        .min()
        .unwrap_or_default();
    let note = format!(
        "同一个人有男有女：{}和{}。",
        table.entries[items[0]].name(),
        table.entries[against[0]].name()
    );
    let side = ledger.side(against.clone());
    ledger.hang(Draft {
        rule: Rule::Kin,
        tier: Tier::Narrated,
        key: format!("{name}|男女"),
        person: Some(person),
        items,
        versus: vec![Versus {
            against: vec![against[0]],
            side: vec![side],
        }],
        notes: vec![note],
        kept: BTreeSet::new(),
    });
}
