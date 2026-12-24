//! 分词、否定词、数字和名称，以及“改动碰到了哪些关键词”。
//!
//! 分词用 `jieba-rs` 自带的词典（版本由 `Cargo.lock` 锁定），不开新词猜测。下面几张表随程序打包，
//! 只能在这里改；改了要连同 `tests/fixtures09/text/words.json` 一起核对。
//!
//! `jieba-rs` 用浮点数的对数比较切法。两种切法的可能性恰好一样大时，不同平台的取舍理论上可能不同；
//! 换不掉，靠上面那份样例在两个平台上各跑一遍来盯。

use std::{ops::Range, sync::LazyLock};

use aho_corasick::AhoCorasick;
use jieba_rs::Jieba;

use crate::{
    TextRange,
    align::{Item, align, half_width},
    diff,
    position::Units,
    sentences,
};

/// 出现就算否定的字。所在的词列在 [`NOT_NEGATION`] 里的除外。
const NEGATIVE: &str = "不没未无非勿沒無";

/// 带着否定字、但不表示否定的词。漏列一个只会多核对一次，错列一个会漏掉改反的意思，所以只收拿得准的。
#[rustfmt::skip]
const NOT_NEGATION: &[&str] = &[
    "不但", "不光", "不单", "不仅", "不仅仅", "不独", "不断", "接连不断", "连续不断", "源源不断",
    "不管", "不管怎样", "不论", "不论是", "不过", "只不过", "不久", "不久前", "前不久", "不时",
    "时不时", "不多时", "不一会", "不一会儿", "不禁", "不由", "不由得", "不由自主", "不料",
    "不妨", "不惜", "不愧", "不愧为", "不免", "不然", "要不然", "要不是", "动不动", "差不多",
    "大不了", "了不起", "了不得", "不得了", "对不起", "对不住", "好不容易", "说不定", "怪不得",
    "恨不得", "巴不得", "冷不防", "不好意思", "不列颠", "大不列颠", "美索不达米亚", "那不勒斯",
    "不锈钢", "不动产", "没收", "淹没", "淹没区", "出没", "出没无常", "神出鬼没", "全军覆没",
    "覆没", "沉没", "吞没", "没落", "没入", "隐没", "湮没", "埋没", "掩没", "陷没", "浸没",
    "辱没", "籍没", "抄没", "罚没", "罚没款", "没药", "没食子酸", "没顶", "没齿难忘", "没齿不忘",
    "未来", "未来主义", "未来派", "未来学", "未免", "未婚妻", "未婚夫", "未央", "未央宫",
    "未名湖", "未名湖畔", "己未", "乙未", "癸未", "丁未", "辛未", "雷克雅未克", "无论", "无论是",
    "无论如何", "无非", "无比", "无产阶级", "无产者", "无线", "无线电", "无线电波", "无线电通信",
    "无锡", "无锡市", "无名指", "非常", "非常少", "非洲", "非洲人", "非洲杯", "非洲狮", "非洲鳄",
    "黑非洲", "南非", "北非", "东非", "西非", "中非", "亚非", "亚非拉", "西南非", "南非共和国",
    "中非共和国", "东非大裂谷", "索非亚", "苏非", "韩非", "韩非子", "阿非利加", "是非",
    "是非曲直", "大是大非", "是是非非", "搬弄是非", "惹是生非", "无事生非", "似是而非",
    "啼笑皆非", "想入非非", "胡作非为", "为非作歹", "除非", "莫非", "非但", "非得", "非凡",
    "热闹非凡", "勿忘我", "勿忘草", "勿吉",
];

/// “别”和“否”多半不表示否定，只认这些词。
#[rustfmt::skip]
const NEGATION: &[&str] = &[
    "别", "別", "千万别", "可别", "快别", "别说", "别提", "别管", "别动", "别吵", "别哭", "别碰",
    "别理", "别怕", "别急", "别怪", "别见怪", "别介意", "别以为", "别做声", "别作声", "别忘了",
    "别忘记", "别打我", "别找我", "别跟我", "别当真", "别着急", "别睡了", "别去了", "别喝了",
    "别傻了", "别生气", "别老是", "别胡说", "别误会", "别谦虚", "别过来", "别出去", "别上去",
    "别上来", "别下去", "别下", "别错过", "别难过", "别搞", "别搬", "别挤", "别揍", "别踢",
    "别跑", "别闹", "别逃", "别睡", "别走", "别拿", "否", "否认", "矢口否认", "否定", "全盘否定",
    "彻底否定", "否定一切", "否决",
];

const CHINESE_DIGITS: &str =
    "〇零一二两三四五六七八九十百千万亿廿卅壹贰叁肆伍陆柒捌玖拾佰仟萬億兩半";
/// 紧跟在数字后面，和数字算一处：改了它，日期、年龄、时间就变了。
const UNITS: &str = "岁歲年月日号天周点點时時分秒刻旬钟鐘%％‰";
/// 在数字前面，和数字算一处：第三、初八、星期五、周二、礼拜六。
const ORDINALS: &str = "第初星期礼拜周";
/// 数字后面跟着它们，仍是在数数。
const MEASURES: &str = "个個位名次回遍只条張张件块块本册页章节层间座家口头匹辆艘棵朵杯碗瓶句声步里尺寸丈米斤元角倍成人份";
/// 全是数字、单独用时却不是数量的词。
const NOT_NUMBER: &[&str] = &["一一", "万一", "十分", "一时", "一点", "千万", "万千"];

static DICTIONARY: LazyLock<Jieba> = LazyLock::new(Jieba::new);

/// 关键词的种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum KeywordKind {
    /// 调用方给的名称、别名、称谓。
    Name,
    /// 数字、日期、年龄。
    Number,
    /// 否定词。
    Negation,
}

/// 在哪一份文字里。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Version {
    Old,
    New,
}

/// 改动碰到的一处关键词。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Touch {
    pub version: Version,
    pub range: TextRange,
    pub kind: KeywordKind,
}

/// 一本书的分词和关键词。名称从事实表临时加入，只对这一个值有效。
pub struct Lexicon {
    names: Option<AhoCorasick>,
}

impl Lexicon {
    /// `names` 是这本书的名称、别名和称谓，次序和重复不影响结果，空的不算。
    pub fn new<S: AsRef<str>>(names: impl IntoIterator<Item = S>) -> Self {
        let mut names: Vec<String> = names
            .into_iter()
            .map(|name| name.as_ref().to_owned())
            .filter(|name| !name.trim().is_empty())
            .collect();
        names.sort_unstable();
        names.dedup();
        let names = (!names.is_empty())
            .then(|| AhoCorasick::new(&names).expect("一本书的名称总能建成查找表"));
        Self { names }
    }

    /// 分词。词首尾相接，拼起来就是原文；两个字以上的名称不会被切开，叠在一起的几个名称合成一个词。
    pub fn words(&self, text: &str) -> Vec<TextRange> {
        let units = Units::new(text);
        let words = self.cut(text);
        words.into_iter().map(|word| units.range(word.0)).collect()
    }

    /// 名称出现的全部地方，按先后排列。互相重叠的都列出。
    pub fn names(&self, text: &str) -> Vec<TextRange> {
        let units = Units::new(text);
        let names = self.name_bytes(text);
        names.into_iter().map(|name| units.range(name)).collect()
    }

    /// 数字、日期和年龄出现的地方，连同“第”“岁”“月”这类字。
    pub fn numbers(&self, text: &str) -> Vec<TextRange> {
        let units = Units::new(text);
        let numbers = number_bytes(text, &self.cut(text));
        numbers.into_iter().map(|one| units.range(one)).collect()
    }

    /// 否定词出现的地方。先分词再认，“非常”“别人”“无论”不算；名称里的字不算。
    pub fn negations(&self, text: &str) -> Vec<TextRange> {
        let units = Units::new(text);
        self.negative_words(text)
            .into_iter()
            .map(|(word, _)| units.range(word))
            .collect()
    }

    /// 从 `old` 改成 `new` 碰到了哪些关键词，只看净结果。空的就是一个也没碰到。
    ///
    /// - 名称、数字：改掉或加进的字里有它，或者改动落在它中间。同一段别处有，不算。
    /// - 否定词：同一句改前改后的个数不同才算，列出这一句前后全部的否定词；整句新写或删掉的不算。
    pub fn touched(&self, old: &str, new: &str) -> Vec<Touch> {
        if old == new {
            return Vec::new();
        }
        let edits = diff(old, new);
        let mut touches = Vec::new();
        for (version, text) in [(Version::Old, old), (Version::New, new)] {
            let spans: Vec<TextRange> = edits
                .iter()
                .map(|edit| match version {
                    Version::Old => edit.old,
                    Version::New => edit.new,
                })
                .collect();
            let names = self.names(text).into_iter();
            let numbers = self.numbers(text).into_iter();
            let keywords = names
                .map(|range| (KeywordKind::Name, range))
                .chain(numbers.map(|range| (KeywordKind::Number, range)));
            for (kind, range) in keywords {
                // 空的一边是插入（或删除）的地方，要落在关键词中间才算。
                if spans
                    .iter()
                    .any(|span| span.start < range.end && range.start < span.end)
                {
                    touches.push(Touch {
                        version,
                        range,
                        kind,
                    });
                }
            }
        }
        self.negation_touches(old, new, &mut touches);
        touches.sort_unstable();
        touches.dedup();
        touches
    }

    fn negation_touches(&self, old: &str, new: &str, touches: &mut Vec<Touch>) {
        let (old_cut, new_cut) = (Sentences::new(old), Sentences::new(new));
        let (olds, news) = (old_cut.items(), new_cut.items());
        let matched = align(
            &olds.iter().collect::<Vec<_>>(),
            &news.iter().collect::<Vec<_>>(),
            None,
            None,
        );
        // 配上的句子一组一组比。两组之间前后都有剩的，是原地重写或分不清，合起来比；只有一边有的，是整句新写或删掉。
        let mut groups = Vec::new();
        let (mut old_from, mut new_from) = (0, 0);
        for group in &matched.groups {
            groups.push((old_from..group.old.start, new_from..group.new.start));
            groups.push((group.old.clone(), group.new.clone()));
            (old_from, new_from) = (group.old.end, group.new.end);
        }
        groups.push((old_from..olds.len(), new_from..news.len()));
        for (old_group, new_group) in groups {
            if old_group.is_empty() || new_group.is_empty() {
                continue;
            }
            let before = old_cut.negations(self, old_group);
            let after = new_cut.negations(self, new_group);
            let count = |found: &[(TextRange, usize)]| found.iter().map(|one| one.1).sum::<usize>();
            if count(&before) == count(&after) {
                continue;
            }
            let before = before.into_iter().map(|one| (Version::Old, one.0));
            let after = after.into_iter().map(|one| (Version::New, one.0));
            touches.extend(before.chain(after).map(|(version, range)| Touch {
                version,
                range,
                kind: KeywordKind::Negation,
            }));
        }
    }

    /// 词和“是不是名称”，按字节位置。
    fn cut(&self, text: &str) -> Vec<(Range<usize>, bool)> {
        let mut names: Vec<Range<usize>> = Vec::new();
        for name in self.name_bytes(text) {
            // 一个字的名称太容易撞上普通的词，不参与分词。
            if text[name.clone()].chars().nth(1).is_none() {
                continue;
            }
            match names.last_mut() {
                Some(last) if name.start < last.end => last.end = last.end.max(name.end),
                _ => names.push(name),
            }
        }
        let mut words = Vec::new();
        let mut at = 0;
        let plain = |range: Range<usize>, words: &mut Vec<_>| {
            for token in DICTIONARY.cut(&text[range.clone()], false) {
                let word = range.start + token.byte_start..range.start + token.byte_end;
                words.push((word, false));
            }
        };
        for name in names {
            plain(at..name.start, &mut words);
            at = name.end;
            words.push((name, true));
        }
        plain(at..text.len(), &mut words);
        words
    }

    fn name_bytes(&self, text: &str) -> Vec<Range<usize>> {
        let mut found: Vec<_> = self
            .names
            .iter()
            .flat_map(|names| names.find_overlapping_iter(text))
            .map(|hit| hit.range())
            .collect();
        found.sort_unstable_by_key(|name| (name.start, name.end));
        found
    }

    /// 否定词的字节位置，和它算几个：“不得不”算两个。
    fn negative_words(&self, text: &str) -> Vec<(Range<usize>, usize)> {
        let words = self.cut(text).into_iter();
        words
            .filter(|(_, name)| !name)
            .filter_map(|(range, _)| {
                let word = &text[range.clone()];
                let count = if NOT_NEGATION.contains(&word) {
                    0
                } else {
                    word.chars().filter(|&c| NEGATIVE.contains(c)).count()
                        + usize::from(NEGATION.contains(&word))
                };
                (count > 0).then_some((range, count))
            })
            .collect()
    }
}

/// 一段文字和它的分句。
struct Sentences<'a> {
    ranges: Vec<TextRange>,
    texts: Vec<&'a str>,
}

impl<'a> Sentences<'a> {
    fn new(text: &'a str) -> Self {
        let ranges = sentences(text);
        let texts = ranges
            .iter()
            .map(|range| range.slice(text).unwrap_or_default())
            .collect();
        Self { ranges, texts }
    }

    fn items(&self) -> Vec<Item<'a>> {
        self.texts.iter().map(|text| Item::new(text)).collect()
    }

    fn negations(&self, lexicon: &Lexicon, group: Range<usize>) -> Vec<(TextRange, usize)> {
        let mut found = Vec::new();
        for at in group {
            let units = Units::new(self.texts[at]);
            for (word, count) in lexicon.negative_words(self.texts[at]) {
                let (range, start) = (units.range(word), self.ranges[at].start);
                let range = TextRange::new(range.start + start, range.end + start);
                found.push((range, count));
            }
        }
        found
    }
}

fn number_bytes(text: &str, words: &[(Range<usize>, bool)]) -> Vec<Range<usize>> {
    let arabic = |c: char| half_width(c).is_ascii_digit();
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut digits: Vec<bool> = Vec::with_capacity(chars.len());
    for (word, name) in words {
        let counts = !name && counts_something(text, word);
        let all = text[word.clone()].chars();
        digits.extend(all.map(|c| arabic(c) || counts && CHINESE_DIGITS.contains(c)));
    }
    let byte = |at: usize| chars.get(at).map_or(text.len(), |one| one.0);
    let within = |at: usize, table: &str| chars.get(at).is_some_and(|one| table.contains(one.1));
    let mut found = Vec::new();
    let mut at = 0;
    while at < chars.len() {
        if !digits[at] {
            at += 1;
            continue;
        }
        let mut start = at;
        while start > 0 && within(start - 1, ORDINALS) {
            start -= 1;
        }
        while at < chars.len() {
            let inside = matches!(half_width(chars[at].1), '.' | ',' | ':' | '/' | '-')
                && arabic(chars[at - 1].1)
                && chars.get(at + 1).is_some_and(|next| arabic(next.1));
            if !digits[at] && !inside {
                break;
            }
            at += 1;
        }
        while within(at, UNITS) {
            at += 1;
        }
        found.push(byte(start)..byte(at));
    }
    found
}

/// 词里的汉字数字是不是在数数：“第三”“十七岁”“一个”是，“一直”“三心二意”不是。
fn counts_something(text: &str, word: &Range<usize>) -> bool {
    let phrase = &text[word.clone()];
    let beside = |c: Option<char>, tables: &[&str]| {
        c.is_some_and(|c| tables.iter().any(|table| table.contains(c)))
    };
    if NOT_NUMBER.contains(&phrase) {
        return beside(text[..word.start].chars().next_back(), &[UNITS])
            || beside(text[word.end..].chars().next(), &[UNITS, MEASURES]);
    }
    let counted = phrase.trim_start_matches(|c| ORDINALS.contains(c));
    counted.starts_with(|c| CHINESE_DIGITS.contains(c))
        && counted
            .chars()
            .all(|c| beside(Some(c), &[CHINESE_DIGITS, UNITS, MEASURES]))
}
