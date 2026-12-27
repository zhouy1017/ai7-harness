//! 生死：叙述里第一次写明死了，书中时间更晚的地方仍在场，整个人出一条，附全部位置。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::work::archive::Attribute;

use super::{
    Kept, Rule, Tier,
    ledger::{Draft, Ledger},
    table::{Entry, Table, What},
    time::{self, Span},
    words::has,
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
const NOT_DEAD: &[&str] = &[
    "没死",
    "没有死",
    "未死",
    "不死",
    "死里逃生",
    "活着",
    "还活",
    "健在",
    "在世",
    "生还",
    "幸存",
    "脱险",
    "救活",
];
const UNSURE: &[&str] = &[
    "险些", "差点", "几乎", "未遂", "濒死", "垂死", "半死", "等死", "快死", "要死", "将死", "怕死",
    "不明", "未卜", "据说", "传说", "传闻", "以为", "可能", "疑似", "失踪", "想死", "寻死", "生死",
];
const DEAD: &[&str] = &[
    "死",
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
    "咽气",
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

/// 事件说的就是死，或者死讯。
const NEWS: &[&str] = &[
    "之死", "死后", "死讯", "噩耗", "去世", "过世", "逝世", "病逝",
];

fn state(text: &str) -> State {
    if has(text, REVEALED) {
        State::Revealed
    } else if has(text, NOT_DEAD) || matches!(text, "生" | "活" | "alive") {
        State::Alive
    } else if has(text, UNSURE) {
        State::Unknown
    } else if has(text, DEAD) || text == "dead" {
        State::Dead
    } else if text.contains('活') {
        State::Alive
    } else {
        State::Unknown
    }
}

/// 一个人的几类记录，都照稿中先后。
#[derive(Default)]
struct Person {
    deaths: Vec<usize>,
    present: Vec<usize>,
    told_deaths: Vec<usize>,
    told_present: Vec<usize>,
    /// 最后一次交代没死是在哪一条。
    revealed: Option<usize>,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut people: BTreeMap<usize, Person> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let state = match entry.fact() {
            Some(fact) if fact.attribute == Attribute::Alive => {
                // 原话说得更全：规范值写“死”，原话可能是“差点死了”。
                match state(&fact.value) {
                    State::Unknown if fact.normalized.is_some() && !has(&fact.value, UNSURE) => {
                        state(&entry.said)
                    }
                    state => state,
                }
            }
            _ if in_person(entry) => State::Alive,
            _ => continue,
        };
        if state == State::Unknown {
            ledger.skip(Rule::Life, super::Reason::Value, at);
        }
        for &who in &entry.who {
            let person = people.entry(who).or_default();
            match (state, entry.narrated) {
                (State::Dead, true) => person.deaths.push(at),
                (State::Dead, false) => person.told_deaths.push(at),
                (State::Alive, true) => person.present.push(at),
                (State::Alive, false) => person.told_present.push(at),
                (State::Revealed, true) => person.revealed = Some(at),
                (State::Revealed | State::Unknown, _) => {}
            }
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

fn check_one(table: &Table, ledger: &mut Ledger, who: usize, person: &Person) {
    let entries = &table.entries;
    // 后来交代了没死的，前面写的“死了”不算。
    let real = |deaths: &[usize]| -> Vec<usize> {
        deaths
            .iter()
            .copied()
            .filter(|&at| person.revealed.is_none_or(|revealed| at > revealed))
            .collect()
    };
    let deaths = real(&person.deaths);
    let first = earliest(table, &deaths);
    if !deaths.is_empty() {
        for &at in deaths.iter().chain(&person.present) {
            let line = entries[at].when.map(|when| when.line);
            if line.is_none_or(|line| !first.contains_key(&line)) {
                ledger.skip(Rule::Life, entries[at].no_time(), at);
            }
        }
    }
    let still = |present: &[usize]| -> Vec<usize> {
        let after = |at: &usize| {
            let when = entries[*at].when?;
            Some(when.after(&entries[*first.get(&when.line)?].when?))
        };
        present
            .iter()
            .copied()
            .filter(|at| after(at) == Some(true))
            .collect()
    };
    let mut items = still(&person.present);
    let mut against: Vec<usize> = Vec::new();
    // 两处写明的死期凑不到一起，也是死了以后又在。
    let dated = |at: usize| -> Option<Span> { time::parse(&entries[at].fact()?.value).ok()?.at };
    let spans: Vec<(usize, Span)> = deaths
        .iter()
        .filter_map(|&at| Some((at, dated(at)?)))
        .collect();
    if let (Some(early), Some(late)) = (
        spans.iter().min_by_key(|one| (one.1.to, one.0)),
        spans
            .iter()
            .max_by_key(|one| (one.1.from, std::cmp::Reverse(one.0))),
    ) && !early.1.touches(late.1)
    {
        items.push(late.0);
        against.push(early.0);
    }
    if !items.is_empty() {
        let lines: BTreeSet<usize> = items
            .iter()
            .filter_map(|&at| Some(entries[at].when?.line))
            .collect();
        against.extend(lines.iter().filter_map(|line| first.get(line)));
        items.sort_unstable();
        against.retain(|at| items.binary_search(at).is_err());
        against.sort_unstable();
        against.dedup();
        hang(table, ledger, who, Tier::Narrated, items.clone(), against);
    }
    let accused = items;
    // 对白、回忆里的：叙述写他死了，嘴里说后来还在；嘴里说他死了，叙述写后来还在。
    let mut items = still(&person.told_present);
    let mut against = first.values().copied().collect::<Vec<_>>();
    if items.is_empty() {
        against.clear();
    }
    let heard = earliest(table, &real(&person.told_deaths));
    for (line, &death) in &heard {
        let dead = entries[death].when;
        let alive = person.present.iter().copied().find(|&at| {
            let when = entries[at].when.filter(|when| when.line == *line);
            let after = matches!((when, dead), (Some(when), Some(dead)) if when.after(&dead));
            // 叙述里已经写他死了的，嘴里也说他死了，说的是一回事，不再出一条。
            after && accused.binary_search(&at).is_err()
        });
        if let Some(alive) = alive {
            items.push(death);
            against.push(alive);
        }
    }
    if !items.is_empty() {
        hang(table, ledger, who, Tier::Told, items, against);
    }
}

/// 每条时间线上最早的一次死。
fn earliest(table: &Table, deaths: &[usize]) -> BTreeMap<usize, usize> {
    let mut first: BTreeMap<usize, usize> = BTreeMap::new();
    for &at in deaths {
        if let Some(when) = table.entries[at].when.filter(|when| when.span.closed()) {
            let end = |at: usize| {
                table.entries[at]
                    .when
                    .map(|when| (when.span.to, when.clock.map(|clock| clock.1)))
            };
            let old = first.entry(when.line).or_insert(at);
            if end(at) < end(*old) {
                *old = at;
            }
        }
    }
    first
}

fn hang(
    table: &Table,
    ledger: &mut Ledger,
    who: usize,
    tier: Tier,
    items: Vec<usize>,
    against: Vec<usize>,
) {
    // 键只用写着死的那几条里的人名：在场的地方添多少处都不变。
    let deaths = items
        .iter()
        .chain(&against)
        .map(|&at| &table.entries[at])
        .filter_map(|entry| {
            entry.fact().filter(|fact| {
                fact.attribute == Attribute::Alive && state(&fact.value) != State::Alive
            })
        });
    let key = deaths
        .map(|fact| fact.subject.clone())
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
        "一头写着已经死了，另一头时间更晚、人却还在：{}；对照{}。",
        names(&items),
        names(&against)
    );
    let kept = if tier == Tier::Told {
        BTreeSet::from([Kept::Told])
    } else {
        BTreeSet::new()
    };
    ledger.hang(Draft {
        rule: Rule::Life,
        tier,
        key,
        person: Some(who),
        items,
        against,
        side: None,
        note,
        kept,
    });
}
