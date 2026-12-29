//! 桌面：能不能输入、窗口、键盘鼠标、剪贴板、截图、进程。两个平台各一份，名字一样，检查照用。
//!
//! 键盘鼠标都走系统的输入接口，和人按下去是同一条路。每一次按键之前都核对：桌面没有锁、
//! 前台就是要输入的那个窗口。有一样不对就报“无法输入”，一个键也不发。

#[cfg(any(target_os = "macos", test))]
use std::{
    io::Read,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
};
use std::{
    thread::sleep,
    time::{Duration, Instant},
};

use crate::bench::UNVERIFIED;

#[cfg(target_os = "macos")]
mod mac;
#[cfg(windows)]
mod win;
#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(windows)]
pub use win::*;

/// 跑一个命令，拿回它的编号和打出来的。没跑起来、退出码不是 0、过了 `limit` 还没完，都是没读到：
/// 打了一半的不能当成全的用。没完的结束掉，不一直等。
#[cfg(any(target_os = "macos", test))]
fn printed(command: &mut Command, limit: Duration) -> Option<(u32, Vec<u8>)> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let itself = child.id();
    let mut out = child.stdout.take()?;
    // 另起一个线程读：打得多了没人读，它会卡在那里。
    let (tell, told) = mpsc::channel();
    thread::spawn(move || {
        let mut all = Vec::new();
        let read = out.read_to_end(&mut all);
        let _ = tell.send(read.ok().map(|_| all));
    });
    let until = Instant::now() + limit;
    let ended = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if Instant::now() < until => sleep(Duration::from_millis(5)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    if !ended {
        return None;
    }
    // 它退了，它拉起来的还占着管道的话，也只等到这时候。
    let left = until.saturating_duration_since(Instant::now());
    let all = told
        .recv_timeout(left.max(Duration::from_millis(100)))
        .ok()??;
    Some((itself, all))
}

/// 各个进程占的字节，加起来是多少兆。一个进程也没有、有一个读不到、合计是 0，都是没量出来，不是占得少。
fn added_mb(each: impl IntoIterator<Item = Option<u64>>) -> Option<u64> {
    let each: Vec<u64> = each.into_iter().collect::<Option<_>>()?;
    Some(each.iter().sum::<u64>() / 1024 / 1024).filter(|all| *all > 0)
}

/// 要等一家子全退出的，先得列得出来：软件还开着，单子至少有它自己，空的就是没读到。
/// 拿空单子去等，一个也没看着就算退完了。
pub fn whole_family(pid: u32) -> Done<Vec<Process>> {
    listed(family(pid))
}

fn listed(all: Vec<Process>) -> Done<Vec<Process>> {
    if all.is_empty() {
        return Err(format!("{UNVERIFIED}列不出软件的进程，看不了它们退没退"));
    }
    Ok(all)
}

/// 键盘上的一个键。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    /// 复制、粘贴时按着的那个：Windows 上是 Ctrl，Mac 上是 ⌘。
    Main,
    /// Mac 上的 control：按它加字母不该有反应。Windows 上就是 [`Key::Main`]。
    #[cfg(target_os = "macos")]
    Control,
    Shift,
    /// Windows 上是 Alt，Mac 上是 ⌥。
    Alt,
    /// 删前面一个字。
    Back,
    /// 删后面一个字。
    Delete,
    /// Mac 上没有要按它的检查。
    #[cfg(windows)]
    Left,
    Right,
    Space,
    Escape,
    Return,
    F(u8),
    /// 小写字母、数字、`'`、`=` 或 `[`。
    Char(char),
}

#[derive(Debug, Clone, Copy)]
pub enum Button {
    Left,
    Right,
}

/// 屏幕上的一块。Windows 数的是像素，Mac 数的是点。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

pub type Done<T = ()> = Result<T, String>;

pub fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

pub fn pause(ms: u64) {
    sleep(Duration::from_millis(ms));
}

/// 等到 `check` 给出结果。一直等不到就说等的是什么。
pub fn wait<T>(what: &str, seconds: u64, mut check: impl FnMut() -> Option<T>) -> Done<T> {
    let until = Instant::now() + Duration::from_secs(seconds);
    loop {
        if let Some(found) = check() {
            return Ok(found);
        }
        if Instant::now() > until {
            return Err(format!("等了 {seconds} 秒，没等到：{what}"));
        }
        pause(30);
    }
}

#[cfg(test)]
pub mod tests {
    use std::sync::{Mutex, MutexGuard, PoisonError};

    use super::*;

    /// 会拉起子进程的、要量测试自己一家子的，先拿这把锁，一条一条跑。
    ///
    /// 测试都在同一个进程里，别的用例拉起来的小程序也算这一家子：列的时候还在，去读内存时已经退了，
    /// 就读不到。别的用例红了锁会中毒，照样拿，不跟着红。
    pub fn alone() -> MutexGuard<'static, ()> {
        static ALONE: Mutex<()> = Mutex::new(());
        ALONE.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 量自己以前先占住几兆。测试进程本来只占一兆上下，不到一兆取整成 0，也算没读到。
    pub fn some_memory() -> Vec<u8> {
        std::hint::black_box(vec![1; 8 * 1024 * 1024])
    }

    /// 照平台的写法跑一句命令行。
    fn shell(windows: &str, unix: &str) -> Command {
        let (program, flag, line) = if cfg!(windows) {
            ("cmd", "/c", windows)
        } else {
            ("/bin/sh", "-c", unix)
        };
        let mut command = Command::new(program);
        command.args([flag, line]);
        command
    }

    #[test]
    fn half_a_listing_is_no_listing() {
        let _alone = alone();
        let long = Duration::from_secs(20);
        let (_, whole) = printed(&mut shell("echo all", "echo all"), long).unwrap();
        assert_eq!(String::from_utf8(whole).unwrap().trim(), "all");
        // 打了一半就出错的。
        let half = printed(&mut shell("echo half& exit 1", "echo half; exit 1"), long);
        assert_eq!(half, None);
        assert_eq!(printed(&mut Command::new("没有这个程序"), long), None);
        // 打了一半就不动了的，到时候就算了。
        let begun = Instant::now();
        let stuck = &mut shell(
            "echo half& ping -n 30 127.0.0.1 >nul",
            "echo half; exec sleep 30",
        );
        assert_eq!(printed(stuck, Duration::from_millis(500)), None);
        assert!(begun.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn an_empty_family_is_not_one_that_left() {
        let _alone = alone();
        assert!(listed(Vec::new()).unwrap_err().starts_with(UNVERIFIED));
        let own = std::process::id();
        let all = whole_family(own).unwrap();
        assert!(all.iter().any(|one| one.pid == own));
    }

    #[test]
    fn memory_counts_only_when_every_process_was_read() {
        let mb = |all: u64| Some(all * 1024 * 1024);
        assert_eq!(added_mb([mb(300), mb(500)]), Some(800));
        assert_eq!(added_mb([mb(300), None]), None);
        assert_eq!(added_mb([]), None);
        assert_eq!(added_mb([Some(0), Some(0)]), None);
    }
}
