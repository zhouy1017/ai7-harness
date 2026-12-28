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

    // 乙级的章带“小改沿用”的缺口：读过，照样沿用。
    let minor = [read_gap(CoverageState::MinorKept, 1, Vec::new())];
    scope.gaps = &minor;
    let filled = work(&EVERY_GAP, &scope);
    assert!(filled.reading.is_empty());
    assert_eq!(filled.kept, [Some(cid(1))]);
    scope.gaps = &gaps;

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
        assert_eq!(close.unmatched.len(), 1);
        let read = ask(read_gap(CoverageState::Unchecked, 1, vec![gone]));
        assert_eq!(read.unmatched.len(), 1);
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
        // 整章没查、章已经没有了的缺口不带位置。
        let unplaced = CoverageGap {
            spans: Vec::new(),
            ..lost.clone()
        };
        for lost in [lost, unplaced] {
            let out = ask(lost.clone());
            assert_eq!(out.unmatched, [lost], "{stage:?}");
            assert!(out.is_empty() && !out.confirm_unknown);
        }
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
    assert!(again.second_look[0].spans.is_empty());
    assert_eq!(again.unmatched.len(), 1);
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
    let again = again.unwrap();
    assert!(again[0].parts.iter().all(|part| !part.whole));
    let again: Vec<Position> = again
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
    // 两样要做的章不一样时，各减各的。
    let left = remaining(&filled, &Work::default(), &Work::default()).todo;
    assert_eq!(left.local_check, [all[0]]);
    assert_eq!(left.recheck, [all[2]]);
    // 结果不明的也是各归各的：本地检查不明的和复审不明的是不同的章。
    let unknown = Work {
        local_check: vec![all[0]],
        recheck: vec![all[1]],
        ..Work::default()
    };
    let left = remaining(&book, &Work::default(), &unknown);
    assert_eq!(left.todo.local_check, [all[1], all[2]]);
    assert_eq!(left.todo.recheck, [all[0], all[2]]);
    assert_eq!(left.held.local_check, [all[0]]);
    assert_eq!(left.held.recheck, [all[1]]);
    assert!(left.held.confirm_unknown);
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

#[test]
fn a_half_gone_gap_is_never_dropped_when_chapters_were_cut_differently() {
    let low = |chapter, spans| CoverageGap {
        next: GapNext::FillLow,
        ..gap(
            CoverageStage::CloseCheck,
            CoverageState::Low,
            chapter,
            spans,
        )
    };
    let ask = |draft: &Draft, gap: CoverageGap| {
        let blocks = chunk(&draft.view(), &[]);
        let all: Vec<_> = (0..draft.chapters.len() as u32)
            .map(|at| Some(cid(at)))
            .collect();
        let gaps = [gap];
        let mut scope = scope(&blocks, &all);
        scope.gaps = &gaps;
        work(&EVERY_GAP, &scope)
    };
    let looked =
        |work: &Work| -> Vec<_> { work.second_look.iter().map(|one| one.chapter).collect() };

    // 原来一章 12 段，从第 6 段起拆成新的一章，末段删了：新章里的那几段认不出有多远，要交回。
    let split = Draft {
        chapters: vec![even(0, 6, 500), even(6, 5, 500)],
    };
    let spans = vec![span((4, 0), (11, 500))];
    for missed in [
        gap(
            CoverageStage::CloseCheck,
            CoverageState::Unchecked,
            0,
            spans.clone(),
        ),
        read_gap(CoverageState::Unchecked, 0, spans.clone()),
        low(0, spans.clone()),
    ] {
        let out = ask(&split, missed.clone());
        assert_eq!(out.unmatched, [missed]);
        assert!(!out.is_empty());
    }

    // 挪了章界，又删了头段：还在的那一头到了前一章，两章都要查。
    let moved = Draft {
        chapters: vec![
            [even(0, 12, 500), even(101, 5, 500)].concat(),
            even(106, 6, 500),
        ],
    };
    let spans = vec![span((100, 0), (105, 500))];
    let close = gap(
        CoverageStage::CloseCheck,
        CoverageState::Unchecked,
        1,
        spans.clone(),
    );
    let out = ask(&moved, close.clone());
    assert_eq!(out.blocks.len(), chunk(&moved.view(), &[]).len());
    assert_eq!(out.unmatched, [close]);
    let out = ask(&moved, read_gap(CoverageState::Unchecked, 1, spans.clone()));
    assert_eq!(modes(&out), [full(0), full(1)]);
    assert_eq!(out.unmatched.len(), 1);
    let out = ask(&moved, low(1, spans.clone()));
    assert_eq!(looked(&out), [Some(cid(0)), Some(cid(1))]);
    assert_eq!(out.unmatched.len(), 1);
    // 原来的章没有了，还在的那一头照查。
    let out = ask(&moved, low(9, spans));
    assert_eq!(looked(&out), [Some(cid(0))]);
    assert_eq!(out.unmatched.len(), 1);
}

/// 整本只有一个长段，分成几窗。
struct Long {
    draft: Draft,
    windows: Vec<Window>,
    blocks: Vec<Block>,
}

fn long() -> Long {
    let draft = Draft {
        chapters: vec![even(0, 1, 60_000)],
    };
    let mut view = draft.view();
    view[0].id = None;
    let blocks = chunk(&view, &[]);
    let windows = plan(&view, limits(10_000), Calibration::default()).unwrap();
    assert!(windows.len() >= 3);
    Long {
        draft,
        windows,
        blocks,
    }
}

fn long_read(state: CoverageState, spans: Vec<Span>) -> CoverageGap {
    CoverageGap {
        chapter: None,
        ..read_gap(state, 0, spans)
    }
}

fn fill(long: &Long, gaps: &[CoverageGap], grade: Option<Grade>, reread: bool) -> Work {
    let grades: Vec<_> = grade.into_iter().map(|grade| (None, grade)).collect();
    let mut scope = scope(&long.blocks, &[None]);
    scope.gaps = gaps;
    scope.changes.grades = &grades;
    scope.reread_book = reread;
    work(&EVERY_GAP, &scope)
}

fn replan(long: &Long, reading: &[Reading]) -> Vec<Window> {
    let mut view = long.draft.view();
    view[0].id = None;
    plan_reading(&view, reading, limits(10_000), Calibration::default()).unwrap()
}

fn sent(long: &Long, reading: &[Reading]) -> Vec<Position> {
    replan(long, reading)
        .iter()
        .flat_map(|window| &window.parts)
        .flat_map(|part| part.own.clone())
        .collect()
}

#[test]
fn a_gap_in_the_middle_of_a_paragraph_is_read_from_end_to_end_and_no_further() {
    let long = long();
    let missed = long.windows[1].parts[0].own.clone();
    let (from, to) = (missed[0].start, missed.last().unwrap().end);
    let at = |start, end| Position {
        paragraph: pid(0),
        start,
        end,
    };
    // 起止落在切开的片中间。
    for (start, end) in [(from, to), (from + 30, to - 30), (from - 30, from + 30)] {
        let gaps = [long_read(
            CoverageState::Unchecked,
            vec![span((0, start), (0, end))],
        )];
        let filled = fill(&long, &gaps, None, false);
        assert_eq!(filled.reading[0].own, [at(start, end)]);
        let out = sent(&long, &filled.reading);
        assert_eq!((out[0].start, out.last().unwrap().end), (start, end));
    }
    // 只读中间一截时，字数是这一截的，这一片也不算整章。
    let few = Reading {
        chapter: None,
        mode: ReadingMode::Full,
        own: vec![at(100, 300)],
    };
    let windows = replan(&long, &[few]);
    let part = &windows[0].parts[0];
    assert_eq!((part.chars, part.split, part.whole), (200, None, false));
    // 点了几处而盖满全章的：一窗装得下算整章，分了几窗的哪一截都不算。
    let all = Reading {
        chapter: None,
        mode: ReadingMode::Full,
        own: vec![at(0, 30_000), at(30_000, 60_000)],
    };
    let narrow = replan(&long, std::slice::from_ref(&all));
    assert!(narrow.iter().all(|window| !window.parts[0].whole));
    let mut view = long.draft.view();
    view[0].id = None;
    let wide = plan_reading(&view, &[all], limits(128_000), Calibration::default()).unwrap();
    assert!(wide[0].parts[0].whole);
    // 清单里重叠的位置只发一遍。
    let twice = Reading {
        chapter: None,
        mode: ReadingMode::Full,
        own: vec![at(100, 300), at(200, 400), at(100, 300)],
    };
    assert_eq!(sent(&long, &[twice.clone(), twice]), [at(100, 400)]);
    // 清单不按先后给，或者一处包着另一处，一个字也不少读。
    let listed = |own| Reading {
        chapter: None,
        mode: ReadingMode::Full,
        own,
    };
    let backwards = listed(vec![at(300, 400), at(100, 200)]);
    assert_eq!(sent(&long, &[backwards]), [at(100, 200), at(300, 400)]);
    let nested = listed(vec![at(100, 400), at(200, 300)]);
    assert_eq!(sent(&long, &[nested]), [at(100, 400)]);
}

#[test]
fn two_missing_windows_apart_leave_the_one_between_alone() {
    let long = long();
    let whole = Reading {
        chapter: None,
        mode: ReadingMode::Full,
        own: Vec::new(),
    };
    let planned = Work {
        reading: by_window(&[whole], &long.windows[..3]),
        ..Work::default()
    };
    let done = Work {
        reading: vec![planned.reading[1].clone()],
        ..Work::default()
    };
    let missing = remaining(&planned, &done, &Work::default()).todo.reading;
    // 第一、三窗各是一处。
    let ends = |one: &Reading| Position {
        end: one.own.last().unwrap().end,
        ..one.own[0]
    };
    let wanted = [ends(&planned.reading[0]), ends(&planned.reading[2])];
    assert!(wanted[0].end < wanted[1].start);

    // 续审按清单补、补查按缺口补，发的都正好是这两处：窗口窄的和一窗装得下的一样。
    let gaps = wanted.map(|at| {
        long_read(
            CoverageState::Unchecked,
            vec![span((0, at.start), (0, at.end))],
        )
    });
    let filled = fill(&long, &gaps, None, false);
    assert_eq!(filled.reading[0].own, wanted);
    let mut view = long.draft.view();
    view[0].id = None;
    for reading in [&missing[..], &filled.reading] {
        for output in [10_000, 128_000] {
            let windows =
                plan_reading(&view, reading, limits(output), Calibration::default()).unwrap();
            let out: Vec<_> = windows
                .iter()
                .flat_map(|window| &window.parts)
                .flat_map(|part| part.own.clone())
                .collect();
            assert_eq!(out, wanted);
        }
    }
}

#[test]
fn two_gaps_in_one_chapter_add_up() {
    let long = long();
    let one = long_read(CoverageState::Unchecked, vec![span((0, 100), (0, 200))]);
    let two = long_read(CoverageState::Unchecked, vec![span((0, 500), (0, 600))]);
    // 缺口倒着给，一样都读到。
    for pair in [[one.clone(), two.clone()], [two, one.clone()]] {
        let both = fill(&long, &pair, None, false);
        let wanted = [(100, 200), (500, 600)].map(|(start, end)| Position {
            paragraph: pid(0),
            start,
            end,
        });
        assert_eq!(sent(&long, &both.reading), wanted);
        assert_eq!(both.reading[0].own, wanted);
    }
    // 后一处要整章，整章读。
    let whole = long_read(CoverageState::Unchecked, Vec::new());
    let all = fill(&long, &[one, whole], None, false);
    assert!(all.reading[0].own.is_empty());
}

#[test]
fn a_rewritten_or_reread_chapter_is_read_whole_even_for_a_gap_of_one_window() {
    let long = long();
    let gaps = [long_read(
        CoverageState::Unchecked,
        vec![span((0, 100), (0, 200))],
    )];
    for (grade, reread) in [(Some(Grade::Rewritten), false), (None, true)] {
        let filled = fill(&long, &gaps, grade, reread);
        assert_eq!(modes(&filled), [(None, ReadingMode::Full)]);
        assert!(filled.reading[0].own.is_empty());
    }
}

#[test]
fn a_window_never_read_is_still_read_when_the_chapter_has_changed() {
    let long = long();
    let missed = long.windows[1].parts[0].own.clone();
    let spans = vec![span((0, missed[0].start), (0, missed.last().unwrap().end))];
    let update = (None, ReadingMode::Update);
    for state in [CoverageState::Refused, CoverageState::Unchecked] {
        let gaps = [long_read(state, spans.clone())];
        let filled = fill(&long, &gaps, Some(Grade::Changed), false);
        assert_eq!(modes(&filled), [update, (None, ReadingMode::Full)]);
        assert_eq!(sent(&long, &filled.reading), missed);
    }
    // 读过的只按改动更新。
    let gaps = [long_read(CoverageState::Changed, spans)];
    let filled = fill(&long, &gaps, Some(Grade::Changed), false);
    assert_eq!(modes(&filled), [update]);
    // 缺的地方认不出了：整章读。
    let gaps = [long_read(
        CoverageState::Refused,
        vec![span((999, 0), (999, 1))],
    )];
    let filled = fill(&long, &gaps, Some(Grade::Changed), false);
    assert_eq!(modes(&filled), [(None, ReadingMode::Full)]);
    assert!(filled.reading[0].own.is_empty());
}

#[test]
fn carrying_on_twice_sends_only_what_is_still_missing() {
    let (planned, windows) = windowed();
    let draft = unchaptered();
    let mut view = draft.view();
    view[0].id = None;
    let chars = |windows: &[Window]| -> u32 {
        windows
            .iter()
            .flat_map(|window| &window.parts)
            .map(|part| part.chars)
            .sum()
    };
    let replan = |reading: &[Reading], calibration| {
        plan_reading(&view, reading, limits(10_000), calibration).unwrap()
    };
    let done = |reading: &[Reading]| Work {
        reading: reading.to_vec(),
        ..Work::default()
    };
    let none = Work::default();

    let mut calibration = Calibration::default();
    calibration.observe(1000, 600);
    for calibration in [Calibration::default(), calibration] {
        let left = remaining(&planned, &done(&planned.reading[..1]), &none).todo;
        let again = replan(&left.reading, calibration);
        assert_eq!(chars(&again), chars(&windows[1..]));
        // 补的那几截都不是整章，哪怕这一次没再分。
        let mut parts = again.iter().flat_map(|window| &window.parts);
        assert!(parts.all(|part| !part.whole));
        // 记回清单：一窗一项，不重复。
        let listed = by_window(&left.reading, &again);
        assert_eq!(listed.len(), again.len());
        assert_eq!(replan(&listed, calibration), again);
        // 又做完一窗再断。
        let next = Work {
            reading: listed.clone(),
            ..left
        };
        let rest = remaining(&next, &done(&listed[..1]), &none).todo;
        assert_eq!(
            chars(&replan(&rest.reading, calibration)),
            chars(&again[1..])
        );
        assert!(
            remaining(&next, &done(&listed), &none)
                .todo
                .reading
                .is_empty()
        );
    }
}

#[test]
fn whatever_is_both_done_and_unknown_counts_as_done() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let all = chapters();
    let low = [CoverageGap {
        next: GapNext::FillLow,
        ..gap(CoverageStage::CloseCheck, CoverageState::Low, 1, Vec::new())
    }];
    let mut scope = scope(&blocks, &all);
    let mut planned = work(&ReviewRange::Book {}, &scope);
    scope.gaps = &low;
    planned.second_look = work(&EVERY_GAP, &scope).second_look;
    planned.confirm_unknown = true;
    let none = Work::default();

    let left = remaining(&planned, &none, &none);
    assert_eq!(left.todo.second_look, planned.second_look);
    // 低把握的结果不明：另放。
    let unknown = Work {
        second_look: planned.second_look.clone(),
        ..Work::default()
    };
    let left = remaining(&planned, &none, &unknown);
    assert!(left.todo.second_look.is_empty());
    assert_eq!(left.held.second_look, planned.second_look);

    let left = remaining(&planned, &planned, &planned);
    assert_eq!(left.todo, Work::default());
    assert_eq!(left.held, Work::default());

    // 只剩低把握的，也算有事可做。
    let only = Work {
        second_look: planned.second_look.clone(),
        ..Work::default()
    };
    assert!(!only.is_empty());
}

#[test]
fn a_gone_chapter_is_handed_back_from_the_gaps() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let all = chapters();
    // 章没了，两处只认出一处。
    let spans = vec![span((101, 0), (101, 10)), span((999, 0), (999, 1))];
    for missed in [
        gap(
            CoverageStage::CloseCheck,
            CoverageState::Unchecked,
            9,
            spans.clone(),
        ),
        read_gap(CoverageState::Unchecked, 9, spans),
    ] {
        let gaps = [missed.clone()];
        let mut scope = scope(&blocks, &all);
        scope.gaps = &gaps;
        assert_eq!(work(&EVERY_GAP, &scope).unmatched, [missed]);
    }
    let asked = ReviewRange::Gaps {
        chapters: vec![cid(1), cid(9)],
        states: Vec::new(),
    };
    assert_eq!(
        work(&asked, &scope(&blocks, &all)).missing_chapters,
        [cid(9)]
    );
}

#[test]
fn changes_only_redoes_the_book_for_a_rewrite_and_skips_chapters_without_words() {
    let mut draft = draft();
    draft.chapters[1] = vec![(100, Role::Body, "　　".to_owned())];
    let blocks = chunk(&draft.view(), &[]);
    let all = chapters();
    let grades = [
        (Some(cid(1)), Grade::Rewritten),
        (Some(cid(2)), Grade::Rewritten),
    ];
    let mut scope = scope(&blocks, &all);
    scope.changes.grades = &grades;
    let changes = work(&ReviewRange::Changes {}, &scope);
    assert_eq!(modes(&changes), [full(2)]);
    assert_eq!(changes.steps, BOOK_STEPS);
}

#[test]
fn a_chapter_listed_window_by_window_is_counted_once() {
    let (planned, _) = windowed();
    assert_eq!(planned.counts().reread, 1);
}

#[test]
fn every_place_of_one_gap_is_read() {
    let draft = draft();
    let blocks = chunk(&draft.view(), &[]);
    let all = chapters();
    // 一处缺口带同一章里两处位置，落在两个块里。
    let spans = vec![span((101, 0), (101, 500)), span((110, 0), (110, 500))];
    let ask = |gap: CoverageGap| {
        let gaps = [gap];
        let mut scope = scope(&blocks, &all);
        scope.gaps = &gaps;
        work(&EVERY_GAP, &scope)
    };
    let close = ask(gap(
        CoverageStage::CloseCheck,
        CoverageState::Unchecked,
        1,
        spans.clone(),
    ));
    assert_eq!(blocks_of(&blocks, &close), [2, 3]);
    assert!(close.unmatched.is_empty());
    let read = ask(read_gap(CoverageState::Unchecked, 1, spans));
    let at = |paragraph| Position {
        paragraph: pid(paragraph),
        start: 0,
        end: 500,
    };
    assert_eq!(read.reading[0].own, [at(101), at(110)]);
}
