//! 迁移执行器：序号、副本、拒开、失败回到原库。

use std::{collections::BTreeSet, fs, path::Path};

use ai7_protocol::error::{ErrorKind, StorageFailed};
use ai7_store::migrate::{self, BOOK, Format, LIBRARY, Target};

use super::kill;

const OLD: Format = Format {
    kind: LIBRARY.kind,
    application_id: LIBRARY.application_id,
    migrations: &[LIBRARY.migrations[0]],
};

fn with(migrations: &'static [(u32, &'static str)]) -> Format {
    Format { migrations, ..OLD }
}

fn open(
    dir: &Path,
    format: &Format,
    low_water: u64,
) -> Result<rusqlite::Connection, ai7_protocol::error::ServiceError> {
    let target = Target {
        path: &dir.join("old.sqlite"),
        copies: &dir.join("copies"),
        low_water,
    };
    migrate::open(&target, format, Some("库"), &mut |_| {})
}

/// 一个旧格式的库，里面有一行。
fn old_library() -> std::path::PathBuf {
    let dir = ai7_tests::new_data_dir();
    let old = open(&dir, &OLD, 0).unwrap();
    old.execute_batch("INSERT INTO partition_versions VALUES ('text', 7)")
        .unwrap();
    old.close().unwrap();
    dir
}

fn row(connection: &rusqlite::Connection) -> i64 {
    connection
        .query_row("SELECT version FROM partition_versions", [], |row| {
            row.get(0)
        })
        .unwrap()
}

#[test]
fn every_script_belongs_to_a_store_and_runs_in_order() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../crates/ai7-store/migrations");
    let files: BTreeSet<u32> = fs::read_dir(folder)
        .unwrap()
        .map(|entry| {
            let name = entry.unwrap().file_name().into_string().unwrap();
            let (number, domain) = name.strip_suffix(".sql").unwrap().split_once('_').unwrap();
            assert!(number.len() == 4 && !domain.is_empty(), "{name}");
            number.parse().unwrap()
        })
        .collect();
    let mut listed = BTreeSet::new();
    for format in [LIBRARY, BOOK] {
        let numbers: Vec<_> = format
            .migrations
            .iter()
            .map(|(number, _)| *number)
            .collect();
        assert!(numbers.is_sorted_by(|one, two| one < two), "{numbers:?}");
        listed.extend(numbers);
    }
    assert_eq!(files, listed);
    let count = files.len() as u32;
    assert_eq!(files, (1..=count).collect(), "序号连着往后排，不跳");
}

/// 提交时才查的外键会让整批写入一起失败，一张表也不许用。
#[test]
fn no_table_defers_its_foreign_keys() {
    for format in [LIBRARY, BOOK] {
        for (number, sql) in format.migrations {
            assert!(!sql.to_uppercase().contains("DEFERRED"), "{number}");
        }
    }
}

#[test]
fn an_upgrade_without_room_for_a_copy_does_not_start() {
    let dir = old_library();
    let before = fs::read(dir.join("old.sqlite")).unwrap();
    const NEW: &[(u32, &str)] = &[
        LIBRARY.migrations[0],
        (9001, "CREATE TABLE more (x INTEGER) STRICT;"),
    ];
    let error = open(&dir, &with(NEW), u64::MAX).unwrap_err();
    assert!(matches!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::UpgradeNeedsSpace { .. })
    ));
    assert!(fs::read(dir.join("old.sqlite")).unwrap() == before);
    assert_eq!(fs::read_dir(dir.join("copies")).unwrap().count(), 0);
}

/// 脚本中途出错，或者改完核不过：原库照旧，副本也在。
#[test]
fn a_failed_upgrade_leaves_the_old_library() {
    for broken in [
        "UPDATE partition_versions SET version = 0; SELECT no_such_function();",
        "CREATE TABLE parent (id INTEGER PRIMARY KEY) STRICT;
         CREATE TABLE child (parent INTEGER REFERENCES parent) STRICT;
         INSERT INTO child VALUES (1); UPDATE partition_versions SET version = 0;",
    ] {
        let dir = old_library();
        let steps: &'static [_] = Box::leak(Box::new([LIBRARY.migrations[0], (9001, broken)]));
        let error = open(&dir, &with(steps), 0).unwrap_err();
        assert_eq!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::UpgradeFailed)
        );
        let old = open(&dir, &OLD, 0).unwrap();
        assert_eq!(row(&old), 7);
        // 留副本的那一刻两边都记着，以后清理来历时才知道哪些不能清。
        let points = |library: &rusqlite::Connection| -> i64 {
            library
                .query_row("SELECT count(*) FROM copy_points", [], |row| row.get(0))
                .unwrap()
        };
        assert_eq!(points(&old), 1);
        let copy = rusqlite::Connection::open(dir.join("copies/old.v1.sqlite")).unwrap();
        assert_eq!(row(&copy), 7);
        assert_eq!(points(&copy), 1);
    }
}

#[test]
fn only_the_last_three_copies_are_kept() {
    let dir = old_library();
    const MORE: [(u32, &str); 5] = [
        (2, "CREATE TABLE a (x INTEGER) STRICT;"),
        (3, "CREATE TABLE b (x INTEGER) STRICT;"),
        (4, "CREATE TABLE c (x INTEGER) STRICT;"),
        (10, "CREATE TABLE d (x INTEGER) STRICT;"),
        (11, "CREATE TABLE e (x INTEGER) STRICT;"),
    ];
    const ALL: &[(u32, &str)] = &[
        LIBRARY.migrations[0],
        MORE[0],
        MORE[1],
        MORE[2],
        MORE[3],
        MORE[4],
    ];
    for steps in 2..=ALL.len() {
        open(&dir, &with(&ALL[..steps]), 0).unwrap();
    }
    let mut copies: Vec<_> = fs::read_dir(dir.join("copies"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    copies.sort();
    assert_eq!(copies, ["old.v10.sqlite", "old.v3.sqlite", "old.v4.sqlite"]);
}

#[test]
fn a_kill_before_the_commit_leaves_the_old_library() {
    kill::migration_killed("Applied");
}
