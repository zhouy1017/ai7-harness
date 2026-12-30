//! 确认时排出要存的段落。带修订和批注的稿子，编辑选“并入正文”或者“转为修改建议和批注”。
//!
//! 转为建议时，底稿是一处也不采纳的样子，作者改的字一处一条建议；建议表达不了的
//! （合并段落、删整段、移动）写成批注。整段新插入的先占一个空段，接受建议才有字。

use std::collections::{BTreeMap, HashMap};

use ai7_protocol::ops::import::RevisionChoice;
use ai7_text::{clusters, utf16_len};

use super::{
    own::{Own, without_code},
    split::{slice, split},
};
use crate::model::{
    Anchor, Document, HiddenWhy, Inline, Laid, Paragraph, Part, RevisionKind, Run, View,
};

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
    /// 原件里没有圈着字的，起、止停在第几段的哪里；`start..end` 是扩成的旁边一个字。
    pub stands: Option<[(usize, u32); 2]>,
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
    /// 而且查得到是编辑这边写的：话和修订的说明一字不差也不是说明。
    pub typed: bool,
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

/// 按作者的修订写的说明，一共这几种说法。
const NUMBER_GONE: &str = "作者删掉了这个只有编号的标题。";
const NUMBER_NEW: &str = "作者新加了这个只有编号的标题。";
const GONE: &str = "作者删掉了这一段。";
const JOINED: &str = "作者把这一段和下一段合并了。";
const PARTED: &str = "作者从这里另起了一段。";
const AWAY: &str = "作者把这几个字移到了别处。";
const MOVED: (&str, &str) = ("作者把这几个字移到了“", "”那一段。");

impl Annotation {
    /// 早先导入时按作者的修订写的说明，导出时写成了批注，末尾带着短号：给出去掉短号的话。只看话像不像，
    /// 作者、编辑自己也写得出来：是不是本机导出去的、是不是编辑写的，要看 [`own`](Self::own) 和
    /// [`typed`](Self::typed)。
    pub fn told(&self) -> Option<&str> {
        let said = without_code(&self.body).filter(|_| self.comment.is_some())?;
        let known = [NUMBER_GONE, NUMBER_NEW, GONE, JOINED, PARTED, AWAY].contains(&said);
        let moved = said.starts_with(MOVED.0) && said.ends_with(MOVED.1);
        (known || moved).then_some(said)
    }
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

/// 这个段落标记是新敲的回车。原样挪来的不算；按“删一处、插一处”算的移动，挪到的地方算。
fn new_break(document: &Document, at: usize, moved_out: &[bool]) -> bool {
    let mark = document.paragraphs[at].mark;
    mark.deleted.is_none()
        && mark.inserted.is_some_and(|one| {
            document.revisions[one].kind != RevisionKind::Move || !moved_out[one]
        })
}

fn runs(paragraph: &Paragraph) -> impl Iterator<Item = &Run> {
    paragraph.content.iter().filter_map(|one| match one {
        Inline::Text(run) => Some(run),
        Inline::Anchor(_) => None,
    })
}

/// 哪几处移动在移走的地方留着原来的字，稿件里就照原处放、挂一条说明。
///
/// 移走的字里有后来插入的，原处的底稿没有它们，这样的移动按删一处、插一处算。
pub(crate) fn moved_out(document: &Document) -> Vec<bool> {
    let mut original = vec![false; document.revisions.len()];
    let mut added = original.clone();
    for paragraph in &document.paragraphs {
        for run in runs(paragraph) {
            if let Some(deleted) = run.revised.deleted {
                match run.revised.inserted {
                    None => original[deleted] = true,
                    Some(_) => added[deleted] = true,
                }
            }
        }
    }
    let both = original.into_iter().zip(added);
    both.map(|(original, added)| original && !added).collect()
}

/// 转为建议用的底稿要动两处：
///
/// - 新敲的回车，只有两边都有原来的字时才不照做（照做就是把没接受的拆段用上了）；
///   一边全是新字的，让新字另占一段。
/// - 一个原来的字也没有、只有插入的字的段，放一个占位记号，排版时才不会连段带字一起没了。
fn draft(document: &Document) -> Document {
    let mut base = document.clone();
    let paragraphs = &document.paragraphs;
    let original: Vec<bool> = paragraphs
        .iter()
        .map(|one| runs(one).any(|run| run.revised.inserted.is_none()))
        .collect();
    let moved = moved_out(document);
    let joined = |at: usize| {
        let (one, two) = (&paragraphs[at], &paragraphs[at + 1]);
        new_break(document, at, &moved)
            && (one.part, &one.note, one.cell) == (two.part, &two.note, two.cell)
    };
    let mut start = 0;
    while start < paragraphs.len() {
        let mut end = start;
        while end + 1 < paragraphs.len() && joined(end) {
            end += 1;
        }
        let first = (start..=end).find(|&at| original[at]);
        let last = (start..=end).rev().find(|&at| original[at]);
        for (at, paragraph) in base.paragraphs.iter_mut().enumerate().take(end).skip(start) {
            let split =
                first.is_some_and(|first| first <= at) && last.is_some_and(|last| last > at);
            if !split {
                paragraph.mark = Default::default();
            }
        }
        start = end + 1;
    }
    for (at, paragraph) in base.paragraphs.iter_mut().enumerate() {
        let added = runs(paragraph).any(|run| {
            run.revised.deleted.is_none()
                && run.revised.inserted.is_some_and(|one| {
                    document.revisions[one].kind != RevisionKind::Move || !moved[one]
                })
        });
        if added && !original[at] {
            paragraph.content.push(Inline::Anchor(Anchor::Other {
                source: HOLD.into(),
            }));
        }
    }
    base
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

/// 一段原有的字的开头几个。要写进说明里给人看的，藏着的字不算。
fn excerpt(document: &Document, at: usize) -> String {
    runs(&document.paragraphs[at])
        .filter(|run| run.revised.inserted.is_none())
        .filter(|run| run.hidden.is_none_or(|why| why == HiddenWhy::ZeroWidth))
        .flat_map(|run| run.text.chars())
        .take(12)
        .collect()
}

/// 每处移动到了哪一段附近：移来的字所在段里原来就有的字，没有就看前面一段。
fn destinations(document: &Document) -> HashMap<usize, String> {
    let mut found = HashMap::new();
    let mut near = String::new();
    for (at, paragraph) in document.paragraphs.iter().enumerate() {
        let here = excerpt(document, at);
        if !here.is_empty() {
            near = here;
        }
        for revision in runs(paragraph).filter_map(|run| run.revised.inserted) {
            if !near.is_empty() {
                found.entry(revision).or_insert_with(|| near.clone());
            }
        }
    }
    found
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
    let moved_out = moved_out(document);
    let destinations = destinations(document);
    for (nth, one) in laid.iter().enumerate() {
        let mut at = 0;
        let mut changes: BTreeMap<(usize, bool), Change> = BTreeMap::new();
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
                        let change = changes.entry((deleted, false)).or_insert(Change {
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
                        // 移动插进来的另记一条：两头可以在同一段里，合着记会盖住中间的字。
                        let change =
                            changes
                                .entry((inserted, is_move(inserted)))
                                .or_insert(Change {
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
            marks.push((from, document.paragraphs[from].mark, at));
        }
        let length = utf16_len(&one.text);
        // 同一个位置连着敲了几个回车，说一次。
        let mut split_at = None;
        for (from, mark, here) in marks {
            if let Some(deleted) = mark.deleted
                && !is_move(deleted)
            {
                // 这一段的字是不是同一处删掉的。
                // 只有编号、没打字的标题，删掉时没有字可以做成建议。
                let number_only = document.paragraphs[from].numbering.is_some()
                    && runs(&document.paragraphs[from]).next().is_none();
                let whole = document.paragraphs[from]
                    .content
                    .iter()
                    .all(|inline| match inline {
                        Inline::Text(run) => run.revised.deleted == Some(deleted),
                        Inline::Anchor(_) => true,
                    })
                    && changes.contains_key(&(deleted, false));
                let (start, end, body) = match whole {
                    _ if number_only => (here, here, NUMBER_GONE),
                    true => {
                        let change = changes.remove(&(deleted, false)).unwrap_or_default();
                        (change.start, change.end, GONE)
                    }
                    false => (length, length, JOINED),
                };
                notes.push(revision_note(
                    document,
                    deleted,
                    (nth, start, end),
                    body.into(),
                ));
            }
            // 只有编号的标题是新加的：没有字可以做成建议，说一声。
            if let Some(inserted) = document.paragraphs[from].mark.inserted
                && new_break(document, from, &moved_out)
                && document.paragraphs[from].numbering.is_some()
                && runs(&document.paragraphs[from]).next().is_none()
            {
                let body = NUMBER_NEW.into();
                notes.push(revision_note(document, inserted, (nth, here, here), body));
            }
            // 底稿里照做了的回车不用说；没照做的，在原来该分开的地方说。
            if let Some(inserted) = mark.inserted
                && new_break(base, from, &moved_out)
                && one.from.last() != Some(&from)
                && split_at != Some(here)
            {
                split_at = Some(here);
                let body = PARTED.into();
                notes.push(revision_note(document, inserted, (nth, here, here), body));
            }
        }
        for ((revision, _), change) in changes {
            if is_move(revision) && moved_out[revision] && !change.removed.is_empty() {
                let body = match destinations.get(&revision) {
                    Some(place) => format!("{}{place}{}", MOVED.0, MOVED.1),
                    None => AWAY.to_string(),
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
                // 只有引用点、在文本框里，或者范围缺了一头。哪里都没提到的挂在开头，不丢。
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

/// 每条批注归到最上面那一条。绕成圈的停在圈里。走过的记下来，长长的回复链只走一遍。
pub(super) fn tops(document: &Document) -> Vec<usize> {
    let count = document.comments.len();
    let mut tops: Vec<Option<usize>> = vec![None; count];
    let mut walking = vec![false; count];
    for start in 0..count {
        let mut path = Vec::new();
        let mut at = start;
        let top = loop {
            if let Some(known) = tops[at] {
                break known;
            }
            let parent = document.comments[at].parent;
            let Some(parent) = parent.filter(|_| !walking[at]) else {
                break at;
            };
            walking[at] = true;
            path.push(at);
            at = parent;
        };
        tops[at] = Some(top);
        for one in path {
            tops[one] = Some(top);
        }
    }
    let known = tops.into_iter().enumerate();
    known.map(|(at, top)| top.unwrap_or(at)).collect()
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
    own: &[Own],
    choice: RevisionChoice,
    chapters: Vec<Chapter>,
    levels: &HashMap<(usize, u32), u32>,
) -> Manuscript {
    let marked = choice == RevisionChoice::AsMarks;
    let base = if marked {
        draft(document)
    } else {
        document.clone()
    };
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
        let from = changes.partition_point(|change| change.0.0 < nth);
        let keep: Vec<_> = changes[from..]
            .iter()
            .take_while(|change| change.0.0 == nth)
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
        // 一个位置落在哪一截：从它以前开始的最后一截。切掉的软回车那一位归前一截的末尾。
        let place = |at: u32| {
            let after = paragraphs[all.clone()].partition_point(|one| one.place.starts_at <= at);
            let nth = all.start + after.saturating_sub(1);
            let one = &paragraphs[nth];
            let within = (at - one.place.starts_at).min(utf16_len(&one.text));
            (nth, within, within)
        };
        if start == end {
            return vec![place(start)];
        }
        let mut covered: Vec<Span> = all
            .clone()
            .filter_map(|at| {
                let from = paragraphs[at].place.starts_at;
                let to = from + utf16_len(&paragraphs[at].text);
                let here = start < to && end > from;
                here.then(|| (at, start.max(from) - from, end.min(to) - from))
            })
            .collect();
        // 只盖着切掉的那个回车的，挂在切口上。
        if covered.is_empty() {
            covered.push(place(start));
        }
        covered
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
    for (at, above) in tops(document).into_iter().enumerate() {
        if above != at {
            answers.entry(above).or_default().push(at);
        }
    }
    let mut annotations = Vec::new();
    for note in notes {
        let mut spans: Vec<Span> = note.spans.iter().copied().flat_map(within).collect();
        let ends = spans.first().zip(spans.last());
        let ends = ends.map(|(one, two)| [(one.0, one.1), (two.0, two.2)]);
        // 跨段的批注，一个字也没盖到的那一段不挂。
        if spans.iter().any(|span| span.1 < span.2) {
            spans.retain(|span| span.1 < span.2);
        } else {
            spans.truncate(1);
        }
        let total = spans.len() as u32;
        for (nth, (paragraph, start, end)) in spans.into_iter().enumerate() {
            let text = &paragraphs[paragraph].text;
            let stands = ends.filter(|_| start == end);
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
                            own: own[at].ours,
                        }
                    })
                    .collect(),
                _ => Vec::new(),
            };
            annotations.push(Annotation {
                paragraph,
                start,
                end,
                stands,
                quote: slice(text, start, end).to_string(),
                body: note.body.clone(),
                author: note.author.clone().unwrap_or_default(),
                at: note.at.clone(),
                resolved: note.resolved,
                comment: note.comment,
                part_of: (total > 1).then_some((nth as u32 + 1, total)),
                replies,
                own: note.comment.is_some_and(|at| own[at].ours),
                typed: note.comment.is_some_and(|at| own[at].typed),
            });
        }
    }

    // 章和段都按原件的先后，一路往后找。
    let mut cursor = 0;
    let mut openings: Vec<Opening> = chapters
        .into_iter()
        .filter_map(|chapter| {
            let rest = &paragraphs[cursor..];
            cursor += rest.iter().position(|one| {
                one.part == Part::Body
                    && (one.from.contains(&chapter.from) && one.place.piece >= chapter.piece
                        || one.from.first().is_some_and(|&from| from > chapter.from))
            })?;
            let title = (paragraphs[cursor].text.trim() != chapter.title).then_some(chapter.title);
            Some(Opening {
                paragraph: cursor,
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
