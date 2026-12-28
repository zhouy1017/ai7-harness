//! 看不见的字、乱码。

use super::{Why, tuning};

/// 看不见、会混进引文的字。
pub(super) fn unseen(c: char) -> Option<Why> {
    match c {
        '\u{ad}' | '\u{180e}' | '\u{200b}'..='\u{200d}' | '\u{2060}'..='\u{2064}' | '\u{feff}' => {
            Some(Why::ZeroWidth)
        }
        '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => {
            Some(Why::BidiControl)
        }
        '\u{e0000}'..='\u{e007f}' => Some(Why::TagChar),
        _ => None,
    }
}

/// 不是字的控制字符：直接不要。
pub(super) fn control(c: char) -> bool {
    (c.is_control() && c != '\t') || matches!(c, '\u{fffe}' | '\u{ffff}')
}

fn private(c: char) -> bool {
    matches!(c, '\u{e000}'..='\u{f8ff}' | '\u{f0000}'..='\u{ffffd}' | '\u{100000}'..='\u{10fffd}')
}

/// 汉字、常用标点、字母、数字和常见符号。
fn ordinary(c: char) -> bool {
    c != '\u{fffd}'
        && !private(c)
        && (c.is_alphanumeric()
            || c.is_whitespace()
            || matches!(c,
                '!'..='~'
                | '\u{a1}'..='\u{bf}' | '×' | '÷'
                | '\u{2b0}'..='\u{36f}'
                | '\u{2010}'..='\u{2bff}'
                | '\u{2e80}'..='\u{303f}'
                | '\u{3099}'..='\u{33ff}'
                | '\u{4dc0}'..='\u{4dff}'
                | '\u{fe10}'..='\u{fe6f}'
                | '\u{ff00}'..='\u{ffef}'
                | '\u{1f000}'..='\u{1faff}'))
}

/// 一页（或没有页的整份）是不是乱码。
pub(super) fn garbled(characters: impl Iterator<Item = char>) -> bool {
    let (mut all, mut odd, mut own) = (0usize, 0usize, 0usize);
    for c in characters.filter(|c| !c.is_whitespace()) {
        all += 1;
        odd += usize::from(!ordinary(c));
        own += usize::from(private(c));
    }
    all > 0
        && (odd as f32 >= all as f32 * tuning::GARBLED_SHARE
            || own as f32 > all as f32 * tuning::PRIVATE_SHARE)
}

/// 中日韩的字和全角标点：拼行、接段时不加空格。
pub(super) fn wide(c: char) -> bool {
    matches!(c,
        '\u{2014}' | '\u{2018}'..='\u{201d}' | '\u{2026}'
        | '\u{2e80}'..='\u{9fff}' | '\u{ac00}'..='\u{d7a3}' | '\u{f900}'..='\u{faff}'
        | '\u{fe10}'..='\u{fe6f}' | '\u{ff00}'..='\u{ffef}' | '\u{20000}'..='\u{3fffd}')
}

/// 文件自己写的题目：一行、不超过 180 个字。
pub(super) fn title(value: Option<String>) -> Option<String> {
    let value = value?;
    let kept: String = value
        .chars()
        .filter(|&c| unseen(c).is_none())
        .map(|c| if control(c) { ' ' } else { c })
        .collect();
    let one = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    (!one.is_empty() && one.chars().count() <= 180 && !one.contains('\u{fffd}')).then_some(one)
}
