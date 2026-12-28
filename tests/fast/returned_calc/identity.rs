//! 碰巧改出同文，不能把第一处的处置带到第二处。
use super::support::*;
use ai7_protocol::ids::MarkId;
use ai7_reading::returned::{Answer, CommentFate, Place};

#[test]
fn the_march_comment_is_not_inherited_at_the_other_gate() {
    let march = "城东的闸门应于三月初开放";
    let april = "城东的闸门应于四月初开放";
    let may = "城东的闸门应于五月初开放";
    for headings in [false, true] {
        for collision in [false, true] {
            for ledger in ["none", "stripped", "visible"] {
                let (before, at, other) = if headings {
                    (
                        vec!["第一处安排", march, "第二处安排", april, "两处分别实施"],
                        1,
                        3,
                    )
                } else {
                    (vec![march, april], 0, 1)
                };
                let mut after = before.clone();
                after[at] = may;
                after[other] = if collision {
                    march
                } else {
                    "城东的闸门应于六月初开放"
                };
                let mut case = Case::new(&before);
                let mark = MarkId::random();
                let id = case.ids[at];
                case.held.push(held(mark, span(id, march, "三月")));
                let note = comment(0x1000_0001, EDITOR, "请核实月份〔1〕");
                let mut row = suggested(mark, id, march, 7, "三月", "五月");
                if ledger != "none" {
                    row.comment = noted(mark, id, &note).comment;
                }
                case.ledger.push(row);
                let mut paragraphs: Vec<_> = after.iter().map(|s| vec![t(s)]).collect();
                let mut notes = Vec::new();
                if ledger == "visible" {
                    paragraphs[at] = vec![
                        t("城东的闸门应于"),
                        Piece::Start(0),
                        t("五月"),
                        Piece::End(0),
                        t("初开放"),
                    ];
                    notes.push(note);
                }
                let (report, text) = case.run(&document(&paragraphs, notes));
                assert_eq!(text, after);
                if ledger == "visible" {
                    assert!(
                        matches!(report.comments.as_slice(),[CommentFate::Own{mark:m,..}] if *m==mark)
                    );
                }
                let response = &report.responses[0];
                if collision && ledger != "visible" {
                    assert_eq!(response.answer, Answer::Unsure);
                    assert!(response.at.is_none());
                }
                assert!(
                    matches!(response.answer, Answer::Done | Answer::Unsure),
                    "{headings} {collision} {ledger} {response:?}"
                );
                assert!(
                    response.at.is_none_or(|p| p.paragraph == at),
                    "{response:?}"
                );
                let place = &report.held[0].place;
                assert!(
                    matches!(place,Place::Relocate{near} if near.is_none_or(|p|p.paragraph==at)),
                    "{headings} {collision} {ledger} {place:?}"
                );
            }
        }
    }
}

#[test]
fn an_unchanged_quote_cannot_settle_the_identity_of_the_paragraph() {
    let old = ["城东的闸门应于三月初开放", "城东的闸门应于四月初开放"];
    let new = ["城东的闸门应于五月初开放", old[0]];
    for (before, after) in [(&old, &new), (&new, &old)] {
        let mut case = Case::new(before);
        for (id, text) in case.ids.iter().zip(before) {
            case.held
                .push(held(MarkId::random(), span(*id, text, "闸门")));
        }
        let (report, text) = case.run(&document(&[vec![t(after[0])], vec![t(after[1])]], vec![]));
        assert_eq!(text, after.to_vec());
        assert_eq!(report.held.len(), 2);
        assert!(
            report
                .held
                .iter()
                .all(|h| h.place == Place::Relocate { near: None })
        );
    }
}

#[test]
fn a_unique_gate_keeps_the_quote_and_reports_the_actual_change() {
    use ai7_reading::returned::At;
    use ai7_text::TextRange;
    let old = "城东的闸门应于三月初开放";
    let mut case = Case::new(&[old]);
    let id = case.ids[0];
    case.held
        .push(held(MarkId::random(), span(id, old, "闸门")));
    case.ledger
        .push(suggested(MarkId::random(), id, old, 7, "三月", "五月"));
    let (report, _) = case.run(&document(&[vec![t("城东的闸门应于五月初开放")]], vec![]));
    assert_eq!(
        report.held[0].place,
        Place::Kept(At {
            paragraph: 0,
            range: TextRange::new(3, 5)
        })
    );
    assert_eq!(report.responses[0].answer, Answer::Done);
    assert_eq!(
        report.responses[0].at,
        Some(At {
            paragraph: 0,
            range: TextRange::new(7, 9)
        })
    );
}

#[test]
fn a_disputed_split_inside_one_chapter_does_not_delete_the_whole_chapter() {
    use ai7_reading::returned::{Chapter, ChapterKind};
    let a = "清晨码头上小船缓缓离开了渡口岸边的人还在挥手告别";
    let b = "西边墙头的藤蔓已经枯了松树依旧显得苍翠挺拔";
    let text = format!("{a}{b}");
    for (old, new) in [
        (vec![text.as_str(), a, b], vec![a, b, text.as_str()]),
        (
            vec!["城东的闸门应于三月初开放", "城东的闸门应于四月初开放"],
            vec!["城东的闸门应于五月初开放", "城东的闸门应于三月初开放"],
        ),
        (
            vec!["城东的闸门应于三月初开放", "城东的闸门应于四月初开放"],
            vec!["城东的闸门应于十二月初开放", "城东的闸门应于三月初开放"],
        ),
    ] {
        for (before, after) in [(&old, &new), (&new, &old)] {
            let mut case = Case::new(before);
            let chapter = Chapter {
                number: Some(7),
                volume: 1,
                paragraphs: 0..before.len(),
            };
            case.old_chapters.push(chapter.clone());
            case.new_chapters.push(chapter);
            let mark = MarkId::random();
            let quote = before[0].chars().take(4).collect::<String>();
            case.held
                .push(held(mark, span(case.ids[0], before[0], &quote)));
            let doc = after.iter().map(|x| vec![t(x)]).collect::<Vec<_>>();
            let (report, actual) = case.run(&document(&doc, vec![]));
            assert_eq!(actual, *after);
            assert!(matches!(report.held[0].place, Place::Relocate { .. }));
            assert_eq!(report.chapters.len(), 1, "{:?}", report.chapters);
            let c = &report.chapters[0];
            assert_eq!(
                (c.old, c.new, c.kind, c.moved),
                (Some(0), Some(0), ChapterKind::Changed, false)
            );
        }
    }
}

#[test]
fn a_chapter_needs_a_majority_of_old_characters_once_even_across_a_split() {
    use ai7_reading::returned::{Chapter, ChapterKind};
    let before = "甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉";
    let (a, b) = before.split_at(24);
    let unrelated = "夜雨过后，行人沿着河岸走向旧时的城门。".repeat(6);
    let chapter = |n, paragraphs| Chapter {
        number: Some(n),
        volume: 0,
        paragraphs,
    };
    for length in [19, 20, 21, 2_000] {
        let deleted = "雪".repeat(length);
        let mut case = Case::new(&[before, &deleted]);
        case.old_chapters.push(chapter(3, 0..2));
        case.new_chapters.push(chapter(3, 0..3));
        let pieces = [vec![t(a)], vec![t(b)], vec![t(&unrelated)]];
        let (report, _) = case.run(&document(&pieces, vec![]));
        let observed: Vec<_> = report.chapters.iter().map(|c| c.kind).collect();
        if length < 20 {
            assert_eq!(observed, [ChapterKind::Changed]);
        } else {
            assert_eq!(
                observed,
                [ChapterKind::Removed, ChapterKind::Added],
                "被删 {length} 字"
            );
        }
    }
    let mut case = Case::new(&[before]);
    case.old_chapters.push(chapter(5, 0..1));
    case.new_chapters = vec![chapter(5, 0..1), chapter(6, 1..2)];
    // 前半截多一个字、少一个字或加入非 BMP 字符时，后半截仍属于第二章。
    for head in [
        a.to_owned(),
        format!("新{a}"),
        a[3..].to_owned(),
        format!("𠮷{a}"),
    ] {
        let pieces = [vec![t(&head)], vec![t(b)]];
        let (report, _) = case.run(&document(&pieces, vec![]));
        let observed: Vec<_> = report.chapters.iter().map(|c| (c.new, c.kind)).collect();
        assert_eq!(
            observed,
            [
                (Some(1), ChapterKind::Changed),
                (Some(0), ChapterKind::Added)
            ],
            "前段 {head}"
        );
    }
}

#[test]
fn a_repeated_reply_alone_cannot_identify_an_unrelated_chapter() {
    use ai7_reading::returned::{Chapter, ChapterKind};
    let before = "秋风卷起落叶，树梢传来几声鸟鸣。".repeat(130);
    let after = "轮船收起铁锚，水手慢慢爬上桅杆。".repeat(130);
    let mut case = Case::new(&[&before, "好。", "好。"]);
    let chapter = Chapter {
        number: Some(1),
        volume: 0,
        paragraphs: 0..3,
    };
    case.old_chapters.push(chapter.clone());
    case.new_chapters.push(chapter);
    let (report, _) = case.run(&document(
        &[vec![t("好。")], vec![t("好。")], vec![t(&after)]],
        vec![],
    ));
    let kinds: Vec<_> = report.chapters.iter().map(|c| c.kind).collect();
    assert_eq!(kinds, [ChapterKind::Removed, ChapterKind::Added]);
}

#[test]
fn a_long_chapter_can_split_after_independent_edits_at_both_ends() {
    use ai7_reading::returned::{Chapter, ChapterKind};
    let original = format!("{}{}", "甲".repeat(900), "乙".repeat(1200));
    let chapter = |n, paragraphs| Chapter {
        number: Some(n),
        volume: 0,
        paragraphs,
    };
    let mut case = Case::new(&[&original]);
    case.old_chapters.push(chapter(1, 0..1));
    case.new_chapters = vec![chapter(1, 0..1), chapter(2, 1..2)];
    for delta in [0, 1, 3] {
        let first = format!("丙{}", "甲".repeat(899 + delta));
        let second = format!("{}丁", "乙".repeat(1199));
        let pieces = [vec![t(&first)], vec![t(&second)]];
        let (report, _) = case.run(&document(&pieces, vec![]));
        let observed: Vec<_> = report.chapters.iter().map(|c| (c.new, c.kind)).collect();
        assert_eq!(
            observed,
            [
                (Some(1), ChapterKind::Changed),
                (Some(0), ChapterKind::Added)
            ],
            "前段多 {delta} 字"
        );
    }
}

#[test]
fn resync_after_an_insertion_keeps_a_majority_by_one_character() {
    use ai7_reading::returned::{Chapter, ChapterKind};
    let original: String = (0..2100)
        .map(|i| char::from_u32(0x4e00 + i).unwrap())
        .collect();
    let chapter = |n, paragraphs| Chapter {
        number: Some(n),
        volume: 0,
        paragraphs,
    };
    let mut case = Case::new(&[&original]);
    case.old_chapters.push(chapter(1, 0..1));
    case.new_chapters = vec![chapter(1, 0..1), chapter(2, 1..2)];
    let (x, y) = original.split_at(1049 * '中'.len_utf8());
    for first in [
        format!("新{x}"),
        format!("🪶{x}"),
        x.chars().skip(1).collect(),
    ] {
        let pieces = [vec![t(&first)], vec![t(y)]];
        let (report, _) = case.run(&document(&pieces, vec![]));
        let observed: Vec<_> = report.chapters.iter().map(|c| (c.new, c.kind)).collect();
        assert_eq!(
            observed,
            [
                (Some(1), ChapterKind::Changed),
                (Some(0), ChapterKind::Added)
            ]
        );
    }
}
