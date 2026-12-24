use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
};

use rusqlite::Connection;

use super::{open, samples, samples::table_names, unpack};

#[derive(Clone)]
struct Row {
    table: String,
    versions: String,
    action: String,
    stage: String,
    which: String,
    key: String,
    parents: String,
    status: String,
}

/// 一张旧表的主键和外键，写法和 tables.tsv 相同。
#[derive(Clone, PartialEq)]
struct Shape {
    key: String,
    parents: String,
}

type Libraries = BTreeMap<String, BTreeMap<String, Shape>>;

fn document(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../docs/0.9/legacy-map");
    fs::read_to_string(path.join(name)).unwrap()
}

fn rows() -> Vec<Row> {
    let text = document("tables.tsv");
    let mut lines = text.lines();
    assert_eq!(
        lines.next().unwrap(),
        "旧表\t出现的版本\t功能域\t去向\t阶段\t取哪些行\t新对象或原因\t旧编号\t作用域\t上级表\t说明\t状态"
    );
    lines
        .map(|line| {
            let cells: Vec<_> = line.split('\t').map(str::to_owned).collect();
            assert!(
                cells.len() == 12 && cells.iter().all(|cell| !cell.is_empty()),
                "{line}"
            );
            Row {
                table: cells[0].clone(),
                versions: cells[1].clone(),
                action: cells[3].clone(),
                stage: cells[4].clone(),
                which: cells[5].clone(),
                key: cells[7].clone(),
                parents: cells[9].clone(),
                status: cells[11].clone(),
            }
        })
        .collect()
}

/// 去向表和库结构对不上的地方。
fn problems(rows: &[Row], libraries: &Libraries) -> Vec<String> {
    let mut found = vec![];
    let readme = document("README.md");
    let listed: BTreeSet<_> = rows.iter().map(|row| row.table.as_str()).collect();
    for table in &listed {
        if !libraries.values().any(|tables| tables.contains_key(*table)) {
            found.push(format!("去向表多了一张表：{table}"));
        }
    }
    let real: BTreeSet<_> = libraries.values().flat_map(BTreeMap::keys).collect();
    for table in real.iter().filter(|table| !listed.contains(table.as_str())) {
        found.push(format!("去向表少了一张表：{table}"));
    }
    for row in rows.iter().filter(|row| real.contains(&row.table)) {
        let table = &row.table;
        let versions = versions(table, libraries);
        if row.versions != versions {
            found.push(format!("{table}：出现的版本应当是 {versions}"));
        }
        // 各代的主键和外键没有变过，不然一行写不下。
        for shape in libraries.values().filter_map(|tables| tables.get(table)) {
            if row.key != shape.key {
                found.push(format!("{table}：旧编号应当是 {}", shape.key));
                break;
            }
            if row.parents != shape.parents {
                found.push(format!("{table}：上级表应当是 {}", shape.parents));
                break;
            }
        }
        let staged = matches!(row.stage.as_str(), "core" | "reports" | "rest");
        let taken = matches!(row.action.as_str(), "导入" | "并入" | "摘取");
        let kept = matches!(row.action.as_str(), "重建" | "留原件") && row.stage == "-";
        if !(staged && taken || kept) {
            found.push(format!(
                "{table}：去向 {} 不能配阶段 {}",
                row.action, row.stage
            ));
        }
        match row.status.split_once(':') {
            None if row.status == "已定" => {}
            Some(("设计提议", _)) => {}
            Some(("提议", number)) if readme.contains(&format!("| {number} |")) => {}
            Some(("提议", number)) => {
                found.push(format!("{table}：说明里没有这条提议：{number}"));
            }
            _ => found.push(format!("{table}：不认识的状态 {}", row.status)),
        }
    }
    found
}

fn versions(table: &str, libraries: &Libraries) -> String {
    let all: Vec<_> = libraries.keys().collect();
    let have: Vec<_> = libraries
        .iter()
        .filter(|(_, tables)| tables.contains_key(table))
        .map(|(version, _)| version)
        .collect();
    if have == all {
        "全部".to_owned()
    } else if all.ends_with(&have) {
        format!("{} 起", have[0])
    } else {
        format!("到 {}", have[have.len() - 1])
    }
}

/// 每一行旧数据应当恰好有一个去向；“摘取”只取字段，不算去向。
fn uneven(rows: &[Row], db: &Connection) -> Vec<String> {
    let present = table_names(db);
    let mut sums: BTreeMap<&str, i64> = BTreeMap::new();
    for row in rows
        .iter()
        .filter(|row| row.action != "摘取" && present.contains(&row.table))
    {
        *sums.entry(&row.table).or_default() += count(row, db);
    }
    let mut found = vec![];
    for (table, sum) in sums {
        let all: i64 = db
            .query_row(
                &format!("SELECT count(*) FROM main.\"{table}\""),
                [],
                |row| row.get(0),
            )
            .unwrap();
        if all != sum {
            found.push(format!("{table}：库里 {all} 行，去向加起来 {sum} 行"));
        }
    }
    found
}

fn shape(db: &Connection, table: &str) -> Shape {
    let list = |sql: &str| -> Vec<String> {
        db.prepare(sql)
            .unwrap()
            .query_map([table], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    };
    let text = |values: Vec<String>, between: &str| {
        if values.is_empty() {
            "-".to_owned()
        } else {
            values.join(between)
        }
    };
    Shape {
        key: text(
            list("SELECT name FROM pragma_table_info(?1) WHERE pk > 0 ORDER BY pk"),
            "、",
        ),
        parents: text(
            list(
                "SELECT DISTINCT group_concat(\"from\", '、' ORDER BY seq) || ' → ' || \"table\" AS link
                 FROM pragma_foreign_key_list(?1) GROUP BY id ORDER BY link",
            ),
            "；",
        ),
    }
}

fn libraries() -> Libraries {
    samples()
        .iter()
        .filter(|sample| !sample["archive"].as_str().unwrap().contains("interrupted"))
        .map(|sample| {
            let folder = ai7_tests::new_data_dir();
            unpack(sample, &folder);
            let db = open(&folder);
            let shapes = table_names(&db)
                .into_iter()
                .map(|table| {
                    let shape = shape(&db, &table);
                    (table, shape)
                })
                .collect();
            (sample["version"].as_str().unwrap().to_owned(), shapes)
        })
        .collect()
}

#[test]
fn every_old_table_has_a_destination() {
    let libraries = libraries();
    let rows = rows();
    assert_eq!(problems(&rows, &libraries), Vec::<String>::new());
    let tables: BTreeSet<_> = libraries.values().flat_map(BTreeMap::keys).collect();
    assert_eq!(tables.len(), 318);

    // 下面逐样弄坏，都要查得出来。
    let without: Vec<_> = rows
        .iter()
        .filter(|row| row.table != "editorial_marks")
        .cloned()
        .collect();
    assert_eq!(
        problems(&without, &libraries),
        ["去向表少了一张表：editorial_marks"]
    );

    let changed = |change: fn(&mut Row)| {
        let mut rows = rows.clone();
        change(rows.iter_mut().find(|row| row.table == "series").unwrap());
        problems(&rows, &libraries)
    };
    assert_eq!(
        changed(|row| row.table = "no_such_table".into()),
        [
            "去向表多了一张表：no_such_table",
            "去向表少了一张表：series"
        ]
    );
    assert_eq!(
        changed(|row| row.versions = "0.7.9 起".into()),
        ["series：出现的版本应当是 全部"]
    );
    assert_eq!(
        changed(|row| row.key = "book_id".into()),
        ["series：旧编号应当是 series_id"]
    );
    assert_eq!(
        changed(|row| row.parents = "book_id → books".into()),
        ["series：上级表应当是 -"]
    );
    assert_eq!(
        changed(|row| row.stage = "-".into()),
        ["series：去向 导入 不能配阶段 -"]
    );
    assert_eq!(
        changed(|row| row.status = "提议:P99".into()),
        ["series：说明里没有这条提议：P99"]
    );
}

#[test]
fn every_old_row_goes_to_exactly_one_place() {
    let expected: Vec<Vec<String>> = document("expected.tsv")
        .lines()
        .map(|line| line.split('\t').map(str::to_owned).collect())
        .collect();
    let rows = rows();
    assert_eq!(expected.len(), rows.len() + 1);
    for (column, sample) in samples().iter().enumerate() {
        let folder = ai7_tests::new_data_dir();
        unpack(sample, &folder);
        let db = open(&folder);
        db.execute_batch(&document("views.sql")).unwrap();
        assert_eq!(uneven(&rows, &db), Vec::<String>::new());

        let archive = sample["archive"].as_str().unwrap();
        assert_eq!(expected[0][column + 3], archive.trim_end_matches(".zip"));
        let tables = table_names(&db);
        for (row, told) in rows.iter().zip(&expected[1..]) {
            let count = if tables.contains(&row.table) {
                count(row, &db).to_string()
            } else {
                "-".to_owned()
            };
            assert_eq!(
                [&row.table, &row.action, &row.stage, &count],
                [&told[0], &told[1], &told[2], &told[column + 3]],
                "{archive}"
            );
        }
        if archive == "0.8.2.zip" {
            assert_finds_uneven_rows(&rows, &db);
        }
    }
}

fn assert_finds_uneven_rows(rows: &[Row], db: &Connection) {
    let one = |table: &str, change: fn(&mut Vec<Row>)| {
        let mut some: Vec<_> = rows
            .iter()
            .filter(|row| row.table == table)
            .cloned()
            .collect();
        change(&mut some);
        uneven(&some, db)
    };
    // 漏掉文档那一份正文。
    assert_eq!(
        one("manuscripts", |rows| rows.retain(|row| row.stage == "core")),
        ["manuscripts：库里 9 行，去向加起来 4 行"]
    );
    // 条件写宽了，同一行去两个地方。
    assert_eq!(
        one("standard_tables", |rows| rows[0].which = "全部".into()),
        ["standard_tables：库里 5 行，去向加起来 9 行"]
    );
}

fn count(row: &Row, db: &Connection) -> i64 {
    let filter = if row.which == "全部" {
        String::new()
    } else {
        format!(" WHERE {}", row.which)
    };
    db.query_row(
        &format!("SELECT count(*) FROM main.\"{}\"{filter}", row.table),
        [],
        |row| row.get(0),
    )
    .unwrap()
}
