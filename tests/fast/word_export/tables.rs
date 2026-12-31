//! 表格样式带的隐藏。真 Word 里量过：整张表的和段落样式、文字样式一样，各算藏或不藏，单数个藏就是藏；
//! 只写在头一行、头一列这类条件里的算不准，一律当藏着，动过的直接写成藏着，另外列出来。

use ai7_docx::{
    export::{BlockedWhy, Built, ExportOptions, Failed, Lost},
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::{
    error::{EditInvalid, ErrorKind},
    ids::{MarkId, ParagraphId},
    ops::{
        manuscript::{Anchored, EditChange, Half, TextChange},
        marks::{MarkKind, NewMark},
    },
    position::Position,
};

use super::{
    Book,
    library::{Desk, stock},
    make::{docx, para, plain},
    reader::{self, View, dressed},
    veils::{ALL, EDITS, PLAIN, SHOWN, STYLES, check, dress, listed_right},
};

const HIDE: &str = "<w:rPr><w:vanish/></w:rPr>";
const SHOW: &str = "<w:rPr><w:vanish w:val=\"0\"/></w:rPr>";
const UNSEEN: &str = "<w:pStyle w:val=\"Unseen\"/>";
const DIRECT: &str = "<w:vanish w:val=\"0\"/>";

fn shape(id: &str, based: &str, inner: &str) -> String {
    let based = match based {
        "" => String::new(),
        id => format!("<w:basedOn w:val=\"{id}\"/>"),
    };
    format!(
        "<w:style w:type=\"table\" w:styleId=\"{id}\"><w:name w:val=\"x{id}\"/>{based}{inner}</w:style>"
    )
}

fn when(which: &str, look: &str) -> String {
    format!("<w:tblStylePr w:type=\"{which}\">{look}</w:tblStylePr>")
}

/// [`STYLES`] 里的 Ghost 整张表写了隐藏；这里再加几种。
fn styles() -> String {
    [
        STYLES.to_string(),
        shape("Child", "Ghost", ""),
        shape("Cleared", "Ghost", SHOW),
        shape("Again", "Cleared", HIDE),
        shape("Whole", "", &when("wholeTable", HIDE)),
        shape("Head", "", &when("firstRow", HIDE)),
        shape("HeadChild", "Head", ""),
        // 整张表藏着，头一行写明不藏。
        shape("Bare", "Ghost", &when("firstRow", SHOW)),
    ]
    .concat()
}

fn styled(style: &str, inner: &str) -> String {
    para(&format!("<w:pPr>{style}</w:pPr>{inner}"))
}

/// 一段，段落标记是作者删掉的。
fn torn(id: u32, style: &str, inner: &str) -> String {
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    para(&format!(
        "<w:pPr>{style}<w:rPr><w:del w:id=\"{id}\" {who}/></w:rPr></w:pPr>{inner}"
    ))
}

/// 一列的表，`cells` 一格一行。
fn table(style: &str, cells: &[&str]) -> String {
    let style = match style {
        "" => String::new(),
        id => format!("<w:tblStyle w:val=\"{id}\"/>"),
    };
    let rows = cells.iter();
    let rows: String = rows
        .map(|one| format!("<w:tr><w:tc>{one}</w:tc></w:tr>"))
        .collect();
    format!("<w:tbl><w:tblPr>{style}</w:tblPr><w:tblGrid><w:gridCol/></w:tblGrid>{rows}</w:tbl>")
}

fn text(paragraph: ParagraphId, at: u32, text: &str) -> EditChange {
    EditChange::Text(TextChange {
        paragraph,
        start: at,
        end: at,
        text: text.into(),
        before_anchors: false,
    })
}

/// 改一通，现稿和存下的这一版各导一遍，每一种选项都核。给出现稿的四份。
fn all_ways(book: &Book, change: impl Fn(&Desk)) -> [Built; 4] {
    let library = stock(book);
    let desk = library.desk();
    change(&desk);
    let saved = desk.save("改好的");
    let all = |book: &Book, old: bool| {
        ALL.map(|options| {
            check(book, options).unwrap_or_else(|why| panic!("旧版 {old} {options:?}\n{why}"))
        })
    };
    let now = all(&desk.book(book, None), false);
    let last = desk.paragraphs().pop().unwrap();
    desk.edit(vec![text(last.id, 0, "后来又添的。")]).unwrap();
    all(&desk.book(book, Some(saved)), true);
    desk.close();
    now
}

fn body(built: &Built) -> String {
    String::from_utf8(reader::unzip(&built.bytes)["word/document.xml"].clone()).unwrap()
}

/// `words` 这几个字在文件里照这种读法各是什么样子。
fn sights(bytes: &[u8], view: View, words: &str) -> String {
    let all = dressed(bytes, view).concat();
    let mine = all.iter().filter(|one| words.contains(one.letter));
    mine.map(|one| one.sight).collect()
}

/// `words` 所在的那个 run 直接写的格式。
fn look(built: &Built, words: &str) -> String {
    let body = body(built);
    let at = body
        .find(words)
        .unwrap_or_else(|| panic!("没有 {words}：{body}"));
    let run = body[..at].rfind("<w:r>").unwrap();
    body[run..at].to_string()
}

/// 稿面上标着藏的字。
fn veiled(book: &Book) -> String {
    let mut out = String::new();
    for one in &book.paragraphs {
        for anchor in &one.anchors {
            if let Anchored::Hidden { end, .. } = anchor.what {
                let all = one.text.chars().skip(anchor.at as usize);
                out.extend(all.take((end - anchor.at) as usize));
            }
        }
    }
    out
}

/// 几层样式、直接写的，各种搭配都照真 Word 的规矩算：测试自己的读法和收稿一样。
#[test]
fn a_table_style_counts_like_any_other_style() {
    // 样式，整张表算不算藏；算不准的没有。
    let tables = [
        ("", Some(false)),
        ("Ghost", Some(true)),
        ("Child", Some(true)),
        ("Cleared", Some(false)),
        ("Again", Some(true)),
        ("Whole", Some(false)),
        ("Head", None),
        ("HeadChild", None),
        ("Bare", None),
    ];
    let mut letters = (0x4E00..).filter_map(char::from_u32);
    let mut wanted = String::new();
    let mut out = String::new();
    for (id, hides) in tables {
        let mut cell = String::new();
        for (paragraph, one) in [("", false), (UNSEEN, true)] {
            for (word, two) in [("", false), ("<w:rStyle w:val=\"Veiled\"/>", true)] {
                for (direct, own) in [
                    ("", None),
                    ("<w:vanish/>", Some(true)),
                    (DIRECT, Some(false)),
                ] {
                    let letter = letters.next().unwrap();
                    let look = format!("{word}{direct}");
                    cell += &styled(paragraph, &dress(&look, &letter.to_string()));
                    let sum = hides.is_none_or(|hides| hides ^ one ^ two);
                    if own.unwrap_or(sum) {
                        wanted.push(letter);
                    }
                }
            }
        }
        out += &(table(id, &[&cell]) + &plain("。"));
    }
    let file = docx(&out, &[("styles", &styles())]);
    let read = dressed(&file, View::Accept).concat();
    let read = read.iter().filter(|one| one.sight == '藏');
    assert_eq!(read.map(|one| one.letter).collect::<String>(), wanted);
    for choice in [IntoText, AsMarks] {
        let book = Book::open(file.clone(), choice);
        assert_eq!(veiled(&book), wanted);
        all_ways(&book, |desk| {
            let last = desk.paragraphs().pop().unwrap().id;
            desk.edit(vec![text(last, 0, "新")]).unwrap();
        });
    }
}

/// 没写用哪个样式的表格照默认的那个；套在里面的表只看自己的，外层藏不藏都不管。
#[test]
fn a_table_inside_a_table_looks_only_at_its_own_style() {
    let inner = |id: &str, words: &str| table(id, &[&plain(words)]) + &plain("");
    let nested = |id: &str, own: &str, words: &str| {
        let cell = plain(own) + &inner(if id == "Ghost" { "Cleared" } else { "Ghost" }, words);
        table(id, &[&(cell + &plain(own))])
    };
    let out = nested("Ghost", "外藏", "里明") + &plain("间") + &nested("Cleared", "外明", "里藏");
    let usual = styles().replace(
        "<w:style w:type=\"table\" w:styleId=\"Ghost\">",
        "<w:style w:type=\"table\" w:default=\"1\" w:styleId=\"Ghost\">",
    );
    let file = docx(
        &(out + &plain("又") + &table("", &[&plain("默认")]) + &plain("末")),
        &[("styles", &usual)],
    );
    for choice in [IntoText, AsMarks] {
        let book = Book::open(file.clone(), choice);
        assert_eq!(veiled(&book), "外藏外藏里藏默认");
        all_ways(&book, |desk| {
            let last = desk.paragraphs().pop().unwrap().id;
            desk.edit(vec![text(last, 0, "新")]).unwrap();
        });
    }
}

/// 格子里的字现在改不了：并不进、挪不进、挪不出、换不了层级；硬造一份动过格子的稿子，也导不出。
/// 靠样式藏着的字要进出表格，只剩作者自己删了段落标记这一条路，见下面几条。
#[test]
fn nothing_goes_in_or_out_of_a_table() {
    for id in ["Ghost", "Head"] {
        let cell = plain("甲格") + &styled(UNSEEN, &dress("", "格里"));
        let out = styled(UNSEEN, &dress("", "暗号"))
            + &para(&dress("<w:rStyle w:val=\"Veiled\"/>", "暗语"))
            + &table(id, &[&cell, &plain("乙格")])
            + &plain("末段。");
        let book = Book::open(docx(&out, &[("styles", &styles())]), IntoText);
        let library = stock(&book);
        let desk = library.desk();
        let now = desk.paragraphs();
        let id = |at: usize| now[at].id;
        let merge = |front: usize, kept| EditChange::Merge {
            front: id(front),
            rear: id(front + 1),
            kept,
        };
        let shift = |from: usize, after: usize| EditChange::Move {
            paragraph: id(from),
            after: Some(id(after)),
        };
        let changes = [
            text(id(4), 0, "暗号"),
            merge(1, Half::Front),
            merge(1, Half::Rear),
            merge(2, Half::Rear),
            merge(4, Half::Front),
            shift(0, 2),
            shift(1, 3),
            shift(3, 5),
            EditChange::Remove { paragraph: id(2) },
            EditChange::Level {
                paragraph: id(2),
                level: 1,
            },
        ];
        for change in changes {
            let said = format!("{change:?}");
            let refused = desk.edit(vec![change]).unwrap_err();
            let wanted = ErrorKind::EditInvalid(EditInvalid::ReadOnly);
            assert_eq!(refused, wanted, "{said}");
        }
        desk.close();
        let ways: [fn(&mut Book); 4] = [
            |book| book.change(4, 0, 0, "暗号"),
            |book| book.shift(0, 3),
            |book| book.shift(3, 5),
            |book| book.remove(3),
        ];
        for way in ways {
            let mut book = Book::open(docx(&out, &[("styles", &styles())]), IntoText);
            way(&mut book);
            for options in ALL {
                let Err(Failed::Blocked(blocked)) = book.build(options) else {
                    panic!("动过格子的稿子导出去了");
                };
                assert_eq!(blocked.why, BlockedWhy::Table);
            }
        }
    }
}

/// 作者删了格子里的段落标记，两段的段落样式不一样：并过去以后，藏着的不许露，看得见的不许藏。
#[test]
fn words_joined_in_a_hidden_table_look_as_before() {
    for id in ["Ghost", "Child", "Again"] {
        // 只有表格写了隐藏的藏着，段落也写了的看得见。
        let cell = torn(1, "", &dress("", "暗号")) + &styled(UNSEEN, &dress("", "明文"));
        let back = torn(2, UNSEEN, &dress("", "显见")) + &plain("密语");
        let out = plain("头一段。") + &table(id, &[&plain("首"), &cell, &back]) + &plain("末段。");
        let file = docx(&out, &[("styles", &styles())]);
        for choice in [IntoText, AsMarks] {
            let book = Book::open(file.clone(), choice);
            assert_eq!(veiled(&book), "首暗号密语");
            let all = all_ways(&book, |desk| {
                let one = desk.paragraphs()[0].id;
                desk.edit(vec![text(one, 1, "新")]).unwrap();
            });
            for built in &all {
                for view in [View::Accept, View::Reject] {
                    assert_eq!(sights(&built.bytes, view, "暗号密语"), "藏藏藏藏");
                    assert_eq!(sights(&built.bytes, view, "明文显见"), "见见见见");
                }
                assert!(built.lost.is_empty(), "{:?}", built.lost);
            }
            // 转成标记收的，作者删掉的段落标记另写成说明，不会照抄。
            if choice == AsMarks {
                continue;
            }
            // 一处也没改的，照抄；接受以后会变样的要说。
            let built = check(&book, EDITS).unwrap();
            assert_eq!(
                body(&built),
                String::from_utf8(reader::unzip(&file)["word/document.xml"].clone()).unwrap()
            );
            let said: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
            assert_eq!(said.len(), 2, "{said:?}");
            assert!(said[0].contains("原来藏着的 2 个字会露出来"), "{said:?}");
            assert!(said[1].contains("原来看得见的 2 个字会看不见"), "{said:?}");
        }
    }
}

/// 套表：外层一段的段落标记删掉了，后面紧跟里面那张表。接受以后字并进里面那张表的第一格，照那张表算
/// 藏不藏，和真 Word 一样。原来藏着的不许因此露出来。
#[test]
fn words_before_a_table_inside_a_table_join_its_first_cell() {
    for (outer, inner, own, joined, said) in [
        ("Ghost", "Cleared", "藏", "见", "原来藏着的 2 个字会露出来"),
        (
            "Cleared",
            "Ghost",
            "见",
            "藏",
            "原来看得见的 2 个字会看不见",
        ),
    ] {
        let within = table(inner, &[&plain("里头"), &plain("下行")]);
        let cell = torn(1, "", &dress("", "并过")) + &within + &plain("外尾");
        let out = plain("起。") + &table(outer, &[&cell]) + &plain("末。");
        let file = docx(&out, &[("styles", &styles())]);
        let lines = ["起。", "并过里头", "下行", "外尾", "末。"];
        assert_eq!(reader::laid(&file, View::Accept), lines);
        for choice in [IntoText, AsMarks] {
            let book = Book::open(file.clone(), choice);
            // 转成标记收的，段落标记先不当删掉。
            let all = book.paragraphs.iter().map(|one| &*one.text);
            let all: Vec<_> = all.collect();
            match choice {
                IntoText => assert_eq!(all, lines),
                AsMarks => assert_eq!(all, ["起。", "并过", "里头", "下行", "外尾", "末。"]),
            }
            let all = all_ways(&book, |desk| {
                let one = desk.paragraphs()[0].id;
                desk.edit(vec![text(one, 1, "新")]).unwrap();
            });
            // 别处改过的：并过去的照原来的样子，里面那张表的也不变。
            for built in &all {
                for view in [View::Accept, View::Reject] {
                    assert_eq!(sights(&built.bytes, view, "并过"), own.repeat(2));
                    assert_eq!(sights(&built.bytes, view, "里头下行"), joined.repeat(4));
                }
                assert!(built.lost.is_empty(), "{:?}", built.lost);
            }
            if choice == AsMarks {
                continue;
            }
            // 一处也没改的照抄，接受以后会变样的要说。
            let built = check(&book, EDITS).unwrap();
            assert_eq!(
                body(&built),
                String::from_utf8(reader::unzip(&file)["word/document.xml"].clone()).unwrap()
            );
            assert_eq!(sights(&built.bytes, View::Accept, "并过"), joined.repeat(2));
            let all: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
            assert_eq!(all.len(), 1, "{all:?}");
            assert!(all[0].contains(said), "{all:?}");
        }
    }
}

/// 外面那张表算得准、里面那张算不准：并进去以后藏不藏就说不准了，照抄的要提醒；反过来，原来就说不准的
/// 并进算得准的，补写了隐藏的要列出来。
#[test]
fn words_joining_an_inner_table_that_cannot_be_told_are_told_of() {
    for (outer, inner, told, listed) in [
        ("Ghost", "Head", Some("可能会露出来"), false),
        ("Head", "Cleared", Some("会露出来"), true),
        ("Head", "Ghost", None, true),
        // 里外写着一样的样式，也不是同一格，算出来藏不藏各是各的。
        ("Head", "Head", Some("可能会露出来"), true),
        // 里面那一格套在内容控件里的也一样。
        ("Head", "Head 控件", Some("可能会露出来"), true),
    ] {
        let (inner, wrapped) = match inner.split_once(' ') {
            Some((inner, _)) => (inner, true),
            None => (inner, false),
        };
        let mut within = table(inner, &[&plain("里头")]);
        if wrapped {
            within = within.replace("<w:tc>", "<w:sdt><w:sdtContent><w:tc>");
            within = within.replace("</w:tc>", "</w:tc></w:sdtContent></w:sdt>");
        }
        let cell = torn(1, "", &dress("", "并过")) + &within + &plain("外尾");
        let out = plain("起。") + &table(outer, &[&cell]) + &plain("末。");
        let mut book = Book::open(docx(&out, &[("styles", &styles())]), IntoText);
        let built = check(&book, EDITS).unwrap();
        let all: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
        assert_eq!(all.len(), usize::from(told.is_some()), "{all:?}");
        if let Some(how) = told {
            let how = format!("原来藏着的 2 个字{how}");
            assert!(all[0].contains(&how), "{all:?}");
        }
        // 收掉修订的净稿：并进去了，藏着的写明藏着。
        let built = check(&book, ExportOptions::CLEAN).unwrap();
        assert!(look(&built, "并过").contains("<w:vanish/>"));
        let all: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
        assert_eq!(all.len(), usize::from(listed), "{all:?}");
        if listed {
            assert!(
                all[0].contains("这里动过的 2 个字原来藏不藏说不准"),
                "{all:?}"
            );
        }
        // 改了表外面的一段：并过去会露、说不准的那几个字重写，写明藏着；本来就藏着的不用写。
        book.replace(0, "起", "启");
        let built = check(&book, EDITS).unwrap();
        let written = look(&built, "并过").contains("<w:vanish/>");
        assert_eq!(written, told.is_some(), "{outer} {inner}");
    }
}

/// 要藏的字这次并了段、新写的，落在带隐藏的表格里就直接写上隐藏，算出来本来就藏的也写；没动的不写。
/// 要显示的，算出来就显示的不多写。
#[test]
fn hidden_words_written_in_a_hidden_table_say_so_themselves() {
    let cell = torn(1, "", &dress("", "暗号")) + &plain("密语");
    let shown = torn(2, UNSEEN, &dress("", "显见")) + &styled(UNSEEN, &dress("", "明文"));
    let out =
        plain("头一段。") + &table("Ghost", &[&cell, &shown, &plain("旧字")]) + &plain("末段。");
    let book = Book::open(docx(&out, &[("styles", &styles())]), IntoText);
    let all = all_ways(&book, |desk| {
        let now = desk.paragraphs();
        desk.edit(vec![text(now[0].id, 1, "新")]).unwrap();
        let at = now.iter().position(|one| one.text == "旧字").unwrap();
        let new = NewMark {
            id: MarkId::random(),
            kind: MarkKind::Suggestion,
            position: Position {
                paragraph: now[at].id,
                start: 0,
                end: 1,
            },
            replacement: Some("换过".into()),
            body: None,
        };
        desk.add(vec![new], None);
    });
    // 净稿里两段真的并了。
    assert!(look(&all[0], "暗号").contains("<w:vanish/>"));
    assert!(!look(&all[0], "密语").contains("vanish"));
    for built in &all {
        assert!(!look(built, "显见").contains("vanish"));
        assert!(!look(built, "明文").contains("vanish"));
    }
    for built in &all[2..] {
        assert!(look(built, "换过").contains("<w:vanish/>"));
    }
}

/// 带隐藏的表格里，编辑在一段末尾新打的字，碰巧和他在表格外面删掉的一个字一样：不能当成那一段并了过来，
/// 前面没有动的字照旧不写隐藏，导得出去。
#[test]
fn a_new_letter_like_one_struck_elsewhere_does_not_make_the_cell_a_stranger() {
    let out = plain("头一段潮。")
        + &table("Ghost", &[&plain("旧字船"), &plain("别的")])
        + &plain("末段。");
    let book = Book::open(docx(&out, &[("styles", &styles())]), AsMarks);
    for words in ["潮", "潮议", "议潮"] {
        let all = all_ways(&book, |desk| {
            let now = desk.paragraphs();
            desk.retype(now[0].id, "潮", "");
            let at = now.iter().position(|one| one.text == "旧字船").unwrap();
            let new = NewMark {
                id: MarkId::random(),
                kind: MarkKind::Suggestion,
                position: Position {
                    paragraph: now[at].id,
                    start: 2,
                    end: 3,
                },
                replacement: Some(words.into()),
                body: None,
            };
            desk.add(vec![new], None);
        });
        for built in &all[2..] {
            assert!(!look(built, "旧字").contains("vanish"), "{words}");
        }
    }
}

/// 只要显示的字本来就显示，另写颜色、底色时不带上“不隐藏”：条件里带隐藏的地方多写这一个，Word 导成
/// PDF 反而没有字。
#[test]
fn showing_words_are_not_told_to_show_again() {
    let black = "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"000000\"/>";
    let white = dress("<w:color w:val=\"FFFFFF\"/>", "白字");
    let out = plain("头一段。") + &torn(1, black, &white) + &plain("后段。");
    for choice in [IntoText, AsMarks] {
        let book = Book::open(docx(&out, &[("styles", &styles())]), choice);
        let all = all_ways(&book, |desk| {
            let one = desk.paragraphs()[1].id;
            desk.edit(vec![text(one, 1, "新")]).unwrap();
        });
        for built in &all {
            assert!(!body(built).contains("vanish"), "{}", body(built));
        }
        // 作者的修订还在的，字要两头都看得见，颜色、底色另写在字上。
        assert!(choice == AsMarks || look(&all[1], "白").contains("w:shd"));
    }
}

/// 只在头一行写隐藏的表格算不准：靠样式的字并了段就写成藏着，列给编辑看，不引那几个字；直接写明的照
/// 写明的；一处没改的照抄，也说一声。
#[test]
fn words_joined_where_a_table_cannot_be_told_are_hidden_and_listed() {
    for id in ["Head", "HeadChild", "Bare"] {
        let mixed = dress("", "暗号") + &dress(DIRECT, "明写") + &dress("<w:vanish/>", "死藏");
        let cell = torn(1, UNSEEN, &mixed) + &plain("密语");
        let still = plain("不动");
        let out = plain("头一段。") + &table(id, &[&still, &cell]) + &plain("末段。");
        let file = docx(&out, &[("styles", &styles())]);
        for choice in [IntoText, AsMarks] {
            let book = Book::open(file.clone(), choice);
            assert_eq!(veiled(&book), "不动暗号死藏密语");
            let all = all_ways(&book, |desk| {
                let one = desk.paragraphs()[0].id;
                desk.edit(vec![text(one, 1, "新")]).unwrap();
            });
            for built in &all {
                // 当标记收的，改过的文件里两段还是两段，段落标记没有删，字也就没有动。
                let apart = choice == AsMarks && !body(built).contains("<w:del ");
                let said: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
                assert!(!look(built, "明写").contains("<w:vanish/>"));
                assert!(!look(built, "不动").contains("vanish"));
                assert!(!look(built, "密语").contains("vanish"));
                if look(built, "暗号").contains("<w:vanish/>") {
                    assert_eq!(said.len(), 1, "{said:?}");
                    assert!(said[0].contains("2 个字"), "{said:?}");
                    assert!(built.lost[0].author.is_empty());
                    for word in ["暗", "号", "密", "死"] {
                        assert!(!said[0].contains(word), "{said:?}");
                    }
                } else {
                    assert!(apart, "{choice:?} {}", body(built));
                    assert!(said.is_empty(), "{said:?}");
                }
            }
            // 转成标记收的，作者删掉的段落标记另写成说明，不会照抄。
            if choice == AsMarks {
                continue;
            }
            let built = check(&book, EDITS).unwrap();
            assert_eq!(
                body(&built),
                String::from_utf8(reader::unzip(&file)["word/document.xml"].clone()).unwrap()
            );
            let said: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
            assert_eq!(said.len(), 1, "{said:?}");
            assert!(
                said[0].contains("原来藏着的 2 个字可能会露出来"),
                "{said:?}"
            );
        }
    }
}

/// 列出来的几个字，照实际补写的算：注音外面写着不藏、底下的字没写的，照底下的；别人另外删掉的也算。
#[test]
fn every_word_hidden_where_a_table_cannot_be_told_is_counted() {
    let ruby = |outer: &str| {
        let look = match outer {
            "" => String::new(),
            look => format!("<w:rPr>{look}</w:rPr>"),
        };
        format!(
            "<w:r>{look}<w:ruby><w:rt><w:r><w:t>yin</w:t></w:r></w:rt>\
             <w:rubyBase><w:r><w:t>音注</w:t></w:r></w:rubyBase></w:ruby></w:r>"
        )
    };
    let who = "w:author=\"乙\" w:date=\"2026-01-02T00:00:00Z\"";
    let gone = |inner: String| {
        let inner = inner
            .replace("w:t>", "w:delText>")
            .replace("<w:t ", "<w:delText ");
        format!("<w:del w:id=\"7\" {who}>{inner}</w:del>")
    };
    let cases = [
        // 注音：外面写了不藏，底下的两个字什么也没写。
        (ruby(DIRECT), 2),
        (ruby(""), 2),
        (ruby("<w:vanish/>"), 2),
        // 乙另外删掉的，旁边一个直接写了不藏。
        (gone(dress("", "暗号三")) + &dress(DIRECT, "明"), 3),
        // 乙删掉的里面有写明了的，不用补。
        (
            gone(dress("", "暗号") + &dress("<w:vanish/>", "死藏")) + &dress(DIRECT, "明"),
            2,
        ),
        (gone(dress("", "暗号")) + &dress("", "又两个"), 5),
    ];
    for (inner, count) in cases {
        let cell = torn(1, "", &inner) + &styled(UNSEEN, &dress("", "密语"));
        let out = plain("头一段。") + &table("Head", &[&plain("首"), &cell]) + &plain("末段。");
        let file = docx(&out, &[("styles", &styles())]);
        let book = Book::open(file, IntoText);
        let all = all_ways(&book, |desk| {
            let one = desk.paragraphs()[0].id;
            desk.edit(vec![text(one, 1, "新")]).unwrap();
        });
        let said: Vec<_> = all[1].lost.iter().map(|one| &*one.body).collect();
        assert_eq!(said.len(), 1, "{inner} {said:?}");
        let wanted = format!("这里动过的 {count} 个字");
        assert!(said[0].contains(&wanted), "{inner} {said:?}");
    }
}

/// 甲格有编辑的建议、换上好几个字，乙格补写了注音底下的隐藏：乙格那条要是没有列，不能拿甲格换上的字来抵。
#[test]
fn a_suggestion_in_one_cell_does_not_excuse_another() {
    let ruby = "<w:r><w:ruby><w:rt><w:r><w:t>yin</w:t></w:r></w:rt>\
                <w:rubyBase><w:r><w:t>音注</w:t></w:r></w:rubyBase></w:ruby></w:r>";
    let cell = torn(1, "", ruby) + &styled(UNSEEN, &dress("", "密语"));
    let out = plain("头一段。") + &table("Head", &[&plain("甲格的字"), &cell]) + &plain("末段。");
    let file = docx(&out, &[("styles", &styles())]);
    let mut book = Book::open(file, IntoText);
    book.replace(0, "头", "开");
    let first = book.find("甲格的字");
    book.suggest(first, "格的", "换上好几个字");
    let mut built = check(&book, SHOWN).unwrap();
    let all = built.lost.len();
    built
        .lost
        .retain(|one| !one.body.contains("这里动过的 2 个字"));
    assert_eq!(built.lost.len(), all - 1);
    listed_right(&book, SHOWN, &built).unwrap_err();
}

/// 别处写了一模一样的字、表里套着表的，少列哪一条都看得出来。
#[test]
fn every_listing_counts_for_its_own_cell_and_its_own_words() {
    let ruby = "<w:r><w:ruby><w:rt><w:r><w:t>yin</w:t></w:r></w:rt>\
                <w:rubyBase><w:r><w:t>音注</w:t></w:r></w:rubyBase></w:ruby></w:r>";
    let cell = torn(1, "", ruby) + &styled(UNSEEN, &dress("", "密语"));
    let words = "甲格的字";
    let [shown, doubted, veiled] = [
        para(&dress(DIRECT, words)),
        plain(words),
        para(&dress("<w:vanish/>", words)),
    ];
    let within = shown.clone() + &cell;
    let inner = cell.replace("w:id=\"1\"", "w:id=\"2\"");
    let nested = cell.clone() + &table("Head", &[&inner]) + &plain("外层");
    let deep = shown.clone() + &table("Head", &[&cell]) + &plain("外层");
    let other = plain("别的");
    // 各格的字，要列几条。
    let cases = [
        // 甲格换上一样的字：看得见的、说不准的、直接写着隐藏的。
        ([&shown, &cell], 1),
        ([&doubted, &cell], 2),
        ([&veiled, &cell], 1),
        // 就换在同一格里。
        ([&other, &within], 1),
        // 外层和套着的表各有一处，字一样；套着的有一处，外层换上一样的字。
        ([&shown, &nested], 2),
        ([&other, &deep], 1),
    ];
    for (cells, count) in cases {
        let cells = cells.map(|one| &**one);
        let out = plain("头一段。") + &table("Head", &cells) + &plain("末段。");
        let file = docx(&out, &[("styles", &styles())]);
        let mut book = Book::open(file, IntoText);
        book.replace(0, "头", "开");
        let first = book.find("甲格的字");
        book.suggest(first, "格的", "音注音注");
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap();
            let named = |one: &Lost| one.body.contains("段在表格里");
            assert_eq!(
                built.lost.iter().filter(|one| named(one)).count(),
                count,
                "{cells:?}"
            );
            for nth in (0..built.lost.len()).filter(|&nth| named(&built.lost[nth])) {
                let mut less = check(&book, options).unwrap();
                less.lost.remove(nth);
                let missed = listed_right(&book, options, &less).is_err();
                assert!(missed, "{options:?} 第 {nth} 条 {cells:?}");
            }
        }
    }
}

/// 有一处套表算不清是谁动的，只放过字并进去的那一格：别的格少列了照样看得出来。
#[test]
fn a_cell_that_cannot_be_told_does_not_excuse_the_others() {
    let within = table("Cleared", &[&plain("里头")]);
    let nested = torn(1, "", &dress("", "并过")) + &within + &plain("外尾");
    let other = torn(2, "", &dress("", "音注")) + &styled(UNSEEN, &dress("", "密语"));
    let out = plain("起。") + &table("Head", &[&nested]) + &plain("当中。");
    let out = out + &table("Head", &[&plain("首"), &other]) + &plain("末。");
    let book = Book::open(docx(&out, &[("styles", &styles())]), IntoText);
    let mut built = check(&book, ExportOptions::CLEAN).unwrap();
    let said = |one: &Lost, at: usize| one.body.contains(&format!("第 {at} 段在表格里"));
    let all: Vec<_> = built.lost.iter().map(|one| one.body.clone()).collect();
    let nth = (0..all.len()).rfind(|&nth| all[nth].contains("段在表格里"));
    assert_eq!(all.len(), 2, "{all:?}");
    let one = built.lost.remove(nth.unwrap());
    assert!(!said(&one, 2), "{all:?}");
    listed_right(&book, ExportOptions::CLEAN, &built).unwrap_err();
}

/// 同一格里本来就有一个直接写着隐藏的同样的字：没有把它换掉、另抄一份，就不能拿它来抵补写的那一个。
#[test]
fn a_letter_already_hidden_does_not_excuse_another_like_it() {
    let ruby = "<w:r><w:ruby><w:rt><w:r><w:t>yin</w:t></w:r></w:rt>\
                <w:rubyBase><w:r><w:t>音</w:t></w:r></w:rubyBase></w:ruby></w:r>";
    let cell = torn(1, "", ruby) + &styled(UNSEEN, &dress("", "密语"));
    let cell = para(&dress("<w:vanish/>", "音")) + &cell;
    let out = plain("头一段。") + &table("Head", &[&plain("首"), &cell]) + &plain("末段。");
    let mut book = Book::open(docx(&out, &[("styles", &styles())]), IntoText);
    book.replace(0, "头", "开");
    for options in [SHOWN, PLAIN] {
        let mut built = check(&book, options).unwrap();
        let all: Vec<_> = built.lost.iter().map(|one| one.body.clone()).collect();
        assert_eq!(all.len(), 1, "{all:?}");
        assert!(all[0].contains("这里动过的 1 个字"), "{all:?}");
        built.lost.clear();
        listed_right(&book, options, &built).unwrap_err();
    }
}

/// 从表格外面剪了贴进说不准的格子里的，说的是贴到了哪一段：外面那一段不在表格里。
#[test]
fn words_pasted_into_a_table_are_told_where_they_are_now() {
    let cell = plain("首") + &plain("格子里头");
    let out = plain("头一段。") + &plain("潮汐表。") + &table("Head", &[&cell]) + &plain("末段。");
    let mut book = Book::open(docx(&out, &[("styles", &styles())]), IntoText);
    let away = book.find("潮汐表。");
    book.replace(away, "潮汐表", "");
    let here = book.find("格子里头");
    // 表格里的改动只能写成建议。
    book.suggest(here, "里", "潮汐表");
    let built = check(&book, SHOWN).unwrap();
    let said: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
    assert!(
        said.len() == 1 && said[0].starts_with("原件第 4 段在表格里"),
        "{said:?}"
    );
}

/// 脚注里的表格，说的是脚注里的第几段，不能当成正文的。
#[test]
fn a_table_in_a_note_is_told_as_the_notes_own() {
    let cell = torn(1, "", &dress("", "音注")) + &styled(UNSEEN, &dress("", "密语"));
    let note = table("Head", &[&plain("首"), &cell]) + &plain("注完。");
    let note = format!("<w:footnote w:id=\"2\">{note}</w:footnote>");
    let cite = "<w:r><w:footnoteReference w:id=\"2\"/></w:r>";
    let out = para(&(dress("", "头一段。") + cite)) + &plain("末段。");
    let file = docx(&out, &[("styles", &styles()), ("footnotes", &note)]);
    let mut book = Book::open(file, IntoText);
    book.replace(0, "头", "开");
    let built = check(&book, SHOWN).unwrap();
    let said: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
    assert!(
        said.len() == 1 && said[0].starts_with("原件脚注里第 2 段在表格里"),
        "{said:?}"
    );
}

/// 带隐藏的表格旁边怎么改，格子里没动的一个字节也不变。
#[test]
fn a_table_nobody_touched_is_copied_as_it_is() {
    for id in ["Ghost", "Cleared", "Whole", "Head", "Bare"] {
        let cell = plain("普通") + &styled(UNSEEN, &dress("", "藏段"));
        let grid = table(
            id,
            &[&cell, &para(&dress("<w:rStyle w:val=\"Veiled\"/>", "藏字"))],
        );
        let out =
            plain("头一段。") + &styled(UNSEEN, &dress("", "暗号")) + &grid + &plain("末段。");
        for choice in [IntoText, AsMarks] {
            let book = Book::open(docx(&out, &[("styles", &styles())]), choice);
            let all = all_ways(&book, |desk| {
                let now = desk.paragraphs();
                let (front, rear) = (now[0].id, now[1].id);
                let kept = Half::Front;
                desk.edit(vec![EditChange::Merge { front, rear, kept }])
                    .unwrap();
            });
            for built in &all {
                assert!(body(built).contains(&grid), "{}", body(built));
                assert!(built.lost.is_empty());
            }
        }
    }
}
