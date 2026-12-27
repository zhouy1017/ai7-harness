//! 生死：叙述里第一次写明死了，书中时间更晚的地方仍在场，整个人出一条，附全部位置。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
};

use ai7_protocol::work::archive::{Attribute, Fact};

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger},
    table::{Entry, Point, Table, What},
    time::{self, OPEN, Span},
    words::{has, mentions, says},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Dead,
    Alive,
    /// 书里自己交代了没死：假死、误传。
    Revealed,
    Unknown,
}

const REVEALED: &[&str] = &[
    "假死",
    "诈死",
    "装死",
    "误传",
    "死而复生",
    "复活",
    "还魂",
    "其实没死",
    "原来没死",
    "并没有死",
    "并没死",
    "并未死",
    "没有死成",
];
/// 人还活着。说“没能活着回来”“不在世”就是死了。
const LIVING: &[&str] = &[
    "死里逃生",
    "九死一生",
    "起死回生",
    "劫后余生",
    "幸免于死",
    "免于一死",
    "幸免",
    "活着",
    "还活",
    "健在",
    "在世",
    "在人世",
    "生还",
    "幸存",
    "脱险",
    "救活",
    "救过来",
    "救回来",
];
const UNSURE: &[&str] = &[
    "险些",
    "差点",
    "几乎",
    "未遂",
    "濒死",
    "垂死",
    "半死",
    "等死",
    "快死",
    "要死",
    "将死",
    "怕死",
    "不明",
    "未卜",
    "活不",
    "死去活来",
    "生不如死",
    "死活",
    "据说",
    "传说",
    "传闻",
    "以为",
    "可能",
    "疑似",
    "失踪",
    "想死",
    "寻死",
    "生死",
];
const DEAD: &[&str] = &[
    "死",
    "病死",
    "战死",
    "害死",
    "打死",
    "亡故",
    "身亡",
    "已亡",
    "逝",
    "去世",
    "过世",
    "辞世",
    "离世",
    "殁",
    "牺牲",
    "遇害",
    "断气",
    "断了气",
    "咽气",
    "咽了气",
    "撒手人寰",
    "遇难",
    "罹难",
    "不在了",
    "自尽",
    "自杀",
    "自缢",
    "就义",
    "殉",
    "圆寂",
    "身故",
    "病故",
    "已故",
    "毙命",
    "丧命",
    "送命",
    "丧生",
    "不在人世",
    "阵亡",
];
/// 说的是后事、是念起他，不是人还在。
const AFTERWARDS: &[&str] = &[
    "葬", "殡", "祭", "悼", "灵柩", "灵堂", "灵位", "守灵", "坟", "墓", "遗体", "遗像", "遗物",
    "遗嘱", "遗书", "遗志", "遗愿", "遗言", "遗孀", "遗孤", "遗产", "骨灰", "忌日", "周年", "尸",
    "棺", "冥", "魂", "托梦", "梦见", "追认", "追授", "纪念", "缅怀", "生前", "想起", "忆", "怀念",
    "提起", "谈起", "说起", "谈到", "说到", "提到",
];

/// 话里的日子是知道他已经死了的日子，不是死的那天。
const KNOWN_BY_THEN: &[&str] = &["已", "早", "得知", "知道", "听说", "传来", "发现", "不在"];
/// 事件说的就是死，或者死讯。
const NEWS: &[&str] = &[
    "之死", "死后", "死讯", "噩耗", "去世", "过世", "逝世", "病逝",
];

fn state(text: &str) -> State {
    if matches!(text, "生" | "活" | "alive") {
        return State::Alive;
    }
    if text == "dead" {
        return State::Dead;
    }
    let said = mentions(text, &[REVEALED, LIVING, DEAD]);
    if said.iter().any(|one| one.list == 0 && one.yes) {
        return State::Revealed;
    }
    if has(text, UNSURE) {
        // “差点死了，好在救活了”。
        let living = said.iter().any(|one| one.list == 1 && one.yes);
        return if living { State::Alive } else { State::Unknown };
    }
    // 说了几层的以最后一层为准：“活着的时候常来，去年病逝”。
    match said.iter().rev().find(|one| one.list > 0) {
        // “不是战死的”没说他活着。
        Some(one) if one.list == 2 && !one.yes && has(text, &["不是", "并非"]) => {
            State::Unknown
        }
        Some(one) if (one.list == 1) == one.yes => State::Alive,
        Some(_) => State::Dead,
        None if says(text, &["活"]) == Some(true) => State::Alive,
        None => State::Unknown,
    }
}

/// 一条说生死的事实说的是哪样。原话说得更全：规范值写“死”，原话可能是“差点死了”。
/// 两边一个说死、一个说活的，听谁的都可能错，先查归一。
fn said(entry: &Entry, fact: &Fact) -> Result<State, Reason> {
    let raw = state(&fact.value);
    if fact.normalized.is_none() {
        return Ok(raw);
    }
    match (raw, state(&entry.said)) {
        (State::Unknown, normal) if !has(&fact.value, UNSURE) => Ok(normal),
        (State::Alive, State::Dead) | (State::Dead, State::Alive) => Err(Reason::Mismatch),
        _ => Ok(raw),
    }
}

/// 一个人的几类记录，都照稿中先后。
#[derive(Default)]
struct Person {
    deaths: Vec<usize>,
    present: Vec<usize>,
    told_deaths: Vec<usize>,
    told_present: Vec<usize>,
    /// 叙述里交代没死的。
    revealed: Vec<usize>,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut people: BTreeMap<usize, Person> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let state = match entry.fact() {
            Some(fact) if fact.attribute == Attribute::Alive => match said(entry, fact) {
                Ok(State::Unknown) => Err(Reason::Value),
                other => other,
            },
            _ if in_person(entry) => Ok(State::Alive),
            _ => continue,
        };
        let state = match state {
            Ok(state) => state,
            Err(reason) => {
                ledger.skip(Rule::Life, reason, at);
                continue;
            }
        };
        for &who in &entry.who {
            let person = people.entry(who).or_default();
            let list = match (state, entry.narrated) {
                (State::Dead, true) => &mut person.deaths,
                (State::Dead, false) => &mut person.told_deaths,
                (State::Revealed, true) => &mut person.revealed,
                (_, true) => &mut person.present,
                // 嘴里说他没死，叙述却没有交代过，也是说他还在。
                (_, false) => &mut person.told_present,
            };
            list.push(at);
        }
    }
    for (&who, person) in &people {
        check_one(table, ledger, who, person);
    }
}

/// 不是说生死，但说明人还在：在哪里、伤病、知道了什么、参加了哪件事。
fn in_person(entry: &Entry) -> bool {
    match entry.what {
        What::Fact(fact) => {
            let present = matches!(
                fact.attribute,
                Attribute::Whereabouts | Attribute::Health | Attribute::Knowledge
            );
            present && !has(&fact.value, AFTERWARDS) && state(&fact.value) != State::Dead
        }
        What::Event(event) => !has(&event.gist, AFTERWARDS) && !has(&event.gist, NEWS),
    }
}

/// 叙述里交代过没死的。
struct Reveals {
    /// 每条时间线上：最晚的一处从什么时候起、最晚到什么时候止，有几处。
    lines: BTreeMap<usize, Latest>,
    count: usize,
}

struct Latest {
    begin: Point,
    end: Point,
    count: usize,
}

impl Reveals {
    fn new(table: &Table, revealed: &[usize]) -> Self {
        let mut lines: BTreeMap<usize, Latest> = BTreeMap::new();
        for when in revealed.iter().filter_map(|&at| table.entries[at].when) {
            let (begin, end) = (when.begin(), when.end());
            let line = lines.entry(when.line).or_insert(Latest {
                begin,
                end,
                count: 0,
            });
            line.begin = line.begin.max(begin);
            line.end = line.end.max(end);
            line.count += 1;
        }
        Self {
            lines,
            count: revealed.len(),
        }
    }

    /// 书中时间比这次死晚的时候交代了没死，这次死不算。写在第几章没有关系。
    fn undo(&self, death: &Entry) -> bool {
        death.when.is_some_and(|death| {
            let line = self.lines.get(&death.line);
            line.is_some_and(|line| death.end() <= line.begin)
        })
    }

    /// 有一处交代没写时间，或者写得粗，分不清是在这次死以前还是以后。
    fn doubt(&self, death: &Entry) -> bool {
        let known = death
            .when
            .and_then(|when| Some((when, self.lines.get(&when.line)?)));
        match known {
            Some((death, line)) => line.count < self.count || line.end > death.begin(),
            None => self.count > 0,
        }
    }
}

/// 这句话说的是哪天到哪天死的。话里写着日子的照日子；只知道什么时候写着他死了的，最晚死在那时候。
fn died(entry: &Entry) -> Option<Span> {
    let fact = entry.fact()?;
    let read = |text: &str| time::parse(text).ok()?.at;
    let stated = read(&fact.value).or_else(|| read(&entry.said));
    let by = |to| Span { from: -OPEN, to };
    match stated {
        // “1945年已经去世”“1945年得知”
        Some(span) if has(&fact.value, KNOWN_BY_THEN) => Some(by(span.to)),
        Some(span) => Some(span),
        None => {
            let when = entry.when.filter(|when| when.line == 0)?;
            Some(by(when.span.to))
        }
    }
}

fn check_one(table: &Table, ledger: &mut Ledger, who: usize, person: &Person) {
    let entries = &table.entries;
    let reveals = Reveals::new(table, &person.revealed);
    let real = |deaths: &[usize]| -> Vec<usize> {
        let real = |at: &usize| !reveals.undo(&entries[*at]);
        deaths.iter().copied().filter(real).collect()
    };
    let (deaths, told_deaths) = (real(&person.deaths), real(&person.told_deaths));
    let first = earliest(table, &deaths);
    if !deaths.is_empty() {
        let told = person.told_present.iter().chain(&told_deaths);
        for &at in deaths.iter().chain(&person.present).chain(told) {
            let line = entries[at].when.map(|when| when.line);
            if line.is_none_or(|line| !first.contains_key(&line)) {
                ledger.skip(Rule::Life, entries[at].no_time(), at);
            }
        }
    }
    // 死了以后还在的。
    let still = |present: &[usize]| -> Vec<usize> {
        let after = |at: &usize| {
            let when = entries[*at].when?;
            Some(when.after(&entries[*first.get(&when.line)?].when?))
        };
        let late = |at: &usize| after(at) == Some(true);
        present.iter().copied().filter(late).collect()
    };
    let mut items = still(&person.present);
    let mut against: Vec<usize> = Vec::new();
    // 两处写明的死期凑不到一起，也是死了以后又在。
    let spans: Vec<(usize, Span)> = deaths
        .iter()
        .filter_map(|&at| Some((at, died(&entries[at])?)))
        .collect();
    let early = spans.iter().min_by_key(|one| (one.1.to, one.0));
    let late = spans.iter().max_by_key(|one| (one.1.from, Reverse(one.0)));
    if let (Some(early), Some(late)) = (early, late)
        && !early.1.touches(late.1)
    {
        items.push(late.0);
        against.push(early.0);
    }
    let lines: BTreeSet<usize> = items
        .iter()
        .filter_map(|&at| Some(entries[at].when?.line))
        .collect();
    against.extend(lines.iter().filter_map(|line| first.get(line)));
    hang(
        table,
        ledger,
        who,
        Tier::Narrated,
        (&mut items, against),
        &reveals,
    );
    // 对白、回忆里的：叙述写他死了，嘴里说后来还在；嘴里说他死了，叙述写后来还在。
    let mut told = still(&person.told_present);
    let mut against: Vec<usize> = Vec::new();
    if !told.is_empty() {
        against.extend(first.values());
    }
    // 叙述里已经写他死了的，嘴里也说他死了，说的是一回事，不再出一条。
    let present = person.present.iter().copied();
    let present = present.filter(|at| items.binary_search(at).is_err());
    let mut later: BTreeMap<usize, Vec<(Point, usize)>> = BTreeMap::new();
    for (at, when) in present.filter_map(|at| Some((at, entries[at].when?))) {
        later.entry(when.line).or_default().push((when.begin(), at));
    }
    later.values_mut().for_each(|all| all.sort_unstable());
    for &death in &told_deaths {
        let alive = entries[death].when.and_then(|when| {
            let line = later.get(&when.line)?;
            line.get(line.partition_point(|one| one.0 < when.end()))
        });
        // 叙述里写着的死期和嘴里说的凑不到一起。
        let span = died(&entries[death]);
        let mut dates = [early, late].into_iter().flatten();
        let other = dates.find(|one| span.is_some_and(|span| !span.touches(one.1)));
        let found = alive.map(|one| one.1).into_iter();
        let found: Vec<usize> = found.chain(other.map(|one| one.0)).collect();
        if !found.is_empty() {
            told.push(death);
            against.extend(found);
        }
    }
    hang(
        table,
        ledger,
        who,
        Tier::Told,
        (&mut told, against),
        &reveals,
    );
}

/// 每条时间线上最早的一次死。
fn earliest(table: &Table, deaths: &[usize]) -> BTreeMap<usize, usize> {
    let mut first: BTreeMap<usize, usize> = BTreeMap::new();
    for &at in deaths {
        if let Some(when) = table.entries[at].when.filter(|when| when.span.closed()) {
            let end = |at: usize| table.entries[at].when.map(|when| when.end());
            let old = first.entry(when.line).or_insert(at);
            if end(at) < end(*old) {
                *old = at;
            }
        }
    }
    first
}

/// 一个人在一档里出一条。没有对不上的就不出。
fn hang(
    table: &Table,
    ledger: &mut Ledger,
    who: usize,
    tier: Tier,
    (items, mut against): (&mut Vec<usize>, Vec<usize>),
    reveals: &Reveals,
) {
    if items.is_empty() {
        return;
    }
    items.sort_unstable();
    against.retain(|at| items.binary_search(at).is_err());
    against.sort_unstable();
    against.dedup();
    let all = || items.iter().chain(&against).map(|&at| &table.entries[at]);
    let deaths = || {
        all().filter(|entry| {
            let fact = entry
                .fact()
                .filter(|fact| fact.attribute == Attribute::Alive);
            fact.is_some_and(|fact| said(entry, fact) == Ok(State::Dead))
        })
    };
    // 键只用写着死的那几条里的人名：在场的地方添多少处都不变。
    let key = deaths()
        .filter_map(|entry| Some(entry.fact()?.subject.clone()))
        .min()
        .unwrap_or_default();
    let names = |all: &[usize]| {
        let all: Vec<String> = all
            .iter()
            .map(|&at| format!("“{}”", table.entries[at].name()))
            .collect();
        all.join("、")
    };
    let note = format!(
        "按书中时间，生死接不上：{}；对照{}。",
        names(items),
        names(&against)
    );
    let mut kept = BTreeSet::new();
    if tier == Tier::Told {
        kept.insert(Kept::Told);
    }
    if deaths().any(|entry| reveals.doubt(entry)) {
        kept.insert(Kept::PerhapsNotDead);
    }
    ledger.hang(Draft {
        rule: Rule::Life,
        tier,
        key,
        person: Some(who),
        items: items.clone(),
        against,
        side: None,
        note,
        kept,
    });
}
