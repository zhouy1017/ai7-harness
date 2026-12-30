//! 每一种导不出来：照着提示做，真能导出来。提示和错误里都不带稿件的字，只带段落号。

use ai7_docx::{
    export::{Blocked, BlockedWhy, Built, ExportFailed, ExportOptions, Failed, Reply},
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::{
    error::BlockedAt,
    ids::{MarkId, ParagraphId},
    ops::{
        manuscript::{Anchor, Anchored, Part},
        marks::MarkKind,
    },
};

use super::{
    AT, Book,
    make::{para, plain, run},
    places::{ALL, HIDDEN, SHOWN, comments, del, export, footnotes, image, ins, note, noted, open},
    reader::{View, laid},
    stuck::ruby,
};

fn blocked(book: &Book, options: ExportOptions) -> Blocked {
    match book.build(options) {
        Err(Failed::Blocked(blocked)) => blocked,
        Err(other) => panic!("{other:?}"),
        Ok(_) => panic!("应当拒绝"),
    }
}

/// 拒绝，点的是 `at` 这一段，提示里有这几个字。
fn refused(book: &Book, at: usize, why: BlockedWhy, advice: &str) {
    for options in ALL {
        let blocked = blocked(book, options);
        assert_eq!(blocked.why, why);
        assert_eq!(blocked.paragraph, Some(book.paragraphs[at].id));
        let message = blocked.message();
        assert!(message.contains(advice), "{message}");
        let logged = format!("{blocked:?}{message}");
        for one in &book.paragraphs {
            assert!(
                one.text.is_empty() || !logged.contains(&one.text),
                "{logged}"
            );
        }
    }
}

fn fine(book: &Book) -> Vec<Built> {
    ALL.map(|options| export(book, options)).into()
}

/// 把这一段的字另打成一段，删掉原来这一段。
fn retype(book: &mut Book, at: usize) {
    let text = book.paragraphs[at].text.clone();
    let part = book.paragraphs[at].part;
    book.insert(at + 1, &text);
    book.paragraphs[at + 1].part = part;
    book.remove(at);
}

#[test]
fn a_table_put_back_with_the_change_as_a_suggestion() {
    let cell = |text: &str| format!("<w:tc><w:tcPr/>{}</w:tc>", plain(text));
    let body = [
        plain("首段。"),
        format!(
            "<w:tbl><w:tr>{}{}</w:tr></w:tbl>",
            cell("船名"),
            cell("归港日期")
        ),
        plain("末段。"),
    ];
    let mut book = open(&body, &[], IntoText);
    book.replace(2, "归港", "返港");
    refused(&book, 2, BlockedWhy::Table, "恢复成原来的样子");
    book.replace(2, "返港", "归港");
    book.suggest(2, "归港", "返港");
    book.comment(1, "船名", "写全名。");
    assert_eq!(laid(&fine(&book)[2].bytes, View::Accept)[2], "归港日期");
}

#[test]
fn a_paragraph_with_a_letter_word_cannot_keep_is_typed_again() {
    let body = [plain("潮水记得船。"), plain("末段。")];
    for letter in ["\u{b}", "\u{c}", "\0", "\u{1f}", "\u{fffe}", "\r"] {
        let one = letter.chars().next().unwrap();
        let mut book = open(&body, &[], IntoText);
        book.replace(1, "末", &format!("末{letter}"));
        refused(
            &book,
            1,
            BlockedWhy::Character(one),
            "重新打一遍，删掉原来那一段",
        );
        // 重新打，那个字就没有了；原样复制过去的还在。
        retype(&mut book, 1);
        refused(&book, 1, BlockedWhy::Character(one), "不要复制");
        book.remove(1);
        book.insert(1, "末段。");
        fine(&book);
    }
}

/// 字是原件里就有的，编辑改的是旁边的字，也要说得出是哪一段。
#[test]
fn such_a_letter_from_the_original_is_said_where_it_is() {
    let body = [plain("首段。"), plain("潮水记得&#11;船。"), plain("末段。")];
    let mut book = open(&body, &[], AsMarks);
    fine(&book);
    book.replace(1, "潮水", "海水");
    refused(&book, 1, BlockedWhy::Character('\u{b}'), "重新打一遍");
    // 只删掉它：显示改动的，删掉的字还要写进修订里。
    book.replace(1, "\u{b}", "");
    let blocked = blocked(&book, SHOWN);
    assert_eq!(blocked.why, BlockedWhy::Character('\u{b}'));
    assert_eq!(blocked.paragraph, Some(book.paragraphs[1].id));
    for options in [HIDDEN, ExportOptions::CLEAN] {
        export(&book, options);
    }
}

#[test]
fn a_mark_with_such_a_letter_is_written_again() {
    let texts = comments(&[(1, "甲", "多高？")]);
    let body = [
        para(&format!("{}{}", noted(1, &run("灯塔")), run("很高。"))),
        plain("末段。"),
    ];
    let bad = "看\u{b}看";
    let reply = || Reply {
        id: ai7_protocol::ids::ReplyId::random(),
        author: "编辑".into(),
        body: bad.into(),
        at: AT,
    };
    let ways: [fn(&mut Book); 5] = [
        |book| book.comment(0, "很高", "看\u{b}看").body = Some("看\u{b}看".into()),
        |book| {
            book.suggest(0, "很高", "极\u{b}高");
        },
        |book| book.suggest(0, "很高", "极高").body = Some("看\u{b}看".into()),
        |_| {},
        |_| {},
    ];
    for (nth, way) in ways.into_iter().enumerate() {
        let mut book = open(&body, &[("comments", &texts)], AsMarks);
        let count = book.marks.len();
        way(&mut book);
        match nth {
            // 编辑自己的批注、作者原来的批注，各添一条回复。
            3 => book.comment(0, "很高", "看看。").replies = vec![reply()],
            4 => book.marks[0].replies = vec![reply()],
            _ => {}
        }
        for options in [SHOWN, HIDDEN] {
            let blocked = blocked(&book, options);
            assert_eq!(blocked.why, BlockedWhy::MarkCharacter('\u{b}'), "{nth}");
            assert_eq!(blocked.paragraph, Some(book.paragraphs[0].id));
            let bad = if nth == 4 { 0 } else { book.marks.len() - 1 };
            assert_eq!(blocked.mark, Some(book.marks[bad].id), "{nth}");
            assert!(blocked.message().contains("删掉重写"));
            assert!(!format!("{blocked:?}{}", blocked.message()).contains("极"));
        }
        // 删掉重写。
        book.marks.truncate(count);
        book.marks[0].replies.clear();
        book.comment(0, "很高", "看看。");
        fine(&book);
    }
}

/// 作者的一条批注圈着两段，后一段删掉了，编辑又回了它一句：这一条没有地方挂，也说得出是它。
#[test]
fn a_bad_reply_names_its_mark_even_when_half_the_place_is_gone() {
    let texts = comments(&[(1, "甲", "多高？")]);
    let body = [
        para(&format!(
            "<w:commentRangeStart w:id=\"1\"/>{}",
            run("灯塔很高。")
        )),
        para(&format!(
            "{}<w:commentRangeEnd w:id=\"1\"/><w:r><w:commentReference w:id=\"1\"/></w:r>",
            run("潮水记得船。")
        )),
        plain("末段。"),
    ];
    let mut book = open(&body, &[("comments", &texts)], AsMarks);
    assert_eq!(book.marks.len(), 2);
    book.remove(1);
    book.marks[0].replies = vec![Reply {
        id: ai7_protocol::ids::ReplyId::random(),
        author: "编辑".into(),
        body: "看\u{b}看".into(),
        at: AT,
    }];
    let blocked = blocked(&book, SHOWN);
    assert_eq!(blocked.why, BlockedWhy::MarkCharacter('\u{b}'));
    assert_eq!(blocked.mark, Some(book.marks[0].id));
    assert_eq!(blocked.paragraph, Some(book.paragraphs[0].id));
}

/// 十种原因逐一对应到协议，段落号和标记号都带过去，一个也不并成“核对不上”。
#[test]
fn every_reason_keeps_its_own_name() {
    let (paragraph, mark) = (Some(ParagraphId::random()), Some(MarkId::random()));
    let at = BlockedAt { paragraph, mark };
    for (why, said) in [
        (BlockedWhy::Table, ExportFailed::Table(at)),
        (BlockedWhy::Character('\0'), ExportFailed::Character(at)),
        (
            BlockedWhy::MarkCharacter('\0'),
            ExportFailed::MarkCharacter(at),
        ),
        (BlockedWhy::Stranger, ExportFailed::Stranger(at)),
        (BlockedWhy::Mixed, ExportFailed::Mixed(at)),
        (BlockedWhy::Nowhere, ExportFailed::Nowhere(at)),
        (BlockedWhy::Text, ExportFailed::Text(at)),
        (BlockedWhy::Comments, ExportFailed::Comments(at)),
        (BlockedWhy::Original, ExportFailed::Original(at)),
        (BlockedWhy::Imported, ExportFailed::Imported(at)),
    ] {
        let failed = Failed::Blocked(Blocked {
            why,
            paragraph,
            detail: "",
            mark,
        });
        assert_eq!(failed.why(), Some(said));
    }
    assert_eq!(Failed::Cancelled.why(), None);
}

#[test]
fn a_note_the_original_never_had_is_typed_again() {
    let notes = footnotes(&[2]);
    let body = [
        para(&format!("{}{}", run("潮水"), note(2))),
        plain("记得船。"),
        plain("末段。"),
    ];
    let mut book = open(&body, &[("footnotes", &notes)], IntoText);
    let strange = [
        Anchored::Note {
            note: ParagraphId::random(),
        },
        Anchored::Image {
            source: "rI404".into(),
            original: ai7_protocol::ids::SourceId::random(),
            nth: None,
        },
    ];
    for what in strange {
        book.paragraphs[1].anchors = vec![Anchor { at: 2, what }];
        refused(&book, 1, BlockedWhy::Stranger, "另打成一段");
        let mut book = open(&body, &[("footnotes", &notes)], IntoText);
        retype(&mut book, 1);
        for built in fine(&book) {
            assert_eq!(laid(&built.bytes, View::Accept)[1], "记得船。");
        }
    }
}

#[test]
fn a_set_piece_with_an_image_is_put_back_and_commented_on() {
    let word = format!(
        "<w:r><w:ruby><w:rt>{}</w:rt><w:rubyBase>{}{}</w:rubyBase></w:ruby></w:r>",
        run("yīn"),
        run("灯塔"),
        image(7)
    );
    let body = [
        para(&format!("{}{word}{}", run("那"), run("呢。"))),
        plain("末段。"),
    ];
    let fresh = || open(&body, &[], IntoText);
    let mut book = fresh();
    book.replace(0, "塔", "台");
    refused(&book, 0, BlockedWhy::Mixed, "撤销这处改动");
    book.replace(0, "台", "塔");
    fine(&book);
    book.comment(0, "塔", "改成“台”。");
    fine(&book);
    // 只是建议，不用拒绝：改成批注带出去。
    let mut book = fresh();
    book.suggest(0, "塔", "台");
    let built = export(&book, SHOWN);
    assert_eq!((built.suggestions, built.comments), (0, 1));
    assert_eq!(built.left_out.len(), 1);
}

#[test]
fn a_new_footnote_where_there_are_none_is_taken_out() {
    let mut book = open(&[plain("潮水记得船。"), plain("末段。")], &[], IntoText);
    book.insert(2, "注里的话。");
    book.paragraphs[2].part = Part::Footnote;
    refused(&book, 2, BlockedWhy::Nowhere, "删掉这一段");
    book.remove(2);
    book.comment(1, "末段", "注里的话。");
    fine(&book);
}

/// 剩下三种是写出来核对不上，没有已知的稿子会触发。验的是提示里的办法本身走得通：
/// 在样样都有的一段上，另打一段、删掉批注、不带批注、不显示改动，都导得出来。
#[test]
fn the_ways_round_a_failed_check_go_out() {
    let texts = comments(&[(1, "甲", "多高？")]);
    let notes = footnotes(&[2]);
    let inner = format!(
        "{}{}{}{}{}",
        noted(1, &(run("灯塔") + &ruby("亳州"))),
        ins(3, "甲", &(run("都") + &note(2))),
        del(4, "乙", "旧话"),
        image(7),
        run("很高。")
    );
    let body = [plain("首段。"), para(&inner), plain("末段。")];
    let parts = [("comments", &*texts), ("footnotes", &*notes)];
    for choice in [AsMarks, IntoText] {
        let fresh = || {
            let mut book = open(&body, &parts, choice);
            book.replace(1, "很高", "极高");
            book.suggest(1, "极", "真");
            book.comment(1, "高", "改过了。");
            book
        };
        for (why, advice) in [
            (BlockedWhy::Text, "另打成一段"),
            (BlockedWhy::Comments, "删掉这一段上的批注"),
            (BlockedWhy::Original, "关掉“显示改动”"),
        ] {
            let blocked = Blocked {
                why,
                paragraph: None,
                detail: "",
                mark: None,
            };
            assert!(blocked.message().contains(advice));
        }
        // Text：另打成一段，删掉原来这一段。
        let mut book = fresh();
        let text = book.paragraphs[1].text.clone();
        retype(&mut book, 1);
        for built in fine(&book) {
            // 字全对上，作者的批注还在也行。
            let found = laid(&built.bytes, View::Accept)[1].replace(['‹', '›', '^', '1'], "");
            assert_eq!(found, text);
        }
        // Comments：删掉这一段上的批注，或者不带批注。
        let mut book = fresh();
        let here = book.paragraphs[1].id;
        book.marks
            .retain(|one| one.paragraph != here || one.kind != MarkKind::Comment);
        fine(&book);
        let without = ExportOptions {
            comments: false,
            ..SHOWN
        };
        assert_eq!(export(&fresh(), without).comments, 0);
        // Original：关掉“显示改动”。
        export(&fresh(), HIDDEN);
    }
}
