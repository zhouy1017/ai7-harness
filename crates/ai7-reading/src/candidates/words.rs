//! 几条规则共用的认词。

use super::number::leading;

/// 拿一种说法去看叙述里有没有合得上的时候，最多和这么多种不同的说法逐个看“是不是说得更细”，
/// 再多只看有没有一样的。一个人的一样事有这么多种说法，多半是归一坏了。
pub(super) const COMPARED: usize = 16;

pub(super) fn has(text: &str, words: &[&str]) -> bool {
    words.iter().any(|word| text.contains(word))
}

/// 一句话里提到的一个词。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Mention {
    /// 是第几张词表里的。
    pub list: usize,
    /// 说的是有这回事。“没能找回来”“不在世”“治不好”是假。
    pub yes: bool,
    /// 说的是有，同一个分句前头却还有个“没”，不知道管不管得到：“没几个活着回来的”“没人见他找回来”。
    pub vague: bool,
    /// 从第几个字到第几个字。
    pub at: (usize, usize),
}

/// 一个个分句。
pub(super) fn clauses(text: &str) -> impl Iterator<Item = &str> {
    let all = text.split(PAUSES);
    all.map(str::trim).filter(|part| !part.is_empty())
}

const PAUSES: [char; 11] = ['，', '。', '；', '！', '？', '、', ',', ';', '!', '?', '\n'];

/// 说没有这回事的字。
const DENYING: &[&str] = &["没", "未", "不", "无", "难以", "很难"];
/// 跟在词后面，说的也是没有这回事：“死不了”“复明无望”。
const IN_VAIN: &[&str] = &["不了", "不成", "无望", "未果"];
/// “装不起假肢”“用不上假肢”：前一个字是“不”。
const UNABLE: &str = "起上动成";
/// 说不准有没有。
const UNCERTAIN: &[&str] = &["不一定", "未必", "不见得", "不知道", "不知"];
/// 夹在“没”和后面那个词中间，不改意思的字。
const BETWEEN: &[&str] = &[
    "来得及",
    "有",
    "能够",
    "能",
    "可能",
    "可以",
    "可",
    "人",
    "谁",
    "任何",
    "一个",
    "一",
    "个",
    "曾经",
    "曾",
    "被",
    "真正",
    "真的",
    "真",
    "的",
    "地",
    "再次",
    "再",
    "得以",
    "得",
    "办法",
    "法子",
    "法",
    "力",
    "望",
    "钱",
    "机会",
    "本事",
    "会",
    "肯",
    "敢",
    "愿",
    "应该",
    "该",
    "全部",
    "完全",
    "全",
    "都",
    "彻底",
    "及时",
    "是",
    "去",
    "太",
    "大",
];
/// 后面跟着一个人、一样东西：“没能把他救活”“没把那块表找回来”。
const OPENING: &str = "把将给让替帮从";
/// 有这些字，就是另起了一层意思，前面的“没”管不到后面。
const TURNING: &str = "就才又再终竟却已后而但倒仍了";
/// “没能把……找回来”中间最多隔几个字。
const REACH: usize = 12;

/// 带着“没”“未”“无”，不是说没有这回事。
const NOT_DENYING: &[&str] = &[
    "没过",
    "没多",
    "没几天",
    "没几年",
    "没几日",
    "没几个月",
    "没等",
    "没想",
    "没料",
    "没收",
    "没落",
    "没命",
    "没头",
    "没脸",
    "没日没夜",
    "未婚",
    "未来",
    "未时",
    "无意",
    "无端",
    "无名",
    "无论",
    "无比",
    "无锡",
    "无线",
    "无数",
    "无家可归",
    "无奈",
];

/// 这几个字里有没有一个不知道管到哪里的“没”。
fn unsettled(chars: &[char]) -> bool {
    let mut text: String = chars.iter().collect();
    for word in NOT_DENYING {
        text = text.replace(word, "就");
    }
    let last = text.rfind(['没', '未', '无']);
    last.is_some_and(|at| !text[at..].contains(|c| TURNING.contains(c)))
}

/// 照先后给出这句话里提到的词，和各是怎么说的。几个词从同一个字开头时认最长的，认过的字不再认。
/// “能不能救活”这样问的不算提到。
pub(super) fn mentions(text: &str, lists: &[&[&str]]) -> Vec<Mention> {
    let chars: Vec<char> = text.chars().collect();
    let mut found = Vec::new();
    let mut at = 0;
    // 眼下这个分句里，还没有归到哪个词名下的话从哪里起。
    let mut free = 0;
    while at < chars.len() {
        if PAUSES.contains(&chars[at]) {
            free = at + 1;
        }
        let mut best: Option<(usize, usize, bool)> = None;
        for (list, words) in lists.iter().enumerate() {
            for word in *words {
                let (len, split) = match length(&chars[at..], word) {
                    Some(found) => found,
                    None => continue,
                };
                if best.is_none_or(|best| len > best.0) {
                    best = Some((len, list, split));
                }
            }
        }
        let Some((len, list, split)) = best else {
            at += 1;
            continue;
        };
        let vain = leading(&chars[at + len..], IN_VAIN).is_some();
        let denied = if split || vain {
            Some(true)
        } else {
            denied(&chars[..at])
        };
        found.extend(denied.map(|denied| Mention {
            list,
            yes: !denied,
            vague: !denied && unsettled(&chars[free..at]),
            at: (at, at + len),
        }));
        at += len;
        free = at;
    }
    found
}

/// 开头是不是这个词，占几个字。“找到”也认“找不到”，那是没有这回事。
fn length(chars: &[char], word: &str) -> Option<(usize, bool)> {
    let mut letters = word.chars();
    if letters.next() != chars.first().copied() {
        return None;
    }
    let len = word.chars().count();
    if letters.zip(1..).all(|(c, at)| chars.get(at) == Some(&c)) {
        return Some((len, false));
    }
    let last = word.chars().next_back();
    let split = len == 2 && chars.get(1) == Some(&'不') && chars.get(2).copied() == last;
    split.then_some((3, true))
}

/// 眼前这个词前面的话说的是不是“没有”。两个“不”抵掉。问“是不是”、说“不一定”的说不上，是 `None`。
fn denied(before: &[char]) -> Option<bool> {
    let left = bare(before);
    if UNCERTAIN.iter().any(|word| ends(before, word)) {
        return None;
    }
    let Some(rest) = undenied(left) else {
        // “没能把他救活”
        let left = object(before).map(|start| bare(&before[..start]));
        return Some(left.is_some_and(|left| undenied(left).is_some()));
    };
    // “要不是”说的是有这回事。
    if ends(left, "要不") {
        return Some(false);
    }
    // “能不能”“有没有”“是不是”。
    let asking = ends(left, "不") || ends(left, "没");
    if asking && rest.last().is_some() && rest.last() == before.get(left.len()) {
        return None;
    }
    Some(undenied(bare(rest)).is_none())
}

/// 末尾是“没”“不”的，给出它前面的话。
fn undenied(chars: &[char]) -> Option<&[char]> {
    if let [rest @ .., '不', last] = chars
        && UNABLE.contains(*last)
    {
        return Some(rest);
    }
    let word = DENYING.iter().find(|word| ends(chars, word))?;
    Some(&chars[..chars.len() - word.chars().count()])
}

/// 去掉末尾那些不改意思的字。
fn bare(mut chars: &[char]) -> &[char] {
    while let Some(word) = BETWEEN.iter().find(|word| ends(chars, word)) {
        chars = &chars[..chars.len() - word.chars().count()];
    }
    chars
}

fn ends(chars: &[char], word: &str) -> bool {
    let len = word.chars().count();
    chars.len() >= len && chars[chars.len() - len..].iter().copied().eq(word.chars())
}

/// 前面隔着“把他”“把那块表”的，从第几个字起。
fn object(before: &[char]) -> Option<usize> {
    let near = before.len().saturating_sub(REACH)..before.len();
    for at in near.rev() {
        let c = before[at];
        if OPENING.contains(c) {
            return Some(at);
        }
        if TURNING.contains(c) || !c.is_alphanumeric() {
            return None;
        }
    }
    None
}

/// 这些词最后一次提到是怎么说的，没提到的是 `None`。
/// 前后说了几遍的以最后一遍为准：“一直没找到，前年才找回来”。
pub(super) fn says(text: &str, words: &[&str]) -> Option<bool> {
    mentions(text, &[words]).last().map(|one| one.yes)
}

/// 书里自己认了先前写错：“先前记错了”“更正”。
/// 光说“其实”“应是”的不算：多半是在说外貌、揭身份，不是更正前面的话。
pub(super) fn corrects(text: &str) -> bool {
    let words = [
        "更正", "记错", "错记", "误记", "弄错", "搞错", "说错", "写错", "误写", "算错", "记岔",
        "记混", "弄混", "有误", "之误",
    ];
    says(text, &words) == Some(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saying_so_and_saying_not() {
        let found = |text: &str| {
            says(
                text,
                &["找回", "找到", "治好", "活着", "救活", "死", "假肢"],
            )
        };
        for text in [
            "找回来了",
            "不久找回来了",
            "没过多久就找回来了",
            "没几天找回来了",
            "不料找回来了",
            "好不容易找回来了",
            "不得不治好",
            "要不是救活了他",
            "没收的那块找回来了",
            "一直没找到，前年才找回来",
            "没死，活着",
            "不幸战死",
            "不治身死",
            "不甘受辱投江死了",
            "没等天亮死了",
            "无钱医治病死",
            "不是没有找到",
        ] {
            assert_eq!(found(text), Some(true), "{text}");
        }
        for text in [
            "没找回来",
            "没能找回来",
            "再也没有找到",
            "从未找到",
            "谁也没找到",
            "没有一个人活着",
            "没能把他救活",
            "没把父亲留下的那块怀表找回来",
            "没有人把他救活",
            "没钱治好",
            "无法治好",
            "不可能治好",
            "难以治好",
            "治不好",
            "找不到",
            "救不活了",
            "死不了",
            "找回无望",
            "装不起假肢",
            "没死",
            "找回来过，后来又丢了，再没找到",
        ] {
            assert_eq!(found(text), Some(false), "{text}");
        }
        for text in [
            "不知道是不是活着",
            "问他能不能治好",
            "有没有找到",
            "未必找到",
            "在家",
        ] {
            assert_eq!(found(text), None, "{text}");
        }
        assert!(corrects("十二岁，先前记错了") && corrects("前文有误"));
        for text in ["其实三十岁", "应是三十岁", "并没有记错", "实际是文书"] {
            assert!(!corrects(text), "{text}");
        }
    }
}
