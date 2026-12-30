//! 文本框里的批注。框里的字不进书稿，批注挂在框所在的那一处；导出时框在哪里批注就在哪里，
//! 回复写在它旁边，框没有了就列出来。
//!
//! Word 把一个文本框写两份：新写法一份，给旧软件看的一份，两份里的批注是同一条。

use std::collections::{BTreeMap, HashMap};

use ai7_docx::{
    export::{Blocked, BlockedWhy, Built, ExportOptions, Failed, LeftOut, Reply},
    import::RevisionChoice::{self, AsMarks, IntoText},
};
use ai7_protocol::ops::{
    manuscript::Anchored,
    marks::{MarkKind, MarkState},
};

use super::{
    AT, Book,
    dice::Dice,
    make::{para, plain, run},
    moved::{join, paste, select, split, type_over, write},
    places::{
        ALL, BODY, HIDDEN, SHOWN, comments, del, export, formula, image, ins, named, note, noted,
        open, part,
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
                    View::Back => "不去掉",
                    View::Accept | View::Stay => "w:del",
                    View::Reject | View::Apart => "w:ins",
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
        id: ai7_protocol::ids::ReplyId::random(),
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

/// 一个公式，`inner` 接在 `x+` 后面。
fn sum(inner: &str) -> String {
    formula("x+").replace("</m:oMath>", &format!("{inner}</m:oMath>"))
}

fn math(text: &str) -> String {
    format!("<m:r><m:t>{text}</m:t></m:r>")
}

/// 公式里圈着 `y` 的批注。引用在公式自己的 run 里，Word 就这样写。
fn summed() -> String {
    sum(&format!(
        "<w:commentRangeStart w:id=\"0\"/>{}<w:commentRangeEnd w:id=\"0\"/><m:r><w:rPr>\
         <w:rStyle w:val=\"a\"/></w:rPr><w:commentReference w:id=\"0\"/></m:r>{}",
        math("y"),
        math("z")
    ))
}

/// 每个公式里的字，连着批注的记号。
fn formulas(built: &Built, view: View) -> Vec<String> {
    fn show(one: &Node, view: View, out: &mut String) {
        for kid in &one.kids {
            let id = kid.attr("w:id").unwrap_or_default();
            match (kid.name.as_str(), view) {
                ("w:del", View::Accept) | ("w:ins", View::Reject) => {}
                ("m:t", _) => out.push_str(&kid.text),
                ("w:commentRangeStart", _) => *out += &format!("‹{id}"),
                ("w:commentRangeEnd", _) => *out += &format!("{id}›"),
                ("w:commentReference", _) => *out += &format!("^{id}"),
                _ => show(kid, view, out),
            }
        }
    }
    let body = reader::parse(part(built, BODY).as_bytes());
    let new: Vec<String> = built
        .ledger
        .iter()
        .filter_map(|one| Some(one.comment.as_ref()?.number.to_string()))
        .collect();
    let one = |one: &Node| {
        let mut out = String::new();
        show(one, view, &mut out);
        let mut each = new.iter().enumerate();
        each.by_ref().fold(out, |text, (nth, one)| {
            text.replace(one, &format!("新{}", nth + 1))
        })
    };
    body.every("m:oMath").into_iter().map(one).collect()
}

/// 公式里的批注：回复自己占一个公式的 run，不塞进原来那个 run 里。
#[test]
fn a_reply_goes_into_the_formula() {
    let single = summed();
    let block = format!(
        "<m:oMathPara xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\">\
         {single}</m:oMathPara>"
    );
    for inner in [&single, &block] {
        for options in [SHOWN, HIDDEN] {
            for edited in [false, true] {
                let mut book = open(&body(1, inner), &[("comments", &asked())], AsMarks);
                answer(&mut book, 0, "照原稿。");
                answer(&mut book, 0, "已核对。");
                if edited {
                    book.replace(1, "二段的", "这一段的");
                }
                let built = export(&book, options);
                let wanted = "x+‹0‹新1‹新2y0›新1›新2›^0^新1^新2z";
                assert_eq!(formulas(&built, View::Accept), [wanted]);
                // 写的是公式的 run，不是正文的。
                let body = reader::parse(part(&built, BODY).as_bytes());
                let formula = body.every("m:oMath")[0];
                assert!(formula.every("w:r").is_empty());
                assert!(built.lost.is_empty() && built.left_out.is_empty());
                assert_eq!(said(&built).len(), 3);
            }
        }
    }
}

/// 公式里引用套在作者的删除里：不要那处修订时，引用留下，还是公式的 run。
#[test]
fn a_reference_the_author_deleted_in_a_formula_stays() {
    let inner = sum(&format!(
        "<w:commentRangeStart w:id=\"0\"/>{}<w:commentRangeEnd w:id=\"0\"/>{}{}",
        math("y"),
        ins(
            9,
            "乙",
            "<m:r><m:t>+w</m:t></m:r><m:r><w:commentReference w:id=\"0\"/></m:r>"
        )
        .replace("w:ins", "w:del"),
        math("z")
    ));
    for choice in [AsMarks, IntoText] {
        let mut book = open(&body(1, &inner), &[("comments", &asked())], choice);
        if choice == AsMarks {
            answer(&mut book, 0, "照原稿。");
        }
        let built = export(&book, HIDDEN);
        assert!(built.lost.is_empty() && built.left_out.is_empty());
        let body = reader::parse(part(&built, BODY).as_bytes());
        let formula = body.every("m:oMath")[0];
        assert!(formula.every("w:r").is_empty(), "公式里没有正文的 run");
        let marks = formula.every("w:commentReference").len();
        assert_eq!(marks, if choice == AsMarks { 2 } else { 1 });
        for options in [SHOWN, ExportOptions::CLEAN] {
            export(&book, options);
        }
    }
}

/// 起止和引用分在框里框外两边的批注，回复了也写得出去，不说它“不成一套”。
#[test]
fn a_comment_half_in_a_box_can_be_answered() {
    let start = "<w:commentRangeStart w:id=\"0\"/>";
    let end = "<w:commentRangeEnd w:id=\"0\"/>";
    let reference = "<w:r><w:commentReference w:id=\"0\"/></w:r>";
    let framed = |inner: String| frame(&para(&inner));
    let ranged = format!("{start}{}{end}", run("话"));
    // 正文里只有引用：回复跟着它走。正文里有别的一半：整套另写在它挂着的那个字上。
    let whole = "‹0‹新1字0›^0新1›^新1";
    let cases = [
        (
            framed(run("框里的") + &ranged) + reference,
            "[图形]^0^新1字".to_string(),
        ),
        (
            reference.to_string() + &framed(ranged),
            "^0^新1[图形]字".into(),
        ),
        (
            sum(&format!("{start}{}{end}", math("y"))) + reference,
            "{x+y}^0^新1字".into(),
        ),
        (
            start.to_string() + &framed(run("话")) + end + &framed(reference.into()),
            format!("[图形][图形]{whole}"),
        ),
        (
            start.to_string() + &framed(run("话") + end) + reference,
            format!("[图形]{whole}"),
        ),
        (
            start.to_string() + &framed(run("话") + end + reference),
            format!("[图形]{whole}"),
        ),
        (
            framed(start.to_string() + &run("话")) + end + reference,
            format!("[图形]{whole}"),
        ),
        (
            framed(start.to_string() + &run("话") + end) + &framed(reference.into()),
            format!("[图形][图形]{whole}"),
        ),
    ];
    for (nth, (inner, wanted)) in cases.iter().enumerate() {
        for (at, text) in PLAIN.iter().enumerate() {
            for options in [SHOWN, HIDDEN] {
                let mut book = open(&body(at, inner), &[("comments", &asked())], AsMarks);
                // 没动过的照原样。
                assert_eq!(part(&book.export(options), BODY), original(&book, BODY));
                answer(&mut book, 0, "照原稿。");
                let built = book.export(options);
                reader::sound(&built.bytes);
                // 原件自己就把引用写在起止前面的那一种，先后不看。
                if nth != 1 {
                    reader::lawful(&built.bytes);
                }
                assert!(built.lost.is_empty() && built.left_out.is_empty(), "{nth}");
                assert_eq!(said(&built).len(), 2, "{nth}");
                let shown = text.replace("字", wanted);
                assert_eq!(named(&built, View::Accept)[at], shown, "{nth}");
                let marks = part(&built, BODY).matches("<w:commentReference ").count();
                assert_eq!(marks, 2, "{nth}");
            }
        }
    }
}

/// 引用没了，只剩起止的批注，Word 里看不见也点不到：和整套都没了一样列出来，剩下的记号一起拿掉。
#[test]
fn a_comment_that_lost_its_reference_is_reported() {
    let start = "<w:commentRangeStart w:id=\"0\"/>";
    let end = "<w:commentRangeEnd w:id=\"0\"/>";
    let reference = "<w:r><w:commentReference w:id=\"0\"/></w:r>";
    let framed = |inner: String| frame(&para(&inner));
    let word = || run("话");
    let within = [
        // 起在外面，止和引用在框里。
        start.to_string() + &framed(word() + end + reference),
        // 起止在外面，引用在框里、公式里。
        start.to_string() + &run("词") + end + &framed(word() + reference),
        start.to_string() + &run("词") + end + &sum("<m:r><w:commentReference w:id=\"0\"/></m:r>"),
    ];
    type Change = fn(&mut Book, usize);
    let changes: [Change; 2] = [
        |book, at| book.remove(at),
        |book, at| book.paragraphs[at].anchors.clear(),
    ];
    // `marked`：起止都在正文里、圈着的跟着这一段一起删光了，和别的批注一样，在标记那一栏里说。
    let check = |book: &Book, built: &Built, marked: bool, case: &str| {
        if marked {
            let mark = book.marks[0].id;
            assert_eq!(built.left_out, [(mark, LeftOut::NoParagraph)], "{case}");
            assert!(built.lost.is_empty(), "{case}");
        } else {
            assert_eq!(lost(built), [("甲", "框里写什么？")], "{case}");
            assert!(built.left_out.is_empty(), "{case}");
        }
        assert!(said(built).is_empty(), "{case}");
        let written = part(built, BODY);
        assert!(!written.contains("w:comment"), "{case}：{written}");
    };
    for (nth, inner) in within.iter().enumerate() {
        for (how, change) in changes.iter().enumerate() {
            for choice in [AsMarks, IntoText] {
                let mut book = open(&body(2, inner), &[("comments", &asked())], choice);
                change(&mut book, 2);
                let case = format!("{nth} {how} {choice:?}");
                let marked = nth > 0 && how == 0 && choice == AsMarks;
                check(&book, &export(&book, HIDDEN), marked, &case);
                // 显示改动的，框还在删掉的里面。
                let built = export(&book, SHOWN);
                assert!(built.lost.is_empty(), "{case}");
                assert_eq!(said(&built).len(), 1, "{case}");
                export(&book, ExportOptions::CLEAN);
            }
        }
    }
    // 起在前一段，止和引用在后一段的框里，只有后一段动了。后一段没了，转为标记的那一条就只剩前一段的字，
    // 整套另写在那里；别的都列出来，前一段里剩下的起也拿掉。
    let mut all = body(2, &framed(word() + end + reference));
    all[1] = para(&(run("二段的") + start + &run("字。")));
    for choice in [AsMarks, IntoText] {
        for (how, change) in changes.iter().enumerate() {
            let mut book = open(&all, &[("comments", &asked())], choice);
            change(&mut book, 2);
            let built = export(&book, HIDDEN);
            if choice == IntoText || how == 1 {
                check(&book, &built, false, "前一段");
                continue;
            }
            assert!(built.lost.is_empty() && built.left_out.is_empty());
            assert_eq!(named(&built, View::Accept)[1], "二段的‹0字0›^0。");
            assert_eq!(said(&built).len(), 1);
        }
        // 没动过的照原样，一个字节也不变。
        let book = open(&all, &[("comments", &asked())], choice);
        assert_eq!(part(&export(&book, HIDDEN), BODY), original(&book, BODY));
    }
}

/// 原件自己就把 run 套着写的，照抄过去，不拦。
#[test]
fn runs_the_original_nested_are_left_alone() {
    let inner = sum("<m:r><m:r><m:t>y</m:t></m:r></m:r>");
    for options in ALL {
        let mut book = open(&body(1, &inner), &[], IntoText);
        book.replace(0, "首段", "头一段");
        let built = book.export(options);
        assert_eq!(formulas(&built, View::Accept), ["x+y"]);
    }
}

/// 一个文本框，里面一句话，作者在上面批了第 `id` 条。
fn noted_frame(id: u32, words: &str) -> String {
    frame(&para(&noted(id, &run(words))))
}

/// 全书的框里各写着什么。
fn framed_words(built: &Built, view: View) -> Vec<String> {
    let all = boxes(built, view).into_iter();
    all.flat_map(|one| one.1).collect()
}

/// 长得一样的两个框：前一个跟着它那一段删了，后一个跟着它那一段并进了前面。留下的是后一个，
/// 它的批注也在；删掉的那一个的批注列出来。
#[test]
fn the_box_that_was_merged_in_is_not_the_deleted_one() {
    let body = [
        plain("甲段的字"),
        para(&(noted_frame(0, "头一个框") + &run("乙段的话"))),
        para(&(run("丙段") + &noted_frame(1, "后一个框") + &run("的句"))),
        plain("丁段收尾"),
    ];
    let asked = comments(&[(0, "甲", "头一个？"), (1, "乙", "后一个？")]);
    for choice in [AsMarks, IntoText] {
        for options in [HIDDEN, ExportOptions::CLEAN] {
            let mut book = open(&body, &[("comments", &asked)], choice);
            book.remove(1);
            book.merge(0);
            let built = export(&book, options);
            let words = match options == HIDDEN {
                true => "‹1后一个框1›^1",
                false => "后一个框",
            };
            let wanted = vec![words.to_string(); 2];
            let all = boxes(&built, View::Accept);
            assert_eq!(all.len(), 2, "{choice:?}");
            assert_eq!(all[0].1, wanted, "{choice:?}");
            assert!(all[1].1.is_empty());
            if options == HIDDEN {
                assert_eq!(lost(&built), [("甲", "头一个？")], "{choice:?}");
                assert_eq!(said(&built).len(), 1);
            }
        }
        // 显示改动的：接受了是后一个，不接受还是两段各有各的。
        let mut book = open(&body, &[("comments", &asked)], choice);
        book.remove(1);
        book.merge(0);
        let built = export(&book, SHOWN);
        let (one, two) = ("‹0头一个框0›^0", "‹1后一个框1›^1");
        let all = framed_words(&built, View::Reject);
        assert_eq!(all, [one, one, two, two], "{choice:?}");
        let all = framed_words(&built, View::Accept);
        assert_eq!(all, [two, two], "{choice:?}");
    }
}

/// 框单独成段，周围一个字也没有：看批注跟到了哪里。批注没带进稿子的，看不出来，拦下。
#[test]
fn a_box_without_words_around_it_is_told_by_its_comment() {
    let body = [
        plain("甲段的字"),
        para(&noted_frame(0, "头一个框")),
        para(&noted_frame(1, "后一个框")),
        plain("丁段收尾"),
    ];
    let asked = comments(&[(0, "甲", "头一个？"), (1, "乙", "后一个？")]);
    for options in [SHOWN, HIDDEN] {
        for (gone, left, words) in [
            (1, ("甲", "头一个？"), "‹1后一个框1›^1"),
            (2, ("乙", "后一个？"), "‹0头一个框0›^0"),
        ] {
            let mut book = open(&body, &[("comments", &asked)], AsMarks);
            book.remove(gone);
            book.merge(0);
            let built = export(&book, options);
            assert_eq!(framed_words(&built, View::Accept), [words, words]);
            if options == HIDDEN {
                assert_eq!(lost(&built), [left]);
            }
            let mut book = open(&body, &[("comments", &asked)], IntoText);
            book.remove(gone);
            book.merge(0);
            let Err(Failed::Blocked(blocked)) = book.build(options) else {
                panic!("分不清的两个框，悄悄选了一个");
            };
            assert_eq!(blocked.why, BlockedWhy::Stranger);
        }
    }
}

/// 公式也一样，哪一段的公式跟哪一段的字走。
#[test]
fn the_formula_that_was_merged_in_is_not_the_deleted_one() {
    let body = [
        plain("甲段的字"),
        para(&(formula("x+1") + &run("乙段的话"))),
        para(&(run("丙段") + &formula("y+2") + &run("的句"))),
        plain("丁段收尾"),
    ];
    for options in ALL {
        let mut book = open(&body, &[], IntoText);
        book.remove(1);
        book.merge(0);
        let built = export(&book, options);
        let wanted = ["甲段的字丙段{y+2}的句", "丁段收尾"];
        assert_eq!(named(&built, View::Accept), wanted);
        if options == SHOWN {
            let wanted = ["甲段的字", "{x+1}乙段的话", "丙段{y+2}的句", "丁段收尾"];
            assert_eq!(named(&built, View::Reject), wanted);
        }
    }
}

/// 单独成段的两个公式或两处图，删了一个，剩下的一个并进前一段：从稿子里看不出剩下的是哪一个。
fn halved([one, two]: &[String; 2]) -> Book {
    let body = [plain("由此得到"), para(one), para(two), plain("证毕。")];
    let mut book = open(&body, &[], IntoText);
    book.remove(1);
    book.merge(0);
    book
}

/// 分不清的不猜：拦下来，说出在哪一段、怎么办。撤销合并就能导出，留下的是对的那一个。
#[test]
fn a_formula_nobody_can_tell_is_refused() {
    // 两个不同的公式；同一张图用了两处，大小不同。
    for two in [["x+1", "y+2"].map(formula), [300, 100].map(sized)] {
        let book = halved(&two);
        for options in ALL {
            let Err(Failed::Blocked(blocked)) = book.build(options) else {
                panic!("分不清的两个，悄悄选了一个");
            };
            let Blocked { why, paragraph, .. } = &blocked;
            assert_eq!(*why, BlockedWhy::Stranger);
            assert_eq!(*paragraph, Some(book.paragraphs[0].id));
            assert!(blocked.message().contains("分不清是哪一个"));
            assert!(blocked.detail.contains("分不清"));
        }
    }
    // 一模一样的两个，留哪个都对。
    let same = [(formula("x+1"), "{x+1}"), (sized(300), "[rI7×300]")];
    for (one, name) in same {
        for options in ALL {
            let built = export(&halved(&[one.clone(), one.clone()]), options);
            assert_eq!(named(&built, View::Accept)[0], format!("由此得到{name}"));
        }
    }
    // 并进来以前。
    let mut book = open(
        &[
            plain("由此得到"),
            para(&formula("x+1")),
            para(&formula("y+2")),
            plain("证毕。"),
        ],
        &[],
        IntoText,
    );
    book.remove(1);
    for options in ALL {
        assert_eq!(named(&export(&book, options), View::Accept)[1], "{y+2}");
    }
}

/// 中间一段挪到了前头，再连并两次：头一段后面接上一段字，再接上单独成段的那一样东西。
fn gathered(book: &mut Book) {
    book.shift(0, 1);
    book.merge(1);
    book.merge(1);
}

const DERIVED: [&str; 4] = [
    "由上面两式相减，移项以后得到",
    "远处传来几声犬吠",
    "再把两边同时除以质量，就得到",
    "孩子们沿堤岸奔跑",
];

/// 并进来的那段字分得出先后：它前面的是头一段自己的，后面的是跟着它来的。
#[test]
fn formulas_do_not_swap_when_the_words_between_them_were_merged_in() {
    let [first, away, words, last] = DERIVED;
    for head in [String::new(), run("已知") + &formula("a") + &run("，")] {
        let body = [
            para(&(head.clone() + &run(first) + &formula("x+1"))),
            plain(away),
            plain(words),
            para(&formula("y+2")),
            plain(last),
        ];
        let head = if head.is_empty() { "" } else { "已知{a}，" };
        for options in ALL {
            let mut book = open(&body, &[], IntoText);
            gathered(&mut book);
            let built = export(&book, options);
            let joined = format!("{head}{first}{{x+1}}{words}{{y+2}}");
            assert_eq!(named(&built, View::Accept), [away, &joined, last]);
            if options == SHOWN {
                let first = format!("{head}{first}{{x+1}}");
                let wanted = [&first, away, words, "{y+2}", last];
                assert_eq!(named(&built, View::Reject), wanted);
            }
        }
    }
}

/// 带批注的框也一样，回复写在它回的那一条旁边。
#[test]
fn boxes_do_not_swap_when_the_words_between_them_were_merged_in() {
    let [first, away, words, last] = DERIVED;
    let body = [
        para(&(run(first) + &noted_frame(0, "头一个框"))),
        plain(away),
        plain(words),
        para(&noted_frame(1, "后一个框")),
        plain(last),
    ];
    let asked = comments(&[(0, "甲", "头一个？"), (1, "乙", "后一个？")]);
    for choice in [AsMarks, IntoText] {
        for options in ALL {
            let mut book = open(&body, &[("comments", &asked)], choice);
            gathered(&mut book);
            let answered = options.comments && !book.marks.is_empty();
            if answered {
                let mut marks = book.marks.iter();
                let mark = marks.position(|one| one.body.as_deref() == Some("后一个？"));
                answer(&mut book, mark.unwrap(), "是后一个。");
            }
            let built = export(&book, options);
            let mut all = framed_words(&built, View::Accept);
            all.dedup();
            let wanted: &[&str] = match (options.comments, answered) {
                (false, _) => &["头一个框", "后一个框"],
                (_, false) => &["‹0头一个框0›^0", "‹1后一个框1›^1"],
                _ => &["‹0头一个框0›^0", "‹1‹新1后一个框1›新1›^1^新1"],
            };
            assert_eq!(all, wanted, "{choice:?} {options:?}");
            assert!(lost(&built).is_empty());
        }
    }
}

/// 每段多少字随机，挪开一段、连并两次：两样长得一样的东西，先后都不对调，也不拦。
#[test]
fn any_lengths_keep_two_of_a_kind_in_order() {
    for seed in 0..60 {
        let mut dice = Dice::new(seed);
        let mut words = || {
            let count = 3 + dice.under(28);
            dice.words(count)
        };
        let [first, away, between, last] = [(); 4].map(|()| words());
        let body = |one: &str, two: &str| {
            [
                para(&(run(&first) + one)),
                plain(&away),
                plain(&between),
                para(two),
                plain(&last),
            ]
        };
        let asked = comments(&[(0, "甲", "头一个？"), (1, "乙", "后一个？")]);
        let sums = body(&formula("x+1"), &formula("y+2"));
        let frames = body(&noted_frame(0, "头一个框"), &noted_frame(1, "后一个框"));
        for options in ALL {
            let mut book = open(&sums, &[], IntoText);
            gathered(&mut book);
            let joined = format!("{first}{{x+1}}{between}{{y+2}}");
            let built = export(&book, options);
            let wanted = [&*away, &*joined, &*last];
            assert_eq!(named(&built, View::Accept), wanted, "种子 {seed}");

            let choice = [AsMarks, IntoText][seed as usize % 2];
            let mut book = open(&frames, &[("comments", &asked)], choice);
            gathered(&mut book);
            let built = export(&book, options);
            let mut all = framed_words(&built, View::Accept);
            all.dedup();
            let wanted = match options.comments {
                true => ["‹0头一个框0›^0", "‹1后一个框1›^1"],
                false => ["头一个框", "后一个框"],
            };
            assert_eq!(all, wanted, "种子 {seed} {options:?}");
        }
    }
}

/// 这几条脚注一个字也没有。
fn wordless(ids: std::ops::Range<u32>) -> String {
    let mark = para("<w:r><w:footnoteRef/></w:r>");
    let one = |id| format!("<w:footnote w:id=\"{id}\">{mark}</w:footnote>");
    ids.map(one).collect()
}

/// 编辑没碰过的一段，里面的公式还是它自己的。那一段里有一条没有字的脚注，稿件里看不见，也一样：
/// 别处贴了同样的字、又并了一个公式进去，不把两个对调，也不拦。
#[test]
fn an_untouched_paragraph_keeps_its_formula_beside_a_wordless_note() {
    let (words, bark) = ("孩子们沿堤岸奔跑", "远处传来几声犬吠");
    let [one, two] = ["x+1", "x+2"].map(formula);
    type Change = fn(&mut Book);
    let cases: [(Vec<String>, Change, &[&str]); 4] = [
        // 贴上同样的字，再和单独一行的公式并起来。
        (
            vec![para(&one), para(&(two.clone() + &run(words) + &note(2)))],
            |book| {
                book.insert(0, "孩子们沿堤岸奔跑");
                book.merge(0);
            },
            &["孩子们沿堤岸奔跑{x+1}", "{x+2}孩子们沿堤岸奔跑[2]"],
        ),
        // 抄一份带图的，贴到最前，再并起来。
        (
            vec![
                para(&one),
                para(
                    &[
                        two.clone(),
                        run("孩子们沿"),
                        image(7),
                        note(2),
                        run("堤岸奔跑"),
                    ]
                    .concat(),
                ),
            ],
            |book| {
                paste(book, 1, 0);
                book.merge(0);
            },
            &[
                "孩子们沿[rI7]堤岸奔跑{x+1}",
                "{x+2}孩子们沿[rI7][2]堤岸奔跑",
            ],
        ),
        // 抄的是前面一段，贴在旁边，并进单独一行的公式。
        (
            vec![
                para(&(run(bark) + &image(7))),
                para(&one),
                para(&(two.clone() + &run(words) + &note(2))),
            ],
            |book| {
                paste(book, 0, 1);
                book.merge(1);
            },
            &[
                "远处传来几声犬吠[rI7]",
                "远处传来几声犬吠[rI7]{x+1}",
                "{x+2}孩子们沿堤岸奔跑[2]",
            ],
        ),
        // 没有字的注不止一条，散在几处。
        (
            vec![
                para(&(run(bark) + &note(2) + &image(7) + &note(3))),
                para(&one),
                para(&(note(4) + &two + &run(words) + &note(5))),
            ],
            |book| {
                paste(book, 0, 1);
                book.merge(1);
            },
            &[
                "远处传来几声犬吠[2][rI7][3]",
                "远处传来几声犬吠[rI7]{x+1}",
                "[4]{x+2}孩子们沿堤岸奔跑[5]",
            ],
        ),
    ];
    let notes = wordless(2..6);
    for (nth, (body, change, wanted)) in cases.iter().enumerate() {
        let body = [&body[..], &[plain("末段。")]].concat();
        for choice in [AsMarks, IntoText] {
            for options in ALL {
                let mut book = open(&body, &[("footnotes", &notes)], choice);
                change(&mut book);
                let built = export(&book, options);
                let wanted = [wanted, &["末段。"][..]].concat();
                assert_eq!(
                    named(&built, View::Accept),
                    wanted,
                    "{nth} {choice:?} {options:?}"
                );
                assert!(lost(&built).is_empty());
                if options == SHOWN {
                    let original = reader::laid(&book.original, View::Reject);
                    assert_eq!(named(&built, View::Reject), original, "{nth}");
                }
            }
        }
    }
}

/// 同一张图，写着多宽。
fn sized(wide: u32) -> String {
    image(7).replace(
        "<w:drawing>",
        &format!(
            "<w:drawing><wp:extent xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" \
             cx=\"{wide}\" cy=\"9\"/>"
        ),
    )
}

/// 光标停在后一段的开头，按退格并进前一段，再按回车拆开。
fn back_and_enter(book: &mut Book, at: usize) {
    let size = Book::units(&book.paragraphs[at].text);
    join(book, at);
    split(book, at, size, true);
}

/// 只改了几个键，认得出来的不拦，也不对调：两处的图大小不同，两个公式不同。
#[test]
fn a_key_or_two_swaps_neither_pictures_nor_formulas() {
    let river = "河水比往年涨得更高，巷子尽头亮着一盏灯。";
    let elder = "老人慢慢抬起头来，窗外的梧桐落尽了叶。";
    let [big, small] = [300, 100].map(sized);
    let [one, two] = ["x+1", "y+2"].map(formula);
    let flood = para(&(run("河水比往年涨得更高") + &big + &run("，巷子尽头亮着一盏灯。")));
    let flooded = "河水比往年涨得更高[rI7×300]，巷子尽头亮着一盏灯。";
    type Change = fn(&mut Book);
    let cases: [(Vec<String>, Change, Vec<String>); 5] = [
        // 退格，把单独一行的小图并进后一段。
        (
            vec![flood.clone(), para(&small), plain(elder)],
            |book| join(book, 1),
            vec![flooded.into(), format!("[rI7×100]{elder}")],
        ),
        // 退格再回车，稿子和原来一模一样，只有后一段换了号。大图在前面，在后面。
        (
            vec![flood, para(&small), plain(elder)],
            |book| back_and_enter(book, 0),
            vec![flooded.into(), "[rI7×100]".into(), elder.into()],
        ),
        (
            vec![plain(river), para(&small), para(&(run(elder) + &big))],
            |book| back_and_enter(book, 0),
            vec![
                river.into(),
                "[rI7×100]".into(),
                format!("{elder}[rI7×300]"),
            ],
        ),
        // 只有空格的一段里两个公式，从中间拆开。
        (
            vec![para(&(run("　") + &one + &run("　") + &two)), plain(elder)],
            |book| _ = split(book, 0, 1, false),
            vec!["　{x+1}".into(), "　{y+2}".into(), elder.into()],
        ),
        // 框并进后一段；把那一段的字抄成新的一段，再和公式打头的一段并起来。
        (
            vec![
                para(&(one.clone() + &run("好起"))),
                para(&frame(&plain("框里的话。"))),
                para(&(run(river) + &two)),
            ],
            |book| {
                join(book, 1);
                book.insert(0, "河水比往年涨得更高，巷子尽头亮着一盏灯。");
                join(book, 0);
            },
            vec![
                format!("{river}{{x+1}}好起"),
                format!("[图形]{river}{{y+2}}"),
            ],
        ),
    ];
    for (nth, (body, change, wanted)) in cases.iter().enumerate() {
        for choice in [AsMarks, IntoText] {
            for options in ALL {
                let mut book = open(body, &[], choice);
                change(&mut book);
                let built = export(&book, options);
                let found = named(&built, View::Accept);
                assert_eq!(found, *wanted, "{nth} {choice:?} {options:?}");
                assert!(lost(&built).is_empty() && built.left_out.is_empty());
                if options == SHOWN {
                    let original = reader::laid(&book.original, View::Reject);
                    assert_eq!(named(&built, View::Reject), original, "{nth}");
                }
            }
        }
    }
}

/// 长得一样的一大一小：同一张图用了两处，两个公式，两个文本框。各是怎么写的，读出来叫什么。
fn pairs() -> [[(String, &'static str); 2]; 3] {
    [
        [(sized(300), "[rI7×300]"), (sized(100), "[rI7×100]")],
        [(formula("x+1"), "{x+1}"), (formula("y+2"), "{y+2}")],
        [
            (frame(&plain("大框")), "【大框】"),
            (frame(&plain("小框")), "【小框】"),
        ],
    ]
}

/// 正文每一段，框写成里面的字。
fn told(built: &Built, view: View) -> Vec<String> {
    // 两种写法各有一份。
    let mut words = framed_words(built, view).into_iter().step_by(2);
    let mut all = named(built, view);
    for one in &mut all {
        while one.contains("[图形]") {
            *one = one.replacen("[图形]", &format!("【{}】", words.next().unwrap()), 1);
        }
    }
    all
}

/// 照着改一遍，导出来是不是 `wanted`；不记的都没有，不接受还是原件。
fn exports(body: &[String], change: &dyn Fn(&mut Book), wanted: &[String]) {
    for choice in [AsMarks, IntoText] {
        for options in ALL {
            let mut book = open(body, &[], choice);
            change(&mut book);
            let built = export(&book, options);
            assert_eq!(told(&built, View::Accept), wanted, "{choice:?} {options:?}");
            assert!(lost(&built).is_empty() && built.left_out.is_empty());
            if options == SHOWN {
                let original = reader::laid(&book.original, View::Reject);
                assert_eq!(named(&built, View::Reject), original);
            }
        }
    }
}

/// 照着改一遍，每一种都拦下，说出是第几段、分不清是哪一个。
fn refuses(body: &[String], change: &dyn Fn(&mut Book), at: usize) {
    for choice in [AsMarks, IntoText] {
        for options in ALL {
            let mut book = open(body, &[], choice);
            change(&mut book);
            let Err(Failed::Blocked(blocked)) = book.build(options) else {
                panic!("{choice:?} {options:?} 分不清的，悄悄选了一个");
            };
            assert_eq!(blocked.why, BlockedWhy::Stranger);
            assert_eq!(blocked.paragraph, Some(book.paragraphs[at].id));
            assert!(blocked.message().contains("分不清是哪一个"));
        }
    }
}

/// 一段里剪下一截，不管几个字，贴到这一段的别处，或者就贴回原处：图、公式、文本框都没有动，
/// 不对调，也不拦。
#[test]
fn a_stretch_cut_and_pasted_swaps_nothing() {
    let river = "河水比往年涨得更高，巷子尽头亮着一盏灯。";
    for [one, two] in pairs() {
        let seen = one.1.starts_with("[rI");
        for words in ["由此可以得到的结果是", "由此可以得到", "由此可以得", river]
        {
            let size = Book::units(words);
            for (front, rear) in [("", ""), ("设有", "成立。")] {
                let from = Book::units(front);
                let inner = run(front) + &one.0 + &run(words) + &two.0 + &run(rear);
                let body = [plain(river), para(&inner), plain("证毕。")];
                // 从两样东西中间剪下来，贴在它们后面、前面、段首、段末。
                let last = from + Book::units(rear);
                for (place, before) in [(from, false), (from, true), (0, false), (last, false)] {
                    let mark = format!("{}{}", one.1, two.1);
                    let mut left = format!("{front}{mark}{rear}");
                    let byte = match place {
                        0 if from > 0 => 0,
                        _ if place > from => left.len(),
                        _ if before && seen => front.len(),
                        _ => front.len() + mark.len(),
                    };
                    left.insert_str(byte, words);
                    exports(
                        &body,
                        &|book| {
                            book.change(1, from, from + size, "");
                            write(book, 1, place, words, before);
                        },
                        &[river.into(), left, "证毕。".into()],
                    );
                }
            }
        }
    }
}

/// 图、公式、文本框掺在一段里，在图前面打字：图挪到字后面，公式和框不动，谁也不换成别的段里的。
/// 旁边带着同样东西的一段，在的时候一样，先删掉、后删掉也一样。
#[test]
fn words_typed_before_mixed_pictures_and_formulas_swap_nothing() {
    let [[big, small], [one, two], [first, second]] = &pairs();
    // 这一段里的，后一段里的，打字以后这一段是什么。
    type Pieces<'a> = &'a [&'a (String, &'static str)];
    let cases: [(Pieces<'_>, Pieces<'_>, &str); 5] = [
        (&[big, one, small], &[two], "{x+1}图示[rI7×300][rI7×100]"),
        (
            &[big, first, small],
            &[second],
            "【大框】图示[rI7×300][rI7×100]",
        ),
        (
            &[one, big, two, small],
            &[second],
            "{x+1}{y+2}图示[rI7×300][rI7×100]",
        ),
        (
            &[big, first, one],
            &[small, two],
            "【大框】{x+1}图示[rI7×300]",
        ),
        (
            &[big, first, one],
            &[small, second],
            "【大框】{x+1}图示[rI7×300]",
        ),
    ];
    let river = "河水比往年涨得更高。";
    for (mine, other, wanted) in cases {
        let put = |all: Pieces<'_>| all.iter().map(|one| &*one.0).collect::<String>();
        for words in ["", "，巷子尽头亮着一盏灯。"] {
            let body = [
                plain(river),
                para(&(put(mine) + &run(words))),
                para(&(run("老人") + &put(other))),
                plain("证毕。"),
            ];
            // 后一段不删；先删；后删。
            for gone in [None, Some(true), Some(false)] {
                let change = |book: &mut Book| {
                    if gone == Some(true) {
                        book.remove(2);
                    }
                    write(book, 1, 0, "图示", true);
                    if gone == Some(false) {
                        book.remove(2);
                    }
                };
                let names: String = other.iter().map(|one| one.1).collect();
                let elder = gone.is_none().then(|| format!("老人{names}"));
                let mut whole = vec![river.into(), format!("{wanted}{words}")];
                whole.extend(elder.into_iter().chain(["证毕。".into()]));
                exports(&body, &change, &whole);
            }
        }
    }
}

/// 从一段选到后面一段，一起删掉：留下的是前后两段里的，中间那一段的跟着没了。认得出来的照对的写。
/// 只剩下一个、旁边的字又全删光了的，和“删掉有字的那一段、把单独成段的并过来”留下的一模一样，
/// 说哪一个都是猜：拦下，说出是哪一段。
#[test]
fn a_selection_across_paragraphs_never_brings_back_the_deleted_one() {
    let [front, only, rear] = ["灯塔旧照如下。", "当年的渡口也在这里。", "图一渡口"];
    for [one, two] in pairs() {
        // 单独成段的在中间，前一段的留下来。
        let body = [
            para(&(run("灯塔旧照") + &one.0 + &run("如下。"))),
            para(&two.0),
            plain(only),
        ];
        for from in 1..=4 {
            let kept: String = front.chars().take(from).collect();
            exports(
                &body,
                &|book| select(book, (0, from as u32), (2, 3)),
                &[format!("{kept}{}渡口也在这里。", one.1)],
            );
        }
        refuses(&body, &|book| select(book, (0, 0), (2, 3)), 0);
        // 后一段的留下来。
        let body = [
            plain(front),
            para(&one.0),
            para(&(run("图一") + &two.0 + &run("渡口"))),
        ];
        for to in 0..4 {
            let kept: Vec<char> = rear.chars().collect();
            let mut kept: Vec<String> = kept.iter().map(char::to_string).collect();
            kept.insert(2, two.1.into());
            let gone = to.min(2);
            let left = kept[gone..2].concat() + two.1 + &kept[3.max(to + 1)..].concat();
            exports(
                &body,
                &|book| select(book, (0, 4), (2, to as u32)),
                &[format!("灯塔旧照{left}")],
            );
        }
        refuses(&body, &|book| select(book, (0, 4), (2, 4)), 0);
    }
}

/// 从前一段选到后面单独成段的一个前面，打字换掉：留下的是后面那一个，中间那段里的跟着没了。换上的字
/// 和删掉的一样，看着就像中间那段还在，拦下。
#[test]
fn typing_over_a_selection_never_brings_back_the_deleted_one() {
    let (long, short) = ("由此得到下面的结果。", "上文说过");
    for [one, two] in pairs() {
        let body = |front: &str, words: [&str; 2], last: &str| {
            [
                plain(front),
                para(&(run(words[0]) + &one.0 + &run(words[1]))),
                para(&two.0),
                plain(last),
            ]
        };
        let longer = body(long, ["移项，得", "，等式成立。"], "证毕。");
        let shorter = body(short, ["移项得", "成立"], "证毕");
        for (body, last, front, from, new) in [
            (&longer, "证毕。", long, 0, "于是"),
            (&longer, "证毕。", long, 0, "根据题意"),
            (&longer, "证毕。", long, 4, "于是"),
            (&shorter, "证毕", short, 0, "换"),
            (&shorter, "证毕", short, 4, "换"),
        ] {
            let kept: String = front.chars().take(from).collect();
            exports(
                body,
                &|book| type_over(book, (0, from as u32), (2, 0), new),
                &[format!("{kept}{new}{}", two.1), last.into()],
            );
        }
        let ending = body(long, ["移项，得", ""], "证毕。");
        for (body, from, new) in [
            (&longer, 0, "移项，得"),
            (&shorter, 0, "移项得"),
            // 接在前一段后面打的，和把中间那段并过来、再删掉后面那一个，一模一样。
            (&ending, 10, "移项，得"),
        ] {
            refuses(body, &|book| type_over(book, (0, from), (2, 0), new), 0);
        }
    }
}

/// 在后一段的图后面按回车，再从书的开头选到后半截前面删掉：后一段的跟着它前半截没了，留下的是前一段的。
/// 前面还有别的段的，也可能是删了前一段、又把后一段拆开，拦下。
#[test]
fn a_selection_up_to_a_split_never_brings_back_the_deleted_one() {
    for [one, two] in pairs() {
        let body = [
            plain("雾散了。"),
            para(&(run("灯塔旧照") + &one.0 + &run("拍于那一年。"))),
            para(&(run("当年的渡口") + &two.0 + &run("也在这里。"))),
            plain("老人慢慢抬起头来。"),
        ];
        let change = |at: usize| {
            move |book: &mut Book| {
                split(book, at + 1, 5, false);
                select(book, (at, 0), (at + 2, 0));
            }
        };
        let left = format!("{}也在这里。", one.1);
        exports(&body[1..], &change(0), &[left, "老人慢慢抬起头来。".into()]);
        refuses(&body, &change(1), 1);
    }
}

/// 连着几段的字分两回都删掉，只剩图、公式、文本框的，照原来的先后排。
#[test]
fn a_row_left_without_a_word_is_written_in_order() {
    let kinds: [fn(usize) -> (String, String); 3] = [
        |nth| (sized(100 + nth as u32), format!("[rI7×{}]", 100 + nth)),
        |nth| (formula(&format!("x+{nth}")), format!("{{x+{nth}}}")),
        |nth| (frame(&plain(&format!("框{nth}"))), format!("【框{nth}】")),
    ];
    for kind in kinds {
        let mut all = 0..9;
        let mut line = |words: &[&str]| {
            let (first, others) = words.split_first().unwrap();
            let others = others.iter();
            let others = others.map(|words| kind(all.next().unwrap()).0 + &run(words));
            para(&(run(first) + &others.collect::<String>()))
        };
        let body = [
            plain("上文。"),
            line(&["在区间上", "同理可证", "移项", "即可知", "所以"]),
            line(&["", ""]),
            line(&["", "是常数", "，则", "递增", "成立"]),
            plain("证毕。"),
        ];
        let row: String = (0..9).map(|nth| kind(nth).1).collect();
        let wanted = ["上文。".into(), row, "证毕。".into()];
        let last = Book::units("是常数，则递增成立");
        let change = |book: &mut Book| {
            select(book, (1, 0), (2, 0));
            select(book, (1, 0), (2, last));
        };
        exports(&body, &change, &wanted);
    }
}

/// 带批注的框也一样：批注和编辑的回复都跟着自己的框。
#[test]
fn an_untouched_paragraph_keeps_its_box_beside_a_wordless_note() {
    let words = "孩子们沿堤岸奔跑";
    let body = [
        para(&noted_frame(0, "头一个框")),
        para(&(noted_frame(1, "后一个框") + &run(words) + &note(2))),
        plain("末段。"),
    ];
    let asked = comments(&[(0, "甲", "头一个？"), (1, "乙", "后一个？")]);
    let notes = wordless(2..3);
    let parts = [("comments", &*asked), ("footnotes", &*notes)];
    for choice in [AsMarks, IntoText] {
        for options in ALL {
            let mut book = open(&body, &parts, choice);
            book.insert(0, words);
            book.merge(0);
            let mut replies = Vec::new();
            for at in 0..book.marks.len() {
                let first = book.marks[at].body.as_deref() == Some("头一个？");
                answer(
                    &mut book,
                    at,
                    if first {
                        "回头一个"
                    } else {
                        "回后一个"
                    },
                );
                replies.push(first);
            }
            let built = export(&book, options);
            let one = |first: bool, id: u32, words: &str| match options.comments {
                false => words.to_string(),
                true => match replies.iter().position(|one| *one == first) {
                    None => format!("‹{id}{words}{id}›^{id}"),
                    Some(nth) => {
                        let new = nth + 1;
                        format!("‹{id}‹新{new}{words}{id}›新{new}›^{id}^新{new}")
                    }
                },
            };
            let [one, two] = [one(true, 0, "头一个框"), one(false, 1, "后一个框")];
            let found = framed_words(&built, View::Accept);
            assert_eq!(found, [&*one, &one, &two, &two], "{choice:?} {options:?}");
            assert_eq!(
                named(&built, View::Accept)[..2],
                ["孩子们沿堤岸奔跑[图形]", "[图形]孩子们沿堤岸奔跑[2]"],
                "{choice:?} {options:?}"
            );
            assert!(lost(&built).is_empty());
        }
    }
}

/// 随机拼的一段：两样长得一样的东西里的哪一样，图，字，没有字的脚注。
enum Piece {
    Alike(usize),
    Image(u32),
    Words(String),
    Blank(u32),
}

/// 随机改几步：抄一份贴在旁边再并起来的最多。
fn shuffle(book: &mut Book, dice: &mut Dice) {
    for _ in 0..1 + dice.under(3) {
        let count = book.paragraphs.len();
        let at = dice.under(count);
        let size = Book::units(&book.paragraphs[at].text);
        match dice.under(9) {
            0..=3 => {
                let to = dice.under(count + 1);
                paste(book, at, to);
                if to < count && dice.under(3) > 0 {
                    book.merge(to);
                }
            }
            4 if at + 1 < count => book.merge(at),
            5 => book.shift(at, dice.under(count)),
            6 if size > 2 => _ = book.cut(at, 1 + dice.under(size as usize - 1) as u32),
            7 if count > 2 => book.remove(at),
            _ => {
                let start = dice.under(size as usize + 1) as u32;
                let end = (start + dice.under(3) as u32).min(size);
                let new = dice.words(2);
                book.change(at, start, end, &new);
            }
        }
    }
}

/// 没有字的脚注编辑看不见，有没有它，别的都该导得一样：长得一样的公式、带批注的框还是那几个，
/// 导不出来的也还是那几份。没碰过的段，里面的东西一定是它自己的。
#[test]
fn a_wordless_note_changes_nothing_else() {
    let mut kept = 0;
    for seed in 0..200 {
        let mut dice = Dice::new(seed);
        let framed = dice.under(2) == 0;
        let (mut alike, mut other) = (0, 1);
        let paragraphs: Vec<Vec<Piece>> = (0..3 + dice.under(3))
            .map(|_| {
                let mut all = Vec::new();
                for _ in 0..1 + dice.under(3) {
                    other += 1;
                    all.push(match dice.under(4) {
                        0 | 1 => {
                            alike += 1;
                            Piece::Alike(alike - 1)
                        }
                        2 => Piece::Image(other),
                        _ => {
                            let count = 2 + dice.under(9);
                            Piece::Words(dice.words(count))
                        }
                    });
                }
                if all.iter().any(|one| matches!(one, Piece::Words(_))) {
                    other += 1;
                    all.insert(dice.under(all.len() + 1), Piece::Blank(other));
                }
                all
            })
            .collect();
        let body = |blank: bool| -> Vec<String> {
            let piece = |one: &Piece| match one {
                Piece::Alike(nth) if framed => noted_frame(*nth as u32, &format!("第{nth}框")),
                Piece::Alike(nth) => formula(&format!("x+{nth}")),
                Piece::Image(id) => image(*id),
                Piece::Words(words) => run(words),
                Piece::Blank(id) if blank => note(*id),
                Piece::Blank(_) => String::new(),
            };
            let one = |all: &Vec<Piece>| para(&all.iter().map(piece).collect::<String>());
            paragraphs.iter().map(one).collect()
        };
        let asked: Vec<(u32, &str, &str)> = match framed {
            true => (0..alike).map(|id| (id as u32, "甲", "哪里？")).collect(),
            false => Vec::new(),
        };
        let (asked, notes) = (comments(&asked), wordless(2..other + 1));
        let choice = [AsMarks, IntoText][dice.under(2)];
        let steps = dice.under(1 << 30) as u64;
        let [with, without] = [true, false].map(|blank| {
            let parts = [("comments", &*asked), ("footnotes", &*notes)];
            let parts = if blank { &parts[..] } else { &parts[..1] };
            let mut book = open(&body(blank), parts, choice);
            let alikes = |one: &ai7_docx::export::Paragraph| {
                let all = one.anchors.iter();
                all.filter(|one| matches!(one.what, Anchored::Other { .. }))
                    .count()
            };
            let mut nth = 0..;
            let opened: HashMap<_, _> = book
                .paragraphs
                .iter()
                .map(|one| {
                    let mine: Vec<usize> = nth.by_ref().take(alikes(one)).collect();
                    (one.id, (one.clone(), mine))
                })
                .collect();
            shuffle(&mut book, &mut Dice::new(steps));
            // 现稿里的每一样，没碰过的段里的说得出是第几个。
            let mine = book.paragraphs.iter().flat_map(|one| {
                let old = opened.get(&one.id).filter(|old| old.0 == *one);
                match old {
                    Some((_, mine)) => mine.iter().copied().map(Some).collect(),
                    None => vec![None; alikes(one)],
                }
            });
            let mine: Vec<Option<usize>> = mine.collect();
            ALL.map(|options| {
                let built = match book.build(options) {
                    Ok(built) => built,
                    Err(Failed::Blocked(blocked)) => return Err(blocked.detail),
                    Err(other) => panic!("种子 {seed}：{other:?}"),
                };
                reader::sound(&built.bytes);
                reader::lawful(&built.bytes);
                let found: Vec<String> = match framed {
                    true => {
                        let all = framed_words(&built, View::Accept).into_iter();
                        all.step_by(2).collect()
                    }
                    false => {
                        let body = reader::parse(part(&built, BODY).as_bytes());
                        let all = reader::lines(&body, View::Accept).into_iter();
                        let all = all.flat_map(|one| one.things).map(|one| one.1);
                        all.filter(|one| one.starts_with('{')).collect()
                    }
                };
                assert_eq!(found.len(), mine.len(), "种子 {seed} {options:?}");
                for (found, nth) in found.iter().zip(&mine) {
                    let Some(nth) = nth else { continue };
                    let wanted = match (framed, options.comments) {
                        (true, true) => format!("‹{nth}第{nth}框{nth}›^{nth}"),
                        (true, false) => format!("第{nth}框"),
                        (false, _) => format!("{{x+{nth}}}"),
                    };
                    assert_eq!(*found, wanted, "种子 {seed} {blank} {choice:?} {options:?}");
                }
                // 只差没有字的注的注号。
                let mut lines = named(&built, View::Accept);
                for line in &mut lines {
                    for id in 0..other + 9 {
                        *line = line.replace(&format!("[{id}]"), "");
                    }
                }
                lines.retain(|one| !one.is_empty());
                Ok((found, lines))
            })
        });
        assert_eq!(with, without, "种子 {seed} {choice:?}");
        kept += with.iter().filter(|one| one.is_ok()).count();
    }
    // 拦下的都是真分不清的，占不了多少。
    assert!(kept * 10 >= 200 * ALL.len() * 9, "只导出了 {kept} 份");
}
