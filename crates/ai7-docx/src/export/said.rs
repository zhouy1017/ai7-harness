//! 作者批注里藏着的字：引出来的话里不带，另写一条时照样藏着。

use std::{
    collections::{HashMap, HashSet},
    iter::repeat_n,
};

use super::{
    Failed, Mark, Which,
    compose::Book,
    marks::Marks,
    seen::Seen,
    veil::alike,
    xml::{El, Part},
};
use crate::import::without_code;

/// 两条批注逐字比，最多比多少格。再长的只看用了哪些字。
const CELLS: usize = 4 << 20;

/// 引给人看的话：藏着的字不写出来，说有几个。
pub(super) fn spoken(letters: impl Iterator<Item = (char, bool)>) -> String {
    let mut out = String::new();
    let mut hidden = 0;
    for one in letters.map(Some).chain([None]) {
        if let Some((_, true)) = one {
            hidden += 1;
            continue;
        }
        if hidden > 0 {
            out.push_str(&format!(
                "（这里有 {hidden} 个字在原稿里是藏着的，没有写出来）"
            ));
            hidden = 0;
        }
        out.extend(one.map(|one| one.0));
    }
    out
}

/// 原件里的第几条批注，引给人看的话。
pub(super) fn quoted(book: &Book<'_>, comment: usize) -> String {
    let text = book.doc.comments[comment].text.chars();
    spoken(text.zip(book.said[comment].iter().copied()))
}

/// 要写的一条批注：照原件里的哪几条看，每个字藏不藏。
#[derive(Default)]
pub(super) struct Said {
    pub sources: Vec<usize>,
    pub veils: Vec<bool>,
    /// 说不准、写成了藏着的有几个字。
    pub doubts: usize,
}

/// 一字不差地配上的几对，从前往后。
fn pairs(old: &[char], new: &[char]) -> Vec<(usize, usize)> {
    let same = |one: &(&char, &char)| one.0 == one.1;
    let front = old.iter().zip(new).take_while(same).count();
    let (rest, tail) = (&old[front..], &new[front..]);
    let back = rest.iter().rev().zip(tail.iter().rev());
    let back = back.take_while(same).count();
    let (rest, tail) = (&rest[..rest.len() - back], &tail[..tail.len() - back]);
    let mut out: Vec<_> = (0..front).map(|at| (at, at)).collect();
    let wide = tail.len() + 1;
    if rest.len().saturating_mul(wide) <= CELLS {
        // 从这里往后最多还能配上几个。
        let mut best = vec![0_u32; (rest.len() + 1) * wide];
        for one in (0..rest.len()).rev() {
            for two in (0..tail.len()).rev() {
                best[one * wide + two] = match rest[one] == tail[two] {
                    true => best[(one + 1) * wide + two + 1] + 1,
                    false => best[(one + 1) * wide + two].max(best[one * wide + two + 1]),
                };
            }
        }
        let (mut one, mut two) = (0, 0);
        while one < rest.len() && two < tail.len() {
            if rest[one] == tail[two] {
                out.push((front + one, front + two));
                (one, two) = (one + 1, two + 1);
            } else if best[(one + 1) * wide + two] >= best[one * wide + two + 1] {
                one += 1;
            } else {
                two += 1;
            }
        }
    }
    let (old, new) = (old.len() - back, new.len() - back);
    out.extend((0..back).map(|at| (old + at, new + at)));
    out
}

impl Said {
    /// 照原件里的这一条，再看一遍 `text` 里哪几个字该藏着：留下来的照原来；原来藏着、现在没有了的字，新写的
    /// 里面又有一样的，分不出来，也藏着。
    fn like(&mut self, book: &Book<'_>, comment: usize, text: &[char]) {
        let old: Vec<char> = book.doc.comments[comment].text.chars().collect();
        let veils = &book.said[comment];
        let mut kept = vec![None; text.len()];
        let mut gone: HashMap<char, usize> = HashMap::new();
        let all = pairs(&old, text);
        // 大半都不一样了的，碰巧一样的字也算说不准。
        let far = all.len() * 2 < old.len().max(text.len());
        let mut all = all.into_iter().peekable();
        for (at, (letter, veil)) in old.iter().zip(veils).enumerate() {
            match all.next_if(|one| one.0 == at) {
                Some((_, now)) => {
                    kept[now] = Some(*veil);
                    self.doubts += usize::from(far && *veil);
                }
                None if *veil && !letter.is_whitespace() => *gone.entry(*letter).or_default() += 1,
                None => {}
            }
        }
        for (at, letter) in text.iter().enumerate() {
            let veil = kept[at].unwrap_or_else(|| {
                let left = gone.get_mut(letter).filter(|left| **left > 0);
                let left = left.map(|left| *left -= 1).is_some();
                self.doubts += usize::from(left);
                left
            });
            self.veils[at] |= veil;
        }
        self.sources.push(comment);
    }
}

/// 有藏着的字的那几条里，和这句话一字不差的。末尾的短号不算。
fn exact(book: &Book<'_>, text: &str) -> Vec<usize> {
    let all = book.said.iter().enumerate();
    let all = all.filter(|one| one.1.contains(&true)).map(|one| one.0);
    let same = |at: &usize| {
        let old = &*book.doc.comments[*at].text;
        old == text || without_code(old) == Some(text)
    };
    all.filter(same).collect()
}

/// 从这里导出去、又收回来的批注，书库里不记它是原件的哪一条：改过几个字的，找最像的那一条。
/// 一半以上的字不一样的，就不是它。
fn closest(book: &Book<'_>, text: &[char]) -> Option<usize> {
    let all = book.said.iter().enumerate();
    let all = all
        .filter(|one| one.1.contains(&true))
        .filter_map(|(at, _)| {
            let old = &*book.doc.comments[at].text;
            let old: Vec<char> = without_code(old).unwrap_or(old).chars().collect();
            let long = old.len().max(text.len());
            if old.len().min(text.len()) * 2 < long {
                return None;
            }
            let same = pairs(&old, text).len();
            (same * 2 >= long).then_some((same, at))
        });
    all.max_by_key(|&(same, at)| (same, std::cmp::Reverse(at)))
        .map(|one| one.1)
}

/// 一条标记写成批注：作者的照原件里它那一条，别的看是不是从原件里收来的。`text` 是要写的话，前面可以多几个字。
pub(super) fn carried(book: &Book<'_>, mark: &Mark, text: &str) -> Said {
    let mut out = Said {
        veils: vec![false; text.chars().count()],
        ..Said::default()
    };
    // 并入正文的，原件里的批注不成标记，照原件抄。
    if !book.marked {
        return out;
    }
    let body = mark.body.as_deref().unwrap_or_default();
    let body = if text.ends_with(body) { body } else { text };
    let letters: Vec<char> = body.chars().collect();
    let mut guessed = false;
    let sources = match mark.imported.map(|one| one.which) {
        Some(Which::Comment(at)) => {
            let own = book.base.comments[at as usize].comment;
            own.into_iter().collect()
        }
        Some(Which::Suggestion(_)) => Vec::new(),
        None => {
            let mut all = exact(book, body);
            if all.is_empty() {
                all.extend(closest(book, &letters));
                guessed = true;
            }
            all
        }
    };
    let front = out.veils.len() - letters.len();
    let mut mine = Said {
        veils: vec![false; letters.len()],
        ..Said::default()
    };
    for at in sources {
        if book.said[at].contains(&true) {
            mine.like(book, at, &letters);
        }
    }
    if guessed {
        mine.doubts = mine.veils.iter().filter(|one| **one).count();
    }
    out.veils[front..].copy_from_slice(&mine.veils);
    Said {
        veils: out.veils,
        ..mine
    }
}

/// 一条回复。回复改不了，只认一字不差的。
pub(super) fn replied(book: &Book<'_>, text: &str) -> Said {
    let letters: Vec<char> = text.chars().collect();
    let mut out = Said {
        veils: repeat_n(false, letters.len()).collect(),
        ..Said::default()
    };
    if book.marked {
        for at in exact(book, text) {
            out.like(book, at, &letters);
        }
    }
    out
}

/// 一条批注里的字，各看不看得见。自检用的，和导入各数各的。
fn heard(element: &El, seen: &Seen<'_>) -> Vec<(char, bool)> {
    fn walk<'e>(
        element: &'e El,
        seen: &Seen<'_>,
        (paragraph, run): (Option<&'e El>, Option<&'e El>),
        out: &mut Vec<(char, bool)>,
    ) {
        for one in &element.kids {
            match one.name.as_str() {
                "w:pPr" | "w:rPr" | "mc:Fallback" => {}
                "w:t" | "w:delText" | "m:t" => {
                    let look = run.and_then(|run| run.child("w:rPr"));
                    let veil = paragraph
                        .filter(|_| run.is_some())
                        .and_then(|one| seen.word(&seen.paragraph(one), look).veil);
                    let letters = one.text.chars();
                    out.extend(letters.map(|one| (one, alike(one, veil, None))));
                }
                "w:p" => walk(one, seen, (Some(one), None), out),
                "w:r" => walk(one, seen, (paragraph, Some(one)), out),
                _ => walk(one, seen, (paragraph, run), out),
            }
        }
    }
    let mut out = Vec::new();
    walk(element, seen, (None, None), &mut out);
    out
}

/// 一份文件的批注部件，和它照着的样式表。
pub(super) struct Remarks {
    pub comments: Option<Part>,
    pub styles: Option<Part>,
}

impl Remarks {
    /// 每条批注里，每个字有几个、看得见的有几个。
    fn counts(&self) -> HashMap<&str, HashMap<char, [usize; 2]>> {
        let styles = self.styles.as_ref().map(|part| &part.root);
        let part = self.comments.as_ref().map(|part| &part.root);
        let seen = Seen::new(styles, part.into_iter());
        let all = part.iter().flat_map(|part| &part.kids);
        let all = all.filter_map(|one| {
            let mut out: HashMap<char, [usize; 2]> = HashMap::new();
            for (letter, shown) in heard(one, &seen) {
                let count = out.entry(letter).or_default();
                count[0] += 1;
                count[1] += usize::from(shown);
            }
            Some((one.attr("w:id")?, out))
        });
        all.collect()
    }
}

/// 写出去的批注里，看得见的字不比原件那一条多，多出来的只能是新写的；引出来的话里没有整条照抄藏着的字。
/// `old`、`new` 是原件的和写好的。
pub(super) fn sound(
    book: &Book<'_>,
    marks: &Marks<'_>,
    old: &Remarks,
    new: &Remarks,
) -> Result<(), Failed> {
    let (old, new) = (old.counts(), new.counts());
    for comment in &marks.comments {
        let now = new.get(&*comment.number.to_string());
        for &source in &comment.sources {
            let was = old.get(&*book.doc.comments[source].id);
            let leaks = |(letter, [total, shown]): (&char, &[usize; 2])| {
                let was = was.and_then(|one| one.get(letter)).copied();
                let [before, seen] = was.unwrap_or_default();
                !letter.is_whitespace() && *shown > seen + total.saturating_sub(before)
            };
            if now.into_iter().flatten().any(leaks) {
                return Err(Failed::broken("批注里藏着的字露出来了"));
            }
        }
    }
    let told: HashSet<&str> = marks.lost.iter().map(|one| &*one.body).collect();
    for one in &book.doc.comments {
        let mut all = old.get(&*one.id).into_iter().flatten();
        if told.contains(&*one.text) && all.any(|one| one.1[0] > one.1[1]) {
            return Err(Failed::broken("引出来的批注里有藏着的字"));
        }
    }
    Ok(())
}
