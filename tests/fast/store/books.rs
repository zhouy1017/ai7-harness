//! 建书：登记、临时文件、写稳换名、最后发布。

use std::{fs, sync::Arc, time::Duration};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::BookId,
};
use ai7_store::{
    not_written,
    queue::{DataDir, Write},
    shelf::{Making, Shelf},
};
use rusqlite::Connection;
use sha2::Digest as _;

use super::{failure, fill, kill, make_book, one, register};

#[test]
fn one_original_shared_by_two_books_is_stored_once() {
    let path = ai7_tests::new_data_dir();
    let shelf = Shelf::open(Arc::new(DataDir::lock(&path).unwrap()), |_| Ok(()));
    let original = path.join("原件.docx");
    fs::write(&original, "自拟的原件").unwrap();
    for _ in 0..2 {
        let id = BookId::random();
        make_book(&shelf, id, Some(&original), |write| {
            fill(write, id, &[], &[])
        })
        .unwrap();
    }
    // 第三本建不成，不能把前两本在用的原件带走。
    let error = make_book(
        &shelf,
        BookId::random(),
        Some(&original),
        |_| Err(failure()),
    );
    assert_eq!(error, Err(failure()));

    let kept: Vec<_> = fs::read_dir(path.join("originals"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert_eq!(kept.len(), 1);
    assert_eq!(fs::read(&kept[0]).unwrap(), "自拟的原件".as_bytes());
    let uses: i64 = one(shelf.library(), "SELECT count(*) FROM original_uses");
    assert_eq!(uses, 2);
    assert_eq!(fs::read_dir(path.join("books")).unwrap().count(), 2);
}

/// 规范文件、资料也用着同一份原件：书没有建成，不能把它带走。没有别处用的才删。
#[test]
fn an_original_a_material_uses_is_not_taken_away() {
    let used = [
        "INSERT INTO materials (id, use_state, title, kind, original) VALUES ('资料', 'undecided', '自拟', 'word', ?1)",
        "INSERT INTO standard_versions (id, standard, original) VALUES ('一版', '规范', ?1)",
        "DELETE FROM materials WHERE original = ?1",
    ];
    for (sql, kept) in used.into_iter().zip([1, 1, 0]) {
        let path = ai7_tests::new_data_dir();
        let shelf = Shelf::open(Arc::new(DataDir::lock(&path).unwrap()), |_| Ok(()));
        let original = path.join("原件.docx");
        fs::write(&original, "自拟的原件").unwrap();
        in_library(
            &shelf,
            "INSERT INTO standards (id, layer, title) VALUES ('规范', 'house', '自拟')",
        );
        let digest = sha2::Sha256::digest("自拟的原件").to_vec();
        let name: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        fs::create_dir_all(path.join("originals")).unwrap();
        fs::copy(&original, path.join("originals").join(name)).unwrap();
        shelf
            .library()
            .run(move |write| write.execute(sql, [&digest]).map(drop).map_err(not_written))
            .unwrap();
        let id = BookId::random();
        make_book(&shelf, id, Some(&original), |_| Err(failure())).unwrap_err();
        let found = fs::read_dir(path.join("originals")).unwrap().count();
        assert_eq!(found, kept, "{sql}");
    }
}

#[test]
fn a_book_that_cannot_be_filled_leaves_nothing_behind() {
    let path = ai7_tests::new_data_dir();
    let shelf = Shelf::open(Arc::new(DataDir::lock(&path).unwrap()), |_| Ok(()));
    let error = make_book(
        &shelf,
        BookId::random(),
        Some(&path.join("不在.docx")),
        |_| Ok(()),
    )
    .unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::Unreadable)
    );
    make_book(&shelf, BookId::random(), None, |_| Err(failure())).unwrap_err();
    assert_eq!(one::<i64>(shelf.library(), "SELECT count(*) FROM books"), 0);
    assert_eq!(fs::read_dir(path.join("books")).unwrap().count(), 0);
}

/// 文件被改了名字，里面其实是另一本书：不能当成这一本来读写。
#[test]
fn a_book_file_under_another_name_is_refused() {
    let path = ai7_tests::new_data_dir();
    let (one, two) = (BookId::random(), BookId::random());
    let dir = Arc::new(DataDir::lock(&path).unwrap());
    let shelf = Shelf::open(dir.clone(), |_| Ok(()));
    for id in [one, two] {
        make_book(&shelf, id, None, |write| fill(write, id, &[], &[])).unwrap();
    }
    fs::copy(dir.book(one), dir.book(two)).unwrap();
    assert!(shelf.book(one).opened().is_ok());
    assert_eq!(
        shelf.book(two).opened().unwrap_err().kind,
        ErrorKind::StorageFailed(StorageFailed::UnknownFormat)
    );
}

#[test]
fn a_kill_just_before_publishing_is_finished_on_the_next_start() {
    kill::making_killed("BookPlaced");
}

/// 书再多，取一页也只读这一页：两种排法都顺着索引走，不整表扫，也不另外排序。
#[test]
fn a_page_of_the_catalog_reads_only_that_page() {
    let shelf = Shelf::open(
        Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap()),
        |_| Ok(()),
    );
    for (after, order) in [
        ("(touched_at, id) < (9, 'x')", "touched_at DESC, id DESC"),
        (
            "(title_key, title, id) > ('x', 'x', 'x')",
            "title_key, title, id",
        ),
    ] {
        let reader = shelf.library().read().unwrap();
        let mut query = reader
            .prepare(&format!(
                "EXPLAIN QUERY PLAN SELECT id, title FROM books
                 WHERE state = 'ready' AND {after} ORDER BY {order} LIMIT 50"
            ))
            .unwrap();
        let steps: Vec<String> = query
            .query_map([], |row| row.get("detail"))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].starts_with("SEARCH books USING"), "{steps:?}");
    }
}

/// 建一本书，走到 `at` 的那一刻做 `then`。
pub(super) fn interrupted(
    shelf: &Shelf,
    id: BookId,
    at: Making,
    then: impl Fn(),
) -> Result<(), ServiceError> {
    shelf.create_book(
        id,
        None,
        move |write| register(write, id),
        |write| fill(write, id, &[], &[]),
        &mut |step| {
            if step == at {
                then();
            }
        },
    )
}

fn in_library(shelf: &Shelf, sql: &'static str) {
    let done = shelf
        .library()
        .run(move |write| write.execute_batch(sql).map_err(not_written));
    done.unwrap();
}

/// 书目里、盘上都只有这一本，重新打开以后也一样，准备中的也不留。
fn stays_the_only_one(shelf: Shelf, id: BookId, case: &str) {
    let dir = shelf.dir().clone();
    let check = |shelf: &Shelf| {
        let ready: String = one(
            shelf.library(),
            "SELECT group_concat(id) FROM books WHERE state = 'ready'",
        );
        assert_eq!(ready, id.to_string(), "{case}");
        assert!(shelf.book(id).opened().is_ok(), "{case}");
        let files = fs::read_dir(dir.book(id).parent().unwrap()).unwrap();
        let files = files.map(|file| file.unwrap().path());
        let books = files.filter(|file| file.extension().is_some_and(|end| end == "sqlite"));
        assert_eq!(books.collect::<Vec<_>>(), [dir.book(id)], "{case}");
    };
    check(&shelf);
    shelf.close(|_| Ok(())).unwrap();
    let shelf = Shelf::open(dir.clone(), |_| Ok(()));
    check(&shelf);
    let left: i64 = one(shelf.library(), "SELECT count(*) FROM books");
    assert_eq!(left, 1, "{case}");
}

/// 最后一步“改成建好了”没有写成：再来一次建得成，用原来的号、换一个号都一样；重新打开以后也只有一本。
/// 当场清不掉的也不例外，那时本社库多半还写不进去。
#[test]
fn a_book_that_failed_at_the_last_step_is_made_again_only_once() {
    const NOT_READY: &str = "CREATE TRIGGER not_ready BEFORE UPDATE OF state ON books
         BEGIN SELECT RAISE(ABORT, '写不进去'); END;";
    const NOT_GONE: &str = "CREATE TRIGGER not_gone BEFORE DELETE ON books
         BEGIN SELECT RAISE(ABORT, '写不进去'); END;";
    for (cleaned, same) in [(true, true), (true, false), (false, true), (false, false)] {
        let path = ai7_tests::new_data_dir();
        let dir = Arc::new(DataDir::lock(&path).unwrap());
        let shelf = Shelf::open(dir.clone(), |_| Ok(()));
        let original = path.join("原件.docx");
        fs::write(&original, "自拟的原件").unwrap();
        let id = BookId::random();
        let make = |shelf: &Shelf, id| {
            make_book(shelf, id, Some(&original), |write| {
                fill(write, id, &[], &[])
            })
        };
        in_library(&shelf, NOT_READY);
        if !cleaned {
            in_library(&shelf, NOT_GONE);
        }
        for _ in 0..2 {
            let error = make(&shelf, id).unwrap_err();
            assert_eq!(
                error.kind,
                ErrorKind::StorageFailed(StorageFailed::NothingWritten)
            );
            assert!(!dir.book(id).exists(), "{cleaned}");
        }
        in_library(
            &shelf,
            "DROP TRIGGER not_ready; DROP TRIGGER IF EXISTS not_gone",
        );

        let again = if same { id } else { BookId::random() };
        make(&shelf, again).unwrap();
        stays_the_only_one(shelf, again, &format!("{cleaned} {same}"));
    }
}

/// 最后一步的时候本社库正被别的程序占着，一个字也写不进去，连清掉都轮不到做：书库的文件照样不能留下。留着它，
/// 重新打开会当成建好了，编辑却以为没有建成，已经另建了一本。
#[test]
fn a_library_held_at_the_last_step_does_not_leave_a_second_book() {
    for same in [true, false] {
        let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
        let shelf = Shelf::open(dir.clone(), |_| Ok(()));
        // 被占着平时要等上几秒才算写不进去，这里不等。
        let at_once =
            |write: &mut Write<'_>| write.busy_timeout(Duration::ZERO).map_err(not_written);
        shelf.library().run(at_once).unwrap();
        let other = Connection::open(dir.library()).unwrap();
        let id = BookId::random();
        let error = interrupted(&shelf, id, Making::BookPlaced, || {
            assert!(dir.book(id).exists());
            other.execute_batch("BEGIN IMMEDIATE").unwrap();
        })
        .unwrap_err();
        assert_eq!(error.kind, failure().kind);
        assert_eq!(error.detail.as_deref(), Some("sqlite 5"));
        assert!(!dir.book(id).exists(), "{same}");
        drop(other);

        let again = if same { id } else { BookId::random() };
        make_book(&shelf, again, None, |write| fill(write, again, &[], &[])).unwrap();
        stays_the_only_one(shelf, again, &format!("{same}"));
    }
}

/// 本社库写不进去，书库的文件又被别的程序开着、删不掉：两样都清不掉，重新打开以后会列出来，所以只能说
/// 说不准，不能说没有建成。
#[cfg(windows)]
#[test]
fn a_book_that_cannot_be_cleared_is_not_said_to_be_missing() {
    let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
    let shelf = Shelf::open(dir.clone(), |_| Ok(()));
    let at_once = |write: &mut Write<'_>| write.busy_timeout(Duration::ZERO).map_err(not_written);
    shelf.library().run(at_once).unwrap();
    let other = Connection::open(dir.library()).unwrap();
    let id = BookId::random();
    // 开到它报错为止，不按秒数算。
    let held = std::cell::RefCell::new(None);
    let error = interrupted(&shelf, id, Making::BookPlaced, || {
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        held.replace(Some(super::paths::grip(&dir.book(id))));
    })
    .unwrap_err();
    drop(held);
    assert!(
        matches!(error.kind, ErrorKind::OutcomeUnknown(_)),
        "{error:?}"
    );
    drop(other);
    shelf.close(|_| Ok(())).unwrap();
    let shelf = Shelf::open(dir, |_| Ok(()));
    let listed: String = one(
        shelf.library(),
        "SELECT group_concat(id || state) FROM books",
    );
    assert_eq!(listed, format!("{id}ready"));
}

/// 最后一步说不准写没写成的：不当成没有建，文件留着。再来一次从头建，不多出一本；没有再来，重新打开时补上。
#[test]
fn a_book_whose_last_step_is_uncertain_is_never_doubled_or_lost() {
    // 改的时候没有事，提交的时候才不成。
    const UNSURE: &str = "CREATE TABLE there (id PRIMARY KEY);
         CREATE TABLE here (id REFERENCES there DEFERRABLE INITIALLY DEFERRED);
         CREATE TRIGGER unsure AFTER UPDATE OF state ON books
         BEGIN INSERT INTO here VALUES (1); END;";
    for again in [true, false] {
        let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
        let shelf = Shelf::open(dir.clone(), |_| Ok(()));
        let id = BookId::random();
        let make = |shelf: &Shelf| make_book(shelf, id, None, |write| fill(write, id, &[], &[]));
        in_library(&shelf, UNSURE);
        let error = make(&shelf).unwrap_err();
        assert!(
            matches!(error.kind, ErrorKind::OutcomeUnknown(_)),
            "{error:?}"
        );
        assert!(dir.book(id).exists());
        in_library(&shelf, "DROP TRIGGER unsure");
        if again {
            make(&shelf).unwrap();
        }
        shelf.close(|_| Ok(())).unwrap();
        let shelf = Shelf::open(dir, |_| Ok(()));
        let listed: String = one(
            shelf.library(),
            "SELECT group_concat(id || state) FROM books",
        );
        assert_eq!(listed, format!("{id}ready"), "{again}");
        assert!(shelf.book(id).opened().is_ok());
    }
}
