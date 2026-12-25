//! 丢写：装作断电，没有同步过的字节一个也不算数。
//!
//! 做法是给 SQLite 换一层文件接口（VFS）。读写照常落在真的文件上，那是“看得见的”；只有同步成功那一刻，
//! 才把整个文件抄一份当作“盘上的”。断电以后剩下的就是盘上的那一份。真的硬盘还可能只写了一半，
//! 所以每次同步前另抄一份“前半新、后半旧”的。
//!
//! 删文件要等后面任何一次同步成功才算数，这是照现在常用的文件系统的做法假定的。
//!
//! 只证明到这一层：该同步的地方同步了，同步过的够用。操作系统和硬盘自己丢不丢，这里看不出来。
//! 库外的文件（Word 原件、换名）不经过这层接口，只有强杀用例。
//!
//! 换掉的是整个进程的默认接口，所以在单独的子进程里做。`tests/extended/store/` 也用这个文件。

use std::{
    collections::{BTreeMap, HashMap},
    env,
    ffi::{CStr, c_int},
    fs,
    path::Path,
    process::Command,
    ptr::null,
    sync::{Arc, LazyLock, Mutex},
};

use ai7_protocol::error::{ErrorKind, OutcomeUnknown, ServiceError};
use ai7_store::{
    migrate, not_written,
    queue::{DataDir, Target, Write},
    shelf::Shelf,
};
use rusqlite::{Connection, ffi};

const WRITES: &str = "AI7_LOSSY_WRITES";

/// 装作断电，写 `writes` 次，在每一个同步的前后各断一次。
pub fn survives(writes: usize) {
    let (_, module) = module_path!().split_once("::").unwrap();
    let ran = Command::new(env::current_exe().unwrap())
        .args([&format!("{module}::child"), "--exact", "--nocapture"])
        .env(WRITES, writes.to_string())
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&ran.stderr);
    assert!(ran.status.success(), "{said}");
}

/// 子进程入口。平时什么也不做。
#[test]
fn child() {
    let Ok(writes) = env::var(WRITES) else {
        return;
    };
    become_default();
    a_missing_sync_is_caught();
    confirmed_writes_are_on_the_disk(writes.parse().unwrap());
    a_failed_sync_is_never_reported_as_saved();
}

/// 先看这个办法本身灵不灵：故意不同步，确认过的写入必须查得出丢了；照样同步的查得出没丢。
fn a_missing_sync_is_caught() {
    for (setting, kept) in [("OFF", false), ("NORMAL", false), ("FULL", true)] {
        DISK.lock().unwrap().synced.clear();
        let path = ai7_tests::new_data_dir().join("library.sqlite");
        let writer = Connection::open(&path).unwrap();
        writer
            .execute_batch(&format!(
                "PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; CREATE TABLE t (x);
                 PRAGMA wal_checkpoint; PRAGMA synchronous = {setting}; INSERT INTO t VALUES (1);"
            ))
            .unwrap();
        let left = after_power_loss(&DISK.lock().unwrap().synced);
        let rows: i64 = Connection::open(left.join("library.sqlite"))
            .unwrap()
            .query_row("SELECT count(*) FROM t", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows == 1, kept, "synchronous = {setting}");
        drop(writer);
    }
}

fn add(write: &mut Write<'_>) -> Result<(), ServiceError> {
    write.post(Target::Library, "记", &1).map(drop)
}

fn confirmed_writes_are_on_the_disk(writes: usize) {
    let shelf = open(&ai7_tests::new_data_dir());
    shelf
        .library()
        .run(|write| {
            // 日志满 20 页就并回库里，让合并也落在断电的范围里。
            write
                .query_row("PRAGMA wal_autocheckpoint = 20", [], |_| Ok(()))
                .map_err(not_written)
        })
        .unwrap();
    {
        let mut disk = DISK.lock().unwrap();
        disk.synced.retain(|path, _| belongs(path, &shelf));
        disk.syncs.clear();
        disk.past = Some(Vec::new());
    }
    for number in 1..=writes {
        shelf.library().run(add).unwrap();
        DISK.lock().unwrap().confirmed = number;
    }
    let (mut past, last) = {
        let mut disk = DISK.lock().unwrap();
        // 每一次都要求连硬盘缓存一起落盘，日志和库文件都是。
        let full = |(_, flags): &(String, c_int)| flags & 0xf == ffi::SQLITE_SYNC_FULL;
        assert!(disk.syncs.iter().all(full));
        let merged = |(path, _): &(String, c_int)| path.ends_with(".sqlite");
        assert!(disk.syncs.iter().any(merged), "日志没有并回库里过");
        (
            disk.past.take().unwrap(),
            (disk.confirmed, disk.synced.clone()),
        )
    };
    past.push(last);
    assert!(past.len() > 2 * writes, "每次写入都该有同步");
    for (confirmed, disk) in past {
        let shelf = open(&after_power_loss(&disk));
        let found: i64 = shelf
            .library()
            .run(|write| {
                migrate::check(write).map_err(not_written)?;
                write
                    .query_row("SELECT count(*) FROM outbox", [], |row| row.get(0))
                    .map_err(not_written)
            })
            .unwrap();
        // 正在写的那一个可以在也可以不在，确认过的一个不能少。
        assert!(
            (confirmed..=confirmed + 1).contains(&(found as usize)),
            "{confirmed}：{found}"
        );
    }
}

fn a_failed_sync_is_never_reported_as_saved() {
    let shelf = open(&ai7_tests::new_data_dir());
    shelf.library().run(add).unwrap();
    DISK.lock().unwrap().failing = true;
    let error = shelf.library().run(add).unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt)
    );
    DISK.lock().unwrap().failing = false;
    shelf.library().run(add).unwrap();
}

fn open(dir: &Path) -> Shelf {
    let shelf = Shelf::open(Arc::new(DataDir::lock(dir).unwrap()), |_| Ok(()));
    shelf.library().opened().unwrap();
    shelf
}

fn belongs(path: &str, shelf: &Shelf) -> bool {
    path.starts_with(&*shelf.dir().library().to_string_lossy())
}

type Files = BTreeMap<String, Arc<Vec<u8>>>;

/// 断电后重新开机看到的目录。
fn after_power_loss(files: &Files) -> std::path::PathBuf {
    let dir = ai7_tests::new_data_dir();
    for (path, content) in files {
        let name = Path::new(path).file_name().unwrap();
        fs::write(dir.join(name), &**content).unwrap();
    }
    dir
}

#[derive(Default)]
struct Disk {
    /// 正开着的文件：地址对着路径和它原来的一套操作。
    open: HashMap<usize, (String, &'static ffi::sqlite3_io_methods)>,
    synced: Files,
    /// 每次同步以前盘上是什么样，和那时确认过几次写入。
    past: Option<Vec<(usize, Files)>>,
    confirmed: usize,
    /// 同步过哪些文件，各是哪一种同步。
    syncs: Vec<(String, c_int)>,
    failing: bool,
}

static DISK: LazyLock<Mutex<Disk>> = LazyLock::new(Mutex::default);

/// 把系统的接口抄一份，只换“打开”；打开的文件再换“同步”和“关闭”。
fn become_default() {
    // SAFETY: 默认接口一直在；抄出来的这一份不释放，名字是静态的，注册后归 SQLite 用到进程结束。
    unsafe {
        let real = ffi::sqlite3_vfs_find(null());
        let mut ours = *real;
        ours.zName = c"lossy".as_ptr();
        ours.pNext = std::ptr::null_mut();
        ours.xOpen = Some(open_file);
        let ours = Box::leak(Box::new(ours));
        assert_eq!(ffi::sqlite3_vfs_register(ours, 1), ffi::SQLITE_OK);
    }
}

unsafe extern "C" fn open_file(
    _: *mut ffi::sqlite3_vfs,
    name: ffi::sqlite3_filename,
    file: *mut ffi::sqlite3_file,
    flags: c_int,
    out: *mut c_int,
) -> c_int {
    // SAFETY: 参数原样转给系统的接口；它成功以后 `file` 才有操作表，表抄出来改两项，不释放。
    unsafe {
        let real = real_vfs();
        let code = (*real).xOpen.unwrap()(real, name, file, flags, out);
        // 没有名字的是临时文件，断电后本来就没有用。
        if code != ffi::SQLITE_OK || name.is_null() {
            return code;
        }
        let path = CStr::from_ptr(name).to_str().unwrap().to_owned();
        let methods: &'static ffi::sqlite3_io_methods = &*(*file).pMethods;
        let mut ours = *methods;
        ours.xSync = Some(sync_file);
        ours.xClose = Some(close_file);
        (*file).pMethods = Box::leak(Box::new(ours));
        let mut disk = DISK.lock().unwrap();
        disk.open.insert(file as usize, (path, methods));
        code
    }
}

fn real_vfs() -> *mut ffi::sqlite3_vfs {
    // 注册成默认以后排在最前，系统原来那个紧跟着它。
    // SAFETY: 只在注册以后叫。
    unsafe { (*ffi::sqlite3_vfs_find(null())).pNext }
}

unsafe extern "C" fn sync_file(file: *mut ffi::sqlite3_file, flags: c_int) -> c_int {
    let mut disk = DISK.lock().unwrap();
    if disk.failing {
        return ffi::SQLITE_IOERR_FSYNC;
    }
    let path = disk.open[&(file as usize)].0.clone();
    let new = fs::read(&path).unwrap();
    let old = disk.synced.get(&path).cloned().unwrap_or_default();
    let (confirmed, before) = (disk.confirmed, disk.synced.clone());
    if let Some(past) = &mut disk.past {
        // 只写进去前一半就断了。
        let half = new.len() / 2;
        let torn = [&new[..half], old.get(half..).unwrap_or_default()].concat();
        let mut torn_files = before.clone();
        torn_files.insert(path.clone(), Arc::new(torn));
        past.push((confirmed, before));
        past.push((confirmed, torn_files));
    }
    // 删掉的文件，等后面随便哪一次同步成功才算真的没了。
    disk.synced.retain(|path, _| Path::new(path).exists());
    disk.synced.insert(path.clone(), Arc::new(new));
    disk.syncs.push((path, flags));
    ffi::SQLITE_OK
}

unsafe extern "C" fn close_file(file: *mut ffi::sqlite3_file) -> c_int {
    let (_, methods) = DISK.lock().unwrap().open.remove(&(file as usize)).unwrap();
    // SAFETY: 换回它自己的操作表再关，和没有换过一样。
    unsafe {
        (*file).pMethods = methods;
        methods.xClose.unwrap()(file)
    }
}

#[test]
fn confirmed_writes_survive_a_power_cut() {
    survives(4);
}
