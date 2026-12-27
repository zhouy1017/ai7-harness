//! 比对前把文字折一遍，并且记住每个字原来在哪里。

use std::ops::Range;

use ai7_text::{Lexicon, TextRange, sentences};

use super::{Passage, Spot, variants::simplified};

/// 全角折半角，繁体和异体折简体，大写折小写。每个字占的长度不变，所以位置和原文一样。
pub(super) fn same_length(text: &str) -> String {
    text.chars().map(plain).collect()
}

fn plain(c: char) -> char {
    let half = match c {
        '\u{FF01}'..='\u{FF5E}' => char::from_u32(u32::from(c) - 0xFEE0).unwrap_or(c),
        _ => simplified(c),
    };
    let mut lower = half.to_lowercase();
    match (lower.next(), lower.next()) {
        (Some(one), None) if one.len_utf16() == half.len_utf16() => one,
        _ => half,
    }
}

/// 只留文字和数字。
pub(super) fn letters(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .map(plain)
        .collect()
}

pub(super) fn count(text: &str) -> usize {
    text.chars().filter(|c| c.is_alphanumeric()).count()
}

/// 一个字在原文里的哪里。
#[derive(Clone, Copy)]
struct Place {
    passage: usize,
    /// 段内位置，按 UTF-16 码元数。
    start: u32,
    end: u32,
    /// 全篇的第几句。没有字的句子不占号，所以相邻的两句号也相邻。
    sentence: usize,
    /// 全篇的第几个分句。
    clause: usize,
    /// 中间没有标点的一截，全篇的第几截。
    run: usize,
    /// 在第几层括号里。
    depth: usize,
    /// 在全篇的第几对书名号里，不在里面的是空。
    work: Option<usize>,
    /// 在全篇的第几对引号里，不在里面的是空。
    quote: Option<usize>,
}

/// 一篇文字里的字连成一串，标点、空格、零宽字符和装饰符号都不在里面。
///
/// 名称和结果词都在这一串上找：夹空格、夹零宽字符、换全半角、换繁体、中间断行，找法是同一个。
pub(super) struct Letters {
    pub(super) text: String,
    pub(super) chars: Vec<char>,
    places: Vec<Place>,
    /// 每个字在 `text` 里从哪里开始，按 UTF-16 码元数，最后多一个终点。
    units: Vec<u32>,
}

impl Letters {
    pub(super) fn new(passages: &[Passage]) -> Self {
        let mut found = Self {
            text: String::new(),
            chars: Vec::new(),
            places: Vec::new(),
            units: vec![0],
        };
        let (mut sentence, mut clause, mut run, mut pairs) = (0, 0, 0, 0);
        for (passage, one) in passages.iter().enumerate() {
            let ends: Vec<u32> = sentences(one.text).iter().map(|cut| cut.end).collect();
            let (mut at, mut number) = (0, 0);
            // 上一个字以后有没有断开过。换一段总是断开的。
            let (mut new_sentence, mut new_clause, mut new_run) = (true, true, true);
            let mut depth = 0usize;
            let (mut work, mut quote) = (None, None);
            for c in one.text.chars() {
                let start = at;
                at += c.len_utf16() as u32;
                while ends.get(number).is_some_and(|&end| end <= start) {
                    number += 1;
                    (new_sentence, new_clause) = (true, true);
                }
                if !c.is_alphanumeric() {
                    // “林晚（三十五岁，护士）”是一个分句。
                    new_clause |= CLAUSE_ENDS.contains(c) && !(depth > 0 && "，,".contains(c));
                    new_run |= CLAUSE_ENDS.contains(c) || SEPARATORS.contains(c);
                    match c {
                        '（' | '(' => depth += 1,
                        '）' | ')' => depth = depth.saturating_sub(1),
                        '《' | '“' | '「' | '『' => {
                            pairs += 1;
                            match c {
                                '《' => work = Some(pairs),
                                _ => quote = Some(pairs),
                            }
                        }
                        '》' => work = None,
                        '”' | '」' | '』' => quote = None,
                        _ => {}
                    }
                    continue;
                }
                sentence += usize::from(std::mem::take(&mut new_sentence));
                clause += usize::from(std::mem::take(&mut new_clause));
                run += usize::from(std::mem::take(&mut new_run));
                let c = plain(c);
                found.text.push(c);
                found.chars.push(c);
                found
                    .units
                    .push(found.units[found.chars.len() - 1] + c.len_utf16() as u32);
                found.places.push(Place {
                    passage,
                    start,
                    end: at,
                    sentence,
                    clause,
                    run,
                    depth,
                    work,
                    quote,
                });
            }
        }
        found
    }

    pub(super) fn len(&self) -> usize {
        self.chars.len()
    }

    pub(super) fn sentence(&self, at: usize) -> usize {
        self.places[at].sentence
    }

    pub(super) fn clause(&self, at: usize) -> usize {
        self.places[at].clause
    }

    /// 在第几层括号里：“林晚（护士）死了”里的“护士”是一层。
    pub(super) fn depth(&self, at: usize) -> usize {
        self.places[at].depth
    }

    /// 在哪一对书名号里：“小说《死于雪夜》”说的是一本书。
    pub(super) fn work(&self, at: usize) -> Option<usize> {
        self.places[at].work
    }

    /// 在哪一对引号里，这对引号从第几个字到第几个字。
    pub(super) fn quote(&self, at: usize) -> Option<Range<usize>> {
        self.places[at].quote?;
        let inside = |place: &&Place| place.quote == self.places[at].quote;
        let before = self.places[..at].iter().rev().take_while(inside).count();
        let after = self.places[at..].iter().take_while(inside).count();
        Some(at - before..at + after)
    }

    pub(super) fn same_passage(&self, one: usize, other: usize) -> bool {
        self.places[one].passage == self.places[other].passage
    }

    /// 这一处所在的分句，第几个字到第几个字。
    pub(super) fn clause_range(&self, at: usize) -> Range<usize> {
        let same = |place: &Place| place.clause < self.places[at].clause;
        let start = self.places.partition_point(same);
        let end = self
            .places
            .partition_point(|place| place.clause <= self.places[at].clause);
        start..end
    }

    /// 第几句到第几句，从第几个字到第几个字。
    pub(super) fn sentences(&self, from: usize, to: usize) -> Range<usize> {
        let start = self.places.partition_point(|place| place.sentence < from);
        start..self.places.partition_point(|place| place.sentence <= to)
    }

    /// 两个字之间有没有标点隔开。
    pub(super) fn parted(&self, before: usize, after: usize) -> bool {
        self.places[before].run != self.places[after].run
    }

    /// `words` 里的词出现的全部地方，中间隔着标点的不算。外文词落在更长的词里面也不算。
    pub(super) fn find(&self, words: &Lexicon) -> Vec<Range<usize>> {
        let mut hits = self.find_across(words);
        hits.retain(|hit| !self.parted(hit.start, hit.end - 1) && self.whole_word(hit));
        hits
    }

    /// 同上，中间隔着标点也算。书名里本来就可能有标点。
    pub(super) fn find_across(&self, words: &Lexicon) -> Vec<Range<usize>> {
        words
            .names(&self.text)
            .into_iter()
            .map(|hit| self.index(hit.start)..self.index(hit.end))
            .collect()
    }

    fn index(&self, unit: u32) -> usize {
        self.units.partition_point(|&start| start < unit)
    }

    fn whole_word(&self, hit: &Range<usize>) -> bool {
        let joined = |before: usize| {
            self.chars[before].is_ascii_alphanumeric()
                && self
                    .chars
                    .get(before + 1)
                    .is_some_and(char::is_ascii_alphanumeric)
                && self.places[before].passage == self.places[before + 1].passage
                && self.places[before].end == self.places[before + 1].start
        };
        !hit.start.checked_sub(1).is_some_and(joined) && !joined(hit.end - 1)
    }

    /// 按词切开，给出每个字所在的词。词不跨分句。
    pub(super) fn words(&self, lexicon: &Lexicon) -> Vec<Range<usize>> {
        let mut found = Vec::with_capacity(self.len());
        while found.len() < self.len() {
            let clause = self.clause_range(found.len());
            let text: String = self.chars[clause.clone()].iter().collect();
            let mut at = clause.start;
            for word in lexicon.words(&text) {
                let size = word.slice(&text).unwrap_or_default().chars().count();
                found.extend(std::iter::repeat_n(at..at + size, size));
                at += size;
            }
        }
        found
    }

    pub(super) fn slice(&self, range: Range<usize>) -> String {
        self.chars[range].iter().collect()
    }

    /// 这几个字在原文里的位置和原话。跨段的一段一条。
    pub(super) fn spots(&self, passages: &[Passage], range: Range<usize>) -> Vec<Spot> {
        self.places[range]
            .chunk_by(|a, b| a.passage == b.passage)
            .map(|same| {
                let passage = same[0].passage;
                let range = TextRange::new(same[0].start, same[same.len() - 1].end);
                Spot::new(passages, passage, range)
            })
            .collect()
    }

    /// 前面、后面紧挨着的字或标点，空白和装饰符号不算。
    pub(super) fn around(
        &self,
        passages: &[Passage],
        range: &Range<usize>,
    ) -> (Option<char>, Option<char>) {
        let (first, last) = (self.places[range.start], self.places[range.end - 1]);
        let slice = |passage: usize, from: u32, to: u32| {
            let text = passages[passage].text;
            TextRange::new(from, to).slice(text).unwrap_or_default()
        };
        let before = slice(first.passage, 0, first.start);
        let whole = ai7_text::utf16_len(passages[last.passage].text);
        let after = slice(last.passage, last.end, whole);
        let seen =
            |c: &char| c.is_alphanumeric() || CLAUSE_ENDS.contains(*c) || SEPARATORS.contains(*c);
        (before.chars().rev().find(seen), after.chars().find(seen))
    }
}

/// 分句到这里为止。
const CLAUSE_ENDS: &str = "，。；：！？…—,;:!?";
/// 不断开分句，但是名称和词不会跨过它们。别的符号（间隔号、星号、连字符、表情）只当没有。
const SEPARATORS: &str = "、“”‘’「」『』〝〞（）《》〈〉【】〔〕［］｛｝()[]{}<>\"'＂＇，；：！？";
