//! 换格式：原有的行一条不少，新的列算得对，新的账只能加。

use std::{
    fs,
    path::{Path, PathBuf},
};

use ai7_store::migrate::{self, BOOK, Format, LIBRARY, Target};
use rusqlite::{
    Connection,
    types::{FromSql, Value},
};

use super::{
    rows,
    tables::{before_stage_three, dump, tables},
};
use crate::restore::{BOOKS, Machine, shelf};

/// R1 结束时的两种库。
const OLD_LIBRARY: Format = Format {
    migrations: LIBRARY.migrations.split_at(5).0,
    ..LIBRARY
};
const OLD_BOOK: Format = Format {
    migrations: BOOK.migrations.split_at(8).0,
    ..BOOK
};

fn open(dir: &Path, format: &Format) -> Connection {
    let target = Target {
        path: &dir.join("one.sqlite"),
        copies: &dir.join("copies"),
        low_water: 0,
    };
    migrate::open(&target, format, Some("号"), &mut |_| {}).unwrap()
}

fn upgraded(old: &Format, new: &Format, rows: &str) -> Connection {
    assert_eq!(old.latest(), old.migrations.last().unwrap().0);
    let dir = ai7_tests::new_data_dir();
    let before = open(&dir, old);
    before.execute_batch(rows).unwrap();
    before.close().unwrap();
    open(&dir, new)
}

fn one<T: FromSql>(connection: &Connection, sql: &str) -> T {
    connection
        .query_row(sql, [], |row| row.get(0))
        .unwrap_or_else(|error| panic!("{error}\n{sql}"))
}

const LIST: &str = "SELECT group_concat(id, '') FROM
    (SELECT id FROM books WHERE state = 'ready' ORDER BY title_key, title, id)";

#[test]
fn old_titles_get_their_place_and_new_ones_keep_it() {
    let library = upgraded(
        &OLD_LIBRARY,
        &LIBRARY,
        "INSERT INTO books (id, manuscript, title, state) VALUES
             ('丙', '1', '彷徨', 'ready'), ('甲', '2', 'Zero', 'ready'), ('乙', '3', '呐喊', 'ready')",
    );
    assert_eq!(one::<String>(&library, LIST), "甲乙丙");
    let rev = "SELECT hex(rev) FROM books WHERE id = '丙'";
    let before: String = one(&library, rev);
    // 不给键也不会漏，改名跟着变；键不是内容，改它不算一版。
    library
        .execute_batch(
            "INSERT INTO books (id, manuscript, title, state) VALUES ('丁', '4', '狂人日记', 'ready');
             UPDATE books SET title = '野草' WHERE id = '乙';",
        )
        .unwrap();
    assert_eq!(one::<String>(&library, LIST), "甲丁丙乙");
    assert_eq!(one::<String>(&library, rev), before);
    let steps = "SELECT count(*) FROM record_history WHERE record = '丁'";
    assert_eq!(one::<i64>(&library, steps), 1);
}

/// 升级上来的书没有数过第几稿，是空的，不编一个数。它不是书目的内容，记下时书目不算改过。
#[test]
fn an_upgraded_book_has_no_round_until_it_is_counted() {
    let library = upgraded(
        &OLD_LIBRARY,
        &LIBRARY,
        "INSERT INTO books (id, manuscript, title, state, characters, paragraphs, counted_at)
             VALUES ('甲', '1', '呐喊', 'ready', 9, 2, 1)",
    );
    let round = "SELECT round FROM books";
    assert_eq!(one::<Option<u32>>(&library, round), None);
    let known = "SELECT hex(rev) || characters FROM books";
    let before: String = one(&library, known);
    library.execute_batch("UPDATE books SET round = 2").unwrap();
    assert_eq!(one::<Option<u32>>(&library, round), Some(2));
    assert_eq!(one::<String>(&library, known), before);
}

#[test]
fn a_renamed_person_is_found_under_the_old_name() {
    let library = open(&ai7_tests::new_data_dir(), &LIBRARY);
    library
        .execute_batch(
            "INSERT INTO people (id, name) VALUES ('人', '周樟寿');
             UPDATE people SET name = '周树人'; UPDATE people SET note = '又改了别的';
             UPDATE people SET name = '周樟寿'; UPDATE people SET name = '鲁迅';",
        )
        .unwrap();
    let names = "SELECT group_concat(name) FROM
        (SELECT name FROM person_former_names WHERE person = '人' ORDER BY name)";
    assert_eq!(one::<String>(&library, names), "周树人,周樟寿");
    library.execute_batch("DELETE FROM people").unwrap();
    let left = "SELECT count(*) FROM person_former_names";
    assert_eq!(one::<i64>(&library, left), 0);
}

const MARK: &str = "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end,
    quote, source) VALUES";

#[test]
fn an_old_book_keeps_every_row() {
    let book = upgraded(
        &OLD_BOOK,
        &BOOK,
        &format!(
            r#"INSERT INTO manuscripts (id, book) VALUES ('稿', '书');
            INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
                VALUES ('版一', '稿', 'milestone', '一', 0, 0), ('版二', '稿', 'milestone', '二', 0, 0);
            INSERT INTO final_versions (id, version, at) VALUES ('定一', '版一', 5), ('定二', '版二', 3);
            {MARK} ('标一', '稿', 'highlight', '段', 0, 1, '字',
                    '{{"from":"editor","legacy":{{"group":{{"id":"旧组"}}}}}}'),
                   ('标二', '稿', 'highlight', '段', 0, 1, '字', '{{"from":"model","unreviewed":true}}');
            INSERT INTO edits (id, manuscript, text_version) VALUES ('改', '稿', 1);
            INSERT INTO edit_steps (edit, step, kind, paragraph) VALUES (1, 1, 'text', '段');
            INSERT INTO exports (id, manuscript) VALUES ('出', '稿');
            INSERT INTO export_entries (export, place, mark, paragraph, comment_number, short_code,
                quote, before, after) VALUES ('出', 1, '标一', '段', 7, '〔7〕', '字', '前', '后');"#
        ),
    );
    let kept: String = one(
        &book,
        "SELECT mark || comment_number || short_code || quote || before || after || (para_id IS NULL)
         FROM export_entries WHERE export = '出'",
    );
    assert_eq!(kept, "标一7〔7〕字前后1");
    let marks: String = one(
        &book,
        "SELECT group_concat(origin || unreviewed || coalesce(bundle, '-'), ' ') FROM marks",
    );
    assert_eq!(marks, "editor0旧组 model1-");
    let current: String = one(
        &book,
        "SELECT id FROM final_versions AS f
         WHERE NOT EXISTS (SELECT 1 FROM final_versions WHERE replaces = f.id)",
    );
    assert_eq!(current, "定二", "看谁换掉了谁，不看钟点");
    assert_eq!(one::<i64>(&book, "SELECT count(*) FROM edit_steps"), 1);
    assert_eq!(one::<String>(&book, "SELECT kind FROM edits"), "type");
}

/// 旧库里存过的版本，升级以后是没有记过标记，不是“当时没有标记”；别的一样不变。
#[test]
fn versions_saved_before_have_no_record_of_marks() {
    let marks = BOOK.migrations.iter().position(|one| one.0 == 20).unwrap();
    let before = Format {
        migrations: &BOOK.migrations[..marks],
        ..BOOK
    };
    let book = upgraded(
        &before,
        &BOOK,
        "INSERT INTO manuscripts (id, book) VALUES ('稿', '书');
         INSERT INTO chapter_lists (hash, paragraphs) VALUES (x'01', 0);
         INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
             VALUES ('版', '稿', 'milestone', '一', 0, 0);
         INSERT INTO version_chapters (version, place, chapter, list) VALUES ('版', 1, '章', x'01');",
    );
    let kept = "SELECT version || place || chapter || hex(list) || (marks IS NULL)
                FROM version_chapters";
    assert_eq!(one::<String>(&book, kept), "版1章011");
}

/// 标记的来源写坏了，也不让整个库的标记都列不出来。
#[test]
fn a_mark_with_a_broken_source_is_still_a_row() {
    let book = open(&ai7_tests::new_data_dir(), &BOOK);
    book.execute_batch(&format!(
        "INSERT INTO manuscripts (id, book) VALUES ('稿', '书');
         {MARK} ('标', '稿', 'highlight', '段', 0, 1, '字', '不是 JSON');"
    ))
    .unwrap();
    let row = "SELECT (origin IS NULL) + (bundle IS NULL) + (unreviewed = 0) FROM marks";
    assert_eq!(one::<i64>(&book, row), 3);
    migrate::check(&book).unwrap();
}

#[test]
fn an_edit_made_by_hand_is_in_the_ledger_and_the_ledger_only_grows() {
    let book = open(&ai7_tests::new_data_dir(), &BOOK);
    let entry = "INSERT INTO export_entries (export, place, mark, reply, paragraph, quote, before,
                     after, removed, inserted) VALUES";
    book.execute_batch(&format!(
        "INSERT INTO manuscripts (id, book) VALUES ('稿', '书');
         INSERT INTO exports (id, manuscript, number) VALUES ('一', '稿', '同号'), ('二', '稿', '同号');
         {entry} ('一', 1, NULL, NULL, '段', '', '', '', '表', '怀表');"
    ))
    .unwrap();
    for refused in [
        // 什么也没说的一行，和没有标记的回复。
        format!("{entry} ('一', 2, NULL, NULL, '段', '', '', '', NULL, NULL)"),
        format!("{entry} ('一', 2, NULL, '复', '段', '', '', '', '甲', '乙')"),
        "UPDATE export_entries SET quote = '改'".into(),
        "DELETE FROM export_entries".into(),
    ] {
        assert!(book.execute_batch(&refused).is_err(), "{refused}");
    }
}

/// 一次恢复只能返回一次；账不能改。
#[test]
fn a_restore_is_returned_from_once() {
    let book = open(&ai7_tests::new_data_dir(), &BOOK);
    let add = "INSERT INTO restores (id, manuscript, kind, target, kept, returns, text_version,
                   marks_version, last_decision) VALUES";
    book.execute_batch(&format!(
        "INSERT INTO manuscripts (id, book) VALUES ('稿', '书');
         {add} ('复一', '稿', 'restore', '版', '前', NULL, 1, 1, 0);
         {add} ('回一', '稿', 'return', '前', '后', '复一', 2, 2, 0);
         INSERT INTO restore_marks VALUES ('复一', '标', 'reopened', '{{}}', '{{}}');"
    ))
    .unwrap();
    for refused in [
        format!("{add} ('回二', '稿', 'return', '前', '后', '复一', 3, 3, 0)"),
        format!("{add} ('回三', '稿', 'return', '前', '后', NULL, 3, 3, 0)"),
        "UPDATE restore_marks SET after = '1'".into(),
        "DELETE FROM restores".into(),
    ] {
        assert!(book.execute_batch(&refused).is_err(), "{refused}");
    }
}

/// 把 `source` 里的内容照第三阶段以前的格式装一份，放在 `one.sqlite`。
pub fn older(source: &Path, format: &Format) -> (PathBuf, Connection) {
    in_format(source, &before_stage_three(format))
}

/// 把 `source` 里的内容照 `format` 装一份，放在 `one.sqlite`。
fn in_format(source: &Path, format: &Format) -> (PathBuf, Connection) {
    let dir = ai7_tests::new_data_dir();
    let old = open(&dir, format);
    let triggers = "SELECT 'DROP TRIGGER \"' || name || '\"', sql FROM main.sqlite_schema
                    WHERE type = 'trigger'";
    let triggers: Vec<(String, String)> = old
        .prepare(triggers)
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    old.execute("ATTACH DATABASE ?1 AS now", [source.to_str().unwrap()])
        .unwrap();
    old.execute_batch("PRAGMA foreign_keys = OFF; BEGIN")
        .unwrap();
    for (drop, _) in &triggers {
        old.execute_batch(drop).unwrap();
    }
    for table in &tables(&old) {
        let columns: String = one(
            &old,
            &format!(
                "SELECT group_concat(name) FROM pragma_table_xinfo('{table}', 'main') WHERE hidden = 0"
            ),
        );
        old.execute_batch(&format!(
            "DELETE FROM main.{table};
             INSERT INTO main.{table} ({columns}) SELECT {columns} FROM now.{table}"
        ))
        .unwrap();
    }
    for (_, create) in &triggers {
        old.execute_batch(create).unwrap();
    }
    old.execute_batch("COMMIT; DETACH now").unwrap();
    (dir, old)
}

/// 第四阶段的脚本从 31 号起。这是 R3 的库：本社库到 30 号，书库到 27 号。
fn before_stage_four(format: &Format) -> Format {
    let old = format.migrations.partition_point(|one| one.0 <= 30);
    Format {
        kind: format.kind,
        application_id: format.application_id,
        migrations: &format.migrations[..old],
    }
}

/// 照 `before` 的格式装一份再升上来：原有的表一行不变，新表都空着，样子和从头新建的一样，旁边留着升级以前的一份。
fn upgrading_leaves_everything(source: &Path, before: &Format, format: &Format) {
    let (dir, old) = in_format(source, before);
    let kept = tables(&old);
    // 升级时自己记一笔留过副本，不算内容。
    let contents = |connection: &Connection| -> Vec<_> {
        let kept = kept.iter().filter(|table| *table != "copy_points");
        kept.map(|table| (table.clone(), dump(connection, table)))
            .collect()
    };
    let was = contents(&old);
    old.close().unwrap();

    let new = open(&dir, format);
    if format.kind == BOOK.kind {
        assert_eq!(
            one::<i64>(&new, "SELECT count(*) FROM archive_corrections"),
            0
        );
    }
    for ((table, was), (_, now)) in was.iter().zip(contents(&new)) {
        // 旧表上新加的列，原有的行都空着。
        let columns = was.first().map_or(0, Vec::len);
        let same = was.len() == now.len()
            && was.iter().zip(&now).all(|(was, now)| {
                now[..columns] == was[..] && now[columns..].iter().all(|new| *new == Value::Null)
            });
        assert!(same, "{} 的 {table} 变了", source.display());
    }
    let copies: Vec<_> = fs::read_dir(dir.join("copies"))
        .unwrap()
        .map(|copy| copy.unwrap().path())
        .collect();
    assert_eq!(copies.len(), 1, "升级以前的留一份");
    let copy = Connection::open(&copies[0]).unwrap();
    let version = "SELECT user_version FROM pragma_user_version";
    assert_eq!(one::<u32>(&copy, version), before.latest());
    assert!(contents(&copy) == was, "留的那一份不是原来的");
    for table in tables(&new).iter().filter(|table| !kept.contains(table)) {
        assert!(dump(&new, table).is_empty(), "{table} 不是空的");
    }
    migrate::check(&new).unwrap();
    let shape =
        "SELECT group_concat(sql, x'0A') FROM (SELECT sql FROM sqlite_schema ORDER BY type, name)";
    let fresh = open(&ai7_tests::new_data_dir(), format);
    assert_eq!(one::<String>(&new, shape), one::<String>(&fresh, shape));
}

/// 一个数据目录里的本社库和每一本书，从 `before` 的格式升上来。返回升了几本。
fn a_whole_folder(dir: &Path, before: fn(&Format) -> Format) -> usize {
    upgrading_leaves_everything(&dir.join("library.sqlite"), &before(&LIBRARY), &LIBRARY);
    let books = fs::read_dir(dir.join("books")).unwrap();
    books
        .map(|book| book.unwrap().path())
        .filter(|path| path.extension().is_some_and(|end| end == "sqlite"))
        .map(|path| upgrading_leaves_everything(&path, &before(&BOOK), &BOOK))
        .count()
}

/// 空的库、有几本书的、从 0.8.2 导来的，从第三阶段以前的格式、从 R3 的格式升上来，都不丢不改。
#[test]
fn upgrading_only_adds_tables() {
    for format in [&LIBRARY, &BOOK] {
        for before in [before_stage_three, before_stage_four] {
            let dir = ai7_tests::new_data_dir();
            open(&dir, format).close().unwrap();
            upgrading_leaves_everything(&dir.join("one.sqlite"), &before(format), format);
        }
    }

    let mut machine = Machine::with_two_books();
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '改过一次。' WHERE id = '段0-0';
         DELETE FROM paragraphs WHERE id = '段0-1';
         INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end, quote, body)
             VALUES ('标0', '稿0', 'note', '段0-2', 0, 1, '第', '便签')",
    );
    // R3 的各表也有内容，正做到一半。
    machine.edit(0, &rows::book(0, "自拟"));
    machine.catalog(&rows::library("自拟"));
    machine.catalog(&rows::listed(0, BOOKS[0], "自拟"));
    machine.close();
    assert_eq!(a_whole_folder(&machine.dir, before_stage_three), 2);
    assert_eq!(a_whole_folder(&machine.dir, before_stage_four), 2);

    let (old, dir) = (ai7_tests::new_data_dir(), ai7_tests::new_data_dir());
    let archive = fs::File::open(ai7_tests::fixture("legacy/0.8.2.zip")).unwrap();
    zip::ZipArchive::new(archive)
        .unwrap()
        .extract(&old)
        .unwrap();
    let imported = shelf(&dir, None);
    ai7_legacy_import::core::import(&imported, &old).unwrap();
    drop(imported);
    for before in [before_stage_three, before_stage_four] {
        assert!(a_whole_folder(&dir, before) > 0);
    }
}

/// R3 的库升上来，接着就能放资料、查得到，正在做的任务也还接得下去。
#[test]
fn work_goes_on_in_an_upgraded_book() {
    let mut machine = Machine::with_two_books();
    machine.edit(0, &rows::book(0, "自拟"));
    machine.close();
    let source = machine.dir.join(format!("books/{}.sqlite", BOOKS[0]));
    let (dir, old) = in_format(&source, &before_stage_four(&BOOK));
    old.close().unwrap();
    let new = open(&dir, &BOOK);
    new.execute_batch(
        "INSERT INTO materials (id, layer, use_state, title, kind) VALUES ('新', 'book', 'in_use', '自拟', 'text');
         INSERT INTO material_chunks (id, material, place, text, words, digest)
             VALUES ('新块', '新', 0, '王冕', '王 冕', x'01');
         INSERT INTO claim_verdicts (id, key, verdict, body, volatility, checked_day, task)
             VALUES ('结论', '说法键0', 'confirmed', '{}', 'stable', 1, '任务0');
         INSERT INTO conversations (id, title) VALUES ('对话', '自拟');
         INSERT INTO documents (id, kind, channel, conversation) VALUES ('新文档', 'press', 'external', '对话');
         INSERT INTO archive_corrections (id, finding, conflict, reason)
             VALUES ('升后更正', '发现0', '冲突0', '这是同一个人的旧称');
         INSERT INTO archive_corrections (id, finding, conflict, reason, revokes)
             VALUES ('升后撤回', '发现0', '冲突0', '', '升后更正');",
    )
    .unwrap();
    let found = "SELECT count(*) FROM material_index WHERE material_index MATCH '\"王 冕\"'";
    assert_eq!(one::<i64>(&new, found), 1);
    assert_eq!(
        one::<i64>(&new, "SELECT count(*) FROM archive_corrections"),
        2
    );
    assert!(
        new.execute_batch("UPDATE archive_corrections SET reason = '改'")
            .is_err()
    );
    assert!(
        new.execute_batch("DELETE FROM archive_corrections")
            .is_err()
    );
    let refused = "INSERT INTO attempts (id, send_key, number, step, process, stage, route, sent)
         VALUES ('再发', '键收到0', 2, '任务0/check-1/read/1', '进程', 'registered', '{}', '[]')";
    assert!(new.execute_batch(refused).is_err());
    migrate::check(&new).unwrap();
}
