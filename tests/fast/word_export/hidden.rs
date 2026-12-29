//! 藏着的字导出以后还藏着，看得见的还看得见；搬了地方的字，粗体、斜体照旧。
//! 净稿、带修订的、旧的一版都逐字核。随机的那一套在 [`veils`](super::veils)。

use ai7_docx::{
    export::LeftOut,
    import::{
        HiddenWhy,
        RevisionChoice::{AsMarks, IntoText},
    },
};
use ai7_protocol::{
    ids::{MarkId, ParagraphId},
    ops::{
        manuscript::{EditChange, Half, TextChange},
        marks::{MarkKind, NewMark},
    },
    position::Position,
};

use super::{
    Book,
    library::{Desk, stock},
    make::{docx, para, plain},
    reader::{View, dressed},
    veils::{ALL, STYLES, VEILS, check, dress, keeps_style, play_all},
};

/// 收进来，改一通，现稿和存下的这一版各导一遍，每一种选项都核。
fn all_ways(book: &Book, change: impl FnOnce(&Desk)) -> Book {
    let library = stock(book);
    let desk = library.desk();
    change(&desk);
    let saved = desk.save("改好的");
    let now = desk.book(book, None);
    for options in ALL {
        check(&now, options).unwrap_or_else(|why| panic!("{options:?}\n{why}"));
    }
    // 存好以后又改了别的，再导存着的那一版。
    let first = desk.paragraphs().remove(0);
    desk.edit(vec![text(first.id, 0, 0, "后来又添的。")])
        .unwrap();
    let then = desk.book(book, Some(saved));
    for options in ALL {
        check(&then, options).unwrap_or_else(|why| panic!("旧版 {options:?}\n{why}"));
    }
    desk.close();
    now
}

fn text(paragraph: ParagraphId, start: u32, end: u32, text: &str) -> EditChange {
    EditChange::Text(TextChange {
        paragraph,
        start,
        end,
        text: text.into(),
        before_anchors: false,
    })
}

/// 第 `nth` 段从第 `at` 个字起拆开，前一半并进上一段。
fn hand_up(desk: &Desk, nth: usize, at: u32) {
    let now = desk.paragraphs();
    let (above, one) = (now[nth - 1].id, now[nth].id);
    let split = EditChange::Split {
        paragraph: one,
        at,
        new: ParagraphId::random(),
        kept: Half::Front,
        before_anchors: false,
    };
    desk.edit(vec![split]).unwrap();
    let merge = EditChange::Merge {
        front: above,
        rear: one,
        kept: Half::Front,
    };
    desk.edit(vec![merge]).unwrap();
}

#[test]
fn a_hidden_word_split_and_joined_to_the_paragraph_above_stays_hidden() {
    // 三种藏法单用、一段里混着用；从词中间断开。
    let mixed: String = VEILS.iter().map(|one| dress(one, "不可外传")).collect();
    let each = VEILS.map(|one| dress(one, "不可外传 藏着"));
    for inner in each.into_iter().chain([mixed]) {
        let body = plain("头一段的字。") + &para(&(inner + &dress("", "末了。")));
        for choice in [IntoText, AsMarks] {
            for at in [1, 5, 9] {
                let book = Book::open(docx(&body, &[]), choice);
                all_ways(&book, |desk| hand_up(desk, 1, at));
            }
        }
    }
}

#[test]
fn new_words_beside_hidden_ones_are_as_the_manuscript_marks_them() {
    for veil in VEILS {
        let body = para(&[dress("", "前头"), dress(veil, "藏着的"), dress("", "后头")].concat())
            + &para(&dress(veil, "整段藏着"));
        for choice in [IntoText, AsMarks] {
            let book = Book::open(docx(&body, &[]), choice);
            // 紧挨着前面、后面、夹在中间，换掉头一个字，连着看得见的一起换。
            for (start, end) in [
                (2, 2),
                (5, 5),
                (3, 3),
                (2, 3),
                (1, 4),
                (4, 6),
                (5, 6),
                (2, 5),
            ] {
                all_ways(&book, |desk| {
                    let one = desk.paragraphs()[0].id;
                    desk.edit(vec![text(one, start, end, "新打的")]).unwrap();
                });
            }
            for (start, end) in [(0, 0), (4, 4), (0, 4), (1, 4)] {
                all_ways(&book, |desk| {
                    let one = desk.paragraphs()[1].id;
                    desk.edit(vec![text(one, start, end, "新打的")]).unwrap();
                });
            }
            // 删掉藏着的，又打上一样的字：现在看得见了。
            all_ways(&book, |desk| {
                let one = desk.paragraphs()[0].id;
                desk.edit(vec![text(one, 2, 5, "")]).unwrap();
                desk.edit(vec![text(one, 2, 2, "藏着的")]).unwrap();
            });
        }
    }
}

#[test]
fn words_hidden_by_a_style_or_the_ground_keep_their_look_elsewhere() {
    let shade = |fill: &str| format!("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{fill}\"/>");
    let style = |id: &str| format!("<w:pStyle w:val=\"{id}\"/>");
    let white = "<w:color w:val=\"FFFFFF\"/>";
    let black = "<w:color w:val=\"000000\"/>";
    let shapes = [
        (style("Unseen"), "", ""),
        (style("White"), "", black),
        // 黑底白字看得见，黑底黑字看不见。
        (shade("000000"), white, black),
        (String::new(), "<w:rStyle w:val=\"Veiled\"/>", white),
    ];
    for (shape, one, two) in shapes {
        let odd = para(&format!(
            "<w:pPr>{shape}</w:pPr>{}{}",
            dress(one, "甲乙丙"),
            dress(two, "丁戊己")
        ));
        let body = plain("头一段。") + &odd + &plain("末一段。");
        for choice in [IntoText, AsMarks] {
            let book = Book::open(docx(&body, &[("styles", STYLES)]), choice);
            for at in [2, 4] {
                all_ways(&book, |desk| hand_up(desk, 1, at));
            }
            // 和后一段并起来，和前一段并起来，里面打字。
            for front in [0, 1] {
                for kept in [Half::Front, Half::Rear] {
                    all_ways(&book, |desk| {
                        let now = desk.paragraphs();
                        let (front, rear) = (now[front].id, now[front + 1].id);
                        let merge = EditChange::Merge { front, rear, kept };
                        desk.edit(vec![merge]).unwrap();
                    });
                }
            }
            all_ways(&book, |desk| {
                let one = desk.paragraphs()[1].id;
                desk.edit(vec![text(one, 1, 2, "新")]).unwrap();
                desk.edit(vec![text(one, 6, 6, "添上")]).unwrap();
                let level = EditChange::Level {
                    paragraph: one,
                    level: 2,
                };
                desk.edit(vec![level]).unwrap();
            });
        }
    }
}

#[test]
fn odd_things_between_hidden_words_go_along_with_them() {
    // 注音、制表符、软回车、链接夹在整段隐藏的字里。
    let ruby = "<w:r><w:ruby><w:rt><w:r><w:t>yin</w:t></w:r></w:rt>\
        <w:rubyBase><w:r><w:t>音</w:t></w:r></w:rubyBase></w:ruby></w:r>";
    let link = format!(
        "<w:hyperlink w:anchor=\"x\">{}</w:hyperlink>",
        dress("", "链接")
    );
    let inner = [
        &*dress("", "甲乙"),
        ruby,
        "<w:r><w:tab/></w:r>",
        &link,
        "<w:r><w:br/></w:r>",
        &dress("", "丙丁"),
    ]
    .concat();
    let odd = para(&format!(
        "<w:pPr><w:pStyle w:val=\"Unseen\"/></w:pPr>{inner}"
    ));
    let body = plain("头一段。") + &odd + &plain("末一段。");
    for choice in [IntoText, AsMarks] {
        let book = Book::open(docx(&body, &[("styles", STYLES)]), choice);
        for at in [1, 3, 5, 8] {
            all_ways(&book, |desk| hand_up(desk, 1, at));
        }
        all_ways(&book, |desk| {
            let now = desk.paragraphs();
            let (front, rear, kept) = (now[1].id, now[2].id, Half::Rear);
            desk.edit(vec![EditChange::Merge { front, rear, kept }])
                .unwrap();
        });
    }
}

#[test]
fn a_note_about_a_move_does_not_spell_out_hidden_words() {
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    let gone = "<w:r><w:t>挪走的话。</w:t></w:r>";
    let body = para(&format!(
        "{}<w:moveFrom w:id=\"1\" w:name=\"m\" {who}>{gone}</w:moveFrom>",
        dress("", "原处。")
    )) + &para(&format!(
        "{}{}<w:moveTo w:id=\"2\" w:name=\"m\" {who}>{gone}</w:moveTo>",
        dress(VEILS[0], "暗号"),
        dress("", "明处的字。")
    ));
    let body = body.replace(
        "<w:moveFrom ",
        &format!("<w:moveFromRangeStart w:id=\"8\" w:name=\"m\" {who}/><w:moveFrom "),
    );
    let body = body.replace(
        "</w:moveFrom>",
        "</w:moveFrom><w:moveFromRangeEnd w:id=\"8\"/>",
    );
    let body = body.replace(
        "<w:moveTo ",
        &format!("<w:moveToRangeStart w:id=\"9\" w:name=\"m\" {who}/><w:moveTo "),
    );
    let body = body.replace("</w:moveTo>", "</w:moveTo><w:moveToRangeEnd w:id=\"9\"/>");
    let book = Book::open(docx(&body, &[]), AsMarks);
    let said: Vec<_> = book
        .marks
        .iter()
        .filter_map(|one| one.body.as_deref())
        .collect();
    assert_eq!(said, ["作者把这几个字移到了“明处的字。”那一段。"]);
}

#[test]
fn suggested_words_are_hidden_only_where_they_should_be() {
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    for veil in VEILS {
        let added = dress("", "明着加") + &dress(veil, "暗着加");
        let body = plain("头一段。")
            + &para(&format!(
                "{}<w:ins w:id=\"1\" {who}>{added}</w:ins>{}",
                dress("", "看得见"),
                dress(veil, "看不见")
            ));
        let book = Book::open(docx(&body, &[]), AsMarks);
        let suggest = |desk: &Desk, start, end, words: &str| {
            let new = NewMark {
                id: MarkId::random(),
                kind: MarkKind::Suggestion,
                position: Position {
                    paragraph: desk.paragraphs()[1].id,
                    start,
                    end,
                },
                replacement: Some(words.into()),
                body: Some("说明。".into()),
            };
            desk.add(vec![new], None);
        };
        all_ways(&book, |desk| suggest(desk, 4, 5, "换"));
        // 换掉的前一半看得见、后一半看不见。
        all_ways(&book, |desk| suggest(desk, 2, 5, "换过"));
        // 挪到别处，作者的修订要另写。
        all_ways(&book, |desk| {
            let now = desk.paragraphs();
            let (paragraph, after) = (now[1].id, None);
            desk.edit(vec![EditChange::Move { paragraph, after }])
                .unwrap();
        });
        // 和作者的那一处挤在一起，写成批注：藏着的字不能原样写在批注里。
        let library = stock(&book);
        let desk = library.desk();
        suggest(&desk, 2, 4, "也改");
        let now = desk.book(&book, None);
        for options in ALL {
            let built = check(&now, options).unwrap();
            let parts = super::reader::unzip(&built.bytes);
            let said = parts.get("word/comments.xml").cloned().unwrap_or_default();
            assert!(!String::from_utf8(said).unwrap().contains("暗着加"));
        }
        desk.close();
    }
}

/// 作者的一条建议换上“明着加暗着加”，后三个字藏着；另一条删掉“看得见”。
fn two_suggestions(veil: &str) -> Book {
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    let added = dress("", "明着加") + &dress(veil, "暗着加");
    let gone = "<w:r><w:delText>看得见</w:delText></w:r>";
    let body = para(&format!(
        "<w:del w:id=\"1\" {who}>{gone}</w:del>{}<w:ins w:id=\"2\" {who}>{added}</w:ins>",
        dress("", "中间的字。")
    ));
    let book = Book::open(docx(&body, &[]), AsMarks);
    assert_eq!(book.marks.len(), 2);
    book
}

#[test]
fn a_suggestion_written_as_a_comment_does_not_spell_out_hidden_words() {
    for veil in VEILS {
        let mut book = two_suggestions(veil);
        // 两条挤在一处，后一条只好写成批注。
        (book.marks[1].start, book.marks[1].end) = (1, 1);
        for options in [ALL[2], ALL[3]] {
            let built = check(&book, options).unwrap();
            assert_eq!(built.left_out, [(book.marks[1].id, LeftOut::AsComment)]);
            let said = super::reader::unzip(&built.bytes).remove("word/comments.xml");
            let said = String::from_utf8(said.unwrap()).unwrap();
            assert!(said.contains("建议改为“明着加（这里有 3 个字"), "{said}");
            assert!(!said.contains("暗着加"));
        }
    }
}

#[test]
fn a_rewritten_suggestion_with_hidden_words_is_written_hidden_and_told() {
    for veil in VEILS {
        let mut book = two_suggestions(veil);
        let one = &mut book.marks[1];
        one.replacement = Some("明着改暗着加".into());
        // 分不清了，整处都算藏着。
        book.veiled.insert(one.id, vec![(0, 6, HiddenWhy::Hidden)]);
        for options in [ALL[2], ALL[3]] {
            let built = check(&book, options).unwrap();
            assert!(built.lost.iter().any(|one| one.body.contains("藏着的字")));
        }
        assert!(check(&book, ALL[0]).unwrap().lost.is_empty());
    }
}

#[test]
fn bold_and_italic_go_along_with_words_moved_by_hand() {
    let body = plain("春夏秋冬。")
        + &para(
            &[
                dress("<w:b/>", "天地玄黄"),
                dress("<w:i/>", "宇宙洪荒"),
                dress("", "日月盈昃"),
            ]
            .concat(),
        )
        + &plain("寒来暑往。");
    let whole = |book: &Book| {
        for options in ALL {
            let built = check(book, options).unwrap();
            keeps_style(book, &built).unwrap_or_else(|why| panic!("{options:?} {why}"));
        }
    };
    for choice in [IntoText, AsMarks] {
        let book = Book::open(docx(&body, &[]), choice);
        for at in [1, 2, 5, 9] {
            whole(&all_ways(&book, |desk| hand_up(desk, 1, at)));
        }
        // 剪一截带粗带斜的，贴到末一段中间。
        whole(&all_ways(&book, |desk| {
            let now = desk.paragraphs();
            let cut = text(now[1].id, 2, 7, "");
            let paste = text(now[2].id, 2, 2, "玄黄宇宙洪");
            desk.edit(vec![cut, paste]).unwrap();
        }));
        // 换上的新字照换掉的字，和早先一样。
        let now = all_ways(&book, |desk| {
            let one = desk.paragraphs()[1].id;
            desk.edit(vec![text(one, 0, 2, "乾坤")]).unwrap();
        });
        let built = check(&now, ALL[0]).unwrap();
        assert!(
            dressed(&built.bytes, View::Accept)[1][..2]
                .iter()
                .all(|one| one.bold)
        );
    }
}

#[test]
fn hidden_words_stay_hidden_however_the_book_was_edited() {
    // 弄坏了会红的几个。四百个种子的在扩展里。
    play_all([2, 87, 144], false);
}

#[test]
fn bold_and_italic_follow_their_words_however_the_book_was_edited() {
    play_all([2, 39, 315], true);
}
