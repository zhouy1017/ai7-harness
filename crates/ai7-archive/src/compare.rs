//! 两批段落的净改动。配对、逐字比对和关键词都用 `ai7-text`。

use std::collections::{BTreeSet, HashMap};

use ai7_protocol::ids::ParagraphId;
use ai7_text::{KeywordKind, Lexicon, LinkKind, Version, diff, pair};

use crate::{Chapter, Harmless, Paragraph, names::is_accidental};

/// 从旧到新的净改动。字数只数文字和数字，标点空白不算。
#[derive(Debug, Default)]
pub(crate) struct Delta {
    /// 计入的改动字数。
    pub(crate) counted: usize,
    /// 旧的一共多少字、多少个有字的段。
    pub(crate) total: usize,
    pub(crate) paragraphs: usize,
    /// 改动最多的一处（一段，或拆并的一组）改了几个字。
    pub(crate) largest: usize,
    pub(crate) keyword: bool,
    /// 段落增删、拆并或挪动。
    pub(crate) reshaped: bool,
    /// 增加和删掉的段数。
    pub(crate) added_removed: usize,
    /// 有计入改动的旧段（含删掉的）和新段。
    pub(crate) old: BTreeSet<ParagraphId>,
    pub(crate) new: BTreeSet<ParagraphId>,
    /// 新旧两边按同一个段号比过的段。
    weighed: BTreeSet<ParagraphId>,
}

impl Delta {
    pub(crate) fn untouched(&self) -> bool {
        // 字数记在别处、段里的字却换了的（两段短话对调），也不算没动。
        self.counted == 0 && !self.keyword && !self.reshaped && self.new.is_empty()
    }
}

/// 一章从 `old` 到 `new` 计入了多少字。调用方用它记每一次返稿带来的改动。
pub fn counted_change(
    old: &Chapter,
    new: &Chapter,
    lexicon: &Lexicon,
    harmless: &[Harmless],
) -> usize {
    compare(&old.paragraphs, &new.paragraphs, lexicon, harmless).counted
}

pub(crate) fn compare(
    old: &[Paragraph],
    new: &[Paragraph],
    lexicon: &Lexicon,
    harmless: &[Harmless],
) -> Delta {
    // 没有字的段（空段、只有标点的段）增删挪动都不算改动，不参加比对。
    // 只有标点、可段号没变、对面有字的留着：那是把字改没了，或者新写上了字。
    let worded = |all: &[Paragraph]| -> BTreeSet<ParagraphId> {
        let worded = all.iter().filter(|one| has_words(one.text));
        worded.map(|one| one.id).collect()
    };
    let filled = |all: &[Paragraph], other: BTreeSet<ParagraphId>| -> Vec<usize> {
        let rewritten = |one: &Paragraph| !one.text.trim().is_empty() && other.contains(&one.id);
        (0..all.len())
            .filter(|&at| has_words(all[at].text) || rewritten(&all[at]))
            .collect()
    };
    let (olds, news) = (filled(old, worded(new)), filled(new, worded(old)));
    let old_texts: Vec<&str> = olds.iter().map(|&at| old[at].text).collect();
    let new_texts: Vec<&str> = news.iter().map(|&at| new[at].text).collect();
    let mut delta = Delta {
        total: old_texts.iter().map(|text| words(text)).sum(),
        paragraphs: olds.len(),
        ..Delta::default()
    };
    if old_texts == new_texts {
        return delta;
    }
    // 两边都有的段换了先后。短段挪动时配对器不认，按段号认。
    let ids = |all: &[Paragraph], places: &[usize]| -> Vec<ParagraphId> {
        places.iter().map(|&at| all[at].id).collect()
    };
    let (old_ids, new_ids) = (ids(old, &olds), ids(new, &news));
    let in_old: BTreeSet<_> = old_ids.iter().collect();
    let in_new: BTreeSet<_> = new_ids.iter().collect();
    let stayed = old_ids.iter().filter(|id| in_new.contains(id));
    delta.reshaped = stayed.ne(new_ids.iter().filter(|id| in_old.contains(id)));

    let pairing = pair(&old_texts, &new_texts);
    // 拆开或并起来过的旧段。
    let mut regrouped = BTreeSet::new();
    // 没有配成对的段，序号指参加比对的段。`true` 是配对时就没有对面，不是分不清。
    let (mut lone_old, mut lone_new) = (Vec::new(), Vec::new());
    for link in pairing.links() {
        delta.reshaped |= link.moved;
        match link.kind {
            LinkKind::Same => {}
            LinkKind::Edited | LinkKind::Split | LinkKind::Merged => {
                delta.reshaped |= link.kind != LinkKind::Edited;
                if link.kind != LinkKind::Edited {
                    regrouped.extend(link.old.iter().map(|&at| old[olds[at]].id));
                }
                let before: String = link.old.iter().map(|&at| old_texts[at]).collect();
                let after: String = link.new.iter().map(|&at| new_texts[at]).collect();
                let ids = |side: &[Paragraph], places: &[usize], numbers: &[usize]| {
                    let ids = numbers.iter().map(|&at| side[places[at]].id);
                    ids.collect::<Vec<_>>()
                };
                delta.edited(
                    (&before, &ids(old, &olds, &link.old)),
                    (&after, &ids(new, &news, &link.new)),
                    lexicon,
                    harmless,
                );
            }
            kind => {
                let lone = kind != LinkKind::Unclear;
                lone_old.extend(link.old.iter().map(|&at| (at, lone)));
                lone_new.extend(link.new.iter().map(|&at| (at, lone)));
            }
        }
    }

    // 逐字相同的先抵掉：短段单独挪位置时配对器不认，但文字并没有改。然后是字相同、只差标点空白的。
    // 段号也相同的先认，重复句才不会记到别的段上；其余按文字认。
    let mut used = vec![false; lone_new.len()];
    for (exact, same_paragraph) in [(true, true), (true, false), (false, true), (false, false)] {
        let key = |text: &str, id: ParagraphId| {
            let mut bare = String::new();
            if !exact {
                bare.extend(letters(&folded(text)));
            }
            let text = if bare.is_empty() {
                text.to_owned()
            } else {
                bare
            };
            (text, same_paragraph.then_some(id))
        };
        let mut same: HashMap<_, Vec<usize>> = HashMap::new();
        for (place, &(at, _)) in lone_new.iter().enumerate().rev() {
            if !used[place] {
                let found = same.entry(key(new_texts[at], new[news[at]].id));
                found.or_default().push(place);
            }
        }
        lone_old.retain(|&(at, lone)| {
            let wanted = key(old_texts[at], old[olds[at]].id);
            let Some(place) = same.get_mut(&wanted).and_then(Vec::pop) else {
                return true;
            };
            used[place] = true;
            let (found, found_lone) = lone_new[place];
            if exact {
                delta.reshaped |= lone || found_lone;
            } else {
                // 数字的小数点、正负号也是标点，变了要算，所以照样比一遍。
                delta.edited(
                    (old_texts[at], &[old[olds[at]].id]),
                    (new_texts[found], &[new[news[found]].id]),
                    lexicon,
                    harmless,
                );
            }
            false
        });
    }

    // 段号没变的是原地重写，不算一删一增。
    let by_id: HashMap<ParagraphId, usize> = lone_new
        .iter()
        .enumerate()
        .filter(|&(place, _)| !used[place])
        .map(|(place, &(at, _))| (new[news[at]].id, place))
        .collect();
    let (mut removed, mut added) = (0, 0);
    for (at, _) in lone_old {
        let id = old[olds[at]].id;
        if let Some(&place) = by_id.get(&id) {
            used[place] = true;
            let other = new_texts[lone_new[place].0];
            delta.edited((old_texts[at], &[id]), (other, &[id]), lexicon, harmless);
        } else {
            removed += delta.lone(old_texts[at], lexicon);
            delta.old.insert(id);
        }
    }
    for (place, &(at, _)) in lone_new.iter().enumerate() {
        if !used[place] {
            added += delta.lone(new_texts[at], lexicon);
            delta.new.insert(new[news[at]].id);
        }
    }
    delta.counted += removed.max(added);

    // 段号还在的，这一段改没改以段号为准：有重复句时配对器可能记到文字相同的另一段上。
    let now: HashMap<ParagraphId, &str> =
        news.iter().map(|&at| (new[at].id, new[at].text)).collect();
    // 字数不在这里再加：挪过的段会算两遍。关键词要认。
    for &at in &olds {
        let Paragraph { id, text } = old[at];
        match now.get(&id) {
            Some(&after) if after == text => {
                delta.old.remove(&id);
                delta.new.remove(&id);
            }
            Some(&after) if !delta.weighed.contains(&id) && !regrouped.contains(&id) => {
                let weight = weigh(text, after, lexicon, harmless);
                delta.keyword |= weight.keyword;
                if weight.counts() {
                    delta.old.insert(id);
                    delta.new.insert(id);
                }
            }
            _ => {}
        }
    }
    delta
}

/// 一处改动：碰没碰关键词，计入几个字。
struct Weight {
    keyword: bool,
    size: usize,
}

impl Weight {
    fn counts(&self) -> bool {
        self.keyword || self.size > 0
    }
}

fn weigh(old: &str, new: &str, lexicon: &Lexicon, harmless: &[Harmless]) -> Weight {
    let (before, after) = (folded(old), folded(new));
    let keyword = lexicon.touched(&before, &after).iter().any(|touch| {
        let text = match touch.version {
            Version::Old => &before,
            Version::New => &after,
        };
        touch.kind != KeywordKind::Name || !is_accidental(text, touch.range)
    });
    // 碰到关键词的一律计入，不管它是不是错别字。
    let size = if keyword {
        changed_words(&before, &after)
    } else {
        changed_words(&forgiven(before, &after, harmless), &after)
    };
    Weight { keyword, size }
}

impl Delta {
    fn edited(
        &mut self,
        old: (&str, &[ParagraphId]),
        new: (&str, &[ParagraphId]),
        lexicon: &Lexicon,
        harmless: &[Harmless],
    ) {
        let weight = weigh(old.0, new.0, lexicon, harmless);
        if old.1 == new.1 {
            self.weighed.extend(old.1);
        }
        self.keyword |= weight.keyword;
        self.counted += weight.size;
        self.largest = self.largest.max(weight.size);
        if weight.counts() {
            self.old.extend(old.1);
            self.new.extend(new.1);
        }
    }

    /// 整段新增或删掉。返回它的字数。
    fn lone(&mut self, text: &str, lexicon: &Lexicon) -> usize {
        let text = folded(text);
        // 整句的否定按字数判，不在这里认。
        self.keyword |= !lexicon.names(&text).is_empty() || !lexicon.numbers(&text).is_empty();
        self.reshaped = true;
        self.added_removed += 1;
        let size = words(&text);
        self.largest = self.largest.max(size);
        size
    }
}

/// 全角换半角。长度按 UTF-16 数不变。
pub(crate) fn folded(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(u32::from(c) - 0xFEE0).unwrap_or(c),
            _ => c,
        })
        .collect()
}

fn letters(text: &str) -> impl Iterator<Item = char> {
    text.chars().filter(|c| c.is_alphanumeric())
}

/// 有没有文字或数字。没有的段（空段、只有标点的段）增删挪动都不算改动。
pub(crate) fn has_words(text: &str) -> bool {
    letters(text).next().is_some()
}

fn words(text: &str) -> usize {
    letters(text).count()
}

fn changed_words(old: &str, new: &str) -> usize {
    if letters(old).eq(letters(new)) {
        return 0;
    }
    diff(old, new)
        .iter()
        .map(|edit| {
            let old = edit.old.slice(old).map(words).unwrap_or_default();
            old.max(edit.new.slice(new).map(words).unwrap_or_default())
        })
        .sum()
}

/// 把旧文字里认得出的错处照着改掉，只留下改了以后确实更接近新文字的。
fn forgiven(mut old: String, new: &str, harmless: &[Harmless]) -> String {
    let mut left = changed_words(&old, new);
    for one in harmless {
        let (from, to) = (folded(&one.from), folded(&one.to));
        if from.is_empty() {
            continue;
        }
        let mut at = 0;
        while left > 0
            && let Some(found) = old[at..].find(&from)
        {
            let start = at + found;
            let mut fixed = old.clone();
            fixed.replace_range(start..start + from.len(), &to);
            let now = changed_words(&fixed, new);
            if now < left {
                (old, left) = (fixed, now);
                at = start + to.len();
            } else {
                at = start + from.chars().next().map_or(1, char::len_utf8);
            }
        }
    }
    old
}
