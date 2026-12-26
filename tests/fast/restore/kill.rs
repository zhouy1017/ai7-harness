//! 强杀：子进程做到指定的一步停住，杀掉，重开后库要么全旧、要么全新。`tests/extended/restore/` 也用。

use std::{
    env, fs,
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
    backup::{self, Scope},
    restore::{Package, Step},
    shelf::Shelf,
};

use super::*;

const DIR: &str = "AI7_KILL_DIR";
const PACKAGE: &str = "AI7_KILL_PACKAGE";
const AT: &str = "AI7_KILL_AT";
const JOB: &str = "AI7_KILL_JOB";

/// 做哪一件事的时候被杀。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Job {
    Restore,
    RestoreBook,
    Merge,
}

impl Job {
    /// 从头做到尾，每一步都告诉 `on`。
    pub fn run(self, shelf: &Shelf, package: &Path, on: &mut dyn FnMut(Step) -> ControlFlow<()>) {
        let package = Package::open(shelf, package, PackageId::random(), &mut go).unwrap();
        let scope = match self {
            Self::Restore => BackupScope::Library,
            Self::RestoreBook => BackupScope::Book { book: book(0) },
            Self::Merge => {
                let seen = package.preview_merge(shelf, &mut go).unwrap();
                let theirs = Some(MergeSide::Theirs);
                package
                    .apply_merge(shelf, &seen, &[], theirs, WORK, on)
                    .unwrap();
                return;
            }
        };
        package.restore(shelf, scope, on).unwrap();
    }
}

/// 子进程入口。平时什么也不做。
#[test]
fn child() {
    let (Ok(at), Some(dir), Some(package)) = (env::var(AT), env::var_os(DIR), env::var_os(PACKAGE))
    else {
        return;
    };
    let job = match &*env::var(JOB).unwrap() {
        "Restore" => Job::Restore,
        "RestoreBook" => Job::RestoreBook,
        _ => Job::Merge,
    };
    let shelf = shelf(Path::new(&dir), Some(0));
    let mut halt = |step: Step| {
        if format!("{step:?}") == at {
            println!("\n停住了");
            loop {
                std::thread::park();
            }
        }
        ControlFlow::Continue(())
    };
    job.run(&shelf, Path::new(&package), &mut halt);
    panic!("没有停在 {at}");
}

/// 让子进程在 `dir` 上做到 `at` 时停住，再杀掉。
pub fn kill_at(dir: &Path, package: &Path, at: &str, job: Job) {
    let (_, module) = module_path!().split_once("::").unwrap();
    let mut command = Command::new(env::current_exe().unwrap());
    command
        .args([&format!("{module}::child"), "--exact", "--nocapture"])
        .env(DIR, dir)
        .env(PACKAGE, package)
        .env(AT, at)
        .env(JOB, format!("{job:?}"))
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = command.spawn().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let stopped = lines.any(|line| line.unwrap() == "停住了");
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(stopped, "子进程没有走到 {at}");
}

fn first_text(library: &rusqlite::Connection) -> String {
    let sql = real("SELECT text FROM paragraphs WHERE id = '段0-0'");
    library.query_row(&sql, [], |row| row.get(0)).unwrap()
}

/// 恢复（整库，或者只第一本）走到 `at` 时被杀。`new` 说明重开后该是新的还是旧的。
///
/// 是新的，换下来的旧库和换以前留的备份包就要收在同一个 `backups/before-…` 里，旧库里后来改的字还在。
/// 是旧的，`backups/` 里什么也不多：每断一次就多留一份整库的话，盘很快就满了。
pub fn killed(job: Job, at: &str, new: bool) {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '现在的。' WHERE id = '段0-0'",
    );
    machine.add_book(2, "后来的书", &["后来的。"]);
    // 放开数据目录给子进程。
    machine.close();
    kill_at(&machine.dir, &package, at, job);

    machine.start();
    ai7_store::restore::tidy(machine.shelf().dir()).unwrap();
    let whole = job == Job::Restore;
    let books = if new && whole { 2 } else { 3 };
    assert_eq!(machine.titles().len(), books, "{at}");
    let text = if new { "第一段。" } else { "现在的。" };
    assert_eq!(machine.texts(0)[0], text, "{at}");
    assert!(machine.is_tidy(), "{at}");

    let kept: Vec<_> = fs::read_dir(machine.dir.join("backups"))
        .into_iter()
        .flatten()
        .map(|folder| folder.unwrap().path())
        .collect();
    assert_eq!(kept.len(), usize::from(new), "{at}: {kept:?}");
    let [kept] = &kept[..] else {
        return;
    };
    let before = kept.join("换库前的备份.zip");
    let packed = backup::verify(&before, &mut |_| ControlFlow::Continue(())).unwrap();
    assert_eq!(packed.books.len(), if whole { 3 } else { 1 }, "{at}");
    let files = kept.join("files");
    assert_eq!(files.join("library.sqlite").exists(), whole, "{at}");
    let file = format!("books/{}.sqlite", BOOKS[0]);
    let old = rusqlite::Connection::open(files.join(file)).unwrap();
    assert_eq!(first_text(&old), "现在的。", "{at}");
}

#[test]
fn killed_while_preparing_leaves_the_old_library() {
    killed(Job::Restore, "Preparing { done: 2, total: 3 }", false);
}

/// 本社库已经换上、书库还没换的时候。
#[test]
fn killed_in_the_middle_of_the_switch_finishes_it_and_keeps_the_old_library() {
    killed(Job::Restore, "Switching(In(0))", true);
}

/// 新库全部到位、旧库还没收走的时候。
#[test]
fn killed_right_after_the_switch_keeps_the_old_library() {
    killed(Job::Restore, "Switching(Done)", true);
}

/// 旧库关掉以前，和旧的挪走、新的还没到位的时候。
#[test]
fn killed_while_restoring_one_book_leaves_it_old_or_finishes_it() {
    killed(Job::RestoreBook, "Preparing { done: 1, total: 1 }", false);
    killed(Job::RestoreBook, "Switching(Out(0))", true);
}
