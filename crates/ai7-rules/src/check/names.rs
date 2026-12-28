//! 专名疑似写错：和主名单里的名称只差一个字、又很少出现的写法。
//!
//! 两个字的名称，和长一些的名称在头尾差的字，要同音或形近才算：随便差一个字的多半是挨着的别的词。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai7_text::Lexicon;
use pinyin::ToPinyin;

use super::{Basis, Check, Raw, View, punctuation::is_han};
use crate::tuning::rare_limit;

/// 容易认错的字，两两一组。自己列的，从小处起。
const LOOK_ALIKE: &str = "己已 已巳 己巳 戊戌 戌戍 戊戍 未末 土士 日曰 端瑞 冶治 拔拨 免兔 侯候 洛络 \
    杨扬 菅管 汨汩 祟崇 赢嬴 茶荼 壁璧 拆折 博搏 王玉 壬王 大太 天夫 干千 刀刁 戎戒 肓盲 晴睛 \
    辨辩 辩辫 竞竟 密蜜 练炼 粱梁 栗粟 崔催 睢雎 沓杳 杲果 昴昂 郄郤";

fn sound(one: char) -> Option<String> {
    let mut sound = one
        .to_pinyin()?
        .with_tone_num_end()
        .trim_end_matches(|one: char| one.is_ascii_digit())
        .to_owned();
    // 平翘舌、前后鼻音算近音。
    for (from, to) in [("zh", "z"), ("ch", "c"), ("sh", "s")] {
        if let Some(rest) = sound.strip_prefix(from) {
            sound = format!("{to}{rest}");
        }
    }
    if let Some(rest) = sound.strip_suffix("ng")
        && rest.ends_with(['a', 'e', 'i'])
    {
        sound = format!("{rest}n");
    }
    Some(sound)
}

fn alike(one: char, other: char) -> bool {
    sound(one).is_some_and(|heard| sound(other) == Some(heard))
        || LOOK_ALIKE.split_whitespace().any(|pair| {
            let mut pair = pair.chars();
            let (first, second) = (pair.next(), pair.next());
            (first, second) == (Some(one), Some(other))
                || (first, second) == (Some(other), Some(one))
        })
}

pub(super) fn scan(
    views: &[View<'_>],
    names: &[String],
    lexicon: &Lexicon,
    cancelled: &dyn Fn() -> bool,
) -> Option<Vec<Raw>> {
    let known: BTreeSet<&str> = names.iter().map(String::as_str).collect();
    // （长度，第几个字不管）→ 其余的字 → 名称。
    let mut index: BTreeMap<(usize, usize), HashMap<String, Vec<&str>>> = BTreeMap::new();
    for name in &known {
        let chars: Vec<char> = name.chars().collect();
        if chars.len() < 2 || !chars.iter().all(|one| is_han(*one)) {
            continue;
        }
        for skip in 0..chars.len() {
            index
                .entry((chars.len(), skip))
                .or_default()
                .entry(without(&chars, skip))
                .or_default()
                .push(name);
        }
    }
    let plain = Lexicon::new(Vec::<&str>::new());
    let mut times: HashMap<&str, usize> = HashMap::new();
    // 写法 → 像哪个名称、在哪几处。
    type Places<'a> = BTreeMap<String, (&'a str, Vec<(usize, usize)>)>;
    let mut variants: Places<'_> = BTreeMap::new();
    for (nth, view) in views.iter().enumerate() {
        if cancelled() {
            return None;
        }
        let text = view.paragraph.text.as_str();
        for name in &known {
            *times.entry(name).or_default() += text.matches(name).count();
        }
        if index.is_empty() {
            continue;
        }
        let chars: Vec<(usize, char)> = text.char_indices().collect();
        let mut words: Option<Vec<(usize, usize)>> = None;
        for (&(length, skip), held) in &index {
            for start in 0..(chars.len() + 1).saturating_sub(length) {
                let window: Vec<char> = chars[start..start + length]
                    .iter()
                    .map(|(_, one)| *one)
                    .collect();
                if !window.iter().all(|one| is_han(*one)) {
                    continue;
                }
                let Some(likely) = held.get(&without(&window, skip)) else {
                    continue;
                };
                let edge = length == 2 || skip == 0 || skip == length - 1;
                let Some(name) = likely.iter().find(|name| {
                    let meant = name.chars().nth(skip).expect("名称和窗口一样长");
                    meant != window[skip] && (!edge || alike(meant, window[skip]))
                }) else {
                    continue;
                };
                let byte = chars[start].0;
                let end = chars.get(start + length).map_or(text.len(), |one| one.0);
                // 压着一个写对了的名称的，不算。
                if view
                    .names
                    .iter()
                    .any(|one| one.start < end && byte < one.end)
                {
                    continue;
                }
                // 长名称在头尾差的那个字是旁边一个词的一部分时，不算。
                if edge && length > 2 {
                    let words = words.get_or_insert_with(|| {
                        lexicon
                            .words(text)
                            .iter()
                            .map(|word| (word.start as usize, word.end as usize))
                            .collect()
                    });
                    let units = view.text.position(byte..end);
                    let (from, to) = (units.start as usize, units.end as usize);
                    let cut = words.iter().any(|&(first, last)| {
                        (skip == 0 && first < from && from < last)
                            || (skip == length - 1 && first < to && to < last)
                    });
                    if cut {
                        continue;
                    }
                }
                variants
                    .entry(text[byte..end].to_owned())
                    .or_insert_with(|| (name, Vec::new()))
                    .1
                    .push((nth, byte));
            }
        }
    }
    let mut found = Vec::new();
    for (variant, (name, mut places)) in variants {
        places.sort_unstable();
        places.dedup();
        // 本身就是词典里的词，不当笔误。
        if places.len() > rare_limit(times.get(name).copied().unwrap_or_default())
            || known.contains(variant.as_str())
            || plain.words(&variant).len() == 1
        {
            continue;
        }
        for (nth, byte) in places {
            let mut raw = Raw::new(nth, byte..byte + variant.len(), Check::ProperName);
            raw.suggestion = Some(name.to_owned());
            raw.basis = Basis::Name(name.to_owned());
            found.push(raw);
        }
    }
    Some(found)
}

fn without(chars: &[char], skip: usize) -> String {
    chars
        .iter()
        .enumerate()
        .filter(|(at, _)| *at != skip)
        .map(|(_, one)| *one)
        .collect()
}
