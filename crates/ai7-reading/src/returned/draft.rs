//! 从返稿排出新稿次的段落，顺手记下每处修订动了哪些字、每条批注锚在哪里。
//!
//! 紧挨着的几条建议在文件里会合成一处，这里照账上的行拆回去，一条一项。

use std::{
    borrow::Cow,
    cmp::Reverse,
    collections::{BTreeSet, HashMap, HashSet},
};

use ai7_docx::model::{Anchor, Document, Inline, Laid, Paragraph, Place, Revised, Run, View};
use ai7_protocol::ids::{MarkId, ParagraphId};
use ai7_text::{TextRange, utf16_len};

use super::{At, OldParagraph, RevisionOrigin, Row, comments::code};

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
    /// 作者在我们插的字中间另打了字。
    typed: bool,
    /// 作者在这条建议换上的字上改过：是哪一条，现在改成了什么。删的字照样采纳。
    pub modified: Option<(MarkId, String)>,
    /// 原字本来要留着，作者却连它一起删了：是哪几条建议的。
    pub dropped: Vec<MarkId>,
    /// 整份没有一处还署着我们的名，字和账上一条一字不差：不能说成别的。
    pub echo: bool,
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
    /// 匿名删除还需要编辑确认哪一方做的。
    unresolved: bool,
    /// 编辑确认这些删除是我方建议的一半。
    pub confirmed: bool,
    /// 在新稿里的位置。整段没了的空着。
    pub at: Option<At>,
}

/// 旧排稿接口接收裸修订下标。只有本份预览逐项核准的选择可以交给下一轮预览。
pub(super) enum BodySource<'a> {
    Fresh,
    External,
    Checked {
        old: &'a [OldParagraph<'a>],
        choices: Vec<(usize, RevisionOrigin)>,
    },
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
    /// 只有一对同段起止符。单点和跨段截断的位置不能证明圈定了哪些字。
    pub(super) bounded: Vec<bool>,
    pending_revisions: Vec<usize>,
    /// 从本次预览中逐条确认的正文取舍，重排后仍随原件保存。
    pub(super) source: BodySource<'a>,
}

/// 只有切开文字、换修订号的段才需要副本。新修订号只用于区分采纳范围，署名沿用原件。
struct Parted<'a> {
    paragraphs: &'a [Paragraph],
    content: Vec<Cow<'a, [Inline]>>,
    authors: Vec<Option<&'a str>>,
}

type Start = Option<(usize, u32)>;

impl<'a> Parted<'a> {
    fn new(document: &'a Document) -> Self {
        Self {
            paragraphs: &document.paragraphs,
            content: document
                .paragraphs
                .iter()
                .map(|p| Cow::Borrowed(p.content.as_slice()))
                .collect(),
            authors: document
                .revisions
                .iter()
                .map(|r| r.author.as_deref())
                .collect(),
        }
    }

    /// 独立的普通段直接收留下的字和锚点。删过段落标记的整组和自动编号段
    /// 仍由导入模块处理，组内段号再换回原件段号。
    fn layout(self, pending: &HashSet<usize>) -> (Vec<Laid>, Vec<Start>) {
        let mut laid = Vec::with_capacity(self.paragraphs.len());
        let mut starts = vec![None; self.paragraphs.len()];
        let mut group = Document::default();
        let mut first = 0;
        for (at, content) in self.content.into_iter().enumerate() {
            let p = &self.paragraphs[at];
            let joins = p.mark.deleted.is_some();
            if !joins && group.paragraphs.is_empty() && p.numbering.is_none() {
                let mut text = String::new();
                let mut anchors = Vec::new();
                for one in content.iter() {
                    match one {
                        Inline::Text(run) if kept(run, pending) => text.push_str(&run.text),
                        Inline::Text(_) => {}
                        Inline::Anchor(anchor) => anchors.push((utf16_len(&text), anchor.clone())),
                    }
                }
                if !text.is_empty() || !anchors.is_empty() {
                    starts[at] = Some((laid.len(), 0));
                    laid.push(Laid {
                        part: p.part,
                        place: Place {
                            number: p.number,
                            piece: 1,
                            starts_at: 0,
                        },
                        from: vec![at],
                        level: p.level,
                        cell: p.cell,
                        text,
                        anchors,
                    });
                }
                continue;
            }
            if group.paragraphs.is_empty() {
                first = at;
            }
            let mut content = content.into_owned();
            content.retain_mut(|one| match one {
                Inline::Text(run) if kept(run, pending) => {
                    run.revised.deleted = None;
                    true
                }
                Inline::Text(_) => false,
                Inline::Anchor(_) => true,
            });
            group.paragraphs.push(Paragraph {
                part: p.part,
                number: p.number,
                note: p.note.clone(),
                cell: p.cell,
                level: p.level,
                numbering: p.numbering.clone(),
                content,
                mark: p.mark,
                ..Default::default()
            });
            if joins && at + 1 < self.paragraphs.len() {
                continue;
            }
            for mut one in group.lay_out(View::Clean) {
                let mut offset = 0;
                for index in &mut one.from {
                    starts[first + *index] = Some((laid.len(), offset));
                    for item in &group.paragraphs[*index].content {
                        if let Inline::Text(run) = item {
                            offset += utf16_len(&run.text);
                        }
                    }
                    *index += first;
                }
                laid.push(one);
            }
            group.paragraphs.clear();
        }
        (laid, starts)
    }
}

fn runs<'a>(document: &'a Parted<'_>, paragraph: usize) -> impl Iterator<Item = &'a Run> {
    let content = document.content[paragraph].iter();
    content.filter_map(|one| match one {
        Inline::Text(run) => Some(run),
        Inline::Anchor(_) => None,
    })
}

fn author<'a>(document: &Parted<'a>, revision: usize) -> Option<&'a str> {
    document.authors[revision]
}

/// 一段里各署名的修订，一处一项。`breaks` 里的那一截另起一处。
///
/// 我们署名的几处，不被编辑自己删掉的字隔开（旧稿和新稿里都没有它）；作者在我们插的字中间打了字，
/// 后面接着还是我们插的，算一处。
fn hunks(
    document: &Parted<'_>,
    paragraph: usize,
    breaks: &HashSet<usize>,
    signers: &[String],
    out: &mut Vec<Hunk>,
) {
    let mut names: Vec<Option<&str>> = Vec::new();
    for run in runs(document, paragraph) {
        for one in [run.revised.deleted, run.revised.inserted]
            .into_iter()
            .flatten()
        {
            if !names.contains(&author(document, one)) {
                names.push(author(document, one));
            }
        }
    }
    if names.is_empty() {
        return;
    }
    let all: Vec<&Run> = runs(document, paragraph).collect();
    let signed = |one: Option<usize>| {
        let name = one.and_then(|one| author(document, one));
        name.is_some_and(|name| signers.iter().any(|x| x == name))
    };
    for name in names {
        let ours = name.is_some_and(|name| signers.iter().any(|x| x == name));
        let mine = |one: Option<usize>| one.filter(|&one| author(document, one) == name);
        let mut open: Option<Hunk> = None;
        // 中间夹着的作者打的字：后面接着我们插的字才算进这一处。
        let mut interrupted = false;
        for (nth, run) in all.iter().enumerate() {
            let (deleted, mut inserted) = (mine(run.revised.deleted), mine(run.revised.inserted));
            // 我们插了又删的（建议盖着编辑自己打的字）：对这个署名是删掉的字。
            if ours && deleted.is_some() {
                inserted = None;
            }
            if deleted.is_none() && inserted.is_none() {
                // 只含空字的截不算隔开。
                if run.text.is_empty() || ours && signed(run.revised.deleted) {
                    continue;
                }
                let typed = run.revised.inserted.is_some() && !signed(run.revised.inserted);
                match &open {
                    Some(one) if ours && typed && !one.inserted.is_empty() => interrupted = true,
                    _ => {
                        out.extend(open.take());
                        // 中间没再接上我们的插字，作者打的字不能算到下一处。
                        interrupted = false;
                    }
                }
                continue;
            }
            let pure_delete = deleted.is_some() && inserted.is_none();
            if breaks.contains(&nth)
                || pure_delete && open.as_ref().is_some_and(|one| !one.inserted.is_empty())
                || interrupted && inserted.is_none()
            {
                out.extend(open.take());
                interrupted = false;
            }
            let hunk = open.get_or_insert_with(|| Hunk {
                paragraph,
                revisions: Vec::new(),
                runs: (nth, nth),
                removed: String::new(),
                inserted: String::new(),
                nested: false,
                typed: false,
                modified: None,
                dropped: Vec::new(),
                echo: false,
                ours: false,
                live: false,
                pending: false,
                suggested: false,
                half: Vec::new(),
                stray: false,
                direct: false,
                held_back: false,
                renamed: false,
                unresolved: false,
                confirmed: false,
                at: None,
            });
            hunk.typed |= std::mem::take(&mut interrupted);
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
            let both = run.revised.inserted.is_some() && run.revised.deleted.is_some();
            hunk.nested |= both && !(signed(run.revised.inserted) && signed(run.revised.deleted));
        }
        out.extend(open);
    }
}

/// 一处最后留下来的字：这个署名插的和别人插在中间的，没被删掉的。
fn now_of(document: &Parted<'_>, hunk: &Hunk) -> String {
    let all = runs(document, hunk.paragraph).take(hunk.runs.1 + 1);
    let live = all
        .skip(hunk.runs.0)
        .filter(|run| run.revised.inserted.is_some() && run.revised.deleted.is_none());
    live.map(|run| run.text.as_str()).collect()
}

/// 头上或尾上有相同的字。
fn alike(one: &str, other: &str) -> bool {
    let (first, last) = (one.chars().next(), one.chars().next_back());
    first.is_some() && (first == other.chars().next() || last == other.chars().next_back())
}

/// 作者在哪一条建议换上的字上改过。两头紧挨着的别的建议先照账剥掉。`interrupted`：文件里看得出
/// 作者在我们插的字里打过、删过字。返回那条建议，和要在哪几个字节处另切开。
fn reworked<'a>(
    hunk: &Hunk,
    rows: &[&'a Row],
    words: &Words,
    interrupted: bool,
    now: &str,
) -> Option<(&'a Row, Vec<usize>)> {
    let (mut removed, mut inserted) = (hunk.removed.as_str(), hunk.inserted.as_str());
    if removed.is_empty() || inserted.is_empty() || now.is_empty() {
        return None;
    }
    // 整处正好由账上的几行拼成（紧挨着的几条合成一处，有的只点了一半），没有人改过。
    if !interrupted && words.tile(removed, inserted, true).2 {
        return None;
    }
    let (mut front, mut back) = ((0, 0), (0, 0));
    let whole = |row: &Row| {
        row.mark.is_some() && !removed_of(row).is_empty() && !inserted_of(row).is_empty()
    };
    loop {
        let found = rows.iter().find(|row| {
            whole(row)
                && removed_of(row) == removed
                && (interrupted || inserted != inserted_of(row))
        });
        if let Some(row) = found {
            // 留下来的字正是另一条建议换上的：那是它的，不是在这一条上改的。
            let theirs = rows
                .iter()
                .any(|one| one.mark != row.mark && inserted_of(one) == now);
            if theirs || !alike(now, inserted_of(row)) {
                return None;
            }
            let mut cuts = Vec::new();
            let (head, tail) = (front.0, front.0 + removed.len());
            let after = hunk.removed.len() + front.1;
            if front.0 + front.1 + back.0 + back.1 > 0 {
                cuts.extend([head, tail, after, after + inserted.len()]);
            }
            return Some((row, cuts));
        }
        let peel = rows.iter().find(|row| {
            whole(row)
                && removed.len() > removed_of(row).len()
                && (removed.starts_with(removed_of(row)) && inserted.starts_with(inserted_of(row))
                    || removed.ends_with(removed_of(row)) && inserted.ends_with(inserted_of(row)))
        })?;
        let (one, two) = (removed_of(peel), inserted_of(peel));
        if removed.starts_with(one) && inserted.starts_with(two) {
            (removed, inserted) = (&removed[one.len()..], &inserted[two.len()..]);
            front = (front.0 + one.len(), front.1 + two.len());
        } else {
            removed = &removed[..removed.len() - one.len()];
            inserted = &inserted[..inserted.len() - two.len()];
            back = (back.0 + one.len(), back.1 + two.len());
        }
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
    fn new(rows: impl IntoIterator<Item = &'a Row>) -> Self {
        let mut words = Self::default();
        for row in rows.into_iter().filter(|row| row.reply.is_none()) {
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
        // 已认出原段，段上没有记账的修订，不必逐字找切口。
        if self.both.is_empty() && self.removed.is_empty() && self.inserted.is_empty() {
            return (Vec::new(), middle == 0, length == 0);
        }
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

/// 整段是编辑删掉的、或者编辑添的：段落标记和每一截字都是我们同一个署名的删除（插入），没有别的
/// 修订。建议从不增删段落标记。整段增删时标记可能记在自己身上，也可能记在前一段上。
fn whole_edit(document: &Parted<'_>, paragraph: usize, signers: &[String]) -> bool {
    let name = |one: Option<usize>| one.and_then(|one| author(document, one));
    let mark = |at: usize| document.paragraphs[at].mark;
    let written = || runs(document, paragraph).filter(|run| !run.text.is_empty());
    type Sides = fn(Revised) -> (Option<usize>, Option<usize>);
    // 绝大多数段落的标记没有动过。
    let plain = |at: usize| mark(at) == Revised::default();
    if plain(paragraph) && paragraph.checked_sub(1).is_none_or(plain) {
        return false;
    }
    let sides: [Sides; 2] = [
        |one| (one.deleted, one.inserted),
        |one| (one.inserted, one.deleted),
    ];
    sides.into_iter().any(|side| {
        let marked = name(side(mark(paragraph)).0).or_else(|| {
            let before = paragraph.checked_sub(1).map(mark);
            name(before.and_then(|one| side(one).0))
        });
        marked.is_some_and(|by| {
            signers.iter().any(|one| one == by)
                && written().next().is_some()
                && written().all(|run| {
                    let (mine, other) = side(run.revised);
                    name(mine) == Some(by) && other.is_none()
                })
        })
    })
}

/// 切开各段时不变的几样。
struct Cutting<'a> {
    signers: &'a [String],
    /// 整份换过署名。
    stripped: bool,
    /// 整处查得出是直接改的几处，不切。
    directly: HashSet<(usize, usize)>,
}

/// 把一段里我们的修订照账上的行切开。返回从哪几截起另算一处。
fn split(
    document: &mut Parted<'_>,
    paragraph: usize,
    found: &[Hunk],
    cutting: &Cutting,
    words: &Words,
    rows: &[&Row],
    matched: bool,
) -> HashSet<usize> {
    let &Cutting {
        signers,
        stripped,
        ref directly,
    } = cutting;
    // (第几截, 截内第几个字节)
    let mut cuts = BTreeSet::new();
    for hunk in found {
        if directly.contains(&(paragraph, hunk.runs.0)) {
            continue;
        }
        let name = author(document, hunk.revisions[0]);
        let ours = name.is_some_and(|name| signers.iter().any(|one| one == name));
        let reworked = match ours || stripped {
            true => {
                let interrupted = hunk.typed || hunk.nested && hunk.live;
                reworked(hunk, rows, words, interrupted, &now_of(document, hunk))
            }
            false => None,
        };
        let at = match reworked {
            Some((_, cuts)) => cuts,
            // 认不出是哪一段的，整本账都算可能，只在整处切得齐时切。
            None if (ours || stripped) && matched => words.cuts(&hunk.removed, &hunk.inserted),
            None => words.whole_cuts(&hunk.removed, &hunk.inserted),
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
    let out = document.content[paragraph].to_mut();
    let content = std::mem::take(out);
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
fn renumber(document: &mut Parted<'_>, hunk: &Hunk) -> Vec<usize> {
    let name = document.authors[hunk.revisions[0]];
    let mut fresh: [Option<usize>; 2] = [None, None];
    let content = document.content[hunk.paragraph].to_mut().iter_mut();
    let all = content.filter_map(|one| match one {
        Inline::Text(run) => Some(run),
        Inline::Anchor(_) => None,
    });
    for run in all.take(hunk.runs.1 + 1).skip(hunk.runs.0) {
        // 我们署名下又插又删的（建议盖着编辑自己打的字），只换删的那一半：打的字要留着。
        let theirs = |one: Option<usize>| one.is_some_and(|one| document.authors[one] == name);
        let both = hunk.ours && theirs(run.revised.deleted) && theirs(run.revised.inserted);
        let sides = [
            Some(&mut run.revised.deleted),
            (!both).then_some(&mut run.revised.inserted),
        ];
        for (side, place) in sides.into_iter().zip(&mut fresh) {
            let Some(side) = side else { continue };
            let Some(old) = *side else { continue };
            if document.authors[old] != name {
                continue;
            }
            let new = *place.get_or_insert_with(|| {
                document.authors.push(name);
                document.authors.len() - 1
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
fn offsets(document: &Parted<'_>, paragraph: usize, pending: &HashSet<usize>) -> Vec<u32> {
    let mut all = Vec::with_capacity(document.content[paragraph].len() + 1);
    all.push(0);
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
    document: &Parted<'_>,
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

fn four(mut text: impl Iterator<Item = char>) -> [char; 4] {
    std::array::from_fn(|_| text.next().unwrap_or('\0'))
}

fn last_four(text: impl DoubleEndedIterator<Item = char>) -> [char; 4] {
    let mut last = four(text.rev());
    last.reverse();
    last
}

/// 一处的两边各两个字夹着 `middle`，段首段末垫空字。返回两头接缝上的四个字。
fn grams(head: &str, middle: &str, tail: &str) -> [[char; 4]; 2] {
    let mut left = head.chars().rev();
    let mut right = tail.chars();
    let [b, a] = std::array::from_fn(|_| left.next().unwrap_or('\0'));
    let [c, d] = std::array::from_fn(|_| right.next().unwrap_or('\0'));
    let text = [a, b].into_iter().chain(middle.chars()).chain([c, d]);
    [four(text.clone()), last_four(text)]
}

/// 只带一边前后文的四个字：另一边作者动过时看这一对。一个字也没有的不算。
fn flanks(head: &str, middle: &str, tail: &str) -> Option<[[char; 4]; 2]> {
    if middle.is_empty() {
        return None;
    }
    Some([
        four(middle.chars().chain(tail.chars())),
        last_four(head.chars().chain(middle.chars())),
    ])
}

/// 每段两头各补两个空字。查修订归属和找候选段使用同样的四字窗口。
fn windows(text: impl Iterator<Item = char>) -> impl Iterator<Item = [char; 4]> {
    let mut four = ['\0'; 4];
    text.chain(['\0', '\0'])
        .map(move |next| {
            four.rotate_left(1);
            four[3] = next;
            four
        })
        .skip(1)
}

/// 扫旧稿时绝大多数四字组都不在查询表里。用位图排除肯定不在的，
/// 命中的仍用完整的四个 Unicode 字符查表，碰撞不会改变判断。
struct GramFilter(Vec<u64>);

impl GramFilter {
    fn new(keys: impl ExactSizeIterator<Item = [char; 4]>) -> Self {
        Self::with_capacity(keys.len(), keys)
    }

    fn with_capacity(count: usize, keys: impl Iterator<Item = [char; 4]>) -> Self {
        let mut filter = Self(vec![0; count.div_ceil(4).next_power_of_two()]);
        for key in keys {
            let (at, bit) = filter.slot(key);
            filter.0[at] |= bit;
        }
        filter
    }

    fn slot(&self, [a, b, c, d]: [char; 4]) -> (usize, u64) {
        let pair = |a: char, b: char| (u64::from(a) << 21) | u64::from(b);
        let value = pair(a, b).wrapping_mul(0x9e37_79b9_7f4a_7c15)
            ^ pair(c, d).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        (
            (value >> 32) as usize & (self.0.len() - 1),
            1 << (value >> 58),
        )
    }

    fn may_contain(&self, key: [char; 4]) -> bool {
        let (at, bit) = self.slot(key);
        self.0[at] & bit != 0
    }
}

/// 旧稿里本来就是这一处改完的样子、而不是改之前的样子的几处。所有要查的一起扫一遍旧稿。
fn proven(
    document: &Parted<'_>,
    old: &[OldParagraph<'_>],
    hunks: &[Hunk],
    waiting: &HashSet<usize>,
    wanted: &[usize],
    known: &HashSet<usize>,
) -> HashSet<usize> {
    let mut found = HashMap::with_capacity(wanted.len() * 8);
    let mut seen = Vec::with_capacity(wanted.len() * 8);
    let mut indices = |grams: [[char; 4]; 2]| {
        grams.map(|gram| {
            *found.entry(gram).or_insert_with(|| {
                seen.push(false);
                seen.len() - 1
            })
        })
    };
    let asked: Vec<_> = wanted
        .iter()
        .map(|&at| {
            let hunk = &hunks[at];
            let words = |from: usize, to: usize| {
                let all = runs(document, hunk.paragraph).skip(from);
                let mut kept = all.take(to - from).filter(|run| kept(run, waiting));
                let Some(first) = kept.next() else {
                    return Cow::Borrowed("");
                };
                let mut text = Cow::Borrowed(first.text.as_str());
                for run in kept {
                    text.to_mut().push_str(&run.text);
                }
                text
            };
            let head = words(0, hunk.runs.0);
            let tail = words(hunk.runs.1 + 1, usize::MAX);
            let done = grams(&head, &hunk.inserted, &tail);
            let undone = grams(&head, &hunk.removed, &tail);
            let (done_side, undone_side) = if known.contains(&at) {
                (None, None)
            } else {
                (
                    flanks(&head, &hunk.inserted, &tail),
                    flanks(&head, &hunk.removed, &tail),
                )
            };
            (
                at,
                indices(done),
                indices(undone),
                done_side.map(&mut indices),
                undone_side.map(&mut indices),
            )
        })
        .collect();
    if found.is_empty() {
        return HashSet::new();
    }
    let filter = GramFilter::new(found.keys().copied());
    for one in old {
        for four in windows(one.text.chars()) {
            if filter.may_contain(four)
                && let Some(&index) = found.get(&four)
            {
                seen[index] = true;
            }
        }
    }
    let all = |two: &[usize]| two.iter().all(|&index| seen[index]);
    let any = |two: &[usize]| two.iter().any(|&index| seen[index]);
    // 改完的样子两头都在；或者只有一头在（作者在另一头动过手），改之前的样子两头都不在。
    let right = asked.into_iter().filter(|one| {
        // 和账上一条一字不差的，只认两头都在。换上的字包着原字的，单看一边说明不了什么。
        let hunk = &hunks[one.0];
        let sided = !known.contains(&one.0);
        let (done, undone, done_side, undone_side) = (&one.1, &one.2, &one.3, &one.4);
        all(done) && !all(undone)
            || sided
                && (any(done)
                    || !hunk.inserted.contains(&hunk.removed)
                        && done_side.as_ref().is_some_and(|side| any(side)))
                && !any(undone)
                && !undone_side.as_ref().is_some_and(|side| any(side))
    });
    right.map(|one| one.0).collect()
}

/// 旧稿里同样的四个字出现在这么多段以上，说明不了返稿的这一段是哪一段。
const COMMON: usize = 16;

/// 返稿里带修订的每一段，可能对着账上的哪几行：和它有四个连着的字相同的旧段上的行。哪一段都
/// 认不出的不在里面，整本账都算可能。
fn local<'a>(
    document: &Parted<'_>,
    old: &[OldParagraph<'_>],
    ledger: &'a [Row],
    revised: Vec<usize>,
) -> HashMap<usize, Vec<&'a Row>> {
    if revised.is_empty() || ledger.is_empty() {
        return HashMap::new();
    }
    let number: HashMap<ParagraphId, usize> = old
        .iter()
        .enumerate()
        .map(|(at, one)| (one.id, at))
        .collect();
    let mut rows: HashMap<usize, Vec<&Row>> = HashMap::new();
    for row in ledger.iter().filter(|row| row.reply.is_none()) {
        if row.removed.is_none() && row.inserted.is_none() {
            continue;
        }
        if let Some(&at) = number.get(&row.paragraph) {
            rows.entry(at).or_default().push(row);
        }
    }
    if rows.is_empty() {
        return HashMap::new();
    }
    let count = rows
        .keys()
        .map(|&at| old[at].text.chars().count() + 1)
        .sum();
    let marked = GramFilter::with_capacity(
        count,
        rows.keys().flat_map(|&at| windows(old[at].text.chars())),
    );
    let mut out = HashMap::with_capacity(revised.len());
    let mut todo = revised;
    // 所有带账旧段的四字组都查，位图只能多选。另取每种排法的第一个完整窗口
    // （前两个有段首填充），常能直接证明原段存在但没有账。未获任何证据的段
    // 再查全部窗口，避免把无账的段误作来历不明。两轮都在整份旧稿里计频。
    for exhaustive in [false, true] {
        if todo.is_empty() {
            break;
        }
        #[derive(Default)]
        struct Hits {
            last: Option<usize>,
            count: usize,
            marked: Vec<usize>,
        }
        let mut found = HashMap::with_capacity(todo.len());
        let mut hits = Vec::with_capacity(todo.len());
        let mut asked = Vec::with_capacity(todo.len());
        for paragraph in todo.drain(..) {
            let mut mine = Vec::new();
            let mut omitted = false;
            for accepted in [true, false] {
                let kept = runs(document, paragraph).filter(|run| match accepted {
                    true => run.revised.deleted.is_none(),
                    false => run.revised.inserted.is_none(),
                });
                for (pos, gram) in windows(kept.flat_map(|run| run.text.chars())).enumerate() {
                    if !exhaustive && pos != 2 && !marked.may_contain(gram) {
                        omitted = true;
                        continue;
                    }
                    let index = found.entry(gram).or_insert_with(|| {
                        hits.push(Hits::default());
                        hits.len() - 1
                    });
                    mine.push(*index);
                }
            }
            asked.push((paragraph, mine, omitted));
        }
        let filter = GramFilter::new(found.keys().copied());
        for (at, one) in old.iter().enumerate() {
            let has_rows = rows.contains_key(&at);
            for gram in windows(one.text.chars()).filter(|&gram| filter.may_contain(gram)) {
                let Some(&index) = found.get(&gram) else {
                    continue;
                };
                let hit = &mut hits[index];
                if hit.count <= COMMON && hit.last != Some(at) {
                    hit.last = Some(at);
                    hit.count += 1;
                    if has_rows {
                        hit.marked.push(at);
                    }
                }
            }
        }
        for (paragraph, mine, omitted) in asked {
            let mut matches = mine
                .into_iter()
                .map(|i| &hits[i])
                .filter(|hit| (1..=COMMON).contains(&hit.count))
                .peekable();
            if matches.peek().is_some() {
                let near: BTreeSet<usize> = matches.flat_map(|hit| &hit.marked).copied().collect();
                out.insert(
                    paragraph,
                    near.iter().flat_map(|at| &rows[at]).copied().collect(),
                );
            } else if omitted {
                todo.push(paragraph);
            }
        }
    }
    out
}

#[cfg(test)]
#[test]
fn local_distinguishes_unmarked_from_unknown_and_keeps_late_candidates() {
    let old = ["甲乙丙丁戊己庚辛", "春夏秋冬", "风霜雨雪"].map(|text| OldParagraph {
        id: ParagraphId::random(),
        text,
    });
    let ledger = [1, 2].map(|at| Row {
        paragraph: old[at].id,
        removed: Some(old[at].text.into()),
        inserted: None,
        mark: Some(MarkId::random()),
        reply: None,
        comment: None,
        quote: old[at].text.into(),
        before: String::new(),
        after: String::new(),
    });
    let document = Document {
        paragraphs: ["壹贰叁肆戊己庚辛", "壹贰叁肆", "甲乙丙丁风霜雨雪春夏秋冬"]
            .into_iter()
            .map(|text| Paragraph {
                content: vec![Inline::Text(Run {
                    text: text.into(),
                    ..Default::default()
                })],
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    };
    let local = local(&Parted::new(&document), &old, &ledger, vec![0, 1, 2]);
    assert!(local[&0].is_empty());
    assert!(!local.contains_key(&1));
    assert_eq!(local[&2], [&ledger[0], &ledger[1]]);
}

/// 只删的一处旁边紧挨着打上去的字，只插的一处旁边紧挨着删掉的字。账上哪条建议要删、要换上的
/// 那几个字不算；只有一个字的到处都是，照算。
fn rewritten(document: &Parted<'_>, hunk: &Hunk, ledger: &[&Row]) -> bool {
    let all: Vec<&Run> = runs(document, hunk.paragraph).collect();
    let other = |run: &&&Run| match hunk.inserted.is_empty() {
        true => run.revised.inserted.is_some() && run.revised.deleted.is_none(),
        false => run.revised.deleted.is_some(),
    };
    let written = |run: &&&Run| !run.text.is_empty();
    let before = all[..hunk.runs.0].iter().rev().find(written);
    let after = all[hunk.runs.1 + 1..].iter().find(written);
    let ours = |run: &&&Run| {
        ledger.iter().any(|row| {
            let words = match hunk.inserted.is_empty() {
                true => inserted_of(row),
                false => removed_of(row),
            };
            row.mark.is_some() && words == run.text && words.chars().nth(1).is_some()
        })
    };
    let all = before.iter().chain(&after);
    all.copied().any(|run| other(&run) && !ours(&run))
}

/// 一处某一边看过去是什么。
#[derive(Clone, Copy)]
enum Side<'a> {
    /// 段首、段末。
    Edge,
    /// 作者删掉、没有另写字顶上的原字。给的是删掉的那一片里离这一处最远的一截。
    Gone(&'a str),
    Live(&'a str),
}

/// `runs` 从这一处往外排。删掉又另打了字的是改写，不算删。
fn side<'a>(runs: impl Iterator<Item = &'a Run>) -> Side<'a> {
    let mut gone = None;
    for run in runs {
        if run.revised.deleted.is_some() {
            gone = Some(run.text.as_str());
            continue;
        }
        return match gone {
            Some(far) if run.revised.inserted.is_none() => Side::Gone(far),
            _ => Side::Live(&run.text),
        };
    }
    gone.map_or(Side::Edge, Side::Gone)
}

/// 作者连这一处要留着的原字一起删了：两边紧挨着的字都被他删了；整段只剩这一处；或者这一处在句首、
/// 句末，这一句别的字都被他删了。
fn swallowed(
    document: &Parted<'_>,
    hunk: &Hunk,
    signers: &[String],
    proposed: &HashSet<&str>,
) -> bool {
    let signed = |one: Option<usize>| {
        let name = one.and_then(|one| author(document, one));
        name.is_some_and(|name| signers.iter().any(|x| x == name))
    };
    if hunk.live || hunk.removed.is_empty() {
        return false;
    }
    let all: Vec<&Run> = runs(document, hunk.paragraph).collect();
    // 编辑直接删掉的、我们别的建议要删要插的（插了又被划掉的也算），都不是旁边的字。
    let written = |run: &&&Run| {
        !run.text.is_empty()
            && !signed(run.revised.deleted)
            && !(signed(run.revised.inserted)
                && run.revised.deleted.is_some()
                && proposed.contains(run.text.as_str()))
    };
    let left = side(all[..hunk.runs.0].iter().rev().filter(written).copied());
    let right = side(all[hunk.runs.1 + 1..].iter().filter(written).copied());
    if matches!((left, right), (Side::Gone(_), Side::Gone(_))) {
        return true;
    }
    let mark = document.paragraphs[hunk.paragraph].mark.deleted;
    let marked = mark.is_some() && !signed(mark);
    // 整段：别处一个字也不剩。
    let bare = |one: Side| !matches!(one, Side::Live(_));
    if bare(left) && bare(right) {
        let gone = |one: Side| matches!(one, Side::Gone(_));
        return gone(left) || gone(right) || marked;
    }
    let ends = |text: &str| text.ends_with(['。', '！', '？', '!', '?', '…']);
    match (left, right) {
        (Side::Live(before), Side::Gone(far)) => ends(before) && ends(far),
        (Side::Gone(far), Side::Live(_) | Side::Edge) => {
            // 删掉的那一片要从句首起。
            let start = all
                .iter()
                .position(|run| std::ptr::eq(run.text.as_str(), far));
            let before = start.and_then(|at| all[..at].iter().rev().find(|run| written(run)));
            ends(&hunk.removed) && before.is_none_or(|run| ends(&run.text))
        }
        _ => false,
    }
}

/// 我们署名的、会被账上的字切开又拼不全的几处里，整处就查得出是编辑直接改的：不拿账上的短字去
/// 切它。返回它们在第几段、从第几截起。
fn uncut<'a, 'w>(
    document: &Parted<'_>,
    old: &[OldParagraph<'_>],
    all: &[Hunk],
    signers: &[String],
    words: &impl Fn(usize) -> &'w Words<'a>,
) -> HashSet<(usize, usize)>
where
    'a: 'w,
{
    // 账上的字拼得全的是建议，算前后文时照没处理看。
    let mut waiting = HashSet::new();
    let mut asked = Vec::new();
    for (at, hunk) in all.iter().enumerate() {
        let name = author(document, hunk.revisions[0]);
        if !name.is_some_and(|name| signers.iter().any(|one| one == name)) {
            continue;
        }
        let near = words(hunk.paragraph);
        if near.tile(&hunk.removed, &hunk.inserted, true).2 {
            waiting.extend(hunk.revisions.iter().copied());
        } else if !hunk.nested && !near.cuts(&hunk.removed, &hunk.inserted).is_empty() {
            asked.push(at);
        }
    }
    if asked.is_empty() {
        return HashSet::new();
    }
    let shown = proven(document, old, all, &waiting, &asked, &HashSet::new());
    let keys = shown.iter().map(|&at| (all[at].paragraph, all[at].runs.0));
    keys.collect()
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
        Self::with_confirmed(document, old, ledger, signers, &HashMap::new())
    }

    /// 重排同一份返稿。确认项的键是本份 `document.revisions` 的下标，即原件的修订。
    /// 只在发现需要确认的匿名删除时使用确认项。
    pub fn with_confirmed(
        document: &'a Document,
        old: &[OldParagraph<'_>],
        ledger: &'a [Row],
        signers: &'a [String],
        confirmed: &HashMap<usize, RevisionOrigin>,
    ) -> Self {
        let every: Vec<&Row> = ledger.iter().filter(|row| row.reply.is_none()).collect();
        let words = Words::new(every.iter().copied());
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
        let unsigned = !comments
            .clone()
            .map(|one| &one.author)
            .chain(revisions)
            .any(|one| signer(one.as_deref()));
        let stripped = unsigned
            && comments
                .filter(|one| code(&one.text).is_some_and(|code| codes.contains(code)))
                .nth(1)
                .is_some();
        // 先按原件归拢一次，查直接修改、找切口共用。只有切开过的段需要重算。
        let mut parted = Parted::new(document);
        let mut original =
            Vec::with_capacity(document.revisions.len().min(document.paragraphs.len()));
        let no_breaks = HashSet::new();
        for paragraph in 0..document.paragraphs.len() {
            hunks(&parted, paragraph, &no_breaks, signers, &mut original);
        }
        let revised = original
            .chunk_by(|a, b| a.paragraph == b.paragraph)
            .map(|group| group[0].paragraph)
            .collect();
        let local = local(&parted, old, ledger, revised);
        let empty = Words::new(std::iter::empty());
        let nearby: HashMap<usize, Words> = local
            .iter()
            .filter(|(_, rows)| !rows.is_empty())
            .map(|(&at, rows)| (at, Words::new(rows.iter().copied())))
            .collect();
        let near_words = |paragraph: usize| {
            nearby.get(&paragraph).unwrap_or_else(|| {
                if local.contains_key(&paragraph) {
                    &empty
                } else {
                    &words
                }
            })
        };
        let cutting = Cutting {
            signers,
            stripped,
            directly: uncut(&parted, old, &original, signers, &near_words),
        };

        let mut found = Vec::with_capacity(original.len());
        let mut original = original.into_iter();
        while let Some(first) = original.as_slice().first() {
            let paragraph = first.paragraph;
            let count = original
                .as_slice()
                .iter()
                .take_while(|one| one.paragraph == paragraph)
                .count();
            // 整段增删的是编辑自己改的：原样采纳，不拿账上的字去切。
            if whole_edit(&parted, paragraph, signers) {
                for mut hunk in original.by_ref().take(count) {
                    hunk.direct = true;
                    found.push(hunk);
                }
                continue;
            }
            let rows = local.get(&paragraph);
            let breaks = split(
                &mut parted,
                paragraph,
                &original.as_slice()[..count],
                &cutting,
                near_words(paragraph),
                rows.map_or(&every[..], |rows| rows),
                rows.is_some(),
            );
            let group = original.by_ref().take(count);
            if breaks.is_empty() {
                found.extend(group);
            } else {
                group.for_each(drop);
                hunks(&parted, paragraph, &breaks, signers, &mut found);
            }
        }
        let here = |paragraph: usize| local.get(&paragraph).unwrap_or(&every);
        // 删掉的字可能是某条建议要删的一截。作者改过那一段前后的字时可能认错段，不止一个字又
        // 和某条建议一字不差的，整本账都看。
        let whole_of: HashSet<&str> = every
            .iter()
            .filter(|row| row.mark.is_some())
            .map(|row| removed_of(row))
            .collect();
        let pieced = |paragraph: usize, gone: &str| {
            let part = |row: &&Row| row.mark.is_some() && removed_of(row).contains(gone);
            here(paragraph).iter().any(part)
                || gone.chars().nth(1).is_some() && whole_of.contains(gone)
        };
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
            if hunk.direct {
                fresh.push(Vec::new());
                continue;
            }
            if hunk.ours || stripped {
                let interrupted = hunk.typed || hunk.nested && hunk.live;
                let now = now_of(&parted, hunk);
                let near = near_words(hunk.paragraph);
                let found = reworked(hunk, here(hunk.paragraph), near, interrupted, &now);
                hunk.modified = found.and_then(|(row, _)| Some((row.mark?, now)));
            }
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            let known = suggested.contains_key(&key) && hunk.modified.is_none();
            hunk.suggested = hunk.ours && known;
            hunk.pending = hunk.suggested && !hunk.nested && !hunk.typed;
            let own = match hunk.ours || known || hunk.modified.is_some() {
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
        let known: HashSet<usize> = asked
            .iter()
            .copied()
            .filter(|&at| {
                let key = (found[at].removed.as_str(), found[at].inserted.as_str());
                suggested.contains_key(&key)
            })
            .collect();
        let shown = proven(&parted, old, &found, &waiting, &asked, &known);
        let old_texts: HashMap<&str, Option<ParagraphId>> = if known.is_empty() {
            HashMap::new()
        } else {
            let mut texts = HashMap::with_capacity(old.len());
            for one in old {
                texts
                    .entry(one.text)
                    .and_modify(|id| *id = None)
                    .or_insert(Some(one.id));
            }
            texts
        };
        for (at, hunk) in found.iter_mut().enumerate() {
            if fresh[at].is_empty() || hunk.modified.is_some() {
                continue;
            }
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            let known = suggested.get(&key);
            let rows = direct.get(&key);
            if known.is_none() {
                // 单删的一处、又不是哪条建议要删的一截，只能是编辑删的。
                let lone = hunk.ours
                    && hunk.inserted.is_empty()
                    && !hunk.nested
                    && !hunk.removed.is_empty()
                    && !pieced(hunk.paragraph, &hunk.removed);
                hunk.direct = lone || rows.is_some() || shown.contains(&at);
                continue;
            }
            let near = around(&parted, hunk.paragraph, hunk.runs, &waiting);
            let fits = known.is_some_and(|all| all.iter().any(|row| near.beside(row)));
            let edited = shown.contains(&at)
                || rows.is_some_and(|all| all.iter().any(|row| near.beside(row)));
            if hunk.ours {
                let elsewhere = hunk.pending
                    && fits
                    && known.is_some_and(|rows| {
                        let text = |middle: &str| {
                            let mut all = runs(&parted, hunk.paragraph).enumerate();
                            let mut out = String::new();
                            for (nth, run) in &mut all {
                                if nth == hunk.runs.0 {
                                    out.push_str(middle);
                                }
                                if (nth < hunk.runs.0 || nth > hunk.runs.1) && kept(run, &waiting) {
                                    out.push_str(&run.text);
                                }
                            }
                            out
                        };
                        !old_texts.contains_key(text(&hunk.removed).as_str())
                            && old_texts
                                .get(text(&hunk.inserted).as_str())
                                .is_some_and(|id| {
                                    id.is_some_and(|id| rows.iter().all(|row| row.paragraph != id))
                                })
                    });
                // 前后文对不上、又查得出是直接改的字，才不是那条建议：查不出的一律算没处理，
                // 删了没人同意删的字比多留几个字坏得多。
                if hunk.pending && ((!fits && edited) || elsewhere) {
                    hunk.pending = false;
                    hunk.suggested = false;
                    hunk.stray = true;
                    hunk.direct = true;
                }
            } else {
                // 删除旁边紧跟着另打的字，不能把删除单独算成原建议。
                if hunk.inserted.is_empty() && rewritten(&parted, hunk, here(hunk.paragraph)) {
                    continue;
                }
                // 只加字的一处不采纳就少了字，位置对得上才算。
                let placed = fits || stripped && !hunk.removed.is_empty();
                hunk.renamed = !hunk.nested && !edited && placed;
                // 署名一处也不剩、两边又都动过：没有批注可作证，也不能说成照改了。长到不会是
                // 作者碰巧删的，原字留下。
                if unsigned && !hunk.nested && !edited && !hunk.removed.is_empty() {
                    hunk.echo = true;
                    let exact = |row: &&Row| (removed_of(row), inserted_of(row)) == key;
                    hunk.renamed |= hunk.removed.chars().nth(3).is_some()
                        && here(hunk.paragraph).iter().any(exact);
                }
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
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            // 署名全换掉以后认不出是不是我们的，字和账上一条一字不差就照我们的算。
            let ours = hunk.suggested
                || unsigned && hunk.modified.is_none() && suggested.contains_key(&key);
            if !ours || !hunk.nested || hunk.live {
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
            if written && !unsigned {
                continue;
            }
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            hunk.half = suggested[&key].iter().filter_map(|row| row.mark).collect();
            hunk.half.dedup();
            hunk.suggested = false;
            hunk.renamed = !hunk.ours;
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
            // 署名全换掉以后，只删原字、只插字的一处也可能是只点了一半。紧挨着还有另一半样子的，
            // 是作者自己的改写。
            let long = |one: &str| one.chars().nth(1).is_some();
            let anonymous = unsigned
                || hunk
                    .revisions
                    .iter()
                    .all(|&revision| document.revisions[revision].author.is_none());
            let lone = anonymous
                && (hunk.inserted.is_empty() && !hunk.removed.is_empty()
                    || hunk.removed.is_empty() && long(&hunk.inserted))
                && !rewritten(&parted, hunk, here(hunk.paragraph));
            if !(hunk.ours || lone)
                || hunk.suggested
                || hunk.stray
                || !hunk.half.is_empty()
                || hunk.modified.is_some()
            {
                continue;
            }
            let mut near = None;
            let mut listed = HashSet::new();
            for row in halves.of(hunk) {
                let same = match hunk.removed.is_empty() {
                    true => hunk.inserted == inserted_of(row),
                    false => hunk.removed == removed_of(row),
                };
                if !hunk.ours && !same {
                    continue;
                }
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
                    // 批注证明整份换过署名的：单删、单插的正是这条要删、要换上的字，两边都改过也算。
                    && (near.half_of(hunk, row)
                        || stripped
                            && lone
                            && same
                            && local.contains_key(&hunk.paragraph)
                            && here(hunk.paragraph).iter().any(|one| one.mark == row.mark))
                {
                    listed.insert(mark);
                    hunk.half.push(mark);
                }
            }
            if !hunk.ours && !hunk.half.is_empty() && !hunk.removed.is_empty() {
                let all_confirmed = |origin| {
                    hunk.revisions
                        .iter()
                        .all(|revision| confirmed.get(revision) == Some(&origin))
                };
                if all_confirmed(RevisionOrigin::Author) {
                    hunk.half.clear();
                    continue;
                }
                hunk.confirmed = all_confirmed(RevisionOrigin::Suggestion);
                hunk.unresolved = !hunk.confirmed;
            }
            // 删的那一半不采纳：作者没有说要删。
            hunk.renamed |= !hunk.ours && !hunk.confirmed && !hunk.half.is_empty();
            if !hunk.half.is_empty() && !hunk.removed.is_empty() {
                // 别人名下的这一处前面没有换过修订号。
                if fresh[at].is_empty() {
                    fresh[at] = renumber(&mut parted, hunk);
                }
                waiting.extend(fresh[at].iter().copied());
            }
        }

        // 署着我们的名、删的字是某条建议要删的一截、又查不出是直接改的：原字留着。账上建议之外
        // 的删除只能是编辑自己改的。
        let reworked: HashSet<MarkId> = found
            .iter()
            .filter_map(|hunk| hunk.modified.as_ref().map(|one| one.0))
            .collect();
        for (at, hunk) in found.iter_mut().enumerate() {
            if hunk.ours
                && !hunk.suggested
                && hunk.half.is_empty()
                && !hunk.direct
                && !hunk.nested
                && hunk.modified.is_none()
                && !hunk.removed.is_empty()
                && pieced(hunk.paragraph, &hunk.removed)
                // 只点了一半剩下的，不会带着那条建议里没有的字。
                && (hunk.inserted.is_empty()
                    || every.iter().any(|row| {
                        row.mark.is_some()
                            && removed_of(row).contains(&hunk.removed)
                            && inserted_of(row).contains(&hunk.inserted)
                    }))
                && (hunk.removed.chars().nth(1).is_some() || {
                    // 一个字到处都是：至少一边紧挨着的字还对得上账，才当是那条建议剩下的。
                    let near = around(&parted, hunk.paragraph, hunk.runs, &waiting);
                    let gone = hunk.removed.as_str();
                    // 整处已经对上的建议，不会另外还剩一个字。
                    // 换上的字原样接在后面的，是照改过了。
                    let settled = |row: &&&Row| {
                        let words = inserted_of(row);
                        row.mark.is_some_and(|mark| reworked.contains(&mark))
                            || !words.is_empty() && near.tail.starts_with(words)
                    };
                    here(hunk.paragraph).iter().filter(|row| !settled(row)).any(|row| {
                        removed_of(row).match_indices(gone).any(|(at, _)| {
                            let removed = removed_of(row);
                            let (front, back) = (&removed[..at], &removed[at + gone.len()..]);
                            near.follows(&format!("{}{front}", row.before))
                                || near.precedes(&format!("{back}{}", row.after))
                        })
                    })
                })
            {
                hunk.held_back = true;
                waiting.extend(fresh[at].iter().copied());
            }
        }

        // 要留着原字的几处，作者连它一起删了的，照删。
        let proposed: HashSet<&str> = every
            .iter()
            .filter(|row| row.mark.is_some())
            .map(|row| inserted_of(row))
            .collect();
        for (at, hunk) in found.iter_mut().enumerate() {
            if unsigned
                || !hunk.ours
                || !fresh[at].iter().any(|one| waiting.contains(one))
                || !swallowed(&parted, hunk, signers, &proposed)
            {
                continue;
            }
            let (gone, added) = (hunk.removed.as_str(), hunk.inserted.as_str());
            let rows = here(hunk.paragraph).iter().filter(|row| {
                removed_of(row).contains(gone) && (added.is_empty() || inserted_of(row) == added)
            });
            hunk.dropped = rows.filter_map(|row| row.mark).collect();
            hunk.pending = false;
            hunk.suggested = false;
            hunk.held_back = false;
            hunk.half.clear();
            fresh[at].iter().for_each(|one| {
                waiting.remove(one);
            });
        }
        let pending = waiting;
        let mut previous = None;
        let mut at = Vec::new();
        for hunk in &mut found {
            if previous != Some(hunk.paragraph) {
                at = offsets(&parted, hunk.paragraph, &pending);
                previous = Some(hunk.paragraph);
            }
            hunk.at = Some(At {
                paragraph: hunk.paragraph,
                range: TextRange::new(at[hunk.runs.0], at[hunk.runs.1 + 1]),
            });
        }
        let (laid, starts) = parted.layout(&pending);
        for hunk in &mut found {
            hunk.at = starts[hunk.paragraph]
                .zip(hunk.at)
                .map(|((paragraph, base), at)| At {
                    paragraph,
                    range: TextRange::new(base + at.range.start, base + at.range.end),
                });
        }

        let mut anchors: Vec<Option<At>> = vec![None; document.comments.len()];
        let mut bounded = vec![false; anchors.len()];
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
                            bounded[comment] = true;
                        }
                    }
                    Some(place) if !start && open.remove(&comment) => {
                        bounded[comment] &= place.paragraph == number
                            && matches!(anchor, Anchor::CommentEnd(_))
                            && at >= place.range.start;
                        let end = match place.paragraph == number {
                            true => at,
                            false => utf16_len(&laid[place.paragraph].text),
                        };
                        place.range = TextRange::new(place.range.start, end.max(place.range.start));
                    }
                    Some(_) => bounded[comment] = false,
                }
            }
        }

        for comment in open {
            bounded[comment] = false;
        }

        let mut pending_revisions: Vec<usize> = found
            .iter()
            .filter(|hunk| hunk.unresolved)
            .flat_map(|hunk| hunk.revisions.iter().copied())
            .collect();
        pending_revisions.sort_unstable();
        pending_revisions.dedup();
        Self {
            document,
            ledger,
            signers,
            laid,
            hunks: found,
            anchors,
            bounded,
            pending_revisions,
            source: if confirmed.is_empty() {
                BodySource::Fresh
            } else {
                BodySource::External
            },
        }
    }

    /// 返稿中需要确认归属的修订下标。非空时正文只供预览。
    pub fn pending_revisions(&self) -> &[usize] {
        &self.pending_revisions
    }

    /// 新稿次的各段，和导入时一样的排法。
    pub fn laid(&self) -> &[Laid] {
        &self.laid
    }

    pub fn texts(&self) -> Vec<&str> {
        self.laid.iter().map(|one| one.text.as_str()).collect()
    }
}
