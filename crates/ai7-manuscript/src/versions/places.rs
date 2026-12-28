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
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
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
    units: OnceCell<Vec<u16>>,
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

    /// 两个字中间是哪一段的哪里。正好在两段之间的，这一处在 `from` 那一边也在两段之间才认 `prefer`
    /// 那一段；那一边是连着的，说不清该算哪一段。
    fn gap(&self, at: u32, prefer: ParagraphId, from: (&Self, u32)) -> Option<Spot> {
        let point = TextRange::new(at, at);
        (self.touching(at) == 1 || from.0.touching(from.1) > 1).then(|| self.spot(point, prefer))?
    }

    /// 有几段挨着这一处。
    fn touching(&self, at: u32) -> usize {
        let these = self.paragraphs.iter();
        these
            .filter(|(_, one)| one.start <= at && at <= one.end)
            .count()
    }

    fn units(&self) -> &[u16] {
        self.units
            .get_or_init(|| self.text.encode_utf16().collect())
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
pub(super) struct Places<'a> {
    /// 换成的样子，全书。
    then: &'a [Paragraph],
    stretches: Vec<Stretch>,
    of: HashMap<ParagraphId, usize>,
    /// 曾经拆过并过的每一段，和同一伙里字变了的那几片。
    kin: HashMap<ParagraphId, Rc<Vec<usize>>>,
}

impl<'a> Places<'a> {
    /// `seams` 是拆过、并过的：哪两段曾经是一段。
    pub(super) fn new(
        now: &[Paragraph],
        then: &'a [Paragraph],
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
            then,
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

    /// 这几个字现在稿面上有，换过以后全书一处也没有了。
    pub(super) fn vanished(&self, words: &str) -> bool {
        // 没有变的段两边一样。先看变了的，多半到这里就知道了，不用翻全书。
        let changed = || self.stretches.iter();
        changed().any(|one| one.had(words))
            && !changed().any(|one| one.has(words))
            && !self.then.iter().any(|one| one.text.contains(words))
    }

    /// 现在的这一处，连着两边一个字也没有变，换过以后在哪里。碰到、挨着改动的说不清，是空的。
    pub(super) fn stays(&self, spot: Spot) -> Option<Spot> {
        let Some(around) = self.around(spot.paragraph) else {
            return Some(spot);
        };
        let here = around.now.whole(spot)?;
        match around.region(here) {
            Some(_) => None,
            None => around
                .then
                .spot(carry(around.edits(), here)?, spot.paragraph),
        }
    }

    /// 换过以后，这几个字全书在哪几处。
    pub(super) fn all(&self, words: &str) -> Vec<Spot> {
        let all = self.then.iter().flat_map(|one| {
            let found = one.text.match_indices(words);
            found.map(|(at, _)| {
                let start = utf16_len(&one.text[..at]);
                Spot {
                    paragraph: one.id,
                    start,
                    end: start + utf16_len(words),
                }
            })
        });
        all.collect()
    }

    /// 换过以后，头一处多了这几个字的，在哪一段。
    pub(super) fn grown(&self, words: &str) -> Option<ParagraphId> {
        let mut all = self.stretches.iter().filter(|one| {
            let (now, then) = one.counts(words);
            now < then
        });
        let there = all.next()?;
        let first = *there.then.all(words).first()?;
        let home = there.then.paragraphs.first()?.0;
        there.then.spot(first, home).map(|one| one.paragraph)
    }

    /// 换过以后，这一处正好是这几个字。
    pub(super) fn reads(&self, spot: Spot, words: &str) -> bool {
        let there = self.then.iter().find(|one| one.id == spot.paragraph);
        let there = there.map(|one| TextRange::new(spot.start, spot.end).slice(&one.text));
        there.is_some_and(|there| there == Ok(words))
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

/// 删掉、加上的几个字和旁边重复时，往前往后各挪几个单位也说得通。换掉字的挪不动。
///
/// `[from, to]` 是两边的字，`nth` 是第几处改动。
fn slack(edits: &[Edit], nth: usize, [from, to]: [&[u16]; 2]) -> (u32, u32) {
    let edit = edits[nth];
    let (units, span) = match (edit.old.is_empty(), edit.new.is_empty()) {
        (false, true) => (from, edit.old),
        (true, false) => (to, edit.new),
        _ => return (0, 0),
    };
    let floor = nth.checked_sub(1).map_or(0, |nth| edits[nth].old.end);
    let ceiling = edits
        .get(nth + 1)
        .map_or(from.len() as u32, |next| next.old.start);
    let (start, end) = (span.start as usize, span.end as usize);
    let left = (0..(edit.old.start - floor) as usize)
        .take_while(|by| units[start - 1 - by] == units[end - 1 - by]);
    let right = (0..(ceiling - edit.old.end) as usize)
        .take_while(|by| units[start + by] == units[end + by]);
    // 不停在一个字的两半中间。
    let half = |at: usize| {
        units
            .get(at)
            .is_some_and(|one| (0xdc00..0xe000).contains(one))
    };
    let (left, right) = (left.count(), right.count());
    (
        (left - usize::from(half(start - left))) as u32,
        (right - usize::from(half(end + right))) as u32,
    )
}

/// 一边的两个字中间，在另一边是哪里。那里整个换掉了、正好加了字的，还有改动挪几个字也说得通、挪了
/// 又不是同一处的，说不清，是空的。
fn gap(edits: &[Edit], both: [&[u16]; 2], at: u32) -> Option<u32> {
    let mut found = at;
    let mut sure = None;
    for (nth, edit) in edits.iter().enumerate() {
        let (left, right) = slack(edits, nth, both);
        if edit.old.end + right < at {
            found = at - edit.old.end + edit.new.end;
            continue;
        }
        if at < edit.old.start - left {
            break;
        }
        let (old, new) = (edit.old.end - edit.old.start, edit.new.end - edit.new.start);
        for by in 0..=left + right {
            let (start, base) = (edit.old.start - left + by, edit.new.start - left + by);
            let there = match at.checked_sub(start) {
                None => at + base - start,
                Some(0) if old > 0 => base,
                Some(past) if past >= old && past > 0 => base + new + past - old,
                _ => return None,
            };
            if *sure.get_or_insert(there) != there {
                return None;
            }
        }
    }
    Some(sure.unwrap_or(found))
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

/// 只加字的建议接受过，稿面换过以后，加上的那几个字怎么样了。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Added {
    /// 还在，仍算接受过。里面是现在在哪里，说不清的是空的。
    Still(Option<Spot>),
    /// 没有了，要转回待处置。里面是当初加字的地方，放不准的是空的。
    Gone(Option<Spot>),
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

/// 在 `end` 结束的几个字。
fn back(end: u32, length: u32) -> TextRange {
    TextRange::new(end - length, end)
}

/// 要一起看的一片：和一处挨着的改动全算在内，两头以外的字没有变。
struct Region<'a> {
    /// 从现在的哪里起。
    from: u32,
    /// 那一处前面、后面的字。
    left: &'a str,
    right: &'a str,
    /// 换过以后，整片是哪些字，从哪里起。
    there: &'a str,
    start: u32,
}

impl Region<'_> {
    /// 去掉那一处的字，剩下的。
    fn rest(&self) -> String {
        format!("{}{}", self.left, self.right)
    }

    /// 换过以后这一片里的 `words`，比去掉那一处以后剩下的还多：不是旁边本来就有的。
    fn more(&self, words: &str) -> bool {
        self.there.matches(words).count() > self.rest().matches(words).count()
    }

    /// 换过以后多出来的 `words` 正好在这一处，是在哪里结束：挨着的前一半或者后一半要没有变。
    fn holds(&self, words: &str) -> Option<u32> {
        let front = self.there.strip_prefix(self.left);
        let rear = self.there.strip_suffix(self.right);
        let end = if front.is_some_and(|rest| rest.starts_with(words)) {
            utf16_len(self.left) + utf16_len(words)
        } else {
            utf16_len(rear.filter(|rest| rest.ends_with(words))?)
        };
        self.more(words).then_some(self.start + end)
    }
}

impl Stretch {
    /// 现在的 `here` 挨着的改动，合起来是哪一片。没有挨着改动的是空的。
    fn region(&self, here: TextRange) -> Option<Region<'_>> {
        let edits = self.edits();
        let both = [self.now.units(), self.then.units()];
        let wide: Vec<_> = (0..edits.len())
            .map(|nth| {
                let (left, right) = slack(edits, nth, both);
                TextRange::new(edits[nth].old.start - left, edits[nth].old.end + right)
            })
            .collect();
        let mut all = here;
        // 扩出去又挨着了下一处改动的，接着往外扩。
        loop {
            let near = wide.iter().filter(|one| beside(**one, all));
            let more = near.fold(all, |all, one| {
                TextRange::new(all.start.min(one.start), all.end.max(one.end))
            });
            if more == all {
                break;
            }
            all = more;
        }
        let touched = |nth: &usize| beside(wide[*nth], all);
        let first = edits[(0..edits.len()).find(touched)?];
        let last = edits[(0..edits.len()).rfind(touched)?];
        let start = first.new.start - (first.old.start - all.start);
        let end = last.new.end + (all.end - last.old.end);
        Some(Region {
            from: all.start,
            left: self.now.slice(TextRange::new(all.start, here.start))?,
            right: self.now.slice(TextRange::new(here.end, all.end))?,
            there: self.then.slice(TextRange::new(start, end))?,
            start,
        })
    }

    /// 只加字的建议接受以后加上了 `words`（`others` 是它用过的别的改法）。它的位置一直跟着改稿走，停在
    /// 加上的字后头，`last` 就是那里。换过以后这几个字还在不在，不在了是在哪里加的。
    ///
    /// 只照改动推，不去别处找一样的字。`when` 是接受在换成的那个样子以前还是以后。
    pub(super) fn added(
        &self,
        last: Spot,
        placed: bool,
        words: &str,
        others: &[&str],
        when: When,
    ) -> Added {
        let length = utf16_len(words);
        let Some(at) = self.now.whole(last).filter(|_| placed).map(|at| at.end) else {
            // 那一段整个删掉过，位置停在删掉的时候，只看字是不是正好还在那里。
            let there = self.then.whole(last).and_then(|at| {
                let start = at.end.checked_sub(length)?;
                Some(TextRange::new(start, at.end))
            });
            return match there.filter(|there| self.then.holds(*there, words)) {
                Some(there) if when != When::After => self.still(there, last),
                _ => Added::Gone(None),
            };
        };
        let here = at
            .checked_sub(length)
            .map(|start| TextRange::new(start, at));
        let Some(here) = here.filter(|here| self.now.holds(*here, words)) else {
            return self.reworked(at, last, words, when);
        };
        let Some(region) = self.region(here) else {
            // 挨着的字一个也没有变。
            return self.unmoved(here, last);
        };
        if region.more(words) {
            return match region.holds(words) {
                Some(end) if when != When::After => self.still(back(end, length), last),
                // 以后才接受的，那时候不会有。碰巧一样，放回去就要写两遍。
                _ => Added::Gone(None),
            };
        }
        if when != When::After {
            if others.iter().any(|other| region.holds(other).is_some()) {
                return Added::Still(None);
            }
            // 旁边还有一样的，分不清少的是哪一份。
            if region.there.contains(words) {
                return Added::Gone(None);
            }
        }
        let rest = region.rest();
        let units = [&rest, region.there].map(|text| text.encode_utf16().collect::<Vec<_>>());
        let edits = diff(&rest, region.there);
        let there = gap(&edits, [&units[0], &units[1]], utf16_len(region.left));
        Added::Gone(there.and_then(|there| {
            let from = (&self.now, here.start);
            self.then.gap(region.start + there, last.paragraph, from)
        }))
    }

    /// 位置前面的已经不是加上的那几个字：编辑后来改过、删掉了，或者紧接着又打了字，位置跟到了后头。
    fn reworked(&self, at: u32, last: Spot, words: &str, when: When) -> Added {
        let region = self.region(TextRange::new(at, at));
        if let Some(region) = region.as_ref().filter(|region| region.more(words)) {
            // 那时候还有，是后来删掉的。
            return match region.holds(words) {
                Some(end) if when != When::After => self.still(back(end, utf16_len(words)), last),
                _ => Added::Gone(None),
            };
        }
        let spot = self.point(last);
        if when == When::After {
            return Added::Gone(spot);
        }
        let front = self.now.slice(TextRange::new(0, at)).unwrap_or_default();
        let near = front.rfind(words).map(|byte| {
            let start = utf16_len(&front[..byte]);
            TextRange::new(start, start + utf16_len(words))
        });
        let from = region.as_ref().map(|region| region.from);
        match near {
            // 连着后头打的字一起没有了。
            Some(near) if from.is_some_and(|from| near.end > from) => Added::Gone(spot),
            Some(near) if when == When::Before || from == Some(near.end) => {
                let there = carry(self.edits(), near);
                there.map_or(Added::Gone(spot), |there| self.still(there, last))
            }
            None if when == When::SameSecond => Added::Gone(spot),
            // 早就接受了、那几个字也早就改掉了的。那一处没有变，就和换稿面不相干。
            None if region.is_none() => Added::Still(spot),
            None if region.is_some_and(|region| !region.there.is_empty()) => Added::Still(None),
            _ => Added::Gone(None),
        }
    }

    fn still(&self, there: TextRange, last: Spot) -> Added {
        Added::Still(self.then.spot(there, last.paragraph))
    }

    /// 没有碰到改动的几个字，照样挪过去。
    fn unmoved(&self, here: TextRange, last: Spot) -> Added {
        let there = carry(self.edits(), here);
        there.map_or(Added::Still(None), |there| self.still(there, last))
    }

    /// 现在的这一处，紧挨在末尾前面的是不是这几个字。
    pub(super) fn ends_with(&self, last: Spot, words: &str) -> bool {
        let front = self.now.whole(last).map(|at| TextRange::new(0, at.end));
        let front = front.and_then(|front| self.now.slice(front));
        front.is_some_and(|front| front.ends_with(words))
    }

    /// 换过以后只有一处的几个字，在哪里。
    pub(super) fn only(&self, words: &str) -> Option<Spot> {
        let [one] = self.then.all(words)[..] else {
            return None;
        };
        self.then.spot(one, self.then.paragraphs.first()?.0)
    }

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

    /// 只加字的建议，改动正好从待处置的空位置开始，停在接受后的标记处。
    /// 旁边有重复字、挪一挪也说得通的，不能认准。
    pub(super) fn inserted(&self, open: Spot, accepted: Spot, words: &str) -> Option<Spot> {
        let here = self.now.whole(open)?;
        if !here.is_empty() || words.is_empty() || accepted.start != accepted.end {
            return None;
        }
        let change = self.region(here)?;
        if !change.left.is_empty() || !change.right.is_empty() || change.there != words {
            return None;
        }
        let range = TextRange::new(change.start, change.start + utf16_len(words));
        let spot = self.then.spot(range, accepted.paragraph)?;
        (spot.paragraph == accepted.paragraph && spot.end == accepted.start).then_some(spot)
    }

    /// 现在的这一处，换过以后换成了 `text`：可能是哪几处，是不是认准了。换的正好是它，或者两边挨着的字都没有变的，
    /// 只有一处才算认准。
    pub(super) fn turned(&self, last: Spot, text: &str) -> (Vec<Spot>, bool) {
        let Some(now) = self.now.whole(last) else {
            return (Vec::new(), false);
        };
        let there = self.forward(now);
        // 一个也没有多出来的，挨着的那个本来就在，不是换来的。
        let own = self
            .now
            .slice(now)
            .map_or(0, |quote| quote.matches(text).count());
        let (before, after) = self.counts(text);
        let found = match text {
            "" => vec![TextRange::new(there.start, there.start)],
            _ if after + own <= before => Vec::new(),
            text => self.then.all(text),
        };
        let near: Vec<_> = found
            .into_iter()
            .filter(|one| beside(*one, there))
            .collect();
        let around = |side: &Side, one: TextRange| {
            let units = side.units();
            let front = one.start.checked_sub(1).map(|at| units[at as usize]);
            (front, units.get(one.end as usize).copied())
        };
        let here = around(&self.now, now);
        let exact = near.iter().filter(|one| {
            let within = one.start <= there.start && there.end <= one.end;
            within && !text.is_empty() || around(&self.then, **one) == here
        });
        let exact: Vec<_> = exact.copied().collect();
        let sure = exact.len() == 1;
        let found = if sure { exact } else { near };
        (self.spots(found.into_iter(), last), sure)
    }

    /// 换过以后才有、现在没有的 `text`，可能是哪几处。
    pub(super) fn came(&self, text: &str, last: Spot) -> Vec<Spot> {
        self.spots(self.returned(text), last)
    }

    /// 换过以后有的 `text`，在哪几处。
    pub(super) fn there(&self, text: &str, last: Spot) -> Vec<Spot> {
        self.spots(self.then.all(text).into_iter(), last)
    }

    fn spots(&self, found: impl Iterator<Item = TextRange>, last: Spot) -> Vec<Spot> {
        found
            .filter_map(|one| self.then.spot(one, last.paragraph))
            .collect()
    }

    /// 换过以后的一处，现在在哪里。
    pub(super) fn from(&self, there: Spot) -> Option<Spot> {
        let now = self.backward(self.then.whole(there)?);
        self.now.spot(now, there.paragraph)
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

    /// 现在的两个字中间，换过以后在哪里。说不清的是空的。
    pub(super) fn point(&self, last: Spot) -> Option<Spot> {
        let at = self.now.whole(last)?.end;
        let there = gap(self.edits(), [self.now.units(), self.then.units()], at)?;
        self.then.gap(there, last.paragraph, (&self.now, at))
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
    fn nearest(&self, quote: &str, last: Spot, taken: &[Spot]) -> Option<Spot> {
        self.pick(self.returned(quote), last, taken)
    }

    fn returned(&self, quote: &str) -> impl Iterator<Item = TextRange> {
        self.back(quote).filter(move |there| {
            let from = self.now.slice(self.backward(*there));
            !from.unwrap_or_default().contains(quote)
        })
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
