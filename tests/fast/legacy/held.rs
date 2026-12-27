//! 抄进来的旧库原件被杀毒软件之类占住一会儿：等它放开，编辑看不到错误。别的系统上占着也能改名，没有这回事。

use std::{
    cell::Cell,
    fs::{self, File, OpenOptions},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    thread,
    time::Duration,
};

use ai7_legacy_import::core::{import, import_watched};

use super::import::{Shelved, old_folder};

const MOMENT: Duration = Duration::from_millis(400);

/// 开着，不许别人改名、删除。
fn open(path: &Path) -> File {
    let mut open = OpenOptions::new();
    open.read(true).share_mode(3).open(path).unwrap()
}

/// 占着，等 `then` 成了，再过 `more` 才放开。
fn hold_until(path: &Path, then: impl Fn() -> bool + Send + 'static, more: Duration) {
    let held = open(path);
    thread::spawn(move || {
        while !then() {
            thread::sleep(Duration::from_millis(5));
        }
        thread::sleep(more);
        drop(held);
    });
}

/// `folder` 里一层一层只取头一个。
fn only(folder: &Path) -> Option<PathBuf> {
    Some(fs::read_dir(folder).ok()?.next()?.unwrap().path())
}

/// 刚抄好、还没放到正式位置的那一份里的库文件。
fn fresh(new: &Shelved) -> Option<PathBuf> {
    let copy = only(&new.data.join("legacy-incoming"))?.join("copy/store/ai7.sqlite");
    copy.exists().then_some(copy)
}

#[test]
fn an_old_library_held_for_a_moment_is_still_put_away() {
    let folder = old_folder("0.8.2");
    let new = Shelved::new();
    let met = Cell::new(false);
    let alive = || {
        if let Some(copy) = fresh(&new).filter(|_| !met.get()) {
            met.set(true);
            // 旧库号的文件夹建好了，接着就是改名。
            let legacy = new.data.join("legacy");
            hold_until(&copy, move || only(&legacy).is_some(), MOMENT);
        }
        true
    };
    import_watched(&new.shelf, &folder, &mut |_| true, &alive).unwrap();
    assert!(met.get() && !new.books().is_empty());

    // 放好的那一份后来坏了，又正被占着：挪开它也等得到。
    let kept = only(&only(&new.data.join("legacy")).unwrap()).unwrap();
    let database = kept.join("store/ai7.sqlite");
    fs::write(&database, "坏了").unwrap();
    // 新的一份抄好、打开了，核对完就要挪。
    let incoming = new.data.join("legacy-incoming");
    let opened = move || only(&incoming).is_some_and(|work| work.join("open/ai7.sqlite").exists());
    hold_until(&database, opened, 2 * MOMENT);
    import(&new.shelf, &folder).unwrap();
    assert_ne!(fs::read(&database).unwrap(), "坏了".as_bytes());
    let aside = kept.with_file_name(format!(
        "{}.damaged-1",
        kept.file_name().unwrap().to_str().unwrap()
    ));
    let aside = fs::read(aside.join("store/ai7.sqlite")).unwrap();
    assert_eq!(aside, "坏了".as_bytes());
}

/// 一直占着：等过了照原来的说法报。等的时候叫得停。放开以后再导一次就好，前面没有留下半份。
#[test]
fn an_old_library_held_for_good_is_said_so_and_waiting_can_be_stopped() {
    let folder = old_folder("0.8.2");
    let new = Shelved::new();
    for stop in [false, true] {
        let held = Cell::new(None);
        // 开始等以后又问过几回“还要不要做”。
        let asked = Cell::new(0);
        let alive = || {
            let was = held.take();
            held.set(was.or_else(|| fresh(&new).map(|copy| open(&copy))));
            // 旧库号的文件夹建好了，接着就是改名。
            let waiting = only(&new.data.join("legacy")).is_some();
            asked.set(asked.get() + u32::from(waiting));
            !(stop && waiting)
        };
        let error = import_watched(&new.shelf, &folder, &mut |_| true, &alive).unwrap_err();
        println!("{stop}：问过 {} 回", asked.get());
        if stop {
            // 头一回就叫停，不接着等：一直等到头的要问上十几回。不看用了多久，机器忙时说明不了什么。
            assert_eq!(error.code, "LEGACY_CANCELLED");
            assert!((1..=3).contains(&asked.get()), "{}", asked.get());
        } else {
            assert!(asked.get() > 10, "应当等过：{}", asked.get());
            assert_eq!(error.code, "LEGACY_NO_ACCESS", "{error}");
            assert_eq!(error.detail.as_deref(), Some("os 5"));
        }
        assert!(new.books().is_empty());
        drop(held);
        let source = only(&new.data.join("legacy")).unwrap();
        assert_eq!(only(&source), None);
        fs::remove_dir(source).unwrap();
        // 占着的那一份当时删不掉。不留着，不然下一轮一上来占住的是它。
        fs::remove_dir_all(new.data.join("legacy-incoming")).unwrap();
    }
    import(&new.shelf, &folder).unwrap();
}
