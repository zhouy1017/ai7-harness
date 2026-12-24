use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Cursor, Read},
    path::Path,
};

use rusqlite::Connection;
use serde_json::{Value, json};

use super::{digest, open, samples, unpack};

/// 解开的样本和说明对不上的地方，一条一句；全对就是空的。
fn problems(sample: &Value, relations: &Value, folder: &Path) -> Vec<String> {
    let mut found = vec![];
    let sealed: BTreeMap<String, &Value> = sample["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|file| (file["path"].as_str().unwrap().to_owned(), file))
        .collect();
    let mut present = BTreeMap::new();
    read_all(folder, "", &mut present);
    for (path, bytes) in &present {
        match sealed.get(path) {
            None => found.push(format!("多出文件：{path}")),
            Some(file) if file["sha256"] != digest(bytes) || file["bytes"] != bytes.len() => {
                found.push(format!("文件和封存时不同：{path}"));
            }
            Some(_) => {}
        }
        if has_user_path(bytes) {
            found.push(format!("留有本机路径：{path}"));
        }
    }
    for path in sealed.keys().filter(|path| !present.contains_key(*path)) {
        found.push(format!("少了文件：{path}"));
    }

    let db = open(folder);
    let number = |sql: &str| -> i64 { db.query_row(sql, [], |row| row.get(0)).unwrap() };
    let mark: Value =
        serde_json::from_slice(&fs::read(folder.join("store/ai7-data-version.json")).unwrap())
            .unwrap();
    for (name, told, real) in [
        (
            "库的修订号",
            &sample["userVersion"],
            json!(number("PRAGMA user_version")),
        ),
        (
            "数据版本",
            &sample["dataVersion"],
            mark["dataVersion"].clone(),
        ),
        (
            "软件版本",
            &sample["version"],
            mark["softwareVersion"].clone(),
        ),
    ] {
        if *told != real {
            found.push(format!("{name}：说明写 {told}，库里 {real}"));
        }
    }
    if number("SELECT count(*) FROM pragma_integrity_check WHERE integrity_check <> 'ok'") != 0
        || number("SELECT count(*) FROM pragma_foreign_key_check") != 0
    {
        found.push("库本身不完整".to_owned());
    }
    let told = sample["tables"].as_object().unwrap();
    let real = table_names(&db);
    for table in &real {
        let rows = number(&format!("SELECT count(*) FROM \"{table}\""));
        match told.get(table) {
            None => found.push(format!("说明里没有这张表：{table}")),
            Some(count) if *count != rows => {
                found.push(format!("{table}：说明写 {count} 行，库里 {rows} 行"));
            }
            Some(_) => {}
        }
        found.extend(drive_paths(&db, table));
    }
    for table in told.keys().filter(|table| !real.contains(*table)) {
        found.push(format!("库里没有这张表：{table}"));
    }
    for relation in relations.as_array().unwrap() {
        let name = relation["name"].as_str().unwrap();
        let known = relation["needs"]
            .as_array()
            .into_iter()
            .flatten()
            .all(|table| real.contains(table.as_str().unwrap()));
        let count = if known {
            json!(number(relation["sql"].as_str().unwrap()))
        } else {
            Value::Null
        };
        let told = &sample["relations"][name];
        if *told != count {
            found.push(format!("{name}：说明写 {told}，库里 {count}"));
        }
    }
    let books = sample["reopened"].as_array().unwrap();
    if books.len() as i64 != number("SELECT count(*) FROM books") {
        found.push("旧程序读出的图书数和库里不同".to_owned());
    }
    for book in books {
        let title = book["title"].as_str().unwrap();
        let paragraphs = working_text(&db, title);
        if book["paragraphs"] != paragraphs.len()
            || book["textSha256"] != digest(paragraphs.join("\n").as_bytes())
        {
            found.push(format!("《{title}》的正文和旧程序读出的不同"));
        }
    }
    found
}

fn read_all(folder: &Path, prefix: &str, files: &mut BTreeMap<String, Vec<u8>>) {
    for entry in fs::read_dir(folder).unwrap() {
        let entry = entry.unwrap();
        let path = format!("{prefix}{}", entry.file_name().to_str().unwrap());
        if entry.file_type().unwrap().is_dir() {
            read_all(&entry.path(), &format!("{path}/"), files);
        } else {
            files.insert(path, fs::read(entry.path()).unwrap());
        }
    }
}

pub fn table_names(db: &Connection) -> BTreeSet<String> {
    db.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table'")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

/// 用户目录的写法，压缩包里的文件也看。
fn has_user_path(bytes: &[u8]) -> bool {
    if bytes.starts_with(b"PK\x03\x04") {
        let mut inner = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        return (0..inner.len()).any(|index| {
            let mut content = vec![];
            inner
                .by_index(index)
                .unwrap()
                .read_to_end(&mut content)
                .unwrap();
            has_user_path(&content)
        });
    }
    let mut from = 0;
    // 先找少见的字节再比整串，整库逐字节比太慢。
    while let Some(at) = bytes[from..]
        .iter()
        .position(|byte| matches!(byte, b':' | b'/' | b'A'))
    {
        let rest = &bytes[from + at..];
        if [
            b":\\Users".as_slice(),
            b":\\\\Users",
            b"/Users/",
            b"/home/",
            b"AppData",
        ]
        .iter()
        .any(|path| rest.starts_with(path))
        {
            return true;
        }
        from += at + 1;
    }
    false
}

/// 逐列找带盘符的路径。旧程序存过的路径只许是编出来的 `D:\样例`。
fn drive_paths(db: &Connection, table: &str) -> Vec<String> {
    let mut found = vec![];
    let columns = db
        .prepare(&format!("SELECT * FROM \"{table}\""))
        .unwrap()
        .column_names()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    for column in columns {
        let values: Vec<String> = db
            .prepare(&format!(
                "SELECT CAST(\"{column}\" AS TEXT) FROM \"{table}\" WHERE instr(\"{column}\", ':\\') > 0"
            ))
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        let stray = values.iter().any(|value| {
            value.match_indices(":\\").any(|(at, _)| {
                value[..at].ends_with(|drive: char| drive.is_ascii_alphabetic())
                    && !value[at + 1..].trim_start_matches('\\').starts_with("样例")
            })
        });
        if stray {
            found.push(format!("留有本机路径：{table}.{column}"));
        }
    }
    found
}

/// 一本书当前的正文段落。
fn working_text(db: &Connection, title: &str) -> Vec<String> {
    // 0.7.9 起排序列从 position 换成 order_key。
    let order: String = db
        .query_row(
            "SELECT name FROM pragma_table_info('working_blocks') WHERE name IN ('position', 'order_key')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    db.prepare(&format!(
        "SELECT w.text FROM working_blocks w
         JOIN manuscript_branches r USING (branch_id)
         JOIN manuscripts m USING (manuscript_id)
         JOIN books b USING (book_id)
         WHERE b.title = ?1 AND m.role = 'primary' ORDER BY w.{order}"
    ))
    .unwrap()
    .query_map([title], |row| row.get(0))
    .unwrap()
    .map(Result::unwrap)
    .collect()
}

fn relations() -> Value {
    super::json("legacy/manifest.json")["relations"].clone()
}

fn unpacked(version: &str) -> (Value, std::path::PathBuf) {
    let sample = samples()
        .into_iter()
        .find(|sample| sample["archive"] == format!("{version}.zip"))
        .unwrap();
    let folder = ai7_tests::new_data_dir();
    unpack(&sample, &folder);
    (sample, folder)
}

#[test]
fn sealed_libraries_match_their_manifest() {
    let versions: Vec<_> = samples()
        .iter()
        .map(|sample| sample["archive"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        versions,
        [
            "0.7.0.zip",
            "0.7.3.zip",
            "0.7.9.zip",
            "0.8.1.zip",
            "0.8.2.zip",
            "0.8.2-interrupted.zip"
        ]
    );
    for sample in samples() {
        assert_eq!(digest(&super::archive(&sample)), sample["sha256"]);
        let folder = ai7_tests::new_data_dir();
        unpack(&sample, &folder);
        assert_eq!(
            problems(&sample, &relations(), &folder),
            Vec::<String>::new(),
            "{}",
            sample["archive"]
        );
    }
}

#[test]
fn a_changed_file_is_found() {
    let (sample, folder) = unpacked("0.7.0");
    let object = sample["files"][0]["path"].as_str().unwrap();
    let path = folder.join(object);
    let mut bytes = fs::read(&path).unwrap();
    bytes[0] ^= 1;
    fs::write(&path, bytes).unwrap();
    assert_eq!(
        problems(&sample, &relations(), &folder),
        [format!("文件和封存时不同：{object}")]
    );
    fs::remove_file(&path).unwrap();
    fs::write(folder.join("extra.txt"), "").unwrap();
    assert_eq!(
        problems(&sample, &relations(), &folder),
        [
            "多出文件：extra.txt".to_owned(),
            format!("少了文件：{object}")
        ]
    );
}

#[test]
fn a_wrong_row_count_is_found() {
    let (mut sample, folder) = unpacked("0.7.0");
    sample["tables"]["books"] = json!(4);
    sample["tables"]["no_such_table"] = json!(0);
    sample["tables"].as_object_mut().unwrap().remove("series");
    assert_eq!(
        problems(&sample, &relations(), &folder),
        [
            "books：说明写 4 行，库里 3 行",
            "说明里没有这张表：series",
            "库里没有这张表：no_such_table"
        ]
    );
}

#[test]
fn a_broken_relation_or_text_is_found() {
    let (mut sample, folder) = unpacked("0.7.0");
    sample["relations"]["里程碑连着版本"] = json!(9);
    sample["reopened"][0]["textSha256"] = json!("0".repeat(64));
    let title = sample["reopened"][0]["title"].as_str().unwrap();
    assert_eq!(
        problems(&sample, &relations(), &folder),
        [
            "里程碑连着版本：说明写 9，库里 2".to_owned(),
            format!("《{title}》的正文和旧程序读出的不同")
        ]
    );
}

#[test]
fn a_real_path_is_found() {
    let (sample, folder) = unpacked("0.7.0");
    let db = open(&folder);
    db.execute_batch("PRAGMA journal_mode = DELETE; CREATE TABLE leak(at TEXT); INSERT INTO leak VALUES ('C:\\Users\\someone\\稿.docx');")
        .unwrap();
    drop(db);
    let found = problems(&sample, &relations(), &folder);
    for place in ["store/ai7.sqlite", "leak.at"] {
        assert!(
            found.contains(&format!("留有本机路径：{place}")),
            "{found:?}"
        );
    }
}

/// 旧程序被强行结束时，刚写的内容还只在 WAL 里：三个文件缺一不可。
#[test]
fn the_interrupted_library_needs_its_wal() {
    let (_, whole) = unpacked("0.8.2-interrupted");
    let count = |db: &Connection, table: &str| -> i64 {
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
    };
    let db = open(&whole);
    assert_eq!(count(&db, "books"), 2);
    assert_eq!(count(&db, "staged_import_snapshots"), 1);
    let last: String = db
        .query_row(
            "SELECT state FROM analysis_run_states ORDER BY sequence DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(last, "executing");

    let (_, torn) = unpacked("0.8.2-interrupted");
    fs::remove_file(torn.join("store/ai7.sqlite-wal")).unwrap();
    fs::remove_file(torn.join("store/ai7.sqlite-shm")).unwrap();
    assert_eq!(count(&open(&torn), "books"), 0);
}
