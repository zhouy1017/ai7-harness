//! 原件的批注写出去以后圈得对不对，另算一遍。
//!
//! 只看四样：原件重读出来的、写出去的文件重读出来的、现稿、请求里的标记。交付清单只拿来对账。写的一方排布时
//! 认下的字的来历、打算把起止放在哪里、它自己觉得哪几条说不准，这里一样也不看：该圈着哪些字、哪几条该列，都从头算。
//!
//! 核三件事。圈着的字还在、又认得准是哪一个的，得在圈里，列没列都一样。认得准是圈外的字进了圈的，得列。有相同的
//! 字、分不出圈的头尾落在哪里的，得列。认不准的不硬要求。

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

use ai7_protocol::ops::marks::MarkState;

use super::{
    BlockedWhy, Entry, Failed, Lost, Which,
    check::Stream,
    compose::{Book, rank},
    marks::{
        EDITOR,
        ring::{firm, marks_of, note_of, stirred},
        time,
    },
    plan::characters,
    said,
    ways::{Kin, Way, ways},
};
use crate::model::{Anchor, Document, Inline, Revised};

/// 插进来、还没有处置的一个字。
struct Pending {
    /// 谁插的。
    who: Option<String>,
    letter: char,
    /// 插在稿面第几个字以前。
    at: usize,
    /// 它所在的那一段，稿面上是第几个字到第几个字。
    line: Range<usize>,
}

enum What {
    Start(String),
    End(String),
    Point(String),
    Pending(usize),
    /// 原件的一段到这里为止。
    Break,
}

/// 一份文件照稿面的读法读出来：稿面上的字连成一串，批注的起止和没处置的插入字各在第几个字以前，照先后。
struct Page {
    text: Vec<char>,
    events: Vec<(usize, What)>,
    pending: Vec<Pending>,
}

/// 给一个没处置的插入字找前后认得准的旧字，往两头最多各看这么多个字。
const NEAR: usize = 256;

/// 一处修订多半是不是已经落在稿面上的：第几处修订、是删还是插、那一截字。
type Likely<'a> = dyn Fn(usize, bool, &[char]) -> bool + 'a;

/// 标记的一截：在现稿第几段、盖着稿面连着数的哪几个字、是原来的第几截（编辑动过的那一截没有）。
type Span = (usize, Range<usize>, Option<u32>);

/// 一截带修订的字：谁署的名、写的什么时间、是不是删、哪几个字。
type Signed<'a> = (Option<&'a str>, Option<&'a str>, bool, Vec<char>);

/// 一条批注圈着的：稿面上第几个到第几个字，和哪几个没处置的插入字。
struct Circle {
    letters: Range<usize>,
    pending: HashSet<usize>,
    /// 起点所在的那一段从第几个字起，止点所在的那一段到第几个字以前为止。
    within: Range<usize>,
}

impl Page {
    /// 文件里带修订的每一截字，要么在稿面上（插了、已经落下的，删除还没有处置的），要么不在（插了还没有处置的，
    /// 已经删掉的）。是哪一种不靠署名定：照哪一种读，读出来的字和稿面 `text` 一个不差，就是哪一种。重读时挨着的几处
    /// 修订会并成一处，里头两种都可以有，所以一截一截定。`likely` 说一处修订多半是不是已经落在稿面上的，几种读法都
    /// 读得通时照它。读不通的没有。
    fn read(doc: &Document, text: &[char], likely: &Likely<'_>) -> Option<Self> {
        enum Piece {
            Run(Vec<char>, Revised),
            Mark(What),
        }
        let id = |at: &usize| doc.comments.get(*at).map(|one| one.id.clone());
        let mut pieces = Vec::new();
        for paragraph in &doc.paragraphs {
            for inline in &paragraph.content {
                let mark = match inline {
                    Inline::Text(run) => {
                        pieces.push(Piece::Run(run.text.chars().collect(), run.revised));
                        continue;
                    }
                    Inline::Anchor(Anchor::CommentStart(one)) => id(one).map(What::Start),
                    Inline::Anchor(Anchor::CommentEnd(one)) => id(one).map(What::End),
                    Inline::Anchor(Anchor::CommentPoint(one)) => id(one).map(What::Point),
                    Inline::Anchor(_) => None,
                };
                pieces.extend(mark.map(Piece::Mark));
            }
            pieces.push(Piece::Mark(What::Break));
        }
        // 每一截读到以前，稿面可以读到了第几个字：从前往后推一遍，再从后往前留下走得到头的。
        let fits = |letters: &[char], at: usize| text.get(at..at + letters.len()) == Some(letters);
        let plain = |revised: &Revised| revised.inserted.is_none() && revised.deleted.is_none();
        let mut reach: Vec<Vec<usize>> = vec![vec![0]];
        for piece in &pieces {
            let last = &reach[reach.len() - 1];
            let mut next = Vec::new();
            match piece {
                Piece::Mark(_) => next.clone_from(last),
                Piece::Run(letters, revised) => {
                    for &at in last {
                        if !plain(revised) {
                            next.push(at);
                        }
                        if fits(letters, at) {
                            next.push(at + letters.len());
                        }
                    }
                    next.sort_unstable();
                    next.dedup();
                }
            }
            reach.push(next);
        }
        reach[pieces.len()].retain(|at| *at == text.len());
        for nth in (0..pieces.len()).rev() {
            let (before, after) = reach.split_at_mut(nth + 1);
            let (here, next) = (&mut before[nth], &after[0]);
            let goes = |at: &usize| next.binary_search(at).is_ok();
            match &pieces[nth] {
                Piece::Mark(_) => here.retain(goes),
                Piece::Run(letters, revised) => here.retain(|at| {
                    !plain(revised) && goes(at) || fits(letters, *at) && goes(&(at + letters.len()))
                }),
            }
        }
        let mut out = Self {
            text: text.to_vec(),
            events: Vec::new(),
            pending: Vec::new(),
        };
        let mut at = *reach[0].first()?;
        for (nth, piece) in pieces.into_iter().enumerate() {
            let goes = |at: usize| reach[nth + 1].binary_search(&at).is_ok();
            let (letters, revised) = match piece {
                Piece::Mark(what) => {
                    out.events.push((at, what));
                    continue;
                }
                Piece::Run(letters, revised) => (letters, revised),
            };
            let there = fits(&letters, at) && goes(at + letters.len());
            let away = !plain(&revised) && goes(at);
            let wanted = revised
                .inserted
                .is_none_or(|one| likely(one, false, &letters))
                && !revised
                    .deleted
                    .is_some_and(|one| likely(one, true, &letters));
            if there && (wanted || !away) {
                at += letters.len();
                continue;
            }
            // 还没有处置的插入字。插了又删掉的，稿面上和标记上都没有。
            let Some(one) = revised.inserted.filter(|_| revised.deleted.is_none()) else {
                continue;
            };
            for letter in letters {
                out.events.push((at, What::Pending(out.pending.len())));
                out.pending.push(Pending {
                    who: doc.revisions[one].author.clone(),
                    letter,
                    at,
                    line: 0..0,
                });
            }
        }
        // 每个没处置的插入字在哪一段里。
        let mut from = 0;
        let mut waiting: Vec<usize> = Vec::new();
        for (at, what) in &out.events {
            match what {
                What::Pending(nth) => waiting.push(*nth),
                What::Break => {
                    for nth in waiting.drain(..) {
                        out.pending[nth].line = from..*at;
                    }
                    from = *at;
                }
                _ => {}
            }
        }
        let end = out.text.len();
        for nth in waiting {
            out.pending[nth].line = from..end;
        }
        Some(out)
    }

    /// 起止都在的才有；只剩一个引用点的，是停在那里的一个点。
    fn circle(&self, id: &str) -> Option<Circle> {
        let find = |wanted: fn(&What) -> Option<&String>| {
            let mut all = self.events.iter().enumerate();
            all.find(|(_, one)| wanted(&one.1).is_some_and(|one| one == id))
                .map(|(nth, one)| (nth, one.0))
        };
        let start = find(|one| match one {
            What::Start(id) => Some(id),
            _ => None,
        });
        let end = find(|one| match one {
            What::End(id) => Some(id),
            _ => None,
        });
        let point = find(|one| match one {
            What::Point(id) => Some(id),
            _ => None,
        });
        let (start, end) = match (start, end, point) {
            (Some(start), Some(end), _) => (start, end),
            (None, None, Some(point)) => (point, point),
            _ => return None,
        };
        let between = self.events.get(start.0..end.0).unwrap_or_default();
        let pending = between.iter().filter_map(|one| match one.1 {
            What::Pending(nth) => Some(nth),
            _ => None,
        });
        let broken = |one: &&(usize, What)| matches!(one.1, What::Break);
        let from = self.events[..start.0].iter().rfind(broken);
        let upto = self.events[end.0.max(start.0)..].iter().find(broken);
        Some(Circle {
            letters: start.1..end.1.max(start.1),
            pending: pending.collect(),
            within: from.map_or(0, |one| one.0)..upto.map_or(self.text.len(), |one| one.0),
        })
    }

    /// 写出去的每一个没处置的插入字，认得准是原件里的哪一个的。同一个人插的字各排成一串，前后对。
    /// `alive`：原件里的哪几个还在（见 [`alive`]），不在了的不拿来对。
    fn kept(&self, before: &Self, alive: &[bool]) -> Vec<Option<usize>> {
        let group = |page: &Self, alive: &dyn Fn(usize) -> bool| {
            let mut all: HashMap<Option<String>, Vec<usize>> = HashMap::new();
            for (nth, one) in page.pending.iter().enumerate() {
                if alive(nth) {
                    all.entry(one.who.clone()).or_default().push(nth);
                }
            }
            all
        };
        let (was, now) = (group(before, &|nth| alive[nth]), group(self, &|_| true));
        let mut out = vec![None; self.pending.len()];
        for (who, new) in now {
            let Some(old) = was.get(&who) else { continue };
            let letters = |page: &Self, all: &[usize]| -> Vec<char> {
                all.iter().map(|at| page.pending[*at].letter).collect()
            };
            let Some(found) = ways(&letters(before, old), &letters(self, &new)) else {
                continue;
            };
            for (way, at) in found.iter().zip(new) {
                if let Way::Same(one) = way {
                    out[at] = Some(old[*one]);
                }
            }
        }
        out
    }
}

/// 原件里没处置的插入字，现在哪几个还在：它那条建议的标记还开着，编辑改写以后那个字也还留着。请求里的标记说的，
/// 不问写的一方。同一个人的另一条建议里新打了一个一样的字，不能当成它。分不清哪个字是哪条建议的，都当还在。
fn alive(book: &Book<'_>, before: &Page) -> (Vec<bool>, HashMap<usize, Vec<usize>>) {
    let mut out = vec![true; before.pending.len()];
    // 认清了的：原件的第几条建议插的是原件里的哪几个字。
    let mut of: HashMap<usize, Vec<usize>> = HashMap::new();
    // 同一个人插的字排成一串，和他那几条建议要插的字连起来一个不差，才知道哪个字是哪条建议的。
    let mut mine: HashMap<&str, Vec<usize>> = HashMap::new();
    for (nth, one) in before.pending.iter().enumerate() {
        let who = one.who.as_deref().unwrap_or_default();
        mine.entry(who).or_default().push(nth);
    }
    let mut said: HashMap<&str, Vec<(usize, char)>> = HashMap::new();
    for (nth, one) in book.base.suggestions.iter().enumerate() {
        let letters = one.replacement.chars().map(|letter| (nth, letter));
        said.entry(&*one.author).or_default().extend(letters);
    }
    for (who, letters) in mine {
        let Some(all) = said.get(who) else { continue };
        let same = all
            .iter()
            .map(|one| one.1)
            .eq(letters.iter().map(|at| before.pending[*at].letter));
        if !same {
            continue;
        }
        let mut from = 0;
        while from < all.len() {
            let nth = all[from].0;
            let count = all[from..].iter().take_while(|one| one.0 == nth).count();
            let marks = book.request.marks.iter().filter(|mark| {
                mark.imported
                    .is_some_and(|one| one.which == Which::Suggestion(nth as u32))
            });
            let marks: Vec<_> = marks.collect();
            let stays: Option<HashSet<usize>> = match marks[..] {
                [] => Some(HashSet::new()),
                [mark] if mark.state != MarkState::Open => Some(HashSet::new()),
                [mark] => {
                    let old: Vec<char> = all[from..from + count].iter().map(|one| one.1).collect();
                    let new: Vec<char> = mark
                        .replacement
                        .as_deref()
                        .unwrap_or_default()
                        .chars()
                        .collect();
                    ways(&old, &new).map(|found| {
                        let same = found.iter().filter_map(|way| match way {
                            Way::Same(at) => Some(*at),
                            _ => None,
                        });
                        same.collect()
                    })
                }
                _ => None,
            };
            if let Some(stays) = stays {
                for (at, nth) in letters[from..from + count].iter().enumerate() {
                    out[*nth] = stays.contains(&at);
                }
            }
            of.insert(nth, letters[from..from + count].to_vec());
            from += count;
        }
    }
    (out, of)
}

/// 写出去的每个没处置的插入字，是请求里哪一条作者建议（原件的第几条）现在要插的第几个字。标记的位置认准了，
/// 署着他的名、就插在标记那里、字和标记上的一个不差、又只有这一处的，才认。
fn pended(book: &Book<'_>, after: &Page, starts: &[usize]) -> Vec<Option<(usize, usize)>> {
    let mut out = vec![None; after.pending.len()];
    for mark in book.request.marks {
        let Some(Which::Suggestion(nth)) = mark.imported.map(|one| one.which) else {
            continue;
        };
        let (Some(base), Some(&current)) = (
            book.base.suggestions.get(nth as usize),
            book.index.get(&mark.paragraph),
        ) else {
            continue;
        };
        let words: Vec<char> = mark
            .replacement
            .as_deref()
            .unwrap_or_default()
            .chars()
            .collect();
        if mark.state != MarkState::Open || !mark.placed || words.is_empty() {
            continue;
        }
        let text = &*book.request.paragraphs[current].text;
        let places = [mark.start, mark.end].map(|at| starts[current] + characters(text, at));
        // 同一个人插在同一处的字排成一串（别人的字夹在中间的不算断开），里头和标记上的字一个不差的一截。
        let mut found: Vec<Vec<usize>> = Vec::new();
        for (side, place) in places.iter().enumerate() {
            if side == 1 && places[0] == places[1] {
                continue;
            }
            let own = |at: &usize| {
                let one = &after.pending[*at];
                one.who.as_deref().unwrap_or_default() == base.author
                    && one.at == *place
                    && out[*at].is_none()
            };
            let all: Vec<usize> = (0..after.pending.len()).filter(own).collect();
            let same = |some: &&[usize]| {
                some.iter()
                    .zip(&words)
                    .all(|(at, letter)| after.pending[*at].letter == *letter)
            };
            found.extend(all.windows(words.len()).filter(same).map(<[usize]>::to_vec));
        }
        if let [all] = &found[..] {
            for (at, letter) in all.iter().enumerate() {
                out[*letter] = Some((nth as usize, at));
            }
        }
    }
    out
}

/// `lost` 是交付清单，`ledger` 是导出账：只拿来对账，看哪条标记写成了几号批注。`original` 是原件读出来的，只问它
/// 一条批注有没有引用。
pub(super) fn check(
    book: &Book<'_>,
    told: (&[Lost], &[Entry]),
    original: &Stream,
    written: &Document,
) -> Result<(), Failed> {
    // 成品里有的修订照两种读法读出来字都一样、位置却差一点（原件的修订重写时换了号，署名和时间又和这一次的一样）：
    // 两种读法都说不对才算不对。
    check_as(book, told, original, written, false)
        .or_else(|first| check_as(book, told, original, written, true).map_err(|_| first))
}

/// `alike`：署名、时间、是插是删、那一截字都和原件里某一截一样的修订，当成原件的那一处读。
fn check_as(
    book: &Book<'_>,
    (lost, ledger): (&[Lost], &[Entry]),
    original: &Stream,
    written: &Document,
    alike: bool,
) -> Result<(), Failed> {
    let request = book.request;
    if !request.options.comments || book.doc.comments.is_empty() {
        return Ok(());
    }
    // 现稿的字连成一串：写出去的照它读得通，位置才对得上。
    let mut order: Vec<usize> = (0..request.paragraphs.len()).collect();
    order.sort_by_key(|&at| rank(request.paragraphs[at].part));
    let mut starts = vec![0; request.paragraphs.len()];
    let mut flat: Vec<char> = Vec::new();
    for &at in &order {
        starts[at] = flat.len();
        // 制表符写出去再读回来是空格。
        let letters = request.paragraphs[at].text.chars();
        flat.extend(letters.map(|one| if one == '\t' { ' ' } else { one }));
    }
    let wrong = |detail: &'static str, at: Option<usize>| {
        // 在现稿的哪一段。
        let current = at.map(|at| {
            let after = order.partition_point(|one| starts[*one] <= at);
            order[after.saturating_sub(1)]
        });
        Err(book.mismatch(BlockedWhy::Comments, detail, current))
    };
    let base: Vec<&str> = (book.base.paragraphs.iter())
        .map(|one| &*one.text)
        .collect();
    // 原件里的修订：并入正文收的都算落在稿面上，转成标记收的都不算。写出去的：编辑这次改的（署他的名、写这次导出的
    // 时间）多半是落在稿面上的，别的多半是带出去的建议和作者原来的修订。
    let marked = book.marked;
    let now = time(request.at, request.offset);
    // 原件里就有的那一处（号、署名、时间都一样）照原件的读法，别的才看是不是编辑这次改的。
    let old: HashSet<(&str, Option<&str>, Option<&str>)> = (book.doc.revisions.iter())
        .flat_map(|one| {
            let ids = one.ids.iter();
            ids.map(move |id| (&**id, one.author.as_deref(), one.at.as_deref()))
        })
        .collect();
    // 重写过的单元里，原件的修订会换一个号再写出去：署名、时间、是插是删、那一截字都和原件里的某一截一样的，
    // 可以照原件的读法（`alike`）。上一轮导出和这一轮写的是同一个时间时才分不清，平时两轮的时间不一样。
    let mut runs: HashSet<Signed<'_>> = HashSet::new();
    for run in book.doc.paragraphs.iter().flat_map(|one| &one.content) {
        let Inline::Text(run) = run else { continue };
        for (at, gone) in [(run.revised.inserted, false), (run.revised.deleted, true)] {
            if let Some(one) = at.and_then(|at| book.doc.revisions.get(at)) {
                let (who, when) = (one.author.as_deref(), one.at.as_deref());
                runs.insert((who, when, gone, run.text.chars().collect()));
            }
        }
    }
    let likely = |at: usize, gone: bool, letters: &[char]| {
        let one = &written.revisions[at];
        let (who, when) = (one.author.as_deref(), one.at.as_deref());
        let mut ids = one.ids.iter();
        let kept = !one.ids.is_empty() && ids.all(|id| old.contains(&(&**id, who, when)));
        match kept || alike && runs.contains(&(who, when, gone, letters.to_vec())) {
            true => !marked,
            false => who == Some(EDITOR) && when == Some(&*now),
        }
    };
    let whole: Vec<char> = base.iter().flat_map(|one| one.chars()).collect();
    let before = Page::read(book.doc, &whole, &|_, _, _| !marked);
    let after = Page::read(written, &flat, &likely);
    let (Some(before), Some(after)) = (before, after) else {
        return Err(Failed::broken("批注圈着哪里核不了：字对不上"));
    };
    let new: Vec<&str> = request.paragraphs.iter().map(|one| &*one.text).collect();
    // 采纳了的插入字里认得最硬的那几个（建议的位置认准了、紧挨在它前面的正是那几个字）不是原件稿面上的字：拿开再认。
    // 采纳过作者插的字的段，字和原来一样也不算没动过。
    let stirred = stirred(book);
    let kin = Kin::with(&base, &new, &book.base_of, &|current| {
        stirred.contains(&current)
    });
    let firm = firm(book, &kin);
    let kin = match firm.is_empty() {
        true => kin,
        false => Kin::skipping(&base, &new, &book.base_of, |current, at| {
            firm.contains(&(current, at))
        }),
    };
    let (alive, of) = alive(book, &before);
    let kept = after.kept(&before, &alive);
    let pended = pended(book, &after, &starts);
    // 稿面连着数的第几个字，是现稿第几段的第几个。
    let home = |at: usize| {
        let after = order.partition_point(|one| starts[*one] <= at);
        let current = order[after.saturating_sub(1)];
        (current, at - starts[current])
    };
    // 原件的一条批注写出去是哪一条：号没变、话也没变的就是它；整套另写过的换了号，照署名和话认，话的末尾可以多一个
    // 我们自己写的短号。话一样的几条，照先后一个对一个。
    // 是不是我们写在末尾的那种短号。
    let code = |rest: &str| {
        let inner = rest
            .strip_prefix('〔')
            .and_then(|one| one.strip_suffix('〕'));
        inner.is_some_and(|one| !one.is_empty() && one.chars().all(|one| one.is_ascii_digit()))
    };
    let coded = |text: &str, old: &str| {
        // 一句话也没有的（空的，或者只剩一个短号），谁也认不出谁。
        let bare = old.is_empty() || code(old);
        !bare && (text.strip_prefix(old)).is_some_and(|rest| rest.is_empty() || code(rest))
    };
    let mut taken: HashSet<usize> = HashSet::new();
    let mut found: HashMap<usize, Option<&str>> = HashMap::new();
    let tops = || {
        book.doc
            .comments
            .iter()
            .enumerate()
            .filter(|one| one.1.parent.is_none())
    };
    for (comment, old) in tops() {
        let same = |one: &(usize, &crate::model::Comment)| {
            one.1.id == old.id && one.1.parent.is_none() && coded(&one.1.text, &old.text)
        };
        if let Some((at, new)) = written.comments.iter().enumerate().find(same) {
            taken.insert(at);
            found.insert(comment, Some(&new.id));
        }
    }
    // 换了号的，先照导出账认：账上记着哪条标记写成了几号批注。一条标记只对着一条顶层批注的才认，对着几条的说不准。
    for (comment, _) in tops() {
        if found.contains_key(&comment) {
            continue;
        }
        let mine: Vec<_> = marks_of(book, comment).map(|one| one.0.id).collect();
        let numbers = ledger.iter().filter(|one| mine.contains(&one.mark));
        let numbers = numbers.filter_map(|one| Some(one.comment.as_ref()?.number.to_string()));
        let numbers: HashSet<String> = numbers.collect();
        let top = |one: &(usize, &crate::model::Comment)| {
            one.1.parent.is_none() && numbers.contains(&one.1.id) && !taken.contains(&one.0)
        };
        let all: Vec<_> = written.comments.iter().enumerate().filter(top).collect();
        match all[..] {
            [] => {}
            [(at, new)] => {
                taken.insert(at);
                found.insert(comment, Some(&new.id));
            }
            _ => _ = found.insert(comment, None),
        }
    }
    // 账上查不到的（没有标记的那些）：话对得上的写出去的批注，和话对得上它的原件批注，正好一条对一条才认；
    // 不然说不准是哪一条，不核。
    let mut likes: HashMap<usize, Vec<usize>> = HashMap::new();
    for (comment, old) in tops() {
        if found.contains_key(&comment) || marks_of(book, comment).next().is_some() {
            continue;
        }
        let like = |one: &(usize, &crate::model::Comment)| {
            let fresh = !taken.contains(&one.0) && one.1.parent.is_none();
            fresh && one.1.author == old.author && coded(&one.1.text, &old.text)
        };
        for (at, _) in written.comments.iter().enumerate().filter(like) {
            likes.entry(at).or_default().push(comment);
        }
    }
    let mut times: HashMap<usize, usize> = HashMap::new();
    for comment in likes.values().flatten() {
        *times.entry(*comment).or_default() += 1;
    }
    // 编辑新写的批注，话正好一样的，也可能就是写出去的那一条。
    let fresh = |text: &str| {
        let new = request
            .marks
            .iter()
            .filter(|mark| note_of(book, mark).is_none());
        let mut bodies = new.filter_map(|mark| mark.body.as_deref());
        bodies.any(|body| coded(text, body))
    };
    for (at, all) in &likes {
        for comment in all {
            let lone = all.len() == 1 && times[comment] == 1 && !fresh(&written.comments[*at].text);
            found.insert(*comment, lone.then(|| &*written.comments[*at].id));
        }
    }
    // 照署名一串对下来的插入字，还得落在原来那个空当里：它那一段里，前面头一个认得准的旧字原来就在它前面、同一段，
    // 或者后面头一个认得准的旧字原来就在它后面、同一段，而且没有哪一头是反着的。同一个人的几笔插入换了先后、段挪过、
    // 字又一样的，光照先后对会张冠李戴，这样的不认。
    let old = |at: usize| match kin.way(home(at)) {
        Some(Way::Same(old)) => Some(*old),
        _ => None,
    };
    // 照标记认得出是哪条建议的第几个字的，照它：没改写的一个对一个，改写过的照留下的字。
    let marked = |nth: usize| -> Option<Option<usize>> {
        let (base, at) = pended[nth]?;
        let was = of.get(&base)?;
        let old: Vec<char> = book.base.suggestions[base].replacement.chars().collect();
        let which = Some(Which::Suggestion(base as u32));
        let mut marks = book.request.marks.iter();
        let mark = marks.find(|one| one.imported.map(|one| one.which) == which)?;
        let new: Vec<char> = mark.replacement.as_deref()?.chars().collect();
        if old == new {
            return Some(was.get(at).copied());
        }
        let found = ways(&old, &new)?;
        Some(match found.get(at) {
            Some(Way::Same(old)) => was.get(*old).copied(),
            _ => None,
        })
    };
    let kept: Vec<Option<usize>> = (kept.into_iter().enumerate())
        .map(|(nth, found)| {
            if let Some(sure) = marked(nth) {
                return sure.filter(|one| alive[*one]);
            }
            let found = found?;
            let (now, was) = (&after.pending[nth], &before.pending[found]);
            // 往两头各看几百个字就够：再远都认不准的，这个空当本身也说不清了。
            let ahead = (now.line.start..now.at).rev().take(NEAR).find_map(old);
            let behind = (now.at..now.line.end).take(NEAR).find_map(old);
            let left = ahead.is_some_and(|one| was.line.start <= one && one < was.at);
            let right = behind.is_some_and(|one| was.at <= one && one < was.line.end);
            let turned =
                ahead.is_some_and(|one| one >= was.at) || behind.is_some_and(|one| one < was.at);
            ((left || right) && !turned).then_some(found)
        })
        .collect();
    // 该列的各条：引的是哪句话，在稿面的哪里，是不是因为说不准。
    let mut needs: HashMap<String, Vec<(usize, bool)>> = HashMap::new();
    for (comment, one) in book.doc.comments.iter().enumerate() {
        if one.parent.is_some() || book.boxed.contains(&comment) {
            continue;
        }
        let Some(was) = before.circle(&one.id) else {
            continue;
        };
        let notes: Vec<_> = marks_of(book, comment).collect();
        let marks: Vec<_> = notes.iter().map(|one| one.0).collect();
        // 标记盖着的还是导入时的那几个字：编辑没有把它挪到别处、也没有缩小。
        let stays = |(mark, note): &(&super::Mark, &crate::import::Annotation)| {
            let current = book.index.get(&mark.paragraph).filter(|_| mark.placed);
            current.is_some_and(|&current| {
                let text = &*request.paragraphs[current].text;
                let (from, to) = (characters(text, mark.start), characters(text, mark.end));
                text.chars().take(to).skip(from).eq(note.quote.chars())
            })
        };
        let still = notes.iter().all(stays);
        let brought = (book.base.comments.iter()).any(|one| one.comment == Some(comment));
        // 原件里没有引用（Word 里看不见）的不带出去。转成标记收的，导入时没有收下的、编辑后来删掉了的也不带。
        if !original.cited(&one.id) || book.marked && (!brought || marks.is_empty()) {
            continue;
        }
        // 转成标记收、标记的位置又都是认准的：稿面上圈着哪里编辑看得见，照标记。原件里一个稿面上的字也没圈着的，
        // 标记是导入时扩到旁边一个字上去的，不算。
        let hollow = was.letters.is_empty();
        let spans = notes.iter().map(|(mark, note)| {
            let current = *book.index.get(&mark.paragraph).filter(|_| mark.placed)?;
            let text = &request.paragraphs[current].text;
            let place = |at: u32| starts[current] + characters(text, at);
            // 是第几截；编辑动过的那一截不论先后。
            let part = note
                .part_of
                .map(|one| one.0)
                .filter(|_| stays(&(*mark, *note)));
            Some((current, place(mark.start)..place(mark.end), part))
        });
        let spans: Option<Vec<Span>> = spans.collect();
        // 只是一个点的，标记还停在导入时扩到的那个字上就不算数；编辑把它挪到别的字上去了的算数。
        let based = spans.filter(|all| !all.is_empty() && !(hollow && still));
        // 跨段的一条分成几截，前后两截在挨着的两段里的，中间隔着的段尾、段首本来就在圈里。
        let mut gaps: Vec<Range<usize>> = Vec::new();
        let based = based.map(|mut all| {
            all.sort_by_key(|one| one.1.start);
            let next = |current: usize| {
                let at = order.iter().position(|one| *one == current)?;
                order.get(at + 1).copied()
            };
            for pair in all.windows(2) {
                // 两截还照原来的先后，或者有一截是编辑自己放的。段换过先后的，中间夹着的是别的字。
                let turned = matches!((pair[0].2, pair[1].2), (Some(one), Some(two)) if one > two);
                if next(pair[0].0) == Some(pair[1].0) && !turned {
                    gaps.push(pair[0].1.end..pair[1].1.start);
                }
            }
            all.into_iter().map(|one| one.1).collect::<Vec<_>>()
        });
        // 一定得圈着的：稿面上的字，和没处置的插入字。
        let wanted: Vec<usize> = match &based {
            Some(spans) => spans.iter().flat_map(Range::clone).collect(),
            None => {
                let all = kin.homes(&was.letters).into_iter();
                all.map(|(current, at)| starts[current] + at).collect()
            }
        };
        let mut wanted = wanted;
        wanted.sort_unstable();
        let hull = wanted.first().copied().zip(wanted.last().copied());
        // 整笔都圈着的一条建议，改写时新写进去的字也跟着圈。
        // 作者要删掉的字整个在圈里、他没有另插字的一条，编辑改写成换字，换上的字顶的是圈着的字，也跟着圈。
        let entire = |base: usize| {
            let Some(one) = book.base.suggestions.get(base) else {
                return false;
            };
            let text = &*book.base.paragraphs[one.paragraph].text;
            let place = |at: u32| kin.starts[one.paragraph] + characters(text, at);
            let gone = place(one.start)..place(one.end);
            let within = was.letters.start <= gone.start && gone.end <= was.letters.end;
            match of.get(&base) {
                Some(all) if !all.is_empty() => {
                    all.iter().all(|one| was.pending.contains(one)) && (gone.is_empty() || within)
                }
                _ => one.replacement.is_empty() && !gone.is_empty() && within,
            }
        };
        let mine = |nth: usize| {
            let own = kept[nth].is_some_and(|one| was.pending.contains(&one))
                || pended[nth].is_some_and(|one| entire(one.0));
            // 照标记的，编辑动过标记的不硬要：他把圈缩小了、挪开了，插入字跟不跟由他。没动过的，夹在标记盖着的
            // 字中间、贴在两头的都得圈着。
            let at = after.pending[nth].at;
            let near = hull.is_some_and(|(low, high)| low <= at && at <= high + 1);
            own && (based.is_none() || still && near)
        };
        let pending: Vec<usize> = (0..after.pending.len()).filter(|nth| mine(*nth)).collect();
        let place = wanted.first().copied();
        let place = place.or(pending.first().map(|nth| after.pending[*nth].at));
        let now = match found.get(&comment) {
            // 说不准写成了哪一条的，不核。
            Some(None) => continue,
            Some(Some(id)) => after.circle(id),
            None => None,
        };
        let Some(now) = now else {
            // 并入正文收的，编辑删不了作者的批注：圈着的字还在，就得带出去，除非清单里署着名说了这一条没有带出去
            // （引用在文本框里丢了的那一类，该不该由别处核）。转成标记收的，带不带由标记定，这里不管。
            let quote = said::quoted(book, comment);
            let gone = lost
                .iter()
                .any(|one| !one.author.is_empty() && one.body == quote);
            // 一句话也没有的那种批注换了号就认不出是哪一条，不能说它没带出去。
            let bare = one.text.is_empty() || code(&one.text);
            if place.is_some() && !book.marked && !found.contains_key(&comment) && !gone && !bare {
                return wrong("圈着的字还在，批注没有带出去", place);
            }
            continue;
        };
        let out = wanted.iter().find(|at| !now.letters.contains(at));
        if let Some(at) = out {
            return wrong("批注圈着的字掉到了圈外", Some(*at));
        }
        if let Some(nth) = pending.iter().find(|nth| !now.pending.contains(nth)) {
            return wrong("批注圈着的插入字掉到了圈外", Some(after.pending[*nth].at));
        }
        // 认得准是圈外的字，进了圈。
        let covered = |at: &usize| match &based {
            Some(spans) => spans.iter().chain(&gaps).any(|one| one.contains(at)),
            None => false,
        };
        // 圈着的插入字里不再是没处置的那几个（采纳了；挪过来的字照挪了算，原来那几个字就成了这里的字）。
        let landed: HashSet<char> = (was.pending.iter())
            .filter(|old| !kept.contains(&Some(**old)))
            .map(|old| before.pending[*old].letter)
            .collect();
        let stray = |at: &usize| {
            let old =
                matches!(kin.way(home(*at)), Some(Way::Same(one)) if !was.letters.contains(one));
            // 和落了地的插入字一样的字，说不定就是它，不算圈外的。
            old && !covered(at) && !landed.contains(&flat[*at])
        };
        // 原件里本来什么也没圈着的（只是一个点），导入时标记扩到了旁边一个字上，圈着那个字不算错。
        // 只圈着插入字、那几个插入字写出去又一个也认不出还在的（退回了，或者跟着改掉了），也是这样。
        let alive = |old: &usize| kept.contains(&Some(*old));
        let void = hollow && !was.pending.iter().any(alive);
        let more = !void && now.letters.clone().any(|at| stray(&at));
        // 新写的字圈进来了，它那一段里前后挨着的旧字却都认得准是圈外的，中间也没有顶掉圈着的字（或者前后根本没有
        // 旧字，是新添的一段）：不是贴着圈着的字写的，不该在圈里。夹在圈着的字中间的、标记自己盖着的不算。
        // 圈里没处置的插入字，认得准是圈着的、和认不准是哪一个的，都算圈着的那一头。
        let own = |nth: &&usize| kept[**nth].is_none_or(|one| was.pending.contains(&one));
        let ends = now
            .pending
            .iter()
            .filter(own)
            .map(|nth| after.pending[*nth].at);
        // 圈着的字里有照先后认不回来的（可能是挪了地方）：圈里和它一样的字说不定就是它，也算圈着的那一头。
        let met: HashSet<usize> = (kin.homes(&was.letters).into_iter())
            .filter_map(|place| match kin.way(place) {
                Some(Way::Same(old)) => Some(*old),
                _ => None,
            })
            .collect();
        let missing = (was.letters.clone())
            .filter(|old| !met.contains(old))
            .map(|old| whole[old]);
        // 圈着的插入字不再是没处置的了：多半是采纳了，成了稿面上的新字。
        let settled = (was.pending.iter())
            .filter(|old| !kept.contains(&Some(**old)))
            .map(|old| before.pending[*old].letter);
        let missing: HashSet<char> = missing.chain(settled).collect();
        let maybe = (now.letters.clone()).filter(|at| {
            !matches!(kin.way(home(*at)), Some(Way::Same(_))) && missing.contains(&flat[*at])
        });
        let ends = ends.chain(maybe);
        let ends = ends.fold(hull, |hull, at| match hull {
            Some((low, high)) => Some((low.min(at), high.max(at))),
            None => Some((at, at)),
        });
        let lone = |at: usize| {
            let (current, nth) = home(at);
            let Some(ways) = kin.ways[current].as_ref() else {
                return false;
            };
            let inside = ends.is_some_and(|(low, high)| low <= at && at <= high);
            if ways[nth] != Way::New || inside || covered(&at) {
                return false;
            }
            // 往两头各找头一个不是新写的字，得是认得准的旧字；没有的是到了段的那一头。
            let old = |mut all: Box<dyn Iterator<Item = usize>>| match all
                .find(|one| ways[*one] != Way::New)
                .map(|one| &ways[one])
            {
                Some(Way::Same(old)) => Ok(Some(*old)),
                Some(_) => Err(()),
                None => Ok(None),
            };
            let sides = (
                old(Box::new((0..nth).rev())),
                old(Box::new(nth + 1..ways.len())),
            );
            let (Ok(before), Ok(after)) = sides else {
                return false;
            };
            let Some(laid) = book.base_of[current] else {
                // 新添的一段：整段都是新写的才算。
                return before.is_none() && after.is_none();
            };
            let from = before.map_or(kin.starts[laid], |low| low + 1);
            let upto = after.unwrap_or(kin.starts[laid + 1]);
            match from < upto {
                // 顶掉了几个旧字：里头没有圈着的，换上的就不该在圈里。
                true => !(from..upto).any(|old| was.letters.contains(&old)),
                // 只是添在那里的：两边挨着的都是圈外的旧字才不该在圈里。
                false => ![before, after]
                    .iter()
                    .flatten()
                    .any(|old| was.letters.contains(old)),
            }
        };
        let more = more || !hollow && now.letters.clone().any(lone);
        // 只是一个点的，还得夹在原来前后那两个字中间：两个字都认得准的，不许越过去。有标记的不看：导入时标记扩到了
        // 旁边的字上，编辑也可以把它放到别处，照标记。
        if void && marks.is_empty() {
            let at = was.letters.start;
            let home = |old: usize| {
                let found = kin.homes(&(old..old + 1));
                found.first().map(|(current, at)| starts[*current] + at)
            };
            let ahead = at.checked_sub(1).filter(|_| at > was.within.start);
            let behind = (at < was.within.end).then_some(at);
            let (low, high) = (ahead.and_then(home), behind.and_then(home));
            // 一头认不准、或者两个字现在不照原来的先后了（拆段以后前一个字算在了后面的段里），说不出该停在哪。
            let crossed = match (low, high) {
                (Some(low), Some(high)) if low < high => {
                    now.letters.start <= low || now.letters.end > high
                }
                (Some(low), None) if ahead.is_some() && behind.is_none() => {
                    now.letters.start <= low
                }
                (None, Some(high)) if ahead.is_none() && behind.is_some() => now.letters.end > high,
                _ => false,
            };
            if crossed {
                return wrong("只有一个点的批注挪到了别的字旁边", Some(now.letters.start));
            }
        }
        let inner = |nth: &usize| {
            let at = after.pending[*nth].at;
            // 编辑自己放的圈，贴在两头的插入字归哪边说不清（它不占位置），也不算。
            let edge = usize::from(!still);
            based.is_some() && hull.is_some_and(|(low, high)| low < at + edge && at <= high + edge)
        };
        let other =
            |nth: &usize| kept[*nth].is_some_and(|one| !was.pending.contains(&one)) && !inner(nth);
        let more = more || now.pending.iter().any(other);
        // 有相同的字，分不出圈的头尾落在哪里。
        let slid = based.is_none() && !hollow && !kin.steady(&was.letters, &book.base_of);
        if more || slid {
            let at = now.letters.start.min(flat.len().saturating_sub(1));
            let all = needs.entry(said::quoted(book, comment)).or_default();
            all.push((at, !more));
        }
    }
    // 该列的，清单里得有那么多条说它圈不准。
    for (quote, all) in needs {
        let tail = format!("批注：{quote}");
        let told = |one: &&Lost| {
            one.author.is_empty() && one.body.contains("圈的地方可能") && one.body.ends_with(&tail)
        };
        let told = lost.iter().filter(told).count();
        if let Some(&(at, slid)) = all.get(told) {
            return match slid {
                true => wrong("批注圈的地方说不准，没有列给编辑看", Some(at)),
                false => wrong("批注把圈外的字圈了进来，没有列给编辑看", Some(at)),
            };
        }
    }
    Ok(())
}
