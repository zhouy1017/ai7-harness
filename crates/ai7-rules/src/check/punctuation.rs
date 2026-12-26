//! 标点和数字。成对的记号另在 [`super::quotes`]。

use std::{collections::HashMap, ops::Range};

use super::{Check, Raw, View, quotes};
use crate::tuning::rare_limit;

pub(super) fn is_han(one: char) -> bool {
    matches!(one, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{20000}'..='\u{3ffff}')
}

/// 中文字，或中文的标点。
fn is_chinese(one: char) -> bool {
    is_han(one) || "，。！？；：、“”‘’「」『』（）《》〈〉【】〔〕…—".contains(one)
}

pub(super) fn scan(views: &[View<'_>], cancelled: &dyn Fn() -> bool) -> Option<Vec<Raw>> {
    let mut found = Vec::new();
    quotes::scan(views, cancelled, &mut found)?;

    // 整本书的全角标点和引号各有多少，判断“和多数不一样”用。
    let mut counts: HashMap<char, usize> = HashMap::new();
    for view in views {
        for one in view.paragraph.text.chars() {
            if "，；？！：“‘「『".contains(one) {
                *counts.entry(one).or_default() += 1;
            }
        }
    }
    let count = |one: char| counts.get(&one).copied().unwrap_or_default();
    let mut half: HashMap<char, Vec<(usize, usize)>> = HashMap::new();

    let mut corner_only = Vec::new();
    for (nth, view) in views.iter().enumerate() {
        if cancelled() {
            return None;
        }
        let chars: Vec<(usize, char)> = view.paragraph.text.char_indices().collect();
        let at = |i: usize| chars.get(i).map(|(_, one)| *one);
        let end = |i: usize| {
            chars
                .get(i)
                .map_or(view.paragraph.text.len(), |(byte, _)| *byte)
        };
        let mut i = 0;
        while i < chars.len() {
            let (byte, one) = chars[i];
            let mut next = i + 1;
            while at(next) == Some(one) {
                next += 1;
            }
            let run = next - i;
            let before = i.checked_sub(1).and_then(at);
            let after = at(next);
            let chinese_before = before.is_some_and(is_chinese);
            let chinese_after = after.is_none_or(is_chinese);
            let whole = byte..end(next);
            let mut push = |bytes: Range<usize>, check, suggestion: Option<&str>| {
                let mut raw = Raw::new(nth, bytes, check);
                raw.suggestion = suggestion.map(str::to_owned);
                found.push(raw);
            };
            match one {
                '，' | '、' | '；' | '：' if run >= 2 => {
                    push(whole, Check::Repeated, Some(&one.to_string()));
                }
                '。' if run == 2 => push(whole, Check::Repeated, Some("。")),
                '。' if run >= 3 => push(whole, Check::DotsAsEllipsis, Some("……")),
                '.' if run >= 3 && (chinese_before || after.is_some_and(is_han)) => {
                    push(whole, Check::DotsAsEllipsis, Some("……"));
                }
                '…' if run % 2 == 1 => push(whole, Check::ShortEllipsis, Some("……")),
                '-' | '－' if run == 2 && before.is_some_and(is_han) => {
                    push(whole, Check::HyphenAsDash, Some("——"));
                }
                ',' | ';' | '?' | '!' | ':' if run == 1 && chinese_before && chinese_after => {
                    half.entry(one).or_default().push((nth, byte));
                }
                '.' if run == 1 && chinese_before && after.is_some_and(is_han) => {
                    half.entry(one).or_default().push((nth, byte));
                }
                '「' | '『' => {
                    for (byte, _) in &chars[i..next] {
                        let bytes = *byte..*byte + one.len_utf8();
                        // 书里主要用弯引号时，逐处报；整本都用直角引号的，全书只说一次。
                        if count('“') + count('‘') >= count('「') + count('『') {
                            let to = if one == '「' { "“" } else { "‘" };
                            push(bytes, Check::CornerQuotes, Some(to));
                        } else if corner_only.is_empty() {
                            corner_only.push((nth, bytes));
                        }
                    }
                }
                _ => {}
            }
            i = next;
        }
        numbers(nth, &chars, view.paragraph.text.len(), &mut found);
    }
    for (nth, bytes) in corner_only {
        let mut raw = Raw::new(nth, bytes, Check::CornerQuotes);
        raw.note = Some("全书用的都是直角引号".to_owned());
        found.push(raw);
    }

    let mut half: Vec<_> = half.into_iter().collect();
    half.sort_unstable_by_key(|(mark, _)| *mark);
    for (mark, places) in half {
        let full = match mark {
            ',' => '，',
            ';' => '；',
            '?' => '？',
            '!' => '！',
            ':' => '：',
            _ => '。',
        };
        // 原貌保留的书只在本书几乎都用全角时报少数的半角。
        let rare = count(full) >= 3 && places.len() <= rare_limit(count(full));
        for (nth, byte) in places {
            let mut raw = Raw::new(nth, byte..byte + 1, Check::HalfWidth);
            raw.suggestion = Some(full.to_string());
            raw.dominant = rare;
            found.push(raw);
        }
    }
    Some(found)
}

/// 阿拉伯数字的几种写法问题。
fn numbers(nth: usize, chars: &[(usize, char)], length: usize, found: &mut Vec<Raw>) {
    let digit = |one: char| one.is_ascii_digit() || ('０'..='９').contains(&one);
    let at = |i: usize| chars.get(i).map(|(_, one)| *one);
    let end = |i: usize| chars.get(i).map_or(length, |(byte, _)| *byte);
    let skip_number = |mut i: usize| {
        while at(i).is_some_and(|one| digit(one) || one == '.' || one == '．') {
            i += 1;
        }
        i
    };
    let mut i = 0;
    while i < chars.len() {
        let one = chars[i].1;
        if matches!(one, '.' | '．')
            && !i
                .checked_sub(1)
                .and_then(at)
                .is_some_and(|one| one.is_ascii_alphanumeric() || digit(one) || one == '.')
            && at(i + 1).is_some_and(digit)
            && matches!(at(skip_number(i + 1)), Some('%' | '％'))
        {
            let next = skip_number(i + 1) + 1;
            let mut raw = Raw::new(nth, end(i)..end(next), Check::LeadingZero);
            raw.suggestion = Some(format!("0{}", text_of(&chars[i..next])));
            found.push(raw);
            i = next;
            continue;
        }
        if !digit(one) {
            i += 1;
            continue;
        }
        let mut next = i;
        while at(next).is_some_and(digit) {
            next += 1;
        }
        let run = &chars[i..next];
        if run.iter().any(|(_, one)| one.is_ascii()) && run.iter().any(|(_, one)| !one.is_ascii()) {
            found.push(Raw::new(nth, end(i)..end(next), Check::MixedDigits));
        }
        let first = skip_number(i);
        if matches!(at(first), Some('～' | '~' | '—')) {
            let mut second = first;
            while matches!(at(second), Some('～' | '~' | '—')) {
                second += 1;
            }
            let after = skip_number(second);
            if after > second
                && let Some(unit @ ('%' | '％' | '万' | '亿')) = at(after)
            {
                let mut raw = Raw::new(nth, end(i)..end(after + 1), Check::RangeUnit);
                raw.suggestion = Some(format!(
                    "{}{unit}{}",
                    text_of(&chars[i..first]),
                    text_of(&chars[first..=after])
                ));
                found.push(raw);
                i = after + 1;
                continue;
            }
        }
        i = next;
    }
}

fn text_of(chars: &[(usize, char)]) -> String {
    chars.iter().map(|(_, one)| *one).collect()
}
