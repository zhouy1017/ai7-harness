//! 换库的时候有文件被别的程序占着：一会儿就放开的等得到，一直占着的说得清。收旧库收到一半断了，下次接着收。

use std::{
    fs,
    ops::ControlFlow,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ops::backup::BackupScope,
};
use ai7_store::{
    backup::Scope,
    migrate::{self, BOOK, Format, Target},
    queue::{DataDir, DataDirError},
    restore::{self, Step, tidy},
    switch::Switching,
};
use rusqlite::{Connection, OpenFlags};

#[cfg(windows)]
use super::restoring::{cut_off_writing, sharing};
use super::{
    restoring::{Held, beside, cut_short},
    *,
};

const KEPT: &str = "换库前的备份.zip";
const IN_USE: ErrorKind = ErrorKind::StorageFailed(StorageFailed::InUse);
const LATER: &str = "UPDATE paragraphs SET text = '备份以后的。' WHERE id = '段0-0'";

fn first_book() -> PathBuf {
    Path::new("books").join(format!("{}.sqlite", BOOKS[0]))
}

/// 别的程序独占着一个库。丢掉它就是放开。
fn held(database: &Path) -> Held {
    #[cfg(windows)]
    return sharing(database, 0);
    #[cfg(not(windows))]
    {
        let busy = Connection::open(database).unwrap();
        busy.execute_batch("BEGIN IMMEDIATE").unwrap();
        Box::new(busy)
    }
}

/// `backups/` 里只有一份，收齐了：换以前的备份包，和换下来的 `file`。
fn kept_whole(dir: &Path, file: &Path) {
    let kept: Vec<_> = fs::read_dir(dir.join("backups"))
        .unwrap()
        .map(|folder| folder.unwrap().path())
        .collect();
    let [kept] = &kept[..] else {
        panic!("应当只有一份：{kept:?}");
    };
    let name = kept.file_name().unwrap().to_str().unwrap();
    assert!(name.starts_with("before-"), "{name}");
    assert!(kept.join(KEPT).is_file(), "{name}");
    assert!(kept.join("files").join(file).is_file(), "{name}");
    assert!(!dir.join("replaced").exists());
}

/// 杀毒软件把要挪的文件一个个占住一会儿：旧库、新库、标记、要收走的备份包，都等得到它放开，照样换成。
#[cfg(windows)]
#[test]
fn files_held_for_a_moment_do_not_stop_a_switch() {
    fn for_a_moment(path: PathBuf) {
        let (tell, told) = mpsc::channel();
        thread::spawn(move || {
            let held = sharing(&path, 3);
            tell.send(()).unwrap();
            thread::sleep(Duration::from_millis(400));
            drop(held);
        });
        told.recv().unwrap();
    }
    for scope in [BackupScope::Library, BackupScope::Book { book: book(0) }] {
        let mut machine = Machine::with_two_books();
        let package = machine.backup(Scope::Library);
        machine.edit(0, LATER);
        let (dir, book) = (machine.dir.clone(), first_book());
        let opened = machine.open(&package).unwrap();
        let done = opened
            .restore(machine.shelf(), scope, &mut |step| {
                match step {
                    Step::Switching(Switching::Marked) => {
                        for_a_moment(dir.join(&book));
                        for_a_moment(dir.join("incoming").join(&book));
                    }
                    Step::Switching(Switching::In(_)) => for_a_moment(dir.join("switching")),
                    Step::Switching(Switching::Done) => {
                        for_a_moment(dir.join("replaced").join(&book));
                        for_a_moment(dir.join("incoming").join(KEPT));
                    }
                    _ => {}
                }
                ControlFlow::Continue(())
            })
            .unwrap();
        drop(opened);
        assert!(Path::new(&done.replaced).ends_with(KEPT), "{done:?}");
        kept_whole(&dir, &book);
        if done.restarting {
            machine.restart();
        }
        assert!(machine.is_tidy(), "{scope:?}");
        assert_eq!(machine.texts(0)[0], "第一段。");
    }
}

/// 旧库旁边留着用过的回滚日志：和旧库一起挪走，换上来的旁边不留别人的日志。
#[test]
fn an_old_journal_leaves_with_its_library() {
    for scope in [BackupScope::Library, BackupScope::Book { book: book(0) }] {
        let mut machine = Machine::with_two_books();
        let package = machine.backup(Scope::Library);
        machine.close();
        let mut files = vec![first_book()];
        if scope == BackupScope::Library {
            files.push("library.sqlite".into());
        }
        for file in &files {
            // 头一个字节是零，说明用过了，不用再退回去。
            fs::write(beside(&machine.dir.join(file), "-journal"), [0; 512]).unwrap();
        }
        machine.restart();
        machine.restore(&package, scope).unwrap();
        let kept = fs::read_dir(machine.dir.join("backups")).unwrap().next();
        let kept = kept.unwrap().unwrap().path().join("files");
        for file in &files {
            assert!(!beside(&machine.dir.join(file), "-journal").exists());
            assert!(beside(&kept.join(file), "-journal").exists(), "{file:?}");
        }
        assert_eq!(machine.texts(0)[0], "第一段。");
    }
}

/// 合并时有一本书的日志正被别的程序占着：说正被占着，不说这本书读不出来。放开以后合得成。
#[cfg(windows)]
#[test]
fn a_book_held_during_a_merge_is_said_to_be_in_use() {
    let there = Machine::with_two_books();
    let mut here = there.copy();
    there.edit(
        0,
        "UPDATE paragraphs SET text = '那边改的。' WHERE id = '段0-0'",
    );
    let package = there.backup(Scope::Library);
    let first = here.dir.join(first_book());
    let hold = |here: &mut Machine, tail| {
        here.close();
        // 日志还在旁边，像上次没有关好的。
        cut_off_writing(
            &first,
            "UPDATE partition_versions SET version = version + 1",
        );
        here.start();
        sharing(&beside(&first, tail), 0)
    };
    for tail in ["-wal", "-shm"] {
        let opened = here.open(&package).unwrap();
        let held = hold(&mut here, tail);
        let error = opened.preview_merge(here.shelf(), &mut go).err().unwrap();
        assert_eq!(error.kind, IN_USE, "{tail}");
        drop(held);
        let seen = opened.preview_merge(here.shelf(), &mut go).unwrap();

        let held = hold(&mut here, tail);
        let error = here.apply(&opened, &seen, &[], None).unwrap_err();
        assert_eq!(error.kind, IN_USE, "{tail}");
        assert!(!here.shelf().closed());
        drop(held);
        assert_eq!(here.texts(0)[0], "第一段。");
    }
    here.merge(&package, None);
    assert_eq!(here.texts(0)[0], "那边改的。");
}

/// 自己正写着的时候，日志的索引上有自己加的锁：不是别的程序占着，坏了的不能因此说成被占着。
#[test]
fn our_own_writing_is_not_another_program() {
    let machine = Machine::with_two_books();
    let (inside, entered) = mpsc::channel();
    let (release, released) = mpsc::channel::<()>();
    let released = Mutex::new(released);
    thread::scope(|scope| {
        let writing = scope.spawn(|| {
            machine.shelf().library().run(move |write| {
                write
                    .execute_batch("UPDATE books SET number = '在写'")
                    .map_err(ai7_store::not_written)?;
                let _ = inside.send(());
                let _ = released.lock().unwrap().recv();
                Ok(())
            })
        });
        entered.recv().unwrap();
        let unreadable = ErrorKind::StorageFailed(StorageFailed::Unreadable).into();
        let in_use = restore::in_use(machine.shelf().dir(), &unreadable);
        release.send(()).unwrap();
        assert_eq!(in_use, None);
        writing.join().unwrap().unwrap();
    });
}

/// 只恢复一本，书已经换上，接着打开时正被别的程序占着：是恢复好了，不能报错让编辑以为没有恢复。用到它时
/// 再照实说正被占着，放开以后就是换上的那一份。
#[test]
fn a_book_switched_in_but_held_is_still_restored() {
    let machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(0, LATER);
    let file = machine.dir.join(first_book());
    let opened = machine.open(&package).unwrap();
    let mut busy = None;
    let one = BackupScope::Book { book: book(0) };
    let done = opened
        .restore(machine.shelf(), one, &mut |step| {
            if step == Step::Switching(Switching::Done) {
                busy = Some(held(&file));
            }
            ControlFlow::Continue(())
        })
        .unwrap();
    assert_eq!((done.books, done.restarting), (1, false));
    kept_whole(&machine.dir, &first_book());
    assert!(!machine.shelf().must_restart());
    let error = machine.shelf().book(book(0)).opened().unwrap_err();
    assert_eq!(error.kind, IN_USE, "{:?}", error.detail);
    drop(busy);
    assert_eq!(machine.texts(0)[0], "第一段。");
}

/// 换到一半，文件一直被别的程序占着，重新启动也换不完：说的是正被占用，不说数据目录用不了。放开以后接着换完。
#[cfg(windows)]
#[test]
fn a_switch_that_cannot_be_finished_is_said_to_be_held() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(0, LATER);
    let files = [
        machine.dir.join("switching"),
        machine.dir.join(first_book()),
    ];
    let opened = machine.open(&package).unwrap();
    let mut busy: Vec<Held> = Vec::new();
    let one = BackupScope::Book { book: book(0) };
    let error = opened
        .restore(machine.shelf(), one, &mut |step| {
            if step == Step::Switching(Switching::Marked) {
                busy = files.iter().map(|file| sharing(file, 3)).collect();
            }
            ControlFlow::Continue(())
        })
        .unwrap_err();
    assert!(matches!(error.kind, ErrorKind::OutcomeUnknown(_)));
    drop(opened);
    machine.close();
    let again = DataDir::lock(&machine.dir);
    assert!(matches!(again, Err(DataDirError::InUse)));
    drop(busy);
    machine.start();
    tidy(machine.shelf().dir()).unwrap();
    assert!(machine.is_tidy());
    assert_eq!(machine.texts(0)[0], "第一段。");
}

/// 标记里写的看不懂，不是被占着：等多久都没有用，不能让编辑去关别的软件。
#[test]
fn a_mark_that_makes_no_sense_is_not_a_held_file() {
    let dir = ai7_tests::new_data_dir();
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("switching"), "看不懂").unwrap();
    assert!(matches!(DataDir::lock(&dir), Err(DataDirError::Io(_))));
}

/// 旧库收不走，别的照样收拾：改到一半的库退回去，用不着的临时文件删掉；还没收走的一样也不许丢。能收了接着收。
#[test]
fn what_cannot_be_collected_does_not_stop_the_rest() {
    let mut machine = Machine::with_two_books();
    machine.close();
    let dir = machine.dir.clone();
    cut_short(&dir.join("library.sqlite"));
    let old = Path::new("books/换下来的.sqlite");
    for (folder, file) in [("replaced", old), ("incoming", Path::new(KEPT))] {
        let file = dir.join(folder).join(file);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, "旧的").unwrap();
    }
    fs::create_dir_all(dir.join("packages/旧的")).unwrap();
    // 这个位置上是一个文件，收不进去。
    fs::write(dir.join("backups"), "").unwrap();
    let locked = DataDir::lock(&dir).unwrap();
    assert!(tidy(&locked).is_err());
    assert!(dir.join("replaced").join(old).exists() && dir.join("incoming").join(KEPT).exists());
    assert!(!dir.join("packages").exists());
    let half = || -> rusqlite::Result<bool> {
        Connection::open_with_flags(
            dir.join("library.sqlite"),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?
        .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'half'")?
        .exists([])
    };
    assert_eq!(half(), Ok(false));

    fs::remove_file(dir.join("backups")).unwrap();
    tidy(&locked).unwrap();
    kept_whole(&dir, old);
    assert!(!dir.join("incoming").exists());
}

/// 收旧库收到一半断了，断在哪一步都一样：下次接着收进同一个文件夹，不多出空的，备份包和旧库不分在两处。
#[test]
fn collecting_cut_short_goes_on_in_the_same_folder() {
    for moved in 0..=2 {
        let dir = ai7_tests::new_data_dir();
        let keeping = dir.join("backups/keeping");
        fs::create_dir_all(&keeping).unwrap();
        let from = |at, before: &str| match moved >= at {
            true => keeping.clone(),
            false => dir.join(before),
        };
        let package = from(1, "incoming").join(KEPT);
        let old = match moved == 2 {
            true => keeping.join("files/library.sqlite"),
            false => dir.join("replaced/library.sqlite"),
        };
        for file in [package, old] {
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, "旧的").unwrap();
        }
        let locked = DataDir::lock(&dir).unwrap();
        for _ in 0..2 {
            tidy(&locked).unwrap();
            kept_whole(&dir, Path::new("library.sqlite"));
        }
    }
}

/// 换好了，旧库却一直被占着收不走：照样是恢复好了。重新启动以后收齐，只有一份。
#[cfg(windows)]
#[test]
fn an_old_library_held_for_good_is_collected_at_the_next_start() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    let opened = machine.open(&package).unwrap();
    let mut busy = None;
    let replaced = machine.dir.join("replaced").join(first_book());
    let one = BackupScope::Book { book: book(0) };
    opened
        .restore(machine.shelf(), one, &mut |step| {
            if step == Step::Switching(Switching::Done) {
                busy = Some(sharing(&replaced, 3));
            }
            ControlFlow::Continue(())
        })
        .unwrap();
    drop(opened);
    assert!(replaced.exists());
    machine.close();
    machine.start();
    assert!(tidy(machine.shelf().dir()).is_err());
    drop(busy);
    tidy(machine.shelf().dir()).unwrap();
    kept_whole(&machine.dir, &first_book());
    assert!(machine.is_tidy());
}

/// 头一次用到的书正在换成新格式，这时只换它这一本：等它开完、关掉了才换。Mac 上开着的文件也挪得动，
/// 不等的话，那条连接会接着去碰换上来的那一本旁边的日志。
#[test]
fn a_book_still_being_opened_is_closed_before_it_is_replaced() {
    /// R1 结束时的书库。
    const OLD: Format = Format {
        migrations: BOOK.migrations.split_at(8).0,
        ..BOOK
    };
    let mut machine = Machine::with_two_books();
    machine.close();
    let file = machine.dir.join(first_book());
    let incoming = machine.dir.join("incoming").join(first_book());
    fs::create_dir_all(incoming.parent().unwrap()).unwrap();
    fs::rename(&file, &incoming).unwrap();
    let target = Target {
        path: &file,
        copies: &machine.dir.join("copies"),
        low_water: 0,
    };
    let old = migrate::open(&target, &OLD, Some(BOOKS[0]), &mut |_| {}).unwrap();
    old.close().unwrap();
    machine.start();

    let (begin, begun) = mpsc::channel();
    let (release, released) = mpsc::channel::<()>();
    let opening = machine.shelf().open_book(book(0), move |_| {
        if begin.send(()).is_ok() {
            let _ = released.recv();
        }
    });
    begun.recv().unwrap();
    drop(begun);
    let switching = std::sync::Arc::new(AtomicBool::new(false));
    let seen = switching.clone();
    let store = machine
        .shelf()
        .replace_book(book(0), move |_| seen.store(true, Ordering::Relaxed));
    thread::sleep(Duration::from_millis(300));
    assert!(!switching.load(Ordering::Relaxed), "还开着就换了");
    release.send(()).unwrap();
    let opened: [Result<(), ServiceError>; 2] = [opening.opened(), store.opened()];
    assert_eq!(opened, [Ok(()), Ok(())]);
    assert!(switching.load(Ordering::Relaxed));
    assert_eq!(machine.texts(0)[0], "第一段。");
}
