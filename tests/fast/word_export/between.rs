//! 作者的批注起止写在哪里、段落怎么并怎么挪，写出去圈着的都还是原来那几个字。Word 圈整段的时候，起止就写在
//! 两段中间，段落里看不见它们。

use ai7_docx::{
    export::{ExportOptions, Reply},
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::{
    ids::{ParagraphId, ReplyId},
    ops::{
        manuscript::{EditChange, Half, NewParagraph, TextChange},
        marks::{MarkChange, MarkKind, MarkState},
    },
    position::Position,
};

use super::{
    Book,
    book::AT,
    dice::rounds,
    library::{Desk, stock},
    make::{docx, image, para, plain, run, zipped},
    reader::{View, laid, unzip},
    returned::sent as sent_out,
    rings::{
        BODY, added, circle_of, circled, cite, end, inside, joined, moved, play, play_inserted,
        renamed, settled_in_word, start, with,
    },
    veils::{PLAIN, SHOWN, check},
};

/// 起止写在段落之间的，段落并了、挪了，圈着的还是原来那几个字；只有圈着的那一段整个删掉了才算没处挂。
#[test]
fn a_comment_marked_between_paragraphs_follows_its_words() {
    let [one, two, three, four] = ["前段。", "丙丁。", "戊己。", "后段。"];
    let cited = |text: &str| para(&(cite(0) + &run(text)));
    let whole = [
        plain(one),
        start(0),
        plain(two),
        end(0),
        cited(three),
        plain(four),
    ]
    .concat();
    let both = [
        plain(one),
        start(0),
        plain(two),
        plain(three),
        end(0),
        cited(four),
    ]
    .concat();
    // 只有一头写在外面的。
    let inner = para(&(run("戊") + &end(0) + &cite(0) + &run("己。")));
    let opened = [plain(one), start(0), plain(two), inner, plain(four)].concat();
    let inner = para(&(run("丙") + &start(0) + &run("丁。")));
    let shut = [plain(one), inner, plain(three), end(0), cited(four)].concat();
    let bodies = [whole, both, opened, shut];
    // 先后：并进后面、并进前面、挪到最前、挪到最后、删掉。跨两段的，挪开了一段，中间的也圈进去。
    type Change = (&'static str, fn(&Desk), [&'static str; 4]);
    let same = ["丙丁。", "丙丁。戊己。", "丙丁。戊", "丁。戊己。"];
    let changes: [Change; 8] = [
        ("不动", |_| {}, same),
        ("并后留前", |desk| joined(desk, 1, Half::Front), same),
        ("并后留后", |desk| joined(desk, 1, Half::Rear), same),
        ("并前留前", |desk| joined(desk, 0, Half::Front), same),
        ("并前留后", |desk| joined(desk, 0, Half::Rear), same),
        (
            "最前",
            |desk| moved(desk, None),
            [
                "丙丁。",
                "丙丁。前段。戊己。",
                "丙丁。前段。戊",
                "丁。前段。戊己。",
            ],
        ),
        (
            "最后",
            |desk| moved(desk, Some(3)),
            [
                "丙丁。",
                "戊己。后段。丙丁。",
                "戊己。后段。丙丁。",
                "戊己。后段。丙丁。",
            ],
        ),
        (
            "删掉",
            |desk| {
                let paragraph = desk.paragraphs()[1].id;
                desk.edit(vec![EditChange::Remove { paragraph }]).unwrap();
            },
            ["", "戊己。", "戊", "戊己。"],
        ),
    ];
    for choice in [IntoText, AsMarks] {
        for (kind, body) in bodies.iter().enumerate() {
            let book = Book::open(with(body, 1), choice);
            let library = stock(&book);
            for (name, change, wanted) in &changes {
                let desk = library.desk();
                change(&desk);
                let now = desk.book(&book, None);
                while desk.undo() {}
                desk.close();
                let texts: Vec<_> = now.paragraphs.iter().map(|one| one.text.clone()).collect();
                for options in [SHOWN, PLAIN] {
                    let name = format!("{choice:?} 第 {kind} 种 {name} {}", options.show_edits);
                    let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                    let words = laid(&built.bytes, View::Accept).concat();
                    let words = words.replace(|one: char| "‹›^0".contains(one), "");
                    assert_eq!(words, texts.concat(), "{name}");
                    let found = circled(&built, false).remove("批0");
                    if wanted[kind].is_empty() && !options.show_edits {
                        // 圈着的字都没有了，又看不出删过：批注跟着没有，要说一声。
                        assert_eq!(found, None, "{name}");
                        let told = match choice {
                            IntoText => built.lost.iter().any(|one| one.body.contains("批0")),
                            AsMarks => !built.left_out.is_empty(),
                        };
                        assert!(told, "{name}");
                        continue;
                    }
                    assert_eq!(found.as_deref(), Some(wanted[kind]), "{name}");
                }
                // 不带批注的，不用说它。
                let bare = check(&now, ExportOptions::CLEAN).unwrap();
                assert!(bare.lost.is_empty() && circled(&bare, false).is_empty());
            }
        }
    }
}

/// 整段圈着的，编辑在段首、段尾添的字也在圈里：起止原来就写在这一段的外面。
/// 段落并过挪过，批注另写了起止，编辑在下面新写的回复也跟着走：和批注圈着一样的字，带不出去的要说。
#[test]
fn a_new_reply_goes_wherever_its_comment_goes() {
    let inner = para(&(run("丙") + &start(0) + &run("丁。")));
    let shut = [plain("前段。"), inner, plain("戊己。"), end(0)].concat();
    let inside = [
        plain("前段。"),
        para(&(run("丙") + &start(0) + &run("丁。"))),
        plain("戊己。"),
    ];
    let inside = inside.concat() + &para(&(run("后") + &end(0) + &cite(0) + &run("段。")));
    let shut = shut + &para(&(cite(0) + &run("后段。")));
    type Change = (&'static str, fn(&Desk));
    let changes: [Change; 4] = [
        ("并后", |desk| joined(desk, 1, Half::Front)),
        ("并前", |desk| joined(desk, 0, Half::Rear)),
        ("最后", |desk| moved(desk, Some(3))),
        ("删掉后一段", |desk| {
            let paragraph = desk.paragraphs()[2].id;
            desk.edit(vec![EditChange::Remove { paragraph }]).unwrap();
        }),
    ];
    for (kind, body) in [shut, inside].iter().enumerate() {
        let book = Book::open(with(body, 1), AsMarks);
        let library = stock(&book);
        for (name, change) in &changes {
            let desk = library.desk();
            change(&desk);
            let mut now = desk.book(&book, None);
            while desk.undo() {}
            desk.close();
            let new = Reply {
                id: ReplyId::random(),
                author: "编辑".into(),
                body: "再问".into(),
                at: AT,
            };
            assert!(now.marks[0].placed, "{name}");
            for mark in &mut now.marks {
                mark.replies.push(new.clone());
            }
            for options in [SHOWN, PLAIN] {
                let name = format!("第 {kind} 种 {name} {}", options.show_edits);
                let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                let all = circled(&built, false);
                let of = |said: &str| all.iter().find(|one| one.0.starts_with(said));
                let [first, reply] = ["批0", "再问"].map(|said| of(said).map(|one| one.1));
                assert!(first.is_some() && first == reply, "{name} {all:?}");
                assert!(built.left_out.is_empty(), "{name} {:?}", built.left_out);
            }
        }
    }
}

/// 起写在前一段的末尾，那一段只有作者插的字，编辑又从那里拆出几段：哪一段是原来的分不清，圈着的也不能多出
/// 编辑新打的字。止写在后一段开头的一样。
#[test]
fn a_paragraph_split_beside_the_edge_does_not_slip_into_the_circle() {
    let new = "<w:ins w:id=\"70\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\">";
    let new = format!("{new}{}</w:ins>", run("灯水"));
    let before = para(&(new.clone() + &start(0))) + &para(&(run("丙丁。") + &end(0) + &cite(0)));
    let after = para(&(start(0) + &run("丙丁。"))) + &para(&(end(0) + &cite(0) + &new));
    for (body, beside) in [(before, 1), (after, 2)] {
        let body = plain("前段。") + &body + &plain("后段。");
        let book = Book::open(with(&body, 1), AsMarks);
        let library = stock(&book);
        let old = book.paragraphs.iter().position(|one| one.text.is_empty());
        let paragraph = book.paragraphs[old.unwrap()].id;
        assert_eq!(old, Some(beside));
        for kept in [Half::Front, Half::Rear] {
            for before_anchors in [false, true] {
                let desk = library.desk();
                let split = EditChange::Split {
                    paragraph,
                    at: 0,
                    new: ParagraphId::random(),
                    kept,
                    before_anchors,
                };
                desk.edit(vec![split]).unwrap();
                let all = [NewParagraph {
                    id: ParagraphId::random(),
                    text: "新。".into(),
                    level: 0,
                }];
                let after = Some(desk.paragraphs()[old.unwrap()].id);
                let paragraphs = all.to_vec();
                desk.edit(vec![EditChange::Insert { after, paragraphs }])
                    .unwrap();
                let now = desk.book(&book, None);
                while desk.undo() {}
                desk.close();
                for options in [SHOWN, PLAIN] {
                    let name = format!("{beside} {kept:?} {before_anchors} {}", options.show_edits);
                    let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                    let found = circled(&built, false).remove("批0");
                    assert_eq!(found.as_deref(), Some("丙丁。"), "{name}");
                }
            }
        }
    }
}

/// 圈着的头几个、末几个字是作者插的，编辑从它们旁边拆段：插的字留在哪一段都行，稿子的字一个不多一个不少。
#[test]
fn a_circle_split_beside_an_insertion_keeps_its_words() {
    let new = "<w:ins w:id=\"70\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\">";
    let new = format!("{new}{}</w:ins>", run("插"));
    let first = run("记") + &start(0) + &new + &run("丙丁。") + &end(0) + &cite(0);
    let last = start(0) + &run("丙丁。") + &new + &end(0) + &cite(0) + &run("记");
    for (inner, at) in [(first, 1), (last, 3)] {
        let body = plain("前段。") + &para(&inner) + &plain("后段。");
        let book = Book::open(with(&body, 1), AsMarks);
        let library = stock(&book);
        for kept in [Half::Front, Half::Rear] {
            for before_anchors in [false, true] {
                let desk = library.desk();
                let split = EditChange::Split {
                    paragraph: book.paragraphs[1].id,
                    at,
                    new: ParagraphId::random(),
                    kept,
                    before_anchors,
                };
                desk.edit(vec![split]).unwrap();
                let now = desk.book(&book, None);
                while desk.undo() {}
                desk.close();
                for options in [SHOWN, PLAIN] {
                    let name = format!("{at} {kept:?} {before_anchors} {}", options.show_edits);
                    let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                    let found = circled(&built, false).remove("批0").unwrap();
                    assert_eq!(found.replace('插', ""), "丙丁。", "{name}");
                }
            }
        }
    }
}

/// 圈着的字还在原处、只是有一条建议要换掉它，编辑又在别处打了个一样的字：那不是搬过去的，圈不到那里去。
#[test]
fn a_letter_typed_elsewhere_is_not_the_one_a_suggestion_takes_out() {
    let body = [
        plain("前段。"),
        para(&(start(0) + &run("甲乙丙丁"))),
        para(&(end(0) + &cite(0) + &run("戊己庚辛"))),
        plain("末段。"),
    ];
    let book = Book::open(with(&body.concat(), 1), IntoText);
    let library = stock(&book);
    let desk = library.desk();
    let paragraph = book.paragraphs[2].id;
    desk.edit(vec![EditChange::Remove { paragraph }]).unwrap();
    let typed = TextChange {
        paragraph: book.paragraphs[3].id,
        start: 0,
        end: 0,
        text: "丁新".into(),
        before_anchors: false,
    };
    desk.edit(vec![EditChange::Text(typed)]).unwrap();
    let mut now = desk.book(&book, None);
    desk.close();
    now.suggest(1, "丙丁", "议");
    for options in [SHOWN, PLAIN] {
        let built = check(&now, options).unwrap();
        let found = circled(&built, false).remove("批0");
        assert_eq!(found.as_deref(), Some("甲乙议"));
    }
}

/// 起止写在两段中间的，圈着的那一段整句剪走、贴到别的段里，批注跟过去。
#[test]
fn a_comment_goes_with_a_sentence_cut_and_pasted() {
    let words = "夜里灯塔亮着。";
    let body = [
        plain("前段。"),
        start(0),
        plain(words),
        end(0),
        para(&(cite(0) + &run("戊己。"))),
        plain("末段。"),
    ];
    let book = Book::open(with(&body.concat(), 1), IntoText);
    let library = stock(&book);
    let desk = library.desk();
    let paste = TextChange {
        paragraph: book.paragraphs[3].id,
        start: 2,
        end: 2,
        text: words.into(),
        before_anchors: false,
    };
    let paragraph = book.paragraphs[1].id;
    desk.edit(vec![
        EditChange::Text(paste),
        EditChange::Remove { paragraph },
    ])
    .unwrap();
    let now = desk.book(&book, None);
    desk.close();
    for options in [SHOWN, PLAIN] {
        let built = check(&now, options).unwrap();
        let found = circled(&built, false).remove("批0");
        assert_eq!(found.as_deref(), Some(words), "{}", options.show_edits);
        assert!(built.lost.is_empty(), "{:?}", built.lost);
    }
}

/// 作者的批注圈着他自己插进来、还没有采纳的字。相邻的两笔，各圈一笔、两笔都圈；段落怎么并、留哪一段的号，先处置了
/// 哪一笔，圈着的还是原来那几笔，一笔不多、一笔不少。写出去的在 Word 里只接受一笔、退回另一笔，收回来再导，也一样。
#[test]
fn a_circle_around_new_words_keeps_to_the_insertions_it_was_about() {
    let old = "<w:r><w:delText>潮。</w:delText></w:r>";
    let old = format!("<w:del w:id=\"70\" w:author=\"甲\">{old}</w:del>");
    let shut = end(0) + &cite(0);
    let texts = ["于", "灯散"];
    let [one, two] = [added(71, texts[0]), added(72, texts[1])];
    let bodies = [
        (
            [true, false],
            [old.clone() + &start(0) + &one + &shut, two.clone()],
        ),
        ([false, true], [old.clone() + &one, start(0) + &two + &shut]),
        ([true, true], [old + &start(0) + &one, two + &shut]),
    ];
    for (about, [one, two]) in &bodies {
        let body = [plain("前段。"), para(one), para(two), plain("末段。")];
        let book = Book::open(with(&body.concat(), 1), AsMarks);
        let library = stock(&book);
        let ids = texts.map(|words| {
            let mut all = book.marks.iter();
            let found = all.find(|one| one.replacement.as_deref() == Some(words));
            found.unwrap().id
        });
        let places = (0..3).flat_map(|front| [(front, Half::Front), (front, Half::Rear)]);
        let places = [None].into_iter().chain(places.map(Some));
        for (settled, joint) in places.flat_map(|one| (0..3).map(move |settled| (settled, one))) {
            let desk = library.desk();
            if settled > 0 {
                let (yes, no) = (settled - 1, 2 - settled);
                desk.decide(ids[yes], MarkState::Accepted, Some(texts[yes]))
                    .unwrap();
                desk.decide(ids[no], MarkState::Rejected, None).unwrap();
            }
            if let Some((front, kept)) = joint {
                joined(&desk, front, kept);
            }
            let now = desk.book(&book, None);
            while desk.undo() {}
            desk.close();
            // 先采纳“于”、退回“灯散”，再并段，标记的位置待确认、它那一段又并走了：采纳了的字照字认得出来（那一段
            // 并走了，就到别的段的新字里找），六格都圈得准，一格也不用列。原来有四格说不准、写死成退成一个点再列一条。
            for options in [SHOWN, PLAIN] {
                let name = format!("{about:?} {settled} {joint:?} {}", options.show_edits);
                let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                let found = inside(&built.bytes, "批0").unwrap_or_else(|| panic!("{name}"));
                let words: Vec<&str> = found.iter().map(|one| &*one.1).collect();
                let left = (0..2).filter(|&nth| about[nth] && [0, nth + 1].contains(&settled));
                let left: Vec<&str> = left.map(|nth| texts[nth]).collect();
                assert!(built.left_out.is_empty(), "{name}");
                assert_eq!(words, left, "{name}");
                assert!(built.lost.is_empty(), "{name} {:?}", built.lost);
                if settled > 0 {
                    continue;
                }
                // 两笔还是两笔，编号各是各的。
                let ids: Vec<_> = found.iter().map(|one| one.0.clone()).collect();
                assert!(ids.iter().all(Option::is_some), "{name} {ids:?}");
                assert!(ids.len() < 2 || ids[0] != ids[1], "{name} {ids:?}");
                for (nth, kept) in texts.iter().enumerate() {
                    let settled = settled_in_word(&built.bytes, kept);
                    let found = inside(&settled, "批0").unwrap();
                    let wanted = about[nth].then(|| (None, kept.to_string()));
                    assert_eq!(found, Vec::from_iter(wanted), "{name} 只接受 {kept}");
                }
                let again = Book::open(built.bytes, AsMarks);
                for options in [SHOWN, PLAIN] {
                    let built = check(&again, options).unwrap();
                    let found = inside(&built.bytes, "批0").unwrap();
                    let words: Vec<&str> = found.iter().map(|one| &*one.1).collect();
                    assert_eq!(words, left, "{name} 再导");
                }
            }
        }
    }
}

/// 作者插的字单独圈着，和稿子的字一起圈着，挨着的两笔只圈一笔，一笔只圈一半；一处不改，并段，移段，写出去圈着的
/// 都还是那几个字。收回来再导也一样。
#[test]
fn inserted_words_stay_in_the_circle_or_out_of_it() {
    let shut = end(0) + &cite(0);
    let (s, new) = (start(0), added(70, "灯"));
    let other = "<w:ins w:id=\"71\" w:author=\"乙\" w:date=\"2026-02-02T00:00:00Z\">";
    let other = format!("{other}{}</w:ins>", run("散"));
    let old = "<w:del w:id=\"72\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"><w:r><w:delText>旧</w:delText></w:r></w:del>";
    let half = "<w:ins w:id=\"70\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\">";
    let half = format!("{half}{}{s}{}</w:ins>", run("散"), run("灯"));
    let ahead = "<w:ins w:id=\"73\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\">";
    let ahead = format!("{ahead}{}</w:ins>", run("新"));
    let lines: [(&[String], &str); 16] = [
        (&[s.clone() + &new + &shut], "灯"),
        (&[run("乙") + &s + &new + &shut + &run("丙")], "灯"),
        (&[s.clone() + &new, run("字") + &shut], "灯字"),
        (
            &[run("乙") + &s + &new, run("字") + &shut + &run("丙")],
            "灯字",
        ),
        (&[s.clone() + &run("字"), new.clone() + &shut], "字灯"),
        (
            &[
                run("乙") + &s + &run("字"),
                new.clone() + &shut + &run("丙"),
            ],
            "字灯",
        ),
        (
            &[run("乙") + &s + &run("字") + &new + &shut, run("丙")],
            "字灯",
        ),
        (
            &[run("乙") + &s + &new + &run("字") + &shut, run("丙")],
            "灯字",
        ),
        (&[run("乙") + &s + &new + &shut + &other], "灯"),
        (&[run("乙") + &other + &s + &new + &shut], "灯"),
        (&[s.clone() + &run("字") + &new + &shut + &other], "字灯"),
        (&[other.clone() + &s + &new + &run("字") + &shut], "灯字"),
        (&[run("乙") + &half + &shut + &run("丙")], "灯"),
        (&[run("乙") + &s + old + &shut + &new + &run("丙")], ""),
        // 换上的字写在删掉的前面，圈从当中起、到当中止。
        (&[run("乙") + &ahead + &s + old + &run("字") + &shut], "字"),
        (&[run("乙") + &s + &ahead + &shut + old + &run("字")], "新"),
    ];
    for (nth, (inner, wanted)) in lines.iter().enumerate() {
        let inner: String = inner.iter().map(|one| para(one)).collect();
        let body = plain("前。") + &inner + &plain("后。") + &plain("末。");
        let book = Book::open(with(&body, 1), AsMarks);
        let library = stock(&book);
        let count = book.paragraphs.len();
        let joints = (0..count - 1).flat_map(|front| [(front, Half::Front), (front, Half::Rear)]);
        let mut edits: Vec<(String, Book)> = vec![("不改".into(), book)];
        for (front, kept) in joints {
            let desk = library.desk();
            joined(&desk, front, kept);
            edits.push((format!("并 {front} {kept:?}"), desk.book(&edits[0].1, None)));
            while desk.undo() {}
            desk.close();
        }
        // 第二段搬到最前、最后。跨段的一条搬开以后隔着别的字，圈不准的要说一声。
        for after in [None, Some(count - 1)] {
            let desk = library.desk();
            moved(&desk, after);
            edits.push((format!("移 {after:?}"), desk.book(&edits[0].1, None)));
            while desk.undo() {}
            desk.close();
        }
        for (edit, now) in &edits {
            for options in [SHOWN, PLAIN] {
                let name = format!("第 {nth} 种 {edit} {}", options.show_edits);
                let built = check(now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                let words = |bytes: &[u8]| -> String {
                    let found = inside(bytes, "批0").unwrap_or_else(|| panic!("{name}"));
                    found.into_iter().map(|one| one.1).collect()
                };
                let found = words(&built.bytes);
                assert!(built.left_out.is_empty(), "{name} {found}");
                if edit.starts_with('移') && inner.matches("<w:p>").count() > 1 {
                    let told = built.lost.iter().any(|one| one.body.contains("批0"));
                    let part = !found.is_empty() && found.chars().all(|one| wanted.contains(one));
                    let all = wanted.chars().all(|one| found.contains(one));
                    assert!(all || part && told, "{name} {found} {:?}", built.lost);
                    continue;
                }
                assert_eq!(found, *wanted, "{name}");
                assert!(built.lost.is_empty(), "{name} {:?}", built.lost);
                let again = Book::open(built.bytes, AsMarks);
                let built = check(&again, options).unwrap();
                assert_eq!(words(&built.bytes), *wanted, "{name} 再导");
            }
        }
    }
}

/// 编辑自己的批注导出去，作者在圈里头、圈外头各插了几个字；作者的批注收进来以后，编辑改写了那句话。要另写一条的，
/// 圈着的插入字也照原来的：导出、收回、再导，都不掉出来，也不多圈。
#[test]
fn a_comment_written_anew_keeps_the_inserted_words_it_circled() {
    let mut mine = Book::open(docx(&plain("前后字尾。"), &[]), AsMarks);
    mine.comment(0, "字", "请核实");
    let built = mine.export(SHOWN);
    let ledger: Vec<_> = sent_out(&built).collect();
    let mut files = unzip(&built.bytes);
    let body = String::from_utf8(files.remove(BODY).unwrap()).unwrap();
    let [open, shut] = ["<w:commentRangeStart", "<w:commentRangeEnd"].map(|tag| {
        let (_, one) = body.split_once(tag).unwrap();
        format!("{tag}{}/>", one.split_once("/>").unwrap().0)
    });
    let [one, two] = [added(90, "灯"), added(91, "散")];
    for (new_open, new_shut, wanted) in [
        (two.clone() + &open, one.clone() + &shut, "字灯"),
        (open.clone() + &one, shut.clone() + &two, "灯字"),
        (open.clone(), shut.clone() + &two, "字"),
    ] {
        let body = body.replace(&open, &new_open).replace(&shut, &new_shut);
        files.insert(BODY.into(), body.into_bytes());
        let book = Book::known(zipped(&files), AsMarks, &ledger, |_| true);
        assert_eq!(
            book.marks.iter().filter(|one| one.body.is_some()).count(),
            1
        );
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap();
            assert_eq!(circle_of(&built, "请核实"), wanted);
            assert!(built.lost.is_empty(), "{:?}", built.lost);
            let again = Book::open(built.bytes, AsMarks);
            assert_eq!(
                circle_of(&check(&again, options).unwrap(), "请核实"),
                wanted
            );
        }
    }

    let (s, shut) = (start(0), end(0) + &cite(0));
    let ruby = format!(
        "<w:r><w:ruby><w:rt>{}</w:rt><w:rubyBase>{}</w:rubyBase></w:ruby></w:r>",
        run("yin"),
        run("音乐")
    );
    // 圈从头一段段末插的字起，标记上只有后两段的字：头一段本来不用重写。
    let apart = [
        para(&(run("前") + &s + &one)),
        plain("甲乙"),
        para(&(run("丙") + &shut + &run("丁"))),
    ];
    for (body, wanted) in [
        (
            para(&(run("乙") + &s + &one + &shut + &two + &run("丙"))),
            "灯",
        ),
        (
            para(&(run("乙") + &two + &s + &one + &shut + &run("丙"))),
            "灯",
        ),
        (
            para(&(s.clone() + &run("乙") + &one + &shut + &two)),
            "乙灯",
        ),
        (
            para(&(two.clone() + &s + &one + &run("乙") + &shut)),
            "灯乙",
        ),
        // 旁边的字在注音里，标记扩成了整个词。
        (para(&(ruby.clone() + &s + &one + &shut + &ruby)), "灯"),
        (apart.concat(), "灯甲乙丙"),
    ] {
        let mut book = Book::open(with(&body, 1), AsMarks);
        let mine = book.marks.iter_mut().filter(|one| one.body.is_some());
        mine.for_each(|one| one.body = Some("改写过".into()));
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap();
            assert_eq!(circle_of(&built, "改写过"), wanted, "{body}");
            assert!(built.lost.is_empty(), "{:?}", built.lost);
            let again = Book::open(built.bytes, AsMarks);
            assert_eq!(
                circle_of(&check(&again, options).unwrap(), "改写过"),
                wanted
            );
        }
    }
}

/// 几种容易认错的：挨着的两个字一样、删掉了一个；移过来的和插进来的一模一样；换上的字写在删掉的字中间；跨段的
/// 一条，两段换过先后，中间夹着后来采纳的字。圈着的都还是原来那几笔，也不算编辑重新放过。
#[test]
fn look_alikes_do_not_move_the_circle() {
    let (s, shut) = (start(0), end(0) + &cite(0));
    let one = added(90, "灯");
    let gone = |id: usize, words: &str| {
        let words = format!("<w:r><w:delText>{words}</w:delText></w:r>");
        format!(
            "<w:del w:id=\"{id}\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\">{words}</w:del>"
        )
    };
    let moved = |kind: &str| {
        let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
        let own = 80 + kind.len();
        format!(
            "<w:move{kind}RangeStart w:id=\"{own}\" w:name=\"m\" {who}/>\
             <w:move{kind} w:id=\"8{own}\" {who}>{}</w:move{kind}>\
             <w:move{kind}RangeEnd w:id=\"{own}\"/>",
            run("灯")
        )
    };
    let edit = |inner: &str, change: &dyn Fn(&mut Book)| {
        let mut book = Book::open(with(inner, 1), AsMarks);
        change(&mut book);
        book
    };
    let cases: Vec<(Book, &str)> = vec![
        // 圈着的在后一个“于”旁边，删掉的认成哪一个都行。
        (
            edit(
                &para(&(run("慢建于于") + &s + &one + &shut + &run("末"))),
                &|book| {
                    book.change(0, 1, 3, "");
                },
            ),
            "灯",
        ),
        (
            edit(
                &para(&(run("前") + &s + &one + &shut + &run("于于末"))),
                &|book| {
                    book.change(0, 1, 2, "");
                },
            ),
            "灯",
        ),
        // 前一个“灯”是从后面移来的，圈着的是插进来的那一个。
        (
            edit(
                &(para(&(run("前") + &moved("To") + &s + &one + &shut + &run("后")))
                    + &para(&(run("原处") + &moved("From") + &run("末")))),
                &|book| book.change(0, 0, 1, "首"),
            ),
            "灯",
        ),
        // 删两个字，换上的写在它们中间，圈从换上的后面起。
        (
            edit(
                &para(
                    &(run("前")
                        + &gone(92, "旧")
                        + &one
                        + &s
                        + &gone(93, "字")
                        + &run("后")
                        + &shut),
                ),
                &|book| book.change(0, 0, 1, "首"),
            ),
            "后",
        ),
        (
            edit(
                &para(
                    &(run("前")
                        + &s
                        + &gone(92, "旧")
                        + &one
                        + &shut
                        + &gone(93, "字")
                        + &run("后")),
                ),
                &|book| book.change(0, 0, 1, "首"),
            ),
            "灯",
        ),
    ];
    for (nth, (book, wanted)) in cases.iter().enumerate() {
        for options in [SHOWN, PLAIN] {
            let built = check(book, options).unwrap_or_else(|why| panic!("第 {nth} 种：{why}"));
            assert_eq!(circle_of(&built, "批0"), *wanted, "第 {nth} 种");
            assert!(
                built.lost.iter().all(|one| !one.body.contains("批0")),
                "{:?}",
                built.lost
            );
        }
    }

    // 前一段段末插了“灯”，圈从它起、到后两段；后来第三段搬到前面，中间一段又采纳了“散”。
    let body = [
        para(&(run("前") + &s + &one)),
        para(&run("甲乙")),
        para(&(run("丙") + &shut + &added(91, "散") + &run("丁"))),
        plain("末段。"),
    ];
    let mut book = Book::open(with(&body.concat(), 1), AsMarks);
    book.change(2, 1, 1, "散");
    let mut mine = book.marks.iter_mut();
    let taken = mine.find(|one| one.replacement.as_deref() == Some("散"));
    taken.unwrap().state = MarkState::Accepted;
    book.shift(2, 1);
    for options in [SHOWN, PLAIN] {
        let built = check(&book, options).unwrap();
        let words = circle_of(&built, "批0");
        assert!(words.contains('灯') && words.contains("甲乙"), "{words}");
    }
}

/// 编辑把作者的批注换到别处、换到刚采纳的字上，跟着编辑走，不再去圈原来那几笔；圈着的末一个字编辑建议换掉的，
/// 换上去的字也圈着。
#[test]
fn a_comment_the_editor_put_elsewhere_goes_there() {
    let (s, shut) = (start(0), end(0) + &cite(0));
    let one = added(90, "灯");
    let place = |book: &mut Book, start: u32, words: &str| {
        let mut mine = book.marks.iter_mut().filter(|one| one.body.is_some());
        let mark = mine.next().unwrap();
        (mark.start, mark.end) = (start, start + Book::units(words));
    };
    // 只圈着插进来的字，导入时扩成了旁边那个字；换过去的地方，末一个字碰巧一样。
    let hollow = para(&(run("前乙") + &s + &one + &shut + &run("中间又乙末")));
    let hollow = || Book::open(with(&hollow, 1), AsMarks);
    let mut moved = hollow();
    place(&mut moved, 4, "又乙");
    // 换过去的地方，头一个字就是导入时扩成的那一个。
    let first = para(&(s.clone() + &one + &shut + &run("乙丙末")));
    let mut first = Book::open(with(&first, 1), AsMarks);
    place(&mut first, 0, "乙丙");
    // 圈着“字”，旁边插的“灯”没有圈着；采纳以后把批注放上去。
    let beside = para(&(run("前") + &s + &run("字") + &shut + &one + &run("末")));
    let beside = || Book::open(with(&beside, 1), AsMarks);
    let taken = || {
        let mut book = beside();
        book.change(0, 2, 2, "灯");
        let mut mine = book
            .marks
            .iter_mut()
            .filter(|one| one.replacement.is_some());
        mine.next().unwrap().state = MarkState::Accepted;
        book
    };
    let [mut over, mut both] = [taken(), taken()];
    place(&mut over, 2, "灯");
    place(&mut both, 1, "字灯");
    // 圈着“灯字”，编辑建议把“字”换掉。
    let swapped = para(&(run("前") + &s + &one + &run("字") + &shut + &run("末")));
    let mut swapped = Book::open(with(&swapped, 1), AsMarks);
    swapped.suggest(0, "字", "词");
    // 只圈着“灯”，采纳以后编辑建议把它换掉。
    let mut replaced = hollow();
    replaced.change(0, 2, 2, "灯");
    let mut mine = replaced.marks.iter_mut();
    let mine = mine.find(|one| one.replacement.is_some());
    mine.unwrap().state = MarkState::Accepted;
    replaced.suggest(0, "灯", "词");
    for (book, wanted) in [
        (&hollow(), "灯"),
        (&moved, "又乙"),
        (&first, "乙丙"),
        (&beside(), "字"),
        (&taken(), "字"),
        (&over, "灯"),
        (&both, "字灯"),
        (&swapped, "灯词"),
        (&replaced, "词"),
    ] {
        for options in [SHOWN, PLAIN] {
            let built = check(book, options).unwrap_or_else(|why| panic!("{wanted}：{why}"));
            assert_eq!(circle_of(&built, "批0"), wanted);
            assert!(built.lost.is_empty(), "{wanted} {:?}", built.lost);
        }
    }
}

/// 旁边那个字删掉以后，标记自己找到了别处一样的字上；采纳了的一条位置待确认，两头碰巧各有一样的字；圈着两段、
/// 后来换过先后的，删掉的字前面还有一笔没圈着的插入。圈着的插入字都还圈着，说不准的列一条；编辑把圈缩小了的，
/// 照缩小以后的，也列一条。
#[test]
fn a_mark_that_wandered_off_does_not_drop_the_inserted_words() {
    let (s, shut) = (start(0), end(0) + &cite(0));
    let one = added(90, "灯");
    let wandered = para(&(run("前于间于") + &s + &one + &shut));
    let mut wandered = Book::open(with(&wandered, 1), AsMarks);
    wandered.change(0, 3, 4, "");
    let mut mine = wandered.marks.iter_mut().filter(|one| one.body.is_some());
    let mark = mine.next().unwrap();
    (mark.placed, mark.start, mark.end) = (true, 1, 2);

    let who = "w:author=\"乙\" w:date=\"2026-01-01T00:00:00Z\"";
    let gone = |id: usize, words: &str| {
        format!("<w:del w:id=\"{id}\" {who}><w:r><w:delText>{words}</w:delText></w:r></w:del>")
    };
    let body = para(&(added(91, "了") + &run("年每") + &s + &one + &run("间了") + &shut));
    let twice = |anew: bool| {
        let mut book = Book::open(with(&body, 1), AsMarks);
        book.change(0, 0, 2, "了");
        for mark in &mut book.marks {
            if mark.body.is_none() {
                if mark.replacement.as_deref() == Some("了") {
                    mark.state = MarkState::Accepted;
                    (mark.placed, mark.start, mark.end) = (false, 0, 9);
                }
            } else if anew {
                mark.body = Some("改写过".into());
            }
        }
        book
    };
    let [twice, anew] = [false, true].map(twice);

    let body = [
        para(&(added(90, "每") + &s + &added(91, "灯") + &gone(92, "是"))),
        para(&(run("甲") + &shut + &run("乙"))),
        plain("末段。"),
    ];
    let mut turned = Book::open(with(&body.concat(), 1), AsMarks);
    turned.shift(0, 1);

    // 改写过的一条，标记跑到了前一段，它自己那一段一个字没动。
    let body = [
        plain("前于"),
        para(&(run("间于") + &s + &one + &shut)),
        plain("末段。"),
    ];
    let mut apart = Book::open(with(&body.concat(), 1), AsMarks);
    let there = apart.paragraphs[0].id;
    let mut mine = apart.marks.iter_mut().filter(|one| one.body.is_some());
    let mark = mine.next().unwrap();
    (mark.paragraph, mark.start, mark.end) = (there, 1, 2);
    mark.body = Some("改写过".into());

    // 编辑把圈缩小了，不再长回去。
    let shrunk = |inner: String, start: u32| {
        let mut book = Book::open(with(&para(&inner), 1), AsMarks);
        let mut mine = book.marks.iter_mut().filter(|one| one.body.is_some());
        let mark = mine.next().unwrap();
        (mark.start, mark.end) = (start, start + 2);
        book
    };
    let behind = shrunk(
        run("前") + &s + &run("甲乙丙丁") + &one + &shut + &run("后"),
        1,
    );
    let ahead = shrunk(
        run("前") + &s + &one + &run("甲乙丙丁") + &shut + &run("后"),
        3,
    );

    for (book, said, wanted, told) in [
        (&behind, "批0", "甲乙", 1),
        (&ahead, "批0", "丙丁", 1),
        (&wandered, "批0", "灯", 1),
        (&twice, "批0", "灯间了", 0),
        (&anew, "改写过", "灯间了", 0),
        (&turned, "批0", "甲乙每灯", 1),
        (&apart, "改写过", "灯", 1),
    ] {
        for options in [SHOWN, PLAIN] {
            let built = check(book, options).unwrap_or_else(|why| panic!("{wanted}：{why}"));
            assert_eq!(circle_of(&built, said), wanted);
            assert_eq!(built.lost.len(), told, "{wanted} {:?}", built.lost);
        }
    }
}

/// 只停在两个字中间的一条批注：这一段从末尾拆开，原来的段号留给了后面的空段，字去了新段。批注跟着那两个字走，
/// 不留在空段里。（随机稿改写往返第 71 局：原来它留在了空段里。）
#[test]
fn a_comment_standing_between_two_letters_goes_with_them() {
    let point = start(0) + &end(0) + &cite(0);
    let body = plain("首段。") + &para(&(run("是") + &point + &run("船"))) + &plain("末段。");
    for choice in [IntoText, AsMarks] {
        let book = Book::open(with(&body, 1), choice);
        let library = stock(&book);
        let desk = library.desk();
        let paragraph = desk.paragraphs()[1].id;
        let split = EditChange::Split {
            paragraph,
            at: 2,
            new: ParagraphId::random(),
            kept: Half::Rear,
            before_anchors: false,
        };
        desk.edit(vec![split]).unwrap();
        let now = desk.book(&book, None);
        desk.close();
        let texts: Vec<&str> = now.paragraphs.iter().map(|one| &*one.text).collect();
        assert_eq!(texts, ["首段。", "是船", "", "末段。"]);
        assert_eq!(now.paragraphs[2].id, paragraph, "原来的段号该在空段上");
        for options in [SHOWN, PLAIN] {
            let built = check(&now, options).unwrap();
            let lines = laid(&built.bytes, View::Accept);
            assert_eq!(lines[1], "是‹00›^0船", "{choice:?} {lines:?}");
            assert_eq!(built.lost, [], "{choice:?}");
        }
    }
}

/// 换上的字在原件里分写在两处，中间的字删掉了，圈从中间起：另写时两处写到了一起。圈着的那个删掉的字还在稿子里，
/// 照样圈着；没圈着的“灯”给夹了进来，列一条说可能多了。
#[test]
fn words_written_in_two_places_are_not_all_circled() {
    let (s, shut) = (start(0), end(0) + &cite(0));
    let gone = |id: usize, words: &str| {
        let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
        format!("<w:del w:id=\"{id}\" {who}><w:r><w:delText>{words}</w:delText></w:r></w:del>")
    };
    let inner = added(90, "灯") + &gone(91, "旧") + &s + &gone(92, "字") + &added(93, "散");
    let body = plain("前段。") + &para(&(inner + &run("后") + &shut + &run("末")));
    let book = Book::open(with(&body, 1), AsMarks);
    let library = stock(&book);
    let desk = library.desk();
    joined(&desk, 0, Half::Front);
    let book = desk.book(&book, None);
    desk.close();
    for options in [SHOWN, PLAIN] {
        let built = check(&book, options).unwrap();
        assert_eq!(circle_of(&built, "批0"), "灯散后");
        assert_eq!(built.lost.len(), 1, "{:?}", built.lost);
        assert!(
            built.lost[0].body.contains("可能多了几个字"),
            "{:?}",
            built.lost
        );
    }
}

/// 批注从段末圈到后一段开头，中间一个字也没有，旁边是作者插的字：两段并起来，插的字不圈进来，自检也看得出。
#[test]
fn an_empty_circle_does_not_take_in_the_insertion_beside_it() {
    let (s, shut) = (start(0), end(0) + &cite(0));
    let one =
        start(1) + &added(90, "灯") + &added(91, "散").replace("甲", "乙") + &end(1) + &cite(1);
    let who = "w:author=\"乙\" w:date=\"2026-01-01T00:00:00Z\"";
    let gone = format!("<w:del w:id=\"80\" {who}><w:r><w:delText>雾于</w:delText></w:r></w:del>");
    let cases = [
        (
            gone.clone() + &added(81, "船").replace("甲", "乙") + &one + &s,
            shut.clone() + &run("后年"),
        ),
        (gone.clone() + &one + &s, shut.clone() + &run("后年")),
        (one.clone() + &s, shut.clone() + &run("后年")),
        (run("前") + &one + &s, shut.clone() + &run("后")),
        (run("前") + &s, shut.clone() + &one + &run("后")),
        (run("前") + &one + &s + &shut, run("后")),
    ];
    for (nth, (front, rear)) in cases.into_iter().enumerate() {
        let mark = format!("<w:pPr><w:rPr><w:ins w:id=\"79\" {who}/></w:rPr></w:pPr>");
        let body = para(&(mark + &front)) + &para(&rear) + &plain("末段。");
        let book = Book::open(with(&body, 2), AsMarks);
        let library = stock(&book);
        for kept in [Half::Front, Half::Rear] {
            let desk = library.desk();
            joined(&desk, 0, kept);
            let other = desk
                .marks()
                .into_iter()
                .find(|one| one.body.as_deref() == Some("批1"));
            desk.change(vec![MarkChange::Rewrite {
                mark: other.unwrap().id,
                kind: MarkKind::Comment,
                replacement: None,
                body: Some("改写过".into()),
            }])
            .unwrap();
            let now = desk.book(&book, None);
            while desk.undo() {}
            desk.close();
            for options in [SHOWN, PLAIN] {
                let name = format!("{nth} {kept:?}");
                let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                let words = circle_of(&built, "批0");
                assert!(!words.contains(['灯', '散']), "{name}：{words}");
                assert_eq!(circle_of(&built, "改写过"), "灯散", "{name}");
            }
        }
    }
}

/// 编辑从圈前面那个字起拆成一段，并到后一段去，又建议把那个字换掉：换上的字不归这一圈，圈从它后面起。
#[test]
fn a_circle_does_not_start_with_words_put_in_for_the_letter_before_it() {
    let (s, shut) = (start(0), end(0) + &cite(0));
    let body = [
        para(&(run("前文塔") + &s + &run("散的"))),
        para(&(run("，记") + &shut + &run("后") + &added(90, "灯"))),
        plain("末段。"),
    ];
    let book = Book::open(with(&body.concat(), 1), AsMarks);
    let library = stock(&book);
    for nth in 0..4 {
        let kept = |bit: usize| [Half::Front, Half::Rear][nth >> bit & 1];
        let desk = library.desk();
        let split = EditChange::Split {
            paragraph: book.paragraphs[0].id,
            at: 2,
            new: ParagraphId::random(),
            kept: kept(0),
            before_anchors: false,
        };
        desk.edit(vec![split]).unwrap();
        joined(&desk, 1, kept(1));
        let mut now = desk.book(&book, None);
        while desk.undo() {}
        desk.close();
        now.suggest(1, "塔", "于雾");
        for placed in [true, false] {
            let mine = now.marks.iter_mut().filter(|one| one.body.is_some());
            mine.for_each(|one| one.placed = placed);
            for options in [SHOWN, PLAIN] {
                let built = check(&now, options).unwrap_or_else(|why| panic!("{nth}：{why}"));
                assert_eq!(circle_of(&built, "批0"), "散的，记", "{nth}");
                assert!(built.lost.is_empty(), "{:?}", built.lost);
            }
        }
    }
}

/// 圈着两个字和后面一张图，后一段段首插了几个字，两段并起来：插的字落在图前面，分不开，照旧圈着图，列一条。
#[test]
fn a_picture_after_the_circled_words_does_not_block_the_book() {
    let (s, shut) = (start(0), end(0) + &cite(0));
    let body = [
        para(&(s + &added(90, "灯") + &run("前字") + &image(7) + &shut)),
        para(&(added(91, "散") + &run("后"))),
        plain("末段。"),
    ];
    let book = Book::open(with(&body.concat(), 1), AsMarks);
    let library = stock(&book);
    // 并起来，或者并起来又从那里拆开，图留在前一段、跟到后一段。
    for (kept, again) in [
        (Half::Front, None),
        (Half::Rear, None),
        (Half::Front, Some(false)),
        (Half::Front, Some(true)),
        (Half::Rear, Some(true)),
    ] {
        let desk = library.desk();
        joined(&desk, 0, kept);
        if let Some(before_anchors) = again {
            let split = EditChange::Split {
                paragraph: desk.paragraphs()[0].id,
                at: 2,
                new: ParagraphId::random(),
                kept,
                before_anchors,
            };
            desk.edit(vec![split]).unwrap();
        }
        let now = desk.book(&book, None);
        while desk.undo() {}
        desk.close();
        for options in [SHOWN, PLAIN] {
            let name = format!("{kept:?} {again:?}");
            let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
            let words = circle_of(&built, "批0");
            assert!(
                words == "灯前字" || built.lost.len() == 1,
                "{name}：{words}"
            );
        }
    }
}

/// 圈着的大半删掉了，编辑又在后面打了一个碰巧一样的字：批注不跟到那里去。旁边有没有要换字的建议都一样。
#[test]
fn a_comment_does_not_run_after_a_single_letter() {
    let body = [
        para(&(run("甲乙") + &start(0) + &run("丙"))),
        para(&(run("丁船。") + &end(0) + &cite(0))),
        plain("戊己"),
        plain("末段。"),
    ];
    for suggested in [false, true] {
        let book = Book::open(with(&body.concat(), 1), IntoText);
        let library = stock(&book);
        let desk = library.desk();
        let paragraph = book.paragraphs[1].id;
        desk.edit(vec![EditChange::Remove { paragraph }]).unwrap();
        let typed = TextChange {
            paragraph: book.paragraphs[2].id,
            start: 2,
            end: 2,
            text: "。".into(),
            before_anchors: false,
        };
        desk.edit(vec![EditChange::Text(typed)]).unwrap();
        let mut now = desk.book(&book, None);
        desk.close();
        if suggested {
            now.suggest(0, "丙", "光。议");
        }
        for options in [SHOWN, PLAIN] {
            let built = check(&now, options).unwrap_or_else(|why| panic!("{suggested}：{why}"));
            let found = circled(&built, false).remove("批0");
            assert_eq!(
                found.as_deref(),
                Some(["丙", "光。议"][usize::from(suggested)])
            );
        }
    }
}

/// 一个字也没圈着的批注，它那一段并到前面去了：记号跟着并过去，不落到后一段里。
#[test]
fn an_empty_circle_goes_with_its_paragraph() {
    let new = |id: usize, words: &str| {
        let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
        format!("<w:ins w:id=\"{id}\" {who}>{}</w:ins>", run(words))
    };
    let empty = |id: usize| start(id) + &end(id) + &cite(id);
    let body = [
        plain("灯记"),
        para(&(new(70, "是的") + &empty(0))),
        para(&(new(71, "灯潮") + &empty(1))),
        plain("末段。"),
    ];
    let book = Book::open(with(&body.concat(), 2), AsMarks);
    let library = stock(&book);
    for kept in [Half::Front, Half::Rear] {
        for front in [0, 1, 2] {
            let desk = library.desk();
            joined(&desk, front, kept);
            let now = desk.book(&book, None);
            while desk.undo() {}
            desk.close();
            for options in [SHOWN, PLAIN] {
                let name = format!("{front} {kept:?} {}", options.show_edits);
                let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                let lines = laid(&built.bytes, View::Accept);
                let at = |mark: &str| {
                    let found = lines.iter().position(|one| one.contains(mark));
                    found.unwrap_or_else(|| {
                        panic!(
                            "{name} 没有 {mark}：{lines:?} {:?} {:?}",
                            built.lost, built.left_out
                        )
                    })
                };
                assert_eq!(at("^0"), at("是的"), "{name} {lines:?}");
                assert_eq!(at("^1"), at("灯潮"), "{name} {lines:?}");
            }
        }
    }
}

/// 圈着的只有段落标记，止写在段落里、写在两段中间：段落并了挪了，不能当成圈着的字删光了，把批注拿掉。
#[test]
fn a_circle_around_a_paragraph_mark_is_not_taken_for_lost() {
    let first = plain("前段。") + &para(&(run("甲乙") + &start(0)));
    let inside = para(&(end(0) + &cite(0) + &run("丙丁")));
    let between = para("") + &end(0) + &para(&(cite(0) + &run("丙丁")));
    for second in [inside, between] {
        let body = first.clone() + &second + &plain("末段。");
        let book = Book::open(with(&body, 1), IntoText);
        let library = stock(&book);
        for front in 0..book.paragraphs.len() - 1 {
            let desk = library.desk();
            joined(&desk, front, Half::Front);
            let now = desk.book(&book, None);
            while desk.undo() {}
            desk.close();
            for options in [SHOWN, PLAIN] {
                let name = format!("{front} {}", options.show_edits);
                let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                let found = circled(&built, false).remove("批0");
                assert_eq!(found.as_deref(), Some(""), "{name}");
                assert!(built.lost.is_empty(), "{name} {:?}", built.lost);
            }
        }
    }
}

#[test]
fn words_typed_at_the_edges_of_a_whole_paragraph_are_circled_too() {
    let cited = para(&(cite(0) + &run("戊己。")));
    let body = [plain("前段。"), start(0), plain("丙丁。"), end(0), cited].concat();
    for (from, to, wanted) in [("丙", "新丙", "新丙丁。"), ("。", "。添", "丙丁。添")]
    {
        let mut book = Book::open(with(&body, 1), IntoText);
        book.replace(1, from, to);
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap();
            assert_eq!(
                circled(&built, false)["批0"],
                wanted,
                "{}",
                options.show_edits
            );
        }
    }
}

/// 弄坏了会红的几个，更多的在 `extended` 里。
#[test]
fn comments_circle_the_same_words_whatever_the_paragraphs_do() {
    // 后一个：整段照抄、只是挪了地方，圈着的字也算搬走了。
    rounds([0, 30_953], play);
}

/// 弄坏了会红的几个，更多的在 `extended` 里。
#[test]
fn comments_keep_to_the_inserted_words_whatever_the_paragraphs_do() {
    rounds([7, 63], |seed| play_inserted(seed, false));
    rounds([20, 28], |seed| play_inserted(seed, true));
}

/// 跨段的一条，编辑把后一截改放到前面他刚采纳的插入字上：照他放的圈，导得出去。
#[test]
fn a_comment_half_moved_onto_an_accepted_insertion_goes_where_it_was_put() {
    let ins = |id: usize, text: &str| {
        let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
        format!("<w:ins w:id=\"{id}\" {who}>{}</w:ins>", run(text))
    };
    let body = [
        para(&(ins(81, "作者先插") + &run("。"))),
        para(&(run("前") + &start(0) + &run("绪绪") + &ins(82, "慢得"))),
        para(&(run("灯光") + &end(0) + &cite(0) + &run("水。"))),
    ];
    let book = Book::open(with(&body.concat(), 1), AsMarks);
    let library = stock(&book);
    let desk = library.desk();
    let of = |kind: MarkKind| {
        let mut all = desk.marks();
        all.retain(|one| one.kind == kind);
        all.sort_by_key(|one| one.position.paragraph != book.paragraphs[0].id);
        all
    };
    desk.decide(of(MarkKind::Suggestion)[0].id, MarkState::Accepted, None)
        .unwrap();
    let rear = book.paragraphs[2].id;
    let mut parts = of(MarkKind::Comment).into_iter();
    let mark = parts.find(|one| one.position.paragraph == rear).unwrap().id;
    let position = Position {
        paragraph: book.paragraphs[0].id,
        start: 1,
        end: 3,
    };
    desk.change(vec![MarkChange::Place { mark, position }])
        .unwrap();
    let edited = desk.book(&book, None);
    for options in [SHOWN, PLAIN] {
        let built = check(&edited, options).unwrap();
        assert_eq!(circle_of(&built, "批0"), "者先插。前绪绪");
        assert!(built.lost.is_empty(), "{:?}", built.lost);
    }
}

/// 采纳了的一笔位置待确认，标记前后碰巧各有一样的字：说不准圈着的是哪一个，要列一条。只有一头有的认得准，照圈，不列。
#[test]
fn an_accepted_word_with_a_twin_on_the_other_side_is_listed() {
    let ring = start(0) + &added(90, "灯") + &end(0) + &cite(0);
    for (front, rear, wanted) in [
        ("前", "灯后", None),
        ("前灯", "灯后", None),
        ("前", "后灯", Some("灯")),
        ("灯前", "后", Some("灯")),
    ] {
        let body = para(&(run(front) + &ring + &run(rear))) + &plain("末段。");
        let mut book = Book::open(with(&body, 1), AsMarks);
        let at = front.chars().count() as u32;
        book.change(0, at, at, "灯");
        let one = book.marks.iter_mut().find(|one| one.body.is_none());
        let one = one.unwrap();
        one.state = MarkState::Accepted;
        (one.placed, one.start, one.end) = (false, at + 1, at + 1);
        for options in [SHOWN, PLAIN] {
            let name = format!("{front}〈灯〉{rear}");
            let built = check(&book, options).unwrap_or_else(|why| panic!("{name}：{why}"));
            let told: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
            let doubted = |one: &str| one.contains("圈的地方可能") && one.ends_with("批0");
            match wanted {
                Some(wanted) => {
                    assert_eq!(circle_of(&built, "批0"), wanted, "{name}");
                    assert!(told.is_empty(), "{name} {told:?}");
                }
                None => assert!(told.len() == 1 && doubted(told[0]), "{name} {told:?}"),
            }
        }
    }
}

/// 挨着的两笔插入都采纳了，短的一笔正好和长的一笔末几个字一样，标记又停在同一处：长的一笔照圈，一个字也不少；圈着短的
/// 一笔的说不准是哪一个字，要列。标记怎么排都一样。两笔一模一样的也说不准。
#[test]
fn two_accepted_words_never_fight_over_the_same_letters() {
    let ring = |id: usize, words: &str| start(id) + &added(90 + id, words) + &end(id) + &cite(id);
    for (long, short, text, sure) in [
        ("慢灯散", "散", "散慢灯散", true),
        ("散", "散", "散散", false),
    ] {
        let second = ring(1, short).replace("甲", "乙");
        let body = para(&(ring(0, long) + &second + &run("后"))) + &plain("末段。");
        let mut book = Book::open(with(&body, 2), AsMarks);
        book.change(0, 0, 0, text);
        for one in book.marks.iter_mut().filter(|one| one.body.is_none()) {
            let at = text.chars().count() as u32;
            (one.state, one.start, one.end) = (MarkState::Accepted, at, at);
        }
        for _ in 0..2 {
            for options in [SHOWN, PLAIN] {
                let built = check(&book, options).unwrap_or_else(|why| panic!("{long}：{why}"));
                let told: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
                let doubted = |said: &str| {
                    let mut all = told.iter();
                    all.any(|one| one.contains("圈的地方可能") && one.ends_with(said))
                };
                assert!(doubted("批1"), "{long} {told:?}");
                assert_eq!(doubted("批0"), !sure, "{long} {told:?}");
                if sure {
                    assert_eq!(circle_of(&built, "批0"), long);
                }
            }
            book.marks.reverse();
        }
    }
}

/// 和上面那六格一样先采纳、再并段，可是那几个字在稿子里只有一处、头尾都认得准的：照圈，不许退成一个点，也不用列。
#[test]
fn an_accepted_word_that_can_be_told_apart_is_never_let_go() {
    let ring = |id: usize, words: &str| start(0) + &added(id, words) + &end(0) + &cite(0);
    let body = [
        plain("前段。"),
        para(&(run("左边") + &ring(71, "于") + &run("右边"))),
        para(&(added(72, "灯散") + &run("后边"))),
        plain("末段。"),
    ];
    let book = Book::open(with(&body.concat(), 1), AsMarks);
    let library = stock(&book);
    let id = |words: &str| {
        let mut all = book.marks.iter();
        let found = all.find(|one| one.replacement.as_deref() == Some(words));
        found.unwrap().id
    };
    for (front, kept) in (0..3).flat_map(|one| [(one, Half::Front), (one, Half::Rear)]) {
        let desk = library.desk();
        desk.decide(id("于"), MarkState::Accepted, Some("于"))
            .unwrap();
        desk.decide(id("灯散"), MarkState::Rejected, None).unwrap();
        joined(&desk, front, kept);
        let now = desk.book(&book, None);
        while desk.undo() {}
        desk.close();
        for options in [SHOWN, PLAIN] {
            let name = format!("{front} {kept:?} {}", options.show_edits);
            let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
            assert_eq!(circle_of(&built, "批0"), "于", "{name}");
            assert!(built.lost.is_empty(), "{name} {:?}", built.lost);
        }
    }
}

/// 圈着的字前面拆开、两截都挪到了后面，稿子里又有一个一样的字：圈着的还是原来那几个，不是编辑换了地方。
#[test]
fn a_circle_split_and_moved_is_not_taken_for_put_elsewhere() {
    // 编辑自己批在“雾”上的一条，发出去，作者在 Word 里把圈的开头挪到他插的字前面，又收回来。
    // 稿子里前面还有一个一样的字，作者建议换成别的。
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    let gone = "<w:r><w:delText>雾</w:delText></w:r>";
    let swap = format!("<w:del w:id=\"89\" {who}>{gone}</w:del>") + &added(90, "记议");
    let shut: String = (0..3).map(|id| end(id) + &cite(id)).collect();
    let ring = added(91, "船年了") + &run("雾年");
    let body = [
        para(&(swap + &run("，") + &ring)),
        // 带的批注比头一段多，导出才当成头一段挪到了它后面。
        para(&(start(0) + &start(1) + &start(2) + &run("二段。") + &shut)),
        plain("末段。"),
    ];
    let mut sent = Book::open(with(&body.concat(), 3), AsMarks);
    sent.comment(0, "雾年", "圈").end -= 1;
    let built = check(&sent, SHOWN).unwrap();
    let mut files = unzip(&built.bytes);
    let text = String::from_utf8(files.remove(BODY).unwrap()).unwrap();
    let from = text.find("<w:commentRangeStart").unwrap();
    assert!(from < text.find("二段").unwrap());
    let to = from + text[from..].find("/>").unwrap() + 2;
    let ins = text.find("<w:ins w:id=\"91\"").unwrap();
    assert!(ins < from);
    let text = [&text[..ins], &text[from..to], &text[ins..from], &text[to..]].concat();
    files.insert(BODY.into(), text.into_bytes());
    let ledger: Vec<_> = sent_out(&built).collect();
    let book = Book::back(zipped(&files), AsMarks, &ledger);
    let library = stock(&book);
    for nth in 0..32 {
        let [first, retyped, rewritten] = [0, 1, 2].map(|bit| nth >> bit & 1 == 0);
        let kept = [Half::Front, Half::Rear][nth >> 3 & 1];
        let desk = library.desk();
        let said = if rewritten { "改过的话" } else { "圈" };
        if rewritten {
            let mut all = desk.marks().into_iter();
            let mark = all
                .find(|one| one.body.as_deref() == Some("圈"))
                .unwrap()
                .id;
            let rewrite = MarkChange::Rewrite {
                mark,
                kind: MarkKind::Comment,
                replacement: None,
                body: Some(said.into()),
            };
            desk.change(vec![rewrite]).unwrap();
        }
        if retyped {
            desk.retype(desk.paragraphs()[0].id, "，", "水");
        }
        let new = ParagraphId::random();
        let split = EditChange::Split {
            paragraph: desk.paragraphs()[0].id,
            at: 2,
            new,
            kept,
            before_anchors: nth >> 4 == 0,
        };
        desk.edit(vec![split]).unwrap();
        let ids: Vec<ParagraphId> = desk.paragraphs().iter().map(|one| one.id).collect();
        // 前一截、后一截都挪到第二段后面，先后不变；另一种只挪后一截。
        for paragraph in [ids[1]].into_iter().chain(first.then_some(ids[0])) {
            let after = Some(ids[2]);
            desk.edit(vec![EditChange::Move { paragraph, after }])
                .unwrap();
        }
        let now = desk.book(&book, None);
        while desk.undo() {}
        desk.close();
        for options in [SHOWN, PLAIN] {
            let name = format!("{nth} {}", options.show_edits);
            let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
            let found = circle_of(&built, said);
            if first {
                assert_eq!(found, "船年了雾", "{name}");
                assert!(built.lost.is_empty(), "{name} {:?}", built.lost);
            } else {
                assert!(
                    found == "船年了雾" || !built.lost.is_empty(),
                    "{name} {found}"
                );
            }
        }
    }
}

/// 一条只圈着作者插的两笔，前一笔采纳了又挪到前面去，中间隔着别的字：照样导得出，列一条。
#[test]
fn a_circle_around_two_insertions_moved_apart_does_not_block_the_book() {
    let body = [
        plain("甲乙。"),
        para(&(start(0) + &added(91, "丙"))),
        para(&(added(92, "丁戊") + &end(0) + &cite(0))),
        plain("末段。"),
    ];
    // 两笔都认得出，就都圈着：中间隔着的别的字也圈了进去，要说可能多了。前一段末尾改过字、又并了的也一样。
    let ways = [
        (false, "丙甲乙。丁戊", "可能多了几个字"),
        (true, "丙甲乙们丁戊", "可能多了几个字"),
    ];
    for (merged, circle, why) in ways {
        let mut book = Book::open(with(&body.concat(), 1), AsMarks);
        let mut all = book.marks.iter();
        let nth = all.position(|one| one.replacement.as_deref() == Some("丙"));
        let nth = nth.unwrap();
        let start = book.marks[nth].start;
        book.change(1, start, start, "丙");
        book.marks[nth].state = MarkState::Accepted;
        book.shift(1, 0);
        if merged {
            book.change(1, 2, 3, "们");
            let rear = book.paragraphs[2].id;
            book.merge(1);
            let kept = book.paragraphs[1].id;
            renamed(&mut book, kept, rear);
        }
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap_or_else(|why| panic!("{merged}：{why}"));
            assert_eq!(circle_of(&built, "批0"), circle, "{merged}");
            let mut lost = built.lost.iter().filter(|one| one.author.is_empty());
            let told = lost.any(|one| one.body.contains(why));
            assert!(told, "{merged} {:?}", built.lost);
        }
    }
}
