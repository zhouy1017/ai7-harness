//! 编辑里依次做的一件一件事。每件都写明前后两边，能照做，也能反着做。
//!
//! 照做和反着做是同一个 [`Step::apply`]：先核对稿件正是这件事动手以前的样子，对不上就一个字也不动。

use ai7_protocol::{
    error::ServiceError,
    ids::{EditId, ManuscriptId, ParagraphId},
    ops::manuscript::{Anchor, Anchored, Chapter, Half, Part},
    position::Position,
};
use ai7_store::{not_written, parse, queue::Write, unreadable};
use ai7_text::{Edit, Seam, TextRange, carry, utf16_len};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::{
    paragraphs::{self, Paragraph},
    record::{corrupt, json},
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Step {
    /// 把 `start` 起的 `removed` 换成 `inserted`。段内锚点跟着字走。
    Text {
        paragraph: ParagraphId,
        start: u32,
        removed: String,
        inserted: String,
    },
    /// 一段拆成两段。两半的层级和样式都和原来的一样。
    Split(Joint),
    /// 紧挨着的两段并成一段，层级和样式照 `joint.kept` 那一段的。
    Merge(Joint),
    Add {
        what: Content,
        /// 头一次加时，加在谁后面。加回停用过的段不看它，回原来的地方。
        after: Option<ParagraphId>,
    },
    Remove {
        what: Content,
    },
    /// 前后各挨在谁后面，停用的段也算。
    Move {
        paragraph: ParagraphId,
        before: Option<ParagraphId>,
        after: Option<ParagraphId>,
    },
    /// 层级、样式，或者段内锚点。
    Attrs {
        paragraph: ParagraphId,
        before: Look,
        after: Look,
    },
    Chapter {
        paragraph: ParagraphId,
        before: Option<Chapter>,
        after: Option<Chapter>,
    },
}

/// 一道接缝，和 [`Seam`] 是一回事，另写明两边的段号。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Joint {
    /// 前半有多长。
    pub at: u32,
    /// 哪一半用 `whole` 这个号。
    pub kept: Half,
    /// 整段的号。
    pub whole: ParagraphId,
    /// 拆时新发、并时停用的号。
    pub other: ParagraphId,
    /// 头一次拆时，停在接缝上的注号和图片归后一半。并段不看它。
    #[serde(default)]
    pub before_anchors: bool,
}

/// 一段的全部内容，不含分章。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Content {
    pub id: ParagraphId,
    pub part: Part,
    pub level: u32,
    pub text: String,
    pub attrs: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Look {
    pub level: u32,
    pub attrs: String,
}

impl Content {
    pub fn of(paragraph: &Paragraph) -> Self {
        Self {
            id: paragraph.id,
            part: paragraph.part,
            level: paragraph.level,
            text: paragraph.text.clone(),
            attrs: paragraph.attrs.clone(),
        }
    }

    fn paragraph(&self) -> Paragraph {
        Paragraph {
            id: self.id,
            part: self.part,
            level: self.level,
            text: self.text.clone(),
            attrs: self.attrs.clone(),
            chapter: None,
        }
    }
}

impl Look {
    pub fn of(paragraph: &Paragraph) -> Self {
        Self {
            level: paragraph.level,
            attrs: paragraph.attrs.clone(),
        }
    }
}

impl Joint {
    fn seam(self) -> Seam {
        let kept = match self.kept {
            Half::Front => ai7_text::Half::Front,
            Half::Rear => ai7_text::Half::Rear,
        };
        Seam { at: self.at, kept }
    }

    fn half_of(self, paragraph: ParagraphId) -> ai7_text::Half {
        match (paragraph == self.whole, self.kept) {
            (true, Half::Front) | (false, Half::Rear) => ai7_text::Half::Front,
            _ => ai7_text::Half::Rear,
        }
    }

    fn paragraph_of(self, half: ai7_text::Half) -> ParagraphId {
        if half == self.half_of(self.whole) {
            self.whole
        } else {
            self.other
        }
    }

    /// 拆开以后，这个锚点归不归前一半。
    pub fn in_front(self, anchor: &Anchor) -> bool {
        if anchor.at != self.at {
            return anchor.at < self.at;
        }
        match anchor.what {
            Anchored::Note { .. } | Anchored::Image { .. } => !self.before_anchors,
            // 从接缝开始的域没有跨过接缝，整个在后一半。看不见的字也一样。
            Anchored::Field { end } | Anchored::Hidden { end, .. } if end > self.at => false,
            _ => self.kept == Half::Front,
        }
    }

    /// 前后两半的号。
    pub fn halves(self) -> (ParagraphId, ParagraphId) {
        match self.kept {
            Half::Front => (self.whole, self.other),
            Half::Rear => (self.other, self.whole),
        }
    }
}

impl Step {
    /// 动到的段，包括停用的。
    pub fn paragraphs(&self) -> (ParagraphId, Option<ParagraphId>) {
        match self {
            Self::Text { paragraph, .. }
            | Self::Move { paragraph, .. }
            | Self::Attrs { paragraph, .. }
            | Self::Chapter { paragraph, .. } => (*paragraph, None),
            Self::Split(joint) | Self::Merge(joint) => (joint.whole, Some(joint.other)),
            Self::Add { what, .. } | Self::Remove { what } => (what.id, None),
        }
    }

    pub fn touches(&self, paragraph: ParagraphId) -> bool {
        let (one, other) = self.paragraphs();
        one == paragraph || other == Some(paragraph)
    }

    /// 反着做的那一件。
    pub fn inverse(&self) -> Self {
        match self.clone() {
            Self::Text {
                paragraph,
                start,
                removed,
                inserted,
            } => Self::Text {
                paragraph,
                start,
                removed: inserted,
                inserted: removed,
            },
            Self::Split(joint) => Self::Merge(joint),
            Self::Merge(joint) => Self::Split(joint),
            Self::Add { what, .. } => Self::Remove { what },
            Self::Remove { what } => Self::Add { what, after: None },
            Self::Move {
                paragraph,
                before,
                after,
            } => Self::Move {
                paragraph,
                before: after,
                after: before,
            },
            Self::Attrs {
                paragraph,
                before,
                after,
            } => Self::Attrs {
                paragraph,
                before: after,
                after: before,
            },
            Self::Chapter {
                paragraph,
                before,
                after,
            } => Self::Chapter {
                paragraph,
                before: after,
                after: before,
            },
        }
    }

    /// 做这件事以前的一处位置，做完以后在哪里。被碰到的说不清去了哪里，是空的，不猜。
    pub fn follow(&self, position: Position) -> Option<Position> {
        if !self.touches(position.paragraph) {
            return Some(position);
        }
        let range = TextRange::new(position.start, position.end);
        let (paragraph, range) = match self {
            Self::Text { paragraph, .. } => {
                (*paragraph, carry(&[self.edit().expect("是改字")], range)?)
            }
            Self::Split(joint) => {
                let (half, range) = joint.seam().to_half(range)?;
                (joint.paragraph_of(half), range)
            }
            Self::Merge(joint) => {
                let half = joint.half_of(position.paragraph);
                (joint.whole, joint.seam().to_whole(half, range))
            }
            Self::Remove { .. } => return None,
            Self::Add { .. } | Self::Move { .. } | Self::Attrs { .. } | Self::Chapter { .. } => {
                return Some(position);
            }
        };
        Some(Position {
            paragraph,
            start: range.start,
            end: range.end,
        })
    }

    /// 改字的，是哪一处换成多长。
    pub fn edit(&self) -> Option<Edit> {
        let Self::Text {
            start,
            removed,
            inserted,
            ..
        } = self
        else {
            return None;
        };
        let end = start + utf16_len(removed);
        Some(Edit::replace(TextRange::new(*start, end), inserted))
    }

    /// 照做。稿件不是动手以前该有的样子，就什么也不动，返回 `false`。
    pub fn apply(
        &self,
        write: &mut Write<'_>,
        manuscript: ManuscriptId,
    ) -> Result<bool, ServiceError> {
        let live = |write: &Write<'_>, id| live(write, manuscript, id);
        match self {
            Self::Text {
                paragraph,
                start,
                removed,
                inserted,
            } => {
                let Some(mut now) = live(write, *paragraph)? else {
                    return Ok(false);
                };
                if !retype(&mut now, *start, removed, inserted)? {
                    return Ok(false);
                }
                paragraphs::replace(write, manuscript, &now)?;
            }
            Self::Split(joint) => return split(write, manuscript, *joint),
            Self::Merge(joint) => return merge(write, manuscript, *joint),
            Self::Add { what, after } => match paragraphs::retired(write, manuscript, what.id)? {
                Some(before) if Content::of(&before) == *what => {
                    paragraphs::revive(write, what.id)?;
                }
                Some(_) => return Ok(false),
                None if live(write, what.id)?.is_some() => return Ok(false),
                None => paragraphs::insert(write, manuscript, *after, &[what.paragraph()])?,
            },
            Self::Remove { what } => match live(write, what.id)? {
                Some(now) if Content::of(&now) == *what && now.chapter.is_none() => {
                    paragraphs::retire(write, what.id)?;
                }
                _ => return Ok(false),
            },
            Self::Move {
                paragraph, after, ..
            } => {
                if live(write, *paragraph)?.is_none() {
                    return Ok(false);
                }
                paragraphs::move_after(write, manuscript, *paragraph, *after)?;
            }
            Self::Attrs {
                paragraph,
                before,
                after,
            } => match live(write, *paragraph)? {
                Some(mut now) if Look::of(&now) == *before => {
                    now.level = after.level;
                    now.attrs.clone_from(&after.attrs);
                    paragraphs::replace(write, manuscript, &now)?;
                }
                _ => return Ok(false),
            },
            Self::Chapter {
                paragraph,
                before,
                after,
            } => match live(write, *paragraph)? {
                Some(now) if now.chapter == *before => {
                    paragraphs::set_chapter(write, manuscript, *paragraph, after.as_ref())?;
                }
                _ => return Ok(false),
            },
        }
        Ok(true)
    }
}

/// 把 `start` 起的 `removed` 换成 `inserted`，不是这几个字就不动，返回 `false`。
/// 正好停在 `start` 的锚点留在原处，后面的跟着字走。
pub(super) fn retype(
    now: &mut Paragraph,
    start: u32,
    removed: &str,
    inserted: &str,
) -> Result<bool, ServiceError> {
    let end = start + utf16_len(removed);
    if TextRange::new(start, end).slice(&now.text) != Ok(removed) {
        return Ok(false);
    }
    let from = TextRange::new(0, start)
        .slice(&now.text)
        .expect("刚核对过")
        .len();
    now.text.replace_range(from..from + removed.len(), inserted);
    let new_end = start + utf16_len(inserted);
    let to = |at: u32| match at {
        at if at <= start => at,
        at => at.max(end) - end + new_end,
    };
    let anchors = shifted(now.anchors()?, to);
    set_anchors(now, anchors)?;
    Ok(true)
}

/// 现在稿件里的一段。停用的、别的稿件的都不算。
pub(super) fn live(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<Option<Paragraph>, ServiceError> {
    if paragraphs::belongs(write, manuscript, paragraph)? {
        paragraphs::get(write, paragraph).map(Some)
    } else {
        Ok(None)
    }
}

fn split(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    joint: Joint,
) -> Result<bool, ServiceError> {
    let Some(whole) = live(write, manuscript, joint.whole)? else {
        return Ok(false);
    };
    let Ok(front) = TextRange::new(0, joint.at).slice(&whole.text) else {
        return Ok(false);
    };
    let rear = &whole.text[front.len()..];
    let (kept_text, other_text) = match joint.kept {
        Half::Front => (front, rear),
        Half::Rear => (rear, front),
    };
    let anchors = whole.anchors()?;
    // 哪一半从接缝那里起算。
    let shift = |half: Half| if half == Half::Rear { joint.at } else { 0 };
    let other_half = match joint.kept {
        Half::Front => Half::Rear,
        Half::Rear => Half::Front,
    };

    let mut kept = whole.clone();
    kept.text = kept_text.to_owned();
    match paragraphs::retired(write, manuscript, joint.other)? {
        // 撤销并段：另一半照停用时的样子回来，它带着的锚点从整段里拿走，剩下的是留下的那一半的。
        Some(before) => {
            if before.text != other_text {
                return Ok(false);
            }
            let theirs = shifted(before.anchors()?, |at| at + shift(other_half));
            // 并的时候前半的排在前面。两半可能有一样的锚点，所以不能一个一个地找。
            let left = match other_half {
                Half::Front => anchors.strip_prefix(&theirs[..]),
                Half::Rear => anchors.strip_suffix(&theirs[..]),
            };
            let Some(left) = left else {
                return Ok(false);
            };
            let ours = shifted(left.to_vec(), |at| at - shift(joint.kept));
            set_anchors(&mut kept, ours)?;
            paragraphs::replace(write, manuscript, &kept)?;
            paragraphs::revive(write, joint.other)?;
            // 并好以后紧跟着加过段的，那一段要排在两半后面，不能夹在中间。
            let (front, rear) = joint.halves();
            if paragraphs::next(write, manuscript, front)? != Some(rear) {
                let after = match other_half {
                    Half::Front => paragraphs::previous_even_retired(write, manuscript, rear)?,
                    Half::Rear => Some(front),
                };
                paragraphs::move_after(write, manuscript, joint.other, after)?;
            }
        }
        None => {
            let to_kept = |anchor: &Anchor| joint.in_front(anchor) == (joint.kept == Half::Front);
            let (ours, theirs) = anchors.into_iter().partition(to_kept);
            let mut other = whole.clone();
            other.id = joint.other;
            other.text = other_text.to_owned();
            other.chapter = None;
            set_anchors(&mut kept, shifted(ours, |at| at - shift(joint.kept)))?;
            set_anchors(&mut other, shifted(theirs, |at| at - shift(other_half)))?;
            paragraphs::replace(write, manuscript, &kept)?;
            let after = match joint.kept {
                Half::Front => Some(joint.whole),
                // 加在它前面，停用的段也算，撤销才不乱。
                Half::Rear => paragraphs::previous_even_retired(write, manuscript, joint.whole)?,
            };
            paragraphs::insert(write, manuscript, after, &[other])?;
        }
    }
    write
        .execute(
            "INSERT INTO seams (id, manuscript, kind, seam_at, kept, kept_paragraph,
                                other_paragraph)
             VALUES (?1, ?2, 'split', ?3, ?4, ?5, ?6)",
            seam_row(manuscript, joint),
        )
        .map_err(not_written)?;
    undone(write, "merge", joint)?;
    Ok(true)
}

fn merge(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    joint: Joint,
) -> Result<bool, ServiceError> {
    let (front, rear) = joint.halves();
    let (Some(front), Some(rear)) = (
        live(write, manuscript, front)?,
        live(write, manuscript, rear)?,
    ) else {
        return Ok(false);
    };
    let other = if front.id == joint.whole {
        &rear
    } else {
        &front
    };
    let beside = paragraphs::next(write, manuscript, front.id)? == Some(rear.id);
    if !beside || utf16_len(&front.text) != joint.at || other.chapter.is_some() {
        return Ok(false);
    }
    let merged = merged(&front, &rear, joint)?;
    paragraphs::replace(write, manuscript, &merged)?;
    paragraphs::retire(write, joint.other)?;
    write
        .execute(
            "INSERT INTO seams (id, manuscript, kind, seam_at, kept, kept_paragraph,
                                other_paragraph)
             VALUES (?1, ?2, 'merge', ?3, ?4, ?5, ?6)",
            seam_row(manuscript, joint),
        )
        .map_err(not_written)?;
    undone(write, "split", joint)?;
    Ok(true)
}

/// 两半并起来的样子。前半的锚点都排在后半的前面。
pub(super) fn merged(
    front: &Paragraph,
    rear: &Paragraph,
    joint: Joint,
) -> Result<Paragraph, ServiceError> {
    let mut all = front.anchors()?;
    all.extend(shifted(rear.anchors()?, |at| at + joint.at));
    let mut merged = if front.id == joint.whole { front } else { rear }.clone();
    merged.text = [front.text.as_str(), &rear.text].concat();
    set_anchors(&mut merged, all)?;
    Ok(merged)
}

fn seam_row(manuscript: ManuscriptId, joint: Joint) -> impl rusqlite::Params {
    let kept = match joint.kept {
        Half::Front => "front",
        Half::Rear => "rear",
    };
    (
        EditId::random().to_string(),
        manuscript.to_string(),
        joint.at,
        kept,
        joint.whole.to_string(),
        joint.other.to_string(),
    )
}

/// 同一道接缝反着做了一次，原来那一次就算撤了。没有原来那一次，也就没有可记的。
fn undone(write: &Write<'_>, kind: &str, joint: Joint) -> Result<(), ServiceError> {
    write
        .execute(
            "UPDATE seams SET undone_at = unixepoch()
             WHERE other_paragraph = ?1 AND kept_paragraph = ?2 AND kind = ?3 AND seam_at = ?4
                 AND undone_at IS NULL",
            params![
                joint.other.to_string(),
                joint.whole.to_string(),
                kind,
                joint.at
            ],
        )
        .map(drop)
        .map_err(not_written)
}

/// 盖着一截字的锚点，盖到哪里为止：域和看不见的字。改字时两种的规矩一样，从中间拆开时不一样，见 `plan`。
/// 别的只停在一处，没有。
pub(crate) fn end_of(what: &mut Anchored) -> Option<&mut u32> {
    match what {
        Anchored::Field { end } | Anchored::Hidden { end, .. } => Some(end),
        _ => None,
    }
}

fn shifted(anchors: Vec<Anchor>, to: impl Fn(u32) -> u32) -> Vec<Anchor> {
    let mut anchors = anchors;
    for anchor in &mut anchors {
        anchor.at = to(anchor.at);
        if let Some(end) = end_of(&mut anchor.what) {
            *end = to(*end);
        }
    }
    anchors
}

/// 本来就没有锚点的，那一串 JSON 一个字也不动。
fn set_anchors(paragraph: &mut Paragraph, anchors: Vec<Anchor>) -> Result<(), ServiceError> {
    if anchors.is_empty() && paragraph.anchors()?.is_empty() {
        return Ok(());
    }
    paragraph.set_anchors(&anchors)
}

/// 一件事记成日志里的一行。
pub(super) fn store(
    write: &Write<'_>,
    edit: i64,
    nth: i64,
    step: &Step,
) -> Result<(), ServiceError> {
    /// 都能写成 JSON：没有别的键，也没有写不出的数。
    fn text(value: &impl Serialize) -> Option<String> {
        Some(serde_json::to_string(value).expect("都能写成 JSON"))
    }
    let (paragraph, _) = step.paragraphs();
    let (mut start, mut removed, mut inserted) = (None, None, None);
    let (mut seam, mut before, mut after) = (None, None, None);
    let kind = match step {
        Step::Text {
            start: at,
            removed: old,
            inserted: new,
            ..
        } => {
            (start, removed, inserted) = (Some(at), Some(old), Some(new));
            "text"
        }
        Step::Split(joint) => {
            seam = text(joint);
            "split"
        }
        Step::Merge(joint) => {
            seam = text(joint);
            "merge"
        }
        Step::Add { what, .. } => {
            after = text(what);
            "add"
        }
        Step::Remove { what } => {
            before = text(what);
            "remove"
        }
        Step::Move {
            before: old,
            after: new,
            ..
        } => {
            (before, after) = (text(old), text(new));
            "move"
        }
        Step::Attrs {
            before: old,
            after: new,
            ..
        } => {
            (before, after) = (text(old), text(new));
            "attrs"
        }
        Step::Chapter {
            before: old,
            after: new,
            ..
        } => {
            (before, after) = (text(old), text(new));
            "chapter"
        }
    };
    write
        .prepare_cached(
            "INSERT INTO edit_steps (edit, step, kind, paragraph, range_start, removed, inserted,
                                     seam, before, after)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )
        .and_then(|mut insert| {
            insert.execute(params![
                edit,
                nth,
                kind,
                paragraph.to_string(),
                start,
                removed,
                inserted,
                seam,
                before,
                after
            ])
        })
        .map(drop)
        .map_err(not_written)
}

const STEPS: &str = "SELECT kind, paragraph, range_start, removed, inserted, seam, before, after
     FROM edit_steps WHERE edit = ?1 AND kind <> 'mark' ORDER BY step";

/// 一次提交里动正文的那些事，按先后。动标记的另外读。
pub(super) fn load(connection: &Connection, edit: i64) -> Result<Vec<Step>, ServiceError> {
    let mut query = connection.prepare_cached(STEPS).map_err(unreadable)?;
    let mut rows = query.query([edit]).map_err(unreadable)?;
    let mut steps = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        steps.push(read(row)?);
    }
    Ok(steps)
}

fn read(row: &Row<'_>) -> Result<Step, ServiceError> {
    // 没有写的，就是读不懂的一行。
    let text = |at: usize| -> Result<String, ServiceError> {
        row.get::<_, Option<String>>(at)
            .map_err(unreadable)?
            .ok_or_else(corrupt)
    };
    let paragraph = parse(&text(1)?)?;
    Ok(match text(0)?.as_str() {
        "text" => Step::Text {
            paragraph,
            start: row.get(2).map_err(unreadable)?,
            removed: text(3)?,
            inserted: text(4)?,
        },
        "split" => Step::Split(json(&text(5)?)?),
        "merge" => Step::Merge(json(&text(5)?)?),
        "add" => Step::Add {
            what: json(&text(7)?)?,
            after: None,
        },
        "remove" => Step::Remove {
            what: json(&text(6)?)?,
        },
        "move" => Step::Move {
            paragraph,
            before: json(&text(6)?)?,
            after: json(&text(7)?)?,
        },
        "attrs" => Step::Attrs {
            paragraph,
            before: json(&text(6)?)?,
            after: json(&text(7)?)?,
        },
        "chapter" => Step::Chapter {
            paragraph,
            before: json(&text(6)?)?,
            after: json(&text(7)?)?,
        },
        _ => return Err(corrupt()),
    })
}

const KNOWN: &str = "SELECT 1 FROM paragraphs WHERE id = ?1
     UNION ALL SELECT 1 FROM retired_paragraphs WHERE id = ?1 LIMIT 1";

/// 这个段号用过没有，停用的也算。
pub(super) fn known(connection: &Connection, paragraph: ParagraphId) -> Result<bool, ServiceError> {
    connection
        .prepare_cached(KNOWN)
        .and_then(|mut query| {
            query
                .query_row([paragraph.to_string()], |_| Ok(()))
                .optional()
        })
        .map(|found| found.is_some())
        .map_err(unreadable)
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[STEPS, KNOWN];
