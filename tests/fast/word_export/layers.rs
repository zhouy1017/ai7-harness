//! 一层套着一层的格式：注音里层的字、一层照着一层的样式、连着删掉的几个段落标记，藏不藏、粗不粗都照
//! Word 里真正的样子算。

use ai7_docx::{
    export::Built,
    import::{
        HiddenWhy,
        RevisionChoice::{AsMarks, IntoText},
    },
};
use ai7_protocol::{
    ids::ParagraphId,
    ops::manuscript::{Anchored, EditChange, Half, TextChange},
};

use super::{
    Book,
    library::{Desk, stock},
    make::{docx, para, plain},
    reader::{self, View, dressed},
    veils::{ALL, EDITS, SHOWN, STYLES, VEILS, check, dress},
};

const UNSEEN: &str = "<w:pStyle w:val=\"Unseen\"/>";

/// 一段，段落标记是作者删掉的。
fn torn(id: u32, style: &str, inner: &str) -> String {
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    para(&format!(
        "<w:pPr>{style}<w:rPr><w:del w:id=\"{id}\" {who}/></w:rPr></w:pPr>{inner}"
    ))
}

fn styled(style: &str, inner: &str) -> String {
    para(&format!("<w:pPr>{style}</w:pPr>{inner}"))
}

/// 注音：`outer` 是外层的格式，`base` 是底字的几截。
fn ruby(outer: &str, base: &str) -> String {
    let outer = match outer {
        "" => String::new(),
        look => format!("<w:rPr>{look}</w:rPr>"),
    };
    let above = dress("", "yin");
    format!(
        "<w:r>{outer}<w:ruby><w:rt>{above}</w:rt><w:rubyBase>{base}</w:rubyBase></w:ruby></w:r>"
    )
}

fn text(paragraph: ParagraphId, start: u32, end: u32, text: &str) -> EditChange {
    EditChange::Text(TextChange {
        paragraph,
        start,
        end,
        text: text.into(),
        before_anchors: false,
    })
}

/// 改一通，每一种选项都导、都核。
fn all_ways(book: &Book, change: impl Fn(&Desk)) -> [Built; 4] {
    let library = stock(book);
    let desk = library.desk();
    change(&desk);
    let now = desk.book(book, None);
    desk.close();
    ALL.map(|options| check(&now, options).unwrap_or_else(|why| panic!("{options:?}\n{why}")))
}

/// 全部接受以后，每个字怎么藏的。
fn sights(built: &Built, letters: &str) -> String {
    let all = dressed(&built.bytes, View::Accept).concat();
    let mine = all.iter().filter(|one| letters.contains(one.letter));
    mine.map(|one| one.sight).collect()
}

/// 稿面上藏着的字。
fn veiled(book: &Book) -> String {
    let mut out = String::new();
    for one in &book.paragraphs {
        let units: Vec<u16> = one.text.encode_utf16().collect();
        for anchor in &one.anchors {
            if let Anchored::Hidden { end, why } = anchor.what {
                assert_ne!(why, HiddenWhy::ZeroWidth);
                out += &String::from_utf16(&units[anchor.at as usize..end as usize]).unwrap();
            }
        }
    }
    out
}

#[test]
fn letters_under_a_ruby_are_hidden_by_their_own_look() {
    for veil in VEILS {
        // 外层有没有自己的格式，都照里层的算。
        for outer in ["", "<w:b/>"] {
            let base = dress(veil, "暗号") + &dress("", "明处");
            let body = plain("头一段。")
                + &para(&(dress("", "前头") + &ruby(outer, &base) + &dress("", "后头")))
                + &plain("末一段。");
            for choice in [IntoText, AsMarks] {
                let book = Book::open(docx(&body, &[]), choice);
                assert_eq!(veiled(&book), "暗号");
                // 只改第二个藏着的字：整个注音换掉，留着的头一个还藏着。
                for built in all_ways(&book, |desk| {
                    let one = desk.paragraphs()[1].id;
                    desk.edit(vec![text(one, 3, 4, "")]).unwrap();
                }) {
                    assert!(!sights(&built, "暗").contains('见'), "{veil}");
                    assert_eq!(sights(&built, "明处"), "见见");
                    assert!(built.lost.iter().all(|one| !one.body.contains('暗')));
                }
                // 挪走、拆开、并段。
                all_ways(&book, |desk| {
                    let now = desk.paragraphs();
                    let (paragraph, after) = (now[1].id, Some(now[2].id));
                    desk.edit(vec![EditChange::Move { paragraph, after }])
                        .unwrap();
                });
                all_ways(&book, |desk| {
                    let now = desk.paragraphs();
                    let (front, rear, kept) = (now[0].id, now[1].id, Half::Front);
                    desk.edit(vec![EditChange::Merge { front, rear, kept }])
                        .unwrap();
                });
            }
        }
    }
}

#[test]
fn a_ruby_in_a_paragraph_whose_mark_was_deleted_is_watched_too() {
    let shut = dress("<w:vanish/>", "暗语");
    // 前一段会露出来，提醒里引的后一段是注音，里层有藏着的字。
    let quoted = torn(1, UNSEEN, &dress("", "暗号"))
        + &para(&(ruby("", &(shut + &dress("", "明处"))) + &dress("", "的字")));
    // 会露出来的就是注音的底字。
    let shown = torn(1, UNSEEN, &ruby("", &dress("", "暗号"))) + &plain("明处的字");
    for shape in [quoted, shown] {
        let body = plain("头一段。") + &shape + &plain("末一段。");
        let file = docx(&body, &[("styles", STYLES)]);
        let book = Book::open(file.clone(), IntoText);
        // 原样照抄：说一声，不摘藏着的字。
        let built = check(&book, EDITS).unwrap();
        let said: Vec<&str> = built.lost.iter().map(|one| &*one.body).collect();
        assert_eq!(said.len(), 1, "{said:?}");
        assert!(said[0].contains("“明处的字”前面"), "{said:?}");
        assert!(said[0].contains("原来藏着的 2 个字会露出来"), "{said:?}");
        for choice in [IntoText, AsMarks] {
            let book = Book::open(file.clone(), choice);
            for built in all_ways(&book, |desk| {
                let one = desk.paragraphs()[0].id;
                desk.edit(vec![text(one, 1, 1, "新")]).unwrap();
            }) {
                assert!(!sights(&built, "暗号语").contains('见'));
                assert!(built.lost.is_empty());
            }
        }
    }
}

/// 一串样式：`S0` 写着隐藏，后面的一个照着一个，一共继承 `deep` 次。
fn chained(kind: &str, deep: usize) -> String {
    let mut out =
        format!("<w:style w:type=\"{kind}\" w:styleId=\"S0\"><w:rPr><w:vanish/></w:rPr></w:style>");
    for nth in 1..=deep {
        let before = nth - 1;
        out += &format!(
            "<w:style w:type=\"{kind}\" w:styleId=\"S{nth}\"><w:basedOn w:val=\"S{before}\"/></w:style>"
        );
    }
    out
}

#[test]
fn hidden_text_is_found_however_deep_the_styles_go() {
    let who = |kind: &str, id: &str| match kind {
        "paragraph" => styled(
            &format!("<w:pStyle w:val=\"{id}\"/>"),
            &dress("", "暗号在此"),
        ),
        _ => para(&dress(&format!("<w:rStyle w:val=\"{id}\"/>"), "暗号在此")),
    };
    let look = |styles: &str, body: &str| {
        let body = plain("头一段。") + body + &plain("末一段。");
        for choice in [IntoText, AsMarks] {
            let book = Book::open(docx(&body, &[("styles", styles)]), choice);
            assert_eq!(veiled(&book), "暗号在此", "{styles}");
            for built in all_ways(&book, |desk| {
                let now = desk.paragraphs();
                let (front, rear, kept) = (now[0].id, now[1].id, Half::Front);
                desk.edit(vec![
                    text(now[1].id, 2, 2, "新"),
                    EditChange::Merge { front, rear, kept },
                ])
                .unwrap();
            }) {
                assert_eq!(sights(&built, "暗号在此"), "藏藏藏藏");
            }
        }
    };
    for kind in ["paragraph", "character"] {
        for deep in [20, 21, 22, 300] {
            look(&chained(kind, deep), &who(kind, &format!("S{deep}")));
        }
        // 写坏了，绕成一圈的：说不准，当藏着。从圈里、圈外进去都一样。
        let one = |id: &str, based: &str, look: &str| {
            format!(
                "<w:style w:type=\"{kind}\" w:styleId=\"{id}\"><w:basedOn w:val=\"{based}\"/>\
                 <w:rPr>{look}</w:rPr></w:style>"
            )
        };
        let ring = one("A", "B", "")
            + &one("B", "C", "<w:vanish w:val=\"0\"/>")
            + &one("C", "A", "<w:vanish/>")
            + &one("Out", "A", "")
            + &one("Self", "Self", "<w:vanish/>");
        for id in ["A", "B", "C", "Out", "Self"] {
            look(&ring, &who(kind, id));
        }
    }
    // 圈里没有一处写隐藏的，和它没关系。
    let ring = "<w:style w:type=\"paragraph\" w:styleId=\"A\"><w:basedOn w:val=\"A\"/></w:style>";
    let body = styled("<w:pStyle w:val=\"A\"/>", &dress("", "明话"));
    let book = Book::open(docx(&body, &[("styles", ring)]), IntoText);
    assert_eq!(veiled(&book), "");
}

/// 正文的粗体和斜体：粗的加 `*`，斜的加 `/`。
fn stressed(built: &Built, view: View) -> Vec<String> {
    let line = |one: Vec<reader::Dressed>| {
        let all = one.iter().map(|one| {
            let mark = ["", "*", "/", "*/"][usize::from(one.bold) + 2 * usize::from(one.italic)];
            format!("{}{mark}", one.letter)
        });
        all.collect()
    };
    dressed(&built.bytes, view).into_iter().map(line).collect()
}

const STRESS: &str = "\
    <w:style w:type=\"paragraph\" w:styleId=\"Bold\"><w:rPr><w:b/></w:rPr></w:style>\
    <w:style w:type=\"paragraph\" w:styleId=\"Slant\"><w:rPr><w:i/></w:rPr></w:style>\
    <w:style w:type=\"character\" w:styleId=\"Strong\"><w:rPr><w:b/></w:rPr></w:style>\
    <w:style w:type=\"character\" w:styleId=\"Lean\"><w:rPr><w:i/></w:rPr></w:style>";

#[test]
fn bold_a_word_carries_itself_goes_along_when_paragraphs_join() {
    let strong = "<w:rStyle w:val=\"Strong\"/>";
    let lean = "<w:rStyle w:val=\"Lean\"/>";
    let bold = "<w:pStyle w:val=\"Bold\"/>";
    let slant = "<w:pStyle w:val=\"Slant\"/>";
    // 甲、丙的粗斜体在字上，跟着字走；乙、丁的跟着段落走，和 Word 里并段一样。
    let front = dress(strong, "甲") + &dress("", "乙") + &dress(lean, "丙");
    let rear = dress(strong, "戊") + &dress("", "丁") + &dress("<w:b w:val=\"0\"/>", "己");
    let body = plain("头一段。") + &para(&front) + &styled(bold, &rear) + &plain("末一段。");
    let slanted = plain("头一段。") + &para(&front) + &styled(slant, &rear) + &plain("末一段。");
    for (body, wanted) in [
        (&body, "甲*乙*丙*/戊丁*己"),
        (&slanted, "甲*/乙/丙/戊*/丁/己/"),
    ] {
        for choice in [IntoText, AsMarks] {
            let book = Book::open(docx(body, &[("styles", STRESS)]), choice);
            // 编辑留哪一段的号都一样：Word 里并段，段落样式总是照后一段的。
            for kept in [Half::Rear, Half::Front] {
                for built in all_ways(&book, |desk| {
                    let now = desk.paragraphs();
                    let (front, rear) = (now[1].id, now[2].id);
                    desk.edit(vec![EditChange::Merge { front, rear, kept }])
                        .unwrap();
                }) {
                    assert_eq!(stressed(&built, View::Accept)[1], wanted, "{kept:?}");
                }
            }
        }
    }
}

#[test]
fn bold_stays_when_the_author_joined_the_paragraphs() {
    let strong = dress("<w:rStyle w:val=\"Strong\"/>", "甲") + &dress("", "乙");
    let bold = "<w:pStyle w:val=\"Bold\"/>";
    let body = plain("头一段。")
        + &torn(1, "", &strong)
        + &styled(bold, &dress("", "后一段"))
        + &plain("末一段。");
    for choice in [IntoText, AsMarks] {
        let book = Book::open(docx(&body, &[("styles", STRESS)]), choice);
        let built = all_ways(&book, |desk| {
            let one = desk.paragraphs()[0].id;
            desk.edit(vec![text(one, 1, 1, "新")]).unwrap();
        });
        // 转成标记的，删掉段落标记只写成一条说明，两段还是两段。
        let joined = stressed(&built[1], View::Accept);
        assert_eq!(
            joined[1],
            ["甲*乙", "甲*乙*后*一*段*"][usize::from(choice == IntoText)]
        );
        assert_eq!(stressed(&built[1], View::Reject)[1], "甲*乙");
    }
    // 原样照抄的，说一声。
    let book = Book::open(docx(&body, &[("styles", STRESS)]), IntoText);
    let built = check(&book, EDITS).unwrap();
    assert_eq!(built.lost.len(), 1);
    assert!(
        built.lost[0].body.contains("1 个字的粗体、斜体会变"),
        "{}",
        built.lost[0].body
    );
}

/// 藏着的、看得见的、藏着的三段，前两个段落标记都是作者删掉的：都接受了并到末一段还藏着，只接受头一处
/// 却会露出来。
#[test]
fn words_that_show_when_only_one_deletion_is_accepted_are_told_of() {
    let body = plain("头一段。")
        + &torn(1, UNSEEN, &dress("", "暗号"))
        + &torn(2, "", &dress("", "明处的字"))
        + &styled(UNSEEN, &dress("", "暗语"))
        + &plain("末一段。");
    let file = docx(&body, &[("styles", STYLES)]);
    let book = Book::open(file.clone(), IntoText);
    let built = check(&book, EDITS).unwrap();
    let said: Vec<&str> = built.lost.iter().map(|one| &*one.body).collect();
    assert_eq!(said.len(), 2, "{said:?}");
    assert!(said[0].contains("“明处的字”前面"), "{said:?}");
    assert!(said[0].contains("原来藏着的 2 个字会露出来"), "{said:?}");
    assert!(said[1].contains("原来看得见的 4 个字会看不见"), "{said:?}");
    // 要写文件的：只接受头一处，也不露。
    for choice in [IntoText, AsMarks] {
        let book = Book::open(file.clone(), choice);
        for built in all_ways(&book, |desk| {
            let one = desk.paragraphs()[0].id;
            desk.edit(vec![text(one, 1, 1, "新")]).unwrap();
        }) {
            let mut parts = reader::unzip(&built.bytes);
            let main = String::from_utf8(parts.remove("word/document.xml").unwrap()).unwrap();
            // 后一处删掉的标记先不接受：当它没有删。
            let from = main.find('暗').unwrap();
            let own = &main[main[..from].rfind("<w:r>").unwrap()..from];
            let kept = !main.contains("<w:del ") || own.contains("<w:vanish/>");
            assert!(kept, "{main}");
        }
    }
}

/// 新打的字各照原来的字认格式，认到的地方不一样、样子一样的，连着写成一截，别把一个词切碎。
/// 样子不一样的才分开。
#[test]
fn new_words_that_look_alike_are_written_in_one_piece() {
    for (bold, whole) in [("", true), ("<w:b/>", false)] {
        let body = [
            styled("", &dress(bold, "灯")),
            plain("亮着。"),
            plain("石桥边。"),
        ];
        let mut book = Book::open(docx(&body.concat(), &[]), IntoText);
        book.change(0, 0, 1, "");
        book.change(2, 1, 2, "");
        book.suggest(2, "边", "灯桥");
        let built = book.export(SHOWN);
        let body = String::from_utf8(reader::unzip(&built.bytes)["word/document.xml"].clone());
        let body = body.unwrap();
        assert_eq!(body.contains(">灯桥</w:t>"), whole, "{body}");
        if !whole {
            assert!(
                body.contains("<w:rPr><w:b/></w:rPr><w:t xml:space=\"preserve\">灯</w:t>"),
                "{body}"
            );
        }
    }
}
