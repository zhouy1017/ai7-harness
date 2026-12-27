//! 分级、窗口记账、认不出的缺口和续审的先后。

use ai7_protocol::{
    ids::ChapterId,
    ops::{
        findings::{CoverageGap, CoverageStage, CoverageState, GapNext},
        review::ReviewRange,
    },
    position::Position,
    work::order::{GapWhy, Span, Spot},
};
use ai7_reading::windows::{
    Block, BookStep, Calibration, Changes, ChapterCounts, ChapterGate, Ending, Gate, Grade, Limits,
    Next, Reading, ReadingMode, Role, Route, Scope, Window, Work, account, by_window, chunk, plan,
    plan_reading, release, remaining, work,
};

use super::{
    Draft, cid, even, pid,
    scopes::{blocks_of, chapters, draft, gap},
};

const EVERY_GAP: ReviewRange = ReviewRange::Gaps {
    chapters: Vec::new(),
    states: Vec::new(),
};

const BOOK_STEPS: [BookStep; 3] = [BookStep::CrossCheck, BookStep::Reconcile, BookStep::Report];

fn scope<'a>(blocks: &'a [Block], chapters: &'a [Option<ChapterId>]) -> Scope<'a> {
    Scope {
        blocks,
        chapters,
        ..Scope::default()
    }
}

fn limits(max_output_tokens: u32) -> Limits {
    Limits {
        route: Route::Direct,
        context_tokens: 1_000_000,
        max_output_tokens,
        fixed_tokens: 5000,
    }
}

fn modes(work: &Work) -> Vec<(Option<ChapterId>, ReadingMode)> {
    work.reading
        .iter()
        .map(|one| (one.chapter, one.mode))
        .collect()
}

fn full(chapter: u32) -> (Option<ChapterId>, ReadingMode) {
    (Some(cid(chapter)), ReadingMode::Full)
}

fn update(chapter: u32) -> (Option<ChapterId>, ReadingMode) {
    (Some(cid(chapter)), ReadingMode::Update)
}

fn span(from: (u32, u32), to: (u32, u32)) -> Span {
    Span {
        from: Spot {
            paragraph: pid(from.0),
            offset: from.1,
        },
        to: Spot {
            paragraph: pid(to.0),
            offset: to.1,
        },
    }
}

fn read_gap(state: CoverageState, chapter: u32, spans: Vec<Span>) -> CoverageGap {
    gap(CoverageStage::Read, state, chapter, spans)
}

/// 五章：甲、乙、丙、丁、没分级。
fn graded() -> (Draft, [(Option<ChapterId>, Grade); 4]) {
    let draft = Draft {
        chapters: (0..5).map(|at| even(at * 100, 12, 500)).collect(),
    };
    let grades = [
        (Some(cid(0)), Grade::Unchanged),
        (Some(cid(1)), Grade::Minor),
        (Some(cid(2)), Grade::Changed),
        (Some(cid(3)), Grade::Rewritten),
    ];
    (draft, grades)
}

#[test]
fn the_grade_decides_how_each_chapter_is_read() {
    let (draft, grades) = graded();
    let blocks = chunk(&draft.view(), &[]);
    let all: Vec<_> = (0..5).map(|at| Some(cid(at))).collect();
    let mut scope = scope(&blocks, &all);
    scope.changes.grades = &grades;

    let book = work(&ReviewRange::Book {}, &scope);
    assert_eq!(modes(&book), [update(2), full(3), full(4)]);
    assert_eq!(book.kept, all[..2]);
    let counts = ChapterCounts {
        updated: 1,
        reread: 2,
        kept: 2,
    };
    assert_eq!(book.counts(), counts);

    let chosen = ReviewRange::Chapters {
        chapters: vec![cid(1), cid(2), cid(9)],
    };
    let some = work(&chosen, &scope);
    assert_eq!(modes(&some), [update(2)]);
    assert_eq!(some.kept, [Some(cid(1))]);
    assert_eq!(some.missing_chapters, [cid(9)]);

    let changes = work(&ReviewRange::Changes {}, &scope);
    assert_eq!(modes(&changes), [update(2), full(3)]);
    assert_eq!(changes.kept, all[..2]);

    // 通读缺口：丙级按改动更新，丁级和没读过的整章读；读过又没什么变的沿用。
    let gaps = [
        read_gap(CoverageState::Changed, 0, Vec::new()),
        read_gap(CoverageState::Unchecked, 1, Vec::new()),
        read_gap(CoverageState::Unchecked, 2, Vec::new()),
        read_gap(CoverageState::Unchecked, 3, Vec::new()),
        read_gap(CoverageState::Unchecked, 4, Vec::new()),
    ];
    scope.gaps = &gaps;
    let filled = work(&EVERY_GAP, &scope);
    assert_eq!(modes(&filled), [full(1), update(2), full(3), full(4)]);
    assert_eq!(filled.kept, [Some(cid(0))]);

    // 编辑选了重新通读，一律整章读。
    scope.reread_book = true;
    let again = work(&ReviewRange::Book {}, &scope);
    assert_eq!(modes(&again), [0, 1, 2, 3, 4].map(full));
    assert!(again.kept.is_empty());
    assert_eq!(modes(&work(&EVERY_GAP, &scope)), [0, 1, 2, 3, 4].map(full));
}

#[test]
fn a_chapter_without_a_character_is_never_listed_for_reading() {
    let mut draft = draft();
    draft.chapters[1] = vec![(100, Role::Body, "　　".to_owned())];
    let blocks = chunk(&draft.view(), &[]);
    let all = chapters();
    let gaps = [CoverageGap {
        why: Some(GapWhy::Restored {}),
        ..read_gap(CoverageState::Unknown, 1, Vec::new())
    }];
    let mut scope = scope(&blocks, &all);
    scope.gaps = &gaps;
    let book = work(&ReviewRange::Book {}, &scope);
    assert_eq!(modes(&book), [full(0), full(2)]);
    let filled = work(&EVERY_GAP, &scope);
    // 没有要重发的，就不问编辑。
    assert!(filled.is_empty() && !filled.confirm_unknown);
    // 没有字的块也不补查。
    let close = [gap(
        CoverageStage::CloseCheck,
        CoverageState::Unknown,
        1,
        Vec::new(),
    )];
    scope.gaps = &close;
    let filled = work(&EVERY_GAP, &scope);
    assert!(filled.is_empty() && !filled.confirm_unknown && filled.unmatched.is_empty());
}

#[test]
fn asking_the_editor_only_when_something_is_sent_again() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let all = chapters();
    let grades = [(Some(cid(0)), Grade::Unchanged)];
    let ask = |gaps: &[CoverageGap]| {
        let mut scope = scope(&blocks, &all);
        scope.changes.grades = &grades;
        scope.gaps = gaps;
        work(&EVERY_GAP, &scope)
    };
    let restored = |stage, chapter| CoverageGap {
        why: Some(GapWhy::Restored {}),
        ..gap(stage, CoverageState::Unchecked, chapter, Vec::new())
    };
    // 本机检查不发请求，沿用的章也不发。
    assert!(!ask(&[restored(CoverageStage::LocalCheck, 1)]).confirm_unknown);
    let kept = CoverageGap {
        state: CoverageState::KeptUnchecked,
        ..restored(CoverageStage::Read, 0)
    };
    assert!(!ask(&[kept]).confirm_unknown);
    for stage in [
        CoverageStage::Recheck,
        CoverageStage::CloseCheck,
        CoverageStage::Read,
        CoverageStage::CrossCheck,
        CoverageStage::Reconcile,
    ] {
        assert!(ask(&[restored(stage, 1)]).confirm_unknown, "{stage:?}");
    }
    let low = CoverageGap {
        next: GapNext::FillLow,
        ..restored(CoverageStage::CloseCheck, 1)
    };
    assert!(ask(&[low]).confirm_unknown);
}

#[test]
fn only_deleted_paragraphs_still_recheck_the_blocks_beside_them() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let all = chapters();
    // 删掉的地方前后两段在第二章两块的交界。
    let beside = [pid(105), pid(106)];
    let mut scope = scope(&blocks, &all);
    scope.changes = Changes {
        beside_removed: &beside,
        ..Changes::default()
    };
    let changed = work(&ReviewRange::Changes {}, &scope);
    assert_eq!(blocks_of(&blocks, &changed), [2, 3]);
    assert_eq!(changed.local_check, [Some(cid(1))]);
    assert_eq!(changed.recheck, [Some(cid(1))]);
}

#[test]
fn a_gap_whose_end_paragraph_is_gone_falls_back_to_the_whole_chapter() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let all = chapters();
    let ask = |gap: CoverageGap| {
        let gaps = [gap];
        let mut scope = scope(&blocks, &all);
        scope.gaps = &gaps;
        work(&EVERY_GAP, &scope)
    };
    for gone in [span((999, 0), (101, 10)), span((101, 0), (999, 10))] {
        let close = ask(gap(
            CoverageStage::CloseCheck,
            CoverageState::Unchecked,
            1,
            vec![gone],
        ));
        assert_eq!(blocks_of(&blocks, &close), [2, 3]);
        assert!(close.unmatched.is_empty());
        let read = ask(read_gap(CoverageState::Unchecked, 1, vec![gone]));
        assert_eq!(modes(&read), [full(1)]);
        assert!(read.reading[0].own.is_empty());
    }
    // 段在，位置一片也碰不到：一样退回整章。
    let past = ask(gap(
        CoverageStage::CloseCheck,
        CoverageState::Unchecked,
        1,
        vec![span((111, 900), (111, 950))],
    ));
    assert_eq!(blocks_of(&blocks, &past), [2, 3]);
    // 章也没有了：单独交回，不悄悄不见。
    for stage in [
        CoverageStage::CloseCheck,
        CoverageStage::Read,
        CoverageStage::LocalCheck,
        CoverageStage::Recheck,
    ] {
        let lost = gap(
            stage,
            CoverageState::Unknown,
            9,
            vec![span((999, 0), (998, 1))],
        );
        let out = ask(lost.clone());
        assert_eq!(out.unmatched, [lost], "{stage:?}");
        assert!(out.is_empty() && !out.confirm_unknown);
    }
    let low = CoverageGap {
        next: GapNext::FillLow,
        ..gap(CoverageStage::CloseCheck, CoverageState::Low, 9, Vec::new())
    };
    assert_eq!(ask(low.clone()).unmatched, [low]);
    // 低把握的段没了、章还在：整章再核一次。
    let low = CoverageGap {
        next: GapNext::FillLow,
        ..gap(
            CoverageStage::CloseCheck,
            CoverageState::Low,
            1,
            vec![span((999, 0), (999, 1))],
        )
    };
    let again = ask(low);
    assert!(again.second_look[0].spans.is_empty() && again.unmatched.is_empty());
}

/// 一本没分章的书，通读要分好几窗。
fn unchaptered() -> Draft {
    Draft {
        chapters: vec![even(0, 60, 1000)],
    }
}

#[test]
fn a_gap_of_one_window_reads_only_that_window() {
    let draft = unchaptered();
    let mut view = draft.view();
    view[0].id = None;
    let blocks = chunk(&view, &[]);
    let all = [None];
    let windows = plan(&view, limits(10_000), Calibration::default()).unwrap();
    assert!(windows.len() >= 3);
    let missed = &windows[1].parts[0];
    let (first, last) = (missed.own.first().unwrap(), missed.own.last().unwrap());
    let gaps = [CoverageGap {
        chapter: None,
        ..read_gap(
            CoverageState::Unchecked,
            0,
            vec![Span {
                from: Spot {
                    paragraph: first.paragraph,
                    offset: first.start,
                },
                to: Spot {
                    paragraph: last.paragraph,
                    offset: last.end,
                },
            }],
        )
    }];
    let mut scope = scope(&blocks, &all);
    scope.gaps = &gaps;
    let filled = work(&EVERY_GAP, &scope);
    assert_eq!(filled.reading.len(), 1);
    assert_eq!(filled.reading[0].own, missed.own);
    let again = plan_reading(
        &view,
        &filled.reading,
        limits(10_000),
        Calibration::default(),
    );
    let again: Vec<Position> = again
        .unwrap()
        .iter()
        .flat_map(|window| &window.parts)
        .flat_map(|part| part.own.clone())
        .collect();
    assert_eq!(again, missed.own);
}

#[test]
fn only_the_chapters_to_be_read_whole_are_planned() {
    let (draft, grades) = graded();
    let blocks = chunk(&draft.view(), &[]);
    let all: Vec<_> = (0..5).map(|at| Some(cid(at))).collect();
    let mut scope = scope(&blocks, &all);
    scope.changes.grades = &grades;
    let book = work(&ReviewRange::Book {}, &scope);
    let windows = plan_reading(
        &draft.view(),
        &book.reading,
        limits(128_000),
        Calibration::default(),
    )
    .unwrap();
    let chapters: Vec<_> = windows
        .iter()
        .flat_map(|window| &window.parts)
        .map(|part| part.chapter)
        .collect();
    assert_eq!(chapters, [Some(cid(3)), Some(cid(4))]);
    let listed = by_window(&book.reading, &windows);
    assert_eq!(
        listed
            .iter()
            .map(|one| (one.chapter, one.mode))
            .collect::<Vec<_>>(),
        [update(2), full(3), full(4)]
    );
    assert!(listed[0].own.is_empty() && !listed[1].own.is_empty());
}

/// 没分章的书按窗口记账以后的清单。
fn windowed() -> (Work, Vec<Window>) {
    let draft = unchaptered();
    let mut view = draft.view();
    view[0].id = None;
    let blocks = chunk(&view, &[]);
    let all = [None];
    let mut planned = work(&ReviewRange::Book {}, &scope(&blocks, &all));
    let windows = plan_reading(
        &view,
        &planned.reading,
        limits(10_000),
        Calibration::default(),
    );
    let windows = windows.unwrap();
    planned.reading = by_window(&planned.reading, &windows);
    assert_eq!(planned.reading.len(), windows.len());
    (planned, windows)
}

#[test]
fn carrying_on_reads_nothing_past_an_unknown_window() {
    let (planned, _) = windowed();
    let many = planned.reading.len();
    assert!(many >= 3);
    let of = |range: std::ops::Range<usize>| Work {
        reading: planned.reading[range].to_vec(),
        ..Work::default()
    };

    // 缺第二窗以后的：只给缺的，不给整章。
    let left = remaining(&planned, &of(0..1), &Work::default());
    assert_eq!(left.todo.reading, planned.reading[1..]);
    assert_eq!(left.todo.steps, BOOK_STEPS);
    assert!(left.waiting.is_empty() && left.held.is_empty());

    let left = remaining(&planned, &of(0..1), &of(1..2));
    assert!(left.todo.reading.is_empty() && left.todo.steps.is_empty());
    assert_eq!(left.waiting.reading, planned.reading[2..]);
    assert_eq!(left.waiting.steps, BOOK_STEPS);
    assert!(!left.waiting.confirm_unknown);
    assert_eq!(left.held.reading, planned.reading[1..2]);
    assert!(left.held.confirm_unknown);
    // 细查不等通读。
    assert_eq!(left.todo.blocks, planned.blocks);

    // 不明的那一窗以前的照读。
    let left = remaining(&planned, &Work::default(), &of(1..2));
    assert_eq!(left.todo.reading, planned.reading[..1]);

    // 既做完又不明的算做完，不挡后面的。
    let left = remaining(&planned, &of(0..2), &of(1..2));
    assert_eq!(left.todo.reading, planned.reading[2..]);
    assert!(left.held.is_empty() && left.waiting.is_empty());

    // 不明的是一个书级步骤：它后面的等着。
    let unknown = Work {
        steps: vec![BookStep::Reconcile],
        ..Work::default()
    };
    let left = remaining(&planned, &of(0..many), &unknown);
    assert_eq!(left.todo.steps, [BookStep::CrossCheck]);
    assert_eq!(left.waiting.steps, [BookStep::Report]);
    assert_eq!(left.held.steps, [BookStep::Reconcile]);
}

#[test]
fn local_check_and_recheck_keep_their_own_places() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let all = chapters();
    let gaps = [
        gap(
            CoverageStage::LocalCheck,
            CoverageState::Unchecked,
            0,
            Vec::new(),
        ),
        gap(
            CoverageStage::Recheck,
            CoverageState::Unchecked,
            2,
            Vec::new(),
        ),
    ];
    let mut scope = scope(&blocks, &all);
    scope.gaps = &gaps;
    let filled = work(&EVERY_GAP, &scope);
    assert_eq!(filled.local_check, [Some(cid(0))]);
    assert_eq!(filled.recheck, [Some(cid(2))]);
    let book = work(&ReviewRange::Book {}, &scope);
    let done = Work {
        local_check: vec![Some(cid(0))],
        recheck: vec![Some(cid(2))],
        ..Work::default()
    };
    let left = remaining(&book, &done, &Work::default()).todo;
    assert_eq!(left.local_check, [all[1], all[2]]);
    assert_eq!(left.recheck, [all[0], all[1]]);
}

#[test]
fn front_matter_goes_through_every_range_and_step() {
    let draft = draft();
    let mut view = draft.view();
    view[0].id = None;
    let blocks = chunk(&view, &[]);
    assert_eq!(blocks[0].chapter, None);
    let all = [None, Some(cid(1)), Some(cid(2))];
    let mut scope = scope(&blocks, &all);
    let book = work(&ReviewRange::Book {}, &scope);
    assert_eq!(book.reading[0].chapter, None);
    assert_eq!(book.local_check, all);
    assert_eq!(blocks_of(&blocks, &book).len(), blocks.len());

    // 点不了第一章以前的内容。
    let chosen = ReviewRange::Chapters {
        chapters: vec![cid(1)],
    };
    assert!(
        work(&chosen, &scope)
            .reading
            .iter()
            .all(|one| one.chapter.is_some())
    );

    let grades = [(None, Grade::Rewritten)];
    scope.changes.grades = &grades;
    let changes = work(&ReviewRange::Changes {}, &scope);
    assert_eq!(blocks_of(&blocks, &changes), [0, 1]);
    assert_eq!(changes.reading[0].chapter, None);
    assert_eq!(changes.recheck, [None]);
    scope.changes.grades = &[];

    let gaps = [CoverageGap {
        chapter: None,
        ..read_gap(CoverageState::Unchecked, 0, Vec::new())
    }];
    scope.gaps = &gaps;
    let facts = [None];
    scope.facts_changed = &facts;
    let filled = work(&EVERY_GAP, &scope);
    assert_eq!(modes(&filled), [(None, ReadingMode::Full)]);
    assert_eq!(filled.steps, BOOK_STEPS);
    let left = remaining(&book, &Work::default(), &Work::default());
    assert_eq!(left.todo.reading, book.reading);

    let windows = plan(&view, limits(128_000), Calibration::default()).unwrap();
    assert_eq!(windows[0].parts[0].chapter, None);
    assert_eq!(account(&windows[0], &[None], Ending::Complete).kept, [0]);
    let gate = ChapterGate {
        chapter: None,
        has_ledger: false,
        windows: vec![0],
    };
    assert_eq!(
        release(&[gate], &[(0, None)], &[], None),
        [(None, Gate::Go { ledger: true })]
    );
}

#[test]
fn a_reply_that_cannot_be_read_at_all_is_asked_once_more() {
    let draft = draft();
    let windows = plan(&draft.view(), limits(128_000), Calibration::default()).unwrap();
    let got = [Some(cid(0))];
    for (asked_again, next) in [(false, Next::AskAgain), (true, Next::Stop)] {
        let tally = account(&windows[0], &got, Ending::Garbled { asked_again });
        assert_eq!(
            (tally.kept, tally.missing, tally.next),
            (vec![], vec![0, 1, 2], next)
        );
    }
}

#[test]
fn a_reading_item_without_places_means_the_whole_chapter() {
    let draft = draft();
    let whole = Reading {
        chapter: Some(cid(1)),
        mode: ReadingMode::Full,
        own: Vec::new(),
    };
    let part = Reading {
        own: vec![Position {
            paragraph: pid(100),
            start: 0,
            end: 500,
        }],
        ..whole.clone()
    };
    // 同一章又要整章又要一处，按整章。
    let windows = plan_reading(
        &draft.view(),
        &[part, whole],
        limits(128_000),
        Calibration::default(),
    )
    .unwrap();
    assert_eq!(windows[0].parts[0].own.len(), 12);
}
