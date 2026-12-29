//! 一次只答真正问过编辑的那件事。
mod novels;
mod versions;
use super::support::*;
use ai7_docx::{export::comment_digest, model::Document};
use ai7_protocol::ids::MarkId;
use ai7_reading::returned::{
    Chapter, Draft, Input, Issue, OldParagraph, Place, Preview, RevisionOrigin, VersionReasons,
};

fn with_book(case: &Case, doc: &Document, check: impl FnOnce(&[OldParagraph<'_>], &Draft<'_>)) {
    let old: Vec<_> = case
        .ids
        .iter()
        .zip(&case.old)
        .map(|(&id, text)| OldParagraph { id, text })
        .collect();
    let draft = Draft::new(doc, &old, &case.ledger, &case.signers);
    check(&old, &draft);
}
fn preview<'a>(case: &'a Case, old: &'a [OldParagraph<'a>], draft: &'a Draft<'a>) -> Preview<'a> {
    try_preview(case, old, draft).unwrap()
}
fn try_preview<'a>(
    case: &'a Case,
    old: &'a [OldParagraph<'a>],
    draft: &'a Draft<'a>,
) -> Result<Preview<'a>, ai7_reading::returned::ReviewError> {
    Preview::new(
        Input {
            old,
            old_chapters: &case.old_chapters,
            new_chapters: &case.new_chapters,
            held: &case.held,
            digest: comment_digest,
            grade: &|_, _| ai7_reading::returned::Grade::Changed,
        },
        draft,
    )
}

fn chapter(number: u32, paragraphs: std::ops::Range<usize>) -> Chapter {
    Chapter {
        number: Some(number),
        volume: 0,
        paragraphs,
    }
}

fn conflict() -> (Case, Document) {
    let old = [
        "远处有位挑担的老人正走上山岗",
        "城东的闸门应于三月初开放",
        "城东的闸门应于四月初开放",
        "大家一起去村里找守门人。",
    ];
    let mut case = Case::new(&old);
    for word in ["城东", "闸门", "开放"] {
        case.held
            .push(held(MarkId::random(), span(case.ids[1], old[1], word)));
    }
    let doc = document(
        &[
            vec![t(old[0])],
            vec![t("城东的闸门应于五月初开放")],
            vec![t(old[1])],
            vec![t(old[3])],
        ],
        vec![],
    );
    (case, doc)
}

#[test]
fn a_choice_recomputes_all_affected_quotes_and_cannot_be_replayed() {
    let (case, doc) = conflict();
    with_book(&case, &doc, |old, draft| {
        let mut p = preview(&case, old, draft);
        assert_eq!(p.questions().len(), 1);
        let q = p.questions()[0].clone();
        assert!(matches!(q.issue(),Issue::Origin{old,new} if old==&[1,2] && new==&[1,2]));
        assert_eq!(q.affected().len(), 3);
        assert!(
            p.report()
                .held
                .iter()
                .all(|m| matches!(m.place, Place::Relocate { .. }))
        );
        assert!(
            preview(&case, old, draft)
                .match_paragraphs(&q, &[1], &[1])
                .is_err()
        );
        assert!(p.match_paragraphs(&q, &[1], &[3]).is_err());
        assert_eq!(p.operations(), 0);
        p.match_paragraphs(&q, &[1], &[1]).unwrap();
        assert_eq!(p.operations(), 1);
        assert!(
            p.report()
                .held
                .iter()
                .all(|m| matches!(m.place,Place::Kept(a) if a.paragraph==1))
        );
        assert!(p.match_paragraphs(&q, &[2], &[2]).is_err());
        assert_eq!(p.questions().len(), 1);
        let q = p.questions()[0].clone();
        p.match_paragraphs(&q, &[2], &[2]).unwrap();
        assert!(p.questions().is_empty());
        assert_eq!(p.operations(), 2);
    });
}

#[test]
fn the_eleventh_decision_only_recommends_the_alternative() {
    for n in [10, 11] {
        let old: Vec<_> = (0..n)
            .map(|i| format!("停靠在第{i}个渡口的客船准备出发。"))
            .collect();
        let mut case = Case::new(&old.iter().map(String::as_str).collect::<Vec<_>>());
        for i in 0..n {
            case.held
                .push(held(MarkId::random(), span(case.ids[i], &old[i], "客船")));
        }
        let doc = document(
            &old.iter()
                .map(|s| vec![t(&s.replace("客船", "渔舟"))])
                .collect::<Vec<_>>(),
            vec![],
        );
        with_book(&case, &doc, |old, draft| {
            let mut p = preview(&case, old, draft);
            assert_eq!(p.questions().len(), n, "{:?}", p.questions());
            assert_eq!(p.recommend_version(), n == 11);
            assert!(p.ready());
            assert_eq!(p.operations(), 0);
            let first = p.questions()[0].clone();
            p.leave_unchecked(&first).unwrap();
            assert_eq!(p.operations(), 1);
            assert_eq!(p.unchecked().len(), 1);
            assert_eq!(p.questions().len(), n - 1);
            assert_eq!(p.recommend_version(), n == 11);
            assert!(matches!(p.report().held[0].place, Place::Relocate { .. }));
        })
    }
}

/// 每段用字都不相同，去向只有一种解释。
fn unlike(n: usize) -> Vec<String> {
    (0..n as u32)
        .map(|i| {
            (0..24)
                .map(|k| char::from_u32(0x4e00 + i * 24 + k).unwrap())
                .collect()
        })
        .collect()
}

fn reasons(old: &[String], new: &[String], marks: usize) -> (VersionReasons, bool, usize) {
    let mut case = Case::new(&old.iter().map(String::as_str).collect::<Vec<_>>());
    for i in 0..marks {
        let word: String = old[i].chars().skip(8).take(3).collect();
        case.held
            .push(held(MarkId::random(), span(case.ids[i], &old[i], &word)));
    }
    let doc = document(&new.iter().map(|s| vec![t(s)]).collect::<Vec<_>>(), vec![]);
    let mut seen = None;
    with_book(&case, &doc, |old, draft| {
        let p = preview(&case, old, draft);
        // 只推荐。正文没有疑问，两条路都还能走，也没有替编辑作任何决定。
        assert!(p.ready() && p.operations() == 0);
        seen = Some((
            p.version_reasons(),
            p.recommend_version(),
            p.questions().len(),
        ));
    });
    seen.unwrap()
}

#[test]
fn a_large_cut_recommends_a_new_version_even_without_questions() {
    // 至少十段，且不少于有字旧段的五分之一。两条都要满足。
    for (total, cut, expected) in [
        (50, 10, true),
        (50, 9, false),
        (51, 10, false),
        (60, 11, false),
        (60, 12, true),
        (9, 8, false),
        (12, 12, true),
        (200, 180, true),
    ] {
        let old = unlike(total);
        let (why, recommended, questions) = reasons(&old, &old[cut..], 0);
        assert_eq!(questions, 0, "{total} {cut}");
        assert_eq!(
            why,
            VersionReasons {
                questions: false,
                removed: expected
            },
            "{total} {cut}"
        );
        assert_eq!(recommended, expected);
    }
}

#[test]
fn blank_moved_joined_and_rewritten_paragraphs_are_not_a_cut() {
    let old = unlike(50);
    // 空段既不凑成删稿，也不冲淡比例。
    let mut spaced: Vec<_> = old.iter().flat_map(|s| [s.clone(), "　".into()]).collect();
    let few: Vec<_> = old[9..].to_vec();
    assert!(!reasons(&spaced, &few, 0).0.removed);
    assert!(reasons(&spaced, &old[10..], 0).0.removed);
    spaced.retain(|s| !s.trim().is_empty());
    assert_eq!(spaced, old);

    let mut moved = old.clone();
    moved.rotate_left(20);
    let joined: Vec<_> = old.chunks(2).map(|c| c.concat()).collect();
    let split: Vec<String> = old
        .iter()
        .flat_map(|s| {
            let c: Vec<_> = s.chars().collect();
            [c[..12].iter().collect(), c[12..].iter().collect()]
        })
        .collect();
    let edited: Vec<_> = old
        .iter()
        .map(|s| s.chars().skip(1).chain(['。']).collect())
        .collect();
    let mut added = old.clone();
    added.extend(unlike(90).drain(50..));
    for new in [&old, &moved, &joined, &split, &edited, &added] {
        let (why, recommended, _) = reasons(&old, new, 0);
        assert_eq!(why, VersionReasons::default());
        assert!(!recommended);
    }
}

#[test]
fn both_reasons_are_reported_separately() {
    let old = unlike(60);
    let change = |new: &mut Vec<String>, n: usize| {
        for s in new.iter_mut().take(n) {
            let word: String = s.chars().skip(8).take(3).collect();
            *s = s.replace(&word, "渔舟");
        }
    };
    for (marks, cut) in [(11, 0), (11, 12), (10, 12), (10, 0)] {
        let mut new = old[..60 - cut].to_vec();
        change(&mut new, marks);
        let (why, recommended, questions) = reasons(&old, &new, marks);
        assert_eq!(questions, marks);
        assert_eq!((why.questions, why.removed), (marks > 10, cut > 0));
        assert_eq!(recommended, marks > 10 || cut > 0);
    }
}

#[test]
fn ambiguous_body_blocks_both_paths_and_invalidates_the_old_preview() {
    let (mut case, mut doc) = conflict();
    case.old.push("小船靠岸。".into());
    let id = ai7_protocol::ids::ParagraphId::random();
    case.ids.push(id);
    case.ledger
        .push(suggested(MarkId::random(), id, "小船靠岸。", 1, "船", "艇"));
    let extra = document(&[vec![t("小"), del("匿名", "船"), t("靠岸。")]], vec![]);
    doc.paragraphs.extend(extra.paragraphs);
    doc.revisions.extend(extra.revisions);
    with_book(&case, &doc, |old, draft| {
        let mut p = preview(&case, old, draft);
        assert!(!p.ready());
        versions::assert_blocked(&p);
        assert_eq!(draft.texts()[4], "小船靠岸。");
        let body = p
            .questions()
            .iter()
            .find(|q| matches!(q.issue(), Issue::Body(0)))
            .unwrap()
            .clone();
        let pair = p
            .questions()
            .iter()
            .find(|q| matches!(q.issue(), Issue::Origin { .. }))
            .unwrap()
            .clone();
        assert!(p.match_paragraphs(&pair, &[1], &[1]).is_err());
        assert!(p.leave_unchecked(&body).is_err());
        assert!(p.decide_body(&[]).is_err());
        let next = p.decide_body(&[(&body, RevisionOrigin::Author)]).unwrap();
        assert_eq!(next.texts()[4], "小靠岸。");
        assert!(!p.ready());
        let mut now = preview(&case, old, &next);
        assert!(now.ready());
        assert_eq!(now.operations(), 1);
        assert!(now.match_paragraphs(&pair, &[1], &[1]).is_err());
        assert!(
            p.decide_body(&[(&body, RevisionOrigin::Suggestion)])
                .is_err()
        );
    });
}

fn carbon_copies(n: usize, notes: &[usize]) -> (Case, Document) {
    let words = (0..n + 4)
        .map(|i| {
            (0..42)
                .map(|j| char::from_u32((0x4e00 + i * 42 + j) as u32).unwrap())
                .collect::<String>()
        })
        .collect::<Vec<_>>();
    let mut case = Case::new(&words.iter().map(String::as_str).collect::<Vec<_>>());
    case.old_chapters = vec![chapter(2, 0..n + 2), chapter(9, n + 2..n + 4)];
    case.new_chapters = vec![chapter(2, 0..n + 2), chapter(9, n + 2..2 * n + 4)];
    let mut text = words.clone();
    text.splice(n + 3..n + 3, words[1..=n].iter().cloned());
    for i in 1..=n {
        let mark = MarkId::random();
        // 每三字改一字，圈定的两个字未变。
        text[i] = text[i]
            .chars()
            .enumerate()
            .map(|(at, c)| if at % 3 == 0 { '龟' } else { c })
            .collect();
        case.held
            .push(held(mark, span(case.ids[i], &words[i], &words[i][3..9])));
        for r in 1..=2 {
            case.held.push(held(
                MarkId::random(),
                span(case.ids[i], &words[i], &words[i][3 + r * 9..9 + r * 9]),
            ));
        }
        if i == 1 && !notes.is_empty() {
            let note = comment(1, EDITOR, "复查见原图〔1〕");
            let mut row = noted(mark, case.ids[1], &note);
            row.quote = words[1][3..9].into();
            case.ledger.push(row);
        }
    }
    let mut content = text.iter().map(|s| vec![t(s)]).collect::<Vec<_>>();
    let mut comments = vec![];
    for (k, &i) in notes.iter().enumerate() {
        comments.push(comment(1, EDITOR, "复查见原图〔1〕"));
        let s = &text[i];
        content[i] = vec![
            t(&s[..3]),
            Piece::Start(k),
            t(&s[3..9]),
            Piece::End(k),
            t(&s[9..]),
        ];
    }
    (case, document(&content, comments))
}

#[test]
fn only_a_converging_record_anchor_and_chapter_can_settle_a_copy() {
    for (places, clear) in [
        (&[1][..], true),
        (&[4], false),
        (&[1, 4], false),
        (&[], false),
    ] {
        let (case, doc) = carbon_copies(1, places);
        with_book(&case, &doc, |old, draft| {
            let p = preview(&case, old, draft);
            assert_eq!(
                p.pairing().heir(1),
                clear.then_some(1),
                "{places:?} {:?}",
                p.pairing().links()
            );
            assert_eq!(p.questions().is_empty(), clear);
            assert_eq!(p.operations(), 0);
            if clear {
                assert!(
                    p.report()
                        .held
                        .iter()
                        .all(|m| matches!(m.place,Place::Kept(a) if a.paragraph==1)),
                    "{:?}",
                    p.report().held
                );
            }
        });
    }
    let (mut case, doc) = carbon_copies(1, &[1]);
    case.new_chapters[1].number = Some(2);
    with_book(&case, &doc, |old, draft| {
        assert_eq!(preview(&case, old, draft).pairing().heir(1), None);
    });
}

#[test]
fn a_deleted_original_does_not_give_an_isolated_copy_its_marks() {
    let (mut case, _) = carbon_copies(1, &[]);
    case.new_chapters = vec![chapter(2, 0..2), chapter(9, 2..5)];
    let doc = document(&[0, 2, 3, 1, 4].map(|i| vec![t(&case.old[i])]), vec![]);
    with_book(&case, &doc, |old, draft| {
        let p = preview(&case, old, draft);
        assert_eq!(p.questions().len(), 1);
        assert_eq!(p.questions()[0].affected().len(), 3);
        assert_eq!(p.pairing().heir(1), None);
        assert!(
            p.report()
                .held
                .iter()
                .all(|m| matches!(m.place, Place::Relocate { .. }))
        );
    })
}

#[test]
fn twelve_parallel_copies_with_thirty_six_marks_can_be_settled_together() {
    let (case, doc) = carbon_copies(12, &[]);
    with_book(&case, &doc, |old, draft| {
        let mut p = preview(&case, old, draft);
        assert_eq!(p.questions().len(), 1, "{:?}", p.pairing().links());
        let q = p.questions()[0].clone();
        assert!(matches!(q.issue(),Issue::Copies{old,..} if *old==(1..13)));
        assert_eq!(q.affected().len(), 36);
        assert!(!p.recommend_version());
        assert!(p.choose_copy(&q, 2).is_err());
        p.choose_copy(&q, 0).unwrap();
        assert_eq!(p.operations(), 1);
        assert!(p.questions().is_empty(), "{:?}", p.questions());
        for (i, h) in p.report().held.iter().enumerate() {
            assert!(
                matches!(h.place, Place::Kept(at) if at.paragraph==1+i/3),
                "{h:?}"
            );
        }
    });
    // 一条批注明明在另一列，不能用一次操作抹掉它。
    let (case, doc) = carbon_copies(12, &[1]);
    with_book(&case, &doc, |old, draft| {
        let mut p = preview(&case, old, draft);
        assert_eq!(p.questions().len(), 1);
        let q = p.questions()[0].clone();
        assert!(!p.recommend_version());
        p.match_paragraphs(&q, &[6], &[6]).unwrap();
        assert_eq!(p.questions().len(), 2);
        assert!(!p.recommend_version());
    });
    let (case, doc) = carbon_copies(12, &[15]);
    with_book(&case, &doc, |old, draft| {
        let p = preview(&case, old, draft);
        assert!(p.questions().len() > 1);
        assert!(
            p.questions()
                .iter()
                .all(|q| !matches!(q.issue(),Issue::Copies{old,..} if old.contains(&1)))
        );
    });
}

#[test]
fn only_the_same_quote_at_the_same_source_position_can_be_grouped() {
    let old = [
        "停靠在渡口的客船准备驶向河对岸。",
        "离开大海的客船明天会带着新的旅客回来。",
    ];
    let mut case = Case::new(&old);
    let file = document(
        &[vec![t("停靠在渡口的渔舟准备驶向河对岸。")], vec![t(old[1])]],
        vec![],
    );
    for _ in 0..11 {
        case.held
            .push(held(MarkId::random(), span(case.ids[0], old[0], "客船")));
    }
    with_book(&case, &file, |old, draft| {
        let mut p = preview(&case, old, draft);
        assert_eq!(p.questions().len(), 1);
        assert_eq!(p.questions()[0].affected().len(), 11);
        assert!(!p.recommend_version());
        let q = p.questions()[0].clone();
        p.leave_unchecked(&q).unwrap();
        assert_eq!(p.operations(), 1);
        assert_eq!(p.unchecked().len(), 1);
        assert_eq!(p.report().held.len(), 11);
        assert!(
            p.report()
                .held
                .iter()
                .all(|h| matches!(h.place, Place::Relocate { .. }))
        );
    });
}

#[test]
fn locating_a_quote_cannot_borrow_a_different_paragraph() {
    let old = [
        "停靠在渡口的客船准备驶向河对岸。",
        "离开大海的客船明天会带着新的旅客回来。",
    ];
    let mut case = Case::new(&old);
    let file = document(
        &[vec![t("停靠在渡口的渔舟准备驶向河对岸。")], vec![t(old[1])]],
        vec![],
    );
    case.held
        .push(held(MarkId::random(), span(case.ids[0], old[0], "客船")));
    with_book(&case, &file, |old, draft| {
        let mut p = preview(&case, old, draft);
        let q = p.questions()[0].clone();
        let wrong = ai7_reading::returned::At {
            paragraph: 1,
            range: span(case.ids[1], old[1].text, "客船").range,
        };
        assert!(p.locate(&q, wrong).is_err());
        assert_eq!(p.operations(), 0);
    });
}

#[test]
fn bare_revision_numbers_do_not_authorize_another_preview() {
    let mut case = Case::new(&["小船靠岸。"]);
    case.ledger.push(suggested(
        MarkId::random(),
        case.ids[0],
        "小船靠岸。",
        1,
        "船",
        "艇",
    ));
    let mut doc = document(&[vec![t("小"), del("匿名", "船"), t("靠岸。")]], vec![]);
    doc.revisions[0].author = None;
    with_book(&case, &doc, |old, draft| {
        assert_eq!(draft.pending_revisions(), &[0]);
        let raw = Draft::with_confirmed(
            &doc,
            old,
            &case.ledger,
            &case.signers,
            &[(0, RevisionOrigin::Author)].into(),
        );
        assert_eq!(raw.texts(), ["小靠岸。"]);
        assert!(try_preview(&case, old, &raw).is_err());
    });
}

#[test]
fn the_editor_records_the_actual_changed_range_without_changing_the_original_report() {
    use ai7_reading::returned::{Answer, At, Decision, Impact, ManualAnswer};
    use ai7_text::TextRange;
    let mark = MarkId::random();
    let original = "松林里的夜色格外寂静。";
    let other = "第二处写的也是松林，风声穿过了树梢。";
    let mut case = Case::new(&[original, other]);
    case.ledger
        .push(suggested(mark, case.ids[0], original, 4, "", "还很"));
    for changed in ["松林里的尤😀夜色格外寂静。", "松林里的尤😀夜色格外安静。"]
    {
        let file = document(&[vec![t(changed)], vec![t(other)]], vec![]);
        with_book(&case, &file, |old, draft| {
            let mut p = preview(&case, old, draft);
            let q = p
                .questions()
                .iter()
                .find(|q| matches!(q.issue(), Issue::Check(Impact::Response(0))))
                .unwrap()
                .clone();
            let answer = |paragraph, start, end| {
                ManualAnswer::Other(At {
                    paragraph,
                    range: TextRange::new(start, end),
                })
            };
            for wrong in [
                answer(1, 4, 7),
                answer(0, 4, 6),
                answer(0, 5, 7),
                answer(0, 0, 1),
                answer(0, 4, 8),
                answer(0, 7, 4),
                answer(0, 4, 4),
            ] {
                assert!(p.confirm_response(&q, wrong).is_err());
            }
            assert_eq!(p.operations(), 0);
            let choice = answer(0, 4, 7);
            p.confirm_response(&q, choice).unwrap();
            assert_eq!(
                p.decisions(),
                &[Decision::Response {
                    mark,
                    answer: choice
                }]
            );
            assert!(p.confirm_response(&q, choice).is_err());
            assert_eq!(p.report().responses[0].answer, Answer::Unsure);
            assert_eq!(draft.texts()[0], changed);
        });
    }
}
