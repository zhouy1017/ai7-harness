//! 同一个人写了两条一模一样的批注或者修订：靠身份认，编号填错了就不导，不猜。

use ai7_docx::{
    export::{BlockedWhy, Built, ExportOptions, Failed, Mark, Reply, Which},
    import::RevisionChoice::AsMarks,
};
use ai7_protocol::ops::marks::{MarkKind, MarkState};

use super::{
    AT, Book,
    make::{docx, para, plain, run},
    places::{ALL, BODY, HIDDEN, SHOWN, by, comments, del, export, ins, noted, part},
    reader::{self, View, laid},
};

const TWO: [ExportOptions; 2] = [SHOWN, HIDDEN];

/// 甲在同一段批了两处“请核实”，乙各回了一句。批注 1 和 2 是甲的，3 和 4 是回复。
fn book(replies: bool) -> Book {
    let start = |id: u32| format!("<w:commentRangeStart w:id=\"{id}\"/>");
    let end = |id: u32| {
        format!("<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>")
    };
    let around = |ids: [u32; 2], words: &str| {
        let ids = ids.iter().take(1 + usize::from(replies));
        let (starts, ends): (String, String) = ids.map(|&id| (start(id), end(id))).unzip();
        format!("{starts}{}{ends}", run(words))
    };
    let body = [
        para(&format!(
            "{}{}{}{}{}",
            run("甲"),
            around([1, 3], "乙丙"),
            run("丁戊"),
            around([2, 4], "己庚"),
            run("辛")
        )),
        plain("末段。"),
    ];
    let all = [
        (1, "甲", "请核实"),
        (2, "甲", "请核实"),
        (3, "乙", "头一处的回复"),
        (4, "乙", "第二处的回复"),
    ];
    let texts: String = all[..if replies { 4 } else { 2 }]
        .iter()
        .map(|(id, name, text)| {
            let line = format!(
                "<w:p xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" w14:paraId=\"0100000{id}\">{}</w:p>",
                run(text)
            );
            format!("<w:comment w:id=\"{id}\" {}>{line}</w:comment>", by(name))
        })
        .collect();
    let parents = [(1, None), (2, None), (3, Some(1)), (4, Some(2))];
    let threads: String = parents
        .iter()
        .map(|(id, parent)| {
            let parent = parent.map_or(String::new(), |one| {
                format!(" w15:paraIdParent=\"0100000{one}\"")
            });
            format!(
                "<w15:commentEx xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\" w15:paraId=\"0100000{id}\"{parent} w15:done=\"0\"/>"
            )
        })
        .collect();
    let mut parts = vec![("comments", &*texts)];
    if replies {
        parts.push(("commentsExtended", &*threads));
    }
    let book = Book::open(docx(&body.concat(), &parts), AsMarks);
    assert_eq!(book.marks.len(), 2);
    assert!(
        book.marks
            .iter()
            .all(|one| one.replies.len() == usize::from(replies))
    );
    book
}

type Way = (fn(&mut Book), Vec<&'static str>);

/// 打掉头一条、再在第二条前面紧挨着打字的几种做法，和改完以后该是什么。
fn ways() -> [Way; 4] {
    let remove = |book: &mut Book| {
        book.marks.remove(0);
        book.change(0, 5, 5, "新");
    };
    let reject = |book: &mut Book| {
        book.marks[0].state = MarkState::Rejected;
        book.change(0, 5, 5, "新");
    };
    let split = |book: &mut Book| {
        book.marks.remove(0);
        book.split(0, "己");
    };
    let front = |book: &mut Book| {
        book.marks.remove(0);
        book.replace(0, "甲乙丙丁戊", "");
    };
    [
        (remove, vec!["甲乙丙丁戊新‹2‹4己庚2›^24›^4辛", "末段。"]),
        (reject, vec!["甲乙丙丁戊新‹2‹4己庚2›^24›^4辛", "末段。"]),
        (split, vec!["甲乙丙丁戊", "‹2‹4己庚2›^24›^4辛", "末段。"]),
        (front, vec!["‹2‹4己庚2›^24›^4辛", "末段。"]),
    ]
}

#[test]
fn the_comment_that_stayed_is_the_one_that_goes_out() {
    for (change, wanted) in ways() {
        let mut book = book(true);
        change(&mut book);
        for options in TWO {
            let built = export(&book, options);
            assert_eq!(laid(&built.bytes, View::Accept), wanted);
            let texts = part(&built, "word/comments.xml");
            assert!(texts.contains("第二处的回复"), "{texts}");
            assert!(!texts.contains("头一处的回复"), "{texts}");
            // 都是作者原来的，没有哪一条是今天新写的。
            assert_eq!(texts.matches("<w:comment ").count(), 2, "{texts}");
            assert!(built.left_out.is_empty() && built.lost.is_empty());
            assert!(built.ledger.is_empty(), "{:?}", built.ledger);
        }
    }
}

#[test]
fn the_one_left_is_known_even_when_every_other_word_is_new() {
    let body = [
        para(&format!(
            "{}{}{}{}",
            run("甲"),
            noted(1, &run("船")),
            run("丁戊"),
            noted(2, &run("船"))
        )),
        plain("末段。"),
    ];
    let texts = comments(&[(1, "甲", "请核实"), (2, "甲", "请核实")]);
    let mut book = Book::open(docx(&body.concat(), &[("comments", &texts)]), AsMarks);
    book.marks.remove(0);
    book.paragraphs[0].text = "船".into();
    (book.marks[0].start, book.marks[0].end) = (0, 1);
    let built = export(&book, SHOWN);
    assert!(built.left_out.is_empty(), "{:?}", built.left_out);
    assert_eq!(laid(&built.bytes, View::Accept), ["‹2船2›^2", "末段。"]);
}

#[test]
fn two_identical_comments_nobody_touched_both_stay() {
    for book in [book(false), book(true)] {
        for options in TWO {
            let built = export(&book, options);
            assert!(built.left_out.is_empty(), "{:?}", built.left_out);
            assert_eq!(
                laid(&built.bytes, View::Accept),
                laid(&book.original, View::Accept)
            );
        }
    }
}

/// 甲、乙各批了一处，甲改了两处，全写着不一样的话。标记先是两条建议，再是三条批注。
fn numbered() -> Book {
    let body = [
        para(&format!(
            "{}{}{}{}{}",
            run("潮水"),
            del(5, "甲", "记得"),
            noted(1, &run("一条")),
            run("船，"),
            noted(2, &run("灯塔"))
        )),
        para(&format!("{}{}", run("后段"), ins(6, "甲", &run("后添")))),
        para(&noted(3, &run("末段。"))),
    ];
    let all = [(1, "甲", "请核实"), (2, "甲", "请核实"), (3, "乙", "多高")];
    let book = Book::open(
        docx(&body.concat(), &[("comments", &comments(&all))]),
        AsMarks,
    );
    let kinds: Vec<_> = book.marks.iter().map(|one| one.kind).collect();
    let (s, c) = (MarkKind::Suggestion, MarkKind::Comment);
    assert_eq!(kinds, [s, s, c, c, c]);
    book
}

type Wrong = (&'static str, fn(&mut Book), usize);

#[test]
fn a_wrong_number_is_refused_not_guessed() {
    fn swap(book: &mut Book, one: usize, two: usize) {
        let kept = book.marks[one].imported;
        book.marks[one].imported = book.marks[two].imported;
        book.marks[two].imported = kept;
    }
    // 说法、怎么填错的、点的是哪一条标记。
    let ways: [Wrong; 11] = [
        ("没填", |book| book.marks[2].imported = None, 2),
        ("建议没填", |book| book.marks[1].imported = None, 1),
        ("批注超出", |book| book.renumber(4, Which::Comment(3)), 4),
        ("建议超出", |book| book.renumber(1, Which::Suggestion(2)), 1),
        ("种类反了", |book| book.renumber(0, Which::Comment(0)), 0),
        ("也反了", |book| book.renumber(2, Which::Suggestion(0)), 2),
        // 两条一样的话，圈的地方不一样。
        (
            "两条对调",
            |book| {
                book.renumber(2, Which::Comment(1));
                book.renumber(3, Which::Comment(0));
            },
            2,
        ),
        (
            "重了",
            |book| book.marks[3].imported = book.marks[2].imported,
            3,
        ),
        ("署名不对", |book| book.renumber(4, Which::Comment(1)), 4),
        ("整个对调", |book| swap(book, 2, 4), 2),
        (
            "编辑的填了号",
            |book| {
                book.comment(0, "船", "看看");
                book.marks[5].imported = book.marks[2].imported;
                book.marks.remove(2);
            },
            4,
        ),
    ];
    for (how, wrong, at) in ways {
        let mut book = numbered();
        wrong(&mut book);
        for options in ALL {
            let Err(Failed::Blocked(blocked)) = book.build(options) else {
                panic!("{how}：没有拒绝");
            };
            assert_eq!(blocked.why, BlockedWhy::Imported, "{how}");
            assert_eq!(blocked.paragraph, Some(book.marks[at].paragraph), "{how}");
            assert!(!blocked.detail.is_empty(), "{how}");
            let logged = format!("{blocked:?}{}", blocked.message());
            assert!(logged.contains("把它删掉，自己另写一条"), "{logged}");
            for words in ["请核实", "多高", "灯塔", "潮水", "后添"] {
                assert!(!logged.contains(words), "{how}：{logged}");
            }
        }
        // 照提示做：点到哪一条就删哪一条，自己另写。
        let mut deleted = 0;
        while let Err(Failed::Blocked(blocked)) = book.build(SHOWN) {
            assert_eq!(blocked.why, BlockedWhy::Imported, "{how}");
            let mine = |one: &Mark| Some(one.paragraph) == blocked.paragraph;
            let bad = book.marks.iter().position(mine).unwrap();
            book.marks.remove(bad);
            deleted += 1;
            assert!(deleted < 6, "{how}");
        }
        book.comment(0, "船", "照原来那条另写。");
        for options in ALL {
            export(&book, options);
        }
    }
}

#[test]
fn what_an_editor_does_to_an_author_mark_is_no_wrong_number() {
    let ways: [fn(&mut Book); 9] = [
        // 改写批注的字、建议的字；批注转成建议，建议转成批注或备注。
        |book| book.marks[2].body = Some("换了一句".into()),
        |book| book.marks[1].replacement = Some("换了".into()),
        |book| {
            let one = &mut book.marks[2];
            one.kind = MarkKind::Suggestion;
            one.replacement = Some(String::new());
        },
        |book| {
            let one = &mut book.marks[0];
            (one.kind, one.replacement) = (MarkKind::Comment, None);
            one.body = Some("请核实".into());
        },
        |book| {
            let one = &mut book.marks[4];
            (one.kind, one.body) = (MarkKind::Note, Some("自己看".into()));
        },
        // 处置、回复、重新定位。
        |book| {
            for (one, state) in book.marks.iter_mut().zip([
                MarkState::Accepted,
                MarkState::Rejected,
                MarkState::Resolved,
                MarkState::Rejected,
            ]) {
                one.state = state;
            }
            book.change(0, 2, 4, "");
        },
        |book| {
            book.marks[3].replies.push(Reply {
                author: "编辑".into(),
                body: "核过了".into(),
                at: AT,
            });
        },
        |book| {
            let to = book.paragraphs[1].id;
            let one = &mut book.marks[3];
            (one.paragraph, one.start, one.end) = (to, 0, 2);
        },
        // 段落没了、拆了、挪了。
        |book| {
            book.remove(1);
            book.split(0, "潮水记");
            book.shift(0, 1);
        },
    ];
    for change in ways {
        let mut book = numbered();
        change(&mut book);
        for options in ALL {
            export(&book, options);
        }
    }
}

#[test]
fn a_deletion_keeps_the_date_of_the_one_the_author_made() {
    let gone = |id: u32, day: u32, words: &str| {
        del(id, "甲", words).replace("2026-01-01", &format!("2026-01-0{day}"))
    };
    let body = [
        para(&format!(
            "{}{}{}{}{}",
            run("甲"),
            gone(1, 2, "乙丙"),
            run("丁戊"),
            gone(2, 3, "乙丙"),
            run("辛")
        )),
        plain("末段。"),
    ];
    let mut book = Book::open(docx(&body.concat(), &[]), AsMarks);
    book.marks[0].state = MarkState::Rejected;
    book.change(0, 5, 5, "新");
    for options in TWO {
        let written = part(&export(&book, options), BODY);
        assert!(written.contains("2026-01-03"), "{written}");
        assert!(
            !written.contains("2026-01-02"),
            "拒了的那处的日期：{written}"
        );
    }
}

/// 作者的修订：插还是删、谁的、日期里的日、什么字。
fn revised(built: &Built) -> Vec<(&'static str, String, String)> {
    let root = reader::parse(part(built, BODY).as_bytes());
    let mut found = Vec::new();
    for (tag, name, words) in [("插", "w:ins", "w:t"), ("删", "w:del", "w:delText")] {
        for one in root.every(name) {
            if one.attr("w:author") != Some("甲") {
                continue;
            }
            let text: String = one.every(words).iter().map(|one| &*one.text).collect();
            let date = one.attr("w:date").unwrap_or_default();
            if !text.is_empty() {
                found.push((tag, date.get(..10).unwrap_or_default().to_string(), text));
            }
        }
    }
    found
}

#[test]
fn revisions_side_by_side_keep_their_own_dates() {
    let on = |xml: String, day: u32| xml.replace("2026-01-01", &format!("2026-01-0{day}"));
    let body = [
        plain("首段。"),
        para(&format!(
            "{}{}{}{}{}{}{}",
            run("潮水"),
            on(del(1, "甲", "记得"), 2),
            on(del(2, "甲", "住"), 3),
            on(ins(3, "甲", &run("认得")), 4),
            on(ins(4, "甲", &run("清")), 5),
            // 没有写日期的，照旧没有。
            on(ins(5, "甲", &run("楚")), 6).replace("w:date=\"2026-01-06T00:00:00Z\"", ""),
            run("船。")
        )),
        plain("末段。"),
    ];
    let one = |tag, date: &str, text: &str| (tag, date.to_string(), text.to_string());
    let wanted = [
        one("插", "2026-01-04", "认得"),
        one("插", "2026-01-05", "清"),
        one("插", "", "楚"),
        one("删", "2026-01-02", "记得"),
        one("删", "2026-01-03", "住"),
    ];
    let book = Book::open(docx(&body.concat(), &[]), AsMarks);
    // 导入合成了一条。
    assert_eq!(book.marks.len(), 1);
    assert_eq!(revised(&export(&book, SHOWN)), wanted);
    let ways: [fn(&mut Book); 3] = [
        |book| book.shift(1, 0),
        |book| book.shift(1, 2),
        // 前面打字、拆段，从段中另起一段。
        |book| {
            book.change(1, 0, 0, "夜里");
            book.split(1, "夜里潮");
            book.shift(2, 0);
        },
    ];
    for change in ways {
        let mut book = Book::open(docx(&body.concat(), &[]), AsMarks);
        change(&mut book);
        assert_eq!(revised(&export(&book, HIDDEN)), wanted);
        let shown = revised(&export(&book, SHOWN));
        for one in &wanted {
            assert!(shown.contains(one), "少了 {one:?}：{shown:?}");
        }
        for one in &shown {
            assert!(wanted.contains(one), "多了 {one:?}：{shown:?}");
        }
    }
}
