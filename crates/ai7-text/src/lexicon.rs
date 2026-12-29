//! 分词、否定词、数字和名称，以及“改动碰到了哪些关键词”。
//!
//! 分词用 `jieba-rs` 自带的词典（版本由 `Cargo.lock` 锁定），不开新词猜测。下面几张表随程序打包，
//! 只能在这里改；改了要连同 `tests/fixtures09/text/words.json` 一起核对。
//!
//! `jieba-rs` 用浮点数的对数比较切法。两种切法的可能性恰好一样大时，不同平台的取舍理论上可能不同；
//! 换不掉，靠上面那份样例在两个平台上各跑一遍来盯。

use std::{ops::Range, sync::LazyLock};

use aho_corasick::{AhoCorasick, MatchKind};
use jieba_rs::Jieba;

use crate::{
    TextRange,
    align::align,
    diff,
    diff::sliding_edits,
    like::{Item, half_width, letters},
    position::Units,
    sentences,
    tuning::SPARE_WORK,
    utf16_len,
};

/// 出现就算否定的字。所在的词列在下面三张表里的除外。
const NEGATIVE: &str = "不没未无非勿沒無";
/// 旧式的否定字。多半用在别的词里（“休息”“莫名其妙”“弗洛伊德”），和“别、否”一样只认 [`NEGATION`] 里列出的词。
const OLD_NEGATIVE: &str = "莫休毋弗";

/// 从不表示否定的词。它们夹在更长的词里（“非常重视”“无论谁”）也一样不算。
///
/// 漏列一个只会多核对一次，错列一个会漏掉改反的意思。所以这里只收拿得准的：
/// 否定字单独加上或去掉时意思不会反过来。拿不准的放进后面两张表。
#[rustfmt::skip]
const NOT_NEGATION: &[&str] = &[
    "不但", "接连不断", "连续不断", "源源不断", "不论什么", "不论如何", "不论怎么", "不论怎样",
    "不论是", "不论是谁", "前不久", "时不时", "不一会", "不一会儿", "不由自主", "要不然",
    "了不起", "了不得", "好不容易", "巴不得", "冷不防", "不列颠", "美索不达米亚", "那不勒斯",
    "不锈钢", "出没无常", "神出鬼没", "全军覆没", "覆没", "隐没", "湮没", "辱没", "籍没",
    "没食子酸", "没齿难忘", "没齿不忘", "未婚妻", "未婚夫", "未央", "未名湖", "雷克雅未克",
    "无论", "无非", "无比", "无锡", "无名指", "非常", "非洲", "亚非", "索非亚", "苏非", "韩非",
    "阿非利加", "似是而非", "啼笑皆非", "想入非非", "胡作非为", "为非作歹", "除非", "莫非",
    "非但", "勿忘草", "勿吉", "莫不", "莫不是", "莫不成",
];

/// 有歧义的词：可以是固定的词，也可以是否定字加别的字（“被没收”和“没收钱”），分词分不出。
/// 单看一段文字不算否定；一次改动只动了其中的否定字时算，见 [`Lexicon::touched`]。
///
/// 这一张里的词夹在更长的词里也一样（“无线电视”）。
#[rustfmt::skip]
const AMBIGUOUS_ANYWHERE: &[&str] = &[
    "对不起", "对不住", "差不多", "不好意思", "不动产", "没收", "没落", "出没", "淹没", "沉没",
    "埋没", "吞没", "罚没", "抄没", "浸没", "陷没", "掩没", "未来", "未免", "己未", "乙未",
    "癸未", "丁未", "辛未", "无线", "无产阶级", "无产者", "是非", "东非", "西非", "南非", "北非",
    "中非", "非凡",
];

/// 同上，但只在单独成词时有歧义；更长的词里多半就是否定（“撒手不管”“不过关”），照常算。
#[rustfmt::skip]
const AMBIGUOUS_ALONE: &[&str] = &[
    "不管", "不管怎样", "不管怎么", "不管是谁", "不管一二", "不管三七", "不管三七二十一", "不断",
    "不断丰富", "不断创新", "不断前进", "不断加强", "不断完善", "不断扩大", "不断改进",
    "不断更新", "不断涌现", "不断深入", "不断进取", "不断进步", "不由", "不由得", "不过",
    "不过如此", "不过尔尔", "只不过", "再好不过", "不论", "不光", "不光会", "不单", "不单是",
    "不单单是", "不仅", "不仅仅", "不仅如此", "不独", "不久", "不久前", "不久以后", "时隔不久",
    "相隔不久", "不久任", "不久包", "不久周", "不久回", "不久天", "不久张", "不久汪", "不久程",
    "不久章", "不久重", "不时", "不多时", "不禁", "不料", "不妨", "不妨一试", "不惜", "不惜一切",
    "不惜一战", "不惜代价", "不惜工本", "不惜成本", "不惜牺牲", "不惜重金", "不愧", "不愧为",
    "不免", "不免有些", "不然", "不然的话", "再不然", "若不然", "如若不然", "要不是", "动不动",
    "大不了", "不得了", "说不定", "怪不得", "恨不得", "没入", "没药", "没顶", "非得", "勿忘我",
    "休想", "莫如", "莫若", "莫过于", "莫过于此", "莫过如此", "莫言", "毋宁", "毋宁死",
];

/// 另外要算的词：“别、否”和旧式的“莫、休、毋、弗”多半不表示否定，只认这里的；“非常规”是“非”加“常规”，不是“非常”。
#[rustfmt::skip]
const NEGATION: &[&str] = &[
    "别", "別", "千万别", "可别", "快别", "别说", "别提", "别管", "别动", "别吵", "别哭", "别碰",
    "别理", "别怕", "别急", "别怪", "别见怪", "别介意", "别以为", "别做声", "别作声", "别忘了",
    "别忘记", "别打我", "别找我", "别跟我", "别当真", "别着急", "别睡了", "别去了", "别喝了",
    "别傻了", "别生气", "别老是", "别胡说", "别误会", "别谦虚", "别过来", "别出去", "别上去",
    "别上来", "别下去", "别下", "别错过", "别难过", "别搞", "别搬", "别挤", "别揍", "别踢",
    "别跑", "别闹", "别逃", "否", "否认", "矢口否认", "否定", "全盘否定", "彻底否定", "否定一切",
    "否决", "别伤", "别关", "别加", "别吓人", "别太重", "别套", "别守", "别弹", "别恋", "别念",
    "别抡剑", "别拍", "别拔", "别拿洋", "别排", "别教", "别收", "别数", "别替", "别省", "别答",
    "别讨", "别记", "别试", "别谈", "别赏", "别费", "别趴下", "别输", "别说出", "别说起", "别办",
    "别存", "别刻", "别骑", "别支", "别介", "别价", "别练", "别露", "非常任", "非常规", "非常态",
    "非常设", "莫", "且莫", "切莫", "莫要", "莫道", "莫怪", "莫管", "莫管闲事", "莫让", "莫忘",
    "莫哭", "莫抖", "莫错", "莫理", "莫往", "莫入", "莫借", "莫生气", "莫谈国", "莫问前程",
    "莫弄污", "莫弄虚", "莫等闲", "莫敢", "莫敢谁何", "莫及", "莫可", "莫可奈何", "莫可名状",
    "莫可言状", "莫可指数", "莫知其", "莫知所措", "莫知所为", "莫能知", "莫测", "莫测高深",
    "高深莫测", "深奥莫测", "变幻莫测", "变化莫测", "神秘莫测", "诡秘莫测", "玄妙莫测",
    "神妙莫测", "神机莫测", "神鬼莫测", "鬼神莫测", "人心莫测", "令人莫测", "望尘莫及",
    "鞭长莫及", "后悔莫及", "懊悔莫及", "追悔莫及", "悔之莫及", "噬脐莫及", "爱莫能助",
    "爱莫之助", "一筹莫展", "半筹莫展", "莫展一筹", "莫衷一是", "概莫能外", "真伪莫辨",
    "真假莫辨", "雌雄莫辨", "百口莫辩", "百喙莫辩", "百辞莫辩", "百思莫解", "百身莫赎",
    "擢发莫数", "沉冤莫白", "沉冤莫雪", "含冤莫白", "疑团莫释", "穷寇莫追", "驷马莫追",
    "诸恶莫作", "除非己莫为", "善莫大焉", "善莫大", "功莫大焉", "罪莫大焉", "莫大焉",
    "万夫莫当", "万夫莫开", "天下莫敌", "讳莫如深", "讳莫高深", "莫此为甚", "莫为已甚",
    "莫之与京", "莫予毒也", "莫余毒也", "人莫予毒", "莫失良机", "休", "休要", "休得", "休怪",
    "毋", "毋须", "毋需", "毋须乎", "毋庸", "毋庸置疑", "毋庸置言", "毋庸讳言", "毋庸赘述",
    "毋忘", "毋务", "毋得违", "宁缺毋滥", "宁滥毋缺", "少安毋躁", "稍安毋躁", "少安毋燥",
    "有恃毋恐", "毋为牛后", "毋翼而飞", "弗", "自愧弗如", "自叹弗如",
];

const CHINESE_DIGITS: &str =
    "〇零一二两三四五六七八九十百千万亿廿卅壹贰叁肆伍陆柒捌玖拾佰仟萬億兩半";
/// 紧跟在数字后面，和数字算一处：改了它，日期、年龄、时间就变了。
const UNITS: &str = "岁歲年月日号天周点點时時分秒刻旬钟鐘%％‰";
/// 在数字前面，和数字算一处：第三、初八、星期五、周二、礼拜六。
const ORDINALS: &str = "第初星期礼拜周";
/// 约数里和数字算一处的字：“几十”“数百”。后面（或前面）要是“十、百、千”这样的整数。
const VAGUE: &str = "几数";
/// 跟在整数或量词后面的约数字：“二十多”“三百余”“十来”。
const AND_MORE: &str = "多余来";
const ROUND: &str = "十百千万亿";
/// 数字后面跟着它们，仍是在数数。
#[rustfmt::skip]
const MEASURES: &str = concat!(
    "个個位名次回遍只条張张件块块本册页章节层间座家口头匹辆艘棵朵杯碗瓶句声步里尺寸丈米斤元角倍成人份",
    // 人和队伍
    "户代届班排营队组批群伙帮团对双副辈",
    // 东西
    "套串级栋幢楼扇堵根支枝杆把幅卷篇首封项桩宗股段截类款枚尊具所株丛粒颗滴片堆叠摞捆束缕",
    "台架顶床席桌盏壶坛桶盆盘碟锅缸罐筐篮箱盒包袋帖剂服胎",
    // 动作和时间
    "幕集趟番遭顿拳脚刀招针阵笔局轮圈跤觉站夜晚载季更",
    // 度量和钱
    "折毛钱厘文吊锭担克吨亩顷升斗石",
);
/// 也是量词，但和“一”连起来多半是别的词（“一面”“一道”“一度”“一起”），前面不是“一”时才算。
/// “第一线”“第一等”有“第”，照算。
const MEASURES_NOT_AFTER_ONE: &str = "处處面道行列等品重部场门路线期度种样世流味员任发通起";
/// 两个字的量词。
#[rustfmt::skip]
const LONG_MEASURES: &[&str] = &[
    "小时", "世纪", "季度", "年代", "年级", "辈子", "人次", "公里", "公斤", "公顷", "公尺", "公分",
    "厘米", "毫米", "毫升", "英里", "英寸", "英尺", "海里", "华里", "光年", "平方米", "立方米",
    "平方公里", "美元", "英镑", "日元", "港元", "法郎", "块钱", "角钱",
];
/// 夹在百分数中间：“百分之五”“千分之三”。前面是“百、千、万”，后面是数字，三个字都和数字算一处。
const PART_OF: &str = "分之";
const PERCENT: &str = "%％‰";
/// 全是数字、单独用时却不是数量的词。
#[rustfmt::skip]
const NOT_NUMBER: &[&str] = &[
    "一一", "万一", "十分", "一时", "一点", "千万", "万千", "百度", "四处", "四處", "八股", "半路", "半道",
    "三番五次", "三番两次", "几次三番",
];

static DICTIONARY: LazyLock<Jieba> = LazyLock::new(Jieba::new);
/// [`NOT_NEGATION`] 和 [`AMBIGUOUS_ANYWHERE`]，前一张表在前。
static EXEMPT: LazyLock<AhoCorasick> = LazyLock::new(|| {
    AhoCorasick::builder()
        .match_kind(MatchKind::LeftmostLongest)
        .build(NOT_NEGATION.iter().chain(AMBIGUOUS_ANYWHERE))
        .expect("固定的词表总能建成查找表")
});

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

    /// 数字、日期和年龄出现的地方，连同“第”“岁”“月”这类字，以及正负号、小数点、百分号。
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
            .map(|one| units.range(one.word))
            .collect()
    }

    /// 从 `old` 改成 `new` 碰到了哪些关键词，只看净结果。空的就是一个也没碰到。
    ///
    /// - 名称、数字：改掉或加进的字里有它，或者改动落在它中间。同一段别处有，不算。
    /// - 否定词：同一句改前改后的个数不同，或者个数相同但否定的对象换了（“甲不去，乙去”改成“甲去，乙不去”），
    ///   都算，列出这一句前后全部的否定词；整句新写或删掉的不算，只动标点和空白的不算。
    ///   句号换过写法的（“。”和“.”互换），照旧稿、照新稿的写法各比一遍，有一遍报就算。
    /// - “不管”“没收”这类有歧义的词不计个数；改动只加进、删掉或换掉其中的否定字，其余的字原样都在时算
    ///   （“管孩子”改成“不管孩子”），列出这个词。整个词一起加进或删掉的不算。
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
        match restyled_stops(old, new, &edits) {
            None => self.negation_touches(old, new, &mut touches),
            Some([old_as_new, new_as_old]) => {
                self.negation_touches(old, &new_as_old, &mut touches);
                self.negation_touches(&old_as_new, new, &mut touches);
            }
        }
        touches.sort_unstable();
        touches.dedup();
        touches
    }

    fn negation_touches(&self, old: &str, new: &str, touches: &mut Vec<Touch>) {
        let (old_cut, new_cut) = (Sentences::new(old), Sentences::new(new));
        let (olds, news) = (old_cut.items(), new_cut.items());
        let mut spare = SPARE_WORK;
        let matched = align(
            &olds.iter().collect::<Vec<_>>(),
            &news.iter().collect::<Vec<_>>(),
            None,
            None,
            &mut spare,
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
            let (before, after) = (old_cut.part(old_group), new_cut.part(new_group));
            if letters(before.0).eq(letters(after.0)) {
                continue;
            }
            let mut found = self.flipped(before, after);
            let (olds, news) = (self.negative_words(before.0), self.negative_words(after.0));
            if retargeted(before.0, &olds, after.0, &news) {
                for (version, text, words) in [
                    (Version::Old, before.0, olds),
                    (Version::New, after.0, news),
                ] {
                    let units = Units::new(text);
                    found.extend(
                        words
                            .into_iter()
                            .map(|one| (version, units.range(one.word))),
                    );
                }
            }
            touches.extend(found.into_iter().map(|(version, range)| {
                let start = match version {
                    Version::Old => before.1,
                    Version::New => after.1,
                };
                Touch {
                    version,
                    range: TextRange::new(range.start + start, range.end + start),
                    kind: KeywordKind::Negation,
                }
            }));
        }
    }

    /// 有歧义的词里，否定字是这次才加上、去掉或换掉的，其余的字原样都在。
    /// 词没动、但中间插过或删过字的也算：“不但管”改成“不管”。
    fn flipped(&self, old: (&str, u32), new: (&str, u32)) -> Vec<(Version, TextRange)> {
        let edits = diff(old.0, new.0);
        let mut found = Vec::new();
        for (version, text) in [(Version::Old, old.0), (Version::New, new.0)] {
            let spans = edits.iter().map(|edit| match version {
                Version::Old => edit.old,
                Version::New => edit.new,
            });
            let spans: Vec<TextRange> = spans.collect();
            let units = Units::new(text);
            for (word, name) in self.cut(text) {
                if name || !ambiguous(&text[word.clone()]) {
                    continue;
                }
                let range = units.range(word.clone());
                let inserted = spans.iter().any(|span| {
                    span.is_empty() && range.start < span.start && span.end < range.end
                });
                let (mut negative_changed, mut rest_kept) = (false, true);
                for (at, c) in text[word.clone()].char_indices() {
                    let start = word.start + at;
                    let one = units.range(start..start + c.len_utf8());
                    let changed = spans
                        .iter()
                        .any(|span| span.start < one.end && one.start < span.end);
                    if negates(c) {
                        negative_changed |= changed;
                    } else {
                        rest_kept &= !changed;
                    }
                }
                if rest_kept && (negative_changed || inserted) {
                    found.push((version, range));
                }
            }
        }
        found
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

    fn negative_words(&self, text: &str) -> Vec<Negation> {
        let words = self.cut(text).into_iter();
        words
            .filter(|(_, name)| !name)
            .filter_map(|(word, _)| {
                let marks = negative_marks(&text[word.clone()]);
                let marks: Vec<_> = marks.into_iter().map(|at| word.start + at).collect();
                (!marks.is_empty()).then_some(Negation { word, marks })
            })
            .collect()
    }
}

/// 一个否定词，按字节位置。
struct Negation {
    word: Range<usize>,
    /// 里面的每个否定字从哪里开始：“不得不”有两个。
    marks: Vec<usize>,
}

/// 有歧义的词里，哪个是否定字。
fn negates(c: char) -> bool {
    NEGATIVE.contains(c) || OLD_NEGATIVE.contains(c)
}

/// 一个词里算数的否定字从哪里开始。
fn negative_marks(word: &str) -> Vec<usize> {
    if AMBIGUOUS_ALONE.contains(&word) {
        return Vec::new();
    }
    let exempt: Vec<_> = EXEMPT.find_iter(word).map(|hit| hit.range()).collect();
    let mut first = NEGATION.contains(&word);
    word.char_indices()
        .filter(|&(at, c)| {
            let plain = NEGATIVE.contains(c) && !exempt.iter().any(|one| one.contains(&at));
            // “非常规”里的“非”夹在“非常”里，靠它所在的词认；“别、否、莫、休”这些只靠词认。
            let by_word = first && ("别別否非".contains(c) || OLD_NEGATIVE.contains(c));
            first &= !by_word;
            plain || by_word
        })
        .map(|(at, _)| at)
        .collect()
}

/// 否定词的个数变了，或者个数没变、否定的对象换了。
///
/// 把否定字和标点空白都去掉，剩下的字前后一对，看每个否定字是不是还在原来的字旁边：前面或后面紧挨着的字
/// 有一边没动，就算没换。两边都动了、说不清跟着谁的，算换了：多核对一次，好过漏掉改反的意思。
fn retargeted(old: &str, olds: &[Negation], new: &str, news: &[Negation]) -> bool {
    let (old, new) = (Affirmed::new(old, olds), Affirmed::new(new, news));
    if old.marks.len() != new.marks.len() {
        return true;
    }
    if old.marks.is_empty() {
        return false;
    }
    // 没动过的几截，两头都算在内：`(旧起, 旧止, 新起)`。整段文字的两头也算对得上。
    let (old_end, new_end) = (utf16_len(&old.rest), utf16_len(&new.rest));
    let mut kept = vec![(0, 0, 0), (old_end, old_end, new_end)];
    let (mut old_from, mut new_from) = (0, 0);
    for edit in sliding_edits(&old.rest, &new.rest) {
        if old_from < edit.old.start {
            kept.push((old_from, edit.old.start, new_from));
        }
        (old_from, new_from) = (edit.old.end, edit.new.end);
    }
    if old_from < old_end {
        kept.push((old_from, old_end, new_from));
    }
    let stays = |(&old, &new): (&u32, &u32)| {
        kept.iter()
            .any(|&(from, to, other)| from <= old && old <= to && old - from + other == new)
    };
    !old.marks.iter().zip(&new.marks).all(stays) || old.flips(&new)
}

/// 去掉否定字和标点空白以后的一段文字。
struct Affirmed {
    rest: String,
    /// 每个否定字原来在 `rest` 的哪里，按 UTF-16 码元数。
    marks: Vec<u32>,
    /// 标点隔开的每一小截剩下的字，和里面有几个否定字。
    clauses: Vec<(String, usize)>,
}

impl Affirmed {
    fn new(text: &str, negations: &[Negation]) -> Self {
        let mut negative = negations.iter().flat_map(|one| &one.marks).peekable();
        let (mut rest, mut marks) = (String::new(), Vec::new());
        let mut clauses = vec![(String::new(), 0)];
        let mut length = 0;
        for (at, c) in text.char_indices() {
            let clause = clauses.last_mut().expect("至少有一截");
            if negative.next_if(|&&next| next == at).is_some() {
                marks.push(length);
                clause.1 += 1;
            } else if let Some(c) = letters(c.encode_utf8(&mut [0; 4])).next() {
                rest.push(c);
                clause.0.push(c);
                length += c.len_utf16() as u32;
            } else if !c.is_whitespace() {
                clauses.push((String::new(), 0));
            }
        }
        clauses.retain(|(text, _)| !text.is_empty());
        Self {
            rest,
            marks,
            clauses,
        }
    }

    /// 同样的一小截，原来否定、现在不否定了，或者反过来。“甲不去，乙去”改成“乙不去，甲去”，靠它认。
    fn flips(&self, new: &Self) -> bool {
        let has = |all: &Self, one: &(String, usize)| all.clauses.contains(one);
        self.clauses.iter().any(|one| {
            !has(new, one)
                && new
                    .clauses
                    .iter()
                    .any(|other| one.0 == other.0 && !has(self, other))
        })
    }
}

fn ambiguous(word: &str) -> bool {
    let within = |hit: aho_corasick::Match| hit.pattern().as_usize() >= NOT_NEGATION.len();
    AMBIGUOUS_ALONE.contains(&word) || EXEMPT.find_iter(word).any(within)
}

/// 改稿时把“。”换成“.”“．”，或者反过来换了的：旧稿照新稿的写法、新稿照旧稿的写法各一份，位置和原文一样。
/// 没换过的是 `None`。
///
/// [`sentences`] 在“。”上断、在点上不断，换了写法就一边断开、一边连成一长句，前后会配错。两稿写法一致了再比，结果就是
/// 不换写法时本来的结果。两种写法各比一遍：编号“12.没有”照“。”断会碎成两句，长句照点连起来又可能分不清否定了谁。
fn restyled_stops(old: &str, new: &str, edits: &[crate::diff::Edit]) -> Option<[String; 2]> {
    const FULL: u16 = '。' as u16;
    let dot = |unit: u16| unit == '.' as u16 || unit == '．' as u16;
    let units = |text: &str| text.encode_utf16().collect::<Vec<_>>();
    let (olds, news) = (units(old), units(new));
    let stop = |units: &[u16], range: TextRange| {
        let part = &units[range.start as usize..range.end as usize];
        part.iter().any(|&unit| unit == FULL || dot(unit))
    };
    // 改动没碰到这几种标点，就没有换过写法，不必再比一遍。
    if !edits
        .iter()
        .any(|edit| stop(&olds, edit.old) || stop(&news, edit.new))
    {
        return None;
    }
    // 三种写法的 UTF-16 长度一样，换过以后位置不变。
    let plain = |text: &str| text.replace(['。', '．'], ".");
    let (mut old_as_new, mut new_as_old) = (olds.clone(), news.clone());
    let mut swaps = Vec::new();
    let (mut old_at, mut new_at) = (0, 0);
    let edits = diff(&plain(old), &plain(new));
    let kept = edits
        .iter()
        .map(|edit| [edit.old.start, edit.old.end, edit.new.end].map(|at| at as usize))
        .chain([[olds.len(), olds.len(), news.len()]]);
    for [kept_to, old_next, new_next] in kept {
        for (one, other) in (old_at..kept_to).zip(new_at..) {
            if olds[one] != news[other] && (olds[one] == FULL || news[other] == FULL) {
                (old_as_new[one], new_as_old[other]) = (news[other], olds[one]);
                swaps.push((olds[one], news[other]));
            }
        }
        (old_at, new_at) = (old_next, new_next);
    }
    swaps.sort_unstable();
    swaps.dedup();
    // 删掉和新加的句子也跟着换，不然新加的一句会和旁边的连成一句。半角、全角的点混着用的，算同一种。
    let same = |one: u16, other: u16| one == other || dot(one) && dot(other);
    for edit in &edits {
        for at in edit.old.start as usize..edit.old.end as usize {
            if let Some(swap) = swaps.iter().find(|swap| same(swap.0, olds[at])) {
                old_as_new[at] = swap.1;
            }
        }
        for at in edit.new.start as usize..edit.new.end as usize {
            if let Some(swap) = swaps.iter().find(|swap| same(swap.1, news[at])) {
                new_as_old[at] = swap.0;
            }
        }
    }
    (!swaps.is_empty()).then(|| [old_as_new, new_as_old].map(|one| String::from_utf16_lossy(&one)))
}

/// 一段文字和它的分句。
struct Sentences<'a> {
    text: &'a str,
    ranges: Vec<TextRange>,
}

impl<'a> Sentences<'a> {
    fn new(text: &'a str) -> Self {
        let ranges = sentences(text);
        Self { text, ranges }
    }

    fn slice(&self, range: TextRange) -> &'a str {
        range.slice(self.text).unwrap_or_default()
    }

    fn items(&self) -> Vec<Item<'a>> {
        let texts = self.ranges.iter().map(|&range| self.slice(range));
        texts.map(Item::new).collect()
    }

    /// 相连的几句合起来的文字，和它在整段里的起点。`group` 不能是空的。
    fn part(&self, group: Range<usize>) -> (&'a str, u32) {
        let start = self.ranges[group.start].start;
        let end = self.ranges[group.end - 1].end;
        (self.slice(TextRange::new(start, end)), start)
    }
}

fn number_bytes(text: &str, words: &[(Range<usize>, bool)]) -> Vec<Range<usize>> {
    let arabic = |c: char| half_width(c).is_ascii_digit();
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut digits: Vec<bool> = Vec::with_capacity(chars.len());
    let mut negative = false;
    for (word, name) in words {
        // “负三度”的“三”总是在数数。
        let counts = !name && (negative || counts_something(text, word));
        negative = matches!(&text[word.clone()], "负" | "負");
        let all: Vec<char> = text[word.clone()].chars().collect();
        for (at, &c) in all.iter().enumerate() {
            let part = CHINESE_DIGITS.contains(c)
                || vague(&all, at)
                || at > 0 && ROUND.contains(all[at - 1]) && and_more(&all, at);
            digits.push(arabic(c) || counts && part);
        }
    }
    mark_percents(&chars, &mut digits);
    let starts_word = |at: usize| {
        let byte = chars[at].0;
        words
            .binary_search_by_key(&byte, |(word, _)| word.start)
            .is_ok()
    };
    let byte = |at: usize| chars.get(at).map_or(text.len(), |one| one.0);
    let within = |at: usize, table: &str| chars.get(at).is_some_and(|one| table.contains(one.1));
    let mut found = Vec::new();
    // 上一个数字到哪里为止。紧跟在它后面的“-”是连接号，不是负号：“3岁-5岁”。
    let mut last_end = None;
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
        // 开头的小数点，再是正负号。汉字数字前的点多半是上一句的句号，前面还有正负号的才是小数点：“-.五”。
        for table in [".．", "-－−+＋负負"] {
            let Some(sign) = start.checked_sub(1).filter(|&sign| within(sign, table)) else {
                continue;
            };
            let mark = half_width(chars[sign].1);
            let before = sign.checked_sub(1).map(|before| chars[before].1);
            let signed = before.is_some_and(|c| "-－−+＋".contains(c))
                || sign > 0 && within(sign - 1, "负負") && starts_word(sign - 1);
            if mark == '.' && !arabic(chars[start].1) && !signed {
                continue;
            }
            let joins = before
                .is_some_and(|c| half_width(c).is_ascii_alphanumeric() || half_width(c) == mark);
            // “胜负三比一”的“负”和前面的字是一个词。
            let inside_word = "负負".contains(chars[sign].1) && !starts_word(sign);
            if last_end != Some(sign) && !joins && !inside_word {
                start = sign;
            }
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
        // 百分号可以隔着空白写。
        let blanks = chars[at..].iter().take_while(|one| one.1.is_whitespace());
        let sign = at + blanks.count();
        if within(sign, PERCENT) {
            at = sign + 1;
        }
        last_end = Some(at);
        found.push(byte(start)..byte(at));
    }
    found
}

/// “百分之五”分词时是一个词，按词认不出里面的数字，在这里补上。
fn mark_percents(chars: &[(usize, char)], digits: &mut [bool]) {
    let part_of: Vec<char> = PART_OF.chars().collect();
    let number = |c: char| CHINESE_DIGITS.contains(c) || half_width(c).is_ascii_digit();
    for at in 0..chars.len() {
        let after = &chars[at + 1..];
        let whole = "百千万萬".contains(chars[at].1)
            && after.len() > part_of.len()
            && after.iter().zip(&part_of).all(|(one, c)| one.1 == *c)
            && number(after[part_of.len()].1);
        if whole {
            let end = at + 1 + part_of.len();
            let count = chars[end..].iter().take_while(|one| number(one.1)).count();
            digits[at..end + count].fill(true);
        }
    }
}

/// 词里的汉字数字是不是在数数：“第三”“十七岁”“一个”“几十年”是，“一直”“一面”“三心二意”不是。
fn counts_something(text: &str, word: &Range<usize>) -> bool {
    let phrase = &text[word.clone()];
    let beside = |c: Option<char>, tables: &[&str]| {
        c.is_some_and(|c| tables.iter().any(|table| table.contains(c)))
    };
    let before = text[..word.start].chars().next_back();
    if NOT_NUMBER.contains(&phrase) {
        return beside(before, &[UNITS])
            || beside(text[word.end..].chars().next(), &[UNITS, MEASURES]);
    }
    let counted = phrase.trim_start_matches(|c| ORDINALS.contains(c));
    let ordered = counted.len() < phrase.len() || before == Some('第');
    let short = LONG_MEASURES
        .iter()
        .find_map(|measure| counted.strip_suffix(measure));
    let chars: Vec<char> = short.unwrap_or(counted).chars().collect();
    let alone = chars.first() == Some(&'一') && !ordered;
    chars.iter().any(|c| CHINESE_DIGITS.contains(*c))
        && (beside(chars.first().copied(), &[CHINESE_DIGITS]) || vague(&chars, 0))
        && (0..chars.len()).all(|at| {
            let tables: &[&str] = if at == 1 && alone {
                &[CHINESE_DIGITS, UNITS, MEASURES]
            } else {
                &[CHINESE_DIGITS, UNITS, MEASURES, MEASURES_NOT_AFTER_ONE]
            };
            beside(Some(chars[at]), tables) || vague(&chars, at) || and_more(&chars, at)
        })
}

/// “几十”“十几”“数百”里的“几、数”。“几两银子”的“两”分不出是数字还是量词，也算。
fn vague(chars: &[char], at: usize) -> bool {
    let round = |at: Option<usize>, table: &str| {
        at.and_then(|at| chars.get(at))
            .is_some_and(|&c| table.contains(c))
    };
    let next = if chars[at] == '几' {
        "十百千万亿两"
    } else {
        ROUND
    };
    VAGUE.contains(chars[at]) && (round(Some(at + 1), next) || round(at.checked_sub(1), ROUND))
}

/// “二十多”“三百余”“十来”“一个多”里的“多、余、来”。
fn and_more(chars: &[char], at: usize) -> bool {
    let Some(before) = at.checked_sub(1).map(|before| chars[before]) else {
        return false;
    };
    let measured = chars[at] != '来'
        && (before == '两' || [UNITS, MEASURES].iter().any(|table| table.contains(before)));
    AND_MORE.contains(chars[at]) && (ROUND.contains(before) || measured)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 去掉否定字再比时，每个否定词都要找得到是哪个字，而且只有一个。
    #[test]
    fn every_negation_has_one_mark() {
        for word in NEGATION {
            assert_eq!(negative_marks(word).len(), 1, "{word}");
        }
        assert_eq!(negative_marks("不得不"), [0, 6]);
        assert!(negative_marks("非常重视").is_empty());
    }

    /// 表里每个词都过一遍：整个词一起加进不算；有歧义的只加进、只删掉否定字都算。
    #[test]
    fn every_listed_word_behaves_as_its_table_says() {
        let lexicon = Lexicon::new([""; 0]);
        let negation = |old: &str, new: &str| {
            let touches = lexicon.touched(old, new);
            touches.iter().any(|one| one.kind == KeywordKind::Negation)
        };
        let ambiguous = || AMBIGUOUS_ANYWHERE.iter().chain(AMBIGUOUS_ALONE);
        for word in NOT_NEGATION.iter().chain(ambiguous()) {
            let (without, with) = ("孩子来了。", format!("{word}孩子来了。"));
            assert!(!negation(without, &with), "{word}");
            assert!(!negation(&with, without), "{word}");
            assert!(lexicon.negations(word).is_empty(), "{word}");
        }
        for word in ambiguous() {
            let rest: String = word.chars().filter(|&c| !negates(c)).collect();
            let (without, with) = (format!("他{rest}这样。"), format!("他{word}这样。"));
            assert!(negation(&without, &with), "{word}");
            assert!(negation(&with, &without), "{word}");
        }
    }
}
