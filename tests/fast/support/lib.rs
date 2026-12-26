//! 测试基座。
//!
//! 链接了它的测试程序，没有 `AI7_TASK_ID` 就拒绝启动，一条测试也不跑。
//! 各包的 `lib.rs` 已经写好 `use ai7_tests as _;`；包里另开 `tests/*.rs` 时也要写上这一句。

use std::{
    collections::BTreeSet,
    env, fs,
    io::ErrorKind,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{self, Command},
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    },
};

mod leftovers;

pub use leftovers::shared_data;

use keyring_core::{CredentialStore, mock};

#[ctor::ctor(unsafe)]
fn refuse_to_start_without_task_id() {
    if task_id().is_none() {
        eprintln!("没有设 AI7_TASK_ID，测试拒绝启动。先设成任务号，例如 AI7_TASK_ID=T-000。");
        process::exit(2);
    }
}

pub fn task_id() -> Option<String> {
    env::var("AI7_TASK_ID").ok().filter(|id| !id.is_empty())
}

/// 在 `AI7_DATA_DIR` 下新建一个空目录。每次调用都是新的，测试之间不共用。
///
/// 测试通过以后自己删掉，没通过的留着查原因。几条测试共用的，建的时候包在 [`shared_data`] 里。
pub fn new_data_dir() -> PathBuf {
    let base = env::var_os("AI7_DATA_DIR").map(PathBuf::from);
    leftovers::clear(base.as_deref());
    let dir = new_dir_under(base);
    leftovers::remember(&dir);
    dir
}

fn new_dir_under(base: Option<PathBuf>) -> PathBuf {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let base = base
        .filter(|path| path.is_absolute())
        .expect("要先把 AI7_DATA_DIR 设成绝对路径，例如工作区的 .runtime/<任务号>/data");
    fs::create_dir_all(&base).unwrap();
    loop {
        let number = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = base.join(format!("{}-{number}", process::id()));
        match fs::create_dir(&dir) {
            Ok(()) => return dir,
            // 以前同进程号的测试留下的，换下一个。
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            Err(error) => panic!("建不了测试目录 {}：{error}", dir.display()),
        }
    }
}

/// `tests/fixtures09/` 下的夹具。
pub fn fixture(relative: &str) -> PathBuf {
    repository().join("tests/fixtures09").join(relative)
}

/// 只在内存里的凭据库，用 `keyring_core::Entry::new_in_store` 存取。
pub fn memory_credentials() -> Arc<CredentialStore> {
    mock::Store::new().unwrap()
}

/// 本机监听，端口由系统分配。
pub fn local_listener() -> TcpListener {
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap()
}

/// 核对测试入口（`fast` 或 `extended`）里有 `tasks/dag.json` 提到的全部模块，且每个模块至少有一条测试。
///
/// 模块名取自两处：验收命令里的 `--test <入口> <模块>::`，和写权限里的 `tests/<入口>/<模块>/`。
pub fn assert_entry_has_all_modules(entry: &str) {
    let listed = Command::new(env::current_exe().unwrap())
        .arg("--list")
        .output()
        .unwrap();
    let listed = String::from_utf8(listed.stdout).unwrap();
    let expected = modules_in_dag(entry);
    assert!(!expected.is_empty(), "没有从 dag.json 取到模块名");
    let missing: Vec<_> = expected
        .iter()
        .filter(|module| {
            let prefix = format!("{module}::");
            !listed.lines().any(|line| line.starts_with(&prefix))
        })
        .collect();
    assert!(
        missing.is_empty(),
        "tests/{entry}/main.rs 缺这些模块，或者模块里没有测试：{missing:?}"
    );
}

fn modules_in_dag(entry: &str) -> BTreeSet<String> {
    let text = fs::read_to_string(repository().join("tasks/dag.json")).unwrap();
    let dag: serde_json::Value = serde_json::from_str(&text).unwrap();
    let mut modules = BTreeSet::new();
    for task in dag["tasks"].as_array().unwrap() {
        for command in task["acceptance_cmd"].as_str().unwrap().split("&&") {
            if let Some((_, filter)) = command.split_once(&format!("--test {entry} "))
                && let Some((module, _)) = filter.split_once("::")
            {
                modules.insert(module.trim().to_owned());
            }
        }
        for path in task["allowed_write_paths"].as_array().unwrap() {
            if let Some(rest) = path
                .as_str()
                .unwrap()
                .strip_prefix(&format!("tests/{entry}/"))
                && let Some((module, _)) = rest.split_once('/')
            {
                modules.insert(module.to_owned());
            }
        }
    }
    modules
}

fn repository() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
}

#[cfg(test)]
mod tests {
    use keyring_core::Entry;

    use super::*;

    #[test]
    fn data_dirs_are_fresh_and_under_the_given_base() {
        let base = new_dir_under(Some(env::temp_dir().join("ai7-tests")));
        let (one, two) = (
            new_dir_under(Some(base.clone())),
            new_dir_under(Some(base.clone())),
        );
        assert_ne!(one, two);
        assert!(one.starts_with(&base) && two.starts_with(&base));
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    #[should_panic(expected = "AI7_DATA_DIR")]
    fn no_data_dir_means_no_directory() {
        new_dir_under(None);
    }

    #[test]
    #[should_panic(expected = "AI7_DATA_DIR")]
    fn a_relative_data_dir_is_refused() {
        new_dir_under(Some("relative".into()));
    }

    #[test]
    fn memory_credentials_do_not_leak_between_stores() {
        let (one, two) = (memory_credentials(), memory_credentials());
        let entry = Entry::new_in_store(&one, "ai7", "slot").unwrap();
        entry.set_password("假的").unwrap();
        let again = Entry::new_in_store(&one, "ai7", "slot").unwrap();
        assert_eq!(again.get_password().unwrap(), "假的");
        let other = Entry::new_in_store(&two, "ai7", "slot").unwrap();
        assert!(other.get_password().is_err());
    }

    #[test]
    fn the_system_assigns_ports() {
        let (one, two) = (local_listener(), local_listener());
        assert_ne!(
            one.local_addr().unwrap().port(),
            two.local_addr().unwrap().port()
        );
    }
}
