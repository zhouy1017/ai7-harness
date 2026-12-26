//! 标点和数字。引号可以跨段，所以按章连着看。

use std::{collections::HashMap, ops::Range};

use super::{Check, Raw, View};
use crate::{
    context::{Form, closer_of},
    tuning::rare_limit,
};

const PAIRS: [char; 10] = ['“', '‘', '「', '『', '（', '《', '〈', '【', '〔', '［'];

fn opener_of(closer: char) -> Option<char> {
    PAIRS
        .into_iter()
        .find(|opener| pair_closer(*opener) == closer)
}

fn pair_closer(opener: char) -> char {
    if opener == '［' {
        '］'
    } else {
        closer_of(opener)
    }
}

pub(super) fn is_han(one: char) -> bool {
    matches!(one, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{20000}'..='\u{3ffff}')
}

/// 中文字，或中文的标点。
fn is_chinese(one: char) -> bool {
    is_han(one) || "，。！？；：、“”‘’「」『』（）《》〈〉【】〔〕…—".contains(one)
}

pub(super) fn scan(views: &[View<'_>], cancelled: &dyn Fn() -> bool) -> Option<Vec<Raw>> {
    let mut found = Vec::new();
    unpaired(views, cancelled, &mut found)?;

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

fn unpaired(views: &[View<'_>], cancelled: &dyn Fn() -> bool, found: &mut Vec<Raw>) -> Option<()> {
    // 开着还没收的：记号、第几段、第几个字节。
    let mut open: Vec<(char, usize, usize)> = Vec::new();
    let lone = |found: &mut Vec<Raw>, nth: usize, byte: usize, mark: char| {
        let mut raw = Raw::new(nth, byte..byte + mark.len_utf8(), Check::Unpaired);
        raw.note = Some("找不到和它配对的另一半".to_owned());
        found.push(raw);
    };
    let mut chapter = None;
    for (nth, view) in views.iter().enumerate() {
        if cancelled() {
            return None;
        }
        let paragraph = view.paragraph;
        let new_chapter = paragraph.form == Form::Heading || paragraph.chapter != chapter;
        chapter = paragraph.chapter;
        if new_chapter {
            for (mark, nth, byte) in open.drain(..) {
                lone(found, nth, byte, mark);
            }
        }
        let start = paragraph.text.len() - paragraph.text.trim_start().len();
        let mut previous = None;
        let mut chars = paragraph.text.char_indices().peekable();
        while let Some((byte, one)) = chars.next() {
            let next = chars.peek().map(|(_, one)| *one);
            if PAIRS.contains(&one) {
                let again = open.iter().rposition(|(mark, ..)| *mark == one);
                // 引文跨段时每段开头再打一次开引号，不是错。
                let continued = byte == start && "“‘「『".contains(one);
                match again {
                    Some(at) if continued && open[at].1 < nth => open[at] = (one, nth, byte),
                    Some(at) if "“「『《".contains(one) => {
                        let (mark, was, place) = open.remove(at);
                        lone(found, was, place, mark);
                        open.push((one, nth, byte));
                    }
                    _ => open.push((one, nth, byte)),
                }
            } else if let Some(opener) = opener_of(one) {
                let apostrophe = one == '’'
                    && previous.is_some_and(|one: char| one.is_ascii_alphabetic())
                    && next.is_some_and(|one| one.is_ascii_alphabetic());
                // “1）”“甲）”这样的序号只有右半边。
                let listed = one == '）' && numbered(&paragraph.text[..byte]);
                let quote = "”’」』".contains(one);
                // 冒号后面的收引号是打错了的开引号：只算这一处，后面照它配对。
                if quote && matches!(previous, Some('：' | ':')) {
                    let mut raw = Raw::new(nth, byte..byte + one.len_utf8(), Check::Unpaired);
                    raw.suggestion = Some(opener.to_string());
                    found.push(raw);
                    open.push((opener, nth, byte));
                    previous = Some(one);
                    continue;
                }
                // 里面那层引号收错了半边，而外层的另一半在后面：错在这里，只算一处。
                let wrong_half = quote
                    && open.last().is_some_and(|(mark, was, _)| {
                        *was == nth && *mark != opener && "“‘「『".contains(*mark)
                    })
                    && spare(&paragraph.text[byte + one.len_utf8()..], opener, one);
                match open.iter().rposition(|(mark, ..)| *mark == opener) {
                    _ if apostrophe => {}
                    _ if wrong_half => {
                        let (mark, ..) = open.pop().expect("刚看过最里面那一个");
                        let mut raw = Raw::new(nth, byte..byte + one.len_utf8(), Check::Unpaired);
                        raw.suggestion = Some(pair_closer(mark).to_string());
                        found.push(raw);
                    }
                    Some(at) => {
                        for (mark, was, place) in open.split_off(at).into_iter().skip(1) {
                            lone(found, was, place, mark);
                        }
                    }
                    None if listed => {}
                    None => {
                        lone(found, nth, byte, one);
                        // 配错了半边只算一处：把本段里等着它的那个开引号一并消掉。
                        if quote
                            && open.last().is_some_and(|(mark, was, _)| {
                                *was == nth && "“‘「『".contains(*mark)
                            })
                        {
                            open.pop();
                        }
                    }
                }
            }
            previous = Some(one);
        }
        // 书名号和括号不跨段。
        let mut at = 0;
        while at < open.len() {
            if "“‘「『".contains(open[at].0) {
                at += 1;
            } else {
                let (mark, was, place) = open.remove(at);
                lone(found, was, place, mark);
            }
        }
    }
    for (mark, nth, byte) in open {
        lone(found, nth, byte, mark);
    }
    Some(())
}

/// `rest` 里有没有多出来、没有开引号配它的 `closer`。
fn spare(rest: &str, opener: char, closer: char) -> bool {
    let mut depth = 0;
    for one in rest.chars() {
        if one == opener {
            depth += 1;
        } else if one == closer {
            if depth == 0 {
                return true;
            }
            depth -= 1;
        }
    }
    false
}

/// `before` 的结尾是不是一个序号：几位数字、一个字母或汉字数目，前面是开头、标点或空白。
fn numbered(before: &str) -> bool {
    let number =
        |one: char| one.is_ascii_alphanumeric() || "一二三四五六七八九十甲乙丙丁".contains(one);
    let rest = before.trim_end_matches(number);
    rest.len() < before.len()
        && before[rest.len()..].chars().count() <= 3
        && !rest.chars().next_back().is_some_and(is_han)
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
