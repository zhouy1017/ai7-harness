//! 逐字相同的长段：成稿和对内的材料、和范例。
//!
//! 每一份材料先记下它的每一小段（12 个字、20 个字）在哪里，再顺着成稿走一遍，所以用时随长度线性增长。

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

use super::{
    fold::{count, letters},
    limits::MANUSCRIPT_RUN,
};

/// 只留字，汉字数字和阿拉伯数字也算一样：“第三章”和“第3章”。
pub(super) fn folded(text: &str) -> Vec<char> {
    letters(text).chars().map(digit).collect()
}

pub(super) fn digit(c: char) -> char {
    match "〇一二三四五六七八九".chars().position(|one| one == c) {
        Some(value) => char::from(b'0' + value as u8),
        None if c == '零' => '0',
        None => c,
    }
}

/// 成稿的 `at..at + len` 和材料的 `there..there + len` 相同。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Same {
    at: usize,
    there: usize,
    len: usize,
}

fn same(ours: &[char], theirs: &[char], run: usize) -> Vec<Same> {
    let mut first: HashMap<&[char], usize> = HashMap::new();
    for (at, words) in theirs.windows(run).enumerate() {
        first.entry(words).or_insert(at);
    }
    let mut found = Vec::new();
    let mut at = 0;
    while at + run <= ours.len() {
        let Some(&there) = first.get(&ours[at..at + run]) else {
            at += 1;
            continue;
        };
        let more = ours[at + run..].iter().zip(&theirs[there + run..]);
        let len = run + more.take_while(|(a, b)| a == b).count();
        found.push(Same { at, there, len });
        // 下一处可能和这一处搭着，从还没有看过的那一小段接着找。
        at += len - run + 1;
    }
    found
}

/// 搭着的几处并成一处，`counts` 说一个字算不算数；算数的不到 `run` 个的不要。
fn long_enough(
    found: &[Same],
    run: usize,
    counts: impl Fn(&Same, usize) -> bool,
) -> Vec<Range<usize>> {
    found
        .chunk_by(|a, b| b.at < a.at + a.len)
        .filter_map(|joined| {
            let start = joined[0].at;
            let end = joined.iter().map(|one| one.at + one.len).max()?;
            let counted = (start..end).filter(|&at| {
                let mut holding = joined
                    .iter()
                    .filter(|one| one.at <= at && at < one.at + one.len);
                holding.any(|one| counts(one, at))
            });
            (counted.count() >= run).then_some(start..end)
        })
        .collect()
}

/// 和范例相同的长段。`exempt` 里的说法（书名、机构名、套话）不算字数。
pub(super) fn with_example(
    ours: &[char],
    example: &str,
    exempt: &[Range<usize>],
    run: usize,
) -> Vec<Range<usize>> {
    let found = same(ours, &folded(example), run);
    long_enough(&found, run, |_, at| {
        !exempt.iter().any(|one| one.contains(&at))
    })
}

/// 和一条对内的意见相同的长段。意见里引的稿件原文不算字数。
pub(super) fn with_opinion(
    ours: &[char],
    opinion: &str,
    manuscript: &Manuscript,
    run: usize,
) -> Vec<Range<usize>> {
    let theirs = folded(opinion);
    let found = same(ours, &theirs, run);
    if found.is_empty() {
        return Vec::new();
    }
    let mut original = manuscript.quoted(opinion, theirs.len());
    // 没有加引号的，连着几个字和稿件一样才算原文。
    let pieces: HashSet<&[char]> = theirs.windows(MANUSCRIPT_RUN).collect();
    let copied: HashSet<&[char]> = manuscript
        .chars
        .windows(MANUSCRIPT_RUN)
        .filter(|piece| pieces.contains(piece))
        .collect();
    for (at, piece) in theirs.windows(MANUSCRIPT_RUN).enumerate() {
        if copied.contains(piece) {
            original[at..at + MANUSCRIPT_RUN].fill(true);
        }
    }
    long_enough(&found, run, |one, at| !original[one.there + at - one.at])
}

/// 稿件的字，段落接着排。
pub(super) struct Manuscript {
    chars: Vec<char>,
    text: String,
}

impl Manuscript {
    pub(super) fn new(paragraphs: &[&str]) -> Self {
        let chars: Vec<char> = paragraphs.iter().flat_map(|one| folded(one)).collect();
        let text = chars.iter().collect();
        Self { chars, text }
    }

    /// 意见里加了引号、稿件里又找得到的话，哪几个字是。短的也算。
    fn quoted(&self, opinion: &str, size: usize) -> Vec<bool> {
        let mut found = vec![false; size];
        let mut at = 0;
        let mut inside = false;
        for part in opinion.split_inclusive(['“', '”', '「', '」', '『', '』', '"']) {
            let next = at + count(part);
            let words: String = folded(part).iter().collect();
            if inside && next > at + 1 && self.text.contains(&words) {
                found[at..next].fill(true);
            }
            inside = part.ends_with(['“', '「', '『']) || part.ends_with('"') && !inside;
            at = next;
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runs(ours: &str, theirs: &str, run: usize) -> Vec<(usize, usize)> {
        let found = long_enough(&same(&folded(ours), &folded(theirs), run), run, |_, _| true);
        found.iter().map(|one| (one.start, one.end)).collect()
    }

    #[test]
    fn the_longest_run_is_found_whichever_place_comes_first() {
        // 前面那一处只相同四个字，后面那一处长得多。
        assert_eq!(
            runs("甲乙丙丁戊己庚辛", "甲乙丙丁子丑，甲乙丙丁戊己庚辛", 4),
            [(0, 8)]
        );
        assert_eq!(runs("子甲乙丙丁丑", "甲乙丙丁", 4), [(1, 5)]);
        assert!(runs("甲乙丙", "甲乙丙", 4).is_empty());
        assert_eq!(runs("第三章 写得，太满", "第3章写得太满", 7), [(0, 7)]);
    }

    /// 每一步至少前进一个字，延伸过的不再从头比，所以叠字也不会变慢。
    #[test]
    fn repeats_do_not_make_it_slow() {
        let long: Vec<char> = "哈".repeat(37 * 5_000).chars().collect();
        assert_eq!(same(&long, &long, 20).len(), 1);
        let mut broken = long.clone();
        for at in (0..broken.len()).step_by(37) {
            broken[at] = '呵';
        }
        let found = same(&broken, &long, 20);
        assert_eq!(found.len(), 5_000);
        assert!(found.iter().all(|one| one.len == 36));
    }
}
