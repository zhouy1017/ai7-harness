//! 用系统键盘鼠标改稿：冷启动、选区、退格、替换、剪贴板、失焦、关闭、重开。

#[cfg(windows)]
use std::path::Path;

use crate::{
    app::{App, check_cursor},
    bench::{Bench, pick, splice},
    desk::{self, Button, Key, Window, characters, press, wait},
};
#[cfg(windows)]
use crate::{
    bench::names_in,
    desk::{Done, family, text},
    screen::Screen,
};

const BOOK: &str = "luxun-nahan";

pub fn run(bench: &mut Bench) {
    bench.check(6, "驱动自检：前台不对就不输入", |bench| {
        let (portable, paragraphs) = bench.portable(BOOK)?;
        let (app, mut page) = App::open_watched(&portable)?;
        let mut other = bench.someone_else()?;
        let seen = (|| {
            let front = wait("另一个软件的窗口", 30, || {
                Window::all_of(other.pid()).first().copied()
            })?;
            front.bring_forward()?;
            let refusals = [
                characters(app.window, "错"),
                press(app.window, &[], Key::Back),
                press(app.window, &[Key::Main], Key::Char('v')),
            ];
            for refused in &refusals {
                match refused {
                    Err(why) if why.starts_with("无法输入") => {}
                    other => return Err(format!("前台不对也输入了：{other:?}")),
                }
            }
            Ok(refusals[0].clone().unwrap_err())
        })();
        other.kill();
        let seen = seen?;
        if page.paragraphs()? != paragraphs {
            return Err("稿件变了".into());
        }
        app.close()?;
        bench.library_is(&portable.data(), &paragraphs)?;
        Ok(format!("三种输入都拒绝：{seen}"))
    });

    bench.check(6, "驱动自检：故意选错和存错都报错", |bench| {
        let (portable, mut paragraphs) = bench.portable(BOOK)?;
        let [one, other] = pick(&paragraphs, 2)[..] else {
            unreachable!()
        };
        let (app, mut page) = App::open_watched(&portable)?;
        app.put_cursor(&mut page, one, 4)?;
        let wrong_place = check_cursor(&mut page, (other, 4), (other, 4));
        let Err(wrong_place) = wrong_place else {
            return Err("光标在别的段，却没有报错".into());
        };
        app.select_forward(&mut page, 3)?;
        let wrong_range = check_cursor(&mut page, (one, 4), (one, 6));
        if wrong_range.is_ok() {
            return Err("多选了一个字，却没有报错".into());
        }
        app.close()?;
        splice(&mut paragraphs[one], 0, 0, "没有改过");
        let Err(wrong_text) = bench.library_is(&portable.data(), &paragraphs) else {
            return Err("库里的文字不对，却没有报错".into());
        };
        let short = wrong_text.chars().take(18).collect::<String>();
        Ok(format!("{wrong_place}；{short}…"))
    });

    bench.check(6, "正式包三次冷启动，每次都改完存好重开", |bench| {
        let (portable, mut wanted) = bench.portable(BOOK)?;
        let places = pick(&wanted, 4);
        for round in 1..=3 {
            let (app, mut page) = App::open_watched(&portable)?;
            if page.paragraphs()? != wanted {
                return Err(format!("第 {round} 次打开，文字和上次存的不一样"));
            }
            let to = app.window;

            // 键入、退格、向前删除。
            app.put_cursor(&mut page, places[0], 5)?;
            characters(to, "键入四五")?;
            press(to, &[], Key::Back)?;
            press(to, &[], Key::Delete)?;
            splice(&mut wanted[places[0]], 5, 1, "键入四");
            page.wait_saved()?;

            // 选中以后替换。
            app.put_cursor(&mut page, places[1], 3)?;
            app.select_forward(&mut page, 4)?;
            characters(to, "替换")?;
            splice(&mut wanted[places[1]], 3, 4, "替换");
            page.wait_saved()?;

            // 剪切、复制、粘贴，走系统剪贴板。
            app.put_cursor(&mut page, places[2], 2)?;
            app.select_forward(&mut page, 3)?;
            press(to, &[Key::Main], Key::Char('x'))?;
            let cut: String = wanted[places[2]].chars().skip(2).take(3).collect();
            splice(&mut wanted[places[2]], 2, 3, "");
            // Mac 上看别的软件放进剪贴板的字，系统会弹框问，这里就不看：贴出来对就是对。
            #[cfg(windows)]
            wait("剪下来的字", 3, || {
                (desk::copied().ok()? == cut).then_some(())
            })?;
            app.put_cursor(&mut page, places[3], 1)?;
            press(to, &[Key::Main], Key::Char('v'))?;
            press(to, &[Key::Main], Key::Char('v'))?;
            splice(&mut wanted[places[3]], 1, 0, &cut.repeat(2));
            page.wait_saved()?;

            // 从别处复制来的、不在基本平面的字。
            desk::copy("外来𠮷字")?;
            press(to, &[Key::Main], Key::Char('v'))?;
            splice(&mut wanted[places[3]], 1 + cut.chars().count() * 2, 0, "外来𠮷字");
            page.wait_saved()?;

            // 打完马上去别的窗口，也要存上。
            app.put_cursor(&mut page, places[0], 1)?;
            characters(to, "失焦")?;
            splice(&mut wanted[places[0]], 1, 0, "失焦");
            to.minimize()?;
            page.wait_saved()?;
            to.bring_forward()?;
            check_cursor(&mut page, (places[0], 3), (places[0], 3))?;

            // 打完不等，直接关。
            characters(to, "就关")?;
            splice(&mut wanted[places[0]], 3, 0, "就关");
            // 字刚送出去，到页面里还要一会儿。对上就关，比存盘早得多。
            wait("页面上的文字和打的一样", 2, || {
                (page.paragraphs().ok()? == wanted).then_some(())
            })
            .map_err(|why| format!("第 {round} 次：{why}"))?;
            app.close()?;
            bench.library_is(&portable.data(), &wanted)?;
        }
        Ok("三次都是：键入、退格、向前删除、替换、剪切、粘贴、失焦、直接关，页面和库逐段相同，进程全部退出".into())
    });

    #[cfg(windows)]
    as_delivered(bench);
}

#[cfg(windows)]
fn as_delivered(bench: &mut Bench) {
    bench.check(
        6,
        "原样打开正式包，不带调试口也能改能存",
        |bench| {
            let (portable, mut wanted) = bench.portable(BOOK)?;
            let mut inside = names_in(&portable.dir)?;
            inside.retain(|name| name != "data");
            if inside != ["AI7.exe", "ai7-backend.exe", "licenses", "portable.txt"] {
                return Err(format!("包里应当只有程序、服务、字体的许可和便携标记，实际是 {inside:?}"));
            }
            // 先证明数得出来：开着调试口时是有网络端口的。
            let (watched, page) = App::open_watched(&portable)?;
            if sockets(&watched)?.is_empty() {
                return Err("开着调试口却没有数到网络端口，这项检查本身没有用".into());
            }
            drop(page);
            watched.close()?;
            let _ = std::fs::remove_file(portable.browser().join("EBWebView/DevToolsActivePort"));

            let app = App::open(&portable.program, &portable.env())?;
            let screen = Screen::new()?;
            let to = app.window;
            wait("状态“已保存”", 30, || {
                screen.words(to).ok()?.contains("已保存").then_some(())
            })?;
            to.bring_forward()?;
            // 一打开光标就在稿件最前面。
            characters(to, "原样")?;
            desk::pause(1500);
            let port = portable.browser().join("EBWebView/DevToolsActivePort");
            if port.exists() {
                return Err("没有要求，却开了调试口".into());
            }
            let open = sockets(&app)?;
            if !open.is_empty() {
                return Err(format!("软件开着网络端口或者连着网：{open:?}"));
            }
            bench.shot("原样打开正式包");
            app.close()?;
            splice(&mut wanted[0], 0, 0, "原样");
            bench.library_is(&portable.data(), &wanted)?;
            Ok("包里只有两个程序和一份说明；全部进程没有一个 TCP 端口或连接；用读屏接口看到“已保存”，键入两个字，关上后库里正好多这两个字".into())
        },
    );
}

/// 锁上屏幕以后什么都不收。锁了就解不开：Windows 由 `run.py` 接着注销、重启，Mac 由 Owner 解开。
pub fn locked(bench: &mut Bench) {
    bench.check(6, "锁屏时拒绝输入", |bench| {
        let (portable, wanted) = bench.portable(BOOK)?;
        let (app, _page) = App::open_watched(&portable)?;
        desk::lock_screen()?;
        let why = wait("屏幕锁上", 15, || desk::ready().err())?;
        desk::pause(1500);
        let tries = [
            characters(app.window, "锁"),
            press(app.window, &[], Key::Back),
            desk::click(app.window, 400, 400, Button::Left),
            app.window.bring_forward(),
            App::open(&portable.program, &portable.env()).map(|_| ()),
        ];
        for tried in &tries {
            if !matches!(tried, Err(why) if why.starts_with("无法输入")) {
                return Err(format!("锁着屏却没有拒绝：{tried:?}"));
            }
        }
        drop(app);
        bench.library_is(&portable.data(), &wanted)?;
        Ok(format!(
            "键入、按键、鼠标、换前台、打开都拒绝：{why}；稿件没有变"
        ))
    });
}

pub fn after_restart(bench: &mut Bench) {
    bench.check(6, "重启并自动登录以后，接着能操作", |bench| {
        let (portable, mut wanted) = bench.portable(BOOK)?;
        let (app, mut page) = App::open_watched(&portable)?;
        characters(app.window, "重启后")?;
        page.wait_saved()?;
        app.close()?;
        splice(&mut wanted[0], 0, 0, "重启后");
        bench.library_is(&portable.data(), &wanted)?;
        Ok("打开、改稿、存好、关上正常".into())
    });
}

/// 软件全部进程的 TCP 端口和连接。
#[cfg(windows)]
fn sockets(app: &App) -> Done<Vec<String>> {
    let family: Vec<_> = family(app.pid())
        .iter()
        .map(|one| one.pid.to_string())
        .collect();
    let listed = desk::hidden(Path::new("netstat"))
        .arg("-ano")
        .output()
        .map_err(text)?;
    Ok(String::from_utf8_lossy(&listed.stdout)
        .lines()
        .filter(|line| line.trim_start().starts_with("TCP"))
        .filter(|line| {
            line.split_whitespace()
                .last()
                .is_some_and(|pid| family.iter().any(|one| one == pid))
        })
        .map(str::to_owned)
        .collect())
}
