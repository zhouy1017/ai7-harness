//! 改动分级和旧结论去留（ADR 0012 第 3、5、7 条）。

use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet},
    rc::Rc,
};

use ai7_protocol::ids::{ChapterId, ParagraphId};
use ai7_text::Lexicon;

use crate::{
    Baselines, BookVerdict, Chapter, ChapterGrade, ChapterOrder, Conclusion, ConclusionKind, Fact,
    Fate, Harmless, Judged, Level, Paragraph, Reason, Report, Structured,
    compare::{Delta, compare, folded, has_words},
    tuning::{
        MAJOR_CHAPTERS_PERCENT, MAJOR_PERCENT, MINOR_PARAGRAPH_CHARS, MINOR_PERCENT,
        MINOR_RETURN_PERCENT, REWRITE_PARAGRAPHS_PERCENT, REWRITE_PERCENT,
    },
};

/// 只分级，不判结论。
pub fn assess_chapters(
    baselines: &Baselines,
    current: &[Chapter],
    lexicon: &Lexicon,
    harmless: &[Harmless],
    largest_returns: &BTreeMap<ChapterId, usize>,
) -> Report {
    assess(
        baselines,
        current,
        lexicon,
        harmless,
        largest_returns,
        (&[], &[]),
        &[],
        false,
    )
}

/// 比出各章的级别、全书的档，和每条旧结论的去留。
///
/// - `largest_returns`：各章自上次更新以来单次返稿带来的最大改动字数（[`counted_change`](crate::counted_change)）。
/// - `facts`：旧结论依据的事实表，和现在的事实表。
/// - `reread`：编辑主动选了重新通读。
#[allow(clippy::too_many_arguments)]
pub fn assess(
    baselines: &Baselines,
    current: &[Chapter],
    lexicon: &Lexicon,
    harmless: &[Harmless],
    largest_returns: &BTreeMap<ChapterId, usize>,
    facts: (&[Fact], &[Fact]),
    conclusions: &[Conclusion],
    reread: bool,
) -> Report {
    let inputs = Inputs {
        chapter_read: baselines.chapter_read,
        current,
        lexicon,
        harmless,
        largest_returns,
        conclusions,
        compared: RefCell::default(),
    };
    let mut entries = inputs.view(baselines.updated);
    let again = (baselines.book_read != baselines.updated).then(|| {
        let read = paragraphs(baselines.book_read);
        compare(&read, &paragraphs(current), lexicon, harmless)
    });
    let since_read = again.as_ref().unwrap_or(&entries.delta);
    let redo = reread || inputs.major(since_read, baselines.book_read);
    // 全书层和全书判断各和自己的起点比；起点相同的不比第二遍。
    let layer = (baselines.layer_updated != baselines.updated)
        .then(|| inputs.view(baselines.layer_updated));
    let judgment = (baselines.judgment_updated != baselines.updated)
        .then(|| inputs.view(baselines.judgment_updated));
    let layer = layer.as_ref().unwrap_or(&entries);
    let judgment = judgment.as_ref().unwrap_or(&entries);

    let state = State {
        redo,
        facts: facts.1.iter().map(Fact::content).collect(),
        people: changed_people(facts.0, facts.1),
        found: found(conclusions, current),
    };
    let judged = conclusions
        .iter()
        .map(|one| match one.kind {
            ConclusionKind::ChapterEntry | ConclusionKind::Finding => state.judge(&entries, one),
            ConclusionKind::BookLayer => state.judge(layer, one),
            ConclusionKind::Judgment => state.judge(judgment, one),
        })
        .collect();
    let verdict = state.verdict(judgment);
    Report {
        chapters: std::mem::take(&mut entries.chapters),
        removed: entries.removed.into_iter().collect(),
        verdict,
        conclusions: judged,
    }
}

/// 和哪个起点比都要用的东西。
struct Inputs<'a, 's, 't> {
    chapter_read: &'s [Chapter<'t>],
    current: &'a [Chapter<'a>],
    lexicon: &'a Lexicon,
    harmless: &'a [Harmless],
    largest_returns: &'a BTreeMap<ChapterId, usize>,
    conclusions: &'a [Conclusion],
    /// 现稿的每一章和哪几稿比过、比出什么。
    compared: RefCell<BTreeMap<ChapterId, Compared<'s, 't>>>,
}

type Compared<'s, 't> = Vec<(&'s Chapter<'t>, Rc<Delta>)>;

/// 现稿和一个起点比出来的结果。
struct View {
    /// 现稿的每一章，按现稿先后。
    chapters: Vec<ChapterGrade>,
    /// 起点稿里每一段在哪一章。
    home: BTreeMap<ParagraphId, ChapterId>,
    removed: Vec<ChapterId>,
    order: BTreeMap<ChapterId, ChapterOrder>,
    list_changed: bool,
    text_changed: bool,
    /// 整本比一次：挪到别的章而没改字的段，不算依据变了。
    delta: Delta,
}

impl<'s, 't> Inputs<'_, 's, 't> {
    /// 一章从旧稿到现稿的净改动。几个起点常是同一稿，文字一样的不比第二遍。
    fn delta(&self, old: &'s Chapter<'t>, new: &Chapter) -> Rc<Delta> {
        let mut compared = self.compared.borrow_mut();
        let compared = compared.entry(new.id).or_default();
        let same = compared
            .iter()
            .find(|(one, _)| one.paragraphs == old.paragraphs);
        if let Some((_, delta)) = same {
            return Rc::clone(delta);
        }
        let (lexicon, harmless) = (self.lexicon, self.harmless);
        let delta = Rc::new(compare(&old.paragraphs, &new.paragraphs, lexicon, harmless));
        compared.push((old, Rc::clone(&delta)));
        delta
    }

    fn view(&self, base: &'s [Chapter<'t>]) -> View {
        let Self {
            chapter_read,
            current,
            lexicon,
            harmless,
            largest_returns,
            conclusions,
            ..
        } = *self;
        let (updated, read) = (by_id(base), by_id(chapter_read));
        let sides = Sides::new(chapter_read, current);
        let whole = compare(&paragraphs(base), &paragraphs(current), lexicon, harmless);
        let cited: BTreeSet<ParagraphId> = conclusions
            .iter()
            .flat_map(|one| &one.paragraphs)
            .copied()
            .filter(|id| whole.old.contains(id))
            .collect();

        let order = moved(base, current);
        let chapters: Vec<ChapterGrade> = current
            .iter()
            .map(|chapter| {
                let id = chapter.id;
                let moved = order.contains_key(&id);
                let (Some(before), Some(full)) = (updated.get(&id), read.get(&id)) else {
                    return ChapterGrade {
                        chapter: id,
                        level: Level::Rewritten,
                        moved,
                        unchecked: chapter.paragraphs.iter().map(|one| one.id).collect(),
                    };
                };
                let delta = self.delta(before, chapter);
                let level = if sides.split_or_merged(full, chapter)
                    || rewritten(full, chapter, &self.delta(full, chapter))
                {
                    Level::Rewritten
                } else {
                    let cited = before.paragraphs.iter().any(|one| cited.contains(&one.id));
                    let returned = largest_returns.get(&id).copied().unwrap_or(0);
                    if delta.untouched() && !cited {
                        Level::Untouched
                    } else if !cited && minor(&delta, returned) {
                        Level::Minor
                    } else {
                        Level::Changed
                    }
                };
                ChapterGrade {
                    chapter: id,
                    level,
                    moved,
                    unchecked: delta.new.iter().copied().collect(),
                }
            })
            .collect();
        let removed: Vec<ChapterId> = base
            .iter()
            .map(|one| one.id)
            .filter(|id| !sides.now.contains_key(id))
            .collect();
        let added = current.iter().any(|one| !updated.contains_key(&one.id));
        View {
            list_changed: added || !removed.is_empty() || !order.is_empty(),
            text_changed: added
                || !removed.is_empty()
                || chapters.iter().any(|one| one.level != Level::Untouched),
            chapters,
            home: owners(base),
            removed,
            order,
            delta: whole,
        }
    }

    /// 自上次通读以来是不是大改。`whole` 是整本从那时到现在的净改动。
    fn major(&self, whole: &Delta, read: &'s [Chapter<'t>]) -> bool {
        if whole.counted * 100 > MAJOR_PERCENT * whole.total {
            return true;
        }
        let (before, sides) = (by_id(read), Sides::new(read, self.current));
        let after = &sides.now;
        let deleted = before.keys().filter(|id| !after.contains_key(id)).count();
        let new_or_rewritten = self
            .current
            .iter()
            .filter(|chapter| {
                before.get(&chapter.id).is_none_or(|old| {
                    sides.split_or_merged(old, chapter)
                        || rewritten(old, chapter, &self.delta(old, chapter))
                })
            })
            .count();
        (deleted + new_or_rewritten) * 100 > MAJOR_CHAPTERS_PERCENT * read.len()
    }
}

struct State {
    /// 自上次通读以来大改了，或编辑要重新通读。
    redo: bool,
    facts: BTreeSet<crate::FactContent>,
    people: BTreeSet<String>,
    found: BTreeSet<String>,
}

impl State {
    fn verdict(&self, view: &View) -> BookVerdict {
        if self.redo {
            BookVerdict::Redo
        } else if !view.list_changed && view.chapters.iter().all(|one| one.level <= Level::Minor) {
            BookVerdict::Keep
        } else {
            BookVerdict::Update
        }
    }

    fn judge(&self, view: &View, one: &Conclusion) -> Judged {
        let mut chapters: BTreeSet<ChapterId> = one.chapters.iter().copied().collect();
        chapters.extend(one.paragraphs.iter().filter_map(|id| view.home.get(id)));
        let mut fate = Fate::Keep;
        let mut reasons = BTreeSet::new();
        let mut mark = |to: Fate, reason: Reason| {
            fate = fate.max(to);
            reasons.insert(reason);
        };

        if one.paragraphs.iter().any(|id| view.delta.old.contains(id)) {
            mark(Fate::Update, Reason::CitedChanged);
        }
        if one.facts.iter().any(|fact| !self.facts.contains(fact))
            || one.people.iter().any(|name| self.people.contains(name))
        {
            mark(Fate::Update, Reason::FactChanged);
        }
        if one
            .not_found
            .iter()
            .any(|term| self.found.contains(&folded(term)))
        {
            mark(Fate::Update, Reason::NowFound);
        }

        match one.kind {
            ConclusionKind::ChapterEntry | ConclusionKind::Finding => {
                for chapter in &chapters {
                    if view.removed.contains(chapter) {
                        mark(Fate::Redo, Reason::ChapterRemoved);
                        continue;
                    }
                    let grade = view.chapters.iter().find(|one| one.chapter == *chapter);
                    match grade.map(|one| one.level) {
                        Some(Level::Rewritten) => mark(Fate::Redo, Reason::ChapterRewritten),
                        // 发现指着段落的，只看那几段改了没有。
                        Some(Level::Changed)
                            if one.kind == ConclusionKind::ChapterEntry
                                || one.paragraphs.is_empty() =>
                        {
                            mark(Fate::Update, Reason::ChapterChanged);
                        }
                        _ => {}
                    }
                }
            }
            ConclusionKind::BookLayer | ConclusionKind::Judgment => {
                if self.redo {
                    mark(Fate::Redo, Reason::MajorRevision);
                }
                // 章的增删和先后变化本身就是改动，一个字没改也一样（FR-REV-086）。
                if view.list_changed {
                    mark(Fate::Update, Reason::ChapterList);
                }
                if chapters.iter().any(|id| view.removed.contains(id)) {
                    mark(Fate::Update, Reason::ChapterRemoved);
                }
                // 全书判断还要看改动段落本身；事实表和全书层只认变了的事实。
                if one.kind == ConclusionKind::Judgment
                    && self.verdict(view) == BookVerdict::Update
                    && view.text_changed
                {
                    mark(Fate::Update, Reason::TextChanged);
                }
            }
        }

        // 全书层的结论带上全部挪过的章；章一级的只有涉及先后次序的才带。
        let whole_book = matches!(
            one.kind,
            ConclusionKind::BookLayer | ConclusionKind::Judgment
        );
        let involved = |at: &&ChapterOrder| {
            whole_book || one.ordered && (chapters.is_empty() || chapters.contains(&at.chapter))
        };
        let order: Vec<ChapterOrder> = view.order.values().filter(involved).copied().collect();
        if !order.is_empty() {
            mark(Fate::Update, Reason::OrderChanged);
        }
        Judged {
            key: one.key,
            fate,
            reasons,
            order,
        }
    }
}

/// 上次读过的稿和现稿的章对章。
struct Sides<'s, 't> {
    read: BTreeMap<ChapterId, &'s Chapter<'t>>,
    now: BTreeMap<ChapterId, &'s Chapter<'t>>,
    /// 段落原来在哪一章、现在在哪一章。
    came_from: BTreeMap<ParagraphId, ChapterId>,
    goes_to: BTreeMap<ParagraphId, ChapterId>,
}

impl<'s, 't> Sides<'s, 't> {
    fn new(read: &'s [Chapter<'t>], now: &'s [Chapter<'t>]) -> Self {
        Self {
            read: by_id(read),
            now: by_id(now),
            came_from: owners(read),
            goes_to: owners(now),
        }
    }

    /// 这一章有段落分出去成了新章，或者别的章并了进来。没有字的段归谁都不算。
    fn split_or_merged(&self, read: &Chapter, now: &Chapter) -> bool {
        fn worded<'c>(chapter: &'c Chapter) -> impl Iterator<Item = &'c Paragraph<'c>> {
            chapter.paragraphs.iter().filter(|one| has_words(one.text))
        }
        let split = worded(read).any(|one| {
            self.goes_to
                .get(&one.id)
                .is_some_and(|to| !self.read.contains_key(to))
        });
        let merged = worded(now).any(|one| {
            self.came_from
                .get(&one.id)
                .is_some_and(|from| !self.now.contains_key(from))
        });
        split || merged
    }
}

fn by_id<'s, 't>(book: &'s [Chapter<'t>]) -> BTreeMap<ChapterId, &'s Chapter<'t>> {
    book.iter().map(|one| (one.id, one)).collect()
}

fn paragraphs<'t>(book: &[Chapter<'t>]) -> Vec<Paragraph<'t>> {
    book.iter()
        .flat_map(|one| one.paragraphs.iter().copied())
        .collect()
}

fn owners(book: &[Chapter]) -> BTreeMap<ParagraphId, ChapterId> {
    book.iter()
        .flat_map(|chapter| chapter.paragraphs.iter().map(|one| (one.id, chapter.id)))
        .collect()
}

/// 两稿都有的章里，和别的章换了先后的。
fn moved(old: &[Chapter], new: &[Chapter]) -> BTreeMap<ChapterId, ChapterOrder> {
    let places: BTreeMap<ChapterId, u32> = (1..).zip(new).map(|(at, one)| (one.id, at)).collect();
    let both: Vec<ChapterOrder> = (1..)
        .zip(old)
        .filter_map(|(before, one)| {
            places.get(&one.id).map(|&after| ChapterOrder {
                chapter: one.id,
                before,
                after,
            })
        })
        .collect();
    let mut found = BTreeMap::new();
    for (at, first) in both.iter().enumerate() {
        for second in &both[at + 1..] {
            if first.after > second.after {
                found.insert(first.chapter, *first);
                found.insert(second.chapter, *second);
            }
        }
    }
    found
}

fn minor(delta: &Delta, largest_return: usize) -> bool {
    !delta.keyword
        && !delta.reshaped
        && delta.counted * 100 <= MINOR_PERCENT * delta.total
        && largest_return * 100 <= MINOR_RETURN_PERCENT * delta.total
        && delta.largest <= MINOR_PARAGRAPH_CHARS
}

fn rewritten(read: &Chapter, now: &Chapter, delta: &Delta) -> bool {
    read.level != now.level
        || delta.counted * 100 > REWRITE_PERCENT * delta.total
        || delta.added_removed * 100 > REWRITE_PARAGRAPHS_PERCENT * delta.paragraphs
}

/// 事实有增删改的那些人。
fn changed_people(old: &[Fact], new: &[Fact]) -> BTreeSet<String> {
    let set = |all: &[Fact]| all.iter().map(Fact::content).collect::<BTreeSet<_>>();
    let (old, new) = (set(old), set(new));
    old.symmetric_difference(&new)
        .map(|fact| fact.subject.clone())
        .collect()
}

/// 当时没搜到的词里，现稿里有了的（全角换成半角）。所有的词一遍找完。
fn found(conclusions: &[Conclusion], current: &[Chapter]) -> BTreeSet<String> {
    let terms: BTreeSet<String> = conclusions
        .iter()
        .flat_map(|one| &one.not_found)
        .map(|term| folded(term))
        .collect();
    if terms.is_empty() {
        return BTreeSet::new();
    }
    let search = Lexicon::new(&terms);
    let mut found = BTreeSet::new();
    for paragraph in current.iter().flat_map(|one| &one.paragraphs) {
        let text = folded(paragraph.text);
        for range in search.names(&text) {
            if let Ok(hit) = range.slice(&text) {
                found.insert(hit.to_owned());
            }
        }
    }
    found
}
