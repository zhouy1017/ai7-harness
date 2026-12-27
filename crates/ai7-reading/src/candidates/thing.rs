//! 物件与伤病：东西丢了、毁了还在用；残了又好了。
//!
//! 同一个人的同一样东西（同一处残疾）按书中时间排好，丢了以后、找回来以前又在用的，丢一回出一条。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, HashMap},
};

use ai7_protocol::work::archive::{Attribute, Fact};

use super::{
    Kept, Reason, Rule, Tier,
    belongings::{Known, Said, plain_names, possession},
    ledger::{Draft, Ledger, Versus},
    table::{Table, written},
    time::{Span, Spans},
    timeline::Timeline,
    tuning::MAX_TOGETHER,
    words::{clauses, has, mentions, says},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum State {
    /// 丢了、毁了；残了。
    Lost,
    /// 找回来、换了新的；治好了、装了假肢。
    Back,
    /// 还在用；完好。
    Held,
}

/// 去掉了一部分，不会再长出来：伤口治好了也还是残的。
const GONE: &[&str] = &[
    "截肢", "截去", "截掉", "锯掉", "锯了", "砍掉", "砍断", "炸断", "炸没", "断臂", "独臂", "独眼",
];
const CRIPPLED: &[&str] = &[
    "失明", "瞎", "盲", "聋", "失聪", "哑", "失语", "跛", "瘸", "残", "瘫", "废了", "失去", "丧失",
    "没了",
];
/// 和伤残的话写在同一个分句里，就不是真残了。
const FALSE_ALARM: &[&str] = &[
    "暂时",
    "短暂",
    "一时",
    "险些",
    "差点",
    "几乎",
    "假装",
    "装作",
    "装瞎",
    "装聋",
    "装哑",
    "装瘸",
    "色盲",
    "文盲",
    "盲目",
    "雪盲",
    "沙哑",
    "嘶哑",
    "嗓子哑",
];
const FALSE_LIMB: &[&str] = &["假肢", "义肢", "义眼", "假眼", "假手", "假腿", "木腿"];
/// 治好了。光说动了手术的不知道治好没有。
const CURED: &[&str] = &[
    "复明",
    "治好",
    "治愈",
    "医好",
    "助听器",
    "重见光明",
    "手术成功",
    "手术很成功",
    "痊愈",
    "康复",
    "恢复",
    "好了",
];
/// “又看得见了”“重新站起来”：先前是残的，又好了。
const AGAIN: &[&str] = &["又", "重新", "再次", "终于", "总算", "渐渐", "慢慢", "逐渐"];
const FIT: &[&str] = &[
    "完好",
    "健全",
    "正常",
    "如常",
    "无恙",
    "灵便",
    "健步",
    "飞奔",
    "奔跑",
    "看得见",
    "看清",
    "看见",
    "听得见",
    "听清",
    "听见",
    "开口",
    "说话",
    "没事",
    "保住",
];
/// 两边都说到，又没说哪里不好，就是都还在。
const PAIRS: &[&str] = &[
    "双眼",
    "双目",
    "双耳",
    "双腿",
    "双脚",
    "双臂",
    "双手",
    "两条腿",
    "两只手",
];
/// 自己会好的伤病，用不着对。
const PASSING: &[&str] = &[
    "受凉",
    "着凉",
    "受了凉",
    "着了凉",
    "伤风",
    "感冒",
    "咳",
    "发烧",
    "发热",
    "高烧",
    "低烧",
    "退烧",
    "骨折",
    "扭伤",
    "崴",
    "擦伤",
    "划伤",
    "擦破",
    "划破",
    "轻伤",
    "皮外伤",
    "沙哑",
    "嘶哑",
    "嗓子哑",
    "头疼",
    "头痛",
    "头晕",
    "失眠",
    "中暑",
    "醉",
    "饿",
    "累",
    "疲",
    "怀孕",
    "有孕",
    "身孕",
];

/// 一样东西、一处身体的一串记录。
#[derive(Default)]
struct Track {
    narrated: Vec<(usize, State)>,
    told: Vec<(usize, State)>,
    /// 叙述里说治好了的。腿锯掉以后说的是伤口，不是腿又有了。
    healed: BTreeSet<usize>,
    /// 叙述里说锯掉了、炸没了的。
    gone: Vec<usize>,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    // 各人的东西，照叫法分开。
    let mut things: BTreeMap<usize, BTreeMap<String, Track>> = BTreeMap::new();
    let mut limbs: BTreeMap<(usize, usize, Side), Track> = BTreeMap::new();
    let mut people: HashMap<&str, usize> = HashMap::new();
    let mut names: BTreeMap<usize, Vec<(Said, &str)>> = BTreeMap::new();
    for entry in &table.entries {
        let Some(fact) = entry.fact() else {
            continue;
        };
        people.entry(&fact.subject).or_insert(entry.who[0]);
        if fact.attribute == Attribute::Possession {
            let said = Said {
                text: &fact.value,
                normalized: false,
            };
            let all = names.entry(entry.who[0]).or_default();
            let normalized = Some(said_of(fact)).filter(|said| said.normalized);
            let texts = [said].into_iter().chain(normalized);
            all.extend(texts.map(|said| (said, fact.subject.as_str())));
        }
    }
    let names: BTreeMap<usize, BTreeSet<String>> = names
        .into_iter()
        .map(|(who, texts)| (who, plain_names(texts.into_iter(), who, &people)))
        .collect();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(fact) = entry.fact() else {
            continue;
        };
        match fact.attribute {
            Attribute::Possession => {
                let who = entry.who[0];
                let known = Known {
                    own: &fact.subject,
                    who,
                    people: &people,
                    things: &names[&who],
                };
                let Some((name, state)) = possession(&fact.value, said_of(fact), &known) else {
                    ledger.skip(Rule::Thing, Reason::Value, at);
                    continue;
                };
                let track = things.entry(who).or_default().entry(name).or_default();
                track.add(entry.narrated, at, state);
            }
            Attribute::Health => {
                let Some(found) = injury(&fact.value, written(fact)) else {
                    ledger.skip(Rule::Thing, Reason::Value, at);
                    continue;
                };
                for (part, side, state, limb) in found {
                    // 说了哪一边的只和那一边比；没说哪边的完好、治好，两边都算。
                    let sides: &[Side] = match (side, state) {
                        (Side::Either, State::Held | State::Back) => {
                            &[Side::Left, Side::Right, Side::Either]
                        }
                        (Side::Left, _) => &[Side::Left],
                        (Side::Right, _) => &[Side::Right],
                        (Side::Either, State::Lost) => &[Side::Either],
                    };
                    for &side in sides {
                        let track = limbs.entry((entry.who[0], part, side)).or_default();
                        track.add(entry.narrated, at, state);
                        if entry.narrated {
                            match (state, limb) {
                                (State::Lost, true) => track.gone.push(at),
                                (State::Back, false) => {
                                    track.healed.insert(at);
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    for all in things.values() {
        let (tracks, unsure) = same_things(&table.times, all);
        for at in unsure {
            ledger.skip(Rule::Thing, Reason::Value, at);
        }
        for track in &tracks {
            follow(table, ledger, track);
        }
    }
    for track in limbs.values() {
        follow(table, ledger, track);
    }
}

impl Track {
    fn add(&mut self, narrated: bool, at: usize, state: State) {
        let list = if narrated {
            &mut self.narrated
        } else {
            &mut self.told
        };
        list.push((at, state));
    }

    /// 是这样的有哪几条。
    fn at(&self, state: State) -> impl Iterator<Item = usize> {
        let all = self.narrated.iter().chain(&self.told);
        all.filter(move |one| one.1 == state).map(|one| one.0)
    }
}

fn said_of(fact: &Fact) -> Said<'_> {
    let text = written(fact);
    Said {
        text,
        normalized: text != fact.value,
    }
}

/// 有一种短的叫法，叫得更长的那几样：最早什么时候丢的，最晚什么时候还在用，又有了的是哪几条。
#[derive(Default)]
struct Longer {
    lost: Option<i64>,
    held: Option<i64>,
    backs: Vec<(usize, State)>,
}

/// 一个人的几种叫法里，说的是同一样东西的并起来。另给出说不准是哪一样、又可能接不上的那几条。
///
/// 一种叫法是另一种的后半截（“怀表”和“金怀表”），只有这一样长的，就是同一样。有两样长的（又有“银怀表”），
/// 或者短的只有一个字（“枪”和“手枪”、“信”和“介绍信”），不知道是哪一样，只和同样说法的比。
fn same_things(times: &Timeline, all: &BTreeMap<String, Track>) -> (Vec<Track>, BTreeSet<usize>) {
    // 每种叫法的后半截里，也是一种叫法的，取最长的那个。
    let mut shorter: BTreeMap<&str, &str> = BTreeMap::new();
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for name in all.keys() {
        let mut ends = name.char_indices().skip(1).map(|one| &name[one.0..]);
        if let Some(short) = ends.find(|end| all.contains_key(*end)) {
            shorter.insert(name, short);
            *counts.entry(short).or_default() += 1;
        }
    }
    let same = |short: &str| counts[short] == 1 && short.chars().nth(1).is_some();
    let mut roots: BTreeMap<&str, &str> = BTreeMap::new();
    for name in all.keys() {
        let mut root = name.as_str();
        while let Some(short) = shorter.get(root).filter(|short| same(short)) {
            root = short;
        }
        roots.insert(name, root);
    }
    let mut tracks: BTreeMap<&str, Track> = BTreeMap::new();
    for (name, track) in all {
        let same = tracks.entry(roots[name.as_str()]).or_default();
        same.narrated.extend(&track.narrated);
        same.told.extend(&track.told);
    }
    let mut others: BTreeMap<&str, Longer> = BTreeMap::new();
    for (name, short) in shorter.iter().filter(|pair| !same(pair.1)) {
        let long = &tracks[roots[name]];
        let lost = long.at(State::Lost).map(|at| times.hours(at).from).min();
        let held = long.at(State::Held).map(|at| times.hours(at).to).max();
        let found = others.entry(roots[short]).or_default();
        found.lost = [found.lost, lost].into_iter().flatten().min();
        found.held = found.held.max(held);
        let backs = long.narrated.iter().filter(|one| one.1 == State::Back);
        found.backs.extend(backs);
    }
    let mut unsure = BTreeSet::new();
    for (name, long) in others {
        let short = tracks.entry(name).or_default();
        let after = |&at: &usize| long.lost.is_some_and(|lost| lost <= times.hours(at).to);
        let before = |&at: &usize| long.held.is_some_and(|held| times.hours(at).from <= held);
        unsure.extend(short.at(State::Held).filter(after));
        unsure.extend(short.at(State::Lost).filter(before));
        // “枪丢了”“买了一把手枪”以后，“掏出枪”就不奇怪。
        short.narrated.extend(long.backs);
    }
    (tracks.into_values().collect(), unsure)
}

/// 接不上的两处：丢了的，和丢了以后又在用的。
type Clash = (usize, usize);

/// 丢了以后、没找回来又在用的，每一处在用的（`by_use`），或者每一处丢了的，各给一对。
/// 写的是一段时间的，只要可能找回来过就不算。
///
/// 只看各自写着的日子，一遍扫完：一处在用的，拿在它以前丢完的里面丢得最晚的那处来比，
/// 中间隔得最短，别的比得出的它一定比得出；反过来也一样。
fn dated(times: &Timeline, [lost, backs, held]: [&[usize]; 3], by_use: bool) -> Vec<Clash> {
    let spans = |all: &[usize]| -> Vec<(Span, usize)> {
        let known = all.iter().filter(|&&at| times.span(at).is_some());
        known.map(|&at| (times.hours(at), at)).collect()
    };
    let (mut lost, mut held) = (spans(lost), spans(held));
    let backs = Spans::new(spans(backs));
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
            found.extend(
                loss.filter(|loss| missing(loss, used))
                    .map(|loss| (loss.1, used.1)),
            );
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
            found.extend(
                used.filter(|used| missing(loss, used))
                    .map(|used| (loss.1, used.1)),
            );
        }
    }
    found
}

/// 有“三天后”牵着的，两两照实际隔的时间比，接不上的全给出来。
/// 找回来的那处和两头都说不上先后的，不当成找回来过。
fn linked(times: &Timeline, [lost, backs, held]: [&[usize]; 3]) -> Vec<Clash> {
    // 每一处和每一回找回来：找回来的那回可不可能在中间，说不说得上隔了多久。
    let around = |all: &[usize], clear: &dyn Fn(usize, usize) -> bool| -> Vec<Vec<_>> {
        let one = |at: usize, back: usize| (!clear(at, back), times.near(at, back));
        let row = |&at: &usize| backs.iter().map(|&back| one(at, back)).collect();
        all.iter().map(row).collect()
    };
    let losses: Vec<Vec<(bool, bool)>> = around(lost, &|at, back| times.before(back, at));
    let uses: Vec<Vec<(bool, bool)>> = around(held, &|at, back| times.before(at, back));
    let mut found = Vec::new();
    for (&used, after) in held.iter().zip(&uses) {
        for (&loss, before) in lost.iter().zip(&losses) {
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

fn follow(table: &Table, ledger: &mut Ledger, track: &Track) {
    let times = &table.times;
    let all = || track.narrated.iter().chain(&track.told).map(|one| one.0);
    let of = |all: &[(usize, State)], state: State| -> Vec<usize> {
        let mut same: Vec<usize> = all
            .iter()
            .filter(|one| one.1 == state)
            .map(|one| one.0)
            .collect();
        same.sort_by_key(|&at| (times.hours(at).to, at));
        same
    };
    let lost = of(&track.narrated, State::Lost);
    let told_lost = of(&track.told, State::Lost);
    if lost.is_empty() && told_lost.is_empty() || track.narrated.is_empty() {
        return;
    }
    let mut together = times.linked(all());
    if together && all().count() > MAX_TOGETHER {
        ledger.unfinished.insert(Rule::Thing);
        together = false;
    }
    let first_gone = track.gone.iter().map(|&at| times.hours(at).to).min();
    let mut backs = of(&track.narrated, State::Back);
    backs.retain(|&back| {
        let after = if together {
            track.gone.iter().any(|&gone| times.before(gone, back))
        } else {
            first_gone.is_some_and(|gone| gone < times.hours(back).from)
        };
        !(after && track.healed.contains(&back))
    });
    let held = of(&track.narrated, State::Held);
    let told_held = of(&track.told, State::Held);
    let strays = strays(times, [&lost, &told_lost], &backs, [&held, &told_held]);
    for &at in &strays {
        ledger.skip(Rule::Thing, table.no_time(at), at);
    }
    let kept: &[Kept] = if backs.iter().any(|at| strays.contains(at)) {
        &[Kept::PerhapsRecovered]
    } else {
        &[]
    };
    // 每一处在用的（丢了的）只留头一对。
    let clashes = |lost: &[usize], held: &[usize], by_use: bool| -> BTreeMap<usize, usize> {
        let all = if together {
            linked(times, [lost, &backs, held])
        } else {
            dated(times, [lost, &backs, held], by_use)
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
        let name = |at: usize| format!("“{}”", table.entries[at].name());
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
    let entries = &table.entries;
    let names = |all: &[usize]| {
        let name = |&at: &usize| format!("“{}”", entries[at].name());
        all.iter().map(name).collect::<Vec<_>>().join("、")
    };
    ledger.hang(Draft {
        rule: Rule::Thing,
        tier: Tier::Narrated,
        // 键是丢的这一回，后面又添了几处在用都不变。
        key: entries[losses[0]].tag.clone(),
        person: entries[losses[0]].who.first().copied(),
        note: format!(
            "按书中时间排，{}之后又有{}。",
            names(&losses),
            names(&items)
        ),
        items,
        versus: vec![Versus {
            against: losses,
            side: vec![side],
        }],
        kept: kept.iter().copied().collect(),
    });
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Side {
    Left,
    Right,
    Either,
}

/// 眼、耳、口、腿、手。
const PARTS: [&[&str]; 5] = [
    &[
        "眼",
        "目",
        "视力",
        "瞎",
        "盲",
        "失明",
        "复明",
        "光明",
        "看得见",
        "看清",
        "看见",
    ],
    &["耳", "聋", "失聪", "听"],
    &["哑", "失语", "开口", "说话"],
    &[
        "腿", "脚", "足", "膝", "跛", "瘸", "瘫", "健步", "飞奔", "奔跑", "四肢",
    ],
    &["臂", "胳膊", "手", "肘", "四肢"],
];

/// 哪一处身体、哪一边、怎么样了，说的是不是手脚没了、装了假的。
type Hurt = (usize, Side, State, bool);

/// 说到哪几处身体、哪一边，残了、治好了，还是完好。会自己长好的伤不算残，是空的；认不出的是 `None`。
fn injury(value: &str, said: &str) -> Option<Vec<Hurt>> {
    let (state, limb) = match condition(value).or_else(|| condition(said))? {
        Condition::Passing => return Some(Vec::new()),
        Condition::Lasting(state, limb) => (state, limb),
    };
    // “动了手术”说的不是手。
    let text = format!("{value}，{said}").replace("手术", "");
    let side = match (text.contains('左'), text.contains('右')) {
        (true, false) => Side::Left,
        (false, true) => Side::Right,
        _ => Side::Either,
    };
    let parts = PARTS
        .iter()
        .enumerate()
        .filter(|(_, words)| has(&text, words));
    let found: Vec<_> = parts.map(|(part, _)| (part, side, state, limb)).collect();
    // “落下残疾”没说是哪里，比不了。
    (!found.is_empty()).then_some(found)
}

/// 一句话说的伤病是哪一种。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Condition {
    /// 过些日子自己会好，或者没真的伤着。
    Passing,
    /// 残了、好了；说的是不是手脚没了、装了假的。
    Lasting(State, bool),
}

fn condition(text: &str) -> Option<Condition> {
    use Condition::{Lasting, Passing};
    if says(text, FALSE_LIMB) == Some(true) {
        return Some(Lasting(State::Back, true));
    }
    let hurt = |text: &str| mentions(text, &[GONE, CRIPPLED]).iter().any(|one| one.yes);
    if clauses(text).any(|part| hurt(part) && has(part, FALSE_ALARM)) {
        return Some(Passing);
    }
    // “双目失明，不过是暂时的”：说不准。
    if hurt(text) && has(text, FALSE_ALARM) {
        return None;
    }
    let (gone, crippled) = (says(text, GONE), says(text, CRIPPLED));
    if gone == Some(true) || says(text, &["保住"]) == Some(false) {
        return Some(Lasting(State::Lost, true));
    }
    let fit = says(text, FIT) == Some(true);
    let cured = says(text, CURED) == Some(true) || fit && has(text, AGAIN);
    if cured && !crippled_again(text) {
        return Some(Lasting(State::Back, false));
    }
    if crippled == Some(true) {
        return Some(Lasting(State::Lost, false));
    }
    let both = has(text, PAIRS) && !has(text, &["不", "没", "无", "失"]);
    if gone.or(crippled) == Some(false) || fit || both {
        return Some(Lasting(State::Held, false));
    }
    has(text, PASSING).then_some(Passing)
}

/// “治好了，后来又瞎了”。“治好了失明的双眼”不是。
fn crippled_again(text: &str) -> bool {
    let said = mentions(text, &[CURED, CRIPPLED]);
    let Some([cured, hurt]) = said.last_chunk() else {
        return false;
    };
    let between = text.chars().take(hurt.at.0).skip(cured.at.1);
    let then = has(
        &between.collect::<String>(),
        &["又", "再", "还是", "最后", "终究", "后来", "却"],
    );
    (cured.list, hurt.list) == (0, 1) && cured.yes && hurt.yes && then
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lasting_injuries_only() {
        let injury = |text: &str| super::injury(text, text);
        for (text, part, side, state, limb) in [
            ("左腿截肢", 3, Side::Left, State::Lost, true),
            ("左腿做了截肢手术", 3, Side::Left, State::Lost, true),
            ("双目失明", 0, Side::Either, State::Lost, false),
            ("右腿治好了，后来又瘸了", 3, Side::Right, State::Lost, false),
            ("治好了失明的双眼", 0, Side::Either, State::Back, false),
            ("健步如飞", 3, Side::Either, State::Held, false),
            ("左腿装了假肢", 3, Side::Left, State::Back, true),
        ] {
            assert_eq!(
                injury(text),
                Some(vec![(part, side, state, limb)]),
                "{text}"
            );
        }
        for text in ["左腿骨折", "嗓子哑了", "短暂失明", "差点瞎了", "受了凉"] {
            assert_eq!(injury(text), Some(Vec::new()), "{text}");
        }
        for text in [
            "落下残疾",
            "左腿不中用",
            "眼睛看不见",
            "双腿没有知觉",
            "左眼动了手术",
            "双目失明，好在是暂时的",
        ] {
            assert_eq!(injury(text), None, "{text}");
        }
    }
}
