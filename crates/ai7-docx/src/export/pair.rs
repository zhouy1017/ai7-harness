//! 谁是谁：现稿里的锚点、作者的批注和修订，各是原件里的哪一个。
//!
//! 批注和修订只认导入时的编号。锚点没有编号，长得一样的（两个公式）按所在的段和位置认：
//! 原来的位置随着改动会挪到哪里，就认那里的那一个；段落并走、拆走了的，认离得最近的。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use ai7_protocol::{
    ids::ParagraphId,
    ops::{
        manuscript::Part,
        marks::{MarkKind, MarkSource},
    },
};
use ai7_text::{TextRange, clusters, fingerprint};

use super::{
    Blocked, BlockedWhy, Failed, Imported, Mark, Origin, Request, Which, marks::signed,
    plan::carried,
};
use crate::import::{Manuscript, Suggestion};

/// 先后不乱地配：位置正好相同的先配，剩下的夹在中间按先后配。两边都从小到大。
fn align(olds: &[u64], news: &[u64]) -> Vec<(usize, usize)> {
    if olds.len() == news.len() {
        return (0..olds.len()).map(|at| (at, at)).collect();
    }
    let mut exact = Vec::new();
    let (mut one, mut two) = (0, 0);
    while one < olds.len() && two < news.len() {
        match olds[one].cmp(&news[two]) {
            std::cmp::Ordering::Equal => {
                exact.push((one, two));
                (one, two) = (one + 1, two + 1);
            }
            std::cmp::Ordering::Less => one += 1,
            std::cmp::Ordering::Greater => two += 1,
        }
    }
    let mut all = Vec::new();
    let (mut one, mut two) = (0, 0);
    for (to_old, to_new) in exact.into_iter().chain([(olds.len(), news.len())]) {
        while one < to_old && two < to_new {
            all.push((one, two));
            (one, two) = (one + 1, two + 1);
        }
        if to_old < olds.len() {
            all.push((to_old, to_new));
        }
        (one, two) = (to_old + 1, to_new + 1);
    }
    all
}

/// 原件里的全部锚点，按先后。
#[derive(Default)]
pub(super) struct Anchors {
    pub keys: Vec<String>,
    /// 在原件稿件的第几段、第几个 UTF-16 码元以前。
    pub laid: Vec<usize>,
    pub at: Vec<u32>,
    /// 原件稿件第几段的头一个锚点是第几个；多一格收尾。
    pub first: Vec<u32>,
}

impl Anchors {
    pub(super) fn of(&self, laid: usize) -> std::ops::Range<u32> {
        self.first[laid]..self.first[laid + 1]
    }
}

/// 现稿的一段：原来是哪一段，两边的文字。
#[derive(Clone, Copy)]
pub(super) struct Side<'a> {
    pub base: Option<usize>,
    pub old: &'a str,
    pub new: &'a str,
}

/// 现稿每一段的锚点（位置和叫什么）各是全书第几个。找不到的返回它在第几段。
pub(super) fn anchors(
    known: &Anchors,
    sides: &[Side<'_>],
    now: &[Vec<(u32, String)>],
) -> Result<Vec<Vec<u32>>, usize> {
    let mut found: Vec<Vec<Option<u32>>> = now.iter().map(|one| vec![None; one.len()]).collect();
    let mut left: HashMap<&str, BTreeSet<u32>> = HashMap::new();
    for (at, key) in known.keys.iter().enumerate() {
        left.entry(key).or_default().insert(at as u32);
    }
    for (at, side) in sides.iter().enumerate() {
        let Some(base) = side.base.filter(|_| !now[at].is_empty()) else {
            continue;
        };
        let mine = known.of(base);
        let same = mine.len() == now[at].len()
            && mine
                .clone()
                .zip(&now[at])
                .all(|(id, one)| known.keys[id as usize] == one.1);
        if same {
            for (nth, id) in mine.enumerate() {
                found[at][nth] = Some(id);
            }
        } else {
            let places: Vec<u32> = mine.clone().map(|id| known.at[id as usize]).collect();
            let places = carried(side.old, side.new, &places);
            let mut groups: BTreeMap<&str, (Vec<u32>, Vec<usize>)> = BTreeMap::new();
            for id in mine.clone() {
                groups
                    .entry(&known.keys[id as usize])
                    .or_default()
                    .0
                    .push(id);
            }
            for (nth, one) in now[at].iter().enumerate() {
                if let Some(group) = groups.get_mut(&*one.1) {
                    group.1.push(nth);
                }
            }
            for (ids, ones) in groups.values() {
                let place = |id: &u32| u64::from(places[(id - mine.start) as usize]);
                let olds: Vec<u64> = ids.iter().map(place).collect();
                let news: Vec<u64> = ones.iter().map(|&nth| u64::from(now[at][nth].0)).collect();
                for (one, two) in align(&olds, &news) {
                    found[at][ones[two]] = Some(ids[one]);
                }
            }
        }
        for id in found[at].iter().flatten() {
            if let Some(set) = left.get_mut(&*known.keys[*id as usize]) {
                set.remove(id);
            }
        }
    }
    // 跟着拆段、并段到了别的段里的：在前后两个认得的段之间找，没有再找最近的。
    // 注号和图说得出自己是哪一个，先认；公式、文本框都叫一样的，后认。
    for alike in [false, true] {
        let mut before = 0;
        for (at, one) in now.iter().enumerate() {
            before = sides[at].base.unwrap_or(before);
            for (nth, (_, key)) in one.iter().enumerate() {
                if found[at][nth].is_some() || key.starts_with("o:") != alike {
                    continue;
                }
                let from = known.first[before.min(known.first.len() - 1)];
                let set = left.get_mut(&**key);
                // 一个图形里有文本框又有图：图认出来了，挨着它的就是同一个图形里的。
                let beside = [
                    found[at]
                        .get(nth + 1)
                        .and_then(|one| (*one)?.checked_sub(1)),
                    nth.checked_sub(1).and_then(|nth| Some(found[at][nth]? + 1)),
                ];
                let pick = set.as_ref().and_then(|set| {
                    let mut beside = beside.into_iter().flatten();
                    let same = beside.find(|id| set.contains(id));
                    let next = same.or_else(|| set.range(from..).next().copied());
                    next.or_else(|| set.range(..from).next_back().copied())
                });
                found[at][nth] = match pick {
                    Some(id) => {
                        set.into_iter().for_each(|set| {
                            set.remove(&id);
                        });
                        Some(id)
                    }
                    // 用过了又来一个：图认得出是哪一个，照抄；公式这些分不清，一条注不能有两个注号。
                    None if key.starts_with("i:") => {
                        let same = known.keys.iter().position(|one| one == key);
                        Some(same.ok_or(at)? as u32)
                    }
                    None => return Err(at),
                };
            }
        }
    }
    Ok(found
        .into_iter()
        .map(|one| one.into_iter().flatten().collect())
        .collect())
}

/// 一条标记刚导入时是什么：种类、在哪里、谁写的、写了什么、带着哪几条回复。
struct Born<'a> {
    suggestion: bool,
    /// 段落的部分、第几段、第几截。
    place: (Part, u32, u32),
    range: (u32, u32),
    author: &'a str,
    words: &'a str,
    replies: Vec<(&'a str, &'a str)>,
}

impl Born<'_> {
    fn digest(&self) -> [u8; 16] {
        // 摘要存在书库里，这里的写法一个字都不能改，改了旧稿就导不出来。
        let kind = if self.suggestion {
            "suggestion"
        } else {
            "comment"
        };
        let part = match self.place.0 {
            Part::Body => "body",
            Part::Footnote => "footnote",
            Part::Endnote => "endnote",
        };
        let ((_, number, piece), (start, end)) = (self.place, self.range);
        let mut all = format!("1 {kind} {part} {number} {piece} {start} {end}");
        let replies = self.replies.iter().flat_map(|one| [signed(one.0), one.1]);
        for one in [signed(self.author), self.words].into_iter().chain(replies) {
            // 写上长度，挨着的两样不会串成一样的。
            all += &format!(" {}:{one}", one.len());
        }
        fingerprint(&all).to_be_bytes()
    }
}

impl Imported {
    /// `mark` 是刚导入、编辑还没动过的样子，`from` 是它所在那一段的来处。
    pub fn new(which: Which, mark: &Mark, from: &Origin) -> Self {
        let author = match &mark.source {
            MarkSource::Author { name } => name,
            _ => "",
        };
        let born = Born {
            suggestion: mark.kind == MarkKind::Suggestion,
            place: (from.part, from.number, from.piece),
            range: (mark.start, mark.end),
            author,
            words: words(mark),
            replies: mark
                .replies
                .iter()
                .map(|one| (&*one.author, &*one.body))
                .collect(),
        };
        Self {
            which,
            digest: born.digest(),
        }
    }
}

/// 建议换上的字，或者批注的话。
fn words(mark: &Mark) -> &str {
    let words = match mark.kind {
        MarkKind::Suggestion => &mark.replacement,
        _ => &mark.body,
    };
    words.as_deref().unwrap_or_default()
}

/// 作者的每一条标记是原件里的第几条建议或者批注，只认导入编号，对不上就不导。
/// 编辑改写过的，编号照样对得上，可已经不是原件里那一条了，给空的。
pub(super) fn originals(
    request: &Request<'_>,
    base: &Manuscript,
    index: &HashMap<ParagraphId, usize>,
) -> Result<Vec<Option<usize>>, Failed> {
    let mut taken = HashSet::new();
    let mut all = Vec::with_capacity(request.marks.len());
    for mark in request.marks {
        let refuse = |detail| {
            Err(Failed::Blocked(Blocked {
                why: BlockedWhy::Imported,
                paragraph: index.get(&mark.paragraph).map(|_| mark.paragraph),
                detail,
                mark: Some(mark.id),
            }))
        };
        let MarkSource::Author { name } = &mark.source else {
            if mark.imported.is_some() {
                return refuse("不是作者的标记却有导入编号");
            }
            all.push(None);
            continue;
        };
        let Some(imported) = mark.imported else {
            return refuse("作者的标记没有导入编号");
        };
        let born = |suggestion, paragraph: usize, range| {
            let laid = &base.paragraphs[paragraph];
            Born {
                suggestion,
                place: (laid.part, laid.place.number, laid.place.piece),
                range,
                author: "",
                words: "",
                replies: Vec::new(),
            }
        };
        let found = match imported.which {
            Which::Suggestion(at) => base.suggestions.get(at as usize).map(|one| {
                let born = Born {
                    author: &one.author,
                    words: &one.replacement,
                    ..born(true, one.paragraph, (one.start, one.end))
                };
                (at as usize, born)
            }),
            Which::Comment(at) => base.comments.get(at as usize).map(|one| {
                let replies = one.replies.iter();
                let born = Born {
                    author: &one.author,
                    words: &one.body,
                    replies: replies.map(|one| (&*one.author, &*one.body)).collect(),
                    ..born(false, one.paragraph, (one.start, one.end))
                };
                (at as usize, born)
            }),
        };
        let Some((at, born)) = found else {
            return refuse("导入编号超出了原件里的条数");
        };
        if !taken.insert(imported.which) {
            return refuse("两条标记用了同一个导入编号");
        }
        if signed(name) != signed(born.author) {
            return refuse("署名和导入编号指着的那一条不一样");
        }
        if imported.digest != born.digest() {
            return refuse("导入时的种类、位置或内容和导入编号指着的那一条不一样");
        }
        let kind = match born.suggestion {
            true => MarkKind::Suggestion,
            false => MarkKind::Comment,
        };
        all.push((mark.kind == kind && words(mark) == born.words).then_some(at));
    }
    Ok(all)
}

/// 作者只动了半个字的建议，确认导入时补成了整个字：同一个字里他动的另外几处也并在里面，
/// 编号记的是头一处。`mark` 要是原件第 `nth` 条建议这样补来的，给出它换掉哪里、换成什么。
pub(super) fn widened(base: &Manuscript, mark: &Mark, nth: usize) -> Option<(TextRange, String)> {
    let which = mark.imported.map(|one| one.which);
    if which != Some(Which::Suggestion(nth as u32)) {
        return None;
    }
    let first = &base.suggestions[nth];
    let text = &base.paragraphs[first.paragraph].text;
    let whole = |one: &Suggestion| {
        let mut range = TextRange::new(one.start, one.end);
        for letter in clusters(text) {
            let inside = |at: u32| letter.start < at && at < letter.end;
            if inside(one.start) {
                range.start = letter.start;
            }
            if inside(one.end) {
                range.end = letter.end;
            }
        }
        range
    };
    let mut range = whole(first);
    let mut words = String::new();
    let mut from = range.start;
    for (more, one) in base.suggestions[nth..].iter().enumerate() {
        let near = (one.paragraph, &one.author) == (first.paragraph, &first.author);
        if more > 0 && !(near && (from..range.end).contains(&one.start)) {
            break;
        }
        range.end = whole(one).end;
        words += TextRange::new(from, one.start).slice(text).ok()?;
        words += &one.replacement;
        from = one.end;
    }
    words += TextRange::new(from, range.end).slice(text).ok()?;
    (mark.replacement.as_deref() == Some(&*words)).then_some((range, words))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_formula_that_stayed_is_not_taken_for_the_one_that_left() {
        let known = Anchors {
            keys: vec!["o:math".into(); 2],
            laid: vec![0, 1],
            at: vec![1, 1],
            first: vec![0, 1, 2],
        };
        let side = Side {
            base: Some(1),
            old: "乙",
            new: "乙乙",
        };
        let found = anchors(&known, &[side], &[vec![(1, "o:math".into())]]);
        assert_eq!(found, Ok(vec![vec![1]]));
    }
}
