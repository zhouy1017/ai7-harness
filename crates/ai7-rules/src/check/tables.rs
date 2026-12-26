//! 按字表查：表外字、不推荐的字形和词形、盯住的词。

use std::collections::{HashSet, hash_map::HashMap};

use aho_corasick::AhoCorasick;
use serde_json::Value;

use super::{Basis, Check, Raw, Strength, View, punctuation::is_han, rules::within_recommended};
use crate::{
    tables::{
        CHARACTER_FORMS, HOUSE_WORDS, STANDARD_CHARACTERS, Table, WORD_FORMS, builtin_characters,
        usable,
    },
    tuning::{DOMINANT_PERCENT, DOMINANT_TIMES},
    word_lists::Entry,
};

/// 一条要找的写法来自哪里。
struct Sought<'a> {
    table: &'a Table,
    place: u32,
    entry: &'a Entry,
    writing: &'a str,
    check: Check,
}

pub(super) fn scan(
    views: &[View<'_>],
    tables: &[Table],
    cancelled: &dyn Fn() -> bool,
) -> Option<Vec<Raw>> {
    let characters = |table: &Table| -> HashSet<char> {
        table
            .entries
            .iter()
            .filter(|one| usable(one))
            .filter_map(|one| one.preferred.chars().next())
            .collect()
    };
    let standard: Vec<&Table> = tables
        .iter()
        .filter(|one| one.kind == STANDARD_CHARACTERS)
        .collect();
    let listed: HashSet<char> = standard.iter().flat_map(|one| characters(one)).collect();
    // 规范字表停用了，它收的字也照样不因为是别处的不推荐写法而被标。
    let mut known = characters(&builtin_characters());
    known.extend(&listed);

    let mut sought = Vec::new();
    for table in tables {
        let check = match table.kind.as_str() {
            CHARACTER_FORMS => Check::CharacterForm,
            WORD_FORMS => Check::WordForm,
            HOUSE_WORDS => Check::WatchedWord,
            _ => continue,
        };
        for (at, entry) in table.entries.iter().enumerate() {
            if !usable(entry) {
                continue;
            }
            let writings: Vec<&str> = if check == Check::WatchedWord {
                vec![&entry.preferred]
            } else {
                entry.variants.iter().map(String::as_str).collect()
            };
            for writing in writings {
                let mut chars = writing.chars();
                let Some(first) = chars.next() else { continue };
                let single = chars.next().is_none();
                let skipped = match check {
                    Check::CharacterForm => single && known.contains(&first),
                    // 单字的错词条目不收。
                    Check::WordForm => single,
                    _ => false,
                };
                if !skipped {
                    sought.push(Sought {
                        table,
                        place: at as u32 + 1,
                        entry,
                        writing,
                        check,
                    });
                }
            }
        }
    }

    let finder =
        AhoCorasick::new(sought.iter().map(|one| one.writing)).expect("一套字表总能建成查找表");
    let mut hits = Vec::new();
    // 每个写法和它的推荐写法在全书各出现几次。
    let mut counts: HashMap<&str, usize> = HashMap::new();
    let recommended: Vec<&str> = {
        let mut all: Vec<&str> = sought
            .iter()
            .filter(|one| one.check != Check::WatchedWord)
            .map(|one| one.entry.preferred.as_str())
            .filter(|one| !one.is_empty())
            .collect();
        all.sort_unstable();
        all.dedup();
        all
    };
    let preferred_finder = AhoCorasick::new(&recommended).expect("一套字表总能建成查找表");
    let mut preferred_counts = vec![0usize; recommended.len()];
    let mut found = Vec::new();
    for (nth, view) in views.iter().enumerate() {
        if cancelled() {
            return None;
        }
        let text = view.paragraph.text.as_str();
        for one in preferred_finder.find_overlapping_iter(text) {
            preferred_counts[one.pattern().as_usize()] += 1;
        }
        for one in finder.find_overlapping_iter(text) {
            let item = &sought[one.pattern().as_usize()];
            let bytes = one.range();
            if item.check != Check::WatchedWord
                && within_recommended(text, &bytes, item.writing, &item.entry.preferred)
            {
                continue;
            }
            *counts.entry(item.writing).or_default() += 1;
            hits.push((nth, bytes, one.pattern().as_usize()));
        }
        if !standard.is_empty() {
            for (byte, one) in text.char_indices() {
                if is_han(one) && !listed.contains(&one) {
                    let mut raw = Raw::new(nth, byte..byte + one.len_utf8(), Check::OffTable);
                    raw.basis = Basis::Table {
                        table: standard[0].id.clone(),
                        version: standard[0].version.clone(),
                        entry: None,
                    };
                    raw.strength = Some(Strength::National);
                    found.push(raw);
                }
            }
        }
    }

    for (nth, bytes, pattern) in hits {
        let item = &sought[pattern];
        let mut raw = Raw::new(nth, bytes, item.check);
        raw.basis = Basis::Table {
            table: item.table.id.clone(),
            version: item.table.version.clone(),
            entry: Some(item.place),
        };
        raw.strength = Some(strength(item.table, item.entry));
        raw.note = ["condition_note", "note"]
            .iter()
            .find_map(|key| item.entry.detail.get(*key).and_then(Value::as_str))
            .map(str::to_owned);
        if item.check != Check::WatchedWord {
            raw.suggestion = Some(item.entry.preferred.clone());
            let main = recommended
                .binary_search(&item.entry.preferred.as_str())
                .map_or(0, |at| preferred_counts[at]);
            let other = counts[item.writing];
            raw.dominant =
                main >= DOMINANT_TIMES && main * 100 >= (main + other) * DOMINANT_PERCENT;
        }
        found.push(raw);
    }
    Some(found)
}

fn strength(table: &Table, entry: &Entry) -> Strength {
    // 第一批异形词整理表是试行的推荐性规范，条目里记的是“国家规范”。
    if table.builtin.as_deref() == Some("gf-1001-2001") {
        return Strength::Recommended;
    }
    match entry.detail.get("strength").and_then(Value::as_str) {
        Some("national") => Strength::National,
        Some("dictionary") => Strength::Dictionary,
        _ => Strength::House,
    }
}
