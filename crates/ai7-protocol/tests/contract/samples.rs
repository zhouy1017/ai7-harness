//! 两端共用的字节样例。加了消息就在这里加一条，再重新生成，前端的检查会自动用上。

use ai7_protocol::{
    PROTOCOL_VERSION,
    error::*,
    frame::{MAX_FRAME_BYTES, encode},
    handshake::*,
    message::*,
    operation::*,
    ops::{
        backup::*, credential::*, documents::DocumentAt, export::*, import::*, legacy::*,
        library::*, manuscript::*, marks::*, restore::*, system::*, versions::*, *,
    },
    page::*,
    position::Position,
};

use crate::replies;

fn id<T: std::str::FromStr<Err: std::fmt::Debug>>(number: u8) -> T {
    format!("00000000-0000-4000-8000-0000000000{number:02x}")
        .parse()
        .unwrap()
}

/// 每一种改动各一处。
fn edit_changes() -> Vec<EditChange> {
    vec![
        EditChange::Text(TextChange {
            paragraph: id(3),
            start: 0,
            end: 2,
            text: "秋夜𠮷".into(),
            before_anchors: false,
        }),
        EditChange::Split {
            paragraph: id(3),
            at: 4,
            new: id(16),
            kept: Half::Front,
            before_anchors: true,
        },
        EditChange::Merge {
            front: id(3),
            rear: id(16),
            kept: Half::Rear,
        },
        EditChange::Insert {
            after: None,
            paragraphs: vec![NewParagraph {
                id: id(17),
                text: String::new(),
                level: 0,
            }],
        },
        EditChange::Remove { paragraph: id(17) },
        EditChange::Move {
            paragraph: id(16),
            after: Some(id(18)),
        },
        EditChange::Level {
            paragraph: id(16),
            level: 1,
        },
        EditChange::Chapter {
            paragraph: id(16),
            chapter: Some(Chapter {
                id: id(19),
                title: Some("第一章".into()),
            }),
        },
    ]
}

fn mark_changes() -> Vec<MarkChange> {
    vec![
        MarkChange::Decide {
            decision: id(20),
            mark: id(21),
            state: MarkState::Accepted,
            reason: None,
            applied: Some("月光".into()),
        },
        MarkChange::Reply {
            reply: id(22),
            mark: id(21),
            body: "已核".into(),
        },
        MarkChange::Rewrite {
            mark: id(23),
            kind: MarkKind::Suggestion,
            replacement: Some("月光".into()),
            body: None,
        },
        MarkChange::Place {
            mark: id(23),
            position: Position {
                paragraph: id(3),
                start: 0,
                end: 2,
            },
        },
        MarkChange::Remove { mark: id(24) },
    ]
}

fn basis() -> RestoreBasis {
    RestoreBasis {
        round: Some(id(25)),
        text: DataVersion(4),
        marks: DataVersion(3),
        versions: DataVersion(2),
        last_decision: 12,
    }
}

pub fn client_messages() -> Vec<(&'static str, ClientMessage)> {
    let request = |call| {
        ClientMessage::Request(ServiceRequest {
            id: id(1),
            timeout_ms: 5000,
            call,
        })
    };
    let mut all = vec![
        (
            "hello",
            ClientMessage::Hello(Hello {
                protocol: PROTOCOL_VERSION,
                client_version: "0.9.0".into(),
                last_exit: None,
                last_work: None,
            }),
        ),
        (
            "hello_after_a_crash",
            ClientMessage::Hello(Hello {
                protocol: PROTOCOL_VERSION,
                client_version: "0.9.0".into(),
                last_exit: Some(LastExit {
                    epoch: id(6),
                    unresponsive: true,
                    code: None,
                }),
                last_work: Some(LastWork {
                    ended_at: 1_766_620_800,
                    last_op: Some("manuscript.commit_edit".into()),
                    in_flight: vec!["library.books".into(), "manuscript.commit_edit".into()],
                    silent_ms: Some(10_000),
                }),
            }),
        ),
        ("ping", ClientMessage::Ping(Heartbeat { number: 7 })),
        (
            "request_read",
            request(Call::Read {
                op: ReadOp::SystemStatus,
                known: Some(DataVersion(3)),
            }),
        ),
        (
            "request_paragraphs",
            request(Call::Read {
                op: ReadOp::Paragraphs(ReadParagraphs {
                    manuscript: id(2),
                    part: Part::Footnote,
                    skip: 200,
                }),
                known: None,
            }),
        ),
        (
            "request_write",
            request(Call::Write {
                op: WriteOp::CommitEdit(CommitEdit {
                    manuscript: id(2),
                    base: DataVersion(3),
                    intent: id(9),
                    changes: edit_changes(),
                }),
                write_id: id(4),
            }),
        ),
        (
            "request_books",
            request(Call::Read {
                op: ReadOp::Books(ReadBooks {
                    search: Some("朝花".into()),
                    filter: BookFilter {
                        author: Some(Credited::Person { person: id(31) }),
                        editor: Some(Credited::Text {
                            text: "李四、王五".into(),
                        }),
                        series: Some(id(27)),
                    },
                    order: BookOrder::Title,
                    shelf: BookShelf::InUse,
                    after: Some(Cursor("后一页".into())),
                }),
                known: None,
            }),
        ),
        (
            "request_credits",
            request(Call::Read {
                op: ReadOp::Credits(ReadCredits {
                    role: CreditRole::Editor,
                    after: None,
                }),
                known: None,
            }),
        ),
        (
            "request_series",
            request(Call::Read {
                op: ReadOp::SeriesList(ReadSeries { after: None }),
                known: None,
            }),
        ),
        (
            "request_image",
            request(Call::Read {
                op: ReadOp::Image(ReadImage {
                    manuscript: id(2),
                    original: id(32),
                    part: Part::Body,
                    source: "rId5".into(),
                }),
                known: None,
            }),
        ),
        (
            "request_undo",
            request(Call::Write {
                op: WriteOp::Undo(UndoEdit {
                    manuscript: id(2),
                    base: DataVersion(7),
                    intent: id(33),
                    undoes: id(9),
                }),
                write_id: id(4),
            }),
        ),
        (
            "request_marks",
            request(Call::Read {
                op: ReadOp::Marks(ReadMarks {
                    manuscript: id(2),
                    which: WhichMarks::Matching {
                        filter: MarkFilter {
                            states: vec![MarkState::Open],
                            kinds: vec![],
                            origins: vec![MarkOrigin::Model],
                        },
                    },
                    after: None,
                }),
                known: None,
            }),
        ),
        (
            "request_change_marks",
            request(Call::Write {
                op: WriteOp::ChangeMarks(ChangeMarks {
                    manuscript: id(2),
                    base: DataVersion(3),
                    text: DataVersion(4),
                    intent: id(9),
                    changes: mark_changes(),
                }),
                write_id: id(4),
            }),
        ),
        (
            "request_restore",
            request(Call::Write {
                op: WriteOp::RestoreVersion(RestoreVersion {
                    manuscript: id(2),
                    restore: id(10),
                    version: id(11),
                    basis: basis(),
                }),
                write_id: id(4),
            }),
        ),
        (
            "request_import_confirm",
            request(Call::Act {
                op: ActOp::ImportConfirm(ConfirmImport {
                    import: id(12),
                    into: ImportInto::NewBook {
                        book: id(7),
                        manuscript: id(2),
                        title: "呐喊".into(),
                    },
                    revisions: RevisionChoice::AsMarks,
                }),
                known: None,
            }),
        ),
        (
            "request_export_preview",
            request(Call::Act {
                op: ActOp::ExportPreview(PreviewExport {
                    manuscript: id(2),
                    version: Some(id(11)),
                    options: ExportOptions::CLEAN,
                }),
                known: None,
            }),
        ),
        (
            "request_export",
            request(Call::Act {
                op: ActOp::ExportWord(ExportWord {
                    export: id(13),
                    manuscript: id(2),
                    version: None,
                    to: id(14),
                    options: ExportOptions::default(),
                    seen: "a1b2c3".into(),
                    utc_offset: 28_800,
                }),
                known: None,
            }),
        ),
        (
            "request_merge_apply",
            request(Call::Act {
                op: ActOp::MergeApply(ApplyMerge {
                    package: id(15),
                    choices: vec![MergeChoice {
                        record: "book/text/3".into(),
                        take: MergeSide::Theirs,
                    }],
                    others: None,
                }),
                known: None,
            }),
        ),
        (
            "request_credential_status",
            request(Call::Read {
                op: ReadOp::CredentialStatus(CredentialAccount { account: id(8) }),
                known: None,
            }),
        ),
        (
            "request_credential_write",
            request(Call::Act {
                op: ActOp::CredentialWrite(SetCredential {
                    account: id(8),
                    secret: SecretText("not-a-real-key".into()),
                }),
                known: None,
            }),
        ),
        (
            "request_backup",
            request(Call::Act {
                op: ActOp::BackupWrite(WriteBackup {
                    scope: BackupScope::Book { book: id(7) },
                    to: "呐喊.zip".into(),
                    back_up_damaged: false,
                }),
                known: None,
            }),
        ),
        (
            "request_legacy_import",
            request(Call::Act {
                op: ActOp::LegacyImport(LegacyFolder {
                    folder: "旧版数据".into(),
                }),
                known: None,
            }),
        ),
        (
            "cancel_request",
            ClientMessage::Cancel(Cancel {
                target: CancelTarget::Request(id(1)),
            }),
        ),
        (
            "cancel_operation",
            ClientMessage::Cancel(Cancel {
                target: CancelTarget::Operation(id(5)),
            }),
        ),
    ];
    let calls = replies::calls().into_iter();
    all.extend(calls.map(|(name, call)| (name, request(call))));
    all
}

pub fn server_messages() -> Vec<(&'static str, ServerMessage)> {
    let response = |outcome| ServerMessage::Response(ServiceResponse { id: id(1), outcome });
    let failed = |kind: ErrorKind| response(Outcome::Failed { error: kind.into() });
    let event = |seq, body| {
        ServerMessage::Event(ServiceEvent {
            epoch: id(6),
            seq,
            body,
        })
    };
    let changed = PartitionVersion {
        book: Some(id(7)),
        area: Area::Text,
        version: DataVersion(4),
    };
    let mut operation = Operation::start(
        id(5),
        OperationKind::UpgradeStore { book: Some(id(7)) },
        Some(10),
    );
    operation
        .set_progress(Progress {
            done: 4,
            total: Some(10),
        })
        .unwrap();
    let mut ended = operation.clone();
    ended.end(OperationEnd::Cancelled).unwrap();
    let mut exported = Operation::start(id(26), OperationKind::ExportWord, None);
    exported.end(OperationEnd::Succeeded).unwrap();
    vec![
        (
            "welcome",
            ServerMessage::Welcome(Welcome {
                protocol: PROTOCOL_VERSION,
                service_version: "0.9.0".into(),
                epoch: id(6),
            }),
        ),
        (
            "refused_protocol_mismatch",
            ServerMessage::Refused(Refused {
                error: ErrorKind::ProtocolMismatch(ProtocolMismatch::ClientNewer {
                    client: 2,
                    service: 1,
                })
                .into(),
            }),
        ),
        ("pong", ServerMessage::Pong(Heartbeat { number: 7 })),
        (
            "response_read",
            response(Outcome::Read {
                data: ReadData::SystemStatus(SystemStatus {
                    service_version: "0.9.0".into(),
                    library_format: 5,
                    data: DataState::Preparing,
                    unlisted: None,
                    operations: vec![
                        OperationReport {
                            operation: operation.clone(),
                            result: None,
                        },
                        OperationReport {
                            operation: exported.clone(),
                            result: Some(ActData::ExportWord(ExportedWord {
                                export: id(13),
                                number: "a1b2c3".into(),
                                suggestions: 3,
                                comments: 1,
                                edits: 2,
                            })),
                        },
                    ],
                }),
                version: DataVersion(4),
            }),
        ),
        (
            "response_restore_only",
            response(Outcome::Read {
                data: ReadData::SystemStatus(SystemStatus {
                    service_version: "0.9.0".into(),
                    library_format: 5,
                    data: DataState::RestoreOnly,
                    unlisted: Some(UnlistedBooks {
                        count: 2,
                        folder: "本机数据".into(),
                    }),
                    operations: vec![],
                }),
                version: DataVersion(1),
            }),
        ),
        (
            "response_books",
            response(Outcome::Read {
                data: ReadData::Books(Page {
                    items: vec![BookSummary {
                        id: id(7),
                        manuscript: id(2),
                        info: BookInfo {
                            title: "呐喊".into(),
                            number: None,
                            series: Some(id(27)),
                            volume: Some(2),
                            stage: Some(BookStage::Editing),
                        },
                        series_name: Some("鲁迅作品".into()),
                        authors: vec!["鲁迅".into()],
                        editors: vec![],
                        characters: Some(120_000),
                        paragraphs: None,
                        round: Some(2),
                        touched_at: 1_766_620_800,
                    }],
                    unreadable: vec![],
                    next: Some(Cursor("后一页".into())),
                }),
                version: DataVersion(1),
            }),
        ),
        (
            "response_credits",
            response(Outcome::Read {
                data: ReadData::Credits(Page {
                    items: vec![
                        Credit {
                            who: Credited::Person { person: id(31) },
                            name: "李四".into(),
                            books: 2,
                        },
                        Credit {
                            who: Credited::Text {
                                text: "李四、王五".into(),
                            },
                            name: "李四、王五".into(),
                            books: 1,
                        },
                    ],
                    unreadable: vec![],
                    next: None,
                }),
                version: DataVersion(1),
            }),
        ),
        (
            "response_series",
            response(Outcome::Read {
                data: ReadData::SeriesList(Page {
                    items: vec![Series {
                        id: id(27),
                        name: "鲁迅作品".into(),
                        books: 3,
                    }],
                    unreadable: vec![],
                    next: None,
                }),
                version: DataVersion(1),
            }),
        ),
        (
            "response_image",
            response(Outcome::Read {
                data: ReadData::Image(OriginalImage::of(ImageType::Png, b"\x89PNG")),
                version: DataVersion(0),
            }),
        ),
        (
            "response_image_not_shown",
            response(Outcome::Read {
                data: ReadData::Image(OriginalImage::NotShown {
                    why: NotShownWhy::Format,
                }),
                version: DataVersion(0),
            }),
        ),
        (
            "response_history",
            response(Outcome::Read {
                data: ReadData::EditHistory(EditHistory {
                    undo: Some(EditStep {
                        intent: id(9),
                        kind: EditKind::Mark,
                        at: 1_766_620_800,
                    }),
                    redo: None,
                }),
                version: DataVersion(7),
            }),
        ),
        (
            "response_paragraphs",
            response(Outcome::Read {
                data: ReadData::Paragraphs(ParagraphPage {
                    total: 201,
                    paragraphs: vec![Paragraph {
                        id: id(3),
                        text: "秋夜𠮷".into(),
                        level: 1,
                        chapter: Some(Chapter {
                            id: id(19),
                            title: None,
                        }),
                        anchors: vec![
                            Anchor {
                                at: 0,
                                what: Anchored::CommentStart { source: "4".into() },
                            },
                            Anchor {
                                at: 2,
                                what: Anchored::Note { note: id(28) },
                            },
                            Anchor {
                                at: 2,
                                what: Anchored::Hidden {
                                    end: 4,
                                    why: HiddenWhy::SameColour,
                                },
                            },
                            Anchor {
                                at: 4,
                                what: Anchored::CommentEnd { source: "4".into() },
                            },
                            Anchor {
                                at: 4,
                                what: Anchored::Image {
                                    source: "rId5".into(),
                                    original: id(32),
                                    nth: Some(1),
                                },
                            },
                        ],
                        cell: Some(TableCell {
                            table: 0,
                            rows: 3,
                            columns: 2,
                            row: 1,
                            column: 0,
                            row_span: 1,
                            column_span: 2,
                        }),
                    }],
                }),
                version: DataVersion(4),
            }),
        ),
        (
            "response_text_changes",
            response(Outcome::Read {
                data: ReadData::TextChanges(TextChanges::Everything),
                version: DataVersion(4),
            }),
        ),
        (
            "response_marks",
            response(Outcome::Read {
                data: ReadData::Marks(Page {
                    items: vec![
                        Mark {
                            id: id(21),
                            kind: MarkKind::Comment,
                            position: Position {
                                paragraph: id(3),
                                start: 0,
                                end: 2,
                            },
                            placed: false,
                            conflict: Some(id(23)),
                            quote: "秋夜".into(),
                            replacement: None,
                            hidden: None,
                            body: Some("跨两段".into()),
                            state: MarkState::Open,
                            source: MarkSource::Model {
                                name: "旧版".into(),
                                tier: None,
                            },
                            finding: None,
                            round: None,
                            bundle: Some(MarkBundle {
                                id: id(29),
                                place: Some(1),
                                size: 2,
                                written: 0,
                            }),
                            returned: Some(MarkReturned {
                                why: ReturnedWhy::Edited,
                                kept: id(11),
                            }),
                            replies: 0,
                            created_at: 1_766_620_800,
                        },
                        Mark {
                            id: id(22),
                            kind: MarkKind::Suggestion,
                            position: Position {
                                paragraph: id(3),
                                start: 2,
                                end: 2,
                            },
                            placed: true,
                            conflict: None,
                            quote: String::new(),
                            replacement: Some("的后园".into()),
                            hidden: Some(vec![HiddenWords {
                                start: 1,
                                end: 3,
                                why: HiddenWhy::SameColour,
                            }]),
                            body: None,
                            state: MarkState::Open,
                            source: MarkSource::Author {
                                name: "自拟".into(),
                            },
                            finding: None,
                            round: Some(id(12)),
                            bundle: None,
                            returned: None,
                            replies: 0,
                            created_at: 1_766_620_800,
                        },
                    ],
                    unreadable: vec!["坏的那一条".into()],
                    next: None,
                }),
                version: DataVersion(3),
            }),
        ),
        (
            "response_restore_preview",
            response(Outcome::Read {
                data: ReadData::RestorePreview(RestorePreview {
                    basis: basis(),
                    paragraphs: 3,
                    reopened: 2,
                    edited: 1,
                    unplaced: 0,
                }),
                version: DataVersion(2),
            }),
        ),
        (
            "response_return_preview",
            response(Outcome::Read {
                data: ReadData::ReturnPreview(ReturnPreview {
                    basis: basis(),
                    paragraphs: 3,
                    conflicts: vec![
                        ReturnConflict::Text { paragraph: id(3) },
                        ReturnConflict::Decision { mark: id(21) },
                    ],
                }),
                version: DataVersion(2),
            }),
        ),
        (
            "response_compare_chapter",
            response(Outcome::Read {
                data: ReadData::CompareChapter(Page {
                    items: vec![ParagraphDifference {
                        paragraph: id(3),
                        change: ChangeKind::Changed,
                        old: None,
                        new: None,
                        pieces: vec![
                            TextPiece::Same("秋".into()),
                            TextPiece::Removed("叶".into()),
                            TextPiece::Added("夜".into()),
                        ],
                    }],
                    unreadable: vec![],
                    next: None,
                }),
                version: DataVersion(0),
            }),
        ),
        (
            "response_import_unread_sources",
            response(Outcome::Done {
                data: ActData::ImportOpen(ImportPreview {
                    import: id(4),
                    file_name: "收回来.docx".into(),
                    title: "收回来".into(),
                    converted: false,
                    chapters: 1,
                    paragraphs: 2,
                    characters: 9,
                    revisions: 0,
                    comments: 3,
                    own_comments: 1,
                    issues: 0,
                    items: vec![],
                    unread_sources: Some(UnreadSources {
                        total: 2,
                        first: vec![
                            UnreadSource {
                                book: id(1),
                                title: "秋夜".into(),
                                exported_at: Some(1_798_600_000),
                                number: Some("3f9a".into()),
                                entry: Some(3),
                                why: UnreadSourceWhy::Mark,
                            },
                            UnreadSource {
                                book: id(1),
                                title: "秋夜".into(),
                                exported_at: None,
                                number: None,
                                entry: None,
                                why: UnreadSourceWhy::Entry,
                            },
                        ],
                    }),
                }),
            }),
        ),
        (
            "response_import_issues",
            response(Outcome::Read {
                data: ReadData::ImportIssues(Page {
                    items: vec![
                        ImportIssue {
                            paragraph: 40,
                            kind: ImportIssueKind::RepeatedChapter { first: 12 },
                            excerpt: "第三章".into(),
                        },
                        ImportIssue {
                            paragraph: 44,
                            kind: ImportIssueKind::HiddenText {
                                why: HiddenWhy::TooSmall,
                            },
                            excerpt: "看不见的".into(),
                        },
                        ImportIssue {
                            paragraph: 45,
                            kind: ImportIssueKind::NumberLost,
                            excerpt: "船名和归港的时刻".into(),
                        },
                    ],
                    unreadable: vec![],
                    next: None,
                }),
                version: DataVersion(0),
            }),
        ),
        (
            "response_merge_books",
            response(Outcome::Read {
                data: ReadData::MergeBooks(Page {
                    items: vec![MergeBook {
                        book: BackupBook {
                            id: id(30),
                            title: "彷徨".into(),
                        },
                        result: MergeBookResult::SameTitle { here: id(7) },
                    }],
                    unreadable: vec![],
                    next: None,
                }),
                version: DataVersion(0),
            }),
        ),
        (
            "response_unchanged",
            response(Outcome::Unchanged {
                version: DataVersion(3),
            }),
        ),
        (
            "response_written",
            response(Outcome::Written {
                receipt: WriteReceipt {
                    write_id: id(4),
                    changed: vec![changed.clone()],
                },
            }),
        ),
        (
            "response_backup_damaged",
            response(Outcome::Done {
                data: ActData::BackupWrite(BackupResult::Damaged {
                    missing: vec![BackupDamage::Book {
                        book: BackupBook {
                            id: id(7),
                            title: "呐喊".into(),
                        },
                        why: BackupWhy::Missing,
                    }],
                }),
            }),
        ),
        (
            "response_export_preview",
            response(Outcome::Done {
                data: ActData::ExportPreview(ExportPreview {
                    number: "a1b2c3".into(),
                    suggestions: 3,
                    comments: 1,
                    notes: 0,
                    edits: 2,
                    unplaced: 1,
                    items: vec![],
                    left_out: vec![LeftOutMark {
                        mark: id(21),
                        paragraph: id(3),
                        kind: MarkKind::Suggestion,
                        quote: "秋夜".into(),
                        why: LeftOutWhy::NoPlace,
                    }],
                    lost: vec![LostComment {
                        author: "作者".into(),
                        body: "这一句还要改".into(),
                    }],
                }),
            }),
        ),
        (
            "response_export_blocked",
            failed(ErrorKind::ExportFailed(ExportFailed::Imported(BlockedAt {
                paragraph: None,
                mark: Some(id(21)),
            }))),
        ),
        (
            "response_export_disk_full",
            failed(ErrorKind::ExportFailed(ExportFailed::DiskFull {
                free_mb: None,
                needed_mb: 3,
            })),
        ),
        (
            "response_credential_deleted",
            response(Outcome::Done {
                data: ActData::CredentialDelete,
            }),
        ),
        (
            "response_credential_missing",
            failed(ErrorKind::CredentialFailed(CredentialFailed::Missing)),
        ),
        (
            "response_legacy_too_new",
            failed(ErrorKind::LegacyImport(LegacyImport::Stopped {
                code: "LEGACY_VERSION_TOO_NEW".into(),
                why: "这个库比本版认得的新（修订 200）。什么也没有导入。".into(),
                next: "请先更新本软件。".into(),
            })),
        ),
        (
            "response_edit_stale",
            failed(ErrorKind::EditStale(EditStale::TextChanged {
                base: DataVersion(3),
                current: DataVersion(4),
            })),
        ),
        (
            "response_marks_stale",
            failed(ErrorKind::EditStale(EditStale::of(
                Area::Marks,
                DataVersion(3),
                DataVersion(4),
            ))),
        ),
        (
            "response_history_stale",
            failed(ErrorKind::EditStale(EditStale::HistoryChanged {
                base: DataVersion(7),
                current: DataVersion(8),
            })),
        ),
        (
            "response_undo_refused",
            failed(ErrorKind::UndoRefused(UndoRefused::ChangedSince)),
        ),
        (
            "response_edit_invalid",
            failed(ErrorKind::EditInvalid(EditInvalid::BadPosition {
                problem: PositionProblem::SplitsSurrogate,
            })),
        ),
        (
            "response_storage_failed",
            failed(ErrorKind::StorageFailed(StorageFailed::NothingWritten)),
        ),
        (
            "response_library_in_use",
            failed(ErrorKind::StorageFailed(StorageFailed::InUse)),
        ),
        (
            "response_read_interrupted",
            failed(ErrorKind::StorageFailed(StorageFailed::ReadInterrupted)),
        ),
        (
            "response_disk_low",
            failed(ErrorKind::StorageFailed(StorageFailed::DiskLow {
                free_mb: 100,
                needed_mb: 512,
            })),
        ),
        (
            "response_position_invalid",
            failed(ErrorKind::PositionInvalid(PositionInvalid::BadRange {
                problem: PositionProblem::OutOfBounds,
            })),
        ),
        (
            "response_write_id_reused",
            failed(ErrorKind::WriteIdReused(WriteIdReused::DifferentParams)),
        ),
        (
            "response_cancelled",
            failed(ErrorKind::Cancelled(Cancelled::NothingWritten)),
        ),
        (
            "response_timed_out",
            failed(ErrorKind::TimedOut(TimedOut::NothingWritten {
                limit_ms: 5000,
            })),
        ),
        (
            "response_outcome_unknown",
            failed(ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt)),
        ),
        (
            "event_data_changed",
            event(1, EventBody::DataChanged(changed)),
        ),
        (
            "event_catalog_changed",
            event(
                4,
                EventBody::DataChanged(PartitionVersion {
                    book: None,
                    area: Area::Catalog,
                    version: DataVersion(2),
                }),
            ),
        ),
        (
            "event_tasks_changed",
            event(
                5,
                EventBody::DataChanged(PartitionVersion {
                    book: Some(id(7)),
                    area: Area::Tasks,
                    version: DataVersion(2),
                }),
            ),
        ),
        ("event_task", event(6, EventBody::Task(replies::task(1)))),
        (
            "response_task_refused",
            failed(ErrorKind::TaskRefused(TaskRefused::AlreadyRunning {
                task: replies::n(0x4001),
            })),
        ),
        (
            "response_document_moved",
            failed(ErrorKind::DocumentRefused(DocumentRefused::Moved {
                current: DocumentAt {
                    version: 3,
                    edits: 1,
                },
            })),
        ),
        (
            "event_operation_running",
            event(2, EventBody::Operation(operation)),
        ),
        (
            "event_operation_ended",
            event(3, EventBody::Operation(ended)),
        ),
    ]
}

/// 坏掉的帧，和读它时应得的错误。
pub fn broken_frames() -> Vec<(&'static str, Vec<u8>, ErrorKind)> {
    let pong = encode(&ServerMessage::Pong(Heartbeat { number: 7 })).unwrap();
    let frame = |body: &[u8]| [&(body.len() as u32).to_be_bytes(), body].concat();
    let truncated = |expected, received| {
        ErrorKind::FrameTruncated(FrameTruncated::ConnectionClosed { expected, received })
    };
    let too_long = MAX_FRAME_BYTES + 1;
    let unknown = || ErrorKind::FrameMalformed(FrameMalformed::UnknownMessage);
    vec![
        ("truncated_header", pong[..2].to_vec(), truncated(4, 2)),
        (
            "truncated_body",
            pong[..12].to_vec(),
            truncated(pong.len() as u32, 12),
        ),
        (
            "too_long",
            too_long.to_be_bytes().to_vec(),
            ErrorKind::FrameTooLong(FrameTooLong::OverLimit {
                length: too_long,
                limit: MAX_FRAME_BYTES,
            }),
        ),
        (
            "not_utf8",
            frame(b"{\"type\":\"\xff\"}"),
            ErrorKind::FrameMalformed(FrameMalformed::NotUtf8),
        ),
        ("not_json", frame(b"{\"type\":"), unknown()),
        ("unknown_message", frame(b"{\"type\":\"shout\"}"), unknown()),
    ]
}
