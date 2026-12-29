//! 样式里写的隐藏、粗体合起来怎么算，照真 Word 量出来的答案核：收进来判藏不藏、导出时另写的格式、
//! 导出以后的样子都要对得上。导出自检的那一份算法在 `ai7-docx` 里照同一张表核。

use ai7_docx::import::{
    HiddenWhy,
    RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::{
    ids::MarkId,
    ops::{
        manuscript::{Anchored, EditChange, Half, TextChange},
        marks::{MarkKind, NewMark},
    },
    position::Position,
};

use super::{
    Book,
    library::stock,
    make::{docx, para},
    reader::{View, dressed},
    veils::{ALL, EDITS, check, dress},
};

/// 段落样式：N 是默认的，A 写了开，B 照 A 再开一次，B0 照 A 关掉，B2 照 A 没写，B3 照 B 再开一次。
const PARAGRAPHS: [&str; 6] = ["N", "A", "B", "B0", "B2", "B3"];
/// 文字样式：没有、开、关、照 C 再开一次、照 C 关掉。
const WORDS: [&str; 5] = ["", "C", "C0", "D", "D0"];
/// 直接写在字上的：没写、开、关。
const DIRECT: [&str; 3] = ["", "1", "0"];
/// 真 Word 的答案，隐藏和粗体一样。照上面三样一层层数；头一行是文档默认没写的，后一行是写了开的。
const ANSWERS: [&str; 2] = [
    "010110010110010110010110010110110010110010110010110010110010110010110010110110010110010110",
    "110110010110010110110010110010110110010110010010010110010110110110010110010110110010110010",
];

fn styles(what: &str, default: bool) -> String {
    let on = format!("<w:{what}/>");
    let off = format!("<w:{what} w:val=\"0\"/>");
    let usual = if default { &*on } else { "" };
    let mut out = format!(
        "<w:docDefaults><w:rPrDefault><w:rPr>{usual}</w:rPr></w:rPrDefault></w:docDefaults>"
    );
    let all = [
        ("paragraph", "N", "", ""),
        ("paragraph", "A", "N", &on),
        ("paragraph", "B", "A", &on),
        ("paragraph", "B0", "A", &off),
        ("paragraph", "B2", "A", ""),
        ("paragraph", "B3", "B", &on),
        ("character", "DC", "", ""),
        ("character", "C", "DC", &on),
        ("character", "C0", "DC", &off),
        ("character", "D", "C", &on),
        ("character", "D0", "C", &off),
    ];
    for (kind, id, based, look) in all {
        let usual = match based {
            "" => " w:default=\"1\"",
            _ => "",
        };
        let based = match based {
            "" => String::new(),
            based => format!("<w:basedOn w:val=\"{based}\"/>"),
        };
        out += &format!(
            "<w:style w:type=\"{kind}\"{usual} w:styleId=\"{id}\"><w:name w:val=\"x{id}\"/>{based}\
             <w:rPr>{look}</w:rPr></w:style>"
        );
    }
    out
}

/// 九十段，一段一种写法、三个字，全书没有重复的字。`order`：第几段放哪一种写法。
/// `torn`：单数的段，段落标记是作者删掉的。
fn body(what: &str, order: impl Fn(usize) -> usize, torn: bool) -> String {
    let mut out = String::new();
    for place in 0..90 {
        let nth = order(place);
        let word = match WORDS[nth / 3 % 5] {
            "" => String::new(),
            id => format!("<w:rStyle w:val=\"{id}\"/>"),
        };
        let direct = match DIRECT[nth % 3] {
            "" => String::new(),
            "1" => format!("<w:{what}/>"),
            _ => format!("<w:{what} w:val=\"0\"/>"),
        };
        let letters = (0..3).map(|one| 0x4E00 + 3 * nth as u32 + one);
        let letters: String = letters.map(|one| char::from_u32(one).unwrap()).collect();
        let mark = match torn && place % 2 == 1 {
            true => {
                "<w:rPr><w:del w:id=\"1\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"/></w:rPr>"
                    .replace("\"1\"", &format!("\"{}\"", 1000 + place))
            }
            false => String::new(),
        };
        out += &para(&format!(
            "<w:pPr><w:pStyle w:val=\"{}\"/>{mark}</w:pPr>{}",
            PARAGRAPHS[nth / 15],
            dress(&(word + &direct), &letters)
        ));
    }
    out
}

/// 挨着的两段写法不同。
fn mixed(place: usize) -> usize {
    place * 37 % 90
}

#[test]
fn styles_add_up_as_real_word_does() {
    for (default, answers) in [false, true].into_iter().zip(ANSWERS) {
        for (nth, what) in ["vanish", "b"].into_iter().enumerate() {
            let parts = styles(what, default);
            let file = docx(&body(what, |nth| nth, false), &[("styles", &parts)]);
            // 测试自己的读法。
            let read = dressed(&file, View::Accept).into_iter().map(|line| {
                let one = line[0];
                let yes = [one.sight == '藏', one.bold][nth];
                char::from(b'0' + u8::from(yes))
            });
            assert_eq!(read.collect::<String>(), answers, "{what} {default}");
            // 收进来的稿子。
            let book = Book::open(file, IntoText);
            let read = book.paragraphs.iter().map(|one| {
                let mut all = one.anchors.iter();
                let hidden = all.any(|one| {
                    matches!(
                        one.what,
                        Anchored::Hidden {
                            why: HiddenWhy::Hidden,
                            ..
                        }
                    )
                });
                char::from(b'0' + u8::from(hidden))
            });
            let none = "0".repeat(90);
            let wanted = [answers, &none][nth];
            assert_eq!(read.collect::<String>(), wanted, "{what} {default}");
        }
    }
}

#[test]
fn words_keep_their_sight_whatever_styles_they_move_between() {
    for default in [false, true] {
        for torn in [false, true] {
            let parts = styles("vanish", default);
            let file = docx(&body("vanish", mixed, torn), &[("styles", &parts)]);
            for choice in [IntoText, AsMarks] {
                let book = Book::open(file.clone(), choice);
                let library = stock(&book);
                let desk = library.desk();
                let now = desk.paragraphs();
                let text = |at: usize, start, end, text: &str| {
                    EditChange::Text(TextChange {
                        paragraph: now[at].id,
                        start,
                        end,
                        text: text.into(),
                        before_anchors: false,
                    })
                };
                // 每段中间打字，再两段两段并起来，留前一段的、留后一段的轮着来。
                for at in 0..now.len() {
                    desk.edit(vec![text(at, 1, 2, "新")]).unwrap();
                }
                for pair in (0..now.len() - 1).step_by(3) {
                    let (front, rear) = (now[pair].id, now[pair + 1].id);
                    let kept = [Half::Front, Half::Rear][pair % 2];
                    desk.edit(vec![EditChange::Merge { front, rear, kept }])
                        .unwrap();
                }
                let now = desk.book(&book, None);
                for options in ALL {
                    check(&now, options).unwrap_or_else(|why| {
                        panic!("{default} {torn} {choice:?} {options:?}\n{why}")
                    });
                }
                desk.close();
            }
        }
    }
}

/// 靠表格样式藏着的格子里，同一格提几条建议：换掉中间一个字、换掉旁边写明不藏的字、换掉另一段的头
/// 一个字，几条一起带出去，藏的还藏着，不藏的还看得见。
#[test]
fn suggestions_in_one_cell_hidden_by_its_table_keep_their_sight() {
    let hide = "<w:rPr><w:vanish/></w:rPr>";
    let shapes = [
        (hide.to_string(), true),
        // 只有头一行藏的，算不准，也当藏着。
        (
            format!("<w:tblStylePr w:type=\"firstRow\">{hide}</w:tblStylePr>"),
            false,
        ),
    ];
    for (shape, sure) in shapes {
        let styles = format!(
            "<w:style w:type=\"table\" w:styleId=\"Ghost\"><w:name w:val=\"鬼\"/>{shape}</w:style>\
             <w:style w:type=\"table\" w:styleId=\"Child\"><w:name w:val=\"子\"/><w:basedOn w:val=\"Ghost\"/></w:style>"
        );
        for id in ["Ghost", "Child"] {
            let inner = dress("", "格里的字") + &dress("<w:vanish w:val=\"0\"/>", "明写的");
            let table = format!(
                "<w:tbl><w:tblPr><w:tblStyle w:val=\"{id}\"/></w:tblPr><w:tblGrid><w:gridCol/></w:tblGrid>\
                 <w:tr><w:tc>{}{}</w:tc></w:tr></w:tbl>",
                para(&inner),
                para(&dress("", "又一段"))
            );
            let body = para(&dress("", "头一段。")) + &table + &para(&dress("", "末一段。"));
            for choice in [IntoText, AsMarks] {
                let book = Book::open(docx(&body, &[("styles", &styles)]), choice);
                assert_eq!(hidden(&book), "格里的字又一段");
                let library = stock(&book);
                let desk = library.desk();
                // 格子里的字现在不能直接改，只能提建议。
                let now = desk.paragraphs();
                for (at, start, end) in [(1, 2, 3), (1, 5, 6), (2, 0, 1)] {
                    let new = NewMark {
                        id: MarkId::random(),
                        kind: MarkKind::Suggestion,
                        position: Position {
                            paragraph: now[at].id,
                            start,
                            end,
                        },
                        replacement: Some("换过".into()),
                        body: None,
                    };
                    desk.add(vec![new], None);
                }
                let now = desk.book(&book, None);
                for options in ALL {
                    let built =
                        check(&now, options).unwrap_or_else(|why| panic!("{options:?}\n{why}"));
                    let out = dressed(&built.bytes, View::Accept).concat();
                    let seen = out.iter().filter(|one| one.sight == '见');
                    let seen: String = seen.map(|one| one.letter).collect();
                    let new = if options.suggestions {
                        "明换过的"
                    } else {
                        "明写的"
                    };
                    // 头一行算不准的那种，读法当藏着算，要的也是藏着。
                    assert!(seen.contains(new), "{sure} {options:?} {seen}");
                    assert!(!seen.contains('格') && !seen.contains('又'), "{seen}");
                    let count = seen.matches("换过").count();
                    assert_eq!(count, usize::from(options.suggestions), "{seen}");
                }
                desk.close();
            }
        }
    }
}

/// 默认样式的开关，真 Word 里写 `on` 也算数，写 0、不写都不算；和写在字上的隐藏是同一套写法。
#[test]
fn the_default_style_counts_however_its_switch_is_written() {
    let styles = |kind: &str, value: Option<&str>| {
        let value = value.map_or(String::new(), |one| format!(" w:default=\"{one}\""));
        format!(
            "<w:style w:type=\"{kind}\"{value} w:styleId=\"Usual\"><w:name w:val=\"平常\"/>\
             <w:rPr><w:b/><w:vanish/></w:rPr></w:style>\
             <w:style w:type=\"character\" w:styleId=\"Strong\"><w:name w:val=\"粗\"/>\
             <w:rPr><w:b/></w:rPr></w:style>\
             <w:style w:type=\"paragraph\" w:styleId=\"Open\"><w:name w:val=\"明\"/></w:style>"
        )
    };
    let styled = |id: &str, mark: &str, inner: &str| {
        let style = format!("<w:pStyle w:val=\"{id}\"/>");
        para(&format!("<w:pPr>{style}{mark}</w:pPr>{inner}"))
    };
    let run = |text: &str| dress("", text);
    let bold = dress(
        "<w:rStyle w:val=\"Strong\"/><w:vanish w:val=\"0\"/>",
        "粗字",
    );
    let gone = "<w:rPr><w:del w:id=\"1\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"/></w:rPr>";
    let table = format!(
        "<w:tbl><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc>{}</w:tc></w:tr></w:tbl>",
        styled("Open", "", &run("格里"))
    );
    for (value, counts) in [
        (Some("on"), true),
        (Some("true"), true),
        (Some("1"), true),
        (Some("0"), false),
        (Some("false"), false),
        (Some("off"), false),
        (None, false),
    ] {
        // 段落的：“粗字”并到没写样式的“暗号”前面去，默认样式也是粗的，两层粗就不粗了。
        let body = styled("Open", gone, &bold)
            + &para(&dress("", "暗号"))
            + &styled("Open", "", &run("末"));
        let file = docx(&body, &[("styles", &styles("paragraph", value))]);
        for choice in [IntoText, AsMarks] {
            let book = Book::open(file.clone(), choice);
            assert_eq!(hidden(&book), if counts { "暗号" } else { "" }, "{value:?}");
            if choice == IntoText {
                let built = check(&book, EDITS).unwrap();
                let said: String = built.lost.iter().map(|one| &*one.body).collect();
                assert_eq!(said.contains("2 个字的粗体、斜体会变"), counts, "{said}");
                assert!(!said.contains("暗号"), "{said}");
            }
            for options in ALL {
                let mut book = Book::open(file.clone(), choice);
                let last = book.paragraphs.len() - 1;
                book.change(last, 0, 0, "新");
                check(&book, options).unwrap_or_else(|why| panic!("{value:?} {options:?}\n{why}"));
            }
        }
        // 表格的：没写用哪个样式的表。
        let body = styled("Open", "", &run("头")) + &table + &styled("Open", "", &run("末"));
        let book = Book::open(
            docx(&body, &[("styles", &styles("table", value))]),
            IntoText,
        );
        assert_eq!(hidden(&book), if counts { "格里" } else { "" }, "{value:?}");
        for options in ALL {
            check(&book, options).unwrap_or_else(|why| panic!("{value:?} {options:?}\n{why}"));
        }
    }
}

/// 稿面上标着藏的字。
fn hidden(book: &Book) -> String {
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
