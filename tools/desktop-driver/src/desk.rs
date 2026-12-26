//! 桌面：能不能输入、窗口、键盘鼠标、剪贴板、截图、进程。两个平台各一份，名字一样，检查照用。
//!
//! 键盘鼠标都走系统的输入接口，和人按下去是同一条路。每一次按键之前都核对：桌面没有锁、
//! 前台就是要输入的那个窗口。有一样不对就报“无法输入”，一个键也不发。

use std::{
    thread::sleep,
    time::{Duration, Instant},
};

#[cfg(target_os = "macos")]
mod mac;
#[cfg(windows)]
mod win;
#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(windows)]
pub use win::*;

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
