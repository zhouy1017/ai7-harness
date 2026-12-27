//! 篇末的落款，和里面写明的年份。

use crate::{
    context::Paragraph,
    tuning::{CHRONOLOGY_ROWS, COLOPHON_CHARS, NAME_CHARS, SIGNATURE_CHARS},
};

/// 从第几段起是落款：最后一句正文以后的日期，和“作者”“（全书完）”这样不成句的短行。
pub(crate) fn begins(held: &[&Paragraph]) -> usize {
    let lines = held.iter().rev().map(|one| one.text.trim());
    // 一行一个年份排下来的是年表。
    let rows = lines
        .filter(|text| !text.is_empty())
        .take_while(|text| {
            let line: Vec<char> = text.chars().map(plain).collect();
            year_at(&line).is_some() && !read(text).1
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
            !short && read(text).0.is_empty()
        })
        .map_or(0, |last| last + 1)
}

/// 一行日期里的年份，和它像不像落款：括起来的，或者写着“写于、记于、改定”。
/// 叙述的话里带着年份的、版权页的行，不是这样的一行，读不出年份。
pub(crate) fn read(text: &str) -> (Vec<u16>, bool) {
    let none = (Vec::new(), false);
    let imprint = ["版", "印刷", "重印", "印行", "ISBN"];
    if text.chars().count() > COLOPHON_CHARS || imprint.iter().any(|word| text.contains(word)) {
        return none;
    }
    let line: Vec<char> = text.trim().chars().map(plain).collect();
    let mut years = Vec::new();
    // 去掉日期还剩什么话。
    let mut said = String::new();
    let mut at = 0;
    while let Some(one) = line.get(at) {
        let inside = at > 0 && digit(line[at - 1]).is_some();
        if let Some((year, length)) = year_at(&line[at..]).filter(|_| !inside) {
            years.push(year);
            at += length;
            continue;
        }
        if !one.is_whitespace()
            && digit(*one).is_none()
            && !"十廿卅年月日号元初末春夏秋冬夜晨之上中下旬底。，、.．-—－/·（）()〔〕"
                .contains(*one)
        {
            said.push(*one);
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
    if told || !(signing || said.chars().count() <= NAME_CHARS) {
        return none;
    }
    let bracketed = line.first().is_some_and(|one| "（(〔".contains(*one));
    (years, signing || bracketed)
}

/// 从这里起是不是一个年份，占几个字。公元的四位数后面要有“年”，或者像“1932.10”接着月份。
fn year_at(line: &[char]) -> Option<(u16, usize)> {
    if let Some(rest) = line.strip_prefix(&['民', '国']) {
        let length = rest.iter().position(|one| *one == '年')?;
        let year = 1911 + number(&rest[..length])?;
        return (1912..=2100)
            .contains(&year)
            .then_some((year as u16, length + 3));
    }
    let digits = line.get(..4)?.iter();
    let year = digits
        .map(|one| digit(*one))
        .try_fold(0, |year, one| Some(year * 10 + one?))?;
    let next = line.get(5).copied();
    let whole = match line.get(4)? {
        '年' => next != Some('代'),
        one => ".．-—－/、，·".contains(*one) && next.and_then(digit).is_some(),
    };
    (whole && (1600..=2100).contains(&year)).then_some((year as u16, 5))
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
