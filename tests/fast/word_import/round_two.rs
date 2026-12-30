//! 独立复核指出的几处：少字、丢章、目录当正文、小文件吃光内存、慢得没有尽头。

use super::marked;
use std::{
    io::{Cursor, Write},
    time::{Duration, Instant},
};

use ai7_docx::{
    import::{self, ImportRefused as Refused, Manuscript, Preview, RevisionChoice},
    model::{Anchor, Part},
};
use zip::{ZipWriter, write::SimpleFileOptions};

const W: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" \
    xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" \
    xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\"";
const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/// 按部件名拼一份 docx。`parts` 里的是正文以外的部件：名字和根元素里面的东西。
pub(super) fn package(body: &str, parts: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let mut put = |name: &str, content: &str| {
        zip.start_file(name, SimpleFileOptions::default()).unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    };
    let document = format!("<w:document {W}><w:body>{body}</w:body></w:document>");
    put("word/document.xml", &document);
    let mut rels = String::new();
    for (nth, (kind, inner)) in parts.iter().enumerate() {
        put(
            &format!("word/{kind}.xml"),
            &format!("<w:{kind} {W}>{inner}</w:{kind}>"),
        );
        rels += &format!(
            "<Relationship Id=\"r{nth}\" Type=\"{OFFICE}/{kind}\" Target=\"{kind}.xml\"/>"
        );
    }
    put(
        "word/_rels/document.xml.rels",
        &format!(
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{rels}</Relationships>"
        ),
    );
    zip.finish().unwrap().into_inner()
}

pub(super) fn read(body: &str, parts: &[(&str, &str)]) -> Preview {
    import::open("x.docx", &package(body, parts)).unwrap()
}

pub(super) fn run(text: &str) -> String {
    format!("<w:r><w:t xml:space=\"preserve\">{text}</w:t></w:r>")
}

fn inserted(text: &str) -> String {
    format!("<w:ins w:id=\"9\" w:author=\"作者\">{}</w:ins>", run(text))
}

const NEW_MARK: &str = "<w:pPr><w:rPr><w:ins w:id=\"8\" w:author=\"作者\"/></w:rPr></w:pPr>";

fn p(inner: &str) -> String {
    format!("<w:p>{inner}</w:p>")
}

fn texts(stored: &Manuscript) -> Vec<&str> {
    stored.paragraphs.iter().map(|one| &*one.text).collect()
}

fn suggested(stored: &Manuscript) -> Vec<(usize, u32, u32, &str)> {
    let all = stored.suggestions.iter();
    all.map(|one| (one.paragraph, one.start, one.end, &*one.replacement))
        .collect()
}

#[test]
fn inserted_paragraph_with_an_old_mark_keeps_its_text() {
    let body = p(&run("甲")) + &p(&inserted("补写的一段"));
    let stored = marked(&read(&body, &[]));
    assert_eq!(texts(&stored), ["甲", ""]);
    assert_eq!(suggested(&stored), [(1, 0, 0, "补写的一段")]);
}

#[test]
fn paragraphs_added_after_one_keep_their_text() {
    let body = p(&format!("{NEW_MARK}{}", run("甲")))
        + &p(&format!("{NEW_MARK}{}", inserted("新一段")))
        + &p(&inserted("新二段"));
    let stored = marked(&read(&body, &[]));
    assert_eq!(texts(&stored), ["甲", "", ""]);
    assert_eq!(
        suggested(&stored),
        [(1, 0, 0, "新一段"), (2, 0, 0, "新二段")]
    );
}

#[test]
fn an_unaccepted_split_is_not_applied_to_the_draft() {
    let body = p(&format!("{NEW_MARK}{}", run("甲乙")))
        + &p(&format!("{NEW_MARK}{}", inserted("新")))
        + &p(&run("丙丁"));
    let stored = marked(&read(&body, &[]));
    assert_eq!(texts(&stored), ["甲乙丙丁"]);
    assert_eq!(suggested(&stored), [(0, 2, 2, "新")]);
}

#[test]
fn each_split_point_gets_its_own_note() {
    let body = p(&format!("{NEW_MARK}{}", run("甲")))
        + &p(&format!("{NEW_MARK}{}", run("乙")))
        + &p(&run("丙"));
    let stored = marked(&read(&body, &[]));
    assert_eq!(texts(&stored), ["甲乙丙"]);
    let notes: Vec<_> = stored
        .comments
        .iter()
        .map(|one| (one.start, &*one.quote, one.body.contains("另起了一段")))
        .collect();
    assert_eq!(notes, [(1, "乙", true), (2, "丙", true)]);
}

const HEADING: &str = "<w:style w:type=\"paragraph\" w:styleId=\"h\"><w:name w:val=\"heading 1\"/>\
    <w:pPr><w:numPr><w:numId w:val=\"1\"/></w:numPr></w:pPr></w:style>";

fn level(at: u32, text: &str, extra: &str) -> String {
    format!(
        "<w:lvl w:ilvl=\"{at}\"><w:start w:val=\"1\"/><w:numFmt w:val=\"chineseCounting\"/>\
         <w:lvlText w:val=\"{text}\"/>{extra}</w:lvl>"
    )
}

fn list(levels: &str) -> String {
    format!(
        "<w:abstractNum w:abstractNumId=\"0\">{levels}</w:abstractNum>\
         <w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num>"
    )
}

const H: &str = "<w:pPr><w:pStyle w:val=\"h\"/></w:pPr>";

fn titles(preview: &Preview) -> Vec<String> {
    preview
        .chapters()
        .into_iter()
        .map(|one| one.title)
        .collect()
}

#[test]
fn a_heading_that_is_only_a_number_still_opens_its_chapter() {
    let body = p(H) + &p(&run("甲。")) + &p(H) + &p(&run("乙。"));
    let numbering = list(&level(0, "第%1章", ""));
    let preview = read(&body, &[("styles", HEADING), ("numbering", &numbering)]);
    assert_eq!(titles(&preview), ["第一章", "第二章"]);
    let stored = preview.manuscript(RevisionChoice::IntoText);
    assert_eq!(texts(&stored), ["", "甲。", "", "乙。"]);
    assert_eq!(stored.chapters.len(), 2);
}

/// 软回车在第 5000 个码元上，长段正好在那里切开。
fn long_line(at_the_return: &str, the_return: &str, tail: &str) -> String {
    p(&format!(
        "{}{at_the_return}{the_return}{}{tail}",
        run(&"甲".repeat(5000)),
        run(&"乙".repeat(5000)),
    ))
}

const RETURN: &str = "<w:r><w:br/></w:r>";

#[test]
fn nothing_at_a_dropped_soft_return_is_lost() {
    let stored = marked(&read(&long_line(&inserted("插入"), RETURN, ""), &[]));
    assert_eq!(suggested(&stored), [(0, 5000, 5000, "插入")]);

    let comment =
        "<w:comment w:id=\"0\" w:author=\"作者\"><w:p><w:r><w:t>这里</w:t></w:r></w:p></w:comment>";
    let point = "<w:r><w:commentReference w:id=\"0\"/></w:r>";
    let stored = marked(&read(
        &long_line(point, RETURN, ""),
        &[("comments", comment)],
    ));
    let found: Vec<_> = stored.comments.iter().map(|one| &*one.body).collect();
    assert_eq!(found, ["这里"]);

    let gone = "<w:del w:id=\"7\" w:author=\"作者\"><w:r><w:br/></w:r></w:del>";
    let stored = marked(&read(&long_line("", gone, ""), &[]));
    assert_eq!(stored.suggestions.len(), 1);
    let one = &stored.suggestions[0];
    let text: Vec<u16> = stored.paragraphs[one.paragraph]
        .text
        .encode_utf16()
        .collect();
    assert_eq!(&text[one.start as usize..one.end as usize], [10]);
}

#[test]
fn a_footnote_mark_stays_at_the_end_of_its_line() {
    let note = "<w:footnote w:id=\"1\"><w:p><w:r><w:t>注</w:t></w:r></w:p></w:footnote>";
    let mark = "<w:r><w:footnoteReference w:id=\"1\"/></w:r>";
    let places = |body: String| {
        let stored = read(&body, &[("footnotes", note)]).manuscript(RevisionChoice::IntoText);
        let found = stored.paragraphs.iter().enumerate().flat_map(|(nth, one)| {
            let notes = one.anchors.iter();
            let notes = notes.filter(|one| matches!(one.1, Anchor::Note { .. }));
            notes.map(move |one| (nth, one.0))
        });
        found.collect::<Vec<_>>()
    };
    assert_eq!(places(long_line(mark, RETURN, "")), [(0, 5000)]);
    // 切在句号后面的，句号后的注号跟着这一句。
    let first = "甲".repeat(4999) + "。";
    let body = p(&format!("{}{mark}{}", run(&first), run(&"乙".repeat(5000))));
    assert_eq!(places(body), [(0, 5000)]);
}

fn refused(body: &str, parts: &[(&str, &str)]) -> bool {
    let found = import::open("x.docx", &package(body, parts)).err();
    matches!(found, Some(Refused::TooMuch))
}

#[test]
fn a_small_file_cannot_ask_for_huge_output() {
    let numbered = "<w:p><w:pPr><w:numPr><w:numId w:val=\"1\"/></w:numPr></w:pPr><w:r><w:t>甲</w:t></w:r></w:p>";
    let long = list(&level(0, &"长".repeat(100_000), ""));
    assert!(
        refused(&numbered.repeat(2000), &[("numbering", &long)]),
        "编号"
    );
    // 每个标签不长，加起来太多。
    let short = list(&level(0, &"长".repeat(200), ""));
    assert!(
        refused(&numbered.repeat(200_000), &[("numbering", &short)]),
        "编号总量"
    );

    let author = format!(
        "<w:ins w:id=\"1\" w:author=\"{}\"><w:r><w:t>甲</w:t></w:r></w:ins>",
        "名".repeat(70_000)
    );
    assert!(refused(&p(&author), &[]), "署名");

    // 几百条批注，每一条都从头盖到尾。
    let comments: String = (0..500)
        .map(|id| {
            format!("<w:comment w:id=\"{id}\"><w:p><w:r><w:t>批</w:t></w:r></w:p></w:comment>")
        })
        .collect();
    let starts: String = (0..500)
        .map(|id| format!("<w:commentRangeStart w:id=\"{id}\"/>"))
        .collect();
    let ends: String = (0..500)
        .map(|id| format!("<w:commentRangeEnd w:id=\"{id}\"/>"))
        .collect();
    let body = p(&starts) + &p(&run("甲")).repeat(5000) + &p(&ends);
    assert!(refused(&body, &[("comments", &comments)]), "批注");
}

fn quickly<T>(what: &str, seconds: u64, work: impl FnOnce() -> T) -> T {
    let started = Instant::now();
    let done = work();
    let spent = started.elapsed();
    assert!(
        spent < Duration::from_secs(seconds),
        "{what} 用了 {spent:?}"
    );
    done
}

#[test]
fn one_large_note_referred_to_many_times_is_looked_at_once() {
    let note = format!(
        "<w:footnote w:id=\"1\"><w:p>{}</w:p></w:footnote>",
        run(&"注".repeat(200_000))
    );
    let body = p(&"<w:r><w:footnoteReference w:id=\"1\"/></w:r>".repeat(20_000));
    let preview = read(&body, &[("footnotes", &note)]);
    quickly("注", 10, || preview.issues());
}

#[test]
fn long_reply_chains_and_endless_fields_stay_fast() {
    let count = 100_000;
    let comments: String = (0..count)
        .map(|id| {
            format!(
                "<w:comment w:id=\"{id}\"><w:p w14:paraId=\"{id}\"><w:r><w:t>回</w:t></w:r></w:p></w:comment>"
            )
        })
        .collect();
    let threads: String = (1..count)
        .map(|id| {
            format!(
                "<w15:commentEx w15:paraId=\"{id}\" w15:paraIdParent=\"{}\"/>",
                id - 1
            )
        })
        .collect();
    let body = p(&format!(
        "<w:commentRangeStart w:id=\"0\"/>{}<w:commentRangeEnd w:id=\"0\"/>",
        run("甲")
    ));
    let preview = read(
        &body,
        &[("comments", &comments), ("commentsExtended", &threads)],
    );
    let stored = quickly("回复", 10, || marked(&preview));
    assert_eq!(stored.comments[0].replies.len(), count - 1);

    let body = p(&format!(
        "<w:r><w:fldChar w:fldCharType=\"begin\"/><w:instrText>PAGE {}</w:instrText>{}</w:r>",
        "x".repeat(2_000_000),
        "<w:fldChar w:fldCharType=\"separate\"/>".repeat(20_000)
    ));
    quickly("域", 10, || read(&body, &[]));
}

#[test]
fn very_many_empty_chapters_stay_fast() {
    let body: String = (1..=100_000)
        .map(|number| p(&run(&format!("第{number}章"))))
        .collect();
    let preview = read(&body, &[]);
    let issues = quickly("空章", 10, || preview.issues());
    assert_eq!(issues.len(), 100_000);
    let stored = quickly("章节对段落", 10, || marked(&preview));
    assert_eq!(stored.chapters.len(), 100_000);
}

fn chapter_titles(lines: &[&str]) -> (Vec<String>, usize) {
    let body: String = lines.iter().map(|line| p(&run(line))).collect();
    let preview = read(&body, &[]);
    (titles(&preview), preview.issues().len())
}

#[test]
fn a_typed_contents_list_is_not_read_as_chapters() {
    let body = ["第一章 入山", "清早出门。", "第二章 寻泉", "泉水很凉。"];
    for contents in [
        ["目录", "第一章 入山 1", "第二章 寻泉 9"],
        ["目　录", "第一章 入山（1）", "第二章 寻泉（9）"],
        ["目录", "第一章 入山", "第二章 寻泉"],
    ] {
        for between in [&[][..], &["内容简介", "一本小书。"][..]] {
            let mut lines = contents.to_vec();
            lines.extend(between);
            lines.extend(body);
            let found = chapter_titles(&lines);
            assert_eq!(
                found.0,
                ["开头部分", "第一章 入山", "第二章 寻泉"],
                "{lines:?}"
            );
            assert_eq!(found.1, 0, "{lines:?}");
        }
    }
    // 目录里列着、正文里还没写到的。
    let found = chapter_titles(&[
        "目录",
        "第一章 入山\t1",
        "第二章 寻泉\t9",
        "第三章 下山\t20",
        "第一章 入山",
        "正文。",
        "第二章 寻泉",
        "正文。",
    ]);
    assert_eq!(
        found,
        (
            vec![
                "开头部分".into(),
                "第一章 入山".into(),
                "第二章 寻泉".into()
            ],
            0
        )
    );
}

#[test]
fn short_first_chapters_are_still_chapters() {
    let found = chapter_titles(&["第一章", "第二章", "短。", "第三章", "短。"]);
    assert_eq!(found.0, ["第一章", "第二章", "第三章"]);
    // 每一卷都从第一章起，不是目录。
    let found = chapter_titles(&["第一卷", "第一章", "甲。", "第二卷", "第一章", "乙。"]);
    assert_eq!(
        found,
        (
            vec![
                "第一卷".into(),
                "第一章".into(),
                "第二卷".into(),
                "第一章".into()
            ],
            0
        )
    );
    // “目录”两个字后面直接是正文的章。
    let found = chapter_titles(&["目录", "第一章 入山", "清早。", "第二章 寻泉", "泉。"]);
    assert_eq!(found.0, ["第一章 入山", "第二章 寻泉"]);
    // 章名后面带着年份的，不当成页码。
    let found = chapter_titles(&["目录", "第一章 1984", "那年。", "第二章 1997", "又一年。"]);
    assert_eq!(found.0, ["第一章 1984", "第二章 1997"]);
}

#[test]
fn titles_with_a_space_inside_are_found() {
    let found = chapter_titles(&[
        "楔　子",
        "文。",
        "前　言",
        "文。",
        "第一章",
        "文。",
        "第二章",
        "文。",
        "尾　声",
        "文。",
        "后 记",
        "文。",
    ]);
    assert_eq!(
        found.0,
        ["楔　子", "前　言", "第一章", "第二章", "尾　声", "后 记"]
    );
}

#[test]
fn huge_chapter_numbers_do_not_overflow() {
    let found = chapter_titles(&[
        "第4294967295章",
        "文。",
        "第一章",
        "文。",
        "第廿4294967295章",
        "文。",
    ]);
    assert!(!found.0.is_empty());
    let found = chapter_titles(&[
        "第1章",
        "文。",
        "第2章",
        "文。",
        "第4294967295章",
        "文。",
        "第3章",
        "文。",
    ]);
    assert_eq!(found.0.len(), 4);
}

fn numbered(at: u32, text: &str) -> String {
    p(&format!(
        "<w:pPr><w:numPr><w:ilvl w:val=\"{at}\"/><w:numId w:val=\"1\"/></w:numPr></w:pPr>{}",
        run(text)
    ))
}

fn labels(numbering: &str, styles: &str) -> Vec<String> {
    let body = numbered(0, "卷")
        + &numbered(1, "章")
        + &numbered(1, "章")
        + &numbered(0, "卷")
        + &numbered(1, "章");
    let preview = read(&body, &[("numbering", numbering), ("styles", styles)]);
    let all = preview.document().paragraphs.iter();
    all.map(|one| one.numbering.clone().unwrap_or_default())
        .collect()
}

#[test]
fn chapter_numbers_can_run_on_across_volumes() {
    let want = ["第一卷", "第一章", "第二章", "第二卷", "第三章"];
    let on = list(&(level(0, "第%1卷", "") + &level(1, "第%2章", "<w:lvlRestart w:val=\"0\"/>")));
    assert_eq!(labels(&on, ""), want);

    // 定义放在另一套里，用样式名连过去。
    let linked = format!(
        "<w:abstractNum w:abstractNumId=\"0\"><w:numStyleLink w:val=\"s\"/></w:abstractNum>\
         <w:abstractNum w:abstractNumId=\"5\"><w:styleLink w:val=\"s\"/>{}{}</w:abstractNum>\
         <w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num>",
        level(0, "第%1卷", ""),
        level(1, "第%2章", "<w:lvlRestart w:val=\"0\"/>")
    );
    assert_eq!(labels(&linked, ""), want);

    // 一个编号实例整级换掉。
    let replaced = format!(
        "<w:abstractNum w:abstractNumId=\"0\">{}{}</w:abstractNum>\
         <w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/><w:lvlOverride w:ilvl=\"1\">{}</w:lvlOverride></w:num>",
        level(0, "第%1卷", ""),
        level(1, "%2.", ""),
        level(1, "第%2章", "<w:lvlRestart w:val=\"0\"/>")
    );
    assert_eq!(labels(&replaced, ""), want);
}

const BEGIN: &str = "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r>";
const SEPARATE: &str = "<w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>";
const END: &str = "<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>";

fn instruction(text: &str) -> String {
    format!("<w:r><w:instrText>{text}</w:instrText></w:r>")
}

#[test]
fn a_contents_field_ending_in_the_first_heading_leaves_it_a_heading() {
    let field = instruction("TOC \\o");
    let entry = p(&format!("{BEGIN}{field}{SEPARATE}{}", run("第一章 入山 1")));
    let body = entry
        + &p(&format!("{END}{}", run("第一章 入山")))
        + &p(&run("清早。"))
        + &p(&run("第二章 寻泉"))
        + &p(&run("泉。"));
    assert_eq!(titles(&read(&body, &[])), ["第一章 入山", "第二章 寻泉"]);
}

#[test]
fn fields_that_show_words_without_a_stored_result() {
    let empty = p(&format!(
        "{}{BEGIN}{}{SEPARATE}{END}{}",
        run("甲"),
        instruction("EQ \\o\\ac(○,印)"),
        run("乙")
    ));
    let numbers = p(&format!(
        "{BEGIN}{}{END}{}<w:fldSimple w:instr=\"LISTNUM\"/>",
        instruction("AUTONUM"),
        run("丙")
    ));
    let preview = read(&(empty + &numbers), &[]);
    assert_eq!(
        texts(&preview.manuscript(RevisionChoice::IntoText)),
        ["甲印乙", "丙"]
    );
    let missing: Vec<_> = preview
        .items()
        .iter()
        .filter(|one| one.how == import::ImportHow::LeftOut)
        .map(|one| (one.what, one.count))
        .collect();
    assert_eq!(missing, [(import::ImportWhat::Fields, 2)]);
    let lost = import::ImportIssueKind::NumberLost;
    let places: Vec<_> = preview
        .issues()
        .into_iter()
        .filter(|one| one.kind == lost)
        .map(|one| (one.paragraph, one.excerpt))
        .collect();
    assert_eq!(places, [(1, "丙".into()), (1, "丙".into())]);
}

#[test]
fn a_comment_ending_between_rows_keeps_its_whole_range() {
    let comment = "<w:comment w:id=\"0\"><w:p><w:r><w:t>批</w:t></w:r></w:p></w:comment>";
    let cell = |text: &str| format!("<w:tc>{}</w:tc>", p(&run(text)));
    for (in_row, after_row) in [
        ("<w:commentRangeEnd w:id=\"0\"/>", ""),
        ("", "<w:commentRangeEnd w:id=\"0\"/>"),
    ] {
        let body = format!(
            "{}<w:tbl><w:tr>{}{in_row}</w:tr>{after_row}<w:tr>{}</w:tr></w:tbl>",
            p(&format!("<w:commentRangeStart w:id=\"0\"/>{}", run("前文"))),
            cell("格里的字"),
            cell("下一行"),
        );
        let stored = marked(&read(&body, &[("comments", comment)]));
        let quoted: Vec<_> = stored.comments.iter().map(|one| &*one.quote).collect();
        assert_eq!(quoted, ["前文", "格里的字"]);
    }
}

/// 服务里读文件的线程用默认大小的栈。
#[test]
fn the_deepest_allowed_nesting_fits_a_default_stack() {
    fn nested(open: &str, close: &str, times: usize, inner: &str) -> String {
        format!("{}{inner}{}", open.repeat(times), close.repeat(times))
    }
    let text = p(&run("深处"));
    let cases = [
        nested(
            "<w:sdt><w:sdtContent>",
            "</w:sdtContent></w:sdt>",
            125,
            &text,
        ),
        nested("<w:tbl><w:tr><w:tc>", "</w:tc></w:tr></w:tbl>", 83, &text),
        p(&nested("<w:smartTag>", "</w:smartTag>", 250, &run("深处"))),
        p(&format!(
            "<w:r>{}</w:r>",
            nested("<w:x>", "</w:x>", 248, "<w:t>深处</w:t>")
        )),
    ];
    for body in cases {
        let file = package(&body, &[]);
        let worker = std::thread::Builder::new().stack_size(2 << 20);
        let found = worker
            .spawn(move || {
                let preview = import::open("x.docx", &file).unwrap();
                preview.issues();
                let stored = marked(&preview);
                stored
                    .paragraphs
                    .iter()
                    .map(|one| (one.part, one.text.clone()))
                    .collect::<Vec<_>>()
            })
            .unwrap()
            .join()
            .unwrap();
        assert_eq!(found, [(Part::Body, "深处".to_string())]);
    }
}

/// 已解决写成什么样都认得：Word 的开关有几种写法，没写的不算。
#[test]
fn a_resolved_comment_is_known_however_the_switch_is_written() {
    let comment = "<w:comment w:id=\"1\"><w:p w14:paraId=\"0A000001\"><w:r><w:t>问</w:t></w:r></w:p></w:comment>";
    let body = p(&format!(
        "<w:commentRangeStart w:id=\"1\"/>{}<w:commentRangeEnd w:id=\"1\"/>",
        run("甲")
    ));
    for (value, resolved) in [
        (" w15:done=\"1\"", true),
        (" w15:done=\"true\"", true),
        (" w15:done=\"on\"", true),
        (" w15:done=\"0\"", false),
        (" w15:done=\"false\"", false),
        (" w15:done=\"off\"", false),
        ("", false),
    ] {
        let thread = format!("<w15:commentEx w15:paraId=\"0A000001\"{value}/>");
        let preview = read(
            &body,
            &[("comments", comment), ("commentsExtended", &thread)],
        );
        assert_eq!(preview.document().comments[0].resolved, resolved, "{value}");
    }
}
