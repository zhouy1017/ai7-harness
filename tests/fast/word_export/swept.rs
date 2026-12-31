//! 小稿穷举留在快集里的几种，和核法自己的坏例。整批的在扩展里。

use std::sync::Mutex;

use ai7_docx::{
    export::{Built, LeftOut, Lost},
    import::RevisionChoice::{self, AsMarks, IntoText},
};
use ai7_protocol::ops::manuscript::Half;

use super::{
    Book,
    dice::rounds,
    library::stock,
    make::{docx, zipped},
    reader::unzip,
    sweep::{
        Atom, Born, Model, Play, Reading, Reword, Shape, Spoil, Spot, Step, Swept, To, Told,
        all_of, atoms, first_pass, judge, read, second_pass, seen, settle_with, shapes, spoiled,
        tally, told,
    },
    veils::{PLAIN, SHOWN},
};

fn named(name: &str) -> Shape {
    let all = shapes();
    *all.iter().find(|one| one.name.starts_with(name)).unwrap()
}

/// 一段一段拼成正文，只有一条批注“批0”。段里用 `‹`、`›` 记起止。
fn file(lines: &[&str]) -> Vec<u8> {
    let mut body = String::new();
    for line in lines {
        body += "<w:p>";
        for one in line.chars() {
            body += &match one {
                '‹' => "<w:commentRangeStart w:id=\"0\"/>".to_string(),
                '›' => {
                    "<w:commentRangeEnd w:id=\"0\"/><w:r><w:commentReference w:id=\"0\"/></w:r>"
                        .to_string()
                }
                one => format!("<w:r><w:t>{one}</w:t></w:r>"),
            };
        }
        body += "</w:p>";
    }
    let said = "<w:comment w:id=\"0\"><w:p><w:r><w:t>批0</w:t></w:r></w:p></w:comment>";
    docx(&body, &[("comments", said)])
}

/// 清单里添一句“圈的地方可能不准”，说的是哪条批注。
fn doubt(said: &str) -> Lost {
    Lost {
        author: String::new(),
        body: format!(
            "原件第 2 段，一条批注还在，圈的地方可能不准，请在 Word 里核对。批注：{said}"
        ),
    }
}

/// 核法自己先验：写对的成品，起止各缩一个字、扩一个字、缩成一个点、两条对换、整条拿掉，都要说不对。
#[test]
fn a_spoiled_circle_is_always_caught() {
    let mut tried = 0;
    for (shape, choice) in [
        (named("A "), AsMarks),
        (named("A "), IntoText),
        (named("B "), AsMarks),
        (named("H "), IntoText),
        (named("K "), AsMarks),
        (named("M "), AsMarks),
        (named("N "), AsMarks),
        (named("P "), AsMarks),
        (named("Q "), AsMarks),
        (named("S "), AsMarks),
        (named("S "), IntoText),
    ] {
        let made = shape.make();
        let book = Book::open(made.bytes.clone(), choice);
        let model = Model::new(&made, &book);
        for options in [SHOWN, PLAIN] {
            let built = book.build(options).ok().unwrap();
            let verdict = |bytes: &[u8], comment: usize| {
                let out = read(bytes);
                let found = atoms(&model, &made, &out, &[]).unwrap();
                judge(&made, &model, &out, &found, comment)
            };
            for comment in 0..made.circles.len() {
                let name = format!("{} {choice:?} 批{comment}", shape.name);
                assert_eq!(verdict(&built.bytes, comment).kind, "对", "{name}");
                let mut spoils = vec![
                    Spoil::StartIn,
                    Spoil::StartOut,
                    Spoil::EndIn,
                    Spoil::EndOut,
                    Spoil::Point,
                    Spoil::Drop,
                ];
                if made.circles.len() > 1 {
                    spoils.push(Spoil::Swap(1 - comment));
                }
                for how in spoils {
                    let bad = spoiled(&built.bytes, comment, how);
                    let found = verdict(&bad, comment);
                    // 没有夹着别的字的，列了这一条也不算对。
                    assert!(
                        !found.ok(Told::Range),
                        "{name} {how:?} 没有看出来：{found:?}"
                    );
                    tried += 1;
                }
            }
        }
    }
    assert_eq!(tried, 2 * (9 * 6 + 2 * 2 * 7));
}

/// 圈里的字换成了新打的同样的字，照字看一个不差：核法认编号，不认长相。
#[test]
fn a_look_alike_is_not_taken_for_the_circled_word() {
    let made = named("H ").make();
    let book = Book::open(made.bytes.clone(), IntoText);
    let mut model = Model::new(&made, &book);
    let out = read(&made.bytes);
    let found = atoms(&model, &made, &out, &[]).unwrap();
    assert_eq!(judge(&made, &model, &out, &found, 0).kind, "对");
    // 圈里的“乙”去掉，原处新打一个“乙”：成品的字和原件一样。
    let old = Atom::Old(made.roles[&'I']);
    let at = model.paras[1].iter().position(|one| *one == old);
    model.fresh.push('乙');
    model.born.push(Born::Typed(vec![old]));
    model.paras[1][at.unwrap()] = Atom::New(0);
    let found = atoms(&model, &made, &out, &[]).unwrap();
    let verdict = judge(&made, &model, &out, &found, 0);
    assert_eq!((verdict.kind, &*verdict.circle), ("对", "乙丙"));
    // 圈缩到只剩新打的那个，原来的“丙”掉出去：不对。
    let out = read(&spoiled(&made.bytes, 0, Spoil::EndIn));
    let found = atoms(&model, &made, &out, &[]).unwrap();
    let verdict = judge(&made, &model, &out, &found, 0);
    assert_eq!((verdict.kind, &*verdict.less), ("少圈", "丙"));
}

/// 圈着的字给挪开的段隔成两截，中间夹着别的字：清单里说了这一条圈不准才算对。清单空、说的是别的批注、
/// 说的是“没带出去”，都不算：“找不到段”不能顶“圈的地方可能不准”。
#[test]
fn a_wedged_circle_passes_only_when_its_own_doubt_is_listed() {
    let made = named("G ").make();
    let book = Book::open(made.bytes.clone(), IntoText);
    let model = Model::new(&made, &book);
    // 前一段挪到了最后，圈从“灯”圈到“乙”。
    let moved = file(&["首", "‹灯丙丁", "尾", "甲乙›"]);
    let out = read(&moved);
    let old = |letter: char| {
        let at = made.reading.letters.iter().position(|one| one.ch == letter);
        Some(Atom::Old(at.unwrap()))
    };
    let found: Vec<_> = out.letters.iter().map(|one| old(one.ch)).collect();
    let verdict = judge(&made, &model, &out, &found, 0);
    assert_eq!((verdict.kind, &*verdict.more), ("夹着别的字", "丁尾甲"));
    assert!(verdict.ok(Told::Range));
    for other in [Told::None, Told::Other, Told::Gone] {
        assert!(!verdict.ok(other), "{other:?}");
    }
    // 圈到了两截以外的字上，列了也不算对。
    let out = read(&spoiled(&moved, 0, Spoil::StartOut));
    let verdict = judge(&made, &model, &out, &found, 0);
    assert_eq!((verdict.kind, &*verdict.more), ("多圈", "首丁尾甲"));
    assert!(!verdict.ok(Told::Range));

    // 清单里说的是不是这一条、说的是什么。
    let book = Book::open(made.bytes.clone(), AsMarks);
    let mut built = book.build(SHOWN).ok().unwrap();
    assert_eq!(told(&book, &built, "批0"), Told::None);
    built.lost = vec![doubt("批1")];
    assert_eq!(told(&book, &built, "批0"), Told::Other);
    // 话只是开头一样的，不是这一条。
    built.lost = vec![doubt("批0的回复")];
    assert_eq!(told(&book, &built, "批0"), Told::Other);
    built.lost.push(doubt("批0"));
    assert_eq!(told(&book, &built, "批0"), Told::Range);
    built.lost.clear();
    let comment = book
        .marks
        .iter()
        .find(|one| one.body.as_deref() == Some("批0"));
    built.left_out = vec![(comment.unwrap().id, LeftOut::NoParagraph)];
    assert_eq!(told(&book, &built, "批0"), Told::Gone);
    let other = book.marks.iter().find(|one| one.replacement.is_some());
    built.left_out = vec![(other.unwrap().id, LeftOut::AsComment)];
    assert_eq!(told(&book, &built, "批0"), Told::Other);
    // 读法认批注靠引用：引用没了的不算还在。
    let mut files = unzip(&moved);
    let body = String::from_utf8(files["word/document.xml"].clone()).unwrap();
    let body = body.replace("<w:r><w:commentReference w:id=\"0\"/></w:r>", "");
    files.insert("word/document.xml".into(), body.into_bytes());
    let out = read(&zipped(&files));
    let verdict = judge(&made, &model, &out, &found, 0);
    assert_eq!(verdict.kind, "批注没了");
}

/// 一份手拼的成品：各段的字（`‹›` 记圈），清单里有没有这一条圈不准。
type Out<'a> = (&'a [&'a str], bool);

/// 在真的书库里走几步，再拿几份手拼的成品去核。返回每一份不对的各条。
fn rows(
    shape: &Shape,
    choice: RevisionChoice,
    steps: &[Step],
    outs: &[Out<'_>],
) -> Vec<Vec<String>> {
    let made = shape.make();
    let book = Book::open(made.bytes.clone(), choice);
    let library = stock(&book);
    let desk = library.desk();
    let mut play = Play::new(&desk, &made, shape, &book);
    for one in steps {
        play.step(one).unwrap();
    }
    let now = desk.book(&book, None);
    let mut built: Built = now.build(PLAIN).ok().unwrap();
    let mut all = Vec::new();
    for (lines, listed) in outs {
        built.lost = if *listed {
            vec![doubt("批0")]
        } else {
            Vec::new()
        };
        let out = read(&file(lines));
        let wrong = first_pass(&play, &now, &built, &out, &[]);
        all.push(wrong.into_iter().map(|one| one.1).collect());
    }
    desk.close();
    all
}

/// 同一段拆成两截、一截挪开，没有相同的字：哪个字是哪个认得准，没有别的对法。只圈着一截，列了也是少圈；
/// 两截都圈着、夹着中间的字，列了这一条才对。
#[test]
fn pieces_of_one_paragraph_are_never_mistaken_for_new_words() {
    let steps = [
        Step::Split {
            before: 'J',
            kept: Half::Front,
        },
        Step::Move {
            para: 'L',
            to: To::Last,
        },
    ];
    let found = rows(
        &named("H "),
        IntoText,
        &steps,
        &[
            (&["首", "丙丁", "尾", "甲‹乙›"], true),
            (&["首", "丙丁", "尾", "甲‹乙›"], false),
            (&["首", "‹丙丁", "尾", "甲乙›"], true),
            (&["首", "‹丙丁", "尾", "甲乙›"], false),
            (&["首", "‹丙›丁", "尾", "甲乙"], true),
        ],
    );
    assert!(
        found[0][0].starts_with("少圈：圈着「乙」，少「丙」"),
        "{found:?}"
    );
    assert!(found[1][0].starts_with("少圈"), "{found:?}");
    assert!(found[2].is_empty(), "{found:?}");
    assert!(found[3][0].starts_with("夹着别的字没列"), "{found:?}");
    assert!(
        found[4][0].starts_with("少圈：圈着「丙」，少「乙」"),
        "{found:?}"
    );
}

/// 六个一样的字，圈着中间两个，删掉圈里头一个：光看稿面分不出删的是哪一个，圈边落在哪里有几种说法。
/// 这时要列；碰巧圈对了、没有列，也不算对。列了，圈得照其中一种说法说得通才算；哪种都说不通的，列了也是错。
#[test]
fn what_cannot_be_told_apart_must_be_listed() {
    let step = Step::Type {
        at: Spot::Before('I'),
        gone: 1,
        new: 0,
    };
    let found = rows(
        &named("M "),
        IntoText,
        std::slice::from_ref(&step),
        &[
            // 照做过的改动，只该圈着原来圈里的末一个：现在这一段的第三个字。
            (&["人", "人人‹人›人人", "人"], false),
            (&["人", "人人‹人›人人", "人"], true),
            (&["人", "人人‹人人›人", "人"], false),
            (&["人", "人人‹人人›人", "人"], true),
            (&["人", "人‹人人›人人", "人"], true),
            (&["人", "‹人人›人人人", "人"], true),
            (&["人", "人‹人人人›人", "人"], true),
        ],
    );
    assert!(
        found[0][0].contains("说不准的没有列") && found[0][0].contains("其中一种"),
        "{found:?}"
    );
    assert!(found[1].is_empty(), "{found:?}");
    assert!(found[2][0].contains("说不准的没有列"), "{found:?}");
    assert!(found[3].is_empty(), "{found:?}");
    assert!(found[4].is_empty(), "{found:?}");
    assert!(
        found[5][0].starts_with("列了，可是哪种对法都说不通"),
        "{found:?}"
    );
    assert!(
        found[6][0].starts_with("列了，可是哪种对法都说不通"),
        "{found:?}"
    );

    // 删的字两边都是圈里的同字：哪一种说法圈边都落在同一处，不用列。
    let shape = Shape {
        pattern: "H首/L甲〈I人J人人〉R丁/T尾",
        ..named("M ")
    };
    let found = rows(
        &shape,
        IntoText,
        &[step],
        &[
            (&["首", "甲‹人人›丁", "尾"], false),
            (&["首", "甲‹人›人丁", "尾"], false),
        ],
    );
    assert!(found[0].is_empty(), "{found:?}");
    assert!(found[1][0].starts_with("少圈"), "{found:?}");
}

/// 把圈里的一个字换成一样的字，稿面和原件一字不差：产品看不出动过，照没动过判。原样圈着算对，不用列；圈偏了、
/// 圈少了照样是错。（基线冻结以后补的：原来这种也要它列，可没动过的段列不出来。）
#[test]
fn a_page_that_reads_the_same_is_judged_as_untouched() {
    let step = Step::Type {
        at: Spot::Before('I'),
        gone: 1,
        new: 1,
    };
    let found = rows(
        &named("M "),
        IntoText,
        &[step],
        &[
            (&["人", "人人‹人人›人人", "人"], false),
            (&["人", "人‹人人›人人人", "人"], false),
            (&["人", "人人‹人›人人人", "人"], false),
            (&["人", "人人‹人人›人人", "人"], true),
        ],
    );
    assert!(found[0].is_empty(), "{found:?}");
    assert!(found[1][0].contains("照没动过看"), "{found:?}");
    assert!(found[2][0].contains("少圈"), "{found:?}");
    assert!(found[3].is_empty(), "{found:?}");

    // 换成一样的字、又把这一段挪到最后：换的那一下等于没换，字还是原来的字，跟着段走。原样圈着算对、不用列，
    // 圈偏了是错。
    let steps = [
        Step::Type {
            at: Spot::Before('I'),
            gone: 1,
            new: 1,
        },
        Step::Move {
            para: 'I',
            to: To::Last,
        },
    ];
    let found = rows(
        &named("M "),
        IntoText,
        &steps,
        &[
            (&["人", "人", "人人‹人人›人人"], false),
            (&["人", "人", "人‹人人›人人人"], false),
        ],
    );
    assert!(found[0].is_empty(), "{found:?}");
    assert!(!found[1].is_empty(), "{found:?}");
}

/// 批注所在的段和原件一字不差（删了圈里一个“人”，又把后一段的“人”并了进来）：产品看不出这一段动过，照没动过判。
/// 原样圈着算对，不用列；圈偏了、圈少了照样是错。这一段的字变了的不走这条路：光删一个“人”还是要列，
/// `what_cannot_be_told_apart_must_be_listed` 守着。（基线冻结以后补的，关掉它穷举红 42 条。）
#[test]
fn a_paragraph_that_reads_the_same_is_judged_as_untouched() {
    let steps = [
        Step::Type {
            at: Spot::Before('I'),
            gone: 1,
            new: 0,
        },
        Step::Merge {
            front: 'J',
            kept: Half::Front,
        },
    ];
    let found = rows(
        &named("M "),
        IntoText,
        &steps,
        &[
            (&["人", "人人‹人人›人人"], false),
            (&["人", "人‹人人›人人人"], false),
            (&["人", "人人‹人›人人人"], false),
        ],
    );
    assert!(found[0].is_empty(), "{found:?}");
    assert!(found[1][0].contains("照没动过看"), "{found:?}");
    assert!(found[2][0].contains("照没动过看"), "{found:?}");
}

/// 列了的，可以照别的讲得通的讲法圈：“张三张三张三”圈着中间的“张三”，把圈里的“张”改成“三”、又删掉圈后的“张”，
/// 稿面是“张三三三三”，哪个“三”是原来圈着的分不出。圈着第三个字、列了，算对；没列不算；圈到“张”上，哪种讲法也
/// 讲不通，列了也是错。（基线冻结以后补的，关掉它穷举红 80 条。）
#[test]
fn a_listed_circle_may_follow_another_telling_of_the_page() {
    let steps = [
        Step::Type {
            at: Spot::Before('I'),
            gone: 1,
            new: 1,
        },
        Step::Type {
            at: Spot::Before('R'),
            gone: 1,
            new: 0,
        },
    ];
    let found = rows(
        &named("O "),
        IntoText,
        &steps,
        &[
            (&["首", "张三‹三›三三", "尾"], true),
            (&["首", "张三‹三›三三", "尾"], false),
            (&["首", "‹张›三三三三", "尾"], true),
        ],
    );
    assert!(found[0].is_empty(), "{found:?}");
    assert!(!found[1].is_empty(), "{found:?}");
    assert!(!found[2].is_empty(), "{found:?}");

    // 少认一个旧字的讲法，只认“字留在自己那一段里更多”的那一种：圈前添一个“三”、圈后拆段，稿面是“张三三张三”
    // 和新段“张三”。照段号看，这一段留着自己的五个字、只少了一个“张”，圈着的“三”是第三个字；列了，算对。
    // 别的少认旧字的讲法不算：`what_cannot_be_told_apart_must_be_listed` 和
    // `pieces_of_one_paragraph_are_never_mistaken_for_new_words` 里列了也判错的那几份成品守着。（关掉它红 4 条。）
    let steps = [
        Step::Type {
            at: Spot::After('L'),
            gone: 0,
            new: 1,
        },
        Step::Split {
            before: 'R',
            kept: Half::Front,
        },
    ];
    let found = rows(
        &named("O "),
        IntoText,
        &steps,
        &[
            (&["首", "张三‹三›张三", "张三", "尾"], true),
            (&["首", "张三‹三›张三", "张三", "尾"], false),
            (&["首", "张三三‹张三›", "张三", "尾"], false),
            (&["首", "张‹三›三张三", "张三", "尾"], true),
        ],
    );
    assert!(found[0].is_empty(), "{found:?}");
    assert!(!found[1].is_empty(), "{found:?}");
    assert!(found[2].is_empty(), "{found:?}");
    assert!(!found[3].is_empty(), "{found:?}");
}

/// 改动最少的讲法只有一种圈法的，不用列：把圈前的“三”和圈里的“张”一起换成一个“三”，稿面是“张三三张三”——照稿面
/// 看只是少了一个“张”，原来圈着的“三”是第三个字，没有别的讲法留得下这么多旧字。圈着它、没列，算对；圈偏了是错。
/// 改动最少的讲法不止一种圈法的照旧要列（六个“人”删一个，`what_cannot_be_told_apart_must_be_listed` 守着）。
/// （基线冻结以后补的，关掉它穷举红 12 条。）
#[test]
fn a_single_leanest_telling_needs_no_listing() {
    let step = Step::Type {
        at: Spot::Before('L'),
        gone: 2,
        new: 1,
    };
    let found = rows(
        &named("O "),
        IntoText,
        &[step],
        &[
            (&["首", "张三‹三›张三", "尾"], false),
            (&["首", "张‹三›三张三", "尾"], false),
        ],
    );
    assert!(found[0].is_empty(), "{found:?}");
    assert!(!found[1].is_empty(), "{found:?}");
}

/// 两步做完和只做一步产品看到的一模一样的，照那一步判：把圈着字的那一段挪到最前、再把后一段并进来，和“并进前一段、
/// 留后一段的段号”做完，段号、字、标记都一样。段号不一样的（留的是前一段的段号）就不是同一份稿面。
/// （基线冻结以后补的，关掉它穷举红 4 条。）
#[test]
fn two_steps_that_look_like_one_step_are_the_same_page() {
    let shape = named("M ");
    let made = shape.make();
    let book = Book::open(made.bytes.clone(), IntoText);
    let after = |steps: &[Step]| {
        let library = stock(&book);
        let desk = library.desk();
        let mut play = Play::new(&desk, &made, &shape, &book);
        for one in steps {
            play.step(one).unwrap();
        }
        let now = desk.book(&book, None);
        desk.close();
        seen(&book, &now)
    };
    let two = after(&[
        Step::Move {
            para: 'I',
            to: To::First,
        },
        Step::Merge {
            front: 'I',
            kept: Half::Front,
        },
    ]);
    let one = after(&[Step::Merge {
        front: 'H',
        kept: Half::Rear,
    }]);
    let other = after(&[Step::Merge {
        front: 'H',
        kept: Half::Front,
    }]);
    assert_eq!(two, one);
    assert_ne!(two, other);
}

/// 先核字和修订齐不齐，再查圈：作者没处置的一笔插入连着圈它的批注一起没了，不能因为“圈着的字都不在了”算对。
#[test]
fn a_missing_insertion_is_not_an_empty_circle() {
    let cut = |bytes: &[u8], tag: &str| {
        let mut files = unzip(bytes);
        let body = String::from_utf8(files["word/document.xml"].clone()).unwrap();
        let (open, shut) = (format!("<w:{tag} "), format!("</w:{tag}>"));
        let from = body.find(&open).unwrap();
        let to = from + body[from..].find(&shut).unwrap() + shut.len();
        let gone = [&body[..from], &body[to..]].concat();
        files.insert("word/document.xml".into(), gone.into_bytes());
        read(&zipped(&files))
    };
    for shape in [named("B "), named("I ")] {
        let made = shape.make();
        let book = Book::open(made.bytes.clone(), AsMarks);
        let model = Model::new(&made, &book);
        let built = book.build(SHOWN).ok().unwrap();
        atoms(&model, &made, &read(&built.bytes), &[]).unwrap();
        // 插入的那一笔拿掉。
        let out = cut(&built.bytes, "ins");
        let why = atoms(&model, &made, &out, &[]).unwrap_err();
        assert_eq!(
            why, "作者没处置的一笔插入没有写出去，也没有列",
            "{}",
            shape.name
        );
        // 列着没有带出去的，才算有着落。
        if shape.name.starts_with("B ") {
            atoms(&model, &made, &out, &[model.suggs[0].mark]).unwrap();
        }
    }
    // 他建议删掉的字整个没了。
    let made = named("I ").make();
    let book = Book::open(made.bytes.clone(), AsMarks);
    let model = Model::new(&made, &book);
    let built = book.build(SHOWN).ok().unwrap();
    let why = atoms(&model, &made, &cut(&built.bytes, "del"), &[]).unwrap_err();
    assert_eq!(why, "作者建议删掉的字没有照样写成删除，也没有列");
}

/// 导一份真的，再把起止挪一个字，核下来怎么说、圈着什么。`how` 没有的是不挪。
fn judged(
    shape: &Shape,
    choice: RevisionChoice,
    steps: &[Step],
    how: Option<Spoil>,
) -> (&'static str, String) {
    let made = shape.make();
    let book = Book::open(made.bytes.clone(), choice);
    let library = stock(&book);
    let desk = library.desk();
    let mut play = Play::new(&desk, &made, shape, &book);
    for one in steps {
        play.step(one).unwrap();
    }
    let now = desk.book(&book, None);
    let built = now.build(PLAIN).ok().unwrap();
    let bytes = match how {
        Some(how) => spoiled(&built.bytes, 0, how),
        None => built.bytes.clone(),
    };
    let out = read(&bytes);
    let found = atoms(&play.model, &made, &out, &[]).unwrap();
    let verdict = judge(&made, &play.model, &out, &found, 0);
    desk.close();
    (verdict.kind, verdict.circle)
}

/// 编辑新打的字不是一概圈不圈都行。
#[test]
fn new_words_belong_where_they_were_typed() {
    let retype = |at: Spot, gone: usize, new: usize| Step::Type { at, gone, new };
    // 整笔圈着的一笔改写，添的字跟着圈；漏在圈外是少圈。
    let steps = [Step::Reword {
        sugg: 0,
        how: Reword::Append(1),
    }];
    assert_eq!(judged(&named("B "), AsMarks, &steps, None).0, "对");
    let cut = judged(&named("B "), AsMarks, &steps, Some(Spoil::EndIn));
    assert_eq!((cut.0, &*cut.1), ("少圈", "灯"));
    // 圈外的字换掉，换上的不许包进来。
    let steps = [retype(Spot::Before('R'), 1, 1)];
    assert_eq!(judged(&named("H "), IntoText, &steps, None).0, "对");
    let wide = judged(&named("H "), IntoText, &steps, Some(Spoil::EndOut));
    assert_eq!(wide.0, "多圈");
    // 圈里头打的要圈：夹在圈着的两个字中间，自然在圈里；缩到它前面就是少圈。
    let steps = [retype(Spot::After('I'), 0, 1)];
    assert_eq!(judged(&named("H "), IntoText, &steps, None).0, "对");
    let cut = judged(&named("H "), IntoText, &steps, Some(Spoil::EndIn));
    assert_eq!(cut.0, "少圈");
    // 正好贴着圈边的两可：圈后那个字前面添的，圈进来、不圈都对。
    let steps = [retype(Spot::Before('R'), 0, 1)];
    let (kind, circle) = judged(&named("H "), IntoText, &steps, None);
    assert_eq!(kind, "对");
    let other = match circle.chars().count() {
        2 => Spoil::EndOut,
        _ => Spoil::EndIn,
    };
    let (kind, moved) = judged(&named("H "), IntoText, &steps, Some(other));
    assert_eq!(kind, "对");
    assert_ne!(circle, moved);
    // 圈里末一个字换掉，换上的也两可。
    let steps = [retype(Spot::Before('J'), 1, 1)];
    let (kind, circle) = judged(&named("H "), IntoText, &steps, None);
    assert_eq!(kind, "对");
    let other = match circle.chars().count() {
        1 => Spoil::EndOut,
        _ => Spoil::EndIn,
    };
    let (kind, moved) = judged(&named("H "), IntoText, &steps, Some(other));
    assert_eq!(kind, "对");
    assert_ne!(circle, moved);
    // 圈前那个字和圈里头一个字都换掉，换上的两个字连在一起：哪个顶的是哪个光看稿面分不出，头一个圈不圈都对。
    // （基线冻结以后补的：原来照“这个字顶掉了谁”判，产品看不到那一层。）
    let steps = [
        retype(Spot::Before('L'), 1, 1),
        retype(Spot::Before('I'), 1, 1),
    ];
    let (kind, circle) = judged(&named("H "), IntoText, &steps, None);
    assert_eq!(kind, "对");
    let other = match circle.chars().count() {
        2 => Spoil::StartOut,
        _ => Spoil::StartIn,
    };
    let (kind, moved) = judged(&named("H "), IntoText, &steps, Some(other));
    assert_eq!(kind, "对");
    assert_ne!(circle, moved);
    // 反过来，只换圈前那个字的，换上的不许包进来。
    let steps = [retype(Spot::Before('L'), 1, 1)];
    assert_eq!(judged(&named("H "), IntoText, &steps, None).0, "对");
    let wide = judged(&named("H "), IntoText, &steps, Some(Spoil::StartOut));
    assert_eq!(wide.0, "多圈");
}

/// 收回再导的那一遍：字一个不少一个不多，头一遍圈着的都还圈着，没有多圈。
#[test]
fn the_second_pass_must_keep_every_word_and_every_circle() {
    let made = named("H ").make();
    let read_of = |lines: &[&str]| -> Reading { read(&file(lines)) };
    let first = read_of(&["首", "甲‹乙丙›丁", "尾"]);
    let kinds = |second: &Reading| -> Vec<String> {
        let all = second_pass(&made, &first, second);
        all.into_iter().map(|one| one.1).collect()
    };
    assert!(kinds(&first).is_empty());
    // 正文少了一个字，圈也跟着只剩一个。
    assert_eq!(
        kinds(&read_of(&["首", "甲‹乙›丁", "尾"])),
        ["收回再导，字变了"]
    );
    // 圈外多了一个字。
    assert_eq!(
        kinds(&read_of(&["首", "甲‹乙丙›丁多", "尾"])),
        ["收回再导，字变了"]
    );
    assert_eq!(
        kinds(&read_of(&["首", "甲‹乙›丙丁", "尾"])),
        ["收回再导，圈变了：少「丙」，多「」"]
    );
    assert_eq!(
        kinds(&read_of(&["首", "甲‹乙丙丁›", "尾"])),
        ["收回再导，圈变了：少「」，多「丁」"]
    );
    assert_eq!(
        kinds(&read_of(&["首", "甲乙丙丁", "尾"])),
        ["收回再导，批注没了"]
    );

    // 头一遍里编辑整段删掉的字，收回来成了一句说明、回到正文里：说明在才算；说明没了、别的字给划掉了都是错。
    let gone = |struck: bool, note: bool| {
        let last = match (struck, note) {
            (true, _) => {
                "<w:del w:id=\"9\" w:author=\"编辑\"><w:r><w:delText>尾</w:delText></w:r></w:del>"
            }
            (false, true) => {
                "<w:commentRangeStart w:id=\"7\"/><w:r><w:t>尾</w:t></w:r>\
                 <w:commentRangeEnd w:id=\"7\"/><w:r><w:commentReference w:id=\"7\"/></w:r>"
            }
            (false, false) => "<w:r><w:t>尾</w:t></w:r>",
        };
        let body = format!(
            "<w:p><w:r><w:t>首</w:t></w:r></w:p>\
             <w:p><w:ins w:id=\"8\" w:author=\"编辑\"><w:r><w:t>尾</w:t></w:r></w:ins></w:p>\
             <w:p><w:r><w:t>甲</w:t></w:r><w:commentRangeStart w:id=\"0\"/><w:r><w:t>乙丙</w:t></w:r>\
             <w:commentRangeEnd w:id=\"0\"/><w:r><w:commentReference w:id=\"0\"/></w:r>\
             <w:r><w:t>丁</w:t></w:r></w:p><w:p>{last}</w:p>"
        );
        let said = "<w:comment w:id=\"0\"><w:p><w:r><w:t>批0</w:t></w:r></w:p></w:comment>\
                    <w:comment w:id=\"7\"><w:p><w:r><w:t>作者删掉了这一段。〔1〕</w:t></w:r></w:p></w:comment>";
        read(&docx(&body, &[("comments", said)]))
    };
    let first = gone(true, false);
    let kinds = |second: &Reading| -> Vec<String> {
        let all = second_pass(&made, &first, second);
        all.into_iter().map(|one| one.1).collect()
    };
    assert!(kinds(&gone(true, false)).is_empty());
    assert!(kinds(&gone(false, true)).is_empty());
    assert_eq!(
        kinds(&gone(false, false)),
        ["收回再导，删掉的「尾」回到了正文里，没有“删掉了这一段”的说明"]
    );
    // 反过来，头一遍看得见的字第二遍给划掉了。
    let first = gone(false, true);
    let all = second_pass(&made, &first, &gone(true, false));
    assert_eq!(all[0].1, "收回再导，「尾」给划掉了");
}

/// 整段删掉的修订，转成标记收回来只成一句说明（早先定的：全部接受等于现在的稿子），记在已知缺口里。挪过段的
/// 稿子显示修订导出、收回来再导：原处那一段回到正文里，挂着“作者删掉了这一段。”；新处那一段还是编辑的一笔插入。
/// 所以第二遍起，全部接受以后那一段有两份，全部拒绝只有原处那一份。说明丢了、藏着的字露出来，照样算错；
/// 别的逐字对不上的，不能拿这一条解释。
#[test]
fn a_moved_paragraph_comes_back_as_plain_words_with_a_note() {
    use super::{library::stock, returned::sent, veils::looks};
    use ai7_protocol::ops::import::ImportWhat;
    let shape = Shape {
        pattern: "H首/L甲〈I乙J丙〉R丁/M挪走的/T尾巴段",
        ..named("H ")
    };
    for hidden in [false, true] {
        let mut made = shape.make();
        if hidden {
            // 挪的是哪一段、记成哪一段挪了，由导出定：后两段都藏着。
            let mut files = unzip(&made.bytes);
            let mut body = String::from_utf8(files["word/document.xml"].clone()).unwrap();
            for words in ["挪走的", "尾巴段"] {
                let plain = format!("<w:r><w:t xml:space=\"preserve\">{words}</w:t></w:r>");
                assert!(body.contains(&plain));
                let veiled = plain.replace("<w:r>", "<w:r><w:rPr><w:vanish/></w:rPr>");
                body = body.replace(&plain, &veiled);
            }
            files.insert("word/document.xml".into(), body.into_bytes());
            made.bytes = zipped(&files);
        }
        let book = Book::open(made.bytes.clone(), AsMarks);
        let library = stock(&book);
        let desk = library.desk();
        let mut play = Play::new(&desk, &made, &shape, &book);
        let step = Step::Move {
            para: 'M',
            to: To::Last,
        };
        play.step(&step).unwrap();
        let now = desk.book(&book, None);
        desk.close();
        let built = now.build(SHOWN).ok().unwrap();
        let first = read(&built.bytes);
        // 头一遍：原处是编辑删的一段，新处是编辑插的同样三个字。
        let gone: String = (first.letters.iter())
            .filter(|one| one.struck.is_some())
            .map(|one| one.ch)
            .collect();
        assert!(["挪走的", "尾巴段"].contains(&&*gone), "{gone}");
        let mine = |all: &Reading| -> Vec<(bool, bool)> {
            let all = all.letters.iter().filter(|one| gone.contains(one.ch));
            all.map(|one| (one.struck.is_some(), one.added.is_some()))
                .collect()
        };
        let (cut, new, kept) = ((true, false), (false, true), (false, false));
        let mut wanted = vec![cut, cut, cut, new, new, new];
        wanted.sort_unstable();
        let mut found = mine(&first);
        found.sort_unstable();
        assert_eq!(found, wanted, "{hidden}");
        // 收回来：原件就是头一遍的成品，收稿时有“移动、整段删除转成批注说明”的提示。
        let ledger: Vec<_> = sent(&built).collect();
        let back = Book::back(built.bytes.clone(), AsMarks, &ledger);
        assert_eq!(back.original, built.bytes);
        let preview = ai7_docx::import::open("稿.docx", &built.bytes).unwrap();
        let told = preview.items();
        assert!(
            told.iter()
                .any(|one| one.what == ImportWhat::StructureRevisions),
            "{told:?}"
        );
        let library = stock(&back);
        let desk = library.desk();
        let next = desk.book(&back, None);
        desk.close();
        let rebuilt = next.build(SHOWN).ok().unwrap();
        let second = read(&rebuilt.bytes);
        // 第二遍：原处三个字是普通的字，新处三个字还是插入。全部接受六个，全部拒绝三个。
        let mut wanted = vec![kept, kept, kept, new, new, new];
        wanted.sort_unstable();
        let mut found = mine(&second);
        found.sort_unstable();
        assert_eq!(found, wanted, "{hidden}");
        assert!(rebuilt.lost.is_empty() && rebuilt.left_out.is_empty());
        // 原处挂着那句说明，正好圈着这三个字。
        let note = second
            .said
            .iter()
            .find(|one| one.1.starts_with("作者删掉了这一段。"));
        let (start, end) = second.spans[note.unwrap().0];
        let words: String = (second.letters[start.unwrap()..end.unwrap()].iter())
            .map(|one| one.ch)
            .collect();
        assert_eq!(words, gone);
        assert!(second_pass(&made, &first, &second).is_empty());
        // 藏着的字，两处都还藏着。
        if hidden {
            // 全部接受以后，头一遍只剩新处那一段，第二遍两处都在。
            for (bytes, count) in [(&built.bytes, 1), (&rebuilt.bytes, 2)] {
                let all = looks(bytes);
                let lines: Vec<_> = (all.iter())
                    .filter(|line| line.iter().any(|one| gone.contains(one.0)))
                    .collect();
                assert_eq!(lines.len(), count);
                assert!(
                    lines
                        .iter()
                        .all(|line| line.iter().all(|one| one.1 == '藏'))
                );
            }
        }
        // 说明丢了：那三个字平白回到正文里，算错。
        let mut files = unzip(&rebuilt.bytes);
        let body = String::from_utf8(files["word/document.xml"].clone()).unwrap();
        let id = note.unwrap().0;
        let bare = ["RangeStart", "RangeEnd", "Reference"]
            .iter()
            .fold(body.clone(), |body, tag| {
                body.replace(&format!("<w:comment{tag} w:id=\"{id}\"/>"), "")
            });
        assert_ne!(bare, body);
        files.insert("word/document.xml".into(), bare.into_bytes());
        let wrong = second_pass(&made, &first, &read(&zipped(&files)));
        let why = format!("收回再导，删掉的「{gone}」回到了正文里，没有“删掉了这一段”的说明");
        assert_eq!(wrong[0].1, why);
        // 别的字少了一个，不能拿这一条解释。
        let fewer = body.replacen("甲", "", 1);
        files.insert("word/document.xml".into(), fewer.into_bytes());
        let wrong = second_pass(&made, &first, &read(&zipped(&files)));
        assert_eq!(wrong[0].1, "收回再导，字变了");
    }
}

/// 每一组实际走了几例、收回再导了几例次、各为什么跳过了几例。数写死：筛出零例、悄悄少走了，都要红。
const KEPT: [&str; 6] = [
    "A 转标记：走 45，再导 90，跳过 没有这个字或这一笔×3",
    "A 并正文：走 31，再导 62，跳过 没有这个字或这一笔×17",
    "H 转标记：走 31，再导 62，跳过 没有这个字或这一笔×17",
    "H 并正文：走 31，再导 62，跳过 没有这个字或这一笔×17",
    "L 转标记：走 33，再导 66，跳过 没有这个字或这一笔×19",
    "L 并正文：走 17，再导 34，跳过 没有这个字或这一笔×35",
];

/// 快集里留的几种小稿：一步的改法全走，两种收法、两种带批注的导出，都收回再导一遍。
#[test]
fn circles_hold_through_every_single_step() {
    let all = shapes();
    let kept: Vec<_> = (all.iter())
        .filter(|one| {
            ["A ", "H ", "L "]
                .iter()
                .any(|name| one.name.starts_with(name))
        })
        .collect();
    let found = Mutex::new((Swept::default(), Vec::new()));
    rounds(0..kept.len() as u64 * 2, |seed| {
        let choice = [AsMarks, IntoText][seed as usize % 2];
        let shape = kept[seed as usize / 2];
        let one = all_of(shape, choice, false);
        let mut found = found.lock().unwrap();
        found.1.push(tally(shape.name, choice, &one));
        found.0.add(one);
        Ok(())
    });
    let (found, counts) = found.into_inner().unwrap();
    settle_with(found, counts, &KEPT);
}
