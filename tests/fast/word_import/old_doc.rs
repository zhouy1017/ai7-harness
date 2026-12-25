//! 旧版 .doc：样例由 Word 另存，文字自拟，见 `tests/fixtures09/word-doc/`。

use ai7_docx::{
    import::{ImportHow as How, ImportWhat as What, RevisionChoice},
    model::{Anchor, Part, RevisionKind},
};

use super::*;

fn sample_doc() -> Preview {
    // 扩展名不算数，按内容认。
    import::open("旧稿.docx", &sample("tests/fixtures09/word-doc/sample.doc")).unwrap()
}

#[test]
fn a_real_old_word_file_reads_the_same_way() {
    let preview = sample_doc();
    let stored = preview.manuscript(RevisionChoice::IntoText);
    let texts: Vec<_> = stored
        .paragraphs
        .iter()
        .filter(|one| one.part == Part::Body && !one.text.is_empty())
        .map(|one| &*one.text)
        .collect();
    assert_eq!(
        texts,
        [
            "旧样例书",
            "第一章　渡口",
            "灯塔建于光绪年间，后来重修过两次。",
            "他看了看怀表，差一刻六点。",
            "甲𠮷丁👍戊，带缆\n换行之后 制表之后。",
            "看得见藏起来看得见。",
            "泊船的印记。",
            "第二章　起风",
            "粗体和链接都在这一段，本页第1页。",
            "渔船",
            "货船",
            "图在这里：",
            "船名",
            "归港",
            "顺风号",
            "六点",
            "合起来的一格",
            "靠岸",
            "他点起一锅烟，等船都回来。",
            "最后一段。",
        ]
    );
    let notes: Vec<_> = stored
        .paragraphs
        .iter()
        .filter(|one| one.part != Part::Body)
        .map(|one| (one.part, one.text.trim()))
        .collect();
    assert_eq!(
        notes,
        [
            (Part::Footnote, "据自拟的县志。"),
            (Part::Endnote, "两次重修都没有留下图纸。"),
        ]
    );
    // 第三章的章号是自动编号。
    let chapters: Vec<_> = preview
        .chapters()
        .into_iter()
        .map(|one| one.title)
        .collect();
    assert_eq!(chapters, ["第一章　渡口", "第二章　起风", "第三章 靠岸"]);
    assert!(preview.summary(import_id()).converted);
    assert!(preview.converted().is_some());
}

#[test]
fn an_old_word_file_keeps_comments_revisions_tables_and_says_what_is_lost() {
    let preview = sample_doc();
    let document = preview.document();
    let comment = &document.comments[0];
    assert_eq!(comment.text, "怀表还是手表？");
    assert_eq!(comment.author.as_deref(), Some("作者"));
    let kinds: Vec<_> = document.revisions.iter().map(|one| one.kind).collect();
    assert_eq!(kinds, [RevisionKind::Replace, RevisionKind::Insert]);
    assert_eq!(document.revisions[0].author.as_deref(), Some("作者"));

    let marked = preview.manuscript(RevisionChoice::AsMarks);
    let suggested: Vec<_> = marked
        .suggestions
        .iter()
        .map(|one| (&*one.quote, &*one.replacement))
        .collect();
    assert_eq!(suggested, [("一袋", "一锅"), ("", "都")]);
    assert_eq!(marked.comments[0].quote, "怀表");

    let cells: Vec<_> = marked
        .paragraphs
        .iter()
        .filter_map(|one| {
            one.cell
                .map(|cell| (cell.row, cell.column, cell.column_span))
        })
        .collect();
    assert_eq!(
        cells,
        [(0, 0, 1), (0, 1, 1), (1, 0, 1), (1, 1, 1), (2, 0, 2)]
    );
    let anchors = marked.paragraphs.iter().flat_map(|one| &one.anchors);
    assert!(anchors.clone().any(|one| one.1 == Anchor::FieldStart));

    let found: Vec<_> = preview
        .items()
        .iter()
        .map(|one| (one.what, one.how))
        .collect();
    for item in [
        (What::OldFormat, How::Changed),
        (What::Ruby, How::Changed),
        (What::Images, How::LeftOut),
        (What::HiddenText, How::Changed),
        (What::Footnotes, How::Kept),
        (What::Tables, How::Changed),
        (What::Numbering, How::Kept),
    ] {
        assert!(found.contains(&item), "缺 {item:?}：{found:?}");
    }
    use import::ImportIssueKind as Kind;
    let hidden: Vec<_> = preview
        .issues()
        .into_iter()
        .filter(|one| matches!(one.kind, Kind::HiddenText { .. }))
        .map(|one| one.excerpt)
        .collect();
    assert_eq!(hidden, ["藏起来"]);
}

#[test]
fn converting_twice_gives_the_same_bytes() {
    assert_eq!(sample_doc().converted(), sample_doc().converted());
}
