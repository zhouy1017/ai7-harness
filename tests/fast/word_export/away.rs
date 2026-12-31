//! 移走的字和段落标记。真 Word 里量过：退回移动，放回来的是移到那边的那一份，格式也照那边，所以那边直接写了
//! 隐藏的不会露，那边靠段落样式藏着的，放回普通段就看得见。移动和删除是两回事，哪怕是同一个人同时做的。

use ai7_docx::{
    export::Built,
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::{
    ids::ParagraphId,
    ops::manuscript::{EditChange, Half, TextChange},
};

use super::{
    Book,
    library::{Desk, stock},
    make::{docx, para, plain, zipped},
    reader::{View, dressed, laid, unzip},
    returned::threads,
    veils::{ALL, EDITS, PLAIN, SHOWN, STYLES, check, dress},
};

const UNSEEN: &str = "<w:pStyle w:val=\"Unseen\"/>";
const WHITE: &str = "<w:pStyle w:val=\"White\"/>";
const HIDE: &str = "<w:vanish/>";
const SHOWS: &str = "<w:vanish w:val=\"0\"/>";
const WHO: &str = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";

/// 一段；`mark` 是段落标记上的修订。
fn line(style: &str, mark: &str, inner: &str) -> String {
    let mark = match mark {
        "" => String::new(),
        mark => format!("<w:rPr><w:{mark} w:id=\"50\" {WHO}/></w:rPr>"),
    };
    para(&format!("<w:pPr>{style}{mark}</w:pPr>{inner}"))
}

/// 移动的一头，`end` 是 `From` 或者 `To`。
fn end(end: &str, name: &str, inner: &str) -> String {
    let id = 60 + usize::from(end == "To");
    format!(
        "<w:move{end}RangeStart w:id=\"{id}\" w:name=\"{name}\" {WHO}/><w:move{end} w:id=\"{}\" {WHO}>\
         {inner}</w:move{end}><w:move{end}RangeEnd w:id=\"{id}\"/>",
        id + 10
    )
}

fn body(bytes: &[u8]) -> String {
    String::from_utf8(unzip(bytes)["word/document.xml"].clone()).unwrap()
}

/// `words` 这几个字各是什么样子。
fn sights(bytes: &[u8], view: View, words: &str) -> String {
    let all = dressed(bytes, view).concat();
    let mine = all.iter().filter(|one| words.contains(one.letter));
    mine.map(|one| one.sight).collect()
}

/// 去掉 `open` 开头的每一个元素，换成 `with` 给的。同名的不能套着。
fn swapped(xml: &str, tag: &str, mut with: impl FnMut(&str) -> String) -> String {
    let (open, close) = (format!("<w:{tag} "), format!("</w:{tag}>"));
    let mut out = String::new();
    let mut rest = xml;
    while let Some(at) = rest.find(&open) {
        out += &rest[..at];
        let head = at + rest[at..].find('>').unwrap() + 1;
        if rest[..head].ends_with("/>") {
            out += &with("");
            rest = &rest[head..];
            continue;
        }
        let tail = head + rest[head..].find(&close).unwrap();
        out += &with(&rest[head..tail]);
        rest = &rest[tail + close.len()..];
    }
    out + rest
}

/// 退回移动：原处换成移过去的那一份，移过去的拿掉。
fn take_back(xml: &str) -> String {
    let mut sent = String::new();
    let xml = swapped(xml, "moveTo", |inner| {
        sent += &inner.replace("w:delText", "w:t");
        String::new()
    });
    let mut sent = Some(sent);
    swapped(&xml, "moveFrom", |inner| match sent.take() {
        Some(sent) if !sent.is_empty() => sent,
        _ => inner.replace("w:delText", "w:t"),
    })
}

/// 接受删掉的段落标记：这一段的字并到后一段去，照后一段的样式。
fn join(xml: &str) -> String {
    let mut xml = xml.to_string();
    while let Some(at) = xml.find("<w:rPr><w:del ") {
        let start = xml[..at].rfind("<w:p>").unwrap();
        let from = at + xml[at..].find("</w:pPr>").unwrap() + "</w:pPr>".len();
        let end = from + xml[from..].find("</w:p>").unwrap();
        let words = xml[from..end].to_string();
        let rest = xml[end + "</w:p>".len()..].to_string();
        let next = rest.find("<w:p>").unwrap() + "<w:p>".len();
        let next = match rest[next..].starts_with("<w:pPr>") {
            true => next + rest[next..].find("</w:pPr>").unwrap() + "</w:pPr>".len(),
            false => next,
        };
        xml = [&xml[..start], &rest[..next], &words, &rest[next..]].concat();
    }
    xml
}

/// 两处修订按两种先后分别处置，`words` 各是什么样子；最前面是只退回移动。
fn both_ways(bytes: &[u8], words: &str) -> [String; 3] {
    let xml = body(bytes);
    let mut parts = unzip(bytes);
    let mut see = |xml: String| {
        parts.insert("word/document.xml".into(), xml.into_bytes());
        sights(&zipped(&parts), View::Stay, words)
    };
    [
        see(take_back(&xml)),
        see(join(&take_back(&xml))),
        see(take_back(&join(&xml))),
    ]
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

fn edited(book: &Book, change: impl Fn(&Desk)) -> [Built; 4] {
    let library = stock(book);
    let desk = library.desk();
    change(&desk);
    let now = desk.book(book, None);
    desk.close();
    ALL.map(|options| check(&now, options).unwrap_or_else(|why| panic!("{options:?}\n{why}")))
}

fn first_line(desk: &Desk) {
    let one = desk.paragraphs()[0].id;
    desk.edit(vec![text(one, 1, "新")]).unwrap();
}

fn said(built: &Built) -> Vec<&str> {
    built.lost.iter().map(|one| &*one.body).collect()
}

/// 一份稿：暗号从头一处移到后面去。
struct Case {
    /// 原处那一段的样式、段落标记上的修订、那几个字的格式。
    from: (&'static str, &'static str, &'static str),
    /// 移到的那一段的样式和格式。
    to: (&'static str, &'static str),
    /// 没动过的一份该怎么说。空的是不用说。
    told: &'static str,
}

impl Case {
    fn file(&self) -> Vec<u8> {
        let (style, mark, look) = self.from;
        let gone = dress(SHOWS, "前文") + &end("From", "m", &dress(look, "暗号"));
        let there = dress("", "那边") + &end("To", "m", &dress(self.to.1, "暗号"));
        let out = plain("头一段。")
            + &line(style, mark, &gone)
            + &plain("后段。")
            + &line(self.to.0, "", &there)
            + &plain("末段。");
        docx(&out, &[("styles", STYLES)])
    }
}

const LATER: &str =
    "前面还有移走的字：先退回那处移动，再接受这处修订以后，原来藏着的 2 个字就会露出来";
const ALONE: &str = "退回这处移动以后，原来藏着的 2 个字就会露出来";

fn cases() -> Vec<Case> {
    let case = |from, to, told| Case { from, to, told };
    vec![
        // 那边直接写了隐藏的，放到哪里都藏着。
        case((UNSEEN, "del", ""), ("", HIDE), ""),
        case((UNSEEN, "del", ""), (UNSEEN, HIDE), ""),
        // 那边靠段落样式藏着：退回来先在藏着的一段里，段落标记那处一接受就露。
        case((UNSEEN, "del", ""), (UNSEEN, ""), LATER),
        case((WHITE, "del", ""), (WHITE, ""), LATER),
        // 原处自己写了隐藏的不管用：放回来的不是那一份。
        case((UNSEEN, "del", HIDE), (UNSEEN, ""), LATER),
        // 没有删段落标记，退回移动就露。
        case(("", "", HIDE), (UNSEEN, ""), ALONE),
        case(("", "del", HIDE), (UNSEEN, ""), ALONE),
        // 两处样式一样的，退回来还是藏着。
        case((UNSEEN, "", ""), (UNSEEN, ""), ""),
        // 连段落标记一起移走的。
        case((UNSEEN, "moveFrom", ""), (UNSEEN, ""), ""),
        // 那边本来就看得见，不是退回来才露的。
        case((UNSEEN, "del", ""), ("", ""), ""),
        // 从来没藏过的。
        case(("", "del", ""), (UNSEEN, ""), ""),
    ]
}

/// 没动过的一个字节也不改，会露的说一声，不引那几个字；动过别处的补上隐藏，两种先后都不露。
#[test]
fn hidden_words_moved_away_stay_hidden_when_the_move_is_taken_back() {
    for (nth, case) in cases().iter().enumerate() {
        let file = case.file();
        let hidden = |all: [String; 3]| all.iter().all(|one| !one.contains('见'));
        // 那边看得见的、从来没藏过的不管。
        let matters = nth < 9;
        let book = Book::open(file.clone(), IntoText);
        let built = check(&book, EDITS).unwrap_or_else(|why| panic!("{nth} {why}"));
        assert_eq!(body(&built.bytes), body(&file), "{nth}");
        match case.told {
            "" => {
                assert!(built.lost.is_empty(), "{nth} {:?}", said(&built));
                assert!(!matters || hidden(both_ways(&file, "暗号")), "{nth}");
            }
            told => {
                let all = said(&built);
                assert_eq!(all.len(), 1, "{nth} {all:?}");
                assert!(all[0].contains(told), "{nth} {all:?}");
                assert!(!all[0].contains('暗') && !all[0].contains('号'), "{all:?}");
                // 照抄的，真的会露：这句话说的就是它。
                assert!(!hidden(both_ways(&file, "暗号")), "{nth}");
            }
        }
        for choice in [IntoText, AsMarks] {
            let book = Book::open(file.clone(), choice);
            for built in &edited(&book, first_line)[1..3] {
                assert!(built.lost.is_empty(), "{nth} {:?}", said(built));
                if !matters {
                    continue;
                }
                let out = body(&built.bytes);
                match choice {
                    IntoText => {
                        let all = both_ways(&built.bytes, "暗号");
                        assert!(hidden(all.clone()), "{nth} {all:?} {out}");
                        assert!(out.contains("<w:moveTo ") && out.contains("<w:moveFrom "));
                    }
                    // 转成标记收的，移动写成一删一插，退回来的是原处自己的那一份。
                    AsMarks => {
                        assert!(!out.contains("<w:moveTo "), "{nth} {out}");
                        let back = sights(&built.bytes, View::Back, "暗号");
                        assert!(!back.contains('见'), "{nth} {back} {out}");
                    }
                }
            }
        }
    }
}

/// 编辑自己把那一段和后一段并起来的，和作者删了段落标记是一回事。
#[test]
fn hidden_words_moved_away_stay_hidden_when_the_editor_joins() {
    for (style, look) in [(UNSEEN, ""), (UNSEEN, HIDE), (WHITE, "")] {
        let case = Case {
            from: (style, "", look),
            to: (style, ""),
            told: "",
        };
        for choice in [IntoText, AsMarks] {
            let book = Book::open(case.file(), choice);
            for kept in [Half::Front, Half::Rear] {
                let all = edited(&book, |desk| {
                    let now = desk.paragraphs();
                    let (front, rear) = (now[1].id, now[2].id);
                    desk.edit(vec![EditChange::Merge { front, rear, kept }])
                        .unwrap();
                });
                for built in &all[1..3] {
                    let out = body(&built.bytes);
                    let seen = match choice {
                        IntoText => both_ways(&built.bytes, "暗号").concat(),
                        AsMarks => sights(&built.bytes, View::Back, "暗号"),
                    };
                    assert!(!seen.contains('见'), "{style} {kept:?} {seen} {out}");
                }
            }
        }
    }
}

/// 找不到另一头的，和两头的字对不上的，说不准放回来的是什么样子：说“说不定”。
#[test]
fn a_move_without_its_other_end_may_show_hidden_words() {
    let maybe = "原来藏着的 2 个字说不定会露出来";
    let gone = |look: &str| dress(SHOWS, "前文") + &end("From", "m", &dress(look, "暗号"));
    let there = |name: &str, words: &str, look: &str| {
        line(
            UNSEEN,
            "",
            &(dress("", "那边") + &end("To", name, &dress(look, words))),
        )
    };
    let cases = [
        (gone(""), String::new(), maybe),
        (gone(""), there("n", "暗号", ""), maybe),
        // 有范围、字不一样：那边有一个靠段落样式藏着的就说不准。
        (gone(""), there("m", "暗语号", ""), maybe),
        (gone(HIDE), there("m", "暗语号", ""), maybe),
        // 哪一份放回来都藏着的，不用说。
        (gone(HIDE), String::new(), ""),
        (gone(HIDE), there("m", "暗语号", HIDE), ""),
    ];
    for (nth, (gone, there, told)) in cases.iter().enumerate() {
        let out = plain("头一段。")
            + &line(UNSEEN, "del", gone)
            + &plain("后段。")
            + there
            + &plain("末段。");
        let file = docx(&out, &[("styles", STYLES)]);
        let book = Book::open(file.clone(), IntoText);
        let built = check(&book, EDITS).unwrap_or_else(|why| panic!("{nth} {why}"));
        assert_eq!(body(&built.bytes), body(&file), "{nth}");
        let all = said(&built);
        assert_eq!(all.len(), usize::from(!told.is_empty()), "{nth} {all:?}");
        assert!(all.iter().all(|one| one.contains(told)), "{nth} {all:?}");
        for choice in [IntoText, AsMarks] {
            let book = Book::open(file.clone(), choice);
            for built in &edited(&book, first_line)[1..3] {
                assert!(built.lost.is_empty(), "{nth} {:?}", said(built));
                let own = sights(&built.bytes, View::Back, "暗号");
                assert!(!own.contains('见'), "{nth} {own} {}", body(&built.bytes));
            }
        }
    }
}

/// 同一处移走的两截、移到注音里的、一段里又删又移的，一个个数。
#[test]
fn only_the_words_that_will_show_are_counted() {
    let ruby = |look: &str| {
        let look = match look {
            "" => String::new(),
            look => format!("<w:rPr>{look}</w:rPr>"),
        };
        format!(
            "<w:r><w:ruby><w:rt><w:r><w:t>yin</w:t></w:r></w:rt>\
             <w:rubyBase><w:r>{look}<w:t>音</w:t></w:r></w:rubyBase></w:ruby></w:r>"
        )
    };
    let gone = [
        dress(SHOWS, "前文"),
        format!("<w:del w:id=\"40\" w:author=\"乙\">{}</w:del>", {
            dress("", "密").replace("w:t", "w:delText")
        }),
        end(
            "From",
            "m",
            &(dress("", "暗号") + &ruby("") + &dress("", "三四")),
        ),
    ]
    .concat();
    let there = dress("", "那边")
        + &end(
            "To",
            "m",
            &(dress(HIDE, "暗")
                + &dress("", "号")
                + &ruby("")
                + &dress(HIDE, "三")
                + &dress("", "四")),
        );
    let out = plain("头一段。")
        + &line(UNSEEN, "del", &gone)
        + &plain("后段。")
        + &line(UNSEEN, "", &there)
        + &plain("末段。");
    let file = docx(&out, &[("styles", STYLES)]);
    let book = Book::open(file.clone(), IntoText);
    let built = check(&book, EDITS).unwrap();
    let all = said(&built);
    assert_eq!(all.len(), 1, "{all:?}");
    assert!(
        all[0].contains("先退回那处删除，再接受这处修订以后，原来藏着的 1 个字就会露出来"),
        "{all:?}"
    );
    assert!(
        all[0].contains("先退回那处移动，再接受这处修订以后，原来藏着的 3 个字就会露出来"),
        "{all:?}"
    );
    for built in &edited(&book, first_line)[1..3] {
        assert!(built.lost.is_empty(), "{:?}", said(built));
        let all = both_ways(&built.bytes, "暗号音三四密");
        assert!(all.iter().all(|one| !one.contains('见')), "{all:?}");
    }
}

fn started(id: u32) -> String {
    format!("<w:commentRangeStart w:id=\"{id}\"/>")
}

fn ended(id: u32) -> String {
    format!("<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>")
}

/// 有一条批注的一份。
fn asked(body: &str) -> Vec<u8> {
    let said = para(&dress("", "对吗？"));
    let said = format!("<w:comment w:id=\"1\" w:author=\"甲\">{said}</w:comment>");
    docx(body, &[("styles", STYLES), ("comments", &said)])
}

/// 那条批注圈着哪几个字。
fn circled(built: &Built) -> String {
    let all = threads(&built.bytes).into_iter();
    let mut all = all.filter(|one| one.0.body == "对吗？");
    let one = all.next().unwrap();
    assert!(all.next().is_none());
    one.1
}

/// 移来的字找不到另一头，转成标记以后是一条插入的建议。后面紧接着作者插的字：写出去先后不变。
#[test]
fn words_moved_in_stay_before_the_words_inserted_after_them() {
    let added = format!("<w:ins w:id=\"80\" {WHO}>{}</w:ins>", dress("", "新添"));
    let came = end("To", "m", &dress("", "移来"));
    for (inner, wanted) in [
        (came.clone() + &added, "移来新添"),
        (added.clone() + &came, "新添移来"),
    ] {
        let body = line("", "", &(dress("", "前") + &inner + &dress("", "后。")));
        let mut book = Book::open(docx(&body, &[("styles", STYLES)]), AsMarks);
        for nth in 0..2 {
            // 不动，和别处改过的。
            if nth == 1 {
                book.change(0, 0, 0, "又");
            }
            let built = check(&book, SHOWN).unwrap();
            let lines = laid(&built.bytes, View::Accept).concat();
            assert!(lines.ends_with(&format!("前{wanted}后。")), "{lines}");
        }
    }
}

/// 批注从移来的字、作者插的字起头，后面还圈着原来的字：能导，原来的字还圈着。
#[test]
fn a_comment_that_starts_with_words_moved_in_does_not_stop_the_book() {
    let added = format!("<w:ins w:id=\"80\" {WHO}>{}</w:ins>", dress("", "添"));
    let came = end("To", "m", &dress("", "移"));
    for (inner, wanted) in [
        (came.clone(), "移船"),
        (came.clone() + &added, "移添船"),
        (added + &came, "添移船"),
    ] {
        let circle = started(1) + &inner + &dress("", "船") + &ended(1);
        let body = line("", "", &(circle + &dress("", "后。")));
        for choice in [IntoText, AsMarks] {
            let book = Book::open(asked(&body), choice);
            let built = check(&book, SHOWN).unwrap();
            let circled = circled(&built);
            match choice {
                IntoText => assert_eq!(circled, wanted),
                // 移来的成了建议，在圈里圈外都行，原来的字得圈着。
                AsMarks => assert!(
                    circled.ends_with('船') && wanted.ends_with(&circled),
                    "{circled}"
                ),
            }
        }
    }
}

/// 批注的起点后面紧跟着前面一处移动、一个书签的收尾：前面添一段、插几个字，批注不跟着跑到新字前面去。
#[test]
fn a_comment_stays_behind_new_words_when_something_else_ends_there() {
    let added = format!("<w:ins w:id=\"80\" {WHO}>{}</w:ins>", dress("", "添"));
    let open = [
        "<w:moveFromRangeStart w:id=\"40\" w:name=\"m\" w:author=\"甲\"/>",
        "<w:bookmarkStart w:id=\"40\" w:name=\"b\"/>",
    ];
    let close = [
        "<w:moveFromRangeEnd w:id=\"40\"/>",
        "<w:bookmarkEnd w:id=\"40\"/>",
    ];
    for (open, close) in open.into_iter().zip(close) {
        let circle = started(1) + close + &dress("", "灯塔") + &ended(1);
        let body = line("", "", &(open.to_string() + &dress("", "头一段。")))
            + &line("", "", &(circle + &added + &dress("", "后。")));
        for choice in [IntoText, AsMarks] {
            for options in [SHOWN, PLAIN] {
                let mut book = Book::open(asked(&body), choice);
                let whole = Book::open(asked(&body), choice);
                book.insert(1, "新的一段。");
                let built = check(&book, options).unwrap();
                assert_eq!(circled(&built), "灯塔", "{choice:?} {options:?} 添一段");
                let mut book = whole;
                book.change(1, 0, 0, "新");
                let built = check(&book, options).unwrap();
                assert_eq!(circled(&built), "灯塔", "{choice:?} {options:?} 插一个字");
            }
            let mut book = Book::open(asked(&body), choice);
            book.suggest(1, "灯", "新灯");
            let built = check(&book, SHOWN).unwrap();
            assert!(circled(&built).ends_with("灯塔"), "{choice:?} 提一条建议");
            // 只添不换的，添在圈的前面。
            let mut book = Book::open(asked(&body), choice);
            let mark = book.suggest(1, "灯", "新");
            mark.end = mark.start;
            let built = check(&book, SHOWN).unwrap();
            assert_eq!(circled(&built), "灯塔", "{choice:?} 建议添一个字");
        }
    }
}

/// 只在头一行藏字的表格里移走的字，放回来藏不藏说不准：那边不在这样的表格里的，也要提醒。
#[test]
fn words_moved_out_of_a_table_that_cannot_be_told_are_told_of() {
    let head = "<w:style w:type=\"table\" w:styleId=\"Head\"><w:name w:val=\"头\"/>\
                <w:tblStylePr w:type=\"firstRow\"><w:rPr><w:vanish/></w:rPr></w:tblStylePr></w:style>";
    let styles = STYLES.to_string() + head;
    let table = |inner: &str| {
        format!(
            "<w:tbl><w:tblPr><w:tblStyle w:val=\"Head\"/></w:tblPr><w:tblGrid><w:gridCol/></w:tblGrid>\
             <w:tr><w:tc>{inner}</w:tc></w:tr></w:tbl>"
        )
    };
    let gone = line("", "", &end("From", "m", &dress("", "暗号")));
    for (style, look, told) in [
        // 那边靠段落样式藏着：放回来就看表格的了。
        (UNSEEN, "", true),
        // 那边直接写明藏着的，在哪里都藏着；那边看得见的，不是退回来才露。
        (UNSEEN, HIDE, false),
        ("", "", false),
    ] {
        let there = line(style, "", &end("To", "m", &dress(look, "暗号")));
        let body = plain("头一段。") + &table(&gone) + &there + &plain("末段。");
        let book = Book::open(docx(&body, &[("styles", &styles)]), IntoText);
        let built = check(&book, EDITS).unwrap();
        let all = said(&built);
        assert_eq!(all.len(), usize::from(told), "{all:?}");
        if told {
            let how = "退回这处移动以后，原来藏着的 2 个字说不定会露出来";
            assert!(all[0].contains(how), "{all:?}");
        }
        // 改过别处的补上了，不用再说。
        let built = &edited(&book, first_line)[1];
        assert!(
            !said(built).concat().contains("移走的字"),
            "{:?}",
            said(built)
        );
    }
}

/// 移到只在头一行藏字的表格里的字，放回原处会露。改别处时补上了隐藏，字没挪地方也要说一声：那边原来藏不藏
/// 说不准。
#[test]
fn words_moved_into_a_table_that_cannot_be_told_are_listed() {
    let head = "<w:style w:type=\"table\" w:styleId=\"Head\"><w:name w:val=\"头\"/>\
                <w:tblStylePr w:type=\"firstRow\"><w:rPr><w:vanish/></w:rPr></w:tblStylePr></w:style>";
    let styles = STYLES.to_string() + head;
    let there = line("", "", &end("To", "m", &dress("", "暗号")));
    let table = format!(
        "<w:tbl><w:tblPr><w:tblStyle w:val=\"Head\"/></w:tblPr><w:tblGrid><w:gridCol/></w:tblGrid>\
         <w:tr><w:tc>{there}</w:tc></w:tr></w:tbl>"
    );
    let gone = line("", "", &end("From", "m", &dress(HIDE, "暗号")));
    let body = plain("头一段。") + &gone + &table + &plain("末段。");
    let book = Book::open(docx(&body, &[("styles", &styles)]), IntoText);
    let built = &edited(&book, first_line)[1];
    let all = said(built);
    assert_eq!(all.len(), 1, "{all:?}");
    assert!(
        all[0].contains("这里动过的 2 个字原来藏不藏说不准"),
        "{all:?}"
    );
    assert_eq!(both_ways(&built.bytes, "暗号")[0], "藏藏");
}

/// 移到的那一段自己要重写，原处原来不会露：靠“和底色一样”藏着的字，放回黑底的原处也要藏着。
#[test]
fn white_words_moved_away_stay_hidden_on_a_dark_ground() {
    let dark = UNSEEN.to_string() + "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"000000\"/>";
    let there = line(WHITE, "del", &end("To", "m", &dress("", "暗号")));
    let gone = line(&dark, "", &end("From", "m", &dress("", "暗号")));
    let body = plain("头一段。") + &there + &line(UNSEEN, "", "") + &gone + &plain("末段。");
    let book = Book::open(docx(&body, &[("styles", STYLES)]), IntoText);
    for built in [&check(&book, EDITS).unwrap(), &edited(&book, first_line)[1]] {
        for sights in both_ways(&built.bytes, "暗号") {
            assert!(!sights.contains('见'), "{sights}");
        }
    }
}

/// 真 Word 里量过：头一行、头一列才藏字的表格，直接写着隐藏的字从别的格移进去，那边只靠表格样式藏着，退回移动
/// 就露了。两头不在同一格，就不能当成藏法一样：照抄的要提醒，动过的写明隐藏。
#[test]
fn words_moved_between_cells_that_cannot_be_told_are_told_of() {
    let style = |id: &str, part: &str| {
        format!(
            "<w:style w:type=\"table\" w:styleId=\"{id}\"><w:name w:val=\"{id}\"/>\
             <w:tblStylePr w:type=\"{part}\"><w:rPr><w:vanish/></w:rPr></w:tblStylePr></w:style>"
        )
    };
    let styles = STYLES.to_string() + &style("Top", "firstRow") + &style("Left", "firstCol");
    let table = |style: &str, rows: &[&[&str]]| {
        let cell = |one: &&str| format!("<w:tc>{one}</w:tc>");
        let row = |one: &&[&str]| {
            let cells: String = one.iter().map(cell).collect();
            format!("<w:tr>{cells}</w:tr>")
        };
        let rows: String = rows.iter().map(row).collect();
        format!(
            "<w:tbl><w:tblPr><w:tblStyle w:val=\"{style}\"/></w:tblPr>\
             <w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>{rows}</w:tbl>"
        )
    };
    let from = line("", "", &end("From", "m", &dress(HIDE, "暗号")));
    let to = line("", "", &end("To", "m", &dress("", "暗号")));
    let other = to.replace("w:name=\"m\"", "w:name=\"n\"");
    let both = [&from, &to].map(|one| one.replace("<w:p>", "").replace("</w:p>", ""));
    let both = both.map(|one| one.replace("<w:pPr></w:pPr>", "")).concat();
    let far = |style: &str| table(style, &[&[&to]]) + &plain("隔着。") + &table(style, &[&[&from]]);
    let within = table("Top", &[&[&to]]) + &from;
    for (body, told) in [
        (table("Top", &[&[&to], &[&from]]), true),
        (table("Left", &[&[&to, &from]]), true),
        (far("Top"), true),
        (table("Top", &[&[&within]]), true),
        // 同一格里挪的，藏法没有变。
        (table("Top", &[&[&para(&both)]]), false),
        // 两头名字不一样，Word 不当成一处移动：原处的字原样回来，不露。
        (table("Top", &[&[&other], &[&from]]), false),
    ] {
        let body = plain("头一段。") + &body + &plain("末段。");
        let book = Book::open(docx(&body, &[("styles", &styles)]), IntoText);
        let built = check(&book, EDITS).unwrap();
        let all = said(&built);
        assert_eq!(all.len(), usize::from(told), "{all:?}\n{body}");
        if !told {
            continue;
        }
        let how = "退回这处移动以后，原来藏着的 2 个字说不定会露出来";
        assert!(all[0].contains(how), "{all:?}");
        // 改了表外面的一段：移到的那一份写明隐藏，列出来，不再说会露。
        let built = &edited(&book, first_line)[1];
        assert!(self::body(&built.bytes).matches("<w:vanish/>").count() >= 2);
        let all = said(built);
        assert_eq!(all.len(), 1, "{all:?}");
        assert!(
            all[0].contains("这里动过的 2 个字原来藏不藏说不准"),
            "{all:?}"
        );
    }
}

/// 作者新敲的回车把靠段落样式藏字的一段和后一段隔开：这一段编辑改过、我们重写了，作者把回车退回去，藏着的字并到
/// 看得见的一段里也还藏着，看得见的照旧。没有改过的照原件抄。
#[test]
fn hidden_words_stay_hidden_when_the_author_takes_back_a_paragraph_break() {
    let who = "w:author=\"作者\" w:date=\"2026-01-01T00:00:00Z\"";
    let broken = |id: usize, style: &str, words: &str| {
        format!(
            "<w:p><w:pPr><w:pStyle w:val=\"{style}\"/><w:rPr><w:ins w:id=\"{id}\" {who}/></w:rPr></w:pPr>{words}</w:p>"
        )
    };
    let shown = "<w:vanish w:val=\"0\"/><w:color w:val=\"000000\"/>";
    for style in ["Unseen", "White"] {
        let first = dress("", "密语暗号") + &dress(shown, "明处");
        // 接连两个回车都是新敲的，也一路并过去。
        for more in ["", "再一段"] {
            let middle = match more {
                "" => String::new(),
                words => broken(91, style, &dress("", words)),
            };
            let body =
                plain("头一段。") + &broken(90, style, &first) + &middle + &plain("后一段。");
            let file = docx(&body, &[("styles", STYLES)]);
            for (old, new) in [("语", "雨"), ("暗", ""), ("号", "号外"), ("", "整段删")] {
                let mut book = Book::open(file.clone(), IntoText);
                let at = book.find("密语");
                match new {
                    "整段删" => book.remove(at),
                    new => book.replace(at, old, new),
                }
                for options in [EDITS, SHOWN] {
                    let built = check(&book, options).unwrap();
                    for view in [View::Accept, View::Reject, View::Back] {
                        for one in dressed(&built.bytes, view).concat() {
                            let hidden = "密语雨暗号外".contains(one.letter);
                            assert!(!hidden || one.sight != '见', "{style} {old} {}", one.letter);
                            let plain = "明处头后".contains(one.letter);
                            assert!(!plain || one.sight == '见', "{style} {old} {}", one.letter);
                        }
                    }
                }
            }
            let book = Book::open(file, IntoText);
            let built = check(&book, EDITS).unwrap();
            let body = |docx: &[u8]| unzip(docx)["word/document.xml"].clone();
            assert!(body(&built.bytes) == body(&book.original));
        }
    }
}

/// 只退回一个回车、留着编辑打进去的字，藏着的那些到了后一段里也得藏着：直接写在字上，才不靠段落样式。编辑自己
/// 分的段、后半截又改成标题的也一样。
#[test]
fn words_before_a_paragraph_break_carry_their_own_hiding() {
    let who = "w:author=\"作者\" w:date=\"2026-01-01T00:00:00Z\"";
    let first = format!(
        "<w:p><w:pPr>{UNSEEN}<w:rPr><w:ins w:id=\"90\" {who}/></w:rPr></w:pPr>{}</w:p>",
        dress("", "密语暗号")
    );
    let hides = |built: &Built, word: &str| {
        let body = String::from_utf8(unzip(&built.bytes)["word/document.xml"].clone()).unwrap();
        let at = body
            .find(&format!(">{word}<"))
            .unwrap_or_else(|| panic!("没有 {word}：{body}"));
        let run = body[..at].rfind("<w:r>").unwrap();
        assert!(body[run..at].contains("<w:vanish/>"), "{word} {body}");
    };
    let file = docx(&(first.clone() + &plain("后一段。")), &[("styles", STYLES)]);
    let mut book = Book::open(file, IntoText);
    book.replace(0, "语", "语雨");
    for options in [EDITS, SHOWN] {
        let built = check(&book, options).unwrap();
        ["密语", "雨", "暗号"]
            .iter()
            .for_each(|one| hides(&built, one));
    }

    let whole = para(&format!("<w:pPr>{UNSEEN}</w:pPr>{}", dress("", "密语暗号")));
    let file = docx(&(whole + &plain("后一段。")), &[("styles", STYLES)]);
    let book = Book::open(file, IntoText);
    let library = stock(&book);
    let desk = library.desk();
    let (paragraph, new) = (book.paragraphs[0].id, ParagraphId::random());
    let split = EditChange::Split {
        paragraph,
        at: 2,
        new,
        kept: Half::Front,
        before_anchors: false,
    };
    desk.edit(vec![split]).unwrap();
    let level = EditChange::Level {
        paragraph: new,
        level: 1,
    };
    desk.edit(vec![level]).unwrap();
    let built = check(&desk.book(&book, None), EDITS).unwrap();
    desk.close();
    ["密语", "暗号"].iter().for_each(|one| hides(&built, one));

    // 前面是一张表格，编辑分出来的前半截接在表格后面写。
    let table = format!(
        "<w:tbl><w:tr><w:tc>{}</w:tc></w:tr></w:tbl>",
        plain("格子。")
    );
    let file = docx(
        &(table + &first + &plain("后一段。")),
        &[("styles", STYLES)],
    );
    let book = Book::open(file, IntoText);
    let library = stock(&book);
    let desk = library.desk();
    let split = EditChange::Split {
        paragraph: book.paragraphs[1].id,
        at: 2,
        new: ParagraphId::random(),
        kept: Half::Rear,
        before_anchors: false,
    };
    desk.edit(vec![split]).unwrap();
    let built = check(&desk.book(&book, None), EDITS).unwrap();
    desk.close();
    ["密语", "暗号"].iter().for_each(|one| hides(&built, one));
}

/// 从别处搬来的一段照它原来的样式写，可它后面接的是落脚的地方那一段：只退回那个回车，字不能露。
#[test]
fn a_paragraph_brought_from_elsewhere_hides_what_it_lands_before() {
    let hidden = para(&format!("<w:pPr>{UNSEEN}</w:pPr>{}", dress("", "密语")));
    let note = |id: u32, inner: &str| format!("<w:footnote w:id=\"{id}\">{inner}</w:footnote>");
    let called = |id: u32| format!("<w:r><w:footnoteReference w:id=\"{id}\"/></w:r>");
    let notes = note(2, &(plain("头一条注。") + &plain("注的末段。")))
        + &note(3, &(plain("第二条注。") + &hidden + &plain("注尾。")));
    let body = para(&(dress("", "正文") + &called(2) + &called(3)));
    let parts = [("styles", STYLES), ("footnotes", &*notes)];
    let book = Book::open(docx(&body, &parts), IntoText);
    let library = stock(&book);
    let desk = library.desk();
    let (from, to) = (book.find("密语"), book.find("头一条注"));
    let change = EditChange::Move {
        paragraph: book.paragraphs[from].id,
        after: Some(book.paragraphs[to].id),
    };
    desk.edit(vec![change]).unwrap();
    let now = desk.book(&book, None);
    for options in [EDITS, SHOWN] {
        let built = check(&now, options).unwrap();
        let xml = String::from_utf8(unzip(&built.bytes)["word/footnotes.xml"].clone()).unwrap();
        let at = xml.find(">密语<").unwrap();
        let run = xml[..at].rfind("<w:r>").unwrap();
        assert!(xml[run..at].contains("<w:vanish/>"), "{xml}");
    }
    desk.close();
}

/// 表格后面靠段落样式藏字的一段，编辑从中间敲了回车，后一截又和下一段并了：前一截后面那个段落标记也是这次没有的，两处
/// 都处置掉，前一截就到了看得见的那一段里。隐藏要直接写在字上。中间还隔着一段
/// 也藏着、也并掉了的，一样。
#[test]
fn a_paragraph_split_and_joined_again_carries_its_own_hiding() {
    let hidden = para(&format!("<w:pPr>{UNSEEN}</w:pPr>{}", dress("", "密语藏着")));
    let table = format!(
        "<w:tbl><w:tr><w:tc>{}</w:tc></w:tr></w:tbl>",
        plain("格里。")
    );
    let between = para(&format!("<w:pPr>{UNSEEN}</w:pPr>{}", dress("", "中间")));
    for (between, times) in [("", 1), (&*between, 2)] {
        let body = [
            &*plain("前段。"),
            &table,
            &hidden,
            between,
            &plain("后段。"),
            &plain("末段。"),
        ]
        .concat();
        let book = Book::open(docx(&body, &[("styles", STYLES)]), IntoText);
        let library = stock(&book);
        let mut count = 0;
        for (half, whole) in [Half::Front, Half::Rear]
            .into_iter()
            .flat_map(|one| [(one, Half::Front), (one, Half::Rear)])
        {
            let desk = library.desk();
            let new = ParagraphId::random();
            let split = EditChange::Split {
                paragraph: book.paragraphs[2].id,
                at: 2,
                new,
                kept: half,
                before_anchors: false,
            };
            desk.edit(vec![split]).unwrap();
            for _ in 0..times {
                let all = desk.paragraphs();
                let (front, rear) = (all[3].id, all[4].id);
                let kept = whole;
                desk.edit(vec![EditChange::Merge { front, rear, kept }])
                    .unwrap();
            }
            let now = desk.book(&book, None);
            while desk.undo() {}
            desk.close();
            for options in [EDITS, SHOWN] {
                let name = format!("{times} {half:?} {whole:?} {}", options.suggestions);
                let built = check(&now, options).unwrap_or_else(|why| panic!("{name}：{why}"));
                let xml = self::body(&built.bytes);
                let at = xml
                    .find(">密语<")
                    .unwrap_or_else(|| panic!("{name}：{xml}"));
                let run = xml[..at].rfind("<w:r>").unwrap();
                let line = &xml[xml[..at].rfind("<w:p>").unwrap()..at];
                // 前一截收在原来那个段落标记上的，后面没有新敲的回车，靠样式藏着就够了。
                let typed = line.contains("<w:rPr><w:ins ");
                assert!(
                    !typed || xml[run..at].contains("<w:vanish/>"),
                    "{name}：{xml}"
                );
                count += usize::from(typed);
            }
        }
        assert!(count > 0);
    }
}

/// 退回作者新敲的回车：标记没有了，字并到后一段去，照后一段的样式。
fn untyped(bytes: &[u8]) -> Vec<u8> {
    let xml = body(bytes).replace("<w:rPr><w:ins ", "<w:rPr><w:del ");
    with_body(bytes, join(&xml))
}

fn with_body(bytes: &[u8], xml: String) -> Vec<u8> {
    let mut parts = unzip(bytes);
    parts.insert("word/document.xml".into(), xml.into_bytes());
    zipped(&parts)
}

/// 稿子里原来就这样、我们没有动过的：作者退回自己新敲的回车会露藏字，要说一声，不引那几个字；别处改过字的、
/// 收成标记的、只看批注的都要说。藏在字上的、没有藏字的、回车不是新敲的，不说。
#[test]
fn taking_back_a_typed_paragraph_break_is_warned_about() {
    let first = |style: &str, mark: &str, look: &str| {
        plain("头一段。") + &line(style, mark, &dress(look, "密语")) + &plain("后一段。")
    };
    let told = "“后一段。”前面有一处作者新敲的回车：退回这个回车以后，原来藏着的 2 个字就会露出来。\
                这一处照原件没有改，交出去以前请在 Word 里核对。";
    let deleted = "接受这处修订以后，原来藏着的 2 个字会露出来";
    for (body_of, wanted) in [
        (first(UNSEEN, "ins", ""), told),
        (first(WHITE, "ins", ""), told),
        // 直接写在字上的、没有藏字的、回车不是新敲的。
        (first("", "ins", HIDE), ""),
        (first(UNSEEN, "ins", HIDE), ""),
        (first("", "ins", ""), ""),
        (first(UNSEEN, "ins", SHOWS), ""),
        (first(UNSEEN, "", ""), ""),
        // 删掉的回车，只照原来的那种说，不说两遍。
        (first(UNSEEN, "del", ""), deleted),
        // 后一段也藏着的，退回了还藏着。
        (
            plain("头一段。")
                + &line(UNSEEN, "ins", &dress("", "密语"))
                + &line(UNSEEN, "", &dress("", "后一段。")),
            "",
        ),
    ] {
        let file = docx(&body_of, &[("styles", STYLES)]);
        // 本来就看得见的，不是退回了才露的。
        let seen = |bytes: &[u8]| sights(bytes, View::Stay, "密语").contains('见');
        let shows = |bytes: &[u8]| !seen(bytes) && seen(&untyped(bytes));
        let book = Book::open(file.clone(), IntoText);
        let built = check(&book, EDITS).unwrap();
        assert_eq!(body(&built.bytes), body(&file));
        let all = said(&built);
        assert_eq!(all.len(), usize::from(!wanted.is_empty()), "{all:?}");
        assert!(all.iter().all(|one| one.contains(wanted)), "{all:?}");
        assert_eq!(shows(&file), !wanted.is_empty());
        // 只改了不相干的一段：照抄的那一段照样会露，照样要说。
        for built in &edited(&book, first_line)[1..3] {
            let all = said(built);
            assert_eq!(all.len(), usize::from(wanted == told), "{all:?}");
            assert!(all.iter().all(|one| *one == told), "{all:?}");
            assert_eq!(shows(&built.bytes), wanted == told);
        }
        // 动到了那一段，或者它要并过去的那一段：真的藏住，不用说了。
        for at in [1, 2] {
            let all = edited(&book, |desk| {
                let now = desk.paragraphs();
                // 删掉的回车，两段在稿件里是一段。
                let one = now[at.min(now.len() - 1)].id;
                desk.edit(vec![text(one, 1, "新")]).unwrap();
            });
            for built in &all[1..3] {
                assert!(said(built).is_empty(), "{:?}", said(built));
                assert!(wanted != told || !shows(&built.bytes), "{at}");
            }
        }
        // 转成标记收的，两段在稿件里是连着的，写出去也连着，字上写明了隐藏。
        let book = Book::open(file.clone(), AsMarks);
        for built in &edited(&book, first_line)[1..3] {
            assert!(wanted != told || !shows(&built.bytes));
        }
    }
}

/// 两段原来都靠段落样式藏着，后一段里的字直接写了不藏：退回新敲的回车，原件里还藏着。编辑只把后一段改成标题，
/// 前一段一个字没有动，也要把隐藏写在字上，不然退回去就露。连着两次回车、后面跟着删掉的回车的也一样。
#[test]
fn changing_only_the_next_paragraph_does_not_uncover_the_one_before() {
    let hidden = |mark: &str, words: &str| {
        let one = line(UNSEEN, mark, &dress("", words));
        let id = if words == "语" { 51 } else { 50 };
        one.replace("w:id=\"50\"", &format!("w:id=\"{id}\""))
    };
    let rest = line(UNSEEN, "", &dress(SHOWS, "后一段。")) + &plain("末段。");
    let cases = [
        hidden("ins", "密语"),
        hidden("ins", "密") + &hidden("ins", "语"),
        hidden("ins", "密") + &hidden("del", "语"),
        hidden("del", "密") + &hidden("ins", "语"),
    ];
    for (nth, middle) in cases.iter().enumerate() {
        let file = docx(&(plain("头一段。") + middle + &rest), &[("styles", STYLES)]);
        let shows = |bytes: &[u8]| {
            // 先退回新敲的回车，再接受删掉的，反过来最后也是这样。
            sights(&untyped(bytes), View::Accept, "密语").contains('见')
        };
        assert!(!shows(&file), "{nth}");
        let book = Book::open(file.clone(), IntoText);
        let built = check(&book, EDITS).unwrap();
        assert!(built.lost.is_empty(), "{nth} {:?}", said(&built));
        for (title, words) in [(true, false), (true, true), (false, true)] {
            let all = edited(&book, |desk| {
                let now = desk.paragraphs();
                let next = now.iter().find(|one| one.text.contains("后一段"));
                let next = next.unwrap().id;
                if title {
                    let level = EditChange::Level {
                        paragraph: next,
                        level: 1,
                    };
                    desk.edit(vec![level]).unwrap();
                }
                if words {
                    desk.edit(vec![text(next, 1, "新")]).unwrap();
                }
            });
            for built in &all[1..3] {
                assert!(said(built).is_empty(), "{nth} {:?}", said(built));
                assert!(!shows(&built.bytes), "{nth} {}", body(&built.bytes));
            }
        }
    }
}

/// 只退回新敲的第几个回车；没给的全部退回。
fn typed_back(bytes: &[u8], nth: usize) -> Vec<u8> {
    let xml = body(bytes);
    let at = xml.match_indices("<w:rPr><w:ins ").nth(nth);
    let Some((at, open)) = at else {
        return bytes.to_vec();
    };
    let xml = [&xml[..at], "<w:rPr><w:del ", &xml[at + open.len()..]].concat();
    with_body(bytes, join(&xml))
}

const BLACK: &str = "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"000000\"/>";

/// 头一段没有写颜色，第二段的样式是白字，第三段是黑底，前两个回车都是作者新敲的。编辑把前两段并起来，头一段的
/// 字落在白字样式里，要写明颜色才看得见；作者再把回车退回去，它又到黑底上：怎么处置都得看得见。没有并的照旧。
#[test]
fn words_we_kept_readable_stay_readable_wherever_the_breaks_go() {
    let second = line(WHITE, "ins", &dress("", "白字")).replace("w:id=\"50\"", "w:id=\"51\"");
    let file = plain("头一段。")
        + &line("", "ins", &dress("", "明处"))
        + &second
        + &line(BLACK, "", &dress("", "后一段"))
        + &plain("末段。");
    let file = docx(&file, &[("styles", STYLES)]);
    let ways = |bytes: &[u8]| {
        let all = [View::Stay, View::Accept, View::Reject].map(|view| (bytes.to_vec(), view));
        let one = [0, 1].map(|nth| (typed_back(bytes, nth), View::Accept));
        let all = all.into_iter().chain(one);
        let all = all.map(|(bytes, view)| sights(&bytes, view, "明处"));
        all.collect::<Vec<_>>()
    };
    // 原件只退回头一个回车，字落到白字那一段，本来就看不见；别的几种都看得见。
    let before = ways(&file);
    assert_eq!(before[3], "色色", "{before:?}");
    assert!([0, 1, 2, 4].iter().all(|&at| before[at] == "见见"));
    let book = Book::open(file, IntoText);
    for joins in [false, true] {
        for kept in [Half::Front, Half::Rear] {
            let all = edited(&book, |desk| {
                let now = desk.paragraphs();
                let (front, rear) = (now[1].id, now[2].id);
                match joins {
                    true => desk.edit(vec![EditChange::Merge { front, rear, kept }]),
                    false => desk.edit(vec![text(front, 1, "新")]),
                }
                .unwrap();
            });
            for built in &all[1..3] {
                let found = ways(&built.bytes);
                let clear = found.iter().all(|one| one == "见见");
                assert!(clear, "{joins} {kept:?} {found:?}\n{}", body(&built.bytes));
                let told = said(built).concat();
                assert!(!told.contains("看不见"), "{told}");
            }
        }
    }
}

/// 没有量过的底色上，自动颜色显示成什么不去猜：原件里那儿另有颜色的，写死颜色、连底色一起写上，怎么处置都看得见。
#[test]
fn an_unmeasured_ground_is_not_left_to_automatic_colour() {
    let auto = "<w:color w:val=\"auto\"/>";
    for (ground, guessed) in [("123456", true), ("202020", false)] {
        let ground = BLACK.replace("000000", ground);
        let file = [
            plain("头一段。"),
            line("", "ins", &dress("", "明处")),
            line(WHITE, "ins", &dress("", "白字")).replace("w:id=\"50\"", "w:id=\"51\""),
            line(&(WHITE.to_string() + &ground), "", &dress("", "后一段")),
            plain("末段。"),
        ];
        let book = Book::open(docx(&file.concat(), &[("styles", STYLES)]), IntoText);
        let all = edited(&book, |desk| {
            let now = desk.paragraphs();
            let (front, rear) = (now[1].id, now[2].id);
            let kept = Half::Front;
            desk.edit(vec![EditChange::Merge { front, rear, kept }])
                .unwrap();
        });
        for built in &all[1..3] {
            let xml = body(&built.bytes);
            assert_eq!(xml.contains(auto), !guessed, "{xml}");
            for view in [View::Stay, View::Accept, View::Reject] {
                assert_eq!(sights(&built.bytes, view, "明处"), "见见", "{xml}");
            }
        }
    }
}

/// 黑色突出显示上的白字靠段落样式才是白的：搬到别的段里，自动颜色在那上面是黑的，看不见，要写明白色。照抄的一段，
/// 退回回车以后才碰上的，列着。
#[test]
fn white_words_on_a_black_highlight_stay_white() {
    let lit = "<w:highlight w:val=\"black\"/>";
    let file = plain("头一段。")
        + &line(WHITE, "ins", &dress(lit, "明处"))
        + &plain("后一段。")
        + &plain("末段。");
    let book = Book::open(docx(&file, &[("styles", STYLES)]), IntoText);
    let fades = |built: &Built| {
        let found = sights(&untyped(&built.bytes), View::Accept, "明处");
        let told = said(built);
        assert_eq!(found == "色色", told.len() == 1, "{told:?}");
        found == "色色" && told[0].contains("原来看得见的 2 个字会和底色一样")
    };
    // 只改头一段：照抄的那一段不动。
    for built in &edited(&book, first_line)[1..3] {
        assert!(fades(built), "{}", body(&built.bytes));
    }
    let joins = |desk: &Desk| {
        let now = desk.paragraphs();
        let (front, rear, kept) = (now[1].id, now[2].id, Half::Rear);
        desk.edit(vec![EditChange::Merge { front, rear, kept }])
            .unwrap();
    };
    for built in &edited(&book, joins) {
        assert_eq!(sights(&built.bytes, View::Accept, "明处"), "见见");
        assert!(!fades(built), "{:?}", said(built));
    }
}

/// 字原来就写着颜色，编辑没有动它，动的是后面那一段：作者再退回回车，字落到同一个颜色的底上。照抄的那一段不去改，
/// 要在清单里说清楚哪一处、几个字、退回什么以后，不把看不见的字摘出来。
#[test]
fn words_that_would_fade_when_a_break_is_taken_back_are_listed() {
    let red = "<w:color w:val=\"C00000\"/>";
    let ground = BLACK.replace("000000", "C00000");
    let after = |ground: &str| {
        plain("头一段。")
            + &line("", "ins", &dress(red, "明处"))
            + &line(ground, "", &dress("", "后一段。"))
            + &plain("末段。")
    };
    for (ground, wanted) in [(&*ground, true), ("", false)] {
        let file = docx(&after(ground), &[("styles", STYLES)]);
        let book = Book::open(file.clone(), IntoText);
        // 一个字没有动过的一份照抄，原件自己就这样，不说。
        let built = check(&book, EDITS).unwrap();
        assert_eq!(body(&built.bytes), body(&file));
        assert!(said(&built).is_empty(), "{:?}", said(&built));
        for at in [0, 1, 2] {
            let all = edited(&book, |desk| {
                let one = desk.paragraphs()[at].id;
                desk.edit(vec![text(one, 1, "新")]).unwrap();
            });
            for built in &all[1..3] {
                let found = sights(&untyped(&built.bytes), View::Accept, "明处");
                // 动到了那一段的，顺手写明白，退回了也看得见。
                let fades = wanted && at != 1;
                assert_eq!(found, if fades { "色色" } else { "见见" }, "{at}");
                let next = if at == 2 {
                    "后新一段。"
                } else {
                    "后一段。"
                };
                let told = format!(
                    "“{next}”前面有一处记着修订的回车：退回这个回车（全部拒绝也一样）以后，原来看得见的 2 个\
                     字会和底色一样或者藏起来，看不见。交出去以前请在 Word 里核对。"
                );
                let told: &[&str] = if fades { &[&told] } else { &[] };
                assert_eq!(said(built), told, "{at}");
            }
        }
    }
}

/// 后一段我们自己要补写（它的段落标记作者删掉了，并到再后一段去会变样子），写出去就和原件不一样了：前一段靠样式
/// 藏着的字也要直接写明，不能只提醒。编辑改的是不相干的末段。
#[test]
fn the_paragraph_before_one_we_rewrite_is_really_hidden() {
    let file = [
        plain("头一段。"),
        line(UNSEEN, "ins", &dress("", "密语")),
        line("", "del", &dress("", "明处。")).replace("w:id=\"50\"", "w:id=\"51\""),
        line(UNSEEN, "", &dress("", "后一段。")),
        plain("末段。"),
    ];
    let file = docx(&file.concat(), &[("styles", STYLES)]);
    // 只退回那个回车，作者删掉的段落标记先不管：字并到“明处。”那一段。
    let shows = |bytes: &[u8]| {
        let xml = body(bytes);
        let mut parts = xml.split("<w:rPr><w:del ");
        let mut xml = parts.next().unwrap().to_string();
        for one in parts {
            xml += "<w:rPr>";
            xml += one.split_once("/>").unwrap().1;
        }
        let bytes = untyped(&with_body(bytes, xml));
        sights(&bytes, View::Accept, "密语").contains('见')
    };
    let mut book = Book::open(file, IntoText);
    let built = check(&book, EDITS).unwrap();
    assert!(shows(&built.bytes));
    assert!(said(&built).iter().any(|one| one.contains("新敲的回车")));
    let last = book.find("末段。");
    book.replace(last, "末", "尾");
    let built = check(&book, EDITS).unwrap();
    assert!(!shows(&built.bytes), "{}", body(&built.bytes));
    let told = said(&built);
    assert!(
        !told.iter().any(|one| one.contains("新敲的回车")),
        "{told:?}"
    );
}

/// 从新敲了回车的一段里移走的字：先退回移动再退回回车，或者反过来，都会并到后一段去。照抄的、只改了不相干的
/// 一段的，都要说；动到相关的哪一段，都要真的藏住。
#[test]
fn a_move_and_a_typed_break_taken_back_together_are_warned_about() {
    let told = "前面还有移走的字：退回那处移动，再退回这个回车以后，原来藏着的 2 个字就会露出来";
    let both = |bytes: &[u8]| {
        let xml = body(bytes).replace("<w:rPr><w:ins ", "<w:rPr><w:del ");
        both_ways(&with_body(bytes, xml), "暗号")
    };
    for (from, to, wanted) in [
        ((UNSEEN, "ins", ""), (UNSEEN, ""), told),
        ((WHITE, "ins", ""), (WHITE, ""), told),
        ((UNSEEN, "ins", HIDE), (UNSEEN, ""), told),
        ((UNSEEN, "ins", ""), (UNSEEN, HIDE), ""),
        ((UNSEEN, "ins", ""), ("", HIDE), ""),
        ((UNSEEN, "", ""), (UNSEEN, ""), ""),
        // 退回移动就露的，照原来的那种说，不说两遍。
        (("", "ins", HIDE), (UNSEEN, ""), ALONE),
    ] {
        let case = Case {
            from,
            to,
            told: wanted,
        };
        let file = case.file();
        let book = Book::open(file.clone(), IntoText);
        let shows = both(&file)[1..].iter().any(|one| one.contains('见'));
        assert_eq!(shows, !wanted.is_empty());
        let right = |built: &Built, wanted: &str| {
            let all = said(built);
            assert_eq!(all.len(), usize::from(!wanted.is_empty()), "{all:?}");
            assert!(all.iter().all(|one| one.contains(wanted)), "{all:?}");
            assert!(!all.concat().contains(['暗', '号']), "{all:?}");
        };
        let built = check(&book, EDITS).unwrap();
        assert_eq!(body(&built.bytes), body(&file));
        right(&built, wanted);
        for built in &edited(&book, first_line)[1..3] {
            let left = if wanted == told { told } else { "" };
            right(built, left);
            assert_eq!(
                both(&built.bytes)[1..].iter().any(|one| one.contains('见')),
                left == told
            );
        }
        // 头一段后面依次是移走的那一段、它后面的、移到的那一段。
        for at in 1..4 {
            for choice in [IntoText, AsMarks] {
                let book = Book::open(file.clone(), choice);
                let all = edited(&book, |desk| {
                    let one = desk.paragraphs()[at].id;
                    desk.edit(vec![text(one, 1, "新")]).unwrap();
                });
                for built in &all[1..3] {
                    right(built, "");
                    if choice == IntoText {
                        let all = both(&built.bytes);
                        assert!(all.iter().all(|one| !one.contains('见')), "{at} {all:?}");
                    }
                }
            }
        }
    }
}

/// 编辑把一段拆开又并回去，写出来和原件一个字节不差：退回回车以后看不清是原件自己的样子，不说。
#[test]
fn a_paragraph_split_and_put_back_does_not_blame_the_text() {
    let red = "<w:color w:val=\"C00000\"/>";
    let file = plain("头一段。")
        + &line("", "ins", &dress(red, "明处"))
        + &line(
            &BLACK.replace("000000", "C00000"),
            "",
            &dress("", "后一段。"),
        )
        + &plain("末段。");
    let file = docx(&file, &[("styles", STYLES)]);
    let book = Book::open(file.clone(), IntoText);
    // 看不清的那几个字自己那一段，写的时候补成看得清的，不会一字不差。
    for (at, kept) in [0, 2, 3]
        .into_iter()
        .flat_map(|at| [(at, Half::Front), (at, Half::Rear)])
    {
        let all = edited(&book, |desk| {
            // 并回去留下的是新的那个号，这一段就算动过。
            let paragraph = desk.paragraphs()[at].id;
            let new = ParagraphId::random();
            let (other, (front, rear)) = match kept {
                Half::Front => (Half::Rear, (new, paragraph)),
                Half::Rear => (Half::Front, (paragraph, new)),
            };
            let split = EditChange::Split {
                paragraph,
                at: 1,
                new,
                kept: other,
                before_anchors: false,
            };
            desk.edit(vec![split]).unwrap();
            desk.edit(vec![EditChange::Merge { front, rear, kept }])
                .unwrap();
        });
        for built in &all[1..3] {
            assert_eq!(body(&built.bytes), body(&file), "{at} {kept:?}");
            assert!(said(built).is_empty(), "{at} {:?}", said(built));
        }
    }
}
