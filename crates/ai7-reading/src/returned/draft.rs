//! 从返稿排出新稿次的段落，顺手记下每处修订动了哪些字、每条批注锚在哪里。
//!
//! 紧挨着的几条建议在文件里会合成一处，这里照账上的行拆回去，一条一项。

use std::{
    cmp::Reverse,
    collections::{BTreeSet, HashMap, HashSet},
};

use ai7_docx::model::{Anchor, Document, Inline, Laid, Run, View};
use ai7_protocol::ids::MarkId;
use ai7_text::{TextRange, utf16_len};

use super::{At, OldParagraph, Row, comments::code};

/// 一个署名在一段里挨着的一处修订：先删后插。我们的署名下，几条建议挨在一起的已经拆开。
#[derive(Debug)]
pub(super) struct Hunk {
    /// 原件的第几段。
    paragraph: usize,
    pub revisions: Vec<usize>,
    /// 原件这一段里的第几截字到第几截（含）。
    runs: (usize, usize),
    pub removed: String,
    pub inserted: String,
    /// 里面有别人又动过的字。
    nested: bool,
    /// 署名是我们的。
    pub ours: bool,
    /// 插的字里还有没被别人删掉的。
    live: bool,
    /// 是账上一条建议的原样修订，还没处理。
    pub pending: bool,
    /// 账上说得出是我们的哪条建议：还没处理的，或者作者在上面又动过手的。
    pub suggested: bool,
    /// 只剩一半（或者一截）的，是哪几条建议的。
    pub half: Vec<MarkId>,
    /// 字和一条建议一样，前后文两边都对不上，又查得出是编辑直接改的字。
    pub stray: bool,
    /// 查得出是编辑直接改的字：账上有这一行，或者旧稿这里本来就是改完的样子。
    pub direct: bool,
    /// 署着我们的名，说不出来历，删的字没有采纳。
    pub held_back: bool,
    /// 署名不是我们的，字和位置却是账上的一条建议：换过署名。没有采纳。
    pub renamed: bool,
    /// 在新稿里的位置。整段没了的空着。
    pub at: Option<At>,
}

/// 返稿排出来的新稿次。
pub struct Draft<'a> {
    pub(super) document: &'a Document,
    pub(super) ledger: &'a [Row],
    pub(super) signers: &'a [String],
    laid: Vec<Laid>,
    pub(super) hunks: Vec<Hunk>,
    /// 第几条批注锚在哪里。跨段的取开头那一段。
    pub(super) anchors: Vec<Option<At>>,
}

fn runs(document: &Document, paragraph: usize) -> impl Iterator<Item = &Run> {
    let content = document.paragraphs[paragraph].content.iter();
    content.filter_map(|one| match one {
        Inline::Text(run) => Some(run),
        Inline::Anchor(_) => None,
    })
}

fn author(document: &Document, revision: usize) -> Option<&str> {
    document.revisions[revision].author.as_deref()
}

/// 一段里各署名的修订，一处一项。`breaks` 里的那一截另起一处。
fn hunks(document: &Document, paragraph: usize, breaks: &HashSet<usize>, out: &mut Vec<Hunk>) {
    let all: Vec<&Run> = runs(document, paragraph).collect();
    let mut names: Vec<Option<&str>> = Vec::new();
    for run in &all {
        for one in [run.revised.deleted, run.revised.inserted]
            .into_iter()
            .flatten()
        {
            if !names.contains(&author(document, one)) {
                names.push(author(document, one));
            }
        }
    }
    for name in names {
        let mine = |one: Option<usize>| one.filter(|&one| author(document, one) == name);
        let mut open: Option<Hunk> = None;
        for (nth, run) in all.iter().enumerate() {
            let (deleted, inserted) = (mine(run.revised.deleted), mine(run.revised.inserted));
            if deleted.is_none() && inserted.is_none() {
                // 只含空字的截不算隔开。
                if !run.text.is_empty() {
                    out.extend(open.take());
                }
                continue;
            }
            let pure_delete = deleted.is_some() && inserted.is_none();
            if breaks.contains(&nth)
                || pure_delete && open.as_ref().is_some_and(|one| !one.inserted.is_empty())
            {
                out.extend(open.take());
            }
            let hunk = open.get_or_insert_with(|| Hunk {
                paragraph,
                revisions: Vec::new(),
                runs: (nth, nth),
                removed: String::new(),
                inserted: String::new(),
                nested: false,
                ours: false,
                live: false,
                pending: false,
                suggested: false,
                half: Vec::new(),
                stray: false,
                direct: false,
                held_back: false,
                renamed: false,
                at: None,
            });
            hunk.runs.1 = nth;
            for one in [deleted, inserted].into_iter().flatten() {
                if !hunk.revisions.contains(&one) {
                    hunk.revisions.push(one);
                }
            }
            if inserted.is_some() {
                hunk.live |= run.revised.deleted.is_none() && !run.text.is_empty();
                hunk.inserted.push_str(&run.text);
            } else {
                hunk.removed.push_str(&run.text);
            }
            hunk.nested |= run.revised.inserted.is_some() && run.revised.deleted.is_some();
        }
        out.extend(open);
    }
}

/// 账上的行照去掉、换上的字归好，拿来切合在一起的修订。
#[derive(Default)]
struct Words<'a> {
    /// 只删的，按头一个字。
    removed: HashMap<char, BTreeSet<&'a str>>,
    /// 只加的，按头一个字。
    inserted: HashMap<char, BTreeSet<&'a str>>,
    /// 又删又加的，按删掉的末一个字。
    both: HashMap<char, BTreeSet<(&'a str, &'a str)>>,
    /// 又删又加的建议单是删的那一半、单是加的那一半，按头一个字：作者可能只点了一半。
    removed_half: HashMap<char, BTreeSet<&'a str>>,
    inserted_half: HashMap<char, BTreeSet<&'a str>>,
}

fn removed_of(row: &Row) -> &str {
    row.removed.as_deref().unwrap_or_default()
}

fn inserted_of(row: &Row) -> &str {
    row.inserted.as_deref().unwrap_or_default()
}

impl<'a> Words<'a> {
    fn new(ledger: &'a [Row]) -> Self {
        let mut words = Self::default();
        for row in ledger.iter().filter(|row| row.reply.is_none()) {
            let (removed, inserted) = (removed_of(row), inserted_of(row));
            match (removed.chars().next_back(), inserted.chars().next()) {
                (Some(last), Some(first)) => {
                    if row.mark.is_some() {
                        let head = removed.chars().next().unwrap_or_default();
                        words.removed_half.entry(head).or_default().insert(removed);
                        words
                            .inserted_half
                            .entry(first)
                            .or_default()
                            .insert(inserted);
                    }
                    let all = words.both.entry(last).or_default();
                    all.insert((removed, inserted));
                }
                (Some(_), None) => {
                    let first = removed.chars().next().unwrap_or_default();
                    words.removed.entry(first).or_default().insert(removed);
                }
                (None, Some(first)) => {
                    words.inserted.entry(first).or_default().insert(inserted);
                }
                (None, None) => {}
            }
        }
        words
    }

    /// 一处修订该在哪里切开。去掉的字和换上的字首尾相接地看，账上的一行（或者它的一半）在里面是
    /// 连着的一截：盖住的字最多的那种切法；一样多的，整行盖得多的、条数少的。返回切口的字节位置。
    fn cuts(&self, removed: &str, inserted: &str) -> Vec<usize> {
        let (cuts, covered, _) = self.tile(removed, inserted, true);
        // 删的字有一截对不上任何一行：可能是某条删的那一半只剩一截，换上的字要和它留在一起看。
        match covered {
            true => cuts,
            false => self.tile(removed, inserted, false).0,
        }
    }

    /// 署名不是我们的一处，只在整处正好由账上的几行拼成时才切：切不齐的是作者自己的改动。
    fn whole_cuts(&self, removed: &str, inserted: &str) -> Vec<usize> {
        match self.tile(removed, inserted, false) {
            (cuts, _, true) => cuts,
            _ => Vec::new(),
        }
    }

    /// 切口，删掉的字是不是全盖住了，两边的字是不是全盖住了。
    fn tile(&self, removed: &str, inserted: &str, halved: bool) -> (Vec<usize>, bool, bool) {
        let (middle, length) = (removed.len(), removed.len() + inserted.len());
        // 从哪里起：(到哪里, 是整行)。
        let mut found: Vec<Vec<(usize, bool)>> = vec![Vec::new(); length];
        let sides = [
            (removed, 0, &self.removed, true),
            (inserted, middle, &self.inserted, true),
            (removed, 0, &self.removed_half, false),
            (inserted, middle, &self.inserted_half, false),
        ];
        let sides = sides.into_iter().take(if halved { 4 } else { 3 });
        for (text, base, words, whole) in sides {
            for (at, first) in text.char_indices() {
                for &one in words.get(&first).into_iter().flatten() {
                    if text[at..].starts_with(one) {
                        found[base + at].push((base + at + one.len(), whole));
                    }
                }
            }
        }
        let last = removed.chars().next_back();
        for &(one, two) in last
            .and_then(|last| self.both.get(&last))
            .into_iter()
            .flatten()
        {
            if removed.ends_with(one) && inserted.starts_with(two) {
                found[middle - one.len()].push((middle + two.len(), true));
            }
        }
        // 从后往前：(一共盖住几个字节, 整行盖住几个, 少用了几条, 这里用哪一条)。
        let mut best = vec![(0_usize, 0_usize, Reverse(0_usize), None::<usize>); length + 1];
        for at in (0..length).rev() {
            let next = best[at + 1];
            let mut here = (next.0, next.1, next.2, None);
            for &(end, whole) in &found[at] {
                let (covered, full, Reverse(pieces), _) = best[end];
                let full = full + if whole { end - at } else { 0 };
                let one = (covered + end - at, full, Reverse(pieces + 1), Some(end));
                if (one.0, one.1, one.2) > (here.0, here.1, here.2) {
                    here = one;
                }
            }
            best[at] = here;
        }
        let mut cuts = BTreeSet::new();
        let (mut at, mut covered, mut all) = (0, true, true);
        while at < length {
            match best[at].3 {
                Some(end) => {
                    cuts.extend([at, end]);
                    at = end;
                }
                None => {
                    covered &= at >= middle;
                    all = false;
                    at += 1;
                }
            }
        }
        cuts.remove(&0);
        cuts.remove(&length);
        (cuts.into_iter().collect(), covered, all)
    }
}

/// 把一段里我们的修订照账上的行切开。返回从哪几截起另算一处。
fn split(
    document: &mut Document,
    paragraph: usize,
    signers: &[String],
    stripped: bool,
    words: &Words,
) -> HashSet<usize> {
    let mut found = Vec::new();
    hunks(document, paragraph, &HashSet::new(), &mut found);
    // (第几截, 截内第几个字节)
    let mut cuts = BTreeSet::new();
    for hunk in &found {
        let name = author(document, hunk.revisions[0]);
        let ours = name.is_some_and(|name| signers.iter().any(|one| one == name));
        let at = match ours || stripped {
            true => words.cuts(&hunk.removed, &hunk.inserted),
            false => words.whole_cuts(&hunk.removed, &hunk.inserted),
        };
        let mut at = at.into_iter().peekable();
        let mut before = 0;
        let mine = |one: Option<usize>| one.is_some_and(|one| author(document, one) == name);
        let all = runs(document, paragraph).enumerate();
        for (nth, run) in all.take(hunk.runs.1 + 1).skip(hunk.runs.0) {
            if !mine(run.revised.deleted) && !mine(run.revised.inserted) {
                continue;
            }
            let end = before + run.text.len();
            while let Some(&cut) = at.peek()
                && cut < end
            {
                cuts.insert((nth, cut - before));
                at.next();
            }
            before = end;
        }
    }
    let mut breaks = HashSet::new();
    if cuts.is_empty() {
        return breaks;
    }
    let content = std::mem::take(&mut document.paragraphs[paragraph].content);
    let out = &mut document.paragraphs[paragraph].content;
    let (mut nth, mut made) = (0, 0);
    for one in content {
        let Inline::Text(mut run) = one else {
            out.push(one);
            continue;
        };
        let mine: Vec<usize> = cuts
            .range((nth, 0)..(nth + 1, 0))
            .map(|&(_, offset)| offset)
            .collect();
        let mut taken = 0;
        for offset in mine {
            if offset == 0 {
                breaks.insert(made);
                continue;
            }
            let rest = run.text.split_off(offset - taken);
            let next = Run {
                text: rest,
                ..run.clone()
            };
            out.push(Inline::Text(run));
            made += 1;
            breaks.insert(made);
            run = next;
            taken = offset;
        }
        out.push(Inline::Text(run));
        made += 1;
        nth += 1;
    }
    breaks
}

/// 给一处修订的字换上只属于它的修订号：文件里合成一处的几条建议，采纳与否各算各的。
/// 返回删、插两个新号。
fn renumber(document: &mut Document, hunk: &Hunk) -> Vec<usize> {
    let name = document.revisions[hunk.revisions[0]].author.clone();
    let mut fresh: [Option<usize>; 2] = [None, None];
    let content = document.paragraphs[hunk.paragraph].content.iter_mut();
    let all = content.filter_map(|one| match one {
        Inline::Text(run) => Some(run),
        Inline::Anchor(_) => None,
    });
    for run in all.take(hunk.runs.1 + 1).skip(hunk.runs.0) {
        let sides = [&mut run.revised.deleted, &mut run.revised.inserted];
        for (side, place) in sides.into_iter().zip(&mut fresh) {
            let Some(old) = *side else { continue };
            if document.revisions[old].author != name {
                continue;
            }
            let new = *place.get_or_insert_with(|| {
                let copy = document.revisions[old].clone();
                document.revisions.push(copy);
                document.revisions.len() - 1
            });
            *side = Some(new);
        }
    }
    fresh.into_iter().flatten().collect()
}

/// 这一截字在新稿里有没有。`pending` 里的修订不采纳。
fn kept(run: &Run, pending: &HashSet<usize>) -> bool {
    let waiting = |one: Option<usize>| one.is_some_and(|one| pending.contains(&one));
    !waiting(run.revised.inserted)
        && (run.revised.deleted.is_none() || waiting(run.revised.deleted))
}

/// 一段里第几截字以前、以后各有多长的字。
fn offsets(document: &Document, paragraph: usize, pending: &HashSet<usize>) -> Vec<u32> {
    let mut all = vec![0];
    let mut at = 0;
    for run in runs(document, paragraph) {
        if kept(run, pending) {
            at += utf16_len(&run.text);
        }
        all.push(at);
    }
    all
}

/// 一处修订前后的字：`waiting` 里的修订不采纳。作者可能正好在旁边拆了段，不够两个字时接着看
/// 前后的段。
struct Around {
    head: String,
    tail: String,
    /// 段首、段末就在这里。
    first: bool,
    last: bool,
}

fn around(
    document: &Document,
    paragraph: usize,
    hunk: (usize, usize),
    waiting: &HashSet<usize>,
) -> Around {
    let words = |runs_of: usize, from: usize, to: usize| -> String {
        let all = runs(document, runs_of).skip(from).take(to - from);
        let kept = all.filter(|run| kept(run, waiting));
        kept.map(|run| run.text.as_str()).collect()
    };
    let mut head = words(paragraph, 0, hunk.0);
    let mut tail = words(paragraph, hunk.1 + 1, usize::MAX);
    let (first, last) = (head.is_empty(), tail.is_empty());
    let mut before = paragraph;
    while head.chars().count() < 2 && before > 0 {
        before -= 1;
        head.insert_str(0, &words(before, 0, usize::MAX));
    }
    let mut after = paragraph + 1;
    while tail.chars().count() < 2 && after < document.paragraphs.len() {
        tail.push_str(&words(after, 0, usize::MAX));
        after += 1;
    }
    Around {
        head,
        tail,
        first,
        last,
    }
}

/// 一处的两边各两个字夹着 `middle`，段首段末垫空字。返回两头接缝上的四个字。
fn grams(head: &str, middle: &str, tail: &str) -> [[char; 4]; 2] {
    let mut all = vec!['\0'; 2];
    all.extend(head.chars());
    let mut all = all.split_off(all.len() - 2);
    all.extend(middle.chars());
    all.extend(tail.chars().chain(['\0', '\0']).take(2));
    let four = |at: usize| [all[at], all[at + 1], all[at + 2], all[at + 3]];
    [four(0), four(all.len() - 4)]
}

/// 旧稿里本来就是这一处改完的样子、而不是改之前的样子的几处。所有要查的一起扫一遍旧稿。
fn proven(
    document: &Document,
    old: &[OldParagraph<'_>],
    hunks: &[Hunk],
    waiting: &HashSet<usize>,
    wanted: &[usize],
) -> HashSet<usize> {
    let mut found: HashMap<[char; 4], bool> = HashMap::new();
    let asked: Vec<_> = wanted
        .iter()
        .map(|&at| {
            let hunk = &hunks[at];
            let words = |from: usize, to: usize| -> String {
                let all = runs(document, hunk.paragraph).skip(from);
                let kept = all.take(to - from).filter(|run| kept(run, waiting));
                kept.map(|run| run.text.as_str()).collect()
            };
            let head = words(0, hunk.runs.0);
            let tail = words(hunk.runs.1 + 1, usize::MAX);
            let done = grams(&head, &hunk.inserted, &tail);
            let undone = grams(&head, &hunk.removed, &tail);
            for gram in done.into_iter().chain(undone) {
                found.insert(gram, false);
            }
            (at, done, undone)
        })
        .collect();
    if found.is_empty() {
        return HashSet::new();
    }
    for one in old {
        let mut four = ['\0'; 4];
        let padded = ['\0', '\0'].into_iter().chain(one.text.chars());
        for (nth, next) in padded.chain(['\0', '\0']).enumerate() {
            four.rotate_left(1);
            four[3] = next;
            if nth >= 3
                && let Some(seen) = found.get_mut(&four)
            {
                *seen = true;
            }
        }
    }
    let all = |two: &[[char; 4]; 2]| two.iter().all(|gram| found[gram]);
    let right = asked
        .into_iter()
        .filter(|(_, done, undone)| all(done) && !all(undone));
    right.map(|(at, _, _)| at).collect()
}

/// 账上的建议按字找，只点了一半的不用每处把整本账看一遍。
struct Halves<'a> {
    /// 按换上的字。
    inserted: HashMap<&'a str, Vec<&'a Row>>,
    /// 按去掉的字里的每个字、每两个字。
    removed: HashMap<(char, Option<char>), Vec<&'a Row>>,
}

fn keys(text: &str) -> impl Iterator<Item = (char, Option<char>)> {
    let next = text.chars().skip(1).map(Some).chain([None]);
    text.chars().zip(next)
}

impl<'a> Halves<'a> {
    fn new(rows: &[&'a Row]) -> Self {
        let mut all = Self {
            inserted: HashMap::new(),
            removed: HashMap::new(),
        };
        for &row in rows {
            all.inserted.entry(inserted_of(row)).or_default().push(row);
            let mut seen = HashSet::new();
            let single = removed_of(row).chars().map(|one| (one, None));
            let pairs = keys(removed_of(row)).filter(|key| key.1.is_some());
            for key in single.chain(pairs) {
                if seen.insert(key) {
                    all.removed.entry(key).or_default().push(row);
                }
            }
        }
        all
    }

    /// 可能只剩这一处的那些行。
    fn of(&self, hunk: &Hunk) -> &[&'a Row] {
        if hunk.removed.is_empty() {
            let found = self.inserted.get(hunk.inserted.as_str());
            return found.map_or(&[], |one| one);
        }
        let long = hunk.removed.chars().nth(1).is_some();
        let found = keys(&hunk.removed)
            .filter(|key| key.1.is_some() == long)
            .map(|key| self.removed.get(&key).map_or(&[][..], |one| one));
        found.min_by_key(|one| one.len()).unwrap_or_default()
    }
}

impl Around {
    /// 前面紧挨着的两个字是 `before` 的末两个。
    fn follows(&self, before: &str) -> bool {
        let mut two: Vec<char> = before.chars().rev().take(2).collect();
        two.reverse();
        let two: String = two.into_iter().collect();
        match two.is_empty() {
            true => self.first,
            false => self.head.ends_with(&two),
        }
    }

    fn precedes(&self, after: &str) -> bool {
        let two: String = after.chars().take(2).collect();
        match two.is_empty() {
            true => self.last,
            false => self.tail.starts_with(&two),
        }
    }

    /// 紧挨着的两个字，至少有一边还是账上记的。账上空的那一边只在段首、段末算数。
    ///
    /// 不比整段前后文：十二个字里常有别的建议，作者照改了一条就对不上了。
    fn beside(&self, row: &Row) -> bool {
        self.follows(&row.before) || self.precedes(&row.after)
    }

    /// 这一处是 `row` 那条建议没处理完的一半，或者一截。
    fn half_of(&self, hunk: &Hunk, row: &Row) -> bool {
        let (removed, inserted) = (removed_of(row), inserted_of(row));
        let (gone, added) = (hunk.removed.as_str(), hunk.inserted.as_str());
        if gone == removed && inserted == added {
            return false;
        }
        // 整整一半。字和账上的一字不差，旁边的建议又可能点过了：紧挨着的一个字对得上就算。
        if added.is_empty() && gone == removed || gone.is_empty() && added == inserted {
            let end = row.before.chars().next_back();
            let start = row.after.chars().next();
            return end.map_or(self.first, |one| self.head.ends_with(one))
                || start.map_or(self.last, |one| self.tail.starts_with(one));
        }
        // 删的字只剩一截：两头都要对得上，剩下的那几个字不是已经点掉了，就还紧挨着。
        !gone.is_empty()
            && inserted.contains(added)
            && removed.match_indices(gone).any(|(at, _)| {
                let (front, back) = (&removed[..at], &removed[at + gone.len()..]);
                (self.follows(&row.before) || self.follows(&format!("{}{front}", row.before)))
                    && (self.precedes(&row.after) || self.precedes(&format!("{back}{}", row.after)))
            })
    }
}

impl<'a> Draft<'a> {
    /// `old` 是导出的那一版，`signers` 是我们导出时用过的署名。
    pub fn new(
        document: &'a Document,
        old: &[OldParagraph<'_>],
        ledger: &'a [Row],
        signers: &'a [String],
    ) -> Self {
        let words = Words::new(ledger);
        let signer =
            |name: Option<&str>| name.is_some_and(|name| signers.iter().any(|x| x == name));
        // 整份的署名都换过了（Word 的删除个人信息）：我们的批注换了署名，没有一条批注、一处修订
        // 还署着我们的名。这时别人名下的修订也照我们的切。
        let codes: HashSet<&str> = ledger
            .iter()
            .filter_map(|row| row.comment.as_ref().map(|sent| sent.code.as_str()))
            .collect();
        // 只有一条批注改了名，说明不了整份都换过。
        let comments = document.comments.iter();
        let revisions = document.revisions.iter().map(|one| &one.author);
        let stripped = comments
            .clone()
            .filter(|one| code(&one.text).is_some_and(|code| codes.contains(code)))
            .nth(1)
            .is_some()
            && !comments
                .map(|one| &one.author)
                .chain(revisions)
                .any(|one| signer(one.as_deref()));
        let mut parted = document.clone();
        let mut found = Vec::new();
        for paragraph in 0..document.paragraphs.len() {
            let breaks = split(&mut parted, paragraph, signers, stripped, &words);
            hunks(&parted, paragraph, &breaks, &mut found);
        }
        // 账上的建议，按去掉和换上的字找；编辑直接改的字另放。
        let mut suggested: HashMap<(&str, &str), Vec<&Row>> = HashMap::new();
        let mut direct: HashMap<(&str, &str), Vec<&Row>> = HashMap::new();
        let mut all: Vec<&Row> = Vec::new();
        for row in ledger.iter().filter(|row| row.reply.is_none()) {
            if row.removed.is_none() && row.inserted.is_none() {
                continue;
            }
            let key = (removed_of(row), inserted_of(row));
            match row.mark {
                Some(_) => {
                    suggested.entry(key).or_default().push(row);
                    all.push(row);
                }
                None => direct.entry(key).or_default().push(row),
            }
        }
        let mut waiting = HashSet::new();
        let mut fresh = Vec::with_capacity(found.len());
        for hunk in &mut found {
            hunk.ours = signer(author(&parted, hunk.revisions[0]));
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            let known = suggested.contains_key(&key);
            hunk.suggested = hunk.ours && known;
            hunk.pending = hunk.suggested && !hunk.nested;
            let own = match hunk.ours || known {
                true => renumber(&mut parted, hunk),
                false => Vec::new(),
            };
            // 别人名下和建议一字不差的几处先当没处理来看前后文：换过署名时它们是挨着的。
            if hunk.pending || known && !hunk.ours && !hunk.nested {
                waiting.extend(own.iter().copied());
            }
            fresh.push(own);
        }

        // 哪几处查得出是编辑直接改的字。
        let asked: Vec<usize> = (0..found.len())
            .filter(|&at| !fresh[at].is_empty() && !found[at].nested)
            .collect();
        let shown = proven(&parted, old, &found, &waiting, &asked);
        for (at, hunk) in found.iter_mut().enumerate() {
            if fresh[at].is_empty() {
                continue;
            }
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            let known = suggested.get(&key);
            let rows = direct.get(&key);
            if known.is_none() {
                hunk.direct = rows.is_some() || shown.contains(&at);
                continue;
            }
            let near = around(&parted, hunk.paragraph, hunk.runs, &waiting);
            let fits = known.is_some_and(|all| all.iter().any(|row| near.beside(row)));
            let edited = shown.contains(&at)
                || rows.is_some_and(|all| all.iter().any(|row| near.beside(row)));
            if hunk.ours {
                // 前后文对不上、又查得出是直接改的字，才不是那条建议：查不出的一律算没处理，
                // 删了没人同意删的字比多留几个字坏得多。
                if hunk.pending && !fits && edited {
                    hunk.pending = false;
                    hunk.suggested = false;
                    hunk.stray = true;
                    hunk.direct = true;
                }
            } else {
                // 只加字的一处不采纳就少了字，位置对得上才算。
                let placed = fits || stripped && !hunk.removed.is_empty();
                hunk.renamed = !hunk.nested && !edited && placed;
            }
        }
        for (hunk, own) in found.iter().zip(&fresh) {
            if hunk.stray || !hunk.ours && !hunk.renamed {
                own.iter().for_each(|one| {
                    waiting.remove(one);
                });
            }
        }

        // 作者把我们插的字整个划掉、又没在那里另写字，我们删的那一半还在：只处理了一半。
        for (at, hunk) in found.iter_mut().enumerate() {
            if !hunk.suggested || !hunk.nested || hunk.live {
                continue;
            }
            if hunk.removed.is_empty() || hunk.inserted.is_empty() {
                continue;
            }
            let from = hunk.runs.0.saturating_sub(1);
            let mut near = runs(&parted, hunk.paragraph)
                .skip(from)
                .take(hunk.runs.1 + 2 - from);
            let written = near.any(|run| {
                run.revised.deleted.is_none()
                    && !run.text.is_empty()
                    && run
                        .revised
                        .inserted
                        .is_some_and(|one| !signer(author(&parted, one)))
            });
            if written {
                continue;
            }
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            hunk.half = suggested[&key].iter().filter_map(|row| row.mark).collect();
            hunk.half.dedup();
            hunk.suggested = false;
            waiting.extend(fresh[at].iter().copied());
        }

        // 作者只点了一半的。原样留着的建议不再有另一半。
        let whole: HashSet<MarkId> = found
            .iter()
            .filter(|hunk| hunk.pending)
            .flat_map(|hunk| &suggested[&(hunk.removed.as_str(), hunk.inserted.as_str())])
            .filter_map(|row| row.mark)
            .collect();
        let halves = Halves::new(&all);
        for (at, hunk) in found.iter_mut().enumerate() {
            if !hunk.ours || hunk.suggested || hunk.stray || !hunk.half.is_empty() {
                continue;
            }
            let mut near = None;
            let mut listed = HashSet::new();
            for row in halves.of(hunk) {
                let mine = |one: &str, two: &str| one.is_empty() || two.contains(one);
                if !mine(&hunk.removed, removed_of(row)) || !mine(&hunk.inserted, inserted_of(row))
                {
                    continue;
                }
                let Some(mark) = row.mark else { continue };
                let near = near
                    .get_or_insert_with(|| around(&parted, hunk.paragraph, hunk.runs, &waiting));
                if (!whole.contains(&mark) || removed_of(row).is_empty())
                    && !listed.contains(&mark)
                    && near.half_of(hunk, row)
                {
                    listed.insert(mark);
                    hunk.half.push(mark);
                }
            }
            // 删的那一半不采纳：作者没有说要删。
            if !hunk.half.is_empty() && !hunk.removed.is_empty() {
                waiting.extend(fresh[at].iter().copied());
            }
        }

        // 署着我们的名、带删除、又说不出来历的，删的字一律留着。
        for (at, hunk) in found.iter_mut().enumerate() {
            if hunk.ours
                && !hunk.suggested
                && hunk.half.is_empty()
                && !hunk.direct
                && !hunk.nested
                && !hunk.removed.is_empty()
            {
                hunk.held_back = true;
                waiting.extend(fresh[at].iter().copied());
            }
        }
        let pending = waiting;
        let mut base = parted.clone();
        for paragraph in &mut base.paragraphs {
            paragraph.content.retain(|one| match one {
                Inline::Text(run) => !run
                    .revised
                    .inserted
                    .is_some_and(|one| pending.contains(&one)),
                Inline::Anchor(_) => true,
            });
            for one in &mut paragraph.content {
                if let Inline::Text(run) = one
                    && run
                        .revised
                        .deleted
                        .is_some_and(|one| pending.contains(&one))
                {
                    run.revised.deleted = None;
                }
            }
        }
        let laid = base.lay_out(View::Clean);

        // 原件的每一段排在新稿哪一段的哪里起。
        let mut starts: Vec<Option<(usize, u32)>> = vec![None; document.paragraphs.len()];
        for (number, one) in laid.iter().enumerate() {
            let mut at = 0;
            for &from in &one.from {
                starts[from] = Some((number, at));
                at += offsets(&parted, from, &pending)
                    .last()
                    .copied()
                    .unwrap_or(0);
            }
        }
        for hunk in &mut found {
            if let Some((number, base)) = starts[hunk.paragraph] {
                let at = offsets(&parted, hunk.paragraph, &pending);
                let range = TextRange::new(base + at[hunk.runs.0], base + at[hunk.runs.1 + 1]);
                hunk.at = Some(At {
                    paragraph: number,
                    range,
                });
            }
        }

        let mut anchors: Vec<Option<At>> = vec![None; document.comments.len()];
        let mut open: HashSet<usize> = HashSet::new();
        for (number, one) in laid.iter().enumerate() {
            for (at, anchor) in &one.anchors {
                let at = *at;
                let (comment, start) = match anchor {
                    Anchor::CommentStart(comment) => (*comment, true),
                    Anchor::CommentPoint(comment) => (*comment, false),
                    Anchor::CommentEnd(comment) => (*comment, false),
                    _ => continue,
                };
                let Some(place) = anchors.get_mut(comment) else {
                    continue;
                };
                match place {
                    None => {
                        *place = Some(At {
                            paragraph: number,
                            range: TextRange::new(at, at),
                        });
                        if start {
                            open.insert(comment);
                        }
                    }
                    Some(place) if !start && open.remove(&comment) => {
                        let end = match place.paragraph == number {
                            true => at,
                            false => utf16_len(&laid[place.paragraph].text),
                        };
                        place.range = TextRange::new(place.range.start, end.max(place.range.start));
                    }
                    Some(_) => {}
                }
            }
        }

        Self {
            document,
            ledger,
            signers,
            laid,
            hunks: found,
            anchors,
        }
    }

    /// 新稿次的各段，和导入时一样的排法。
    pub fn laid(&self) -> &[Laid] {
        &self.laid
    }

    pub fn texts(&self) -> Vec<&str> {
        self.laid.iter().map(|one| one.text.as_str()).collect()
    }
}
