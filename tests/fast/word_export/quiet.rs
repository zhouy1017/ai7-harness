//! 打印出来的东西会进日志：只有编号、种类和长度，没有稿件的字，也没有整个文件。

use std::fmt::Debug;

use ai7_docx::{
    export::{Failed, Reply},
    import::RevisionChoice::AsMarks,
};

use super::{
    AT, Book,
    make::{docx, para, plain, run},
    places::{ALL, HIDDEN, SHOWN, comments, export, footnotes, ins, note, noted},
};

/// 稿件、批注、署名里的字全从这里面取，程序自己的话里一个也没有。
const SECRET: &str = "鼋鼍亳麴黥";

fn quiet(one: &impl Debug) -> String {
    let all = [format!("{one:?}"), format!("{one:#?}")];
    for printed in &all {
        assert!(!printed.contains(|one| SECRET.contains(one)), "{printed}");
        // 整个文件：zip 开头的四个字节。
        assert!(!printed.replace([' ', '\n'], "").contains("80,75,3,4"));
    }
    all[0].clone()
}

fn book() -> Book {
    let notes = footnotes(&[2]).replace("注2", "麴黥");
    let texts = comments(&[(1, "鼋", "鼍亳麴"), (2, "鼋", "黥黥")]);
    let body = [
        para(&format!(
            "{}{}{}{}{}",
            run("鼋鼍"),
            noted(1, &run("亳麴")),
            note(2),
            ins(3, "鼍", &run("黥鼋")),
            run("亳")
        )),
        para(&format!("{}{}", noted(2, &run("麴黥")), run("鼋"))),
        plain("鼍鼋。"),
    ];
    let parts = [("comments", &*texts), ("footnotes", &*notes)];
    let mut book = Book::open(docx(&body.concat(), &parts), AsMarks);
    book.replace(0, "鼋鼍", "鼍鼋");
    book.suggest(2, "鼍", "亳").body = Some("麴".into());
    book.comment(0, "亳", "黥麴").replies = vec![Reply {
        id: ai7_protocol::ids::ReplyId::random(),
        author: "鼋".into(),
        body: "鼍".into(),
        at: AT,
    }];
    book
}

#[test]
fn nothing_printed_carries_the_words_of_the_manuscript() {
    let book = book();
    for one in &book.paragraphs {
        let printed = quiet(one);
        assert!(printed.contains(&format!("{:?}", one.id)), "{printed}");
        let length = format!("{} 字", one.text.chars().count());
        assert!(printed.contains(&length), "{printed}");
    }
    for one in &book.marks {
        let printed = quiet(one);
        assert!(printed.contains(&format!("{:?}", one.id)), "{printed}");
        assert!(printed.contains(&format!("{:?}", one.kind)), "{printed}");
        one.replies.iter().for_each(|one| drop(quiet(one)));
    }
    for options in ALL {
        let printed = quiet(&book.request(options, AT));
        assert!(printed.contains(&format!("{} 字节", book.original.len())));
        let built = export(&book, options);
        let printed = quiet(&built);
        assert!(printed.contains(&built.number), "{printed}");
        built.ledger.iter().for_each(|one| drop(quiet(one)));
    }
    assert_eq!(export(&book, SHOWN).ledger.len(), 4);
}

#[test]
fn nor_does_what_was_lost_or_refused() {
    let mut lost = book();
    lost.choice = ai7_docx::import::RevisionChoice::IntoText;
    let mut lost = Book::open(lost.original, lost.choice);
    lost.replace(1, "麴黥", "");
    let built = export(&lost, HIDDEN);
    assert_eq!(built.lost.len(), 1);
    quiet(&built.lost[0]);
    quiet(&built);
    let mut bad = book();
    bad.replace(2, "鼋", "鼋\u{b}");
    match bad.build(SHOWN) {
        Err(why @ Failed::Blocked(_)) => drop(quiet(&why)),
        other => panic!("{}", other.is_ok()),
    }
}
