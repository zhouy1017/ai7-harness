//! 物件与伤病：东西丢了、毁了还在用；残了又好了。
//!
//! 同一个人的同一样东西（同一处残疾）按书中时间排好，丢了以后、找回来以前又在用的，丢一回出一条。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::work::archive::Attribute;

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger},
    table::{Table, When},
    time::{Span, Spans},
    words::{has, mentions, says},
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
    "沉到",
    "沉进",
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
    "被没收",
    "下落不明",
    "没了",
    "不在了",
];
/// 回来了、修好了。说“没找回来”“修不好了”就是还丢着、还坏着。
const RECOVERED: &[&str] = &[
    "找回",
    "找到",
    "找着",
    "寻回",
    "寻到",
    "追回",
    "讨回",
    "赎回",
    "捡回",
    "拾回",
    "取回",
    "捞回",
    "捞上",
    "捞起",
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
];
/// 又有了一样的，不是原来那一样。
const ANOTHER: &[&str] = &[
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
/// 没真的丢，或者还没有。
const NOT_SO: &[&str] = &[
    "别丢", "怕丢", "差点", "险些", "几乎", "以为", "想要", "要买", "想买", "缺",
];
/// 手里有。“没带”“没有”说不上是丢了，还是压根没有。
const HAVING: &[&str] = &[
    "有", "带", "戴", "拿", "用", "佩", "挂", "揣", "见", "买", "在身",
];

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
];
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
                let Some(found) = injury(&fact.value, &entry.said) else {
                    ledger.skip(Rule::Thing, Reason::Value, at);
                    continue;
                };
                for (part, side, state) in found {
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

/// 一条时间线上丢过几回：两次“丢了”中间没有找回来的，说的是同一回。
struct Losses {
    /// 各是哪一条、什么时候、哪一回，照丢完的时候先后排。
    all: Vec<(usize, When, usize)>,
    /// 到这里为止，丢得最晚的是第几条。
    latest: Vec<usize>,
    backs: Spans,
}

impl Losses {
    fn new(lost: Vec<(usize, When)>, backs: Vec<(Span, usize)>) -> Self {
        let mut ends: Vec<i64> = backs.iter().map(|one| one.0.to).collect();
        ends.sort_unstable();
        let mut all: Vec<(usize, When, usize)> = lost
            .into_iter()
            .map(|(at, when)| {
                let nth = ends.partition_point(|&end| end < when.span.from);
                (at, when, nth)
            })
            .collect();
        all.sort_by_key(|one| (one.1.end(), one.0));
        let mut last = 0;
        let latest = (0..all.len()).map(|nth| {
            if all[nth].1.span.from > all[last].1.span.from {
                last = nth;
            }
            last
        });
        Self {
            latest: latest.collect(),
            all,
            backs: Spans::new(backs),
        }
    }

    /// 丢了以后、找回来以前。写的是一段时间的，只要可能找回来过就不算。
    fn missing(&self, lost: &When, used: &When) -> bool {
        lost.end() <= used.begin() && !self.returned(lost, used)
    }

    fn returned(&self, lost: &When, used: &When) -> bool {
        let between = Span {
            from: lost.span.from,
            to: used.span.to,
        };
        self.backs.touch(between).is_some()
    }

    /// 这时候还在用，是和哪一回接不上。
    ///
    /// 写得粗的、写得细的都算：只要有一处能说清丢在前面、中间又没有找回来，就接不上。
    /// 在它以前丢完的里面，丢得最晚的那处中间隔得最短，别的比得出的它一定比得出。
    fn against(&self, used: &When) -> Option<usize> {
        let before = self.all.partition_point(|one| one.1.end() <= used.begin());
        let (_, lost, nth) = &self.all[self.latest[before.checked_sub(1)?]];
        (!self.returned(lost, used)).then_some(*nth)
    }

    /// 每一回写了几处，头一处是最早丢完的。
    fn spells(&self) -> BTreeMap<usize, Vec<usize>> {
        let mut spells: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for &(at, _, nth) in &self.all {
            spells.entry(nth).or_default().push(at);
        }
        spells
    }
}

fn follow(table: &Table, ledger: &mut Ledger, track: &Track) {
    let entries = &table.entries;
    let all = || track.narrated.iter().chain(&track.told);
    if all().all(|one| one.1 != State::Lost) {
        return;
    }
    let mut lines: BTreeMap<usize, Vec<(usize, State, When)>> = BTreeMap::new();
    let mut undated_back = false;
    for &(at, state) in &track.narrated {
        match entries[at].when.filter(|when| when.span.closed()) {
            Some(when) => lines.entry(when.line).or_default().push((at, state, when)),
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
    let mut told: BTreeMap<usize, Vec<(usize, State, When)>> = BTreeMap::new();
    for &(at, state) in &track.told {
        let when = entries[at].when.filter(|when| when.span.closed());
        match when.filter(|when| lines.contains_key(&when.line)) {
            Some(when) => told.entry(when.line).or_default().push((at, state, when)),
            None if track.narrated.is_empty() => {}
            None => ledger.skip(Rule::Thing, entries[at].no_time(), at),
        }
    }
    for (line, facts) in lines {
        let of = |state: State| -> Vec<(usize, When)> {
            let same = facts.iter().filter(move |one| one.1 == state);
            same.map(|one| (one.0, one.2)).collect()
        };
        let backs = of(State::Back)
            .iter()
            .map(|one| (one.1.span, one.0))
            .collect();
        let losses = Losses::new(of(State::Lost), backs);
        // 一回写过几处的都算参照那一边：重算时换了哪一处打头，也认得出是同一回。
        let spells: BTreeMap<usize, (usize, Option<usize>)> = losses
            .spells()
            .into_iter()
            .map(|(nth, all)| (nth, (all[0], ledger.side(all))))
            .collect();
        let mut used: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        let mut held = of(State::Held);
        for (at, when) in &held {
            if let Some(nth) = losses.against(when) {
                used.entry(nth).or_default().push(*at);
            }
        }
        for (nth, items) in used {
            hang(table, ledger, items, spells[&nth], kept);
        }
        // 嘴里说丢了的，和叙述里后来在用的比：用完得最早的那处中间隔得最短。
        held.sort_by_key(|one| (one.1.begin(), one.0));
        let mut soonest: Vec<usize> = (0..held.len()).collect();
        for nth in (1..held.len()).rev() {
            let next = soonest[nth];
            if held[next].1.span.to < held[nth - 1].1.span.to {
                soonest[nth - 1] = next;
            }
        }
        for &(at, state, when) in told.get(&line).into_iter().flatten() {
            let against = match state {
                State::Held => losses.against(&when).map(|nth| spells[&nth]),
                State::Lost => {
                    let next = held.partition_point(|one| one.1.begin() < when.end());
                    let using = soonest.get(next).map(|&nth| held[nth]);
                    using
                        .filter(|using| losses.missing(&when, &using.1))
                        .map(|using| (using.0, None))
                }
                State::Back => None,
            };
            if let Some((against, side)) = against {
                let name = |at: usize| format!("“{}”", entries[at].name());
                let note = format!("按书中时间排，{}和{}接不上。", name(at), name(against));
                ledger.hang_one(Rule::Thing, at, vec![against], side, note, kept);
            }
        }
    }
}

/// 丢了的这一回以后又在用的几处，出一条。
fn hang(
    table: &Table,
    ledger: &mut Ledger,
    items: Vec<usize>,
    (loss, side): (usize, Option<usize>),
    kept: &[Kept],
) {
    let entries = &table.entries;
    let name = |at: usize| format!("“{}”", entries[at].name());
    let names: Vec<String> = items.iter().map(|&at| name(at)).collect();
    ledger.hang(Draft {
        rule: Rule::Thing,
        tier: Tier::Narrated,
        // 键是丢的这一回，后面又添了几处在用都不变。
        key: entries[loss].tag.clone(),
        person: entries[loss].who.first().copied(),
        items,
        against: vec![loss],
        side,
        note: format!("按书中时间排，{}之后又有{}。", name(loss), names.join("、")),
        kept: kept.iter().copied().collect(),
    });
}

/// 说的是哪样东西，丢了、找回来了，还是在用。认不出是什么东西、说不准有没有的是 `None`。
fn possession(value: &str, said: &str) -> Option<(String, State)> {
    // 原话没说怎么样的，看规范值；两边都没说的，就是还在用。
    let state = became(value)
        .or_else(|| became(said))
        .unwrap_or(Some(State::Held))?;
    named(said).map(|name| (name, state))
}

/// 一句话说东西怎么样了。没提的是 `None`，提了却说不准的是 `Some(None)`。
fn became(text: &str) -> Option<Option<State>> {
    let lost = says(text, LOST);
    // “以为丢了，其实没丢”
    if has(text, NOT_SO) && lost != Some(false) {
        return Some(None);
    }
    let another = says(text, ANOTHER) == Some(true);
    Some(Some(match (says(text, RECOVERED), lost) {
        _ if lost_again(text) => State::Lost,
        (Some(true), _) => State::Back,
        _ if another => State::Back,
        // “一直没找到”“找不回来了”
        (Some(false), _) | (None, Some(true)) => State::Lost,
        (None, Some(false)) => State::Held,
        (None, None) => {
            let having = mentions(text, &[HAVING]);
            let none = !having.is_empty() && having.iter().all(|one| !one.yes);
            return none.then_some(None);
        }
    }))
}

/// “修好了又摔坏了”。“找回了丢掉的怀表”不是。
fn lost_again(text: &str) -> bool {
    let said = mentions(text, &[RECOVERED, LOST]);
    let Some([back, lost]) = said.last_chunk() else {
        return false;
    };
    let between: String = text.chars().take(lost.at.0).skip(back.at.1).collect();
    let then = has(&between, &["又", "再", "还是", "最后", "终究"]);
    (back.list, lost.list) == (0, 1) && back.yes && lost.yes && then
}

/// 东西前面的动词。
const HOLDING: &[&str] = &[
    "戴着", "拿着", "掏出", "取出", "佩着", "佩戴", "挂着", "揣着", "带着", "握着", "使用", "持有",
    "拥有", "随身", "用", "有", "戴", "拿",
];
/// 东西后面跟着这些，说的就是它怎么样了，不是它的叫法。
const THEN: &[&str] = &[
    "掉", "落", "沉", "被人", "被他", "被她", "被日", "给", "让", "不", "没", "早", "已", "又",
    "还", "在", "是", "看", "也", "仍", "一直", "放", "忘", "留", "再", "未", "从没", "从未",
    "从来", "从此", "始终", "终究", "到底", "谁", "找不", "寻不", "修不", "至今", "后来", "当时",
    "终于", "总算", "忽然", "突然", "其实", "竟", "却", "就",
];
/// “再也没找到怀表”“一直没能找回怀表”：东西前面这些也不是它的叫法。
const SAID_BEFORE: &[&str] = &[
    "一直",
    "始终",
    "终于",
    "总算",
    "找不到",
    "找不着",
    "找不回",
    "来过",
    "来了",
];

/// 是什么东西。“父亲留下的那块怀表掉进江里丢了”只留“怀表”。
fn named(said: &str) -> Option<String> {
    let text = said.split([':', '|']).next()?;
    let mut name = text.rsplit('的').find(|part| !part.is_empty())?;
    loop {
        let before = name;
        let words = SAID_BEFORE.iter().chain(HOLDING).chain(LOST);
        for lead in words.chain(RECOVERED).chain(ANOTHER) {
            name = name.strip_prefix(lead).unwrap_or(name);
        }
        name = name.trim_start_matches(|c| "了着过把将又还仍也在是再没未不能曾".contains(c));
        if name == before {
            break;
        }
    }
    let bare =
        name.trim_start_matches(|c| "一两几那这块只把个件封支枝枚串条张本副顶对双".contains(c));
    let name = if bare.is_empty() { name } else { bare };
    let tails = THEN.iter().chain(LOST).chain(RECOVERED).chain(ANOTHER);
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

/// 说到哪几处身体、哪一边，残了、治好了，还是完好。会自己长好的伤不算残，是空的；认不出的是 `None`。
fn injury(value: &str, said: &str) -> Option<Vec<(usize, Side, State)>> {
    let state = match condition(value).or_else(|| condition(said))? {
        Condition::Passing => return Some(Vec::new()),
        Condition::Lasting(state) => state,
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
    let found: Vec<_> = parts.map(|(part, _)| (part, side, state)).collect();
    // “落下残疾”没说是哪里，比不了。
    (!found.is_empty()).then_some(found)
}

/// 一句话说的伤病是哪一种。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Condition {
    /// 过些日子自己会好，或者没真的伤着。
    Passing,
    Lasting(State),
}

fn condition(text: &str) -> Option<Condition> {
    use Condition::{Lasting, Passing};
    if says(text, FALSE_LIMB) == Some(true) {
        return Some(Lasting(State::Back));
    }
    let hurt = |text: &str| mentions(text, &[GONE, CRIPPLED]).iter().any(|one| one.yes);
    let clauses = || text.split(['，', '。', '；', '！', '？', ',', ';']);
    if clauses().any(|part| hurt(part) && has(part, FALSE_ALARM)) {
        return Some(Passing);
    }
    // “双目失明，不过是暂时的”：说不准。
    if hurt(text) && has(text, FALSE_ALARM) {
        return None;
    }
    let (gone, crippled) = (says(text, GONE), says(text, CRIPPLED));
    if gone == Some(true) || says(text, &["保住"]) == Some(false) {
        return Some(Lasting(State::Lost));
    }
    if says(text, CURED) == Some(true) {
        return Some(Lasting(State::Back));
    }
    if crippled == Some(true) {
        return Some(Lasting(State::Lost));
    }
    let both = has(text, PAIRS) && !has(text, &["不", "没", "无", "失"]);
    if gone.or(crippled) == Some(false) || says(text, FIT) == Some(true) || both {
        return Some(Lasting(State::Held));
    }
    has(text, PASSING).then_some(Passing)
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
            ("怀表至今下落不明", State::Lost),
            ("怀表修好了又摔坏了", State::Lost),
            ("找回了丢掉的怀表", State::Back),
            ("怀表沉到江底，捞不上来", State::Lost),
            ("怀表沉到江底，捞了三天才捞上来", State::Back),
            ("再也没能找回那块怀表", State::Lost),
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
        let injury = |text: &str| super::injury(text, text);
        for (text, part, side, state) in [
            ("左腿截肢", 3, Side::Left, State::Lost),
            ("左腿做了截肢手术", 3, Side::Left, State::Lost),
            ("双目失明", 0, Side::Either, State::Lost),
            ("健步如飞", 3, Side::Either, State::Held),
            ("左腿装了假肢", 3, Side::Left, State::Back),
        ] {
            assert_eq!(injury(text), Some(vec![(part, side, state)]), "{text}");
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
