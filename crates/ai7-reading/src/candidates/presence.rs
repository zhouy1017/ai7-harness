//! 说到死、丧事、念起谁的时候，这个人在不在场：是他自己在做什么，还是别人给他办后事、说起他。
//!
//! 看他的名字在那句话里站在哪里。看不出来的说看不出来，由调用方记下，不当他在，也不不声不响地放过。

use super::{
    life::{DEAD, UNSURE},
    words::{clauses, has, mentions},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Presence {
    Here,
    /// 说的是他的后事，或者只是念起他。
    Gone,
    Unsure,
}
use Presence::{Gone, Here, Unsure};

/// 带着“死”“魂”“坟”这些字，说的却不是丧事。
const HARMLESS: &[&str] = &[
    "死胡同",
    "死牢",
    "死角",
    "死党",
    "死敌",
    "死对头",
    "死心塌地",
    "死心",
    "死死",
    "死守",
    "死战",
    "死命",
    "死路",
    "死水",
    "死寂",
    "死板",
    "拼死",
    "冒死",
    "誓死",
    "该死",
    "吓死",
    "气死",
    "魂飞魄散",
    "魂不附体",
    "魂不守舍",
    "失魂落魄",
    "神魂颠倒",
    "惊魂",
    "灵魂",
    "苦思冥想",
    "冥思苦想",
    "冥想",
    "冥冥",
    "棺材铺",
    "寿材铺",
    "乱葬岗",
    "回忆录",
    "记忆",
    "失忆",
    "墓志铭",
    "埋伏",
    "埋头",
    "埋没",
    "埋怨",
    "得要死",
    "得半死",
    "昏死过去",
    "昏死",
    "宁死不屈",
    "视死如归",
    "不死心",
];
/// 说的是没死、不知死活：是不是他在场，不看这几个字。
const NOT_DEAD: &[&str] = &["死里逃生", "九死一生", "生死", "死活"];

/// 说到这些，才要看他是哪一头。
const AFTERWARDS: &[&str] = &[
    "葬", "殡", "祭", "悼", "灵柩", "灵堂", "灵位", "灵前", "守灵", "停灵", "牌位", "坟", "墓",
    "碑", "遗体", "遗像", "遗物", "遗骨", "遗骸", "遗嘱", "遗书", "遗志", "遗愿", "遗言", "遗孀",
    "遗孤", "遗产", "骨灰", "骨头", "忌日", "周年", "头七", "尸", "棺", "冥", "魂", "梦见", "梦到",
    "托梦", "追认", "追授", "纪念", "缅怀", "生前", "身后", "后事", "丧", "孝", "火化", "入殓",
    "入土", "长眠", "埋", "想起", "想念", "忆", "怀念", "提起", "谈起", "说起", "谈到", "说到",
    "提到", "死", "噩耗", "哭", "讲起", "讲到", "聊起", "聊到", "谈及", "说及", "提及", "念叨",
    "念起", "烧纸", "上香", "纸钱", "报仇", "显灵", "英灵",
];

/// 名字后面（隔着“的”“已经”也算）跟着这些，就是他死了、是他的后事。
const HIS_END: &[&str] = &[
    "死讯",
    "死因",
    "死期",
    "死状",
    "死后",
    "噩耗",
    "葬礼",
    "葬在",
    "葬于",
    "葬身",
    "安葬在",
    "安葬于",
    "下葬",
    "丧",
    "后事",
    "灵柩",
    "灵堂",
    "灵位",
    "灵前",
    "停灵",
    "牌位",
    "棺",
    "遗",
    "尸",
    "骨灰",
    "骨头",
    "坟",
    "墓",
    "碑",
    "忌日",
    "头七",
    "生前",
    "身后",
    "追悼会",
    "周年",
    "入殓",
    "入土",
    "出殡",
    "火化",
    "长眠",
    "埋在",
    "埋于",
    "魂",
    "托梦",
    "追认",
    "追授",
    "名字",
    "纪念馆",
    "纪念碑",
    "纪念堂",
    "纪念会",
    "显灵",
    "英灵",
    "在天之灵",
];
/// 跟在“被”后面的。“老魏安葬了战友”是他在做事，“老魏被安葬”才是他的后事。
const DONE_TO_HIM: &[&str] = &["葬", "安葬", "祭", "悼", "追", "火化"];
/// 下手的是他，死的是后面写着的那个；或者死的是他家里人：“老魏死了儿子”。
const KILLING: &[&str] = &["打死", "害死"];
const FAMILY: &[&str] = &[
    "儿", "女", "爹", "娘", "父", "母", "老婆", "媳妇", "丈夫", "男人", "妻", "孙", "兄", "弟",
    "姐", "妹", "老伴",
];
/// 名字和“死了”中间隔着这些，说的还是他。
const BETWEEN: &[&str] = &[
    "已经",
    "早已",
    "早就",
    "刚刚",
    "不幸",
    "当场",
    "当天",
    "当夜",
    "当晚",
    "当日",
    "连夜",
    "终于",
    "最终",
    "最后",
    "突然",
    "忽然",
    "因病",
    "因伤",
    "中弹",
    "中枪",
    "坠崖",
    "坠江",
    "落水",
    "溺水",
    "投江",
    "投河",
    "跳江",
    "跳河",
    "跳楼",
    "上吊",
    "服毒",
    "失足",
    "病重",
    "伤重",
    "重伤",
    "不治",
    "遇刺",
    "力竭",
    "英勇",
    "壮烈",
    "光荣",
    "抢救无效",
    "先生",
    "同志",
    "的",
    "之",
    "已",
    "早",
    "就",
    "刚",
    "也",
    "都",
    "竟",
    "又",
    "仍",
    "还",
];
/// 名字前面是这些：念起他、祭他、葬他，或者听到了他的消息。
const ABOUT_HIM: &[&str] = &[
    "葬", "埋", "祭", "祭奠", "祭拜", "祭扫", "吊唁", "悼念", "追悼", "哀悼", "缅怀", "怀念",
    "纪念", "追念", "想起", "想念", "忆", "忆起", "回忆", "记起", "念起", "提起", "提到", "说起",
    "说到", "谈起", "谈到", "梦见", "梦到", "得知", "听说", "听到", "查清", "哭", "收殓", "火化",
    "讲起", "讲到", "聊起", "聊到", "谈及", "说及", "提及", "念叨", "忆及", "追忆",
];
/// 名字前面是这些：两个人在一起。
const WITH_HIM: &[&str] = &[
    "和",
    "与",
    "跟",
    "同",
    "陪",
    "陪着",
    "带",
    "带着",
    "领",
    "领着",
    "随",
    "跟着",
    "约",
    "向",
    "对",
    "请",
    "叫",
    "拉",
    "拉着",
    "问",
    "告诉",
    "劝",
    "遇见",
    "碰见",
    "撞见",
    "看见",
    "扶",
    "扶着",
    "搀着",
    "背着",
    "找",
    "找到",
    "催",
    "派",
    "让",
    "由",
    "等",
    "围着",
    "及",
    "、",
    "交给",
    "递给",
    "送给",
    "还给",
    "转交",
    "托付给",
    "寄给",
    "帮",
    "帮着",
];
/// 名字前面是这些，后面又是丧事：给他办的。
const FOR_HIM: &[&str] = &["给", "为", "替", "把", "将"];
const FUNERAL: &[&str] = &[
    "坟", "墓", "殡", "葬", "灵", "尸", "丧", "碑", "祭", "悼", "棺", "魂", "冥", "孝", "追认",
    "追授", "遗像", "殓", "后事", "忌日", "周年", "头七", "火化", "埋", "烧纸", "上香", "纸钱",
];
/// 他自己听到、看到别人死了。
const HE_LEARNS: &[&str] = &[
    "得知", "知道", "听", "获悉", "接到", "收到", "目睹", "看", "眼看", "亲眼", "眼见", "守", "陪",
    "照", "送", "等", "梦", "想", "忆", "说", "谈", "提", "问", "查", "见", "发现", "怀疑", "担心",
    "以为", "怕", "哭", "为", "替", "给", "和", "与", "跟", "同", "带", "把", "害",
];
/// 名字前面只说了什么时候的，末一个字多半是这些。
const TIME_TAILS: &str = "时后前天年月日晚夜里上中春夏秋冬早午初末底是而但却";
/// 一起说的几个人，和最多是几个人。
const TOGETHER: &[(&str, usize)] = &[
    ("两人", 2),
    ("二人", 2),
    ("俩人", 2),
    ("他俩", 2),
    ("他们俩", 2),
    ("两个人", 2),
    ("夫妻", 2),
    ("夫妇", 2),
    ("父子", 2),
    ("母女", 2),
    ("兄弟俩", 2),
    ("三人", 3),
    ("三个人", 3),
    ("四人", 4),
];

/// 去掉那些带着“死”“魂”却不相干的词。
pub(super) fn plain(text: &str) -> String {
    without(text, HARMLESS)
}

fn bare(text: &str) -> String {
    without(&plain(text), NOT_DEAD)
}

fn without(text: &str, words: &[&str]) -> String {
    let mut text = text.to_owned();
    for word in words {
        text = text.replace(word, "");
    }
    text
}

/// 从头去掉 `words` 里的词，去到没有为止。
fn skip<'t>(mut text: &'t str, words: &[&str]) -> &'t str {
    while let Some(rest) = words.iter().find_map(|word| text.strip_prefix(word)) {
        text = rest;
    }
    text
}

fn starts(text: &str, words: &[&str]) -> bool {
    words.iter().any(|word| text.starts_with(word))
}

fn ends(text: &str, words: &[&str]) -> bool {
    words.iter().any(|word| text.ends_with(word))
}

fn dead(text: &str) -> bool {
    mentions(text, &[DEAD]).iter().any(|one| one.yes)
}

/// 名字后面的话说的是不是他自己死了、他的后事。
fn his_end(after: &str) -> Presence {
    let rest = skip(after, BETWEEN);
    let done = rest
        .strip_prefix("被人")
        .or_else(|| rest.strip_prefix('被'));
    if starts(rest, HIS_END) || done.is_some_and(|done| starts(done, DONE_TO_HIM)) {
        return Gone;
    }
    // “老魏被埋在瓦砾下”“老魏家出殡”：是死是活、是不是他，说不准。
    let buried = done.is_some_and(|done| starts(done, &["埋", "掩埋"]));
    if buried || rest.starts_with('家') && has(rest, FUNERAL) {
        return Unsure;
    }
    let mut said = mentions(rest, &[DEAD]).into_iter().filter(|one| one.yes);
    let Some(death) = said.next() else {
        return Here;
    };
    let left: String = rest.chars().skip(death.at.1).collect();
    if death.at.0 == 0 {
        let whom = left.trim_start_matches('了');
        let killed =
            starts(rest, KILLING) && !whom.is_empty() && !starts(whom, &["在", "于", "的"]);
        let lost = rest.starts_with("死了") && starts(whom, FAMILY);
        return if killed || lost { Here } else { Gone };
    }
    // “老魏在渡江时牺牲”是他，“老魏目睹战友牺牲”“老魏带着病死的战友”是别人。
    let last = left.is_empty() || left == "了" || starts(&left, &["在", "于"]);
    if !last || starts(rest, HE_LEARNS) {
        Here
    } else if starts(rest, &["在", "于", "因", "被", "遭", "死"]) {
        Gone
    } else {
        Unsure
    }
}

/// 一个分句里，名字前面是 `before`、后面是 `after`。
fn clause(before: &str, after: &str) -> Presence {
    let own = his_end(after);
    let before = before.trim_end_matches(['了', '过', '起', '着']);
    let told = |words: &[&str]| {
        let words = words
            .iter()
            .map(|word| word.trim_end_matches(['了', '过', '起', '着']));
        let mut words = words.filter(|word| !word.is_empty());
        words.any(|word| before.ends_with(word))
    };
    if own == Gone || told(ABOUT_HIM) {
        Gone
    } else if told(WITH_HIM) {
        own
    } else if ends(before, FOR_HIM) {
        // “给老魏上坟”“把老魏葬在后山”。“把老魏叫到跟前说起往事”不是。
        if has(after, FUNERAL) { Gone } else { Unsure }
    } else if before.is_empty() || before.ends_with(|c| TIME_TAILS.contains(c)) {
        own
    } else {
        Unsure
    }
}

/// 一件事里，叫这些名字的人在不在场。`count` 是这件事一共有几个人。
pub(super) fn at_event(gist: &str, names: &[&str], count: usize) -> Presence {
    let gist = bare(gist);
    let trouble = |text: &str| has(text, AFTERWARDS) || dead(text);
    if !trouble(&gist) {
        return Here;
    }
    let mut named = false;
    let mut found = None;
    for text in clauses(&gist) {
        let spot = names
            .iter()
            .filter_map(|name| Some((text.find(name)?, *name)))
            .min_by_key(|one| (one.0, usize::MAX - one.1.len()));
        let one = match spot {
            Some((at, name)) => {
                named = true;
                if !trouble(text) {
                    continue;
                }
                clause(&text[..at], &text[at + name.len()..])
            }
            // “老魏病重，当夜去世”
            None if named && his_end(text) == Gone => Gone,
            None => continue,
        };
        let old = found.unwrap_or(one);
        found = Some(match (old, one) {
            (Gone, _) | (_, Gone) => Gone,
            (Unsure, _) | (_, Unsure) => Unsure,
            _ => Here,
        });
    }
    if named {
        return found.unwrap_or(Here);
    }
    // 没提他的名字：“两人去给周老爷送葬”就是他们两个；别的看不出来。
    let together = TOGETHER
        .iter()
        .any(|&(word, most)| gist.starts_with(word) && count <= most);
    if together { Here } else { Unsure }
}

/// 说的是坟边、灵堂前的什么地方，人在那里，不是埋在那里。
const BESIDE: &[&str] = &[
    "旁", "边", "附近", "对面", "前", "后面", "外", "左近", "不远",
];
const GRAVES: &[&str] = &[
    "坟地",
    "坟场",
    "坟头",
    "坟山",
    "坟",
    "墓地",
    "墓园",
    "墓碑",
    "墓",
    "碑",
    "灵堂",
    "灵位",
    "牌位",
    "灵柩",
    "棺材",
    "殡仪馆",
    "停尸房",
];
const BURIED: &[&str] = &[
    "埋", "葬", "长眠", "牌位", "灵位", "骨灰", "骨头", "遗骨", "遗骸", "尸", "遗体", "灵柩", "棺",
    "停灵", "碑", "坟里", "墓里",
];

/// 说在哪里的一句话，人是不是活着在那里。
pub(super) fn at_place(text: &str) -> Presence {
    let mut text = bare(text);
    for grave in GRAVES {
        for beside in BESIDE {
            text = text.replace(&format!("{grave}{beside}"), "");
        }
    }
    if dead(&text) || has(&text, BURIED) {
        Gone
    } else if has(&text, &["坟", "墓", "灵堂", "殡", "祭", "阴间", "黄泉"]) {
        Unsure
    } else {
        Here
    }
}

/// 伤病：说的是遗体，或者说他死了，就不在了。
pub(super) fn in_health(text: &str) -> Presence {
    let text = bare(text);
    if has(&text, &["遗体", "尸", "火化", "骨灰"]) {
        Gone
    } else if !dead(&text) {
        Here
    } else if has(&text, UNSURE) {
        // “快死了”
        Unsure
    } else {
        Gone
    }
}

/// 知道了什么，人就还在，不管知道的是谁死了；说的是生前、临终的不算。
pub(super) fn in_mind(text: &str) -> Presence {
    let gone = has(text, &["生前", "死前", "死后", "临终", "临死", "遗言"]);
    if gone { Gone } else { Here }
}
