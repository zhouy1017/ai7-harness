//! 不带驱动的正式包，照编辑拿到的那样操作：只用系统的键盘鼠标，用读屏接口看，从库里核对。
//!
//! 看不到页面里的事件，那些由测试壳核对。

use std::{env, fs, net::TcpListener, path::Path, process::Command};

use crate::{
    app::{App, Portable, copy_dir},
    bench::{Bench, splice},
    desk::{self, Button, Done, Key, characters, family, keys, pause, press, text, wait},
    trouble::choose,
};

const BOOK: &str = "sample1";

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
        keys(app.window, "nihao", 90)?;
        pause(400);
        press(app.window, &[], Key::Space)?;
        saved(&app)?;
        // 取消的不能留下。
        keys(app.window, "beijing", 90)?;
        pause(400);
        press(app.window, &[], Key::Escape)?;
        saved(&app)?;
        app.close()?;
        splice(&mut wanted[0], 0, 0, "你好");
        bench.library_is(&mine.data(), &wanted)?;
        Ok("提交“你好”、取消“beijing”，库里只多“你好”".into())
    });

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
        if inside.is_empty() || inside.iter().any(|one| one.contains("新载入")) {
            return Err(format!("稿件里的菜单不对：{inside:?}"));
        }
        if !outside.is_empty() {
            return Err(format!("稿件外不该有菜单，却有：{outside:?}"));
        }
        Ok(format!("稿件里：{}；稿件外没有菜单", inside.join("、")))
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
        pause(600);
        desk::choose_menu(dialog, "PDF")?;
        let file = bench.dir.join("out/打印 出来的.pdf");
        let _ = fs::remove_file(&file);
        choose(&app, &file, false)?;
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
        Ok(format!("存出来 {pages} 页"))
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

/// Owner 从 DMG 里把软件拖进“应用程序”、放行、打开以后，接着核对它真的能用。
///
/// 稿件这次放在正式的位置。`run.py` 事先核对过那里什么都没有。
pub fn first_open(bench: &mut Bench) {
    bench.check(
        5,
        "下载的 DMG 放行以后能打开、能改、能存",
        |bench| {
            const PLACE: &str = "/Applications/AI7.app";
            let pid = wait("Owner 打开“应用程序”里的 AI7", 600, || {
                desk::opened_by_hand(PLACE)
            })?;
            let app = App::take(desk::running(pid)?)?;
            wait("“还没有稿件”", 60, || {
                desk::words(app.window)
                    .ok()?
                    .contains("还没有稿件")
                    .then_some(())
            })?;
            app.window.bring_forward()?;
            app.close()?;
            let mark = Command::new("/usr/bin/xattr")
                .args(["-p", "com.apple.quarantine", PLACE])
                .output()
                .map_err(text)?;
            if !mark.status.success() {
                return Err("软件上没有“来自互联网”的标记，这次不算首次打开".into());
            }

            let home = env::var_os("HOME").ok_or("没有家目录")?;
            let data = Path::new(&home).join("Library/Application Support/app.ai7.desktop.library");
            if !data.is_dir() {
                return Err(format!("稿件没有放在 {}", data.display()));
            }
            // 正式包还没有导入，把样书放到它自己刚建的空库里。
            let (seed, mut wanted) = bench.seed(BOOK)?;
            fs::remove_dir_all(&data).map_err(text)?;
            copy_dir(&seed, &data)?;
            let app = App::open(Path::new(PLACE), &[])?;
            ready(&app)?;
            characters(app.window, "放行后")?;
            saved(&app)?;
            app.close()?;
            splice(&mut wanted[0], 0, 0, "放行后");
            bench.library_is(&data, &wanted)?;
            Ok("放行后打开、关上、再打开都正常，改的字存在正式的位置".into())
        },
    );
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
    let all = family(app.pid());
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
