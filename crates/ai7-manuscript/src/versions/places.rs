//! 正文整个换成另一个样子以后，原来的一处文字现在在哪里。
//!
//! 只拿两边的字逐段比，不猜。拆过、并过的几段接起来比，拆开以后写的批注才回得到整段里。

use std::{
    cell::OnceCell,
    collections::{BTreeSet, HashMap, HashSet},
    rc::Rc,
};

use ai7_protocol::ids::ParagraphId;
use ai7_text::{Edit, TextRange, carry, diff, utf16_len};

use super::order::Groups;
use crate::paragraphs::Paragraph;

/// 稿件里的一处。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Spot {
    pub paragraph: ParagraphId,
    pub start: u32,
    pub end: u32,
}

/// 一边的几段，文字接起来。
#[derive(Default)]
struct Side {
    paragraphs: Vec<(ParagraphId, TextRange)>,
    text: String,
    length: u32,
    /// 每个 UTF-16 码元从第几个字节起，最后一个是末尾。落在一个字中间的是 [`INSIDE`]。
    /// 一条标记要取好几回字，每回从头数的话，十万字的一段里标记一多就要等上几分钟。
    bytes: OnceCell<Vec<u32>>,
}

const INSIDE: u32 = u32::MAX;

impl Side {
    fn push(&mut self, one: &Paragraph) {
        let start = self.length;
        self.length += utf16_len(&one.text);
        self.text.push_str(&one.text);
        let range = TextRange::new(start, self.length);
        self.paragraphs.push((one.id, range));
    }

    /// 段里的位置换成接起来以后的。这一边没有这一段、或者位置超出去的，是空的。
    fn whole(&self, spot: Spot) -> Option<TextRange> {
        let mut all = self.paragraphs.iter();
        let (_, at) = all.find(|(id, _)| *id == spot.paragraph)?;
        let range = TextRange::new(at.start + spot.start, at.start + spot.end);
        (range.end <= at.end).then_some(range)
    }

    /// 反过来。跨了两段的不是一处，是空的。停在两段之间的空位置，先认 `prefer` 那一段。
    fn spot(&self, range: TextRange, prefer: ParagraphId) -> Option<Spot> {
        let inside =
            |at: &&(ParagraphId, TextRange)| at.1.start <= range.start && range.end <= at.1.end;
        let mut found = self.paragraphs.iter().filter(inside);
        let first = found.clone().next()?;
        let (paragraph, at) = found.find(|(id, _)| *id == prefer).unwrap_or(first);
        Some(Spot {
            paragraph: *paragraph,
            start: range.start - at.start,
            end: range.end - at.start,
        })
    }

    /// 这一片的字。超出去的、落在一个字中间的是空的。
    fn slice(&self, range: TextRange) -> Option<&str> {
        let bytes = self.bytes.get_or_init(|| {
            let mut bytes = Vec::with_capacity(self.length as usize + 1);
            for (at, one) in self.text.char_indices() {
                bytes.push(at as u32);
                bytes.extend((1..one.len_utf16()).map(|_| INSIDE));
            }
            bytes.push(self.text.len() as u32);
            bytes
        });
        let at = |unit: u32| bytes.get(unit as usize).filter(|at| **at != INSIDE);
        self.text
            .get(*at(range.start)? as usize..*at(range.end)? as usize)
    }

    /// 从这里起到末尾的字。
    fn behind(&self, start: u32) -> &str {
        let rest = self.slice(TextRange::new(start, self.length));
        rest.unwrap_or_default()
    }

    fn holds(&self, range: TextRange, quote: &str) -> bool {
        self.slice(range) == Some(quote)
    }

    /// 这几个字在哪几处，不重叠。
    fn all(&self, quote: &str) -> Vec<TextRange> {
        if quote.is_empty() {
            return Vec::new();
        }
        let length = utf16_len(quote);
        let (mut bytes, mut units) = (0, 0);
        let found = self.text.match_indices(quote).map(|(at, _)| {
            units += utf16_len(&self.text[bytes..at]);
            bytes = at;
            TextRange::new(units, units + length)
        });
        found.collect()
    }
}

/// 连在一起的几段，两边各是什么样子。
#[derive(Default)]
pub(super) struct Stretch {
    now: Side,
    then: Side,
    edits: OnceCell<Vec<Edit>>,
}

/// 认一处改上去的字时，连它后面几个字一起看。
const AFTER: usize = 8;

/// 从现在的稿件到换成的样子。
pub(super) struct Places {
    stretches: Vec<Stretch>,
    of: HashMap<ParagraphId, usize>,
    /// 曾经拆过并过的每一段，和同一伙里字变了的那几片。
    kin: HashMap<ParagraphId, Rc<Vec<usize>>>,
}

impl Places {
    /// `seams` 是拆过、并过的：哪两段曾经是一段。
    pub(super) fn new(
        now: &[Paragraph],
        then: &[Paragraph],
        seams: &[(ParagraphId, ParagraphId)],
    ) -> Self {
        let text = |all: &'_ [Paragraph]| -> HashMap<ParagraphId, usize> {
            let ids = all.iter().enumerate();
            ids.map(|(nth, one)| (one.id, nth)).collect()
        };
        let (old, new) = (text(now), text(then));
        let mut groups = Groups::new();
        // 两边都有的两段，以前拆过并过也不接起来，只是都留着：改上去的字可能在没有变的那一段里。
        let mut joined = HashSet::new();
        for (one, other) in seams {
            let both = |id| old.contains_key(id) && new.contains_key(id);
            if !(both(one) && both(other)) {
                groups.join(*one, *other);
            }
            joined.extend([*one, *other]);
        }
        let mut places = Self {
            stretches: Vec::new(),
            of: HashMap::new(),
            kin: HashMap::new(),
        };
        let mut nth_of: HashMap<ParagraphId, usize> = HashMap::new();
        let mut put = |one: &Paragraph, elsewhere: Option<&Paragraph>, from_now: bool| {
            let same = elsewhere.is_some_and(|elsewhere| elsewhere.text == one.text);
            if same && !joined.contains(&one.id) {
                return;
            }
            let nth = *nth_of.entry(groups.of(one.id)).or_insert_with(|| {
                places.stretches.push(Stretch::default());
                places.stretches.len() - 1
            });
            places.of.insert(one.id, nth);
            let stretch = &mut places.stretches[nth];
            if from_now {
                stretch.now.push(one);
            } else {
                stretch.then.push(one);
            }
        };
        for one in now {
            put(one, new.get(&one.id).map(|nth| &then[*nth]), true);
        }
        for one in then {
            put(one, old.get(&one.id).map(|nth| &now[*nth]), false);
        }
        places.kin = kin(seams, &places.of);
        places
    }

    /// 这一段连着的那几段。字没有变的段是空的：上面的位置都不用动。
    pub(super) fn around(&self, paragraph: ParagraphId) -> Option<&Stretch> {
        self.of.get(&paragraph).map(|nth| &self.stretches[*nth])
    }

    /// 曾经和这一段是一段的，字变了的那几片，先给它自己的。接受过的建议不跟着后来的拆并走，
    /// 改上去的字可能早就在另一段里了。
    pub(super) fn kin(&self, paragraph: ParagraphId) -> impl Iterator<Item = &Stretch> {
        let own = self.of.get(&paragraph).copied();
        let others = self.kin.get(&paragraph).cloned().unwrap_or_default();
        let others = (0..others.len()).map(move |at| others[at]);
        let all = own
            .into_iter()
            .chain(others.filter(move |nth| Some(*nth) != own));
        all.map(|nth| &self.stretches[nth])
    }

    /// 这一段的字，或者曾经和它是一段的字，变了没有。
    pub(super) fn near(&self, paragraph: ParagraphId) -> bool {
        self.of.contains_key(&paragraph) || self.kin.contains_key(&paragraph)
    }
}

fn kin(
    seams: &[(ParagraphId, ParagraphId)],
    of: &HashMap<ParagraphId, usize>,
) -> HashMap<ParagraphId, Rc<Vec<usize>>> {
    let mut groups = Groups::new();
    for (one, other) in seams {
        groups.join(*one, *other);
    }
    let mut members: HashMap<ParagraphId, BTreeSet<usize>> = HashMap::new();
    for (one, other) in seams {
        let changed = [one, other]
            .into_iter()
            .filter_map(|id| of.get(id).copied());
        members.entry(groups.of(*one)).or_default().extend(changed);
    }
    members.retain(|_, all| !all.is_empty());
    let shared: HashMap<_, _> = members
        .into_iter()
        .map(|(root, all)| (root, Rc::new(all.into_iter().collect::<Vec<_>>())))
        .collect();
    let mut kin = HashMap::new();
    for id in seams.iter().flat_map(|(one, other)| [*one, *other]) {
        if let Some(all) = shared.get(&groups.of(id)) {
            kin.insert(id, Rc::clone(all));
        }
    }
    kin
}

/// 照改动推过去，`range` 至少变成哪一片。挨着的插入也算在内。
fn hull(edits: impl Iterator<Item = (TextRange, TextRange)>, range: TextRange) -> TextRange {
    let (mut start, mut end) = (range.start, range.end);
    let within = |at: u32, old: TextRange| old.start <= at && at <= old.end;
    let point = range.is_empty();
    let moved = |at: u32, old: TextRange, new: TextRange| at - old.end + new.end;
    for (old, new) in edits {
        if old.start > range.end {
            break;
        }
        // 正好停在改动后面的开头、改动前面的末尾，没有碰到那处改动。
        if within(range.start, old) && (point || old.is_empty() || range.start < old.end) {
            start = new.start;
        } else if old.end <= range.start {
            start = moved(range.start, old, new);
        }
        if within(range.end, old) && (point || old.is_empty() || range.end > old.start) {
            end = new.end;
        } else if old.end <= range.end {
            end = moved(range.end, old, new);
        }
    }
    TextRange::new(start, end)
}

/// 碰到或者紧挨着。改动只记真不一样的那几个字，“秋夜”换成“秋夜里”，记下的是挨在后面的“里”。
fn beside(edit: TextRange, range: TextRange) -> bool {
    edit.start <= range.end && range.start <= edit.end
}

/// 一次处置和要换成的那个样子，哪个在前。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum When {
    Before,
    /// 版本的时间只到秒，同一秒里的分不出。
    SameSecond,
    After,
}

/// 一条接受过的建议：原来是哪几个字，换成了哪几个字，最后一次认得在哪里。
pub(super) struct Applied<'a> {
    pub quote: &'a str,
    pub text: &'a str,
    pub last: Spot,
    pub when: When,
    /// 换过以后，附近一处也没有改上去的字了。
    pub gone: bool,
    /// 改上去的字附近只有这一处，换过以后还有：多半是跟着段落挪了，不是退掉了。
    pub elsewhere: bool,
}

impl Applied<'_> {
    /// 这一片还是接受过的样子。原文包着改后的字的（删掉几个字的建议），看原文在不在。
    fn still(&self, there: &str) -> bool {
        there.contains(self.text) && !(self.quote.contains(self.text) && there.contains(self.quote))
    }
}

impl Stretch {
    fn edits(&self) -> &[Edit] {
        self.edits
            .get_or_init(|| diff(&self.now.text, &self.then.text))
    }

    fn forward(&self, range: TextRange) -> TextRange {
        hull(self.edits().iter().map(|edit| (edit.old, edit.new)), range)
    }

    fn backward(&self, range: TextRange) -> TextRange {
        hull(self.edits().iter().map(|edit| (edit.new, edit.old)), range)
    }

    /// 现在的这一处，换过以后换成了 `text`：是哪一处。附近没有这几个字的是空的。
    pub(super) fn turned(&self, last: Spot, text: &str) -> Option<Spot> {
        let there = self.forward(self.now.whole(last)?);
        if text.is_empty() {
            let at = TextRange::new(there.start, there.start);
            return self.then.spot(at, last.paragraph);
        }
        let near = self.then.all(text).into_iter();
        let found = near
            .filter(|one| beside(*one, there))
            .min_by_key(|one| one.start.abs_diff(there.start))?;
        self.then.spot(found, last.paragraph)
    }

    /// 现在的一处原文，换过以后在哪里。`placed` 为假的，现在就对不上，看是不是换过以后又有了。
    /// 说不清是哪一处的是空的。
    pub(super) fn follow(&self, last: Spot, placed: bool, quote: &str) -> Option<Spot> {
        let now = self.now.whole(last);
        if placed
            && let Some(now) = now
            && let Some(there) = carry(self.edits(), now)
            && self.then.holds(there, quote)
        {
            return self.then.spot(there, last.paragraph);
        }
        // 停用过的段加回来了，还在原处。
        if now.is_none()
            && let Some(there) = self.then.whole(last)
            && self.then.holds(there, quote)
        {
            return Some(last);
        }
        let mut back = self
            .back(quote)
            .filter(|there| !placed || now.is_none_or(|now| beside(self.backward(*there), now)));
        let only = back.next()?;
        if back.next().is_some() {
            return None;
        }
        self.then.spot(only, last.paragraph)
    }

    /// 换过以后才有的那几处：和改动沾边的。
    fn back(&self, quote: &str) -> impl Iterator<Item = TextRange> {
        self.then.all(quote).into_iter().filter(|there| {
            let mut edits = self.edits().iter();
            edits.any(|edit| {
                edit.new.start < there.end && there.start < edit.new.end
                    || edit.new.is_empty()
                        && there.start < edit.new.start
                        && edit.new.end < there.end
            })
        })
    }

    /// 几处里挑一处：先挑 `taken` 里没有的，再挑离原处近的。
    fn pick(
        &self,
        found: impl Iterator<Item = TextRange>,
        last: Spot,
        taken: &[Spot],
    ) -> Option<Spot> {
        let at = self.now.whole(last).map_or(0, |now| now.start);
        found
            .filter_map(|there| {
                let spot = self.then.spot(there, last.paragraph)?;
                let far = self.backward(there).start.abs_diff(at);
                Some(((taken.contains(&spot), far), spot))
            })
            .min_by_key(|(order, _)| *order)
            .map(|(_, spot)| spot)
    }

    /// 原来的字回来了、现在没有的那一处。
    pub(super) fn nearest(&self, quote: &str, last: Spot, taken: &[Spot]) -> Option<Spot> {
        let gone = |there: &TextRange| {
            let from = self.now.slice(self.backward(*there));
            !from.unwrap_or_default().contains(quote)
        };
        self.pick(self.back(quote).filter(gone), last, taken)
    }

    /// 原文在这一片里的哪几处。加字的建议没有原文，就是这一片的开头。
    fn within(&self, quote: &str, area: TextRange) -> Vec<TextRange> {
        if quote.is_empty() {
            return vec![TextRange::new(area.start, area.start)];
        }
        let mut found = self.then.all(quote);
        found.retain(|there| area.start <= there.start && there.end <= area.end);
        found
    }

    /// 现在的一处 `here` 是改上去的字：它退掉没有，退掉了的话原来的字可能在哪几处。
    fn reverted(&self, one: &Applied<'_>, here: TextRange) -> Option<Vec<TextRange>> {
        if !self.edits().iter().any(|edit| beside(edit.old, here)) {
            return None;
        }
        let area = self.forward(here);
        // 旁边有一样的字时，只看这一片里有没有那几个字会看错：“秋夜里里走着”退成“秋夜里走着”，
        // “秋夜里”还在，却已经不是改上去的那个。所以连着后面的字一起看。
        let behind = self.now.behind(here.end);
        let near: String = behind.chars().take(AFTER).collect();
        let there = self.then.behind(area.start);
        let reads = |words: &str| {
            there.strip_prefix(words).is_some_and(|rest| {
                if near.len() == behind.len() {
                    rest == near
                } else {
                    rest.starts_with(&near)
                }
            })
        };
        if reads(one.quote) && !reads(one.text) {
            let end = area.start + utf16_len(one.quote);
            return Some(vec![TextRange::new(area.start, end)]);
        }
        if one.elsewhere {
            return None;
        }
        let words = self.then.slice(area).unwrap_or_default();
        (!reads(one.text) && !one.still(words)).then(|| self.within(one.quote, area))
    }

    /// 这几个字，现在有几处，换过以后有几处。
    pub(super) fn counts(&self, words: &str) -> (usize, usize) {
        let count = |side: &Side| side.text.matches(words).count();
        (count(&self.now), count(&self.then))
    }

    /// 两边的字、或者从哪里断开，是不是不一样。
    pub(super) fn changed(&self) -> bool {
        self.now.text != self.then.text || self.now.paragraphs != self.then.paragraphs
    }

    /// 现在有没有这几个字。
    pub(super) fn had(&self, words: &str) -> bool {
        self.now.text.contains(words)
    }

    /// 换过以后有没有这几个字。
    pub(super) fn has(&self, words: &str) -> bool {
        self.then.text.contains(words)
    }

    /// 接受过的字是不是退掉了。没有退是空的；退了的，原来的字现在在哪里，找不到又是空的。
    ///
    /// 位置是接受那一刻的，之后别处改过字就不准了，所以先看原处，再看附近有没有这样的一处改动。
    pub(super) fn taken_back(&self, one: &Applied<'_>, taken: &[Spot]) -> Option<Option<Spot>> {
        let here = self.now.whole(Spot {
            end: one.last.start + utf16_len(one.text),
            ..one.last
        });
        if let Some(here) = here.filter(|here| self.now.holds(*here, one.text)) {
            if let Some(found) = self.reverted(one, here) {
                let back = !one.quote.is_empty() && !found.is_empty();
                if one.when != When::Before || back {
                    return Some(self.pick(found.into_iter(), one.last, taken));
                }
            } else if one.when == When::SameSecond && !one.text.is_empty() {
                return None;
            }
        }
        if one.when == When::Before {
            return None;
        }
        let all = self.now.all(one.text).into_iter();
        let elsewhere: Vec<_> = all.filter_map(|here| self.reverted(one, here)).collect();
        // 原来的字没有回来，改上去的字却没有了：那时候还没有写到这里。
        let gone = !elsewhere.is_empty();
        let back = self
            .pick(elsewhere.into_iter().flatten(), one.last, taken)
            // 改上去的字编辑后来又改过，或者本来就是删掉几个字的，只能看原来的字回来没有。
            .or_else(|| one.gone.then(|| self.nearest(one.quote, one.last, taken))?);
        (back.is_some() || gone).then_some(back)
    }

    /// 编辑自己把这几个字改掉过，现在又回来了，在哪里。空的是没有这样的事。
    pub(super) fn retyped(&self, quote: &str, last: Spot, taken: &[Spot]) -> Option<Spot> {
        let now = self.now.whole(last);
        if now.is_some_and(|now| self.now.holds(now, quote)) {
            return None;
        }
        self.nearest(quote, last, taken)
    }
}
