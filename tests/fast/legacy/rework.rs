//! 独立复核找出来的几处（T-105 返工）：每一条一个测试。

use std::{fs, path::Path, sync::Arc};

use ai7_legacy_import::core::{Report, Step, import, import_with, preview};
use ai7_marks::{Filter, State};
use ai7_protocol::ids::{BookId, ManuscriptId, MarkId};
use ai7_store::{queue::DataDir, shelf::Shelf};
use rusqlite::Connection;

use super::{
    import::{Shelved, files, old_folder},
    open,
};

/// 改旧库以前先把它那些“只许追加”的触发器去掉。
fn tamper(folder: &Path, sql: &str) {
    let db = open(folder);
    let triggers: Vec<String> = db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger'")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    db.execute_batch("PRAGMA ignore_check_constraints = ON; PRAGMA foreign_keys = OFF")
        .unwrap();
    for trigger in triggers {
        db.execute_batch(&format!("DROP TRIGGER \"{trigger}\""))
            .unwrap();
    }
    db.execute_batch(sql).unwrap();
}

fn imported(folder: &Path) -> (Shelved, Report) {
    let new = Shelved::new();
    let report = import(&new.shelf, folder).unwrap();
    (new, report)
}

fn text(db: &Connection, sql: &str) -> Vec<String> {
    db.prepare(sql)
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

/// 每本书里查同一句，合起来。
fn everywhere(new: &Shelved, sql: &str) -> Vec<String> {
    let mut found: Vec<String> = new
        .books()
        .iter()
        .flat_map(|(book, ..)| new.book(*book, |db| text(db, sql)))
        .collect();
    found.sort();
    found
}

fn whose(new: &Shelved, mark: &str) -> (BookId, ManuscriptId) {
    new.books()
        .into_iter()
        .find(|(book, ..)| {
            new.book(*book, |db| {
                !text(db, &format!("SELECT id FROM marks WHERE id = '{mark}'")).is_empty()
            })
        })
        .map(|(book, manuscript, _)| (book, manuscript))
        .expect("标记在某一本书里")
}

fn note(report: &Report, part: &str) -> u64 {
    report
        .notes
        .iter()
        .find(|(note, _)| note.contains(part))
        .map_or(0, |(_, count)| *count)
}

#[test]
fn a_suggestion_accepted_but_never_written_comes_over_as_open() {
    let folder = old_folder("0.8.2");
    let pending = text(
        &open(&folder),
        "SELECT k.mark_id FROM editorial_marks k JOIN proposal_change_items i USING (mark_id)
         WHERE k.status = 'open' AND (SELECT disposition FROM proposal_item_decisions d
             WHERE d.item_id = i.item_id ORDER BY ordinal DESC LIMIT 1)
             IN ('accepted', 'accepted-with-edit')",
    );
    assert_eq!(pending.len(), 2);
    let (new, report) = imported(&folder);
    assert_eq!(note(&report, "还没写进稿件"), 2);
    for mark in pending {
        let (book, _) = whose(&new, &mark);
        new.book(book, |db| {
            let found = ai7_marks::get(db, mark.parse().unwrap()).unwrap();
            assert_eq!(found.state, State::Open, "{mark}");
            let kept = text(
                db,
                &format!(
                    "SELECT json_extract(source, '$.legacy.pending.disposition') FROM marks
                     WHERE id = '{mark}'"
                ),
            );
            assert!(kept[0].starts_with("accepted"));
            assert!(
                text(
                    db,
                    &format!(
                        "SELECT id FROM mark_decisions WHERE mark = '{mark}'
                         AND (applied IS NOT NULL OR decision = 'accepted')"
                    )
                )
                .is_empty()
            );
        });
    }
}

#[test]
fn every_suggestion_keeps_the_text_it_was_made_on() {
    let folder = old_folder("0.8.2");
    // 一条编辑就地改的：原文只在那张表里。
    let inline = text(
        &open(&folder),
        "SELECT mark_id FROM editorial_marks WHERE status = 'open' AND kind = 'change-suggestion'
         ORDER BY mark_id LIMIT 1",
    )
    .remove(0);
    tamper(
        &folder,
        &format!(
            "INSERT INTO editor_inline_revision_marks
             VALUES ('{inline}', 's', 0, 1, '就地改以前的字', '改以后', 1)"
        ),
    );
    let applied: Vec<(String, String)> = open(&folder)
        .prepare(
            "SELECT k.mark_id, i.current_text FROM editorial_marks k
             JOIN proposal_change_items i USING (mark_id) WHERE k.status = 'applied'",
        )
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(applied.len(), 2);
    let (new, report) = imported(&folder);
    let before = |mark: &str| -> Option<String> {
        let id: MarkId = mark.parse().unwrap();
        new.book(whose(&new, mark).0, |db| ai7_marks::before(db, id).unwrap())
    };
    for (mark, old) in applied {
        assert_eq!(before(&mark), Some(old), "{mark}");
    }
    assert_eq!(before(&inline).as_deref(), Some("就地改以前的字"));
    let merged = report
        .category("editor_inline_revision_marks", "core")
        .unwrap();
    assert_eq!(merged.merged, 1);
}

/// 一个编号只指一种东西：来历和删除记录按编号认。
#[test]
fn no_identifier_names_two_kinds_of_record() {
    let (new, _) = imported(&old_folder("0.8.2"));
    let sql = "SELECT DISTINCT record || ' ' || kind FROM record_history";
    let mut all = new.library(|db| text(db, sql));
    all.extend(everywhere(&new, sql));
    all.sort();
    all.dedup();
    let mut records: Vec<&str> = all
        .iter()
        .map(|line| line.split(' ').next().unwrap())
        .collect();
    let count = records.len();
    records.dedup();
    assert_eq!(records.len(), count, "{all:#?}");
}

#[test]
fn one_unreadable_review_record_stops_nothing() {
    let folder = old_folder("0.8.2");
    tamper(
        &folder,
        "UPDATE review_runs SET canonical_json = '{' WHERE ordinal =
             (SELECT max(ordinal) FROM review_runs)",
    );
    let (new, report) = imported(&folder);
    assert_eq!(new.books().len(), 4);
    assert!(note(&report, "审阅记录读不出来") > 0);
}

#[test]
fn a_second_library_changes_nothing_the_editor_changed() {
    let (new, _) = imported(&old_folder("0.8.2"));
    new.shelf
        .library()
        .run(|write| {
            write
                .execute_batch(
                    "UPDATE word_lists SET enabled = 1, name = '编辑在新版改过'
                     WHERE builtin IS NOT NULL;
                     UPDATE rules SET enabled = 0;",
                )
                .map_err(ai7_store::not_written)
        })
        .unwrap();
    let state = || {
        new.library(|db| {
            (
                text(
                    db,
                    "SELECT id || name || enabled || coalesce(current, '') FROM word_lists
                     WHERE builtin IS NOT NULL ORDER BY id",
                ),
                text(db, "SELECT id || enabled FROM rules ORDER BY id"),
            )
        })
    };
    let before = state();
    assert!(!before.0.is_empty() && !before.1.is_empty());
    // 另一个旧库：同样的内置字表和偏好，库号不同。
    let other = old_folder("0.8.1");
    tamper(
        &other,
        "UPDATE service_lifetimes SET lifetime_id =
             '11111111-1111-4111-8111-' || substr(lifetime_id, 25)",
    );
    let report = import(&new.shelf, &other).unwrap();
    assert_eq!(state(), before);
    let builtin = report
        .categories
        .iter()
        .find(|one| one.table == "standard_tables" && one.action == "并入")
        .unwrap();
    assert!(
        builtin.kept.keys().any(|why| why.contains("保持原样")),
        "{builtin:?}"
    );
}

/// 磁盘写满不是“这一条记录读不出来”：要么全导进去，要么中止并说是磁盘。
#[test]
fn a_full_disk_stops_the_import_instead_of_dropping_records() {
    let folder = old_folder("0.8.2");
    let (_, whole) = imported(&folder);
    let mut refused = 0;
    for extra in (0..48).step_by(3) {
        let new = Shelved::new();
        new.shelf
            .library()
            .run(move |write| {
                let pages: i64 = write
                    .query_row("PRAGMA page_count", [], |row| row.get(0))
                    .map_err(ai7_store::unreadable)?;
                write
                    .query_row(
                        &format!("PRAGMA max_page_count = {}", pages + extra),
                        [],
                        |_| Ok(()),
                    )
                    .map_err(ai7_store::unreadable)
            })
            .unwrap();
        match import(&new.shelf, &folder) {
            Ok(report) => assert_eq!(report.categories, whole.categories, "{extra}"),
            Err(error) => {
                assert_eq!(error.code, "LEGACY_DISK_LOW", "{extra}: {error:?}");
                refused += 1;
            }
        }
    }
    assert!(refused > 3, "{refused}");
}

#[test]
fn splits_and_merges_survive_being_superseded() {
    let folder = old_folder("0.8.2");
    tamper(
        &folder,
        "UPDATE manuscript_command_groups SET status = 'superseded'",
    );
    let consistent = text(
        &open(&folder),
        "SELECT l.block_id FROM manuscript_block_lineage l WHERE
             EXISTS (SELECT 1 FROM working_blocks w WHERE w.block_id = l.related_block_id)
             AND (l.relation = 'split-from') =
                 EXISTS (SELECT 1 FROM working_blocks w WHERE w.block_id = l.block_id)",
    )
    .len();
    assert!(consistent > 0);
    let (new, report) = imported(&folder);
    assert_eq!(everywhere(&new, "SELECT id FROM seams").len(), consistent);
    let lineage = report.category("manuscript_block_lineage", "core").unwrap();
    assert_eq!(lineage.merged as usize, consistent);
    assert_eq!(
        lineage.merged + lineage.kept.values().sum::<u64>(),
        lineage.total
    );
}

#[test]
fn what_the_report_says_came_over_is_in_the_new_library() {
    let folder = old_folder("0.8.2");
    let (new, report) = imported(&folder);
    let old = open(&folder);
    let count = |sql: &str| old.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap() as u64;
    let merged = |table: &str| {
        report
            .categories
            .iter()
            .find(|one| one.table == table && one.stage == "core" && one.action != "导入")
            .unwrap()
            .merged
    };
    let credits = "SELECT record || hex(rev) FROM record_history WHERE record IN
                       (SELECT id FROM book_credits) AND gone = 0";
    assert_eq!(
        new.library(|db| text(db, credits)).len() as u64,
        report
            .category("book_people_versions", "core")
            .unwrap()
            .imported
    );
    assert_eq!(
        new.library(|db| text(db, "SELECT id FROM word_lists WHERE builtin IS NOT NULL"))
            .len() as u64,
        merged("standard_tables")
    );
    // 偏好的每一行、本书的每一个术语，都是一条规则。
    let lines = "SELECT json_extract(line.value, '$.text')
         FROM house_review_preference_versions v,
             json_each(v.canonical_json, '$.lines') AS line
         WHERE NOT EXISTS (SELECT 1 FROM house_review_preference_versions later
             WHERE later.operational_scope = v.operational_scope AND later.ordinal > v.ordinal)";
    let sql = "SELECT text FROM rules";
    let mut rules = new.library(|db| text(db, sql));
    rules.extend(everywhere(&new, sql));
    for line in text(&old, lines) {
        assert!(rules.contains(&line), "{line}");
    }
    // 简报逐版逐字段。
    let briefs = everywhere(
        &new,
        "SELECT json_extract(h.content, '$.content') FROM record_history h
         JOIN briefs b ON b.id = h.record WHERE h.gone = 0",
    );
    assert_eq!(
        briefs.len() as u64,
        count("SELECT count(*) FROM book_brief_versions")
    );
    for (version, stage) in [("精编", "line-edit"), ("校样", "proof")] {
        assert!(
            briefs.iter().any(|brief| brief.contains(version)),
            "{stage}: {briefs:?}"
        );
    }
    for brief in &briefs {
        assert!(brief.contains("长篇小说") && brief.contains("方言对白照原样保留"));
        assert!(brief.contains("\"规范程度\":\"轻度规范\""), "{brief}");
        assert!(
            !brief.contains("light") && !brief.contains("line-edit"),
            "{brief}"
        );
    }
    assert_eq!(
        everywhere(
            &new,
            "SELECT json_extract(source, '$.legacy.before') FROM marks
                          WHERE kind = 'suggestion'"
        )
        .len() as u64,
        merged("proposal_change_items")
    );
}

#[test]
fn local_checks_nobody_reviewed_are_hidden_but_still_there() {
    let folder = old_folder("0.8.2");
    let wanted = text(
        &open(&folder),
        "SELECT k.mark_id FROM editorial_marks k
         WHERE k.source_origin = 'review-category'
             AND json_extract(k.basis_json, '$.source.modelLabel') = 'AI7 本地检查'
             AND k.status NOT IN ('applied', 'removed', 'converted')
             AND NOT EXISTS (SELECT 1 FROM proposal_change_items i
                 JOIN proposal_item_decisions d USING (item_id)
                 WHERE i.mark_id = k.mark_id
                     AND d.disposition IN ('accepted', 'accepted-with-edit', 'rejected')
                     AND d.ordinal = (SELECT max(ordinal) FROM proposal_item_decisions l
                                      WHERE l.item_id = i.item_id))
         ORDER BY k.mark_id",
    );
    assert!(wanted.len() > 10);
    let (new, report) = imported(&folder);
    assert_eq!(note(&report, "没经过复审"), wanted.len() as u64);
    let mut hidden = Vec::new();
    for (book, manuscript, _) in new.books() {
        let store = new.shelf.book(book);
        let mut reader = store.read().unwrap();
        let (page, _) = ai7_marks::page(&mut reader, manuscript, Filter::Unreviewed, None).unwrap();
        let (counts, _) = ai7_marks::counts(&mut reader, manuscript).unwrap();
        assert_eq!(counts.unreviewed as usize, page.items.len());
        let listed: u32 = counts.marks.iter().map(|(.., count)| count).sum();
        let all = text(&reader, "SELECT id FROM marks").len();
        assert_eq!(listed as usize + page.items.len(), all);
        for mark in &page.items {
            let (open, _) = ai7_marks::page(
                &mut reader,
                manuscript,
                Filter::Of(mark.state, mark.kind),
                None,
            )
            .unwrap();
            assert!(open.items.iter().all(|one| one.id != mark.id));
        }
        hidden.extend(page.items.iter().map(|mark| mark.id.to_string()));
    }
    hidden.sort();
    assert_eq!(hidden, wanted);
}

#[test]
fn the_preview_writes_nothing_and_a_short_disk_is_refused() {
    let folder = old_folder("0.8.2");
    let new = Shelved::new();
    let before = (new.contents(), files(&folder));
    let shown = preview(&new.shelf, &folder).unwrap();
    assert_eq!((new.contents(), files(&folder)), before);
    assert!(!new.data.join("legacy").exists() && !new.data.join("legacy-incoming").exists());
    assert_eq!((shown.books, shown.manuscripts, shown.marks), (4, 4, 52));
    assert!(shown.enough_room && shown.needed_bytes > 0);
    assert!(
        shown
            .staying
            .iter()
            .any(|line| line.table == "editorial_marks" && line.what.contains("删掉"))
    );

    let data = ai7_tests::new_data_dir();
    let dir = DataDir::lock(&data).unwrap().with_low_water(u64::MAX / 2);
    let full = Shelf::open(Arc::new(dir), |_| Ok(()));
    assert_eq!(import(&full, &folder).unwrap_err().code, "LEGACY_DISK_LOW");
    assert!(!data.join("legacy").exists());
}

#[test]
fn every_book_library_records_that_a_copy_left() {
    let (new, _) = imported(&old_folder("0.8.2"));
    for (book, ..) in new.books() {
        let points = new.book(book, |db| {
            text(db, "SELECT CAST(last_seq AS TEXT) FROM copy_points")
        });
        assert_eq!(points.len(), 1, "{book}");
    }
}

#[test]
fn a_book_without_a_manuscript_keeps_its_brief_and_a_deleted_book_stays_deleted() {
    let folder = old_folder("0.8.2");
    let db = open(&folder);
    let other = "cccccccc-0000-4000-8000-000000000001";
    let columns = |table: &str| {
        text(
            &db,
            &format!("SELECT name FROM pragma_table_info('{table}')"),
        )
        .join(", ")
    };
    let copy = |table: &str, changes: &[(&str, &str)]| {
        let names = columns(table);
        let values = names
            .split(", ")
            .map(|name| {
                changes
                    .iter()
                    .find(|(column, _)| *column == name)
                    .map_or(name, |(_, value)| value)
            })
            .collect::<Vec<_>>()
            .join(", ");
        format!("INSERT INTO {table} ({names}) SELECT {values} FROM {table} LIMIT 1;")
    };
    let id = format!("'{other}'");
    let sql = copy(
        "books",
        &[
            ("book_id", &id),
            ("title", "'没有稿件的书'"),
            ("internal_number", "NULL"),
            ("stable_identity", "'x-1'"),
        ],
    ) + &copy(
        "book_brief_versions",
        &[
            ("book_id", &id),
            ("version_id", "'dddddddd-0000-4000-8000-000000000001'"),
            ("sha256", "hex(zeroblob(32))"),
        ],
    );
    drop(db);
    tamper(&folder, &sql);
    let (new, report) = imported(&folder);
    let briefs = report.category("book_brief_versions", "core").unwrap();
    assert_eq!(briefs.imported, briefs.total, "{briefs:?}");

    new.shelf
        .library()
        .run(move |write| {
            write
                .execute("DELETE FROM books WHERE id = ?1", [other])
                .map_err(ai7_store::not_written)
        })
        .unwrap();
    import(&new.shelf, &folder).unwrap();
    assert!(
        new.books()
            .iter()
            .all(|(book, ..)| book.to_string() != other)
    );
}

#[test]
fn credits_filled_in_after_an_interruption_are_not_overwritten() {
    let folder = old_folder("0.8.2");
    let new = Shelved::new();
    // 第一本书建好了、书目还没写就停下。
    import_with(&new.shelf, &folder, &mut |step| {
        step != Step::BookWritten(1)
    })
    .unwrap_err();
    new.shelf
        .library()
        .run(|write| {
            write
                .execute_batch(
                    "INSERT INTO book_credits (id, book, authors, editors)
                     SELECT 'mine', id, '编辑填的作者', '编辑' FROM books LIMIT 1",
                )
                .map_err(ai7_store::not_written)
        })
        .unwrap();
    let report = import(&new.shelf, &folder).unwrap();
    let authors = new.library(|db| text(db, "SELECT authors FROM book_credits WHERE id = 'mine'"));
    assert_eq!(authors, ["编辑填的作者"]);
    for one in &report.categories {
        assert!(
            !one.unmapped.keys().any(|why| why.contains("新增")),
            "{one:?}"
        );
    }
}

#[test]
fn two_imports_at_once_do_not_disturb_each_other() {
    let folder = old_folder("0.8.2");
    let new = Shelved::new();
    let (first, second) = std::thread::scope(|scope| {
        let first = scope.spawn(|| import(&new.shelf, &folder));
        let second = scope.spawn(|| preview(&new.shelf, &folder));
        (first.join().unwrap(), second.join().unwrap())
    });
    first.unwrap();
    second.unwrap();
}

/// 原件挪到别处、原来的位置留一个链接：照样带得过来，抄下来的是文件本身。
#[test]
fn originals_behind_a_link_still_come_over() {
    let folder = old_folder("0.8.2");
    let moved = ai7_tests::new_data_dir().join("moved");
    fs::rename(folder.join("objects"), &moved).unwrap();
    let link = folder.join("objects");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&moved, &link).unwrap();
    #[cfg(windows)]
    assert!(
        std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .args([&link, &moved].map(|path| path.to_str().unwrap().replace('/', "\\")))
            .output()
            .unwrap()
            .status
            .success()
    );
    let (new, report) = imported(&folder);
    let sources = report.category("source_versions", "core").unwrap();
    assert_eq!(sources.imported, sources.total, "{sources:?}");
    let kept = new.data.join("legacy").join(&report.source);
    let snapshot = fs::read_dir(kept).unwrap().next().unwrap().unwrap().path();
    assert!(!snapshot.join("objects").is_symlink());
}

#[test]
fn a_value_of_the_wrong_type_costs_one_record() {
    let folder = old_folder("0.8.2");
    tamper(&folder, "PRAGMA writable_schema = ON");
    let db = open(&folder);
    // 旧表是严格类型的：先放宽，写进坏值，再改回来。
    let sql: String = db
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE name = 'editorial_mark_replies'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let set = |sql: &str| {
        let db = open(&folder);
        db.execute_batch("PRAGMA writable_schema = ON").unwrap();
        db.execute(
            "UPDATE sqlite_schema SET sql = ?1 WHERE name = 'editorial_mark_replies'",
            [sql],
        )
        .unwrap();
    };
    drop(db);
    set(&sql.replace("STRICT", ""));
    open(&folder)
        .execute_batch(
            "PRAGMA ignore_check_constraints = ON;
             UPDATE editorial_mark_replies SET body = x'00ff'",
        )
        .unwrap();
    set(&sql);
    let (new, report) = imported(&folder);
    assert_eq!(new.books().len(), 4);
    let replies = report.category("editorial_mark_replies", "core").unwrap();
    assert_eq!(replies.unmapped.values().sum::<u64>(), 1, "{replies:?}");
}

#[test]
fn automatic_snapshots_do_not_look_like_versions_the_editor_saved() {
    let folder = old_folder("0.8.2");
    tamper(
        &folder,
        "UPDATE manuscript_revisions SET upgrade_snapshot = 1",
    );
    let (new, _) = imported(&folder);
    let automatic = everywhere(
        &new,
        "SELECT name FROM versions WHERE json_extract(detail, '$.automatic') = 'upgrade'",
    );
    assert!(!automatic.is_empty());
    assert!(
        automatic
            .iter()
            .all(|name| name.contains("升级时自动留的版本"))
    );
}

#[test]
fn a_half_built_book_is_not_counted_as_imported() {
    let folder = old_folder("0.8.2");
    let new = Shelved::new();
    import_with(&new.shelf, &folder, &mut |step| {
        step != Step::BookWritten(1)
    })
    .unwrap_err();
    new.shelf
        .library()
        .run(|write| {
            write
                .execute("UPDATE books SET state = 'preparing'", [])
                .map_err(ai7_store::not_written)
        })
        .unwrap();
    let error = import(&new.shelf, &folder).unwrap_err();
    assert_eq!(error.code, "LEGACY_BOOK_UNFINISHED");
}
