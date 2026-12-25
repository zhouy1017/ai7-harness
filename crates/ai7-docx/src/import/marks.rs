//! 确认时排出要存的段落。带修订和批注的稿子，编辑选“并入正文”或者“转为修改建议和批注”。
//!
//! 转为建议时，底稿是一处也不采纳的样子，作者改的字一处一条建议；建议表达不了的
//! （合并段落、删整段、移动）写成批注。整段新插入的先占一个空段，接受建议才有字。

use std::collections::{BTreeMap, HashMap};

use ai7_protocol::ops::import::RevisionChoice;
use ai7_text::{clusters, utf16_len};

use super::split::{slice, split};
use crate::model::{Anchor, Document, HiddenWhy, Inline, Laid, Part, RevisionKind, View};

/// 要写进稿件的。段落的“第几个”都是 `paragraphs` 里的。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Manuscript {
    /// 先正文，再脚注，再尾注。
    pub paragraphs: Vec<Laid>,
    pub chapters: Vec<Opening>,
    pub suggestions: Vec<Suggestion>,
    pub comments: Vec<Annotation>,
    /// 稿件文字里编辑在 Word 里看不见的几处，按先后。字照样在稿件里。
    pub hidden: Vec<Concealed>,
}

/// 一段里看不见的一处。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Concealed {
    /// `paragraphs` 里的第几个。
    pub paragraph: usize,
    /// UTF-16 码元。
    pub start: u32,
    pub end: u32,
    pub why: HiddenWhy,
}

/// 一章从哪一段开始。`title` 空的就用那一段的文字。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Opening {
    pub paragraph: usize,
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Suggestion {
    pub paragraph: usize,
    /// UTF-16 码元。起止相同的是在这里插入。
    pub start: u32,
    pub end: u32,
    pub quote: String,
    pub replacement: String,
    /// `replacement` 里看不见的几处：起、止（UTF-16 码元）和怎么藏的。接受建议时它们就进了稿件。
    pub hidden: Vec<(u32, u32, HiddenWhy)>,
    pub author: String,
    /// 原件里写的时间，照抄。
    pub at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Annotation {
    pub paragraph: usize,
    pub start: u32,
    pub end: u32,
    pub quote: String,
    pub body: String,
    pub author: String,
    pub at: Option<String>,
    pub resolved: bool,
    /// 原件里的第几条批注。空的是按修订写的说明。
    pub comment: Option<usize>,
    /// 跨了几段的一条批注：这是第几部分、一共几部分。
    pub part_of: Option<(u32, u32)>,
    /// 回复只挂在第一部分上。
    pub replies: Vec<Reply>,
    /// 是本机导出去的，不当成作者的新批注。
    pub own: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub comment: usize,
    pub body: String,
    pub author: String,
    pub at: Option<String>,
    pub own: bool,
}

/// 预览里的一章：从原件第几段的第几截开始，叫什么。
pub(super) struct Chapter {
    pub from: usize,
    pub piece: u32,
    pub title: String,
}

/// 给整段插入的段落占位，免得排版时因为没有字被去掉。
const HOLD: &str = "ai7:inserted-paragraph";

/// 一段里的一截位置，排版以后、切长段以前。
type Span = (usize, u32, u32);

struct Note {
    spans: Vec<Span>,
    body: String,
    author: Option<String>,
    at: Option<String>,
    resolved: bool,
    comment: Option<usize>,
}

fn whole_insert(document: &Document, at: usize) -> Option<usize> {
    let paragraph = &document.paragraphs[at];
    let mark = paragraph.mark.inserted?;
    if paragraph.mark.deleted.is_some() || document.revisions[mark].kind == RevisionKind::Move {
        return None;
    }
    let mut texts = paragraph.content.iter().filter_map(|one| match one {
        Inline::Text(run) => Some(run),
        Inline::Anchor(_) => None,
    });
    let all = texts.clone().all(|run| run.revised.inserted.is_some());
    (all && texts.next().is_some()).then_some(mark)
}

/// 一处修订在一段里动的字。
#[derive(Default)]
struct Change {
    start: u32,
    end: u32,
    removed: String,
    added: String,
    hidden: Vec<(u32, u32, HiddenWhy)>,
}

fn excerpt(document: &Document, at: usize) -> String {
    let text: String = document.paragraphs[at]
        .content
        .iter()
        .filter_map(|one| match one {
            Inline::Text(run) if run.revised.inserted.is_none() => Some(&*run.text),
            _ => None,
        })
        .collect();
    text.chars().take(12).collect()
}

/// 移动到了哪一段附近：移来的字所在段里原来就有的字，没有就看前面一段。
fn destination(document: &Document, revision: usize) -> Option<String> {
    let at = document.paragraphs.iter().position(|paragraph| {
        paragraph
            .content
            .iter()
            .any(|one| matches!(one, Inline::Text(run) if run.revised.inserted == Some(revision)))
    })?;
    (0..=at)
        .rev()
        .map(|near| excerpt(document, near))
        .find(|text| !text.is_empty())
}

/// 按底稿数出每处修订改了什么。返回建议（整段插入的也在内）和按修订写的说明。
fn revisions(
    document: &Document,
    base: &Document,
    laid: &[Laid],
) -> (Vec<(Span, Change, usize)>, Vec<Note>) {
    let mut suggestions = Vec::new();
    let mut notes = Vec::new();
    let is_move = |at: usize| document.revisions[at].kind == RevisionKind::Move;
    let moved_out: Vec<bool> = {
        let mut out = vec![false; document.revisions.len()];
        for paragraph in &document.paragraphs {
            for one in &paragraph.content {
                if let Inline::Text(run) = one
                    && let Some(deleted) = run.revised.deleted
                {
                    out[deleted] = true;
                }
            }
        }
        out
    };
    for (nth, one) in laid.iter().enumerate() {
        let mut at = 0;
        let mut changes: BTreeMap<usize, Change> = BTreeMap::new();
        let mut marks = Vec::new();
        for &from in &one.from {
            let paragraph = &base.paragraphs[from];
            for inline in &paragraph.content {
                let Inline::Text(run) = inline else { continue };
                let revised = run.revised;
                let length = utf16_len(&run.text);
                match (revised.inserted, revised.deleted) {
                    (None, None) => at += length,
                    (None, Some(deleted)) => {
                        let change = changes.entry(deleted).or_insert(Change {
                            start: at,
                            end: at,
                            ..Default::default()
                        });
                        change.removed.push_str(&run.text);
                        at += length;
                        change.end = at;
                    }
                    (Some(inserted), None) => {
                        // 移过来的不另写建议，说明挂在移走的地方。
                        if is_move(inserted) && moved_out[inserted] {
                            continue;
                        }
                        let change = changes.entry(inserted).or_insert(Change {
                            start: at,
                            end: at,
                            ..Default::default()
                        });
                        if let Some(why) = run.hidden {
                            let from = utf16_len(&change.added);
                            change.hidden.push((from, from + length, why));
                        }
                        change.added.push_str(&run.text);
                    }
                    (Some(_), Some(_)) => {}
                }
            }
            let original = &document.paragraphs[from];
            marks.push((from, original.mark));
        }
        let length = utf16_len(&one.text);
        for (from, mark) in marks {
            if let Some(deleted) = mark.deleted
                && !is_move(deleted)
            {
                // 这一段的字是不是同一处删掉的。
                let whole = document.paragraphs[from]
                    .content
                    .iter()
                    .all(|inline| match inline {
                        Inline::Text(run) => run.revised.deleted == Some(deleted),
                        Inline::Anchor(_) => true,
                    })
                    && changes.contains_key(&deleted);
                let (start, end, body) = match whole {
                    true => {
                        let change = changes.remove(&deleted).unwrap_or_default();
                        (change.start, change.end, "作者删掉了这一段。")
                    }
                    false => (length, length, "作者把这一段和下一段合并了。"),
                };
                notes.push(revision_note(
                    document,
                    deleted,
                    (nth, start, end),
                    body.into(),
                ));
            }
            if let Some(inserted) = mark.inserted
                && !is_move(inserted)
                && whole_insert(document, from).is_none()
            {
                let body = "作者从这里另起了一段。".into();
                notes.push(revision_note(
                    document,
                    inserted,
                    (nth, length, length),
                    body,
                ));
            }
        }
        for (revision, change) in changes {
            if is_move(revision) && !change.removed.is_empty() {
                let body = match destination(document, revision) {
                    Some(place) => format!("作者把这几个字移到了“{place}”那一段。"),
                    None => "作者把这几个字移到了别处。".to_string(),
                };
                let span = (nth, change.start, change.end);
                notes.push(revision_note(document, revision, span, body));
                continue;
            }
            suggestions.push(((nth, change.start, change.end), change, revision));
        }
    }
    (suggestions, notes)
}

fn revision_note(document: &Document, revision: usize, span: Span, body: String) -> Note {
    let revision = &document.revisions[revision];
    Note {
        spans: vec![span],
        body,
        author: revision.author.clone(),
        at: revision.at.clone(),
        resolved: false,
        comment: None,
    }
}

/// 原件自带的批注各盖住哪里。回复没有自己的一条。
fn comments(document: &Document, laid: &[Laid]) -> Vec<Note> {
    let count = document.comments.len();
    let (mut starts, mut ends) = (vec![None; count], vec![None; count]);
    let mut points = vec![None; count];
    for (nth, one) in laid.iter().enumerate() {
        for (at, anchor) in &one.anchors {
            match anchor {
                Anchor::CommentStart(comment) => starts[*comment] = Some((nth, *at)),
                Anchor::CommentEnd(comment) => ends[*comment] = Some((nth, *at)),
                Anchor::CommentPoint(comment) => points[*comment] = Some((nth, *at)),
                _ => {}
            }
        }
    }
    let mut notes = Vec::new();
    for (at, comment) in document.comments.iter().enumerate() {
        if comment.parent.is_some() {
            continue;
        }
        let spans = match (starts[at], ends[at]) {
            (Some((first, from)), Some((last, to))) if (first, from) <= (last, to) => (first
                ..=last)
                .map(|nth| {
                    let start = if nth == first { from } else { 0 };
                    let end = match nth == last {
                        true => to,
                        false => utf16_len(&laid[nth].text),
                    };
                    (nth, start, end)
                })
                .collect(),
            (start, end) => {
                // 只有引用点，或者范围缺了一头。哪里都没提到的挂在开头，不丢。
                let (nth, at) = points[at].or(start).or(end).unwrap_or((0, 0));
                vec![(nth, at, at)]
            }
        };
        notes.push(Note {
            spans,
            body: comment.text.clone(),
            author: comment.author.clone(),
            at: comment.at.clone(),
            resolved: comment.resolved,
            comment: Some(at),
        });
    }
    notes
}

/// 回复归到最上面那一条。绕成圈的不认。
fn top(document: &Document, mut at: usize) -> usize {
    for _ in 0..document.comments.len() {
        match document.comments[at].parent {
            Some(parent) => at = parent,
            None => break,
        }
    }
    at
}

/// 没有宽度的位置扩成后面那个字；在段末的取前面那个。
fn widen(text: &str, start: u32, end: u32) -> (u32, u32) {
    if start < end {
        return (start, end);
    }
    let mut before = (0, 0);
    for one in clusters(text) {
        if one.end > start {
            return (one.start, one.end);
        }
        before = (one.start, one.end);
    }
    before
}

/// 排好、切好的各段里，哪几个字是看不见的。和排版时一样数位置。
fn concealed(base: &Document, paragraphs: &[Laid], view: View) -> Vec<Concealed> {
    let mut found: Vec<Concealed> = Vec::new();
    for (nth, laid) in paragraphs.iter().enumerate() {
        let first = laid.place.starts_at;
        let last = first + utf16_len(&laid.text);
        let mut at = 0;
        let inlines = laid
            .from
            .iter()
            .flat_map(|&from| &base.paragraphs[from].content);
        for inline in inlines {
            let Inline::Text(run) = inline else { continue };
            let kept = match view {
                View::Clean => run.revised.deleted.is_none(),
                View::Original => run.revised.inserted.is_none(),
            };
            if !kept {
                continue;
            }
            let (from, to) = (at, at + utf16_len(&run.text));
            at = to;
            let Some(why) = run.hidden else { continue };
            let (start, end) = (from.max(first), to.min(last));
            if start >= end {
                continue;
            }
            let (start, end) = (start - first, end - first);
            match found.last_mut() {
                Some(one) if (one.paragraph, one.end, one.why) == (nth, start, why) => {
                    one.end = end
                }
                _ => found.push(Concealed {
                    paragraph: nth,
                    start,
                    end,
                    why,
                }),
            }
        }
    }
    found
}

pub(super) fn manuscript(
    document: &Document,
    own: &[bool],
    choice: RevisionChoice,
    chapters: Vec<Chapter>,
    levels: &HashMap<(usize, u32), u32>,
) -> Manuscript {
    let marked = choice == RevisionChoice::AsMarks;
    let mut base = document.clone();
    if marked {
        for (at, paragraph) in base.paragraphs.iter_mut().enumerate() {
            if whole_insert(document, at).is_some() {
                paragraph.mark = Default::default();
                paragraph.content.push(Inline::Anchor(Anchor::Other {
                    source: HOLD.into(),
                }));
            }
        }
    }
    let view = if marked { View::Original } else { View::Clean };
    let mut laid = base.lay_out(view);

    let (mut changes, mut notes) = (Vec::new(), Vec::new());
    if marked {
        let found = revisions(document, &base, &laid);
        changes = found.0;
        notes = comments(document, &laid);
        notes.extend(found.1);
        changes.sort_by_key(|one| one.0);
        for one in &mut laid {
            one.anchors.retain(
                |(_, anchor)| !matches!(anchor, Anchor::Other { source } if source == HOLD),
            );
        }
    }

    // 切长段。记着排好的每一段变成了第几到第几段。
    let mut paragraphs: Vec<Laid> = Vec::new();
    let mut pieces = Vec::new();
    for (nth, one) in laid.into_iter().enumerate() {
        let keep: Vec<_> = changes
            .iter()
            .filter(|change| change.0.0 == nth)
            .map(|change| (change.0.1, change.0.2))
            .collect();
        let first = paragraphs.len();
        paragraphs.extend(split(one, &keep));
        pieces.push(first..paragraphs.len());
    }
    // 位置换到切开以后的段上。
    let within = |(nth, start, end): Span| -> Vec<Span> {
        // 一段字也没有的稿件，批注没有地方挂。
        let Some(all) = pieces.get(nth).cloned() else {
            return Vec::new();
        };
        let last = all.end - 1;
        all.filter_map(|at| {
            let from = paragraphs[at].place.starts_at;
            let to = from + utf16_len(&paragraphs[at].text);
            let here = match start == end {
                true => start >= from && (start < to || at == last),
                false => start < to && end > from,
            };
            here.then(|| (at, start.max(from) - from, end.min(to).max(from) - from))
        })
        .collect()
    };

    let suggestions = changes
        .into_iter()
        .filter_map(|(span, change, revision)| {
            let &(paragraph, start, end) = within(span).first()?;
            let revision = &document.revisions[revision];
            Some(Suggestion {
                paragraph,
                start,
                end,
                quote: change.removed,
                replacement: change.added,
                hidden: change.hidden,
                author: revision.author.clone().unwrap_or_default(),
                at: revision.at.clone(),
            })
        })
        .collect();

    let mut answers: HashMap<usize, Vec<usize>> = HashMap::new();
    for at in 0..document.comments.len() {
        let above = top(document, at);
        if above != at {
            answers.entry(above).or_default().push(at);
        }
    }
    let mut annotations = Vec::new();
    for note in notes {
        let mut spans: Vec<Span> = note.spans.iter().copied().flat_map(within).collect();
        // 跨段的批注，一个字也没盖到的那一段不挂。
        if spans.iter().any(|span| span.1 < span.2) {
            spans.retain(|span| span.1 < span.2);
        } else {
            spans.truncate(1);
        }
        let total = spans.len() as u32;
        for (nth, (paragraph, start, end)) in spans.into_iter().enumerate() {
            let text = &paragraphs[paragraph].text;
            let (start, end) = widen(text, start, end);
            let replies = match note.comment {
                Some(of) if nth == 0 => answers
                    .get(&of)
                    .into_iter()
                    .flatten()
                    .map(|&at| {
                        let reply = &document.comments[at];
                        Reply {
                            comment: at,
                            body: reply.text.clone(),
                            author: reply.author.clone().unwrap_or_default(),
                            at: reply.at.clone(),
                            own: own[at],
                        }
                    })
                    .collect(),
                _ => Vec::new(),
            };
            annotations.push(Annotation {
                paragraph,
                start,
                end,
                quote: slice(text, start, end).to_string(),
                body: note.body.clone(),
                author: note.author.clone().unwrap_or_default(),
                at: note.at.clone(),
                resolved: note.resolved,
                comment: note.comment,
                part_of: (total > 1).then_some((nth as u32 + 1, total)),
                replies,
                own: note.comment.is_some_and(|at| own[at]),
            });
        }
    }

    let mut openings: Vec<Opening> = chapters
        .into_iter()
        .filter_map(|chapter| {
            let at = paragraphs.iter().position(|one| {
                one.part == Part::Body
                    && (one.from.contains(&chapter.from) && one.place.piece >= chapter.piece
                        || one.from.first().is_some_and(|&from| from > chapter.from))
            })?;
            let title = (paragraphs[at].text.trim() != chapter.title).then_some(chapter.title);
            Some(Opening {
                paragraph: at,
                title,
            })
        })
        .collect();
    // 一段只能开一章。
    openings.dedup_by_key(|one| one.paragraph);

    for one in &mut paragraphs {
        if let Some(&level) = one
            .from
            .first()
            .and_then(|&from| levels.get(&(from, one.place.piece)))
        {
            one.level = level;
        }
    }
    let hidden = concealed(&base, &paragraphs, view);
    Manuscript {
        hidden,
        paragraphs,
        chapters: openings,
        suggestions,
        comments: annotations,
    }
}
