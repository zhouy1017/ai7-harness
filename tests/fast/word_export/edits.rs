//! 编辑各种改法写出去以后，两种读法各读出什么、别的东西有没有动。

use ai7_docx::{
    export::{ExportFailed, ExportOptions},
    import::RevisionChoice,
};

use super::{
    Book,
    make::{bold, docx, para, plain, run},
    reader::{self, View},
};

const BODY: &str = "word/document.xml";

fn xml(bytes: &[u8], part: &str) -> String {
    String::from_utf8(reader::unzip(bytes)[part].clone()).unwrap()
}

/// 全部接受是 `accepted`，全部拒绝是原稿。返回正文部件。
fn check(book: &Book, options: ExportOptions, accepted: &[&str]) -> String {
    let built = book.export(options);
    reader::sound(&built.bytes);
    assert_eq!(reader::read(&built.bytes, BODY, View::Accept), accepted);
    let rejected = match options.show_edits {
        true => reader::read(&book.original, BODY, View::Reject),
        false => book.texts(ai7_protocol::ops::manuscript::Part::Body),
    };
    assert_eq!(reader::read(&built.bytes, BODY, View::Reject), rejected);
    xml(&built.bytes, BODY)
}

fn open(body: &str) -> Book {
    Book::open(docx(body, &[]), RevisionChoice::IntoText)
}

fn three() -> Book {
    open(
        &[
            para(&format!(
                "{}{}{}",
                run("潮水"),
                bold("记得"),
                run("每一条船。")
            )),
            plain("灯塔建于光绪年间。"),
            plain("雾散得很慢。"),
        ]
        .concat(),
    )
}

/// 没改到的部分，一个字节不变。
fn untouched(book: &Book, written: &str, words: &str) {
    let original = xml(&book.original, BODY);
    let start = original.find(words).unwrap();
    let start = original[..start].rfind("<w:p>").unwrap();
    let end = start + original[start..].find("</w:p>").unwrap() + 6;
    assert!(
        written.contains(&original[start..end]),
        "{words}: {written}"
    );
}

#[test]
fn a_changed_word_keeps_the_formatting_and_the_other_paragraphs() {
    let mut book = three();
    book.replace(0, "记得", "认得𠮷<&>\"'");
    let written = check(
        &book,
        ExportOptions::default(),
        &[
            "潮水认得𠮷<&>\"'每一条船。",
            "灯塔建于光绪年间。",
            "雾散得很慢。",
        ],
    );
    untouched(&book, &written, "灯塔");
    untouched(&book, &written, "雾散");
    // 换上的字照换掉的字的格式。
    let inserted = &written[written.find("<w:ins ").unwrap()..];
    assert!(inserted.starts_with("<w:ins w:id=") && inserted.contains("w:author=\"编辑\""));
    assert!(inserted[..inserted.find("</w:ins>").unwrap()].contains("<w:b/>"));
}

#[test]
fn a_character_word_cannot_hold_stops_the_export() {
    for one in ['\u{1}', '\u{b}', '\u{fffe}', '\r'] {
        let mut book = three();
        book.replace(1, "光绪", &format!("光{one}绪"));
        assert!(book.build(ExportOptions::default()).is_err(), "{one:?}");
    }
}

#[test]
fn a_typed_combining_mark_stays_as_typed() {
    let mut book = three();
    book.replace(2, "很慢", "很慢e\u{301}");
    let built = book.export(ExportOptions::default());
    let written = xml(&built.bytes, BODY);
    assert!(
        written.contains("<w:t xml:space=\"preserve\">\u{301}</w:t>"),
        "{written}"
    );
}

#[test]
fn emptied_split_joined_and_deleted_paragraphs() {
    for show_edits in [true, false] {
        let options = ExportOptions {
            show_edits,
            ..Default::default()
        };

        let mut book = three();
        book.replace(1, "灯塔建于光绪年间。", "");
        check(&book, options, &["潮水记得每一条船。", "雾散得很慢。"]);

        let mut book = three();
        book.split(0, "每一");
        check(
            &book,
            options,
            &[
                "潮水记得",
                "每一条船。",
                "灯塔建于光绪年间。",
                "雾散得很慢。",
            ],
        );

        let mut book = three();
        book.merge(0);
        check(
            &book,
            options,
            &["潮水记得每一条船。灯塔建于光绪年间。", "雾散得很慢。"],
        );

        for at in 0..3 {
            let mut book = three();
            book.paragraphs.remove(at);
            let mut left = book.texts(ai7_protocol::ops::manuscript::Part::Body);
            let written = check(
                &book,
                options,
                &left.iter().map(String::as_str).collect::<Vec<_>>(),
            );
            left.clear();
            // 不记修订时删掉的段整个没有了。
            assert_eq!(
                written.matches("</w:p>").count(),
                if show_edits { 3 } else { 2 }
            );
        }

        for at in [0, 1, 3] {
            let mut book = three();
            book.insert(at, "码头上很安静。");
            let mut wanted = vec!["潮水记得每一条船。", "灯塔建于光绪年间。", "雾散得很慢。"];
            wanted.insert(at, "码头上很安静。");
            let written = check(&book, options, &wanted);
            untouched(&book, &written, "灯塔");
        }
    }
}

#[test]
fn a_moved_paragraph_leaves_one_place_and_arrives_at_the_other() {
    let mut book = three();
    let first = book.paragraphs.remove(0);
    book.paragraphs.push(first);
    book.replace(2, "每一条", "每条");
    let written = check(
        &book,
        ExportOptions::default(),
        &["灯塔建于光绪年间。", "雾散得很慢。", "潮水记得每条船。"],
    );
    untouched(&book, &written, "灯塔");
    untouched(&book, &written, "雾散");
}

#[test]
fn splitting_inside_links_and_author_revisions_stays_well_formed() {
    let author = "w:author=\"样例作者\" w:date=\"2026-01-01T00:00:00Z\"";
    let body = [
        para(&format!(
            "{}<w:hyperlink w:anchor=\"a\">{}</w:hyperlink><w:ins w:id=\"7\" {author}>{}</w:ins>\
             <w:del w:id=\"8\" {author}><w:r><w:delText>丢掉的</w:delText></w:r></w:del>{}",
            run("看"),
            run("港务公告"),
            run("新来的船队"),
            run("。")
        )),
        plain("完。"),
    ]
    .concat();
    let mut book = Book::open(docx(&body, &[]), RevisionChoice::IntoText);
    book.split(0, "公告");
    book.replace(1, "船队", "大船队");
    let written = check(
        &book,
        ExportOptions::default(),
        &["看港务", "公告新来的大船队。", "完。"],
    );
    // 作者的修订原样还在，编辑插的字不套在作者的插入里面。
    assert!(written.contains("丢掉的"));
    for one in written.split("<w:ins ").skip(1) {
        // 段落标记上的插入是个空元素，不圈东西。
        if one[..one.find('>').unwrap()].ends_with('/') {
            continue;
        }
        let inside = &one[..one.find("</w:ins>").unwrap()];
        assert!(!inside.contains("<w:ins "), "{written}");
    }
    let mut ids: Vec<&str> = written
        .split("w:id=\"")
        .skip(1)
        .map(|one| &one[..one.find('"').unwrap()])
        .collect();
    let count = ids.len();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), count, "修订号重复：{written}");
}

#[test]
fn a_long_paragraph_cut_at_a_soft_return_is_put_back_together() {
    let front = "甲。".repeat(3000);
    let back = "乙。".repeat(3000);
    let body = para(&format!("{}<w:r><w:br/></w:r>{}", run(&front), run(&back)));
    let mut book = open(&body);
    assert_eq!(book.paragraphs.len(), 2);
    assert_eq!(book.origins[1].starts_at, 6001);
    // 改了前一截的字数，回车还在。
    book.replace(0, "甲。", "丙丁戊。");
    let wanted = format!("丙丁戊。{}\n{back}", &front["甲。".len()..]);
    let written = check(&book, ExportOptions::default(), &[&wanted]);
    assert_eq!(written.matches("<w:p>").count(), 1);

    // 在两截中间插一段：回车换成真的分段。
    let mut book = open(&body);
    book.insert(1, "中间。");
    check(&book, ExportOptions::default(), &[&front, "中间。", &back]);

    // 切在句子末尾的，并回去不多出东西。
    let long = "丙。".repeat(6000);
    let mut book = open(&plain(&long));
    book.replace(1, "丙。", "丁。");
    let at = 8000 / 2;
    let mut wanted: Vec<char> = long.chars().collect();
    wanted[at * 2] = '丁';
    let wanted: String = wanted.into_iter().collect();
    check(&book, ExportOptions::default(), &[&wanted]);
}

#[test]
fn tables_footnotes_and_text_boxes_keep_their_shape() {
    let cell = |text: &str| format!("<w:tc><w:tcPr/>{}</w:tc>", plain(text));
    let note = "<w:r><w:footnoteReference w:id=\"2\"/></w:r>";
    let boxed = format!(
        "<w:r><w:pict><v:textbox xmlns:v=\"urn:schemas-microsoft-com:vml\"><w:txbxContent>{}</w:txbxContent></v:textbox></w:pict></w:r>",
        plain("框里的字。")
    );
    let body = [
        para(&format!("{}{note}{}{boxed}", run("灯塔"), run("重修过。"))),
        format!(
            "<w:tbl><w:tr>{}{}</w:tr></w:tbl>",
            cell("船名"),
            cell("归港")
        ),
        plain("末段。"),
    ]
    .concat();
    let footnotes = format!("<w:footnote w:id=\"2\">{}</w:footnote>", plain("据县志。"));
    let original = docx(&body, &[("footnotes", &footnotes)]);
    let mut book = Book::open(original, RevisionChoice::IntoText);
    let at = book.find("灯塔");
    book.replace(at, "重修过", "又重修过");
    let at = book.find("县志");
    book.replace(at, "县志", "旧县志");
    // 表格后面插一段，落在表外。
    let at = book.find("末段");
    book.insert(at, "表后。");
    book.paragraphs[at].cell = None;
    let built = book.export(ExportOptions::default());
    reader::sound(&built.bytes);
    let written = xml(&built.bytes, BODY);
    assert!(written.contains("框里的字。"));
    assert!(written.contains("<w:footnoteReference w:id=\"2\"/>"));
    assert!(
        written.find("</w:tbl>").unwrap() < written.find("表后").unwrap(),
        "{written}"
    );
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Accept),
        ["灯塔又重修过。", "船名", "归港", "表后。", "末段。"]
    );
    assert_eq!(
        reader::read(&built.bytes, "word/footnotes.xml", View::Accept),
        ["据旧县志。"]
    );
    assert_eq!(
        reader::read(&built.bytes, "word/footnotes.xml", View::Reject),
        ["据县志。"]
    );
}

#[test]
fn a_deleted_paragraph_takes_its_note_number_with_it() {
    let note = "<w:r><w:footnoteReference w:id=\"2\"/></w:r>";
    let body = [para(&format!("{}{note}", run("有注。"))), plain("无注。")].concat();
    let footnotes = format!("<w:footnote w:id=\"2\">{}</w:footnote>", plain("注文。"));
    for show_edits in [true, false] {
        let original = docx(&body, &[("footnotes", &footnotes)]);
        let mut book = Book::open(original, RevisionChoice::IntoText);
        book.paragraphs.remove(0);
        let built = book.export(ExportOptions {
            show_edits,
            ..Default::default()
        });
        let written = xml(&built.bytes, BODY);
        assert_eq!(
            written.contains("footnoteReference"),
            show_edits,
            "{written}"
        );
        assert_eq!(reader::read(&built.bytes, BODY, View::Accept), ["无注。"]);
    }
}

#[test]
fn a_changed_heading_level_is_a_property_revision() {
    let mut book = three();
    book.paragraphs[1].level = 2;
    let built = book.export(ExportOptions::default());
    let written = xml(&built.bytes, BODY);
    assert!(written.contains("<w:outlineLvl w:val=\"1\"/>"), "{written}");
    assert!(written.contains("<w:pPrChange "), "{written}");
    untouched(&book, &written, "雾散");
}

#[test]
fn the_same_manuscript_twice_differs_only_in_the_time() {
    let mut book = three();
    book.replace(1, "光绪", "同治");
    book.comment(2, "很慢", "再想想。");
    let first = book.export(ExportOptions::default());
    assert_eq!(first, book.export(ExportOptions::default()));
    let later = ai7_docx::export::build(
        &book.request(ExportOptions::default(), super::AT + 3600),
        &|| false,
    )
    .unwrap();
    assert_eq!(first.number, later.number);
    let dates = |bytes: &[u8]| {
        let mut text = xml(bytes, BODY);
        while let Some(at) = text.find(" w:date=\"") {
            let end = at + 9 + text[at + 9..].find('"').unwrap() + 1;
            text.replace_range(at..end, "");
        }
        text
    };
    assert_eq!(dates(&first.bytes), dates(&later.bytes));
    for part in ["word/comments.xml", "docProps/custom.xml"] {
        assert_eq!(xml(&first.bytes, part), xml(&later.bytes, part));
    }
}

#[test]
fn input_that_does_not_fit_the_original_is_refused() {
    let mut book = three();
    let cancelled =
        ai7_docx::export::build(&book.request(ExportOptions::default(), super::AT), &|| true);
    assert_eq!(cancelled, Err(ai7_docx::export::Failed::Cancelled));

    let mut request = book.request(ExportOptions::default(), super::AT);
    // 原件还在，是读法旧了：不能说成原件找不到，叫编辑去翻备份。
    request.parser += 1;
    let old = ai7_docx::export::build(&request, &|| false).unwrap_err();
    assert_eq!(old.why(), Some(ExportFailed::OldReading));

    book.origins[1].starts_at = 3;
    assert!(book.build(ExportOptions::default()).is_err());

    let doc = super::sample("tests/fixtures09/word-doc/sample.doc");
    let mut book = Book::open(doc.clone(), RevisionChoice::IntoText);
    book.original = doc;
    assert!(book.build(ExportOptions::default()).is_err());
}

#[test]
fn what_word_keeps_around_the_words_stays_around_them() {
    let field = |instruction: &str, result: &str| {
        format!(
            "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText xml:space=\"preserve\">{instruction}</w:instrText></w:r>\
             <w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>{}<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>",
            run(result)
        )
    };
    let body = [para(&format!(
        "<w:bookmarkStart w:id=\"0\" w:name=\"a\"/>{}<w:proofErr w:type=\"spellStart\"/>\
         <w:r><w:tab/><w:t>乙</w:t><w:br w:type=\"page\"/><w:t>丙</w:t></w:r><w:proofErr w:type=\"spellEnd\"/>\
         <w:bookmarkEnd w:id=\"0\"/>{}{}<w:unknownThing w:val=\"1\"/>",
        run("甲"),
        field(" PAGEREF a ", "十二"),
        run("尾。")
    ))]
    .concat();
    let note = format!(
        "<w:footnote w:id=\"2\">{}</w:footnote>",
        para(&format!(
            "<w:r><w:footnoteRef/></w:r>{}",
            run("注的开头和结尾。")
        ))
    );
    let with_note = body.replace(
        "<w:unknownThing",
        "<w:r><w:footnoteReference w:id=\"2\"/></w:r><w:unknownThing",
    );
    let mut book = Book::open(
        docx(&with_note, &[("footnotes", &note)]),
        RevisionChoice::IntoText,
    );
    book.replace(0, "甲", "甲甲");
    book.replace(0, "十二", "十三");
    book.replace(0, "尾", "末");
    let at = book.find("注的开头");
    book.replace(at, "注的", "这条注的");
    book.split(at, "和结尾");
    let built = book.export(ExportOptions::default());
    reader::sound(&built.bytes);
    let written = xml(&built.bytes, BODY);
    for kept in [
        "w:bookmarkStart",
        "w:bookmarkEnd",
        "<w:tab/>",
        "w:type=\"page\"",
        " PAGEREF a ",
        "<w:unknownThing w:val=\"1\"/>",
    ] {
        assert_eq!(written.matches(kept).count(), 1, "{kept}: {written}");
    }
    assert_eq!(written.matches("fldCharType").count(), 3, "{written}");
    let notes = xml(&built.bytes, "word/footnotes.xml");
    assert_eq!(notes.matches("<w:footnoteRef/>").count(), 1, "{notes}");
    assert_eq!(
        reader::read(&built.bytes, "word/footnotes.xml", View::Accept),
        ["这条注的开头", "和结尾。"]
    );
    assert_eq!(
        reader::read(&built.bytes, "word/footnotes.xml", View::Reject),
        ["注的开头和结尾。"]
    );
}

/// 乱改试出来过的几种：拆段、并段、挪段挤在一处。
#[test]
fn splits_joins_and_moves_next_to_each_other() {
    for show_edits in [true, false] {
        let options = ExportOptions {
            show_edits,
            ..Default::default()
        };

        // 拆开，后一半再和下一段并起来。
        let mut book = three();
        book.split(0, "每一");
        book.merge(1);
        check(
            &book,
            options,
            &["潮水记得", "每一条船。灯塔建于光绪年间。", "雾散得很慢。"],
        );

        // 删掉一段的位置上挪来另一段。
        let mut book = three();
        book.insert(3, "末段。");
        book.paragraphs.remove(2);
        let first = book.paragraphs.remove(0);
        book.paragraphs.insert(1, first);
        check(
            &book,
            options,
            &["灯塔建于光绪年间。", "潮水记得每一条船。", "末段。"],
        );

        // 挪来的段落在新拆出的两段中间。
        let mut book = three();
        let last = book.paragraphs.remove(2);
        book.split(0, "每一");
        book.paragraphs.insert(1, last);
        book.insert(2, "新添的一段。");
        check(
            &book,
            options,
            &[
                "潮水记得",
                "雾散得很慢。",
                "新添的一段。",
                "每一条船。",
                "灯塔建于光绪年间。",
            ],
        );
    }
}
