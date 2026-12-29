//! 被测的软件：打开、点进稿件、关上。

use std::{
    fs,
    path::{Path, PathBuf},
};

use crate::{
    desk::{self, Button, Done, Key, Running, Window, family, pause, text, wait, whole_family},
    page::Page,
};

/// 出错时留下的样子，在工作目录里。
pub const MIDWAY: &str = "midway";

pub struct App {
    running: Running,
    pub window: Window,
}

impl App {
    /// 打开，等到窗口出来。`env` 是另加的环境变量。
    pub fn open(program: &Path, env: &[(&str, String)]) -> Done<Self> {
        Self::open_with(program, &[], env)
    }

    pub fn open_with(program: &Path, args: &[&Path], env: &[(&str, String)]) -> Done<Self> {
        desk::ready()?;
        Self::take(desk::launch(program, args, env)?)
    }

    /// 等到刚打开的这个的窗口出来。
    pub fn take(mut running: Running) -> Done<Self> {
        let pid = running.pid();
        match wait("软件的窗口", 30, || desk::main_window(pid)) {
            Ok(window) => Ok(Self { running, window }),
            Err(why) => {
                running.kill();
                Err(why)
            }
        }
    }

    /// 打开，并接上能看页面的口，等到稿件出来、光标在稿件里。
    pub fn open_watched(portable: &Portable) -> Done<(Self, Page)> {
        Self::open_watched_with(portable, "")
    }

    /// `more` 是另给浏览器内核的参数，只有 Windows 有。
    pub fn open_watched_with(portable: &Portable, more: &str) -> Done<(Self, Page)> {
        let (app, mut page) = Self::open_page(portable, more)?;
        page.wait_status("已保存", 30)?;
        // 接得早时，观察员装在了还没换成稿件的那一页上。
        page.listen_again()?;
        app.window.bring_forward()?;
        wait("光标在稿件里", 5, || {
            page.in_manuscript().ok()?.then_some(())
        })?;
        Ok((app, page))
    }

    /// 只接上页面，不等稿件。
    #[cfg(windows)]
    pub fn open_page(portable: &Portable, more: &str) -> Done<(Self, Page)> {
        let browser = portable.browser();
        // 上一次的端口还写在里面，会接错。
        let _ = fs::remove_file(browser.join("EBWebView/DevToolsActivePort"));
        let arguments = format!("--remote-debugging-port=0 {more}");
        let env = page_env(portable, arguments);
        let app = Self::open(&portable.program, &env)?;
        let page = Page::open(&browser)?;
        Ok((app, page))
    }

    #[cfg(target_os = "macos")]
    pub fn open_page(portable: &Portable, _: &str) -> Done<(Self, Page)> {
        let port = crate::page::free_port()?;
        let mut env = portable.env();
        env.push(("TAURI_WEBDRIVER_PORT", port.to_string()));
        let app = Self::open(&portable.program, &env)?;
        let page = Page::open(port)?;
        Ok((app, page))
    }

    pub fn pid(&self) -> u32 {
        self.running.pid()
    }

    /// 页面里的一点在屏幕上的位置。
    fn on_screen(&self, page: &mut Page, point: &str) -> Done<(i32, i32)> {
        let place = page.eval(point)?;
        let (Some(x), Some(y)) = (place[0].as_f64(), place[1].as_f64()) else {
            return Err(format!("页面里没有：{point}"));
        };
        let ratio = desk::screen_units(page.number("devicePixelRatio")?);
        let inside = self.window.inside();
        Ok((
            inside.left + (x * ratio).round() as i32,
            inside.top + (y * ratio).round() as i32,
        ))
    }

    /// 用鼠标把光标点到第几段的第几个字前面，并核对真的到了那里。
    pub fn put_cursor(&self, page: &mut Page, paragraph: usize, offset: usize) -> Done {
        let point = format!("ai7Driver.place({paragraph}, {offset})");
        self.click_at(page, &point, Button::Left)?;
        // 编辑器刚拿到焦点的 200 毫秒里，会把光标跳到开头当成浏览器的毛病改回去。人没有这么快。
        pause(250);
        check_cursor(page, (paragraph, offset), (paragraph, offset))
    }

    /// 从光标处按住 Shift 往后选几个字。
    pub fn select_forward(&self, page: &mut Page, count: usize) -> Done {
        let [start, _] = page.selection()?;
        for _ in 0..count {
            desk::press(self.window, &[Key::Shift], Key::Right)?;
        }
        check_cursor(page, start, (start.0, start.1 + count))
    }

    /// 用鼠标点页面上的按钮。
    pub fn click_button(&self, page: &mut Page, label: &str) -> Done {
        let name = serde_json::to_string(label).map_err(text)?;
        let point = format!("ai7Driver.button({name})");
        self.click_at(page, &point, Button::Left)
    }

    /// 从页面里的一点按住左键往下拖这么多个页面像素。
    #[cfg(windows)]
    pub fn drag(&self, page: &mut Page, point: &str, down: i32) -> Done {
        let from = self.on_screen(page, point)?;
        let ratio = desk::screen_units(page.number("devicePixelRatio")?);
        let to = (from.0, from.1 + (f64::from(down) * ratio).round() as i32);
        desk::drag(self.window, from, to, || {
            // 没拖起来由叫它的地方来说。
            let _ = wait("拖起来", 5, || {
                let started = "ai7Driver.log.some((one) => one.kind === 'dragstart')";
                (page.eval(started).ok()? == true).then_some(())
            });
        })
    }

    /// 点页面里的一点，`point` 是算出 `[x, y]` 的表达式。
    pub fn click_at(&self, page: &mut Page, point: &str, button: Button) -> Done {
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

    /// 要点关闭以前先看软件还在：自己崩掉的，不能算成点关闭关掉的。
    pub fn still_there(&mut self) -> Done {
        if self.running.gone() || !self.window.exists() {
            return Err("没有点关闭，软件自己没了".into());
        }
        Ok(())
    }

    /// 点窗口右上角关闭，等到全部进程都退出。
    pub fn close(mut self) -> Done {
        self.still_there()?;
        let all = whole_family(self.pid())?;
        self.window.close();
        let left = || -> Vec<_> { all.iter().filter(|one| one.alive()).collect() };
        wait("软件和它的全部进程退出", 20, || {
            left().is_empty().then_some(())
        })
        .map_err(|why| format!("{why}，还剩 {:?}", left()))
    }

    /// 应当已经自己退出了。
    pub fn wait_gone(&mut self) -> Done {
        wait("软件退出", 15, || self.running.gone().then_some(()))
    }
}

/// 出错半路退出时也不留下进程。
impl Drop for App {
    fn drop(&mut self) {
        if !self.running.gone() {
            // 趁窗口还在，留下当时的样子，由 `Bench::check` 改成那一项的名字。
            let _ = desk::picture(Path::new(MIDWAY));
            for one in family(self.pid()) {
                let _ = desk::kill(one.pid);
            }
            self.running.kill();
            pause(300);
        }
    }
}

#[cfg(windows)]
fn page_env(portable: &Portable, arguments: String) -> Vec<(&'static str, String)> {
    let mut env = portable.env();
    env.push(("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", arguments));
    env
}

/// 光标到位最多等几秒。
const CURSOR_S: u64 = 10;

pub fn check_cursor(page: &mut Page, start: (usize, usize), end: (usize, usize)) -> Done {
    let wanted = [start, end];
    let mut last = None;
    // 百万字短段稿在忙的电脑上，光标几秒才到位。慢不慢另有按键的数来说，这里只看到没到。
    wait("", CURSOR_S, || {
        last = page.selection().ok();
        (last == Some(wanted)).then_some(())
    })
    .map_err(|_| format!("光标应当在 {wanted:?}，实际在 {last:?}"))
}

/// 自成一份的软件：程序，和它自己的稿件，不碰这台电脑上别的。
///
/// Windows 上就是便携版。Mac 没有便携版，是换了家目录的一份，位置照正式的算法来。
pub struct Portable {
    pub dir: PathBuf,
    pub program: PathBuf,
    #[cfg(target_os = "macos")]
    identifier: &'static str,
}

#[cfg(windows)]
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

    /// 旧版书库默认放在本机数据目录下，软件看到的是旁边一个空的假目录：打开“设置”就会去找旧版，
    /// 不能让它看见这台电脑上真的那一个。Mac 上家目录本来就换过。
    ///
    /// 换掉 `LOCALAPPDATA` 只改了读这个环境变量的地方（服务找旧版就是）。WebView2 的数据目录由
    /// 软件明着指到 `data/webview`（`desktop/src/browser.rs`）；系统的“已知文件夹”接口不看这个
    /// 变量（开发机上试过），软件自己找本机数据目录走的就是它。软件起的子进程（含浏览器内核）
    /// 会继承假的值。输入法在这种环境下能不能照常组字，只能开真窗口看，还没有看过。
    pub fn env(&self) -> Vec<(&'static str, String)> {
        let pretend = self.pretend().to_string_lossy().into_owned();
        vec![("LOCALAPPDATA", pretend)]
    }

    pub fn pretend(&self) -> PathBuf {
        self.dir.with_file_name("假的本机目录")
    }

    /// 放着两个程序的文件夹。
    pub fn programs(&self) -> PathBuf {
        self.dir.clone()
    }
}

#[cfg(target_os = "macos")]
impl Portable {
    pub fn at(dir: PathBuf, app: &str, identifier: &'static str) -> Self {
        Self {
            program: dir.join(app),
            dir,
            identifier,
        }
    }

    pub fn data(&self) -> PathBuf {
        self.home().join(format!(
            "Library/Application Support/{}.library",
            self.identifier
        ))
    }

    fn home(&self) -> PathBuf {
        self.dir.join("home")
    }

    pub fn env(&self) -> Vec<(&'static str, String)> {
        vec![("HOME", self.home().to_string_lossy().into_owned())]
    }

    /// 放着两个程序的文件夹。
    pub fn programs(&self) -> PathBuf {
        self.program.join("Contents/MacOS")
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

#[cfg(all(test, windows))]
pub mod tests {
    use super::*;

    /// 一个自己已经退出了的“软件”，不开任何窗口。
    pub fn gone_app() -> App {
        let args = [Path::new("/c"), Path::new("exit 3")];
        let mut running = desk::launch(Path::new("cmd"), &args, &[]).unwrap();
        wait("自己退出", 10, || running.gone().then_some(())).unwrap();
        App {
            running,
            window: Window(Default::default()),
        }
    }

    #[test]
    fn a_portable_copy_never_sees_the_real_old_library() {
        let portable = Portable::at(PathBuf::from(r"C:\work\便携 版\AI7"));
        let empty = ("LOCALAPPDATA", r"C:\work\便携 版\假的本机目录".to_owned());
        assert!(portable.env().contains(&empty));
        assert!(page_env(&portable, String::new()).contains(&empty));
    }

    #[test]
    fn closing_software_that_already_left_is_a_failure() {
        let _alone = desk::tests::alone();
        let why = gone_app().close().unwrap_err();
        assert!(why.contains("软件自己没了"), "{why}");
    }
}
