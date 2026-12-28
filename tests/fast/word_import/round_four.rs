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

/// 批在文本框里的：框里的字不进书稿，批注挂在框所在的那一段、那个位置；哪里都没提到的才挂在开头。
#[test]
fn a_comment_in_a_text_box_hangs_where_the_box_is() {
    let noted = |id: u32| {
        format!(
            "<w:p><w:commentRangeStart w:id=\"{id}\"/>{}<w:commentRangeEnd w:id=\"{id}\"/>\
             <w:r><w:commentReference w:id=\"{id}\"/></w:r></w:p>",
            run("框里的话")
        )
    };
    let words = |id: u32| format!("<w:txbxContent>{}</w:txbxContent>", noted(id));
    let both = |one: &str, two: &str| {
        format!(
            "<mc:AlternateContent xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\">\
             <mc:Choice Requires=\"wps\">{one}</mc:Choice><mc:Fallback>{two}</mc:Fallback></mc:AlternateContent>"
        )
    };
    let drawing = |id: u32| format!("<w:drawing>{}</w:drawing>", words(id));
    let pict = |id: u32| format!("<w:pict>{}</w:pict>", words(id));
    // 各种写法，都是 7 号批注。
    let shapes = [
        format!("<w:r>{}</w:r>", drawing(7)),
        format!("<w:r>{}</w:r>", pict(7)),
        format!("<w:r>{}</w:r>", both(&drawing(7), &pict(7))),
        // 只有给旧软件看的那一份里有。
        format!("<w:r>{}</w:r>", both("<w:drawing/>", &pict(7))),
        format!(
            "<w:r>{}</w:r>",
            both(&drawing(7).replace("w:id=\"7\"", "w:id=\"99\""), &pict(7))
        ),
        both(
            &format!("<w:r>{}</w:r>", drawing(7)),
            &format!("<w:r>{}</w:r>", pict(7)),
        ),
        format!("<w:r><w:object>{}</w:object></w:r>", words(7)),
        words(7),
    ];
    let comment = |id: u32, text: &str| {
        format!(
            "<w:comment w:id=\"{id}\" w:author=\"甲\">{}</w:comment>",
            p(&run(text))
        )
    };
    let texts = comment(3, "没人指着") + &comment(7, "框里写什么？") + &comment(5, "圈着");
    let covered = "<w:commentRangeStart w:id=\"5\"/>".to_string()
        + &run("末段")
        + "<w:commentRangeEnd w:id=\"5\"/><w:r><w:commentReference w:id=\"5\"/></w:r>";
    for shape in &shapes {
        // 框前面的字、后面的字，和批注该扩成的那个字。
        for (before, after, wanted) in [
            ("三段", "的字", (2, 3, "的")),
            ("", "三段的字", (0, 1, "三")),
            ("三段的字", "", (3, 4, "字")),
            ("", "", (0, 0, "")),
        ] {
            let mut third = shape.clone();
            if !before.is_empty() {
                third = run(before) + &third;
            }
            if !after.is_empty() {
                third += &run(after);
            }
            let body = [p(&run("首段")), p(""), p(&third), p(&covered)].concat();
            let preview = read(&body, &[("comments", &texts)]);
            let stored = marked(&preview);
            let words: Vec<&str> = stored.paragraphs.iter().map(|one| &*one.text).collect();
            assert_eq!(
                words,
                ["首段", &format!("{before}{after}"), "末段"],
                "{shape}"
            );
            let found: Vec<_> = stored
                .comments
                .iter()
                .map(|one| (&*one.body, one.paragraph, (one.start, one.end, &*one.quote)))
                .collect();
            let expected = [
                ("没人指着", 0, (0, 1, "首")),
                ("框里写什么？", 1, wanted),
                ("圈着", 2, (0, 2, "末段")),
            ];
            assert_eq!(found, expected, "{shape}");
        }
    }
}

/// 很长的一段切成几截，框里的批注挂在框所在的那一截上。
#[test]
fn a_comment_in_a_box_follows_its_piece_of_a_long_paragraph() {
    let words =
        "<w:txbxContent><w:p><w:r><w:commentReference w:id=\"0\"/></w:r></w:p></w:txbxContent>";
    let long = "潮水记得每一条船。".repeat(1500);
    let body = p(&(run(&long) + &format!("<w:r><w:pict>{words}</w:pict></w:r>") + &run("尾")));
    let texts = format!(
        "<w:comment w:id=\"0\" w:author=\"甲\">{}</w:comment>",
        p(&run("问"))
    );
    let stored = marked(&read(&body, &[("comments", &texts)]));
    assert!(stored.paragraphs.len() > 1);
    let one = &stored.comments[0];
    assert_eq!(one.paragraph, stored.paragraphs.len() - 1);
    assert_eq!(one.quote, "尾");
}
