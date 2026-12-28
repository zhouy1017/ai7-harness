//! 挪动过的段在记修订的文件里写了两遍：旧处记成删掉，新处记成插入。两处的编号各用各的，
//! 脚注、尾注各有一条自己的；全部接受只剩新的，全部拒绝回到旧的。
//!
//! 编号重没重，[`Book::build`] 每次都查。

use std::collections::BTreeMap;

use ai7_docx::{
    export::{BlockedWhy, Built, Failed, Paragraph},
    import::RevisionChoice::{self, AsMarks, IntoText},
};
use ai7_protocol::{
    ids::ParagraphId,
    ops::manuscript::{Anchor, Anchored},
};

use super::{
    Book,
    make::{para, plain, run},
    places::{
        ALL, BODY, HIDDEN, SHOWN, comments, del, export, image, ins, note, noted, open, part,
    },
    reader::{self, Node, View, laid},
    stuck::accept,
};

const FOOTNOTES: &str = "word/footnotes.xml";
const ENDNOTES: &str = "word/endnotes.xml";

/// 图多得压得住的一段：和它换位置，算挪动的总是另一段。
fn ballast() -> String {
    para(&(run("压舱石。") + &(80..92).map(image).collect::<String>()))
}

/// 要挪的一段在第二，挪到压舱石后面去。
fn book(inner: &str, parts: &[(&str, &str)], choice: RevisionChoice) -> Book {
    let body = [plain("首段。"), para(inner), ballast(), plain("末段。")];
    open(&body, parts, choice)
}

fn footnote(id: u32, inner: &str) -> String {
    format!("<w:footnote w:id=\"{id}\">{inner}</w:footnote>")
}

/// 带着注号的一段注文。
fn first(inner: &str) -> String {
    para(&format!("<w:r><w:footnoteRef/></w:r>{inner}"))
}

/// 每一条注照这种读法是哪几段字。一个字也没有的也列着。
fn notes(built: &Built, name: &str, view: View) -> BTreeMap<String, Vec<String>> {
    let part = reader::parse(part(built, name).as_bytes());
    let one = |note: &Node| {
        let lines = reader::lines(note, view);
        let words = lines.iter().map(|one| one.show()).collect();
        (note.attr("w:id").unwrap().to_string(), words)
    };
    part.kids.iter().map(one).collect()
}

fn listed(all: &[(&str, &[&str])]) -> BTreeMap<String, Vec<String>> {
    let one = |one: &(&str, &[&str])| {
        let words = one.1.iter().map(|one| one.to_string()).collect();
        (one.0.to_string(), words)
    };
    all.iter().map(one).collect()
}

#[test]
fn a_moved_paragraph_has_notes_of_its_own() {
    let own = footnote(2, &(first(&run("旧志。")) + &plain("又见碑文。")));
    let other = footnote(5, &first(&run("别的。")));
    let end = "<w:endnote w:id=\"3\"><w:p><w:r><w:endnoteRef/></w:r><w:r><w:t>尾上说。</w:t></w:r></w:p></w:endnote>";
    let footnotes = own + &other;
    let parts = [("footnotes", &*footnotes), ("endnotes", end)];
    let inner = [
        run("潮水"),
        note(2),
        run("记得"),
        "<w:r><w:endnoteReference w:id=\"3\"/></w:r>".to_string(),
        run("每一条船。"),
    ]
    .concat();
    type Change = fn(&mut Book);
    // 怎么改注文，和改完各是哪几段。
    let cases: [(Change, &[&str], &[&str]); 6] = [
        (|_| (), &["旧志。", "又见碑文。"], &["尾上说。"]),
        (
            |book| {
                let at = book.find("旧志");
                book.replace(at, "旧志", "县志稿");
                let at = book.find("尾上");
                book.replace(at, "说", "另说");
            },
            &["县志稿。", "又见碑文。"],
            &["尾上另说。"],
        ),
        (
            |book| {
                let at = book.find("又见");
                book.split(at, "碑文");
            },
            &["旧志。", "又见", "碑文。"],
            &["尾上说。"],
        ),
        (
            |book| {
                let at = book.find("又见");
                book.remove(at);
            },
            &["旧志。"],
            &["尾上说。"],
        ),
        (
            |book| {
                let at = book.find("旧志");
                book.merge(at);
            },
            &["旧志。又见碑文。"],
            &["尾上说。"],
        ),
        // 头一段删了，注文前面照样有注号；尾注删得一个字不剩。
        (
            |book| {
                let at = book.find("旧志");
                book.remove(at);
                let at = book.find("尾上");
                book.replace(at, "尾上说。", "");
            },
            &["又见碑文。"],
            &[],
        ),
    ];
    for choice in [IntoText, AsMarks] {
        for (change, words, last) in cases {
            let mut book = book(&inner, &parts, choice);
            change(&mut book);
            book.shift(1, 2);
            book.replace(2, "每一条", "每条");
            for options in ALL {
                let built = export(&book, options);
                let accepted = laid(&built.bytes, View::Accept);
                if !options.show_edits {
                    assert_eq!(accepted[2], "潮水[2]记得[3]每条船。");
                    let found = notes(&built, FOOTNOTES, View::Accept);
                    assert_eq!(found, listed(&[("2", words), ("5", &["别的。"])]));
                    let found = notes(&built, ENDNOTES, View::Accept);
                    assert_eq!(found, listed(&[("3", last)]));
                    continue;
                }
                assert_eq!(accepted[2], "潮水[6]记得[4]每条船。");
                assert_eq!(accepted.len(), 4);
                let original = laid(&book.original, View::Reject);
                assert_eq!(original[1], "潮水[2]记得[3]每一条船。");
                assert_eq!(laid(&built.bytes, View::Reject), original);
                // 接受以后旧的一条空了（注号没了，Word 连它一起去掉），拒绝以后新的一条空了。
                let found = notes(&built, FOOTNOTES, View::Accept);
                let wanted = [("2", &[][..]), ("6", words), ("5", &["别的。"])];
                assert_eq!(found, listed(&wanted));
                let found = notes(&built, FOOTNOTES, View::Reject);
                let old: &[&str] = &["旧志。", "又见碑文。"];
                assert_eq!(found, listed(&[("2", old), ("6", &[]), ("5", &["别的。"])]));
                let found = notes(&built, ENDNOTES, View::Accept);
                assert_eq!(found, listed(&[("3", &[]), ("4", last)]));
                let found = notes(&built, ENDNOTES, View::Reject);
                assert_eq!(found, listed(&[("3", &["尾上说。"]), ("4", &[])]));
                // 每一条都有自己的注号，排在最前面。
                let footnotes = reader::parse(part(&built, FOOTNOTES).as_bytes());
                for one in &footnotes.kids {
                    assert_eq!(one.every("w:footnoteRef").len(), 1);
                }
                let new = part(&built, FOOTNOTES);
                let new = new.split("w:id=\"6\"").nth(1).unwrap();
                assert!(new.find("w:footnoteRef") < new.find("<w:t"), "{new}");
            }
        }
    }
}

/// 注文里的批注和作者的修订跟着新的一条走，不写两遍；处置过的照处置过的。
#[test]
fn what_is_in_a_moved_note_goes_along_once() {
    let texts = comments(&[(0, "甲", "哪一年？"), (1, "乙", "两段都查。")]);
    let whole = |inner: &str| {
        let open = "<w:commentRangeStart w:id=\"1\"/>";
        let close = "<w:commentRangeEnd w:id=\"1\"/><w:r><w:commentReference w:id=\"1\"/></w:r>";
        first(&(open.to_string() + inner)) + &para(&(run("又见碑文。") + close))
    };
    let inner = [
        run("旧"),
        del(11, "甲", "县"),
        ins(12, "甲", &run("州")),
        noted(0, &run("志")),
        run("。"),
    ];
    let footnotes = footnote(2, &whole(&inner.concat()));
    let parts = [("comments", &*texts), ("footnotes", &*footnotes)];
    let inner = run("潮水") + &note(2) + &run("记得。");
    let read = |built: &Built, view| notes(built, FOOTNOTES, view);
    for choice in [IntoText, AsMarks] {
        let mut book = book(&inner, &parts, choice);
        book.shift(1, 2);
        let built = export(&book, SHOWN);
        let new: &[&str] = &["‹1旧州‹0志0›^0。", "又见碑文。1›^1"];
        assert_eq!(
            read(&built, View::Accept),
            listed(&[("2", &[]), ("3", new)])
        );
        // 批注不在旧的那一条里了，别的都回去。
        let found = &read(&built, View::Reject)["2"];
        assert_eq!(found, &["旧县志。", "又见碑文。"]);
        assert_eq!(built.comments, 0);
        assert!(built.lost.is_empty() && built.left_out.is_empty());

        let built = export(&book, HIDDEN);
        assert_eq!(read(&built, View::Accept), listed(&[("2", new)]));

        if choice == AsMarks {
            // 采纳了的是稿件的字，接受、拒绝都不丢。
            accept(&mut book);
            let built = export(&book, SHOWN);
            assert_eq!(read(&built, View::Accept)["3"], new);
            assert_eq!(read(&built, View::Reject)["2"], ["旧县志。", "又见碑文。"]);
        }
    }
}

/// 一个字也没有的注搬了家，另写的一条也是空的，注号还在里面。
#[test]
fn a_wordless_note_moves_too() {
    // 作者把注文全删了：并入正文以后一个字也没有。注里的许可记号只能有一处，留在旧的一条里。
    let sign = "<w:permStart w:id=\"41\" w:edGrp=\"everyone\"/><w:permEnd w:id=\"41\"/>";
    let notes_of = [first(sign), first(&(del(9, "甲", "不要了") + sign))];
    let inner = run("潮水") + &note(2) + &run("记得。");
    for (content, choice) in notes_of.iter().zip([AsMarks, IntoText]) {
        let footnotes = footnote(2, content);
        let mut book = book(&inner, &[("footnotes", &footnotes)], choice);
        assert!(book.paragraphs[1].anchors.is_empty());
        book.shift(1, 2);
        let built = export(&book, SHOWN);
        assert_eq!(laid(&built.bytes, View::Accept)[2], "潮水[3]记得。");
        assert_eq!(laid(&built.bytes, View::Reject)[1], "潮水[2]记得。");
        assert_eq!(notes(&built, FOOTNOTES, View::Accept).len(), 2);
        let new = reader::parse(part(&built, FOOTNOTES).as_bytes());
        assert_eq!(new.every("w:footnoteRef").len(), 2);
        let built = export(&book, HIDDEN);
        assert_eq!(laid(&built.bytes, View::Accept)[2], "潮水[2]记得。");
    }
}

/// 长得导入时切成了两截的注文，搬过去还是一段，字一个不少。
#[test]
fn a_long_note_stays_in_one_piece() {
    let (front, back) = ("甲。".repeat(3000), "乙。".repeat(3000));
    let turned = run(&front) + "<w:r><w:br/></w:r>" + &run(&back);
    let long = "丙。".repeat(6000);
    let cases = [
        (turned, format!("{front}\n{back}")),
        (run(&long), long.clone()),
    ];
    for (words, wanted) in cases {
        let footnotes = footnote(2, &first(&words));
        let inner = run("潮水") + &note(2) + &run("记得。");
        let mut book = book(&inner, &[("footnotes", &footnotes)], IntoText);
        assert_eq!(book.paragraphs.len(), 6);
        book.shift(1, 2);
        let built = export(&book, SHOWN);
        assert_eq!(notes(&built, FOOTNOTES, View::Accept)["3"], [&*wanted]);
        assert_eq!(notes(&built, FOOTNOTES, View::Reject)["2"], [&*wanted]);
        let new = reader::parse(part(&built, FOOTNOTES).as_bytes());
        assert_eq!(new.kids[1].every("w:p").len(), 1);
        assert_eq!(new.kids[1].every("w:footnoteRef").len(), 1);
    }
}

/// 注文里有表格的搬不了：说清是哪一段，不写一份打不开的文件。
#[test]
fn a_moved_note_with_a_table_is_refused_by_name() {
    let table = super::stuck::table(&[plain("格子")]);
    let footnotes = footnote(2, &(first(&run("见表。")) + &table + &plain("完。")));
    let inner = run("潮水") + &note(2) + &run("记得。");
    let mut book = book(&inner, &[("footnotes", &footnotes)], IntoText);
    export(&book, SHOWN);
    book.shift(1, 2);
    match book.build(SHOWN) {
        Err(Failed::Blocked(blocked)) => {
            assert_eq!(blocked.why, BlockedWhy::Table);
            let at = book.find("格子");
            assert_eq!(blocked.paragraph, Some(book.paragraphs[at].id));
        }
        other => panic!("{:?}", other.map(|one| one.number)),
    }
    // 不记修订就只有一条，写得出来。
    export(&book, HIDDEN);
}

/// 一个图形：图、文本框，框里有书签、批注、许可、内容控件和作者的修订。旧式写法的另有一份。
fn drawing() -> String {
    let words = [
        "<w:bookmarkStart w:id=\"31\" w:name=\"框里\"/>",
        &noted(0, &run("框里的字")),
        "<w:permStart w:id=\"32\" w:edGrp=\"everyone\"/><w:permEnd w:id=\"32\"/>",
        &ins(33, "甲", &run("添的")),
        "<w:bookmarkEnd w:id=\"31\"/>",
        "<w:sdt><w:sdtPr><w:alias w:val=\"控件\"/><w:id w:val=\"-77\"/></w:sdtPr><w:sdtContent>",
        &run("控件里"),
        "</w:sdtContent></w:sdt>",
    ]
    .concat();
    let frame = format!(
        "<w:txbxContent><w:p xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" \
         w14:paraId=\"0A0B0C0D\" w14:textId=\"77777777\">{words}</w:p></w:txbxContent>"
    );
    // 旧式写法里的不带批注，那一条只能有一处。
    let plain = "<w:txbxContent><w:p><w:r><w:t>框里的字</w:t></w:r></w:p></w:txbxContent>";
    format!(
        "<w:r><mc:AlternateContent xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\">\
         <mc:Choice Requires=\"wpg\"><w:drawing>\
         <wp:inline xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" \
         xmlns:wp14=\"http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing\" \
         wp14:anchorId='1A2B3C4D' wp14:editId=\"5E6F7081\"><wp:docPr id=\"7\" name=\"组合 7\" descr=\"a > b &amp; c = 'd'\"/>\
         <wpg:wgp xmlns:wpg=\"http://schemas.microsoft.com/office/word/2010/wordprocessingGroup\" \
         xmlns:wps=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\" \
         xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\" \
         xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\">\
         <wps:wsp><wps:cNvPr id=\"8\" name=\"框\"/><wps:txbx>{frame}</wps:txbx></wps:wsp>\
         <pic:pic><pic:nvPicPr><pic:cNvPr id=\"9\" name=\"图\"/></pic:nvPicPr><a:blip r:embed=\"rI1\"/></pic:pic>\
         <wps:cxnSp><wps:cNvPr id=\"10\" name=\"线\"/><a:stCxn id=\"8\" idx=\"1\"/><a:endCxn id=\"9\" idx=\"0\"/></wps:cxnSp>\
         </wpg:wgp></wp:inline></w:drawing></mc:Choice>\
         <mc:Fallback><w:pict xmlns:v=\"urn:schemas-microsoft-com:vml\" xmlns:o=\"urn:schemas-microsoft-com:office:office\">\
         <v:shapetype id=\"_x0000_t202\"/><v:shape id=\"组合 7\" o:spid=\"_x0000_s1026\" type=\"#_x0000_t202\">\
         <v:textbox>{plain}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>"
    )
}

/// 嵌进来的一个对象。
fn object() -> String {
    "<w:r><w:object xmlns:v=\"urn:schemas-microsoft-com:vml\" xmlns:o=\"urn:schemas-microsoft-com:office:office\">\
     <v:shape id=\"_x0000_i1025\" type=\"#_x0000_t75\" o:ole=\"\"/>\
     <o:OLEObject Type=\"Embed\" ProgID=\"Equation.3\" ShapeID=\"_x0000_i1025\" ObjectID=\"_1234567890\" r:id=\"rO1\"/>\
     </w:object></w:r>"
        .to_string()
}

#[test]
fn everything_copied_has_its_own_numbers() {
    let texts = comments(&[(0, "甲", "框里写什么？")]);
    let inner = run("潮水") + &drawing() + &run("记得") + &object() + &run("每一条船。");
    for choice in [IntoText, AsMarks] {
        let mut book = book(&inner, &[("comments", &texts)], choice);
        // 一处不动：一个字节也不改。
        let before = part(&export(&book, SHOWN), BODY);
        assert!(before.contains(&drawing()) && before.contains(&object()));
        book.shift(1, 2);
        let built = export(&book, SHOWN);
        let body = reader::parse(part(&built, BODY).as_bytes());
        let (new, old) = (body.every("w:ins"), body.every("w:del"));
        let holds = |all: Vec<&Node>, name: &str| {
            let all: Vec<Node> = all
                .into_iter()
                .filter(|one| !one.every(name).is_empty())
                .cloned()
                .collect();
            all[0].clone()
        };
        let (new, old) = (holds(new, "wp:docPr"), holds(old, "wp:docPr"));
        // 旧处的编号照旧；书签和许可跟着新处的走。
        for (name, attr, value) in [
            ("wp:docPr", "id", "7"),
            ("pic:cNvPr", "id", "9"),
            ("a:stCxn", "id", "8"),
            ("w:p", "w14:paraId", "0A0B0C0D"),
        ] {
            assert_eq!(old.every(name)[0].attr(attr), Some(value), "{name}");
            assert_ne!(new.every(name)[0].attr(attr), Some(value), "{name}");
        }
        for name in ["w:bookmarkStart", "w:permEnd"] {
            assert_eq!(
                (new.every(name).len(), old.every(name).len()),
                (1, 0),
                "{name}"
            );
        }
        // 批注全文只有一处，跟着新处的走，不留在旧处。
        for name in ["w:commentReference", "w:commentRangeStart"] {
            assert_eq!(new.every(name).len(), 1, "{name}");
            assert_eq!(body.every(name).len(), 1, "{name}");
        }
        // 互相指着的还指着对的那一个。
        assert_eq!(
            new.every("a:stCxn")[0].attr("id"),
            new.every("wps:cNvPr")[0].attr("id")
        );
        assert_eq!(
            new.every("a:endCxn")[0].attr("id"),
            new.every("pic:cNvPr")[0].attr("id")
        );
        assert_eq!(
            new.every("wp:docPr")[0].attr("descr"),
            Some("a > b & c = 'd'")
        );
        for one in body.every("w:object") {
            let shape = one.child("v:shape").unwrap().attr("id");
            assert_eq!(one.child("o:OLEObject").unwrap().attr("ShapeID"), shape);
        }
        assert_eq!(body.every("w:object").len(), 2);
        // 不记修订的只有一份，原来的编号不动。
        for options in [HIDDEN, ALL[2]] {
            let built = export(&book, options);
            let body = part(&built, BODY);
            assert_eq!(body.matches("wp:docPr id=\"7\"").count(), 1);
            assert_eq!(body.matches("<w:object").count(), 1);
            assert!(body.contains(&object()));
            assert_eq!(body.matches("w:name=\"框里\"").count(), 1);
        }
    }
}

/// 抄一份贴在第几段。贴上的是字和图，注号这些只能有一处的不带。
pub(super) fn paste(book: &mut Book, from: usize, to: usize) {
    let mut new = Paragraph {
        id: ParagraphId::random(),
        ..book.paragraphs[from].clone()
    };
    new.anchors
        .retain(|one| matches!(one.what, Anchored::Image { .. }));
    book.paragraphs.insert(to, new);
}

/// 换掉一段的号，批在上面的标记跟着换。
fn renamed(book: &mut Book, at: usize, new: ParagraphId) {
    let old = std::mem::replace(&mut book.paragraphs[at].id, new);
    let marks = book.marks.iter_mut();
    let mine = marks.filter(|one| one.paragraph == old);
    mine.for_each(|one| one.paragraph = new);
}

/// 前一半没有字（只有空格也算没有）、后一半有的，号归后一半。
fn rear_kept(front: &str, rear: &str) -> bool {
    front.trim().is_empty() && !rear.trim().is_empty()
}

/// 和后一段并起来，留哪一段的号照编辑器的规矩。
pub(super) fn join(book: &mut Book, at: usize) {
    let [front, rear] = [at, at + 1].map(|at| &book.paragraphs[at]);
    let kept = match rear_kept(&front.text, &rear.text) {
        true => rear.id,
        false => front.id,
    };
    book.merge(at);
    renamed(book, at, kept);
}

/// 在第几个 UTF-16 码元前面拆成两段，也照编辑器的规矩。停在那里的图和注号，光标在它们前面（`before`）
/// 就跟着后一半；文本框和公式跟着号走。返回后一半是第几段。
pub(super) fn split(book: &mut Book, at: usize, place: u32, before: bool) -> usize {
    let rear = book.cut(at, place);
    let kept = rear_kept(&book.paragraphs[at].text, &book.paragraphs[rear].text);
    let seam = book.paragraphs[at].anchors.extract_if(.., |one| {
        let follows = match one.what {
            Anchored::Other { .. } => kept,
            _ => before,
        };
        one.at == place && follows
    });
    let seam: Vec<Anchor> = seam.map(|one| Anchor { at: 0, ..one }).collect();
    book.paragraphs[rear].anchors.splice(0..0, seam);
    if kept {
        let [old, new] = [at, rear].map(|at| book.paragraphs[at].id);
        renamed(book, at, ParagraphId::random());
        renamed(book, rear, old);
        renamed(book, at, new);
    }
    rear
}

/// 在第几个 UTF-16 码元前面打几个字，或者贴上一截，也照编辑器的规矩。光标在停在那里的图和注号前面
/// （`before`），它们就挪到这几个字后面；文本框和公式不动。
pub(super) fn write(book: &mut Book, at: usize, place: u32, new: &str, before: bool) {
    book.change(at, place, place, new);
    let anchors = &mut book.paragraphs[at].anchors;
    let behind = anchors.extract_if(.., |one| {
        let seen = !matches!(one.what, Anchored::Other { .. });
        before && seen && one.at == place
    });
    let at = place + Book::units(new);
    let behind: Vec<Anchor> = behind.map(|one| Anchor { at, ..one }).collect();
    let next = anchors.partition_point(|one| one.at <= place);
    anchors.splice(next..next, behind);
}

/// 从 `front` 段的第几个 UTF-16 码元前面选到 `rear` 段的第几个前面，一起删掉：中间的整段没了，
/// 前后两段剩下的并起来，图、注号、文本框和公式都还在。
pub(super) fn select(book: &mut Book, front: (usize, u32), rear: (usize, u32)) {
    type_over(book, front, rear, "");
}

/// 选中跨段的一截、打字换掉。前后两段里选中了的图、注号、文本框和公式，都留在换上的字后面。
pub(super) fn type_over(
    book: &mut Book,
    (front, from): (usize, u32),
    (rear, to): (usize, u32),
    new: &str,
) {
    let size = Book::units(&book.paragraphs[front].text);
    book.change(front, from, size, new);
    book.change(rear, 0, to, "");
    for at in (front + 1..rear).rev() {
        book.remove(at);
    }
    join(book, front);
}

/// 带图的一段抄一份贴在旁边，再和原段并成一段：两张图各在各的字旁边。
#[test]
fn a_pasted_picture_can_join_the_paragraph_it_came_from() {
    let texts = comments(&[(0, "甲", "哪一年？")]);
    let parts = [("comments", &*texts)];
    let inner = noted(0, &run("潮水")) + &image(7) + &run("记得") + &image(8) + &run("每一条船。");
    let body = [plain("首段。"), para(&inner), plain("末段。")];
    let one = "潮水[rI7]记得[rI8]每一条船。";
    let twice = one.repeat(2);
    // 批注圈着哪一份的“潮水”都行。
    let bare = |line: String| line.replace("‹0潮水0›^0", "潮水");
    let export = |book: &Book, wanted: &[&str]| {
        for options in ALL {
            let built = export(book, options);
            let found = laid(&built.bytes, View::Accept);
            let circled = found.concat().matches("‹0潮水0›^0").count();
            assert_eq!(circled, usize::from(options.comments), "{found:?}");
            let found: Vec<String> = found.into_iter().map(bare).collect();
            assert_eq!(found, [&["首段。"], wanted].concat(), "{options:?}");
            if options.show_edits {
                let back = |bytes: &[u8]| laid(bytes, View::Reject).concat();
                let back = [&built.bytes, &book.original].map(|one| {
                    let marks = ["‹0", "0›", "^0"].into_iter();
                    marks.fold(back(one), |line, mark| line.replace(mark, ""))
                });
                assert_eq!(back[0], back[1]);
            }
        }
    };
    for choice in [IntoText, AsMarks] {
        // 贴在前面、后面；并起来；并以后改字、拆开；再并进末段。
        for to in [1, 2] {
            let pasted = || {
                let mut book = open(&body, &parts, choice);
                paste(&mut book, 1, to);
                book
            };
            export(&pasted(), &[one, one, "末段。"]);
            let joined = || {
                let mut book = pasted();
                book.merge(1);
                book
            };
            export(&joined(), &[&twice, "末段。"]);
            let mut book = joined();
            book.replace(1, "船。潮", "船，潮");
            export(&book, &[&twice.replace("船。潮", "船，潮"), "末段。"]);
            let mut book = joined();
            book.split(1, "记得");
            let (front, rear) = twice.split_at("潮水[rI7]".len());
            export(&book, &[front, rear, "末段。"]);
            let mut book = joined();
            book.merge(1);
            export(&book, &[&(twice.clone() + "末段。")]);
        }
        // 三份并在一起。
        let mut book = open(&body, &parts, choice);
        for to in [2, 1] {
            paste(&mut book, 1, to);
        }
        book.merge(1);
        book.merge(1);
        export(&book, &[&one.repeat(3), "末段。"]);
    }
}

/// 只有图的一段，一个字也没有，抄了并起来也一样。
#[test]
fn a_picture_alone_can_be_pasted_twice_over() {
    let body = [plain("首段。"), para(&image(7)), plain("末段。")];
    for choice in [IntoText, AsMarks] {
        for options in ALL {
            let mut book = open(&body, &[], choice);
            paste(&mut book, 1, 2);
            book.merge(1);
            let built = export(&book, options);
            let wanted = ["首段。", "[rI7][rI7]", "末段。"];
            assert_eq!(laid(&built.bytes, View::Accept), wanted);
        }
    }
}

/// 图还在原处，另抄了一份：图形里的书签、许可和批注留在原处那一份里，抄的那一份不带。
#[test]
fn a_second_picture_leaves_the_bookmarks_to_the_first() {
    let texts = comments(&[(0, "甲", "框里写什么？")]);
    let inner = run("潮水") + &drawing() + &run("记得。");
    for choice in [IntoText, AsMarks] {
        for options in ALL {
            for (to, joined) in [(1, false), (2, false), (2, true), (4, false)] {
                let mut book = book(&inner, &[("comments", &texts)], choice);
                paste(&mut book, 1, to);
                if joined {
                    book.merge(1);
                }
                let built = export(&book, options);
                let written = part(&built, BODY);
                let body = reader::parse(written.as_bytes());
                assert_eq!(body.every("pic:cNvPr").len(), 2);
                assert_eq!(body.every("w:txbxContent").len(), 4);
                for name in [
                    "w:bookmarkStart",
                    "w:bookmarkEnd",
                    "w:permStart",
                    "w:permEnd",
                ] {
                    assert_eq!(body.every(name).len(), 1, "{name}");
                }
                let marks = body.every("w:commentReference").len();
                assert_eq!(marks, usize::from(options.comments));
                if !joined && options == SHOWN {
                    // 原处的那一段一个字节也不改。
                    assert!(written.contains(&drawing()));
                }
            }
        }
    }
}

/// 在图前面打字，图往后挪；在图前面拆段，图归了后一半：同一个图形里的文本框没有跟着。
/// 图形拆不开，图在哪里就在哪里，还是一个。
#[test]
fn words_typed_between_a_text_box_and_its_picture_go_out() {
    let texts = comments(&[(0, "甲", "框里写什么？")]);
    let inner = run("潮水") + &drawing() + &run("记得。");
    for choice in [IntoText, AsMarks] {
        for options in ALL {
            let mut book = book(&inner, &[("comments", &texts)], choice);
            book.replace(1, "潮水", "潮水都");
            for one in &mut book.paragraphs[1].anchors {
                one.at = match one.what {
                    Anchored::Image { .. } => 3,
                    _ => 2,
                };
            }
            let built = export(&book, options);
            assert_eq!(laid(&built.bytes, View::Accept)[1], "潮水都[rI1]记得。");

            let mut book = self::book(&inner, &[("comments", &texts)], choice);
            let rear = book.split(1, "记得");
            let all = std::mem::take(&mut book.paragraphs[1].anchors);
            let image = |one: &Anchor| matches!(one.what, Anchored::Image { .. });
            let (mut image, frame): (Vec<_>, Vec<_>) = all.into_iter().partition(image);
            image[0].at = 0;
            book.paragraphs[1].anchors = frame;
            book.paragraphs[rear].anchors = image;
            let built = export(&book, options);
            let found = laid(&built.bytes, View::Accept);
            assert_eq!(found[1..3], ["潮水", "[rI1]记得。"]);
            let body = reader::parse(part(&built, BODY).as_bytes());
            let copies = body.every("w:commentReference").len();
            assert_eq!(copies, usize::from(options.comments));
        }
    }
}

/// 字很少的一段抄一份贴在前面：批注还在原来那一段里，不跟着抄的那一份走。
#[test]
fn a_short_line_pasted_ahead_leaves_its_comment_where_it_was() {
    let texts = comments(&[(0, "甲", "写具体些。"), (1, "乙", "框里写什么？")]);
    let own = drawing().replace("w:id=\"0\"", "w:id=\"1\"");
    let inner = noted(0, &run("潮")) + &own + &image(7) + &image(8) + &run("水。");
    let body = [plain("首段。"), para(&inner), plain("末段。")];
    for choice in [IntoText, AsMarks] {
        for options in [SHOWN, HIDDEN] {
            let mut book = open(&body, &[("comments", &texts)], choice);
            paste(&mut book, 1, 1);
            book.replace(2, "水", "汐");
            let found = laid(&export(&book, options).bytes, View::Accept);
            let wanted = [
                "首段。",
                "潮[rI1][rI7][rI8]水。",
                "‹0潮0›^0[rI1][rI7][rI8]汐。",
                "末段。",
            ];
            assert_eq!(found, wanted);
        }
    }
}
