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
    run: usize,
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
        let (mut sentence, mut run) = (0, 0);
        for (passage, one) in passages.iter().enumerate() {
            let ends: Vec<u32> = sentences(one.text).iter().map(|cut| cut.end).collect();
            let (mut at, mut number) = (0, 0);
            // 上一个字以后有没有断开过。换一段总是断开的。
            let (mut new_sentence, mut new_run) = (true, true);
            for c in one.text.chars() {
                let start = at;
                at += c.len_utf16() as u32;
                while ends.get(number).is_some_and(|&end| end <= start) {
                    number += 1;
                    new_sentence = true;
                }
                if !c.is_alphanumeric() {
                    new_run |= CLAUSE_ENDS.contains(c) || SEPARATORS.contains(c);
                    continue;
                }
                sentence += usize::from(std::mem::take(&mut new_sentence));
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
                    run,
                });
            }
        }
        found
    }

    pub(super) fn sentence(&self, at: usize) -> usize {
        self.places[at].sentence
    }

    /// `words` 里的词出现的全部地方，中间隔着标点的不算。外文词落在更长的词里面也不算。
    pub(super) fn find(&self, words: &Lexicon) -> Vec<Range<usize>> {
        let mut hits = self.find_across(words);
        hits.retain(|hit| {
            self.places[hit.start].run == self.places[hit.end - 1].run
                && self.sentence(hit.start) == self.sentence(hit.end - 1)
                && self.whole_word(hit)
        });
        // 名字套名字（林晚秋、林晚）和结果词相叠（死了、死）只取最长的一个。
        hits.sort_by_key(|hit| (hit.start, std::cmp::Reverse(hit.end)));
        let mut end = 0;
        hits.retain(|hit| {
            if hit.start < end {
                return false;
            }
            end = hit.end;
            true
        });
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

    /// 单字称呼或单字结果词是否独立成词，按现有分词结果判断。
    pub(super) fn single_words(&self, lexicon: &Lexicon) -> Vec<bool> {
        let mut single = vec![false; self.chars.len()];
        for word in lexicon.words(&self.text) {
            let start = self.index(word.start);
            if self.index(word.end) == start + 1 {
                single[start] = true;
            }
        }
        single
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
