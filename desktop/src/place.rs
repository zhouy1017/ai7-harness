//! 稿件和浏览器缓存放在哪里。
//!
//! | 版本 | 稿件 | 浏览器缓存 |
//! |---|---|---|
//! | 安装版 | `<本机数据目录>/<应用标识>.library` | `<本机数据目录>/<应用标识>` |
//! | 便携版（只有 Windows） | 程序旁边的 `data` | `data/webview` |
//!
//! 本机数据目录在 Windows 上是 `%LOCALAPPDATA%`，在 Mac 上是 `~/Library/Application Support`。
//! 预览版、开发版的应用标识不同，所以各放各的。
//! 稿件不放在 `<应用标识>` 里：Windows 的卸载程序有一个“删除应用程序数据”的勾，勾上就把那个
//! 目录整个删掉；Mac 上的清理软件也按应用标识找东西删。
//!
//! Mac 的浏览器内核不让改缓存的位置，由系统放在 `~/Library/WebKit/<应用标识>` 和
//! `~/Library/Caches/<应用标识>`。`<应用标识>` 目录里只有编好的断网规则。

use std::{
    fmt::Display,
    path::{Path, PathBuf},
};

/// 随程序带的服务，和程序放在一起。
pub const SERVICE: &str = if cfg!(windows) {
    "ai7-backend.exe"
} else {
    "ai7-backend"
};

/// 程序旁边有这个文件，就是便携版。它同时是给编辑看的说明，只放进 ZIP。Mac 没有便携版，不认它：
/// 程序在 `AI7.app` 里面，往里面写东西会弄坏签名，换新版时稿件也会跟着没了。
const PORTABLE: &str = "portable.txt";

#[derive(Debug, PartialEq, Eq)]
pub struct Place {
    pub data: PathBuf,
    pub browser: PathBuf,
    portable: bool,
}

impl Place {
    pub fn find(program_dir: &Path, local_data: &Path, identifier: &str) -> Self {
        if !cfg!(target_os = "macos") && program_dir.join(PORTABLE).is_file() {
            return Self {
                portable: true,
                ..Self::all_in(program_dir.join("data"))
            };
        }
        Self {
            data: local_data.join(format!("{identifier}.library")),
            browser: local_data.join(identifier),
            portable: false,
        }
    }

    /// 都放在这一个目录里。
    pub fn all_in(data: PathBuf) -> Self {
        Self {
            browser: data.join("webview"),
            data,
            portable: false,
        }
    }

    /// 稿件目录用不了时，给编辑看的话。便携版不改用别处，免得稿件悄悄分成两份。
    pub fn unusable(&self, why: &impl Display) -> String {
        let place = self.data.display();
        let action = if self.portable {
            "请把整个 AI7 文件夹移到能写入的地方，例如“文档”或者 U 盘，再打开。"
        } else {
            "请看看磁盘还有没有空间，这个文件夹让不让写入，再打开。"
        };
        format!("放稿件的文件夹写不进去：\n{place}\n\n{action}原来的稿件没有动过。\n\n（{why}）")
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn each_edition_keeps_its_own_library() {
        let dir = ai7_tests::new_data_dir();
        let local = dir.join("local");
        let find = |identifier| Place::find(&dir, &local, identifier);
        let installed = find("app.ai7.desktop");
        let preview = find("app.ai7.desktop.preview");
        assert_ne!(installed.data, preview.data);
        for place in [&installed, &preview] {
            assert!(!place.data.starts_with(&place.browser), "清缓存不能碰稿件");
            assert!(!place.browser.starts_with(&place.data));
        }

        fs::write(dir.join(PORTABLE), "").unwrap();
        let portable = find("app.ai7.desktop");
        if cfg!(target_os = "macos") {
            assert_eq!(portable, installed, "Mac 没有便携版，稿件不能写进程序里");
        } else {
            assert_eq!(portable.data, dir.join("data"));
            assert!(portable.browser.starts_with(&dir), "移动文件夹时一起走");
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
