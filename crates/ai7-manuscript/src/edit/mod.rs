//! 提交编辑、撤销、全部替换，和跟着正文走的几种读。
//!
//! 改稿和挪标记在同一次写入里，由服务依次做三件事：
//!
//! 1. 这里改正文，交出 [`Edited`]：动了哪些段，原来的位置现在在哪里；
//! 2. `ai7_marks::follow` 拿它把标记推过去，对不上的记成位置待确认，交出动过的标记；
//! 3. [`log`] 把两样一起记进操作日志，撤销就能一起放回去。
//!
//! 这里不依赖 `ai7-marks`，是它依赖这里。各种写怎么接：
//!
//! - [`commit_edit`]、[`replace_all`]：交出 [`Edited`]，照上面三步。
//! - 接受建议这类又改字又处置的，用 [`change`]，写明是哪一种；处置动过的标记和 `follow` 的一起交给 [`log`]。
//! - 只动标记、不动正文的一步，用 [`Edited::marks_only`] 加 [`log`]。
//! - [`undo`] 另外交出要放回去的标记，多一件事，次序不能换：
//!
//! ```text
//! let (edited, back) = edit::undo(write, &asked, ai7_marks::snapshot)?;
//! let mut moved = ai7_marks::follow(write, &edited)?;
//! moved.extend(ai7_marks::put_back(write, edited.manuscript, &back)?);
//! edit::log(write, &edited, &moved)?;
//! ```
//!
//! # 一步
//!
//! 撤销退的是一步，也就是 `intent` 相同、挨着的几次提交。同一个 `intent` 中间隔了别的，后来的自己另算一步：
//! 不然撤销它会把隔在中间的也带走。撤销自己也是一步，再撤销它就是重做。
//!
//! # 原样退回
//!
//! 日志里的每件事都照做、反着做同一套（`step`），做以前核对稿件正是该有的样子。
//! 有些改动会把两处锚点挤到一起，截短一个域，或者把看不见的字拆成两截，反着做分不出原来各在哪里；
//! 这时先另记一件 `attrs`，把锚点挪到反着做也分得出的地方，再改字。加的字要写在注号前面的，加好以后
//! 也另记一件，把注号挪到后面，退的时候不用知道光标在哪一边；并段接上的两截看不见的字也这样记。

mod find;
mod history;
mod reads;
mod step;
#[cfg(test)]
mod tests;
mod undo;

use std::collections::HashSet;

use ai7_protocol::{
    error::{EditInvalid, ErrorKind, ServiceError},
    ids::{EditId, IntentId, ManuscriptId, MarkId, ParagraphId},
    message::{Area, DataVersion},
    ops::manuscript::{
        Anchor, Anchored, Chapter, CommitEdit, EditChange, EditKind, Half, NewParagraph, Part,
        TextChange,
    },
    position::Position,
};
use ai7_store::{
    not_written,
    queue::{Write, version},
};
use ai7_text::{PositionError, TextRange, utf16_len};
use rusqlite::{Connection, params};
use serde_json::Value;

use crate::{
    books::book_of,
    paragraphs::{self, Paragraph},
    record::{expect, name, position_problem, refused},
};
pub use find::{find, replace_all};
pub use history::history;
pub use reads::{changes, outline};
pub(crate) use step::end_of;
use step::{Content, Joint, Look, Step, live};
pub use undo::undo;

/// 一次改稿的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Edited {
    pub manuscript: ManuscriptId,
    pub intent: IntentId,
    pub kind: EditKind,
    /// 撤销的是哪一步。
    pub undoes: Option<IntentId>,
    steps: Vec<Step>,
    /// 撤销的，另记着撤掉的是哪几件事。
    undone: Option<Undone>,
}

/// 撤掉的那一步原来做了什么，和它以后又动过哪几段。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Undone {
    steps: Vec<Step>,
    touched_since: HashSet<ParagraphId>,
}

/// 一条标记跟着动了：前后各是什么样子，没有就是空的（刚加上，或者删掉了）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkStep {
    pub mark: MarkId,
    /// 动之前挂在哪一段；刚加上的，是加在哪一段。
    pub paragraph: ParagraphId,
    pub before: Option<Value>,
    pub after: Option<Value>,
}

impl Edited {
    /// 只动标记、不动正文的一步：处置，加上、改动或者删掉标记。接着叫 [`log`]。
    pub fn marks_only(
        write: &Write<'_>,
        manuscript: ManuscriptId,
        intent: IntentId,
        kind: EditKind,
    ) -> Result<Self, ServiceError> {
        Ok(Self {
            manuscript,
            intent: history::own_step(write, manuscript, intent, kind)?,
            kind,
            undoes: None,
            steps: Vec::new(),
            undone: None,
        })
    }

    /// 动过的段，包括停用的，不重复。
    pub fn paragraphs(&self) -> Vec<ParagraphId> {
        let mut seen = HashSet::new();
        touched(&self.steps)
            .filter(|one| seen.insert(*one))
            .collect()
    }

    /// 改之前的一处位置，改完以后在哪里。被改动碰到的说不清去了哪里，是空的，不猜。
    pub fn follow(&self, position: Position) -> Option<Position> {
        // 撤销时，那一步当初没有挪动过的位置，退回去也不挪。空的区间只看字分不清：
        // 删掉它后面的字时它没有动，字放回来时却像是该让到后面去。
        if let Some(undone) = &self.undone
            && !undone.touched_since.contains(&position.paragraph)
            && follow(&undone.steps, position) == Some(position)
        {
            return Some(position);
        }
        follow(&self.steps, position)
    }
}

/// 动过的段，按先后，会重复。
fn touched(steps: &[Step]) -> impl Iterator<Item = ParagraphId> {
    steps.iter().flat_map(|step| {
        let (one, other) = step.paragraphs();
        [Some(one), other].into_iter().flatten()
    })
}

fn follow<'a>(steps: impl IntoIterator<Item = &'a Step>, position: Position) -> Option<Position> {
    let mut steps = steps.into_iter();
    steps.try_fold(position, |at, step| step.follow(at))
}

/// 撤销历史现在是第几版：正文和标记两个分区的版本之和。读 `manuscript.history` 时答的，和撤销时要核对的，
/// 都是它。
///
/// 只看正文不够：打了字，再成批拒绝几条建议，正文没有变，最后一步却已经是拒绝，照旧的历史撤销会撤掉打的字。
/// 不用操作日志的行号，因为前端得知道什么时候该重读，通知里只有各个分区的版本。
pub fn history_version(connection: &Connection) -> Result<DataVersion, ServiceError> {
    let text = version(connection, None, Area::Text)?;
    Ok(DataVersion(
        text.0 + version(connection, None, Area::Marks)?.0,
    ))
}

/// 编辑打字、拆并段这一类。
pub fn commit_edit(write: &mut Write<'_>, edit: &CommitEdit) -> Result<Edited, ServiceError> {
    change(write, edit, EditKind::Type)
}

/// 核对依据版本，再按顺序做完全部改动，算作 `kind` 那一种。任何一项用不上就报错，由调用方退回整个事务。
pub fn change(
    write: &mut Write<'_>,
    edit: &CommitEdit,
    kind: EditKind,
) -> Result<Edited, ServiceError> {
    book_of(write, edit.manuscript)?;
    expect(write, Area::Text, edit.base)?;
    make(
        write,
        edit.manuscript,
        edit.intent,
        kind,
        edit.changes.iter().cloned(),
    )
}

/// 依次做完，一件也没有可做的就报错。依据的版本已经核对过。
fn make(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    intent: IntentId,
    kind: EditKind,
    changes: impl IntoIterator<Item = EditChange>,
) -> Result<Edited, ServiceError> {
    let mut steps = Vec::new();
    for change in changes {
        for step in plan(write, manuscript, &change)? {
            // 刚照着现在的稿件排的，对不上就是这里写错了。整个事务退回，稿件不变。
            if !step.apply(write, manuscript)? {
                return Err(refused("the edit does not fit the manuscript"));
            }
            steps.push(step);
        }
    }
    if steps.is_empty() {
        return Err(invalid(EditInvalid::NoChanges));
    }
    let intent = history::own_step(write, manuscript, intent, kind)?;
    let book = book_of(write, manuscript)?;
    write.touch(book, Area::Text)?;
    Ok(Edited {
        manuscript,
        intent,
        kind,
        undoes: None,
        steps,
        undone: None,
    })
}

/// 一项改动分成哪几件事做，依次做。
fn plan(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    change: &EditChange,
) -> Result<Vec<Step>, ServiceError> {
    let get = |id| editable(write, manuscript, id);
    match change {
        EditChange::Text(change) => plan_text(&get(change.paragraph)?, change),
        EditChange::Split {
            paragraph,
            at,
            new,
            kept,
            before_anchors,
        } => {
            let whole = get(*paragraph)?;
            TextRange::new(*at, *at)
                .slice(&whole.text)
                .map_err(bad_position)?;
            unused(write, *new)?;
            let joint = Joint {
                at: *at,
                kept: *kept,
                whole: *paragraph,
                other: *new,
                before_anchors: *before_anchors,
            };
            // 跨过接缝的域截到接缝为止；看不见的字两半都还标着，不然后一半就成了看得见的普通字。
            // 停在接缝上的，归前一半的排在前面：并回去就是这个次序。
            let mut steps = rearranged(&whole, |anchors| {
                let mut both = Vec::with_capacity(anchors.len());
                for mut anchor in anchors.drain(..) {
                    let mut left = None;
                    if anchor.at < *at
                        && let Some(end) = end_of(&mut anchor.what)
                        && *end > *at
                    {
                        left = Some(std::mem::replace(end, *at));
                    }
                    let rear = match (left, &anchor.what) {
                        (Some(end), Anchored::Hidden { why, .. }) => {
                            let what = Anchored::Hidden { end, why: *why };
                            Some(Anchor { at: *at, what })
                        }
                        _ => None,
                    };
                    both.push(anchor);
                    both.extend(rear);
                }
                *anchors = both;
                anchors.sort_by_key(|anchor| (anchor.at, !joint.in_front(anchor)));
            })?;
            steps.push(Step::Split(joint));
            Ok(steps)
        }
        EditChange::Merge { front, rear, kept } => {
            let (front, rear) = (get(*front)?, get(*rear)?);
            if paragraphs::next(write, manuscript, front.id)? != Some(rear.id) {
                return Err(invalid(EditInvalid::NoSuchParagraph));
            }
            plan_merge(write, manuscript, &front, &rear, *kept)
        }
        EditChange::Insert { after, paragraphs } => {
            plan_insert(write, manuscript, *after, paragraphs)
        }
        EditChange::Remove { paragraph } => {
            let gone = get(*paragraph)?;
            let mut steps = pass_chapter(write, manuscript, &gone, &gone)?;
            steps.push(Step::Remove {
                what: Content::of(&gone),
            });
            Ok(steps)
        }
        EditChange::Move { paragraph, after } => {
            let moved = get(*paragraph)?;
            if paragraphs::previous(write, manuscript, *paragraph)? == *after
                || *after == Some(*paragraph)
            {
                return Ok(Vec::new());
            }
            let part = beside_table(write, manuscript, *after)?;
            if part.is_some_and(|part| part != moved.part) {
                return Err(refused("body and notes are ordered apart"));
            }
            Ok(vec![Step::Move {
                paragraph: *paragraph,
                before: paragraphs::previous_even_retired(write, manuscript, *paragraph)?,
                after: *after,
            }])
        }
        EditChange::Level { paragraph, level } => {
            let now = get(*paragraph)?;
            let before = Look::of(&now);
            if before.level == *level {
                return Ok(Vec::new());
            }
            let after = Look {
                level: *level,
                ..before.clone()
            };
            Ok(vec![Step::Attrs {
                paragraph: *paragraph,
                before,
                after,
            }])
        }
        EditChange::Chapter { paragraph, chapter } => {
            let now = get(*paragraph)?;
            if now.part != Part::Body {
                return Err(refused("a chapter starts in the body"));
            }
            if now.chapter == *chapter {
                return Ok(Vec::new());
            }
            let mut steps = Vec::new();
            // 这一章原来从别的段开始的，先从那里拿掉。
            if let Some(chapter) = chapter
                && let Some(opens) = opens(write, manuscript, chapter)?
                && opens != *paragraph
            {
                steps.push(Step::Chapter {
                    paragraph: opens,
                    before: get(opens)?.chapter,
                    after: None,
                });
            }
            steps.push(Step::Chapter {
                paragraph: *paragraph,
                before: now.chapter,
                after: chapter.clone(),
            });
            Ok(steps)
        }
    }
}

fn plan_text(now: &Paragraph, change: &TextChange) -> Result<Vec<Step>, ServiceError> {
    let old = TextRange::new(change.start, change.end);
    let removed = old.slice(&now.text).map_err(bad_position)?.to_owned();
    let inserted = change.text.clone();
    // 光标在它前面、新字要写在它前面的。
    let ahead = |anchor: &Anchor| {
        anchor.at == old.start
            && change.before_anchors
            && matches!(anchor.what, Anchored::Note { .. } | Anchored::Image { .. })
    };
    let mut steps = Vec::new();
    if old.start < old.end {
        // 夹在换掉的字里的锚点，靠到反着做也分得出的那一边，不悄悄丢掉一个脚注或一张图。
        let to = |at: u32| match at {
            at if at <= old.start || at > old.end => at,
            _ if inserted.is_empty() => old.start,
            _ => old.end,
        };
        steps = rearranged(now, |anchors| {
            for anchor in anchors.iter_mut() {
                anchor.at = match ahead(anchor) {
                    true if !inserted.is_empty() => old.end,
                    _ => to(anchor.at),
                };
                if let Some(end) = end_of(&mut anchor.what) {
                    *end = to(*end);
                }
            }
            anchors.sort_by_key(|anchor| anchor.at);
        })?;
    }
    steps.push(Step::Text {
        paragraph: change.paragraph,
        start: change.start,
        removed: removed.clone(),
        inserted: inserted.clone(),
    });
    if old.start == old.end {
        // 加字不动正好停在那里的锚点。要让到新字后面的另记一件，退的时候才分得出谁是谁。
        let mut typed = now.clone();
        step::retype(&mut typed, old.start, &removed, &inserted)?;
        let after = old.start + utf16_len(&inserted);
        steps.extend(rearranged(&typed, |anchors| {
            for anchor in anchors.iter_mut() {
                // 域的开头以前打的字不进域。看不见的字也一样，打上去的才看得见。
                let opens = end_of(&mut anchor.what).is_some_and(|end| *end > after);
                if ahead(anchor) || (anchor.at == old.start && opens) {
                    anchor.at = after;
                }
            }
            anchors.sort_by_key(|anchor| anchor.at);
        })?);
    }
    Ok(steps)
}

/// 改字、拆并前后把锚点摆好。本来就摆好的，什么也不用做。
fn rearranged(
    now: &Paragraph,
    arrange: impl Fn(&mut Vec<Anchor>),
) -> Result<Vec<Step>, ServiceError> {
    let mut anchors = now.anchors()?;
    if anchors.is_empty() {
        return Ok(Vec::new());
    }
    arrange(&mut anchors);
    let mut ready = now.clone();
    ready.set_anchors(&anchors)?;
    if ready.attrs == now.attrs {
        return Ok(Vec::new());
    }
    Ok(vec![Step::Attrs {
        paragraph: now.id,
        before: Look::of(now),
        after: Look::of(&ready),
    }])
}

fn plan_merge(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    front: &Paragraph,
    rear: &Paragraph,
    kept: Half,
) -> Result<Vec<Step>, ServiceError> {
    let (whole, other) = match kept {
        Half::Front => (front, rear),
        Half::Rear => (rear, front),
    };
    let mut steps = match (&other.chapter, kept) {
        (None, _) => Vec::new(),
        // 前面的空段并进章的头一段：这一章改从留下的那一段开始。
        (Some(chapter), Half::Rear) if rear.chapter.is_none() => vec![
            Step::Chapter {
                paragraph: front.id,
                before: front.chapter.clone(),
                after: None,
            },
            Step::Chapter {
                paragraph: rear.id,
                before: None,
                after: Some(chapter.clone()),
            },
        ],
        // 两段各开一章，前一章只有这个空段，没有内容了。
        (Some(_), Half::Rear) => vec![Step::Chapter {
            paragraph: front.id,
            before: front.chapter.clone(),
            after: None,
        }],
        (Some(_), Half::Front) => pass_chapter(write, manuscript, rear, rear)?,
    };
    if !front.anchors()?.is_empty() || !rear.anchors()?.is_empty() {
        steps.extend(rearranged(whole, |_| ())?);
    }
    let joint = Joint {
        at: utf16_len(&front.text),
        kept,
        whole: whole.id,
        other: other.id,
        before_anchors: false,
    };
    steps.push(Step::Merge(joint));
    // 并好以后另记一件：撤销并段时，两半的锚点要分得开。
    let merged = step::merged(front, rear, joint)?;
    steps.extend(rearranged(&merged, |anchors| rejoin(anchors, joint.at))?);
    Ok(steps)
}

/// 看不见的字被拆成两截的，并回来接成一截。前一截到接缝为止、后一截从接缝开始，藏法又一样的才接。
fn rejoin(anchors: &mut Vec<Anchor>, seam: u32) {
    let mut nth = 0;
    while nth < anchors.len() {
        let one = &anchors[nth];
        if let Anchored::Hidden { end, why } = one.what
            && one.at < seam
            && end == seam
            && let Some(rear) = anchors.iter().position(|other| {
                other.at == seam
                    && matches!(other.what, Anchored::Hidden { end, why: same }
                        if end > seam && same == why)
            })
        {
            // 后一截总在它后面，拿走了不挪它的位置。
            anchors[nth].what = anchors.remove(rear).what;
        }
        nth += 1;
    }
}

/// 从 `opens` 开始的那一章，改从 `last` 的下一段开始，名字留着。下一段自己就开着一章的，这一章没有内容了。
fn pass_chapter(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    opens: &Paragraph,
    last: &Paragraph,
) -> Result<Vec<Step>, ServiceError> {
    let Some(chapter) = &opens.chapter else {
        return Ok(Vec::new());
    };
    let mut steps = vec![Step::Chapter {
        paragraph: opens.id,
        before: Some(chapter.clone()),
        after: None,
    }];
    let next = match paragraphs::next(write, manuscript, last.id)? {
        Some(next) => paragraphs::get(write, next)?,
        None => return Ok(steps),
    };
    if next.chapter.is_none() {
        let title = chapter.title.clone().or_else(|| {
            let title = opens.text.trim();
            (!title.is_empty()).then(|| title.to_owned())
        });
        steps.push(Step::Chapter {
            paragraph: next.id,
            before: None,
            after: Some(Chapter {
                id: chapter.id,
                title,
            }),
        });
    }
    Ok(steps)
}

fn plan_insert(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    after: Option<ParagraphId>,
    paragraphs: &[NewParagraph],
) -> Result<Vec<Step>, ServiceError> {
    let part = beside_table(write, manuscript, after)?.unwrap_or(Part::Body);
    let mut ids = HashSet::new();
    let (mut after, mut steps) = (after, Vec::with_capacity(paragraphs.len()));
    for new in paragraphs {
        unused(write, new.id)?;
        if !ids.insert(new.id) {
            return Err(refused("the same paragraph twice in one edit"));
        }
        steps.push(Step::Add {
            what: Content {
                id: new.id,
                part,
                level: new.level,
                text: new.text.clone(),
                attrs: "{}".into(),
            },
            after,
        });
        after = Some(new.id);
    }
    Ok(steps)
}

/// 要在 `after` 后面放一段：它在哪一部分。正好在一个表格中间的不让放。
fn beside_table(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    after: Option<ParagraphId>,
) -> Result<Option<Part>, ServiceError> {
    let Some(after) = after else {
        return Ok(None);
    };
    let before =
        live(write, manuscript, after)?.ok_or_else(|| invalid(EditInvalid::NoSuchParagraph))?;
    if let Some(cell) = before.cell()?
        && let Some(next) = paragraphs::next(write, manuscript, after)?
        && let Some(beyond) = paragraphs::get(write, next)?.cell()?
        && beyond.table == cell.table
    {
        return Err(invalid(EditInvalid::ReadOnly));
    }
    Ok(Some(before.part))
}

const OPENS: &str = "SELECT opens FROM chapters WHERE id = ?1 AND manuscript = ?2";

/// 这一章现在从哪一段开始。
fn opens(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    chapter: &Chapter,
) -> Result<Option<ParagraphId>, ServiceError> {
    use rusqlite::OptionalExtension;
    let found: Option<String> = write
        .query_row(
            OPENS,
            [chapter.id.to_string(), manuscript.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(not_written)?;
    found.as_deref().map(ai7_store::parse).transpose()
}

/// 要改的一段。不在了、在表格里的都不能改。
fn editable(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<Paragraph, ServiceError> {
    let now =
        live(write, manuscript, paragraph)?.ok_or_else(|| invalid(EditInvalid::NoSuchParagraph))?;
    if now.cell()?.is_some() {
        return Err(invalid(EditInvalid::ReadOnly));
    }
    Ok(now)
}

/// 新段要用新号。停用的号只能由撤销加回来。
fn unused(write: &Write<'_>, paragraph: ParagraphId) -> Result<(), ServiceError> {
    if step::known(write, paragraph)? {
        return Err(refused("a new paragraph needs a new id"));
    }
    Ok(())
}

fn invalid(why: EditInvalid) -> ServiceError {
    ErrorKind::EditInvalid(why).into()
}

fn bad_position(error: PositionError) -> ServiceError {
    let problem = position_problem(error);
    invalid(EditInvalid::BadPosition { problem })
}

/// 把这次改稿和跟着动的标记记进操作日志。放在这次写入的最后，两个分区的版本都定了再记。
pub fn log(write: &mut Write<'_>, edited: &Edited, marks: &[MarkStep]) -> Result<(), ServiceError> {
    let marks_version = (!marks.is_empty())
        .then(|| version(write, None, Area::Marks))
        .transpose()?;
    write
        .execute(
            "INSERT INTO edits (id, manuscript, intent, kind, undoes, text_version, marks_version)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                EditId::random().to_string(),
                edited.manuscript.to_string(),
                edited.intent.to_string(),
                name(&edited.kind),
                edited.undoes.map(|undone| undone.to_string()),
                version(write, None, Area::Text)?.0 as i64,
                marks_version.map(|version| version.0 as i64)
            ],
        )
        .map_err(not_written)?;
    let edit = write.last_insert_rowid();
    for (nth, step) in edited.steps.iter().enumerate() {
        step::store(write, edit, nth as i64 + 1, step)?;
    }
    for (nth, step) in marks.iter().enumerate() {
        write
            .prepare_cached(
                "INSERT INTO edit_steps (edit, step, kind, paragraph, mark, before, after)
                 VALUES (?1, ?2, 'mark', ?3, ?4, ?5, ?6)",
            )
            .and_then(|mut insert| {
                insert.execute(params![
                    edit,
                    (edited.steps.len() + nth) as i64 + 1,
                    step.paragraph.to_string(),
                    step.mark.to_string(),
                    step.before.as_ref().map(Value::to_string),
                    step.after.as_ref().map(Value::to_string)
                ])
            })
            .map_err(not_written)?;
    }
    Ok(())
}

#[cfg(test)]
const QUERIES: &[&[&str]] = &[
    &[OPENS],
    step::QUERIES,
    history::QUERIES,
    undo::QUERIES,
    find::QUERIES,
    reads::QUERIES,
];
