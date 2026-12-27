//! 写着日期的行，和它在不在篇末。
//!
//! 只认写了年份的，分成三样：1979 年起的四位年份是今天的；1950 到 1978 年的四位年份单算一样；别的都算早年，
//! 或者看不出。不换算是公元哪一年，不看是谁写的，也不看说的是不是写作。

use std::ops::Range;

use crate::{
    context::{Form, OPENERS, Paragraph, closer_of},
    tuning::{EARLY_BEFORE, LINE_CHARS, SIGNATURE_CHARS, TITLE_CHARS, TODAY_FROM},
};

/// 一个年份是什么时候的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum When {
    /// 早年，或者看不出。
    Early,
    /// 1950 到 1978 年。
    Between,
    /// 今天的，是哪一年。
    Today(u16),
}

impl When {
    pub fn is_today(self) -> bool {
        matches!(self, Self::Today(_))
    }
}

/// 写着年份的一行。一行里有几个年份的，各算一处。
pub(crate) struct Dated<'a> {
    pub paragraph: &'a Paragraph,
    /// 段落里的哪一行，见 [`line`]。
    pub line: Range<usize>,
    pub when: When,
    /// 在篇末，后面没有正文。
    pub closing: bool,
}

/// 一篇里写着年份的行。今天的不管写在哪里都算；别的只看单独成段的，和接在段末的。
pub(crate) fn dates<'a>(held: &[&'a Paragraph]) -> Vec<Dated<'a>> {
    // 最后一段正文以后是篇末。正文自己的末一句也算：落款可能没有另起一行。
    let body = held.iter().rposition(|one| !trails(&one.text));
    let mut found = Vec::new();
    for (nth, paragraph) in held.iter().enumerate() {
        let text = &paragraph.text;
        let own = own(text);
        for (at, when) in years(text) {
            let own = own.clone().filter(|own| own.contains(&at));
            // 标题里的年份是题目，不是落款。
            let closing =
                own.is_some() && nth >= body.unwrap_or(0) && paragraph.form != Form::Heading;
            let today = when.is_today().then(|| line(text, at));
            found.extend(own.or(today).map(|line| Dated {
                paragraph,
                line,
                when,
                closing,
            }));
        }
    }
    found
}

/// 篇末可以有的一段：写着日期的，“作者”“（全书完）”这样的短行，写得长一点的“写于某地”。
fn trails(text: &str) -> bool {
    let chars = text.trim().chars().count();
    let place = text.contains(['于', '於']) && !prose(text.trim().trim_end_matches('。'));
    chars <= LINE_CHARS && is_dated(text) || !is_quote(text) && (place || chars <= SIGNATURE_CHARS)
}

/// 这一段自己写着日期。
pub(crate) fn is_dated(text: &str) -> bool {
    own(text).is_some_and(|own| years(text).iter().any(|(at, _)| own.contains(at)))
}

/// 一段里可能是落款的一行：最末一行，不太长，也不是引来的话。
fn own(text: &str) -> Option<Range<usize>> {
    let own = line(text, text.rfind(char::is_alphanumeric)?);
    let said = &text[own.clone()];
    (said.chars().count() <= LINE_CHARS && !is_quote(said)).then_some(own)
}

/// 这个字在哪一行：短的整段是一行，长的一句是一行。
fn line(text: &str, at: usize) -> Range<usize> {
    if text.chars().count() <= LINE_CHARS {
        return 0..text.len();
    }
    let mark = |one| "。！？…；!?;\n".contains(one);
    let close = |one: char| one.is_whitespace() || "”’」』）)".contains(one);
    let before = text[..at].rfind(mark).map_or(text, |at| &text[at..]);
    let start = before.trim_start_matches(|one| mark(one) || close(one));
    let after = text[at..].find(mark).map_or("", |next| &text[at + next..]);
    let end = after.trim_start_matches(|one| mark(one) || close(one));
    text.len() - start.len()..text.len() - end.len()
}

/// 整行是一句引来的话，或者对白。地名、书斋名自己带着引号的不是。
fn is_quote(text: &str) -> bool {
    let mut rest = text.trim().trim_end_matches(['。', '，']).chars();
    let open = rest
        .next()
        .filter(|one| *one == '"' || OPENERS.contains(one));
    let rest = rest.as_str();
    open.map(closer_of).is_some_and(|close| {
        let end = rest.find(close);
        end.is_none_or(|at| at + close.len_utf8() == rest.len())
    })
}

/// 成句的，话没有说完的，或者太长的，不是题目，哪怕没有标点。
pub(crate) fn prose(text: &str) -> bool {
    let text = text.trim();
    text.contains(['。', '！', '？', '…', '；', '!', '?', ';'])
        || text.ends_with(['.', '：', ':', '，', ','])
        || text.chars().count() > TITLE_CHARS
}

/// 每一个年份，和它从第几个字节起。
fn years(text: &str) -> Vec<(usize, When)> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(one) = text[at..].chars().next() {
        let (before, here) = text.split_at(at);
        let era = ERAS.split(' ').find_map(|era| here.strip_prefix(era));
        let number = here.trim_start_matches(is_number);
        let pair = here.strip_prefix(is_stem);
        let pair = pair.and_then(|one| one.strip_prefix(is_branch));
        let (after, when) = if let Some(after) = era {
            (after, reign(after).then_some(When::Early))
        } else if number.len() < here.len() {
            let said = &here[..here.len() - number.len()];
            (number, numbered(before, said, number))
        } else if let Some(after) = pair {
            // “丁丑年”“壬寅冬月”。
            let sound = year(after).is_some() || goes_on(after);
            (after, sound.then_some(When::Early))
        } else {
            (&here[one.len_utf8()..], None)
        };
        found.extend(when.map(|when| (at, when)));
        at = text.len() - after.len();
    }
    found
}

/// 朝代后面是不是写着第几年，中间只有数、干支和标点：“民国三十七八年”“民国十六又十七年”“光绪丙午年”。
fn reign(after: &str) -> bool {
    let counts = |one| is_number(one) || is_stem(one) || is_branch(one) || "元初末".contains(one);
    let between = |one| is_mark(one) || "又有和与".contains(one);
    let rest = after.trim_start_matches(|one| counts(one) || between(one));
    let said = &after[..after.len() - rest.len()];
    said.contains(counts) && (rest.starts_with('年') || !rest.starts_with(char::is_alphanumeric))
}

/// 一个数是不是年份。
fn numbered(before: &str, number: &str, after: &str) -> Option<When> {
    let arabic = number.starts_with(|one: char| matches!(one, '0'..='9' | '０'..='９'));
    let digits: Vec<u32> = number.chars().map_while(digit).collect();
    match digits[..] {
        // 汉字连着写五六位的，是两个挨着的年份：“一九三七八年”。
        [a, b, c, d, ref more @ ..] if more.is_empty() || !arabic => {
            // 阿拉伯数字没写“年”的，要括起来，或者在一行短话的头上、末了，或者接着别的数：“（1932）”
            // “北平 1932”“1932.10”“1926—1936”。“共 1932 字”不是。
            let (left, right) = (before.trim_end(), after.trim_start());
            let short = before.chars().count() + after.chars().count() < SIGNATURE_CHARS;
            let alone = left.ends_with(['（', '(', '〔']) && right.starts_with(['）', ')', '〕'])
                || short && (left.is_empty() || right.trim_end_matches('。').is_empty());
            let joined = right.starts_with(JOINS)
                && right.trim_start_matches(is_mark).starts_with(is_number)
                || left.ends_with(JOINS) && left.trim_end_matches(is_mark).ends_with(is_number);
            let ends = !after.starts_with(char::is_alphanumeric);
            let sound = year(after).is_some() || goes_on(after);
            let sound = sound || ends && (!arabic || alone || joined);
            let year = a * 1000 + b * 100 + c * 10 + d;
            (sound && (1600..=2100).contains(&year)).then_some(match year as u16 {
                ..EARLY_BEFORE => When::Early,
                EARLY_BEFORE..TODAY_FROM => When::Between,
                year => When::Today(year),
            })
        }
        // 没写朝代的，后面接着月份、季节、“写于”的才是年份，不然说的是过了多久。写到个位的
        // “一千九百三十二年”也是。
        _ => {
            let full = digits.len() < 4 && number.chars().count() > 5;
            let sound = year(after).is_some_and(|after| full || goes_on(after));
            (sound && number != "一" && !before.ends_with('第')).then_some(When::Early)
        }
    }
}

/// “年”字后面的话。
fn year(after: &str) -> Option<&str> {
    after.trim_start().strip_prefix('年')
}

/// 年份后面接着月份、季节、节日，或者“写于某地”。
fn goes_on(after: &str) -> bool {
    const TIMES: &str =
        "春 夏 秋 冬 元旦 元月 正月 腊月 臘月 元宵 清明 端午 重阳 重陽 除夕 双十 雙十";
    let after = after.trim_start_matches(is_mark);
    let rest = after.trim_start_matches(is_number);
    if rest.len() < after.len() {
        return rest.trim_start().starts_with('月');
    }
    let two: String = after.chars().take(2).collect();
    let place = after.trim_start_matches(['写', '寫', '作', '记', '記', '识', '識']);
    TIMES.split(' ').any(|one| two.contains(one)) || place.starts_with(['于', '於'])
}

/// 清代和民国，连同那时日本的。“民廿一年”“民卅一年”是民国的省写。
const ERAS: &str = "民国 民國 民廿 民卅 光绪 光緒 宣统 宣統 同治 咸丰 咸豐 道光 嘉庆 嘉慶 乾隆 雍正 康熙 \
                    明治 大正 昭和";

/// 两个数之间的。
const JOINS: [char; 12] = [
    '.', '．', '·', '/', '-', '—', '－', '–', '~', '～', '至', '到',
];

/// 夹在年、月、日之间的。
fn is_mark(one: char) -> bool {
    one.is_whitespace() || JOINS.contains(&one) || "，,、间間".contains(one)
}

/// 天干。
fn is_stem(one: char) -> bool {
    "甲乙丙丁戊己庚辛壬癸".contains(one)
}

/// 地支。
fn is_branch(one: char) -> bool {
    "子丑寅卯辰巳午未申酉戌亥".contains(one)
}

fn is_number(one: char) -> bool {
    digit(one).is_some() || "十百千廿卅念".contains(one)
}

pub(crate) fn digit(one: char) -> Option<u32> {
    let found = "〇一二三四五六七八九".chars().position(|same| same == one);
    match one {
        // 稿子里常拿字母 O 当“〇”。
        '零' | '○' | 'O' | 'Ｏ' => Some(0),
        '０'..='９' => Some(one as u32 - '０' as u32),
        _ => one.to_digit(10).or(found.map(|at| at as u32)),
    }
}
