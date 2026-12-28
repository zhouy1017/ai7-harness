use ai7_docx::model::Document;
use ai7_protocol::ids::{MarkId, ReplyId};
use ai7_reading::returned::{
    Answer, By, Chapter, ChapterKind, CommentFate, Grade, Place, Report, RevisionFate, Row, Why,
};
use ai7_text::TextRange;

use super::support::*;

const HARBOR: &str = "渡口的船工每天天不亮就起来修补渔网。";
const BRIDGE: &str = "石桥头的老樟树下摆着一张旧棋盘。";
const SCHOOL: &str = "放学的孩子沿着河堤一路追着风筝跑。";
const MARKET: &str = "集市上卖豆腐的阿婆总是多给半勺卤汁。";

fn fates(report: &Report) -> &[CommentFate] {
    &report.comments
}

fn own(fate: &CommentFate) -> Option<(MarkId, By)> {
    match fate {
        CommentFate::Own { mark, by, .. } => Some((*mark, *by)),
        _ => None,
    }
}

fn why(fate: &CommentFate) -> Option<Why> {
    match fate {
        CommentFate::Unsettled { why, .. } => Some(*why),
        _ => None,
    }
}

/// 每段一条批注圈住开头两个字。
fn around(paragraphs: &[&str], at: &[(usize, usize)]) -> Vec<Vec<Piece>> {
    let each = paragraphs.iter().enumerate().map(|(nth, text)| {
        let head: String = text.chars().take(2).collect();
        let tail: String = text.chars().skip(2).collect();
        let mine = at.iter().filter(|one| one.0 == nth);
        let mut pieces: Vec<Piece> = mine.clone().map(|one| Piece::Start(one.1)).collect();
        pieces.push(t(&head));
        pieces.extend(mine.map(|one| Piece::End(one.1)));
        pieces.push(t(&tail));
        pieces
    });
    each.collect()
}

#[test]
fn comments_are_taken_back_by_id_then_code_and_never_by_id_alone() {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let (first, second) = (MarkId::random(), MarkId::random());
    let sent = [
        comment(900, EDITOR, "请核实时间〔1〕"),
        comment(901, EDITOR, "这里语气偏重〔2〕"),
    ];
    case.ledger = vec![
        noted(first, case.ids[0], &sent[0]),
        noted(second, case.ids[1], &sent[1]),
    ];
    let pieces = around(&[HARBOR, BRIDGE], &[(0, 0), (1, 1)]);

    let kept = document(&pieces, sent.to_vec());
    let (report, _) = case.run(&kept);
    assert_eq!(own(&fates(&report)[0]), Some((first, By::IdAndText)));
    assert_eq!(own(&fates(&report)[1]), Some((second, By::IdAndText)));

    // 编号全换了，短号还在。
    let renumbered = vec![
        comment(1, EDITOR, "请核实时间〔1〕"),
        comment(2, EDITOR, "这里语气偏重〔2〕"),
    ];
    let (report, _) = case.run(&document(&pieces, renumbered));
    assert_eq!(own(&fates(&report)[0]), Some((first, By::CodeAndText)));

    // 编号照旧、文字改过：不认，连同对得上的是哪一条一起列出来。
    let changed = vec![
        comment(900, EDITOR, "请核实时间，另外补出处〔1〕"),
        sent[1].clone(),
    ];
    let (report, _) = case.run(&document(&pieces, changed));
    assert_eq!(why(&fates(&report)[0]), Some(Why::TextChanged));
    assert_eq!(own(&fates(&report)[1]).map(|one| one.0), Some(second));

    // 作者自己写的同样一句话没有短号，编号也不同：是新意见。
    let fresh = vec![comment(5, "作者", "请核实时间")];
    let (report, _) = case.run(&document(&around(&[HARBOR, BRIDGE], &[(1, 0)]), fresh));
    assert!(matches!(fates(&report)[0], CommentFate::New { .. }));
}

#[test]
fn text_copied_into_a_known_comment_id_does_not_claim_another_mark() {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let marks = [MarkId::random(), MarkId::random()];
    let first = comment(900, EDITOR, "查时间〔1〕");
    let second = comment(901, EDITOR, "查出处〔2〕");
    case.ledger = vec![
        noted(marks[0], case.ids[0], &first),
        noted(marks[1], case.ids[1], &second),
    ];
    let back = comment(900, EDITOR, &second.text);
    let pieces = around(&[HARBOR, BRIDGE], &[(0, 0)]);
    let (report, _) = case.run(&document(&pieces, vec![back]));
    let CommentFate::Unsettled {
        why, candidates, ..
    } = &report.comments[0]
    else {
        panic!("{:?}", report.comments);
    };
    assert_eq!(*why, Why::TextChanged);
    assert_eq!(candidates, &[(marks[0], None)]);
}

#[test]
fn a_conflicting_original_still_competes_with_its_copy() {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let first = comment(900, EDITOR, "查时间〔1〕");
    let second = comment(901, EDITOR, "查出处〔2〕");
    case.ledger = vec![
        noted(MarkId::random(), case.ids[0], &first),
        noted(MarkId::random(), case.ids[1], &second),
    ];
    let back = vec![
        comment(901, EDITOR, &first.text),
        comment(7, EDITOR, &first.text),
    ];
    let pieces = around(&[HARBOR, BRIDGE], &[(1, 0), (0, 1)]);
    let (report, _) = case.run(&document(&pieces, back));
    assert_eq!(why(&report.comments[0]), Some(Why::TextChanged));
    assert_eq!(why(&report.comments[1]), Some(Why::Ambiguous));
}

#[test]
fn identical_paragraphs_need_an_independent_anchor_to_keep_a_mark() {
    let mut case = Case::new(&[HARBOR, HARBOR]);
    let mark = MarkId::random();
    let sent = comment(900, EDITOR, "查地点〔1〕");
    case.ledger = vec![noted(mark, case.ids[0], &sent)];
    case.held = vec![held(mark, span(case.ids[0], HARBOR, "渡口"))];
    let pieces = around(&[HARBOR, HARBOR], &[(0, 0)]);
    let (report, _) = case.run(&document(&pieces, vec![sent.clone()]));
    assert!(matches!(report.held[0].place, Place::Kept(at) if at.paragraph == 0));

    let pieces = around(&[HARBOR, HARBOR], &[(1, 0)]);
    let (report, _) = case.run(&document(&pieces, vec![sent]));
    assert!(matches!(report.held[0].place, Place::Relocate { .. }));
    let (report, _) = case.run(&plain(&[HARBOR, HARBOR]));
    assert!(matches!(report.held[0].place, Place::Relocate { .. }));
}

#[test]
fn typing_after_a_replacement_does_not_accept_the_next_insertion() {
    let mut case = Case::new(&[HARBOR]);
    case.ledger = vec![
        suggested(MarkId::random(), case.ids[0], HARBOR, 7, "天不亮", "拂晓前"),
        suggested(MarkId::random(), case.ids[0], HARBOR, 11, "", "赶紧"),
    ];
    let pieces = [vec![
        head(),
        del(EDITOR, "天不亮"),
        ins(EDITOR, "拂晓前"),
        ins("作者", "时"),
        t("就"),
        ins(EDITOR, "赶紧"),
        t("起来修补渔网。"),
    ]];
    let (report, new) = case.run(&document(&pieces, Vec::new()));
    assert_eq!(new, ["渡口的船工每天天不亮时就起来修补渔网。"]);
    assert_eq!(report.responses[0].answer, Answer::Pending);
    assert_eq!(report.responses[1].answer, Answer::Pending);
}

/// 几条一样的分不清就全列，段落说得清的才认，不按先后配。
#[test]
fn identical_comments_are_told_apart_only_by_the_paragraph() {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let marks = [MarkId::random(), MarkId::random()];
    // 两次导出，短号各从头数，撞成一样。
    let one = comment(900, EDITOR, "请核实〔1〕");
    let two = comment(901, EDITOR, "请核实〔1〕");
    case.ledger = vec![
        noted(marks[0], case.ids[0], &one),
        noted(marks[1], case.ids[1], &two),
    ];
    let bare = |id| {
        let mut one = comment(id, EDITOR, "请核实〔1〕");
        one.para_id = None;
        one.durable_id = None;
        one
    };
    // 返稿里先后倒过来，照段落认。
    let pieces = around(&[HARBOR, BRIDGE], &[(1, 0), (0, 1)]);
    let (report, _) = case.run(&document(&pieces, vec![bare(1), bare(2)]));
    assert_eq!(own(&fates(&report)[0]), Some((marks[1], By::Paragraph)));
    assert_eq!(own(&fates(&report)[1]), Some((marks[0], By::Paragraph)));

    // 两条挤在同一段：都列给编辑。
    let pieces = around(&[HARBOR, BRIDGE], &[(0, 0), (0, 1)]);
    let (report, _) = case.run(&document(&pieces, vec![bare(1), bare(2)]));
    for fate in fates(&report) {
        assert_eq!(why(fate), Some(Why::Ambiguous), "{fate:?}");
    }
    let CommentFate::Unsettled { candidates, .. } = &fates(&report)[0] else {
        unreachable!()
    };
    assert_eq!(candidates.len(), 2);
}

#[test]
fn a_copied_comment_does_not_claim_the_mark_twice() {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let mark = MarkId::random();
    let sent = comment(900, EDITOR, "请核实〔1〕");
    case.ledger = vec![noted(mark, case.ids[0], &sent)];
    let copy = comment(3, EDITOR, "请核实〔1〕");
    let pieces = around(&[HARBOR, BRIDGE], &[(0, 0), (1, 1)]);
    let (report, _) = case.run(&document(&pieces, vec![sent.clone(), copy.clone()]));
    assert_eq!(own(&fates(&report)[0]).map(|one| one.0), Some(mark));
    assert_eq!(why(&fates(&report)[1]), Some(Why::AlreadyTaken));
    // 两条都没了原编号、又在同一段：不挑先到的。
    let pieces = around(&[HARBOR, BRIDGE], &[(0, 0), (0, 1)]);
    let twins = vec![comment(1, EDITOR, "请核实〔1〕"), copy];
    let (report, _) = case.run(&document(&pieces, twins));
    assert!(fates(&report).iter().all(|one| why(one).is_some()));
}

#[test]
fn replies_follow_their_parent_and_look_alikes_are_only_maybes() {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let (mark, reply) = (MarkId::random(), ReplyId::random());
    let top = comment(900, EDITOR, "请核实〔1〕");
    let ours = comment(901, EDITOR, "我查过县志〔2〕");
    case.ledger = vec![
        noted(mark, case.ids[0], &top),
        Row {
            reply: Some(reply),
            ..noted(mark, case.ids[0], &ours)
        },
    ];
    let under = |parent, id, text| {
        let mut one = comment(id, "作者", text);
        one.parent = Some(parent);
        one
    };
    let comments = vec![
        top,
        under(0, 901, "我查过县志〔2〕"),
        under(0, 3, "已经改了"),
        under(2, 4, "又想了想"),
        comment(5, "作者", "这句别动"),
        comment(6, "作者", "这里我另有想法"),
        under(5, 7, "补一句"),
    ];
    let mut comments = comments;
    // 我们自己那条回复还是账上的内容和署名。
    comments[1] = ours.clone();
    comments[1].parent = Some(0);
    // 第 4 条和我们的批注圈着同样的字，第 5 条在别处。
    let pieces = around(&[HARBOR, BRIDGE], &[(0, 0), (0, 4), (1, 5)]);
    let (report, _) = case.run(&document(&pieces, comments));
    let found = fates(&report);
    assert!(
        matches!(&found[1], CommentFate::Own { reply: Some(one), .. } if *one == reply),
        "{:?}",
        found[1]
    );
    for nth in [2, 3] {
        assert!(
            matches!(found[nth], CommentFate::Answer { mark: one, .. } if one == mark),
            "{:?}",
            found[nth]
        );
    }
    assert_eq!(why(&found[4]), Some(Why::MaybeReply));
    assert!(matches!(found[5], CommentFate::New { reply_to: None, .. }));
    assert!(matches!(
        found[6],
        CommentFate::New {
            reply_to: Some(5),
            ..
        }
    ));
}

/// 一条建议，返稿的那一段写成什么样。
fn answered(pieces: Vec<Piece>) -> (Report, MarkId) {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let mark = MarkId::random();
    case.ledger = vec![suggested(mark, case.ids[0], HARBOR, 7, "天不亮", "拂晓前")];
    case.held = vec![held(mark, span(case.ids[0], HARBOR, "天不亮"))];
    let (report, _) = case.run(&document(&[pieces, vec![t(BRIDGE)]], Vec::new()));
    (report, mark)
}

const HEAD: &str = "渡口的船工每天";
const TAIL: &str = "就起来修补渔网。";

fn head() -> Piece {
    t("渡口的船工每天")
}

#[test]
fn each_way_an_author_can_answer_a_suggestion() {
    // 原样留着我们的修订。
    let (report, mark) = answered(vec![
        t(HEAD),
        del(EDITOR, "天不亮"),
        ins(EDITOR, "拂晓前"),
        t(TAIL),
    ]);
    assert_eq!(report.responses[0].answer, Answer::Pending);
    assert_eq!(
        report.revisions,
        [RevisionFate::Own { marks: vec![mark] }; 1]
    );
    assert!(matches!(report.held[0].place, Place::Kept(_)));

    let (report, _) = answered(vec![head(), t("拂晓前"), t(TAIL)]);
    assert_eq!(report.responses[0].answer, Answer::Done);

    let (report, _) = answered(vec![head(), t("天不亮"), t(TAIL)]);
    assert_eq!(report.responses[0].answer, Answer::Kept);

    let (report, _) = answered(vec![head(), t("鸡叫头遍"), t(TAIL)]);
    let Answer::Other {
        was,
        suggested: wanted,
        now,
    } = &report.responses[0].answer
    else {
        panic!("{:?}", report.responses[0])
    };
    assert_eq!((was.as_str(), wanted.as_str()), ("天不亮", "拂晓前"));
    assert!(now.contains("鸡叫头遍"), "{now}");
    assert!(matches!(report.held[0].place, Place::Relocate { .. }));

    // 整段删了。
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let mark = MarkId::random();
    case.ledger = vec![suggested(mark, case.ids[0], HARBOR, 7, "天不亮", "拂晓前")];
    case.held = vec![held(mark, span(case.ids[0], HARBOR, "天不亮"))];
    let (report, _) = case.run(&document(&[vec![t(BRIDGE)]], Vec::new()));
    assert_eq!(report.responses[0].answer, Answer::Gone);
    assert_eq!(report.held[0].place, Place::Gone);

    // 同一段成了两份，是哪一份说不清。
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    case.ledger = vec![suggested(mark, case.ids[0], HARBOR, 7, "天不亮", "拂晓前")];
    let twice = [vec![t(HARBOR)], vec![t(HARBOR)], vec![t(BRIDGE)]];
    let (report, _) = case.run(&document(&twice, Vec::new()));
    assert_eq!(report.responses[0].answer, Answer::Unsure);
}

/// 同一个字在别处也有：引文没动就是没有改，删掉的是哪一个说不清就不猜。
#[test]
fn a_repeated_word_is_not_guessed_at() {
    let old = "他看了很好很好的一场戏。";
    let mut case = Case::new(&[old]);
    let mark = MarkId::random();
    case.ledger = vec![suggested(mark, case.ids[0], old, 3, "很好", "热闹")];
    case.held = vec![held(mark, span(case.ids[0], old, "很好"))];
    let (report, _) = case.run(&document(&[vec![t("他看了很好的一场戏。")]], Vec::new()));
    assert!(
        matches!(
            report.responses[0].answer,
            Answer::Unsure | Answer::Other { .. }
        ),
        "{:?}",
        report.responses[0]
    );
    assert!(matches!(report.held[0].place, Place::Relocate { .. }));
}

#[test]
fn revisions_by_us_and_by_the_author_are_told_apart() {
    let mut case = Case::new(&[HARBOR, BRIDGE, SCHOOL]);
    let (mark, note) = (MarkId::random(), MarkId::random());
    case.ledger = vec![suggested(mark, case.ids[0], HARBOR, 7, "天不亮", "拂晓前")];
    case.held = vec![
        held(mark, span(case.ids[0], HARBOR, "天不亮")),
        held(note, span(case.ids[1], BRIDGE, "旧棋盘")),
    ];
    let pieces = [
        vec![
            head(),
            del(EDITOR, "天不亮"),
            ins(EDITOR, "拂晓前"),
            t(TAIL),
        ],
        vec![
            t("石桥头的老樟树下摆着一张"),
            del("作者", "旧棋盘"),
            ins("作者", "新棋盘"),
            t("。"),
        ],
        // 编辑自己直接改的字：导出的那一版里已经是改过的。
        vec![
            t("放学的孩子沿着河堤一路追着"),
            del(EDITOR, "纸鸢"),
            ins(EDITOR, "风筝"),
            t("跑。"),
        ],
    ];
    let (report, new) = case.run(&document(&pieces, Vec::new()));
    assert_eq!(new[0], HARBOR);
    assert_eq!(new[2], SCHOOL);
    let found = &report.revisions;
    assert_eq!(found[0], RevisionFate::Own { marks: vec![mark] });
    let RevisionFate::Author { marks, at } = &found[1] else {
        panic!("{found:?}")
    };
    assert_eq!(marks, &[note]);
    assert_eq!(at.unwrap().paragraph, 1);
    assert_eq!(found[2], RevisionFate::Own { marks: vec![] });

    // 署着我们的名、账上和旧稿里都没有。
    let strange = [
        vec![t(HARBOR)],
        vec![t(BRIDGE), ins(EDITOR, "棋子散了一地。")],
        vec![t(SCHOOL)],
    ];
    let (report, _) = case.run(&document(&strange, Vec::new()));
    assert!(
        matches!(
            report.revisions[0],
            RevisionFate::Unsettled {
                why: Why::LooksOurs,
                ..
            }
        ),
        "{:?}",
        report.revisions
    );
}

/// 作者在我们插入的字上又动了手：还认得是哪条建议，回应是另改。
#[test]
fn an_author_editing_inside_our_suggestion_is_another_change() {
    let (report, mark) = answered(vec![
        head(),
        del(EDITOR, "天不亮"),
        ins(EDITOR, "拂晓"),
        Piece::Both(EDITOR.into(), "作者".into(), "前".into()),
        t(TAIL),
    ]);
    assert!(
        matches!(report.responses[0].answer, Answer::Other { .. }),
        "{:?}",
        report.responses[0]
    );
    assert_eq!(report.revisions.len(), 3);
    assert_eq!(report.revisions[0], RevisionFate::Own { marks: vec![mark] });
}

#[test]
fn positions_move_and_what_cannot_be_placed_is_listed() {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let mark = MarkId::random();
    case.held = vec![agreement(
        span(case.ids[1], BRIDGE, "旧棋盘"),
        vec![
            span(case.ids[0], HARBOR, "修补渔网"),
            span(case.ids[1], BRIDGE, "老樟树"),
        ],
    )];
    case.held
        .push(held(mark, span(case.ids[1], BRIDGE, "老樟树")));
    let pieces = [
        vec![t("渡口的船工每天天不亮就起来劈柴烧水。")],
        vec![t("听说"), t(BRIDGE)],
    ];
    let (report, new) = case.run(&document(&pieces, Vec::new()));
    let Place::Kept(at) = report.held[0].place else {
        panic!("{:?}", report.held[0])
    };
    assert_eq!(at.range.slice(&new[at.paragraph]).unwrap(), "旧棋盘");
    assert_eq!(at.range, TextRange::new(14, 17));
    // 依据改了：旧的引文和现在的字并排。
    let lost = &report.held[0].lost;
    assert_eq!(lost.len(), 1);
    assert_eq!(lost[0].basis, 0);
    assert!(
        lost[0].now.as_ref().unwrap().contains("劈柴烧水"),
        "{lost:?}"
    );
    assert!(matches!(report.held[1].place, Place::Kept(_)));
}

fn chapter(number: u32, paragraphs: std::ops::Range<usize>) -> Chapter {
    Chapter {
        number: Some(number),
        volume: 0,
        paragraphs,
    }
}

fn plain(paragraphs: &[&str]) -> Document {
    let each: Vec<Vec<Piece>> = paragraphs.iter().map(|one| vec![t(one)]).collect();
    document(&each, Vec::new())
}

#[test]
fn chapters_are_sorted_into_the_seven_kinds() {
    let extra = "夜里起了大雾，码头上的灯一盏接一盏地亮了起来。";
    let gone = "谁也没有料到那场雨竟然下了整整四十天。";
    let added = "多年以后人们仍然记得那个停电的晚上。";
    let old = [HARBOR, BRIDGE, SCHOOL, MARKET, gone];
    let mut case = Case::new(&old);
    case.old_chapters = (0..5)
        .map(|at| chapter(at as u32 + 1, at..at + 1))
        .collect();
    // 集市那一章挪到最前，学校那章改了字。
    let changed = "放学的孩子沿着河堤一路追着蝴蝶跑。";
    let new = [MARKET, HARBOR, BRIDGE, changed, added, extra];
    case.new_chapters = vec![
        chapter(4, 0..1),
        chapter(1, 1..2),
        chapter(2, 2..3),
        chapter(3, 3..4),
        chapter(7, 4..5),
        chapter(7, 5..6),
    ];
    for (grade, kind) in [
        (Grade::Unchanged, ChapterKind::Minor),
        (Grade::Minor, ChapterKind::Minor),
        (Grade::Changed, ChapterKind::Changed),
        (Grade::Rewritten, ChapterKind::Rewritten),
    ] {
        case.grade = grade;
        let (report, _) = case.run(&plain(&new));
        let found: Vec<_> = report
            .chapters
            .iter()
            .map(|one| (one.old, one.new, one.kind, one.moved))
            .collect();
        assert_eq!(
            found,
            [
                (Some(0), Some(1), ChapterKind::Same, false),
                (Some(1), Some(2), ChapterKind::Same, false),
                (Some(2), Some(3), kind, false),
                (Some(3), Some(0), ChapterKind::Moved, true),
                (Some(4), None, ChapterKind::Removed, false),
                (None, Some(4), ChapterKind::Added, false),
                (None, Some(5), ChapterKind::Added, false),
            ]
        );
        assert_eq!(report.numbering.repeated, [(0, 7, vec![4, 5])]);
        assert_eq!(report.numbering.missing, [(0, 5, 6)]);
    }

    // 挪了位置又改了字：两样都说。
    let mut case = Case::new(&[HARBOR, BRIDGE, SCHOOL]);
    case.old_chapters = (0..3).map(|at| chapter(1, at..at + 1)).collect();
    case.new_chapters = case.old_chapters.clone();
    let (report, _) = case.run(&plain(&[changed, HARBOR, BRIDGE]));
    let moved = &report.chapters[2];
    assert_eq!((moved.kind, moved.moved), (ChapterKind::Changed, true));
}

/// 挪了章、同一句话有好几处，定不了位的待重定位。
#[test]
fn a_sentence_found_in_two_places_is_left_to_the_editor() {
    let mut case = Case::new(&[HARBOR, SCHOOL, BRIDGE]);
    let mark = MarkId::random();
    case.held = vec![held(mark, span(case.ids[1], SCHOOL, "风筝"))];
    let (report, _) = case.run(&plain(&[HARBOR, SCHOOL, SCHOOL, BRIDGE]));
    assert!(
        matches!(report.held[0].place, Place::Relocate { .. }),
        "{:?}",
        report.held[0]
    );
}

/// 两次导出撞了短号、署名不同：文字加署名分得开。
#[test]
fn the_signature_tells_two_alike_comments_apart() {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let marks = [MarkId::random(), MarkId::random()];
    let one = comment(900, EDITOR, "请核实〔1〕");
    let two = comment(901, "AI7（模型）", "请核实〔1〕");
    case.ledger = vec![
        noted(marks[0], case.ids[0], &one),
        noted(marks[1], case.ids[1], &two),
    ];
    let back = vec![comment(1, "AI7（模型）", "请核实〔1〕")];
    let pieces = around(&[HARBOR, BRIDGE], &[(0, 0)]);
    let (report, _) = case.run(&document(&pieces, back));
    assert_eq!(own(&fates(&report)[0]), Some((marks[1], By::TextAndAuthor)));
}

/// 一模一样的两段改了一段，是哪一段说不清。
#[test]
fn one_of_two_identical_paragraphs_changed_is_not_guessed() {
    let mut case = Case::new(&[HARBOR, HARBOR, BRIDGE]);
    let mark = MarkId::random();
    case.ledger = vec![suggested(mark, case.ids[0], HARBOR, 7, "天不亮", "拂晓前")];
    case.held = vec![held(mark, span(case.ids[0], HARBOR, "渔网"))];
    let changed = "渡口的船工每天拂晓前就起来修补渔网。";
    let (report, _) = case.run(&plain(&[HARBOR, changed, BRIDGE]));
    assert_eq!(report.responses[0].answer, Answer::Unsure);
    assert!(matches!(report.held[0].place, Place::Relocate { .. }));
}

/// 短段改得太多，配对当作删一段、添一段：不能说成原处已删。整段没了，前提并排给出时现在的字是空的。
#[test]
fn a_rewritten_short_paragraph_is_not_called_deleted() {
    let mut case = Case::new(&[HARBOR, "会主事拿着账本。", BRIDGE]);
    let mark = MarkId::random();
    case.held = vec![agreement(
        span(case.ids[2], BRIDGE, "旧棋盘"),
        vec![span(case.ids[1], "会主事拿着账本。", "账本")],
    )];
    case.held
        .push(held(mark, span(case.ids[1], "会主事拿着账本。", "账本")));
    let (report, _) = case.run(&plain(&[HARBOR, "那人攥紧一沓欠条。", BRIDGE]));
    assert!(
        matches!(report.held[1].place, Place::Relocate { .. }),
        "{:?}",
        report.held[1]
    );
    let (report, _) = case.run(&plain(&[HARBOR, BRIDGE]));
    assert_eq!(report.held[1].place, Place::Gone);
    assert_eq!(report.held[0].lost[0].now, None);
    assert_eq!(report.held[0].lost[0].place, Place::Gone);
}

/// 紧挨着引文打了别的字，引文本身没动：还是没有改。
#[test]
fn typing_beside_the_quote_is_not_another_change() {
    let (report, _) = answered(vec![t("渡口的船工每天总是天不亮"), t(TAIL)]);
    assert_eq!(report.responses[0].answer, Answer::Kept);
}

/// 作者在旁边拆了段，没处理的建议还是没处理。
#[test]
fn a_split_beside_a_pending_suggestion_keeps_it_pending() {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let mark = MarkId::random();
    case.ledger = vec![suggested(mark, case.ids[0], HARBOR, 7, "天不亮", "拂晓前")];
    let pieces = [
        vec![head()],
        vec![del(EDITOR, "天不亮"), ins(EDITOR, "拂晓前"), t(TAIL)],
        vec![t(BRIDGE)],
    ];
    let (report, new) = case.run(&document(&pieces, Vec::new()));
    assert_eq!(report.responses[0].answer, Answer::Pending);
    assert_eq!(new[1], "天不亮就起来修补渔网。");
}

/// 抄出来的一条和原来那条都没了原编号、又都不在原处：署名不一样也不挑。
#[test]
fn a_signature_does_not_choose_between_a_comment_and_its_copy() {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let mark = MarkId::random();
    case.ledger = vec![noted(
        mark,
        case.ids[0],
        &comment(900, EDITOR, "请核实〔1〕"),
    )];
    let back = vec![
        comment(1, EDITOR, "请核实〔1〕"),
        comment(2, "作者", "请核实〔1〕"),
    ];
    let pieces = around(&[HARBOR, BRIDGE], &[(1, 0), (1, 1)]);
    let (report, _) = case.run(&document(&pieces, back));
    for fate in fates(&report) {
        assert_eq!(why(fate), Some(Why::Ambiguous), "{fate:?}");
    }
}

/// 编辑别处直接改的字和一条建议一模一样：不当成那条还没处理的建议。
#[test]
fn a_direct_edit_spelled_like_a_suggestion_is_not_that_suggestion() {
    let lamp = "码头的灯拂晓前就灭了。";
    let mut case = Case::new(&[HARBOR, BRIDGE, lamp]);
    let mark = MarkId::random();
    case.ledger = vec![suggested(mark, case.ids[0], HARBOR, 7, "天不亮", "拂晓前")];
    let pieces = [
        vec![head(), t("拂晓前"), t(TAIL)],
        vec![t(BRIDGE)],
        vec![
            t("码头的灯"),
            del(EDITOR, "天不亮"),
            ins(EDITOR, "拂晓前"),
            t("就灭了。"),
        ],
    ];
    let (report, new) = case.run(&document(&pieces, Vec::new()));
    assert_eq!(new[2], lamp);
    assert_eq!(report.responses[0].answer, Answer::Done);
    assert_eq!(report.revisions, [RevisionFate::Own { marks: vec![] }; 1]);
}

/// 两处一样的字删掉一处，删的是哪一处看不出来：不说没有改。
#[test]
fn deleting_one_of_two_alike_words_is_never_called_untouched() {
    let old = "他笑了笑了笑了笑了，走了。";
    for from in [1, 7] {
        let mut case = Case::new(&[old]);
        let mark = MarkId::random();
        case.ledger = vec![suggested(mark, case.ids[0], old, from, "笑了", "停下")];
        let (report, _) = case.run(&plain(&["他笑了笑了笑了，走了。"]));
        assert_ne!(report.responses[0].answer, Answer::Kept, "{from}");
    }
}

/// 改过字的我们的批注不当成作者的新意见：编号还在的、只剩短号和署名的，都列给编辑。
#[test]
fn our_edited_comments_are_listed_not_taken_as_new() {
    let mut case = Case::new(&[HARBOR]);
    let mark = MarkId::random();
    case.ledger = vec![noted(
        mark,
        case.ids[0],
        &comment(900, EDITOR, "请核实〔1〕"),
    )];
    let back = vec![
        comment(900, "作者", "不用核了"),
        comment(1, EDITOR, "核过了〔1〕"),
    ];
    let pieces = around(&[HARBOR], &[(0, 0)]);
    let (report, _) = case.run(&document(&pieces, back));
    assert_eq!(why(&fates(&report)[0]), Some(Why::TextChanged));
    assert_eq!(why(&fates(&report)[1]), Some(Why::LooksOurs));
}

#[test]
fn insertion_requires_the_original_comment_around_the_new_words() {
    use ai7_text::utf16_len;
    for (left, right) in [
        ("", HARBOR),
        (BRIDGE, ""),
        ("旧桥𠀀e\u{301}边", "升起了一片白雾。"),
    ] {
        let old = format!("{left}{right}");
        let mut case = Case::new(&[&old]);
        let mark = MarkId::random();
        let sent = comment(826, EDITOR, "补时间〔42〕");
        let mut row = suggested(mark, case.ids[0], &old, left.chars().count(), "", "已经");
        row.comment = noted(mark, case.ids[0], &sent).comment;
        case.ledger.push(row);
        let typed = "刚才𠀀";
        for piece in [t(typed), ins("作者", typed)] {
            for (middle, proven) in [
                (vec![Piece::Start(0), piece.clone(), Piece::End(0)], true),
                (vec![piece.clone()], false),
                (vec![Piece::Start(0), Piece::End(0), piece.clone()], false),
                (vec![piece.clone(), Piece::Start(0), Piece::End(0)], false),
                (vec![Piece::Start(0), piece.clone()], false),
            ] {
                let mut pieces = vec![t(left)];
                pieces.extend(middle);
                pieces.push(t(right));
                let (report, text) = case.run(&document(&[pieces], vec![sent.clone()]));
                assert_eq!(text, [format!("{left}{typed}{right}")]);
                let response = &report.responses[0];
                if proven {
                    assert!(
                        matches!(&response.answer,Answer::Other{was,suggested,now} if was.is_empty() && suggested=="已经" && now==typed)
                    );
                    assert_eq!(
                        response.at.unwrap().range,
                        TextRange::new(utf16_len(left), utf16_len(left) + utf16_len(typed))
                    );
                } else {
                    assert_eq!(response.answer, Answer::Unsure);
                }
            }
        }
    }
}

#[test]
fn one_inserted_span_cannot_answer_two_suggestions() {
    let mut case = Case::new(&[BRIDGE]);
    let mut comments = vec![];
    for (id, proposal) in [(71, "还"), (72, "又")] {
        let mark = MarkId::random();
        let sent = comment(id, EDITOR, &format!("补字〔{id}〕"));
        let mut row = suggested(mark, case.ids[0], BRIDGE, 8, "", proposal);
        row.comment = noted(mark, case.ids[0], &sent).comment;
        case.ledger.push(row);
        comments.push(sent);
    }
    let pieces = vec![
        t("石桥头的老樟树下"),
        Piece::Start(0),
        Piece::Start(1),
        ins("作者", "曾经"),
        Piece::End(1),
        Piece::End(0),
        t("摆着一张旧棋盘。"),
    ];
    let (report, text) = case.run(&document(&[pieces], comments));
    assert_eq!(text, ["石桥头的老樟树下曾经摆着一张旧棋盘。"]);
    assert!(
        report
            .responses
            .iter()
            .all(|r| r.answer == Answer::Unsure && r.at.is_none())
    );
}

#[test]
fn insertion_checks_both_sides_and_the_entire_anchor() {
    let left = "院里的梨树";
    let right = "开花了，正好赶上周末。";
    let old = format!("{left}{right}");
    let mut case = Case::new(&[&old]);
    let sent = comment(801, EDITOR, "补时间〔37〕");
    let mark = MarkId::random();
    let mut row = suggested(mark, case.ids[0], &old, left.chars().count(), "", "开始");
    row.comment = noted(mark, case.ids[0], &sent).comment;
    case.ledger.push(row);
    let run = |head: &str, middle: &str, tail: &str| {
        let parts = vec![t(head), Piece::Start(0), t(middle), Piece::End(0), t(tail)];
        let (report, text) = case.run(&document(&[parts], vec![sent.clone()]));
        assert_eq!(text, [format!("{head}{middle}{tail}")]);
        report.responses[0].answer.clone()
    };
    // 两边附近各改一处，紧贴插入点的两边仍能唯一核实。
    for (middle, answer) in [
        ("", Answer::Kept),
        ("开始", Answer::Done),
        (
            "早已",
            Answer::Other {
                was: String::new(),
                suggested: "开始".into(),
                now: "早已".into(),
            },
        ),
    ] {
        assert_eq!(run("园中的梨树", middle, "开花啦，正好赶上周末。"), answer);
    }
    for (head, middle, tail) in [
        (left, "开始开始", right),
        (left, "早", "已开花了，正好赶上周末。"),
        ("院里的梨树开花了，", "早已", "正好赶上周末。"),
        ("院里的桃花", "早已", right),
        (left, "早已", "结果了，正好赶上周末。"),
    ] {
        assert_eq!(run(head, middle, tail), Answer::Unsure);
    }
}

#[test]
fn insertion_without_a_unique_old_site_is_uncertain() {
    for old in [
        "",
        "甲乙丙丁甲乙丙丁甲乙丙丁甲乙丙丁甲乙丙丁甲乙丙丁甲乙丙丁甲乙丙丁",
    ] {
        let mut case = Case::new(&[old]);
        let sent = comment(941, EDITOR, "补字〔125〕");
        let mark = MarkId::random();
        let from = old.chars().count() / 2;
        let mut row = suggested(mark, case.ids[0], old, from, "", "再");
        row.comment = noted(mark, case.ids[0], &sent).comment;
        case.ledger.push(row);
        let (head, tail) = old.split_at(old.len() / 2);
        let parts = vec![t(head), Piece::Start(0), t("又"), Piece::End(0), t(tail)];
        let (report, text) = case.run(&document(&[parts], vec![sent]));
        assert_eq!(text, [format!("{head}又{tail}")]);
        assert_eq!(report.responses[0].answer, Answer::Unsure);
    }
}

#[test]
fn insertion_conflict_between_spelling_and_the_other_anchor() {
    let mut case = Case::new(&[BRIDGE]);
    let mut comments = vec![];
    for (id, word) in [(211, "还"), (212, "又")] {
        let mark = MarkId::random();
        let sent = comment(id, EDITOR, &format!("补字〔{id}〕"));
        let mut row = suggested(mark, case.ids[0], BRIDGE, 8, "", word);
        row.comment = noted(mark, case.ids[0], &sent).comment;
        case.ledger.push(row);
        comments.push(sent);
    }
    for (empty, word) in [(0, "还"), (1, "又")] {
        let other = 1 - empty;
        let parts = vec![
            t("石桥头的老樟树下"),
            Piece::Start(empty),
            Piece::End(empty),
            Piece::Start(other),
            t(word),
            Piece::End(other),
            t("摆着一张旧棋盘。"),
        ];
        let (report, text) = case.run(&document(&[parts], comments.clone()));
        assert_eq!(text, [format!("石桥头的老樟树下{word}摆着一张旧棋盘。")]);
        assert_eq!(report.responses.len(), 2);
        assert!(
            report
                .responses
                .iter()
                .all(|r| r.answer == Answer::Unsure && r.at.is_none())
        );
    }
}

#[test]
fn insertion_conflict_missing_context_inside_a_paragraph() {
    let mark = MarkId::random();
    let sent = comment(863, EDITOR, "补字〔86〕");
    for missing_left in [true, false] {
        let mut case = Case::new(&[BRIDGE]);
        let mut row = suggested(mark, case.ids[0], BRIDGE, 8, "", "还");
        row.comment = noted(mark, case.ids[0], &sent).comment;
        if missing_left {
            row.before.clear()
        } else {
            row.after.clear()
        }
        case.ledger.push(row);
        for word in ["曾经", "还", ""] {
            let parts = vec![
                t("石桥头的老樟树下"),
                Piece::Start(0),
                t(word),
                Piece::End(0),
                t("摆着一张旧棋盘。"),
            ];
            let (report, text) = case.run(&document(&[parts], vec![sent.clone()]));
            assert_eq!(text, [format!("石桥头的老樟树下{word}摆着一张旧棋盘。")]);
            assert!(
                matches!(report.responses.as_slice(),[r] if r.mark==mark && r.answer==Answer::Unsure && r.at.is_none())
            );
        }
    }
}

#[test]
fn insertion_ownership_checks_intersections_but_not_touching_ends() {
    let mut case = Case::new(&[BRIDGE]);
    let comments = vec![
        comment(612, EDITOR, "补字〔612〕"),
        comment(613, EDITOR, "核实〔613〕"),
    ];
    let mark = MarkId::random();
    let mut row = suggested(mark, case.ids[0], BRIDGE, 8, "", "还");
    row.comment = noted(mark, case.ids[0], &comments[0]).comment;
    case.ledger.push(row);
    case.ledger
        .push(noted(MarkId::random(), case.ids[0], &comments[1]));
    for (middle, overlap) in [
        (
            vec![
                Piece::Start(0),
                t("多年"),
                Piece::Start(1),
                t("以前"),
                Piece::End(0),
                t("摆着"),
                Piece::End(1),
            ],
            true,
        ),
        (
            vec![
                Piece::Start(0),
                t("多"),
                Piece::Start(1),
                t("年以"),
                Piece::End(1),
                t("前"),
                Piece::End(0),
                t("摆着"),
            ],
            true,
        ),
        (
            vec![
                Piece::Start(0),
                t("多年以前"),
                Piece::End(0),
                Piece::Start(1),
                t("摆着"),
                Piece::End(1),
            ],
            false,
        ),
    ] {
        let mut parts = vec![t("石桥头的老樟树下")];
        parts.extend(middle);
        parts.push(t("一张旧棋盘。"));
        let (report, text) = case.run(&document(&[parts], comments.clone()));
        assert_eq!(text, ["石桥头的老樟树下多年以前摆着一张旧棋盘。"]);
        let answer = &report.responses[0].answer;
        if overlap {
            assert_eq!(answer, &Answer::Unsure)
        } else {
            assert!(matches!(answer,Answer::Other{now,..} if now=="多年以前"))
        }
    }
}

#[test]
fn insertion_ownership_rejects_two_local_matches_using_the_same_letters() {
    let old = "一排整齐的书柜abcXYZ，另abcpqXYZ，后面是书桌。";
    let new = "一排整齐的书柜abcpqrsXYZ，另处已经搬走，后面是书桌。";
    let mut case = Case::new(&[old]);
    for (context, word) in [("abc", "pqrs"), ("abcpq", "rs")] {
        let from = old.split_once(context).unwrap().0.chars().count() + context.len();
        case.ledger.push(suggested(
            MarkId::random(),
            case.ids[0],
            old,
            from,
            "",
            word,
        ));
    }
    let (report, text) = case.run(&document(&[vec![t(new)]], vec![]));
    assert_eq!(text, [new]);
    assert_eq!(report.responses.len(), 2);
    assert!(
        report
            .responses
            .iter()
            .all(|r| r.answer == Answer::Unsure && r.at.is_none())
    );
}

#[test]
fn insertion_ownership_without_a_matched_comment_uses_only_text() {
    let mut case = Case::new(&[BRIDGE]);
    let sent = comment(800, EDITOR, "补字〔16〕");
    let mark = MarkId::random();
    let mut row = suggested(mark, case.ids[0], BRIDGE, 8, "", "还");
    row.comment = noted(mark, case.ids[0], &sent).comment;
    case.ledger.push(row);
    for (word, answer) in [
        ("还", Answer::Done),
        ("", Answer::Kept),
        ("曾经", Answer::Unsure),
    ] {
        let new = format!("石桥头的老樟树下{word}摆着一张旧棋盘。");
        for comments in [vec![], vec![comment(800, EDITOR, "另一个问题〔16〕")]] {
            let (report, text) = case.run(&document(&[vec![t(&new)]], comments));
            assert_eq!(text, [new.as_str()]);
            assert_eq!(report.responses[0].answer, answer);
        }
    }
}

#[test]
fn unanchored_local_spelling_must_not_ignore_a_distant_rival() {
    let old = format!("{BRIDGE}{HARBOR}{SCHOOL}");
    let mut case = Case::new(&[&old]);
    case.ledger
        .push(suggested(MarkId::random(), case.ids[0], &old, 8, "", "还"));
    let done = "石桥头的老樟树下还摆着一张旧棋盘。";
    // 相隔超过局部拼法的查找距离，导出账的两侧上下文在两处都完整。
    let tail = HARBOR;
    for (first, last) in [(BRIDGE, done), (done, BRIDGE), (done, done)] {
        let new = format!("{first}{HARBOR}{last}{tail}");
        let (report, text) = case.run(&document(&[vec![t(&new)]], vec![]));
        assert_eq!(text, [new]);
        assert_eq!(report.responses[0].answer, Answer::Unsure);
        assert!(report.responses[0].at.is_none());
    }
}

#[test]
fn two_disjoint_insertions_at_one_point_can_be_spelled_together() {
    let mut case = Case::new(&[BRIDGE]);
    let mut comments = vec![];
    let mut parts = vec![t("石桥头的老樟树下")];
    for (i, word) in ["先前", "还"].into_iter().enumerate() {
        let mark = MarkId::random();
        let sent = comment(415 + i as u32, EDITOR, &format!("补字〔{i}〕"));
        let mut row = suggested(mark, case.ids[0], BRIDGE, 8, "", word);
        row.comment = noted(mark, case.ids[0], &sent).comment;
        case.ledger.push(row);
        comments.push(sent);
        parts.extend([Piece::Start(i), t(word), Piece::End(i)]);
    }
    parts.push(t("摆着一张旧棋盘。"));
    let (report, text) = case.run(&document(&[parts], comments));
    assert_eq!(text, ["石桥头的老樟树下先前还摆着一张旧棋盘。"]);
    assert_eq!(report.responses.len(), 2);
    assert!(report.responses.iter().all(|r| r.answer == Answer::Done));
    assert_eq!(
        report.responses[0].at.unwrap().range.end,
        report.responses[1].at.unwrap().range.start
    );
}

#[test]
fn local_insertion_must_not_borrow_another_sites_spelling() {
    for (prior, returned) in [
        ("abcpqXYZ", "abcpqXYZ"),
        ("abcXYZ", "abcXYZ"),
        ("abcXYZ", "abcpqXYZ"),
        ("abcMNXYZ", "abcpqXYZ"),
        ("abcXYZ", "abcXYZ别"),
    ] {
        let old = format!("前文abcXYZ，另{prior}后文");
        let new = format!("前文abc别XYZ，另{returned}后文");
        let mut case = Case::new(&[&old]);
        let mark = MarkId::random();
        let sent = comment(906, EDITOR, "补充〔105〕");
        let mut row = suggested(mark, case.ids[0], &old, 5, "", "pq");
        row.comment = noted(mark, case.ids[0], &sent).comment;
        case.ledger.push(row);
        // 原批注丢失、同号异文、原批注被移到另一处，都不能证明原处照改或没改。
        let other = if returned.contains("pq") { "pq" } else { "" };
        let parts = vec![
            t("前文abc别XYZ，另abc"),
            Piece::Start(0),
            t(other),
            Piece::End(0),
            t(&format!("{}后文", &returned[3 + other.len()..])),
        ];
        for doc in [
            document(&[vec![t(&new)]], vec![]),
            document(
                std::slice::from_ref(&parts),
                vec![comment(906, EDITOR, "异文〔105〕")],
            ),
            document(std::slice::from_ref(&parts), vec![sent.clone()]),
        ] {
            let (report, body) = case.run(&doc);
            assert_eq!(body, [new.as_str()]);
            assert!(
                matches!(report.responses.as_slice(),[r] if r.mark==mark && r.answer==Answer::Unsure && r.at.is_none())
            );
        }
    }
}

#[test]
fn local_insertion_checks_a_repeated_neighbour_in_both_directions() {
    for (old, new) in [
        ("一二abcXYZabcXYZ结尾", "一二abc别XYZabcXYZ结尾"),
        ("一二abcpqXYZabcXYZ结尾", "一二abcpqXYZabc别XYZ结尾"),
        ("一二abcXYZabcXYZ结尾", "一二abcpqXYZabc别XYZ结尾"),
    ] {
        let from = if new.starts_with("一二abc别") {
            5
        } else {
            old.rfind("XYZ").map(|i| old[..i].chars().count()).unwrap()
        };
        let mut case = Case::new(&[old]);
        case.ledger.push(suggested(
            MarkId::random(),
            case.ids[0],
            old,
            from,
            "",
            "pq",
        ));
        let (report, body) = case.run(&document(&[vec![t(new)]], vec![]));
        assert_eq!(body, [new]);
        assert_eq!(report.responses[0].answer, Answer::Unsure);
        assert_eq!(report.responses[0].at, None);
    }
}

#[test]
fn local_insertion_keeps_edges_when_only_distant_words_change() {
    let old = format!("{BRIDGE}{HARBOR}{SCHOOL}");
    for (left, right) in [
        ("", old.as_str()),
        (BRIDGE, &old[BRIDGE.len()..]),
        (old.as_str(), ""),
    ] {
        let mut case = Case::new(&[&old]);
        let from = left.chars().count();
        case.ledger.push(suggested(
            MarkId::random(),
            case.ids[0],
            &old,
            from,
            "",
            "𠀀",
        ));
        for (word, answer) in [("𠀀", Answer::Done), ("", Answer::Kept)] {
            let prefix = left.replace("起来修补", "赶去修补");
            let suffix = right.replace("起来修补", "赶去修补");
            let new = format!("{prefix}{word}{suffix}");
            let (report, body) = case.run(&document(&[vec![t(&new)]], vec![]));
            assert_eq!(body, [new]);
            assert_eq!(report.responses[0].answer, answer);
            let start = ai7_text::utf16_len(&prefix);
            assert_eq!(
                report.responses[0].at.unwrap().range,
                TextRange::new(start, start + ai7_text::utf16_len(word))
            );
        }
    }
}
