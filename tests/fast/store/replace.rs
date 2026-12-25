//! 重新打开一本书，换掉一本书，整套换掉。

use std::{
    fs,
    path::{Path, PathBuf},
};

use ai7_protocol::error::{ErrorKind, ServiceInterrupted, StorageFailed};
use ai7_store::not_written;

use super::{Fixture, kill, one};

const TEXT: &str = "SELECT text FROM paragraphs";

/// 把 `from` 这本书现在的库抄进 `to` 的 `incoming/`，当成同一本书的另一份。
fn prepare(from: &Fixture, to: &Fixture) -> PathBuf {
    from.book.close();
    let new = to.shelf.dir().incoming().join("books");
    fs::create_dir_all(&new).unwrap();
    let new = new.join(format!("{}.sqlite", to.id));
    fs::copy(from.shelf.dir().book(from.id), &new).unwrap();
    let book = rusqlite::Connection::open(&new).unwrap();
    let id = format!("UPDATE store_identity SET id = '{}'", to.id);
    book.execute_batch(&id).unwrap();
    book.close().unwrap();
    new
}

fn write(fixture: &Fixture, text: &str) {
    let sql = format!("UPDATE paragraphs SET text = '{text}'");
    fixture
        .shelf
        .book(fixture.id)
        .run(move |write| write.execute_batch(&sql).map_err(not_written))
        .unwrap();
}

#[test]
fn a_closed_book_opens_again_when_asked_for() {
    let fixture = Fixture::new(&["秋夜"]);
    fixture.book.close();
    let closed = ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten);
    assert_eq!(fixture.sql("SELECT 1").unwrap_err().kind, closed);
    assert_eq!(fixture.book.read().err().unwrap().kind, closed);
    write(&fixture, "冬夜");
    assert_eq!(one::<String>(&fixture.shelf.book(fixture.id), TEXT), "冬夜");

    // 整个关掉以后就真的不再打开。
    fixture.shelf.close(|_| Ok(())).unwrap();
    let after = fixture.shelf.book(fixture.id).opened();
    assert_eq!(after.unwrap_err().kind, closed);
}

#[test]
fn a_replaced_book_takes_writes_at_once() {
    let (fixture, other) = (Fixture::new(&["秋夜"]), Fixture::new(&["备份"]));
    let new = prepare(&other, &fixture);
    // 正在读的先读完，才轮到换。
    let reading = fixture.book.read().unwrap();
    let book = fixture.shelf.replace_book(fixture.id, |_| {});
    drop(reading);
    assert_eq!(one::<String>(&book, TEXT), "备份");
    write(&fixture, "接着写");
    assert_eq!(one::<String>(&book, TEXT), "接着写");
    assert!(!new.exists());

    // 上次换下来的还没有收走，不能盖掉它。
    let again = Fixture::new(&["又一份"]);
    prepare(&again, &fixture);
    let refused = fixture.shelf.replace_book(fixture.id, |_| {}).opened();
    assert_eq!(
        refused.unwrap_err().kind,
        ErrorKind::StorageFailed(StorageFailed::NothingWritten)
    );
    assert_eq!(
        one::<String>(&fixture.shelf.book(fixture.id), TEXT),
        "接着写"
    );
}

/// 换到第二件时挪不动：已经换过的第一件也退回去，仍是原来的一套。
/// 别的系统上，开着的文件也挪得动，造不出这种情形。
#[cfg(windows)]
#[test]
fn a_switch_that_cannot_finish_goes_back() {
    use ai7_store::shelf::Shelf;

    let (fixture, other) = (Fixture::new(&["秋夜"]), Fixture::new(&["备份"]));
    prepare(&other, &fixture);
    let dir = fixture.shelf.dir().clone();
    other.shelf.close(|_| Ok(())).unwrap();
    fs::copy(
        other.shelf.dir().library(),
        dir.incoming().join("library.sqlite"),
    )
    .unwrap();

    let busy = fs::File::open(dir.book(fixture.id)).unwrap();
    let error = fixture.shelf.replace_all(&mut |_| {}).unwrap_err();
    drop(busy);
    assert_eq!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::NothingWritten)
    );
    let id = fixture.id;
    drop(fixture);
    let shelf = Shelf::open(dir.clone(), |_| Ok(()));
    let title = "SELECT id FROM books";
    assert_eq!(one::<String>(shelf.library(), title), id.to_string());
    assert_eq!(one::<String>(&shelf.book(id), TEXT), "秋夜");
    let left = |folder: &Path| fs::read_dir(folder).unwrap().count();
    assert_eq!((left(&dir.incoming()), left(&dir.replaced())), (2, 0));
}

#[test]
fn a_kill_between_the_two_halves_of_a_switch_is_finished_on_the_next_start() {
    kill::replacing_killed("all", "In(0)");
}
