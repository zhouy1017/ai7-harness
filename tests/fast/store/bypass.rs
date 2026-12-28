//! 不许改、不许删的表，靠触发器拦。`INSERT OR REPLACE` 会先把旧行悄悄删掉再写，不经过那几个触发器；
//! `INSERT OR IGNORE` 该写的没写进去也不报错。所以源码里谁也不许对这些表用这两种写法。

use std::{collections::BTreeSet, fs, path::Path};

use ai7_store::migrate::{BOOK, LIBRARY};

use super::tables::open;

/// 有触发器拦着的表。
fn guarded() -> BTreeSet<String> {
    let mut all = BTreeSet::new();
    for format in [&BOOK, &LIBRARY] {
        all.extend(
            open(format)
                .prepare(
                    "SELECT DISTINCT tbl_name FROM sqlite_schema
                     WHERE type = 'trigger' AND sql LIKE '%RAISE(ABORT%'",
                )
                .unwrap()
                .query_map([], |row| row.get::<_, String>(0))
                .unwrap()
                .map(Result::unwrap),
        );
    }
    all
}

/// 一份源码里，用这两种写法写的是哪些表。换行、续行、大小写怎么写都认。
fn written(source: &str) -> Vec<String> {
    let source = source.replace('\\', " ");
    let words: Vec<&str> = source.split_whitespace().collect();
    let is = |at: Option<usize>, keyword: &str| {
        at.and_then(|at| words.get(at)).is_some_and(|word| {
            word.trim_start_matches(|c: char| !c.is_ascii_alphabetic())
                .eq_ignore_ascii_case(keyword)
        })
    };
    let mut found = Vec::new();
    for at in 0..words.len() {
        if !is(Some(at), "REPLACE") && !is(Some(at), "IGNORE") {
            continue;
        }
        let table = if is(Some(at + 1), "INTO") {
            at + 2
        } else if is(at.checked_sub(1), "OR") && is(at.checked_sub(2), "UPDATE") {
            at + 1
        } else {
            continue;
        };
        let table = words.get(table).map_or("", |word| word.trim_matches('"'));
        let whole = |c: char| c.is_ascii_alphanumeric() || "_.{}".contains(c);
        let end = table.find(|c| !whole(c)).unwrap_or(table.len());
        found.push(table[..end].to_ascii_lowercase());
    }
    found
}

/// 不该这样写的：写的是拦着的表，或者看不出是哪张表。临时表随便写。
fn wrong(source: &str, guarded: &BTreeSet<String>) -> Vec<String> {
    let mut all = written(source);
    all.retain(|table| {
        let (schema, name) = table.split_once('.').unwrap_or(("main", table));
        schema != "temp" && (name.is_empty() || table.contains('{') || guarded.contains(name))
    });
    all
}

fn sources(folder: &Path, each: &mut impl FnMut(&Path, String)) {
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            if path.file_name().is_some_and(|name| name != "target") {
                sources(&path, each);
            }
        } else if path
            .extension()
            .is_some_and(|end| end == "rs" || end == "sql")
        {
            each(&path, fs::read_to_string(&path).unwrap());
        }
    }
}

#[test]
fn nobody_writes_around_the_guards() {
    let guarded = guarded();
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("../crates");
    let (mut read, mut seen, mut bad) = (0, 0, Vec::new());
    sources(&crates, &mut |path, source| {
        read += 1;
        seen += written(&source).len();
        for table in wrong(&source, &guarded) {
            bad.push(format!("{}：{table}", path.display()));
        }
    });
    assert!(read > 100 && seen > 0, "没有读到源码：{read} 份、{seen} 处");
    assert!(
        bad.is_empty(),
        "这些表不许改、不许删，要用普通的 INSERT，重复了照样算数的加 ON CONFLICT DO NOTHING：\n{}",
        bad.join("\n")
    );
}

/// 上面那条认得出各种写法。
#[test]
fn every_way_of_writing_it_is_recognised() {
    let guarded = guarded();
    for known in ["attempts", "findings", "document_versions", "revocations"] {
        assert!(guarded.contains(known), "{known}");
    }
    for (source, table) in [
        (r#""INSERT OR REPLACE INTO attempts (id)""#, "attempts"),
        (
            r#""insert or ignore into main.findings VALUES""#,
            "main.findings",
        ),
        (
            "\"INSERT OR REPLACE \\\n     INTO revocations(id)\"",
            "revocations",
        ),
        (r#""REPLACE INTO tasks SELECT""#, "tasks"),
        (r#""UPDATE OR IGNORE findings SET""#, "findings"),
        (
            r#"format!("INSERT OR IGNORE INTO {table} VALUES")"#,
            "{table}",
        ),
        (r#""INSERT OR REPLACE INTO \"{table}\" VALUES""#, "{table}"),
        (r#""INSERT OR REPLACE INTO main.{} (id)""#, "main.{}"),
    ] {
        assert_eq!(wrong(source, &guarded), [table], "{source}");
    }
    for fine in [
        r#""INSERT INTO attempts (id) VALUES (1) ON CONFLICT DO NOTHING""#,
        r#""INSERT OR IGNORE INTO temp.{table} VALUES (?1)""#,
        r#""INSERT OR REPLACE INTO people (id) VALUES (?1)""#,
        "// INSERT OR REPLACE 会绕开触发器",
        "text.replace(into, attempts)",
    ] {
        assert!(wrong(fine, &guarded).is_empty(), "{fine}");
    }
}
