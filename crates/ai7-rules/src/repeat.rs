//! 稿内重复：两处连续多少个字相同。只数汉字、字母和数字，标点和空白不算。

use std::collections::HashMap;

use ai7_protocol::position::Position;

use crate::{
    context::{Context, Paragraph, spans},
    matching::Text,
    tuning::REPEAT_CHARS,
};

/// 重复的是什么。后三种单列。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Repeat {
    Text,
    Verse,
    Quotation,
    /// 固定套语。
    Formula,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Duplicate {
    /// 先出现的那一处，跨段的一段一截。
    pub first: Vec<Position>,
    pub second: Vec<Position>,
    /// 相同的有多少个字。
    pub chars: usize,
    pub kind: Repeat,
}

const FORMULAS: [&str; 6] = [
    "且听下回分解",
    "欲知后事如何",
    "要知后事如何",
    "话说",
    "此致敬礼",
    "版权所有翻印必究",
];

/// 一个算数的字和它在哪里。
struct Unit {
    one: char,
    paragraph: usize,
    start: usize,
    end: usize,
    context: Context,
}

pub(crate) fn duplicates(
    paragraphs: &[Paragraph],
    cancelled: &dyn Fn() -> bool,
) -> Option<Vec<Duplicate>> {
    let mut units = Vec::new();
    for (nth, paragraph) in paragraphs.iter().enumerate() {
        if cancelled() {
            return None;
        }
        let spans = spans(paragraph);
        units.extend(
            paragraph
                .text
                .char_indices()
                .filter(|(_, one)| one.is_alphanumeric())
                .map(|(start, one)| Unit {
                    one,
                    paragraph: nth,
                    start,
                    end: start + one.len_utf8(),
                    context: spans.at(start),
                }),
        );
    }
    let texts: Vec<Text> = paragraphs.iter().map(Text::new).collect();
    let places = |units: &[Unit]| -> Vec<Position> {
        units
            .chunk_by(|one, next| one.paragraph == next.paragraph)
            .map(|run| {
                let bytes = run[0].start..run[run.len() - 1].end;
                texts[run[0].paragraph].position(bytes)
            })
            .collect()
    };
    let chars: Vec<char> = units.iter().map(|one| one.one).collect();
    let mut seen: HashMap<&[char], usize> = HashMap::new();
    let mut found = Vec::new();
    let mut at = 0;
    // 登记到哪儿了：只登记整个在 `at` 前面的起点，两处就不会压在一起。
    let mut indexed = 0;
    while at + REPEAT_CHARS <= chars.len() {
        if at % 1024 == 0 && cancelled() {
            return None;
        }
        while indexed + REPEAT_CHARS <= at {
            seen.entry(&chars[indexed..indexed + REPEAT_CHARS])
                .or_insert(indexed);
            indexed += 1;
        }
        let Some(&earlier) = seen.get(&chars[at..at + REPEAT_CHARS]) else {
            at += 1;
            continue;
        };
        let mut length = REPEAT_CHARS;
        while at + length < chars.len()
            && earlier + length < at
            && chars[earlier + length] == chars[at + length]
        {
            length += 1;
        }
        let second = &units[at..at + length];
        found.push(Duplicate {
            first: places(&units[earlier..earlier + length]),
            second: places(second),
            chars: length,
            kind: kind(&chars[at..at + length], second),
        });
        at += length;
    }
    Some(found)
}

fn kind(chars: &[char], units: &[Unit]) -> Repeat {
    let mut rest: String = chars.iter().collect();
    for formula in FORMULAS {
        rest = rest.replace(formula, "");
    }
    let mostly = |context: Context| {
        units.iter().filter(|one| one.context == context).count() * 2 > units.len()
    };
    if rest.chars().count() < REPEAT_CHARS {
        Repeat::Formula
    } else if mostly(Context::Verse) {
        Repeat::Verse
    } else if mostly(Context::Quotation) {
        Repeat::Quotation
    } else {
        Repeat::Text
    }
}
