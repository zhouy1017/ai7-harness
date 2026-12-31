//! 作者的批注圈着他自己插进来的字，编辑把那一笔插入改写了：留下来的几个字照样圈着，认不出的列给编辑看。

use ai7_docx::{export::Built, import::RevisionChoice::AsMarks};
use ai7_protocol::ops::{
    manuscript::Half,
    marks::{MarkChange, MarkKind, MarkState},
};

use super::{
    Book,
    library::{Desk, stock},
    make::{para, plain, run},
    rings::{circle_of, cite, end, joined, moved, start, with},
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
        // 全换掉了；多了、少了一个一样的：说不准是哪几个。
        ("甲〈乙〉", "丙丁", "", false),
        ("甲〈乙〉", "甲乙乙", "乙乙", false),
        ("乙〈乙〉", "乙", "乙", false),
        // 调换了先后的，两边都只有一个的字照样认得。
        ("甲〈乙〉", "乙甲", "乙", true),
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

/// 作者换字的建议，编辑把换上的字改写了。批注圈着换上的头几个字；圈着去掉的字，换上的写在它们前面、没有圈着。
/// 圈着的字都还认得，导得出去；换上的另写到了去掉的字中间的，隔不开，要说一声。
#[test]
fn a_reworded_replacement_still_goes_out_with_its_comments() {
    let new = |id: u32, inner: &str| format!("<w:ins w:id=\"{id}\" {WHO}>{inner}</w:ins>");
    let gone = |id: u32, who: &str, text: &str| {
        let who = WHO.replace('甲', who);
        format!("<w:del w:id=\"{id}\" {who}><w:r><w:delText>{text}</w:delText></w:r></w:del>")
    };
    let part = gone(80, "甲", "船每很年")
        + &new(81, &run("是"))
        + &start(0)
        + &new(82, &run("散潮"))
        + &end(0)
        + &cite(0)
        + &new(83, &run("，散雾是"))
        + &run("光");
    let head = start(0)
        + &gone(80, "甲", "船每很年")
        + &new(81, &run("是"))
        + &end(0)
        + &cite(0)
        + &new(82, &run("散潮，散雾是"))
        + &run("光");
    let front = new(81, &run("雾建"))
        + &start(0)
        + &gone(82, "甲", "潮的塔")
        + &gone(83, "乙", "船灯")
        + &end(0)
        + &cite(0)
        + &run("光");
    for (inner, now, wanted, sure) in [
        (&part, "是散潮，散雾是", "散潮", true),
        // 紧挨着新写的那个字圈不圈都行。
        (&part, "是散潮记，散是雾是", "散潮记", true),
        (&part, "是散新潮，散雾是", "散新潮", true),
        (&head, "是散潮记，散是雾是", "是", true),
        (&front, "了很", "了很", false),
    ] {
        let body = para(&(run("前") + inner)) + &plain("末段。");
        let book = Book::open(with(&body, 1), AsMarks);
        let desk = stock(&book).desk();
        reword(&desk, &book, now);
        let edited = desk.book(&book, None);
        desk.close();
        for options in [SHOWN, PLAIN] {
            let name = format!("改成 {now} {}", options.show_edits);
            let built = check(&edited, options).unwrap_or_else(|why| panic!("{name}：{why}"));
            let circle = circle_of(&built, "批0");
            let told = told(&built);
            assert_eq!(
                (&*circle, told.is_empty()),
                (wanted, sure),
                "{name} {told:?}"
            );
        }
    }
}

/// 作者只删了几个字、批注圈着它们，编辑把这条建议改写成换字的：换上的字跟着圈，稿子里别处有没有作者插的字都一样。
#[test]
fn a_deletion_reworded_into_other_words_keeps_its_circle() {
    let gone =
        format!("<w:del w:id=\"81\" {WHO}>{}</w:del>", run("记")).replace("w:t", "w:delText");
    let other = format!("<w:ins w:id=\"82\" {WHO}>{}</w:ins>", run("散"));
    for (before, after, wanted) in [("", "", "绪潮"), ("面", "", "面绪潮"), ("", "后", "绪潮后")]
    {
        for elsewhere in ["", &other] {
            let word = |text: &str| match text {
                "" => String::new(),
                text => run(text),
            };
            let ring = start(0) + &word(before) + &gone + &word(after) + &end(0) + &cite(0);
            let body = [
                plain("头一段。"),
                para(&(run("前") + &ring + &run("尾"))),
                para(&(run("三") + elsewhere + &run("段。"))),
                plain("末段。"),
            ];
            let book = Book::open(with(&body.concat(), 1), AsMarks);
            let library = stock(&book);
            for what in THEN {
                let desk = library.desk();
                reword(&desk, &book, "绪潮");
                then(&desk, &book, what, "绪潮");
                let edited = desk.book(&book, None);
                while desk.undo() {}
                desk.close();
                for options in [SHOWN, PLAIN] {
                    let name = format!(
                        "{wanted} {} {what} {}",
                        elsewhere.is_empty(),
                        options.show_edits
                    );
                    let built =
                        check(&edited, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                    assert_eq!(circle_of(&built, "批0"), wanted, "{name}");
                    assert!(told(&built).is_empty(), "{name}");
                }
            }
        }
    }
}

/// 批注一个字也没圈着，挨着作者只删掉的几个字，编辑把那条建议改写成换字的：换上的是新写的字，导得出去。
#[test]
fn an_empty_circle_beside_a_reworded_deletion_does_not_block_the_book() {
    let gone = |id: usize, words: &str| {
        let words = run(words).replace("w:t", "w:delText");
        format!("<w:del w:id=\"{id}\" {WHO}>{words}</w:del>")
    };
    // 圈着的是一笔插进来又删掉的字，收稿时哪种看法里都没有它，标记落在旁边那个字上。
    let ring = start(0) + &format!("<w:ins w:id=\"82\" {WHO}>{}</w:ins>", gone(83, "散"));
    let ring = ring + &end(0) + &cite(0);
    let words = gone(81, "年散每");
    let middles = [
        words.clone() + &ring,
        run("前") + &words + &ring,
        words.clone() + &ring + &run("尾"),
        ring.clone() + &words,
    ];
    for (nth, middle) in middles.iter().enumerate() {
        let body = [
            plain("头一段。"),
            para(middle),
            plain("三段。"),
            plain("末段。"),
        ];
        let book = Book::open(with(&body.concat(), 1), AsMarks);
        let library = stock(&book);
        for what in THEN {
            let desk = library.desk();
            reword(&desk, &book, "的");
            then(&desk, &book, what, "的");
            let edited = desk.book(&book, None);
            while desk.undo() {}
            desk.close();
            for options in [SHOWN, PLAIN] {
                let name = format!("{nth} {what} {}", options.show_edits);
                let built = check(&edited, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                let circle = circle_of(&built, "批0");
                assert!(["", "的"].contains(&&*circle), "{name} {circle}");
                assert!(told(&built).is_empty(), "{name}");
            }
        }
    }
}
