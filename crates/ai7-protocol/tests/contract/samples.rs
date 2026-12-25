//! 两端共用的字节样例。加了消息就在这里加一条，再重新生成，前端的检查会自动用上。

use ai7_protocol::{
    PROTOCOL_VERSION,
    error::*,
    frame::{MAX_FRAME_BYTES, encode},
    handshake::*,
    message::*,
    operation::*,
    ops::{manuscript::*, system::*, *},
};

fn id<T: std::str::FromStr<Err: std::fmt::Debug>>(number: u8) -> T {
    format!("00000000-0000-4000-8000-0000000000{number:02x}")
        .parse()
        .unwrap()
}

pub fn client_messages() -> Vec<(&'static str, ClientMessage)> {
    let request = |call| {
        ClientMessage::Request(ServiceRequest {
            id: id(1),
            timeout_ms: 5000,
            call,
        })
    };
    vec![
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
                    in_flight: vec!["manuscript.list".into(), "manuscript.commit_edit".into()],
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
                    changes: vec![TextChange {
                        paragraph: id(3),
                        start: 0,
                        end: 2,
                        text: "秋夜𠮷".into(),
                    }],
                }),
                write_id: id(4),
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
    ]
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
                }),
                version: DataVersion(4),
            }),
        ),
        (
            "response_manuscripts",
            response(Outcome::Read {
                data: ReadData::ManuscriptList(vec![ManuscriptSummary {
                    id: id(2),
                    book: id(7),
                    title: "呐喊".into(),
                }]),
                version: DataVersion(1),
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
                    }],
                }),
                version: DataVersion(4),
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
            "response_edit_stale",
            failed(ErrorKind::EditStale(EditStale::TextChanged {
                base: DataVersion(3),
                current: DataVersion(4),
            })),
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
