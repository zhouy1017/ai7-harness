//! 数字、年份、百分数归一以后再比：“3 million”和“300 万”是同一个数。
//! 只从原文里认阿拉伯数字（英文写出来的数不认）；译文里阿拉伯和中文数字都认。

use std::collections::BTreeSet;

/// 放大一百万倍记，小数不丢。
const SCALE: i128 = 1_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Number {
    value: i128,
    percent: bool,
}

/// 原文里的数有没有在译文里都找得到。
pub(super) fn all_kept(source: &str, translation: &str) -> bool {
    let there = in_translation(&plain(translation));
    in_source(&plain(source)).iter().all(|(number, decade)| {
        there.contains(number)
            // “1990s”译成“20 世纪 90 年代”。
            || (*decade
                && there.contains(&Number {
                    value: number.value % (100 * SCALE),
                    percent: false,
                }))
    })
}

/// 全角数字和符号换成半角。
fn plain(text: &str) -> String {
    text.chars()
        .map(|one| match one {
            '０'..='９' => char::from(b'0' + (u32::from(one) - u32::from('０')) as u8),
            '％' => '%',
            '．' => '.',
            '−' | '－' => '-',
            '億' => '亿',
            '萬' => '万',
            _ => one,
        })
        .collect()
}

/// 开头的阿拉伯数字（带千分位和小数点）占几个字节，值是多少。
fn arabic(text: &str) -> Option<(usize, i128)> {
    let bytes = text.as_bytes();
    let digit = |at: usize| bytes.get(at).is_some_and(u8::is_ascii_digit);
    if !digit(0) {
        return None;
    }
    let (mut at, mut value) = (0, 0i128);
    loop {
        if digit(at) {
            value = value
                .saturating_mul(10)
                .saturating_add(i128::from(bytes[at] - b'0'));
            at += 1;
        } else if bytes.get(at) == Some(&b',')
            && digit(at + 1)
            && digit(at + 2)
            && digit(at + 3)
            && !digit(at + 4)
        {
            at += 1;
        } else {
            break;
        }
    }
    let mut value = value.saturating_mul(SCALE);
    if bytes.get(at) == Some(&b'.') && digit(at + 1) {
        at += 1;
        let mut place = SCALE / 10;
        while digit(at) {
            value = value.saturating_add(i128::from(bytes[at] - b'0') * place);
            place /= 10;
            at += 1;
        }
    }
    Some((at, value))
}

/// 两个数字之间的连字符（1980-1985）不当负号。
fn signed(before: &str, value: i128) -> i128 {
    let before = before.trim_end();
    let negative = before.ends_with('负')
        || before.strip_suffix('-').is_some_and(|left| {
            !left
                .trim_end()
                .ends_with(|one: char| one.is_ascii_digit() || one == '%')
        });
    if negative { -value } else { value }
}

/// 原文里的数，连同是不是“某某年代”的写法。
fn in_source(text: &str) -> Vec<(Number, bool)> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        let Some((length, value)) = arabic(rest) else {
            at += rest.chars().next().map_or(1, char::len_utf8);
            continue;
        };
        let (length, value) = if rest[length..].trim_start().starts_with(['万', '亿']) {
            spoken(rest).unwrap_or((length, value))
        } else {
            (length, value)
        };
        let mut value = signed(&text[..at], value);
        at += length;
        let after = text[at..].trim_start_matches([' ', '-', '\u{a0}']);
        let word: String = after
            .chars()
            .take_while(char::is_ascii_alphabetic)
            .collect::<String>()
            .to_ascii_lowercase();
        let times = match word.as_str() {
            "thousand" => 1_000,
            "million" => 1_000_000,
            "billion" | "bn" => 1_000_000_000,
            "trillion" => 1_000_000_000_000,
            _ => 1,
        };
        value = value.saturating_mul(times);
        let after = if times == 1 {
            after
        } else {
            after[word.len()..].trim_start()
        };
        let lower = after.get(..8).unwrap_or(after).to_ascii_lowercase();
        let percent =
            after.starts_with('%') || lower.starts_with("percent") || lower.starts_with("per cent");
        let decade = !percent && text[at..].starts_with('s') && value % (10 * SCALE) == 0;
        found.push((Number { value, percent }, decade));
    }
    found
}

fn chinese_digit(one: char) -> Option<i128> {
    Some(match one {
        '零' | '〇' => 0,
        '一' => 1,
        '二' | '两' => 2,
        '三' => 3,
        '四' => 4,
        '五' => 5,
        '六' => 6,
        '七' => 7,
        '八' => 8,
        '九' => 9,
        _ => return None,
    })
}

/// 开头的一个数（阿拉伯、中文或混写，如“3.5亿”“三百万”）占几个字节，值是多少。
fn spoken(text: &str) -> Option<(usize, i128)> {
    let (mut at, mut yi, mut wan, mut small) = (0, 0i128, 0i128, 0i128);
    let mut held: Option<i128> = None;
    let mut seen = false;
    while let Some(one) = text[at..].chars().next() {
        if let Some((length, value)) = arabic(&text[at..]) {
            held = Some(value);
            at += length;
        } else if let Some(digit) = chinese_digit(one) {
            // 连着念的数字是一位一位的：“一九八四”。
            held = Some(held.map_or(digit * SCALE, |before| {
                before.saturating_mul(10).saturating_add(digit * SCALE)
            }));
            at += one.len_utf8();
        } else if let Some(unit) = match one {
            '十' => Some(10),
            '百' => Some(100),
            '千' => Some(1_000),
            _ => None,
        } {
            small = small.saturating_add(held.take().unwrap_or(SCALE).saturating_mul(unit));
            at += one.len_utf8();
        } else if seen && (one == '万' || one == '亿') {
            let section = small.saturating_add(held.take().unwrap_or(0));
            small = 0;
            if one == '万' {
                wan = wan.saturating_add(section.saturating_mul(10_000));
            } else {
                let below = yi.saturating_add(wan).saturating_add(section);
                yi = below.saturating_mul(100_000_000);
                wan = 0;
            }
            at += one.len_utf8();
        } else if seen && one.is_whitespace() && text[at..].trim_start().starts_with(['万', '亿'])
        {
            at += one.len_utf8();
        } else {
            break;
        }
        seen = true;
    }
    let value = yi
        .saturating_add(wan)
        .saturating_add(small)
        .saturating_add(held.unwrap_or(0));
    seen.then_some((at, value))
}

fn in_translation(text: &str) -> BTreeSet<Number> {
    let mut found = BTreeSet::new();
    let mut at = 0;
    while at < text.len() {
        let mut before = &text[..at];
        let rest = &text[at..];
        let said_percent = rest.starts_with("百分之");
        let mut digits = rest;
        if let Some(after) = rest.strip_prefix("百分之") {
            // “负百分之五”和“百分之负五”。
            digits = after;
            if let Some(unsigned) = after.strip_prefix(['负', '-']) {
                before = &after[..after.len() - unsigned.len()];
                digits = unsigned;
            }
        }
        let Some((length, value)) = spoken(digits) else {
            at += rest.chars().next().map_or(1, char::len_utf8);
            continue;
        };
        let value = signed(before, value);
        at += rest.len() - digits.len() + length;
        let percent = said_percent || text[at..].trim_start().starts_with('%');
        found.insert(Number { value, percent });
    }
    found
}
