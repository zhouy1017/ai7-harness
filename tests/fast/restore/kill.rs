//! 强杀：子进程做到指定的一步停住，杀掉，重开后库要么全旧、要么全新。`tests/extended/restore/` 也用。

use std::{
    env,
    io::{BufRead, BufReader},
    ops::ControlFlow,
    path::Path,
    process::{Command, Stdio},
};

use ai7_protocol::{
    ids::PackageId,
    ops::{backup::BackupScope, restore::MergeSide},
};
use ai7_store::{
    backup::Scope,
    restore::{Package, Step},
};

use super::*;

const DIR: &str = "AI7_KILL_DIR";
const PACKAGE: &str = "AI7_KILL_PACKAGE";
const AT: &str = "AI7_KILL_AT";
/// 有它是合并，没有是整库恢复。
const MERGE: &str = "AI7_KILL_MERGE";

/// 子进程入口。平时什么也不做。
#[test]
fn child() {
    let (Ok(at), Some(dir), Some(package)) = (env::var(AT), env::var_os(DIR), env::var_os(PACKAGE))
    else {
        return;
    };
    let shelf = shelf(Path::new(&dir), Some(0));
    let id = PackageId::random();
    let package = Package::open(&shelf, Path::new(&package), id, &mut go).unwrap();
    let mut halt = |step: Step| {
        if format!("{step:?}") == at {
            println!("\n停住了");
            loop {
                std::thread::park();
            }
        }
        ControlFlow::Continue(())
    };
    if env::var_os(MERGE).is_some() {
        let seen = package.preview_merge(&shelf, &mut go).unwrap();
        let theirs = Some(MergeSide::Theirs);
        package
            .apply_merge(&shelf, &seen, &[], theirs, &mut halt)
            .unwrap();
    } else {
        package
            .restore(&shelf, BackupScope::Library, &mut halt)
            .unwrap();
    }
    panic!("没有停在 {at}");
}

/// 让子进程在 `dir` 上做到 `at` 时停住，再杀掉。
pub fn kill_at(dir: &Path, package: &Path, at: &str, merge: bool) {
    let (_, module) = module_path!().split_once("::").unwrap();
    let mut command = Command::new(env::current_exe().unwrap());
    command
        .args([&format!("{module}::child"), "--exact", "--nocapture"])
        .env(DIR, dir)
        .env(PACKAGE, package)
        .env(AT, at)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if merge {
        command.env(MERGE, "1");
    }
    let mut child = command.spawn().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let stopped = lines.any(|line| line.unwrap() == "停住了");
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(stopped, "子进程没有走到 {at}");
}

/// 恢复走到 `at` 时被杀。`new` 说明重开后该是新的还是旧的。
pub fn killed(at: &str, new: bool) {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '现在的。' WHERE id = '段0-0'",
    );
    machine.add_book(2, "后来的书", &["后来的。"]);
    let dir = machine.dir.clone();
    // 放开数据目录给子进程。
    drop(std::mem::replace(&mut machine, Machine::empty()));
    kill_at(&dir, &package, at, false);

    let shelf = shelf(&dir, Some(0));
    ai7_store::restore::tidy(shelf.dir()).unwrap();
    let titles: Vec<String> = shelf
        .library()
        .read()
        .unwrap()
        .prepare("SELECT title FROM books WHERE state = 'ready' ORDER BY id")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let first: String = shelf
        .book(book(0))
        .read()
        .unwrap()
        .query_row(
            "SELECT text FROM paragraphs WHERE id = '段0-0'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    if new {
        assert_eq!((titles.len(), first.as_str()), (2, "第一段。"), "{at}");
    } else {
        assert_eq!((titles.len(), first.as_str()), (3, "现在的。"), "{at}");
    }
    assert!(!dir.join("incoming").exists() || !dir.join("switching").exists());
}

#[test]
fn killed_while_preparing_leaves_the_old_library() {
    killed("Preparing { done: 2, total: 3 }", false);
}

/// 本社库已经换上、书库还没换的时候。
#[test]
fn killed_in_the_middle_of_the_switch_finishes_the_new_library() {
    killed("Switching(In(0))", true);
}
