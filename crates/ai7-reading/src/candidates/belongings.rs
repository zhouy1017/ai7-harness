//! 一句话说的是哪样东西，丢了、又有了，还是在手里。
//!
//! 光说名字，写明了有、戴着、掏出来的，才算在手里。没见过的说法不猜，由调用方记下。

use std::collections::BTreeSet;

use super::{
    thing::State,
    tuning::{MOST_KIND_CHARS, MOST_NAME_CHARS},
    words::{clauses, has, mentions, says},
};

/// 没了，不管是谁干的。
const LOST: &[&str] = &[
    "丢",
    "遗失",
    "失落",
    "失窃",
    "失盗",
    "当掉",
    "当了",
    "典当",
    "押了",
    "抵债",
    "抵账",
    "进当铺",
    "进了当铺",
    "卖掉",
    "卖了",
    "卖出",
    "售出",
    "变卖",
    "送人",
    "送走",
    "送了人",
    "给了人",
    "转送",
    "转赠",
    "捐了",
    "捐出",
    "捐献",
    "烧毁",
    "烧掉",
    "烧了",
    "烧成",
    "被烧",
    "焚",
    "付之一炬",
    "灰烬",
    "毁",
    "损毁",
    "砸了",
    "砸坏",
    "砸烂",
    "砸扁",
    "摔坏",
    "摔成",
    "摔烂",
    "碎了",
    "碎成",
    "摔碎",
    "打碎",
    "砸碎",
    "粉碎",
    "稀碎",
    "稀烂",
    "两半",
    "两截",
    "撕了",
    "撕成",
    "撕碎",
    "撕毁",
    "撕烂",
    "扯碎",
    "扯烂",
    "折断",
    "断了",
    "报废",
    "沉入",
    "沉没",
    "沉到",
    "沉进",
    "沉在",
    "沉了",
    "沉江",
    "掉进",
    "掉到",
    "掉入",
    "掉在",
    "掉了",
    "落在",
    "落进",
    "落入",
    "忘在",
    "冲走",
    "卷走",
    "没收",
    "扔了",
    "扔掉",
    "扔进",
    "输了",
    "输掉",
    "葬身",
    "陪葬",
    "随葬",
    "殉葬",
    "弄没",
    "没了",
    "不见了",
    "不在了",
    "不知去向",
    "不知所终",
    "不翼而飞",
    "下落不明",
    "无影无踪",
    "化为乌有",
    "失去",
    "抛弃",
    "遗弃",
    "舍弃",
    "抛下",
    "掉下",
    "掉井",
    "掉江",
    "掉河",
    "掉海",
    "掉水",
    "掉沟",
    "遗落",
    "上交",
    "充公",
    "交公",
    "缴公",
    "抵了",
    "抵掉",
    "押在",
    "下葬",
];
/// 掉在、落在眼前的，捡起来就是；掉了漆的，东西还在。
const NEARBY: &[&str] = &[
    "地上", "地下", "脚", "身", "桌", "椅", "床", "枕", "沙发", "抽屉", "怀", "家", "屋", "他手",
    "漆", "色", "皮", "链", "盖", "针", "瓷", "扣", "带", "来",
];
/// 被人弄走。自己这么干的，是把别人的弄到了手。
const TAKEN: &[&str] = &[
    "偷走", "偷去", "偷了", "偷掉", "窃走", "窃去", "抢走", "抢去", "抢了", "抢掉", "摸走", "摸去",
    "拿走", "拿去", "顺走", "带走", "搜走", "搜去", "搜了", "缴走", "缴去", "缴了", "收走", "收去",
    "收了", "收缴", "抄走", "抄去", "抄了", "扣下", "扣了", "扣留", "扣押", "骗走", "骗去", "骗了",
    "劫走", "劫去", "劫了", "夺走", "夺去", "扒走", "扒去", "扒了", "掳走", "掠走", "取走", "搬走",
    "拎走", "抱走", "要走", "讨走", "哄走", "霸占", "征用", "征走", "被偷", "被抢", "被盗", "被窃",
    "被劫", "被扒", "被缴", "被搜", "被抄", "被扣", "被骗",
];
/// “被人”“让人”“叫土匪”“给人”。
const BY_OTHERS: &[&str] = &["被", "让", "叫", "给", "遭", "教"];
/// 给了谁：给别人就是没了，给他自己就是又有了。
const HANDED: &[&str] = &[
    "送给",
    "送与",
    "送予",
    "送了",
    "送他",
    "送她",
    "赠给",
    "赠予",
    "赠与",
    "赠送给",
    "赠了",
    "赠他",
    "赠她",
    "给了",
    "给他",
    "给她",
    "传给",
    "还给",
    "交还给",
    "归还给",
    "退还给",
    "退给",
    "送还给",
    "转给",
    "让给",
    "输给",
    "赔给",
    "赔了",
    "捐给",
    "献给",
    "卖给",
    "当给",
    "抵给",
    "押给",
];
/// 回来了、修好了。说“没找回来”“修不好了”就是还丢着、还坏着。
const RECOVERED: &[&str] = &[
    "找回",
    "找到",
    "找着",
    "寻回",
    "寻到",
    "寻着",
    "追回",
    "讨回",
    "赎回",
    "捡回",
    "拾回",
    "取回",
    "拿回",
    "领回",
    "捞回",
    "捞上",
    "捞起",
    "捞出",
    "挖出",
    "翻出",
    "翻到",
    "买回",
    "要回",
    "夺回",
    "抢回",
    "换回",
    "还回",
    "送回来",
    "送回了",
    "寄回来",
    "带回来",
    "捎回来",
    "退回来",
    "送还",
    "退还",
    "交还",
    "归还",
    "物归原主",
    "完璧归赵",
    "失而复得",
    "修好",
    "补好",
    "修复",
    "复原",
    "了回来",
    "回来了",
    "回到",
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
/// 到了手，要看到手的是不是这样东西：“买了一块”“配了链子”。
const GOT: &[&str] = &[
    "买了", "买到", "买下", "买来", "买得", "买上", "购得", "购了", "配了", "配到", "领到", "领了",
    "领来", "得了", "得到", "获得", "获赠", "分到", "淘到", "拾到", "拾得", "捡到", "捡了", "弄到",
    "搞到", "添了", "添置", "置了", "送来", "寄来", "捎来", "偷来", "缴获", "缴到", "夺得",
];
/// 换出去还是换回来，要看后面跟的是什么。
const TRADED: &[&str] = &[
    "换了", "换成", "换来", "换取", "换得", "换到", "换掉", "换上", "换米", "换粮", "换钱", "换酒",
    "换药",
];
/// 拿东西换来的多半是这些。
const GOODS: &[&str] = &[
    "米",
    "粮",
    "面",
    "钱",
    "盐",
    "油",
    "药",
    "酒",
    "烟",
    "饭",
    "馒头",
    "饼",
    "窝头",
    "吃",
    "大洋",
    "银元",
    "银圆",
    "洋钱",
    "现洋",
    "法币",
    "钞票",
    "金条",
    "盘缠",
    "路费",
    "旅费",
    "学费",
    "船票",
    "车票",
    "机票",
    "布",
    "棉",
    "煤",
    "柴",
    "鸡蛋",
    "肉",
    "菜",
    "粥",
    "红薯",
    "玉米",
    "高粱",
    "豆",
    "命",
    "自由",
    "子弹",
    "通行证",
    "路条",
    "房租",
    "棺材",
];
/// 没真的丢，或者还没有。
const NOT_SO: &[&str] = &[
    "别丢", "怕丢", "差点", "险些", "几乎", "以为", "想要", "要买", "想买", "缺", "打算", "准备",
    "想把", "想将", "想卖", "想当", "想送", "正要", "本想", "盘算", "要把", "要将", "要卖", "要当",
];
/// 说的是从前有。
const ONCE: &[&str] = &[
    "从前",
    "以前",
    "原先",
    "原本",
    "本来",
    "曾经",
    "曾有",
    "当年",
    "早年",
    "小时候",
];
/// 手里有。“没带”“没有”说不上是丢了，还是压根没有。
const HAVING: &[&str] = &[
    "有", "带", "戴", "拿", "用", "佩", "挂", "揣", "见", "买", "在身",
];

/// 写明了在手里，后面跟着什么都算。
const HOLDING: &[&str] = &[
    "戴着", "拿着", "掏出", "取出", "拿出", "摸出", "亮出", "佩着", "佩戴", "挂着", "揣着", "带着",
    "握着", "攥着", "捏着", "捧着", "别着", "系着", "穿着", "披着", "抱着", "背着", "提着", "使用",
    "持有", "拥有", "随身", "用着", "戴上", "带上", "揣上", "穿上", "只剩", "剩下", "还剩", "摸着",
    "贴身",
];
/// 紧挨着东西的才算：“有怀表”“戴那块怀表”。
const HOLDING_ONE: &str = "有戴拿带用揣佩挂穿";
/// 念着、找着，不是有。
const WANTING: &[&str] = &[
    "寻", "找", "打听", "惦", "想", "念叨", "提起", "说起", "谈起", "讲起", "问", "梦", "盼", "等",
    "要", "需", "求", "听说",
];
/// 光说名字时，前面多出这些字的，说的是干了什么，不是什么样的东西：“偷怀表”。
const DOING: &str = "寻找惦想提说讲画描梦问求偷抢摸送赠卖买借换赔赌输当扔丢抛弃砸摔烧撕交缴捐献埋藏忘押拆典赎讨追失放留看瞧盯擦拭玩修补";
/// 说的是出了什么事，不是名字。
const HAPPENING: &str = "了着过被把将给让叫没未不又";
/// 是这样东西上的零件、装它的东西，那是另一样。
const OTHER_PART: &str = "子链盒套盖帽袋壳带针架匣绳穗坠鞘柄托座面芯包夹";

/// 东西后面跟着这些，说的就是它怎么样了，不是它的叫法。
const THEN: &[&str] = &[
    "掉",
    "落",
    "沉",
    "弄",
    "砸",
    "摔",
    "烧",
    "撕",
    "毁",
    "送",
    "换",
    "捐",
    "赠",
    "卖",
    "借",
    "交",
    "喂",
    "停",
    "化",
    "进了",
    "进当铺",
    "葬身",
    "随船",
    "物归",
    "失而",
    "完好",
    "带在",
    "戴在",
    "被",
    "给",
    "让",
    "叫",
    "都",
    "不",
    "没",
    "早",
    "已",
    "又",
    "还",
    "在",
    "是",
    "看",
    "也",
    "仍",
    "一直",
    "放",
    "忘",
    "留",
    "再",
    "未",
    "从没",
    "从未",
    "从来",
    "从此",
    "始终",
    "终究",
    "到底",
    "谁",
    "找不",
    "寻不",
    "修不",
    "至今",
    "后来",
    "当时",
    "终于",
    "总算",
    "忽然",
    "突然",
    "其实",
    "竟",
    "却",
    "就",
    "揣",
    "挂在",
    "戴上",
    "戴着",
    "拿着",
    "拿出",
    "掏出",
    "摸出",
    "收好",
    "收在",
    "藏在",
    "搁在",
    "摆在",
    "随身",
    "贴身",
    "走得",
    "回来",
    "回到",
    "裂",
    "坏",
    "埋",
    "抵",
    "押",
    "托",
];
/// “再也没找到怀表”“一直没能找回怀表”：东西前面这些也不是它的叫法。
const SAID_BEFORE: &[&str] = &[
    "一直",
    "始终",
    "终于",
    "总算",
    "不小心",
    "找不到",
    "找不着",
    "找不回",
    "来过",
    "来了",
];

/// 像不像一样东西的叫法。
fn fits(name: &str) -> bool {
    (1..=MOST_NAME_CHARS).contains(&name.chars().count())
}

const NUMBERS: &str = "一二两三四五六七八九十几半那这";
const MEASURES: &str = "块只把个件支枝枚串条张本封副顶对双斗袋升担石斤匹瓶口台架辆";

/// 说一句话时认得的名字：这个人叫什么，他有过哪些东西。
pub(super) struct Known<'a> {
    pub own: &'a str,
    pub things: &'a BTreeSet<String>,
}

/// 光说名字、写明了在手里、直说丢了的那几句里，东西叫什么。
/// 别的话里照着认，不用猜名字到哪个字为止。
pub(super) fn plain_names<'a>(texts: impl Iterator<Item = (&'a str, &'a str)>) -> BTreeSet<String> {
    let none = BTreeSet::new();
    let found = texts.filter_map(|(text, own)| {
        let known = Known { own, things: &none };
        let whole = clauses(text).next().map(|clause| lead(clause, own));
        let whole = whole.filter(|name| fits(name) && !happened(name));
        let name = whole.map(str::to_owned).or_else(|| named(text, own))?;
        let after = text.strip_prefix(name.as_str()).unwrap_or_default();
        let after = after.trim_start_matches(|c| "早就也又已经都弄".contains(c));
        let mut lost = LOST.iter().filter_map(|word| after.strip_prefix(word));
        let lost = lost.any(|rest| rest.trim_matches(|c| "了失掉".contains(c)).is_empty());
        let plain = lost || became(text, &name, &known).is_none() && in_hand(text, &name, &known);
        plain.then_some(name)
    });
    let all: BTreeSet<String> = found.collect();
    // “怀表喂鱼”里有“怀表”，它就不是一样东西的叫法。
    let odd = |name: &str| {
        let mut cuts = name.char_indices().skip(1).map(|one| name.split_at(one.0));
        cuts.any(|(one, two)| {
            all.contains(one) && extends(name, one) || all.contains(two) && extends(name, two)
        })
    };
    all.iter().filter(|name| !odd(name)).cloned().collect()
}

/// 里面有没有说出了什么事。
fn happened(text: &str) -> bool {
    let lists = [LOST, RECOVERED, ANOTHER, TAKEN, HANDED, GOT, TRADED];
    text.contains(|c| HAPPENING.contains(c) || "在还仍也都是就".contains(c))
        || lists.iter().any(|list| has(text, list))
}

/// `name` 是在 `short` 前后多了几个字，多出来的不像是什么样的、什么零件。
fn extends(name: &str, short: &str) -> bool {
    if short.chars().count() < 2 || name == short {
        return false;
    }
    match (name.strip_prefix(short), name.strip_suffix(short)) {
        (Some(after), _) => !after.ends_with(|c| OTHER_PART.contains(c)),
        (_, Some(before)) => !like(before),
        _ => false,
    }
}

/// 说的是什么样的东西，不是干了什么。
fn like(before: &str) -> bool {
    before.chars().count() <= MOST_KIND_CHARS
        && !before.contains(|c| DOING.contains(c) || HAPPENING.contains(c))
}

/// 说的是哪样东西，丢了、又有了，还是在手里。认不出是什么东西、说不准怎么样了的是 `None`。
/// 原话没说怎么样的，看规范值。
pub(super) fn possession(value: &str, said: &str, known: &Known) -> Option<(String, State)> {
    let name = settled(said, known)?;
    if beyond(value, &name, known) {
        return None;
    }
    let state = match became(value, &name, known).or_else(|| became(said, &name, known)) {
        Some(state) => state?,
        None if in_hand(value, &name, known) => State::Held,
        None => return None,
    };
    Some((name, state))
}

/// 东西的叫法，先照这个人有过的东西认。
fn settled(said: &str, known: &Known) -> Option<String> {
    let name = named(said, known.own);
    if name
        .as_ref()
        .is_some_and(|name| known.things.contains(name))
    {
        return name;
    }
    let Some(thing) = inside(said, known.things) else {
        return name;
    };
    // “怀表和钢笔都丢了”：一条里说了两样。
    const AND: [char; 5] = ['和', '与', '跟', '及', '、'];
    let mut parts = said.split(thing);
    if parts.any(|part| part.ends_with(AND) || part.starts_with(AND) && !part.starts_with("跟着"))
    {
        return None;
    }
    if beyond(said, thing, known) {
        return None;
    }
    // 银怀表、怀表链是另一样东西。
    let other = name.filter(|name| name.contains(thing) && !extends(name, thing));
    other.or_else(|| Some(thing.to_owned()))
}

/// 话里有没有提到这些东西里的哪一样，给出叫法最长的。
fn inside<'a>(text: &str, things: &'a BTreeSet<String>) -> Option<&'a str> {
    let mut found: Option<&str> = None;
    for (at, _) in text.char_indices() {
        let ends = text[at..].char_indices().skip(1).map(|one| at + one.0);
        for end in ends.chain([text.len()]).take(MOST_NAME_CHARS) {
            if let Some(thing) = things.get(&text[at..end])
                && found.is_none_or(|old| old.len() < thing.len())
            {
                found = Some(thing);
            }
        }
    }
    found
}

/// “怀表玻璃碎了”：出事的不知道是不是怀表。写明了在手里的（“掏出怀表对时”）不算。
fn beyond(text: &str, thing: &str, known: &Known) -> bool {
    let whole = named(text, known.own);
    let more = whole.is_some_and(|whole| whole.starts_with(thing) && extends(&whole, thing));
    more && text.find(thing).is_none_or(|at| !held(&text[..at]))
}

/// 照先后说的一回事。
struct Turn {
    /// 从第几个字到第几个字。
    at: (usize, usize),
    state: State,
    /// 说的是东西出了事。回来以后再说这个，多半是在交代当初怎么丢的。
    mishap: bool,
}

/// 一句话说东西怎么样了。没提的是 `None`，提了却说不准的是 `Some(None)`。
fn became(text: &str, name: &str, known: &Known) -> Option<Option<State>> {
    // “以为丢了，其实没丢”
    if has(text, NOT_SO) && says(text, LOST) != Some(false) {
        return Some(None);
    }
    let (turns, odd) = turns(text, name, known);
    let chars: Vec<char> = text.chars().collect();
    let mut last: Option<&Turn> = None;
    for turn in &turns {
        if let Some(old) = last
            && old.state == State::Back
            && turn.mishap
        {
            // “修好了又摔坏了”“修好的怀表丢了”。“找回来了，当初是被人偷走的”不是。
            let between: String = chars[old.at.1..turn.at.0].iter().collect();
            let then = [
                "又", "再", "还是", "最后", "终究", "后来", "没过", "不久", "却", "可", name,
            ];
            if !has(&between, &then) {
                continue;
            }
        }
        last = Some(turn);
    }
    if let Some(last) = last {
        return Some(Some(last.state));
    }
    let having = mentions(text, &[HAVING]);
    let none = !having.is_empty() && having.iter().all(|one| !one.yes);
    (odd || none).then_some(None)
}

/// 这句话里东西前后出了哪几回事；和有没有说不准的。
fn turns(text: &str, name: &str, known: &Known) -> (Vec<Turn>, bool) {
    let chars: Vec<char> = text.chars().collect();
    let place = text.find(name).map(|at| text[..at].chars().count());
    let holding = mentions(text, &[HOLDING]);
    let lists = [LOST, RECOVERED, ANOTHER, TAKEN, HANDED, GOT, TRADED];
    let mut turns: Vec<Turn> = Vec::new();
    let mut odd = false;
    for one in mentions(text, &lists) {
        let stop = |c: &char| "，。；！？,;!?\n".contains(*c);
        let start = chars[..one.at.0]
            .iter()
            .rposition(stop)
            .map_or(0, |at| at + 1);
        let end = chars[one.at.1..].iter().position(stop);
        let end = end.map_or(chars.len(), |len| one.at.1 + len);
        let before: String = chars[start..one.at.0].iter().collect();
        let word: String = chars[one.at.0..one.at.1].iter().collect();
        let after: String = chars[one.at.1..end].iter().collect();
        // “找回了丢掉的怀表”“掏出摔坏的怀表”：说的是哪样的怀表。
        let gap = |place: usize| place > one.at.1 && chars[one.at.1..place].contains(&'的');
        let which = place.is_some_and(gap);
        let led = |at: usize| (start..one.at.0).contains(&at);
        let held = holding.iter().any(|had| had.yes && led(had.at.0));
        let led = held || turns.iter().any(|turn| led(turn.at.0));
        let state = match one.list {
            // “没舍得卖掉”“没人知道他丢了”：说不准。
            0 if one.yes && one.vague => {
                odd = true;
                None
            }
            0 if ends_with_any(&word, &["在", "到", "进", "掉了", "掉下"])
                && starts_with_any(&after, NEARBY) =>
            {
                None
            }
            0 => Some(if one.yes { State::Lost } else { State::Held }),
            1 if one.vague => None,
            // “怀表回来了”是它，“他回来了”不是。
            1 if ["回来了", "回到"].contains(&word.as_str())
                && !before
                    .trim_end_matches(['又', '终', '于', '总', '算', '也'])
                    .ends_with(name) =>
            {
                None
            }
            1 => Some(if one.yes { State::Back } else { State::Lost }),
            2 => one.yes.then_some(State::Back),
            3 if !one.yes => Some(State::Held),
            3 => taken(
                &before,
                &word,
                place.is_some_and(|place| (start..one.at.0).contains(&place)),
                known,
            ),
            _ if !one.yes => None,
            4 => handed(&before, &word, &after, name, known)
                .filter(|state| !which || *state == State::Lost),
            5 => (!which && same(&after, name)).then_some(State::Back),
            _ => traded(&word, &after, name),
        };
        let Some(state) = state else {
            continue;
        };
        if which && led && state == State::Lost {
            odd |= held;
            continue;
        }
        turns.push(Turn {
            at: one.at,
            state,
            mishap: state == State::Lost && matches!(one.list, 0 | 3),
        });
    }
    (turns, odd)
}

fn starts_with_any(text: &str, words: &[&str]) -> bool {
    words.iter().any(|word| text.starts_with(word))
}

fn ends_with_any(text: &str, words: &[&str]) -> bool {
    words.iter().any(|word| text.ends_with(word))
}

/// 被人弄走的是没了；“土匪抢走了怀表”也是。“偷了怀表”没说是谁，说不准。
fn taken(before: &str, word: &str, thing_first: bool, known: &Known) -> Option<State> {
    let by_others = word.starts_with('被') || has(before, BY_OTHERS);
    (by_others || thing_first || agent(before, known)).then_some(State::Lost)
}

/// 动词前面有没有写明是别人干的。
fn agent(before: &str, known: &Known) -> bool {
    let who = before.trim_matches(|c| "又就才再已经早后来终于总算也还都便".contains(c));
    let own = ["他", "她", "自己", "把", "将", "拿", "用", "不小心"];
    let rest = skip_own(who, known.own);
    !who.is_empty() && rest.len() == who.len() && !starts_with_any(who, &own)
}

/// 到了谁手里。
fn handed(before: &str, word: &str, after: &str, name: &str, known: &Known) -> Option<State> {
    // “送他”“给她”：给的是谁已经在词里了。
    let pronoun = word.ends_with(['他', '她']);
    let whom = if pronoun {
        &word[word.len() - '他'.len_utf8()..]
    } else {
        ""
    };
    let to = format!("{whom}{after}");
    let to = to.trim_start_matches(['了', '到']);
    // “把怀表送了回来”
    if to.starts_with("回来") || to == "来" {
        return Some(State::Back);
    }
    if has(to, &["保管", "修", "看看", "看一", "瞧", "收着", "代"]) {
        return None;
    }
    // “还给他”是他自己，“还给他弟弟”不是。
    let ends = |rest: &str| {
        let rest = rest.trim_start_matches('了');
        rest.is_empty() || uncounted(rest).len() < rest.len() || rest.starts_with(name)
    };
    let own = skip_own(to, known.own);
    let pronoun = to.strip_prefix(['他', '她', '我']);
    let pronoun = pronoun.or_else(|| to.strip_prefix("自己"));
    // “父亲送给他的怀表”只说了是哪一样。
    if (own.len() < to.len())
        .then_some(own)
        .or(pronoun)
        .is_some_and(|rest| rest.starts_with('的'))
    {
        return None;
    }
    if own.len() < to.len() && ends(own) {
        return Some(State::Back);
    }
    if pronoun.is_some_and(ends) {
        // “把怀表送给了他”是他给了别人；“周敏送给他一块”“怀表还给了他”是给了他。
        let giver = skip_own(before, known.own);
        let taken = giver.starts_with(['把', '将']);
        let other = agent(before, known) && !before.starts_with(name);
        let back = other || word.contains('还') && !taken;
        return if back {
            Some(State::Back)
        } else {
            taken.then_some(State::Lost)
        };
    }
    // “给了一块怀表”没说给谁。
    if !to.is_empty() && ends(to) {
        return agent(before, known).then_some(State::Back);
    }
    Some(State::Lost)
}

/// 到手的是不是这样东西：“（买了）一块”“（买了）一块新的”“（买了）怀表”。
fn same(after: &str, name: &str) -> bool {
    let what = after.trim_start_matches(['了', '来', '到']);
    let what = uncounted(what);
    let kind = name.chars().next_back();
    what.is_empty()
        || starts_with_any(what, &["新", "同样", "一样", "更好", name])
        || what.ends_with(name)
        || what.chars().eq(kind)
}

fn traded(word: &str, after: &str, name: &str) -> Option<State> {
    let what = uncounted(after);
    if starts_with_any(what, GOODS) || ends_with_any(word, GOODS) {
        Some(State::Lost)
    } else {
        same(after, name).then_some(State::Back)
    }
}

/// 是不是明说了在手里：光说了名字，或者名字前面写着有、戴着、掏出来。
fn in_hand(text: &str, name: &str, known: &Known) -> bool {
    if has(text, ONCE) {
        return false;
    }
    let (mut named, mut others) = (false, false);
    for clause in clauses(text) {
        let Some(at) = clause.rfind(name) else {
            others |= !still(clause);
            continue;
        };
        let before = skip_own(&clause[..at], known.own);
        if starts_with_any(before, WANTING) || starts_with_any(name, WANTING) {
            return false;
        }
        let after = clause[at + name.len()..]
            .split(['（', '('])
            .next()
            .unwrap_or_default();
        // “掏出怀表”“把怀表掏出来”
        if held(before) || shown(after) {
            return true;
        }
        if !which(before) || name.contains(|c| HAPPENING.contains(c)) || !still(after) {
            return false;
        }
        named = true;
    }
    if named {
        return !others;
    }
    // 原话没写名字，名字是规范值里的：“掏出来看了看”“那块表”。
    has(text, HOLDING) || uncounted(text).chars().eq(name.chars().next_back())
}

/// 名字前面写着在手里：“掏出”“有块”“戴着周敏送的”。
fn held(before: &str) -> bool {
    let near = before.trim_end_matches(|c| NUMBERS.contains(c) || MEASURES.contains(c));
    if has(before, HOLDING) || near.ends_with(|c| HOLDING_ONE.contains(c)) {
        return true;
    }
    // “有父亲留下的那块怀表”“用了多年的怀表”。“带走父亲的怀表”不是。
    let rest = near.strip_prefix(|c| HOLDING_ONE.contains(c));
    rest.is_some_and(|rest| rest.ends_with('的') && !rest.starts_with(['走', '去', '来', '给']))
}

/// 名字后面写着在手里：“（把怀表）掏出来”。
fn shown(after: &str) -> bool {
    let after = after.trim_start_matches(['又', '还', '仍', '也']);
    starts_with_any(after, HOLDING)
}

/// 名字前面只说了是哪一样：“父亲留下的那块”“金”；或者是“把怀表收好”的“把”。
fn which(before: &str) -> bool {
    let near = before.trim_end_matches(|c| NUMBERS.contains(c) || MEASURES.contains(c));
    let near = near.strip_prefix("把").unwrap_or(near);
    like(near)
        || near.ends_with('的') && !near.contains(|c| HAPPENING.replace('给', "").contains(c))
}

/// 名字后面只说了还在，或者放在哪里：“还在”“一直带在身上”。
fn still(after: &str) -> bool {
    const AS_EVER: &[&str] = &[
        "仍然", "依然", "依旧", "一直", "始终", "好好", "还", "仍", "也", "都", "就", "正", "总",
        "地", "的",
    ];
    const SPOTS: &[&str] = &[
        "身", "手", "怀", "口袋", "兜", "衣袋", "腕", "腰", "胸", "颈", "脖", "包", "桌", "床",
        "枕", "抽屉", "箱", "柜", "墙", "家", "屋", "书房", "架", "原处", "原地",
    ];
    const FINE: &[&str] = &["不离身", "不离手", "完好", "无恙", "能用", "可用", "走得"];
    let mut rest = after;
    while let Some(left) = AS_EVER.iter().find_map(|word| rest.strip_prefix(word)) {
        rest = left;
    }
    // “怀表一块”
    if uncounted(rest).is_empty() || starts_with_any(rest, FINE) {
        return true;
    }
    let rest = rest.trim_start_matches(|c| "带戴挂揣拿握放摆收搁佩攥别系藏留".contains(c));
    // “收好”“戴上”“揣进怀里”
    if let Some(rest) = rest.strip_prefix(['好', '上', '起']) {
        return rest.trim_start_matches(['了', '来']).is_empty();
    }
    let Some(rest) = rest.strip_prefix(['在', '着', '进', '回', '到']) else {
        return false;
    };
    let rest = rest.trim_start_matches(['他', '她', '的']);
    let rest = rest.trim_start_matches("自己");
    rest.is_empty() || starts_with_any(rest, SPOTS)
}

/// 是什么东西。“父亲留下的那块怀表掉进江里丢了”只留“怀表”。
fn named(said: &str, own: &str) -> Option<String> {
    let text = said.split([':', '|']).next()?;
    clauses(text).find_map(|clause| {
        let name = lead(clause, own);
        let lists = [THEN, LOST, RECOVERED, ANOTHER, TAKEN, HANDED, GOT, TRADED];
        let tails = lists.into_iter().flatten();
        let end = tails.filter_map(|tail| name.find(tail).filter(|at| *at > 0));
        let name = &name[..end.min().unwrap_or(name.len())];
        fits(name).then(|| name.to_owned())
    })
}

/// 去掉东西前面的话，从它的名字说起。
fn lead<'t>(clause: &'t str, own: &str) -> &'t str {
    // “怀表（父亲遗物）”“怀表一块”
    let clause = clause.split(['（', '(']).next().unwrap_or(clause);
    let clause = clause
        .strip_suffix(|c| MEASURES.contains(c))
        .and_then(|rest| rest.strip_suffix(|c| NUMBERS.contains(c)))
        .filter(|rest| !rest.is_empty())
        .unwrap_or(clause);
    let mut parts = clause.rsplit('的');
    let mut name = parts.find(|part| !part.is_empty()).unwrap_or(clause);
    // “周敏把怀表”“从怀里掏出那块怀表”。“一把手枪”不是。
    for word in HOLDING.iter().chain(&["把", "将"]) {
        if let Some((before, after)) = name.rsplit_once(word)
            && !after.is_empty()
            // “一把手枪”“把怀表掏出来”
            && !before.ends_with(|c| NUMBERS.contains(c))
            && !(after.starts_with(['来', '去', '了', '看']) && !before.is_empty())
        {
            name = after;
        }
    }
    loop {
        let before = name;
        name = skip_own(name, own);
        let words = SAID_BEFORE.iter().chain(LOST).chain(RECOVERED);
        for word in words.chain(ANOTHER).chain(TAKEN).chain(GOT) {
            name = name.strip_prefix(word).unwrap_or(name);
        }
        name = name.trim_start_matches(|c| {
            "了着过又还仍也在是再没未不能曾".contains(c) || HOLDING_ONE.contains(c)
        });
        if name == before {
            break;
        }
    }
    let bare = uncounted(name);
    if bare.is_empty() { name } else { bare }
}

/// 去掉开头的“一块”“那支”。
fn uncounted(text: &str) -> &str {
    text.trim_start_matches(|c| NUMBERS.contains(c) || MEASURES.contains(c))
}

fn skip_own<'t>(text: &'t str, own: &str) -> &'t str {
    let rest = text.strip_prefix(own).filter(|_| !own.is_empty());
    rest.unwrap_or(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn things_and_what_became_of_them() {
        let things = BTreeSet::new();
        let known = Known {
            own: "沈知远",
            things: &things,
        };
        let named = |value: &str| possession(value, value, &known);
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
                possession(value, "怀表", &known),
                Some(("怀表".into(), state)),
                "{value}"
            );
        }
        assert_eq!(named("没有怀表"), None);
        assert_eq!(named("想买一块怀表"), None);
    }
}
