//! 强杀：子进程备份到指定的一步停住，杀掉，再核目标位置。`tests/extended/backup/` 也用这个文件。

use std::{
    env, fs,
    io::{BufRead, BufReader},
    ops::ControlFlow,
    path::Path,
    process::{Command, Stdio},
    sync::Arc,
};

use ai7_protocol::ids::BookId;
use ai7_store::{
    backup::{self, IfDamaged, Scope},
    not_written,
    queue::DataDir,
    shelf::Shelf,
};

const DIR: &str = "AI7_KILL_DIR";
const AT: &str = "AI7_KILL_AT";

fn shelf(dir: &Path) -> Shelf {
    Shelf::open(Arc::new(DataDir::lock(&dir.join("data")).unwrap()), |_| {
        Ok(())
    })
}

/// 子进程入口。平时什么也不做。
#[test]
fn child() {
    let (Ok(at), Some(dir)) = (env::var(AT), env::var_os(DIR)) else {
        return;
    };
    let dir = Path::new(&dir);
    let shelf = shelf(dir);
    let package = dir.join("包");
    backup::write(
        &shelf,
        Scope::Library,
        &package,
        IfDamaged::Stop,
        &mut |step| {
            if format!("{step:?}") == at {
                println!("\n停住了");
                loop {
                    std::thread::park();
                }
            }
            ControlFlow::Continue(())
        },
    )
    .unwrap();
    panic!("没有停在 {at}");
}

/// 备份走到 `at` 时被杀：目标位置没有包，重开后照样能备份，剩下的临时东西清掉。
pub fn killed(at: &str) {
    let dir = ai7_tests::new_data_dir();
    let book = BookId::random();
    shelf(&dir)
        .create_book(
            book,
            None,
            move |write| {
                write
                    .execute(
                        "INSERT INTO books (id, manuscript, title) VALUES (?1, '稿', '自拟')",
                        [book.to_string()],
                    )
                    .map(drop)
                    .map_err(not_written)
            },
            |_| Ok(()),
            &mut |_| {},
        )
        .unwrap();

    let (_, module) = module_path!().split_once("::").unwrap();
    let mut child = Command::new(env::current_exe().unwrap())
        .args([&format!("{module}::child"), "--exact", "--nocapture"])
        .env(DIR, &dir)
        .env(AT, at)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let stopped = lines.any(|line| line.unwrap() == "停住了");
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(stopped, "子进程没有走到 {at}");

    let package = dir.join("包");
    assert!(!package.exists(), "{at}：被杀以后不能有看似完整的包");
    let shelf = shelf(&dir);
    let go = &mut |_| ControlFlow::Continue(());
    backup::write(&shelf, Scope::Library, &package, IfDamaged::Stop, go).unwrap();
    backup::verify(&package, go).unwrap();
    assert!(!dir.join("包.part").exists());
    assert!(!fs::exists(dir.join("data/staging")).unwrap());
}

/// 写得最全、只差换名的一步。
#[test]
fn killed_just_before_the_rename() {
    killed("Noted");
}
