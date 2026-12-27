//! 库外的文件夹：路径太长写不成备份时，说的是路径太长，不是盘满了，也不是库坏了；还剩多少地方量得出来；
//! 刚写好的文件被别的程序占住一会儿，等得到它放开。

use std::{
    fs,
    ops::ControlFlow,
    path::{Path, PathBuf},
    sync::Arc,
};

use ai7_protocol::{
    error::{ErrorKind, PackageRefused, ServiceError, StorageFailed},
    ids::{BookId, PackageId, ParagraphId},
    ops::backup::BackupScope,
};
use ai7_store::{
    backup::{self, IfDamaged, Scope},
    not_written,
    queue::DataDir,
    restore::Package,
    shelf::Shelf,
};

use super::{Fixture, fill, make_book, one};

fn back_up(shelf: &Shelf, to: &Path) -> Result<(), ServiceError> {
    let on = &mut |_| ControlFlow::Continue(());
    backup::write(shelf, Scope::Library, to, IfDamaged::Stop, on).map(drop)
}

#[test]
fn a_name_too_long_for_the_backup_is_said_so() {
    let fixture = Fixture::new(&["秋夜"]);
    let to = ai7_tests::new_data_dir();
    fs::create_dir_all(&to).unwrap();
    let long = to.join(format!("{}.zip", "长".repeat(260)));
    let error = back_up(&fixture.shelf, &long).unwrap_err();
    let too_long = ErrorKind::PackageRefused(PackageRefused::PathTooLong);
    assert_eq!(error.kind, too_long, "{:?}", error.detail);
    assert_eq!(fs::read_dir(&to).unwrap().count(), 0, "没有留下半个文件");
    // 库是好的，换个名字就成。
    back_up(&fixture.shelf, &to.join("备份.zip")).unwrap();
}

/// 和系统、数据库数路径长短的办法一样：Windows 按 UTF-16，一个汉字算一个；Mac 按字节，算三个。
fn length(path: &Path) -> usize {
    #[cfg(windows)]
    return std::os::windows::ffi::OsStrExt::encode_wide(path.as_os_str()).count();
    #[cfg(not(windows))]
    return path.as_os_str().len();
}

/// 全是汉字的数据目录，最长 `most`。
fn deep(most: usize) -> PathBuf {
    let mut dir = ai7_tests::new_data_dir();
    loop {
        let deeper = dir.join("秋夜");
        if length(&deeper) > most {
            return dir;
        }
        dir = deeper;
    }
}

fn open(dir: &Path) -> Shelf {
    let shelf = Shelf::open(Arc::new(DataDir::lock(dir).unwrap()), |_| Ok(()));
    shelf.library().opened().unwrap();
    shelf
}

fn open_package(shelf: &Shelf, package: &Path) -> Result<Package, ServiceError> {
    let on = &mut |_| ControlFlow::Continue(());
    Package::open(shelf, package, PackageId::random(), on)
}

/// 汉字多的文件夹，长短没有超，照常备份和恢复。
#[test]
fn a_deep_folder_of_chinese_names_is_backed_up_and_restored() {
    // 放得下恢复时最深的那个临时文件的，再长就不行了。
    let dir = deep(if cfg!(windows) { 114 } else { 368 });
    assert!(dir.ends_with("秋夜/秋夜"), "测试目录本身太深，试不出来");
    let shelf = open(&dir);
    let id = BookId::random();
    make_book(&shelf, id, None, |write| {
        fill(write, id, &["灯还亮着。"], &[ParagraphId::random()])
    })
    .unwrap();
    let package = ai7_tests::new_data_dir().join("备份.zip");
    back_up(&shelf, &package).unwrap();
    shelf
        .library()
        .run(|write| {
            write
                .execute("UPDATE books SET title = '后来改的'", [])
                .map(drop)
                .map_err(not_written)
        })
        .unwrap();

    let opened = open_package(&shelf, &package).unwrap();
    let on = &mut |_| ControlFlow::Continue(());
    opened.restore(&shelf, BackupScope::Library, on).unwrap();
    drop((opened, shelf));
    let shelf = open(&dir);
    assert_eq!(
        one::<String>(shelf.library(), "SELECT title FROM books"),
        "自拟"
    );
    let text = "SELECT text FROM paragraphs";
    assert_eq!(one::<String>(&shelf.book(id), text), "灯还亮着。");
}

/// 软件放得太深，库自己还打得开，备份和恢复用的临时文件却放不下：说的是软件放得太深，不叫人换个地方存、
/// 换一份包，换了还是一样。
#[test]
fn a_data_folder_too_deep_is_said_so() {
    let good = Fixture::new(&["秋夜"]);
    let to = ai7_tests::new_data_dir();
    let package = to.join("好的.zip");
    back_up(&good.shelf, &package).unwrap();

    let deep = deep(if cfg!(windows) { 215 } else { 480 });
    let shelf = open(&deep);
    let too_deep = ErrorKind::PackageRefused(PackageRefused::DataFolderTooDeep);
    let error = back_up(&shelf, &to.join("备份.zip")).unwrap_err();
    assert_eq!(error.kind, too_deep, "{:?}", error.detail);
    let error = open_package(&shelf, &package).err().unwrap();
    assert_eq!(error.kind, too_deep, "{:?}", error.detail);
    assert_eq!(fs::read_dir(&to).unwrap().count(), 1);
    for scrap in ["staging", "packages"] {
        let left = fs::read_dir(deep.join(scrap)).map_or(0, Iterator::count);
        assert_eq!(left, 0, "{scrap}");
    }
    shelf.close(|_| Ok(())).unwrap();
}

/// 导出常常写到别的盘，还剩多少要照那个文件夹量，量的时候什么也不留在里面。量不出来是空的，不说成剩 0。
#[test]
fn any_folder_can_be_asked_how_much_room_is_left() {
    let to = ai7_tests::new_data_dir();
    fs::create_dir_all(&to).unwrap();
    let asked = ai7_store::free_mb(&to).unwrap();
    assert_eq!(fs::read_dir(&to).unwrap().count(), 0);
    assert_eq!(ai7_store::free_mb(&to.join("没有这个文件夹")), None);

    // 和“磁盘快满了”里说的是同一个数。别的程序这时也在写盘，差一点不算。
    let dir = DataDir::lock(&ai7_tests::new_data_dir()).unwrap();
    let error = dir.with_low_water(u64::MAX).check_room(0).unwrap_err();
    let ErrorKind::StorageFailed(StorageFailed::DiskLow { free_mb, .. }) = error.kind else {
        panic!("应当说磁盘快满了：{error:?}");
    };
    assert!(asked.abs_diff(free_mb) < 1024, "{asked} {free_mb}");
}

/// 像杀毒软件那样把文件开着，不许改名、不许删。丢掉它就是放开。
#[cfg(windows)]
pub(super) fn grip(path: &Path) -> fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    let mut open = fs::OpenOptions::new();
    open.read(true).share_mode(3).open(path).unwrap()
}

/// 同上，过 `long` 就放开。
#[cfg(windows)]
fn hold(path: &Path, long: std::time::Duration) -> std::thread::JoinHandle<()> {
    let held = grip(path);
    std::thread::spawn(move || {
        std::thread::sleep(long);
        drop(held);
    })
}

/// 刚写好的文件被占住一会儿：换名、删除都等得到它放开，编辑什么也看不到。一直不放开的，照系统说的报，
/// 也不多等。
#[cfg(windows)]
#[test]
fn a_file_held_for_a_moment_is_waited_for() {
    use std::{
        cell::RefCell,
        time::{Duration, Instant},
    };

    use super::books::interrupted;
    use ai7_store::shelf::Making;

    // 书库写稳了、还没换成正式名字的那一刻。
    let at = Making::OriginalPlaced;
    let moment = Duration::from_millis(400);
    let path = ai7_tests::new_data_dir();
    let shelf = open(&path);
    let id = BookId::random();
    let new = path.join("books").join(format!("{id}.new"));
    interrupted(&shelf, id, at, || drop(hold(&new, moment))).unwrap();
    assert_eq!(fs::read_dir(path.join("books")).unwrap().count(), 1);

    // 备份换掉同名的旧包时，删旧的、换上新的都一样。
    let package = path.join("backups/备份.zip");
    fs::create_dir_all(path.join("backups")).unwrap();
    fs::write(&package, "旧的").unwrap();
    let held = hold(&package, moment);
    back_up(&shelf, &package).unwrap();
    held.join().unwrap();

    let id = BookId::random();
    let new = path.join("books").join(format!("{id}.new"));
    // 占到它报错为止。按秒数占的话，电脑忙的时候会在它试完以前就放开。
    let held = RefCell::new(None);
    let begun = Instant::now();
    let error = interrupted(&shelf, id, at, || {
        held.replace(Some(grip(&new)));
    })
    .unwrap_err();
    let waited = begun.elapsed();
    drop(held);
    assert_eq!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::NothingWritten)
    );
    assert_eq!(error.detail.as_deref(), Some("os 32"));
    assert!(waited > Duration::from_secs(1), "{waited:?}");
}
