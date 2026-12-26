//! 标记：加、处置、批量、重发。

use ai7_protocol::{
    ids::{IntentId, ManuscriptId, MarkId, ParagraphId},
    message::DataVersion,
    ops::{ReadOp, WriteOp, marks::*},
    position::Position,
};

#[tokio::test]
async fn a_missing_manuscript_is_said_so() {
    let (manuscript, mark) = (ManuscriptId::random(), MarkId::random());
    let thread = ReadMarkThread {
        manuscript,
        mark,
        after: None,
    };
    let reads = vec![
        ReadOp::Marks(ReadMarks {
            manuscript,
            which: WhichMarks::Unplaced,
            after: None,
        }),
        ReadOp::NextMark(ReadNextMark {
            manuscript,
            filter: MarkFilter::default(),
            from: Position {
                paragraph: ParagraphId::random(),
                start: 0,
                end: 0,
            },
            backwards: false,
        }),
        ReadOp::MarkCounts(ReadMarkCounts { manuscript }),
        ReadOp::MarkDecisions(thread.clone()),
        ReadOp::MarkReplies(thread),
    ];
    let (text, intent) = (DataVersion(1), IntentId::random());
    let writes = vec![
        WriteOp::AddMarks(AddMarks {
            manuscript,
            text,
            intent,
            bundle: None,
            marks: Vec::new(),
        }),
        WriteOp::ChangeMarks(ChangeMarks {
            manuscript,
            base: DataVersion(0),
            text,
            intent,
            changes: vec![MarkChange::Remove { mark }],
        }),
    ];
    super::support::no_such_manuscript(reads, writes).await;
}
