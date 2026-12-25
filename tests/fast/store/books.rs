//! 建书：登记、临时文件、写稳换名、最后发布。

use std::{fs, sync::Arc};

use ai7_protocol::{error::ErrorKind, error::StorageFailed, ids::BookId};
use ai7_store::{queue::DataDir, shelf::Shelf};

use super::{failure, fill, kill, make_book, one};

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
