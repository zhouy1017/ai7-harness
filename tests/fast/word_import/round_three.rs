//! 第二轮复核指出的：真章节被当成目录、修订里的字丢掉、只有编号的章、切口上的记号、长值成倍抄写。

use super::marked;
use ai7_docx::{
    import::{self, ImportRefused as Refused, RevisionChoice},
    model::Anchor,
};

use super::round_two::{package, read, run};

/// 一行：样式层级（0 是没套样式）和文字。
type Line = (u32, &'static str);

fn plain(lines: &[&'static str]) -> Vec<Line> {
    lines.iter().map(|&line| (0, line)).collect()
}

fn found(lines: &[Line]) -> Vec<String> {
    let styles: String = (1..=2)
        .map(|level| {
            format!(
                "<w:style w:type=\"paragraph\" w:styleId=\"h{level}\"><w:name w:val=\"heading {level}\"/></w:style>"
            )
        })
        .collect();
    let body: String = lines
        .iter()
        .map(|&(level, text)| match level {
            0 => format!("<w:p>{}</w:p>", run(text)),
            _ => format!(
                "<w:p><w:pPr><w:pStyle w:val=\"h{level}\"/></w:pPr>{}</w:p>",
                run(text)
            ),
        })
        .collect();
    let preview = read(&body, &[("styles", &styles)]);
    let chapters = preview.chapters().into_iter();
    chapters
        .map(|one| one.title)
        .filter(|title| title != "开头部分")
        .collect()
}

/// 真书和真目录的几种样子。拿不准时宁可多认出一章，也不藏掉一章。
#[test]
fn books_and_contents_lists_of_many_shapes() {
    let parts = [
        "第一部",
        "第一章",
        "一",
        "正文。",
        "第二章",
        "一",
        "正文。",
        "第二部",
        "第一章",
        "一",
        "正文。",
        "第二章",
        "一",
        "正文。",
    ];
    let both_parts: &[&str] = &["第一部", "第一章", "第二章", "第二部", "第一章", "第二章"];
    let styled_parts: Vec<Line> = parts
        .iter()
        .map(|&line| match line {
            "正文。" => (0, line),
            "一" => (2, line),
            _ => (1, line),
        })
        .collect();
    let two: &[&str] = &["第一章 入山", "第二章 寻泉"];
    let body = ["第一章 入山", "清早。", "第二章 寻泉", "泉水。"];
    let after = |contents: &[&'static str]| plain(&[contents, &body].concat());

    let cases: Vec<(&str, Vec<Line>, &[&str])> = vec![
        ("分部重新编号", plain(&parts), both_parts),
        ("分部重新编号，有标题样式", styled_parts, both_parts),
        (
            "分部重新编号，全是一级标题",
            vec![
                (1, "第一章"),
                (1, "一"),
                (0, "文。"),
                (1, "第二章"),
                (0, "文。"),
                (1, "第一章"),
                (0, "文。"),
            ],
            &["第一章", "一", "第二章", "第一章"],
        ),
        (
            "没有章名，每卷从头数",
            plain(&["第一卷", "第一章", "甲。", "第二卷", "第一章", "乙。"]),
            &["第一卷", "第一章", "第二卷", "第一章"],
        ),
        (
            "开头几章很短",
            plain(&["第一章", "第二章", "短。", "第三章", "短。"]),
            &["第一章", "第二章", "第三章"],
        ),
        (
            "章下面有节",
            plain(&["第一章", "第一节", "文。", "第二章", "第一节", "文。"]),
            &["第一章", "第二章"],
        ),
        (
            "章名以数字结尾",
            plain(&[
                "第一章 1949",
                "第一节 春",
                "文。",
                "第二章 1950",
                "第一节 秋",
                "文。",
            ]),
            &["第一章 1949", "第二章 1950"],
        ),
        (
            "章名以数字结尾，后面另一卷只写章号",
            plain(&[
                "第一章 1984",
                "文。",
                "第二章 归来",
                "文。",
                "第二卷",
                "第一章",
                "文。",
            ]),
            &["第一章 1984", "第二章 归来", "第一章"],
        ),
        (
            "目录带页码",
            after(&["目录", "第一章 入山 1", "第二章 寻泉 9"]),
            two,
        ),
        (
            "目录页码带括号",
            after(&["目录", "第一章 入山（1）", "第二章 寻泉（9）"]),
            two,
        ),
        (
            "目录不带页码",
            after(&["目录", "第一章 入山", "第二章 寻泉"]),
            two,
        ),
        (
            "没有“目录”二字，带页码",
            after(&["第一章 入山 1", "第二章 寻泉 9"]),
            two,
        ),
        (
            "没有“目录”二字，不带页码",
            after(&["第一章 入山", "第二章 寻泉"]),
            two,
        ),
        (
            "目录后面接内容简介",
            after(&["第一章 入山", "第二章 寻泉", "内容简介", "一本小书。"]),
            two,
        ),
        (
            "两级目录带页码",
            after(&[
                "目录",
                "第一章 入山 1",
                "1.1 上山 2",
                "第二章 寻泉 9",
                "2.1 水源 10",
            ]),
            two,
        ),
        (
            "两级目录带页码，没有“目录”二字",
            plain(&[
                "第一章 入山 1",
                "1.1 上山 2",
                "第二章 寻泉 9",
                "2.1 水源 10",
                "第一章 入山",
                "1.1 上山",
                "清早。",
                "第二章 寻泉",
                "2.1 水源",
                "泉水。",
            ]),
            two,
        ),
        (
            "两级目录不带页码",
            plain(&[
                "目录",
                "第一章 入山",
                "1.1 上山",
                "第二章 寻泉",
                "2.1 水源",
                "第一章 入山",
                "1.1 上山",
                "清早。",
                "第二章 寻泉",
                "2.1 水源",
                "泉水。",
            ]),
            two,
        ),
        (
            "章名带括号序号，目录没有“目录”二字",
            plain(&[
                "第一章 往事（1）",
                "第二章 往事（2）",
                "第一章 往事（1）",
                "文。",
                "第二章 往事（2）",
                "文。",
            ]),
            &["第一章 往事（1）", "第二章 往事（2）"],
        ),
        (
            "目录里和正文里章名都以数字结尾",
            plain(&[
                "目录",
                "第一章 1949 1",
                "第二章 1950 9",
                "第一章 1949",
                "第一节 春",
                "文。",
                "第二章 1950",
                "第一节 秋",
                "文。",
            ]),
            &["第一章 1949", "第二章 1950"],
        ),
        (
            "手打目录，正文套了标题样式",
            vec![
                (0, "目录"),
                (0, "第一章 入山"),
                (0, "第二章 寻泉"),
                (1, "第一章 入山"),
                (0, "文。"),
                (1, "第二章 寻泉"),
                (0, "文。"),
            ],
            two,
        ),
        (
            "目录里有一行和正文对不上",
            after(&[
                "目录",
                "序（王某某）",
                "第一章 入山",
                "第二章 寻泉",
                "序",
                "序文。",
            ]),
            &["序（王某某）", "序", "第一章 入山", "第二章 寻泉"],
        ),
        (
            "目录里有一章改过名",
            after(&["目录", "第一章 旧名", "第二章 寻泉"]),
            &["第一章 旧名", "第一章 入山", "第二章 寻泉"],
        ),
        (
            "目录后面紧接一个没列的楔子",
            plain(&[
                "目录",
                "第一章",
                "第二章",
                "楔子",
                "第一节",
                "文。",
                "第一章",
                "第一节",
                "文。",
                "第二章",
                "文。",
            ]),
            &["楔子", "第一章", "第二章"],
        ),
    ];
    let wrong: Vec<_> = cases
        .iter()
        .filter_map(|(name, lines, want)| {
            let got = found(lines);
            (got != *want).then(|| format!("{name}：{got:?}"))
        })
        .collect();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

fn p(inner: &str) -> String {
    format!("<w:p>{inner}</w:p>")
}

/// 原稿里的字在哪一种里都要找得到：底稿、建议或者说明。
#[test]
fn inserted_text_that_was_then_moved_is_not_lost() {
    let moved = |tag: &str, inner: &str| {
        format!(
            "<w:{tag}RangeStart w:id=\"3\" w:name=\"m\"/><w:{tag} w:id=\"4\" w:author=\"乙\">{inner}</w:{tag}><w:{tag}RangeEnd w:id=\"3\"/>"
        )
    };
    let inserted = |inner: String| format!("<w:ins w:id=\"1\" w:author=\"甲\">{inner}</w:ins>");
    let body = p(&format!(
        "{}{}",
        run("前"),
        inserted(moved("moveFrom", &run("新字")))
    )) + &p(&format!("{}{}", moved("moveTo", &run("新字")), run("后")));
    let stored = marked(&read(&body, &[]));
    let added: String = stored
        .suggestions
        .iter()
        .map(|one| &*one.replacement)
        .collect();
    assert_eq!(added, "新字");

    // 移走的一截里既有原来的字，也有后来插的。
    let mixed = format!("{}{}", run("旧"), inserted(run("新")));
    let body = p(&format!("{}{}", run("前"), moved("moveFrom", &mixed)))
        + &p(&format!("{}{}", moved("moveTo", &run("旧新")), run("后")));
    let stored = marked(&read(&body, &[]));
    let texts: Vec<_> = stored.paragraphs.iter().map(|one| &*one.text).collect();
    assert_eq!(texts, ["前旧", "后"]);
    let changes: Vec<_> = stored
        .suggestions
        .iter()
        .map(|one| (one.paragraph, &*one.quote, &*one.replacement))
        .collect();
    assert_eq!(changes, [(0, "旧", ""), (1, "", "旧新")]);
}

fn numbered_only(properties: &str) -> String {
    p(&format!(
        "<w:pPr><w:numPr><w:numId w:val=\"1\"/></w:numPr>{properties}</w:pPr>"
    ))
}

const LIST: &str = "<w:abstractNum w:abstractNumId=\"0\"><w:lvl w:ilvl=\"0\"><w:start w:val=\"1\"/>\
    <w:numFmt w:val=\"chineseCounting\"/><w:lvlText w:val=\"第%1章\"/></w:lvl></w:abstractNum>\
    <w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num>";

#[test]
fn an_ordinary_paragraph_that_is_only_a_chapter_number_stays() {
    let body = numbered_only("") + &p(&run("甲。")) + &numbered_only("") + &p(&run("乙。"));
    let preview = read(&body, &[("numbering", LIST)]);
    let titles: Vec<_> = preview
        .chapters()
        .into_iter()
        .map(|one| one.title)
        .collect();
    assert_eq!(titles, ["第一章", "第二章"]);
}

#[test]
fn a_deleted_number_only_heading_leaves_a_trace() {
    let deleted = "<w:rPr><w:del w:id=\"5\" w:author=\"甲\"/></w:rPr>";
    let body = numbered_only("")
        + &p(&run("甲。"))
        + &numbered_only(deleted)
        + &numbered_only("")
        + &p(&run("乙。"));
    let preview = read(&body, &[("numbering", LIST)]);
    let titles: Vec<_> = preview
        .chapters()
        .into_iter()
        .map(|one| one.title)
        .collect();
    assert_eq!(titles, ["第一章", "第二章"]);
    let stored = marked(&preview);
    assert_eq!(stored.paragraphs.len(), 5);
    assert_eq!(stored.paragraphs[2].text, "");
    let notes: Vec<_> = stored
        .comments
        .iter()
        .map(|one| (one.paragraph, one.body.contains("删掉了")))
        .collect();
    assert_eq!(notes, [(2, true)]);
}

/// 切口上成对的记号，开头不能跑到收尾后面去。
#[test]
fn paired_marks_at_a_cut_stay_in_order() {
    let first = "甲".repeat(4999) + "。";
    let second = "乙".repeat(5000);
    let comment = "<w:comment w:id=\"0\"><w:p><w:r><w:t>批</w:t></w:r></w:p></w:comment>";
    let note = "<w:footnote w:id=\"1\"><w:p><w:r><w:t>注</w:t></w:r></w:p></w:footnote>";
    let marks = "<w:commentRangeStart w:id=\"0\"/><w:r><w:footnoteReference w:id=\"1\"/></w:r><w:commentRangeEnd w:id=\"0\"/>\
        <w:bookmarkStart w:id=\"1\" w:name=\"a\"/><w:bookmarkStart w:id=\"2\" w:name=\"b\"/><w:bookmarkEnd w:id=\"2\"/><w:bookmarkEnd w:id=\"1\"/>";
    let body = p(&format!("{}{marks}{}", run(&first), run(&second)));
    let stored = read(&body, &[("comments", comment), ("footnotes", note)])
        .manuscript(RevisionChoice::IntoText);
    let places: Vec<_> = stored
        .paragraphs
        .iter()
        .take(2)
        .map(|one| {
            let anchors = one.anchors.iter();
            anchors
                .map(|(at, anchor)| {
                    (
                        *at,
                        matches!(
                            anchor,
                            Anchor::CommentStart(_) | Anchor::BookmarkStart { .. }
                        ),
                    )
                })
                .collect::<Vec<_>>()
        })
        .collect();
    assert_eq!(places[1], [], "{places:?}");
    assert_eq!(places[0].len(), 7);
    assert!(places[0][0].1, "{places:?}");
}

fn refused(body: &str, parts: &[(&str, &str)]) -> bool {
    matches!(
        import::open("x.docx", &package(body, parts)).err(),
        Some(Refused::TooMuch)
    )
}

/// 文件里带来、会照着段落和字抄很多遍的值，读到的地方就限住。
#[test]
fn a_long_value_is_refused_where_it_is_read() {
    let long = "9".repeat(100_000);
    let note = format!(
        "<w:footnote w:id=\"{long}\">{}</w:footnote>",
        "<w:p/>".repeat(10)
    );
    assert!(refused(&p(&run("甲")), &[("footnotes", &note)]), "注的编号");
    let comment = format!(
        "<w:comment w:id=\"0\" w:date=\"{long}\"><w:p><w:r><w:t>批</w:t></w:r></w:p></w:comment>"
    );
    assert!(
        refused(&p(&run("甲")), &[("comments", &comment)]),
        "批注时间"
    );
    let inside = |attributes: &str| {
        p(&format!(
            "<w:r><w:rPr><w:color {attributes}/></w:rPr><w:t>甲</w:t></w:r>"
        ))
    };
    assert!(refused(&inside(&format!("w:val=\"{long}\"")), &[]), "颜色");
    let cases = [
        format!("<w:ins w:id=\"1\" w:date=\"{long}\">{}</w:ins>", run("甲")),
        format!("<w:pPr><w:pStyle w:val=\"{long}\"/></w:pPr>"),
        format!("<w:bookmarkStart w:id=\"1\" w:name=\"{long}\"/>"),
        format!("<w:moveFromRangeStart w:id=\"1\" w:name=\"{long}\"/>"),
        format!(
            "<w:r><w:drawing><a:blip r:embed=\"{long}\" xmlns:a=\"a\" xmlns:r=\"r\"/></w:drawing></w:r>"
        ),
    ];
    for inner in cases {
        assert!(refused(&p(&inner), &[]), "{}", &inner[..40]);
    }
    assert!(
        refused(
            &format!(
                "<w:p xmlns:x=\"http://schemas.microsoft.com/office/word/2010/wordml\" x:paraId=\"{long}\"/>"
            ),
            &[]
        ),
        "段号"
    );
    // 不照着抄的长值（图片说明、长链接提示）不受限。
    let fine = p(&format!(
        "<w:hyperlink w:tooltip=\"{long}\">{}</w:hyperlink><w:fldSimple w:instr=\"PAGE {long}\"/>",
        run("甲")
    ));
    assert!(import::open("x.docx", &package(&fine, &[])).is_ok());
}

/// 两万段的书，十条批注从头盖到尾：真稿子，不能拒。
#[test]
fn a_few_comments_over_a_long_book_are_accepted() {
    let comments: String = (0..10)
        .map(|id| {
            format!(
                "<w:comment w:id=\"{id}\"><w:p><w:r><w:t>通篇的意见</w:t></w:r></w:p></w:comment>"
            )
        })
        .collect();
    let starts: String = (0..10)
        .map(|id| format!("<w:commentRangeStart w:id=\"{id}\"/>"))
        .collect();
    let ends: String = (0..10)
        .map(|id| format!("<w:commentRangeEnd w:id=\"{id}\"/>"))
        .collect();
    let line = p(&run(&"天还没有亮，船就已经出了港口。".repeat(4)));
    let body = p(&starts) + &line.repeat(20_000) + &p(&ends);
    let preview = read(&body, &[("comments", &comments)]);
    let stored = marked(&preview);
    assert_eq!(stored.comments.len(), 200_000);
}
