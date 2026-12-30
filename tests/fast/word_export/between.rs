//! 作者的批注起止写在哪里、段落怎么并怎么挪，写出去圈着的都还是原来那几个字。Word 圈整段的时候，起止就写在
//! 两段中间，段落里看不见它们。

use std::collections::HashMap;

use ai7_docx::{
    export::{Built, ExportOptions, Reply},
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::{
    ids::{ParagraphId, ReplyId},
    ops::manuscript::{EditChange, Half, NewParagraph, TextChange},
};

use super::{
    Book,
    book::AT,
    dice::{Dice, rounds},
    library::{Desk, stock},
    make::{docx, para, plain, run},
    reader::{Node, View, laid, parse, unzip},
    veils::{ALL, PLAIN, SHOWN, check},
};

const BODY: &str = "word/document.xml";

fn start(id: usize) -> String {
    format!("<w:commentRangeStart w:id=\"{id}\"/>")
}

fn end(id: usize) -> String {
    format!("<w:commentRangeEnd w:id=\"{id}\"/>")
}

fn cite(id: usize) -> String {
    format!("<w:r><w:commentReference w:id=\"{id}\"/></w:r>")
}

/// 正文带着几条批注，第几条的话就是“批几”。
fn with(body: &str, count: usize) -> Vec<u8> {
    let one = |id: usize| {
        let said = plain(&format!("批{id}"));
        format!("<w:comment w:id=\"{id}\" w:author=\"甲\">{said}</w:comment>")
    };
    let all: String = (0..count).map(one).collect();
    docx(body, &[("comments", &all)])
}

/// 每条批注圈着哪几个字，起止写在段落之间的也算，照它的话记。`gone`：删掉的字算不算。没有引用的不算。
fn circled(built: &Built, gone: bool) -> HashMap<String, String> {
    type All = HashMap<String, String>;
    fn walk(one: &Node, gone: bool, open: &mut All, all: &mut All) {
        let id = one.attr("w:id").unwrap_or_default().to_string();
        match &*one.name {
            "w:commentRangeStart" => _ = open.insert(id, String::new()),
            "w:commentRangeEnd" => all.extend(open.remove(&id).map(|words| (id, words))),
            "w:del" if !gone => return,
            "w:t" | "w:delText" => open
                .values_mut()
                .for_each(|words| words.push_str(&one.text)),
            _ => {}
        }
        one.kids.iter().for_each(|one| walk(one, gone, open, all));
    }
    let files = unzip(&built.bytes);
    let mut all = HashMap::new();
    let body = parse(&files[BODY]);
    walk(&body, gone, &mut HashMap::new(), &mut all);
    let cited: Vec<_> = body.every("w:commentReference");
    all.retain(|id, _| cited.iter().any(|one| one.attr("w:id") == Some(id)));
    let Some(said) = files.get("word/comments.xml") else {
        return HashMap::new();
    };
    let said = parse(said);
    let said = said.every("w:comment").into_iter().filter_map(|one| {
        let words: String = one.every("w:t").iter().map(|one| &*one.text).collect();
        Some((words, all.get(one.attr("w:id")?)?.clone()))
    });
    said.collect()
}

fn joined(desk: &Desk, front: usize, kept: Half) {
    let all = desk.paragraphs();
    let (front, rear) = (all[front].id, all[front + 1].id);
    desk.edit(vec![EditChange::Merge { front, rear, kept }])
        .unwrap();
}

fn moved(desk: &Desk, after: Option<usize>) {
    let all = desk.paragraphs();
    let (paragraph, after) = (all[1].id, after.map(|at| all[at].id));
    desk.edit(vec![EditChange::Move { paragraph, after }])
        .unwrap();
}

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

/// 批注只圈着作者插进来、还没有采纳的字：前后的段落并了照样导得出去，不圈到稿子里的字上。
#[test]
fn a_circle_around_nothing_but_new_words_never_takes_others_in() {
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    let new = |id: usize, words: &str| format!("<w:ins w:id=\"{id}\" {who}>{}</w:ins>", run(words));
    let old = "<w:r><w:delText>潮。</w:delText></w:r>";
    let old = format!("<w:del w:id=\"70\" {who}>{old}</w:del>");
    let shut = end(0) + &cite(0);
    // 换上的字和后一段的字、只有换上的字、只有后一段的字。
    let (one, two) = (new(71, "于"), new(72, "灯散"));
    let bodies = [
        [old.clone() + &start(0) + &one, two.clone() + &shut],
        [old.clone() + &start(0) + &one + &shut, two.clone()],
        [old + &one, start(0) + &two + &shut],
    ];
    for (nth, [one, two]) in bodies.iter().enumerate() {
        let body = [plain("前段。"), para(one), para(two), plain("末段。")];
        let book = Book::open(with(&body.concat(), 1), AsMarks);
        let library = stock(&book);
        for (front, kept) in (0..6).map(|at| (at / 2, [Half::Front, Half::Rear][at % 2])) {
            let desk = library.desk();
            joined(&desk, front, kept);
            let now = desk.book(&book, None);
            while desk.undo() {}
            desk.close();
            for options in [SHOWN, PLAIN] {
                let name = format!("{nth} {front} {kept:?} {}", options.show_edits);
                let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                let found = circled(&built, false).remove("批0");
                let found = found.unwrap_or_else(|| panic!("{name}：批注没有了"));
                assert!("于灯散".contains(&found), "{name}：{found}");
            }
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

/// 稿子里每个字各不相同，批注起止写在段里、段间，跨几段，单单一个引用点；段落随便并、拆、挪、删、改。
fn play(seed: u64) -> Result<(), String> {
    let mut dice = Dice::new(seed);
    let mut next = 0x5000;
    let mut fresh = |count: usize| -> String {
        next += count as u32;
        (next - count as u32..next)
            .filter_map(char::from_u32)
            .collect()
    };
    let count = 3 + dice.under(4);
    let texts: Vec<String> = (0..count).map(|_| fresh(1 + dice.under(5))).collect();
    // 段落之间、段里第几个字以前要放的。
    let mut outer = vec![String::new(); count + 1];
    let mut inner: Vec<Vec<String>> = texts
        .iter()
        .map(|one| vec![String::new(); one.chars().count() + 1])
        .collect();
    let mut circles = Vec::new();
    for id in 0..1 + dice.under(3) {
        let from = dice.under(count);
        let to = (from + dice.under(3)).min(count - 1);
        let (first, last) = (inner[from].len() - 1, inner[to].len() - 1);
        if dice.under(5) == 0 {
            inner[from][dice.under(first + 1)] += &cite(id);
            circles.push(String::new());
            continue;
        }
        let mut place = (dice.under(first), 1 + dice.under(last));
        if from == to && place.0 >= place.1 {
            place = (0, last);
        }
        // 引用总在终点后面：止在段落之间的，写在下一段开头。
        let loose = [dice.under(2) == 0, dice.under(2) == 0 && to + 1 < count];
        match loose[0] {
            true => (place.0, outer[from]) = (0, outer[from].clone() + &start(id)),
            false => inner[from][place.0] += &start(id),
        }
        match loose[1] {
            true => {
                place.1 = last;
                outer[to + 1].insert_str(0, &end(id));
                inner[to + 1][0].insert_str(0, &cite(id));
            }
            false => inner[to][place.1].insert_str(0, &(end(id) + &cite(id))),
        }
        let words = (from..=to).flat_map(|at| {
            let low = if at == from { place.0 } else { 0 };
            let high = if at == to { place.1 } else { usize::MAX };
            texts[at].chars().take(high).skip(low)
        });
        circles.push(words.collect::<String>());
    }
    let mut body = String::new();
    for (at, text) in texts.iter().enumerate() {
        let mut words = inner[at][0].clone();
        for (letter, after) in text.chars().zip(&inner[at][1..]) {
            words += &(run(&letter.to_string()) + after);
        }
        body += &(outer[at].clone() + &para(&words));
    }
    body += &outer[count];
    let choice = [IntoText, AsMarks][dice.under(2)];
    let mut book = Book::open(with(&body, circles.len()), choice);
    for _ in 0..dice.under(5) {
        let all = book.paragraphs.len();
        let at = dice.under(all);
        let units = Book::units(&book.paragraphs[at].text);
        match dice.under(6) {
            0 if at + 1 < all => {
                let rear = book.paragraphs[at + 1].id;
                book.merge(at);
                let kept = book.paragraphs[at].id;
                if dice.under(2) == 0 {
                    renamed(&mut book, kept, rear);
                }
            }
            1 if units > 1 => _ = book.cut(at, 1 + dice.under(units as usize - 1) as u32),
            2 => book.shift(at, dice.under(all)),
            3 if all > 2 => book.remove(at),
            4 => {
                let from = dice.under(units as usize + 1) as u32;
                let to = (from + dice.under(3) as u32).min(units);
                book.change(at, from, to, &fresh(dice.under(3)));
            }
            _ => book.insert(at, &fresh(2)),
        }
    }
    let now: String = book.paragraphs.iter().map(|one| &*one.text).collect();
    // 挪开的只有零星一两个字的，导出认不出是原来那几个，当成删掉又新写的：圈不圈着它们都行。
    let shown = check(&book, SHOWN)?;
    let part = parse(&unzip(&shown.bytes)[BODY]);
    let again = part.every("w:ins").into_iter();
    let again = again.flat_map(|one| one.every("w:t")).map(|one| &*one.text);
    let again: String = again.collect();
    for options in ALL {
        let show = || format!("{choice:?} {options:?}\n{body}\n{now}");
        let built = check(&book, options).map_err(|why| format!("{}\n{why}", show()))?;
        if !options.comments {
            continue;
        }
        let [found, before] = [false, true].map(|gone| circled(&built, gone));
        for (id, circle) in circles.iter().enumerate() {
            let name = format!("批{id}");
            let left = circle
                .chars()
                .any(|one| now.contains(one) && !again.contains(one));
            let Some(words) = found.get(&name) else {
                // 一个字也不剩的、位置待确认的，要说一声。
                let told = built.lost.iter().any(|one| one.body.contains(&name));
                if left && !told && built.left_out.is_empty() {
                    return Err(format!("{}\n{name} 没有了", show()));
                }
                continue;
            };
            // 两头不许是圈外的字；圈着的字连着、一个也没删的，一个也不能少。圈外新写的字不管。
            let original = |one: &char| texts.iter().any(|text| text.contains(*one));
            // 看得出改动的，整段搬走以后还圈着原处删掉的那几个，也对。
            let stayed = options.show_edits && before[&name].contains(&**circle);
            // 改动把圈着的字切开过、标记待确认的，照还认得出的圈，不一定全。
            let mut marks = book
                .marks
                .iter()
                .filter(|one| one.body.as_ref() == Some(&name));
            let unsure = marks.any(|one| !one.placed);
            let wrong = |known: &dyn Fn(&char) -> bool| {
                let known = |all: &str| -> String { all.chars().filter(known).collect() };
                let (words, circle) = (known(words), known(circle));
                let left = circle.chars().any(|one| now.contains(one));
                let edges = [words.chars().next(), words.chars().next_back()];
                let foreign = edges.into_iter().flatten().any(|one| !circle.contains(one));
                let whole = now.contains(&*circle) && circle != words && !stayed && !unsure;
                // 一个字也不剩、又没跟着段落没掉的，挂在换上的字上。
                left && (foreign || whole)
            };
            if wrong(&original) && wrong(&|one| original(one) && !again.contains(*one)) {
                return Err(format!("{}\n{name} 该圈着 {circle}，圈着 {words}", show()));
            }
        }
    }
    Ok(())
}

/// 并段以后留后一段的号。
fn renamed(book: &mut Book, old: ParagraphId, new: ParagraphId) {
    for one in &mut book.paragraphs {
        if one.id == old {
            one.id = new;
        }
    }
    for one in &mut book.marks {
        if one.paragraph == old {
            one.paragraph = new;
        }
    }
}

#[test]
fn comments_circle_the_same_words_whatever_the_paragraphs_do() {
    // 后一个：整段照抄、只是挪了地方，圈着的字也算搬走了。
    rounds((0..150).chain([30_953]), play);
}
