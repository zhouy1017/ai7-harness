use ai7_protocol::{
    ids::ChapterId,
    ops::{
        findings::{CoverageGap, CoverageStage, CoverageState, GapNext},
        review::ReviewRange,
    },
    work::order::{GapWhy, Span, Spot},
};
use ai7_reading::windows::{
    Block, BookStep, Changes, Grade, ReadingMode, Role, Scope, Work, chunk, count, remaining,
    sample, work,
};

use super::{Draft, cid, even, pid, prose};

const BOOK_STEPS: [BookStep; 3] = [BookStep::CrossCheck, BookStep::Reconcile, BookStep::Report];

const EVERY_GAP: ReviewRange = ReviewRange::Gaps {
    chapters: Vec::new(),
    states: Vec::new(),
};

pub(super) fn draft() -> Draft {
    Draft {
        chapters: vec![even(0, 12, 500), even(100, 12, 500), even(200, 12, 500)],
    }
}

pub(super) fn chapters() -> Vec<Option<ChapterId>> {
    (0..3).map(|at| Some(cid(at))).collect()
}

fn read_modes(work: &Work) -> Vec<(Option<ChapterId>, ReadingMode)> {
    work.reading
        .iter()
        .map(|one| (one.chapter, one.mode))
        .collect()
}

pub(super) fn blocks_of(blocks: &[Block], work: &Work) -> Vec<usize> {
    (0..blocks.len())
        .filter(|&at| work.blocks.contains(&blocks[at].key().unwrap()))
        .collect()
}

#[test]
fn the_whole_book_and_chosen_chapters() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let chapters = chapters();
    let mut scope = Scope {
        blocks: &blocks,
        chapters: &chapters,
        ..Scope::default()
    };
    let all = work(&ReviewRange::Book {}, &scope);
    assert_eq!(all.blocks.len(), blocks.len());
    assert_eq!(all.reading.len(), 3);
    assert_eq!(all.local_check, chapters);
    assert_eq!(all.recheck, chapters);
    assert_eq!(all.steps, BOOK_STEPS);

    let chosen = ReviewRange::Chapters {
        chapters: vec![cid(1)],
    };
    let one = work(&chosen, &scope);
    assert_eq!(blocks_of(&blocks, &one), [2, 3]);
    assert_eq!(read_modes(&one), [(Some(cid(1)), ReadingMode::Full)]);
    assert_eq!(one.local_check, [Some(cid(1))]);
    assert_eq!(one.recheck, [Some(cid(1))]);
    assert!(one.steps.is_empty());
    // 别的章的底账变了不算，选中章的变了才重做汇总。
    let other = [Some(cid(0))];
    scope.facts_changed = &other;
    assert!(work(&chosen, &scope).steps.is_empty());
    let own = [Some(cid(1))];
    scope.facts_changed = &own;
    assert_eq!(
        work(&chosen, &scope).steps,
        [BookStep::CrossCheck, BookStep::Reconcile]
    );
}

#[test]
fn a_blank_chapter_has_no_block_to_check() {
    let mut draft = draft();
    draft.chapters[1] = vec![(100, Role::Body, "　　".to_owned())];
    let blocks = chunk(&draft.view(), &[]);
    assert!(blocks.iter().any(|one| one.chars == 0));
    let chapters = chapters();
    let scope = Scope {
        blocks: &blocks,
        chapters: &chapters,
        ..Scope::default()
    };
    let all = work(&ReviewRange::Book {}, &scope);
    assert_eq!(all.blocks.len(), blocks.len() - 1);
}

#[test]
fn changes_only_does_nothing_on_an_unchanged_manuscript() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let chapters = chapters();
    let grades = [
        (Some(cid(0)), Grade::Unchanged),
        (Some(cid(1)), Grade::Unchanged),
    ];
    let scope = Scope {
        blocks: &blocks,
        chapters: &chapters,
        changes: Changes {
            grades: &grades,
            ..Changes::default()
        },
        ..Scope::default()
    };
    assert!(work(&ReviewRange::Changes {}, &scope).is_empty());
}

#[test]
fn changes_only_follows_the_grade_of_each_chapter() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let chapters = chapters();
    let paragraphs = [pid(0), pid(101), pid(211)];
    let pulled = [pid(8)];
    let grades = [
        (Some(cid(0)), Grade::Minor),
        (Some(cid(1)), Grade::Changed),
        (Some(cid(2)), Grade::Rewritten),
    ];
    let mut scope = Scope {
        blocks: &blocks,
        chapters: &chapters,
        changes: Changes {
            paragraphs: &paragraphs,
            pulled: &pulled,
            beside_removed: &[],
            grades: &grades,
            restructured: false,
        },
        ..Scope::default()
    };
    let changed = work(&ReviewRange::Changes {}, &scope);
    // 第三章是丁级：整章的块都重查。
    assert_eq!(blocks_of(&blocks, &changed), [0, 1, 2, 4, 5]);
    assert_eq!(
        read_modes(&changed),
        [
            (Some(cid(1)), ReadingMode::Update),
            (Some(cid(2)), ReadingMode::Full)
        ]
    );
    assert_eq!(changed.steps, BOOK_STEPS);
    assert_eq!(changed.local_check, chapters);
    assert_eq!(changed.recheck, chapters);

    // 只有小改：查改过的段，不动章条目和书级步骤。
    scope.changes.grades = &grades[..1];
    let minor = work(&ReviewRange::Changes {}, &scope);
    assert!(minor.reading.is_empty() && minor.steps.is_empty());
    // 另两章没有分级，可里面有改过的段，照样复查。
    assert_eq!(minor.local_check, chapters);
    // 只剩分级说改过的第一章，和有一段受牵连的第三章。
    scope.changes.paragraphs = &[];
    let pulled_far = [pid(211)];
    scope.changes.pulled = &pulled_far;
    let far = work(&ReviewRange::Changes {}, &scope);
    assert_eq!(far.recheck, [Some(cid(0)), Some(cid(2))]);
    // 只有丙级，书级步骤也要做。
    scope.changes.grades = &grades[1..2];
    assert_eq!(work(&ReviewRange::Changes {}, &scope).steps, BOOK_STEPS);
    scope.changes.grades = &grades[..1];
    // 只挪了章：书级步骤要更新。编辑选了重新通读：各章整章读。
    scope.changes.restructured = true;
    assert_eq!(work(&ReviewRange::Changes {}, &scope).steps, BOOK_STEPS);
    scope.changes.restructured = false;
    scope.reread_book = true;
    let again = work(&ReviewRange::Changes {}, &scope);
    assert_eq!(again.reading.len(), 3);
    assert_eq!(again.steps, BOOK_STEPS);
}

pub(super) fn gap(
    stage: CoverageStage,
    state: CoverageState,
    chapter: u32,
    spans: Vec<Span>,
) -> CoverageGap {
    CoverageGap {
        stage,
        state,
        chapter: Some(cid(chapter)),
        spans,
        why: None,
        task: None,
        finding: None,
        mark: None,
        // 协议里状态和下一步的对应关系。
        next: match state {
            CoverageState::Refused => GapNext::Continue,
            CoverageState::Low => GapNext::FillLow,
            CoverageState::Unknown => GapNext::SeeSends,
            _ => GapNext::Fill,
        },
    }
}

#[test]
fn gaps_resend_only_what_is_missing() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let chapters = chapters();
    let spot = |paragraph, offset| Spot {
        paragraph: pid(paragraph),
        offset,
    };
    let gaps = [
        gap(
            CoverageStage::CloseCheck,
            CoverageState::Unchecked,
            0,
            vec![Span {
                from: spot(7, 0),
                to: spot(8, 500),
            }],
        ),
        gap(CoverageStage::Read, CoverageState::Unknown, 2, Vec::new()),
        gap(
            CoverageStage::Reconcile,
            CoverageState::Refused,
            1,
            Vec::new(),
        ),
    ];
    let scope = Scope {
        blocks: &blocks,
        chapters: &chapters,
        gaps: &gaps,
        ..Scope::default()
    };
    let ask =
        |chapters: Vec<ChapterId>, states| work(&ReviewRange::Gaps { chapters, states }, &scope);
    let all = ask(Vec::new(), Vec::new());
    assert_eq!(blocks_of(&blocks, &all), [1]);
    assert_eq!(read_modes(&all), [(Some(cid(2)), ReadingMode::Full)]);
    assert_eq!(all.steps, [BookStep::Reconcile, BookStep::Report]);
    assert!(all.confirm_unknown);

    let first = ask(vec![cid(0)], Vec::new());
    assert_eq!(blocks_of(&blocks, &first), [1]);
    assert!(first.reading.is_empty() && first.steps.is_empty() && !first.confirm_unknown);
    assert!(ask(Vec::new(), vec![CoverageState::Low]).is_empty());

    let mut restored = gap(CoverageStage::Read, CoverageState::Unchecked, 0, Vec::new());
    restored.why = Some(GapWhy::Restored {});
    let restored = [restored];
    let scope = Scope {
        gaps: &restored,
        ..scope.clone()
    };
    let asked = ReviewRange::Gaps {
        chapters: Vec::new(),
        states: Vec::new(),
    };
    assert!(work(&asked, &scope).confirm_unknown);
}

#[test]
fn gaps_that_resending_cannot_close_are_left_to_the_editor() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let chapters = chapters();
    // 引文核不上的没有位置；待重定位的带着标记所在的那一处。
    let unfound = CoverageGap {
        why: Some(GapWhy::QuoteNotFound {}),
        next: GapNext::SeeFinding,
        ..gap(
            CoverageStage::CloseCheck,
            CoverageState::Unplaced,
            0,
            Vec::new(),
        )
    };
    let spot = |offset| Spot {
        paragraph: pid(101),
        offset,
    };
    let unplaced = CoverageGap {
        why: Some(GapWhy::Unplaced {}),
        next: GapNext::Place,
        ..gap(
            CoverageStage::CloseCheck,
            CoverageState::Unplaced,
            1,
            vec![Span {
                from: spot(0),
                to: spot(10),
            }],
        )
    };
    let gaps = [unfound, unplaced];
    let mut scope = Scope {
        blocks: &blocks,
        chapters: &chapters,
        gaps: &gaps,
        ..Scope::default()
    };
    assert!(work(&EVERY_GAP, &scope).is_empty());
    // 混着一处真缺的：只发那一处。
    let [unfound, unplaced] = gaps.clone();
    let missing = gap(
        CoverageStage::CloseCheck,
        CoverageState::Unchecked,
        2,
        Vec::new(),
    );
    let mixed = [unfound, unplaced, missing];
    scope.gaps = &mixed;
    assert_eq!(blocks_of(&blocks, &work(&EVERY_GAP, &scope)), [4, 5]);
}

#[test]
fn every_other_gap_is_resent() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let chapters = chapters();
    for (state, next) in [
        (CoverageState::Refused, GapNext::Continue),
        (CoverageState::Unchecked, GapNext::Fill),
        (CoverageState::Low, GapNext::FillLow),
        (CoverageState::Unknown, GapNext::SeeSends),
        // 没配模型。
        (CoverageState::Unchecked, GapNext::SetUpModel),
    ] {
        let gaps = [CoverageGap {
            next,
            ..gap(CoverageStage::CloseCheck, state, 1, Vec::new())
        }];
        let scope = Scope {
            blocks: &blocks,
            chapters: &chapters,
            gaps: &gaps,
            ..Scope::default()
        };
        let filled = work(&EVERY_GAP, &scope);
        // 低把握的单独列成再核一次的地方，不混在要细查的块里。
        if next == GapNext::FillLow {
            assert!(filled.blocks.is_empty());
            assert_eq!(filled.second_look, gaps);
        } else {
            assert_eq!(blocks_of(&blocks, &filled), [2, 3], "{next:?}");
            assert!(filled.second_look.is_empty());
        }
        assert_eq!(filled.confirm_unknown, state == CoverageState::Unknown);
    }
}

#[test]
fn gaps_of_the_other_stages_are_filled_where_they_are() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let chapters = chapters();
    let gaps_of = |gaps: &[CoverageGap]| {
        let scope = Scope {
            blocks: &blocks,
            chapters: &chapters,
            gaps,
            ..Scope::default()
        };
        work(&EVERY_GAP, &scope)
    };
    let one = |stage| gaps_of(&[gap(stage, CoverageState::Unchecked, 1, Vec::new())]);
    // 整章没查的细查缺口：那一章的各块。
    let close = one(CoverageStage::CloseCheck);
    assert_eq!(blocks_of(&blocks, &close), [2, 3]);
    assert!(close.steps.is_empty());
    assert_eq!(one(CoverageStage::LocalCheck).local_check, [Some(cid(1))]);
    assert_eq!(one(CoverageStage::Recheck).recheck, [Some(cid(1))]);
    assert_eq!(
        one(CoverageStage::CrossCheck).steps,
        [BookStep::CrossCheck, BookStep::Report]
    );
    assert_eq!(
        one(CoverageStage::Reconcile).steps,
        [BookStep::Reconcile, BookStep::Report]
    );
}

#[test]
fn a_gap_inside_a_paragraph_takes_only_the_pieces_it_touches() {
    let draft = Draft {
        chapters: vec![even(0, 1, 12_000)],
    };
    let blocks = chunk(&draft.view(), &[]);
    let chapters = [Some(cid(0))];
    let spot = |offset| Spot {
        paragraph: pid(0),
        offset,
    };
    let from = blocks[1].own[0].at.start;
    let to = blocks[1].own[0].at.end;
    let taken = |start, end| {
        let span = Span {
            from: spot(start),
            to: spot(end),
        };
        let gaps = [gap(
            CoverageStage::CloseCheck,
            CoverageState::Unchecked,
            0,
            vec![span],
        )];
        let scope = Scope {
            blocks: &blocks,
            chapters: &chapters,
            gaps: &gaps,
            ..Scope::default()
        };
        blocks_of(&blocks, &work(&EVERY_GAP, &scope))
    };
    assert_eq!(taken(from + 10, from + 20), [1]);
    // 正好顶到两头的不算碰到邻片。
    assert_eq!(taken(from, to), [1]);
    assert_eq!(taken(from - 1, to + 1), [0, 1, 2]);
}

#[test]
fn a_filled_reading_gap_redoes_the_book_steps_when_the_ledger_moved() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let chapters = chapters();
    let gaps = [gap(
        CoverageStage::Read,
        CoverageState::Unchecked,
        2,
        Vec::new(),
    )];
    let mut scope = Scope {
        blocks: &blocks,
        chapters: &chapters,
        gaps: &gaps,
        ..Scope::default()
    };
    let before = work(&EVERY_GAP, &scope);
    assert_eq!(read_modes(&before), [(Some(cid(2)), ReadingMode::Full)]);
    assert!(before.steps.is_empty());
    // 别的章的底账变了和这次补读无关。
    let other = [Some(cid(0))];
    scope.facts_changed = &other;
    assert!(work(&EVERY_GAP, &scope).steps.is_empty());
    let own = [Some(cid(2))];
    scope.facts_changed = &own;
    assert_eq!(work(&EVERY_GAP, &scope).steps, BOOK_STEPS);
}

#[test]
fn carrying_on_skips_what_is_done_and_holds_what_is_unknown() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let chapters = chapters();
    let scope = Scope {
        blocks: &blocks,
        chapters: &chapters,
        ..Scope::default()
    };
    let planned = work(&ReviewRange::Book {}, &scope);
    let none = Work::default();
    let part = |range: std::ops::Range<usize>| Work {
        blocks: planned.blocks[range.clone()].to_vec(),
        reading: planned.reading[range.clone()].to_vec(),
        local_check: planned.local_check[range.clone()].to_vec(),
        recheck: planned.recheck[range.clone()].to_vec(),
        steps: planned.steps[range].to_vec(),
        ..Work::default()
    };

    let left = remaining(&planned, &part(0..1), &none);
    let mut rest = part(1..3);
    rest.blocks = planned.blocks[1..].to_vec();
    assert_eq!(left.todo, rest);
    assert!(left.held.is_empty());

    // 结果不明的不在要做的里面，单独交回，要编辑确认。
    let left = remaining(&planned, &part(0..1), &part(1..3));
    assert!(left.todo.reading.is_empty() && left.todo.local_check.is_empty());
    assert!(left.todo.recheck.is_empty() && left.todo.steps.is_empty());
    assert_eq!(left.todo.blocks, planned.blocks[3..]);
    assert!(!left.todo.confirm_unknown);
    let mut held = part(1..3);
    held.confirm_unknown = true;
    assert_eq!(left.held, held);

    let done = remaining(&planned, &planned, &none);
    assert!(done.todo.is_empty() && done.held.is_empty());

    // 原来要确认的，剩下的还带着；做完了就不带。
    let mut asked = planned.clone();
    asked.confirm_unknown = true;
    assert!(remaining(&asked, &none, &none).todo.confirm_unknown);
    assert!(remaining(&asked, &planned, &none).todo.is_empty());
}

/// 一本长书：当代叙述为主，里面夹着落款、长引文、一首诗和一段文言。
fn varied() -> Draft {
    let mut chapters: Vec<_> = (0..20).map(|at| even(at * 100, 30, 200)).collect();
    chapters[0][0] = (0, Role::Heading, "开篇第一句。".to_owned());
    chapters[6][29].2 = "一九三六年五月于上海".to_owned();
    chapters[9][4].2 = format!("他引道：“{}”", prose(120));
    for (at, line) in ["白日依山尽", "黄河入海流", "欲穷千里目", "更上一层楼"]
        .iter()
        .enumerate()
    {
        chapters[13][10 + at].2 = (*line).to_owned();
    }
    chapters[16][7].2 = "学而时习之，不亦说乎？有朋自远方来者，不亦乐乎？子曰是也。".to_owned();
    chapters[19][29].2 = "全书末一句。".to_owned();
    Draft { chapters }
}

#[test]
fn the_standard_sample_takes_the_required_places_within_the_limit() {
    let draft = varied();
    let taken = sample(&draft.view());
    assert_eq!(taken, sample(&draft.view()));
    let texts: Vec<&str> = taken.at.iter().map(|&at| draft.text_of(at)).collect();
    let chars: u32 = texts.iter().map(|one| count(one)).sum();
    assert_eq!(chars, taken.chars);
    assert!(chars <= 8000, "{chars}");
    for wanted in [
        "开篇第一句",
        "全书末一句",
        "一九三六年",
        "他引道",
        "黄河入海流",
        "学而时习之",
    ] {
        assert!(texts.iter().any(|one| one.contains(wanted)), "缺 {wanted}");
    }
    // 开头不只第一段。
    assert!(taken.at.iter().any(|at| at.paragraph == pid(4)));
    // 全书各处都取到。
    let body = draft.view();
    for tenth in body.chunks(2) {
        assert!(
            tenth
                .iter()
                .flat_map(|chapter| &chapter.paragraphs)
                .any(|one| taken.at.iter().any(|at| at.paragraph == one.id))
        );
    }
    assert!(sample(&Draft::default().view()).at.is_empty());

    // 一大片文言挤占份额时，别处的诗仍取得到。
    let mut draft = varied();
    for one in &mut draft.chapters[4] {
        one.2 = "学而时习之者，不亦说乎也哉？".repeat(20);
    }
    let taken = sample(&draft.view());
    assert!(taken.chars <= 8000);
    assert!(taken.at.iter().any(|&at| draft.text_of(at) == "白日依山尽"));
}
