//! 别人做的或改过的包：更新的格式、绝对路径、`..`、清单外的文件。封条都做对了，要靠读包的检查拦下。

use std::{fs, io::Write, ops::ControlFlow, path::Path};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{BookId, PackageId},
};
use ai7_store::{
    backup::{self, SEAL, Scope},
    house,
    restore::Package,
};
use rusqlite::{
    Connection,
    functions::{Context, FunctionFlags},
};
use serde_json::{Value, json};
use zip::{ZipWriter, write::SimpleFileOptions};

use super::{Fixture, contents, hex, sha256};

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

/// 本社那一本不列在清单的 `books` 里：列了的、单书包里带着的、说缺了其实在的，都不收。
#[test]
fn the_house_book_is_carried_but_never_listed() {
    let id = BookId::HOUSE.to_string();
    let file = format!("books/{id}.sqlite");
    let files = [("library.sqlite", DATA), (&*file, DATA)];
    let accepted = |manifest: &Value| {
        let dir = ai7_tests::new_data_dir();
        build(&dir.join("包"), manifest, &files);
        backup::read_manifest(&dir.join("包")).is_ok()
    };
    assert!(accepted(&with(&file)));
    let mut listed = with(&file);
    listed["books"] = json!([{ "id": id, "title": "自拟", "state": "ready" }]);
    refused(&listed, &files);
    let mut lost = with(&file);
    lost["missing"] = json!([{ "what": "book", "id": id, "title": "自拟", "why": "missing" }]);
    refused(&lost, &files);
    let book = "00000000-0000-4000-8000-000000000001";
    let own = format!("books/{book}.sqlite");
    let mut single = manifest(vec![
        entry("library.sqlite", DATA),
        entry(&own, DATA),
        entry(&file, DATA),
    ]);
    single["scope"] = json!({ "kind": "book", "book": book });
    single["books"] = json!([{ "id": book, "title": "自拟", "state": "ready" }]);
    refused(&single, &[files[0], (&own, DATA), files[1]]);
}

/// 包里的本社库和它带的文件要对得上：登记着就要有，没登记就不能有；它的编号不能当成普通的书，别的书也不能冒充它；
/// 文件里要真是它。
#[test]
fn the_house_book_must_agree_with_the_catalog() {
    let fixture = Fixture::new();
    house::open(&fixture.shelf).unwrap();
    let package = fixture.package();
    fixture.write(Scope::Library, &package);
    let good = contents(&package);
    let file = format!("books/{}.sqlite", BookId::HOUSE);
    // 改过本社库、换过文件以后，摘要和封条都照新的做对。
    let opens = |sql: &str, house: Option<&[u8]>, missing: Value| {
        let dir = ai7_tests::new_data_dir();
        let mut files = good.clone();
        fs::write(dir.join("改"), &files["library.sqlite"]).unwrap();
        let library = Connection::open(dir.join("改")).unwrap();
        library
            .pragma_update(None, "journal_mode", "DELETE")
            .unwrap();
        library.pragma_update(None, "foreign_keys", true).unwrap();
        // 记来历的触发器要用，算成什么这里不看。
        let digest = |_: &mut Context<'_>| Ok(vec![0_u8; 32]);
        library
            .create_scalar_function("ai7_digest", -1, FunctionFlags::SQLITE_UTF8, digest)
            .unwrap();
        library.execute_batch(sql).unwrap();
        library.close().unwrap();
        let changed = fs::read(dir.join("改")).unwrap();
        files.insert("library.sqlite".into(), changed);
        match house {
            Some(bytes) => files.insert(file.clone(), bytes.to_vec()),
            None => files.remove(&file),
        };
        let mut told: Value =
            serde_json::from_slice(&files.remove("manifest.json").unwrap()).unwrap();
        let entries = files.iter().map(|(name, bytes)| entry(name, bytes));
        told["entries"] = entries.collect();
        told["missing"] = missing;
        let files: Vec<(&str, &[u8])> = files
            .iter()
            .map(|(name, bytes)| (&**name, &**bytes))
            .collect();
        build(&dir.join("包"), &told, &files);
        let id = PackageId::random();
        let on = &mut |_| ControlFlow::Continue(());
        match Package::open(&fixture.shelf, &dir.join("包"), id, on) {
            Ok(_) => true,
            Err(error) => {
                let damaged = ErrorKind::StorageFailed(StorageFailed::PackageDamaged);
                assert_eq!(error.kind, damaged);
                false
            }
        }
    };
    let id = BookId::HOUSE;
    let whole = Some(&*good[&file]);
    let lost = json!([{ "what": "book", "id": id, "title": "自拟", "why": "missing" }]);
    let forgotten = format!("DELETE FROM books WHERE id = '{id}'");
    assert!(opens("", whole, json!([])), "好的");
    assert!(opens("", None, lost.clone()), "写明缺了");
    assert!(opens(&forgotten, None, json!([])), "两边都没有");
    assert!(!opens("", None, json!([])), "登记着，没有带");
    assert!(!opens(&forgotten, whole, json!([])), "带着，没有登记");
    let listed = "UPDATE books SET state = 'ready' WHERE state = 'house'";
    assert!(!opens(listed, None, lost), "当成普通的书列出来");
    let posing = format!(
        "UPDATE books SET state = 'house' WHERE id = '{}'",
        fixture.books[1]
    );
    assert!(!opens(&posing, whole, json!([])), "别的书冒充它");
    let other = &good[&format!("books/{}.sqlite", fixture.books[0])];
    assert!(!opens("", Some(other), json!([])), "文件里是别的书");
}
