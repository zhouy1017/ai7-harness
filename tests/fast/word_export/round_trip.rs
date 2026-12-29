//! 每一份样例导入再导出：正文逐字相同，没改的部件一个字节不变。

use ai7_docx::{export::ExportOptions, import::RevisionChoice};

use super::{Book, reader, sample};

pub const SAMPLES: [&str; 8] = [
    "tests/fixtures09/word/revised.docx",
    "tests/fixtures09/word/chapters.docx",
    "tests/fixtures09/word/point-comment.docx",
    "tests/fixtures09/word/embedded-object.docx",
    "tests/fixtures09/word-doc/sample.doc",
    "SampleBooks/sample1.docx",
    "SampleBooks/luxun-nahan.docx",
    "SampleBooks/luxun-zhaohua-xishi.docx",
];
pub const CHOICES: [RevisionChoice; 2] = [RevisionChoice::IntoText, RevisionChoice::AsMarks];
const PARTS: [&str; 3] = [
    "word/document.xml",
    "word/footnotes.xml",
    "word/endnotes.xml",
];

#[test]
fn nothing_edited_means_nothing_rewritten() {
    for name in SAMPLES {
        for choice in CHOICES {
            let mut book = Book::open(sample(name), choice);
            // 只要原样：批注都已经在原件里。
            let built = book
                .build(ExportOptions::default())
                .unwrap_or_else(|why| panic!("{name} {choice:?}: {why:?}"));
            reader::sound(&built.bytes);
            let (before, after) = (reader::unzip(&book.original), reader::unzip(&built.bytes));
            for (part, bytes) in &before {
                let added = matches!(
                    &**part,
                    "[Content_Types].xml" | "_rels/.rels" | "docProps/custom.xml"
                );
                // 带修订的样例里，成不了建议的移动和并段要重写，别的部件照样不动。
                let moved = choice == RevisionChoice::AsMarks && name.ends_with("revised.docx");
                // 重写的段落带着说明，批注部件跟着加。
                let noted = moved
                    && (part == "word/document.xml"
                        || part.starts_with("word/comments")
                        || part == "word/_rels/document.xml.rels");
                if !added && !noted {
                    let same = after.get(part) == Some(bytes);
                    assert!(same, "{name} {choice:?} {part}");
                }
            }
            // 导出不往文件里写这台机器的用户名。
            if let Ok(user) = std::env::var("USERNAME").or_else(|_| std::env::var("USER"))
                && user.len() > 3
            {
                for (part, bytes) in &after {
                    let had = |bytes: &[u8]| String::from_utf8_lossy(bytes).contains(&user);
                    assert!(
                        !had(bytes) || before.get(part).is_some_and(|one| had(one)),
                        "{name} {part}"
                    );
                }
            }
            assert_eq!(built.edits, 0, "{name} {choice:?}");
            book.marks.clear();
        }
    }
}

#[test]
fn every_sample_survives_an_edit_in_every_body_paragraph() {
    for name in SAMPLES {
        for choice in CHOICES {
            let mut book = Book::open(sample(name), choice);
            let count = book.paragraphs.len();
            for at in 0..count {
                // 表格里的字改了不让导，另有用例。
                if book.paragraphs[at].cell.is_some() {
                    continue;
                }
                let text = book.paragraphs[at].text.clone();
                let Some(first) = text.chars().next() else {
                    continue;
                };
                if at % 3 == 0 {
                    book.replace(at, &first.to_string(), "改𠮷<&\">");
                } else if at % 3 == 1 {
                    let last = text.chars().next_back().unwrap().to_string();
                    let whole = book.paragraphs[at].text.clone();
                    book.replace(
                        at,
                        &whole,
                        &format!("{}{last}添上。", &whole[..whole.len() - last.len()]),
                    );
                }
            }
            let built = book
                .build(ExportOptions::default())
                .unwrap_or_else(|why| panic!("{name} {choice:?}: {why:?}"));
            reader::sound(&built.bytes);
            // 全部接受就是现稿（带建议的另算，这里只在没有建议时比）。
            if choice == RevisionChoice::IntoText {
                let mut wanted = Vec::new();
                let mut found = Vec::new();
                for (part, xml) in [
                    ai7_protocol::ops::manuscript::Part::Body,
                    ai7_protocol::ops::manuscript::Part::Footnote,
                    ai7_protocol::ops::manuscript::Part::Endnote,
                ]
                .into_iter()
                .zip(PARTS)
                {
                    wanted.extend(book.texts(part));
                    found.extend(reader::read(&built.bytes, xml, reader::View::Accept));
                    assert_eq!(
                        reader::read(&built.bytes, xml, reader::View::Reject),
                        reader::read(&book.original, xml, reader::View::Reject),
                        "{name}"
                    );
                }
                // 带圈字符的字写在域指令里，这里的读法不认指令。
                let wanted = wanted.join("\n").replace("船的印记", "船的记");
                assert_eq!(found.join("\n"), wanted, "{name}");
            }
        }
    }
}

#[test]
fn every_other_fixture_is_either_refused_or_kept_as_it_was() {
    for name in [
        "damaged",
        "encrypted",
        "external-entity",
        "foreign-chunk",
        "macro",
        "old-format",
        "oversized",
    ] {
        let bytes = sample(&format!("tests/fixtures09/word/{name}.docx"));
        if ai7_docx::import::open("原件.docx", &bytes).is_err() {
            // 读不进来的原件，当作底本交给导出也只会被拒绝。
            let request = ai7_docx::export::Request {
                original: &bytes,
                source: ai7_protocol::ids::SourceId::random(),
                parser: ai7_docx::model::PARSER,
                choice: RevisionChoice::IntoText,
                paragraphs: &[],
                origins: &[],
                marks: &[],
                options: ExportOptions::default(),
                at: super::AT,
                offset: 0,
            };
            assert!(
                ai7_docx::export::build(&request, &|| false).is_err(),
                "{name}"
            );
            continue;
        }
        let book = Book::open(bytes, RevisionChoice::IntoText);
        let built = book.export(ExportOptions::default());
        reader::sound(&built.bytes);
        let (before, after) = (reader::unzip(&book.original), reader::unzip(&built.bytes));
        for (part, bytes) in &before {
            if !matches!(
                &**part,
                "[Content_Types].xml" | "_rels/.rels" | "docProps/custom.xml"
            ) {
                assert!(after.get(part) == Some(bytes), "{name} {part}");
            }
        }
    }
}

#[test]
fn every_choice_of_what_to_carry_passes_the_self_check() {
    for bits in 0..16_u8 {
        let options = ExportOptions {
            suggestions: bits & 1 != 0,
            comments: bits & 2 != 0,
            notes: bits & 4 != 0,
            show_edits: bits & 8 != 0,
        };
        for name in [SAMPLES[0], SAMPLES[1], SAMPLES[5]] {
            for choice in CHOICES {
                let mut book = Book::open(sample(name), choice);
                let long: Vec<usize> = (0..book.paragraphs.len())
                    .filter(|&at| book.paragraphs[at].text.chars().count() > 6)
                    .collect();
                let text = |book: &Book, at: usize, from: usize, to: usize| -> String {
                    book.paragraphs[at]
                        .text
                        .chars()
                        .take(to)
                        .skip(from)
                        .collect()
                };
                let words = text(&book, long[0], 0, 2);
                book.suggest(long[0], &words, "换过");
                let words = text(&book, long[1], 2, 5);
                book.comment(long[1], &words, "再看一下。");
                let words = text(&book, long[2], 1, 3);
                book.mark(ai7_protocol::ops::marks::MarkKind::Note, long[2], &words)
                    .body = Some("备忘".into());
                let built = book
                    .build(options)
                    .unwrap_or_else(|why| panic!("{name} {choice:?} {options:?}: {why:?}"));
                reader::sound(&built.bytes);
            }
        }
    }
}
