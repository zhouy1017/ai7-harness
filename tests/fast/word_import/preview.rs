//! 预览里改章节、长段拆分、没有样式的稿子，和公版样书一个字不少。

use super::marked;
use std::io::{Cursor, Read, Write};

use ai7_docx::{
    import::{self, HiddenWhy, ImportChange, ImportWhat, RevisionChoice},
    model::{Part, View},
};
use quick_xml::{Reader, escape::resolve_predefined_entity, events::Event};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

use super::*;

/// 只有正文的最小 docx，里面是这一段正文的 XML。
pub(super) fn docx(body: &str) -> Vec<u8> {
    let xml = format!(
        "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
         <w:body>{body}</w:body></w:document>"
    );
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("word/document.xml", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(xml.as_bytes()).unwrap();
    zip.finish().unwrap().into_inner()
}

/// 每段一截字。
pub(super) fn plain(paragraphs: &[&str]) -> Vec<u8> {
    let body: String = paragraphs
        .iter()
        .map(|text| format!("<w:p><w:r><w:t xml:space=\"preserve\">{text}</w:t></w:r></w:p>"))
        .collect();
    docx(&body)
}

fn chapters(preview: &import::Preview) -> Vec<(u32, String)> {
    let all = preview.chapters().into_iter();
    all.map(|one| (one.paragraph, one.title)).collect()
}

#[test]
fn headings_without_styles_are_found_and_the_contents_list_is_not() {
    let file = plain(&[
        "山中杂记",
        "目录",
        "第一章 入山……1",
        "第二章 寻泉……9",
        "第三章 下山……20",
        "第一章 入山",
        "清早出门，山路还湿着。",
        "第二章 寻泉",
        "泉在第三章里才找到。",
        "第三章 下山",
        "天黑以前回到村里。",
    ]);
    let preview = import::open("山中杂记.docx", &file).unwrap();
    let found = chapters(&preview);
    let titles: Vec<_> = found.iter().map(|one| (one.0, &*one.1)).collect();
    assert_eq!(
        titles,
        [
            (0, "开头部分"),
            (5, "第一章 入山"),
            (7, "第二章 寻泉"),
            (9, "第三章 下山")
        ]
    );
    assert!(preview.issues().is_empty(), "{:?}", preview.issues());
}

#[test]
fn a_book_without_headings_is_one_chapter() {
    let preview = import::open("a.docx", &plain(&["只是一段话。", "又一段。"])).unwrap();
    assert_eq!(preview.chapters().len(), 1);
    assert_eq!(preview.summary(import_id()).title, "a");
}

#[test]
fn chapters_can_be_split_joined_renamed_and_made_into_one() {
    let mut preview = open("chapters.docx").unwrap();
    preview
        .adjust(&[
            ImportChange::Join { paragraph: 5 },
            ImportChange::Open { paragraph: 2 },
            ImportChange::Rename {
                paragraph: 2,
                title: "清晨".into(),
            },
            ImportChange::Level {
                paragraph: 9,
                level: 1,
            },
            ImportChange::Level {
                paragraph: 10,
                level: 0,
            },
        ])
        .unwrap();
    let starts: Vec<_> = chapters(&preview).into_iter().map(|one| one.0).collect();
    assert_eq!(starts, [1, 2, 3, 7, 8, 9]);
    assert_eq!(chapters(&preview)[1].1, "清晨");
    // 重号跟着并掉了。
    use import::ImportIssueKind as Kind;
    assert!(
        !preview
            .issues()
            .iter()
            .any(|one| matches!(one.kind, Kind::RepeatedChapter { .. }))
    );
    let text = preview.text(0);
    assert_eq!(text.total, 12);
    assert!(text.paragraphs[2].opens && !text.paragraphs[5].opens);
    assert_eq!(text.paragraphs[10].level, 0);
    let stored = preview.manuscript(RevisionChoice::IntoText);
    assert_eq!(stored.chapters[1].title.as_deref(), Some("清晨"));
    assert_eq!(stored.chapters[0].title, None);

    preview.adjust(&[ImportChange::OneChapter]).unwrap();
    assert_eq!(preview.chapters().len(), 1);
    assert_eq!(preview.chapters()[0].paragraphs, 12);

    // 指到没有的段，整批都不做。
    let before = chapters(&preview);
    let wrong = [
        ImportChange::Open { paragraph: 3 },
        ImportChange::Open { paragraph: 99 },
    ];
    assert!(preview.adjust(&wrong).is_err());
    assert_eq!(chapters(&preview), before);
}

#[test]
fn a_very_long_paragraph_is_cut_at_sentence_ends_and_recorded() {
    let long = "山路很长，走了很久。".repeat(2000);
    let preview = import::open("a.docx", &plain(&[&long])).unwrap();
    let stored = preview.manuscript(RevisionChoice::IntoText);
    assert!(stored.paragraphs.len() > 1);
    let mut joined = String::new();
    for (nth, piece) in stored.paragraphs.iter().enumerate() {
        assert!(piece.text.encode_utf16().count() <= 8000);
        assert!(piece.text.ends_with('。'));
        assert_eq!(piece.place.piece, nth as u32 + 1);
        assert_eq!(piece.place.number, 0);
        assert_eq!(piece.place.starts_at, joined.encode_utf16().count() as u32);
        joined += &piece.text;
    }
    assert_eq!(joined, long);
    let items = preview.items();
    assert!(
        items
            .iter()
            .any(|one| one.what == ImportWhat::LongParagraphs)
    );
}

#[test]
fn hidden_words_are_listed_one_by_one_and_kept() {
    let body = "<w:p><w:r><w:t>看得见</w:t></w:r>\
        <w:r><w:rPr><w:vanish/></w:rPr><w:t>藏起来</w:t></w:r>\
        <w:r><w:rPr><w:color w:val=\"FFFFFF\"/></w:rPr><w:t>白字</w:t></w:r>\
        <w:r><w:rPr><w:sz w:val=\"2\"/></w:rPr><w:t>小字</w:t></w:r>\
        <w:r><w:t>零\u{200b}宽</w:t></w:r>\
        <w:r><w:rPr><w:color w:val=\"FFFFFF\"/><w:highlight w:val=\"black\"/></w:rPr><w:t>反白</w:t></w:r></w:p>";
    let xml = format!(
        "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
         <w:body>{body}</w:body></w:document>"
    );
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("word/document.xml", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(xml.as_bytes()).unwrap();
    let preview = import::open("a.docx", &zip.finish().unwrap().into_inner()).unwrap();
    assert_eq!(
        preview.document().lay_out(View::Clean)[0].text,
        "看得见藏起来白字小字零\u{200b}宽反白"
    );
    use import::{HiddenWhy as Why, ImportIssueKind as Kind};
    let found: Vec<_> = preview
        .issues()
        .into_iter()
        .filter_map(|one| match one.kind {
            Kind::HiddenText { why } => Some((why, one.excerpt)),
            _ => None,
        })
        .collect();
    assert_eq!(
        found,
        [
            (Why::Hidden, "藏起来".to_string()),
            (Why::SameColour, "白字".into()),
            (Why::TooSmall, "小字".into()),
            (Why::ZeroWidth, "零宽".into()),
        ]
    );
}

/// 自动颜色在深的底色上显示成白的，看得见，也盖得掉样式里的白字；只有黑色的突出显示上它还是黑的。真 Word 里量过。
#[test]
fn automatic_colour_is_only_lost_on_a_black_highlight() {
    let black = "w:val=\"clear\" w:color=\"auto\" w:fill=\"000000\"";
    let (auto, lit) = (
        "<w:color w:val=\"auto\"/>",
        "<w:highlight w:val=\"black\"/>",
    );
    let white = "<w:pPr><w:pStyle w:val=\"White\"/></w:pPr>";
    let run = |look: &str, text: &str| format!("<w:r><w:rPr>{look}</w:rPr><w:t>{text}</w:t></w:r>");
    let body = [
        format!(
            "<w:p><w:pPr><w:shd {black}/></w:pPr>{}</w:p>",
            run("", "深底")
        ),
        format!(
            "<w:p><w:pPr><w:shd {black}/></w:pPr>{}</w:p>",
            run(auto, "写明")
        ),
        format!("<w:p>{}</w:p>", run(&format!("<w:shd {black}/>"), "底纹")),
        format!("<w:p>{white}{}{}</w:p>", run(auto, "黑字"), run("", "白字")),
        format!("<w:p>{white}{}</w:p>", run(lit, "反白")),
        format!(
            "<w:p>{}{}</w:p>",
            run(lit, "涂一"),
            run(&format!("{auto}{lit}"), "涂二")
        ),
    ];
    let space = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"";
    let styles = "<w:style w:type=\"paragraph\" w:styleId=\"White\"><w:name w:val=\"白段\"/>\
                  <w:rPr><w:color w:val=\"FFFFFF\"/></w:rPr></w:style>";
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, xml) in [
        (
            "word/document.xml",
            format!("<w:document {space}><w:body>{}</w:body></w:document>", body.concat()),
        ),
        ("word/styles.xml", format!("<w:styles {space}>{styles}</w:styles>")),
        (
            "word/_rels/document.xml.rels",
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
             <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>"
                .to_string(),
        ),
    ] {
        zip.start_file(name, SimpleFileOptions::default()).unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
    }
    let preview = import::open("a.docx", &zip.finish().unwrap().into_inner()).unwrap();
    let found = preview
        .issues()
        .into_iter()
        .filter_map(|one| match one.kind {
            import::ImportIssueKind::HiddenText { .. } => Some(one.excerpt),
            _ => None,
        });
    assert_eq!(found.collect::<Vec<_>>(), ["白字", "涂一涂二"]);
}

/// 最简单的读法：正文里 `w:t` 的字接起来，制表符当空格，换行不算，图形里的不取。
/// 不用被测的读法，自己读一遍才比得出少了什么。
fn bare_words(file: &[u8]) -> String {
    let mut xml = String::new();
    ZipArchive::new(Cursor::new(file))
        .unwrap()
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    let mut reader = Reader::from_str(&xml);
    let (mut words, mut in_text) = (String::new(), false);
    loop {
        match reader.read_event().unwrap() {
            Event::Start(tag) => match tag.name().as_ref() {
                "w:t" => in_text = true,
                "w:drawing" | "w:pict" | "mc:AlternateContent" => {
                    reader.read_to_end(tag.name()).unwrap();
                }
                _ => {}
            },
            Event::Empty(tag) if tag.name().as_ref() == "w:tab" => words.push(' '),
            Event::Text(part) if in_text => words.push_str(&part.xml10_content()),
            Event::GeneralRef(part) if in_text => match part.resolve_char_ref().unwrap() {
                Some(one) => words.push(one),
                None => words.push_str(resolve_predefined_entity(&part).unwrap()),
            },
            Event::End(tag) if tag.name().as_ref() == "w:t" => in_text = false,
            Event::Eof => return words.replace('\t', " ").replace('\n', ""),
            _ => {}
        }
    }
}

/// 公版样书：和最简单的读法比，一个字不少、不多。
#[test]
fn public_sample_books_lose_nothing() {
    for name in [
        "sample1",
        "luxun-nahan",
        "luxun-zhaohua-xishi",
        "liue-laocan-youji",
        "wujingzi-rulin-waishi",
    ] {
        let bytes = sample(&format!("SampleBooks/{name}.docx"));
        let simple = bare_words(&bytes);
        let preview = import::open(name, &bytes).unwrap();
        let stored = preview.manuscript(RevisionChoice::IntoText);
        let read: String = stored
            .paragraphs
            .iter()
            .filter(|one| one.part == Part::Body)
            .map(|one| one.text.replace('\n', ""))
            .collect();
        assert_eq!(read, simple, "{name}");
        assert!(!preview.chapters().is_empty(), "{name}");
    }
}

#[test]
fn the_stored_form_says_which_characters_are_unseen() {
    let body = "<w:p><w:r><w:t>看得见</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>藏起来</w:t></w:r>\
                <w:r><w:t>。</w:t></w:r>\
                <w:del w:id=\"1\" w:author=\"甲\"><w:r><w:rPr><w:vanish/></w:rPr><w:delText>删掉的</w:delText></w:r></w:del>\
                <w:ins w:id=\"2\" w:author=\"乙\"><w:r><w:t>新</w:t></w:r><w:r><w:rPr><w:sz w:val=\"2\"/></w:rPr><w:t>小字</w:t></w:r></w:ins></w:p>";
    let file = docx(body);
    let preview = import::open("a.docx", &file).unwrap();
    let words = |stored: &import::Manuscript| -> Vec<(String, HiddenWhy)> {
        let each = stored.hidden.iter().map(|one| {
            let text: Vec<u16> = stored.paragraphs[one.paragraph]
                .text
                .encode_utf16()
                .collect();
            let range = one.start as usize..one.end as usize;
            (String::from_utf16_lossy(&text[range]), one.why)
        });
        each.collect()
    };
    let own = |text: &str, why| (text.to_string(), why);

    let clean = preview.manuscript(RevisionChoice::IntoText);
    assert_eq!(
        words(&clean),
        [
            own("藏起来", HiddenWhy::Hidden),
            own("小字", HiddenWhy::TooSmall)
        ]
    );
    let marked = marked(&preview);
    assert_eq!(
        words(&marked),
        [
            own("藏起来", HiddenWhy::Hidden),
            own("删掉的", HiddenWhy::Hidden)
        ]
    );
    assert_eq!(marked.suggestions[1].hidden, [(1, 3, HiddenWhy::TooSmall)]);
    let listed: Vec<_> = preview
        .issues()
        .into_iter()
        .map(|one| one.excerpt)
        .collect();
    assert!(listed.contains(&"删掉的".to_string()), "{listed:?}");
}
