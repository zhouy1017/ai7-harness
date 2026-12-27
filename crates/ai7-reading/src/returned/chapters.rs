//! 新旧两稿的章对章，和新稿章号的毛病。

use std::collections::{BTreeMap, HashMap};

use ai7_text::{LinkKind, Pairing};

use super::{Chapter, ChapterChange, ChapterKind, Draft, Grade, Input, Numbering};

/// 哪一段属于哪一章。
fn owners(chapters: &[Chapter], paragraphs: usize) -> Vec<Option<usize>> {
    let mut all = vec![None; paragraphs];
    for (nth, chapter) in chapters.iter().enumerate() {
        let end = chapter.paragraphs.end.min(paragraphs);
        let start = chapter.paragraphs.start.min(end);
        all[start..end].fill(Some(nth));
    }
    all
}

/// 在分数里挑唯一最高的那一个。并列的不挑。
fn best(scores: &BTreeMap<usize, usize>) -> Option<usize> {
    let top = scores.values().copied().max()?;
    let mut all = scores.iter().filter(|one| *one.1 == top);
    let first = all.next()?;
    all.next().is_none().then_some(*first.0)
}

/// 最长的递增子列里有哪几项。
fn rising(all: &[usize]) -> Vec<bool> {
    let mut tails: Vec<usize> = Vec::new();
    let mut back = vec![None; all.len()];
    for (at, &value) in all.iter().enumerate() {
        let place = tails.partition_point(|&tail| all[tail] < value);
        back[at] = place.checked_sub(1).map(|before| tails[before]);
        match place == tails.len() {
            true => tails.push(at),
            false => tails[place] = at,
        }
    }
    let mut kept = vec![false; all.len()];
    let mut at = tails.last().copied();
    while let Some(one) = at {
        kept[one] = true;
        at = back[one];
    }
    kept
}

pub(super) fn changes(
    input: &Input<'_>,
    draft: &Draft<'_>,
    pairing: &Pairing<'_>,
) -> Vec<ChapterChange> {
    let new = draft.texts();
    let old: Vec<&str> = input.old.iter().map(|one| one.text).collect();
    let in_old = owners(input.old_chapters, old.len());
    let in_new = owners(input.new_chapters, new.len());
    let slice = |all: &[&str], chapter: &Chapter| -> Vec<String> {
        let range = chapter.paragraphs.clone();
        let one = all.get(range).unwrap_or_default();
        one.iter().map(|one| one.to_string()).collect()
    };

    // 整章一字不差、两边都只有一份的先配，整章重复的段落配对分不清也不要紧。
    let mut exact: HashMap<Vec<String>, (Vec<usize>, Vec<usize>)> = HashMap::new();
    for (nth, chapter) in input.old_chapters.iter().enumerate() {
        exact.entry(slice(&old, chapter)).or_default().0.push(nth);
    }
    for (nth, chapter) in input.new_chapters.iter().enumerate() {
        exact.entry(slice(&new, chapter)).or_default().1.push(nth);
    }
    let mut to = vec![None; input.old_chapters.len()];
    let mut taken = vec![false; input.new_chapters.len()];
    for (olds, news) in exact.values() {
        if let ([one], [two]) = (&olds[..], &news[..]) {
            to[*one] = Some(*two);
            taken[*two] = true;
        }
    }

    // 其余按配上的段落里旧字有多少，两边都认对方最多的才算。
    let mut forward = vec![BTreeMap::new(); input.old_chapters.len()];
    let mut backward = vec![BTreeMap::new(); input.new_chapters.len()];
    for link in pairing.links() {
        if matches!(link.kind, LinkKind::Unclear) {
            continue;
        }
        for &one in &link.old {
            for &two in &link.new {
                if let (Some(a), Some(b)) = (in_old[one], in_new[two])
                    && to[a].is_none()
                    && !taken[b]
                {
                    let weight = old[one].chars().count().max(1);
                    *forward[a].entry(b).or_insert(0) += weight;
                    *backward[b].entry(a).or_insert(0) += weight;
                }
            }
        }
    }
    for (one, scores) in forward.iter().enumerate() {
        if let Some(two) = best(scores)
            && best(&backward[two]) == Some(one)
        {
            to[one] = Some(two);
            taken[two] = true;
        }
    }

    let paired: Vec<(usize, usize)> = to
        .iter()
        .enumerate()
        .filter_map(|(one, two)| Some((one, (*two)?)))
        .collect();
    let steady = rising(&paired.iter().map(|one| one.1).collect::<Vec<_>>());
    let mut found = Vec::new();
    let mut pairs = paired.iter().zip(steady);
    for (one, two) in to.iter().enumerate() {
        let Some(two) = *two else {
            found.push(ChapterChange {
                old: Some(one),
                new: None,
                kind: ChapterKind::Removed,
                moved: false,
            });
            continue;
        };
        let moved = pairs.next().is_some_and(|(_, steady)| !steady);
        let same = slice(&old, &input.old_chapters[one]) == slice(&new, &input.new_chapters[two]);
        let kind = match same {
            true if moved => ChapterKind::Moved,
            true => ChapterKind::Same,
            false => match (input.grade)(one, two) {
                Grade::Unchanged | Grade::Minor => ChapterKind::Minor,
                Grade::Changed => ChapterKind::Changed,
                Grade::Rewritten => ChapterKind::Rewritten,
            },
        };
        found.push(ChapterChange {
            old: Some(one),
            new: Some(two),
            kind,
            moved,
        });
    }
    for (two, _) in taken.iter().enumerate().filter(|one| !one.1) {
        found.push(ChapterChange {
            old: None,
            new: Some(two),
            kind: ChapterKind::Added,
            moved: false,
        });
    }
    found
}

/// 重号和缺号，每卷各看各的。只说哪里都没有的号：挪了先后的不算缺。
pub(super) fn numbering(chapters: &[Chapter]) -> Numbering {
    let mut all: BTreeMap<(u32, u32), Vec<usize>> = BTreeMap::new();
    for (nth, chapter) in chapters.iter().enumerate() {
        if let Some(number) = chapter.number {
            all.entry((chapter.volume, number)).or_default().push(nth);
        }
    }
    let mut found = Numbering::default();
    let mut last: Option<(u32, u32)> = None;
    for (&(volume, number), used) in &all {
        if used.len() > 1 {
            found.repeated.push((volume, number, used.clone()));
        }
        // 第一卷从一数起；后面的卷可以接着上一卷数。
        let from = match last {
            Some((before, one)) if before == volume => one.saturating_add(1),
            _ if volume <= 1 => 1,
            _ => number,
        };
        if from < number {
            found.missing.push((volume, from, number - 1));
        }
        last = Some((volume, number));
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numbered(all: &[(u32, u32)]) -> Vec<Chapter> {
        let each = all.iter().map(|&(volume, number)| Chapter {
            number: Some(number),
            volume,
            paragraphs: 0..0,
        });
        each.collect()
    }

    #[test]
    fn repeats_and_gaps_are_listed_for_each_volume() {
        let found = numbering(&numbered(&[(0, 2), (0, 5), (0, 3), (0, 5)]));
        assert_eq!(found.repeated, [(0, 5, vec![1, 3])]);
        assert_eq!(found.missing, [(0, 1, 1), (0, 4, 4)]);
        let found = numbering(&numbered(&[(1, 1), (1, 2), (2, 3), (2, 4)]));
        assert_eq!(found, Numbering::default());
    }

    #[test]
    fn only_what_left_its_place_counts_as_moved() {
        assert_eq!(rising(&[1, 2, 0, 3]), [true, true, false, true]);
        assert_eq!(rising(&[]), Vec::<bool>::new());
    }
}
