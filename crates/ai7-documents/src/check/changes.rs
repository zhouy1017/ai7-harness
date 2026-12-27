//! 改写前后各抽一份清单比差集，和改动幅度。

use std::collections::{BTreeMap, VecDeque};

use ai7_text::{Edit, KeywordKind, Lexicon, TextRange, Version, diff, utf16_len};

use super::{
    Hint, HintWhy, ItemKind, Passage, Rewrite, Spot,
    figures::figures,
    fold::{count, letters, same_length},
    limits::{FIX_CHANGED_PERCENT, SIZE_CHANGED_PERCENT},
};

/// 清单里的一条。
struct Item {
    kind: ItemKind,
    /// 换了标点、全半角、汉字数字写法仍然相同的写法。否定词都一样：说的是有没有，不是用哪个字。
    key: String,
    range: TextRange,
}

/// 名称、书名、数字、日期和否定词，按先后。
fn inventory(lexicon: &Lexicon, titles: &[String], text: &str) -> Vec<Item> {
    let bracketed = bracketed_titles(text);
    let slice = |range: TextRange| range.slice(text).unwrap_or_default();
    let mut items: Vec<Item> = bracketed
        .iter()
        .map(|&range| Item {
            kind: ItemKind::Title,
            key: letters(slice(range)),
            range,
        })
        .collect();
    let free = |items: &[Item], range: TextRange| {
        !items
            .iter()
            .any(|one| one.range.start < range.end && range.start < one.range.end)
    };
    // 叠在一起的名称取长的：“林晚秋”不是“林晚”。
    let mut names = lexicon.names(text);
    names.sort_by_key(|name| (name.start as i64 - name.end as i64, name.start));
    for range in names {
        if free(&items, range) {
            let key = letters(slice(range));
            let titled = titles.contains(&key);
            items.push(Item {
                kind: if titled {
                    ItemKind::Title
                } else {
                    ItemKind::Person
                },
                key,
                range,
            });
        }
    }
    for figure in figures(lexicon, text) {
        if free(&items, figure.range) {
            items.push(Item {
                kind: figure.kind(),
                key: figure.key(),
                range: figure.range,
            });
        }
    }
    for range in lexicon.negations(text) {
        if free(&items, range) {
            items.push(Item {
                kind: ItemKind::Negation,
                key: String::new(),
                range,
            });
        }
    }
    items.sort_by_key(|one| one.range);
    items
}

/// 书名号括着的，连书名号一起。没有收尾的不算。
fn bracketed_titles(text: &str) -> Vec<TextRange> {
    let (mut found, mut open) = (Vec::new(), None);
    let mut at = 0;
    for c in text.chars() {
        match c {
            '《' if open.is_none() => open = Some(at),
            '》' => found.extend(open.take().map(|start| TextRange::new(start, at + 1))),
            _ => {}
        }
        at += c.len_utf16() as u32;
    }
    found
}

/// 位置在另一份文字里对应哪里。落在改动里的，对应整处改动。
fn counterpart(edits: &[Edit], range: TextRange, from_new: bool) -> TextRange {
    let sides = |edit: &Edit| {
        if from_new {
            (edit.new, edit.old)
        } else {
            (edit.old, edit.new)
        }
    };
    let moved = |at: u32, is_end: bool| {
        let mut shift = 0i64;
        for edit in edits {
            let (here, there) = sides(edit);
            let inside = here.start < at && at < here.end
                || !is_end && here.start == at && at < here.end
                || is_end && here.end == at && here.start < at;
            if inside {
                return if is_end { there.end } else { there.start };
            }
            if here.end > at || here.end == at && is_end {
                break;
            }
            shift = i64::from(there.end) - i64::from(here.end);
        }
        u32::try_from(i64::from(at) + shift).unwrap_or_default()
    };
    let (start, end) = (moved(range.start, false), moved(range.end, true));
    TextRange::new(start.min(end), end)
}

/// 否定词前面或后面紧挨着的字没有动，否定的就还是原来那件事。
fn stays(edits: &[Edit], old: TextRange, new: TextRange, lengths: (u32, u32)) -> bool {
    // 这个位置左边（或右边）那个字没有动时，它在新文字里的位置。
    let kept = |at: u32, left: bool| {
        let (whole_old, whole_new) = lengths;
        if left && at == 0 {
            return Some(0);
        }
        if !left && at == whole_old {
            return Some(whole_new);
        }
        let mut shift = 0i64;
        for edit in edits {
            let touches = if left {
                edit.old.start < at && at <= edit.old.end
            } else {
                edit.old.start <= at && at < edit.old.end
            };
            if touches && !edit.old.is_empty() {
                return None;
            }
            if edit.old.end < at || edit.old.end == at && !left {
                shift = i64::from(edit.new.end) - i64::from(edit.old.end);
            }
        }
        u32::try_from(i64::from(at) + shift).ok()
    };
    kept(old.start, true) == Some(new.start) || kept(old.end, false) == Some(new.end)
}

/// 两份清单都按先后，哪些对得上：最长的一组先后不变的。
fn in_order(old: &[Item], new: &[Item]) -> Vec<(usize, usize)> {
    let same = |a: &Item, b: &Item| a.kind == b.kind && a.key == b.key;
    // 开头相同的不用算。
    let head = old.iter().zip(new).take_while(|(a, b)| same(a, b)).count();
    let (old, new) = (&old[head..], &new[head..]);
    let mut best = vec![vec![0u32; new.len() + 1]; old.len() + 1];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            best[i][j] = if same(&old[i], &new[j]) {
                best[i + 1][j + 1] + 1
            } else {
                best[i + 1][j].max(best[i][j + 1])
            };
        }
    }
    let mut pairs: Vec<_> = (0..head).map(|at| (at, at)).collect();
    let (mut i, mut j) = (0, 0);
    while i < old.len() && j < new.len() {
        if same(&old[i], &new[j]) && best[i][j] == best[i + 1][j + 1] + 1 {
            pairs.push((head + i, head + j));
            (i, j) = (i + 1, j + 1);
        } else if best[i + 1][j] >= best[i][j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    pairs
}

/// 多了的、少了的、换了位置的，按新文字里的先后。
pub(super) fn compare(rewrite: &Rewrite) -> Vec<Hint> {
    let (old_text, new_text) = (same_length(rewrite.old), same_length(rewrite.new));
    let names = rewrite.people.iter().flat_map(|one| one.names);
    let titles: Vec<String> = rewrite.titles.iter().map(|one| same_length(one)).collect();
    let words = names.map(|one| same_length(one)).chain(titles.clone());
    // 一个字的名称太容易撞上普通的词，不查。
    let lexicon = Lexicon::new(words.filter(|one| count(one) > 1));
    let titles: Vec<String> = titles.iter().map(|one| letters(one)).collect();
    let olds = inventory(&lexicon, &titles, &old_text);
    let news = inventory(&lexicon, &titles, &new_text);
    let edits = diff(&old_text, &new_text);
    let lengths = (utf16_len(&old_text), utf16_len(&new_text));

    let pairs = in_order(&olds, &news);
    let mut hints = Vec::new();
    let mut report = |why: fn(ItemKind) -> HintWhy, kind, old, new| {
        hints.push(hint(rewrite, why(kind), kind, old, new));
    };
    for &(i, j) in &pairs {
        let (old, new) = (&olds[i], &news[j]);
        if old.kind == ItemKind::Negation && !stays(&edits, old.range, new.range, lengths) {
            report(HintWhy::Moved, old.kind, old.range, new.range);
        }
    }
    let left = |count: usize, used: Vec<usize>| (0..count).filter(move |at| !used.contains(at));
    let mut moved: BTreeMap<(ItemKind, &str), VecDeque<usize>> = BTreeMap::new();
    for i in left(olds.len(), pairs.iter().map(|pair| pair.0).collect()) {
        let old = &olds[i];
        moved.entry((old.kind, &old.key)).or_default().push_back(i);
    }
    for j in left(news.len(), pairs.iter().map(|pair| pair.1).collect()) {
        let new = &news[j];
        let from = moved.get_mut(&(new.kind, new.key.as_str()));
        match from.and_then(VecDeque::pop_front) {
            Some(i) => report(HintWhy::Moved, new.kind, olds[i].range, new.range),
            None => {
                let place = counterpart(&edits, new.range, true);
                report(HintWhy::Added, new.kind, place, new.range);
            }
        }
    }
    for i in moved.into_values().flatten() {
        let old = &olds[i];
        let place = counterpart(&edits, old.range, false);
        report(HintWhy::Removed, old.kind, old.range, place);
    }
    // “管孩子”改成“不管孩子”：单看一段认不出，要比着看才知道多了否定字。
    for touch in lexicon.touched(&old_text, &new_text) {
        let listed = match touch.version {
            Version::Old => &olds,
            Version::New => &news,
        };
        let known = |one: &Item| {
            one.kind == ItemKind::Negation
                && one.range.start < touch.range.end
                && touch.range.start < one.range.end
        };
        if touch.kind != KeywordKind::Negation || listed.iter().any(known) {
            continue;
        }
        let place = counterpart(&edits, touch.range, touch.version == Version::New);
        match touch.version {
            Version::Old => report(HintWhy::Removed, ItemKind::Negation, touch.range, place),
            Version::New => report(HintWhy::Added, ItemKind::Negation, place, touch.range),
        }
    }
    hints.sort_by_key(|one| (one.at[0].range, one.old.as_ref().map(|old| old.range)));
    hints
}

fn hint(rewrite: &Rewrite, why: HintWhy, kind: ItemKind, old: TextRange, new: TextRange) -> Hint {
    let spot = |text, range| Spot::new(&[Passage::text(text)], 0, range);
    let (old, new) = (spot(rewrite.old, old), spot(rewrite.new, new));
    let name = kind.name();
    let says = match why {
        HintWhy::Added(_) => format!("改过以后多了{name}“{}”，原文这里没有。", new.words),
        HintWhy::Removed(_) => format!("原文里的{name}“{}”，改过以后没有了。", old.words),
        _ => format!(
            "{name}“{}”换了位置，看看说的还是不是原来那件事。",
            new.words
        ),
    };
    Hint {
        why,
        at: vec![new],
        old: Some(old),
        says,
    }
}

/// 改动幅度，只比字，不看标点。
pub(super) fn size(rewrite: &Rewrite) -> Option<Hint> {
    let (old, new) = (letters(rewrite.old), letters(rewrite.new));
    let (before, after) = (old.chars().count(), new.chars().count());
    if before == 0 {
        return None;
    }
    let edits = diff(&old, &new);
    let changed = |text: &str, side: fn(&Edit) -> TextRange| -> usize {
        let parts = edits.iter().map(side).map(|one| one.slice(text));
        parts.map(|part| part.map_or(0, count)).sum()
    };
    let changed = changed(&old, |edit| edit.old).max(changed(&new, |edit| edit.new));
    let whole = |text| {
        Spot::new(
            &[Passage::text(text)],
            0,
            TextRange::new(0, utf16_len(text)),
        )
    };
    let hint = |why, says| Hint {
        why,
        at: vec![whole(rewrite.new)],
        old: Some(whole(rewrite.old)),
        says,
    };
    if rewrite.fix_only && changed * 100 >= before * FIX_CHANGED_PERCENT {
        let says =
            format!("只要求改错，但原文 {before} 个字里动了 {changed} 个，看看是不是改多了。");
        return Some(hint(HintWhy::FixedTooMuch, says));
    }
    if before.abs_diff(after) * 100 > before * SIZE_CHANGED_PERCENT {
        let says = format!("原文 {before} 个字，改过以后 {after} 个字，长短变化比较大。");
        return Some(hint(HintWhy::SizeChanged, says));
    }
    None
}
