//! 太长的段落在软回车或句子末尾切开，记下是第几截、从哪里起，导出时并回一段。

use std::collections::HashSet;

use ai7_text::{clusters, sentences, utf16_len};

use crate::model::{Anchor, Laid};

/// 一段最多多少个 UTF-16 码元。初值：远小于现有模型一次读得下的量。
pub(super) const MAX_PARAGRAPH: u32 = 8000;

/// 按 UTF-16 位置取一截。落在代理对中间的往后靠。
pub(super) fn slice(text: &str, start: u32, end: u32) -> &str {
    let byte = |text: &str, at: u32| {
        let mut units = 0;
        let found = text.char_indices().find(|(_, one)| {
            let here = units >= at;
            units += one.len_utf16() as u32;
            here
        });
        found.map_or(text.len(), |(byte, _)| byte)
    };
    let text = &text[byte(text, start)..];
    &text[..byte(text, end.saturating_sub(start))]
}

/// 每一截的起止。切在软回车上的，那个回车不归哪一截。`keep` 是不想切开的几处。
fn cuts(text: &str, keep: &[(u32, u32)]) -> Vec<(u32, u32)> {
    let length = utf16_len(text);
    if length <= MAX_PARAGRAPH {
        return vec![(0, length)];
    }
    // 三样候选：软回车（切掉它）、句末、整字之间。
    let mut breaks = Vec::new();
    let mut at = 0;
    for one in text.chars() {
        if one == '\n' {
            breaks.push((at, at + 1));
        }
        at += one.len_utf16() as u32;
    }
    let ends: Vec<_> = sentences(text).iter().map(|one| one.end).collect();
    let letters: Vec<_> = clusters(text).map(|one| one.end).collect();
    let inside = |at: u32| keep.iter().any(|&(start, end)| start < at && at < end);
    let covered = |at: u32| keep.iter().any(|&(start, end)| start <= at && at < end);

    let mut all = Vec::new();
    let mut start = 0;
    while length - start > MAX_PARAGRAPH {
        let limit = start + MAX_PARAGRAPH;
        let fits = |at: u32| at > start && !inside(at);
        let last = |ends: &[u32]| {
            let upto = ends.partition_point(|&end| end <= limit);
            let near = ends[..upto].iter().rev().take_while(|&&end| end > start);
            near.copied().find(|&end| fits(end))
        };
        let upto = breaks.partition_point(|one| one.0 <= limit);
        let returned = breaks[..upto]
            .iter()
            .rev()
            .take_while(|one| one.0 > start)
            // 这个回车本身被删掉的，不能从它这里切，不然这处删除没有地方记。
            .find(|one| fits(one.0) && !covered(one.0))
            .copied();
        let (end, next) = returned
            .or_else(|| last(&ends).map(|end| (end, end)))
            .or_else(|| last(&letters).map(|end| (end, end)))
            // 一个“字”比上限还长，只能硬切。
            .unwrap_or((limit, limit));
        all.push((start, end));
        start = next;
    }
    all.push((start, length));
    all
}

/// 一段切成几段。锚点跟着它所在的那一截。
pub(super) fn split(laid: Laid, keep: &[(u32, u32)]) -> Vec<Laid> {
    let cuts = cuts(&laid.text, keep);
    if cuts.len() == 1 {
        return vec![laid];
    }
    // 各截按先后，从头往后找，只走一遍。
    let mut rest = &*laid.text;
    let mut passed = 0;
    let mut take = |upto: u32| {
        let cut = slice(rest, 0, upto - passed);
        passed = upto;
        rest = &rest[cut.len()..];
        cut.to_string()
    };
    let mut pieces: Vec<Laid> = cuts
        .iter()
        .enumerate()
        .map(|(nth, &(start, end))| {
            let mut place = laid.place;
            place.piece = nth as u32 + 1;
            place.starts_at = start;
            Laid {
                part: laid.part,
                place,
                from: laid.from.clone(),
                level: laid.level,
                cell: laid.cell,
                text: {
                    take(start);
                    take(end)
                },
                anchors: Vec::new(),
            }
        })
        .collect();
    // 正好在切口上的：开头的记号跟后一截，注号、图片和收尾的记号留在前一截。
    // 在切口上开了又合的一对（连同夹在里面的）整个留在前一截，不然收尾跑到开头前面去。
    let mut on = vec![false; laid.anchors.len()];
    let mut closed = HashSet::new();
    let (mut fields, mut here) = (0, None);
    for (nth, (at, anchor)) in laid.anchors.iter().enumerate().rev() {
        if here != Some(*at) {
            closed.clear();
            (fields, here) = (0, Some(*at));
        }
        on[nth] = match anchor {
            Anchor::FieldEnd => {
                fields += 1;
                false
            }
            Anchor::BookmarkEnd { source } => {
                closed.insert((false, source.clone()));
                false
            }
            Anchor::CommentEnd(one) => {
                closed.insert((true, one.to_string()));
                false
            }
            Anchor::FieldStart if fields > 0 => {
                fields -= 1;
                false
            }
            Anchor::FieldStart => true,
            Anchor::BookmarkStart { source } => !closed.contains(&(false, source.clone())),
            Anchor::CommentStart(one) => !closed.contains(&(true, one.to_string())),
            _ => false,
        };
    }
    for ((at, anchor), on) in laid.anchors.into_iter().zip(on) {
        let nth = cuts.partition_point(|cut| cut.1 < at || (on && cut.1 == at));
        let nth = nth.min(cuts.len() - 1);
        let within = at.saturating_sub(cuts[nth].0);
        pieces[nth].anchors.push((within, anchor));
    }
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn soft_returns_come_first_and_nothing_else_is_lost() {
        let text = format!("{}\n{}", "甲。".repeat(3000), "乙。".repeat(3000));
        assert_eq!(cuts(&text, &[]), [(0, 6000), (6001, 12_001)]);
        // 一个句号也没有的，切在整字之间。
        let text = "𠮷".repeat(9000);
        let cuts = cuts(&text, &[(7999, 8001)]);
        assert_eq!(cuts, [(0, 7998), (7998, 15_998), (15_998, 18_000)]);
        assert_eq!(slice("a𠮷b", 1, 3), "𠮷");
    }
}
