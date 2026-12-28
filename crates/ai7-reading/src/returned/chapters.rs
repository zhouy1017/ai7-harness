//! 新旧两稿的章对章，和新稿章号的毛病。

use std::collections::{BTreeMap, HashMap};

use ai7_text::{LinkKind, Pairing, diff};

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

fn content<'a, 'b>(all: &'a [&'b str], chapter: &Chapter) -> &'a [&'b str] {
    all.get(chapter.paragraphs.clone()).unwrap_or_default()
}

/// 只数逐字比对保留下来的字。按新稿的 UTF-16 坐标扣掉新增或替换部分，
/// 前一段增删几个字不会影响后一段。即使重复，旧字也最多计一次。
fn shared(old: &str, rows: &[&str]) -> Vec<usize> {
    // 长章有可能两头都修改了。分窗后仍逐字比较中间部分，不把首尾
    // 都对不上当作整章被删。窗口不重叠，新旧稿的同一个字都只用一次。
    let a = old.chars().count();
    let b = rows.iter().map(|line| line.chars().count()).sum::<usize>();
    let limit = if a.saturating_mul(b) > 4_000_000 {
        1024
    } else {
        a.max(b)
    };
    let mut before = old.chars();
    let mut after = rows.iter().flat_map(|line| line.chars());
    let mut kept = Vec::with_capacity(b);
    while kept.len() < b {
        let left: String = before.by_ref().take(limit).collect();
        let right: String = after.by_ref().take(limit).collect();
        let mut edits = diff(&left, &right).into_iter().peekable();
        let mut offset = 0;
        for c in right.chars() {
            while edits.peek().is_some_and(|edit| edit.new.end <= offset) {
                edits.next();
            }
            kept.push(
                !c.is_whitespace() && edits.peek().is_none_or(|edit| offset < edit.new.start),
            );
            offset += c.len_utf16() as u32;
        }
    }
    let mut kept = kept.into_iter();
    rows.iter()
        .map(|line| {
            kept.by_ref()
                .take(line.chars().count())
                .filter(|&v| v)
                .count()
        })
        .collect()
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
    // 整章一字不差、两边都只有一份的先配，整章重复的段落配对分不清也不要紧。
    let mut exact: HashMap<&[&str], (Vec<usize>, Vec<usize>)> = HashMap::new();
    for (nth, chapter) in input.old_chapters.iter().enumerate() {
        exact.entry(content(&old, chapter)).or_default().0.push(nth);
    }
    for (nth, chapter) in input.new_chapters.iter().enumerate() {
        exact.entry(content(&new, chapter)).or_default().1.push(nth);
    }
    let mut to = vec![None; input.old_chapters.len()];
    let mut taken = vec![false; input.new_chapters.len()];
    for (olds, news) in exact.values() {
        if let ([one], [two]) = (&olds[..], &news[..]) {
            to[*one] = Some(*two);
            taken[*two] = true;
        }
    }

    // 一段拆成数段也只能贡献一次旧字数。超过旧章一半才有章的对应，
    // 不能从剩下的几句里挑一个得分最高的新章。
    let size = |line: &str| line.chars().filter(|c| !c.is_whitespace()).count();
    let mut total = vec![0; input.old_chapters.len()];
    for (row, &owner) in old.iter().zip(&in_old) {
        if let Some(chapter) = owner {
            total[chapter] += size(row)
        }
    }
    let mut forward = vec![BTreeMap::new(); input.old_chapters.len()];
    let mut backward = vec![BTreeMap::new(); input.new_chapters.len()];
    let mut credit = |a: usize, b: usize, n: usize| {
        if n > 0 && to[a].is_none() && !taken[b] {
            *forward[a].entry(b).or_insert(0) += n;
            *backward[b].entry(a).or_insert(0) += n;
        }
    };
    let one_chapter = |rows: &[usize], owners: &[Option<usize>]| {
        let first = owners[*rows.first()?]?;
        rows.iter()
            .all(|&i| owners[i] == Some(first))
            .then_some(first)
    };
    for link in pairing.links() {
        if link.new.is_empty() || link.old.is_empty() {
            continue;
        }
        let target = one_chapter(&link.new, &in_new);
        if link.kind != LinkKind::Unclear
            && let Some(b) = target
        {
            for &i in &link.old {
                if let Some(a) = in_old[i] {
                    credit(a, b, size(old[i]));
                }
            }
            continue;
        }
        // 具体段落说不清，但候选去向全在同一章，或有一段真的拆到多章。
        // 只数连写后仍能逐字对上的部分，不把整组猜给某一章，也不据此迁移标记。
        let Some(a) = one_chapter(&link.old, &in_old) else {
            continue;
        };
        if link.kind == LinkKind::Unclear && target.is_none() {
            continue;
        }
        let original: String = link.old.iter().map(|&i| old[i]).collect();
        let rows: Vec<_> = link.new.iter().map(|&j| new[j]).collect();
        for (&j, n) in link.new.iter().zip(shared(&original, &rows)) {
            if let Some(b) = in_new[j] {
                credit(a, b, n);
            }
        }
    }
    for (one, scores) in forward.iter().enumerate() {
        if let Some(two) = best(scores)
            && scores[&two] > total[one] / 2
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
        let same =
            content(&old, &input.old_chapters[one]) == content(&new, &input.new_chapters[two]);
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
