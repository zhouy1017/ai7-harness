//! 注号、图和批注写出去以后落在哪几个字旁边；导不了的时候说不说得清是哪一段。

use std::time::{Duration, Instant};

use ai7_docx::{
    export::{BlockedWhy, Built, ExportOptions, Failed, Reply},
    import::RevisionChoice::{self, AsMarks, IntoText},
};
use ai7_protocol::ops::{manuscript::Part, marks::MarkState};

use super::{
    AT, Book,
    book::OFFSET,
    make::{bold, docx, para, plain, run},
    reader::{self, View, laid},
};

pub(super) const BODY: &str = "word/document.xml";
pub(super) const SHOWN: ExportOptions = ExportOptions {
    suggestions: true,
    comments: true,
    notes: false,
    show_edits: true,
};
pub(super) const HIDDEN: ExportOptions = ExportOptions {
    show_edits: false,
    ..SHOWN
};
pub(super) const ALL: [ExportOptions; 3] = [SHOWN, HIDDEN, ExportOptions::CLEAN];
const DATE: &str = "w:date=\"2026-01-01T00:00:00Z\"";
const MATH: &str = "xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\"";

pub(super) fn by(name: &str) -> String {
    format!("w:author=\"{name}\" {DATE}")
}

pub(super) fn ins(id: u32, name: &str, inner: &str) -> String {
    format!("<w:ins w:id=\"{id}\" {}>{inner}</w:ins>", by(name))
}

pub(super) fn del(id: u32, name: &str, text: &str) -> String {
    let text = format!("<w:r><w:delText>{text}</w:delText></w:r>");
    format!("<w:del w:id=\"{id}\" {}>{text}</w:del>", by(name))
}

pub(super) fn note(id: u32) -> String {
    format!("<w:r><w:footnoteReference w:id=\"{id}\"/></w:r>")
}

pub(super) fn image(id: u32) -> String {
    format!(
        "<w:r><w:drawing><a:blip xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" r:embed=\"rI{id}\"/></w:drawing></w:r>"
    )
}

pub(super) fn formula(text: &str) -> String {
    format!("<m:oMath {MATH}><m:r><m:t>{text}</m:t></m:r></m:oMath>")
}

/// 圈着这些字的一条批注。
pub(super) fn noted(id: u32, inner: &str) -> String {
    format!(
        "<w:commentRangeStart w:id=\"{id}\"/>{inner}<w:commentRangeEnd w:id=\"{id}\"/>\
         <w:r><w:commentReference w:id=\"{id}\"/></w:r>"
    )
}

pub(super) fn comments(all: &[(u32, &str, &str)]) -> String {
    let one = |(id, name, text): &(u32, &str, &str)| {
        let body = plain(text);
        format!("<w:comment w:id=\"{id}\" {}>{body}</w:comment>", by(name))
    };
    all.iter().map(one).collect()
}

pub(super) fn footnotes(ids: &[u32]) -> String {
    let one = |id: &u32| {
        let text = plain(&format!("注{id}。"));
        format!("<w:footnote w:id=\"{id}\">{text}</w:footnote>")
    };
    ids.iter().map(one).collect()
}

pub(super) fn open(body: &[String], parts: &[(&str, &str)], choice: RevisionChoice) -> Book {
    Book::open(docx(&body.concat(), parts), choice)
}

pub(super) fn export(book: &Book, options: ExportOptions) -> Built {
    let built = book.export(options);
    reader::sound(&built.bytes);
    reader::lawful(&built.bytes);
    built
}

pub(super) fn part(built: &Built, name: &str) -> String {
    let content = reader::unzip(&built.bytes).remove(name);
    String::from_utf8(content.unwrap_or_default()).unwrap()
}

/// 排成的字，这次新写的批注照账里的先后叫 `新1`、`新2`。
pub(super) fn named(built: &Built, view: View) -> Vec<String> {
    let mut all = laid(&built.bytes, view);
    let new = built.ledger.iter().filter_map(|one| one.comment.as_ref());
    for (nth, one) in new.enumerate() {
        for line in &mut all {
            *line = line.replace(&one.number.to_string(), &format!("新{}", nth + 1));
        }
    }
    all
}

/// 批注全文到号。
pub(super) fn number(built: &Built, text: &str) -> Vec<String> {
    let part = reader::parse(part(built, "word/comments.xml").as_bytes());
    let mine = part.kids.iter().filter(|one| {
        let all = one.every("w:t");
        all.iter().any(|one| one.text.starts_with(text))
    });
    mine.map(|one| one.attr("w:id").unwrap().to_string())
        .collect()
}

#[test]
fn a_note_or_image_inside_an_author_revision_still_makes_a_clean_copy() {
    let body = [para(&format!(
        "{}<w:del w:id=\"1\" {who}><w:r><w:delText>旧</w:delText></w:r>{}</w:del>\
         <w:ins w:id=\"2\" {who}>{}{}{}</w:ins>{}",
        run("灯塔"),
        note(2),
        run("新"),
        note(3),
        image(9),
        run("。"),
        who = by("甲"),
    ))];
    let notes = footnotes(&[2, 3]);
    let parts = [("footnotes", &*notes)];
    let book = open(&body, &parts, IntoText);
    for options in [HIDDEN, ExportOptions::CLEAN] {
        let built = export(&book, options);
        for view in [View::Accept, View::Reject] {
            assert_eq!(laid(&built.bytes, view), ["灯塔新[3][rI9]。"]);
        }
    }
    // 转为建议：底稿是他改以前的字，注号和图都在稿件里了。
    let book = open(&body, &parts, AsMarks);
    let built = export(&book, ExportOptions::CLEAN);
    for view in [View::Accept, View::Reject] {
        assert_eq!(laid(&built.bytes, view), ["灯塔旧[2][3][rI9]。"]);
    }
    // 处置过以后也导得出。
    for (state, text) in [
        (MarkState::Accepted, "灯塔新[2][3][rI9]。"),
        (MarkState::Rejected, "灯塔旧[2][3][rI9]。"),
    ] {
        let mut book = open(&body, &parts, AsMarks);
        if state == MarkState::Accepted {
            book.replace(0, "旧", "新");
        }
        book.marks[0].state = state;
        let built = export(&book, ExportOptions::CLEAN);
        assert_eq!(laid(&built.bytes, View::Accept), [text]);
    }
}

#[test]
fn author_changes_to_page_setup_numbering_and_formulas_leave_no_trace() {
    let who = by("甲");
    let body = [
        para(&format!(
            "<w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/><w:ins w:id=\"1\" {who}/></w:numPr>\
             <w:sectPr><w:pgSz w:w=\"100\"/><w:sectPrChange w:id=\"2\" {who}><w:sectPr/></w:sectPrChange></w:sectPr></w:pPr>{}",
            run("编了号。")
        )),
        para(&format!(
            "{}<m:oMath {MATH}><m:r><w:ins w:id=\"3\" {who}/><m:t>x</m:t></m:r>\
             <w:ins w:id=\"4\" {who}><m:r><m:t>+1</m:t></m:r></w:ins></m:oMath>",
            run("算式")
        )),
    ];
    for choice in [IntoText, AsMarks] {
        let mut book = open(&body, &[], choice);
        for round in 0..2 {
            let built = export(&book, ExportOptions::CLEAN);
            let written = part(&built, BODY);
            for trace in ["<w:ins ", "Change ", "甲"] {
                assert!(!written.contains(trace), "{choice:?} {round}：{written}");
            }
            assert!(written.contains("<w:numId w:val=\"1\"/>"), "{written}");
            assert!(written.contains("<w:pgSz w:w=\"100\"/>"), "{written}");
            if round == 0 {
                book.replace(0, "编了号", "编过号");
            }
        }
    }
}

#[test]
fn joining_across_a_blank_line_and_deleting_half_keep_the_right_notes() {
    let notes = footnotes(&[2, 3]);
    let parts = [("footnotes", &*notes)];
    let body = [
        plain("灯塔重修过。"),
        "<w:p/>".into(),
        para(&format!(
            "{}{}{}{}",
            run("据县志"),
            note(2),
            run("所载"),
            note(3)
        )),
        plain("末段。"),
    ];
    for options in ALL {
        // 隔着空行并段。
        let mut book = open(&body, &parts, IntoText);
        book.merge(0);
        let built = export(&book, options);
        assert_eq!(
            laid(&built.bytes, View::Accept),
            ["灯塔重修过。据县志[2]所载[3]", "末段。"]
        );
        // 拆段以后删掉带注的那一半。
        let mut book = open(&body, &parts, IntoText);
        let rear = book.split(1, "所载");
        book.remove(rear);
        let built = export(&book, options);
        assert_eq!(
            laid(&built.bytes, View::Accept),
            ["灯塔重修过。", "据县志[2]", "末段。"]
        );
        if options.show_edits {
            let before = laid(&book.original, View::Reject);
            assert_eq!(laid(&built.bytes, View::Reject), before);
        }
    }
    // 三个公式段一个样：删掉中间的，又改了后一段，留下的还是原来那两个。
    let body = ["a", "b", "c"].map(|one| para(&format!("{}{}", run("式"), formula(one))));
    for options in ALL {
        let mut book = open(&body, &[], IntoText);
        book.remove(1);
        book.replace(1, "式", "公式");
        let built = export(&book, options);
        assert_eq!(laid(&built.bytes, View::Accept), ["式{a}", "公式{c}"]);
    }
}

#[test]
fn an_author_comment_goes_with_its_words() {
    let long = "很长的一段，".repeat(20);
    let body = [
        plain("首段。"),
        para(&format!("{}{}", noted(0, &run("雾")), run("很大。"))),
        plain(&long),
        plain("末段。"),
    ];
    let texts = comments(&[(0, "甲", "写具体些。")]);
    let parts = [("comments", &*texts)];
    let noted = "‹0雾0›^0很大。";
    for options in [SHOWN, HIDDEN] {
        for choice in [IntoText, AsMarks] {
            // 挪带批注的段。
            let mut book = open(&body, &parts, choice);
            book.shift(1, 2);
            let built = export(&book, options);
            let wanted = ["首段。", &long, noted, "末段。"];
            assert_eq!(laid(&built.bytes, View::Accept), wanted);
            // 挪它旁边的长段，看上去一样，批注照旧跟着自己的字。
            let mut book = open(&body, &parts, choice);
            book.shift(2, 1);
            let built = export(&book, options);
            assert_eq!(laid(&built.bytes, View::Accept), wanted);
            assert!(built.left_out.is_empty());
            // 挪走又改了字，批着的字还在。
            let mut book = open(&body, &parts, choice);
            book.shift(1, 3);
            book.replace(3, "很大", "不小");
            let built = export(&book, options);
            assert_eq!(laid(&built.bytes, View::Accept)[3], "‹0雾0›^0不小。");
        }
    }
}

#[test]
fn a_note_carried_ahead_of_its_paragraph_does_not_uproot_the_rest() {
    let texts = comments(&[(0, "甲", "写具体些。")]);
    let notes = footnotes(&[2]);
    let parts = [("comments", &*texts), ("footnotes", &*notes)];
    let body = [
        plain("首段。"),
        para(&format!(
            "{}{}{}{}",
            run("这"),
            noted(0, &run("雾")),
            run("很大，灯塔建成以后才好些。此事见县志"),
            note(2)
        )),
        plain("末段。"),
    ];
    // 段末带注号的一句拆出来，挪到本段前头，本段开头又改了字。
    for options in [SHOWN, HIDDEN] {
        for choice in [IntoText, AsMarks] {
            let mut book = open(&body, &parts, choice);
            let rear = book.split(1, "此事见");
            book.shift(rear, 1);
            book.replace(2, "这", "那");
            let built = export(&book, options);
            // 记修订的，旧处的注号还在，新处的另指一条。
            let moved = match options.show_edits {
                true => "此事见县志[3]",
                false => "此事见县志[2]",
            };
            let wanted = [
                "首段。",
                moved,
                "那‹0雾0›^0很大，灯塔建成以后才好些。",
                "末段。",
            ];
            assert_eq!(laid(&built.bytes, View::Accept), wanted);
            let notes = reader::read(&built.bytes, "word/footnotes.xml", View::Accept);
            assert_eq!(notes, ["注2。"]);
        }
    }
}

#[test]
fn of_two_equal_comments_the_deleted_one_goes() {
    let body = [para(&format!(
        "{}{}{}{}",
        noted(0, &run("灯塔")),
        run("建于"),
        noted(1, &run("光绪")),
        run("年间。")
    ))];
    let texts = comments(&[(0, "甲", "核实。"), (1, "甲", "核实。")]);
    let parts = [("comments", &*texts)];
    let mut book = open(&body, &parts, AsMarks);
    book.marks.remove(0);
    // 前面加了字，后一条现在的位置更像前一条原来的。
    book.replace(0, "建于", "重建于");
    for options in [SHOWN, HIDDEN] {
        let built = export(&book, options);
        assert_eq!(
            laid(&built.bytes, View::Accept),
            ["灯塔重建于‹1光绪1›^1年间。"]
        );
    }
    let mut book = open(&body, &parts, AsMarks);
    book.marks.remove(1);
    let built = export(&book, SHOWN);
    assert_eq!(
        laid(&built.bytes, View::Accept),
        ["‹0灯塔0›^0建于光绪年间。"]
    );
    // 只回复后一条：回复圈着后一条的字。
    let mut book = open(&body, &parts, AsMarks);
    book.marks[1].replies.push(Reply {
        id: ai7_protocol::ids::ReplyId::random(),
        author: "编辑".into(),
        body: "核过了。".into(),
        at: AT,
    });
    let built = export(&book, SHOWN);
    assert_eq!(
        named(&built, View::Accept),
        ["‹0灯塔0›^0建于‹1‹新1光绪1›新1›^1^新1年间。"]
    );
}

#[test]
fn neighbouring_revisions_by_two_people_stay_as_they_were() {
    let two = |second: String| {
        para(&format!(
            "{}{}{second}{}",
            run("他说"),
            ins(1, "甲", &run("一二")),
            run("就走了。")
        ))
    };
    for (second, accepted) in [
        (ins(2, "乙", &run("三四")), "他说一二三四就走了。"),
        (del(2, "乙", "完"), "他说一二就走了。"),
    ] {
        let body = [two(second.clone()), plain("末段。")];
        let mut book = open(&body, &[], AsMarks);
        assert_eq!(book.marks.len(), 2);
        let built = export(&book, SHOWN);
        let original = String::from_utf8(reader::unzip(&book.original).remove(BODY).unwrap());
        assert_eq!(part(&built, BODY), original.unwrap());
        assert!(built.left_out.is_empty());
        // 同段别处改了，两个人的照样各是各的。
        book.replace(0, "走了", "走开");
        for options in [SHOWN, HIDDEN] {
            let built = export(&book, options);
            let written = part(&built, BODY);
            assert!(written.contains(&ins(1, "甲", &run("一二"))), "{written}");
            assert!(written.contains(&second), "{written}");
            assert_eq!(
                laid(&built.bytes, View::Accept)[0],
                accepted.replace("走了", "走开")
            );
            assert!(built.left_out.is_empty());
            assert!(!written.contains("comment"));
        }
    }
}

#[test]
fn an_insertion_right_after_a_note_stays_after_it() {
    let notes = footnotes(&[2]);
    let parts = [("footnotes", &*notes)];
    let body = [para(&format!(
        "{}{}{}{}",
        run("灯塔"),
        note(2),
        ins(1, "甲", &run("曾经")),
        run("重修过。")
    ))];
    let mut book = open(&body, &parts, AsMarks);
    book.replace(0, "修过", "建过");
    for options in [SHOWN, HIDDEN] {
        let built = export(&book, options);
        assert_eq!(laid(&built.bytes, View::Accept), ["灯塔[2]曾经重建过。"]);
    }
    // 模型在注号那里的插入建议，和在 AI7 里接受一个样：注号不动，字在后面。
    let body = [para(&format!(
        "{}{}{}",
        run("灯塔"),
        note(2),
        run("重修过。")
    ))];
    let mut book = open(&body, &parts, IntoText);
    let mark = book.suggest(0, "重", "曾经");
    mark.end = mark.start;
    for options in [SHOWN, HIDDEN] {
        let built = export(&book, options);
        assert_eq!(laid(&built.bytes, View::Accept), ["灯塔[2]曾经重修过。"]);
        assert_eq!(laid(&built.bytes, View::Reject), ["灯塔[2]重修过。"]);
    }
}

#[test]
fn a_comment_on_one_point_opens_before_it_closes() {
    let mut book = open(&[plain("潮水记得船。")], &[], IntoText);
    let mark = book.comment(0, "记得", "这里断一下。");
    mark.end = mark.start;
    let built = export(&book, SHOWN);
    assert_eq!(named(&built, View::Accept), ["潮水‹新1新1›^新1记得船。"]);
    // 带说明的插入建议，说明圈着插进去的字。
    let mut book = open(&[plain("潮水记得船。")], &[], IntoText);
    let mark = book.suggest(0, "船", "每一条");
    mark.end = mark.start;
    mark.body = Some("补上量词。".into());
    let built = export(&book, SHOWN);
    assert_eq!(
        named(&built, View::Accept),
        ["潮水记得‹新1每一条新1›^新1船。"]
    );
}

#[test]
fn a_paragraph_the_author_joined_can_be_moved() {
    let who = by("甲");
    let body = [
        plain("首段。"),
        para(&format!(
            "<w:pPr><w:rPr><w:del w:id=\"1\" {who}/></w:rPr></w:pPr>{}",
            run("他走了，")
        )),
        plain("头也没回。"),
        plain(&"很长的一段，".repeat(20)),
        plain("末段。"),
    ];
    let long = "很长的一段，".repeat(20);
    let wanted = ["首段。", &*long, "他走了，头也没回。", "末段。"];
    for options in ALL {
        for (at, to) in [(1, 2), (2, 1)] {
            let mut book = open(&body, &[], IntoText);
            book.shift(at, to);
            let built = export(&book, options);
            assert_eq!(laid(&built.bytes, View::Accept), wanted);
            if options.show_edits {
                let before = laid(&book.original, View::Reject);
                assert_eq!(laid(&built.bytes, View::Reject), before);
            }
        }
    }
}

/// 前一段整个删了，本段改了开头又拆成两段：本段的批注还跟着本段的字。
#[test]
fn what_is_left_of_a_paragraph_keeps_its_comment() {
    let texts = comments(&[(0, "甲", "写具体些。")]);
    let parts = [("comments", &*texts)];
    let body = [
        plain("间条每灯慢建潮绪得年"),
        para(&format!("{}{}", run("年塔的，是"), noted(0, &run("慢")))),
        plain("末段。"),
    ];
    for options in [SHOWN, HIDDEN] {
        let mut book = open(&body, &parts, IntoText);
        book.remove(0);
        book.replace(0, "年塔的", "了");
        book.insert(1, "是水");
        let built = export(&book, options);
        let wanted = ["了，是‹0慢0›^0", "是水", "末段。"];
        assert_eq!(laid(&built.bytes, View::Accept), wanted);
    }
}

/// 不记修订时，作者新敲的回车还挂着他的修订。对方全部拒绝，稿件里分开的段不能连起来。
#[test]
fn rejecting_everything_never_glues_two_manuscript_paragraphs() {
    let mark = format!(
        "<w:pPr><w:rPr><w:ins w:id=\"1\" {}/></w:rPr></w:pPr>",
        by("甲")
    );
    // 后面隔着的空行随改动收走了。
    let body = [
        para(&format!("{mark}{}", run("老桥还在。"))),
        "<w:p/>".into(),
        para(&ins(2, "甲", &run("另起一句。"))),
        plain("末段。"),
    ];
    let mut book = open(&body, &[], AsMarks);
    book.replace(0, "老桥", "旧桥");
    book.remove(1);
    book.change(1, 0, 0, "补上的话。");
    book.split(1, "末段。");
    let built = export(&book, HIDDEN);
    let wanted = ["旧桥还在。", "补上的话。", "末段。"];
    assert_eq!(laid(&built.bytes, View::Reject), wanted);
    // 他那一段并进了后一段，前面又新添了一段。
    let body = [
        plain("首段。"),
        para(&format!("{mark}{}", ins(2, "乙", &run("另起一句。")))),
        plain("桥身很长。"),
        plain("末段。"),
    ];
    let mut book = open(&body, &[], AsMarks);
    book.change(1, 0, 0, "那");
    book.merge(1);
    book.insert(1, "新添的。");
    book.remove(3);
    let built = export(&book, HIDDEN);
    let wanted = ["首段。", "新添的。", "那桥身很长。"];
    assert_eq!(laid(&built.bytes, View::Reject), wanted);
}

/// 导不了，说得出是哪一段、怎么绕开。
fn refused(book: &Book, words: &str) {
    for options in ALL {
        let Err(Failed::Blocked(blocked)) = book.build(options) else {
            panic!("动了表格，应当拒绝");
        };
        let named = blocked.paragraph.expect("该说是哪一段");
        let named = book.paragraphs.iter().find(|one| one.id == named);
        assert_eq!(named.unwrap().text, words);
        assert_eq!(blocked.why, BlockedWhy::Table);
        // 错误会进日志，不能带着稿件的字。
        assert!(!format!("{blocked:?}").contains(words), "{blocked:?}");
    }
}

#[test]
fn a_changed_table_is_refused_by_name() {
    let cell = |inner: String| format!("<w:tc><w:tcPr/>{inner}</w:tc>");
    let body = [
        plain("首段。"),
        format!(
            "<w:tbl><w:tr>{}{}</w:tr></w:tbl>",
            cell(plain("船名")),
            cell([plain("归港"), plain("日期")].concat())
        ),
        plain("末段。"),
    ];
    let fresh = || open(&body, &[], IntoText);
    let mut book = fresh();
    book.replace(1, "船", "艇");
    refused(&book, "艇名");
    let mut book = fresh();
    book.split(2, "港");
    refused(&book, "归");
    let mut book = fresh();
    book.remove(3);
    // 这一段已经不在了，说的是它前面那一段：页面要拿段落号去稿件里找。
    refused(&book, "归港");
    let mut book = fresh();
    book.insert(3, "新来的。");
    refused(&book, "新来的。");
    let mut book = fresh();
    book.shift(1, 2);
    let Err(Failed::Blocked(_)) = book.build(SHOWN) else {
        panic!("挪了格子里的段，应当拒绝");
    };

    // 没动表格，别处照改，表格上批注、提建议也行。
    let mut book = fresh();
    book.replace(0, "首段", "头一段");
    book.replace(4, "末段", "最后一段");
    book.suggest(2, "归港", "返港");
    book.comment(3, "日期", "补上。");
    let built = export(&book, SHOWN);
    assert_eq!(
        named(&built, View::Accept),
        ["头一段。", "船名", "返港", "‹新2日期新2›^新2", "最后一段。"].map(|one| {
            // 建议没有说明，账里只有批注那一条有号。
            one.replace("新2", "新1")
        })
    );
}

#[test]
fn section_breaks_survive_joins_and_author_revisions() {
    let section = "<w:sectPr><w:pgSz w:w=\"100\"/></w:sectPr>";
    let body = [
        para(&format!("<w:pPr>{section}</w:pPr>{}", run("上半。"))),
        plain("下半。"),
        plain("末段。"),
    ];
    for options in ALL {
        let mut book = open(&body, &[], IntoText);
        book.merge(0);
        let built = export(&book, options);
        assert_eq!(laid(&built.bytes, View::Accept), ["上半。下半。", "末段。"]);
        let written = part(&built, BODY);
        assert!(written.contains(section), "{written}");
    }
    // 作者用修订插过分节符，编辑只加一条批注。
    let body = [
        para(&format!(
            "<w:pPr><w:rPr><w:ins w:id=\"1\" {}/></w:rPr>{section}</w:pPr>{}",
            by("甲"),
            run("上半。")
        )),
        plain("下半。"),
    ];
    let mut book = open(&body, &[], AsMarks);
    let words = book.paragraphs[0].text.clone();
    book.comment(0, "上半", "看看。");
    for options in [SHOWN, HIDDEN] {
        let built = export(&book, options);
        let all = named(&built, View::Accept);
        assert!(all[0].starts_with("‹新1上半新1›^新1。"), "{words}：{all:?}");
        let written = part(&built, BODY);
        assert!(written.contains(section), "{written}");
    }
}

#[test]
fn marks_right_at_the_cut_of_a_long_paragraph() {
    // 超过 8000 字的一段，读进来切成两截；写回去还是一段。
    let long = "丙。".repeat(5000);
    let fresh = || open(&[plain(&long)], &[], IntoText);
    let cut = Book::units(&fresh().paragraphs[0].text) as usize;
    assert_eq!(fresh().paragraphs.len(), 2);
    let inserted = |at: usize| {
        let (front, back) = (
            long.chars().take(at).collect::<String>(),
            long.chars().skip(at).collect::<String>(),
        );
        (front, back)
    };
    let (front, back) = inserted(cut);
    for options in [SHOWN, HIDDEN] {
        // 后一截开头、前一截末尾的插入。
        for first in [false, true] {
            let mut book = fresh();
            let end = cut as u32;
            let mark = book.suggest(usize::from(!first), "丙", "插进来的");
            (mark.start, mark.end) = if first { (end, end) } else { (0, 0) };
            let built = export(&book, options);
            assert_eq!(
                laid(&built.bytes, View::Accept),
                [format!("{front}插进来的{back}")]
            );
            assert_eq!(laid(&built.bytes, View::Reject), [&*long]);
        }
        // 前一截最后几个字、后一截头几个字上的批注。
        let mut book = fresh();
        let mark = book.comment(0, "丙。", "前。");
        (mark.start, mark.end) = (cut as u32 - 2, cut as u32);
        book.comment(1, "丙。", "后。");
        let built = export(&book, options);
        let front: String = long.chars().take(cut - 2).collect();
        let back: String = long.chars().skip(cut + 2).collect();
        assert_eq!(
            named(&built, View::Accept),
            [format!("{front}‹新1丙。新1›^新1‹新2丙。新2›^新2{back}")]
        );
    }
}

#[test]
fn a_reply_keeps_its_own_time_and_files_show_local_time() {
    let mut book = open(&[plain("潮水记得船。"), plain("末段。")], &[], IntoText);
    let mark = book.comment(0, "潮水", "请核实。");
    (mark.at, mark.replies) = (
        AT - 1000,
        vec![Reply {
            id: ai7_protocol::ids::ReplyId::random(),
            author: "编辑".into(),
            body: "核过了。".into(),
            at: AT - 500,
        }],
    );
    book.replace(1, "末段", "结尾");
    let built = export(&book, SHOWN);
    let times: Vec<i64> = built
        .ledger
        .iter()
        .filter_map(|one| Some(one.comment.as_ref()?.signed_at))
        .collect();
    assert_eq!(times, [AT - 1000, AT - 500]);

    // 世界时零点，国内是八点：Word 里就该看见八点。
    assert_eq!((AT, OFFSET), (1_798_156_800, 28_800));
    let body = part(&built, BODY);
    assert!(body.contains("w:date=\"2026-12-25T08:00:00Z\""), "{body}");
    let written = reader::parse(part(&built, "word/comments.xml").as_bytes());
    let dates: Vec<&str> = written
        .kids
        .iter()
        .map(|one| one.attr("w:date").unwrap())
        .collect();
    assert_eq!(dates, ["2026-12-25T07:43:20Z", "2026-12-25T07:51:40Z"]);
}

#[test]
fn only_what_stayed_behind_is_reported_left_out() {
    let body = [
        para(&format!("{}{}", noted(0, &run("灯塔")), run("很高。"))),
        plain("末段。"),
    ];
    let texts = comments(&[(0, "甲", "多高？")]);
    let parts = [("comments", &*texts)];
    let mut book = open(&body, &parts, AsMarks);
    // 位置待确认，可是还在文件里。
    book.marks[0].placed = false;
    book.replace(0, "很高", "极高");
    let built = export(&book, SHOWN);
    assert!(built.left_out.is_empty(), "{:?}", built.left_out);
    assert_eq!(number(&built, "多高").len(), 1);
    // 编辑自己的批注没有地方放，才是没带出去。
    let id = book.comment(1, "末段", "看看。").id;
    book.remove(1);
    let built = export(&book, SHOWN);
    let left: Vec<_> = built.left_out.iter().map(|one| one.0).collect();
    assert_eq!(left, [id]);
}

#[test]
fn a_clean_copy_carries_no_export_number() {
    let book = open(&[plain("潮水。")], &[], IntoText);
    let has = |built: &Built| {
        let parts = reader::unzip(&built.bytes);
        parts
            .values()
            .any(|one| String::from_utf8_lossy(one).contains("AI7Export"))
    };
    let shown = export(&book, SHOWN);
    assert!(has(&shown));
    assert!(!has(&export(&book, ExportOptions::CLEAN)));
    // 拿带着导出号的那一份再导净稿，也去掉。
    let again = Book::open(shown.bytes, IntoText);
    assert!(!has(&export(&again, ExportOptions::CLEAN)));
}

#[test]
fn words_typed_after_a_heading_do_not_look_like_one() {
    let body = [
        para(&format!(
            "<w:pPr><w:pageBreakBefore/><w:jc w:val=\"center\"/><w:outlineLvl w:val=\"0\"/></w:pPr>{}",
            bold("第一章")
        )),
        para(&format!(
            "<w:pPr><w:ind w:firstLine=\"480\"/></w:pPr>{}",
            run("正文。")
        )),
    ];
    for options in ALL {
        let mut book = open(&body, &[], IntoText);
        book.insert(1, "新加的正文。");
        book.paragraphs[0].level = 1;
        let built = export(&book, options);
        let root = reader::parse(part(&built, BODY).as_bytes());
        let paragraph = root.every("w:p")[1].clone();
        let texts = paragraph.every("w:t");
        assert_eq!(texts[0].text, "新加的正文。");
        for copied in ["w:pageBreakBefore", "w:jc", "w:outlineLvl", "w:b"] {
            assert!(paragraph.every(copied).is_empty(), "抄了标题的 {copied}");
        }
        assert_eq!(paragraph.every("w:ind").len(), 1);
    }
}

#[test]
fn typing_right_after_an_author_comment_stays_outside_it() {
    let body = [para(&format!(
        "{}{}{}",
        run("那座"),
        noted(0, &run("灯塔")),
        run("很高。")
    ))];
    let texts = comments(&[(0, "甲", "哪座？")]);
    for choice in [IntoText, AsMarks] {
        let mut book = open(&body, &[("comments", &texts)], choice);
        book.replace(0, "很高", "其实很高");
        let built = export(&book, SHOWN);
        assert_eq!(
            laid(&built.bytes, View::Accept),
            ["那座‹0灯塔0›^0其实很高。"]
        );
        // 换掉批着的最后一个字，换上的还算在里面。
        let mut book = open(&body, &[("comments", &texts)], choice);
        book.replace(0, "塔", "楼");
        let built = export(&book, SHOWN);
        assert_eq!(laid(&built.bytes, View::Accept), ["那座‹0灯楼0›^0很高。"]);
    }
}

#[test]
fn a_deleted_comment_leaves_nothing_in_the_side_tables() {
    let body = [para(&format!(
        "{}{}",
        noted(0, &run("潮水")),
        noted(1, &run("船"))
    ))];
    let office = "http://schemas.microsoft.com/office/word";
    let texts = comments(&[(0, "甲", "留着。"), (1, "甲", "删掉。")]);
    let texts = texts
        .replacen("<w:p>", "<w:p w14:paraId=\"0000000A\">", 1)
        .replace("<w:p>", "<w:p w14:paraId=\"0000000B\">")
        .replace(
            "<w:p ",
            &format!("<w:p xmlns:w14=\"{office}/2010/wordml\" "),
        );
    let one = |inner: String| ["A", "B"].map(|id| inner.replace('?', id)).concat();
    let extended = one(format!(
        "<w15:commentEx xmlns:w15=\"{office}/2012/wordml\" w15:paraId=\"0000000?\" w15:done=\"0\"/>"
    ));
    let ids = one(format!(
        "<w16cid:commentId xmlns:w16cid=\"{office}/2016/wordml/cid\" w16cid:paraId=\"0000000?\" w16cid:durableId=\"1000000?\"/>"
    ));
    let extensible = one(format!(
        "<w16cex:commentExtensible xmlns:w16cex=\"{office}/2018/wordml/cex\" w16cex:durableId=\"1000000?\"/>"
    ));
    let parts = [
        ("comments", &*texts),
        ("commentsExtended", &*extended),
        ("commentsIds", &*ids),
        ("commentsExtensible", &*extensible),
    ];
    let mut book = open(&body, &parts, AsMarks);
    assert_eq!(book.marks.len(), 2);
    book.marks.pop();
    let built = export(&book, SHOWN);
    for (name, _) in parts {
        let written = part(&built, &format!("word/{name}.xml"));
        assert!(written.contains("000000A"), "{name}：{written}");
        assert!(!written.contains("000000B"), "{name}：{written}");
    }
}

#[test]
fn thousands_of_images_in_one_paragraph_cost_no_more_than_their_number() {
    let count = 16_000;
    let images: String = (0..count).map(image).collect();
    let body = [para(&format!("{}{images}{}", run("前。"), run("后。")))];
    let mut book = open(&body, &[], IntoText);
    book.replace(0, "后", "後");
    let start = Instant::now();
    let built = book.export(SHOWN);
    // 内存的事另有用例，在比对那里。
    assert!(start.elapsed() < Duration::from_secs(20));
    let all = laid(&built.bytes, View::Accept);
    assert_eq!(all[0].matches("[rI").count(), count as usize);
    assert!(all[0].ends_with("後。"));
    assert_eq!(book.texts(Part::Body), ["前。後。"]);
}
