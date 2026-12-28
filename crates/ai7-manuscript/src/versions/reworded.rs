//! 恢复退掉的一处接受，之后又改判了：那几个字照后来的处置，不照恢复以前。
//!
//! 做法是先把“恢复以前”那个样子里的这几处换好，再拿它去返回。这一段别的字照样退回去。

use std::collections::HashMap;

use ai7_protocol::{
    error::ServiceError,
    ids::{MarkId, ParagraphId},
    ops::manuscript::{Anchor, Anchored},
};
use ai7_text::{TextRange, utf16_len};

use super::{
    places::Spot,
    written::{Where, Written},
};
use crate::{edit::end_of, paragraphs::Paragraph, record::corrupt};

/// 恢复以前写进稿件的一条，要换成别的字。
pub(super) struct Reworded {
    pub mark: MarkId,
    /// 那几个字在哪里，见 [`Written`]。
    pub at: Where,
    pub words: String,
    pub text: String,
    /// 换成的就是原文。
    pub back: bool,
    /// 原文还在稿面上时的那一处。找不到的是空的。
    pub quoted: Option<Quoted>,
    /// 后来定的字现在在另外哪一段里。就在这一段、或者哪里都没有的是空的。
    pub elsewhere: Option<ParagraphId>,
}

/// 一处字，和碰到它的锚点。
pub(super) struct Quoted {
    range: TextRange,
    anchors: Vec<Anchor>,
}

impl Quoted {
    pub(super) fn new(one: &Paragraph, spot: Spot) -> Result<Self, ServiceError> {
        let range = TextRange::new(spot.start, spot.end);
        let mut anchors = one.anchors()?;
        anchors.retain(|anchor| touches(anchor, range));
        Ok(Self { range, anchors })
    }
}

/// 要换的各处。
#[derive(Default)]
pub(super) struct Rewordings {
    asked: Vec<Reworded>,
    /// 恢复以前，写进稿件的字各在哪里；换过以后各在哪里。
    kept: Written,
    then: Written,
    /// 每一段里依次换掉的是哪一处，换成了多长。
    done: HashMap<ParagraphId, Vec<(Spot, u32)>>,
    /// 退不掉的，和它们在哪几段里。
    stuck: HashMap<MarkId, Vec<ParagraphId>>,
}

impl Rewordings {
    pub(super) fn new(mut kept: Written, asked: Vec<Reworded>) -> Self {
        for one in &asked {
            kept.put(one.mark, &one.words, one.at.clone());
        }
        Self {
            asked,
            kept,
            ..Self::default()
        }
    }

    /// 后来定的字在另外一段里、那一段留着，这一段又退了回去的，这里的只去掉，不然同一条建议的字要出现两份。
    /// 交回是哪几条，字留在哪一段。
    pub(super) fn leave(
        &mut self,
        stays: impl Fn(ParagraphId) -> bool,
        back: impl Fn(ParagraphId) -> bool,
    ) -> HashMap<MarkId, ParagraphId> {
        let mut left = HashMap::new();
        for one in &mut self.asked {
            let there = one.elsewhere.filter(|there| stays(*there));
            if let Some(there) = there.filter(|_| one.at.paragraphs().iter().copied().any(&back)) {
                one.text.clear();
                one.back = false;
                left.insert(one.mark, there);
            }
        }
        left
    }

    /// 把恢复以前的样子里的这几处换掉。
    ///
    /// 后一条建议改到了前一条写进去的字的，倒着一条一条退：后一条退掉了，前一条的字才又完整。后一条不退的，
    /// 前一条也退不了。
    pub(super) fn apply(&mut self, before: &mut [Paragraph]) -> Result<(), ServiceError> {
        self.then = self.kept.clone();
        self.done.clear();
        let nth = before.iter().enumerate();
        let nth: HashMap<_, _> = nth.map(|(nth, one)| (one.id, nth)).collect();
        let mut waiting: Vec<&Reworded> = self.asked.iter().collect();
        waiting.retain(|one| one.words != one.text);
        loop {
            let count = waiting.len();
            let mut left = Vec::new();
            for one in waiting {
                let Some(spot) = self.then.reword(one.mark, &one.text) else {
                    left.push(one);
                    continue;
                };
                let there = *nth.get(&spot.paragraph).ok_or_else(corrupt)?;
                reword(&mut before[there], spot, one)?;
                let done = self.done.entry(spot.paragraph).or_default();
                done.push((spot, utf16_len(&one.text)));
            }
            waiting = left;
            if waiting.is_empty() || waiting.len() == count {
                break;
            }
        }
        let stuck = waiting.into_iter();
        self.stuck = stuck
            .map(|one| (one.mark, one.at.paragraphs().to_vec()))
            .collect();
        Ok(())
    }

    /// 恢复以前的一处，换过以后在哪里。碰到换掉的字的是空的。
    pub(super) fn shifted(&self, spot: Spot) -> Option<Spot> {
        let mut shifted = spot;
        for (at, length) in self.done.get(&spot.paragraph).into_iter().flatten() {
            if at.end <= shifted.start {
                let to = |one: u32| one - at.end + at.start + length;
                shifted.start = to(shifted.start);
                shifted.end = to(shifted.end);
            } else if at.start < shifted.end {
                return None;
            }
        }
        Some(shifted)
    }

    /// 写进稿件的字，换过以后各在哪里。换成了原文的，是原文在哪里。
    pub(super) fn places(&self) -> &Written {
        &self.then
    }

    /// 换掉了的，在哪一段。
    pub(super) fn reworded(&self, mark: MarkId) -> Option<ParagraphId> {
        let one = self.asked.iter().find(|one| one.mark == mark)?;
        let changed = one.words != one.text && !self.stuck.contains_key(&mark);
        one.at.paragraphs().first().copied().filter(|_| changed)
    }

    /// 退不掉的，在哪几段里。
    pub(super) fn stuck(&self, mark: MarkId) -> &[ParagraphId] {
        self.stuck.get(&mark).map_or(&[], Vec::as_slice)
    }
}

/// 盖到哪里为止。只停在一处的，就是那一处。
fn end(anchor: &Anchor) -> u32 {
    end_of(&mut anchor.what.clone()).map_or(anchor.at, |end| *end)
}

fn touches(anchor: &Anchor, range: TextRange) -> bool {
    anchor.at <= range.end && range.start <= end(anchor)
}

/// 除了位置以外是什么。看不见的字、域没有自己的号，同一种的只好看是第几个。
fn kind(anchor: &Anchor) -> Anchored {
    let mut what = anchor.what.clone();
    if let Some(end) = end_of(&mut what) {
        *end = 0;
    }
    what
}

/// 换掉一处的字，锚点跟着走。
///
/// 接受时夹在原文里的都靠到了改上去的字后面（见 `edit`），看不见的几个字也缩成了一点。换回原文的，照原文还在
/// 时的样子放回去；换成别的字的，仍旧靠在后面。
fn reword(one: &mut Paragraph, at: Spot, change: &Reworded) -> Result<(), ServiceError> {
    let old = TextRange::new(at.start, at.end);
    let front = TextRange::new(0, old.start);
    let bytes = |range: TextRange| range.slice(&one.text).map(str::len).map_err(|_| corrupt());
    let (start, length) = (bytes(front)?, bytes(old)?);
    one.text.replace_range(start..start + length, &change.text);
    let anchors = one.anchors()?;
    let quoted = change.quoted.as_ref();
    let theirs = quoted.map_or(&[][..], |quoted| &quoted.anchors);
    if anchors.is_empty() && theirs.is_empty() {
        return Ok(());
    }
    let new_end = old.start + utf16_len(&change.text);
    let to = |at: u32| match at {
        at if at <= old.start => at,
        at => at.max(old.end) - old.end + new_end,
    };
    // 原文还在时停在 `there` 的，换过以后停在哪里。
    let place = |at: u32, there: u32| {
        let quote = quoted.expect("对上了才有").range;
        let inside = quote.start <= there && there <= quote.end;
        if !inside || at < old.start || at > old.end {
            to(at)
        } else if change.back {
            old.start + there - quote.start
        } else if old.is_empty() && there > quote.start {
            // 改成了空的，前后分不出来，看原来是不是停在原文开头。
            new_end
        } else {
            to(at)
        }
    };
    let near: Vec<&Anchor> = anchors.iter().filter(|one| touches(one, old)).collect();
    // 同一种的，从两头伸出去没有都一样，才是一个对一个。
    let pairs = |what: &Anchored| -> Option<Vec<(&Anchor, &Anchor)>> {
        let quote = quoted?.range;
        let ours = near.iter().copied().filter(|one| kind(one) == *what);
        let theirs = theirs.iter().filter(|one| kind(one) == *what);
        let sticks = |one: &Anchor, range: TextRange| (one.at < range.start, end(one) > range.end);
        let alike = ours.clone().count() == theirs.clone().count();
        let pairs: Vec<_> = ours.zip(theirs).collect();
        let mut each = pairs.iter();
        let alike = alike && each.all(|(one, there)| sticks(one, old) == sticks(there, quote));
        alike.then_some(pairs)
    };
    // 这几种看不见的字，两边对不上。
    let mut torn: Vec<Anchored> = Vec::new();
    let mut found = Vec::with_capacity(anchors.len());
    for anchor in &anchors {
        let what = kind(anchor);
        let mut moved = anchor.clone();
        let (at, stop) = (anchor.at, end(anchor));
        let mut there = None;
        if touches(anchor, old) {
            if let Some(pairs) = pairs(&what) {
                let mut pairs = pairs.into_iter();
                there = pairs.find(|(one, _)| std::ptr::eq(*one, anchor));
            } else if change.back && quoted.is_some() && matches!(what, Anchored::Hidden { .. }) {
                // 只留这一处以外的两头，这一处照原文那时的。
                for (from, to_) in [(at, stop.min(old.start)), (at.max(old.end), stop)] {
                    if from < to_ {
                        found.push(covering(&what, to(from), to(to_)));
                    }
                }
                torn.push(what);
                continue;
            }
        }
        let there = there.map(|(_, there)| there);
        moved.at = there.map_or_else(|| to(at), |there| place(at, there.at));
        if let Some(last) = end_of(&mut moved.what) {
            *last = there.map_or_else(|| to(stop), |there| place(stop, end(there)));
        }
        found.push(moved);
    }
    if let Some(quoted) = quoted.filter(|_| change.back) {
        let quote = quoted.range;
        for one in theirs {
            let what = kind(one);
            let missing = torn.contains(&what) || near.iter().all(|one| kind(one) != what);
            let (from, to) = (one.at.max(quote.start), end(one).min(quote.end));
            if matches!(what, Anchored::Hidden { .. }) && missing && from < to {
                let at = |there: u32| old.start + there - quote.start;
                found.push(covering(&what, at(from), at(to)));
            }
        }
    }
    found.sort_by_key(|anchor| anchor.at);
    one.set_anchors(&found)
}

/// 盖着这一截的。
fn covering(what: &Anchored, at: u32, end: u32) -> Anchor {
    let mut what = what.clone();
    if let Some(last) = end_of(&mut what) {
        *last = end;
    }
    Anchor { at, what }
}
