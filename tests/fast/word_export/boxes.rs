//! 文本框里的批注。框里的字不进书稿，批注挂在框所在的那一处；导出时框在哪里批注就在哪里，
//! 回复写在它旁边，框没有了就列出来。
//!
//! Word 把一个文本框写两份：新写法一份，给旧软件看的一份，两份里的批注是同一条。

use std::collections::BTreeMap;

use ai7_docx::{
    export::{Built, ExportOptions, LeftOut, Reply},
    import::RevisionChoice::{self, AsMarks, IntoText},
};
use ai7_protocol::ops::marks::{MarkKind, MarkState};

use super::{
    AT, Book,
    make::{para, plain, run},
    places::{
        ALL, BODY, HIDDEN, SHOWN, comments, del, export, image, ins, named, noted, open, part,
    },
    reader::{self, Node, View},
    stuck::table,
};

const COMMENTS: &str = "word/comments.xml";

/// 一个文本框，两种写法各一份。
fn frame(inner: &str) -> String {
    let words = format!("<w:txbxContent>{inner}</w:txbxContent>");
    format!(
        "<w:r><mc:AlternateContent xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\">\
         <mc:Choice Requires=\"wps\"><w:drawing><wps:wsp \
         xmlns:wps=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\">\
         <wps:txbx>{words}</wps:txbx></wps:wsp></w:drawing></mc:Choice>\
         <mc:Fallback><w:pict><v:shape xmlns:v=\"urn:schemas-microsoft-com:vml\">\
         <v:textbox>{words}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>"
    )
}

/// 框里写着“框里的话。”，作者在“话”上批了一条。
fn framed() -> String {
    frame(&para(&(run("框里的") + &noted(0, &run("话")) + &run("。"))))
}

const PLAIN: [&str; 5] = [
    "首段的字。",
    "二段的字。",
    "三段的字。",
    "四段的字。",
    "末段的字。",
];

/// 五段的稿子，第 `at` 段的“字”前面有一样东西。
fn body(at: usize, inner: &str) -> Vec<String> {
    let one = |(nth, text): (usize, &&str)| match nth == at {
        true => {
            let (front, rear) = text.split_at("首段的".len());
            para(&(run(front) + inner + &run(rear)))
        }
        false => plain(text),
    };
    PLAIN.iter().enumerate().map(one).collect()
}

fn asked() -> String {
    comments(&[(0, "甲", "框里写什么？")])
}

fn book(at: usize, choice: RevisionChoice) -> Book {
    open(&body(at, &framed()), &[("comments", &asked())], choice)
}

/// 正文每一段：外面的字，和它里面各个框（两种写法各算一个）里的字、批注的起止和引用。
/// 这次新写的批注照账里的先后叫 `新1`、`新2`。
fn boxes(built: &Built, view: View) -> Vec<(String, Vec<String>)> {
    fn paragraphs<'a>(one: &'a Node, out: &mut Vec<&'a Node>) {
        for kid in &one.kids {
            match kid.name.as_str() {
                "w:p" => out.push(kid),
                _ => paragraphs(kid, out),
            }
        }
    }
    let body = reader::parse(part(built, BODY).as_bytes());
    let mut all = Vec::new();
    paragraphs(&body, &mut all);
    let new = built.ledger.iter().filter_map(|one| one.comment.as_ref());
    let new: Vec<String> = new.map(|one| one.number.to_string()).collect();
    let show = |one: &Node| -> String {
        let lines = reader::lines(one, view);
        let text: String = lines.iter().map(|one| one.show()).collect();
        let mut each = new.iter().enumerate();
        each.by_ref().fold(text, |text, (nth, one)| {
            text.replace(one, &format!("新{}", nth + 1))
        })
    };
    let one = |one: &&Node| {
        let outer = Node {
            kids: vec![(*one).clone()],
            ..Node::default()
        };
        let mut inner = Vec::new();
        // 新写的、删掉的都看：接受以后还在的才算。
        fn find<'a>(one: &'a Node, view: View, out: &mut Vec<&'a Node>) {
            for kid in &one.kids {
                let gone = match view {
                    View::Accept => "w:del",
                    View::Reject => "w:ins",
                };
                match kid.name.as_str() {
                    "w:txbxContent" => out.push(kid),
                    name if name == gone => {}
                    _ => find(kid, view, out),
                }
            }
        }
        find(one, view, &mut inner);
        (show(&outer), inner.into_iter().map(show).collect())
    };
    all.iter().map(one).collect()
}

/// 稿子里只有第 `at` 段有框，框里是这几个字。
fn only(built: &Built, view: View, at: usize, words: &str) {
    for (nth, (outer, inner)) in boxes(built, view).into_iter().enumerate() {
        let wanted: &[&str] = if nth == at { &[words, words] } else { &[] };
        assert_eq!(inner, wanted, "第 {nth} 段：{outer}");
        assert!(
            !outer.contains(['‹', '›', '^']),
            "批注跑到外面去了：{outer}"
        );
    }
}

fn answer(book: &mut Book, mark: usize, body: &str) {
    book.marks[mark].replies.push(Reply {
        author: "编辑".into(),
        body: body.into(),
        at: AT,
    });
}

/// 批注全文：号到话。
fn said(built: &Built) -> BTreeMap<String, String> {
    let bytes = part(built, COMMENTS);
    if bytes.is_empty() {
        return BTreeMap::new();
    }
    let one = |one: &Node| {
        let words = one.every("w:t");
        let words = words.iter().map(|one| &*one.text).collect();
        (one.attr("w:id").unwrap().to_string(), words)
    };
    reader::parse(bytes.as_bytes())
        .kids
        .iter()
        .map(one)
        .collect()
}

/// 原件里的一个部件。
fn original(book: &Book, name: &str) -> String {
    let content = reader::unzip(&book.original).remove(name).unwrap();
    String::from_utf8(content).unwrap()
}

fn lost(built: &Built) -> Vec<(&str, &str)> {
    let one = built.lost.iter();
    one.map(|one| (&*one.author, &*one.body)).collect()
}

const WHOLE: &str = "框里的‹0话0›^0。";

/// 一处没动的，不管框在第几段、在段里的哪里，批注还在框里，正文一个字节也不变。
#[test]
fn a_comment_in_a_text_box_stays_in_it() {
    for at in 0..PLAIN.len() {
        // 框在字的前面、中间、后面，和自己占一段。
        let mut middle = body(at, &framed());
        let shapes = [
            std::mem::take(&mut middle[at]),
            para(&(framed() + &run(PLAIN[at]))),
            para(&(run(PLAIN[at]) + &framed())),
            para(&framed()),
        ];
        for shape in shapes {
            middle[at] = shape;
            for choice in [AsMarks, IntoText] {
                let book = open(&middle, &[("comments", &asked())], choice);
                if choice == AsMarks {
                    let mark = &book.marks[0];
                    assert_eq!(mark.paragraph, book.paragraphs[at].id, "挂在第几段");
                }
                for options in [SHOWN, HIDDEN] {
                    let built = export(&book, options);
                    only(&built, View::Accept, at, WHOLE);
                    for name in [BODY, COMMENTS] {
                        assert!(part(&built, name) == original(&book, name), "{name} 动过了");
                    }
                    assert!(built.lost.is_empty() && built.left_out.is_empty());
                }
                let built = export(&book, ExportOptions::CLEAN);
                only(&built, View::Accept, at, "框里的话。");
                assert!(built.lost.is_empty() && said(&built).is_empty());
            }
        }
    }
}

/// 编辑回复了、标了已解决的，写在框里原来那一条旁边，别处不动。
#[test]
fn a_reply_goes_into_the_text_box() {
    for at in 0..PLAIN.len() {
        for options in [SHOWN, HIDDEN] {
            let mut book = book(at, AsMarks);
            answer(&mut book, 0, "照原稿。");
            answer(&mut book, 0, "已核对。");
            book.marks[0].state = MarkState::Resolved;
            let built = export(&book, options);
            let words = "框里的‹0‹新1‹新2话0›新1›新2›^0^新1^新2。";
            only(&built, View::Accept, at, words);
            assert_eq!(boxes(&built, View::Reject), boxes(&built, View::Accept));
            assert!(built.lost.is_empty() && built.left_out.is_empty());
            assert_eq!(built.comments, 2);
            let all: Vec<String> = said(&built).into_values().collect();
            assert_eq!(all.len(), 3);
            assert!(all.iter().any(|one| one.starts_with("照原稿。")));
            let extended = part(&built, "word/commentsExtended.xml");
            assert_eq!(extended.matches("w15:paraIdParent=").count(), 2);
            assert_eq!(extended.matches("w15:done=\"1\"").count(), 1);
        }
    }
}

/// 只标了已解决的，正文一个字节也不动。
#[test]
fn a_resolved_comment_in_a_text_box_changes_nothing_else() {
    let mut book = book(2, AsMarks);
    book.marks[0].state = MarkState::Resolved;
    let built = export(&book, HIDDEN);
    assert_eq!(part(&built, BODY), original(&book, BODY));
    assert!(part(&built, "word/commentsExtended.xml").contains("w15:done=\"1\""));
}

/// 编辑删掉了这条批注，框里的记号一起拿掉。
#[test]
fn a_comment_the_editor_deleted_leaves_the_text_box() {
    for at in 0..PLAIN.len() {
        let mut book = book(at, AsMarks);
        book.marks.clear();
        for options in [SHOWN, HIDDEN] {
            let built = export(&book, options);
            only(&built, View::Accept, at, "框里的话。");
            assert!(said(&built).is_empty() && built.lost.is_empty());
        }
    }
}

/// 框旁边的字改了、批注挂着的那个字删了：框还在，批注和回复都在框里。
#[test]
fn words_beside_the_box_may_change() {
    for (old, new) in [
        ("的字", "写的话"),
        ("字", ""),
        ("二段的", ""),
        ("二段的字。", ""),
    ] {
        for choice in [AsMarks, IntoText] {
            let mut book = book(1, choice);
            if choice == AsMarks {
                answer(&mut book, 0, "照原稿。");
                book.marks[0].state = MarkState::Resolved;
            }
            book.replace(1, old, new);
            for options in [SHOWN, HIDDEN] {
                let built = export(&book, options);
                let words = match choice {
                    AsMarks => "框里的‹0‹新1话0›新1›^0^新1。",
                    IntoText => WHOLE,
                };
                only(&built, View::Accept, 1, words);
                assert!(built.left_out.is_empty() && built.lost.is_empty(), "{old}");
            }
        }
    }
}

/// 图多得压得住的一段：和它换位置，算挪动的总是另一段。
fn ballast() -> String {
    para(&(run("压舱石。") + &(80..92).map(image).collect::<String>()))
}

/// 框所在的段挪走，批注跟着走，只留一处。
#[test]
fn a_moved_box_takes_its_comment_along() {
    for choice in [AsMarks, IntoText] {
        for replied in [false, true] {
            if replied && choice == IntoText {
                continue;
            }
            let mut body = body(1, &framed());
            body[2] = ballast();
            let mut book = open(&body, &[("comments", &asked())], choice);
            if replied {
                answer(&mut book, 0, "照原稿。");
            }
            book.shift(1, 3);
            let words = match replied {
                true => "框里的‹0‹新1话0›新1›^0^新1。",
                false => WHOLE,
            };
            let built = export(&book, HIDDEN);
            only(&built, View::Accept, 3, words);
            assert!(built.lost.is_empty() && built.left_out.is_empty());

            let built = export(&book, SHOWN);
            let found: Vec<_> = boxes(&built, View::Accept)
                .into_iter()
                .flat_map(|one| one.1)
                .collect();
            assert_eq!(found, [words, words]);
            let found: Vec<_> = boxes(&built, View::Reject)
                .into_iter()
                .flat_map(|one| one.1)
                .collect();
            assert_eq!(found, ["框里的话。", "框里的话。"]);
            assert!(built.lost.is_empty() && built.left_out.is_empty());

            let built = export(&book, ExportOptions::CLEAN);
            only(&built, View::Accept, 3, "框里的话。");
        }
    }
}

/// 不显示改动时，这一段删掉了或者只有框删掉了，批注列出来，批注的部件里不留没人指着的。
/// 显示改动的，框还在删掉的里面，批注也在。
#[test]
fn a_comment_whose_box_is_gone_is_reported() {
    type Change = fn(&mut Book, usize);
    let changes: [(Change, bool); 3] = [
        (|book, at| book.remove(at), true),
        (|book, at| book.paragraphs[at].anchors.clear(), false),
        // 框没了，字并到了前一段。
        (
            |book, at| {
                book.paragraphs[at].anchors.clear();
                if at > 0 {
                    book.merge(at - 1);
                }
            },
            false,
        ),
    ];
    for at in 0..PLAIN.len() {
        for (change, unplaced) in changes {
            for choice in [AsMarks, IntoText] {
                let mut book = book(at, choice);
                change(&mut book, at);
                let built = export(&book, HIDDEN);
                assert_eq!(lost(&built), [("甲", "框里写什么？")]);
                assert!(said(&built).is_empty() && built.left_out.is_empty());
                let shown = boxes(&built, View::Accept);
                assert!(
                    shown
                        .iter()
                        .all(|one| one.1.is_empty() && !one.0.contains('^'))
                );

                let built = export(&book, SHOWN);
                assert!(built.lost.is_empty() && built.left_out.is_empty());
                only(&built, View::Reject, at, WHOLE);
                assert_eq!(said(&built).len(), 1);

                let built = export(&book, ExportOptions::CLEAN);
                assert!(built.lost.is_empty() && said(&built).is_empty());

                // 编辑的回复也带不出去，另说一声。
                if choice == AsMarks {
                    answer(&mut book, 0, "照原稿。");
                    assert_eq!(!book.marks[0].placed, unplaced);
                    let built = export(&book, HIDDEN);
                    assert_eq!(lost(&built), [("甲", "框里写什么？")]);
                    let mark = book.marks[0].id;
                    assert_eq!(built.left_out, [(mark, LeftOut::NoParagraph)]);
                    assert!(said(&built).is_empty() && built.ledger.is_empty());
                    assert_eq!(built.comments, 0);
                }
            }
        }
    }
}

/// 别的批注都好好的，只去掉没了框的那一条。
#[test]
fn only_the_comment_without_a_box_is_dropped() {
    let mut all = body(1, &framed());
    all[3] = para(&(run("四段") + &noted(1, &run("的字")) + &run("。")));
    let texts = comments(&[(0, "甲", "框里写什么？"), (1, "乙", "哪几个字？")]);
    for choice in [AsMarks, IntoText] {
        let mut book = open(&all, &[("comments", &texts)], choice);
        if choice == AsMarks {
            answer(&mut book, 0, "照原稿。");
            answer(&mut book, 1, "这几个。");
        }
        book.remove(1);
        let built = export(&book, HIDDEN);
        assert_eq!(lost(&built), [("甲", "框里写什么？")]);
        let left = said(&built);
        assert!(!left.contains_key("0") && left["1"] == "哪几个字？");
        let line = match choice {
            AsMarks => "四段‹1‹新1的字1›新1›^1^新1。",
            IntoText => "四段‹1的字1›^1。",
        };
        assert_eq!(named(&built, View::Accept)[2], line);
    }
}

/// 框是作者自己删掉的、添上的：并入正文时不显示改动，删掉的框连批注一起没了，也要说一声。
#[test]
fn a_box_the_author_deleted_or_added() {
    let framed = framed();
    let gone = del(21, "乙", "旧").replace("</w:del>", &format!("{framed}</w:del>"));
    let added = ins(22, "乙", &framed);
    for at in 0..PLAIN.len() {
        let mut book = open(&body(at, &gone), &[("comments", &asked())], IntoText);
        let built = export(&book, HIDDEN);
        assert_eq!(lost(&built), [("甲", "框里写什么？")]);
        assert!(said(&built).is_empty());
        let built = export(&book, SHOWN);
        assert!(built.lost.is_empty());
        only(&built, View::Reject, at, WHOLE);
        // 旁边的字改了也一样。
        book.replace(at, "段的", "段里的");
        assert_eq!(lost(&export(&book, HIDDEN)).len(), 1);

        for (inner, view) in [(&gone, View::Reject), (&added, View::Accept)] {
            let mut book = open(&body(at, inner), &[("comments", &asked())], AsMarks);
            // 作者删掉、添上的字是建议，批注是另一条。
            let at_mark = book
                .marks
                .iter()
                .position(|one| one.kind == MarkKind::Comment);
            answer(&mut book, at_mark.unwrap(), "照原稿。");
            for options in [SHOWN, HIDDEN] {
                let built = export(&book, options);
                only(&built, view, at, "框里的‹0‹新1话0›新1›^0^新1。");
                assert!(built.lost.is_empty() && built.left_out.is_empty());
            }
        }
        let book = open(&body(at, &added), &[("comments", &asked())], IntoText);
        for options in [SHOWN, HIDDEN] {
            let built = export(&book, options);
            only(&built, View::Accept, at, WHOLE);
        }
    }
}

/// 框里圈着的字是作者删掉的，引用也套在他的删除里：框还在，批注不能只剩一半。
#[test]
fn author_revisions_inside_the_box_do_not_tear_a_comment() {
    let gone = "<w:r><w:commentReference w:id=\"0\"/></w:r></w:del>";
    let inner = [
        run("框里的"),
        "<w:commentRangeStart w:id=\"0\"/>".into(),
        del(23, "乙", "话"),
        "<w:commentRangeEnd w:id=\"0\"/>".into(),
        del(24, "乙", "。").replace("</w:del>", gone),
        run("字。"),
    ];
    // 两份里的修订号不能重，这里只留新写法的一份。
    let whole = frame(&para(&inner.concat()));
    let (front, rest) = whole.split_once("<mc:Fallback>").unwrap();
    let inner = front.to_string() + rest.split_once("</mc:Fallback>").unwrap().1;
    for choice in [AsMarks, IntoText] {
        let mut book = open(&body(2, &inner), &[("comments", &asked())], choice);
        if choice == AsMarks {
            answer(&mut book, 0, "照原稿。");
        }
        let words = match choice {
            AsMarks => "框里的‹0‹新10›新1›^0^新1字。",
            IntoText => "框里的‹00›^0字。",
        };
        for options in [SHOWN, HIDDEN] {
            let built = export(&book, options);
            assert!(built.lost.is_empty() && built.left_out.is_empty());
            assert_eq!(boxes(&built, View::Accept)[2].1, [words]);
        }
        export(&book, ExportOptions::CLEAN);
    }
}

/// 表格里的框：格子不重写，批注和回复照样对。
#[test]
fn a_box_in_a_table_cell() {
    let cell = para(&(run("格子里") + &framed()));
    let all = [plain("首段。"), table(&[cell]), plain("末段。")];
    for options in ALL {
        let mut book = open(&all, &[("comments", &asked())], AsMarks);
        let at = book.find("格子里");
        assert_eq!(book.marks[0].paragraph, book.paragraphs[at].id);
        answer(&mut book, 0, "照原稿。");
        let built = export(&book, options);
        let words = match options.comments {
            true => "框里的‹0‹新1话0›新1›^0^新1。",
            false => "框里的话。",
        };
        only(&built, View::Accept, 1, words);
    }
}

/// 原件里就有回复的，一家子都在框里，一起留、一起没。
#[test]
fn a_thread_in_a_text_box_stays_together() {
    let text = |id: u32, para: &str, words: &str| {
        format!(
            "<w:comment w:id=\"{id}\" w:author=\"甲\"><w:p \
             xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" w14:paraId=\"{para}\">\
             <w:r><w:t>{words}</w:t></w:r></w:p></w:comment>"
        )
    };
    let texts = text(0, "0A000001", "框里写什么？") + &text(1, "0A000002", "写日期。");
    let extended = "<w15:commentEx xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\" w15:paraId=\"0A000001\" w15:done=\"0\"/>\
                    <w15:commentEx xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\" w15:paraId=\"0A000002\" w15:paraIdParent=\"0A000001\" w15:done=\"0\"/>";
    let inner = "<w:commentRangeStart w:id=\"0\"/><w:commentRangeStart w:id=\"1\"/>".to_string()
        + &run("话")
        + "<w:commentRangeEnd w:id=\"0\"/><w:r><w:commentReference w:id=\"0\"/></w:r>\
           <w:commentRangeEnd w:id=\"1\"/><w:r><w:commentReference w:id=\"1\"/></w:r>";
    let body = body(3, &frame(&para(&inner)));
    let parts = [("comments", &*texts), ("commentsExtended", extended)];
    let mut book = open(&body, &parts, AsMarks);
    assert_eq!((book.marks.len(), book.marks[0].replies.len()), (1, 1));
    answer(&mut book, 0, "照原稿。");
    let built = export(&book, HIDDEN);
    only(&built, View::Accept, 3, "‹0‹新1‹1话0›新1›^0^新11›^1");
    for choice in [AsMarks, IntoText] {
        let mut book = open(&body, &parts, choice);
        book.remove(3);
        let built = export(&book, HIDDEN);
        assert_eq!(lost(&built), [("甲", "框里写什么？")]);
        assert!(said(&built).is_empty());
    }
}

/// 正文里哪里都没提到的批注挂在开头。编辑回了它：连同回复圈在挂着的那个字上，不拒掉整本。
#[test]
fn a_comment_mentioned_nowhere_can_be_answered() {
    let texts = comments(&[(0, "甲", "没人指着的一条。")]);
    let body: Vec<String> = PLAIN.iter().map(|one| plain(one)).collect();
    let mut book = open(&body, &[("comments", &texts)], AsMarks);
    assert_eq!(book.marks[0].paragraph, book.paragraphs[0].id);
    // 没动过的照原样。
    let built = book.export(HIDDEN);
    assert_eq!(part(&built, BODY), original(&book, BODY));
    assert_eq!(said(&built).len(), 1);
    answer(&mut book, 0, "知道了。");
    for options in [SHOWN, HIDDEN] {
        let built = export(&book, options);
        assert_eq!(
            named(&built, View::Accept)[0],
            "‹0‹新1首0›^0新1›^新1段的字。"
        );
        assert_eq!(said(&built).len(), 2);
    }
}

/// 起止写在段落之间的批注（Word 圈整段时就这样写）：编辑回了它，也写得出去，圈着的还是那几段。
/// 没动过的照原样。
#[test]
fn a_comment_marked_between_paragraphs_can_be_answered() {
    let start = "<w:commentRangeStart w:id=\"0\"/>".to_string();
    let end = "<w:commentRangeEnd w:id=\"0\"/>".to_string();
    let reference = "<w:r><w:commentReference w:id=\"0\"/></w:r>";
    let inside = |text: &str| para(&(run(text) + &end + reference));
    let after = |text: &str| para(&(reference.to_string() + &run(text)));
    let [first, second, third, fourth, _] = PLAIN;
    let cases = [
        // 起在段落之间：整套另写进段落里。
        (
            vec![
                plain(first),
                start.clone(),
                plain(second),
                inside(third),
                plain(fourth),
            ],
            [first, "‹0‹新1二段的字。", "三段的字。0›^0新1›^新1", fourth],
        ),
        // 起止都在段落之间：回复跟着引用走。
        (
            vec![
                plain(first),
                start,
                plain(second),
                plain(third),
                end.clone(),
                after(fourth),
            ],
            [first, second, third, "^0^新1四段的字。"],
        ),
    ];
    let texts = comments(&[(0, "甲", "这两段并起来？")]);
    for (body, wanted) in cases {
        let mut book = open(&body, &[("comments", &texts)], AsMarks);
        assert_eq!(book.marks.len(), 2);
        let built = export(&book, HIDDEN);
        assert_eq!(part(&built, BODY), original(&book, BODY));
        answer(&mut book, 0, "不并。");
        for options in [SHOWN, HIDDEN] {
            let built = export(&book, options);
            assert_eq!(named(&built, View::Accept), wanted);
            assert_eq!(said(&built).len(), 2);
        }
    }
}
