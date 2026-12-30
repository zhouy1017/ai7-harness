//! 作者的批注圈着他自己插进来、还没有采纳的字：标记上没有那几个字，照标记写会把它们漏在圈外，或者圈到旁边另一笔
//! 上。都写好以后，照原件里圈着哪几笔的哪几个字看一遍，不对的另圈。

use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
};

use super::{
    Known, Marks, Overlay, Placed, brackets, characters, counts,
    kept::{Fate, fates},
    said, token, unit_with,
};
use crate::{
    export::{
        Lost, Mark, Which, build,
        compose::{Book, Live, Place, Region},
        leaves::{Kind, Leaves, Role, model_key},
        pair,
        plan::{At, Ed, Item, What},
    },
    import::Annotation,
    model::{Anchor, Inline},
};
use ai7_protocol::ops::marks::MarkState;

/// 圈到这里为止的，排在这里换上的字前面。
const SHUT: u8 = 0;
/// 从这里圈起的，排在写在前面的换上的字后面。
const OPEN: u8 = 6;

/// 原件里的一条批注圈着什么。
pub(super) struct Ring {
    comment: usize,
    /// 第几条建议插的字，哪几个圈着。
    added: HashMap<usize, Vec<bool>>,
    /// 除了插进来的，一个字也没圈着。
    hollow: bool,
}

impl Ring {
    /// 作者插进来的一个字圈着没有。没有的是编辑改写时新写的，圈不圈都行。
    fn has(
        &self,
        (leaves, sight): (&Leaves<'_>, &Sight),
        edges: Edges,
        one: &Letter,
    ) -> Option<bool> {
        let Whose::Added(base, at) = one.whose else {
            return Some(false);
        };
        if let Some(tok) = one.tok.filter(|_| one.alive) {
            return Some(edges.within(leaves, tok));
        }
        let Some(all) = self.added.get(&base) else {
            // 作者只删了字、编辑改写成换字的，换上的全是新写的。
            let new = sight.anew.get(&base).is_some_and(|one| one[0].is_empty());
            return (!new).then_some(false);
        };
        match at {
            Nth::Old(at) => Some(all.get(at) == Some(&true)),
            Nth::Whole => Some(all.contains(&true)),
            Nth::Anew(at) => match sight.fates(base, all) {
                Fates::All(own) => Some(own),
                Fates::Each(all) => {
                    let one = all.get(at).copied().unwrap_or_default();
                    match (one.mine, one.other) {
                        (true, _) => Some(true),
                        (_, true) => Some(false),
                        _ => None,
                    }
                }
                Fates::Unknown => None,
            },
        }
    }

    /// 圈着一部分的那几条建议里，有没有改写以后认不出还剩哪几个字的。
    fn unsure(&self, sight: &Sight) -> bool {
        self.added
            .iter()
            .any(|(base, all)| match sight.fates(*base, all) {
                Fates::All(_) => false,
                Fates::Unknown => true,
                Fates::Each(all) => {
                    let gone = !all.iter().any(|one| one.mine) && all.iter().any(|one| one.fresh);
                    gone || all.iter().any(|one| one.unsure())
                }
            })
    }
}

/// 改写过的一条建议，换上的字圈不圈。
enum Fates {
    /// 原来整个圈着的，照样整个圈着；原来一个也没圈着的，一个也不圈。没有改写过的也在这里，不看它。
    All(bool),
    Each(Vec<Fate>),
    /// 太长，不认。
    Unknown,
}

/// 是建议插的第几个字。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Nth {
    /// 原件里的第几个。
    Old(usize),
    /// 编辑改写过，是现在的第几个。
    Anew(usize),
    /// 整个一起算。
    Whole,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Whose {
    /// 作者的第几条建议插的第几个字，采纳了的也算。
    Added(usize, Nth),
    /// 原件里本来就有的。
    Old,
    /// 编辑写的。
    New,
}

/// 先后：第几个单元、在它前面还是后面、第几项（换上的字排在那一项前面）、同一项前面的第几个。
type Turn = (usize, i8, usize, usize);

/// 写出去看得见的一个字。
#[derive(Clone, Copy)]
struct Letter {
    turn: Turn,
    whose: Whose,
    /// 是原件的哪一个记号。
    tok: Option<u32>,
    /// 原样留着的插入，一个记号是一截字，不是一个字。
    alive: bool,
    /// 单凭一个字，像是从原件别处搬来的，说不准。
    chance: bool,
    /// 换上去的，不是插进来的。
    swap: bool,
    /// 建议删掉、换掉的。
    gone: bool,
    /// 在稿子里的哪里到哪里；还没有采纳的，是它插在哪里。
    from: At,
    to: At,
    /// 第几处；是第几项，还是换上去的第几个。
    region: usize,
    slot: Slot,
}

#[derive(Clone, Copy)]
enum Slot {
    Item(usize),
    Insert(usize),
}

/// 原件的一条批注写在哪里。
#[derive(Clone)]
pub(super) struct Site<'a> {
    pub id: String,
    /// 标记盖着的字。
    pub span: Option<(At, At)>,
    pub placed: bool,
    pub note: &'a Annotation,
    /// 整套另写的。
    pub torn: bool,
    /// 起、止是这次另写的，不是原件里的。
    pub moved: bool,
}

/// 一条批注看一个字：该圈着的插进来的字；跟着现在的圈走的；圈进去、隔在中间都不对的；圈不圈都行的。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Class {
    Mine,
    Core,
    Bad,
    Free,
}

/// 起、止写在原件第几段到第几段，各是哪一个记号。写在段落外面的没有。
#[derive(Clone, Copy)]
struct Edges {
    from: usize,
    to: usize,
    start: Option<u32>,
    end: Option<u32>,
}

impl Edges {
    /// 原件里圈着的有没有这个记号。
    fn within(&self, leaves: &Leaves<'_>, tok: u32) -> bool {
        let paragraph = leaves.toks[tok as usize].paragraph as usize;
        (self.from..=self.to).contains(&paragraph)
            && (paragraph > self.from || self.start.is_none_or(|start| start < tok))
            && (paragraph < self.to || self.end.is_none_or(|end| tok < end))
    }

    /// 是不是圈外头一个挨着的字。
    fn beside(&self, leaves: &Leaves<'_>, tok: u32) -> bool {
        let clear = |mut range: std::ops::Range<u32>| {
            range.all(|tok| !matches!(leaves.toks[tok as usize].kind, Kind::Char(_)))
        };
        match (self.start, self.end) {
            (Some(start), _) if tok < start => clear(tok + 1..start),
            (_, Some(end)) if tok > end => clear(end + 1..tok),
            _ => true,
        }
    }
}

/// 写出去看得见的字，照先后；每条批注的起、止现在在哪里。
struct Sight {
    letters: Vec<Letter>,
    /// 第几条建议的字在上面的第几个。
    added: HashMap<usize, Vec<usize>>,
    /// 还在原处的，和另写的。
    ends: [HashMap<String, [Option<Turn>; 2]>; 2],
    /// 第几条建议的字采纳了，现在在稿子里的哪里却认不准。
    lost: HashSet<usize>,
    /// 编辑改写过、还写出去的第几条建议：原来插的是什么，现在是什么。
    anew: HashMap<usize, [Vec<char>; 2]>,
}

impl Sight {
    /// `circled`：第 `base` 条建议原来的每个字圈着没有。
    fn fates(&self, base: usize, circled: &[bool]) -> Fates {
        let one = self.anew.get(&base).filter(|_| {
            // 整个圈着的、整个不圈的，不用一个一个认。
            circled.iter().any(|one| *one != circled[0])
        });
        match one {
            None => Fates::All(circled.contains(&true)),
            Some([old, new]) => fates(old, new, circled).map_or(Fates::Unknown, Fates::Each),
        }
    }
}

/// 圈得不准，不准在哪一头。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Off {
    Less,
    More,
    Astray,
    Unsure,
}

impl Off {
    /// 说给编辑听的。
    fn said(self) -> &'static str {
        match self {
            Self::Less => "圈的地方可能少了几个字",
            Self::More => "圈的地方可能多了几个字",
            Self::Astray => "圈的地方可能跟错了",
            Self::Unsure => "圈的地方可能不准",
        }
    }
}

impl<'a> Marks<'a> {
    /// `known`：原件的每一条建议是哪一处修订。
    pub(super) fn find_rings(&mut self, book: &Book<'_>, known: &[Known]) {
        let base = book.base;
        if base
            .suggestions
            .iter()
            .all(|one| one.replacement.is_empty())
        {
            return;
        }
        let mut whose = HashMap::new();
        for (at, (one, known)) in base.suggestions.iter().zip(known).enumerate() {
            if let Some(revision) = known.revision {
                whose.insert((book.unit_of[one.paragraph], revision), at);
            }
        }
        // 圈着的不只是插进来的字。
        let real = |rings: &mut HashMap<usize, Ring>, open: &[usize]| {
            for (_, ring) in rings.iter_mut().filter(|one| open.contains(one.0)) {
                ring.hollow = false;
            }
        };
        let mut open: Vec<usize> = Vec::new();
        let mut rings: HashMap<usize, Ring> = HashMap::new();
        let mut taken: HashMap<usize, usize> = HashMap::new();
        for (at, paragraph) in book.doc.paragraphs.iter().enumerate() {
            let unit = unit_with(book, at);
            for inline in &paragraph.content {
                let run = match inline {
                    Inline::Anchor(Anchor::CommentStart(one)) => {
                        let mine = self.circles.contains_key(one) && self.tops[*one] == *one;
                        if mine && !book.boxed.contains(one) {
                            open.push(*one);
                            rings.insert(
                                *one,
                                Ring {
                                    comment: *one,
                                    added: HashMap::new(),
                                    hollow: true,
                                },
                            );
                        }
                        continue;
                    }
                    Inline::Anchor(Anchor::CommentEnd(one)) => {
                        open.retain(|open| open != one);
                        continue;
                    }
                    Inline::Text(run) if !run.text.is_empty() => run,
                    Inline::Anchor(one) if model_key(one).is_some() => {
                        real(&mut rings, &open);
                        continue;
                    }
                    _ => continue,
                };
                // 插了又删掉的，稿子里和标记上都没有。
                let (inserted, deleted) = (run.revised.inserted, run.revised.deleted);
                let Some(revision) = inserted else {
                    real(&mut rings, &open);
                    continue;
                };
                let Some(&nth) = whose.get(&(unit, revision)).filter(|_| deleted.is_none()) else {
                    continue;
                };
                let count = run.text.chars().count();
                let from = taken.entry(nth).or_default();
                let mine = *from..*from + count;
                *from = mine.end;
                for one in &open {
                    let Some(ring) = rings.get_mut(one) else {
                        continue;
                    };
                    let length = base.suggestions[nth].replacement.chars().count();
                    let all = ring.added.entry(nth).or_insert_with(|| vec![false; length]);
                    all.iter_mut()
                        .skip(mine.start)
                        .take(count)
                        .for_each(|one| *one = true);
                }
            }
        }
        // 什么也没圈着的也看：旁边插进来的字不能掉进去。
        self.rings = rings.into_values().collect();
        self.rings.sort_by_key(|one| one.comment);
    }

    /// 圈得不对、又跨着没有重写的单元的，返回还要重写哪几个。
    pub(super) fn write_rings(
        &mut self,
        book: &Book<'a>,
        (leaves, live): (&Leaves<'_>, &Live),
        (regions, home): (&[Region], &HashMap<usize, usize>),
        overlay: &mut [Overlay<'_, '_>],
    ) {
        let rings = std::mem::take(&mut self.rings);
        if rings.is_empty() || regions.is_empty() {
            return;
        }
        let mut done: HashMap<usize, usize> = HashMap::new();
        for (nth, region) in regions.iter().enumerate() {
            done.extend(region.units.clone().map(|unit| (unit, nth)));
        }
        let sight = self.sight(book, (leaves, live), regions, overlay);
        // 几条批注的字和记号都照同一份先后认，最后一起放。
        let mut puts: Vec<(usize, Slot, bool, Item)> = Vec::new();
        let mut cuts: HashSet<(usize, usize)> = HashSet::new();
        for ring in &rings {
            let comment = ring.comment;
            let Some(site) = self.site(book, comment) else {
                continue;
            };
            let edges = self.edges(leaves, comment);
            if !self.stayed(book, (&site, ring), (leaves, edges), &sight) {
                self.replaced.insert(comment);
                continue;
            }
            // 旁边那个字删掉以后，标记会自己找到别处一样的字上去，也可能是编辑放的：圈原来那几笔，说一声。
            let strayed =
                ring.hollow && self.astray_from(book, (&site, ring), (leaves, edges), &sight);
            let units = self.circles[&comment];
            let units = unit_with(book, units.from)..=unit_with(book, units.to);
            if units.clone().all(|one| !done.contains_key(&one)) {
                // 另写到别处去了的，圈着的那几笔在的单元也要一起重写。
                if site.moved && !ring.added.is_empty() {
                    self.wants.extend(units);
                }
                continue;
            }
            let [start, end] = self.ends(
                book,
                leaves,
                (&site, comment, regions, &done),
                overlay,
                &sight,
            );
            let letters = &sight.letters;
            let (first, last) = match (start, end) {
                (Some(start), Some(end)) if start <= end => (
                    letters.partition_point(|one| one.turn < start),
                    letters.partition_point(|one| one.turn < end),
                ),
                _ => (0, 0),
            };
            // 本来就什么也没圈着的，只管别把旁边还没有采纳的字圈进来。
            let void = ring.hollow && ring.added.is_empty();
            let pending =
                |one: &Letter| matches!(one.whose, Whose::Added(..)) && one.from == one.to;
            if void && !letters[first..last].iter().any(pending) {
                continue;
            }
            let span = site.span;
            let marked = |one: &Letter| {
                let within = |(from, to)| from <= one.from && one.from < one.to && one.to <= to;
                span.is_some_and(within)
            };
            // 圈着的字还在、标记却不盖着了：编辑把圈缩小了，不再长回去。
            let shrunk = site.placed && !ring.hollow && !same(book, comment);
            let known = (leaves, &sight);
            let class = |nth: usize| {
                let one = &letters[nth];
                let inside = (first..last).contains(&nth);
                let own = one.tok.is_some_and(|tok| edges.within(leaves, tok));
                match one.whose {
                    _ if void && pending(one) => Class::Bad,
                    _ if void && inside && marked(one) => Class::Core,
                    _ if void => Class::Free,
                    Whose::Added(..) => match ring.has(known, edges, one) {
                        Some(true) => Class::Mine,
                        Some(false) => Class::Bad,
                        None => Class::Free,
                    },
                    // 标记还盖着的，和原来就圈着的，才算圈着的字。
                    _ if inside && !ring.hollow && (own || marked(one)) => Class::Core,
                    // 导入时扩成的旁边那个字，认不出来历也不是圈着的。
                    _ if ring.hollow && marked(one) => Class::Bad,
                    Whose::Old if own && !(shrunk && one.from < one.to) => Class::Free,
                    Whose::Old => Class::Bad,
                    Whose::New => Class::Free,
                }
            };
            // 隔着没有重写的单元的，中间有什么看不见：当隔断。
            let apart = |one: usize, two: usize| {
                let side = |nth: usize| (letters[nth].turn.0, letters[nth].turn.1);
                let (one, two) = (side(one), side(two));
                let mut between =
                    (one.0..=two.0).filter(|&unit| one < (unit, 0) && (unit, 0) < two);
                between.any(|unit| !done.contains_key(&unit) && !units.contains(&unit))
            };
            let mut mine: Vec<usize> = Vec::new();
            for &nth in ring.added.keys() {
                let there = sight.added.get(&nth).into_iter().flatten();
                let own = |at: &&usize| ring.has(known, edges, &letters[**at]) == Some(true);
                mine.extend(there.filter(own));
            }
            mine.sort_unstable();
            let mut core = (first..last).filter(|&nth| class(nth) == Class::Core);
            let core = core
                .next()
                .map(|one| (one, core.next_back().unwrap_or(one)));
            // 挨着的新写的字，现在圈着的还圈着。
            let wide = |mut at: usize, forward: bool| loop {
                let next = match forward {
                    true => Some(at + 1),
                    false => at.checked_sub(1),
                };
                match next.filter(|next| (first..last).contains(next)) {
                    Some(next) if class(next) == Class::Free => at = next,
                    _ => return at,
                }
            };
            let core = core.map(|(one, two)| (wide(one, false), wide(two, true)));
            // 圈着的字一个也没有了，只剩新写的：中间没有隔断的最长一截。
            let fresh = mine.is_empty() && !ring.hollow && core.is_none();
            let all: Vec<usize> = (first..last).filter(|_| fresh).collect();
            let runs = all.split(|&nth| class(nth) == Class::Bad);
            let run = runs.rev().max_by_key(|one| one.len());
            let core = core.or(run.and_then(|one| Some((*one.first()?, *one.last()?))));
            // 从一头往外走到隔断为止，走得到的最远一个该圈着的字。
            let reach = |from: usize, forward: bool| {
                let (mut at, mut found) = (from, from);
                loop {
                    let next = match forward {
                        true => Some(at + 1).filter(|&one| one < letters.len()),
                        false => at.checked_sub(1),
                    };
                    let Some(next) = next else { return found };
                    if class(next) == Class::Bad || apart(at.min(next), at.max(next)) {
                        return found;
                    }
                    at = next;
                    if class(at) == Class::Mine {
                        found = at;
                    }
                }
            };
            let around = core.map(|(one, two)| (reach(one, false), reach(two, true)));
            // 圈着的字都是建议删掉的，够不着还在的那几个：圈还在的。
            let empty = |(one, two): (usize, usize)| {
                let mut all = letters[one..=two].iter();
                !mine.is_empty() && all.all(|one| one.gone)
            };
            let bare = around.is_some_and(empty);
            let target = match around.filter(|_| !bare) {
                Some(around) => Some(around),
                // 没有别的字的，圈着隔断以前最多的那几个。
                None => {
                    let mut best: Option<(usize, (usize, usize))> = None;
                    let mut next = 0;
                    for &one in &mine {
                        if one < next {
                            continue;
                        }
                        let last = reach(one, true);
                        next = last + 1;
                        let count = mine.iter().filter(|at| (one..=last).contains(*at)).count();
                        if best.is_none_or(|best| best.0 < count) {
                            best = Some((count, (one, last)));
                        }
                    }
                    best.map(|one| one.1)
                }
            };
            // 原来没圈着的一笔夹在圈着的字中间：换上的字原来分写在几处，另写时写到了一起。隔在它那一边的只剩删掉的字的，
            // 不圈那一边；分不开的，和别的段落挪过来夹在中间的，照旧圈着。都说一声。
            let other = |nth: &usize| {
                // 还没有采纳的不占位置。
                let one = &letters[*nth];
                class(*nth) == Class::Bad
                    && matches!(one.whose, Whose::Added(..))
                    && one.from == one.to
            };
            let wedged = target.is_some_and(|(one, two)| (one..=two).any(|nth| other(&nth)));
            let target = target.map(|(one, two)| {
                let idle =
                    |nth: &usize| other(nth) || letters[*nth].gone && class(*nth) != Class::Mine;
                let (Some(first), Some(last)) = (
                    (one..=two).find(|nth| !idle(nth)),
                    (one..=two).rfind(|nth| !idle(nth)),
                ) else {
                    return (one, two);
                };
                let part = |nth: &usize| match letters[*nth].whose {
                    Whose::Added(base, _) => other(nth) && ring.added.contains_key(&base),
                    _ => false,
                };
                let one = (one..first).rfind(part).map_or(one, |nth| nth + 1);
                let two = (last + 1..=two).find(part).map_or(two, |nth| nth - 1);
                (one, two)
            });
            // 末一个字建议换成别的，换上的跟着它。
            let target = target.map(|(one, mut two)| {
                let end = letters[two].to;
                let swap = |one: &Letter| one.swap && one.from == end;
                while letters.get(two + 1).is_some_and(swap) && class(two + 1) == Class::Free {
                    two += 1;
                }
                (one, two)
            });
            // 头一个字是换上的，换掉的那个不在圈里：它不归这一圈。
            let target = target.map(|(mut one, two)| {
                while one < two && letters[one].swap && class(one) == Class::Free {
                    one += 1;
                }
                (one, two)
            });
            let left = ring
                .added
                .iter()
                .any(|(nth, all)| sight.lost.contains(nth) && all.iter().any(|one| *one));
            // 隔着说不准是不是搬来的字圈过去的，圈是圈了，要说一声。
            let doubt = |(one, two): (usize, usize)| {
                let ends = core.unwrap_or((one, one));
                let mut added = (one..ends.0).chain(ends.1..two + 1);
                added.any(|nth| letters[nth].chance && class(nth) == Class::Free)
            };
            let fewer =
                target.is_some_and(|(one, two)| mine.iter().any(|at| !(one..=two).contains(at)));
            let offs = [
                (left || ring.unsure(&sight), Off::Unsure),
                (bare || fewer, Off::Less),
                (wedged || target.is_some_and(doubt), Off::More),
                (strayed && !mine.is_empty(), Off::Astray),
            ];
            let mut offs = offs.into_iter().filter(|one| one.0).map(|one| one.1);
            // 几样都沾的，说不准是哪一头。
            let short = offs
                .next()
                .map(|one| offs.next().map_or(one, |_| Off::Unsure));
            let right = match target {
                Some((one, two)) => (one, two + 1) == (first, last),
                None => !(first..last).any(|nth| class(nth) == Class::Bad),
            };
            // 另写过的，没有重写的那几个单元里有没有该圈着的看不见，也要一起重写。
            let hidden = site.moved && !ring.added.is_empty();
            if !right || short.is_some() || hidden {
                let missing = units.clone().filter(|one| !done.contains_key(one));
                let before = self.wants.len();
                self.wants.extend(missing);
                if self.wants.len() > before {
                    continue;
                }
            }
            if let Some(off) = short {
                self.loose(book, comment, off);
            }
            if !mine.is_empty() {
                self.circled.insert(comment);
            }
            if right {
                continue;
            }

            let brackets = self.rebracket(book, &site, comment, overlay, &mut cuts);
            let [starts, shuts] = brackets;
            let (from, to) = match target {
                Some((one, two)) => {
                    let (one, two) = (letters[one], letters[two]);
                    puts.push((one.region, one.slot, false, starts));
                    puts.push((two.region, two.slot, true, shuts));
                    (one.from, two.to)
                }
                None => {
                    let note = site.note;
                    let behind = note.stands.is_some_and(|[one, _]| one.1 == note.end);
                    let at = site.span.map(|(from, to)| if behind { to } else { from });
                    let at = at.filter(|at| home.contains_key(&at.0));
                    // 说不出停在哪里的，挨着现在圈着的头一个字。
                    let near = &letters[first];
                    let at = at.unwrap_or(near.from);
                    match home.get(&at.0) {
                        Some(&nth) => {
                            let place = overlay[nth].point(at);
                            for one in [starts, shuts] {
                                overlay[nth].insert(place, super::POINT, one);
                            }
                        }
                        None => {
                            puts.push((near.region, near.slot, false, starts));
                            puts.push((near.region, near.slot, false, shuts));
                        }
                    }
                    (at, at)
                }
            };
            self.placed.retain(|one| one.id != site.id);
            self.placed.push(Placed {
                id: site.id,
                from,
                to,
                point: from == to,
            });
        }
        self.rings = rings;
        put(overlay, puts, &cuts);
    }

    /// 一条批注和它的回复的起、止：已经另写过的拿走重放，还在原处的另写。
    fn rebracket(
        &mut self,
        book: &Book<'_>,
        site: &Site<'_>,
        comment: usize,
        overlay: &[Overlay<'_, '_>],
        cuts: &mut HashSet<(usize, usize)>,
    ) -> [Item; 2] {
        if site.moved {
            let mut found = [None, None];
            let all = overlay.iter().enumerate();
            let all = all.flat_map(|(region, one)| {
                let inserts = one.changes.inserts.iter().enumerate();
                inserts.map(move |(nth, one)| ((region, nth), &one.2))
            });
            for (at, item) in all {
                let What::Marker(xml) = &item.what else {
                    continue;
                };
                for (end, one) in marker(&site.id).iter().enumerate() {
                    if xml.starts_with(&**one) {
                        cuts.insert(at);
                        found[end] = Some(item.clone());
                    }
                }
            }
            if let [Some(one), Some(two)] = found {
                return [one, two];
            }
        }
        let family = |at: &usize| {
            let own = site.torn && *at == comment;
            self.tops[*at] == comment && (own || !self.spots[*at].is_empty())
        };
        let mut ids: Vec<usize> = (0..self.tops.len()).filter(family).collect();
        ids.sort_by_key(|&at| at != comment);
        let new = self.replies.remove(&(comment as u32)).unwrap_or_default();
        let names = ids.iter().map(|&at| book.doc.comments[at].id.clone());
        let names: Vec<String> = names.chain(new.iter().map(u32::to_string)).collect();
        self.moved_away.extend(ids);
        brackets(&names)
    }

    /// 原件的一条批注这次写成了哪一条、写在哪里。没有写出去的没有。
    fn site(&self, book: &Book<'a>, comment: usize) -> Option<Site<'a>> {
        if let Some(one) = self.own.get(&comment) {
            return Some(one.clone());
        }
        if self.dropped.contains(&comment) {
            return None;
        }
        let held = self.held.iter().find(|one| one.comment == comment)?;
        Some(Site {
            id: book.doc.comments[comment].id.clone(),
            span: held.span,
            placed: held.first.placed,
            note: held.note,
            torn: held.torn,
            moved: self.moved_away.contains(&comment),
        })
    }

    /// 编辑没有把它重新放到别的字上去：位置待确认的，还盖着原来那几个字的。
    fn stayed(
        &self,
        book: &Book<'_>,
        (site, ring): (&Site<'_>, &Ring),
        (leaves, edges): (&Leaves<'_>, Edges),
        sight: &Sight,
    ) -> bool {
        let Some((from, to)) = site.span.filter(|_| site.placed) else {
            return true;
        };
        let parts = parts_of(book, ring.comment);
        let mine = sight.letters.iter().filter(|one| covers(&parts, one));
        // 采纳了的插入字原来没圈着，标记却盖着：是编辑放上去的。
        let known = (leaves, sight);
        let placed = |one: &Letter| {
            matches!(one.whose, Whose::Added(..)) && ring.has(known, edges, one) == Some(false)
        };
        if mine.clone().any(placed) {
            return false;
        }
        // 挨着的两个字一样、删掉了一个，留下的认成哪一个说不准：还挨着圈着的那几笔，就没有动过。
        let mut own = ring.added.keys().filter_map(|nth| sight.added.get(nth));
        let touches = |one: &Letter| from <= one.to && one.from <= to;
        let near = own.any(|all| all.iter().any(|&nth| touches(&sight.letters[nth])));
        if !ring.hollow {
            // 不在重写的那几处的，没有动过。认不出是从哪里来的，字没变就算。
            let mut mine = mine.peekable();
            return mine.peek().is_none()
                || near && same(book, ring.comment)
                || mine.any(|one| match one.tok {
                    Some(tok) => edges.within(leaves, tok),
                    None => ring.has(known, edges, one) == Some(true) || same(book, ring.comment),
                });
        }
        // 导入时扩成的旁边那个字。看标记自己盖着的：写的时候可能又扩成了整个注音。
        same(book, ring.comment)
    }

    /// 只圈着插进来的字的，标记盖着的不是导入时扩成的旁边那个字，也不挨着圈着的那几笔。
    fn astray_from(
        &self,
        book: &Book<'_>,
        (site, ring): (&Site<'_>, &Ring),
        (leaves, edges): (&Leaves<'_>, Edges),
        sight: &Sight,
    ) -> bool {
        let Some((from, to)) = site.span.filter(|_| site.placed) else {
            return false;
        };
        let mut own = ring.added.keys().filter_map(|nth| sight.added.get(nth));
        let touches = |one: &Letter| from <= one.to && one.from <= to;
        let near = own.any(|all| all.iter().any(|&nth| touches(&sight.letters[nth])));
        let parts = parts_of(book, ring.comment);
        let mut mine = sight.letters.iter().filter(|one| covers(&parts, one));
        !near && !mine.all(|one| one.tok.is_none_or(|tok| edges.beside(leaves, tok)))
    }

    /// 起、止在原件的第几个记号上。
    fn edges(&self, leaves: &Leaves<'_>, comment: usize) -> Edges {
        let one = self.circles[&comment];
        let edge = |paragraph: usize, role: Role| {
            let mut all = leaves.paragraphs.get(&paragraph)?.clone();
            all.find(|&tok| {
                let leaf = leaves.toks[tok as usize].leaf;
                let leaf = leaves.leaves.get(leaf as usize);
                leaf.is_some_and(|leaf| leaf.role == role)
            })
        };
        let start = edge(one.from, Role::CommentStart(comment as u32));
        let end = edge(one.to, Role::CommentEnd(comment as u32));
        Edges {
            from: one.from,
            to: one.to,
            start,
            end,
        }
    }

    /// 起、止现在在哪里。
    fn ends(
        &self,
        book: &Book<'_>,
        leaves: &Leaves<'_>,
        (site, comment, regions, done): (&Site<'_>, usize, &[Region], &HashMap<usize, usize>),
        overlay: &[Overlay<'_, '_>],
        sight: &Sight,
    ) -> [Option<Turn>; 2] {
        let found = sight.ends[usize::from(site.moved)].get(&site.id).copied();
        let found = found.unwrap_or_default();
        if site.moved {
            return found;
        }
        let circle = self.circles[&comment];
        [0, 1].map(|end| {
            let paragraph = [circle.from, circle.to][end];
            let unit = unit_with(book, paragraph);
            let Some(&nth) = done.get(&unit) else {
                return Some((unit, 0, 0, 0));
            };
            if !circle.outside[end] {
                return found[end];
            }
            let key = overlay[nth].key;
            let from = |item: &Item| {
                let tok = token(item)?;
                Some(leaves.toks[tok as usize].paragraph as usize)
            };
            let items = &regions[nth].items;
            match end {
                0 => {
                    let mut all = items.iter();
                    let at = all.position(|one| from(one).is_some_and(|one| one >= paragraph));
                    at.map(|at| (key.0, key.1, at, 0))
                }
                _ => {
                    let at = items
                        .iter()
                        .rposition(|one| from(one).is_some_and(|one| one <= paragraph));
                    at.map(|at| (key.0, key.1, at + 1, 0))
                }
            }
        })
    }

    /// 写出去看得见的字，和每条批注的起止。
    fn sight(
        &self,
        book: &Book<'_>,
        (leaves, live): (&Leaves<'_>, &Live),
        regions: &[Region],
        overlay: &[Overlay<'_, '_>],
    ) -> Sight {
        let suggested: HashMap<u32, _> =
            self.suggested.iter().map(|one| (one.token, one)).collect();
        let alive: HashMap<(usize, usize), _> = (self.suggested.iter())
            .filter_map(|one| Some((one.alive?, one)))
            .collect();
        let mut anew = HashMap::new();
        for one in &self.suggested {
            if let Some(base) = born(one.mark).filter(|&base| rewritten(book, one.mark, base)) {
                anew.insert(base, words(book, one.mark, base));
            }
        }
        let mut taken: HashMap<At, (usize, Nth)> = HashMap::new();
        let mut lost = HashSet::new();
        let claims = claims(book);
        for mark in book.request.marks {
            let Some(at) = born(mark).filter(|_| mark.state == MarkState::Accepted) else {
                continue;
            };
            let changed = rewritten(book, mark, at);
            if changed {
                anew.insert(at, words(book, mark, at));
            }
            match claims.get(&at).copied() {
                Some((current, from)) => {
                    let count = mark.replacement.iter().flat_map(|one| one.chars()).count();
                    let nth = |nth: usize| {
                        if changed {
                            Nth::Anew(nth)
                        } else {
                            Nth::Old(nth)
                        }
                    };
                    let all = (0..count).map(|one| ((current, from + one), (at, nth(one))));
                    taken.extend(all);
                }
                None => _ = lost.insert(at),
            }
        }
        let gone = self.suggested.iter();
        let gone = gone.flat_map(|one| (one.start..one.end).map(|at| (one.paragraph, at)));
        let gone: HashSet<At> = gone.collect();
        let mut letters = Vec::new();
        let mut ends: [HashMap<String, [Option<Turn>; 2]>; 2] = Default::default();
        for (region, one) in regions.iter().enumerate() {
            let (unit, side) = overlay[region].key;
            for (nth, item) in one.items.iter().enumerate() {
                let turn = (unit, side, nth, usize::MAX);
                let own = token(item);
                let tok = own.map(|tok| leaves.toks[tok as usize]);
                let leaf = tok.and_then(|tok| leaves.leaves.get(tok.leaf as usize));
                let (end, comment) = match leaf.map(|one| one.role) {
                    Some(Role::CommentStart(one)) => (0, Some(one)),
                    Some(Role::CommentEnd(one)) => (1, Some(one)),
                    _ => (0, None),
                };
                if let Some(comment) = comment {
                    let id = book.doc.comments[comment as usize].id.clone();
                    ends[0].entry(id).or_default()[end] = Some(turn);
                }
                let kind = tok.map(|tok| tok.kind);
                let mut push = |whose, tok, from, to| {
                    letters.push(Letter {
                        turn,
                        whose,
                        tok,
                        alive: kind == Some(Kind::Unread),
                        chance: false,
                        swap: false,
                        gone: false,
                        from,
                        to,
                        region,
                        slot: Slot::Item(nth),
                    });
                };
                if kind == Some(Kind::Unread) {
                    let unit = tok.map(|tok| unit_with(book, tok.paragraph as usize));
                    let key = unit.zip(leaf.and_then(|one| one.revised.inserted));
                    let Some(key) = key.filter(|key| live.contains_key(key)) else {
                        continue;
                    };
                    if let Some(one) = alive.get(&key) {
                        let place = (one.paragraph, one.end);
                        let whose = |base| Whose::Added(base, Nth::Whole);
                        let whose = one.base.map_or(Whose::New, whose);
                        push(whose, own, place, place);
                    }
                    continue;
                }
                // 图和注号也算一个，它不占稿子的位置。
                let object = matches!(kind, Some(Kind::Anchor(_)));
                let letter =
                    matches!(item.what, What::New(_)) || matches!(kind, Some(Kind::Char(_)));
                let Some(at) = item.at.filter(|_| object || letter && counts(item, leaves)) else {
                    continue;
                };
                if item.ed == Ed::Deleted {
                    continue;
                }
                let claimed = self
                    .claims
                    .get(region)
                    .and_then(|one| one.get(nth).copied());
                let from = own.or(item.from.filter(|_| !item.chance));
                let from = from.or(claimed.and_then(|one| one.ok()?));
                let chance = from.is_none() && claimed.is_some_and(|one| one.is_err());
                let taken = taken.get(&at).filter(|_| !object);
                let whose = match (taken, from) {
                    (Some(&(one, nth)), _) => Whose::Added(one, nth),
                    (None, Some(_)) => Whose::Old,
                    (None, None) => Whose::New,
                };
                push(whose, from, at, (at.0, at.1 + usize::from(!object)));
                if let Some(last) = letters.last_mut() {
                    last.chance = chance;
                    last.gone = !object && gone.contains(&at);
                }
            }
            let mut inserts: Vec<_> = overlay[region].changes.inserts.iter().enumerate().collect();
            inserts.sort_by_key(|(_, one)| (one.0, one.1));
            let mut added: HashMap<u32, usize> = HashMap::new();
            for (order, (nth, (place, _, item))) in inserts.into_iter().enumerate() {
                let turn = (unit, side, *place, order);
                if let What::Marker(xml) = &item.what {
                    for (id, end) in named(xml) {
                        ends[1].entry(id).or_default()[end] = Some(turn);
                    }
                }
                let Some(sg) = item.sg.filter(|one| one.add) else {
                    continue;
                };
                let (What::New(_), Some(one)) = (&item.what, suggested.get(&sg.mark)) else {
                    continue;
                };
                let count = added.entry(sg.mark).or_default();
                let at = *count;
                *count += 1;
                let length = one.replacement.chars().count();
                let own = at.checked_sub(one.around.0).filter(|at| *at < length);
                let place = (one.paragraph, one.end);
                let whose = match (one.base.or(born(one.mark)), own) {
                    // 连着整个换掉的元素里没盖到的字，不是换上的。
                    (_, None) => Whose::Old,
                    (Some(base), Some(at)) => {
                        let same = book.base.suggestions[base].replacement == one.replacement;
                        let nth = match anew.contains_key(&base) {
                            true => Nth::Anew(at),
                            false if same => Nth::Old(at),
                            false => Nth::Whole,
                        };
                        Whose::Added(base, nth)
                    }
                    (None, Some(_)) => Whose::New,
                };
                letters.push(Letter {
                    turn,
                    whose,
                    tok: item.from,
                    alive: false,
                    chance: false,
                    swap: one.start < one.end,
                    gone: false,
                    from: place,
                    to: place,
                    region,
                    slot: Slot::Insert(nth),
                });
            }
        }
        letters.sort_by_key(|one| one.turn);
        let mut added: HashMap<usize, Vec<usize>> = HashMap::new();
        for (nth, one) in letters.iter().enumerate() {
            if let Whose::Added(base, _) = one.whose {
                added.entry(base).or_default().push(nth);
            }
        }
        Sight {
            letters,
            added,
            ends,
            lost,
            anew,
        }
    }

    /// 圈不准的，说一声：在哪里、是谁的、哪一头可能不准。批注还在，不署名：署了名就成了“批注没有了”。
    fn loose(&mut self, book: &Book<'_>, comment: usize, off: Off) {
        let author = book.doc.comments[comment].author.as_deref();
        let author = author.filter(|one| !one.is_empty());
        let whose = author.map_or("作者".to_string(), |one| format!("“{one}”"));
        let quote = said::quoted(book, comment);
        let place = build::numbered(book, self.circles[&comment].from);
        let near = match near(book, comment, self.circles[&comment].from) {
            near if near.is_empty() => near,
            near => format!("“{near}”那里"),
        };
        let body = format!(
            "{place}{near}，{whose}写的一条批注还在，{}，请在 Word 里核对。批注：{quote}",
            off.said()
        );
        self.told.push((comment, quote));
        self.lost.push(Lost {
            author: String::new(),
            body: body.clone(),
        });
        self.loosened.insert(comment, body);
    }
}

/// 原件第 `paragraph` 段里，批注圈起的地方后面看得见的头几个字；后面没有的，前面的末几个。
fn near(book: &Book<'_>, comment: usize, paragraph: usize) -> String {
    let (mut before, mut after) = (Vec::new(), Vec::new());
    let mut open = false;
    for inline in &book.doc.paragraphs[paragraph].content {
        match inline {
            Inline::Anchor(Anchor::CommentStart(one)) => open |= *one == comment,
            Inline::Text(run) if run.hidden.is_none() && run.revised.deleted.is_none() => {
                let letters = run.text.chars().filter(|one| !one.is_control());
                match open {
                    true => after.extend(letters),
                    false => before.extend(letters),
                }
            }
            _ => {}
        }
    }
    match after.is_empty() {
        true => before[before.len().saturating_sub(12)..].iter().collect(),
        false => after.into_iter().take(12).collect(),
    }
}

/// 一条标记是原件里的第几条建议。
fn born(mark: &Mark) -> Option<usize> {
    match mark.imported?.which {
        Which::Suggestion(at) => Some(at as usize),
        Which::Comment(_) => None,
    }
}

/// 编辑改写过这条建议。导入时补成了整个字的不算。
fn rewritten(book: &Book<'_>, mark: &Mark, base: usize) -> bool {
    let now = mark.replacement.as_deref().unwrap_or_default();
    now != book.base.suggestions[base].replacement
        && pair::whole(book.base, base).is_none_or(|whole| whole.words != now)
}

/// 原来插的是什么，现在是什么。
fn words(book: &Book<'_>, mark: &Mark, base: usize) -> [Vec<char>; 2] {
    let now = mark.replacement.as_deref().unwrap_or_default();
    [&book.base.suggestions[base].replacement, now].map(|one| one.chars().collect())
}

/// 原件的一条批注收成了哪几条标记，编辑自己的收回来的也算；各是收下的哪一条。
pub(in crate::export) fn marks_of<'b>(
    book: &'b Book<'_>,
    comment: usize,
) -> impl Iterator<Item = (&'b Mark, &'b Annotation)> {
    let all = book.request.marks.iter();
    let all = all.filter_map(|mark| Some((mark, note_of(book, mark)?)));
    all.filter(move |one| one.1.comment == Some(comment))
}

/// 一条批注的标记各盖着哪一截。跨段的一条，几截之间的字不算盖着：段落换过先后的，中间夹着别的段。
fn parts_of(book: &Book<'_>, comment: usize) -> Vec<(At, At)> {
    let parts = marks_of(book, comment).filter_map(|(mark, _)| {
        let current = *book.index.get(&mark.paragraph).filter(|_| mark.placed)?;
        let text = &book.paragraph(current).text;
        let place = |at: u32| (current, characters(text, at));
        Some((place(mark.start), place(mark.end)))
    });
    parts.collect()
}

/// 标记盖着这个字。还没有采纳的插入不占位置，不算。
fn covers(parts: &[(At, At)], one: &Letter) -> bool {
    let within = |(from, to): &(At, At)| *from <= one.from && one.to <= *to;
    one.from < one.to && parts.iter().any(within)
}

/// 一条标记是收下的哪一条批注。
pub(super) fn note_of<'b>(book: &Book<'b>, mark: &Mark) -> Option<&'b Annotation> {
    let nth = match mark.imported.map(|one| one.which) {
        Some(Which::Comment(at)) => at as usize,
        Some(Which::Suggestion(_)) => return None,
        None => *book.returned.get(&mark.id)?,
    };
    Some(&book.base.comments[nth])
}

/// 一条批注的几截都还盖着导入时的那几个字。
fn same(book: &Book<'_>, comment: usize) -> bool {
    marks_of(book, comment).all(|(mark, note)| {
        let current = book.index.get(&mark.paragraph).filter(|_| mark.placed);
        current.is_none_or(|&current| {
            let text = &*book.paragraph(current).text;
            let (from, to) = (characters(text, mark.start), characters(text, mark.end));
            let quote = text.chars().take(to).skip(from);
            quote.eq(note.quote.chars())
        })
    })
}

/// 采纳了的一条插入，那几个字在稿子的哪里：标记停在那几个字前面，或者紧跟在后面。认不准的没有。
fn accepted(book: &Book<'_>, mark: &Mark) -> Option<At> {
    let current = *book.index.get(&mark.paragraph)?;
    let words = mark.replacement.as_deref()?;
    let text = &*book.paragraph(current).text;
    let count = words.chars().count();
    let there = |from: usize| text.chars().skip(from).take(count).eq(words.chars());
    let (start, end) = (characters(text, mark.start), characters(text, mark.end));
    let before = end.checked_sub(count).filter(|from| there(*from));
    let after = Some(start).filter(|from| !mark.placed && there(*from));
    // 位置待确认的，两头各有一样的字，说不出是哪一个。
    match (before, after) {
        (Some(one), Some(two)) if one != two => None,
        _ => Some((current, before.or(after)?)),
    }
}

/// 采纳了的每一条插入，那几个字在稿子的哪里。几条都停在同一处、又都说是那几个字的，字多的一条才是；一样多的说不准。
fn claims(book: &Book<'_>) -> HashMap<usize, At> {
    let marks = book.request.marks.iter();
    let marks = marks.filter(|one| one.state == MarkState::Accepted);
    let all = marks.filter_map(|mark| {
        let count = mark.replacement.as_deref()?.chars().count();
        Some((born(mark)?, accepted(book, mark)?, count))
    });
    let all: Vec<(usize, At, usize)> = all.collect();
    let each =
        |(paragraph, from): At, count: usize| (from..from + count).map(move |at| (paragraph, at));
    // 每个字：说是它的几条里，最多的一条有几个字，这样的有几条。
    let mut most: HashMap<At, (usize, usize)> = HashMap::new();
    for &(_, from, count) in &all {
        for at in each(from, count) {
            let one = most.entry(at).or_default();
            match count.cmp(&one.0) {
                Ordering::Greater => *one = (count, 1),
                Ordering::Equal => one.1 += 1,
                Ordering::Less => {}
            }
        }
    }
    let sure = |one: &&(usize, At, usize)| each(one.1, one.2).all(|at| most[&at] == (one.2, 1));
    all.iter().filter(sure).map(|one| (one.0, one.1)).collect()
}

/// 起、止的写法。
fn marker(id: &str) -> [String; 2] {
    ["Start", "End"].map(|end| format!("<w:commentRange{end} w:id=\"{id}\"/>"))
}

/// 一段现成的记号里，是哪几条的起、哪几条的止。
fn named(xml: &str) -> Vec<(String, usize)> {
    let mut out = Vec::new();
    for (end, tag) in ["<w:commentRangeStart w:id=\"", "<w:commentRangeEnd w:id=\""]
        .iter()
        .enumerate()
    {
        let all = xml.split(tag).skip(1);
        out.extend(all.filter_map(|one| Some((one.split_once('"')?.0.to_string(), end))));
    }
    out
}

/// 另写过的拿走，新的放到各自挨着的字旁边。
fn put(
    overlay: &mut [Overlay<'_, '_>],
    puts: Vec<(usize, Slot, bool, Item)>,
    cuts: &HashSet<(usize, usize)>,
) {
    let mut beside: HashMap<(usize, usize, bool), Vec<Item>> = HashMap::new();
    for (region, slot, after, item) in puts {
        match slot {
            Slot::Insert(nth) => beside.entry((region, nth, after)).or_default().push(item),
            Slot::Item(nth) => {
                let around = overlay[region].around(nth);
                match after {
                    true => overlay[region].insert(around.end, SHUT, item),
                    false => overlay[region].insert(around.start, OPEN, item),
                }
            }
        }
    }
    if beside.is_empty() && cuts.is_empty() {
        return;
    }
    for (region, one) in overlay.iter_mut().enumerate() {
        let all = std::mem::take(&mut one.changes.inserts);
        for (nth, (place, phase, item)) in all.into_iter().enumerate() {
            let mut near = |after| beside.remove(&(region, nth, after)).unwrap_or_default();
            let (before, after) = (near(false), near(true));
            let cut = cuts.contains(&(region, nth));
            let all = before
                .into_iter()
                .chain((!cut).then_some(item))
                .chain(after);
            let all = all.map(|item| (place, phase, item));
            one.changes.inserts.extend(all);
        }
    }
}

/// 排好的一处在全文里的先后。
pub(super) fn key(book: &Book<'_>, region: &Region) -> (usize, i8) {
    match region.place {
        Place::There => (region.units.start, 0),
        Place::Before { paragraph, .. } => (unit_with(book, paragraph), -1),
        Place::After { paragraph, .. } => (unit_with(book, paragraph), 1),
        // 另写的注里没有原来的批注。
        Place::Note(nth) => (usize::MAX, nth as i8),
    }
}
