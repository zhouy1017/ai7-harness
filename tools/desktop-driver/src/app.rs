//! 被测的软件：打开、点进稿件、关上。

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Child, Command},
};

use windows::Win32::UI::Input::KeyboardAndMouse::*;

use crate::{
    desk::{self, Done, Window, family, pause, text, wait},
    page::Page,
};

/// 出错时的截图，在工作目录里。
pub const MIDWAY: &str = "midway.png";

pub struct App {
    child: Child,
    pub window: Window,
}

impl App {
    /// 打开，等到窗口出来。`env` 是另加的环境变量。
    pub fn open(program: &Path, env: &[(&str, &str)]) -> Done<Self> {
        Self::open_with(program, &[], env)
    }

    pub fn open_with(program: &Path, args: &[PathBuf], env: &[(&str, &str)]) -> Done<Self> {
        desk::ready()?;
        let mut child = Command::new(program)
            .args(args)
            .envs(env.iter().copied())
            .spawn()
            .map_err(|error| format!("打不开 {}：{error}", program.display()))?;
        let pid = child.id();
        let window = wait("软件的窗口", 30, || {
            Window::all_of(pid)
                .into_iter()
                .find(|window| window.title().starts_with("AI7") && window.class() != "#32770")
        });
        match window {
            Ok(window) => Ok(Self { child, window }),
            Err(why) => {
                let _ = child.kill();
                Err(why)
            }
        }
    }

    /// 打开，并接上页面的调试口，等到稿件出来、光标在稿件里。
    pub fn open_watched(program: &Path, browser: &Path) -> Done<(Self, Page)> {
        Self::open_watched_with(program, browser, "")
    }

    pub fn open_watched_with(program: &Path, browser: &Path, more: &str) -> Done<(Self, Page)> {
        let (app, mut page) = Self::open_page(program, browser, more)?;
        page.wait_status("已保存", 30)?;
        app.window.bring_forward()?;
        wait("光标在稿件里", 5, || {
            page.in_manuscript().ok()?.then_some(())
        })?;
        Ok((app, page))
    }

    /// 只接上页面，不等稿件。
    pub fn open_page(program: &Path, browser: &Path, more: &str) -> Done<(Self, Page)> {
        // 上一次的端口还写在里面，会接错。
        let _ = fs::remove_file(browser.join("EBWebView/DevToolsActivePort"));
        let arguments = format!("--remote-debugging-port=0 {more}");
        let app = Self::open(
            program,
            &[("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", &arguments)],
        )?;
        let page = Page::open(browser)?;
        Ok((app, page))
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// 页面里的一点在屏幕上的位置。
    fn on_screen(&self, page: &mut Page, point: &str) -> Done<(i32, i32)> {
        let place = page.eval(point)?;
        let (Some(x), Some(y)) = (place[0].as_f64(), place[1].as_f64()) else {
            return Err(format!("页面里没有：{point}"));
        };
        let ratio = page.number("devicePixelRatio")?;
        let inside = self.window.inside();
        Ok((
            inside.left + (x * ratio).round() as i32,
            inside.top + (y * ratio).round() as i32,
        ))
    }

    /// 用鼠标把光标点到第几段的第几个字前面，并核对真的到了那里。
    pub fn put_cursor(&self, page: &mut Page, paragraph: usize, offset: usize) -> Done {
        let point = format!("ai7Driver.place({paragraph}, {offset})");
        self.click_at(page, &point, MOUSEEVENTF_LEFTDOWN)?;
        // 编辑器刚拿到焦点的 200 毫秒里，会把光标跳到开头当成浏览器的毛病改回去。人没有这么快。
        pause(250);
        check_cursor(page, (paragraph, offset), (paragraph, offset))
    }

    /// 从光标处按住 Shift 往后选几个字。
    pub fn select_forward(&self, page: &mut Page, count: usize) -> Done {
        let [start, _] = page.selection()?;
        for _ in 0..count {
            desk::press(self.window, &[VK_SHIFT], VK_RIGHT)?;
        }
        check_cursor(page, start, (start.0, start.1 + count))
    }

    /// 用鼠标点页面上的按钮。
    pub fn click_button(&self, page: &mut Page, label: &str) -> Done {
        let name = serde_json::to_string(label).map_err(text)?;
        let point = format!("ai7Driver.button({name})");
        self.click_at(page, &point, MOUSEEVENTF_LEFTDOWN)
    }

    /// 点页面里的一点，`point` 是算出 `[x, y]` 的表达式。
    pub fn click_at(&self, page: &mut Page, point: &str, button: MOUSE_EVENT_FLAGS) -> Done {
        let (x, y) = self.on_screen(page, point)?;
        desk::click(self.window, x, y, button)
    }

    pub fn service(&self) -> Option<u32> {
        family(self.pid())
            .into_iter()
            .find(|one| one.name.starts_with("ai7-backend") && one.parent == self.pid())
            .map(|one| one.pid)
    }

    pub fn kill_service(&self) -> Done {
        let service = self.service().ok_or("服务没有在运行")?;
        desk::kill(service)?;
        wait("服务没了", 5, || (!desk::alive(service)).then_some(()))
    }

    /// 点窗口右上角关闭，等到全部进程都退出。
    pub fn close(self) -> Done {
        let all = own_family(self.pid());
        self.window.close();
        let left = || -> Vec<_> { all.iter().filter(|one| one.alive()).collect() };
        wait("软件和它的全部进程退出", 20, || {
            left().is_empty().then_some(())
        })
        .map_err(|why| format!("{why}，还剩 {:?}", left()))
    }

    /// 应当已经自己退出了。
    pub fn wait_gone(&mut self) -> Done {
        wait("软件退出", 15, || {
            self.child.try_wait().ok().flatten().map(|_| ())
        })
    }
}

/// 出错半路退出时也不留下进程。
impl Drop for App {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            // 趁窗口还在，留一张当时的样子，由 `Bench::check` 改成那一项的名字。
            let _ = desk::screenshot(Path::new(MIDWAY));
            for one in family(self.pid()) {
                let _ = desk::kill(one.pid);
            }
            let _ = self.child.wait();
            pause(300);
        }
    }
}

/// 软件的全部进程。内核有时会顺手拉起系统的更新程序，那个不归软件管，它自己会走。
pub fn own_family(pid: u32) -> Vec<desk::Process> {
    let mut all = family(pid);
    all.retain(|one| one.name != "MicrosoftEdgeUpdate.exe");
    all
}

pub fn check_cursor(page: &mut Page, start: (usize, usize), end: (usize, usize)) -> Done {
    let wanted = [start, end];
    let mut last = None;
    wait("", 2, || {
        last = page.selection().ok();
        (last == Some(wanted)).then_some(())
    })
    .map_err(|_| format!("光标应当在 {wanted:?}，实际在 {last:?}"))
}

/// 便携版的一份：程序目录，和里面的稿件。
pub struct Portable {
    pub dir: PathBuf,
    pub program: PathBuf,
}

impl Portable {
    pub fn at(dir: PathBuf) -> Self {
        Self {
            program: dir.join("AI7.exe"),
            dir,
        }
    }

    pub fn data(&self) -> PathBuf {
        self.dir.join("data")
    }

    pub fn browser(&self) -> PathBuf {
        self.data().join("webview")
    }
}

pub fn copy_dir(from: &Path, to: &Path) -> Done {
    fs::create_dir_all(to).map_err(text)?;
    for entry in fs::read_dir(from).map_err(text)? {
        let entry = entry.map_err(text)?;
        let target = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target).map_err(text)?;
        }
    }
    Ok(())
}
