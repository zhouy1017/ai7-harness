//! 五种审阅范围各要做哪些章、哪几段、哪些书级步骤。续审是 [`remaining`]，其余四种是 [`work`]。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    ops::{
        findings::{CoverageGap, CoverageStage, CoverageState},
        review::ReviewRange,
    },
    position::Position,
    work::order::{GapWhy, Spot},
};

use super::Block;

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
    pub grades: &'a [(Option<ChapterId>, Grade)],
    /// 章有增删或者先后变了。
    pub restructured: bool,
}

/// 定范围要看的东西。
#[derive(Debug, Clone, Default)]
pub struct Scope<'a> {
    /// 现在的块表。
    pub blocks: &'a [Block],
    /// 现在的各章，按稿件先后。
    pub chapters: &'a [Option<ChapterId>],
    pub changes: Changes<'a>,
    pub gaps: &'a [CoverageGap],
    /// 底账事实变了的章。
    pub facts_changed: &'a [ChapterId],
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reading {
    pub chapter: Option<ChapterId>,
    pub mode: ReadingMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum BookStep {
    /// 跨卷疑点。
    CrossCheck,
    /// 汇总和回读核对。
    Reconcile,
    /// 审稿报告。
    Report,
}

/// 要做的事。没点到的不出现。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Work {
    /// 要细查的块，用各块负责的第一片认（[`Block::key`]）。
    pub blocks: Vec<Position>,
    pub reading: Vec<Reading>,
    /// 要重跑本地规则、本地候选复审的章。
    pub local_check: Vec<Option<ChapterId>>,
    pub recheck: Vec<Option<ChapterId>>,
    pub steps: Vec<BookStep>,
    /// 里面有结果不明、或者从备份恢复时没做完的缺口：先让编辑确认，可能重复计费。
    pub confirm_unknown: bool,
}

impl Work {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

pub fn work(range: &ReviewRange, scope: &Scope<'_>) -> Work {
    match range {
        ReviewRange::Book {} => Work {
            blocks: keys(scope.blocks, |_| true),
            reading: read_all(scope.chapters),
            steps: vec![BookStep::Reconcile, BookStep::Report],
            ..Work::default()
        },
        ReviewRange::Chapters { chapters } => selected(chapters, scope),
        ReviewRange::Changes {} => changed(scope),
        ReviewRange::Gaps { chapters, states } => gaps(chapters, states, scope),
    }
}

/// 续审：原来那个任务要做的，减去做完的。
pub fn remaining(planned: &Work, done: &Work) -> Work {
    let mut left = Work {
        blocks: planned.blocks.clone(),
        reading: planned.reading.clone(),
        local_check: planned.local_check.clone(),
        recheck: planned.recheck.clone(),
        steps: planned.steps.clone(),
        confirm_unknown: false,
    };
    left.blocks.retain(|one| !done.blocks.contains(one));
    left.reading.retain(|one| !done.reading.contains(one));
    left.local_check
        .retain(|one| !done.local_check.contains(one));
    left.recheck.retain(|one| !done.recheck.contains(one));
    left.steps.retain(|one| !done.steps.contains(one));
    left.confirm_unknown = planned.confirm_unknown && !left.is_empty();
    left
}

fn keys(blocks: &[Block], wanted: impl Fn(&Block) -> bool) -> Vec<Position> {
    blocks
        .iter()
        .filter(|block| block.chars > 0 && wanted(block))
        .filter_map(Block::key)
        .collect()
}

fn read_all(chapters: &[Option<ChapterId>]) -> Vec<Reading> {
    chapters
        .iter()
        .map(|&chapter| Reading {
            chapter,
            mode: ReadingMode::Full,
        })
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
    let moved = scope.facts_changed.iter().any(|one| chosen.contains(one));
    Work {
        blocks: keys(scope.blocks, |block| wanted(block.chapter)),
        reading: read_all(&chapters),
        steps: if moved {
            vec![BookStep::Reconcile]
        } else {
            Vec::new()
        },
        ..Work::default()
    }
}

fn changed(scope: &Scope<'_>) -> Work {
    let changes = &scope.changes;
    let touched: BTreeSet<ParagraphId> = changes
        .paragraphs
        .iter()
        .chain(changes.pulled)
        .copied()
        .collect();
    let grades: BTreeMap<_, _> = changes.grades.iter().copied().collect();
    let reading = scope
        .chapters
        .iter()
        .filter_map(|&chapter| {
            let mode = match grades.get(&chapter) {
                _ if scope.reread_book => ReadingMode::Full,
                Some(Grade::Changed) => ReadingMode::Update,
                Some(Grade::Rewritten) => ReadingMode::Full,
                _ => return None,
            };
            Some(Reading { chapter, mode })
        })
        .collect();
    let book = scope.reread_book
        || changes.restructured
        || grades.values().any(|&grade| grade >= Grade::Changed);
    Work {
        blocks: keys(scope.blocks, |block| {
            block
                .own
                .iter()
                .any(|one| touched.contains(&one.at.paragraph))
        }),
        reading,
        steps: if book {
            vec![BookStep::Reconcile, BookStep::Report]
        } else {
            Vec::new()
        },
        ..Work::default()
    }
}

fn gaps(chosen: &[ChapterId], states: &[CoverageState], scope: &Scope<'_>) -> Work {
    // 每一段在稿件里的先后。
    let mut order: BTreeMap<ParagraphId, usize> = BTreeMap::new();
    for block in scope.blocks {
        for piece in &block.own {
            let next = order.len();
            order.entry(piece.at.paragraph).or_insert(next);
        }
    }
    let spot = |at: Spot| order.get(&at.paragraph).map(|&number| (number, at.offset));
    let mut blocks = BTreeSet::new();
    let mut read = Vec::new();
    let mut local = Vec::new();
    let mut recheck = Vec::new();
    let mut steps = BTreeSet::new();
    let mut work = Work::default();
    for gap in scope.gaps {
        let named = chosen.is_empty() || gap.chapter.is_some_and(|one| chosen.contains(&one));
        if !named || !(states.is_empty() || states.contains(&gap.state)) {
            continue;
        }
        work.confirm_unknown |=
            gap.state == CoverageState::Unknown || matches!(gap.why, Some(GapWhy::Restored {}));
        match gap.stage {
            CoverageStage::LocalCheck => local.push(gap.chapter),
            CoverageStage::Recheck => recheck.push(gap.chapter),
            CoverageStage::Read => read.push(gap.chapter),
            CoverageStage::CrossCheck => {
                steps.insert(BookStep::CrossCheck);
            }
            CoverageStage::Reconcile => {
                steps.insert(BookStep::Reconcile);
            }
            CoverageStage::CloseCheck => {
                for (number, block) in scope.blocks.iter().enumerate() {
                    let hit = if gap.spans.is_empty() {
                        block.chapter == gap.chapter
                    } else {
                        block.own.iter().any(|piece| {
                            let at = piece.at;
                            let Some(&number) = order.get(&at.paragraph) else {
                                return false;
                            };
                            gap.spans.iter().any(|span| {
                                spot(span.from).is_some_and(|from| from < (number, at.end))
                                    && spot(span.to).is_some_and(|to| (number, at.start) < to)
                            })
                        })
                    };
                    if hit {
                        blocks.insert(number);
                    }
                }
            }
        }
    }
    let in_order = |wanted: &[Option<ChapterId>]| -> Vec<Option<ChapterId>> {
        scope
            .chapters
            .iter()
            .copied()
            .filter(|one| wanted.contains(one))
            .collect()
    };
    work.blocks = blocks
        .into_iter()
        .filter(|&at| scope.blocks[at].chars > 0)
        .filter_map(|at| scope.blocks[at].key())
        .collect();
    work.reading = read_all(&in_order(&read));
    work.local_check = in_order(&local);
    work.recheck = in_order(&recheck);
    work.steps = steps.into_iter().collect();
    work
}
