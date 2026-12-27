//! 规则管不管得到一处，和几处都要用的位置换算。

use std::{collections::BTreeSet, ops::Range};

use ai7_protocol::position::Position;
use ai7_text::{Lexicon, utf16_len};

use crate::{
    Condition, Kind, Rule,
    context::{Context, Form, Paragraph, Spans},
};

/// 一段，记着每个字节位置对应第几个 UTF-16 码元。
pub(crate) struct Text<'a> {
    paragraph: &'a Paragraph,
    units: Vec<u32>,
}

impl<'a> Text<'a> {
    pub fn new(paragraph: &'a Paragraph) -> Self {
        let mut units = vec![0; paragraph.text.len() + 1];
        let mut at = 0;
        for (byte, one) in paragraph.text.char_indices() {
            units[byte] = at;
            at += one.len_utf16() as u32;
        }
        units[paragraph.text.len()] = at;
        debug_assert_eq!(at as usize, utf16_len(&paragraph.text) as usize);
        Self { paragraph, units }
    }

    /// `range` 按字节，两头都在字的边界上。
    pub fn position(&self, range: Range<usize>) -> Position {
        Position {
            paragraph: self.paragraph.id,
            start: self.units[range.start],
            end: self.units[range.end],
        }
    }
}

/// 一段里每个词的两头。
pub(crate) struct Edges(BTreeSet<u32>);

impl Edges {
    pub fn new(lexicon: &Lexicon, text: &str) -> Self {
        let words = lexicon.words(text);
        let edges = words.iter().flat_map(|word| [word.start, word.end]);
        Self(edges.collect())
    }

    /// 两头都在词的边界上。
    pub fn hold(&self, at: &Position) -> bool {
        self.0.contains(&at.start) && self.0.contains(&at.end)
    }

    /// 跨在两个词上，只是几个字碰巧连在一起：“两手机械地”里的“手机”。“手机短信”是一个词，不算。
    pub fn cross(&self, at: &Position) -> bool {
        !self.hold(at) && self.0.range(at.start + 1..at.end).next().is_some()
    }
}

/// 一条字面规则要找的写法：保留用法和推荐写法本身，和不用的写法。
pub(crate) fn writings(rule: &Rule) -> impl Iterator<Item = &str> {
    let avoid = rule
        .avoid
        .iter()
        .filter(|_| rule.kind != Kind::Keep)
        .map(String::as_str);
    std::iter::once(rule.text.as_str())
        .chain(avoid)
        .filter(|one| !one.is_empty())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Scope {
    Everywhere,
    Dialogue,
    Quotation,
    Verse,
    Narration,
    Note,
    Heading,
    /// 写的话程序认不出来。
    Unknown,
}

impl Scope {
    pub fn read(words: &str) -> Self {
        match words.trim().trim_end_matches(['里', '中']) {
            "全书" | "全文" | "" => Self::Everywhere,
            "对话" | "对白" | "人物对话" => Self::Dialogue,
            "引文" | "引语" | "引用" => Self::Quotation,
            "诗词" | "诗歌" => Self::Verse,
            "叙述" | "叙述部分" => Self::Narration,
            "注释" | "脚注" => Self::Note,
            "标题" => Self::Heading,
            _ => Self::Unknown,
        }
    }
}

/// 这条规则管不管得到这一段里这个字节位置。认不出的范围算管得到。
pub(crate) fn reaches(
    rule: &Rule,
    paragraph: &Paragraph,
    spans: &Spans,
    present: &[Condition],
    byte: usize,
) -> bool {
    if rule.applies_when.is_some_and(|one| !present.contains(&one)) {
        return false;
    }
    match rule.scope.as_deref().map(Scope::read) {
        None | Some(Scope::Everywhere | Scope::Unknown) => true,
        Some(Scope::Dialogue) => spans.at(byte) == Context::Dialogue,
        Some(Scope::Quotation) => spans.at(byte) == Context::Quotation,
        Some(Scope::Verse) => spans.at(byte) == Context::Verse,
        Some(Scope::Narration) => {
            spans.at(byte) == Context::Narration && paragraph.form != Form::Heading
        }
        Some(Scope::Note) => paragraph.form == Form::Note,
        Some(Scope::Heading) => paragraph.form == Form::Heading,
    }
}

/// 这一段里出现了哪几种情况。
pub(crate) fn conditions(paragraph: &Paragraph, spans: &Spans) -> Vec<Condition> {
    let text = paragraph.text.as_str();
    let numerals: Vec<char> = text.chars().collect();
    let number = numerals
        .iter()
        .any(|one| one.is_ascii_digit() || ('０'..='９').contains(one))
        || numerals.windows(2).any(|two| {
            "零〇一二三四五六七八九十百千万亿两".contains(two[0])
                && "零〇二三四五六七八九十百千万亿年月日岁个只本元里斤次天".contains(two[1])
        });
    let found = [
        (Condition::HasDialogue, spans.has(Context::Dialogue)),
        (Condition::HasNumber, number),
        (Condition::HasQuotation, spans.has(Context::Quotation)),
        (
            Condition::HasForeign,
            text.chars().any(|one| {
                one.is_alphabetic() && (one.is_ascii() || matches!(one, 'ぁ'..='ヿ' | 'Ａ'..='ｚ'))
            }),
        ),
        (Condition::HasVerse, spans.has(Context::Verse)),
        (
            Condition::HasNote,
            paragraph.form == Form::Note || text.contains('〔') || text.contains("［注"),
        ),
    ];
    found
        .into_iter()
        .filter_map(|(condition, there)| there.then_some(condition))
        .collect()
}
