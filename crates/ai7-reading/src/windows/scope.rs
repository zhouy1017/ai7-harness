//! 五种审阅范围各要做哪些章、哪几段、哪些书级步骤。续审是 [`remaining`]，其余四种是 [`work`]。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    ops::{
        findings::{CoverageGap, CoverageStage, CoverageState, GapNext},
        review::ReviewRange,
    },
    position::Position,
    work::order::{GapWhy, Span},
};

use super::{
    Block, Window,
    effort::{self, Step},
};

/// 改动分级，由档案那边判好传进来。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Grade {
    /// 甲：无改动。
    Unchanged,
    /// 乙：小改。
    Minor,
    /// 丙：内容有变。
    Changed,
    /// 丁：重写。
    Rewritten,
}

/// 这一稿改了什么。
#[derive(Debug, Clone, Default)]
pub struct Changes<'a> {
    /// 改过、新加的段。
    pub paragraphs: &'a [ParagraphId],
    /// 受改动牵连、要一并核对的段。
    pub pulled: &'a [ParagraphId],
    /// 只删了段的地方，挨着删掉处的前后两段。
    pub beside_removed: &'a [ParagraphId],
    pub grades: &'a [(Option<ChapterId>, Grade)],
    /// 章有增删或者先后变了。
    pub restructured: bool,
}

/// 定范围要看的东西。
#[derive(Debug, Clone, Default)]
pub struct Scope<'a> {
    /// 现在的块表，按稿件先后。
    pub blocks: &'a [Block],
    /// 现在的各章，按稿件先后。
    pub chapters: &'a [Option<ChapterId>],
    /// 改动和分级。甲、乙级说明这一章读过；没有分级的当作没读过。
    pub changes: Changes<'a>,
    pub gaps: &'a [CoverageGap],
    /// 底账事实变了的章，章号为空的是第一章以前的内容。补查通读缺口时，读之前还不知道：
    /// 补读完以后，把同一份缺口连同这几章再算一次，书级步骤才出得来。
    pub facts_changed: &'a [Option<ChapterId>],
    /// 编辑选了重新通读。大改不自动重读。
    pub reread_book: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ReadingMode {
    /// 整章读。
    Full,
    /// 按改动更新章条目，不发没改的正文。
    Update,
}

/// 通读清单上的一项。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reading {
    pub chapter: Option<ChapterId>,
    pub mode: ReadingMode,
    /// 整章读时只读这几处（缺的窗口）。空的是整章。
    pub own: Vec<Position>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum BookStep {
    /// 跨卷疑点。通读只分了一个窗口的书没有卷间的事，调用方跳过。
    CrossCheck,
    /// 汇总和回读核对。
    Reconcile,
    /// 审稿报告。
    Report,
}

/// 全书有变动时要做的书级步骤。
const BOOK_STEPS: [BookStep; 3] = [BookStep::CrossCheck, BookStep::Reconcile, BookStep::Report];

/// 要做的事。没点到的不出现。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Work {
    /// 要细查的块，用各块负责的第一片认（[`Block::key`]）。
    pub blocks: Vec<Position>,
    pub reading: Vec<Reading>,
    /// 读过、这次沿用、不要求再读的章。
    pub kept: Vec<Option<ChapterId>>,
    /// 要重跑本地规则、本地候选复审的章。
    pub local_check: Vec<Option<ChapterId>>,
    pub recheck: Vec<Option<ChapterId>>,
    pub steps: Vec<BookStep>,
    /// 低把握的，再核一次的地方。不混在 `blocks` 里：那一块按结果键会被判成做过。
    pub second_look: Vec<CoverageGap>,
    /// 在现在的稿件里认不全的缺口：缺口的头尾有一处没有了。退得到整章的照样补，可原来那一段
    /// 可能已经分到别的章里，说不准盖全了，所以仍要交给编辑。
    pub unmatched: Vec<CoverageGap>,
    /// 点名要查、现在已经没有的章。
    pub missing_chapters: Vec<ChapterId>,
    /// 里面有结果不明、或者从备份恢复时没做完的缺口要重发：先让编辑确认，可能重复计费。
    pub confirm_unknown: bool,
}

/// 确认框要写的章数。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ChapterCounts {
    /// 按改动更新。
    pub updated: usize,
    /// 整章读。
    pub reread: usize,
    /// 沿用。
    pub kept: usize,
}

impl Work {
    /// 没有要做的。沿用的章、认不出的缺口和没有了的章不算要做的。
    pub fn is_empty(&self) -> bool {
        self.blocks.is_empty()
            && self.reading.is_empty()
            && self.local_check.is_empty()
            && self.recheck.is_empty()
            && self.steps.is_empty()
            && self.second_look.is_empty()
    }

    pub fn counts(&self) -> ChapterCounts {
        let of = |mode| {
            self.reading
                .iter()
                .filter(|one| one.mode == mode)
                .map(|one| one.chapter)
                .collect::<BTreeSet<_>>()
                .len()
        };
        ChapterCounts {
            updated: of(ReadingMode::Update),
            reread: of(ReadingMode::Full),
            kept: self.kept.len(),
        }
    }
}

/// 分好窗口以后，把整章读的项换成一窗里的一章一项，续审按窗口记账。
/// `windows` 是用同一份清单分出来的（[`plan_reading`](super::plan_reading)）。同一章的几项在那里
/// 并在一起分窗，这里也只展开一次。
pub fn by_window(reading: &[Reading], windows: &[Window]) -> Vec<Reading> {
    let mut out = Vec::new();
    let mut listed = BTreeSet::new();
    for one in reading {
        match one.mode {
            ReadingMode::Update => out.push(one.clone()),
            ReadingMode::Full if !listed.insert(one.chapter) => {}
            ReadingMode::Full => out.extend(
                windows
                    .iter()
                    .flat_map(|window| &window.parts)
                    .filter(|part| part.chapter == one.chapter)
                    .map(|part| Reading {
                        chapter: one.chapter,
                        mode: ReadingMode::Full,
                        own: part.own.clone(),
                    }),
            ),
        }
    }
    out
}

pub fn work(range: &ReviewRange, scope: &Scope<'_>) -> Work {
    match range {
        ReviewRange::Book {} => {
            let (reading, kept) = read_graded(scope.chapters, scope);
            Work {
                blocks: keys(scope.blocks, |_| true),
                reading,
                kept,
                local_check: scope.chapters.to_vec(),
                recheck: scope.chapters.to_vec(),
                steps: BOOK_STEPS.to_vec(),
                ..Work::default()
            }
        }
        ReviewRange::Chapters { chapters } => selected(chapters, scope),
        ReviewRange::Changes {} => changed(scope),
        ReviewRange::Gaps { chapters, states } => gaps(chapters, states, scope),
    }
}

/// 续审分成三份。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Resume {
    /// 现在能做的。
    pub todo: Work,
    /// 等着结果不明的那一项有了着落才能做的。
    pub waiting: Work,
    /// 结果不明的，不重发；编辑确认可能重复计费以后才另外重发。
    pub held: Work,
}

/// 续审：原来那个任务要做的，减去做完的；里面结果不明的另放，不当作没做过。一项既做完又不明的算做完。
///
/// `planned`、`done`、`unknown` 里的通读项要是同一份切法（[`by_window`]）。结果不明的那一窗以后的窗
/// 先不读，汇总和报告也等着。
pub fn remaining(planned: &Work, done: &Work, unknown: &Work) -> Resume {
    let (blocks, held_blocks) = split(&planned.blocks, &done.blocks, &unknown.blocks);
    let (local_check, held_local) = split(
        &planned.local_check,
        &done.local_check,
        &unknown.local_check,
    );
    let (recheck, held_recheck) = split(&planned.recheck, &done.recheck, &unknown.recheck);
    let (second_look, held_second) = split(
        &planned.second_look,
        &done.second_look,
        &unknown.second_look,
    );
    let (mut reading, mut later_reading, mut held_reading) = (Vec::new(), Vec::new(), Vec::new());
    for one in planned
        .reading
        .iter()
        .filter(|one| !done.reading.contains(one))
    {
        if unknown.reading.contains(one) {
            held_reading.push(one.clone());
        } else if held_reading.is_empty() {
            reading.push(one.clone());
        } else {
            later_reading.push(one.clone());
        }
    }
    let (mut steps, mut later_steps, mut held_steps) = (Vec::new(), Vec::new(), Vec::new());
    for &one in planned.steps.iter().filter(|one| !done.steps.contains(one)) {
        if unknown.steps.contains(&one) {
            held_steps.push(one);
        } else if held_reading.is_empty() && held_steps.is_empty() {
            steps.push(one);
        } else {
            later_steps.push(one);
        }
    }
    let mut todo = Work {
        blocks,
        reading,
        local_check,
        recheck,
        steps,
        second_look,
        ..Work::default()
    };
    todo.confirm_unknown = planned.confirm_unknown && !todo.is_empty();
    let waiting = Work {
        reading: later_reading,
        steps: later_steps,
        ..Work::default()
    };
    let mut held = Work {
        blocks: held_blocks,
        reading: held_reading,
        local_check: held_local,
        recheck: held_recheck,
        steps: held_steps,
        second_look: held_second,
        ..Work::default()
    };
    held.confirm_unknown = !held.is_empty();
    Resume {
        todo,
        waiting,
        held,
    }
}

/// 没做完的分成两份：(能接着做的, 结果不明的)。
fn split<T: Clone + PartialEq>(planned: &[T], done: &[T], unknown: &[T]) -> (Vec<T>, Vec<T>) {
    planned
        .iter()
        .filter(|one| !done.contains(one))
        .cloned()
        .partition(|one| !unknown.contains(one))
}

fn keys(blocks: &[Block], wanted: impl Fn(&Block) -> bool) -> Vec<Position> {
    blocks
        .iter()
        .filter(|block| block.chars > 0 && wanted(block))
        .filter_map(Block::key)
        .collect()
}

/// 有字的章。一个字也没有的不列进要读的，不然续审永远做不完。
fn written(blocks: &[Block]) -> BTreeSet<Option<ChapterId>> {
    blocks
        .iter()
        .filter(|block| block.chars > 0)
        .map(|block| block.chapter)
        .collect()
}

fn whole(chapter: Option<ChapterId>, mode: ReadingMode) -> Reading {
    Reading {
        chapter,
        mode,
        own: Vec::new(),
    }
}

/// 一章按分级怎么读；空的是读过、沿用。
fn mode_of(grade: Option<Grade>, reread: bool) -> Option<ReadingMode> {
    match grade {
        _ if reread => Some(ReadingMode::Full),
        None | Some(Grade::Rewritten) => Some(ReadingMode::Full),
        Some(Grade::Changed) => Some(ReadingMode::Update),
        Some(Grade::Unchanged | Grade::Minor) => None,
    }
}

/// 全书、所选章：(要读的, 沿用的)。
fn read_graded(
    chapters: &[Option<ChapterId>],
    scope: &Scope<'_>,
) -> (Vec<Reading>, Vec<Option<ChapterId>>) {
    let grades: BTreeMap<_, _> = scope.changes.grades.iter().copied().collect();
    let written = written(scope.blocks);
    let (mut reading, mut kept) = (Vec::new(), Vec::new());
    for &chapter in chapters.iter().filter(|one| written.contains(one)) {
        match mode_of(grades.get(&chapter).copied(), scope.reread_book) {
            Some(mode) => reading.push(whole(chapter, mode)),
            None => kept.push(chapter),
        }
    }
    (reading, kept)
}

/// 点名要查、现在没有的章。
fn gone(chosen: &[ChapterId], scope: &Scope<'_>) -> Vec<ChapterId> {
    chosen
        .iter()
        .copied()
        .filter(|&one| !scope.chapters.contains(&Some(one)))
        .collect()
}

fn selected(chosen: &[ChapterId], scope: &Scope<'_>) -> Work {
    let wanted = |chapter: Option<ChapterId>| chapter.is_some_and(|one| chosen.contains(&one));
    let chapters: Vec<_> = scope
        .chapters
        .iter()
        .copied()
        .filter(|&one| wanted(one))
        .collect();
    let moved = scope.facts_changed.iter().any(|&one| wanted(one));
    let (reading, kept) = read_graded(&chapters, scope);
    Work {
        blocks: keys(scope.blocks, |block| wanted(block.chapter)),
        reading,
        kept,
        local_check: chapters.clone(),
        recheck: chapters,
        steps: if moved {
            vec![BookStep::CrossCheck, BookStep::Reconcile]
        } else {
            Vec::new()
        },
        missing_chapters: gone(chosen, scope),
        ..Work::default()
    }
}

fn changed(scope: &Scope<'_>) -> Work {
    let changes = &scope.changes;
    let touched: BTreeSet<ParagraphId> = changes
        .paragraphs
        .iter()
        .chain(changes.pulled)
        .chain(changes.beside_removed)
        .copied()
        .collect();
    let grades: BTreeMap<_, _> = changes.grades.iter().copied().collect();
    let written = written(scope.blocks);
    let (mut reading, mut kept) = (Vec::new(), Vec::new());
    for &chapter in scope.chapters.iter().filter(|one| written.contains(one)) {
        let grade = grades.get(&chapter).copied();
        // 只审改动不去读没有分级的章：新增的章分级是丁。
        if grade.is_none() && !scope.reread_book {
            continue;
        }
        match mode_of(grade, scope.reread_book) {
            Some(mode) => reading.push(whole(chapter, mode)),
            None => kept.push(chapter),
        }
    }
    let hit = |block: &Block| {
        block
            .own
            .iter()
            .any(|one| touched.contains(&one.at.paragraph))
    };
    // 改过的章：分级不是甲，或者里面有改到、牵连到的段。
    let altered: Vec<_> = scope
        .chapters
        .iter()
        .copied()
        .filter(|chapter| {
            grades
                .get(chapter)
                .is_some_and(|&grade| grade > Grade::Unchanged)
                || scope
                    .blocks
                    .iter()
                    .any(|block| block.chapter == *chapter && hit(block))
        })
        .collect();
    let book = scope.reread_book
        || changes.restructured
        || grades.values().any(|&grade| grade >= Grade::Changed);
    Work {
        // 丁级的章重查这一章，整章的块都列出来。
        blocks: keys(scope.blocks, |block| {
            grades.get(&block.chapter) == Some(&Grade::Rewritten) || hit(block)
        }),
        reading,
        kept,
        local_check: altered.clone(),
        recheck: altered,
        steps: if book {
            BOOK_STEPS.to_vec()
        } else {
            Vec::new()
        },
        ..Work::default()
    }
}

/// 现在稿件里的各片，按先后排好，缺口换成段序号以后在这里找。
struct Pieces {
    order: BTreeMap<ParagraphId, usize>,
    /// 按段序号：段号和它现在在哪一章。
    paragraphs: Vec<(ParagraphId, Option<ChapterId>)>,
    /// (第几段, 起, 止, 第几块)。
    all: Vec<(usize, u32, u32, usize)>,
    by_chapter: BTreeMap<Option<ChapterId>, Vec<usize>>,
}

impl Pieces {
    fn new(blocks: &[Block]) -> Self {
        let mut pieces = Self {
            order: BTreeMap::new(),
            paragraphs: Vec::new(),
            all: Vec::new(),
            by_chapter: BTreeMap::new(),
        };
        for (number, block) in blocks.iter().enumerate() {
            for owned in &block.own {
                let paragraph = *pieces.order.entry(owned.at.paragraph).or_insert_with(|| {
                    pieces.paragraphs.push((owned.at.paragraph, block.chapter));
                    pieces.paragraphs.len() - 1
                });
                pieces
                    .by_chapter
                    .entry(block.chapter)
                    .or_default()
                    .push(pieces.all.len());
                pieces
                    .all
                    .push((paragraph, owned.at.start, owned.at.end, number));
            }
        }
        pieces
    }

    /// 这一段现在在哪一章；稿子里没有了的没有。
    fn home(&self, paragraph: ParagraphId) -> Option<Option<ChapterId>> {
        self.order
            .get(&paragraph)
            .map(|&number| self.paragraphs[number].1)
    }

    /// 缺口的一处碰到哪几片。头一段或末一段现在没有了、或者一片也碰不到的没有。
    fn touched(&self, span: &Span) -> Option<Vec<(usize, u32, u32)>> {
        let from = (*self.order.get(&span.from.paragraph)?, span.from.offset);
        let to = (*self.order.get(&span.to.paragraph)?, span.to.offset);
        let first = self
            .all
            .partition_point(|&(paragraph, _, end, _)| (paragraph, end) <= from);
        let found: Vec<_> = self.all[first..]
            .iter()
            .enumerate()
            .take_while(|&(_, &(paragraph, start, ..))| {
                effort::note(Step::GapPiece, 1);
                (paragraph, start) < to
            })
            .map(|(at, &(paragraph, start, end, _))| {
                let start = if paragraph == from.0 {
                    start.max(from.1)
                } else {
                    start
                };
                let end = if paragraph == to.0 {
                    end.min(to.1)
                } else {
                    end
                };
                (first + at, start, end)
            })
            .collect();
        (!found.is_empty()).then_some(found)
    }
}

/// 缺口指的地方。
struct Aim {
    /// (第几片, 起, 止)。
    hit: Vec<(usize, u32, u32)>,
    /// 有一处认不出了，退回整章。
    lost: bool,
    /// 要整章。
    whole: bool,
    /// 要整章时是哪几章：缺口原来记的那一章，加上认不出的那一处里还在的那一头现在所在的章。
    chapters: BTreeSet<Option<ChapterId>>,
}

fn aim(gap: &CoverageGap, pieces: &Pieces) -> Aim {
    let mut hit = Vec::new();
    let mut lost = false;
    let mut chapters = BTreeSet::new();
    for span in &gap.spans {
        match pieces.touched(span) {
            Some(found) => hit.extend(found),
            None => {
                lost = true;
                let ends = [span.from.paragraph, span.to.paragraph];
                chapters.extend(ends.into_iter().filter_map(|one| pieces.home(one)));
            }
        }
    }
    let whole = gap.spans.is_empty() || lost;
    if whole {
        chapters.insert(gap.chapter);
        for chapter in &chapters {
            for &at in pieces.by_chapter.get(chapter).into_iter().flatten() {
                let (_, start, end, _) = pieces.all[at];
                hit.push((at, start, end));
            }
        }
    }
    Aim {
        hit,
        lost,
        whole,
        chapters,
    }
}

/// 一章的通读缺口要做什么。
#[derive(Default)]
struct Want {
    /// 按改动更新章条目。
    update: bool,
    /// 整章读；有了它，别的两样都不用了。
    whole: bool,
    /// 要读的几处：第几片 -> (起, 止)。
    parts: BTreeMap<usize, (u32, u32)>,
}

/// 这几种状态的通读缺口，说明这一章从前读过。
fn read_before(state: CoverageState) -> bool {
    matches!(
        state,
        CoverageState::MinorKept | CoverageState::Changed | CoverageState::KeptUnchecked
    )
}

fn gaps(chosen: &[ChapterId], states: &[CoverageState], scope: &Scope<'_>) -> Work {
    let pieces = Pieces::new(scope.blocks);
    let grades: BTreeMap<_, _> = scope.changes.grades.iter().copied().collect();
    let written = written(scope.blocks);
    let exists: BTreeSet<Option<ChapterId>> = scope
        .chapters
        .iter()
        .copied()
        .chain(pieces.by_chapter.keys().copied())
        .collect();
    let mut blocks = BTreeSet::new();
    let mut wants: BTreeMap<Option<ChapterId>, Want> = BTreeMap::new();
    let mut kept = BTreeSet::new();
    let mut local = BTreeSet::new();
    let mut recheck = BTreeSet::new();
    let mut steps = BTreeSet::new();
    let mut work = Work {
        missing_chapters: gone(chosen, scope),
        ..Work::default()
    };
    for gap in scope.gaps {
        // 模型已经查完、只是一条发现没定住位置的，重发补不上，留给编辑自己看、自己定位。
        if matches!(gap.next, GapNext::Place | GapNext::SeeFinding) {
            continue;
        }
        let named = chosen.is_empty() || gap.chapter.is_some_and(|one| chosen.contains(&one));
        if !named || !(states.is_empty() || states.contains(&gap.state)) {
            continue;
        }
        let there = exists.contains(&gap.chapter);
        // 这个缺口有没有带来要发给模型的东西。
        let mut sends = false;
        let mut found = true;
        // 缺口的头尾有一处没有了。
        let mut lost = false;
        if gap.next == GapNext::FillLow {
            let aim = aim(gap, &pieces);
            lost = aim.lost;
            if lost {
                // 整章再核一次，可能不止一章。
                for &chapter in aim.chapters.iter().filter(|one| exists.contains(one)) {
                    work.second_look.push(CoverageGap {
                        chapter,
                        spans: Vec::new(),
                        ..gap.clone()
                    });
                    sends = true;
                }
            } else if !there && gap.spans.is_empty() {
                found = false;
            } else {
                work.second_look.push(gap.clone());
                sends = true;
            }
        } else {
            match gap.stage {
                CoverageStage::LocalCheck if there => {
                    local.insert(gap.chapter);
                }
                CoverageStage::Recheck if there => {
                    recheck.insert(gap.chapter);
                    sends = true;
                }
                CoverageStage::LocalCheck | CoverageStage::Recheck => found = false,
                CoverageStage::CrossCheck => {
                    steps.insert(BookStep::CrossCheck);
                    sends = true;
                }
                CoverageStage::Reconcile => {
                    steps.insert(BookStep::Reconcile);
                    sends = true;
                }
                CoverageStage::CloseCheck => {
                    let aim = aim(gap, &pieces);
                    lost = aim.lost;
                    let mut any = false;
                    for (at, ..) in aim.hit {
                        let number = pieces.all[at].3;
                        if scope.blocks[number].chars > 0 {
                            blocks.insert(number);
                            any = true;
                        }
                    }
                    sends = any;
                    found = any || there;
                }
                CoverageStage::Read => {
                    let aim = aim(gap, &pieces);
                    lost = aim.lost;
                    let mut chapters: BTreeMap<Option<ChapterId>, Vec<(usize, u32, u32)>> =
                        BTreeMap::new();
                    for one in aim.hit {
                        let chapter = scope.blocks[pieces.all[one.0].3].chapter;
                        chapters.entry(chapter).or_default().push(one);
                    }
                    let mut any = false;
                    for (chapter, hit) in chapters {
                        if !written.contains(&chapter) {
                            continue;
                        }
                        any = true;
                        let grade = grades.get(&chapter).copied();
                        let mode = match mode_of(grade, scope.reread_book) {
                            // 读过而且没什么变的沿用；缺口说明没读过的，照样补。
                            None if read_before(gap.state) => {
                                kept.insert(chapter);
                                continue;
                            }
                            None => ReadingMode::Full,
                            Some(mode) => mode,
                        };
                        sends = true;
                        // 重写的章和编辑选了重新通读的，读过的窗口也作废。
                        let whole =
                            aim.whole || scope.reread_book || grade == Some(Grade::Rewritten);
                        let want = wants.entry(chapter).or_default();
                        let places = match mode {
                            ReadingMode::Full => true,
                            // 内容有变而缺口说明有地方从没读过：按改动更新之外，缺的照样读。
                            ReadingMode::Update => {
                                want.update = true;
                                !read_before(gap.state) && !gap.spans.is_empty()
                            }
                        };
                        if places && whole {
                            want.whole = true;
                        } else if places {
                            for (at, start, end) in hit {
                                let held = want.parts.entry(at).or_insert((start, end));
                                *held = (held.0.min(start), held.1.max(end));
                            }
                        }
                    }
                    found = any || there;
                }
            }
        }
        if lost || !found {
            work.unmatched.push(gap.clone());
        }
        work.confirm_unknown |= sends
            && (gap.state == CoverageState::Unknown
                || matches!(gap.why, Some(GapWhy::Restored {})));
    }
    let in_order = |wanted: &BTreeSet<Option<ChapterId>>| -> Vec<Option<ChapterId>> {
        scope
            .chapters
            .iter()
            .copied()
            .filter(|one| wanted.contains(one))
            .collect()
    };
    // 补读的章底账变了，跨卷疑点和汇总跟着重做；做了这两样的，报告也重写。
    if scope
        .facts_changed
        .iter()
        .any(|one| wants.contains_key(one))
    {
        steps.insert(BookStep::CrossCheck);
        steps.insert(BookStep::Reconcile);
    }
    if steps.contains(&BookStep::CrossCheck) || steps.contains(&BookStep::Reconcile) {
        steps.insert(BookStep::Report);
    }
    kept.retain(|one| !wants.contains_key(one));
    work.blocks = blocks
        .into_iter()
        .filter_map(|at| scope.blocks[at].key())
        .collect();
    work.reading = scope
        .chapters
        .iter()
        .filter_map(|&chapter| Some((chapter, wants.get(&chapter)?)))
        .flat_map(|(chapter, want)| {
            let update = (want.update && !want.whole).then(|| whole(chapter, ReadingMode::Update));
            let full = if want.whole {
                Some(whole(chapter, ReadingMode::Full))
            } else {
                (!want.parts.is_empty()).then(|| Reading {
                    chapter,
                    mode: ReadingMode::Full,
                    own: joined(&want.parts, &pieces),
                })
            };
            update.into_iter().chain(full)
        })
        .collect();
    work.kept = in_order(&kept);
    work.local_check = in_order(&local);
    work.recheck = in_order(&recheck);
    work.steps = steps.into_iter().collect();
    work
}

/// 各片上要读的几处，同一段里首尾相接的并起来。
fn joined(parts: &BTreeMap<usize, (u32, u32)>, pieces: &Pieces) -> Vec<Position> {
    let mut out: Vec<Position> = Vec::new();
    for (&at, &(start, end)) in parts {
        let paragraph = pieces.paragraphs[pieces.all[at].0].0;
        match out.last_mut() {
            Some(last) if last.paragraph == paragraph && last.end == start => last.end = end,
            _ if start < end => out.push(Position {
                paragraph,
                start,
                end,
            }),
            _ => {}
        }
    }
    out
}
