//! 生死：叙述里第一次写明死了，书中时间更晚的地方仍在场，整个人出一条，附全部位置。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
};

use ai7_protocol::work::archive::{Attribute, Fact};

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger, Versus},
    presence::{self, Presence},
    table::{Entry, Table, What, written},
    time::{self, OPEN, Span},
    timeline::{Reach, Timeline},
    words::{clauses, has, mentions},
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
    "抢救过来",
    "抢救回来",
    "抢救成功",
    "挽救过来",
    "挽救回来",
    "活下来",
    "活了下来",
    "保住性命",
    "保住了命",
    "捡回一条命",
    "挺过来",
];
/// 说得不准：差点、可能、快要。
pub(super) const UNSURE: &[&str] = &[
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
    "死期",
    "临死",
];
pub(super) const DEAD: &[&str] = &[
    "死",
    "抢救无效",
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
/// 话里的日子是知道他已经死了的日子，不是死的那天。
const KNOWN_BY_THEN: &[&str] = &["已", "早", "得知", "知道", "听说", "传来", "发现", "不在"];
/// 有这些字，又说没死，就是书里自己交代了：“原来没死”“当年没死，被人救起”。
const REVEALING: &[&str] = &[
    "原来",
    "其实",
    "实际",
    "当年",
    "当初",
    "当时",
    "那年",
    "那回",
    "那次",
    "真的死",
    "真死",
    "报错",
    "弄错",
    "搞错",
];
/// 死讯靠不住，死的不是他。
const FALSE_NEWS: &[(&[&str], &[&str])] = &[
    (
        &["死讯", "噩耗", "死亡", "阵亡"],
        &["假", "误报", "有误", "错", "不实", "不确"],
    ),
    (
        &["死的是", "死的不是", "死的却是", "死的竟是"],
        &[
            "替身",
            "别人",
            "旁人",
            "另有其人",
            "另一个",
            "冒名",
            "死的不是",
        ],
    ),
];

/// “死讯是假的”“死的是替身”。“死的不是别人”是说就是他。
fn false_news(clause: &str) -> bool {
    // “去世的消息是假的”
    let news = has(clause, &["消息", "传闻"]) && !mentions(clause, &[DEAD]).is_empty();
    let known = |one: &(&[&str], &[&str])| has(clause, one.0) && has(clause, one.1);
    let known = FALSE_NEWS.iter().any(known) || news && has(clause, FALSE_NEWS[0].1);
    known && !has(clause, &["不是别人", "不是旁人"])
}

fn state(text: &str) -> State {
    if matches!(text, "生" | "活" | "alive") {
        return State::Alive;
    }
    if text == "dead" {
        return State::Dead;
    }
    // “誓死不降”“死守阵地”“昏死过去”说的不是死了。
    let text = &presence::plain(text);
    if clauses(text).any(false_news) {
        // “死讯有误，其实是第二年病死的”
        let rest: Vec<&str> = clauses(text).filter(|part| !false_news(part)).collect();
        return match state(&rest.join("，")) {
            State::Dead => State::Dead,
            _ => State::Revealed,
        };
    }
    let mut said = mentions(text, &[REVEALED, LIVING, DEAD]);
    // “没几个活着回来的”“没见他活着回来”：不知道说的是不是他，不当他活着。
    said.retain(|one| one.list != 1 || !one.vague);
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
        Some(one) if one.list == 2 && !one.yes && has(text, REVEALING) => State::Revealed,
        Some(one) if (one.list == 1) == one.yes => State::Alive,
        Some(_) => State::Dead,
        None if mentions(text, &[&["活"]])
            .iter()
            .any(|one| one.yes && !one.vague) =>
        {
            State::Alive
        }
        None => State::Unknown,
    }
}

/// 一条说生死的事实说的是哪样。原话说得更全：规范值写“死”，原话可能是“差点死了”。
/// 两边一个说死、一个说活的，听谁的都可能错，先查归一。
fn said(fact: &Fact) -> Result<State, Reason> {
    let raw = state(&fact.value);
    if fact.normalized.is_none() {
        return Ok(raw);
    }
    match (raw, state(written(fact))) {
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
    /// 叙述里只说他活着、没死，没说明前面写的死是怎么回事。
    living: Vec<usize>,
    /// 看不出他在不在场的。
    unsure: Vec<usize>,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut people: BTreeMap<usize, Person> = BTreeMap::new();
    let mut names: BTreeMap<usize, BTreeSet<&str>> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(fact) = entry.fact() else {
            continue;
        };
        names.entry(entry.who[0]).or_default().insert(&fact.subject);
        if fact.attribute != Attribute::Alive {
            continue;
        }
        let state = match said(fact) {
            Ok(State::Unknown) => Err(Reason::Value),
            other => other,
        };
        let state = match state {
            Ok(state) => state,
            Err(reason) => {
                ledger.skip(Rule::Life, reason, at);
                continue;
            }
        };
        let person = people.entry(entry.who[0]).or_default();
        let list = match (state, entry.narrated) {
            (State::Dead, true) => &mut person.deaths,
            (State::Dead, false) => &mut person.told_deaths,
            (State::Revealed, true) => &mut person.revealed,
            (_, true) => {
                person.living.push(at);
                &mut person.present
            }
            // 嘴里说他没死，叙述却没有交代过，也是说他还在。
            (_, false) => &mut person.told_present,
        };
        list.push(at);
    }
    // 没写过他死了的，在不在场都不用看。
    people.retain(|_, person| !person.deaths.is_empty() || !person.told_deaths.is_empty());
    for (at, entry) in table.entries.iter().enumerate() {
        for who in &entry.who {
            let Some(person) = people.get_mut(who) else {
                continue;
            };
            let names = names.get(who).into_iter().flatten();
            let list = match present(entry, names.copied().collect()) {
                Some(Presence::Here) if entry.narrated => &mut person.present,
                Some(Presence::Here) => &mut person.told_present,
                Some(Presence::Unsure) => &mut person.unsure,
                _ => continue,
            };
            list.push(at);
        }
    }
    for (&who, person) in &mut people {
        person.present.sort_unstable();
        person.told_present.sort_unstable();
        check_one(table, ledger, who, person);
    }
}

/// 不是说生死，但说明人还在：在哪里、伤病、知道了什么、参加了哪件事。和这些不相干的是 `None`。
fn present(entry: &Entry, names: Vec<&str>) -> Option<Presence> {
    match entry.what {
        What::Fact(fact) => match fact.attribute {
            Attribute::Whereabouts => Some(presence::at_place(&fact.value, &names)),
            Attribute::Health => Some(presence::in_health(&fact.value, &names)),
            Attribute::Knowledge => Some(presence::in_mind(&fact.value, &names)),
            _ => None,
        },
        What::Event(event) => Some(presence::at_event(&event.gist, &names, entry.who.len())),
    }
}

/// 这句话说的是哪天到哪天死的。话里写着日子的照日子；只知道什么时候写着他死了的，最晚死在那时候。
fn died(table: &Table, at: usize) -> Option<Span> {
    let entry = &table.entries[at];
    let fact = entry.fact()?;
    let read = |text: &str| time::parse(text).ok()?.at;
    let stated = read(&fact.value).or_else(|| read(written(fact)));
    let by = |to| Span { from: -OPEN, to };
    match stated {
        // “1945年已经去世”“1945年得知”
        Some(span) if has(&fact.value, KNOWN_BY_THEN) => Some(by(span.to)),
        Some(span) => Some(span),
        None => Some(by(table.times.closed(at)?.to)),
    }
}

/// `ends` 里比 `starts` 里哪一处晚的，和是哪一处。
fn after(times: &Timeline, starts: &[usize], ends: &[usize]) -> Vec<(usize, usize)> {
    let reached = times.reach(starts, ends, true);
    let late = ends.iter().zip(reached);
    late.filter_map(|(&at, reach)| Some((at, reach.filter(|one| one.0 >= 0)?.1)))
        .collect()
}

fn check_one(table: &Table, ledger: &mut Ledger, who: usize, person: &Person) {
    let times = &table.times;
    // 书中时间比这次死晚的时候交代了没死，这次死不算。写在第几章没有关系。
    let real = |deaths: &[usize]| -> Vec<usize> {
        let undone = times.reach(&person.revealed, deaths, false);
        let real = |one: &(&usize, Reach)| one.1.is_none_or(|reach| reach.0 < 0);
        let all = deaths.iter().zip(undone).filter(real);
        all.map(|one| *one.0).collect()
    };
    let (deaths, told_deaths) = (real(&person.deaths), real(&person.told_deaths));
    for &at in &person.unsure {
        if deaths.iter().any(|&death| !times.before(at, death)) {
            ledger.skip(Rule::Life, Reason::Value, at);
        }
    }
    if !deaths.is_empty() {
        let mut others = person.present.clone();
        others.extend(&person.told_present);
        for (all, others) in [
            (&deaths, &others),
            (&others, &deaths),
            (&told_deaths, &person.present),
        ] {
            for at in times.strays(all, others) {
                ledger.skip(Rule::Life, table.no_time(at), at);
            }
        }
    }
    // 死了以后还在的。
    let still = after(times, &deaths, &person.present);
    let mut items: Vec<usize> = still.iter().map(|one| one.0).collect();
    let mut against: Vec<usize> = still.iter().map(|one| one.1).collect();
    // 两处写明的死期凑不到一起，也是死了以后又在。
    let spans: Vec<(usize, Span)> = deaths
        .iter()
        .filter_map(|&at| Some((at, died(table, at)?)))
        .collect();
    let early = spans.iter().min_by_key(|one| (one.1.to, one.0));
    let late = spans.iter().max_by_key(|one| (one.1.from, Reverse(one.0)));
    if let (Some(early), Some(late)) = (early, late)
        && !early.1.touches(late.1)
    {
        items.push(late.0);
        against.push(early.0);
    }
    items.sort_unstable();
    let versus = &[(against, &deaths[..])];
    let narrated = items.clone();
    hang(
        table,
        ledger,
        (who, person),
        Tier::Narrated,
        narrated,
        versus,
    );
    // 对白、回忆里的：叙述写他死了，嘴里说后来还在；嘴里说他死了，叙述写后来还在。
    let still = after(times, &deaths, &person.told_present);
    let mut told: Vec<usize> = still.iter().map(|one| one.0).collect();
    let mut against: Vec<usize> = still.iter().map(|one| one.1).collect();
    let mut living: Vec<usize> = Vec::new();
    // 叙述里已经写他死了的，嘴里也说他死了，说的是一回事，不再出一条。
    let present = person.present.iter().copied();
    let present: Vec<usize> = present
        .filter(|at| items.binary_search(at).is_err())
        .collect();
    let alive = times.reach(&present, &told_deaths, false);
    for (&death, alive) in told_deaths.iter().zip(alive) {
        // 叙述里写着的死期和嘴里说的凑不到一起。
        let span = died(table, death);
        let mut dates = [early, late].into_iter().flatten();
        let other = dates.find(|one| span.is_some_and(|span| !span.touches(one.1)));
        let alive = alive.filter(|alive| alive.0 >= 0).map(|alive| alive.1);
        if alive.is_some() || other.is_some() {
            told.push(death);
            living.extend(alive);
            against.extend(other.map(|one| one.0));
        }
    }
    let versus = &[(against, &deaths[..]), (living, &person.present)];
    hang(table, ledger, (who, person), Tier::Told, told, versus);
}

/// 一个人在一档里出一条。没有对不上的就不出。`versus` 是拿哪几条对照，和同样说他死了、说他还在的全部几条。
fn hang(
    table: &Table,
    ledger: &mut Ledger,
    (who, person): (usize, &Person),
    tier: Tier,
    mut items: Vec<usize>,
    versus: &[(Vec<usize>, &[usize])],
) {
    if items.is_empty() {
        return;
    }
    items.sort_unstable();
    let all: BTreeSet<usize> = versus.iter().flat_map(|one| &one.0).copied().collect();
    let other = |at: &usize| items.binary_search(at).is_err();
    let against: Vec<usize> = all.into_iter().filter(other).collect();
    let all = items.iter().chain(&against).copied();
    let deaths = all.filter(|&at| {
        let entry = &table.entries[at];
        let fact = entry
            .fact()
            .filter(|fact| fact.attribute == Attribute::Alive);
        fact.is_some_and(|fact| said(fact) == Ok(State::Dead))
    });
    let deaths: Vec<usize> = deaths.collect();
    // 键只用写着死的那几条里的人名：在场的地方添多少处都不变。
    let key = deaths
        .iter()
        .filter_map(|&at| Some(table.entries[at].fact()?.subject.clone()))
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
        names(&items),
        names(&against)
    );
    let mut kept = BTreeSet::new();
    if tier == Tier::Told {
        kept.insert(Kept::Told);
    }
    // 有一处交代没写时间，或者写得粗，分不清是在这次死以前还是以后；或者死了以后又说他没死，没说是怎么回事。
    let mut alive = person.revealed.iter().chain(&person.living);
    if alive.any(|&at| deaths.iter().any(|&death| !table.times.before(at, death))) {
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
        note,
        kept,
    });
}
