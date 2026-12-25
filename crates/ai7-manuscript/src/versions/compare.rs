//! 比较两版，或者一版和现在：按章说增删改，再逐段看一章。
//!
//! 两边都整个读进来，按编号对，不逐段去配。逐字比只比这一页要给的那几段。

use std::collections::{HashMap, HashSet};

use ai7_protocol::{
    error::ServiceError,
    ids::{ChapterId, ManuscriptId, ParagraphId},
    message::{Area, DataVersion},
    ops::{
        manuscript::Anchored,
        versions::{
            ChangeKind, ChapterDifference, CompareChapter, CompareVersions, ParagraphDifference,
            TextPiece, VersionSide,
        },
    },
};
use ai7_store::{queue::version, unreadable};
use ai7_text::diff;
use rusqlite::Connection;

use super::{
    order::{moved, woven},
    restore::made_at,
    shown, whole,
};
use crate::{
    books::book_of,
    paragraphs::{self, Paragraph, Part},
    record::{self, Cursor, PAGE, Page},
};

const PAGE_BYTES: usize = 1024 * 1024;

/// 比的一边，按章分好。
struct Side {
    all: Vec<Paragraph>,
    /// 每一段是第几个，在第几章。
    of: HashMap<ParagraphId, (usize, usize)>,
    chapters: Vec<Chapter>,
}

struct Chapter {
    /// 空的是第一章以前的内容。
    id: Option<ChapterId>,
    title: String,
    paragraphs: Vec<ParagraphId>,
}

impl Side {
    /// 脚注算在引用它的那一章里；没有哪里引用它的，放在最后一章。
    fn new(all: Vec<Paragraph>) -> Result<Self, ServiceError> {
        let mut chapters: Vec<Chapter> = Vec::new();
        let mut of = HashMap::with_capacity(all.len());
        let mut refers: HashMap<ParagraphId, usize> = HashMap::new();
        let mut last: Option<(Part, usize)> = None;
        for (nth, one) in all.iter().enumerate() {
            let chapter = if one.part == Part::Body {
                if one.chapter.is_some() || chapters.is_empty() {
                    let title = one.chapter.as_ref();
                    chapters.push(Chapter {
                        id: title.map(|chapter| chapter.id),
                        title: title.map_or(String::new(), |chapter| {
                            chapter.title.clone().unwrap_or_else(|| one.text.clone())
                        }),
                        paragraphs: Vec::new(),
                    });
                }
                if one.attrs.contains("note") {
                    for anchor in one.anchors()? {
                        if let Anchored::Note { note } = anchor.what {
                            refers.insert(note, chapters.len() - 1);
                        }
                    }
                }
                chapters.len() - 1
            } else {
                if chapters.is_empty() {
                    chapters.push(Chapter {
                        id: None,
                        title: String::new(),
                        paragraphs: Vec::new(),
                    });
                }
                // 一条注有几段时，注号只指头一段，后面的跟着它。
                let before = last.filter(|last| last.0 == one.part).map(|last| last.1);
                let chapter = refers.get(&one.id).copied().or(before);
                let chapter = chapter.unwrap_or(chapters.len() - 1);
                last = Some((one.part, chapter));
                chapter
            };
            chapters[chapter].paragraphs.push(one.id);
            of.insert(one.id, (nth, chapter));
        }
        Ok(Self { all, of, chapters })
    }

    fn get(&self, id: ParagraphId) -> Option<&Paragraph> {
        self.of.get(&id).map(|(nth, _)| &self.all[*nth])
    }

    fn chapter_of(&self, id: ParagraphId) -> Option<Option<ChapterId>> {
        self.of
            .get(&id)
            .map(|(_, chapter)| self.chapters[*chapter].id)
    }

    fn chapter(&self, id: Option<ChapterId>) -> Option<&Chapter> {
        self.chapters.iter().find(|one| one.id == id)
    }
}

struct Compared {
    old: Side,
    new: Side,
    /// 整本里挪过的段。
    moved: HashSet<ParagraphId>,
}

impl Compared {
    fn read(
        now: &Connection,
        manuscript: ManuscriptId,
        old: VersionSide,
        new: VersionSide,
    ) -> Result<Self, ServiceError> {
        let side = |side| match side {
            VersionSide::Now => paragraphs::all(now, manuscript).and_then(Side::new),
            VersionSide::Version { version } => {
                made_at(now, manuscript, version)?;
                whole(now, version).and_then(Side::new)
            }
        };
        let (old, new) = (side(old)?, side(new)?);
        let ids = |side: &Side| side.all.iter().map(|one| one.id).collect::<Vec<_>>();
        let moved = moved(&ids(&old), &ids(&new));
        Ok(Self { old, new, moved })
    }

    /// 这一章里要说的段，按新的一边的先后，去掉的排在原来的地方。挪到别的章去的，在那一章里说。
    fn paragraphs(&self, chapter: Option<ChapterId>) -> Vec<(ParagraphId, ChangeKind)> {
        let none = Vec::new();
        let new = self.new.chapter(chapter).map(|one| &one.paragraphs);
        let old = self.old.chapter(chapter).map(|one| &one.paragraphs);
        let (new, old) = (new.unwrap_or(&none), old.unwrap_or(&none));
        let within = moved(old, new);
        let mut before = old.clone();
        before
            .retain(|id| self.new.get(*id).is_none() || self.new.chapter_of(*id) == Some(chapter));
        let kind = |id: ParagraphId| match (self.old.get(id), self.new.get(id)) {
            (None, _) => ChangeKind::Added,
            (_, None) => ChangeKind::Removed,
            (Some(old), Some(new)) if !same(old, new) => ChangeKind::Changed,
            // 整章一起挪的，章里的段不算挪；并进别的章、自己没有动的也不算。
            _ if self.old.chapter_of(id) == Some(chapter) && !within.contains(&id) => {
                ChangeKind::Same
            }
            _ if within.contains(&id) || self.moved.contains(&id) => ChangeKind::Moved,
            _ => ChangeKind::Same,
        };
        let all = woven(new, &before);
        all.into_iter().map(|id| (id, kind(id))).collect()
    }

    fn chapters(&self) -> Vec<ChapterDifference> {
        let ids = |side: &Side| side.chapters.iter().map(|one| one.id).collect::<Vec<_>>();
        let (old, new) = (ids(&self.old), ids(&self.new));
        let moved = moved(&old, &new);
        let all = woven(&new, &old).into_iter();
        all.map(|id| {
            let mut counts = [0; 4];
            for (_, kind) in self.paragraphs(id) {
                match kind {
                    ChangeKind::Added => counts[0] += 1,
                    ChangeKind::Removed => counts[1] += 1,
                    ChangeKind::Changed => counts[2] += 1,
                    ChangeKind::Moved => counts[3] += 1,
                    ChangeKind::Same => {}
                }
            }
            let (before, after) = (self.old.chapter(id), self.new.chapter(id));
            let change = match (before, after) {
                (None, _) => ChangeKind::Added,
                (_, None) => ChangeKind::Removed,
                (Some(before), Some(after)) => {
                    let same = before.title == after.title && before.paragraphs == after.paragraphs;
                    if counts != [0; 4] || !same {
                        ChangeKind::Changed
                    } else if moved.contains(&id) {
                        ChangeKind::Moved
                    } else {
                        ChangeKind::Same
                    }
                }
            };
            let title = after.or(before).map(|one| one.title.clone());
            ChapterDifference {
                chapter: id,
                title: title.unwrap_or_default(),
                change,
                added: counts[0],
                removed: counts[1],
                changed: counts[2],
            }
        })
        .collect()
    }

    fn difference(
        &self,
        id: ParagraphId,
        change: ChangeKind,
    ) -> Result<ParagraphDifference, ServiceError> {
        let (old, new) = (self.old.get(id), self.new.get(id));
        let pieces = match (old, new) {
            (Some(old), Some(new)) if change == ChangeKind::Changed => pieces(&old.text, &new.text),
            _ => Vec::new(),
        };
        Ok(ParagraphDifference {
            paragraph: id,
            change,
            old: old.map(shown).transpose()?,
            new: new.map(shown).transpose()?,
            pieces,
        })
    }
}

/// 字、层级、注号这些都一样。分章另说。
fn same(old: &Paragraph, new: &Paragraph) -> bool {
    old.text == new.text && old.level == new.level && old.attrs == new.attrs
}

/// 依次拼起来的几截：一样的、去掉的、加上的。
///
/// 改动按先后排，两边都一路取下去，不每一截都从头数：十万字的一段能有几万处改动。
fn pieces(old: &str, new: &str) -> Vec<TextPiece> {
    let (mut old_left, mut new_left) = (old, new);
    let (mut old_at, mut new_at) = (0, 0);
    let mut pieces = Vec::new();
    for edit in diff(old, new) {
        let same = take(&mut new_left, edit.new.start - new_at);
        if !same.is_empty() {
            pieces.push(TextPiece::Same(same.to_owned()));
        }
        take(&mut old_left, edit.old.start - old_at);
        if !edit.old.is_empty() {
            let removed = take(&mut old_left, edit.old.end - edit.old.start);
            pieces.push(TextPiece::Removed(removed.to_owned()));
        }
        if !edit.new.is_empty() {
            let added = take(&mut new_left, edit.new.end - edit.new.start);
            pieces.push(TextPiece::Added(added.to_owned()));
        }
        (old_at, new_at) = (edit.old.end, edit.new.end);
    }
    if !new_left.is_empty() {
        pieces.push(TextPiece::Same(new_left.to_owned()));
    }
    pieces
}

/// 从头上取下这么多个 UTF-16 码元。
fn take<'a>(left: &mut &'a str, mut units: u32) -> &'a str {
    let mut chars = left.chars();
    while units > 0 {
        let one = chars.next().expect("改动都落在完整的字上");
        units -= one.len_utf16() as u32;
    }
    let (taken, rest) = left.split_at(left.len() - chars.as_str().len());
    *left = rest;
    taken
}

/// 从 `after` 起的一页。装不下的留给下一页，至少给一条。
fn page<T, U>(
    all: &[T],
    after: Option<&Cursor>,
    make: impl Fn(&T) -> Result<(U, usize), ServiceError>,
) -> Result<Page<U>, ServiceError> {
    let start: usize = record::from(after, 0)?;
    let mut items = Vec::new();
    let mut bytes = 0;
    for one in all.iter().skip(start).take(PAGE) {
        let (item, size) = make(one)?;
        bytes += size;
        if bytes > PAGE_BYTES && !items.is_empty() {
            break;
        }
        items.push(item);
    }
    let end = start + items.len();
    Ok(Page {
        items,
        unreadable: Vec::new(),
        next: (end < all.len()).then(|| Cursor(end.to_string())),
    })
}

/// 有一边是现在的稿件，答的就是正文的版本，稿件一改就过期；两边都是存下的，恒为 0。
fn as_of(now: &Connection, sides: [VersionSide; 2]) -> Result<DataVersion, ServiceError> {
    if sides.contains(&VersionSide::Now) {
        version(now, None, Area::Text)
    } else {
        Ok(DataVersion(0))
    }
}

/// 每一章变了多少。
pub fn compare(
    connection: &mut Connection,
    asked: &CompareVersions,
) -> Result<(Page<ChapterDifference>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let compared = Compared::read(&now, asked.manuscript, asked.old, asked.new)?;
    let all = compared.chapters();
    let page = page(&all, asked.after.as_ref(), |one| {
        Ok((one.clone(), one.title.len()))
    })?;
    Ok((page, as_of(&now, [asked.old, asked.new])?))
}

/// 一章里逐段的不同，没有变的也列出来，编辑才看得出前后文。
pub fn compare_chapter(
    connection: &mut Connection,
    asked: &CompareChapter,
) -> Result<(Page<ParagraphDifference>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let compared = Compared::read(&now, asked.manuscript, asked.old, asked.new)?;
    let all = compared.paragraphs(asked.chapter);
    let page = page(&all, asked.after.as_ref(), |(id, kind)| {
        let sides = [compared.old.get(*id), compared.new.get(*id)];
        let size = |one: &Paragraph| one.text.len() * 2 + one.attrs.len();
        let bytes = sides.into_iter().flatten().map(size).sum();
        Ok((compared.difference(*id, *kind)?, bytes))
    })?;
    Ok((page, as_of(&now, [asked.old, asked.new])?))
}
