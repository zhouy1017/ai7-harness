use ai7_reading::windows::{
    Calibration, ChapterGate, Ending, Gate, Limits, Next, NoRoom, Role, Route, Window, account,
    count, plan, release,
};

use super::{Draft, cid, even, pid};

/// 一本书，每章 `chars` 字。
fn book(chapters: u32, chars: usize) -> Draft {
    Draft {
        chapters: (0..chapters)
            .map(|at| even(at * 100, 10, chars / 10))
            .collect(),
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

fn chars(window: &Window) -> u32 {
    window.parts.iter().map(|one| one.chars).sum()
}

fn covered(draft: &Draft, windows: &[Window]) -> String {
    windows
        .iter()
        .flat_map(|window| &window.parts)
        .flat_map(|part| &part.own)
        .map(|&at| draft.text_of(at))
        .collect()
}

#[test]
fn the_whole_book_is_one_window_when_it_fits_context_and_output() {
    let draft = book(4, 5000);
    let windows = plan(&draft.view(), limits(128_000), Calibration::default()).unwrap();
    assert_eq!(windows.len(), 1);
    assert_eq!(windows[0].parts.len(), 4);
    assert_eq!(covered(&draft, &windows), draft.body());
}

#[test]
fn output_length_splits_a_book_that_the_context_would_hold() {
    let draft = book(30, 5000);
    // 15 万字远小于输入容量，但 32000 的输出写不下 30 章的条目。
    let windows = plan(&draft.view(), limits(32_000), Calibration::default()).unwrap();
    assert!(windows.len() > 2);
    assert_eq!(covered(&draft, &windows), draft.body());
    for window in &windows {
        let written = window.parts.len() * 1100 + chars(window) as usize / 5;
        assert!(written <= 19_200, "{written}");
        assert!(window.parts.iter().all(|one| one.split.is_none()));
    }
}

#[test]
fn windows_are_even_and_the_last_one_is_not_tiny() {
    let draft = book(21, 5000);
    let windows = plan(&draft.view(), limits(32_000), Calibration::default()).unwrap();
    let sizes: Vec<u32> = windows.iter().map(chars).collect();
    let (least, most) = (sizes.iter().min().unwrap(), sizes.iter().max().unwrap());
    assert!(most - least <= 5000, "{sizes:?}");
}

#[test]
fn a_volume_boundary_is_preferred_to_a_chapter_boundary() {
    let draft = book(12, 5000);
    let mut chapters = draft.view();
    for (at, chapter) in chapters.iter_mut().enumerate() {
        chapter.volume = Some(u32::from(at >= 5));
    }
    let windows = plan(&chapters, limits(20_000), Calibration::default()).unwrap();
    let starts: Vec<_> = windows.iter().map(|one| one.parts[0].chapter).collect();
    assert!(starts.contains(&Some(cid(5))), "{windows:#?}");
}

#[test]
fn a_volume_boundary_does_not_leave_a_tiny_window() {
    // 11 章要三个窗口：照卷部在第 1 章后面断也排得下，但那个窗口只有一章。
    let draft = book(11, 5000);
    let mut chapters = draft.view();
    for (at, chapter) in chapters.iter_mut().enumerate() {
        chapter.volume = Some(u32::from(at >= 1));
    }
    let windows = plan(&chapters, limits(20_000), Calibration::default()).unwrap();
    let sizes: Vec<u32> = windows.iter().map(chars).collect();
    assert!(sizes.iter().all(|&one| one >= 10_000), "{sizes:?}");
}

#[test]
fn a_chapter_too_long_for_one_window_is_split_between_paragraphs_and_marked() {
    let draft = Draft {
        chapters: vec![even(0, 2, 300), even(10, 40, 1000)],
    };
    let windows = plan(&draft.view(), limits(10_000), Calibration::default()).unwrap();
    assert_eq!(covered(&draft, &windows), draft.body());
    let pieces: Vec<_> = windows
        .iter()
        .flat_map(|window| &window.parts)
        .filter(|one| one.chapter == Some(cid(1)))
        .collect();
    assert!(pieces.len() > 1);
    for (number, piece) in pieces.iter().enumerate() {
        assert_eq!(piece.split, Some((number as u32 + 1, pieces.len() as u32)));
        assert!(piece.own.iter().all(|at| at.start == 0));
        let held: u32 = piece.own.iter().map(|&at| count(draft.text_of(at))).sum();
        assert_eq!(piece.chars, held);
    }
}

#[test]
fn each_route_has_its_effective_length_and_calibration_never_passes_it() {
    let draft = book(100, 5000);
    let ask = |route, calibration| {
        let limits = Limits {
            route,
            ..limits(400_000)
        };
        plan(&draft.view(), limits, calibration).unwrap()
    };
    let start = Calibration::default();
    // 50 万字一字一 token：直连还要扣固定部分，客户端的上限更低。
    assert_eq!(ask(Route::Direct, start).len(), 2);
    assert_eq!(ask(Route::ClaudeClient, start).len(), 2);
    assert_eq!(ask(Route::CodexClient, start).len(), 3);
    let mut calibration = start;
    calibration.observe(100_000, 60_000);
    assert_eq!(calibration.tokens(1000), 600);
    assert_eq!(ask(Route::Direct, calibration).len(), 1);
    for window in ask(Route::CodexClient, calibration) {
        assert!(calibration.tokens(chars(&window).into()) <= 195_000);
    }
    // 没有数的、离谱的用量不把窗口撑开。
    calibration.observe(0, 5);
    calibration.observe(5, 0);
    assert_eq!(calibration.tokens(1000), 600);
    calibration.observe(1_000_000, 1);
    assert!(calibration.tokens(1000) >= 300);
}

#[test]
fn usage_above_one_token_a_character_makes_the_windows_smaller() {
    // 实际一字两 token。
    let mut calibration = Calibration::default();
    calibration.observe(10_000, 20_000);

    // 输入先到顶：十万减去预留的输出和固定部分，剩 31_000 token。
    let draft = book(20, 5000);
    let small = Limits {
        context_tokens: 100_000,
        ..limits(64_000)
    };
    let windows = plan(&draft.view(), small, calibration).unwrap();
    assert_eq!(covered(&draft, &windows), draft.body());
    for window in &windows {
        assert!(chars(window) * 2 <= 31_000, "{}", chars(window));
        assert!(!window.oversize);
    }

    // 输出先到顶：64_000 的输出用得上 38_400 token。
    let draft = book(40, 2000);
    let windows = plan(&draft.view(), limits(64_000), calibration).unwrap();
    assert_eq!(covered(&draft, &windows), draft.body());
    for window in &windows {
        let written = window.parts.len() * 1100 + chars(window) as usize / 5;
        assert!(written * 2 <= 38_400, "{written}");
        assert!(!window.oversize);
    }
}

#[test]
fn a_small_context_keeps_room_for_the_reply_and_the_fixed_part() {
    let draft = book(20, 5000);
    let small = Limits {
        context_tokens: 100_000,
        ..limits(64_000)
    };
    let windows = plan(&draft.view(), small, Calibration::default()).unwrap();
    assert_eq!(covered(&draft, &windows), draft.body());
    for window in &windows {
        // 十万减去预留的输出和固定部分。
        assert!(chars(window) <= 31_000, "{}", chars(window));
        assert!(!window.oversize);
    }
}

#[test]
fn a_paragraph_longer_than_a_window_is_cut_between_sentences() {
    let draft = Draft {
        chapters: vec![even(0, 1, 85_000)],
    };
    let small = Limits {
        context_tokens: 100_000,
        ..limits(64_000)
    };
    let windows = plan(&draft.view(), small, Calibration::default()).unwrap();
    assert_eq!(covered(&draft, &windows), draft.body());
    assert_eq!(windows.len(), 3);
    for window in &windows {
        assert!(chars(window) <= 31_000, "{}", chars(window));
        assert!(!window.oversize);
        let own = window.parts.iter().flat_map(|part| &part.own);
        assert!(own.into_iter().all(|&at| draft.text_of(at).ends_with('。')));
    }
}

#[test]
fn a_single_sentence_that_no_window_holds_is_marked_oversize() {
    let draft = Draft {
        chapters: vec![vec![(0, Role::Body, "字".repeat(50_000))]],
    };
    let small = Limits {
        context_tokens: 100_000,
        ..limits(64_000)
    };
    let windows = plan(&draft.view(), small, Calibration::default()).unwrap();
    assert_eq!(covered(&draft, &windows), draft.body());
    assert_eq!(windows.len(), 1);
    assert!(windows[0].oversize);
}

#[test]
fn a_reply_at_the_limit_with_every_chapter_in_it_is_done() {
    let draft = book(3, 1000);
    let windows = plan(&draft.view(), limits(128_000), Calibration::default()).unwrap();
    let all = [Some(cid(0)), Some(cid(1)), Some(cid(2))];
    let done = account(&windows[0], &all, Ending::HitLimit);
    assert_eq!(
        (done.kept, done.missing, done.next),
        (vec![0, 1, 2], vec![], Next::Stop)
    );
}

#[test]
fn a_chapter_without_a_single_character_is_not_asked_for_an_entry() {
    let mut draft = book(3, 1000);
    draft.chapters[1] = even(100, 2, 0);
    let windows = plan(&draft.view(), limits(128_000), Calibration::default()).unwrap();
    let chapters: Vec<_> = windows[0].parts.iter().map(|one| one.chapter).collect();
    assert_eq!(chapters, [Some(cid(0)), Some(cid(2))]);
}

#[test]
fn no_room_is_an_error_not_an_empty_plan() {
    let draft = book(2, 5000);
    let tight = limits(1500);
    assert_eq!(
        plan(&draft.view(), tight, Calibration::default()),
        Err(NoRoom)
    );
}

#[test]
fn replies_are_matched_to_chapters() {
    let draft = book(3, 1000);
    let windows = plan(&draft.view(), limits(128_000), Calibration::default()).unwrap();
    let window = &windows[0];
    let got = [Some(cid(0)), Some(cid(0)), Some(cid(9))];

    let done = account(window, &got, Ending::Complete);
    assert_eq!(
        (done.kept, done.missing, done.next),
        (vec![0], vec![1, 2], Next::Stop)
    );

    let cut = account(window, &got, Ending::HitLimit);
    assert_eq!(cut.kept, [0]);
    let Next::Reopen(rest) = cut.next else {
        panic!("要从下一章界重开")
    };
    assert_eq!(rest.parts, window.parts[1..]);

    assert_eq!(account(window, &[], Ending::HitLimit).next, Next::Smaller);

    let lost = account(window, &got, Ending::Unknown);
    assert_eq!(
        (lost.kept, lost.missing, lost.next),
        (vec![], vec![0, 1, 2], Next::Suspend)
    );
}

#[test]
fn a_reply_at_the_limit_asks_again_only_for_the_chapters_in_between() {
    let draft = book(4, 1000);
    let windows = plan(&draft.view(), limits(128_000), Calibration::default()).unwrap();
    let window = &windows[0];
    assert_eq!(window.parts.len(), 4);
    let cut = account(window, &[Some(cid(0)), Some(cid(2))], Ending::HitLimit);
    assert_eq!((cut.kept, cut.missing), (vec![0, 2], vec![1, 3]));
    let Next::Reopen(rest) = cut.next else {
        panic!("要重开缺的章")
    };
    assert_eq!(
        rest.parts,
        [window.parts[1].clone(), window.parts[3].clone()]
    );
}

#[test]
fn close_check_waits_for_the_ledger_and_says_for_what() {
    let gate = |chapter: u32, has_ledger, windows: &[usize]| ChapterGate {
        chapter: Some(cid(chapter)),
        has_ledger,
        windows: windows.to_vec(),
    };
    let chapters = [
        gate(0, false, &[0]),
        gate(1, false, &[0, 1]),
        gate(2, true, &[1]),
        gate(3, false, &[2]),
        gate(4, false, &[]),
    ];
    // 交出来的逐个给：(第几个窗口, 第几章)。
    let gates = |delivered: &[(usize, u32)], closed: &[usize], stopped| -> Vec<Gate> {
        let delivered: Vec<_> = delivered
            .iter()
            .map(|&(window, at)| (window, Some(cid(at))))
            .collect();
        release(&chapters, &delivered, closed, stopped)
            .into_iter()
            .map(|(_, gate)| gate)
            .collect()
    };
    let go = Gate::Go { ledger: true };
    let wait = |window, stopped| Gate::Wait { window, stopped };
    let bare = Gate::Go { ledger: false };
    assert_eq!(
        gates(&[], &[], None),
        [wait(0, false), wait(0, false), go, wait(2, false), bare]
    );
    // 停在第 2 窗，前面两窗已经收完：没交的不会再来，写明没有底账就查。
    assert_eq!(
        gates(&[], &[0, 1], Some(2)),
        [bare, bare, go, wait(2, true), bare]
    );
    // 分过的章要两截都交了才放行；停在第 1 窗，前面交过的照样放行。
    assert_eq!(
        gates(&[(0, 0), (0, 1)], &[0], Some(1)),
        [go, wait(1, true), go, wait(2, true), bare]
    );
    assert_eq!(
        gates(&[(0, 0), (0, 1), (1, 1)], &[0, 1], None),
        [go, go, go, wait(2, false), bare]
    );
    // 一窗里只交了一章：交了的有底账，漏掉的不算；窗口没收完时照样在等。
    assert_eq!(
        gates(&[(0, 0)], &[], None),
        [go, wait(0, false), go, wait(2, false), bare]
    );
    assert_eq!(
        gates(&[(0, 0), (2, 0)], &[0, 1, 2], None),
        [go, bare, go, bare, bare]
    );
    // 分过的章缺了一截，另一截还没到：先等那一截，到了也只能算没有底账。
    assert_eq!(gates(&[], &[0], None)[1], wait(1, false));
    assert_eq!(gates(&[(1, 1)], &[0, 1], None)[1], bare);
}

#[test]
fn one_odd_usage_figure_does_not_move_the_calibration() {
    let mut calibration = Calibration::default();
    calibration.observe(1000, 600);
    calibration.observe(1000, 620);
    calibration.observe(1000, 640);
    // 中间那一次，不是最后一次。
    calibration.observe(1000, 2900);
    assert_eq!(calibration.tokens(1000), 640);
    // 太高、太低的不采用。
    let before = calibration;
    calibration.observe(1000, 3001);
    calibration.observe(1000, 299);
    assert_eq!(calibration, before);
    // 只记最近几次。
    for _ in 0..5 {
        calibration.observe(1000, 900);
    }
    assert_eq!(calibration.tokens(1000), 900);
}

#[test]
fn a_book_with_volumes_that_fits_is_still_one_window() {
    let draft = book(6, 3000);
    let mut chapters = draft.view();
    for (at, chapter) in chapters.iter_mut().enumerate() {
        chapter.volume = Some((at / 2) as u32);
    }
    let windows = plan(&chapters, limits(128_000), Calibration::default()).unwrap();
    assert_eq!(windows.len(), 1);
}

#[test]
fn a_chapter_that_fits_is_never_split_and_a_part_counts_what_it_holds() {
    let draft = Draft {
        chapters: vec![even(0, 10, 500), even(10, 60, 500), even(100, 10, 500)],
    };
    for output in [20_000, 60_000] {
        let windows = plan(&draft.view(), limits(output), Calibration::default()).unwrap();
        for part in windows.iter().flat_map(|window| &window.parts) {
            assert_eq!(part.split, None, "装得下的章拆开了");
            let held: u32 = part.own.iter().map(|&at| count(draft.text_of(at))).sum();
            assert_eq!(part.chars, held);
        }
    }
}

#[test]
fn a_chapter_that_fits_one_window_stays_together_when_the_book_needs_several() {
    let draft = Draft {
        chapters: (0..3).map(|at| even(at * 100, 50, 1000)).collect(),
    };
    let windows = plan(&draft.view(), limits(32_000), Calibration::default()).unwrap();
    assert_eq!(windows.len(), 3);
    assert_eq!(covered(&draft, &windows), draft.body());
    for part in windows.iter().flat_map(|window| &window.parts) {
        assert_eq!(part.split, None, "装得下的章拆开了");
        assert!(part.whole);
    }
}

#[test]
fn the_scraps_of_a_split_chapter_never_join_the_chapter_before() {
    let mut long: Vec<_> = even(100, 5, 40);
    long.extend(even(200, 60, 1000));
    let draft = Draft {
        chapters: vec![vec![(0, Role::Heading, "第一章".to_owned())], long],
    };
    let windows = plan(&draft.view(), limits(10_000), Calibration::default()).unwrap();
    assert_eq!(covered(&draft, &windows), draft.body());
    for part in windows.iter().flat_map(|window| &window.parts) {
        let chapter = usize::from(part.chapter == Some(cid(1)));
        let own: String = part.own.iter().map(|&at| draft.text_of(at)).collect();
        let all = &draft.chapters[chapter];
        assert!(
            part.own
                .iter()
                .all(|at| all.iter().any(|(id, ..)| pid(*id) == at.paragraph)),
            "别的章的段记到了第 {chapter} 章：{own}"
        );
        // 只有装在一截里的章才算整章。
        assert_eq!(part.whole, chapter == 0);
    }
}
