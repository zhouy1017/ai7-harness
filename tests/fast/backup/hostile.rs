//! 别人做的或改过的包：更新的格式、绝对路径、`..`、清单外的文件。封条都做对了，要靠读包的检查拦下。

use std::{fs, io::Write, ops::ControlFlow, path::Path};

use ai7_protocol::error::{ErrorKind, ServiceError, StorageFailed};
use ai7_store::backup::{self, SEAL};
use serde_json::{Value, json};
use zip::{ZipWriter, write::SimpleFileOptions};

use super::{hex, sha256};

fn entry(path: &str, bytes: &[u8]) -> Value {
    json!({ "path": path, "size": bytes.len(), "sha256": hex(&sha256(bytes)) })
}

fn manifest(entries: Vec<Value>) -> Value {
    json!({
        "package": "ai7-backup", "version": 1, "app": "0.9.0",
        "scope": { "kind": "library" }, "created_at": 0,
        "schema": { "library": 1, "book": 1 },
        "books": [], "missing": [], "entries": entries, "omitted": [],
    })
}

/// 照真的格式做一个包，摘要和封条都对。
fn build(to: &Path, manifest: &Value, files: &[(&str, &[u8])]) {
    let mut zip = ZipWriter::new(fs::File::create(to).unwrap());
    let manifest = serde_json::to_vec(manifest).unwrap();
    for (name, bytes) in files.iter().chain(&[("manifest.json", &manifest[..])]) {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.set_comment(format!("{SEAL}{}", "0".repeat(64)))
        .unwrap();
    zip.finish().unwrap();
    let mut bytes = fs::read(to).unwrap();
    bytes.truncate(bytes.len() - SEAL.len() - 64);
    let seal = format!("{SEAL}{}", hex(&sha256(&bytes)));
    bytes.extend(seal.into_bytes());
    fs::write(to, bytes).unwrap();
}

/// 解包应当失败，而且解包目录和它外面什么也没多。
fn refused(manifest: &Value, files: &[(&str, &[u8])]) -> ServiceError {
    let dir = ai7_tests::new_data_dir();
    let package = dir.join("包");
    build(&package, manifest, files);
    let into = dir.join("里/解开");
    fs::create_dir(dir.join("里")).unwrap();
    let error = backup::unpack(&package, &into, &mut |_| ControlFlow::Continue(())).unwrap_err();
    assert!(!into.exists());
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
    assert_eq!(fs::read_dir(dir.join("里")).unwrap().count(), 0);
    error
}

const DATA: &[u8] = b"x";

fn with(path: &str) -> Value {
    manifest(vec![entry("library.sqlite", DATA), entry(path, DATA)])
}

#[test]
fn a_well_formed_package_is_accepted() {
    let dir = ai7_tests::new_data_dir();
    let package = dir.join("包");
    build(
        &package,
        &with("legacy/a/b.db"),
        &[("library.sqlite", DATA), ("legacy/a/b.db", DATA)],
    );
    backup::unpack(&package, &dir.join("解开"), &mut |_| {
        ControlFlow::Continue(())
    })
    .unwrap();
    assert_eq!(fs::read(dir.join("解开/legacy/a/b.db")).unwrap(), DATA);
    // 目标已经在了就不往里写。
    let again = backup::unpack(&package, &dir.join("解开"), &mut |_| {
        ControlFlow::Continue(())
    });
    assert!(again.is_err());
    assert!(dir.join("解开/library.sqlite").exists());
}

#[test]
fn names_that_escape_or_are_not_listed_are_refused() {
    for path in [
        "../escape",
        "legacy/../../escape",
        "/escape",
        "C:/escape",
        "legacy\\..\\escape",
        "legacy//escape",
        "legacy/x:y",
        "legacy/CON",
        "legacy/tail.",
        "books/../escape",
        "originals/short",
        "elsewhere.txt",
        "LIBRARY.sqlite",
    ] {
        let error = refused(&with(path), &[("library.sqlite", DATA), (path, DATA)]);
        assert!(
            matches!(
                error.kind,
                ErrorKind::StorageFailed(StorageFailed::Unreadable)
            ),
            "{path}: {error:?}"
        );
    }
    let listed = manifest(vec![entry("library.sqlite", DATA)]);
    refused(&listed, &[("library.sqlite", DATA), ("extra", DATA)]);
    refused(&listed, &[("library.sqlite", DATA), ("../extra", DATA)]);
    refused(&listed, &[]);
    // 清单写的比实际短：不照着压缩数据一直解下去。
    refused(&listed, &[("library.sqlite", &[0; 1 << 20])]);
}

#[test]
fn a_newer_package_is_refused_and_says_so() {
    let newer = |manifest: Value| {
        let error = refused(&manifest, &[("library.sqlite", DATA)]);
        assert!(
            matches!(
                error.kind,
                ErrorKind::StorageFailed(StorageFailed::NewerFormat { .. })
            ),
            "{error:?}"
        );
    };
    // 新格式里别的字段可能全变了，只看得懂开头两项。
    newer(json!({ "package": "ai7-backup", "version": 2, "parts": {} }));
    let mut schema = manifest(vec![entry("library.sqlite", DATA)]);
    schema["schema"]["book"] = json!(9999);
    newer(schema);

    let other = refused(&json!({ "package": "别的", "version": 1 }), &[]);
    assert_eq!(
        other.kind,
        ErrorKind::StorageFailed(StorageFailed::UnknownFormat)
    );
}

#[test]
fn what_is_absent_must_be_written_down_and_really_absent() {
    let id = "00000000-0000-4000-8000-000000000001";
    let only = [("library.sqlite", DATA)];
    // 清单说有这本书，库却不在。
    let mut unsaid = manifest(vec![entry("library.sqlite", DATA)]);
    unsaid["books"] = json!([{ "id": id, "title": "自拟", "state": "ready" }]);
    refused(&unsaid, &only);
    // 说缺了，其实在。
    let file = format!("books/{id}.sqlite");
    let mut present = with(&file);
    present["books"] = unsaid["books"].clone();
    present["missing"] = json!([{ "what": "book", "id": id, "title": "自拟", "why": "missing" }]);
    refused(&present, &[only[0], (&file, DATA)]);
}
