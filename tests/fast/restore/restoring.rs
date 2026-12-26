//! 恢复。

use std::{
    fs,
    io::{Read, Write},
    ops::ControlFlow,
    path::{Path, PathBuf},
    sync::{Arc, mpsc},
    thread,
};

use ai7_protocol::{
    error::{Cancelled, ErrorKind, PackageRefused, ServiceInterrupted, StorageFailed},
    ids::PackageId,
    ops::{
        backup::BackupScope,
        restore::{BookHere, MergeBookResult},
    },
};
use ai7_store::{
    backup::{MANIFEST, SEAL, Scope},
    queue::DataDir,
    restore::{Package, Step, exclusive, library_unreadable, unlisted_books},
    shelf::Shelf,
    switch::Switching,
};
use serde_json::json;
use sha2::{Digest, Sha256};

use super::*;

/// 备份以后两边都动过：恢复回备份时点，换下来的那一份还能找回来，版本号比原来的都高。
#[test]
fn a_whole_restore_goes_back_and_the_replaced_library_can_be_brought_back() {
    let mut machine = Machine::with_two_books();
    machine.catalog("INSERT INTO settings (id, value, local) VALUES ('本机', '留着', 1)");
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '备份以后改的。' WHERE id = '段0-0'",
    );
    machine.add_book(2, "后来建的书", &["只在现在的库里。"]);
    let before = machine.text_version(0);

    let preview = machine
        .open(&package)
        .unwrap()
        .preview(machine.shelf())
        .unwrap();
    assert_eq!(preview.books[0].here, BookHere::NewerHere);
    assert_eq!(preview.books[1].here, BookHere::Same);
    assert_eq!(preview.only_here.len(), 1);
    assert_eq!(preview.only_here[0].title, "后来建的书");

    let opened = machine.open(&package).unwrap();
    let done = opened
        .restore(machine.shelf(), BackupScope::Library, &mut go)
        .unwrap();
    drop(opened);
    assert!(done.restarting && machine.shelf().closed());
    machine.restart();
    assert_eq!(machine.texts(0)[0], "第一段。");
    assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
    assert!(machine.text_version(0) > before, "本机草稿不能以为基线没变");
    assert_eq!(
        machine.in_library("SELECT value FROM settings WHERE local = 1"),
        ["留着"]
    );
    assert!(machine.is_tidy());

    // 换下来的那一份本身就是一个能用的备份包。
    let kept = PathBuf::from(done.replaced);
    assert!(kept.starts_with(machine.dir.join("backups")));
    machine.restore(&kept, BackupScope::Library).unwrap();
    assert_eq!(machine.texts(0)[0], "备份以后改的。");
    assert_eq!(machine.titles().len(), 3);
}

/// 只换一本：别的书不动，服务不用重启。
#[test]
fn restoring_one_book_leaves_the_others_alone() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '改甲。' WHERE id = '段0-0'",
    );
    machine.edit(
        1,
        "UPDATE paragraphs SET text = '改乙。' WHERE id = '段1-0'",
    );
    let before = machine.text_version(0);
    let restarting = machine
        .restore(&package, BackupScope::Book { book: book(0) })
        .unwrap();
    assert!(!restarting);
    assert_eq!(machine.texts(0)[0], "第一段。");
    assert_eq!(machine.texts(1)[0], "改乙。");
    assert!(machine.text_version(0) > before);
}

/// 现在库里没有的书，用单本备份找回来；别的书照旧。
#[test]
fn restoring_a_book_that_is_not_here_adds_it() {
    let source = Machine::with_two_books();
    source.catalog(&format!(
        "INSERT INTO people (id, name) VALUES ('人', '作者甲');
         INSERT INTO book_people (id, book, person, role) VALUES ('任', '{}', '人', 'author')",
        BOOKS[0]
    ));
    let package = source.backup(Scope::Book { book: book(0) });
    let mut machine = Machine::empty();
    machine.add_book(2, "本来就有的书", &["不动。"]);
    machine
        .restore(&package, BackupScope::Book { book: book(0) })
        .unwrap();
    assert_eq!(machine.titles(), ["秋夜集", "本来就有的书"]);
    assert_eq!(machine.texts(0).len(), 3);
    assert_eq!(machine.in_library("SELECT name FROM people"), ["作者甲"]);
}

/// 单本备份绝不拿去换整个书库。
#[test]
fn a_single_book_package_never_replaces_the_library() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Book { book: book(0) });
    let error = machine.restore(&package, BackupScope::Library).unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::PackageRefused(PackageRefused::OneBookOnly)
    );
    assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
}

/// 包坏了、被改过、里面的库多了别人塞的触发器：都在打开时就拒绝，现在的库不动。
#[test]
fn a_damaged_or_altered_package_is_refused() {
    let machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    let good = fs::read(&package).unwrap();
    let dir = ai7_tests::new_data_dir();
    let mut cut = good.clone();
    cut.truncate(good.len() / 2);
    let mut flipped = good.clone();
    flipped[good.len() / 3] ^= 1;
    for (name, bytes) in [("cut", cut), ("flipped", flipped), ("junk", b"x".to_vec())] {
        let path = dir.join(name);
        fs::File::create(&path).unwrap().write_all(&bytes).unwrap();
        let error = machine.open(&path).err().unwrap();
        assert_eq!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::PackageDamaged),
            "{name}"
        );
    }

    // 做包以前往库里塞一个触发器：包本身是完好的，结构不对。
    machine.edit(
        0,
        "CREATE TRIGGER planted AFTER UPDATE ON paragraphs BEGIN DELETE FROM marks; END",
    );
    let planted = machine.backup(Scope::Library);
    let error = machine.open(&planted).err().unwrap();
    assert_eq!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::PackageDamaged)
    );
    assert!(machine.is_tidy());
}

#[test]
fn a_full_disk_changes_nothing() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '现在的。' WHERE id = '段0-0'",
    );
    let opened = machine.open(&package).unwrap();
    machine.restart_full();
    let error = opened
        .restore(machine.shelf(), BackupScope::Library, &mut go)
        .unwrap_err();
    assert!(
        matches!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::DiskLow { .. })
        ),
        "{error:?}"
    );
    assert!(!machine.shelf().closed());
    assert_eq!(machine.texts(0)[0], "现在的。");
}

/// 换以前任何一步点“停下”，库原样，临时文件清掉，书照常能改。
#[test]
fn stopping_before_the_switch_changes_nothing() {
    let machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '现在的。' WHERE id = '段0-0'",
    );
    for stop_at in ["Saving", "Preparing"] {
        let opened = machine.open(&package).unwrap();
        let error = opened
            .restore(machine.shelf(), BackupScope::Library, &mut |step| {
                if format!("{step:?}").starts_with(stop_at) {
                    ControlFlow::Break(())
                } else {
                    ControlFlow::Continue(())
                }
            })
            .unwrap_err();
        assert_eq!(
            error.kind,
            ErrorKind::Cancelled(Cancelled::NothingWritten),
            "{stop_at}"
        );
        drop(opened);
        assert!(!machine.shelf().closed() && machine.is_tidy(), "{stop_at}");
        let kept = fs::read_dir(machine.dir.join("backups"));
        assert_eq!(kept.map_or(0, Iterator::count), 0, "{stop_at}");
    }
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '还能改。' WHERE id = '段0-0'",
    );
    assert_eq!(machine.texts(0)[0], "还能改。");
}

/// 备的途中现在的库又有人写：不能悄悄丢掉那一笔，整个不换。
#[test]
fn a_write_made_while_preparing_stops_the_restore() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    let opened = machine.open(&package).unwrap();
    let mut written = false;
    let error = opened
        .restore(machine.shelf(), BackupScope::Library, &mut |step| {
            if matches!(step, Step::Preparing { .. }) && !written {
                written = true;
                machine.edit(
                    1,
                    "UPDATE paragraphs SET text = '途中写的。' WHERE id = '段1-0'",
                );
            }
            ControlFlow::Continue(())
        })
        .unwrap_err();
    assert!(matches!(error.kind, ErrorKind::EditStale(_)), "{error:?}");
    drop(opened);
    if machine.shelf().closed() {
        machine.restart();
    }
    assert_eq!(machine.texts(1)[0], "途中写的。");
}

/// 做包时坏了一本：恢复整库时，现在库里还好的那一本留着。
#[test]
fn a_book_missing_from_the_package_is_not_thrown_away() {
    let mut machine = Machine::with_two_books();
    let file = machine
        .dir
        .join("books")
        .join(format!("{}.sqlite", BOOKS[1]));
    let good = fs::read(&file).unwrap();
    machine.restart();
    fs::write(&file, "坏了".repeat(2000)).unwrap();
    let package = machine.backup(Scope::Library);
    fs::write(&file, good).unwrap();
    let preview = machine
        .open(&package)
        .unwrap()
        .preview(machine.shelf())
        .unwrap();
    assert_eq!(preview.missing.len(), 1);
    assert!(preview.only_here.is_empty(), "缺了的不算只在这里");
    machine.restore(&package, BackupScope::Library).unwrap();
    assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
    assert_eq!(machine.texts(1).len(), 2);
}

/// 单本恢复的途中这本书又存了字：不能悄悄丢掉。从开始留副本起，到旧库关掉为止，哪一刻写的都算。
#[test]
fn a_write_made_while_restoring_one_book_stops_it() {
    let machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '备份以后的。' WHERE id = '段0-0'",
    );
    let first_saving = "Saving { done: 0, total: 300 }";
    let last_moment = "Preparing { done: 1, total: 1 }";
    for at in [first_saving, last_moment] {
        let opened = machine.open(&package).unwrap();
        let mut written = false;
        let typed = format!("途中写的，{at}。");
        let error = opened
            .restore(
                machine.shelf(),
                BackupScope::Book { book: book(0) },
                &mut |step| {
                    if format!("{step:?}") == at && !written {
                        written = true;
                        machine.edit(
                            0,
                            &format!("UPDATE paragraphs SET text = '{typed}' WHERE id = '段0-0'"),
                        );
                    }
                    ControlFlow::Continue(())
                },
            )
            .unwrap_err();
        assert!(
            written && matches!(error.kind, ErrorKind::EditStale(_)),
            "{at}: {error:?}"
        );
        drop(opened);
        assert_eq!(machine.texts(0)[0], typed);
        assert!(machine.is_tidy());
    }
    // 没换成，书照常能改。
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '还能改。' WHERE id = '段0-0'",
    );
    assert_eq!(machine.texts(0)[0], "还能改。");
}

/// 现在的本社库坏了，正是要从备份恢复的时候。
fn the_library_is_brought_back_from(spoil: impl Fn(&Path)) {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '备份以后改的。' WHERE id = '段0-0'",
    );
    let before = machine.text_version(0);
    machine.close();
    spoil(&machine.dir.join("library.sqlite"));
    machine.start();

    let opened = machine.open(&package).unwrap();
    assert!(library_unreadable(machine.shelf()).unwrap());
    let preview = opened.preview(machine.shelf()).unwrap();
    assert!(preview.library_unreadable);
    assert_eq!(preview.books.len(), 2);

    // 只能整库恢复。别的不做，也不动现在的文件。
    let one = opened.restore(
        machine.shelf(),
        BackupScope::Book { book: book(0) },
        &mut go,
    );
    assert!(matches!(one.unwrap_err().kind, ErrorKind::StorageFailed(_)));
    assert!(opened.preview_merge(machine.shelf(), &mut go).is_err());

    let done = opened
        .restore(machine.shelf(), BackupScope::Library, &mut go)
        .unwrap();
    drop(opened);
    assert!(done.restarting && machine.shelf().closed());
    machine.restart();
    assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
    assert_eq!(machine.texts(0)[0], "第一段。");
    assert!(machine.text_version(0) > before);
    assert!(machine.is_tidy());
    // 备份包做不出来，换下来的原文件还在：坏的本社库，和里面还有新改动的那本书。
    let kept = Path::new(&done.replaced);
    assert!(kept.starts_with(machine.dir.join("backups")), "{kept:?}");
    let name = format!("books/{}.sqlite", BOOKS[0]);
    let old = kept.join("files").join(name);
    let text: String = rusqlite::Connection::open(&old)
        .unwrap()
        .query_row("SELECT text FROM paragraphs ORDER BY place", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(text, "备份以后改的。");
}

#[test]
fn a_library_that_will_not_open_is_restored_whole() {
    the_library_is_brought_back_from(|library| {
        fs::write(library, "坏了".repeat(3000)).unwrap();
    });
}

/// 文件头是好的，打得开，里面有几页坏了：登记过的书、只留本机的设置，读到才知道。
#[test]
fn a_library_with_bad_pages_is_restored_whole() {
    for (table, with) in [
        ("settings", 0xAA),
        ("books", 0xAA),
        ("record_history", 0xAA),
        // 索引坏了，打开时报的是“没有写成”。
        ("writes_by_age", 0xAA),
        ("writes_by_age", 0),
    ] {
        the_library_is_brought_back_from(|library| {
            let (page, size): (u64, u64) = rusqlite::Connection::open(library)
                .unwrap()
                .query_row(
                    "SELECT rootpage, page_size FROM sqlite_schema, pragma_page_size
                     WHERE name = ?1",
                    [table],
                    |row| Ok((row.get::<_, u32>(0)?.into(), row.get::<_, u32>(1)?.into())),
                )
                .unwrap();
            let mut bytes = fs::read(library).unwrap();
            let from = ((page - 1) * size) as usize;
            bytes[from..from + size as usize].fill(with);
            fs::write(library, bytes).unwrap();
        });
    }
}

/// 总库文件不见了，或者只剩一个空文件：软件会先建一个空的，不能就此当成“书库是空的”。
#[test]
fn a_library_that_vanished_is_not_taken_for_an_empty_one() {
    for emptied in [false, true] {
        let mut machine = Machine::with_two_books();
        let package = machine.backup(Scope::Library);
        machine.edit(
            0,
            "UPDATE paragraphs SET text = '备份以后改的。' WHERE id = '段0-0'",
        );
        machine.add_book(2, "后来的书", &["后来的。"]);
        machine.close();
        let library = machine.dir.join("library.sqlite");
        fs::remove_file(&library).unwrap();
        if emptied {
            fs::write(&library, []).unwrap();
        }
        // 重启两次：建好空的总库以后也认得出来。
        machine.restart();
        machine.restart();

        assert!(library_unreadable(machine.shelf()).unwrap());
        assert_eq!(unlisted_books(machine.shelf()).unwrap().len(), 3);
        let opened = machine.open(&package).unwrap();
        let preview = opened.preview(machine.shelf()).unwrap();
        assert!(preview.library_unreadable);
        assert!(
            preview
                .books
                .iter()
                .all(|one| one.here == BookHere::Unreadable),
            "{:?}",
            preview.books
        );
        assert!(opened.preview_merge(machine.shelf(), &mut go).is_err());
        let done = opened
            .restore(machine.shelf(), BackupScope::Library, &mut go)
            .unwrap();
        drop(opened);
        machine.restart();
        assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
        assert!(!library_unreadable(machine.shelf()).unwrap());
        // 说的是文件夹，不是一个里面没有书的备份包。换下来的书都在里面。
        let kept = Path::new(&done.replaced);
        assert!(kept.is_dir(), "{kept:?}");
        for id in BOOKS {
            assert!(kept.join(format!("files/books/{id}.sqlite")).exists());
        }
    }
}

/// 总库好好的，只是 `books/` 里多出一个没有登记的文件：不算坏，照常恢复和合并，那个文件一直留着。
#[test]
fn a_stray_book_file_does_not_make_the_library_broken() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    assert_eq!(unlisted_books(machine.shelf()).unwrap(), [] as [PathBuf; 0]);
    let from = machine.dir.join(format!("books/{}.sqlite", BOOKS[0]));
    let stray = machine.dir.join(format!("books/{}.sqlite", BOOKS[2]));
    machine.close();
    fs::copy(from, &stray).unwrap();
    machine.restart();
    assert!(!library_unreadable(machine.shelf()).unwrap());
    assert_eq!(
        unlisted_books(machine.shelf()).unwrap(),
        std::slice::from_ref(&stray)
    );

    let preview = machine
        .open(&package)
        .unwrap()
        .preview(machine.shelf())
        .unwrap();
    assert!(!preview.library_unreadable);
    assert!(preview.books.iter().all(|one| one.here == BookHere::Same));

    let other = machine.copy();
    other.edit(0, "UPDATE paragraphs SET text = '改。' WHERE id = '段0-0'");
    machine.merge(&other.backup(Scope::Library), None);
    assert_eq!(machine.texts(0)[0], "改。");
    assert!(stray.exists());

    // 整库恢复换掉整个 `books/`，它跟着换下来的一起留着。
    let opened = machine.open(&package).unwrap();
    let done = opened
        .restore(machine.shelf(), BackupScope::Library, &mut go)
        .unwrap();
    drop(opened);
    let kept = Path::new(&done.replaced).join(format!("files/books/{}.sqlite", BOOKS[2]));
    assert!(kept.exists(), "{kept:?}");
}

/// 总库退回到旧的一份，书目里少了一本，它的文件还在、有备份以后写的字。包里正好有这本的旧稿：
/// 不能说现在没有它，也不能拿旧稿盖掉它。
#[test]
fn a_book_file_the_library_does_not_list_is_never_overwritten() {
    for broken in [false, true] {
        let mut machine = Machine::with_two_books();
        let library = machine.dir.join("library.sqlite");
        let older = machine.dir.join("旧的总库");
        machine.close();
        fs::copy(&library, &older).unwrap();
        machine.start();
        machine.add_book(2, "没登记的书", &["昨天的字。"]);
        let package = machine.backup(Scope::Library);
        let other = machine.copy();
        machine.edit(
            2,
            "UPDATE paragraphs SET text = '今天的字。' WHERE id = '段2-0'",
        );
        machine.close();
        fs::copy(&older, &library).unwrap();
        let file = machine.dir.join(format!("books/{}.sqlite", BOOKS[2]));
        if broken {
            fs::write(&file, "坏了".repeat(3000)).unwrap();
        }
        let before = fs::read(&file).unwrap();
        machine.restart();
        assert!(!library_unreadable(machine.shelf()).unwrap());

        // 预览。
        let opened = machine.open(&package).unwrap();
        let preview = opened.preview(machine.shelf()).unwrap();
        let here: Vec<_> = preview.books.iter().map(|one| one.here).collect();
        let at = preview
            .books
            .iter()
            .position(|one| one.book.id == book(2))
            .unwrap();
        assert_eq!(here[at], BookHere::Unreadable, "{here:?}");

        // 只恢复它：拒绝，什么都不动。
        let refused = opened
            .restore(
                machine.shelf(),
                BackupScope::Book { book: book(2) },
                &mut go,
            )
            .unwrap_err();
        assert_eq!(
            refused.kind,
            ErrorKind::StorageFailed(StorageFailed::Unreadable)
        );
        assert!(!machine.shelf().closed());
        assert_eq!(fs::read(&file).unwrap(), before);
        drop(opened);

        // 合并：别的书照合，它不算新增，不动。
        other.edit(
            0,
            "UPDATE paragraphs SET text = '那边改的。' WHERE id = '段0-0'",
        );
        let newer = other.backup(Scope::Library);
        let seen = machine.preview(&newer);
        let result = |at: usize| {
            let books = seen.books(None).items;
            let one = books.into_iter().find(|one| one.book.id == book(at));
            one.unwrap().result
        };
        assert_eq!(result(0), MergeBookResult::Updated);
        assert_eq!(result(2), MergeBookResult::Unreadable);
        machine.merge(&newer, None);
        assert_eq!(machine.texts(0)[0], "那边改的。");
        assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
        assert_eq!(
            unlisted_books(machine.shelf()).unwrap(),
            std::slice::from_ref(&file)
        );
        if broken {
            assert_eq!(fs::read(&file).unwrap(), before);
        } else {
            assert_eq!(machine.texts(2), ["今天的字。"]);
        }

        // 整库恢复是另一回事：说的是那个文件夹，今天的字在里面。备份包里没有它。
        let opened = machine.open(&package).unwrap();
        let done = opened
            .restore(machine.shelf(), BackupScope::Library, &mut go)
            .unwrap();
        drop(opened);
        machine.restart();
        assert_eq!(machine.texts(2), ["昨天的字。"]);
        let kept = Path::new(&done.replaced).join(format!("files/books/{}.sqlite", BOOKS[2]));
        if !broken {
            let text: String = rusqlite::Connection::open(&kept)
                .unwrap()
                .query_row("SELECT text FROM paragraphs", [], |row| row.get(0))
                .unwrap();
            assert_eq!(text, "今天的字。");
        }
        assert!(kept.exists());
    }
}

/// 真正第一次用：一本书也没有，照常恢复，不说总库坏了。
#[test]
fn a_first_use_is_not_taken_for_a_broken_library() {
    let package = Machine::with_two_books().backup(Scope::Library);
    let mut machine = Machine::empty();
    machine.restart();
    assert!(!library_unreadable(machine.shelf()).unwrap());
    let preview = machine
        .open(&package)
        .unwrap()
        .preview(machine.shelf())
        .unwrap();
    assert!(!preview.library_unreadable);
    assert!(preview.books.iter().all(|one| one.here == BookHere::Absent));
    machine.restore(&package, BackupScope::Library).unwrap();
    assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
}

/// 升级没成，可能只是一时写不了。文件自己读得出来，就不是坏了，不能引着编辑拿旧备份换掉它。
#[test]
fn a_library_that_only_failed_to_upgrade_is_not_a_broken_one() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.close();
    // 格式号退回一格，升级脚本会撞上已经有的表。
    let library = rusqlite::Connection::open(machine.dir.join("library.sqlite")).unwrap();
    let now: u32 = library
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    library
        .pragma_update(None, "user_version", now - 1)
        .unwrap();
    drop(library);
    machine.start();
    let failed = ErrorKind::StorageFailed(StorageFailed::UpgradeFailed);
    let error = library_unreadable(machine.shelf()).unwrap_err();
    assert_eq!(error.kind, failed);
    let opened = machine.open(&package).unwrap();
    assert!(opened.preview(machine.shelf()).is_err());
    assert!(
        opened
            .restore(machine.shelf(), BackupScope::Library, &mut go)
            .is_err()
    );
}

/// 磁盘满了写不成：文件是好的，照原因报错，不能说成坏了。
#[test]
fn a_library_that_could_not_be_written_is_not_a_broken_one() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.close();
    let failed = ErrorKind::StorageFailed(StorageFailed::NothingWritten);
    let dir = DataDir::lock(&machine.dir).unwrap().with_low_water(0);
    let why = failed.clone();
    let shelf = Shelf::open(Arc::new(dir), move |_| Err(why.into()));
    assert_eq!(library_unreadable(&shelf).unwrap_err().kind, failed);
    let opened = Package::open(&shelf, &package, PackageId::random(), &mut go).unwrap();
    assert!(opened.preview(&shelf).is_err());
    let restored = opened.restore(&shelf, BackupScope::Library, &mut go);
    assert_eq!(restored.unwrap_err().kind, failed);
}

/// 像上次被强杀的那样：写过的还在旁边的日志里，没有并回库里。
fn cut_off(database: &Path) {
    cut_off_writing(
        database,
        "INSERT OR REPLACE INTO service_runs (epoch) VALUES ('上次')",
    );
}

pub(super) fn cut_off_writing(database: &Path, sql: &str) {
    let aside = ai7_tests::new_data_dir();
    fs::create_dir_all(&aside).unwrap();
    let live = rusqlite::Connection::open(database).unwrap();
    live.execute_batch(sql).unwrap();
    for (tail, to) in [("", "库"), ("-wal", "日志")] {
        fs::copy(beside(database, tail), aside.join(to)).unwrap();
    }
    drop(live);
    for (tail, from) in [("", "库"), ("-wal", "日志")] {
        fs::copy(aside.join(from), beside(database, tail)).unwrap();
    }
    fs::write(beside(database, "-shm"), "").unwrap();
    assert!(fs::metadata(beside(database, "-wal")).unwrap().len() > 0);
}

pub(super) fn beside(database: &Path, tail: &str) -> PathBuf {
    let mut name = database.as_os_str().to_owned();
    name.push(tail);
    name.into()
}

/// 别的程序占着文件。丢掉它就是放开。
pub(super) type Held = Box<dyn std::any::Any>;

/// 开着文件，只许别人照 `share` 那样开：0 是谁也不许开，1 是只许读，3 是不许改名和删除。
#[cfg(windows)]
pub(super) fn sharing(path: &Path, share: u32) -> Held {
    use std::os::windows::fs::OpenOptionsExt;
    let mut open = fs::OpenOptions::new();
    Box::new(open.read(true).share_mode(share).open(path).unwrap())
}

/// 整个文件加锁：别人开得了，一个字节也读不了。
#[cfg(windows)]
fn all_locked(path: &Path) -> Held {
    let file = fs::File::open(path).unwrap();
    file.try_lock().unwrap();
    Box::new(file)
}

/// 总库正被别的程序占着：读不了的、只是写不了的、Windows 上连开都不让开的，都说正被占着。占的是上次没有
/// 关好、留在旁边的日志也一样。不说坏了，也不拿备份换掉它；那边放开以后一切照旧。
#[test]
fn a_library_held_by_another_program_is_not_a_broken_one() {
    fn locked(library: &Path, sql: &str) -> Held {
        let holding = rusqlite::Connection::open(library).unwrap();
        holding.execute_batch(sql).unwrap();
        Box::new(holding)
    }
    type Way = (&'static str, fn(&Path) -> Held);
    let ways: &[Way] = &[
        ("读写都占着", |library| {
            let everything = "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE a (a)";
            locked(library, everything)
        }),
        ("正在写", |library| locked(library, "BEGIN IMMEDIATE")),
        #[cfg(windows)]
        ("独占", |library| sharing(library, 0)),
        #[cfg(windows)]
        ("只许读", |library| sharing(library, 1)),
        #[cfg(windows)]
        ("整个加锁", all_locked),
        #[cfg(windows)]
        ("日志独占", |library| {
            sharing(&beside(library, "-wal"), 0)
        }),
        #[cfg(windows)]
        ("日志只许读", |library| {
            sharing(&beside(library, "-wal"), 1)
        }),
        #[cfg(windows)]
        ("日志整个加锁", |library| {
            all_locked(&beside(library, "-wal"))
        }),
        #[cfg(windows)]
        ("日志的索引独占", |library| {
            sharing(&beside(library, "-shm"), 0)
        }),
        #[cfg(windows)]
        ("日志的索引只许读", |library| {
            sharing(&beside(library, "-shm"), 1)
        }),
    ];
    // 每一种都要等数据库自己重试完，一起做。
    thread::scope(|scope| {
        for (way, hold) in ways {
            scope.spawn(move || is_said_to_be_in_use(way, *hold));
        }
    });
}

fn is_said_to_be_in_use(way: &str, hold: fn(&Path) -> Held) {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.close();
    let library = machine.dir.join("library.sqlite");
    cut_off(&library);
    let held = hold(&library);
    // 服务开库以后头一件事就是写：记下自己开始了。
    let dir = DataDir::lock(&machine.dir).unwrap().with_low_water(0);
    let shelf = Shelf::open(Arc::new(dir), |write| {
        write
            .execute_batch("CREATE TABLE begun (a); DROP TABLE begun")
            .map_err(ai7_store::not_written)
    });
    let in_use = ErrorKind::StorageFailed(StorageFailed::InUse);
    let error = library_unreadable(&shelf).expect_err(way);
    assert_eq!(error.kind, in_use, "{way}: {:?}", error.detail);
    let opened = Package::open(&shelf, &package, PackageId::random(), &mut go).unwrap();
    let restored = opened.restore(&shelf, BackupScope::Library, &mut go);
    assert_eq!(restored.unwrap_err().kind, in_use, "{way}");
    // 那边放开了，这里还没有重新打开：照样不许换掉它。
    drop(held);
    let restored = opened.restore(&shelf, BackupScope::Library, &mut go);
    assert!(restored.is_err() && !shelf.closed(), "{way}: {restored:?}");
    drop((opened, shelf));
    machine.restart();
    assert!(!library_unreadable(machine.shelf()).unwrap(), "{way}");
    assert_eq!(machine.titles(), ["秋夜集", "渡口"], "{way}");
}

/// 给现在的库留副本的时候，它忽然被别的程序占着、读不了：不是坏了，不能不留备份包就换掉它。
#[cfg(windows)]
#[test]
fn what_cannot_be_kept_because_it_is_held_is_not_replaced() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    let one = BackupScope::Book { book: book(0) };
    let books = machine.dir.join("books");
    for (scope, database) in [
        (BackupScope::Library, machine.dir.join("library.sqlite")),
        (one, books.join(format!("{}.sqlite", BOOKS[0]))),
    ] {
        machine.edit(
            0,
            "UPDATE paragraphs SET text = '备份以后的。' WHERE id = '段0-0'",
        );
        machine.catalog("UPDATE books SET number = '备份以后的' WHERE state = 'ready'");
        let opened = machine.open(&package).unwrap();
        let mut held = None;
        let restored = opened.restore(machine.shelf(), scope, &mut |step| {
            match step {
                Step::Saving { done: 0, .. } if held.is_none() => {
                    held = Some(all_locked(&beside(&database, "-wal")));
                }
                Step::Preparing { .. } => held = None,
                _ => {}
            }
            ControlFlow::Continue(())
        });
        let in_use = ErrorKind::StorageFailed(StorageFailed::InUse);
        assert_eq!(restored.unwrap_err().kind, in_use, "{scope:?}");
        drop((held, opened));
        assert!(!machine.shelf().closed() && machine.is_tidy());
        machine.restart();
        assert_eq!(machine.texts(0)[0], "备份以后的。");
    }
}

/// 换上去的库已经是服务平时用的那种日志，头一次打开不用再改写它。要是还得改，改到一半断了，旁边就留下一份
/// 只读打不开的库，好好的书会被说成坏了。
#[test]
fn what_is_switched_in_needs_no_rewriting_at_its_first_opening() {
    for scope in [BackupScope::Library, BackupScope::Book { book: book(0) }] {
        let mut machine = Machine::with_two_books();
        let package = machine.backup(Scope::Library);
        let opened = machine.open(&package).unwrap();
        let mut seen = Vec::new();
        opened
            .restore(machine.shelf(), scope, &mut |step| {
                if step == Step::Switching(Switching::Done) {
                    let mut files = vec![machine.dir.join(format!("books/{}.sqlite", BOOKS[0]))];
                    if scope == BackupScope::Library {
                        files.push(machine.dir.join("library.sqlite"));
                        files.push(machine.dir.join(format!("books/{}.sqlite", BOOKS[1])));
                    }
                    for file in files {
                        // 文件头的第 18、19 个字节，2 是写前日志，1 是回滚日志。
                        seen.push(fs::read(&file).unwrap()[18..20].to_vec());
                        for log in ["-wal", "-shm", "-journal"] {
                            assert!(!beside(&file, log).exists(), "{scope:?} {log}");
                        }
                    }
                }
                ControlFlow::Continue(())
            })
            .unwrap();
        assert!(
            !seen.is_empty() && seen.iter().all(|mode| *mode == [2, 2]),
            "{scope:?}: {seen:?}"
        );
        drop(opened);
        machine.restart();
        assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
    }
}

/// 改到一半断了：库里已经是改了一半的，旁边留着回滚日志。
pub(super) fn cut_short(database: &Path) {
    let aside = ai7_tests::new_data_dir();
    fs::create_dir_all(&aside).unwrap();
    let live = rusqlite::Connection::open(database).unwrap();
    // 改得比缓存多，改到一半的页就已经写进库里了。
    live.execute_batch(
        "PRAGMA journal_mode = DELETE; PRAGMA cache_size = 5; BEGIN;
         CREATE TABLE half (a);
         WITH RECURSIVE n (x) AS (VALUES (1) UNION ALL SELECT x + 1 FROM n LIMIT 300)
         INSERT INTO half SELECT randomblob(2000) FROM n;",
    )
    .unwrap();
    for (tail, to) in [("", "库"), ("-journal", "日志")] {
        fs::copy(beside(database, tail), aside.join(to)).unwrap();
    }
    drop(live);
    for (tail, from) in [("", "库"), ("-journal", "日志")] {
        fs::copy(aside.join(from), beside(database, tail)).unwrap();
    }
}

/// 上次改到一半断了，旁边留着回滚日志：启动时先退回去，再说库好不好。总库和书都一样。
#[test]
fn a_change_cut_short_is_taken_back_before_the_library_is_judged() {
    let mut machine = Machine::with_two_books();
    machine.close();
    let first = machine.dir.join(format!("books/{}.sqlite", BOOKS[0]));
    for database in [machine.dir.join("library.sqlite"), first] {
        cut_short(&database);
    }
    ai7_store::restore::tidy(&DataDir::lock(&machine.dir).unwrap()).unwrap();
    machine.start();
    assert!(!library_unreadable(machine.shelf()).unwrap());
    assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
    assert_eq!(machine.texts(0)[0], "第一段。");
    let half = "SELECT name FROM sqlite_schema WHERE name = 'half'";
    assert!(machine.in_library(half).is_empty() && machine.in_book(0, half).is_empty());
}

/// 只换一本，标记写下以后换不完、也退不回去：重启时会接着换完，所以这以前谁也不能再往这本书里写，
/// 不然写成了的字一重启就没了。别的书照常。
#[cfg(windows)]
#[test]
fn a_book_left_half_switched_takes_no_more_writing() {
    for mark_only in [true, false] {
        let mut machine = Machine::with_two_books();
        let package = machine.backup(Scope::Library);
        machine.edit(
            0,
            "UPDATE paragraphs SET text = '备份以后的。' WHERE id = '段0-0'",
        );
        let mut files = vec![machine.dir.join("switching")];
        if !mark_only {
            files.push(machine.dir.join(format!("books/{}.sqlite", BOOKS[0])));
        }
        let opened = machine.open(&package).unwrap();
        let one = BackupScope::Book { book: book(0) };
        let mut held: Vec<Held> = Vec::new();
        let error = opened
            .restore(machine.shelf(), one, &mut |step| {
                if step == Step::Switching(Switching::Marked) {
                    held = files.iter().map(|file| sharing(file, 3)).collect();
                }
                ControlFlow::Continue(())
            })
            .unwrap_err();
        assert!(
            matches!(error.kind, ErrorKind::OutcomeUnknown(_)),
            "{mark_only}: {error:?}"
        );
        drop((held, opened));

        let shelf = machine.shelf();
        assert!(shelf.must_restart() && !shelf.closed(), "{mark_only}");
        let interrupted = ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten);
        for _ in 0..2 {
            let refused = shelf.book(book(0)).run(|_| Ok(())).unwrap_err();
            assert_eq!(refused.kind, interrupted, "{mark_only}");
        }
        // 备份、恢复、合并也都等重启以后。
        let refused = exclusive(shelf, &mut go).err().unwrap();
        assert_eq!(refused.kind, interrupted, "{mark_only}");
        machine.edit(
            1,
            "UPDATE paragraphs SET text = '别的书。' WHERE id = '段1-0'",
        );

        machine.restart();
        ai7_store::restore::tidy(machine.shelf().dir()).unwrap();
        assert!(!machine.shelf().must_restart() && machine.is_tidy());
        assert_eq!(machine.texts(0)[0], "第一段。");
        assert_eq!(machine.texts(1)[0], "别的书。");
        machine.edit(
            0,
            "UPDATE paragraphs SET text = '还能改。' WHERE id = '段0-0'",
        );
        assert_eq!(machine.texts(0)[0], "还能改。");
    }
}

/// 恢复、合并、备份、清理来历同时只做一件：后来的等着，等的时候叫得停；等到时整套库已经换过了，
/// 就什么也不做，请人重来。
#[test]
fn only_one_of_them_works_at_a_time() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    let opened = machine.open(&package).unwrap();
    let first = exclusive(machine.shelf(), &mut go).unwrap();
    let error = opened
        .restore(machine.shelf(), BackupScope::Library, &mut |step| {
            assert_eq!(step, Step::Waiting, "前一件还没有做完");
            ControlFlow::Break(())
        })
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Cancelled(Cancelled::NothingWritten));
    drop(first);

    let (waits, waiting) = mpsc::channel();
    thread::scope(|scope| {
        let (machine, opened) = (&machine, &opened);
        let mut second = None;
        opened
            .restore(machine.shelf(), BackupScope::Library, &mut |step| {
                if matches!(step, Step::Saving { done: 0, .. }) {
                    let waits = waits.clone();
                    second = Some(scope.spawn(move || {
                        exclusive(machine.shelf(), &mut |step| {
                            waits.send(step).unwrap();
                            ControlFlow::Continue(())
                        })
                        .map(drop)
                    }));
                    assert_eq!(waiting.recv().unwrap(), Step::Waiting);
                }
                ControlFlow::Continue(())
            })
            .unwrap();
        let late = second.unwrap().join().unwrap().unwrap_err();
        assert_eq!(
            late.kind,
            ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten)
        );
    });
    drop(opened);
    machine.restart();
    assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
}

/// 比现在新的软件存的库不是坏了，不能趁机换掉。
#[test]
fn a_library_from_a_newer_program_is_not_taken_for_a_broken_one() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.close();
    rusqlite::Connection::open(machine.dir.join("library.sqlite"))
        .unwrap()
        .pragma_update(None, "user_version", 999)
        .unwrap();
    machine.start();
    let opened = machine.open(&package).unwrap();
    assert!(library_unreadable(machine.shelf()).is_err());
    assert!(opened.preview(machine.shelf()).is_err());
    assert!(
        opened
            .restore(machine.shelf(), BackupScope::Library, &mut go)
            .is_err()
    );
}

/// 收在“删掉的书”里的，恢复会盖掉它：要说现在有它，也要说备份以后改过没有。读不出来的不能说成没有。
#[test]
fn removed_and_unreadable_books_are_told_from_absent_ones() {
    let mut machine = Machine::with_two_books();
    machine.add_book(2, "第三本", &["第三本的字。"]);
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '删掉以前改的。' WHERE id = '段0-0'",
    );
    for at in [0, 1] {
        machine.catalog(&format!(
            "UPDATE books SET state = 'removed' WHERE id = '{}'",
            BOOKS[at]
        ));
    }
    let third = machine
        .dir
        .join("books")
        .join(format!("{}.sqlite", BOOKS[2]));
    machine.close();
    fs::write(third, "坏了".repeat(2000)).unwrap();
    machine.start();

    let preview = machine
        .open(&package)
        .unwrap()
        .preview(machine.shelf())
        .unwrap();
    let seen: Vec<_> = preview
        .books
        .iter()
        .map(|one| (one.book.id, one.here, one.removed))
        .collect();
    assert_eq!(
        seen,
        [
            (book(0), BookHere::NewerHere, true),
            (book(1), BookHere::Same, true),
            (book(2), BookHere::Unreadable, false),
        ]
    );
    assert!(!preview.library_unreadable && preview.only_here.is_empty());

    // 恢复让它回到书库，删掉以前较新的那一份还在换下来的备份包里。
    let opened = machine.open(&package).unwrap();
    let one = BackupScope::Book { book: book(0) };
    let done = opened.restore(machine.shelf(), one, &mut go).unwrap();
    drop(opened);
    machine.restart();
    assert_eq!(machine.titles(), ["秋夜集", "第三本"]);
    assert_eq!(machine.texts(0)[0], "第一段。");
    machine.restore(Path::new(&done.replaced), one).unwrap();
    assert_eq!(machine.texts(0)[0], "删掉以前改的。");
}

/// 书目里多出一本，包里没有它的书库，清单也没说缺：换上去就是一本打不开的书，打开时就拒绝。
#[test]
fn a_catalog_that_lists_more_books_than_the_package_is_refused() {
    let mut machine = Machine::with_two_books();
    let book = machine
        .dir
        .join("books")
        .join(format!("{}.sqlite", BOOKS[1]));
    machine.close();
    fs::remove_file(book).unwrap();
    machine.start();
    let honest = machine.backup(Scope::Library);
    assert_eq!(
        machine
            .open(&honest)
            .unwrap()
            .preview(machine.shelf())
            .unwrap()
            .missing
            .len(),
        1
    );

    // 原样重做一遍，还打得开；把“缺了哪本”从清单里抹掉，就打不开了。
    let same = repacked(&honest, |_| {});
    assert!(machine.open(&same).is_ok());
    let silent = repacked(&honest, |manifest| manifest["missing"] = json!([]));
    let error = machine.open(&silent).err().unwrap();
    assert_eq!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::PackageDamaged)
    );
}

/// 改过清单、重新封好的包，封条对得上。
fn repacked(package: &Path, change: impl FnOnce(&mut serde_json::Value)) -> PathBuf {
    let mut zip = zip::ZipArchive::new(fs::File::open(package).unwrap()).unwrap();
    let to = ai7_tests::new_data_dir().join("重做的.zip");
    let mut out = zip::ZipWriter::new(fs::File::create(&to).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    let mut change = Some(change);
    for at in 0..zip.len() {
        let mut entry = zip.by_index(at).unwrap();
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).unwrap();
        let name = entry.name().unwrap().to_string();
        if name == MANIFEST {
            let mut manifest = serde_json::from_slice(&bytes).unwrap();
            change.take().unwrap()(&mut manifest);
            bytes = serde_json::to_vec(&manifest).unwrap();
        }
        out.start_file(name, options).unwrap();
        out.write_all(&bytes).unwrap();
    }
    out.set_comment(format!("{SEAL}{}", "0".repeat(64)))
        .unwrap();
    out.finish().unwrap();
    let mut bytes = fs::read(&to).unwrap();
    bytes.truncate(bytes.len() - SEAL.len() - 64);
    let digest = Sha256::digest(&bytes);
    let digest: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    bytes.extend_from_slice(format!("{SEAL}{digest}").as_bytes());
    fs::write(&to, bytes).unwrap();
    to
}
