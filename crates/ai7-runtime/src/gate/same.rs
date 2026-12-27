//! 以前问过的地方，和这一次问的是不是同一处。
//!
//! 稿件一改，两把键都变，旧结论只能按“问的是哪件事”去找；同一件事问过好多处，这里说哪一份才是这一处的。

use std::collections::{HashMap, HashSet};

use ai7_protocol::{
    ids::ParagraphId,
    work::order::{Span, WorkKind},
};

use super::places::{Para, Ranges, expand, join, minus, size};

/// 问过的一处：当时那几段的样子，和问了其中哪些字。
#[derive(Debug, Clone, Copy)]
pub struct Asked<'a> {
    /// 按先后。只有问到的那几段也行，当中不能少。
    pub paras: &'a [Para],
    pub spans: &'a [Span],
}

/// 展开好的一处。要和好多处比的，只展开一次。
#[derive(Debug)]
pub struct Place {
    asked: HashMap<ParagraphId, (Para, Ranges)>,
    here: HashSet<ParagraphId>,
}

impl Place {
    /// 指不准的没有。
    pub fn of(asked: Asked<'_>) -> Option<Self> {
        let pieces = expand(asked.paras, asked.spans).ok()?;
        let piece = |(at, ranges): (usize, Ranges)| {
            let para = asked.paras[at];
            (para.id, (para, ranges))
        };
        Some(Self {
            asked: pieces.into_iter().map(piece).collect(),
            here: asked.paras.iter().map(|one| one.id).collect(),
        })
    }

    /// 有没有 `before` 那一次没问到的段。
    pub fn goes_beyond(&self, before: &Self) -> bool {
        self.asked.keys().any(|id| !before.asked.contains_key(id))
    }
}

/// `before` 那一次问的，是不是 `now` 这一处：这一次问的每一段，那一次都问过，后来才插进来的除外。是的话，交回
/// 有没有这样插进来的段。`had` 说那时候稿件里有没有这一段，只拿那一次没有问到的来问。
///
/// - 没有改过的段落，看问的是不是那几个字：同一段里先后改写两句，是两处。
/// - 改过的段落，字的位置对不上了：那一次整段都问过的才算。
/// - 只问改过的那几段，不算同一处：整章的旧结论“只有小改，照用”，拿来顶替，改过的那几段就永远没有人查。
/// - 选中一处来改写、来提问的，多选几个字、少选几个字都是另一处。
pub fn same_place(
    work: WorkKind,
    now: &Place,
    before: &Place,
    had: impl Fn(&ParagraphId) -> bool,
) -> Option<bool> {
    if now.asked.is_empty() {
        return before.asked.is_empty().then_some(false);
    }
    let selected = matches!(work, WorkKind::RewriteSelection | WorkKind::Ask);
    let mut inserted = false;
    let mut unchanged = false;
    for (id, (para, ranges)) in &now.asked {
        let Some((was, read)) = before.asked.get(id) else {
            if selected || had(id) {
                return None;
            }
            inserted = true;
            continue;
        };
        if was.text == para.text {
            unchanged = true;
            if size(&minus(ranges, read)) > 0 || (selected && ranges != read) {
                return None;
            }
        } else if !whole(was, read) || (selected && !whole(para, ranges)) {
            return None;
        }
    }
    let left_out = |id: &ParagraphId| now.here.contains(id) && !now.asked.contains_key(id);
    if (selected || !unchanged) && before.asked.keys().any(left_out) {
        return None;
    }
    Some(inserted)
}

/// 两次问的有没有沾着。没有改过的段落按字比，改过的整段都算沾着；都不读正文的也算。
pub fn overlaps(now: &Place, before: &Place) -> bool {
    if now.asked.is_empty() && before.asked.is_empty() {
        return true;
    }
    // 从问得少的那一头数。
    let (few, many) = if now.asked.len() <= before.asked.len() {
        (now, before)
    } else {
        (before, now)
    };
    few.asked.iter().any(|(id, (para, ranges))| {
        many.asked.get(id).is_some_and(|(other, read)| {
            other.text != para.text || para.len == 0 || size(&minus(ranges, read)) < size(ranges)
        })
    })
}

/// 问过的几处里，只留下这几段的。
pub fn only_in(asked: Asked<'_>, paragraphs: &HashSet<ParagraphId>) -> Vec<Span> {
    let mut pieces = expand(asked.paras, asked.spans).unwrap_or_default();
    pieces.retain(|(at, _)| paragraphs.contains(&asked.paras[*at].id));
    join(asked.paras, &pieces)
}

/// 问到的是哪几段，按先后。
pub fn paragraphs_in(asked: Asked<'_>) -> Vec<Para> {
    let pieces = expand(asked.paras, asked.spans).unwrap_or_default();
    pieces.iter().map(|(at, _)| asked.paras[*at]).collect()
}

fn whole(para: &Para, ranges: &Ranges) -> bool {
    size(ranges) == u64::from(para.len)
}
