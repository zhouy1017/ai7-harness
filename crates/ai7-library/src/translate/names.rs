//! 译名：找出要请模型拟的，查译文有没有照表。

use std::collections::{BTreeMap, BTreeSet};

use super::{Name, tuning::NAME_TIMES};

/// 句首常见、单独不成名称的词。
const STOPWORDS: [&str; 34] = [
    "A", "An", "The", "This", "That", "These", "Those", "It", "Its", "He", "She", "They", "We",
    "You", "I", "In", "On", "At", "As", "By", "For", "From", "But", "And", "Or", "If", "When",
    "While", "After", "Before", "However", "Then", "There", "Here",
];
/// 可以夹在两个大写词中间的小词。
const LINKS: [&str; 5] = ["of", "de", "van", "von", "du"];

/// 出现两次以上的大写词组、书名、机构名，本书和书系已有的不再列。按第一次出现的先后。
pub fn name_candidates(paragraphs: &[&str], known: &[Name]) -> Vec<String> {
    let mut times: BTreeMap<String, usize> = BTreeMap::new();
    let mut order = Vec::new();
    for text in paragraphs {
        for one in phrases(text) {
            let count = times.entry(one.clone()).or_default();
            if *count == 0 {
                order.push(one);
            }
            *count += 1;
        }
    }
    let known: BTreeSet<&str> = known.iter().map(|one| one.source.as_str()).collect();
    order
        .into_iter()
        .filter(|one| times[one] >= NAME_TIMES && !known.contains(one.as_str()))
        .collect()
}

fn phrases(text: &str) -> Vec<String> {
    fn close(words: &mut Vec<&str>, found: &mut Vec<String>) {
        while words
            .last()
            .is_some_and(|one| LINKS.contains(one) || *one == "the")
        {
            words.pop();
        }
        let skip = words
            .iter()
            .take_while(|one| STOPWORDS.contains(one))
            .count();
        let name = words[skip..].join(" ");
        if name.chars().count() > 1 {
            found.push(name);
        }
        words.clear();
    }
    let mut found = Vec::new();
    let mut words: Vec<&str> = Vec::new();
    for token in text.split_whitespace() {
        let word = token.trim_matches(|one: char| !one.is_alphanumeric());
        let word = word
            .strip_suffix("'s")
            .or_else(|| word.strip_suffix("’s"))
            .unwrap_or(word);
        let capital = word.chars().next().is_some_and(char::is_uppercase);
        let link = !words.is_empty()
            && (LINKS.contains(&word)
                || (word == "the" && words.last().is_some_and(|one| *one == "of")));
        // 词前面有标点（引号、括号）的另起一个。
        if !token.starts_with(word) {
            close(&mut words, &mut found);
        }
        if capital || link {
            words.push(word);
        } else {
            close(&mut words, &mut found);
        }
        // 词后面有标点的到此为止。
        if !token.ends_with(word) {
            close(&mut words, &mut found);
        }
    }
    close(&mut words, &mut found);
    found
}

/// 一个名称在原文里出现了没有。前后贴着字母数字的不算。
pub(super) fn occurs(text: &str, name: &str) -> bool {
    let edge = |one: Option<char>| !one.is_some_and(char::is_alphanumeric);
    !name.is_empty()
        && text.match_indices(name).any(|(at, hit)| {
            edge(text[..at].chars().next_back()) && edge(text[at + hit.len()..].chars().next())
        })
}
