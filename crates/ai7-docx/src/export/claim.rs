//! 新写的字是不是从原件的别处搬来的：剪了又贴、拆了又并，稿子里只剩下字，粗体、斜体要从原处认回来。
//!
//! 只认原处已经没有了的字。紧接着前后认准了的字的，再短也算；别的先要连着几个字一样才算。剩下的
//! 单个字，没有了的里面只有一处一样，或者几处的格式都一样，也认；格式不一样的不猜。
//!
//! 只管粗体、斜体这些。藏不藏照稿面，不靠这里认。

use std::collections::{HashMap, HashSet};

use super::{
    compose::{Book, Region, rank},
    leaves::{Kind, Leaves},
    plan::{Ed, What},
    xml::El,
};
use crate::model::View;

/// 离得远的，要连着这么多字一样。
const FAR: usize = 4;
/// 同一段、相邻两段里的，要连着这么多。
const NEAR: usize = 2;
/// 一样的地方太多时，只看头几处。
const TRIES: usize = 64;
/// 往前后找同一个字，最多跳过多少个。
const SKIP: usize = 32;

/// 原件里的一个字。
struct Old {
    letter: char,
    run: u32,
    /// 第几个记号。稿件里没有的没有。
    tok: Option<u32>,
    paragraph: u32,
    /// 原处没有了，还没被认走。
    free: bool,
}

/// 写出来的一个字。
struct New {
    letter: char,
    /// 第几处的第几项。
    place: (usize, usize),
    /// 正文、脚注还是尾注，挨着原件的第几段。
    part: u8,
    near: u32,
    /// 现稿的第几段。建议换上的没有。
    current: Option<usize>,
    /// 是原件的第几个字。
    from: Option<usize>,
    /// 只凭这一个字一样认的。
    chance: bool,
}

/// 一截字的格式写成一行，好比一样不一样。格式怎么变过的记录不算。
fn spell(look: &El, out: &mut String) {
    for one in look.kids.iter().filter(|one| one.name != "w:rPrChange") {
        out.push_str(&one.name);
        for (name, value) in &one.attrs {
            out.push_str(&format!(" {name}={value:?}"));
        }
        out.push('(');
        spell(one, out);
        out.push(')');
    }
}

struct Claim<'b, 'a> {
    book: &'b Book<'a>,
    old: Vec<Old>,
    new: Vec<New>,
}

/// 认出来的，格式照原处写。
pub(super) fn claim(
    book: &Book<'_>,
    leaves: &Leaves<'_>,
    live: &dyn Fn(usize, usize) -> bool,
    regions: &mut [Region],
) {
    // 一个新字也没有的不用认。
    let fresh = |region: &Region| {
        let mut all = region.items.iter();
        all.any(|item| matches!(item.what, What::New(_)))
    };
    if !regions.iter().any(fresh) {
        return;
    }
    let mut claim = Claim::new(book, leaves, live, regions);
    claim.along(0);
    claim.matching(FAR);
    claim.along(0);
    claim.matching(NEAR);
    claim.along(SKIP);
    claim.alone();
    claim.along(SKIP);
    claim.single(leaves);
    for one in claim.new {
        let item = &mut regions[one.place.0].items[one.place.1];
        if let (What::New(_), Some(from)) = (&item.what, one.from) {
            item.look = Some(claim.old[from].run);
            item.from = claim.old[from].tok;
            item.chance |= one.chance;
        }
    }
}

impl<'b, 'a> Claim<'b, 'a> {
    fn new(
        book: &'b Book<'a>,
        leaves: &Leaves<'_>,
        live: &dyn Fn(usize, usize) -> bool,
        regions: &[Region],
    ) -> Self {
        let mut old = Vec::new();
        let mut at_of: HashMap<u32, usize> = HashMap::new();
        for (tok, one) in (0..).zip(&leaves.toks) {
            let Some(leaf) = leaves.leaves.get(one.leaf as usize) else {
                continue;
            };
            // 注音里的字，格式照里层的认。
            let Some(run) = leaves.run(tok) else { continue };
            let mut push = |letter, free| -> usize {
                old.push(Old {
                    letter,
                    run,
                    tok: matches!(one.kind, Kind::Char(_)).then_some(tok),
                    paragraph: one.paragraph,
                    free,
                });
                old.len() - 1
            };
            match one.kind {
                Kind::Char(letter) => {
                    at_of.insert(tok, push(letter, false));
                }
                // 作者插入的字，接受了的、换了地方的，在稿件里另写。
                Kind::Unread if leaf.text && book.view == View::Original => {
                    let revision = leaf.revised.inserted;
                    let kept = revision.is_some_and(|nth| live(one.paragraph as usize, nth));
                    let text = leaf.el.text.chars();
                    text.for_each(|letter| _ = push(letter, !kept));
                }
                _ => {}
            }
        }
        let mut order: Vec<usize> = (0..regions.len()).collect();
        let first = |nth: &usize| regions[*nth].items.iter().find_map(|item| item.at);
        order.sort_by_key(first);
        let mut new = Vec::new();
        for nth in order {
            let start = new.len();
            let mut near = None;
            let mut part = None;
            for (at, item) in regions[nth].items.iter().enumerate() {
                part = part.or(item.at.map(|at| rank(book.paragraph(at.0).part)));
                let own = item.at.and_then(|at| book.base_of[at.0]);
                near = own
                    .map(|laid| book.base.paragraphs[laid].from[0] as u32)
                    .or(near);
                let (letter, from) = match item.what {
                    // 拆开重写的，本来就知道是哪一个。
                    What::New(letter) => {
                        let from = item.from.and_then(|tok| at_of.get(&tok));
                        (letter, from.copied())
                    }
                    // 到了段末，后面的挨着后面的。
                    What::Break(_) => {
                        near = None;
                        continue;
                    }
                    What::Orig(tok) | What::Copy(tok) => {
                        if matches!(leaves.toks[tok as usize].kind, Kind::End(_)) {
                            near = None;
                        }
                        let Some(&from) = at_of.get(&tok) else {
                            continue;
                        };
                        // 建议去掉的也算：换上的字里可以有和它一样的。
                        if item.ed == Ed::Deleted || item.sg.is_some_and(|sg| !sg.add) {
                            old[from].free = true;
                            near = Some(old[from].paragraph);
                            continue;
                        }
                        near = Some(old[from].paragraph);
                        (old[from].letter, Some(from))
                    }
                    _ => continue,
                };
                new.push(New {
                    letter,
                    place: (nth, at),
                    part: 0,
                    near: near.unwrap_or(u32::MAX),
                    current: item.at.map(|at| at.0),
                    from,
                    chance: false,
                });
            }
            // 段首的还不知道挨着谁，照后面的。
            let mut near = near.unwrap_or(0);
            for one in new[start..].iter_mut().rev() {
                (one.part, near) = (
                    part.unwrap_or(0),
                    if one.near == u32::MAX { near } else { one.near },
                );
                one.near = near;
            }
        }
        // 原处删掉、又整个抄到别处的，已经有主了。
        for one in &new {
            if let Some(from) = one.from {
                old[from].free = false;
            }
        }
        Self { book, old, new }
    }

    fn part(&self, at: usize) -> u8 {
        rank(self.book.doc.paragraphs[self.old[at].paragraph as usize].part)
    }

    fn fits(&self, nth: usize, at: usize) -> bool {
        let (old, new) = (&self.old[at], &self.new[nth]);
        old.free && new.from.is_none() && old.letter == new.letter && self.part(at) == new.part
    }

    fn take(&mut self, nth: usize, at: usize) {
        self.new[nth].from = Some(at);
        self.old[at].free = false;
    }

    /// 接着认准了的字往后、往前认。`skip`：中间原件里最多隔着几个字，新写的隔着几个字。
    fn along(&mut self, skip: usize) {
        let mut last = None;
        for nth in 0..self.new.len() {
            if let Some(from) = self.new[nth].from {
                last = Some((nth, from));
                continue;
            }
            let Some((_, from)) = last.filter(|one| nth - one.0 <= 1 + skip) else {
                continue;
            };
            let end = self.old.len().min(from + 2 + skip);
            let found = (from + 1..end).find(|&at| self.fits(nth, at));
            if let Some(at) = found {
                self.take(nth, at);
                last = Some((nth, at));
            }
        }
        last = None;
        for nth in (0..self.new.len()).rev() {
            if let Some(from) = self.new[nth].from {
                last = Some((nth, from));
                continue;
            }
            let Some((_, from)) = last.filter(|one| one.0 - nth <= 1 + skip) else {
                continue;
            };
            let start = from.saturating_sub(1 + skip);
            let found = (start..from).rev().find(|&at| self.fits(nth, at));
            if let Some(at) = found {
                self.take(nth, at);
                last = Some((nth, at));
            }
        }
    }

    /// 整段只有几个字、一个也没认出来的：原件里没有了的字里只有一处一样的，就是从那里搬来的。
    fn alone(&mut self) {
        let mut start = 0;
        while start < self.new.len() {
            let current = self.new[start].current;
            let same = |one: &&New| one.current == current;
            let length = self.new[start..].iter().take_while(same).count();
            let mine = start..start + length;
            start += length;
            let open = self.new[mine.clone()].iter().all(|one| one.from.is_none());
            if current.is_none() || length >= FAR || !open {
                continue;
            }
            let all = 0..(self.old.len() + 1).saturating_sub(length);
            let mut all =
                all.filter(|&at| (0..length).all(|one| self.fits(mine.start + one, at + one)));
            if let (Some(at), None) = (all.next(), all.next()) {
                (0..length).for_each(|one| self.take(mine.start + one, at + one));
            }
        }
    }

    /// 还没认出来的，一个字一个字认。
    fn single(&mut self, leaves: &Leaves<'_>) {
        let open = self.new.iter().filter(|one| one.from.is_none());
        let wanted: HashSet<(u8, char)> = open.map(|one| (one.part, one.letter)).collect();
        // 没有了的字，照字和格式分开放，后面的在前。
        let mut index: HashMap<(u8, char), HashMap<String, Vec<usize>>> = HashMap::new();
        let mut looks: HashMap<u32, String> = HashMap::new();
        for at in (0..self.old.len()).rev().filter(|&at| self.old[at].free) {
            let key = (self.part(at), self.old[at].letter);
            if wanted.contains(&key) {
                let run = self.old[at].run;
                let look = looks.entry(run).or_insert_with(|| {
                    let mut out = String::new();
                    let look = leaves.look(run);
                    look.iter().for_each(|look| spell(look, &mut out));
                    out
                });
                let same = index.entry(key).or_default();
                same.entry(look.clone()).or_default().push(at);
            }
        }
        for nth in 0..self.new.len() {
            let one = &self.new[nth];
            if one.from.is_some() {
                continue;
            }
            let Some(all) = index.get_mut(&(one.part, one.letter)) else {
                continue;
            };
            let mut left = all.values_mut().filter(|one| !one.is_empty());
            if let (Some(one), None) = (left.next(), left.next())
                && let Some(at) = one.pop()
            {
                self.take(nth, at);
                self.new[nth].chance = true;
            }
        }
    }

    /// 从前往后，连着 `least` 个字以上一样的，认最长的一处。
    fn matching(&mut self, least: usize) {
        let mut index: HashMap<Vec<char>, Vec<usize>> = HashMap::new();
        for at in 0..self.old.len().saturating_sub(least - 1) {
            let words = &self.old[at..at + least];
            if words.iter().all(|one| one.free) {
                let words = words.iter().map(|one| one.letter).collect();
                index.entry(words).or_default().push(at);
            }
        }
        let mut nth = 0;
        while nth + least <= self.new.len() {
            let words = &self.new[nth..nth + least];
            if words.iter().any(|one| one.from.is_some()) {
                nth += 1;
                continue;
            }
            let near = self.new[nth].near;
            let words: Vec<char> = words.iter().map(|one| one.letter).collect();
            let close = |at: &&usize| least >= FAR || self.old[**at].paragraph.abs_diff(near) <= 1;
            let all = index.get(&words).into_iter().flatten().filter(close);
            let length = |at: usize| {
                let most = (self.new.len() - nth).min(self.old.len() - at);
                (0..most)
                    .take_while(|&one| self.fits(nth + one, at + one))
                    .count()
            };
            // 一样长的，要离得最近的。
            let far = |at: usize| self.old[at].paragraph.abs_diff(near);
            let best = all
                .take(TRIES)
                .map(|&at| (length(at), std::cmp::Reverse(far(at)), at))
                .max();
            match best.filter(|one| one.0 >= least) {
                Some((length, _, at)) => {
                    (0..length).for_each(|one| self.take(nth + one, at + one));
                    nth += length;
                }
                None => nth += 1,
            }
        }
    }
}
