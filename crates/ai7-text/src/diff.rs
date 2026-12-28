//! 逐字比对，以及位置随改动移动。

use std::ops::Range;

use similar::{
    Algorithm, DiffOp, DiffTag,
    algorithms::{Capture, Compact, Replace, myers},
    capture_diff_slices,
};

use crate::{
    TextRange, grapheme,
    position::utf16_len,
    tuning::{COINCIDENCE_CHARS, EXACT_DIFF_WORK},
};

/// 一处改动：旧文字的 `old` 换成新文字的 `new`。一边为空就是纯插入或纯删除。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Edit {
    pub old: TextRange,
    pub new: TextRange,
}

impl Edit {
    /// 一次编辑操作：把 `old` 换成 `text`。
    pub fn replace(old: TextRange, text: &str) -> Self {
        Self {
            old,
            new: TextRange::new(old.start, old.start + utf16_len(text)),
        }
    }
}

/// 逐字比对新旧文字，按先后列出改动，互不重叠也不相接。改动的边界不会切开一个完整的字。
///
/// 重复的字删掉一个时，删的是哪一个从文字上看不出来，这里只是固定取一种说法；
/// 要把旧位置搬到新文字上，用 [`Pairing::locate`](crate::Pairing::locate)，它会避开说不清的地方。
pub fn diff(old: &str, new: &str) -> Vec<Edit> {
    let (old, new) = (Tokens::new(old), Tokens::new(new));
    let edits = changes(&old.words, &new.words);
    edits.iter().map(|edit| edit.range(&old, &new)).collect()
}

/// 位置随改动移动。被改动碰到的返回 `None`；紧挨着改动、自身没变的照常移动。
///
/// `edits` 必须是确知的改动（编辑操作），按先后排列、互不重叠。前后两次比较得来的改动不要直接传进来。
/// 空区间正好在插入处时，跟着后面的字走。
pub fn carry(edits: &[Edit], range: TextRange) -> Option<TextRange> {
    let mut before = None;
    for edit in edits {
        if edit.old.end <= range.start {
            before = Some(edit);
        } else if edit.old.start >= range.end {
            break;
        } else {
            return None;
        }
    }
    Some(before.map_or(range, |edit| {
        let moved = |at: u32| at - edit.old.end + edit.new.end;
        TextRange::new(moved(range.start), moved(range.end))
    }))
}

/// 比对得来的改动。插入或删除的文字和旁边重复，挪几个字也说得通时，挪得到的范围都算在内。
pub(crate) fn sliding_edits(old: &str, new: &str) -> Vec<Edit> {
    let (old, new) = (Tokens::new(old), Tokens::new(new));
    let edits = sliding(&old, &new);
    edits.iter().map(|edit| edit.range(&old, &new)).collect()
}

fn sliding(old: &Tokens, new: &Tokens) -> Vec<Change> {
    let sure = changes(&old.words, &new.words);
    let mut wide: Vec<Change> = Vec::with_capacity(sure.len());
    for (number, change) in sure.iter().enumerate() {
        let mut change = change.clone();
        let (words, span) = if change.new.is_empty() {
            (&old.words, change.old.clone())
        } else if change.old.is_empty() {
            (&new.words, change.new.clone())
        } else {
            (&new.words, 0..0)
        };
        if !span.is_empty() {
            let floor = number
                .checked_sub(1)
                .map_or(0, |previous| sure[previous].old.end);
            let ceiling = sure
                .get(number + 1)
                .map_or(old.words.len(), |next| next.old.start);
            let left = (0..change.old.start - floor)
                .take_while(|k| words[span.start - 1 - k] == words[span.end - 1 - k])
                .count();
            let right = (0..ceiling - change.old.end)
                .take_while(|k| words[span.start + k] == words[span.end + k])
                .count();
            change.old = change.old.start - left..change.old.end + right;
            change.new = change.new.start - left..change.new.end + right;
        }
        wide.push(change);
    }
    wide
}

/// 比对得来的改动，再把说不清的地方也算进去：
///
/// - 插入或删除的文字和旁边重复，挪几个字也说得通，挪得到的范围都算；
/// - 两处改动之间只剩几个字相同，可能是碰巧，算作一处。
pub(crate) fn doubtful_edits(old: &str, new: &str) -> Vec<Edit> {
    let (old, new) = (Tokens::new(old), Tokens::new(new));
    let mut wide: Vec<Change> = Vec::new();
    for change in sliding(&old, &new) {
        if let Some(last) = wide.last_mut() {
            let same = change.old.start.saturating_sub(last.old.end);
            if same < COINCIDENCE_CHARS && same <= last.size().min(change.size()) {
                last.old.end = last.old.end.max(change.old.end);
                last.new.end = last.new.end.max(change.new.end);
                continue;
            }
        }
        wide.push(change);
    }
    wide.iter().map(|edit| edit.range(&old, &new)).collect()
}

/// 切成完整的字，附每个字的 UTF-16 起点。
struct Tokens<'a> {
    words: Vec<&'a str>,
    starts: Vec<u32>,
}

impl<'a> Tokens<'a> {
    fn new(text: &'a str) -> Self {
        let words: Vec<_> = grapheme::clusters(text).collect();
        let mut at = 0;
        let mut starts = vec![0];
        for word in &words {
            at += utf16_len(word);
            starts.push(at);
        }
        Self { words, starts }
    }
}

/// 以“第几个字”计的一处改动。
#[derive(Clone)]
struct Change {
    old: Range<usize>,
    new: Range<usize>,
}

impl Change {
    fn size(&self) -> usize {
        self.old.len().max(self.new.len())
    }

    fn range(&self, old: &Tokens, new: &Tokens) -> Edit {
        let range = |tokens: &Tokens, span: &Range<usize>| {
            TextRange::new(tokens.starts[span.start], tokens.starts[span.end])
        };
        Edit {
            old: range(old, &self.old),
            new: range(new, &self.new),
        }
    }
}

fn changes(old: &[&str], new: &[&str]) -> Vec<Change> {
    let mut found: Vec<Change> = Vec::new();
    for op in operations(old, new) {
        let (tag, old, new) = op.as_tag_tuple();
        if tag == DiffTag::Equal {
            continue;
        }
        match found.last_mut() {
            Some(last) if last.old.end == old.start && last.new.end == new.start => {
                last.old.end = old.end;
                last.new.end = new.end;
            }
            _ => found.push(Change { old, new }),
        }
    }
    found
}

/// 相同的片段：`(旧起点, 新起点, 长度)`。
pub(crate) fn matching<T: Eq + std::hash::Hash>(
    old: &[T],
    new: &[T],
) -> Vec<(usize, usize, usize)> {
    operations(old, new)
        .into_iter()
        .filter_map(|op| match op {
            DiffOp::Equal {
                old_index,
                new_index,
                len,
            } => Some((old_index, new_index, len)),
            _ => None,
        })
        .collect()
}

/// 跨段核对时，每一新段保留了多少个旧稿的非空白字符。以完整字形为单位比，
/// 同一旧字只归一处。长稿分窗，计数只供判断章的对应，不用于迁移标记。
pub fn retained_chars(old: &str, rows: &[&str]) -> Vec<usize> {
    let original: Vec<_> = grapheme::clusters(old).collect();
    let mut words = Vec::new();
    let ranges: Vec<_> = rows
        .iter()
        .map(|s| {
            let start = words.len();
            words.extend(grapheme::clusters(s));
            start..words.len()
        })
        .collect();
    let mut retained = vec![false; words.len()];
    for (_, j, n) in bounded_matches(&original, &words) {
        retained[j..j + n].fill(true);
    }
    ranges
        .into_iter()
        .map(|range| {
            range
                .filter(|&j| retained[j])
                .flat_map(|j| words[j].chars())
                .filter(|c| !c.is_whitespace())
                .count()
        })
        .collect()
}

/// 按字核对长稿的跨界证据，只返回不重叠的相同区间，不用这些近似结果直接发段号。
/// 先留下两端连续同文，用窗口核对中间部分。每次从上一窗实际对上的地方接续。
pub(crate) fn bounded_matches<T: Eq + std::hash::Hash>(
    old: &[T],
    new: &[T],
) -> Vec<(usize, usize, usize)> {
    if old.len().saturating_mul(new.len()) <= EXACT_DIFF_WORK {
        return matching(old, new);
    }
    const WINDOW: usize = 512;
    let mut found: Vec<(usize, usize, usize)> = Vec::new();
    let mut record = |i, j, n| {
        if let Some((u, v, len)) = found.last_mut()
            && *u + *len == i
            && *v + *len == j
        {
            *len += n;
        } else if n > 0 {
            found.push((i, j, n));
        }
    };
    let head = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let tail = old[head..]
        .iter()
        .rev()
        .zip(new[head..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    record(0, 0, head);
    let (end_a, end_b) = (old.len() - tail, new.len() - tail);
    let (mut a, mut b) = (head, head);
    while a < end_a && b < end_b {
        let x = &old[a..(a + WINDOW).min(end_a)];
        let y = &new[b..(b + WINDOW).min(end_b)];
        let mut kept = matching(x, y);
        // 至少有一侧前进半窗，总窗数仍受两稿总长约束。一侧插入大段时，
        // 若强求较短的一侧也前进半窗，就会一直错开。
        let mut step = (x.len(), y.len());
        if (a + x.len() < end_a || b + y.len() < end_b)
            && let Some((at, &(i, j, n))) = kept
                .iter()
                .enumerate()
                .rfind(|&(_, &(i, j, n))| n >= COINCIDENCE_CHARS && i.max(j) + n >= WINDOW / 2)
        {
            step = (i + n, j + n);
            kept.truncate(at + 1);
        } else if kept.iter().all(|t| t.2 < COINCIDENCE_CHARS) {
            // 插入超过一窗，短侧尚未读到足以对齐的字。两边一起前进会持续
            // 错位。只让较长侧多读至多一窗，下次仍从同一个短侧起点核实。
            let (u, v) = (end_a - a, end_b - b);
            if u.abs_diff(v) >= WINDOW / 2 {
                let skip = u.abs_diff(v).min(WINDOW);
                if u > v {
                    a += skip;
                } else {
                    b += skip;
                }
                continue;
            }
        }
        for (i, j, n) in kept {
            record(a + i, b + j, n);
        }
        a += step.0;
        b += step.1;
    }
    record(end_a, end_b, tail);
    found
}

/// 不设时限：有时限的比对在快慢不同的机器上结果会不同。
fn operations<T: Eq + std::hash::Hash>(old: &[T], new: &[T]) -> Vec<DiffOp> {
    if old.len().saturating_mul(new.len()) > EXACT_DIFF_WORK {
        return capture_diff_slices(Algorithm::Myers, old, new);
    }
    let mut hook = Compact::new(Replace::new(Capture::new()), old, new);
    let done = myers::diff_deadline_raw(&mut hook, old, 0..old.len(), new, 0..new.len(), None);
    match done {
        Ok(()) => hook.into_inner().into_inner().into_ops(),
        Err(never) => match never {},
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(start: u32, end: u32) -> TextRange {
        TextRange::new(start, end)
    }

    fn edit(old: (u32, u32), new: (u32, u32)) -> Edit {
        Edit {
            old: range(old.0, old.1),
            new: range(new.0, new.1),
        }
    }

    #[test]
    fn inserted_pages_do_not_displace_the_rest_of_a_long_match() {
        let old: Vec<_> = (0..3100).collect();
        for gap in [1, 300, 504, 505, 512, 600, 1024, 1249] {
            let mut new = vec![-1; gap];
            new.extend_from_slice(&old);
            // 末字也变了，不能只靠两端完全相同的部分续接。
            *new.last_mut().unwrap() = -2;
            assert_eq!(
                bounded_matches(&old, &new),
                [(0, gap, old.len() - 1)],
                "{gap}"
            );
            assert_eq!(
                bounded_matches(&new, &old),
                [(gap, 0, old.len() - 1)],
                "{gap}"
            );
        }
    }

    #[test]
    fn retained_letters_belong_to_one_row_and_one_complete_cluster() {
        assert_eq!(
            retained_chars("甲 🪶e\u{301}乙", &["甲 ", "", "🪶e", "乙"]),
            [1, 0, 1, 1]
        );
        assert_eq!(
            retained_chars("甲乙", &["甲乙", "甲乙"])
                .iter()
                .sum::<usize>(),
            2
        );
    }

    #[test]
    fn edits_rebuild_the_new_text() {
        for (old, new) in [
            ("", ""),
            ("", "新写的"),
            ("删掉的", ""),
            ("他今年十七岁，𠮷田。", "他今年十九岁了，𠮷野。"),
            ("cafe\u{301}好", "cafe好"),
            ("甲乙丙丁", "丁丙乙甲"),
        ] {
            let mut built = String::new();
            let mut at = 0;
            for edit in diff(old, new) {
                built += range(at, edit.old.start).slice(old).unwrap();
                built += edit.new.slice(new).unwrap();
                at = edit.old.end;
            }
            built += range(at, utf16_len(old)).slice(old).unwrap();
            assert_eq!(built, new);
        }
        assert_eq!(diff("他十七岁", "他十九岁"), [edit((2, 3), (2, 3))]);
        assert_eq!(diff("cafe\u{301}", "cafe"), [edit((3, 5), (3, 4))]);
    }

    #[test]
    fn positions_move_with_known_edits() {
        let insert = [Edit::replace(range(3, 3), "𠮷")];
        assert_eq!(carry(&insert, range(0, 3)), Some(range(0, 3)));
        assert_eq!(carry(&insert, range(3, 5)), Some(range(5, 7)));
        assert_eq!(carry(&insert, range(2, 4)), None);
        assert_eq!(carry(&insert, range(3, 3)), Some(range(5, 5)));
        let two = [edit((1, 3), (1, 1)), edit((6, 7), (4, 8))];
        assert_eq!(carry(&two, range(0, 1)), Some(range(0, 1)));
        assert_eq!(carry(&two, range(3, 6)), Some(range(1, 4)));
        assert_eq!(carry(&two, range(7, 9)), Some(range(8, 10)));
        assert_eq!(carry(&two, range(0, 9)), None);
        assert_eq!(carry(&[], range(4, 5)), Some(range(4, 5)));
    }

    #[test]
    fn repeats_make_the_neighbourhood_doubtful() {
        // 删的是哪一个“哈”说不清，三个都不能认。
        assert_eq!(
            doubtful_edits("笑：哈哈哈。", "笑：哈哈。"),
            [edit((2, 5), (2, 4))]
        );
        assert_eq!(
            doubtful_edits("他来了，他走了。", "他走了。"),
            [edit((0, 5), (0, 1))]
        );
        // 两处改动之间碰巧剩下一个“的”。
        assert_eq!(
            doubtful_edits("开头漂亮的花结尾", "开头高大的树结尾"),
            [edit((2, 6), (2, 6))]
        );
        assert_eq!(doubtful_edits("一样", "一样"), []);
    }
}
