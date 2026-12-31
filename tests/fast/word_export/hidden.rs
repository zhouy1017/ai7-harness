//! 藏着的字导出以后还藏着，看得见的还看得见；搬了地方的字，粗体、斜体照旧。
//! 净稿、带修订的、旧的一版都逐字核。随机的那一套在 [`veils`](super::veils)。

use ai7_docx::{
    export::{LeftOut, Lost},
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
    veils::{
        ALL, EDITS, Kind, SHOWN, STYLES, VEILS, check, dress, keeps_style, looks, play_all,
        twins_as_written, wanted_with,
    },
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

/// 一段，段落标记是作者删掉的。
fn torn(id: u32, style: &str, inner: &str) -> String {
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    para(&format!(
        "<w:pPr>{style}<w:rPr><w:del w:id=\"{id}\" {who}/></w:rPr></w:pPr>{inner}"
    ))
}

#[test]
fn hidden_words_stay_hidden_when_the_mark_after_them_is_accepted_away() {
    let unseen = "<w:pStyle w:val=\"Unseen\"/>";
    let white = "<w:pStyle w:val=\"White\"/>";
    let shut =
        |style: &str, text: &str| para(&format!("<w:pPr>{style}</w:pPr>{}", dress("", text)));
    // 藏着的并进看得见的一段；连着并两回；看得见的并进藏着的一段。
    let shapes = [
        torn(1, unseen, &dress("", "暗号")) + &plain("明处的字。"),
        torn(1, white, &dress("", "暗号")) + &plain("明处的字。"),
        torn(1, unseen, &dress("", "暗号"))
            + &torn(2, "", &dress("", "中间"))
            + &shut(white, "白字"),
        torn(1, "", &dress("", "明处的字。")) + &shut(unseen, "暗号"),
    ];
    for (nth, shape) in shapes.iter().enumerate() {
        // 后面另有一处段落标记也删了、样式一样的，和它没关系。
        let body =
            plain("头一段。") + shape + &torn(8, "", &dress("", "另一处")) + &plain("末一段。");
        for choice in [IntoText, AsMarks] {
            let book = Book::open(docx(&body, &[("styles", STYLES)]), choice);
            // 改的是不相干的一段；打字在它里面；只写一条批注。
            let last = book.paragraphs.len() - 1;
            for at in [0, 1, last] {
                all_ways(&book, |desk| {
                    let one = desk.paragraphs()[at].id;
                    desk.edit(vec![text(one, 1, 1, "新")]).unwrap();
                });
            }
            let library = stock(&book);
            let desk = library.desk();
            let new = NewMark {
                id: MarkId::random(),
                kind: MarkKind::Comment,
                position: Position {
                    paragraph: desk.paragraphs()[last].id,
                    start: 0,
                    end: 1,
                },
                replacement: None,
                body: Some("问一句。".into()),
            };
            desk.add(vec![new], None);
            let now = desk.book(&book, None);
            for options in ALL {
                // 并入正文、记修订、一处也没改的，原样照抄，说一声。
                let as_is = choice == IntoText && options == EDITS;
                let built = match as_is {
                    true => now.build(options).unwrap(),
                    false => check(&now, options)
                        .unwrap_or_else(|why| panic!("{nth} {choice:?} {options:?}\n{why}")),
                };
                let told = |one: &Lost| one.body.contains("接受这处修订");
                assert_eq!(built.lost.iter().any(told), as_is, "{nth} {options:?}");
            }
            desk.close();
        }
    }
}

#[test]
fn a_mark_deleted_at_the_end_of_a_cell_joins_nothing() {
    // 黑底的一段并进后一段，后一段是格子里的最后一段，标记也删了：没有下一段可并，照它自己的样子。
    let black = "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"000000\"/>";
    let cell = torn(1, black, &dress(VEILS[2], "白字")) + &torn(2, "", &dress("", "格尾"));
    let table = format!(
        "<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc>{cell}</w:tc></w:tr></w:tbl>"
    );
    let body = plain("头一段。") + &table + &plain("末一段。");
    for choice in [IntoText, AsMarks] {
        let book = Book::open(docx(&body, &[]), choice);
        all_ways(&book, |desk| {
            let one = desk.paragraphs()[0].id;
            desk.edit(vec![text(one, 1, 1, "新")]).unwrap();
        });
    }
}

#[test]
fn a_paragraph_split_before_a_table_stays_split_though_its_mark_was_deleted() {
    // 作者删了表格前面那一段的段落标记，后面没有段可并。编辑在段末拆开、接着往下写：两段还是两段。
    let table = "<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc>";
    let table = format!("{table}{}</w:tc></w:tr></w:tbl>", plain("格里。"));
    let body = plain("头一段。") + &torn(1, "", &dress("", "表前一段")) + &table + &plain("末尾。");
    for choice in [IntoText, AsMarks] {
        let book = Book::open(docx(&body, &[]), choice);
        for kept in [Half::Front, Half::Rear] {
            for at in [2, 4] {
                all_ways(&book, |desk| {
                    let one = desk.paragraphs()[1].id;
                    let new = ParagraphId::random();
                    desk.edit(vec![EditChange::Split {
                        paragraph: one,
                        at,
                        new,
                        kept,
                        before_anchors: false,
                    }])
                    .unwrap();
                    let rear = desk.paragraphs()[2].id;
                    let end = Book::units(&desk.paragraphs()[2].text);
                    desk.edit(vec![text(rear, 0, end, "的年了")]).unwrap();
                });
            }
        }
    }
}

#[test]
fn deleted_words_look_as_before_once_the_deletion_is_rejected() {
    // 三段，前两段的回车是作者新敲的：全部拒绝以后并成一段，在黑底上。头一段并到藏着的第二段里，原处记成
    // 删掉的字不能照第二段另写成黑字：拒绝以后就看不见了。
    let black = "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"000000\"/>";
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    let line = |id: u32, style: &str, look: &str, words: &str| {
        let new = format!("<w:rPr><w:ins w:id=\"{id}\" {who}/></w:rPr>");
        para(&format!(
            "<w:pPr>{style}{new}</w:pPr>{}",
            dress(look, words)
        ))
    };
    let body = plain("头一段。")
        + &line(1, "", "<w:b/>", "看得见")
        + &line(2, "<w:pStyle w:val=\"Unseen\"/>", "", "藏着的一段")
        + &para(&format!("<w:pPr>{black}</w:pPr>{}", dress("", "黑底")))
        + &plain("末一段。");
    let book = Book::open(docx(&body, &[("styles", STYLES)]), IntoText);
    for (front, kept) in [
        (1, Half::Front),
        (1, Half::Rear),
        (0, Half::Front),
        (2, Half::Rear),
    ] {
        all_ways(&book, |desk| {
            let now = desk.paragraphs();
            let (front, rear) = (now[front].id, now[front + 1].id);
            desk.edit(vec![EditChange::Merge { front, rear, kept }])
                .unwrap();
        });
    }
    // 整段挪走的，原处删掉的那一份格式一个字不改。
    let now = all_ways(&book, |desk| {
        let now = desk.paragraphs();
        let (paragraph, after) = (now[1].id, Some(now[4].id));
        desk.edit(vec![EditChange::Move { paragraph, after }])
            .unwrap();
    });
    let built = now.build(EDITS).unwrap();
    let main = super::reader::unzip(&built.bytes).remove("word/document.xml");
    let main = String::from_utf8(main.unwrap()).unwrap();
    assert!(main.contains("<w:rPr><w:b/></w:rPr><w:delText"), "{main}");
}

#[test]
fn a_file_handed_over_untouched_says_which_words_will_show() {
    let body = plain("头一段。")
        + &torn(
            1,
            "<w:pStyle w:val=\"Unseen\"/>",
            &(dress("", "暗号") + &dress("<w:vanish w:val=\"0\"/>", "露着")),
        )
        + &plain("明处的字。")
        + &torn(2, "", &dress("", "看着没事"))
        + &plain("末一段。");
    let book = Book::open(docx(&body, &[("styles", STYLES)]), IntoText);
    let built = book.build(EDITS).unwrap();
    let main = |bytes: &[u8]| super::reader::unzip(bytes).remove("word/document.xml");
    assert_eq!(main(&built.bytes), main(&book.original));
    let said: Vec<&str> = built.lost.iter().map(|one| &*one.body).collect();
    assert_eq!(
        said,
        [
            "“明处的字。”前面有一处作者删掉的段落标记：接受这处修订以后，原来藏着的 2 个字会露出来。这一份照原件没有改，交出去以前请看一眼。"
        ]
    );
}

#[test]
fn a_note_that_went_missing_does_not_spell_out_hidden_words() {
    let mark = "<w:r><w:footnoteReference w:id=\"2\"/></w:r>";
    let notes = format!(
        "<w:footnote w:id=\"2\">{}</w:footnote>",
        para("<w:r><w:footnoteRef/></w:r>")
    );
    for veil in VEILS {
        let inner = [
            &*dress("", "前头"),
            &dress(veil, "暗一"),
            mark,
            &dress(veil, "暗二"),
            &dress("", "后头"),
        ];
        let inner: String = inner.concat();
        let odd = para(&inner);
        // 整段藏着的，前后没有看得见的字可说。
        let dark = para(&(dress(veil, "暗三") + &mark.replace("\"2\"", "\"3\"")));
        let notes = notes.clone() + &notes.replace("\"2\"", "\"3\"");
        let body = plain("头一段。") + &odd + &dark + &plain("末一段。");
        let mut book = Book::open(docx(&body, &[("footnotes", &notes)]), IntoText);
        book.remove(1);
        book.remove(1);
        let built = book.build(ALL[0]).unwrap();
        let said: Vec<&str> = built.lost.iter().map(|one| &*one.body).collect();
        assert_eq!(said.len(), 2, "{said:?}");
        assert!(said.iter().all(|one| !one.contains('暗')), "{said:?}");
        assert!(said[0].contains("“前头”"), "{said:?}");
    }
}

#[test]
fn one_letter_moved_by_hand_keeps_its_bold() {
    let bold = "<w:b/>";
    let one = |inner: &[String]| plain("头一段。") + &para(&inner.concat()) + &plain("末一段。");
    let retype = |body: &str, start, end, new: &str, back: (u32, &str)| {
        let book = Book::open(docx(body, &[]), IntoText);
        let library = stock(&book);
        let desk = library.desk();
        let id = desk.paragraphs()[1].id;
        desk.edit(vec![text(id, start, end, new)]).unwrap();
        desk.edit(vec![text(id, back.0, back.0, back.1)]).unwrap();
        let now = desk.book(&book, None);
        desk.close();
        ALL.map(|options| {
            let built = check(&now, options).unwrap();
            let line = dressed(&built.bytes, View::Accept).remove(1);
            let line = line.iter().map(|one| match one.bold {
                true => format!("*{}", one.letter),
                false => one.letter.to_string(),
            });
            line.collect::<String>()
        })
    };
    // 甲是粗的，剪到末尾。
    let body = one(&[dress(bold, "甲"), dress("", "乙丙")]);
    assert_eq!(retype(&body, 0, 1, "", (2, "甲")), ["乙丙*甲"; 4]);
    // 没有了的有两个甲，都是粗的。
    let body = one(&[dress(bold, "甲甲"), dress("", "乙丙")]);
    assert_eq!(retype(&body, 0, 2, "", (2, "甲")), ["乙丙*甲"; 4]);
    // 一个粗一个不粗：认不准，照旁边的。
    let body = one(&[dress(bold, "甲"), dress("", "甲"), dress("", "乙丙")]);
    assert_eq!(retype(&body, 0, 2, "", (2, "甲")), ["乙丙甲"; 4]);
}

#[test]
fn a_new_paragraph_before_a_table_does_not_hide_the_one_above_once_rejected() {
    // 作者新敲的回车在表格前面，后面没有段可并。编辑在它后面添了一段，段落样式又不一样：全部退回以后，前一段的字
    // 还是原件里的样子。
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    let table = "<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc>";
    let table = format!("{table}{}</w:tc></w:tr></w:tbl>", plain("格里。"));
    let shut = "<w:pStyle w:val=\"Unseen\"/>";
    for (own, other) in [("", shut), (shut, "")] {
        let typed = para(&format!(
            "<w:pPr>{own}<w:rPr><w:ins w:id=\"1\" {who}/></w:rPr></w:pPr>{}",
            dress("", "表前一段")
        ));
        let moved = para(&format!("<w:pPr>{other}</w:pPr>{}", dress("", "搬来的字")));
        let body = plain("头一段。") + &moved + &typed + &table + &plain("末尾。");
        for choice in [IntoText, AsMarks] {
            let book = Book::open(docx(&body, &[("styles", STYLES)]), choice);
            all_ways(&book, |desk| {
                let now = desk.paragraphs();
                let (paragraph, after) = (now[1].id, Some(now[2].id));
                desk.edit(vec![EditChange::Move { paragraph, after }])
                    .unwrap();
            });
        }
    }
}

#[test]
fn a_suggestion_turned_into_a_comment_does_not_mix_up_the_rest() {
    // 注音拆不开，第二条建议改成了批注。后面几条照自己换上的字核粗体、斜体，不能错开一条。
    let base = "<w:r><w:t>天地玄黄</w:t></w:r>";
    let ruby = format!(
        "<w:r><w:ruby><w:rt><w:r><w:t>yin</w:t></w:r></w:rt><w:rubyBase>{base}</w:rubyBase></w:ruby></w:r>"
    );
    let body = para(&ruby) + &plain("宇宙洪荒。") + &para(&dress("<w:i/>", "子丑寅卯辰巳"));
    for choice in [IntoText, AsMarks] {
        let book = Book::open(docx(&body, &[]), choice);
        let library = stock(&book);
        let desk = library.desk();
        for (nth, start, end, words) in [
            (0, 0, 1, "甲"),
            (0, 2, 3, "乙"),
            (1, 1, 2, "丙"),
            (2, 0, 1, "子议"),
            (2, 3, 4, "宙议"),
        ] {
            let position = Position {
                paragraph: desk.paragraphs()[nth].id,
                start,
                end,
            };
            let new = NewMark {
                id: MarkId::random(),
                kind: MarkKind::Suggestion,
                position,
                replacement: Some(words.into()),
                body: None,
            };
            desk.add(vec![new], None);
        }
        let now = desk.book(&book, None);
        let built = check(&now, ALL[2]).unwrap_or_else(|why| panic!("{choice:?}\n{why}"));
        assert_eq!(built.left_out.len(), 1, "{choice:?}");
        desk.close();
    }
}

/// 一位作者在同一处插了两笔一样的字，一笔藏着、一笔看得见，中间隔着别人插的：写出去谁先谁后照原件。
#[test]
fn two_insertions_alike_but_for_being_hidden_keep_their_order() {
    let ins = |id: usize, who: &str, look: &str, words: &str| {
        let who = format!("w:author=\"{who}\" w:date=\"2026-01-01T00:00:00Z\"");
        format!("<w:ins w:id=\"{id}\" {who}>{}</w:ins>", dress(look, words))
    };
    let small = "<w:sz w:val=\"3\"/>";
    for (first, last) in [("<w:vanish/>", small), (small, "<w:vanish/>")] {
        // 段落标记也是他插的，收进来编的号和字的先后就不一样。
        let new = "<w:ins w:id=\"4\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"/>";
        let mark = format!("<w:pPr><w:rPr>{new}</w:rPr></w:pPr>");
        let line = mark
            + &ins(1, "甲", first, "潮")
            + &ins(2, "乙", "", "水灯")
            + &ins(3, "甲", last, "潮");
        let body = plain("头一段。") + &para(&line) + &plain("末段。");
        let book = Book::open(docx(&body, &[("styles", STYLES)]), AsMarks);
        all_ways(&book, |desk| {
            let first = desk.paragraphs().remove(0);
            desk.edit(vec![text(first.id, 0, 0, "新")]).unwrap();
        });
    }
}

/// 那两笔说不出谁先谁后，只许它们俩对调：别的段、同一段里别的字，藏法错了照样是错。
#[test]
fn twins_excuse_nothing_but_their_own_order() {
    let ins = |id: usize, who: &str, look: &str, words: &str| {
        let who = format!("w:author=\"{who}\" w:date=\"2026-01-01T00:00:00Z\"");
        format!("<w:ins w:id=\"{id}\" {who}>{}</w:ins>", dress(look, words))
    };
    let (unseen, small) = ("<w:vanish/>", "<w:sz w:val=\"3\"/>");
    // 中间隔着别人插的，收进来才是两条。
    let twins = ins(1, "甲", unseen, "潮") + &ins(2, "乙", "", "水灯") + &ins(3, "甲", small, "潮");
    // 头一段是那两笔，后面跟着一个藏着的“甲”。第二段的“甲”看得见，第三段的藏着，第四段和头一段只差那个“甲”看得见。
    let body = [
        para(&(twins.clone() + &dress(unseen, "甲"))),
        para(&dress("", "甲")),
        para(&dress(unseen, "甲")),
        para(&(dress(unseen, "潮") + &dress("", "水灯") + &dress(small, "潮") + &dress("", "甲"))),
    ];
    let book = Book::open(docx(&body.concat(), &[("styles", STYLES)]), AsMarks);
    let built = book.build(SHOWN).ok().unwrap();
    let found = looks(&built.bytes);
    let (wanted, spans) = wanted_with(&book, SHOWN, &built).unwrap();
    assert_eq!(found.len(), 4);
    assert!(found == wanted || twins_as_written(&book, SHOWN, &found, &wanted, &spans));
    // 那两笔对调了的，算对。
    let mut swapped = wanted.clone();
    swapped[0].swap(0, 3);
    assert_ne!(swapped, wanted);
    let other = if found == wanted { &swapped } else { &wanted };
    assert!(twins_as_written(&book, SHOWN, &found, other, &spans));
    // 第三段藏着的“甲”写成了看得见的：和第二段长得一样，也不行。
    let mut bad = found.clone();
    bad[2] = found[1].clone();
    assert_ne!(bad[2], wanted[2]);
    assert!(
        !twins_as_written(&book, SHOWN, &bad, &wanted, &spans),
        "别的段的错被放过了"
    );
    // 头一段里那两笔以外的“甲”写成了看得见的：和第四段长得一样，也不行。
    let mut bad = found.clone();
    bad[0] = found[3].clone();
    assert!(
        !twins_as_written(&book, SHOWN, &bad, &wanted, &spans),
        "同一段里别的字的错被放过了"
    );
    // 另一段里也有这样两笔，先后正好反过来：头一段照它的样子写，对调得出来，可不是头一段在原件里的样子。
    // 别的段长得一样，不能替这一段作证。
    let turned =
        ins(4, "甲", small, "潮") + &ins(5, "乙", "", "水灯") + &ins(6, "甲", unseen, "潮");
    let both = para(&twins) + &para(&turned);
    let pair = Book::open(docx(&both, &[("styles", STYLES)]), AsMarks);
    let built = pair.build(SHOWN).ok().unwrap();
    let found = looks(&built.bytes);
    let (wanted, spans) = wanted_with(&pair, SHOWN, &built).unwrap();
    assert!(found == wanted || twins_as_written(&pair, SHOWN, &found, &wanted, &spans));
    assert_ne!(found[0], found[1]);
    let mut bad = found.clone();
    bad[0] = found[1].clone();
    assert!(
        !twins_as_written(&pair, SHOWN, &bad, &wanted, &spans),
        "别的段替这一段作了证"
    );
    // 没有那两笔的稿子，什么也不放过。
    let lone = Book::open(docx(&body[1..3].concat(), &[("styles", STYLES)]), AsMarks);
    let found = looks(&lone.build(SHOWN).ok().unwrap().bytes);
    let mut bad = found.clone();
    bad[1] = found[0].clone();
    assert!(!twins_as_written(&lone, SHOWN, &bad, &found, &Vec::new()));
}

#[test]
fn hidden_words_stay_hidden_however_the_book_was_edited() {
    // 弄坏了会红的几个。四百个种子的在扩展里。
    play_all([71, 614, 868], Kind::Alike);
}

#[test]
fn bold_and_italic_follow_their_words_however_the_book_was_edited() {
    play_all([78, 91, 799], Kind::Unique);
}

#[test]
fn circled_insertions_stay_circled_in_books_with_tables_and_hidden_words() {
    play_all([0, 2], Kind::Inserted);
}

/// 撞出过“同一处两笔同字、藏法不同”的那个种子，四类稿子都留着。
#[test]
fn the_seed_that_met_twins_still_passes() {
    for kind in [Kind::Alike, Kind::Unique, Kind::Moved, Kind::Inserted] {
        play_all([6_100_447], kind);
    }
}
