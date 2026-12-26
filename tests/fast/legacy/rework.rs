//! 独立复核找出来的几处（T-105 返工）：每一条一个测试。

use std::{
    cell::Cell,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
};

use ai7_legacy_import::core::{
    Report, Step, import, import_watched, import_with, preview, preview_watched,
};
use ai7_marks::{Filter, State};
use ai7_protocol::ids::{BookId, ManuscriptId, MarkId};
use ai7_store::{queue::DataDir, shelf::Shelf};
use rusqlite::Connection;

use super::{
    import::{Shelved, files, old_folder, same},
    open,
};

/// 改旧库以前先把它那些“只许追加”的触发器去掉。
pub(super) fn tamper(folder: &Path, sql: &str) {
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

pub(super) fn imported(folder: &Path) -> (Shelved, Report) {
    let new = Shelved::new();
    let report = import(&new.shelf, folder).unwrap();
    (new, report)
}

/// 0.8.2 样本导好的一份新库。只读新库的测试共用它；要改新库的用 `imported` 另导一份。
/// 要翻旧库的各解各的：旧库连打开一下都会动旁边的文件。
fn shared() -> &'static (Shelved, Report) {
    static ONCE: LazyLock<(Shelved, Report)> =
        LazyLock::new(|| ai7_tests::shared_data(|| imported(&old_folder("0.8.2"))));
    &ONCE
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

pub(super) fn note(report: &Report, part: &str) -> u64 {
    report
        .notes
        .iter()
        .find(|(note, _)| note.contains(part))
        .map_or(0, |(_, count)| *count)
}

#[test]
fn a_suggestion_accepted_but_never_written_comes_over_as_open() {
    let folder = old_folder("0.8.2");
    let (new, report) = shared();
    let pending = text(
        &open(&folder),
        "SELECT k.mark_id FROM editorial_marks k JOIN proposal_change_items i USING (mark_id)
         WHERE k.status = 'open' AND (SELECT disposition FROM proposal_item_decisions d
             WHERE d.item_id = i.item_id ORDER BY ordinal DESC LIMIT 1)
             IN ('accepted', 'accepted-with-edit')",
    );
    assert_eq!(pending.len(), 2);
    assert_eq!(note(report, "还没写进稿件"), 2);
    for mark in pending {
        let (book, _) = whose(new, &mark);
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
    let (new, _) = shared();
    let sql = "SELECT DISTINCT record || ' ' || kind FROM record_history";
    let mut all = new.library(|db| text(db, sql));
    all.extend(everywhere(new, sql));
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
    let (_, whole) = shared();
    let short = |extra: i64| -> u32 {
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
                return 1;
            }
        }
        0
    };
    let refused: u32 = std::thread::scope(|scope| {
        let runs: Vec<_> = (0..4)
            .map(|lane| {
                let short = &short;
                scope.spawn(move || (lane * 3..48).step_by(12).map(short).sum::<u32>())
            })
            .collect();
        runs.into_iter().map(|run| run.join().unwrap()).sum()
    });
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
    let (new, report) = shared();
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
    rules.extend(everywhere(new, sql));
    for line in text(&old, lines) {
        assert!(rules.contains(&line), "{line}");
    }
    // 简报逐版逐字段。
    let briefs = everywhere(
        new,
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
            new,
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
    let (new, report) = shared();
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
    assert_eq!(note(report, "没经过复审"), wanted.len() as u64);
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
    assert_eq!((shown.books_present, shown.books_deleted), (0, 0));
    assert!(shown.enough_room && shown.needed_bytes > 0);
    // 并进别处的不许诺条数。
    let count = |table: &str| {
        shown
            .coming
            .iter()
            .filter(|line| line.table == table)
            .map(|line| line.count)
            .collect::<Vec<_>>()
    };
    assert_eq!(count("books"), [Some(4)]);
    assert_eq!(count("proposal_change_items"), [None]);
    // 导完再看：都已经在了，没有要带的。
    let (done, _) = shared();
    let after = preview(&done.shelf, &folder).unwrap();
    assert_eq!((after.books, after.manuscripts, after.marks), (0, 0, 0));
    assert_eq!((after.books_present, after.books_deleted), (4, 0));
    assert!(after.coming.is_empty(), "{:?}", after.coming);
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
    let (new, _) = shared();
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
    let shown = preview(&new.shelf, &folder).unwrap();
    assert_eq!(
        (shown.books, shown.books_present, shown.books_deleted),
        (0, 4, 1)
    );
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

/// 抄库和写书的中间也叫得停：停下不留半本书，再导一次和一次做完一样。预览停下什么也不留。
#[test]
fn stopping_in_the_middle_of_a_copy_or_a_book_leaves_no_half_book() {
    let folder = old_folder("0.8.2");
    let whole = Shelved::new();
    // 上一步以后问了几次；每本书记下上一步是什么、建好之前一共问了几次。
    // 抄和核的时候问几次看机器快慢，写书的时候问几次只看书里有什么。
    let since = Cell::new(0_u32);
    let previous = Cell::new(Step::Preserved);
    let mut inside = Vec::new();
    let report = import_watched(
        &whole.shelf,
        &folder,
        &mut |step| {
            if let Step::BookFilled(nth) = step {
                inside.push((Some(previous.get()), since.get(), nth - 1));
            }
            previous.set(step);
            since.set(0);
            true
        },
        &|| {
            since.set(since.get() + 1);
            true
        },
    )
    .unwrap();
    let wanted = whole.contents();

    // 刚开始抄、抄到中间、第一本和第三本各写到快完（书还没有算数）。
    for (after, calls, books) in [(None, 1, 0), (None, 8, 0), inside[0], inside[2]] {
        let at = format!("{after:?} 以后第 {calls} 问");
        let new = Shelved::new();
        let armed = Cell::new(after.is_none());
        let left = Cell::new(calls);
        let error = import_watched(
            &new.shelf,
            &folder,
            &mut |step| {
                armed.set(armed.get() || Some(step) == after);
                true
            },
            &|| {
                if armed.get() {
                    left.set(left.get().saturating_sub(1));
                }
                left.get() > 0
            },
        )
        .unwrap_err();
        assert_eq!(error.code, "LEGACY_CANCELLED", "{at}: {error}");
        assert_eq!(new.books().len() as u32, books, "{at}");
        let new = new.reopen();
        let done = import(&new.shelf, &folder).unwrap();
        assert_eq!(done.categories, report.categories, "{at}");
        same(&new.contents(), &wanted, &at);
    }

    let new = Shelved::new();
    let left = Cell::new(5_u32);
    let error = preview_watched(&new.shelf, &folder, &|| {
        left.set(left.get().saturating_sub(1));
        left.get() > 0
    })
    .unwrap_err();
    assert_eq!(error.code, "LEGACY_CANCELLED");
    assert!(new.books().is_empty());
}

/// 在 `at` 处做一个指向 `to` 的目录链接。
pub(super) fn link(at: &Path, to: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, at).unwrap();
    #[cfg(windows)]
    assert!(
        std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .args([at, to].map(|path| path.to_str().unwrap().replace('/', "\\")))
            .output()
            .unwrap()
            .status
            .success()
    );
}

/// 原件挪到别处、原来的位置留一个链接：旧库指着的文件带得过来，旁边别的文件一个也不碰。
#[test]
fn originals_behind_a_link_still_come_over() {
    let folder = old_folder("0.8.2");
    let moved = ai7_tests::new_data_dir().join("moved");
    fs::rename(folder.join("objects"), &moved).unwrap();
    fs::create_dir(moved.join("别的东西")).unwrap();
    fs::write(moved.join("别的东西/私人文件.txt"), "不相干").unwrap();
    fs::write(moved.join("顺手放的.txt"), "不相干").unwrap();
    link(&folder.join("objects"), &moved);
    let (new, report) = imported(&folder);
    let sources = report.category("source_versions", "core").unwrap();
    assert_eq!(sources.imported, sources.total, "{sources:?}");
    let kept = new.data.join("legacy").join(&report.source);
    let snapshot = fs::read_dir(kept).unwrap().next().unwrap().unwrap().path();
    assert!(!snapshot.join("objects").is_symlink());
    let copied = files(&snapshot);
    assert!(copied.keys().any(|path| path.starts_with("objects/")));
    assert!(
        copied
            .keys()
            .all(|path| !path.contains("私人") && !path.contains("顺手")),
        "{copied:?}"
    );
}

#[test]
fn a_link_pointing_back_is_named_as_such() {
    let new = Shelved::new();
    /// 链接指到哪里，照旧目录和新数据目录算。
    type Target = fn(&Path, &Path) -> PathBuf;
    let places: [(&str, Target); 4] = [
        ("objects", |folder, _| folder.join("store")),
        ("objects", |folder, _| folder.to_owned()),
        ("objects", |_, data| data.to_owned()),
        ("store", |_, data| data.to_owned()),
    ];
    for (name, target) in places {
        let folder = old_folder("0.8.2");
        fs::rename(folder.join(name), folder.join("moved-away")).unwrap();
        link(&folder.join(name), &target(&folder, &new.data));
        for error in [
            import(&new.shelf, &folder).unwrap_err(),
            preview(&new.shelf, &folder).unwrap_err(),
        ] {
            assert_eq!(error.code, "LEGACY_BAD_LINK", "{name}: {error:?}");
        }
        assert!(new.books().is_empty());
    }
}

/// 导完以后旧版里删了、改了：再导一次照样成，多出来的那些写成一行说明。
#[test]
fn what_the_old_library_dropped_since_the_last_import_is_told_not_refused() {
    let open_mark = "SELECT mark_id FROM editorial_marks WHERE status = 'open'
                     ORDER BY mark_id LIMIT 1";
    let drop_paragraph =
        "DELETE FROM working_blocks WHERE rowid = (SELECT max(rowid) FROM working_blocks)";
    let changes = [
        ("working_blocks", drop_paragraph.to_owned()),
        (
            "editorial_marks",
            format!("UPDATE editorial_marks SET status = 'removed' WHERE mark_id = ({open_mark})"),
        ),
        (
            "editorial_marks",
            format!(
                "UPDATE editorial_marks SET status = 'converted' WHERE mark_id = ({open_mark})"
            ),
        ),
    ];
    for (table, change) in changes {
        let folder = old_folder("0.8.2");
        let (new, first) = imported(&folder);
        let contents = new.contents();
        tamper(&folder, &change);
        let again = import(&new.shelf, &folder).unwrap_or_else(|e| panic!("{change}: {e:?}"));
        assert_eq!(note(&first, "保留上次带来的"), 0);
        assert!(note(&again, "保留上次带来的") > 0, "{change}");
        assert_eq!(again.category(table, "core").unwrap().gone, 1, "{change}");
        assert_eq!(new.contents(), contents, "{change}");
        let third = import(&new.shelf, &folder).unwrap();
        assert_eq!(third.categories, again.categories, "{change}");
    }
}

#[test]
fn a_new_book_comes_over_after_the_old_library_dropped_records() {
    let folder = old_folder("0.8.2");
    let (new, _) = imported(&folder);
    let db = open(&folder);
    let names = text(&db, "SELECT name FROM pragma_table_info('books')");
    let values: Vec<&str> = names
        .iter()
        .map(|name| match name.as_str() {
            "book_id" => "'cccccccc-0000-4000-8000-000000000002'",
            "title" => "'后来新建的书'",
            "internal_number" => "NULL",
            "stable_identity" => "'x-2'",
            name => name,
        })
        .collect();
    drop(db);
    tamper(
        &folder,
        &format!(
            "INSERT INTO books ({}) SELECT {} FROM books LIMIT 1;
             DELETE FROM working_blocks
                 WHERE rowid = (SELECT max(rowid) FROM working_blocks);",
            names.join(", "),
            values.join(", ")
        ),
    );
    let shown = preview(&new.shelf, &folder).unwrap();
    assert_eq!((shown.books, shown.books_present), (1, 4));
    let report = import(&new.shelf, &folder).unwrap();
    assert!(note(&report, "保留上次带来的") > 0);
    assert_eq!(new.books().len(), 5);
    let books = report.category("books", "core").unwrap();
    assert_eq!((books.imported, books.total, books.gone), (5, 5, 0));
    assert_eq!(
        import(&new.shelf, &folder).unwrap().categories,
        report.categories
    );
}

/// 旧库没变过，数却比总数还多：是记错了，不能当说明放过去。
#[test]
fn counting_more_than_an_unchanged_old_library_holds_is_an_error() {
    let folder = old_folder("0.8.2");
    let inflate = [
        "json_set(report, '$.imported.\"core/editorial_marks\"', 999)",
        "json_insert(report, '$.merged.\"core/proposal_change_items\"[#]', '没有这一行')",
    ];
    for changed in inflate {
        let (new, _) = imported(&folder);
        new.shelf
            .library()
            .run(move |write| {
                let rows = write
                    .execute(
                        &format!(
                            "UPDATE legacy_domains SET report = {changed}
                             WHERE domain LIKE 'core/catalog:%'"
                        ),
                        [],
                    )
                    .map_err(ai7_store::not_written)?;
                assert!(rows > 0);
                Ok(())
            })
            .unwrap();
        let error = import(&new.shelf, &folder).unwrap_err();
        assert_eq!(error.code, "LEGACY_COUNT_MISMATCH", "{changed}");
    }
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
