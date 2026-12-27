//! 篇末的落款，和里面写明的年份。

use std::ops::Range;

use crate::{
    context::{Form, Paragraph},
    tuning::{CHRONOLOGY_ROWS, COLOPHON_CHARS, LIFE_ROWS, LIFE_YEARS, NAME_CHARS, SIGNATURE_CHARS},
};

/// 一篇里的一行日期。
pub(crate) struct Dated {
    /// 第几段。
    pub nth: usize,
    pub line: Line,
    /// 在篇末，后面没有成句的正文。
    pub closing: bool,
    pub stands: Stands,
}

/// 这一行日期说的是不是写作时间。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Stands {
    /// 是这一篇的落款。
    Colophon,
    /// 看不准。
    Unclear,
    /// 不是，是年表里的一行。
    Life,
}

/// 读出来的一行日期。
#[derive(Default)]
pub(crate) struct Line {
    pub years: Vec<u16>,
    /// 括起来的、单单一个日期收着句号的，或者写着“写于、记于、改定”：不在篇末，也可能是哪一篇的落款。
    pub signed: bool,
    /// 有年份没读出来，如“1926—27年”。
    pub partial: bool,
    words: Words,
}

/// 日期以外还有什么话。
#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum Words {
    /// 没有，或者写着“写于、记于、改定”。
    #[default]
    Colophon,
    /// 前面隔开写着一个名字，如“鲁迅 一九三二年十月”。
    Name,
    /// 别的话，如“1936年 逝世”，说的不一定是写作；“1881—1936”这样隔着大半辈子的也是。
    Other,
}

/// 这一篇里的每一行日期。
pub(crate) fn dates(held: &[&Paragraph]) -> Vec<Dated> {
    let begins = begins(held);
    let last = last(held, begins);
    let mut found: Vec<Dated> = Vec::new();
    for (nth, one) in held.iter().enumerate() {
        let line = read(&one.text);
        if one.form == Form::Prose && !line.years.is_empty() {
            found.push(Dated {
                nth,
                line,
                closing: nth >= begins,
                stands: Stands::Unclear,
            });
        }
    }
    let told = |one: &&Dated| one.line.words != Words::Colophon;
    let life = found.iter().filter(told).count() >= LIFE_ROWS;
    let bare = |one: &&Dated| last.contains(&one.nth) && !one.line.signed;
    let rows = found.iter().filter(bare).count() >= CHRONOLOGY_ROWS;
    for one in &mut found {
        one.stands = match one.line.words {
            Words::Other if life => Stands::Life,
            Words::Other => Stands::Unclear,
            Words::Name if life => Stands::Unclear,
            _ if last.contains(&one.nth) && !rows => Stands::Colophon,
            _ => Stands::Unclear,
        };
    }
    found
}

/// 从第几段起是落款：最后一句正文以后的日期，和“作者”“（全书完）”这样不成句的短行。
fn begins(held: &[&Paragraph]) -> usize {
    let lines = held.iter().rev().map(|one| one.text.trim());
    // 一行一个年份排下来的是年表。
    let rows = lines
        .filter(|text| !text.is_empty())
        .take_while(|text| {
            let line: Vec<char> = text.chars().map(plain).collect();
            year_at(&line, None).is_some() && !read(text).signed
        })
        .count();
    if rows >= CHRONOLOGY_ROWS {
        return held.len();
    }
    held.iter()
        .rposition(|one| {
            let text = one.text.trim();
            let short = text.chars().count() <= SIGNATURE_CHARS
                && !text.contains(['。', '！', '？', '…', '，', '；', '”'])
                && !text.chars().any(|one| digit(one).is_some());
            !short && read(text).years.is_empty()
        })
        .map_or(0, |last| last + 1)
}

/// 篇末最后连着的几行日期。后面的短行合起来也只有署名那么长：不加标点的诗，一行一行都很短。
fn last(held: &[&Paragraph], begins: usize) -> Range<usize> {
    let mut found: Option<Range<usize>> = None;
    let mut after = 0;
    for nth in (begins..held.len()).rev() {
        let text = held[nth].text.trim();
        if text.is_empty() {
            continue;
        }
        if !read(text).years.is_empty() {
            found = Some(nth..found.map_or(nth + 1, |last| last.end));
            continue;
        }
        after += text.chars().count();
        if found.is_some() || after > SIGNATURE_CHARS {
            break;
        }
    }
    found.unwrap_or_default()
}

/// 叙述的话里带着年份的、版权页的行，不是一行日期，读不出年份。
pub(crate) fn read(text: &str) -> Line {
    let imprint = ["版", "印刷", "重印", "印行", "ISBN"];
    if text.chars().count() > COLOPHON_CHARS || imprint.iter().any(|word| text.contains(word)) {
        return Line::default();
    }
    let line: Vec<char> = text.trim().chars().map(plain).collect();
    let mut found = Line::default();
    // 去掉日期还剩什么话；第一个年份前面有几个字，和它是不是连着说的，如“逝世于1936年”。
    let (mut said, mut before, mut joined) = (String::new(), 0, false);
    // 上一个年份，和它后面是不是写着“到”。刚读完它，还没有读到别的数。
    let mut from: Option<Year> = None;
    let (mut until, mut fresh) = (false, false);
    let mut at = 0;
    while let Some(one) = line.get(at) {
        if let Some(year) = year_at(&line[at..], from.filter(|_| until)) {
            if found.years.is_empty() {
                before = said.chars().count();
                joined = at > 0 && is_said(line[at - 1]) || said.ends_with('于');
            }
            found.years.push(year.year);
            at += year.length;
            (from, until, fresh) = (Some(year), false, true);
            continue;
        }
        let length = numeral(&line[at..]);
        if length > 0 {
            // 紧跟着年份又当不成月份的，和自己带着“年”字的，也是年份，只是没读出来。
            let month = number(&line[at..at + length]).is_some_and(|one| (1..=12).contains(&one));
            let next = line[at + length..].iter().find(|one| !one.is_whitespace());
            found.partial |= from.is_some() && (next == Some(&'年') || (fresh && !month));
            at += length;
            fresh = false;
            continue;
        }
        until |= UNTIL.contains(*one);
        if is_said(*one) {
            said.push(*one);
            (until, fresh) = (false, false);
        }
        at += 1;
    }
    const SIGNING: [&str; 16] = [
        "写于", "写在", "作于", "记于", "识于", "序于", "书于", "稿于", "改于", "写完", "写毕",
        "初稿", "完稿", "脱稿", "定稿", "改定",
    ];
    let signing = SIGNING.iter().any(|word| said.contains(word))
        || said.starts_with('于')
        || said.ends_with(['记', '识', '序', '志', '稿']);
    let told = said.contains(['他', '她', '它', '你', '们', '是', '了', '说', '“', '「']);
    let words = said.chars().count();
    if told || !(signing || words <= NAME_CHARS) {
        return Line::default();
    }
    let years = found.years.iter();
    let ages = years.clone().max().unwrap_or(&0) - years.min().unwrap_or(&0) >= LIFE_YEARS;
    found.words = if signing || (words == 0 && !ages) {
        Words::Colophon
    } else if before == words && !joined && found.years.len() == 1 {
        Words::Name
    } else {
        Words::Other
    };
    let bracketed = line.first().is_some_and(|one| "（(〔".contains(*one));
    found.signed =
        signing || bracketed || (words == 0 && line.last().is_some_and(|one| "。.".contains(*one)));
    found
}

/// 两个年份之间的“到”。
const UNTIL: &str = "-—－–~～〜至到";

/// 日期以外的话。
fn is_said(one: char) -> bool {
    const DATE: &str = "十廿卅年月日号元初末春夏秋冬夜晨早晚旦除夕节之上中下旬底间";
    let mark = "。，、.,．/·（）()〔〕".contains(one) || UNTIL.contains(one);
    !(one.is_whitespace() || digit(one).is_some() || DATE.contains(one) || mark)
}

#[derive(Clone, Copy)]
struct Year {
    year: u16,
    /// 占几个字。
    length: usize,
    /// 民国的年份。
    republic: bool,
}

/// 从这里起是不是一个年份。公元的四位数后面要有“年”，或者像“1932.10”“1926—1936”接着别的数。
/// `from` 是说到“到”字前面的那个年份：后一个可以不写“年”，也可以不再写“民国”。
fn year_at(line: &[char], from: Option<Year>) -> Option<Year> {
    let space = |at: usize| {
        let spaces = line[at..].iter().take_while(|one| one.is_whitespace());
        at + spaces.count()
    };
    let named = line.starts_with(&['民', '国']);
    let republic = named || from.is_some_and(|one| one.republic);
    let start = if named { space(2) } else { 0 };
    let length = numeral(&line[start..]);
    let digits = &line[start..start + length];
    let four = <&[char; 4]>::try_from(digits).ok().filter(|_| !named);
    let four = four.and_then(|four| {
        let mut four = four.iter().map(|one| digit(*one));
        four.try_fold(0, |year, one| Some(year * 10 + one?))
    });
    let (year, republic) = match four {
        Some(year) => (year, false),
        None if republic && length > 0 => (1911 + number(digits)?, true),
        None => return None,
    };
    let sound = if republic { 1912..=2100 } else { 1600..=2100 };
    if !sound.contains(&year) {
        return None;
    }
    let end = start + length;
    let next = space(end);
    let length = if line.get(next) == Some(&'年') {
        (line.get(next + 1) != Some(&'代')).then_some(next + 1)?
    } else {
        // 接着的是另一个数，或者它就是“到”后面的那一个。
        let mark = |one: &char| one.is_whitespace() || is_mark(*one);
        let marks = line[end..].iter().take_while(|one| mark(one)).count();
        let number = numeral(&line[end + marks..]) > 0;
        let joined = line[end..end + marks].iter().any(|one| is_mark(*one)) && number;
        (joined || (from.is_some() && !republic)).then_some(end)?
    };
    Some(Year {
        year: year as u16,
        length,
        republic,
    })
}

/// 夹在年、月、日之间的。
fn is_mark(one: char) -> bool {
    ".．/·，,、".contains(one) || UNTIL.contains(one)
}

/// 从这里起的一个数占几个字。
fn numeral(line: &[char]) -> usize {
    let first = |one: char| digit(one).is_some() || "十廿卅元".contains(one);
    if !line.first().is_some_and(|one| first(*one)) {
        return 0;
    }
    let digits = line.iter().take_while(|one| first(**one) || **one == '百');
    digits.count()
}

/// “二十六”“廿六”“一〇二”“元”。
fn number(text: &[char]) -> Option<u32> {
    let (mut total, mut last) = (0, 0);
    for one in text {
        match one {
            '元' => last = 1,
            '廿' => total += 20,
            '卅' => total += 30,
            '十' => (total, last) = (total + last.max(1) * 10, 0),
            '百' => (total, last) = (total + last.max(1) * 100, 0),
            _ => last = (last * 10 + digit(*one)?).min(1000),
        }
    }
    Some(total + last)
}

pub(crate) fn digit(one: char) -> Option<u32> {
    let found = "〇一二三四五六七八九".chars().position(|same| same == one);
    match one {
        '零' | '○' => Some(0),
        _ => one.to_digit(10).or(found.map(|at| at as u32)),
    }
}

/// 落款里常见的几个繁体字和全角数字，换成好认的。
fn plain(one: char) -> char {
    match one {
        '國' => '国',
        '寫' => '写',
        '記' => '记',
        '識' => '识',
        '於' => '于',
        '書' => '书',
        '０'..='９' => char::from(b'0' + (one as u32 - '０' as u32) as u8),
        _ => one,
    }
}
