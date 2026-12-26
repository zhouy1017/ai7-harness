//! 测试建的目录，用完就删。不删的话，跑一次快集就留下五个 GB。

use std::{
    cell::{Cell, RefCell},
    fs, mem, panic,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, Once, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, SystemTime},
};

/// 一条测试反复建目录时最多留几个。随机测试一条就要建几千个，等它跑完再删，盘先满了。
const KEPT: usize = 32;
/// 没通过的测试留下的，过这么久由后来的测试删掉。
const OLD: Duration = Duration::from_secs(24 * 60 * 60);

/// 一条测试。基座另拿着一份，只剩那一份就是它跑完了。
#[derive(Default)]
struct Test {
    dirs: Mutex<Vec<PathBuf>>,
    failed: AtomicBool,
}

static TESTS: Mutex<Vec<Arc<Test>>> = Mutex::new(Vec::new());
/// 几条测试共用的，和不在测试自己的线程里建的，到进程结束才删。
static SHARED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

thread_local! {
    static CURRENT: RefCell<Option<Arc<Test>>> = const { RefCell::new(None) };
    static SHARING: Cell<bool> = const { Cell::new(false) };
}

/// 里面建的目录几条测试共用，进程结束才删。
pub fn shared_data<T>(make: impl FnOnce() -> T) -> T {
    let before = SHARING.replace(true);
    let made = make();
    SHARING.set(before);
    made
}

/// 记下这个目录是哪条测试建的。
pub(crate) fn remember(dir: &Path) {
    let dir = dir.to_owned();
    // 测试框架拿测试的名字给线程起名。别的线程比测试先结束，不能跟着它删。
    let own = thread::current()
        .name()
        .is_some_and(|name| !name.starts_with("tokio-"));
    if SHARING.get() || !own {
        lock(&SHARED).push(dir);
        return;
    }
    let test = CURRENT.with_borrow_mut(|current| {
        let test = current.get_or_insert_with(|| {
            let test = Arc::new(Test::default());
            lock(&TESTS).push(test.clone());
            test
        });
        test.clone()
    });
    let mut dirs = lock(&test.dirs);
    dirs.push(dir);
    if dirs.len() > KEPT {
        let oldest = dirs.remove(0);
        drop(dirs);
        // 还开着的删不掉，等测试跑完再删。
        if !gone(&oldest) {
            lock(&test.dirs).push(oldest);
        }
    }
}

/// 删掉跑完了的测试留下的。头一次叫时，另外清掉 `base` 下一天以前的。
pub(crate) fn clear(base: Option<&Path>) {
    static FIRST: Once = Once::new();
    FIRST.call_once(|| {
        let before = panic::take_hook();
        panic::set_hook(Box::new(move |info| {
            let _ = CURRENT.try_with(|current| {
                if let Ok(current) = current.try_borrow()
                    && let Some(test) = &*current
                {
                    test.failed.store(true, Ordering::Relaxed);
                }
            });
            before(info);
        }));
        // SAFETY: `at_exit` 不带参数、不会 panic 出去，进程结束时还在。
        unsafe { atexit(at_exit) };
        if let Some(base) = base {
            clear_old(base);
        }
    });
    let ended: Vec<_> = {
        let mut tests = lock(&TESTS);
        let (ended, running) = mem::take(&mut *tests)
            .into_iter()
            .partition(|test| Arc::strong_count(test) == 1);
        *tests = running;
        ended
    };
    for test in ended {
        if test.failed.load(Ordering::Relaxed) {
            continue;
        }
        // 后台线程还没有收完的，这时删不掉，下回再删。
        lock(&test.dirs).retain(|dir| !gone(dir));
        if !lock(&test.dirs).is_empty() {
            lock(&TESTS).push(test);
        }
    }
}

unsafe extern "C" {
    fn atexit(work: extern "C" fn()) -> i32;
}

extern "C" fn at_exit() {
    let _ = panic::catch_unwind(|| {
        for test in mem::take(&mut *lock(&TESTS)) {
            if !test.failed.load(Ordering::Relaxed) {
                lock(&test.dirs).retain(|dir| !gone(dir));
            }
        }
        lock(&SHARED).retain(|dir| !gone(dir));
    });
}

/// 只删名字是“进程号-序号”的，别的不是测试建的。
fn clear_old(base: &Path) {
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let ours = name.to_str().and_then(|name| name.split_once('-'));
        let ours = ours.is_some_and(|(process, number)| {
            process.parse::<u32>().is_ok() && number.parse::<u32>().is_ok()
        });
        let old = entry
            .metadata()
            .and_then(|about| about.modified())
            .is_ok_and(|at| {
                SystemTime::now()
                    .duration_since(at)
                    .is_ok_and(|age| age > OLD)
            });
        if ours && old {
            gone(&entry.path());
        }
    }
}

fn gone(dir: &Path) -> bool {
    fs::remove_dir_all(dir).is_ok() || !dir.exists()
}

fn lock<T>(what: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::new_data_dir;

    /// 起一个像测试那样有名字的线程，等它跑完。
    fn like_a_test<T: Send + 'static>(
        work: impl FnOnce() -> T + Send + 'static,
    ) -> thread::Result<T> {
        thread::Builder::new()
            .name("some::test".into())
            .spawn(work)
            .unwrap()
            .join()
    }

    fn filled() -> PathBuf {
        let dir = new_data_dir();
        fs::create_dir(dir.join("books")).unwrap();
        fs::write(dir.join("books/a.sqlite"), "x").unwrap();
        dir
    }

    #[test]
    fn a_passed_test_leaves_nothing_and_a_failed_one_keeps_its_data() {
        let passed = like_a_test(filled).unwrap();
        let failed = Arc::new(Mutex::new(None));
        let told = failed.clone();
        like_a_test(move || {
            *lock(&told) = Some(filled());
            panic!("故意没通过");
        })
        .unwrap_err();
        let failed = lock(&failed).take().unwrap();
        let mine = new_data_dir();
        assert!(!passed.exists());
        assert!(failed.join("books/a.sqlite").exists());
        assert!(mine.exists());
        fs::remove_dir_all(failed).unwrap();
    }

    #[test]
    fn shared_data_and_data_made_on_other_threads_outlive_the_test() {
        let (shared, helper) = like_a_test(|| {
            let helper = thread::spawn(filled).join().unwrap();
            (shared_data(filled), helper)
        })
        .unwrap();
        new_data_dir();
        assert!(shared.exists() && helper.exists());
    }

    #[test]
    fn a_test_that_makes_many_keeps_only_the_latest() {
        let dirs = like_a_test(|| {
            let dirs: Vec<_> = (0..KEPT + 5).map(|_| filled()).collect();
            dirs.into_iter().map(|dir| dir.exists()).collect::<Vec<_>>()
        })
        .unwrap();
        assert_eq!(dirs[..5], [false; 5]);
        assert!(dirs[5..].iter().all(|&kept| kept));
    }

    #[test]
    fn only_old_folders_named_by_tests_are_swept() {
        let base = new_data_dir();
        for name in ["123-4", "123-5", "review", "2026-keep"] {
            fs::create_dir(base.join(name)).unwrap();
        }
        let long_ago = SystemTime::now() - OLD * 2;
        for name in ["123-4", "review", "2026-keep"] {
            let mut open = fs::OpenOptions::new();
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                // 打开目录要这个标志。
                open.write(true).custom_flags(0x0200_0000);
            }
            #[cfg(not(windows))]
            open.read(true);
            open.open(base.join(name))
                .unwrap()
                .set_modified(long_ago)
                .unwrap();
        }
        clear_old(&base);
        assert!(!base.join("123-4").exists());
        for name in ["123-5", "review", "2026-keep"] {
            assert!(base.join(name).exists(), "{name}");
        }
    }
}
