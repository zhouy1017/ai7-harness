//! 一句话说的是哪样东西，丢了、又有了，还是在手里。
//!
//! 光说名字，写明了有、戴着、掏出来的，才算在手里。没见过的说法不猜，由调用方记下。
//! 被别人弄走的才是没了；自己带走、拿走的说不准，收了起来是还在手里。
//!
//! 叫什么照这个人别处写过的认。名字前面多出来的字，写着是什么样的（“金怀表”）才当成叫法的一部分，
//! 别的（“端详怀表”）说不准，也由调用方记下。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::{
    thing::State,
    tuning::MOST_NAME_CHARS,
    words::{clauses, has, mentions, says},
};

/// 没了，不管是谁干的。
const LOST: &[&str] = &[
    "丢",
    "丢失",
    "丢掉",
    "丢弃",
    "丢下",
    "弄丢",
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
/// 偷、抢、搜、扣，一看就是别人干的。自己这么干的，是把别人的弄到了手。
const TAKEN: &[&str] = &[
    "偷走", "偷去", "偷了", "偷掉", "窃走", "窃去", "抢走", "抢去", "抢了", "抢掉", "摸走", "摸去",
    "顺走", "搜走", "搜去", "搜了", "缴走", "缴去", "缴了", "收缴", "抄走", "抄去", "抄了", "扣下",
    "扣了", "扣留", "扣押", "骗走", "骗去", "骗了", "劫走", "劫去", "劫了", "夺走", "夺去", "扒走",
    "扒去", "扒了", "掳走", "掠走", "哄走", "霸占", "征用", "征走", "被偷", "被抢", "被盗", "被窃",
    "被劫", "被扒", "被缴", "被搜", "被抄", "被扣", "被骗",
];
/// 自己也会这么干：“把怀表收了起来”“临走把怀表带走了”。写明了是别人干的，才是没了。
const CARRIED: &[&str] = &[
    "拿走", "拿去", "带走", "收走", "收去", "收了", "取走", "搬走", "拎走", "抱走", "要走", "讨走",
];
/// “被人”“让人”“叫土匪”“给人”。
const BY_OTHERS: &[&str] = &["被", "让", "叫", "给", "遭", "教"];
/// 有这些字，说的是个人，或者大水、海关这样会把东西弄走的。
const PEOPLE: &[&str] = &[
    "人", "谁", "们", "兵", "匪", "贼", "盗", "小偷", "扒手", "流氓", "特务", "鬼子", "汉奸", "军",
    "队", "那伙", "这伙", "同伙", "伙计", "家伙", "官", "警察", "巡警", "宪警", "老板", "掌柜",
    "师傅", "房东", "债主", "邻居", "医生", "大夫", "护士", "先生", "太太", "小姐", "少爷", "老爷",
    "学生", "同学", "老师", "朋友", "同伴", "同乡", "亲戚", "丈夫", "媳妇", "儿子", "女儿", "孩子",
    "父", "母", "爹", "娘", "爸", "妈", "兄", "弟", "哥", "姐", "妹", "妻", "叔", "伯", "舅", "姨",
    "婶", "嫂", "爷", "奶", "当铺", "当局", "政府", "法院", "海关", "大水", "洪水",
];
/// 带着上面的字，说的却不是人。
const NOT_PEOPLE: &[&str] = &[
    "参军", "从军", "行军", "随军", "当兵", "征兵", "归队", "离队", "掉队", "排队", "娘家", "本人",
];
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
/// 说东西出了什么事的几张表。先后就是 [`turns`] 里认的第几张。
const EVENTS: [&[&str]; 8] = [
    LOST, RECOVERED, ANOTHER, TAKEN, CARRIED, HANDED, GOT, TRADED,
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
    "贴身", "拿起", "举起", "举着", "端起", "端着", "拔出", "抽出", "骑上", "骑着", "推着", "打开",
    "翻开", "拉起", "拉着", "摘下", "脱下", "出示", "拎着", "拎起", "扛着", "扛起", "挎着", "拄着",
    "夹着",
];
/// 紧挨着东西的才算：“有怀表”“戴那块怀表”。
const HOLDING_ONE: &str = "有戴拿带用揣佩挂穿";
/// 念着、找着，不是有。
const WANTING: &[&str] = &[
    "寻", "找", "打听", "惦", "想", "念叨", "提起", "说起", "谈起", "讲起", "问", "梦", "盼", "等",
    "要", "需", "求", "听说",
];
/// 名字前面多出来的字，全是这些的，才是说什么样的东西：“金怀表”“军用望远镜”。
/// 别的多半在说干了什么（“端详怀表”），说不准，不当成叫法的一部分。
const KINDS: &[&str] = &[
    "金", "银", "铜", "铁", "锡", "钢", "玉", "木", "竹", "皮", "革", "布", "绸", "绒", "呢", "棉",
    "毛", "瓷", "陶", "石", "骨", "藤", "纸", "漆", "黄铜", "红木", "牛皮", "羊皮", "象牙", "翡翠",
    "玛瑙", "珍珠", "水晶", "玻璃", "纯金", "纯银", "镀金", "镀银", "大", "小", "长", "短", "圆",
    "方", "扁", "厚", "薄", "粗", "细", "新", "旧", "老", "破", "古", "崭新", "半旧", "破旧",
    "老式", "新式", "旧式", "袖珍", "红", "黄", "蓝", "绿", "白", "黑", "灰", "紫", "青", "棕",
    "色", "洋", "军", "军用", "祖传", "家传", "心爱", "名贵", "贵重", "进口", "国产", "女式",
    "男式", "德国", "瑞士", "美国", "英国", "日本", "法国", "苏联", "俄国", "德式", "美式", "日式",
];
/// 说的是出了什么事，不是名字。
const HAPPENING: &str = "了着过被把将给让叫没未不又";
/// 是这样东西上的零件、装它的东西，那是另一样。
const OTHER_PART: &str = "子链盒套盖帽袋壳带针架匣绳穗坠鞘柄托座面芯包夹封纸票桌柜筒管";

/// 东西后面跟着这些，说的就是它怎么样了，不是它的叫法。“旧放大镜”“留声机”里也有，前后没有别的话印证时才照这些断。
const DONE: &[&str] = &[
    "掉", "落", "沉", "弄", "砸", "摔", "烧", "撕", "毁", "送", "换", "捐", "赠", "卖", "借", "交",
    "喂", "停", "化", "看", "放", "忘", "留", "揣", "裂", "坏", "埋", "抵", "押", "托",
];
/// 这些不会是叫法里的字。
const THEN: &[&str] = &[
    "进了",
    "进当铺",
    "葬身",
    "随船",
    "物归",
    "失而",
    "完好",
    "带在",
    "戴在",
    "放在",
    "落在",
    "忘在",
    "留在",
    "埋在",
    "借给",
    "交给",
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
    "也",
    "仍",
    "一直",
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

const NUMBERS: &str = "一二两三四五六七八九十几半那这";
const MEASURES: &str = "块只把个件支枝枚串条张本封副顶对双斗袋升担石斤匹瓶口台架辆";

/// 说一句话时认得的名字：这个人叫什么，书里别人都叫什么，他有过哪些东西。
pub(super) struct Known<'a> {
    pub own: &'a str,
    /// 他是第几个人。
    pub who: usize,
    /// 每个名字是第几个人。
    pub people: &'a HashMap<&'a str, usize>,
    pub things: &'a BTreeSet<String>,
}

/// 说到东西的一段话。
#[derive(Clone, Copy)]
pub(super) struct Said<'a> {
    pub text: &'a str,
    /// 是抽取时另写的规范值，不是原话：整个就是叫法。
    pub normalized: bool,
}

/// 从一句话里认出来的叫法。前头、后头各到哪个字为止，说不说得准：“掏出莱卡照相机”前头说得准，
/// “莱卡照相机丢了”两头都说得准，“端详照相机”前头说不准。
#[derive(Debug, Clone, Copy)]
struct Called<'t> {
    name: &'t str,
    left: bool,
    right: bool,
    /// “土匪抢走了怀表”的“怀表”：出了事的话后面还跟着的，也可能说的是它。
    object: Option<&'t str>,
}

impl<'t> Called<'t> {
    /// 前面写的是个人，或者后面跟着的里头有他的东西：说的就是后面那样。
    fn or_object(self, known: &Known) -> Self {
        let object = self.object.map(|text| lead(text, known.own).0);
        let object = object.filter(|name| {
            let his = inside(name, known.things).is_some();
            his || doer(self.name, known) == Doer::Other && fits(name) && !happened(name)
        });
        object.map_or(self, |name| Called {
            name,
            left: true,
            right: false,
            object: None,
        })
    }
}

/// 光说名字、写明了在手里、直说丢了的那几句里，东西叫什么。
/// 别的话里照着认，不用猜名字到哪个字为止。
pub(super) fn plain_names<'a>(
    texts: impl Iterator<Item = (Said<'a>, &'a str)>,
    who: usize,
    people: &HashMap<&str, usize>,
) -> BTreeSet<String> {
    let things = &BTreeSet::new();
    // 每个叫法前头、后头说不说得准。
    let mut all: BTreeMap<&str, (bool, bool)> = BTreeMap::new();
    // 丢了的那几样，叫法的后半截。
    let mut ends: BTreeSet<&str> = BTreeSet::new();
    for (said, own) in texts {
        let known = Known {
            own,
            who,
            people,
            things,
        };
        let Some(one) = named(said, own) else {
            continue;
        };
        let one = one.or_object(&known);
        let became = became(said.text, one.name, &known);
        let sure = one.left || one.right;
        let lost = sure && became == Some(Some(State::Lost)) && !people.contains_key(one.name);
        if !lost && !(became.is_none() && in_hand(said.text, one.name, &known)) {
            continue;
        }
        let old = all.entry(one.name).or_default();
        *old = (old.0 || one.left, old.1 || one.right);
        if lost {
            ends.extend(cuts(one.name).map(|cut| cut.1).filter(|end| !single(end)));
        }
    }
    let mut names = BTreeSet::new();
    for (&name, &(left, right)) in &all {
        let one = Called {
            name,
            left,
            right,
            object: None,
        };
        // “怀表喂鱼”“端详怀表”里有“怀表”，它们就不是一样东西的叫法。
        let mut odd = cuts(name).flat_map(|(one, two)| [one, two]);
        if odd.any(|short| all.contains_key(short) && extends(&one, short)) {
            continue;
        }
        // 丢的是“金怀表”，这里是“端详怀表”：“怀表”才是叫法。
        let mut shared = cuts(name).map(|cut| cut.1);
        let shared = shared.find(|end| ends.contains(end) && extends(&one, end));
        names.insert(shared.unwrap_or(name).to_owned());
    }
    names
}

/// 一个叫法从哪几处可以断成两截，后半截长的在前。
fn cuts(name: &str) -> impl Iterator<Item = (&str, &str)> {
    let places = name.char_indices().skip(1);
    places.map(|(at, _)| name.split_at(at))
}

fn single(name: &str) -> bool {
    name.chars().nth(1).is_none()
}

/// 像不像一样东西的叫法。
fn fits(name: &str) -> bool {
    (1..=MOST_NAME_CHARS).contains(&name.chars().count())
}

/// 里面有没有说出了什么事。
fn happened(text: &str) -> bool {
    text.contains(|c| HAPPENING.contains(c))
        || has(text, THEN)
        || EVENTS.iter().any(|list| has(text, list))
}

/// `one` 是在 `short` 前后多了几个字，多出来的说不准是什么样的、什么零件。
fn extends(one: &Called, short: &str) -> bool {
    if one.name == short {
        return false;
    }
    match (one.name.strip_prefix(short), one.name.strip_suffix(short)) {
        // “信封丢了”丢的是信封；“怀表玻璃碎了”说不准。
        (Some(after), _) => {
            !after.ends_with(|c| OTHER_PART.contains(c)) && !(single(short) && one.right)
        }
        (_, Some(before)) => !one.left && !like(before),
        _ => false,
    }
}

/// 说的是什么样的东西，不是干了什么。
fn like(before: &str) -> bool {
    let rest = |word: &&str| before.strip_prefix(*word);
    before.is_empty()
        || before.chars().count() <= MOST_NAME_CHARS && KINDS.iter().filter_map(rest).any(like)
}

/// 说的是哪样东西，丢了、又有了，还是在手里。认不出是什么东西、说不准怎么样了的是 `None`。
/// 原话没说怎么样的，看规范值。
pub(super) fn possession(value: &str, said: Said, known: &Known) -> Option<(String, State)> {
    let (name, sure) = settled(said, known)?;
    let whole = Said {
        text: value,
        normalized: false,
    };
    if named(whole, known.own).is_some_and(|one| beyond(value, &one, &name)) {
        return None;
    }
    let state = match became(value, &name, known).or_else(|| became(said.text, &name, known)) {
        Some(state) => state?,
        None if in_hand(value, &name, known) => State::Held,
        None => return None,
    };
    // “失手打碎了花瓶”，别处又没有写明叫“花瓶”的：不知道丢的是什么。
    (sure || state != State::Lost).then_some((name, state))
}

/// 东西的叫法，先照这个人有过的东西认；和说不说得准。
fn settled(said: Said, known: &Known) -> Option<(String, bool)> {
    let one = named(said, known.own).map(|one| one.or_object(known));
    if let Some(one) = &one
        && known.things.contains(one.name)
    {
        return Some((one.name.to_owned(), true));
    }
    let Some(thing) = inside(said.text, known.things) else {
        return one.map(|one| (one.name.to_owned(), one.left || one.right));
    };
    // “怀表和钢笔都丢了”：一条里说了两样。
    const AND: [char; 5] = ['和', '与', '跟', '及', '、'];
    let mut parts = said.text.split(thing);
    if parts.any(|part| part.ends_with(AND) || part.starts_with(AND) && !part.starts_with("跟着"))
    {
        return None;
    }
    if one.is_some_and(|one| beyond(said.text, &one, thing)) {
        return None;
    }
    // 银怀表、怀表链是另一样东西。
    let other = one.filter(|one| one.name.contains(thing) && !extends(one, thing));
    Some((other.map_or(thing, |one| one.name).to_owned(), true))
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

/// “怀表玻璃碎了”：出事的不知道是不是怀表。写明了在手里的（“掏出怀表对时”）不算；
/// 只有一个字的，说不准是不是更长的叫法（“摸出信筒”）。
fn beyond(text: &str, one: &Called, thing: &str) -> bool {
    let more = one.name.starts_with(thing) && extends(one, thing);
    more && (single(thing) || text.find(thing).is_none_or(|at| !held(&text[..at])))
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
    let mut turns: Vec<Turn> = Vec::new();
    let mut odd = false;
    for one in mentions(text, &EVENTS) {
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
            3 | 4 => taken(
                (&before, &word, &after),
                name,
                (one.list == 3, one.yes),
                known,
            ),
            _ if !one.yes => None,
            5 => handed(&before, &word, &after, name, known)
                .filter(|state| !which || *state == State::Lost),
            6 => (!which && same(&after, name)).then_some(State::Back),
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
            mishap: state == State::Lost && matches!(one.list, 0 | 3 | 4),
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

/// 是谁把东西弄走的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Doer {
    /// 他自己。
    Own,
    Other,
    /// 写着几个字，看不出是不是个人。
    Unclear,
    Unsaid,
}

/// 动词前面说的是谁：“土匪”“老魏临走”“临走时周敏”。
fn doer(before: &str, known: &Known) -> Doer {
    const FILLERS: &[&str] = &[
        "已经", "后来", "终于", "总算", "又", "就", "才", "再", "已", "早", "也", "还", "都", "便",
        "连",
    ];
    let mut who = before;
    while let Some(rest) = FILLERS
        .iter()
        .find_map(|word| who.strip_prefix(word).or_else(|| who.strip_suffix(word)))
    {
        who = rest;
    }
    if who.is_empty() {
        return Doer::Unsaid;
    }
    let mut rest = skip_own(who, known.own);
    for own in ["他", "她", "自己"] {
        rest = rest.strip_prefix(own).unwrap_or(rest);
    }
    // “临走时周敏”说的是周敏，“参军时”没说是谁。
    let last = rest.rsplit(['时', '后', '前']).next().unwrap_or(rest);
    let plain = NOT_PEOPLE
        .iter()
        .fold(last.to_owned(), |text, word| text.replace(word, ""));
    if called(last, known) || has(&plain, PEOPLE) || plain.ends_with(['长', '员']) {
        Doer::Other
    } else if rest.len() < who.len() || known.people.get(who) == Some(&known.who) {
        Doer::Own
    } else if starts_with_any(who, &["用", "拿", "不小心"]) {
        Doer::Unsaid
    } else {
        Doer::Unclear
    }
}

/// 里面有没有提到书里别的人的名字。
fn called(text: &str, known: &Known) -> bool {
    text.char_indices().any(|(at, _)| {
        let ends = text[at..].char_indices().skip(1).map(|one| at + one.0);
        let mut ends = ends.chain([text.len()]).take(MOST_NAME_CHARS);
        ends.any(|end| {
            let who = known.people.get(&text[at..end]);
            who.is_some_and(|who| *who != known.who)
        })
    })
}

/// 被别人弄走的是没了，“土匪抢走了怀表”也是。自己拿走的说不准后来怎么样，“收了起来”是还在手里。
fn taken(
    (before, word, after): (&str, &str, &str),
    name: &str,
    (theft, yes): (bool, bool),
    known: &Known,
) -> Option<State> {
    // “把怀表给带走了”的“给”不是说被谁。“一把抢走”的“把”不是。
    let ba = before.rfind(['把', '将']).filter(|&at| {
        !before[..at].ends_with(|c| NUMBERS.contains(c)) && !before[at..].starts_with("将军")
    });
    let thing = before.find(name);
    let by = BY_OTHERS
        .iter()
        .filter_map(|word| before.rfind(word).map(|at| at + word.len()))
        .max()
        .filter(|_| ba.is_none());
    let by = by.or(word.starts_with('被').then_some(before.len()));
    let who = match (ba, by, thing) {
        (Some(at), ..) => &before[..at],
        (_, Some(at), _) => &before[at..],
        // “怀表周敏带走了”。“周敏的怀表带走了”没说是谁。
        (_, _, Some(at)) => &before[at + name.len()..],
        _ => before,
    };
    let who = doer(who, known);
    if !yes {
        // “怀表没被带走”。“没把怀表带走”是撂下了。
        return (theft || by.is_some()).then_some(State::Held);
    }
    let away = after.starts_with("起来");
    let lost = match who {
        Doer::Own => false,
        Doer::Other => !away,
        Doer::Unclear => by.is_some() && !away,
        Doer::Unsaid => by.is_some() && !away || theft && thing.is_some() && ba.is_none(),
    };
    if lost {
        return Some(State::Lost);
    }
    let own = who == Doer::Own || by.is_none() && who != Doer::Other;
    (away && own).then_some(State::Held)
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
fn named<'t>(said: Said<'t>, own: &str) -> Option<Called<'t>> {
    let text = said.text.split([':', '|']).next()?;
    let first = clauses(text).next().map(|clause| lead(clause, own));
    if let Some((name, left)) = first
        && !happened(name)
        && let (name, left) = bare(name, left)
        && fits(name)
    {
        let sure = said.normalized;
        return Some(Called {
            name,
            left: left || sure,
            right: sure,
            object: None,
        });
    }
    clauses(text).find_map(|clause| {
        let (name, left) = lead(clause, own);
        let (end, right, object) = ended(name).unwrap_or_else(|| {
            let end = until(name, &[THEN, DONE]);
            (end.unwrap_or(name.len()), false, None)
        });
        let (name, left) = bare(&name[..end], left);
        // “派克钢笔丢了”“金怀表送给周敏”：打头的就是它。
        let left = left || right;
        fits(name).then_some(Called {
            name,
            left,
            right,
            object,
        })
    })
}

/// 到这些词里最靠前的那个为止。前面只剩“旧”“皮”的不算：“旧放大镜”“皮带在桌上”。
fn until(text: &str, lists: &[&[&str]]) -> Option<usize> {
    let words = lists.iter().flat_map(|list| list.iter());
    let ends = words.filter_map(|word| text.find(word));
    ends.filter(|&at| !like(&text[..at])).min()
}

/// 写着东西出了事的，名字到哪里为止；和说不说得准：出了事，后面又没有跟着另一样东西的才准，跟着的也给出来。
/// “打碎了花瓶”，前面的不知道是什么；“掉进江里”“送给周敏”“当了路费”，前面的就是。
fn ended(text: &str) -> Option<(usize, bool, Option<&str>)> {
    const INTO: &[&str] = &["进", "入", "到", "在", "于", "成", "给", "与", "予", "人"];
    let all = mentions(text, &EVENTS);
    let places: Vec<usize> = text.char_indices().map(|one| one.0).collect();
    let place = |at: usize| places.get(at).copied().unwrap_or(text.len());
    let first = place(all.iter().find(|one| one.at.0 > 0)?.at.0);
    let end = until(&text[..first], &[THEN]).unwrap_or(first);
    let last = all.last()?;
    let (word, after) = (
        &text[place(last.at.0)..place(last.at.1)],
        text[place(last.at.1)..].trim_start_matches(|c| "了失掉走来回去起".contains(c)),
    );
    let given = [HANDED, TRADED].iter().any(|list| list.contains(&word));
    let object = uncounted(after);
    let right = after.is_empty()
        || given
        || ends_with_any(word, INTO)
        || starts_with_any(after, INTO)
        || starts_with_any(object, GOODS);
    let name = text[..end].trim_end_matches(|c| "早就也又已经都弄".contains(c));
    let sure = right && !name.contains(|c| HAPPENING.contains(c));
    Some((name.len(), sure, (!right).then_some(object)))
}

/// 去掉东西前面的话，从它的名字说起；和前头说不说得准：“掏出”“那块”“父亲留下的”后面的，就是从那里起。
fn lead<'t>(clause: &'t str, own: &str) -> (&'t str, bool) {
    // “怀表（父亲遗物）”“怀表一块”
    let clause = clause.split(['（', '(']).next().unwrap_or(clause);
    let clause = clause
        .strip_suffix(|c| MEASURES.contains(c))
        .and_then(|rest| rest.strip_suffix(|c| NUMBERS.contains(c)))
        .filter(|rest| !rest.is_empty())
        .unwrap_or(clause);
    let mut parts = clause.rsplit('的');
    let mut name = parts.find(|part| !part.is_empty()).unwrap_or(clause);
    let mut sure = !clause.starts_with(name);
    // “周敏把怀表”“从怀里掏出那块怀表”。“一把手枪”不是。
    for word in HOLDING.iter().chain(&["把", "将"]) {
        if let Some((before, after)) = name.rsplit_once(word)
            && !after.is_empty()
            // “一把手枪”“把怀表掏出来”
            && !before.ends_with(|c| NUMBERS.contains(c))
            && !(after.starts_with(['来', '去', '了', '看']) && !before.is_empty())
        {
            name = after;
            sure = true;
        }
    }
    loop {
        let before = name;
        name = skip_own(name, own);
        name = strip(name, &[SAID_BEFORE]);
        let rest = strip(name, &[LOST, RECOVERED, ANOTHER, TAKEN, CARRIED, GOT]);
        sure |= rest.len() < name.len();
        name = rest.trim_start_matches(|c| {
            "了着过又还仍也在是再没未不能曾".contains(c) || HOLDING_ONE.contains(c)
        });
        if name == before {
            break;
        }
    }
    (name, sure)
}

/// 去掉叫法开头的“一块”“那支”。有这几个字，后面的就是它的叫法。
fn bare(name: &str, sure: bool) -> (&str, bool) {
    let bare = uncounted(name);
    if bare.is_empty() || bare == name {
        (name, sure)
    } else {
        (bare, true)
    }
}

/// 去掉开头的一个词，几个词都对得上的去掉最长的。
fn strip<'t>(text: &'t str, lists: &[&[&str]]) -> &'t str {
    let words = lists.iter().flat_map(|list| list.iter());
    let rests = words.filter_map(|word| text.strip_prefix(word));
    rests.min_by_key(|rest| rest.len()).unwrap_or(text)
}

/// 去掉开头的“一块”“那支”“几封”，和“块怀表”的“块”。“二胡”的“二”、“口琴”的“口”不是。
fn uncounted(text: &str) -> &str {
    let rest = text.trim_start_matches(|c| NUMBERS.contains(c));
    let bare = rest.trim_start_matches(|c| MEASURES.contains(c));
    let counted = if rest.len() < text.len() {
        bare.len() < rest.len() || rest.is_empty() || text.starts_with(['那', '这', '几'])
    } else {
        bare.is_empty() || !single(bare)
    };
    if counted { bare } else { text }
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
            who: 0,
            people: &HashMap::new(),
            things: &things,
        };
        fn said(text: &str, normalized: bool) -> Said<'_> {
            Said { text, normalized }
        }
        let named = |value: &str| possession(value, said(value, false), &known);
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
                possession(value, said("怀表", true), &known),
                Some(("怀表".into(), state)),
                "{value}"
            );
        }
        assert_eq!(named("没有怀表"), None);
        assert_eq!(named("想买一块怀表"), None);
    }
}
