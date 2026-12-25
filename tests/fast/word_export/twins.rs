//! 同一个人写了两条一模一样的批注或者修订：靠身份认，认不准就说没带出去，不挂到别处。

use ai7_docx::{
    export::{ExportOptions, Imported, LeftOut},
    import::RevisionChoice::AsMarks,
};
use ai7_protocol::ops::marks::MarkState;

use super::{
    Book,
    make::{docx, para, plain, run},
    places::{BODY, HIDDEN, SHOWN, by, comments, del, export, noted, part},
    reader::{View, laid},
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

/// 导入时没有留下号的旧稿。
fn unnumbered(mut book: Book) -> Book {
    for one in &mut book.marks {
        one.imported = None;
    }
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
    // 有号的照号认；没有号的，回复不一样也认得出来。
    for fresh in [|| book(true), || unnumbered(book(true))] {
        for (change, wanted) in ways() {
            let mut book = fresh();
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
}

#[test]
fn twins_that_cannot_be_told_apart_are_left_out_and_said_so() {
    // 没有号，也没有回复，圈的字也一样：删了一条，别的字又全换了，说不清剩下的是哪一条。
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
    let at = book.paragraphs[0].id;
    book.paragraphs[0].text = "船".into();
    let kept = &mut book.marks[0];
    assert_eq!(kept.paragraph, at);
    (kept.start, kept.end) = (0, 1);
    let id = kept.id;
    // 有号就认得准。
    let built = export(&book, SHOWN);
    assert!(built.left_out.is_empty(), "{:?}", built.left_out);
    assert_eq!(laid(&built.bytes, View::Accept), ["‹2船2›^2", "末段。"]);
    let mut book = unnumbered(book);
    for options in TWO {
        let built = export(&book, options);
        assert_eq!(built.left_out, [(id, LeftOut::Unsure)]);
        assert_eq!(laid(&built.bytes, View::Accept), ["船", "末段。"]);
    }
    // 号指着的那一条不是这样写的，不认这个号，当新写的带出去，不顶替别的。
    book.marks[0].imported = Some(Imported::Comment(1));
    book.marks[0].body = Some("换了一句".into());
    let built = export(&book, SHOWN);
    assert_eq!(built.ledger[0].mark, id);
    assert!(built.left_out.is_empty(), "{:?}", built.left_out);
}

#[test]
fn two_identical_comments_nobody_touched_both_stay() {
    // 认不准谁是谁，可是一条也没少：照原样都留着。
    for book in [book(false), unnumbered(book(false)), unnumbered(book(true))] {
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
