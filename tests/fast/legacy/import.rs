//! 把五代旧库导进新库（T-105）：逐类对数、原件不动、重来和打断、编辑的手改。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

use ai7_legacy_import::core::{Report, Step, import, import_with};
use ai7_manuscript::{books, paragraphs};
use ai7_marks::Filter;
use ai7_protocol::{
    ids::{BookId, ManuscriptId, ParagraphId},
    ops::library::ReadBooks,
};
use ai7_store::{queue::DataDir, shelf::Shelf};
use rusqlite::{Connection, types::Value};

use super::{digest, open, samples, unpack};

/// 只报出不一样的几行：整份内容太长。
pub(super) fn same(got: &[String], wanted: &[String], when: &str) {
    let got: BTreeSet<&String> = got.iter().collect();
    let wanted: BTreeSet<&String> = wanted.iter().collect();
    let brief = |lines: Vec<&&String>| -> Vec<String> {
        lines
            .iter()
            .take(4)
            .map(|line| line.chars().take(900).collect())
            .collect()
    };
    let more: Vec<_> = got.difference(&wanted).collect();
    let less: Vec<_> = wanted.difference(&got).collect();
    assert!(
        more.is_empty() && less.is_empty(),
        "{when}\n多出 {}: {:#?}\n少了 {}: {:#?}",
        more.len(),
        brief(more.clone()),
        less.len(),
        brief(less.clone())
    );
}

pub(super) struct Shelved {
    pub(super) shelf: Shelf,
    pub(super) data: PathBuf,
}

impl Shelved {
    pub(super) fn new() -> Self {
        Self::at(ai7_tests::new_data_dir())
    }

    pub(super) fn at(data: PathBuf) -> Self {
        let dir = Arc::new(DataDir::lock(&data).unwrap());
        let shelf = Shelf::open(dir, |_| Ok(()));
        shelf.library().opened().unwrap();
        Self { shelf, data }
    }

    /// 像服务重启那样：关掉再打开，没建完的书在这里收拾掉。
    pub(super) fn reopen(self) -> Self {
        let data = self.data.clone();
        self.shelf.close(|_| Ok(())).unwrap();
        drop(self.shelf);
        Self::at(data)
    }

    pub(super) fn books(&self) -> Vec<(BookId, ManuscriptId, String)> {
        let reader = self.shelf.library().read().unwrap();
        reader
            .prepare("SELECT id, manuscript, title FROM books WHERE state = 'ready' ORDER BY title")
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get(2)?,
                ))
            })
            .unwrap()
            .map(|row| {
                let (book, manuscript, title) = row.unwrap();
                (book.parse().unwrap(), manuscript.parse().unwrap(), title)
            })
            .collect()
    }

    pub(super) fn library<T>(&self, read: impl FnOnce(&Connection) -> T) -> T {
        read(&self.shelf.library().read().unwrap())
    }

    pub(super) fn book<T>(&self, book: BookId, read: impl FnOnce(&Connection) -> T) -> T {
        let store = self.shelf.book(book);
        read(&store.read().unwrap())
    }

    /// 两个库里的全部内容，去掉导入当时的钟点。编号相同、内容相同，这里就相同。
    pub(super) fn contents(&self) -> Vec<String> {
        let mut found = Vec::new();
        self.library(|db| dump("library", db, &mut found));
        for (book, ..) in self.books() {
            self.book(book, |db| dump(&book.to_string(), db, &mut found));
        }
        found
    }
}

fn dump(name: &str, db: &Connection, into: &mut Vec<String>) {
    // 这些是各库自己的流水，和钟点、次序有关。
    const OWN: &[&str] = &[
        "store_identity",
        "writes",
        "partition_versions",
        "record_history",
        "copy_points",
        "service_runs",
        "outbox",
        "applied_events",
        "dropped_writes",
        "sqlite_sequence",
    ];
    let tables: Vec<String> = db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    for table in tables.iter().filter(|table| !OWN.contains(&table.as_str())) {
        let mut query = db.prepare(&format!("SELECT * FROM \"{table}\"")).unwrap();
        let columns: Vec<String> = query.column_names().map(str::to_owned).collect();
        let mut rows = query.query([]).unwrap();
        let mut lines = Vec::new();
        while let Some(row) = rows.next().unwrap() {
            let mut line = format!("{name}/{table}");
            for (at, column) in columns.iter().enumerate() {
                let now = matches!(column.as_str(), "imported_at" | "finished_at" | "seq")
                    // 规则的写入时间是库自己记的。
                    || (matches!(table.as_str(), "manuscripts" | "rules") && column == "created_at");
                if !now {
                    let value: Value = row.get(at).unwrap();
                    line.push_str(&format!("|{column}={value:?}"));
                }
            }
            lines.push(line);
        }
        lines.sort();
        into.extend(lines);
    }
}

pub(super) fn old_folder(version: &str) -> PathBuf {
    let sample = samples()
        .into_iter()
        .find(|sample| sample["archive"] == format!("{version}.zip"))
        .unwrap();
    let folder = ai7_tests::new_data_dir();
    unpack(&sample, &folder);
    folder
}

/// 一个目录里每个文件的摘要，`-shm` 也算：旧目录要一个字节都不变。
pub(super) fn files(folder: &Path) -> BTreeMap<String, String> {
    fn walk(folder: &Path, prefix: &str, into: &mut BTreeMap<String, String>) {
        for entry in fs::read_dir(folder).unwrap() {
            let entry = entry.unwrap();
            let path = format!("{prefix}{}", entry.file_name().to_str().unwrap());
            if entry.file_type().unwrap().is_dir() {
                walk(&entry.path(), &format!("{path}/"), into);
            } else {
                into.insert(path, digest(&fs::read(entry.path()).unwrap()));
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(folder, "", &mut found);
    found
}

/// `expected.tsv` 里这份样本的每一行：旧表、去向、阶段和条数。
fn expected(version: &str) -> Vec<(String, String, String, u64)> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/0.9/legacy-map/expected.tsv");
    let text = fs::read_to_string(path).unwrap();
    let mut lines = text.lines();
    let column = lines
        .next()
        .unwrap()
        .split('\t')
        .position(|name| name == version)
        .unwrap();
    lines
        .filter_map(|line| {
            let cells: Vec<&str> = line.split('\t').collect();
            let count = cells[column].parse().ok()?;
            Some((cells[0].into(), cells[1].into(), cells[2].into(), count))
        })
        .collect()
}

/// 编辑在旧版里自己删掉或换掉的，留在原件里；别的都要进新库。
const LEFT_BY_CHOICE: &[&str] = &["编辑在旧版里已经删掉的标记", "已经转成另一条标记的旧标记"];

fn check_against_expected(report: &Report, version: &str) {
    let mut checked = BTreeSet::new();
    for (table, action, stage, count) in expected(version) {
        let found = report
            .categories
            .iter()
            .find(|one| one.table == table && one.action == action && one.stage == stage)
            .unwrap_or_else(|| panic!("{version} 对账里没有 {table} {action} {stage}"));
        let what = format!("{version} {table} {action} {stage}: {found:?}");
        assert_eq!(found.total, count, "{what}");
        let kept: u64 = found.kept.values().sum();
        let lost: u64 = found.unmapped.values().sum();
        match (action.as_str(), stage.as_str()) {
            ("导入", "core") => {
                assert_eq!(found.imported + kept + lost, count, "{what}");
                assert_eq!(lost, 0, "{what}");
                assert!(
                    found
                        .kept
                        .keys()
                        .all(|why| LEFT_BY_CHOICE.contains(&why.as_str())),
                    "{what}"
                );
                checked.insert(table);
            }
            ("导入", _) | ("留原件", _) => assert_eq!(kept, count, "{what}"),
            ("重建", _) => assert_eq!(found.rebuilt, count, "{what}"),
            (_, "core" | "-") => {
                assert_eq!(found.merged + kept + lost, count, "{what}");
                assert_eq!(lost, 0, "{what}");
                if kept > 0 {
                    eprintln!("{version} {table}: {} 并入，{:?}", found.merged, found.kept);
                }
            }
            _ => assert_eq!(kept, count, "{what}"),
        }
    }
    assert!(checked.contains("editorial_marks") || version == "0.8.2-interrupted");
}

/// 新库里的行数和对账说的一致：说导进来了，就真的在。
fn check_rows(new: &Shelved, report: &Report, version: &str) {
    let imported = |table: &str| report.category(table, "core").map_or(0, |one| one.imported);
    let sum = |sql: &str| -> u64 {
        new.books()
            .iter()
            .map(|(book, ..)| {
                new.book(*book, |db| {
                    db.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap() as u64
                })
            })
            .sum()
    };
    assert_eq!(new.books().len() as u64, imported("books"), "{version}");
    assert_eq!(
        sum("SELECT count(*) FROM manuscripts"),
        imported("manuscripts")
    );
    assert_eq!(
        sum("SELECT count(*) FROM paragraphs"),
        imported("working_blocks")
    );
    assert_eq!(
        sum("SELECT count(*) FROM versions"),
        imported("manuscript_revisions"),
        "{version}"
    );
    assert_eq!(
        sum("SELECT count(*) FROM versions WHERE json_extract(detail, '$.milestone') IS NOT NULL"),
        imported("milestone_versions")
    );
    let block_versions = sum(
        "SELECT coalesce(sum(l.paragraphs), 0) FROM version_chapters AS c
         JOIN chapter_lists AS l ON l.hash = c.list",
    );
    assert_eq!(block_versions, imported("manuscript_block_versions"));
    assert_eq!(
        sum("SELECT count(*) FROM sources"),
        imported("source_versions")
    );
    let notes = sum("SELECT count(*) FROM marks WHERE body = '旧版曾锁定' AND kind = 'note'");
    assert_eq!(
        sum("SELECT count(*) FROM marks"),
        imported("editorial_marks") + notes,
        "{version}"
    );
    assert_eq!(notes, imported("ai_edit_lock_events"));
    assert_eq!(
        sum("SELECT count(*) FROM mark_replies"),
        imported("editorial_mark_replies")
    );
    assert_eq!(
        sum("SELECT count(*) FROM mark_decisions"),
        imported("proposal_item_decisions")
    );
    let rounds = sum("SELECT count(*) FROM rounds");
    assert!(rounds >= imported("manuscript_import_records"), "{version}");
    let count = |sql: &str| -> u64 {
        new.library(|db| db.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap() as u64)
    };
    assert_eq!(
        count("SELECT count(*) FROM word_list_entries")
            - count(
                "SELECT count(*) FROM word_list_entries AS e
                 JOIN word_list_versions AS v ON v.id = e.version
                 JOIN word_lists AS l ON l.id = v.list WHERE l.kind = 'house-words'"
            ),
        imported("standard_table_entries")
    );
    assert_eq!(
        count("SELECT count(*) FROM settings WHERE id LIKE 'model.connection.%'"),
        imported("model_service_connections")
    );
    assert_eq!(
        count("SELECT count(*) FROM settings WHERE id LIKE 'search.backend.%'"),
        imported("search_backend_connections")
    );
}

/// 每本书现在的正文和旧程序读出的相同；对得上的标记，位置上正是它记的原文。
fn check_text(new: &Shelved, version: &str) {
    let sample = samples()
        .into_iter()
        .find(|sample| sample["archive"] == format!("{version}.zip"))
        .unwrap();
    for (book, manuscript, title) in new.books() {
        let texts: Vec<String> = new.book(book, |db| {
            db.prepare("SELECT text FROM paragraphs ORDER BY part <> 'body', place, id")
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        });
        if let Some(told) = sample["reopened"]
            .as_array()
            .unwrap()
            .iter()
            .find(|told| told["title"] == title.as_str())
        {
            assert_eq!(told["paragraphs"], texts.len(), "{version} {title}");
            assert_eq!(told["textSha256"], digest(texts.join("\n").as_bytes()));
        }
        let ids: Vec<ParagraphId> = new.book(book, |db| {
            db.prepare("SELECT id FROM paragraphs ORDER BY id")
                .unwrap()
                .query_map([], |row| row.get::<_, String>(0))
                .unwrap()
                .map(|id| id.unwrap().parse().unwrap())
                .collect()
        });
        let store = new.shelf.book(book);
        let mut reader = store.read().unwrap();
        let mut after = None;
        loop {
            let (page, _) =
                ai7_marks::page(&mut reader, manuscript, Filter::On(&ids), after.as_ref()).unwrap();
            assert!(page.unreadable.is_empty());
            for mark in page.items.iter().filter(|mark| mark.placed) {
                let at = &mark.position;
                let paragraph = paragraphs::get(&reader, at.paragraph).unwrap();
                let range = ai7_text::TextRange::new(at.start, at.end);
                assert_eq!(range.slice(&paragraph.text), Ok(mark.quote.as_str()));
            }
            after = page.next;
            if after.is_none() {
                break;
            }
        }
    }
}

const VERSIONS: [&str; 6] = [
    "0.7.0",
    "0.7.3",
    "0.7.9",
    "0.8.1",
    "0.8.2",
    "0.8.2-interrupted",
];

#[test]
fn every_generation_imports_and_adds_up() {
    for version in VERSIONS {
        let folder = old_folder(version);
        let before = files(&folder);
        let new = Shelved::new();
        let report = import(&new.shelf, &folder).unwrap_or_else(|e| panic!("{version}: {e:?}"));
        assert_eq!(files(&folder), before, "{version} 旧库变了");
        check_against_expected(&report, version);
        check_rows(&new, &report, version);
        check_text(&new, version);

        // 原件原样抄了一份。`-shm` 只是进程间的临时索引，不抄。
        let kept = new.data.join("legacy").join(&report.source);
        let snapshot = fs::read_dir(&kept).unwrap().next().unwrap().unwrap().path();
        let mut wanted = before.clone();
        wanted.retain(|path, _| !path.ends_with("-shm"));
        assert_eq!(files(&snapshot), wanted, "{version}");
        assert!(!new.data.join("legacy-incoming").exists());

        // 第二次：什么也不多。
        let contents = new.contents();
        let history = history(&new);
        let again = import(&new.shelf, &folder).unwrap();
        assert_eq!(again.categories, report.categories, "{version}");
        assert_eq!(again.notes, report.notes, "{version}");
        assert_eq!(new.contents(), contents, "{version}");
        assert_eq!(self::history(&new), history, "{version}");
    }
}

/// 每个库的来历写到了第几行。
fn history(new: &Shelved) -> Vec<i64> {
    let last = |db: &Connection| {
        db.query_row(
            "SELECT coalesce(max(seq), 0) FROM record_history",
            [],
            |row| row.get(0),
        )
        .unwrap()
    };
    let mut found = vec![new.library(last)];
    for (book, ..) in new.books() {
        found.push(new.book(book, last));
    }
    found
}

/// 在每一步停下，重启，再导一次：和一次做完一模一样，编号也逐条相同。
#[test]
fn stopping_anywhere_and_starting_again_changes_nothing() {
    let folder = old_folder("0.8.2");
    let whole = Shelved::new();
    let mut steps = Vec::new();
    let report = import_with(&whole.shelf, &folder, &mut |step| {
        steps.push(step);
        true
    })
    .unwrap();
    assert!(steps.contains(&Step::BookFilled(4)), "{steps:?}");
    let wanted = whole.contents();

    // 每一处停下各用各的新库，几处同时跑。
    let check = |stop: Step| {
        let new = Shelved::new();
        let error = import_with(&new.shelf, &folder, &mut |step| step != stop).unwrap_err();
        assert_eq!(error.code, "LEGACY_CANCELLED", "{stop:?}");
        if let Step::BookFilled(nth) = stop {
            assert_eq!(new.books().len() as u32, nth - 1, "半本书不能留下");
        }
        let new = new.reopen();
        let after = import(&new.shelf, &folder).unwrap();
        assert_eq!(after.categories, report.categories, "{stop:?}");
        same(&new.contents(), &wanted, &format!("{stop:?}"));
    };
    std::thread::scope(|scope| {
        for some in steps.chunks(steps.len().div_ceil(4)) {
            let check = &check;
            scope.spawn(move || some.iter().for_each(|stop| check(*stop)));
        }
    });

    // 进程在事务中间没了。
    let new = Shelved::new();
    let crashed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = import_with(&new.shelf, &folder, &mut |step| {
            assert_ne!(step, Step::BookFilled(2), "断电");
            true
        });
    }));
    assert!(crashed.is_err());
    let new = new.reopen();
    import(&new.shelf, &folder).unwrap();
    same(&new.contents(), &wanted, "断电");
}

#[test]
fn what_the_editor_changed_stays_changed() {
    let folder = old_folder("0.8.2");
    let new = Shelved::new();
    let report = import(&new.shelf, &folder).unwrap();
    let (book, manuscript, _) = new.books()[0].clone();
    let store = new.shelf.book(book);
    store
        .run(|write| {
            write
                .execute_batch(
                    "UPDATE paragraphs SET text = text || '改' ;
                     UPDATE marks SET body = '编辑改过';
                     DELETE FROM marks WHERE rowid = 1;",
                )
                .map_err(ai7_store::not_written)
        })
        .unwrap();
    new.shelf
        .library()
        .run(move |write| {
            write
                .execute_batch(
                    "UPDATE settings SET value = '{}' WHERE id LIKE 'model.%';
                     DELETE FROM rules;
                     UPDATE books SET title = '改过的书名'",
                )
                .map_err(ai7_store::not_written)
        })
        .unwrap();
    let _ = manuscript;
    let changed = new.contents();
    let again = import(&new.shelf, &folder).unwrap();
    assert_eq!(new.contents(), changed);
    assert_eq!(again.categories, report.categories);

    // 整本删掉的书也不活过来。
    new.shelf
        .library()
        .run(move |write| {
            write
                .execute(
                    "UPDATE books SET state = 'removed' WHERE id = ?1",
                    [book.to_string()],
                )
                .map_err(ai7_store::not_written)
        })
        .unwrap();
    let left = new.books().len();
    import(&new.shelf, &folder).unwrap();
    assert_eq!(new.books().len(), left);
}

#[test]
fn locks_become_one_note_per_paragraph_and_only_on_the_heading_for_a_section() {
    let folder = old_folder("0.8.2");
    // 样本里正稿的整节锁落在已经不在正文里的标题上；再锁一节还在的。
    open(&folder)
        .execute_batch(
            "INSERT INTO ai_edit_lock_events (event_id, manuscript_id, branch_id, target_kind,
                 block_id, locked, sequence, recorded_at)
             SELECT '7d0e3c80-0000-4000-8000-000000000001', m.manuscript_id, w.branch_id,
                 'section', w.block_id, 1, 1000, '2026-12-24T10:00:00.000Z'
             FROM working_blocks w
             JOIN manuscript_branches b USING (branch_id)
             JOIN manuscripts m USING (manuscript_id)
             WHERE m.role = 'primary' AND w.kind = 'heading' AND w.block_id NOT IN
                 (SELECT block_id FROM ai_edit_lock_events)
             ORDER BY w.block_id LIMIT 1",
        )
        .unwrap();
    let new = Shelved::new();
    let report = import(&new.shelf, &folder).unwrap();
    let locked: Vec<(String, String)> = open(&folder)
        .prepare(
            "SELECT e.target_kind, coalesce(w.text, '') FROM ai_edit_lock_events e
             JOIN manuscripts m USING (manuscript_id)
             LEFT JOIN working_blocks w USING (branch_id, block_id)
             WHERE m.role = 'primary' AND e.locked = 1 AND NOT EXISTS (
                 SELECT 1 FROM ai_edit_lock_events l WHERE l.branch_id = e.branch_id
                 AND l.target_kind = e.target_kind AND l.block_id = e.block_id
                 AND l.sequence > e.sequence)
             ORDER BY 2",
        )
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    // 整节的锁只有标题上那一条备注：下面的行数相等就说明没有逐段铺开。
    assert_eq!(
        locked.iter().filter(|(kind, _)| kind == "section").count(),
        2
    );
    let mut noted = Vec::new();
    for (book, ..) in new.books() {
        new.book(book, |db| {
            let mut query = db
                .prepare("SELECT quote FROM marks WHERE body = '旧版曾锁定'")
                .unwrap();
            noted.extend(
                query
                    .query_map([], |row| row.get::<_, String>(0))
                    .unwrap()
                    .map(Result::unwrap),
            );
        });
    }
    noted.sort();
    let wanted: Vec<_> = locked.into_iter().map(|(_, text)| text).collect();
    assert_eq!(noted, wanted);
    assert!(report.notes.keys().any(|note| note.contains("不再阻止")));
}

pub(super) fn number(new: &Shelved, book: BookId, sql: &str) -> i64 {
    new.book(book, |db| db.query_row(sql, [], |row| row.get(0)).unwrap())
}

/// 样本里没有的情形：表情和组合字、首尾颠倒、漂移、原件丢失、读不出的行、不认识的表。
#[test]
fn damaged_and_unusual_rows_are_reported_and_the_rest_comes_over() {
    let folder = old_folder("0.8.2");
    let old = open(&folder);
    old.execute_batch("PRAGMA ignore_check_constraints = ON; PRAGMA foreign_keys = OFF")
        .unwrap();
    // 三条位置准确的批注，分别改成：落在表情后面、首尾颠倒、旧版记着漂移。
    let marks: Vec<(String, String, String)> = old
        .prepare(
            "SELECT k.mark_id, k.block_id, k.branch_id FROM editorial_marks k
             JOIN manuscripts m USING (manuscript_id)
             JOIN working_blocks w USING (branch_id, block_id)
             WHERE m.role = 'primary' AND k.anchor_state = 'exact' AND k.kind = 'annotation'
                 AND k.status = 'open'
             GROUP BY k.block_id ORDER BY k.mark_id LIMIT 3",
        )
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let [emoji, reversed, drifted] = &marks[..] else {
        panic!("样本里的批注不够")
    };
    old.execute(
        "UPDATE working_blocks SET text = '👨\u{200d}👩\u{200d}👧e\u{301}看这里' WHERE branch_id = ?1 AND block_id = ?2",
        [&emoji.2, &emoji.1],
    )
    .unwrap();
    old.execute(
        "UPDATE editorial_marks SET from_grapheme = 2, to_grapheme = 4, pinned_text = '看这'
         WHERE mark_id = ?1",
        [&emoji.0],
    )
    .unwrap();
    old.execute(
        "UPDATE editorial_marks SET from_grapheme = to_grapheme, to_grapheme = from_grapheme
         WHERE mark_id = ?1",
        [&reversed.0],
    )
    .unwrap();
    old.execute(
        "UPDATE editorial_marks SET anchor_state = 'drifted' WHERE mark_id = ?1",
        [&drifted.0],
    )
    .unwrap();
    old.execute_batch(
        "DROP TRIGGER book_brief_versions_no_update;
         UPDATE book_brief_versions SET canonical_json = '{' WHERE version = 1;
         CREATE TABLE something_new (id TEXT);
         INSERT INTO something_new VALUES ('1'), ('2');",
    )
    .unwrap();
    let (lost_digest, lost_key): (String, String) = old
        .query_row(
            "SELECT object_digest, relative_key FROM content_objects
             JOIN source_versions USING (object_digest) ORDER BY object_digest LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    drop(old);
    fs::remove_file(folder.join("objects").join(lost_key)).unwrap();

    let new = Shelved::new();
    let report = import(&new.shelf, &folder).unwrap();
    for one in &report.categories {
        if one.action == "导入" && one.stage == "core" {
            let told =
                one.imported + one.kept.values().sum::<u64>() + one.unmapped.values().sum::<u64>();
            assert_eq!(told, one.total, "{one:?}");
        }
    }
    let lost = |table: &str| -> u64 {
        report
            .category(table, "core")
            .unwrap()
            .unmapped
            .values()
            .sum()
    };
    assert_eq!(lost("book_brief_versions"), 1);
    assert_eq!(lost("source_versions"), 1, "{lost_digest}");
    assert_eq!(lost("editorial_marks"), 0);
    assert_eq!(report.category("something_new", "-").unwrap().total, 2);

    let state = |id: &str| -> (i64, String, i64, i64) {
        new.books()
            .iter()
            .find_map(|(book, ..)| {
                new.book(*book, |db| {
                    db.query_row(
                        "SELECT placed, quote, range_start, range_end FROM marks WHERE id = ?1",
                        [id],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                    )
                    .ok()
                })
            })
            .expect("标记没有丢")
    };
    // 家庭表情八个码元，组合字两个，都算一个字。
    assert_eq!(state(&emoji.0), (1, "看这".to_owned(), 10, 12));
    assert_eq!(state(&reversed.0).0, 0);
    assert_eq!(state(&drifted.0).0, 0);
    assert!(report.notes.keys().any(|note| note.contains("首尾颠倒")));
    let books = new.books();
    assert_eq!(books.len(), 4);
    assert!(
        books
            .iter()
            .any(|(book, ..)| number(&new, *book, "SELECT count(*) FROM rounds") > 1)
    );
}

#[test]
fn libraries_outside_the_known_range_are_refused_whole() {
    for (revision, code) in [
        (112, "LEGACY_VERSION_TOO_OLD"),
        (126, "LEGACY_VERSION_TOO_NEW"),
    ] {
        let folder = old_folder("0.8.2");
        open(&folder)
            .execute_batch(&format!("PRAGMA user_version = {revision}"))
            .unwrap();
        let before = files(&folder);
        let new = Shelved::new();
        let error = import(&new.shelf, &folder).unwrap_err();
        assert_eq!(error.code, code);
        assert_eq!(files(&folder), before);
        assert!(new.books().is_empty());
        assert!(!new.data.join("legacy").exists());
    }
    let new = Shelved::new();
    let empty = ai7_tests::new_data_dir();
    assert_eq!(
        import(&new.shelf, &empty).unwrap_err().code,
        "LEGACY_NOT_FOUND"
    );
    let broken = old_folder("0.8.2");
    fs::write(broken.join("store/ai7.sqlite"), vec![7; 8192]).unwrap();
    assert_eq!(
        import(&new.shelf, &broken).unwrap_err().code,
        "LEGACY_CORRUPT"
    );
    assert!(
        books::page(
            &mut new.shelf.library().read().unwrap(),
            &ReadBooks::default()
        )
        .unwrap()
        .0
        .items
        .is_empty()
    );
}

#[test]
fn history_keeps_its_times_and_no_key_reference_is_taken_for_a_key() {
    let folder = old_folder("0.8.2");
    let new = Shelved::new();
    let report = import(&new.shelf, &folder).unwrap();
    let old = open(&folder);
    let times = |sql: &str| -> Vec<i64> {
        let mut found: Vec<i64> = old
            .prepare(sql)
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        found.sort();
        found
    };

    let mut briefs = Vec::new();
    for (book, manuscript, _) in new.books() {
        let store = new.shelf.book(book);
        let mut reader = store.read().unwrap();
        let (page, _) = ai7_rules::briefs::page(&mut reader, manuscript, None).unwrap();
        briefs.extend(page.items.iter().map(|one| one.at));
    }
    briefs.sort();
    assert_eq!(
        briefs,
        times("SELECT unixepoch(recorded_at) FROM book_brief_versions")
    );

    let lists = {
        let mut reader = new.shelf.library().read().unwrap();
        let (page, _) = ai7_rules::word_lists::page(&mut reader, None).unwrap();
        page.lists
    };
    let reader = new.shelf.library().read().unwrap();
    let mut versions: Vec<i64> = lists
        .iter()
        .flat_map(|one| ai7_rules::word_lists::versions(&reader, &one.list.id).unwrap())
        .map(|one| one.at)
        .collect();
    versions.sort();
    assert_eq!(
        versions,
        times(
            "SELECT unixepoch(recorded_at) FROM house_word_list_versions
             UNION ALL SELECT unixepoch(v.recorded_at) FROM standard_table_versions v
             JOIN standard_tables t USING (table_id)\
             WHERE t.origin <> 'preinstalled' OR v.ordinal > 1"
        )
    );

    // 密钥不在旧库里；保险箱里的条目名原样带过来，同一台电脑上接着用。
    let wanted: Vec<String> = old
        .prepare("SELECT credential_reference FROM model_service_connections ORDER BY 1")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let settings: Vec<String> = new.library(|db| {
        db.prepare(
            "SELECT json_extract(value, '$.credential') FROM settings
             WHERE id LIKE 'model.connection.%' ORDER BY 1",
        )
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
    });
    assert_eq!(settings, wanted);
    assert!(
        report
            .notes
            .keys()
            .any(|note| note.contains("换了电脑要重新填写")),
        "{:?}",
        report.notes
    );
}
