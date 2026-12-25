//! 第三轮复核指出的：移动里新增的段落、同段内前移的建议范围、长值的限制、目录里对不上的一行。

use ai7_docx::import;

use super::marked;
use super::round_two::{package, read, run};

fn p(inner: &str) -> String {
    format!("<w:p>{inner}</w:p>")
}

fn moved(tag: &str, id: u32, inner: &str) -> String {
    format!(
        "<w:{tag}RangeStart w:id=\"{id}\" w:name=\"m\"/><w:{tag} w:id=\"{}\" w:author=\"乙\">{inner}</w:{tag}><w:{tag}RangeEnd w:id=\"{id}\"/>",
        id + 1
    )
}

fn inserted(inner: &str) -> String {
    format!("<w:ins w:id=\"1\" w:author=\"甲\">{inner}</w:ins>")
}

/// 整段挪动的一段：段落标记也是移来的。
fn moved_paragraph(tag: &str, id: u32, inner: &str) -> String {
    p(&format!(
        "<w:pPr><w:rPr><w:{tag} w:id=\"{}\" w:author=\"乙\"/></w:rPr></w:pPr>{}",
        id + 40,
        moved(tag, id, inner)
    ))
}

/// 甲带修订新加的段落，乙又挪到“第二章”前面：接受建议时它还得自己成一段。
#[test]
fn an_added_paragraph_that_was_moved_stays_a_paragraph_of_its_own() {
    for added in [&["新段"][..], &["新段", "又一段"]] {
        let body = p(&run("第一章"))
            + &added
                .iter()
                .map(|text| moved_paragraph("moveTo", 3, &run(text)))
                .collect::<String>()
            + &p(&run("第二章"))
            + &added
                .iter()
                .map(|text| moved_paragraph("moveFrom", 9, &inserted(&run(text))))
                .collect::<String>();
        let stored = marked(&read(&body, &[]));
        let texts: Vec<_> = stored.paragraphs.iter().map(|one| &*one.text).collect();
        let mut want = vec!["第一章"];
        want.extend(added.iter().map(|_| ""));
        want.push("第二章");
        assert_eq!(texts, want);
        let changes: Vec<_> = stored
            .suggestions
            .iter()
            .map(|one| (one.paragraph, &*one.replacement))
            .collect();
        let want: Vec<_> = (1..).zip(added.iter().copied()).collect();
        assert_eq!(changes, want);
    }
}

/// 同一段里往前挪，挪的字里有别人插的。
#[test]
fn a_move_within_a_paragraph_does_not_replace_what_is_between() {
    let body = p(&format!(
        "{}{}{}",
        moved("moveTo", 3, &run("旧新")),
        run("中间"),
        moved(
            "moveFrom",
            9,
            &format!("{}{}", run("旧"), inserted(&run("新")))
        )
    ));
    let stored = marked(&read(&body, &[]));
    assert_eq!(stored.paragraphs[0].text, "中间旧");
    let changes: Vec<_> = stored
        .suggestions
        .iter()
        .map(|one| (one.start, one.end, &*one.replacement))
        .collect();
    assert_eq!(changes, [(0, 0, "旧新"), (2, 3, "")]);
}

#[test]
fn a_number_only_heading_that_was_added_is_told() {
    let list = "<w:abstractNum w:abstractNumId=\"0\"><w:lvl w:ilvl=\"0\"><w:start w:val=\"1\"/>\
        <w:numFmt w:val=\"chineseCounting\"/><w:lvlText w:val=\"第%1章\"/></w:lvl></w:abstractNum>\
        <w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num>";
    let numbered = |mark: &str| {
        p(&format!(
            "<w:pPr><w:numPr><w:numId w:val=\"1\"/></w:numPr>{mark}</w:pPr>"
        ))
    };
    let body = numbered("")
        + &p(&run("甲。"))
        + &numbered("<w:rPr><w:ins w:id=\"5\" w:author=\"甲\"/></w:rPr>")
        + &p(&run("乙。"));
    let stored = marked(&read(&body, &[("numbering", list)]));
    let notes: Vec<_> = stored
        .comments
        .iter()
        .map(|one| (one.paragraph, one.body.contains("新加")))
        .collect();
    assert_eq!(notes, [(2, true)]);
}

/// 引文插件、无障碍说明写的长值不照抄，照常打开。
#[test]
fn long_values_that_are_not_copied_are_accepted() {
    let long = "A".repeat(20_000);
    let tagged = format!(
        "<w:sdt><w:sdtPr><w:alias w:val=\"{long}\"/><w:tag w:val=\"{long}\"/></w:sdtPr><w:sdtContent>{}</w:sdtContent></w:sdt>",
        p(&run("引文。"))
    );
    let picture = p(&format!(
        "{}<w:r><w:drawing><wp:docPr xmlns:wp=\"wp\" id=\"1\" name=\"{long}\" descr=\"{long}\"/><pic:cNvPr xmlns:pic=\"pic\" id=\"2\" name=\"{long}\"/></w:drawing></w:r>",
        run("图前。")
    ));
    let table = format!(
        "<w:tbl><w:tblPr><w:tblCaption w:val=\"{long}\"/><w:tblDescription w:val=\"{long}\"/></w:tblPr><w:tr><w:tc>{}</w:tc></w:tr></w:tbl>",
        p(&run("表里。"))
    );
    let file = package(&(tagged + &picture + &table), &[]);
    let preview = import::open("x.docx", &file).unwrap();
    let stored = marked(&preview);
    let texts: Vec<_> = stored.paragraphs.iter().map(|one| &*one.text).collect();
    assert_eq!(texts, ["引文。", "图前。", "表里。"]);
}
