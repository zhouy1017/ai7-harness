//! 改稿：撤销、整书替换、查找、目录、改动记录、看图。

use ai7_protocol::{
    ids::{IntentId, ManuscriptId, SourceId},
    message::DataVersion,
    ops::{ReadOp, WriteOp, manuscript::*},
};

#[tokio::test]
async fn a_missing_manuscript_is_said_so() {
    let manuscript = ManuscriptId::random();
    let (base, intent, after) = (DataVersion(1), IntentId::random(), None);
    let find = FindText {
        text: "秋".into(),
        match_case: false,
    };
    let reads = vec![
        ReadOp::Paragraphs(ReadParagraphs {
            manuscript,
            part: Part::Body,
            skip: 0,
        }),
        ReadOp::TextChanges(ReadTextChanges {
            manuscript,
            since: base,
        }),
        ReadOp::Outline(ReadOutline {
            manuscript,
            after: None,
        }),
        ReadOp::Find(FindInManuscript {
            manuscript,
            find: find.clone(),
            after,
        }),
        ReadOp::EditHistory(ReadEditHistory { manuscript }),
        ReadOp::Image(ReadImage {
            manuscript,
            original: SourceId::random(),
            part: Part::Body,
            source: "rId1".into(),
        }),
    ];
    let writes = vec![
        WriteOp::CommitEdit(CommitEdit {
            manuscript,
            base,
            intent,
            changes: Vec::new(),
        }),
        WriteOp::Undo(UndoEdit {
            manuscript,
            base,
            intent,
            undoes: IntentId::random(),
        }),
        WriteOp::ReplaceAll(ReplaceAll {
            manuscript,
            base,
            intent,
            find,
            with: "春".into(),
        }),
    ];
    super::support::no_such_manuscript(reads, writes).await;
}
