//! 译名：找出要请模型拟的，查译文有没有照表。

use std::collections::{BTreeMap, BTreeSet};

use super::{
    Name,
    check::{chinese, kana},
    tuning::NAME_TIMES,
};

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

// 只取成对书名号里的文字。书名内部的大写词不再重复计数。
fn phrases(mut text: &str) -> Vec<String> {
    let mut found = Vec::new();
    while let Some(at) = text.find(['『', '《']) {
        let close = if text[at..].starts_with('『') {
            '』'
        } else {
            '》'
        };
        let Some((title, rest)) = text[at + close.len_utf8()..].split_once(close) else {
            break;
        };
        found.extend(capitals(&text[..at]));
        if !title.trim().is_empty() {
            found.push(title.trim().to_owned());
        }
        text = rest;
    }
    found.extend(capitals(text));
    found
}

fn capitals(text: &str) -> Vec<String> {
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

/// 靠空格分词的文字（拉丁、西里尔一类）里的字母数字。汉字、假名、谚文不是。
fn spaced(one: char) -> bool {
    let hangul =
        matches!(one, '\u{1100}'..='\u{11ff}' | '\u{3130}'..='\u{318f}' | '\u{ac00}'..='\u{d7af}');
    one.is_alphanumeric() && !hangul && !chinese(one) && !kana(one) && one != 'ー' && one != '々'
}

/// 一个名称在原文里出现了没有。西文名称前后贴着西文字母数字的不算（“Ann”不是“Annex”）；
/// 日文、韩文里助词紧贴着人名，名称是这类文字的直接找。
pub(super) fn occurs(text: &str, name: &str) -> bool {
    let glued =
        |own: Option<char>, next: Option<char>| own.is_some_and(spaced) && next.is_some_and(spaced);
    !name.is_empty()
        && text.match_indices(name).any(|(at, hit)| {
            !glued(name.chars().next(), text[..at].chars().next_back())
                && !glued(
                    name.chars().next_back(),
                    text[at + hit.len()..].chars().next(),
                )
        })
}
