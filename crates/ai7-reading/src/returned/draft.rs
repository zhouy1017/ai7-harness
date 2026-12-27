//! 从返稿排出新稿次的段落，顺手记下每处修订动了哪些字、每条批注锚在哪里。

use std::collections::{HashMap, HashSet};

use ai7_docx::model::{Anchor, Document, Inline, Laid, Run, View};
use ai7_text::{TextRange, utf16_len};

use super::{At, Row};

/// 一个署名在一段里挨着的一处修订：先删后插。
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
    /// 是账上一条建议的原样修订，还没处理。
    pub pending: bool,
    /// 账上说得出是我们的哪条建议：还没处理的，或者处理到一半的。
    pub suggested: bool,
    /// 字和一条建议一样，前后文两边都对不上。
    pub stray: bool,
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

/// 一段里各署名的修订，一处一项。
fn hunks(document: &Document, paragraph: usize, out: &mut Vec<Hunk>) {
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
            if pure_delete && open.as_ref().is_some_and(|one| !one.inserted.is_empty()) {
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
                pending: false,
                suggested: false,
                stray: false,
                at: None,
            });
            hunk.runs.1 = nth;
            for one in [deleted, inserted].into_iter().flatten() {
                if !hunk.revisions.contains(&one) {
                    hunk.revisions.push(one);
                }
            }
            if inserted.is_some() {
                hunk.inserted.push_str(&run.text);
            } else {
                hunk.removed.push_str(&run.text);
            }
            hunk.nested |= run.revised.inserted.is_some() && run.revised.deleted.is_some();
        }
        out.extend(open);
    }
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

/// 紧挨着的两个字，至少有一边还是账上记的。账上空的那一边只在段首、段末算数。
///
/// 不比整段前后文：十二个字里常有别的建议，作者照改了一条就对不上了。作者可能正好在旁边拆了段，
/// 这两个字不够时接着看前后的段。
fn beside(
    document: &Document,
    paragraph: usize,
    hunk: (usize, usize),
    waiting: &HashSet<usize>,
    row: &Row,
) -> bool {
    let words = |runs_of: usize, from: usize, to: usize| -> String {
        let all = runs(document, runs_of).skip(from).take(to - from);
        let kept = all.filter(|run| kept(run, waiting));
        kept.map(|run| run.text.as_str()).collect()
    };
    let mut head = words(paragraph, 0, hunk.0);
    let mut tail = words(paragraph, hunk.1 + 1, usize::MAX);
    if row.before.is_empty() && head.is_empty() || row.after.is_empty() && tail.is_empty() {
        return true;
    }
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
    let mut last: Vec<char> = row.before.chars().rev().take(2).collect();
    last.reverse();
    let last: String = last.into_iter().collect();
    let first: String = row.after.chars().take(2).collect();
    !last.is_empty() && head.ends_with(&last) || !first.is_empty() && tail.starts_with(&first)
}

impl<'a> Draft<'a> {
    /// `signers` 是我们导出时用过的署名。
    pub fn new(document: &'a Document, ledger: &'a [Row], signers: &'a [String]) -> Self {
        let mut found = Vec::new();
        for paragraph in 0..document.paragraphs.len() {
            hunks(document, paragraph, &mut found);
        }
        // 账上的建议，按去掉和换上的字找。
        let mut suggested: HashMap<(&str, &str), Vec<&Row>> = HashMap::new();
        for row in ledger.iter().filter(|row| row.mark.is_some()) {
            if row.reply.is_none() && (row.removed.is_some() || row.inserted.is_some()) {
                let words = |one: &'a Option<String>| one.as_deref().unwrap_or_default();
                let key = (words(&row.removed), words(&row.inserted));
                suggested.entry(key).or_default().push(row);
            }
        }
        let mut waiting = HashSet::new();
        for hunk in &mut found {
            let name = author(document, hunk.revisions[0]);
            hunk.ours = name.is_some_and(|name| signers.iter().any(|one| one == name));
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            hunk.suggested = hunk.ours && suggested.contains_key(&key);
            hunk.pending = hunk.suggested && !hunk.nested;
            if hunk.pending {
                waiting.extend(hunk.revisions.iter().copied());
            }
        }
        // 前后文对不上的不是那条建议：可能是编辑在别处直接改的一样的字。
        for hunk in found.iter_mut().filter(|hunk| hunk.pending) {
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            let near = |row: &&Row| beside(document, hunk.paragraph, hunk.runs, &waiting, row);
            if !suggested[&key].iter().any(near) {
                hunk.pending = false;
                hunk.suggested = false;
                hunk.stray = true;
            }
        }
        let pending: HashSet<usize> = found
            .iter()
            .filter(|hunk| hunk.pending)
            .flat_map(|hunk| hunk.revisions.iter().copied())
            .collect();

        let mut base = document.clone();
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
                at += offsets(document, from, &pending)
                    .last()
                    .copied()
                    .unwrap_or(0);
            }
        }
        for hunk in &mut found {
            if let Some((number, base)) = starts[hunk.paragraph] {
                let at = offsets(document, hunk.paragraph, &pending);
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
