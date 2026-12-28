//! 逐段查。全是按存下来的东西现算的，停下再接着做结果一样。

use std::collections::{BTreeMap, BTreeSet};

use super::{Doubt, Job, Kept, names::occurs, numbers, tuning::*};

fn chars(text: &str) -> usize {
    text.chars().count()
}

/// 汉字和中文标点。
fn chinese(one: char) -> bool {
    matches!(one, '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{3ffff}')
}

fn breaks_foreign(one: char) -> bool {
    chinese(one) || matches!(one, '\u{3000}'..='\u{303f}' | '\u{ff00}'..='\u{ffef}')
}

fn untranslated(source: &str, translation: &str) -> bool {
    let words = |text: &str| text.split_whitespace().count();
    let letters = |text: &str| text.chars().filter(|one| one.is_alphabetic()).count();
    if chars(source) <= BIBLIOGRAPHY_CHARS && BIBLIOGRAPHY.iter().any(|mark| source.contains(mark))
    {
        return false;
    }
    if translation.trim() == source.trim() && words(source) >= 2 {
        return true;
    }
    let none = !translation.chars().any(chinese);
    (none && letters(source) >= UNTRANSLATED_LETTERS)
        || translation
            .split(breaks_foreign)
            .any(|run| chars(run.trim()) >= FOREIGN_RUN_CHARS && letters(run) * 2 > chars(run))
}

/// 长度比（译文字数除以原文字数）的中位数，只算够长的段。
fn median(job: &Job, kept: &Kept) -> Option<f64> {
    let mut ratios: Vec<f64> = job
        .pieces
        .iter()
        .filter_map(|piece| {
            let tried = kept.get(&piece.label)?;
            let text = tried.text.as_ref().filter(|_| !tried.misaligned)?;
            let source = chars(&piece.text);
            (source >= RATIO_FROM_CHARS).then(|| chars(text) as f64 / source as f64)
        })
        .collect();
    ratios.sort_by(f64::total_cmp);
    let half = ratios.len() / 2;
    match ratios.len() {
        0 => None,
        count if count % 2 == 1 => Some(ratios[half]),
        _ => Some((ratios[half - 1] + ratios[half]) / 2.0),
    }
}

/// 每个发过的段有什么疑问，没有疑问的给空表。没发过的不在里面。
pub(super) fn doubts<'a>(job: &'a Job, kept: &Kept) -> BTreeMap<&'a str, Vec<Doubt>> {
    let median = median(job, kept);
    // 同一句译文出自几种原文。
    let mut said: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for piece in &job.pieces {
        if let Some(text) = kept.get(&piece.label).and_then(|one| one.text.as_deref()) {
            said.entry(text).or_default().insert(piece.text.trim());
        }
    }
    job.pieces
        .iter()
        .filter_map(|piece| {
            let tried = kept.get(&piece.label)?;
            let mut found = BTreeSet::new();
            match tried.text.as_deref() {
                None => {
                    found.insert(Doubt::Missing);
                }
                Some(text) => {
                    if tried.misaligned {
                        found.insert(Doubt::Missing);
                    }
                    let source = chars(&piece.text);
                    if let Some(median) = median.filter(|_| source >= RATIO_FROM_CHARS) {
                        let percent = chars(text) as f64 / source as f64 / median * 100.0;
                        if percent < RATIO_LOW_PERCENT as f64 {
                            found.insert(Doubt::Missing);
                        } else if percent > RATIO_HIGH_PERCENT as f64 {
                            found.insert(Doubt::TooLong);
                        }
                    }
                    if !numbers::all_kept(&piece.text, text) {
                        found.insert(Doubt::Number);
                    }
                    if untranslated(&piece.text, text) {
                        found.insert(Doubt::Untranslated);
                    }
                    if chars(text) >= REPEAT_CHARS && said[text].len() > 1 {
                        found.insert(Doubt::Repeated);
                    }
                    if job.names.iter().any(|name| {
                        occurs(&piece.text, &name.source) && !text.contains(&name.target)
                    }) {
                        found.insert(Doubt::Name);
                    }
                }
            }
            Some((piece.label.as_str(), found.into_iter().collect()))
        })
        .collect()
}
