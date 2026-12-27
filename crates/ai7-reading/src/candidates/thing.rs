//! 物件与伤病：东西丢了、毁了还在用；残了又好了。
//!
//! 同一个人的同一样东西（同一处残疾）按书中时间排好，丢了以后、找回来以前又在用的，丢一回出一条。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::work::archive::Attribute;

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger},
    table::Table,
    time::{Span, Spans},
    words::has,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    /// 丢了、毁了；残了。
    Lost,
    /// 找回来、换了新的；治好了、装了假肢。
    Back,
    /// 还在用；完好。
    Held,
}

const LOST: &[&str] = &[
    "丢",
    "遗失",
    "失落",
    "失窃",
    "被偷",
    "被抢",
    "偷走",
    "抢走",
    "当掉",
    "当了",
    "典当",
    "卖掉",
    "卖了",
    "变卖",
    "送人",
    "送走",
    "转送",
    "转赠",
    "烧毁",
    "烧掉",
    "焚毁",
    "损毁",
    "毁了",
    "毁坏",
    "摔碎",
    "打碎",
    "砸碎",
    "碎了",
    "砸坏",
    "摔坏",
    "沉入",
    "沉没",
    "沉了",
    "折断",
    "断了",
    "没收",
    "扔了",
    "扔掉",
    "扔进",
    "撕碎",
    "撕毁",
    "报废",
    "不见了",
    "不知去向",
    "不翼而飞",
];
const BACK: &[&str] = &[
    "找回",
    "找到",
    "寻回",
    "赎回",
    "捡回",
    "拾回",
    "买回",
    "要回",
    "夺回",
    "还回",
    "归还",
    "失而复得",
    "修好",
    "补好",
    "修复",
    "复原",
    "重新",
    "另买",
    "又买",
    "新买",
    "新的",
    "又得",
    "仿",
    "复制",
    "赝",
    "同款",
    "一模一样",
    "备用",
];
/// 没真的丢，或者压根没有。
const NOT_SO: &[&str] = &[
    "没丢",
    "没有丢",
    "未丢",
    "别丢",
    "怕丢",
    "差点",
    "险些",
    "几乎",
    "以为",
    "想要",
    "要买",
    "想买",
    "没有",
    "从没",
    "从未",
    "缺",
];

const GONE: &[&str] = &[
    "截肢", "锯掉", "锯了", "砍掉", "砍断", "炸断", "炸没", "断臂", "独臂", "独眼", "失去", "没了",
];
const CRIPPLED: &[&str] = &[
    "失明", "瞎", "盲", "聋", "哑", "跛", "瘸", "残废", "残疾", "瘫",
];
const FALSE_ALARM: &[&str] = &[
    "暂时",
    "短暂",
    "一时",
    "险些",
    "差点",
    "几乎",
    "没有",
    "假装",
    "装",
    "色盲",
    "文盲",
    "盲目",
    "雪盲",
    "沙哑",
    "嘶哑",
    "嗓子哑",
];
const FALSE_LIMB: &[&str] = &["假肢", "义肢", "义眼", "假眼", "假手", "假腿", "木腿"];
const CURED: &[&str] = &["复明", "治好", "治愈", "手术", "助听器", "重见光明"];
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
    "痊愈",
    "康复",
    "恢复",
    "好了",
    "没事",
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

/// 哪一条、叫什么、怎么样了。
type Named = (usize, String, State);

/// 一样东西、一处身体的一串记录。
#[derive(Default)]
struct Track {
    narrated: Vec<(usize, State)>,
    told: Vec<(usize, State)>,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    // 东西先按叫法的末两个字归拢，再看里面有几样。
    let mut things: BTreeMap<(usize, String), Vec<Named>> = BTreeMap::new();
    let mut limbs: BTreeMap<(usize, usize, Side), Track> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(fact) = entry.fact() else {
            continue;
        };
        let text = format!("{} {}", fact.value, entry.said);
        match fact.attribute {
            Attribute::Possession => match possession(&fact.value, &entry.said) {
                Some((name, state)) => {
                    let head = name.chars().rev().take(2).collect();
                    things
                        .entry((entry.who[0], head))
                        .or_default()
                        .push((at, name, state));
                }
                None => ledger.skip(Rule::Thing, Reason::Value, at),
            },
            Attribute::Health => {
                for (part, side, state) in injury(&text) {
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
                        limbs.entry((entry.who[0], part, side)).or_default().add(
                            entry.narrated,
                            at,
                            state,
                        );
                    }
                }
            }
            _ => {}
        }
    }
    for ((_, head), facts) in things {
        // 有两样叫法不同的（金怀表、银怀表），只说“怀表”的不知道是哪一样，只和同样说法的比。
        let mut names: BTreeSet<&str> = facts.iter().map(|one| one.1.as_str()).collect();
        let plain: String = head.chars().rev().collect();
        names.remove(plain.as_str());
        let single = names.len() <= 1;
        let mut tracks: BTreeMap<&str, Track> = BTreeMap::new();
        for (at, name, state) in &facts {
            let name = if single { "" } else { name.as_str() };
            tracks
                .entry(name)
                .or_default()
                .add(table.entries[*at].narrated, *at, *state);
        }
        for track in tracks.values() {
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
}

fn follow(table: &Table, ledger: &mut Ledger, track: &Track) {
    let entries = &table.entries;
    let all = || track.narrated.iter().chain(&track.told);
    if all().all(|one| one.1 != State::Lost) {
        return;
    }
    let mut lines: BTreeMap<usize, Vec<(usize, State)>> = BTreeMap::new();
    let mut undated_back = false;
    for &(at, state) in &track.narrated {
        match entries[at].when.filter(|when| when.span.closed()) {
            Some(when) => lines.entry(when.line).or_default().push((at, state)),
            None => {
                undated_back |= state == State::Back;
                ledger.skip(Rule::Thing, entries[at].no_time(), at);
            }
        }
    }
    let kept: &[Kept] = if undated_back {
        &[Kept::PerhapsRecovered]
    } else {
        &[]
    };
    let name = |at: usize| format!("“{}”", entries[at].name());
    let mut used: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    let mut heard: Vec<(usize, usize)> = Vec::new();
    for (line, mut facts) in lines {
        let when = |at: usize| entries[at].when.filter(|when| when.line == line);
        let span = |at: usize| when(at).map_or(Span { from: 0, to: 0 }, |when| when.span);
        facts.sort_by_key(|&(at, _)| (span(at).from, span(at).to, at));
        let backs = Spans::new(
            facts
                .iter()
                .filter(|one| one.1 == State::Back)
                .map(|one| span(one.0))
                .collect(),
        );
        let returned = |lost: usize, held: usize| {
            backs.touch(Span {
                from: span(lost).from,
                to: span(held).to,
            })
        };
        // 每回丢了以后第一次说丢的那条。
        let mut lost: Option<usize> = None;
        let mut losses: Vec<usize> = Vec::new();
        for &(at, state) in &facts {
            match (state, lost) {
                (State::Lost, None) => {
                    lost = Some(at);
                    losses.push(at);
                }
                (State::Back, _) => lost = None,
                (State::Held, Some(loss)) if after(table, at, loss) && !returned(loss, at) => {
                    used.entry(loss).or_default().push(at);
                }
                _ => {}
            }
        }
        let held: Vec<usize> = facts
            .iter()
            .filter(|one| one.1 == State::Held)
            .map(|one| one.0)
            .collect();
        for &(at, state) in &track.told {
            if when(at).is_none() {
                continue;
            }
            match state {
                // 最近一回丢了以后，嘴里说还在用。
                State::Held => {
                    let before = losses.partition_point(|&loss| span(loss).to < span(at).from);
                    if let Some(&loss) = losses[..before].last()
                        && !returned(loss, at)
                    {
                        heard.push((at, loss));
                    }
                }
                // 嘴里说丢了，叙述里后来还在用。
                State::Lost => {
                    let next = held.partition_point(|&one| span(one).from <= span(at).to);
                    if let Some(&using) = held.get(next)
                        && !returned(at, using)
                    {
                        heard.push((at, using));
                    }
                }
                State::Back => {}
            }
        }
    }
    for (loss, items) in used {
        let names: Vec<String> = items.iter().map(|&at| name(at)).collect();
        ledger.hang(Draft {
            rule: Rule::Thing,
            tier: Tier::Narrated,
            // 键是丢的这一回，后面又添了几处在用都不变。
            key: entries[loss].tag.clone(),
            person: entries[loss].who.first().copied(),
            items,
            against: vec![loss],
            side: None,
            note: format!("按书中时间排，{}之后又有{}。", name(loss), names.join("、")),
            kept: kept.iter().copied().collect(),
        });
    }
    for (at, against) in heard {
        let note = format!("按书中时间排，{}和{}接不上。", name(at), name(against));
        ledger.hang_one(Rule::Thing, at, vec![against], None, note, kept);
    }
}

fn after(table: &Table, late: usize, early: usize) -> bool {
    matches!((table.entries[late].when, table.entries[early].when), (Some(late), Some(early)) if late.after(&early))
}

/// 说的是哪样东西，丢了、找回来了，还是在用。认不出是什么东西的是 `None`。
fn possession(value: &str, said: &str) -> Option<(String, State)> {
    let text = format!("{value} {said}");
    let state = if has(&text, NOT_SO) {
        // “没丢”就是还在；“想买”“没有”说不上有没有。
        if has(&text, &["没丢", "没有丢", "未丢"]) {
            State::Held
        } else {
            return None;
        }
    } else if has(&text, BACK) {
        State::Back
    } else if has(&text, LOST) {
        State::Lost
    } else {
        State::Held
    };
    named(said).map(|name| (name, state))
}

/// 东西前面的动词。
const HOLDING: &[&str] = &[
    "戴着", "拿着", "掏出", "取出", "佩着", "佩戴", "挂着", "揣着", "带着", "握着", "使用", "持有",
    "拥有", "随身", "用", "有", "戴", "拿",
];
/// 东西后面跟着这些，说的就是它怎么样了，不是它的叫法。
const THEN: &[&str] = &[
    "掉", "落", "沉", "被人", "被他", "被她", "被日", "给", "让", "不", "没", "早", "已", "又",
    "还", "在", "是", "看", "也", "仍", "一直", "放", "忘", "留",
];

/// 是什么东西。“父亲留下的那块怀表掉进江里丢了”只留“怀表”。
fn named(said: &str) -> Option<String> {
    let text = said.split([':', '|']).next()?;
    let mut name = text.rsplit('的').find(|part| !part.is_empty())?;
    loop {
        let before = name;
        name = name.trim_start_matches(|c| "了着过把将又还仍也在是".contains(c));
        for lead in HOLDING.iter().chain(LOST).chain(BACK) {
            name = name.strip_prefix(lead).unwrap_or(name);
        }
        if name == before {
            break;
        }
    }
    let bare =
        name.trim_start_matches(|c| "一两几那这块只把个件封支枝枚串条张本副顶对双".contains(c));
    let name = if bare.is_empty() { name } else { bare };
    let tails = THEN.iter().chain(LOST).chain(BACK);
    let end = tails.filter_map(|tail| name.find(tail).filter(|at| *at > 0));
    let name = &name[..end.min().unwrap_or(name.len())];
    // 再长就是一句话，不是一样东西的叫法。
    (1..=8)
        .contains(&name.chars().count())
        .then(|| name.to_owned())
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
        "瞎",
        "盲",
        "失明",
        "复明",
        "光明",
        "看得见",
        "看清",
        "看见",
    ],
    &["耳", "聋", "听"],
    &["哑", "开口", "说话"],
    &[
        "腿", "脚", "足", "膝", "跛", "瘸", "瘫", "健步", "飞奔", "奔跑",
    ],
    &["臂", "胳膊", "手", "肘"],
];

/// 说到哪几处身体、哪一边，残了、治好了，还是完好。会自己长好的伤不算残。
fn injury(text: &str) -> Vec<(usize, Side, State)> {
    let (gone, crippled) = (has(text, GONE), has(text, CRIPPLED));
    let state = if (gone || crippled) && has(text, FALSE_ALARM) {
        return Vec::new();
    } else if has(text, FALSE_LIMB) || has(text, CURED) {
        State::Back
    } else if gone || crippled {
        State::Lost
    } else if has(text, FIT) {
        State::Held
    } else {
        return Vec::new();
    };
    let side = match (text.contains('左'), text.contains('右')) {
        (true, false) => Side::Left,
        (false, true) => Side::Right,
        _ => Side::Either,
    };
    let parts = PARTS
        .iter()
        .enumerate()
        .filter(|(_, words)| has(text, words));
    parts.map(|(part, _)| (part, side, state)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn things_and_what_became_of_them() {
        let named = |value: &str| possession(value, value);
        for (value, state) in [
            ("怀表", State::Held),
            ("一块怀表", State::Held),
            ("戴着父亲留下的那块怀表", State::Held),
            ("怀表丢了", State::Lost),
            ("丢了怀表", State::Lost),
            ("怀表掉进江里丢了", State::Lost),
            ("父亲留下的怀表早就丢了", State::Lost),
            ("怀表找回来了", State::Back),
            ("怀表被人偷走了", State::Lost),
        ] {
            assert_eq!(named(value), Some(("怀表".into(), state)), "{value}");
        }
        for (value, state) in [
            ("把怀表当了换米", State::Lost),
            ("怀表其实没丢", State::Held),
        ] {
            assert_eq!(
                possession(value, "怀表"),
                Some(("怀表".into(), state)),
                "{value}"
            );
        }
        assert_eq!(named("没有怀表"), None);
        assert_eq!(named("想买一块怀表"), None);
    }

    #[test]
    fn lasting_injuries_only() {
        assert_eq!(injury("左腿截肢"), [(3, Side::Left, State::Lost)]);
        assert_eq!(injury("双目失明"), [(0, Side::Either, State::Lost)]);
        assert_eq!(injury("健步如飞"), [(3, Side::Either, State::Held)]);
        assert_eq!(injury("左腿装了假肢"), [(3, Side::Left, State::Back)]);
        for text in ["左腿骨折", "嗓子哑了", "短暂失明", "差点瞎了", "受了凉"] {
            assert!(injury(text).is_empty(), "{text}");
        }
    }
}
