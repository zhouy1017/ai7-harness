//! 坏的、丢的书库和原件：默认不写包并一次列全；同意后备份其余的，清单写明缺了什么。

use std::fs;

use ai7_protocol::error::{ErrorKind, StorageFailed};
use ai7_store::backup::{Damage, IfDamaged, Manifest, Outcome, Scope, Titled, Why};
use rusqlite::Connection;

use super::{BOOKS, Fixture, OWN, contents, hex, one, sha256, shelf, unpacked};

fn titled(at: usize) -> Titled {
    Titled {
        id: BOOKS[at].parse().unwrap(),
        title: OWN[at][1].into(),
    }
}

fn original() -> String {
    hex(&sha256("自拟的共用原件".as_bytes()))
}

/// 默认停下，列出的正是 `expected`；同意后写出能核过的包，清单里是同一份。
fn stopped_then_written(
    fixture: &Fixture,
    scope: Scope,
    expected: &[Damage],
) -> (Manifest, std::path::PathBuf) {
    let package = fixture.package();
    let copied = |path: &str| -> i64 {
        let connection = Connection::open(fixture.dir.join(path)).unwrap();
        one(&connection, "SELECT count(*) FROM copy_points")
    };
    let stopped = fixture.try_write(scope, &package, IfDamaged::Stop).unwrap();
    assert_eq!(stopped, Outcome::Damaged(expected.to_vec()));
    assert_eq!(fs::read_dir(package.parent().unwrap()).unwrap().count(), 0);
    assert_eq!(copied("library.sqlite"), 0, "没写包就没有东西抄出去");
    assert!(!fixture.dir.join("staging").exists());

    let outcome = fixture
        .try_write(scope, &package, IfDamaged::BackUpTheRest)
        .unwrap();
    let Outcome::Written(manifest) = outcome else {
        panic!("{outcome:?}");
    };
    assert_eq!(manifest.missing, expected);
    let go = &mut |_| std::ops::ControlFlow::Continue(());
    assert_eq!(ai7_store::backup::verify(&package, go).unwrap(), manifest);
    (manifest, package)
}

#[test]
fn broken_and_lost_book_files_are_all_listed_and_the_rest_can_be_saved() {
    let fixture = Fixture::new();
    let file = |at: usize| fixture.dir.join(format!("books/{}.sqlite", BOOKS[at]));
    // 再加三本：一本好的，一本里面的引用断了，一本文件是乱的。
    let extra = [3, 4, 5].map(|n| format!("00000000-0000-4000-8000-00000000000{n}"));
    for id in &extra {
        let book = id.parse().unwrap();
        let register = format!(
            "INSERT INTO books (id, manuscript, title) VALUES ('{id}', '稿{id}', '书{id}')"
        );
        let fill = format!(
            "INSERT INTO manuscripts (id, book) VALUES ('稿', '{id}');
             INSERT INTO paragraphs (id, manuscript, place, text) VALUES ('段', '稿', 0, '字')"
        );
        fixture
            .shelf
            .create_book(
                book,
                None,
                move |write| {
                    write
                        .execute_batch(&register)
                        .map_err(ai7_store::not_written)
                },
                |write| write.execute_batch(&fill).map_err(ai7_store::not_written),
                &mut |_| {},
            )
            .unwrap();
    }
    let path = |id: &str| fixture.dir.join(format!("books/{id}.sqlite"));
    let garbage = "根本不是数据库".repeat(100);
    fs::write(file(0), &garbage).unwrap();
    fs::remove_file(file(1)).unwrap();
    Connection::open(path(&extra[1]))
        .unwrap()
        .execute_batch("PRAGMA foreign_keys = OFF; DELETE FROM manuscripts")
        .unwrap();
    let dangling = fs::read(path(&extra[1])).unwrap();

    let damage = |id: &str, title: String, why| Damage::Book {
        book: Titled {
            id: id.parse().unwrap(),
            title,
        },
        why,
    };
    let expected = [
        damage(BOOKS[0], OWN[0][1].into(), Why::Unreadable),
        damage(BOOKS[1], OWN[1][1].into(), Why::Missing),
        damage(&extra[1], format!("书{}", extra[1]), Why::Corrupt),
    ];
    let (manifest, package) = stopped_then_written(&fixture, Scope::Library, &expected);
    // 坏文件原样还在。
    assert_eq!(fs::read(file(0)).unwrap(), garbage.as_bytes());
    assert_eq!(fs::read(path(&extra[1])).unwrap(), dangling);
    assert!(!file(1).exists());

    let kept: Vec<String> = manifest
        .books
        .iter()
        .map(|book| book.id.to_string())
        .collect();
    assert_eq!(kept, [extra[0].clone(), extra[2].clone()]);
    let files = contents(&package);
    assert_eq!(
        files
            .keys()
            .filter(|name| name.starts_with("books/"))
            .count(),
        2
    );
    // 坏掉的书的原件还好，照带。
    assert!(files.contains_key(&format!("originals/{}", original())));

    // 恢复出来：书目里还有它，打开时说文件不在，不是悄悄少一本。
    let into = unpacked(&package);
    let restored = shelf(&into);
    let library = restored.library().read().unwrap();
    assert_eq!(one::<i64>(&library, "SELECT count(*) FROM books"), 5);
    let error = restored.book(titled(0).id).opened().unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::BookMissing)
    );
    assert!(restored.book(extra[0].parse().unwrap()).opened().is_ok());

    // 单书包缺了这本书就什么也不剩：同意了也直接失败。
    for at in [0, 1] {
        let book = titled(at).id;
        let package = fixture.package();
        let error = fixture.try_write(Scope::Book { book }, &package, IfDamaged::BackUpTheRest);
        assert!(error.is_err());
        assert!(!package.exists());
    }
}

/// 原件坏了或丢了：整库包和单书包走同一条规则。
fn bad_original(spoil: impl Fn(&std::path::Path), why: Why) {
    let fixture = Fixture::new();
    let path = fixture.dir.join("originals").join(original());
    spoil(&path);
    let left = fs::read(&path).ok();
    let book: ai7_protocol::ids::BookId = titled(0).id;
    for (scope, books, included) in [
        (Scope::Library, vec![titled(0), titled(1)], 2),
        (Scope::Book { book }, vec![titled(0)], 1),
    ] {
        let expected = [Damage::Original {
            sha256: original(),
            books,
            why,
        }];
        let (manifest, package) = stopped_then_written(&fixture, scope, &expected);
        assert_eq!(manifest.books.len(), included);
        let files = contents(&package);
        assert!(!files.keys().any(|name| name.starts_with("originals/")));
        unpacked(&package);
        // 下一轮再看一次“没写包就什么也没记”。
        Connection::open(fixture.dir.join("library.sqlite"))
            .unwrap()
            .execute_batch("DELETE FROM copy_points")
            .unwrap();
    }
    assert_eq!(fs::read(&path).ok(), left);
}

#[test]
fn a_damaged_original_is_listed_with_its_books() {
    bad_original(
        |path| fs::write(path, "坏掉的原件").unwrap(),
        Why::DigestMismatch,
    );
}

#[test]
fn a_lost_original_is_listed_with_its_books() {
    bad_original(|path| fs::remove_file(path).unwrap(), Why::Missing);
}
