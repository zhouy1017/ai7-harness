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

fn draft() -> Draft {
    Draft {
        chapters: vec![even(0, 12, 500), even(100, 12, 500), even(200, 12, 500)],
    }
}

fn chapters() -> Vec<Option<ChapterId>> {
    (0..3).map(|at| Some(cid(at))).collect()
}

fn read_modes(work: &Work) -> Vec<(Option<ChapterId>, ReadingMode)> {
    work.reading
        .iter()
        .map(|one| (one.chapter, one.mode))
        .collect()
}

fn blocks_of(blocks: &[Block], work: &Work) -> Vec<usize> {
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
    assert_eq!(all.steps, [BookStep::Reconcile, BookStep::Report]);

    let chosen = ReviewRange::Chapters {
        chapters: vec![cid(1)],
    };
    let one = work(&chosen, &scope);
    assert_eq!(blocks_of(&blocks, &one), [2, 3]);
    assert_eq!(read_modes(&one), [(Some(cid(1)), ReadingMode::Full)]);
    assert!(one.steps.is_empty());
    // 别的章的底账变了不算，选中章的变了才重做汇总。
    let other = [cid(0)];
    scope.facts_changed = &other;
    assert!(work(&chosen, &scope).steps.is_empty());
    let own = [cid(1)];
    scope.facts_changed = &own;
    assert_eq!(work(&chosen, &scope).steps, [BookStep::Reconcile]);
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
            grades: &grades,
            restructured: false,
        },
        ..Scope::default()
    };
    let changed = work(&ReviewRange::Changes {}, &scope);
    assert_eq!(blocks_of(&blocks, &changed), [0, 1, 2, 5]);
    assert_eq!(
        read_modes(&changed),
        [
            (Some(cid(1)), ReadingMode::Update),
            (Some(cid(2)), ReadingMode::Full)
        ]
    );
    assert_eq!(changed.steps, [BookStep::Reconcile, BookStep::Report]);

    // 只有小改：查改过的段，不动章条目和书级步骤。
    scope.changes.grades = &grades[..1];
    let minor = work(&ReviewRange::Changes {}, &scope);
    assert!(minor.reading.is_empty() && minor.steps.is_empty());
    // 只挪了章：书级步骤要更新。编辑选了重新通读：各章整章读。
    scope.changes.restructured = true;
    assert_eq!(work(&ReviewRange::Changes {}, &scope).steps.len(), 2);
    scope.reread_book = true;
    assert_eq!(work(&ReviewRange::Changes {}, &scope).reading.len(), 3);
}

fn gap(stage: CoverageStage, state: CoverageState, chapter: u32, spans: Vec<Span>) -> CoverageGap {
    CoverageGap {
        stage,
        state,
        chapter: Some(cid(chapter)),
        spans,
        why: None,
        task: None,
        finding: None,
        mark: None,
        next: GapNext::Fill,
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
    assert_eq!(all.steps, [BookStep::Reconcile]);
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

    // 续审只做没做完的。
    let done = Work {
        blocks: all.blocks.clone(),
        steps: all.steps.clone(),
        ..Work::default()
    };
    let left = remaining(&all, &done);
    assert!(left.blocks.is_empty() && left.steps.is_empty());
    assert_eq!(left.reading, all.reading);
    assert!(remaining(&all, &all).is_empty());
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
