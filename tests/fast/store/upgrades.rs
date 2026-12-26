//! 从 R1 的格式换到 R2 的：原有的行一条不少，新的列算得对，新的账只能加。

use std::path::Path;

use ai7_store::migrate::{self, BOOK, Format, LIBRARY, Target};
use rusqlite::{Connection, types::FromSql};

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
