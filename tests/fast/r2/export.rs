//! 导出 Word：先看带不出去的，再写文件、记账。

use ai7_docx::{export::ExportOptions, import::RevisionChoice};
use ai7_protocol::{
    ids::{ExportId, ManuscriptId},
    message::FileAccess,
    ops::{
        ActOp,
        export::ExportWord,
        import::HiddenWhy,
        manuscript::{Anchor, Anchored},
    },
};

use crate::word_export::{Book, sample};

#[tokio::test]
async fn only_a_place_chosen_for_writing_is_written() {
    let word = |to| {
        ActOp::ExportWord(ExportWord {
            export: ExportId::random(),
            manuscript: ManuscriptId::random(),
            version: None,
            to,
            options: ExportOptions::default(),
            seen: String::new(),
            utc_offset: 0,
        })
    };
    super::support::only_a_chosen_file(FileAccess::Write, word).await;
}

/// 标着隐藏的字，导出时照原件写回，一个字节也不多动；导出号认得出标没标、为什么标。
#[test]
fn hidden_words_go_back_as_they_were() {
    let original = sample("tests/fixtures09/word/chapters.docx");
    let mut book = Book::open(original, RevisionChoice::IntoText);
    let plain = book.export(ExportOptions::CLEAN);
    let at = book
        .paragraphs
        .iter()
        .position(|one| ai7_text::utf16_len(&one.text) > 4)
        .unwrap();
    let mut numbers = vec![plain.number.clone()];
    let kept = book.paragraphs[at].anchors.clone();
    for (end, why) in [
        (2, HiddenWhy::Hidden),
        (3, HiddenWhy::Hidden),
        (3, HiddenWhy::SameColour),
        (3, HiddenWhy::TooSmall),
        (3, HiddenWhy::ZeroWidth),
    ] {
        let what = Anchored::Hidden { end, why };
        book.paragraphs[at].anchors = kept.clone();
        book.paragraphs[at]
            .anchors
            .insert(0, Anchor { at: 0, what });
        let marked = book.export(ExportOptions::CLEAN);
        assert!(marked.bytes == plain.bytes, "{why:?}");
        numbers.push(marked.number);
    }
    let all = numbers.len();
    numbers.sort();
    numbers.dedup();
    assert_eq!(numbers.len(), all);
}
