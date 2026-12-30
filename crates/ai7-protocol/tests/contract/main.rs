//! 协议在两端一致：字节样例读得出来，`web/src/generated/` 与 Rust 的类型相同。
//!
//! 改了协议后重新生成：`AI7_REGENERATE=1 cargo test --locked -p ai7-protocol --test contract`

mod calls_r4;
mod replies;
mod replies_r4;
mod samples;
mod steps;
mod steps_r4;

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt::Write,
    fs,
    path::Path,
};

use ai7_protocol::{
    PROTOCOL_VERSION,
    error::{
        AsideRefused, BlockedAt, ClientRefused, DeliveryRefused, DocumentRefused, ErrorKind,
        ErrorScope, ExportFailed, ImportRefused, InspectRefused, LearningRefused, MaterialRefused,
        NextStep, PackageRefused, ProtocolMismatch, ReleaseRefused, ReturnedRefused, SeriesRefused,
        ServiceError, SettingsRefused, SkillRefused, StorageFailed, TalkRefused, TaskRefused,
    },
    fixed::{self, Values},
    frame::{FrameDecoder, HEADER_BYTES, MAX_FRAME_BYTES, encode},
    handshake::Hello,
    ids,
    message::{
        Call, ClientMessage, FileAccess, FileGrant, OwnMessage, ServerMessage, ShellMessage,
    },
    operation::OperationKind,
    ops::{
        ActData, ReadData,
        export::ExportOptions,
        import::ImportReceipt,
        manuscript::{LOCAL_DRAFT_FORMAT, LocalDraft},
    },
};
use ai7_tests as _;
use samples::{broken_frames, client_messages, server_messages};
use serde::{Serialize, de::DeserializeOwned};
use ts_rs::{Config, TS};

fn check_round_trip<T>(messages: Vec<(&'static str, T)>)
where
    T: Serialize + DeserializeOwned + PartialEq + std::fmt::Debug,
{
    for (name, message) in messages {
        let bytes = encode(&message).unwrap();
        let (last, rest) = bytes.split_last().unwrap();
        // 一个字节一个字节地喂，最后一个字节到齐前都不该有消息。
        let mut decoder = FrameDecoder::default();
        for byte in rest {
            decoder.push(&[*byte]);
            assert_eq!(decoder.next_message::<T>().unwrap(), None, "{name}");
        }
        decoder.push(&[*last]);
        assert_eq!(decoder.next_message().unwrap(), Some(message), "{name}");
        decoder.finish().unwrap();
    }
}

#[test]
fn every_message_survives_the_wire() {
    check_round_trip(client_messages());
    check_round_trip(server_messages());
    check_round_trip(read_replies());
    check_round_trip(act_replies());
}

/// 第三、第四阶段的样例应答，接在一起。
fn read_replies() -> Vec<(&'static str, ReadData)> {
    let mut all = replies::read_replies();
    all.extend(replies_r4::read_replies());
    all
}

fn act_replies() -> Vec<(&'static str, ActData)> {
    let mut all = replies::act_replies();
    all.extend(replies_r4::act_replies());
    all
}

fn failures() -> Vec<ErrorKind> {
    let mut all = replies::failures();
    all.extend(calls_r4::failures());
    all
}

/// 前端几块照样例应答做：每种读操作都有，每种状态、原因至少出现一次，名字不重。
#[test]
fn the_replies_leave_nothing_out() {
    /// 不会出现在应答里的：只在工单里、只存在库里、只由前端给的。
    const NOT_SHOWN: [&str; 37] = [
        "Operator",
        "Mount",
        "Artifact",
        "Tag",
        "Seal",
        "Select",
        "SampleBy",
        "When",
        "WorkKind",
        "StepState",
        "Delivery",
        "Incomplete",
        "HoldWhy",
        "Pause",
        "Denial",
        "ReplanWhy",
        "RollbackStep",
        "InputKind",
        "ResultKind",
        "Weight",
        "Attribute",
        "Layer",
        "AgeBasis",
        "Verdict",
        "DecidedBy",
        "Reread",
        "ExportFormat",
        "AsideKind",
        "Area",
        // 文档没有交给工具的那一种去向。
        "Channel",
        // 编辑能定哪几种结论，前端自己列。
        "Conclusion",
        // 只在筛选里。应答里看有没有写是哪个模型。
        "FindingOrigin",
        // 下面几样是编辑选的，只在他说的话里：包导出成什么、看档案的哪一部分、升级卡怎么定、退到哪里、
        // 删书系时规则和资料怎么办。
        "PackageFormat",
        "ArchivePart",
        "CardDecision",
        "RollBackTo",
        "HandDown",
    ];
    fn words(value: &serde_json::Value, found: &mut BTreeSet<String>) {
        match value {
            serde_json::Value::String(one) => _ = found.insert(one.clone()),
            serde_json::Value::Array(all) => all.iter().for_each(|one| words(one, found)),
            serde_json::Value::Object(all) => all.values().for_each(|one| words(one, found)),
            _ => {}
        }
    }
    let mut found = BTreeSet::new();
    let mut names = BTreeSet::new();
    let mut ops = BTreeSet::new();
    let reads = read_replies().into_iter();
    let acts = act_replies().into_iter();
    let all = reads
        .map(|(which, one)| (which, serde_json::to_value(one).unwrap()))
        .chain(acts.map(|(which, one)| (which, serde_json::to_value(one).unwrap())));
    for (which, value) in all {
        words(&value, &mut found);
        let op = value["name"].as_str().unwrap().to_owned();
        assert!(names.insert((op.clone(), which)), "{op} 有两份 {which}");
        ops.insert(op);
    }
    for Values { name, values } in fixed::every() {
        if NOT_SHOWN.contains(&name) {
            continue;
        }
        for one in values {
            assert!(found.contains(&one), "样例应答里没有 {name} 的 {one}");
        }
    }
    // 问得到的，都有样例答得上。没有内容的不用样例。
    for (sample, call) in replies::calls().into_iter().chain(calls_r4::calls()) {
        let answers = !matches!(call, Call::Write { .. });
        let name = call.name();
        let nothing = name == "documents.export" || calls_r4::SAYS_NOTHING.contains(&name);
        assert_eq!(ops.contains(name), answers && !nothing, "{sample}");
    }
}

/// 每一种失败都有样例，前端照着看话说得对不对、按钮给得对不对。
#[test]
fn every_new_reason_has_a_sample() {
    let cfg = Config::new();
    let mut written = BTreeSet::new();
    for (code, declared) in [
        ("TASK_REFUSED", TaskRefused::inline(&cfg)),
        ("DOCUMENT_REFUSED", DocumentRefused::inline(&cfg)),
        ("ASIDE_REFUSED", AsideRefused::inline(&cfg)),
        ("SETTINGS_REFUSED", SettingsRefused::inline(&cfg)),
        ("DELIVERY_REFUSED", DeliveryRefused::inline(&cfg)),
        ("MATERIAL_REFUSED", MaterialRefused::inline(&cfg)),
        ("SKILL_REFUSED", SkillRefused::inline(&cfg)),
        ("LEARNING_REFUSED", LearningRefused::inline(&cfg)),
        ("RELEASE_REFUSED", ReleaseRefused::inline(&cfg)),
        ("SERIES_REFUSED", SeriesRefused::inline(&cfg)),
        ("RETURNED_REFUSED", ReturnedRefused::inline(&cfg)),
        ("CLIENT_REFUSED", ClientRefused::inline(&cfg)),
        ("INSPECT_REFUSED", InspectRefused::inline(&cfg)),
        ("TALK_REFUSED", TalkRefused::inline(&cfg)),
    ] {
        let kinds = declared.split(r#""kind": ""#).skip(1);
        for kind in kinds.map(|rest| rest.split_once('"').unwrap().0) {
            written.insert((code.to_owned(), kind.to_owned()));
        }
    }
    let mut seen = BTreeSet::new();
    for kind in failures() {
        let value = serde_json::to_value(ServiceError::from(kind)).unwrap();
        let word = |one: &serde_json::Value| one.as_str().unwrap().to_owned();
        seen.insert((word(&value["code"]), word(&value["reason"]["kind"])));
    }
    assert!(written.len() > 20, "{written:?}");
    assert!(written.is_subset(&seen), "{:?}", written.difference(&seen));
}

#[test]
fn broken_frames_give_their_errors() {
    for (name, bytes, kind) in broken_frames() {
        let mut decoder = FrameDecoder::default();
        decoder.push(&bytes);
        let error = match decoder.next_message::<ServerMessage>() {
            Err(error) => error,
            Ok(None) => decoder.finish().unwrap_err(),
            Ok(Some(message)) => panic!("{name} 不该读得出来：{message:?}"),
        };
        assert_eq!(error, ServiceError::from(kind), "{name}");
    }
}

#[test]
fn two_messages_in_one_read_come_out_in_order() {
    let mut decoder = FrameDecoder::default();
    let messages: Vec<_> = client_messages().into_iter().map(|(_, m)| m).collect();
    let bytes: Vec<u8> = messages.iter().flat_map(|m| encode(m).unwrap()).collect();
    decoder.push(&bytes);
    for message in messages {
        assert_eq!(decoder.next_message().unwrap(), Some(message));
    }
    assert_eq!(decoder.next_message::<ClientMessage>().unwrap(), None);
}

#[test]
fn a_message_over_the_limit_is_not_sent() {
    let message = ClientMessage::Hello(Hello {
        protocol: PROTOCOL_VERSION,
        client_version: "长".repeat(3 * 1024 * 1024),
        last_exit: None,
        last_work: None,
    });
    let error = encode(&message).unwrap_err();
    assert!(matches!(error.kind, ErrorKind::FrameTooLong(_)));
}

#[test]
fn a_newer_client_is_told_about_the_version_not_a_broken_message() {
    // 以后版本的握手多带了字段，也要能读出版本号。
    let bytes = br#"{"type":"hello","protocol":99,"client_version":"1.0","later":true}"#;
    let ClientMessage::Hello(hello) = serde_json::from_slice(bytes).unwrap() else {
        panic!("应当是握手");
    };
    assert_eq!(
        hello.check().unwrap_err().kind,
        ErrorKind::ProtocolMismatch(ProtocolMismatch::ClientNewer {
            client: 99,
            service: PROTOCOL_VERSION
        })
    );
}

#[test]
fn a_write_without_a_write_id_is_refused() {
    let messages = client_messages();
    let (_, write) = messages
        .iter()
        .find(|(name, _)| *name == "request_write")
        .unwrap();
    let text = serde_json::to_string(write).unwrap();
    let without = text.replace(r#","write_id":"00000000-0000-4000-8000-000000000004""#, "");
    assert_ne!(text, without);
    assert!(serde_json::from_str::<ClientMessage>(&without).is_err());
}

/// 编辑改过的地方默认显示为修订，没有写明不要就是要。
#[test]
fn an_export_shows_the_edits_unless_told_not_to() {
    let options: ExportOptions =
        serde_json::from_str(r#"{"suggestions":true,"comments":true,"notes":false}"#).unwrap();
    assert_eq!(options, ExportOptions::default());
    assert!(options.show_edits);
    const { assert!(!ExportOptions::CLEAN.show_edits) };
}

/// 稿件里有一处写不回去的，说得出是哪一段；换个地方存、原样再来都没有用。
#[test]
fn a_blocked_export_says_where_and_does_not_offer_another_place() {
    use ExportFailed as E;
    let at = BlockedAt {
        paragraph: Some(ids::ParagraphId::random()),
        mark: None,
    };
    let blocked = [
        E::Table,
        E::Character,
        E::MarkCharacter,
        E::Stranger,
        E::Mixed,
        E::Nowhere,
        E::Text,
        E::Comments,
        E::Original,
        E::Imported,
    ];
    let mut kinds = BTreeSet::new();
    for why in blocked {
        let error = ServiceError::from(ErrorKind::ExportFailed(why(at)));
        assert_eq!((error.next, error.retryable), (NextStep::Dismiss, false));
        let value = serde_json::to_value(&error).unwrap();
        let reason = value["reason"].as_object().unwrap();
        // 只有号，没有别的。
        assert_eq!(reason.len(), 3, "{reason:?}");
        assert_eq!(reason["paragraph"], at.paragraph.unwrap().to_string());
        assert_eq!(reason["mark"], serde_json::Value::Null);
        kinds.insert(reason["kind"].to_string());
        assert_eq!(
            serde_json::from_value::<ServiceError>(value).unwrap(),
            error
        );
    }
    assert_eq!(kinds.len(), blocked.len());
}

/// 原件还在、照它写不回去的：不说原件丢了，也不叫人换地方或者再来一次。
#[test]
fn an_original_read_the_old_way_offers_nothing_that_would_not_help() {
    let error = ServiceError::from(ErrorKind::ExportFailed(ExportFailed::OldReading));
    assert_eq!((error.next, error.retryable), (NextStep::Dismiss, false));
    let value = serde_json::to_value(&error).unwrap();
    assert_eq!(value["reason"]["kind"], "old_reading");
}

/// 量不出还剩多少，送出去的是空的，不是 0。
#[test]
fn an_unmeasured_disk_is_not_an_empty_one() {
    let full = |free_mb| {
        let why = ExportFailed::DiskFull {
            free_mb,
            needed_mb: 3,
        };
        serde_json::to_value(ServiceError::from(ErrorKind::ExportFailed(why))).unwrap()
    };
    assert_eq!(full(None)["reason"]["free_mb"], serde_json::Value::Null);
    assert_eq!(full(Some(0))["reason"]["free_mb"], 0);
}

/// 要换的是书、是地方、是包，还是都没有用，各说各的。
#[test]
fn what_to_change_is_what_was_wrong() {
    use {ErrorKind as K, NextStep as N, PackageRefused as P};
    for (kind, next) in [
        (
            K::ImportRefused(ImportRefused::BookNotEmpty),
            N::ChooseAnotherBook,
        ),
        (
            K::ImportRefused(ImportRefused::Damaged),
            N::ChooseAnotherFile,
        ),
        (K::PackageRefused(P::PathTooLong), N::ChooseAnotherPlace),
        (K::PackageRefused(P::DataFolderTooDeep), N::Dismiss),
        (K::PackageRefused(P::NoBooks), N::ChooseAnotherPackage),
    ] {
        let error = ServiceError::from(kind);
        assert_eq!((error.next, error.retryable), (next, false), "{error:?}");
    }
}

/// 总库被别的程序占着，要的是关掉它再重开，不是恢复。
#[test]
fn a_library_in_use_asks_to_reopen_the_program() {
    let error = ServiceError::from(ErrorKind::StorageFailed(StorageFailed::InUse));
    assert_eq!(error.next, NextStep::RestartApp);
    assert_eq!(error.scope, ErrorScope::Service);
}

/// 一时没读出来，要的是再试一次：不是等太久，也不引着编辑重开软件、去恢复备份。
#[test]
fn a_read_that_was_interrupted_asks_to_try_again() {
    let error = ServiceError::from(ErrorKind::StorageFailed(StorageFailed::ReadInterrupted));
    assert_eq!((error.next, error.retryable), (NextStep::Retry, true));
    assert_eq!(error.scope, ErrorScope::Request);
}

/// 回执跟着稿次存在库里：以前存的没有“读不出来的导出记录”，照样读；以后再添一项，这一版也照样读。
#[test]
fn an_import_receipt_is_read_across_versions() {
    let id = "00000000-0000-4000-8000-000000000001";
    let mut kept = serde_json::json!({
        "book": id, "manuscript": id, "round": id, "chapters": 1, "paragraphs": 2,
        "characters": 9, "suggestions": 0, "comments": 3, "items": [],
    });
    let old: ImportReceipt = serde_json::from_value(kept.clone()).unwrap();
    assert_eq!(old.unread_sources, None);
    // 都读得出的，写出来和以前一个字不差。
    assert_eq!(serde_json::to_value(&old).unwrap(), kept);

    kept["unread_sources"] = serde_json::json!({ "total": 1, "first": [{
        "book": id, "title": "秋夜", "exported_at": null, "entry": 3, "why": "entry",
    }]});
    kept["added_later"] = serde_json::json!(1);
    let new: ImportReceipt = serde_json::from_value(kept).unwrap();
    assert_eq!(new.unread_sources.unwrap().total, 1);
}

/// 日志和退出记录里写的名字，就是协议里的名字。
#[test]
fn an_operation_is_logged_under_its_own_name() {
    let mut seen = BTreeSet::new();
    for (sample, message) in client_messages() {
        if let ClientMessage::Request(request) = message {
            let value = serde_json::to_value(&request.call).unwrap();
            assert_eq!(value["op"]["name"], request.call.name(), "{sample}");
            seen.insert(request.call.name());
        }
    }
    assert!(seen.len() >= 3, "{seen:?}");
    for kind in [
        OperationKind::UpgradeStore { book: None },
        OperationKind::CheckStore { book: None },
        OperationKind::BackupWrite,
        OperationKind::BackupVerify,
        OperationKind::LegacyPreview,
        OperationKind::LegacyImport,
        OperationKind::ImportOpen,
        OperationKind::ImportConfirm,
        OperationKind::ExportPreview,
        OperationKind::ExportWord,
        OperationKind::BackupOpen,
        OperationKind::BackupRestore,
        OperationKind::MergeOpen,
        OperationKind::MergeApply,
        OperationKind::DeliveryPrepare,
        OperationKind::DeliveryExport,
        OperationKind::FindingsExport,
        OperationKind::NormsOpen,
        OperationKind::WordsOpen,
        OperationKind::MaterialsAdd,
        OperationKind::SkillsOpen,
        OperationKind::ReturnedOpen,
        OperationKind::ReturnedConfirm,
        OperationKind::ClientsSignIn,
        OperationKind::ClientsCheck,
        OperationKind::ClientsInstall,
        OperationKind::InspectExportArchive,
    ] {
        assert_eq!(serde_json::to_value(kind).unwrap()["name"], kind.name());
    }
}

/// 给编辑看的文案里没有工程术语。译成大白话的都用中文，所以夹了字母的也不行。
#[test]
fn error_texts_are_in_plain_words() {
    const JARGON: [&str; 22] = [
        "进程",
        "线程",
        "协议",
        "数据库",
        "事务",
        "回执",
        "心跳",
        "超时",
        "握手",
        "通道",
        "序号",
        "版本号",
        "索引",
        "日志",
        "缓存",
        "参数",
        "请求",
        "接口",
        "字节",
        "编码",
        "校验",
        "异常",
    ];
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/src/shell/errorText.ts");
    // 句子长了，会排到下一行去。
    let source = fs::read_to_string(path).unwrap().replace(":\n", ":");
    let texts: Vec<&str> = source
        .lines()
        .filter_map(|line| {
            let (name, text) = line.trim().split_once(':')?;
            let text = text.trim_start().strip_prefix('"')?;
            ["what", "impact", "action"].contains(&name).then_some(text)
        })
        .map(|text| text.trim_end_matches("\","))
        .collect();
    assert!(texts.len() >= 90, "只认出 {} 句，写法变了", texts.len());
    for text in texts {
        let jargon = JARGON.iter().find(|word| text.contains(**word));
        assert_eq!(jargon, None, "{text}");
        assert!(!text.contains(|c: char| c.is_ascii_alphabetic()), "{text}");
        assert!(text.ends_with('。'), "{text}");
    }
}

#[test]
fn web_types_and_samples_are_up_to_date() {
    let committed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/src/generated");
    if std::env::var_os("AI7_REGENERATE").is_some() {
        write_generated(&committed);
    }
    let fresh = Path::new(env!("CARGO_TARGET_TMPDIR")).join("generated");
    write_generated(&fresh);

    let (committed, fresh) = (read_files(&committed), read_files(&fresh));
    let stale: BTreeSet<_> = committed
        .keys()
        .chain(fresh.keys())
        .filter(|name| committed.get(*name) != fresh.get(*name))
        .collect();
    assert!(
        stale.is_empty(),
        "web/src/generated/ 与协议不一致：{stale:?}。\
         重新生成：AI7_REGENERATE=1 cargo test --locked -p ai7-protocol --test contract"
    );
}

const HEADER: &str = "// 由 crates/ai7-protocol/tests/contract/ 生成，不要手改。\n";

fn write_generated(dir: &Path) {
    let _ = fs::remove_dir_all(dir);
    let cfg = Config::new().with_out_dir(dir).with_large_int("number");
    ClientMessage::export_all(&cfg).unwrap();
    ServerMessage::export_all(&cfg).unwrap();
    ids::export_all(&cfg).unwrap();
    // 不在消息里，只由前端存在本机。
    LocalDraft::export_all(&cfg).unwrap();

    let constants = format!(
        "{HEADER}\
         export const PROTOCOL_VERSION = {PROTOCOL_VERSION};\n\
         export const HEADER_BYTES = {HEADER_BYTES};\n\
         export const MAX_FRAME_BYTES = {MAX_FRAME_BYTES};\n\
         export const LOCAL_DRAFT_FORMAT = {LOCAL_DRAFT_FORMAT};\n\
         /** 不属于哪本书的活记在这一本里。书目里没有它，点不进稿件。 */\n\
         export const HOUSE_BOOK = \"{}\";\n",
        ids::BookId::HOUSE
    );
    fs::write(dir.join("constants.ts"), constants).unwrap();

    let mut text = HEADER.to_owned();
    write_samples(
        &mut text,
        "CLIENT_SAMPLES",
        "message",
        encoded(client_messages()),
    );
    write_samples(
        &mut text,
        "SERVER_SAMPLES",
        "message",
        encoded(server_messages()),
    );
    let broken = broken_frames()
        .into_iter()
        .map(|(name, bytes, kind)| (name, bytes, ServiceError::from(kind)))
        .collect();
    write_samples(&mut text, "BROKEN_SAMPLES", "error", broken);
    fs::write(dir.join("samples.ts"), text).unwrap();
    fs::write(dir.join("replies.ts"), replies_text()).unwrap();
}

/// 样例应答和样例失败。只给测试用，不带字节：很多条的写成字节太长。
fn replies_text() -> String {
    fn line(text: &mut String, which: &str, value: &impl Serialize) {
        let value = serde_json::to_string(value).unwrap();
        writeln!(text, "  {{ which: \"{which}\", data: {value} }},").unwrap();
    }
    let mut text = HEADER.to_owned();
    text.push_str("\nexport const REPLIES = [\n");
    for (which, data) in read_replies() {
        line(&mut text, which, &data);
    }
    for (which, data) in act_replies() {
        line(&mut text, which, &data);
    }
    text.push_str("] as const;\n\nexport const FAILURES = [\n");
    for kind in failures() {
        let error = serde_json::to_string(&ServiceError::from(kind)).unwrap();
        writeln!(text, "  {error},").unwrap();
    }
    text.push_str("] as const;\n");
    text
}

fn encoded<T: Serialize>(messages: Vec<(&'static str, T)>) -> Vec<(&'static str, Vec<u8>, T)> {
    messages
        .into_iter()
        .map(|(name, message)| (name, encode(&message).unwrap(), message))
        .collect()
}

fn write_samples<T: Serialize>(
    text: &mut String,
    list: &str,
    expected: &str,
    samples: Vec<(&'static str, Vec<u8>, T)>,
) {
    writeln!(text, "\nexport const {list} = [").unwrap();
    for (name, bytes, value) in samples {
        let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        let value = serde_json::to_string(&value).unwrap();
        writeln!(
            text,
            "  {{ name: \"{name}\", hex: \"{hex}\", {expected}: {value} }},"
        )
        .unwrap();
    }
    text.push_str("] as const;\n");
}

fn read_files(dir: &Path) -> BTreeMap<String, String> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .map(|entry| {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            (name, fs::read_to_string(path).unwrap())
        })
        .collect()
}

/// 选文件的话只有壳说得了：页面发来的按 `ClientMessage` 认，认不出它。
#[test]
fn only_the_shell_can_say_a_file_was_chosen() {
    let own = ShellMessage::Own(OwnMessage::File(FileGrant {
        token: ai7_protocol::ids::FileToken::random(),
        path: "样稿.docx".into(),
        access: FileAccess::Write,
    }));
    let frame = encode(&own).unwrap();
    let mut decoder = FrameDecoder::default();
    decoder.push(&frame);
    assert_eq!(decoder.next_message().unwrap(), Some(own));
    decoder.push(&frame);
    assert!(decoder.next_message::<ClientMessage>().is_err());
    // 页面的话，服务照样都收得到。
    for (name, message) in client_messages() {
        let text = serde_json::to_string(&message).unwrap();
        let read: ShellMessage = serde_json::from_str(&text).unwrap();
        assert_eq!(read, ShellMessage::Page(message), "{name}");
    }
}
