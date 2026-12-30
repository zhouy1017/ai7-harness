//! 作者的批注圈着他自己插进来的字，编辑把那一笔插入改写了：留下来的几个字照样圈着，认不出的列给编辑看。

use ai7_docx::{export::Built, import::RevisionChoice::AsMarks};
use ai7_protocol::ops::{
    manuscript::Half,
    marks::{MarkChange, MarkKind, MarkState},
};

use super::{
    Book,
    between::{circle_of, cite, end, joined, moved, start, with},
    library::{Desk, stock},
    make::{para, plain, run},
    veils::{PLAIN, SHOWN, check},
};

const WHO: &str = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";

/// 一份稿：第二段里作者插了一笔，圈着其中〈〉里的几个字。
fn file(insertion: &str) -> Vec<u8> {
    let (before, rest) = insertion.split_once('〈').unwrap();
    let (circled, after) = rest.split_once('〉').unwrap();
    let word = |text: &str| match text {
        "" => String::new(),
        text => run(text),
    };
    // 整笔都圈着的，起止写在外面。
    let whole = before.is_empty() && after.is_empty();
    let inner = match whole {
        true => run(circled),
        false => [
            &word(before),
            &*start(0),
            &word(circled),
            &end(0),
            &word(after),
        ]
        .concat(),
    };
    let new = format!("<w:ins w:id=\"81\" {WHO}>{inner}</w:ins>");
    let new = match whole {
        true => start(0) + &new + &end(0),
        false => new,
    };
    let body = [
        plain("头一段。"),
        para(&(run("前面") + &new + &cite(0) + &run("后面"))),
        plain("三段。"),
        plain("末段。"),
    ];
    with(&body.concat(), 1)
}

fn reword(desk: &Desk, book: &Book, words: &str) {
    let mut all = book.marks.iter();
    let mark = all.find(|one| one.kind == MarkKind::Suggestion).unwrap().id;
    desk.change(vec![MarkChange::Rewrite {
        mark,
        kind: MarkKind::Suggestion,
        replacement: Some(words.into()),
        body: None,
    }])
    .unwrap();
}

/// 改写以后，编辑还做了什么。
const THEN: [&str; 6] = ["", "采纳", "并前", "并后", "移前", "移后"];

fn then(desk: &Desk, book: &Book, what: &str, words: &str) {
    match what {
        "采纳" => {
            let mut all = book.marks.iter();
            let mark = all.find(|one| one.kind == MarkKind::Suggestion).unwrap().id;
            desk.decide(mark, MarkState::Accepted, Some(words)).unwrap();
        }
        "并前" => joined(desk, 0, Half::Front),
        "并后" => joined(desk, 1, Half::Rear),
        "移前" => moved(desk, None),
        "移后" => moved(desk, Some(3)),
        _ => {}
    }
}

fn told(built: &Built) -> Vec<&str> {
    let all = built.lost.iter();
    all.map(|one| {
        assert!(one.author.is_empty(), "{one:?}");
        &*one.body
    })
    .collect()
}

/// 改写的几个字在前、在后、在中间，全换掉，改成空；一整笔圈着，圈头、圈中、圈尾。写出去的收回来再导也一样。
#[test]
fn a_reworded_insertion_keeps_the_letters_that_were_circled() {
    for (was, now, wanted, sure) in [
        ("〈乙〉", "乙丁", "乙丁", true),
        ("〈乙〉", "丁乙", "丁乙", true),
        ("〈甲乙〉", "甲丁乙", "甲丁乙", true),
        ("〈乙〉", "丙", "丙", true),
        ("〈乙〉", "", "", true),
        ("甲〈乙〉", "乙", "乙", true),
        ("甲〈乙〉", "甲乙丁", "乙", true),
        ("甲〈乙〉", "丁乙", "乙", true),
        ("甲〈乙〉", "甲丁乙", "乙", true),
        ("甲〈乙〉", "甲", "", true),
        ("甲〈乙〉", "", "", true),
        ("〈甲〉乙", "甲", "甲", true),
        ("〈甲〉乙", "丁甲乙", "甲", true),
        ("〈甲〉乙", "甲丁乙", "甲", true),
        ("甲〈乙〉丙", "甲乙丙丁", "乙", true),
        ("甲〈乙〉丙", "甲丁乙丙", "乙", true),
        ("甲〈乙〉丙", "乙", "乙", true),
        ("甲〈乙丁〉丙", "甲乙新丁丙", "乙新丁", true),
        // 全换掉了；多了、少了一个一样的，挪了先后：说不准是哪几个。
        ("甲〈乙〉", "丙丁", "", false),
        ("甲〈乙〉", "甲乙乙", "乙乙", false),
        ("乙〈乙〉", "乙", "乙", false),
        ("甲〈乙〉", "乙甲", "乙", false),
    ] {
        let book = Book::open(file(was), AsMarks);
        let library = stock(&book);
        for what in THEN {
            let desk = library.desk();
            reword(&desk, &book, now);
            then(&desk, &book, what, now);
            let edited = desk.book(&book, None);
            while desk.undo() {}
            desk.close();
            for options in [SHOWN, PLAIN] {
                let name = format!("{was} 改成 {now}，{what} {}", options.show_edits);
                let built = check(&edited, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                assert_eq!(circle_of(&built, "批0"), wanted, "{name}");
                assert!(built.left_out.is_empty(), "{name}");
                let all = told(&built);
                assert_eq!(all.is_empty(), sure, "{name} {all:?}");
                if !sure {
                    let start = "原件第 2 段“";
                    let one = all[0];
                    assert!(all.len() == 1 && one.starts_with(start), "{name} {one}");
                    let said = "”那里，“甲”写的一条批注还在，圈的地方可能不准，请在 Word 里核对。批注：批0";
                    assert!(one.ends_with(said), "{name} {one}");
                }
                let again = Book::open(built.bytes, AsMarks);
                let built = check(&again, options).unwrap();
                assert_eq!(circle_of(&built, "批0"), wanted, "{name} 再导");
                assert!(built.lost.is_empty(), "{name} {:?}", built.lost);
            }
        }
    }
}
