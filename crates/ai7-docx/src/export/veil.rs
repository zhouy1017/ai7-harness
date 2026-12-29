//! 每个字藏不藏、怎么藏的。稿面上怎么标的就怎么写，不照旁边的字推。
//!
//! 夹着看不见的字符（零宽）的那一种不算：看不见的就是那几个字符，不是格式，字照抄它就在。

use std::collections::HashMap;

use ai7_protocol::ops::{
    import::HiddenWhy,
    manuscript::{Anchor, Anchored},
};

use crate::import::Concealed;

/// 看得见的没有。
pub(super) type Veil = Option<HiddenWhy>;

pub(super) fn veil(why: HiddenWhy) -> Veil {
    (why != HiddenWhy::ZeroWidth).then_some(why)
}

/// 这个字这样写和那样写，看着一样不一样。空白的颜色看不出来，换行没有样子。
pub(super) fn alike(letter: char, one: Veil, two: Veil) -> bool {
    let colour = |one: Veil| one.is_none_or(|one| one == HiddenWhy::SameColour);
    one == two || letter == '\n' || letter.is_whitespace() && colour(one) && colour(two)
}

/// 几种叠在一起时算哪一种，和导入认的先后一样。
fn over(one: Veil, two: Veil) -> Veil {
    let rank = |one: Veil| match one {
        Some(HiddenWhy::Hidden) => 3,
        Some(HiddenWhy::TooSmall) => 2,
        Some(HiddenWhy::SameColour) => 1,
        _ => 0,
    };
    if rank(two) > rank(one) { two } else { one }
}

/// 一截字里每个字的样子。`all` 是藏着的几截：起、止（UTF-16 码元）、怎么藏的。碰到一点边的都算藏着。
pub(super) fn letters(text: &str, all: impl Iterator<Item = (u32, u32, HiddenWhy)>) -> Vec<Veil> {
    // 每个字到第几个码元为止。
    let ends: Vec<u32> = text
        .chars()
        .scan(0, |at, letter| {
            *at += letter.len_utf16() as u32;
            Some(*at)
        })
        .collect();
    let mut out = vec![None; ends.len()];
    for (start, end, why) in all {
        let first = ends.partition_point(|&one| one <= start);
        let mut from = first.checked_sub(1).map_or(0, |before| ends[before]);
        for (one, &to) in out[first..].iter_mut().zip(&ends[first..]) {
            if from >= end {
                break;
            }
            *one = over(*one, veil(why));
            from = to;
        }
    }
    out
}

/// 一份稿件各段的字。没有藏着的字的段不记。
#[derive(Default)]
pub(super) struct Veils(HashMap<usize, Vec<Veil>>);

impl Veils {
    /// 现稿的。
    pub(super) fn marked<'a>(all: impl Iterator<Item = (&'a str, &'a [Anchor])>) -> Self {
        let each = all.enumerate().filter_map(|(at, (text, anchors))| {
            let mut mine = anchors.iter().filter_map(|one| match one.what {
                Anchored::Hidden { end, why } if one.at < end => Some((one.at, end, why)),
                _ => None,
            });
            let first = mine.next()?;
            Some((at, letters(text, std::iter::once(first).chain(mine))))
        });
        Self(each.collect())
    }

    /// 原件重读出来的。
    pub(super) fn read<'a>(hidden: &[Concealed], text: impl Fn(usize) -> &'a str) -> Self {
        let mut spans: HashMap<usize, Vec<(u32, u32, HiddenWhy)>> = HashMap::new();
        for one in hidden {
            let mine = spans.entry(one.paragraph).or_default();
            mine.push((one.start, one.end, one.why));
        }
        let each = spans
            .into_iter()
            .map(|(at, mine)| (at, letters(text(at), mine.into_iter())));
        Self(each.collect())
    }

    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// 第几段的第几个字。
    pub(super) fn at(&self, paragraph: usize, nth: usize) -> Veil {
        let mine = self.0.get(&paragraph);
        mine.and_then(|all| all.get(nth).copied()).flatten()
    }

    /// 这一段和 `other` 的那一段，字一样时每个字的样子也一样不一样。
    pub(super) fn same(&self, at: usize, other: &Self, there: usize, text: &str) -> bool {
        if !self.0.contains_key(&at) && !other.0.contains_key(&there) {
            return true;
        }
        let mut all = text.chars().enumerate();
        all.all(|(nth, one)| alike(one, self.at(at, nth), other.at(there, nth)))
    }
}

/// 逐字比的时候，藏法不同的同一个字当成两个字：配上了就会照那一边的样子写。
#[derive(Default)]
pub(super) struct Coded(HashMap<(char, HiddenWhy), char>);

impl Coded {
    pub(super) fn letter(&mut self, letter: char, veil: Veil) -> char {
        let Some(why) = veil.filter(|_| !alike(letter, veil, None)) else {
            return letter;
        };
        // 稿件里不会有的字。真的用完了会重，配错的逃不过写完以后的逐字核对。
        let next = 0x10_0000 + self.0.len() as u32 % 0xFFFE;
        let next = char::from_u32(next).unwrap_or(letter);
        *self.0.entry((letter, why)).or_insert(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 有两个码元的字、碰着一半的、叠在一起的，都和一截一截对着看的结果一样。
    #[test]
    fn spans_mark_every_letter_they_touch() {
        use HiddenWhy::{Hidden, SameColour, TooSmall};
        let text = "甲𠮷乙a𠮷丙";
        let whys = [Hidden, TooSmall, SameColour];
        let mut all = Vec::new();
        for start in 0..=9_u32 {
            for end in 0..=9 {
                all.push((start, end, whys[(start * 3 + end) as usize % 3]));
            }
        }
        for one in &all {
            for two in &all {
                let mut at = 0;
                let slow = text.chars().map(|letter| {
                    let from = at;
                    at += letter.len_utf16() as u32;
                    let mine = [one, two]
                        .into_iter()
                        .filter(|one| from < one.1 && at > one.0);
                    mine.fold(None, |veil, one| over(veil, Some(one.2)))
                });
                let slow: Vec<Veil> = slow.collect();
                assert_eq!(
                    letters(text, [*one, *two].into_iter()),
                    slow,
                    "{one:?} {two:?}"
                );
            }
        }
    }
}
