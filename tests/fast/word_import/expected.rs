use ai7_docx::{
    import::{self, ImportHow as How, ImportWhat as What, RevisionChoice},
    model::{Anchor, Laid, Part, RevisionKind, View},
};
use serde_json::Value;

use super::*;

fn expected(name: &str) -> Value {
    let all: Value =
        serde_json::from_slice(&sample("tests/fixtures09/word/expected.json")).unwrap();
    all["files"][name].clone()
}

fn strings(value: &Value) -> Vec<&str> {
    let all = value.as_array().unwrap().iter();
    all.map(|one| one.as_str().unwrap()).collect()
}

/// 期望里段落从 0 数起，只算正文、不含空段。
fn body(laid: &[Laid]) -> Vec<&Laid> {
    let all = laid.iter();
    all.filter(|one| one.part == Part::Body && !one.text.is_empty())
        .collect()
}

#[test]
fn both_readings_of_the_revised_sample_match() {
    let preview = open("revised.docx").unwrap();
    let want = expected("revised.docx");
    for (view, key) in [(View::Clean, "clean"), (View::Original, "original")] {
        let laid = preview.document().lay_out(view);
        let found: Vec<_> = body(&laid).iter().map(|one| &*one.text).collect();
        assert_eq!(found, strings(&want[key]), "{key}");
    }
}

#[test]
fn styles_notes_and_revisions_are_read() {
    let preview = open("revised.docx").unwrap();
    let want = expected("revised.docx");
    let document = preview.document();
    let laid = document.lay_out(View::Clean);
    let paragraphs = body(&laid);

    for style in want["styles"].as_array().unwrap() {
        let read = document
            .styles
            .iter()
            .find(|one| one.id == style["id"])
            .unwrap();
        assert_eq!(read.name, style["name"].as_str().unwrap());
    }
    assert_eq!(paragraphs[1].level, 1);
    assert_eq!(paragraphs[12].level, 2);

    for note in want["notes"].as_array().unwrap() {
        let (part, id) = match note["kind"].as_str().unwrap() {
            "footnote" => (Part::Footnote, note["id"].as_str().unwrap()),
            _ => (Part::Endnote, note["id"].as_str().unwrap()),
        };
        let referring = paragraphs[note["paragraph"].as_u64().unwrap() as usize];
        let anchor = Anchor::Note {
            part,
            id: id.into(),
        };
        let at = note["at"].as_u64().unwrap() as u32;
        assert!(referring.anchors.contains(&(at, anchor)), "{note}");
        let text = laid
            .iter()
            .find(|one| {
                one.part == part && document.paragraphs[one.from[0]].note.as_deref() == Some(id)
            })
            .unwrap();
        assert_eq!(text.text, note["text"].as_str().unwrap());
    }

    let kinds: Vec<_> = document
        .revisions
        .iter()
        .map(|one| (one.ids.join(","), one.kind, one.author.clone().unwrap()))
        .collect();
    let row = |ids: &str, kind, author: &str| (ids.to_string(), kind, author.to_string());
    use RevisionKind::*;
    assert_eq!(
        kinds,
        [
            row("101,102", Replace, "样例编辑"),
            row("103", Delete, "样例编辑"),
            row("104,105", Insert, "样例作者"),
            row("106,107", Delete, "样例编辑"),
            row("109,111", Move, "样例编辑"),
            row("112", RunFormat, "样例编辑"),
            row("113", ParagraphFormat, "样例编辑"),
        ]
    );
}

/// 一条批注在一种读法里盖住哪几段的哪几个字。
fn ranges(paragraphs: &[&Laid], comment: usize) -> Vec<(usize, u32, u32)> {
    let mut found = Vec::new();
    let mut open: Option<(usize, u32)> = None;
    for (nth, laid) in paragraphs.iter().enumerate() {
        for (at, anchor) in &laid.anchors {
            match anchor {
                Anchor::CommentStart(one) if *one == comment => open = Some((nth, *at)),
                Anchor::CommentPoint(one) if *one == comment => found.push((nth, *at, *at)),
                Anchor::CommentEnd(one) if *one == comment => {
                    let (first, from) = open.take().unwrap();
                    let covered = paragraphs.iter().enumerate().take(nth + 1).skip(first);
                    for (between, paragraph) in covered {
                        let from = if between == first { from } else { 0 };
                        let to = if between == nth {
                            *at
                        } else {
                            paragraph.text.encode_utf16().count() as u32
                        };
                        found.push((between, from, to));
                    }
                }
                _ => {}
            }
        }
    }
    found
}

#[test]
fn comments_keep_their_ranges_and_threads() {
    for name in ["revised.docx", "point-comment.docx"] {
        let preview = open(name).unwrap();
        let want = expected(name);
        let document = preview.document();
        for (view, key) in [(View::Clean, "clean"), (View::Original, "original")] {
            let laid = document.lay_out(view);
            for (nth, comment) in want["comments"].as_array().unwrap().iter().enumerate() {
                let read = &document.comments[nth];
                assert_eq!(read.id, comment["id"].as_str().unwrap());
                assert_eq!(read.text, comment["body"].as_str().unwrap());
                assert_eq!(read.author.as_deref(), comment["author"].as_str());
                assert_eq!(read.resolved, comment["resolved"] == true);
                let parent = read.parent.map(|one| &*document.comments[one].id);
                assert_eq!(parent, comment["replyTo"].as_str());
                let spans: Vec<_> = comment[key]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|one| {
                        let number = |name: &str| one[name].as_u64().unwrap() as u32;
                        (number("paragraph") as usize, number("from"), number("to"))
                    })
                    .collect();
                // 回复不单独挂在字上。
                if read.parent.is_none() {
                    assert_eq!(ranges(&body(&laid), nth), spans, "{name} {key} {nth}");
                }
            }
        }
    }
}

#[test]
fn what_will_change_is_told_item_by_item() {
    let preview = open("revised.docx").unwrap();
    let summary = preview.summary(import_id());
    let found: Vec<_> = summary
        .items
        .iter()
        .map(|one| (one.what, one.how))
        .collect();
    // 期望里“保留”对 Kept，“提示转换”对 Changed 或者 LeftOut。
    for item in [
        (What::InlineFormat, How::Kept),
        (What::CombinedCharacters, How::Changed),
        (What::Ruby, How::Changed),
        (What::Tabs, How::Changed),
        (What::Numbering, How::Kept),
        (What::Bookmarks, How::Kept),
        (What::Links, How::Changed),
        (What::Fields, How::Changed),
        (What::Tables, How::Changed),
        (What::Images, How::Changed),
        (What::TextBoxes, How::LeftOut),
        (What::Formulas, How::LeftOut),
        (What::ContentControls, How::Kept),
        (What::Sections, How::Kept),
        (What::HeadersAndFooters, How::Kept),
        (What::Footnotes, How::Kept),
        (What::FormatRevisions, How::Changed),
        (What::StructureRevisions, How::Changed),
    ] {
        assert!(found.contains(&item), "缺 {item:?}：{found:?}");
    }
    assert_eq!(found.len(), 18, "{found:?}");
    let count = |what| {
        summary
            .items
            .iter()
            .find(|one| one.what == what)
            .unwrap()
            .count
    };
    assert_eq!(count(What::Footnotes), 2);
    assert_eq!(count(What::FormatRevisions), 2);
    assert_eq!(count(What::StructureRevisions), 3);
    assert_eq!(count(What::TextBoxes), 1);
    assert_eq!((summary.revisions, summary.comments), (7, 4));
}

#[test]
fn revisions_become_suggestions_or_go_into_the_text() {
    let preview = open("revised.docx").unwrap();
    let want = expected("revised.docx");

    let clean = preview.manuscript(RevisionChoice::IntoText);
    let found: Vec<_> = body(&clean.paragraphs)
        .iter()
        .map(|one| &*one.text)
        .collect();
    assert_eq!(found, strings(&want["clean"]));
    assert!(clean.suggestions.is_empty() && clean.comments.is_empty());

    let marked = preview.manuscript(RevisionChoice::AsMarks);
    // 底稿是一处也不采纳的样子；整段插入的先留一个空段，接受建议才有字。
    let found: Vec<_> = body(&marked.paragraphs)
        .iter()
        .map(|one| &*one.text)
        .collect();
    assert_eq!(found, strings(&want["original"]));
    let suggested: Vec<_> = marked
        .suggestions
        .iter()
        .map(|one| (&*one.quote, &*one.replacement, &*one.author))
        .collect();
    assert_eq!(
        suggested,
        [
            ("表", "怀表", "样例编辑"),
            ("", "孩子们跑过来问今天有没有鱼。", "样例作者"),
        ]
    );
    let inserted = &marked.suggestions[1];
    assert_eq!(marked.paragraphs[inserted.paragraph].text, "");
    for suggestion in &marked.suggestions {
        let text: Vec<u16> = marked.paragraphs[suggestion.paragraph]
            .text
            .encode_utf16()
            .collect();
        let quoted = &text[suggestion.start as usize..suggestion.end as usize];
        assert_eq!(String::from_utf16_lossy(quoted), suggestion.quote);
    }
    // 合并、整段删除、移动转成批注；原有三条批注连同回复带过来，跨两段的每段一条。
    let notes: Vec<_> = marked.comments.iter().map(|one| &*one.body).collect();
    for text in ["合并", "删掉", "移到"] {
        assert!(notes.iter().any(|body| body.contains(text)), "缺 {text}");
    }
    assert_eq!(marked.comments.len(), 3 + 4);
    let crossing: Vec<_> = marked
        .comments
        .iter()
        .filter(|one| one.body == "两条船的先后要和下一章对上。")
        .map(|one| (one.part_of.unwrap(), one.resolved, &*one.quote))
        .collect();
    assert_eq!(
        crossing,
        [((1, 2), true, "靠岸了。"), ((2, 2), true, "第二条船")]
    );
    let first = &marked.comments[0];
    assert_eq!(first.quote, "看了看表，差");
    assert_eq!(first.replies.len(), 1);
    assert_eq!(first.replies[0].body, "是怀表，前文改了。");
}

#[test]
fn a_point_comment_hangs_on_the_next_character() {
    let preview = open("point-comment.docx").unwrap();
    let marked = preview.manuscript(RevisionChoice::AsMarks);
    let one = &marked.comments[0];
    assert_eq!((one.start, one.end, &*one.quote), (5, 6, "。"));
}

#[test]
fn chapters_and_their_problems_match_exactly() {
    let preview = open("chapters.docx").unwrap();
    let want = expected("chapters.docx");
    let found: Vec<_> = preview
        .chapters()
        .iter()
        .map(|one| (one.paragraph, one.title.clone(), one.styled))
        .collect();
    let chapters: Vec<_> = want["chapters"]
        .as_array()
        .unwrap()
        .iter()
        .map(|one| {
            let paragraph = one["paragraph"].as_u64().unwrap() as u32;
            let title = one["title"].as_str().unwrap().to_string();
            (paragraph, title, one["styled"] == true)
        })
        .collect();
    assert_eq!(found, chapters);

    use ai7_docx::import::ImportIssueKind as Kind;
    let problems: Vec<_> = preview
        .issues()
        .iter()
        .map(|one| {
            let (kind, missing) = match &one.kind {
                Kind::RepeatedChapter { first } => {
                    assert_eq!(*first, 3);
                    ("重号", None)
                }
                Kind::MissingChapter { missing } => ("缺章", Some(missing.clone())),
                Kind::EmptyChapter => ("空章", None),
                Kind::Garbled => ("乱码", None),
                Kind::HiddenText { .. } => ("隐藏", None),
                Kind::NumberLost => ("缺序号", None),
            };
            (kind.to_string(), one.paragraph, missing)
        })
        .collect();
    let problems_wanted: Vec<_> = want["problems"]
        .as_array()
        .unwrap()
        .iter()
        .map(|one| {
            (
                one["kind"].as_str().unwrap().to_string(),
                one["paragraph"].as_u64().unwrap() as u32,
                one["missing"].as_str().map(str::to_string),
            )
        })
        .collect();
    assert_eq!(problems, problems_wanted);
}

#[test]
fn partial_content_is_left_out_and_said() {
    let preview = open("foreign-chunk.docx").unwrap();
    let laid = preview.document().lay_out(View::Clean);
    let found: Vec<_> = body(&laid).iter().map(|one| &*one.text).collect();
    assert_eq!(found, strings(&expected("foreign-chunk.docx")["clean"]));
    let items = preview.items();
    assert!(
        items
            .iter()
            .any(|one| (one.what, one.how) == (What::ForeignParts, How::LeftOut))
    );

    let preview = open("embedded-object.docx").unwrap();
    let laid = preview.document().lay_out(View::Clean);
    let found: Vec<_> = body(&laid).iter().map(|one| &*one.text).collect();
    assert_eq!(found, strings(&expected("embedded-object.docx")["clean"]));
    let items = preview.items();
    assert!(
        items
            .iter()
            .any(|one| (one.what, one.how) == (What::EmbeddedFiles, How::LeftOut))
    );
}

#[test]
fn comments_this_machine_exported_are_recognised() {
    let mut preview = open("revised.docx").unwrap();
    // 测试里拿文字本身当摘要。
    let digest = |text: &str| text.as_bytes().to_vec();
    let row = |number, signed_by: &str, body: &str| import::Exported {
        number: Some(number),
        signed_by: Some(signed_by.into()),
        digest: digest(body),
        ..Default::default()
    };
    let ledger = [
        // 编号和文字都对得上。
        row(0, "别的署名", "怀表还是手表？前文写过手表。"),
        // 编号换了，文字和署名对得上、账里只有一条。
        row(900, "样例编辑", "两条船的先后要和下一章对上。"),
        // 编号相同、文字不同：不认。
        row(3, "样例编辑", "这里改过了。"),
    ];
    preview.mark_own(&ledger, digest);
    assert_eq!(preview.summary(import_id()).own_comments, 2);
    let marked = preview.manuscript(RevisionChoice::AsMarks);
    let own: Vec<_> = marked
        .comments
        .iter()
        .filter(|one| one.own)
        .map(|one| one.comment.unwrap())
        .collect();
    assert_eq!(own, [0, 2, 2]);
}
