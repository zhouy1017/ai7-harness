//! 不带驱动的正式包，照编辑拿到的那样操作：只用系统的键盘鼠标，用读屏接口看，从库里核对。
//!
//! 看不到页面里的事件，那些由测试壳核对。

use std::{
    env, fs,
    net::TcpListener,
    path::Path,
    process::Command,
    time::{Duration, UNIX_EPOCH},
};

use crate::{
    app::{App, Portable, copy_dir},
    bench::{Bench, splice},
    desk::{
        self, Button, Done, Key, characters, family, keys, pause, press, text, wait, whole_family,
    },
    library,
    trouble::{save_to, where_to},
};

const BOOK: &str = "sample1";

/// 系统自带的那些，有的把书稿送出去，有的会改字，一样都不许有。
pub const MENU: [&str; 3] = ["剪切", "拷贝", "粘贴"];

pub fn run(bench: &mut Bench) {
    bench.check(
        6,
        "正式包三次冷启动，改完存好，打完字马上 ⌘Q",
        |bench| {
            let (mine, mut wanted) = with_book(bench, "正式")?;
            for round in 1..=3 {
                let app = open(&mine)?;
                characters(app.window, "正式")?;
                saved(&app)?;
                // 这两个字还没有来得及存。
                characters(app.window, "就退")?;
                press(app.window, &[Key::Main], Key::Char('q'))?;
                quit(app)?;
                splice(&mut wanted[0], 0, 0, "正式就退");
                bench
                    .library_is(&mine.data(), &wanted)
                    .map_err(|why| format!("第 {round} 次：{why}"))?;
            }
            Ok("三次都是：键入、存好、再键入马上 ⌘Q，库里一个字不少，进程全部退出".into())
        },
    );

    bench.check(1, "正式包里打拼音", |bench| {
        let (mine, mut wanted) = with_book(bench, "正式")?;
        let app = open(&mine)?;
        desk::pinyin()?;
        // 输入法是驱动在后台换的，前台窗口不一定马上接上。点一下稿件，等于编辑动了一下。
        let area = app.window.inside();
        let (x, y) = ((area.left + area.right) / 2, (area.top + area.bottom) / 2);
        desk::click(app.window, x, y, Button::Left)?;
        desk::to_start(app.window)?;
        pause(300);
        spell(&app)?;
        app.close()?;
        splice(&mut wanted[0], 0, 0, "你好");
        bench.library_is(&mine.data(), &wanted)?;
        Ok("提交“你好”、取消“beijing”，库里只多“你好”".into())
    });

    bench.check(
        1,
        "在别的软件里换成拼音，切回来直接打",
        |bench| {
            let (mine, mut wanted) = with_book(bench, "正式")?;
            let app = open(&mine)?;
            let other = bench.preview("别的软件")?;
            let other = App::open(&other.program, &other.env())?;
            other.window.bring_forward()?;
            pause(500);
            desk::pinyin()?;
            app.window.bring_forward()?;
            pause(500);
            let typed = spell(&app);
            other.close()?;
            typed?;
            app.close()?;
            splice(&mut wanted[0], 0, 0, "你好");
            bench.library_is(&mine.data(), &wanted)?;
            Ok("没有点稿件，提交“你好”、取消“beijing”，库里只多“你好”".into())
        },
    );

    bench.check(4, "正式包里服务断开，自动接上", |bench| {
        let (mine, mut wanted) = with_book(bench, "正式")?;
        let app = open(&mine)?;
        characters(app.window, "断前")?;
        app.kill_service()?;
        wait("服务自动重新打开", 15, || app.service())?;
        characters(app.window, "断后")?;
        saved(&app)?;
        app.close()?;
        splice(&mut wanted[0], 0, 0, "断前断后");
        bench.library_is(&mine.data(), &wanted)?;
        Ok("断开前后打的字都存上了，只存一次".into())
    });

    bench.check(3, "正式包不开网络端口", |bench| {
        let (mine, _) = with_book(bench, "正式")?;
        // 先证明数得出来。
        let own = TcpListener::bind("127.0.0.1:0").map_err(text)?;
        if sockets(&[std::process::id()])?.is_empty() {
            return Err("驱动自己开着端口却没有数到，这项检查本身没有用".into());
        }
        drop(own);
        let app = open(&mine)?;
        let all: Vec<_> = family(app.pid());
        let pids: Vec<_> = all.iter().map(|one| one.pid).collect();
        let open = sockets(&pids)?;
        app.close()?;
        if !open.is_empty() {
            return Err(format!("软件开着网络端口或者连着网：{open:?}"));
        }
        let names: Vec<_> = all.into_iter().map(|one| one.name).collect();
        // 数漏了网页内核的进程，上面那句就不算数。
        if !names.iter().any(|name| name.contains("WebContent")) {
            return Err(format!("没有找到网页内核的进程，只有 {names:?}"));
        }
        Ok(format!("{} 都没有端口或连接", names.join("、")))
    });

    bench.check(3, "正式包的右键菜单", |bench| {
        let (mine, _) = with_book(bench, "正式")?;
        let app = open(&mine)?;
        let area = app.window.inside();
        let middle = ((area.left + area.right) / 2, (area.top + area.bottom) / 2);
        let mut menus = Vec::new();
        for (x, y) in [middle, (area.left + 300, area.top + 20)] {
            desk::click(app.window, x, y, Button::Right)?;
            pause(900);
            menus.push(desk::open_menu(app.pid())?);
            press(app.window, &[], Key::Escape)?;
            pause(300);
        }
        app.close()?;
        let [inside, outside] = &menus[..] else {
            unreachable!()
        };
        if inside != &MENU {
            return Err(format!("稿件里的菜单应当只有 {MENU:?}，却是：{inside:?}"));
        }
        if !outside.is_empty() {
            return Err(format!("稿件外不该有菜单，却有：{outside:?}"));
        }
        Ok(format!("稿件里：{}；稿件外没有菜单", inside.join("、")))
    });

    bench.check(3, "正式包右键菜单里的剪切、粘贴", |bench| {
        let (mine, before) = with_book(bench, "正式")?;
        let mut after = Vec::new();
        // 点右键会选中底下的那个词。
        for name in ["剪切", "粘贴"] {
            let app = open(&mine)?;
            let area = app.window.inside();
            let (x, y) = ((area.left + area.right) / 2, (area.top + area.bottom) / 2);
            desk::click(app.window, x, y, Button::Right)?;
            pause(900);
            desk::choose(app.window, name)?;
            pause(300);
            saved(&app)?;
            app.close()?;
            after.push(library::read(&bench.service(), &mine.data())?.concat());
        }
        let before = before.concat();
        let word = taken_out(&before, &after[0])
            .ok_or("点了“剪切”，稿件里没有正好少掉一个词".to_owned())?;
        let count = |text: &str| text.matches(&word).count();
        if count(&after[1]) != count(&after[0]) + 1 {
            return Err(format!("点了“粘贴”，“{word}”没有回到稿件里"));
        }
        Ok(format!("剪掉“{word}”，再贴回来，库里都对"))
    });

    bench.check(3, "正式包存成 PDF", |bench| {
        let (mine, _) = with_book(bench, "正式")?;
        let app = open(&mine)?;
        press(app.window, &[Key::Main], Key::Char('p'))?;
        let dialog = desk::sheet_of(app.pid(), 20)?;
        pause(2000);
        bench.shot("正式包的打印对话框");
        let button = wait("“PDF”按钮", 5, || {
            let all = dialog.controls(2000).ok()?;
            all.into_iter()
                .find(|one| one.role.ends_with("Button") && one.name.contains("PDF"))
        })?;
        desk::click_control(dialog, &button, Button::Left)?;
        // 按钮左边大的一半直接就是“存储为 PDF”，在打印对话框上再挂出一块。
        wait("存 PDF 的对话框", 10, || {
            dialog
                .controls(2000)
                .ok()?
                .iter()
                .any(where_to)
                .then_some(())
        })?;
        let file = bench.dir.join("out/打印 出来的.pdf");
        let _ = fs::remove_file(&file);
        save_to(dialog, &file, false)?;
        let pdf = wait("PDF 写完", 60, || {
            let pdf = fs::read(&file).ok()?;
            pdf.trim_ascii_end().ends_with(b"%%EOF").then_some(pdf)
        })?;
        app.window.bring_forward()?;
        app.close()?;
        let pages = pdf
            .windows(12)
            .filter(|part| {
                (part.starts_with(b"/Type /Page") && part[11] != b's')
                    || (part.starts_with(b"/Type/Page") && part[10] != b's')
            })
            .count();
        if !pdf.starts_with(b"%PDF") || pages < 5 {
            return Err(format!("打出来的不对，只有 {pages} 页"));
        }
        // 正式包里看不到页面，看它印出来用的是哪种字体。
        if !pdf.windows(11).any(|part| part == b"NotoSerifSC") {
            return Err("存出来的 PDF 里没有嵌随包的 Noto Serif SC".into());
        }
        Ok(format!("存出来 {pages} 页，正文嵌的是 Noto Serif SC"))
    });

    bench.check(
        5,
        "正式版、预览版、测试壳同时开，各存各的",
        |bench| {
            let (mine, mut wanted) = with_book(bench, "正式")?;
            let preview = bench.preview("预览")?;
            let (seed, _) = bench.seed(BOOK)?;
            copy_dir(&seed, &preview.data())?;
            let (first, second) = (open(&mine)?, open(&preview)?);
            characters(second.window, "预览")?;
            saved(&second)?;
            first.window.bring_forward()?;
            characters(first.window, "正式")?;
            saved(&first)?;
            let titles = [first.window.title(), second.window.title()];
            first.close()?;
            second.close()?;
            let mut other = wanted.clone();
            splice(&mut wanted[0], 0, 0, "正式");
            splice(&mut other[0], 0, 0, "预览");
            bench.library_is(&mine.data(), &wanted)?;
            bench.library_is(&preview.data(), &other)?;
            Ok(format!("窗口标题是 {titles:?}，各存各的"))
        },
    );
}

/// 放行过的正式包放在这里。
const PLACE: &str = "/Applications/AI7.app";

/// Owner 从 DMG 里把软件拖进“应用程序”、放行、打开。
///
/// 只核对到这里，别的都放在 `opened` 里：那些不用 Owner 在场，出了错改好可以自己重跑。
pub fn first_open(bench: &mut Bench) {
    bench.check_unseen(5, "下载的 DMG 由 Owner 放行，能打开", |_| {
        let pid = wait("Owner 打开“应用程序”里的 AI7", 600, || {
            // 还没放行时进程就已经在了，要等到窗口出来。这中间还要输密码。
            desk::opened_by_hand(PLACE).filter(|pid| desk::main_window(*pid).is_some())
        })?;
        let mark = Command::new("/usr/bin/xattr")
            .args(["-p", "com.apple.quarantine", PLACE])
            .output()
            .map_err(text)?;
        if !mark.status.success() {
            return Err("软件上没有“来自互联网”的标记，这次不算首次打开".into());
        }
        let app = App::take(desk::running(pid)?)?;
        // 关不关得好，由 `opened` 来查，这里不因为它让 Owner 重来。
        let _ = app.close();
        Ok("拖进“应用程序”、在系统设置里放行以后，窗口出来了".into())
    });
}

/// 趁 Owner 还在，把系统可能弹框问的动作先做一遍：打开、粘贴、打印。两个软件各来一次，问也是分开问的。
pub fn rehearse(bench: &mut Bench) {
    bench.check(
        6,
        "趁 Owner 在，先做一遍可能弹框问的动作",
        |bench| {
            let (mine, mut wanted) = with_book(bench, "正式")?;
            let app = open(&mine)?;
            paste_and_print(&app)?;
            app.close()?;
            splice(&mut wanted[0], 0, 0, "贴上");
            bench.library_is(&mine.data(), &wanted)?;

            let (portable, mut wanted) = bench.portable(BOOK)?;
            let (app, _page) = App::open_watched(&portable)?;
            paste_and_print(&app)?;
            app.close()?;
            splice(&mut wanted[0], 0, 0, "贴上");
            bench.library_is(&portable.data(), &wanted)?;
            Ok("正式包和测试壳都能粘贴、能打开打印对话框，没有被别的窗口挡住".into())
        },
    );
}

fn paste_and_print(app: &App) -> Done {
    desk::copy("贴上")?;
    press(app.window, &[Key::Main], Key::Char('v'))?;
    saved(app)?;
    press(app.window, &[Key::Main], Key::Char('p'))?;
    let dialog = desk::sheet_of(app.pid(), 20)?;
    pause(1500);
    desk::press_button(dialog, &["取消", "Cancel"])?;
    wait("打印对话框关上", 10, || {
        (!dialog.exists()).then_some(())
    })?;
    app.window.bring_forward()
}

/// 放行过的那一份，自己再打开。稿件这次在正式的位置。
pub fn opened(bench: &mut Bench) {
    bench.check(
        5,
        "放行过的那一份再打开，能改、能存",
        |bench| {
            let program = Path::new(PLACE);
            let app = App::open(program, &[])?;
            wait("“还没有书”", 60, || {
                desk::words(app.window)
                    .ok()?
                    .contains("还没有书")
                    .then_some(())
            })?;
            app.window.bring_forward()?;
            app.close()?;

            let home = env::var_os("HOME").ok_or("没有家目录")?;
            let data = Path::new(&home).join("Library/Application Support/app.ai7.desktop.library");
            // 正式包还没有导入，把样书放到它自己刚建的空库里。原来的挪开，不删。
            let began = fs::read_to_string(bench.dir.join("began")).map_err(text)?;
            set_aside(
                &data,
                &bench.dir.join("work/刚建的空库"),
                began.trim().parse().map_err(text)?,
            )?;
            let (seed, mut wanted) = bench.seed(BOOK)?;
            copy_dir(&seed, &data)?;
            let app = App::open(program, &[])?;
            ready(&app)?;
            characters(app.window, "放行后")?;
            saved(&app)?;
            app.close()?;
            splice(&mut wanted[0], 0, 0, "放行后");
            bench.library_is(&data, &wanted)?;
            Ok("打开、关上、再打开都正常，没有再问；改的字存在正式的位置".into())
        },
    );
}

/// 把正式位置的稿件目录挪开。必须是占用桌面以后才建的，不然就是别人的稿件，不动。
fn set_aside(data: &Path, to: &Path, began: u64) -> Done {
    let made = fs::metadata(data)
        .and_then(|found| found.created())
        .map_err(|why| format!("稿件没有放在 {}：{why}", data.display()))?;
    if made < UNIX_EPOCH + Duration::from_secs(began) {
        return Err(format!("{} 不是这次建的，没有动它", data.display()));
    }
    fs::create_dir_all(to.parent().ok_or("没有上一级")?).map_err(text)?;
    fs::rename(data, to).map_err(text)
}

fn with_book(bench: &Bench, folder: &str) -> Done<(Portable, Vec<String>)> {
    let (seed, paragraphs) = bench.seed(BOOK)?;
    let mine = bench.official(folder)?;
    copy_dir(&seed, &mine.data())?;
    Ok((mine, paragraphs))
}

fn open(mine: &Portable) -> Done<App> {
    let app = App::open(&mine.program, &mine.env())?;
    ready(&app)?;
    Ok(app)
}

/// 用拼音打“你好”，再打一个取消掉。
fn spell(app: &App) -> Done {
    keys(app.window, "nihao", 90)?;
    pause(400);
    press(app.window, &[], Key::Space)?;
    saved(app)?;
    // 取消的不能留下。
    keys(app.window, "beijing", 90)?;
    pause(400);
    press(app.window, &[], Key::Escape)?;
    saved(app)
}

/// 稿件出来了，键盘也到了稿件里。一打开光标就在最前面。
fn ready(app: &App) -> Done {
    saved(app)?;
    app.window.bring_forward()?;
    wait("光标在稿件里", 5, || {
        let all = app.window.controls(200).ok()?;
        let inside = all.iter().position(|one| one.role == "AXWebArea")?;
        all[inside + 1..]
            .iter()
            .any(|one| one.focused)
            .then_some(())
    })
}

fn saved(app: &App) -> Done {
    // 停手 400 毫秒才开始存，太早看会看到上一次的“已保存”。
    pause(600);
    wait("状态“已保存”", 30, || {
        desk::words(app.window)
            .ok()?
            .lines()
            .any(|line| line == "已保存")
            .then_some(())
    })
}

/// 已经叫它退出了，等到全部进程都没了。
fn quit(mut app: App) -> Done {
    let all = whole_family(app.pid())?;
    app.wait_gone()?;
    wait("软件和它的全部进程退出", 20, || {
        all.iter().all(|one| !one.alive()).then_some(())
    })
}

/// 这些进程的网络端口和连接。
fn sockets(pids: &[u32]) -> Done<Vec<String>> {
    let pids: Vec<_> = pids.iter().map(u32::to_string).collect();
    let listed = Command::new("/usr/sbin/lsof")
        .args(["-nP", "-a", "-i", "-p", &pids.join(",")])
        .output()
        .map_err(text)?;
    let listed = String::from_utf8_lossy(&listed.stdout);
    Ok(listed.lines().skip(1).map(str::to_owned).collect())
}

/// `after` 比 `before` 正好少掉连着的一截的话，是哪一截。
fn taken_out(before: &str, after: &str) -> Option<String> {
    let before: Vec<char> = before.chars().collect();
    let after: Vec<char> = after.chars().collect();
    let gone = before
        .len()
        .checked_sub(after.len())
        .filter(|one| *one > 0)?;
    let start = before
        .iter()
        .zip(&after)
        .take_while(|(a, b)| a == b)
        .count();
    (before[start + gone..] == after[start..]).then(|| before[start..start + gone].iter().collect())
}

#[cfg(test)]
mod tests {
    use std::time::SystemTime;

    use super::*;

    #[test]
    fn a_library_from_before_is_never_moved() {
        let dir = ai7_tests::new_data_dir();
        let (data, to) = (dir.join("library"), dir.join("work/moved"));
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("稿件"), "字").unwrap();
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();

        // 占用开始得比它晚。
        let refused = set_aside(&data, &to, now.as_secs() + 60).unwrap_err();
        assert!(refused.contains("没有动它"));
        assert!(data.join("稿件").is_file() && !to.exists());

        set_aside(&data, &to, now.as_secs() - 60).unwrap();
        assert!(!data.exists() && to.join("稿件").is_file());
        assert!(set_aside(&data, &to, 0).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
