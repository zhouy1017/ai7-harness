//! 出事的时候：服务没了、版本不符、确认丢失、越权的命令；另存对话框；关闭时还有没存的。

use std::{
    env::consts::EXE_SUFFIX,
    fs,
    net::TcpListener,
    path::Path,
    process::Command,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use ai7_desktop::place::SERVICE;
#[cfg(windows)]
use serde_json::json;

#[cfg(windows)]
use crate::screen::Screen;
use crate::{
    app::{App, Portable},
    bench::{Bench, pick, splice},
    desk::{self, Done, Key, Window, characters, pause, press, text, wait},
};

const BOOK: &str = "luxun-nahan";

pub fn run(bench: &mut Bench) {
    bench.check(4, "服务没了自动重开一次，再没了就停下，文字能另存", |bench| {
        let (portable, mut wanted) = bench.portable(BOOK)?;
        let place = pick(&wanted, 1)[0];
        let (app, mut page) = App::open_watched(&portable)?;
        app.put_cursor(&mut page, place, 5)?;
        characters(app.window, "一")?;
        page.wait_saved()?;
        let first = app.service();
        app.kill_service()?;
        wait("服务自动重新打开", 15, || {
            app.service().filter(|now| Some(*now) != first)
        })?;
        page.wait_status("已保存", 10)?;
        characters(app.window, "二")?;
        page.wait_saved()?;
        splice(&mut wanted[place], 5, 0, "一二");
        app.kill_service()?;
        page.wait_notice("后台服务接连中断", 15)?;
        page.wait_status("后台服务已停下", 5)?;
        characters(app.window, "三")?;
        let mut on_page = wanted.clone();
        splice(&mut on_page[place], 7, 0, "三");
        bench.shot("服务停下");

        // 选文件的框：先取消，再真的存，再盖掉同名的。
        let folder = bench.dir.join("work").join("另存 的");
        fs::create_dir_all(&folder).map_err(text)?;
        let file = folder.join("没存的.txt");
        let _ = fs::remove_file(&file);
        app.click_button(&mut page, "把文字另存成文件")?;
        choose_nothing(bench, &app)?;
        page.wait_notice("后台服务接连中断", 3)?;

        let mut whole = on_page.join("\n");
        whole.push('\n');
        for round in 1..=2 {
            app.click_button(&mut page, "把文字另存成文件")?;
            choose(&app, &file, round == 2)?;
            page.wait_status("已另存成文件", 5)?;
            let saved = fs::read_to_string(&file).map_err(text)?;
            if saved != whole {
                return Err("另存的文件和页面上的文字不同".into());
            }
        }

        // 关闭：先不关，再不保存直接关。
        app.window.close();
        page.wait_notice("还有文字没有保存", 10)?;
        app.click_button(&mut page, "先不关")?;
        page.wait_notice("后台服务接连中断", 5)?;
        app.window.close();
        page.wait_notice("还有文字没有保存", 10)?;
        let mut app = app;
        app.click_button(&mut page, "不保存，直接关")?;
        app.wait_gone()?;
        bench.library_is(&portable.data(), &wanted)?;
        Ok("第一次断开自动重开；第二次停下并提示；取消另存不留文件；另存两次（第二次盖掉同名文件）内容和页面相同；关闭时先拦住".into())
    });

    bench.check(
        4,
        "保存确认丢了，自动查回结果，只写一次",
        |bench| {
            let (portable, mut wanted) = bench.portable(BOOK)?;
            let fault = put_faulty(bench, &portable)?;
            let place = pick(&wanted, 1)[0];
            let (app, mut page) = App::open_watched(&portable)?;
            app.put_cursor(&mut page, place, 5)?;
            fs::write(&fault, "swallow").map_err(text)?;
            characters(app.window, "只此一次")?;
            wait("服务写好以后不回话就没了", 10, || {
                (!fault.exists()).then_some(())
            })?;
            page.wait_saved()?;
            splice(&mut wanted[place], 5, 0, "只此一次");
            app.close()?;
            bench.library_is(&portable.data(), &wanted)?;
            Ok("写好了但没有回话，服务随即没了；重新接上后状态回到“已保存”，库里只多一次".into())
        },
    );

    bench.check(
        4,
        "服务挂死不回话，结束它再接上，打的字还在",
        |bench| {
            let (portable, mut wanted) = bench.portable(BOOK)?;
            let fault = put_faulty(bench, &portable)?;
            let place = pick(&wanted, 1)[0];
            let (app, mut page) = App::open_watched(&portable)?;
            app.put_cursor(&mut page, place, 5)?;
            fs::write(&fault, "hang").map_err(text)?;
            wait("服务不出声", 5, || (!fault.exists()).then_some(()))?;
            characters(app.window, "挂着时打的")?;
            page.wait_status("正在保存…", 5)?;
            page.wait_status("已保存", 40)?;
            splice(&mut wanted[place], 5, 0, "挂着时打的");
            app.close()?;
            bench.library_is(&portable.data(), &wanted)?;
            Ok("心跳没有回应，服务被结束并重开，挂着时打的字随后存上".into())
        },
    );

    bench.check(4, "服务版本不符就拒绝，不动稿件", |bench| {
        let (portable, wanted) = bench.portable(BOOK)?;
        let fault = put_faulty(bench, &portable)?;
        fs::write(&fault, "old_protocol").map_err(text)?;
        let (app, mut page) = App::open_page(&portable, "")?;
        let notice = page.wait_notice("后台服务还是旧的", 20)?;
        app.close()?;
        bench.library_is(&portable.data(), &wanted)?;
        Ok(notice)
    });

    bench.check(4, "页面叫不动没放行的命令，也送不出表外的操作", |bench| {
        let (portable, wanted) = bench.portable(BOOK)?;
        let (app, mut page) = App::open_watched(&portable)?;
        let refused = [
            "'plugin:dialog|open', {options: {}}",
            "'plugin:dialog|save', {options: {}}",
            "'plugin:event|listen', {}",
            "'plugin:window|close', {}",
            "'plugin:webview|create_webview_window', {}",
            "'plugin:path|resolve_directory', {}",
            "'read_file', {path: 'C:/'}",
            // 封套对，操作不在表里。
            "'send', frame({type: 'request', id: '00000000-0000-4000-8000-000000000001', timeout_ms: 1000, call: {mode: 'read', op: {name: 'files.read', params: {path: 'C:/'}}}})",
            "'send', frame({type: 'hello', protocol: 1, client_version: '0'})",
        ];
        for call in refused {
            let answer = page.string(&format!(
                "(() => {{ const frame = (value) => {{ const body = new TextEncoder().encode(JSON.stringify(value));
                   const all = new Uint8Array(4 + body.length); new DataView(all.buffer).setUint32(0, body.length);
                   all.set(body, 4); return all; }};
                   return window.__TAURI_INTERNALS__.invoke({call}).then(() => '放行了', (why) => '拒绝'); }})()"
            ))?;
            if answer != "拒绝" {
                return Err(format!("{call} 应当拒绝，却{answer}"));
            }
        }
        // 拒绝之后照常能用。
        characters(app.window, "照常")?;
        page.wait_saved()?;
        app.close()?;
        let mut wanted = wanted;
        splice(&mut wanted[0], 0, 0, "照常");
        bench.library_is(&portable.data(), &wanted)?;
        Ok(format!("{} 种都拒绝，之后照常能改能存", refused.len()))
    });

    bench.check(4, "正式包不认开发版的两个入口", |bench| {
        let portable = bench.empty_portable("便携 版")?;
        let elsewhere = bench.dir.join("work").join("别处");
        fs::create_dir_all(&elsewhere).map_err(text)?;
        let mut env = portable.env();
        env.push(("AI7_DATA_DIR", elsewhere.to_string_lossy().into_owned()));
        let app = App::open_with(
            &portable.program,
            &[Path::new("--sample-book"), &bench.book(BOOK)],
            &env,
        )?;
        wait("“还没有稿件”", 20, || {
            desk::words(app.window)
                .ok()?
                .contains("还没有稿件")
                .then_some(())
        })?;
        app.close()?;
        if fs::read_dir(&elsewhere).map_err(text)?.count() != 0 {
            return Err("正式包用了 AI7_DATA_DIR".into());
        }
        Ok("AI7_DATA_DIR 和 --sample-book 都不起作用，打开的是自己的空库".into())
    });

    bench.check(
        4,
        "再开一次不会有第二个，把第一个叫到前面",
        |bench| {
            let (portable, wanted) = bench.portable(BOOK)?;
            let (app, mut page) = App::open_watched(&portable)?;
            app.window.minimize()?;
            // Mac 上可能快到还没有记下来就退出了，那也是退出了。
            if let Ok(mut second) = desk::launch(&portable.program, &[], &portable.env()) {
                wait("第二个自己退出", 10, || second.gone().then_some(()))?;
            } else if cfg!(windows) {
                return Err("第二个打不开".into());
            }
            wait("第一个的窗口还原并到前面", 10, || {
                (Window::foreground() == app.window).then_some(())
            })?;
            if page.paragraphs()? != wanted {
                return Err("第一个受了影响".into());
            }
            app.close()?;
            Ok("第二个自己退出，缩小着的第一个还原并到了前面".into())
        },
    );

    offline(bench);
}

#[cfg(windows)]
fn offline(bench: &mut Bench) {
    bench.check(
        3,
        "页面连不出去：先凭内容策略，去掉策略再凭内核参数",
        |bench| {
            let (portable, _) = bench.portable(BOOK)?;
            let (address, reached) = listener()?;
            // 三遍：原样；去掉策略；两样都去掉。最后一遍必须连得出去，不然这项检查本身没有用。
            let mut counts = Vec::new();
            for (bypass, more) in [
                (false, ""),
                (true, ""),
                (
                    true,
                    "--host-resolver-rules=\"MAP nowhere.invalid 127.0.0.1\"",
                ),
            ] {
                let (app, mut page) = App::open_watched_with(&portable, more)?;
                page.call("Page.setBypassCSP", json!({ "enabled": bypass }))?;
                page.call("Page.reload", json!({}))?;
                pause(1500);
                page.wait_status("已保存", 20)?;
                let before = reached.load(Ordering::Relaxed);
                page.eval(&TRY_EVERYTHING.replace("ADDRESS", &address))?;
                pause(3000);
                counts.push(reached.load(Ordering::Relaxed) - before);
                let place = page.string("location.href")?;
                if !place.starts_with("http://tauri.localhost/") {
                    return Err(format!("页面被带到了 {place}"));
                }
                app.close()?;
            }
            if counts[0] != 0 || counts[1] != 0 {
                return Err(format!("有连接出去了：{counts:?}"));
            }
            if counts[2] == 0 {
                return Err("两样都去掉也连不出去，这项检查本身没有用".into());
            }
            Ok(format!(
                "十几种办法，原样 0 次，去掉内容策略 0 次；两样都去掉时 {} 次，说明检查有效",
                counts[2]
            ))
        },
    );
}

/// 把策略和规则分别去掉再试的，见 `desktop/tests/mac_webview.rs`，那里不用占桌面。
#[cfg(target_os = "macos")]
fn offline(bench: &mut Bench) {
    bench.check(3, "页面连不出去", |bench| {
        let (portable, _) = bench.portable(BOOK)?;
        let (address, reached) = listener()?;
        let (app, mut page) = App::open_watched(&portable)?;
        // 先证明数得出来。
        drop(std::net::TcpStream::connect(&address).map_err(text)?);
        wait("数到自己连的这一次", 3, || {
            (reached.load(Ordering::Relaxed) == 1).then_some(())
        })?;
        page.eval(&TRY_EVERYTHING.replace("ADDRESS", &address))?;
        pause(3000);
        let count = reached.load(Ordering::Relaxed) - 1;
        let place = page.string("location.href")?;
        app.close()?;
        if count != 0 {
            return Err(format!("有 {count} 个连接出去了"));
        }
        if !place.starts_with("tauri://localhost") {
            return Err(format!("页面被带到了 {place}"));
        }
        Ok("近二十种办法，一次都没有连出去，页面也没有被带走".into())
    });
}

fn listener() -> Done<(String, Arc<AtomicUsize>)> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(text)?;
    let address = listener.local_addr().map_err(text)?.to_string();
    let reached = Arc::new(AtomicUsize::new(0));
    let count = reached.clone();
    std::thread::spawn(move || {
        for connection in listener.incoming() {
            count.fetch_add(1, Ordering::Relaxed);
            if let Ok(connection) = connection {
                let _ = connection.set_read_timeout(Some(Duration::from_millis(100)));
            }
        }
    });
    Ok((address, reached))
}

const TRY_EVERYTHING: &str = include_str!("try_network.js");

/// 软件弹出来的系统对话框。
#[cfg(windows)]
pub fn dialog_of(app: &App) -> Done<Window> {
    let dialog = wait("系统对话框", 10, || {
        Window::all_of(app.pid())
            .into_iter()
            .find(|window| window.class() == "#32770")
    })?;
    wait("对话框到前台", 5, || {
        (Window::foreground() == dialog).then_some(())
    })?;
    pause(400);
    Ok(dialog)
}

/// 看一眼就取消，另核对给的文件名。
#[cfg(windows)]
fn choose_nothing(bench: &Bench, app: &App) -> Done {
    let screen = Screen::new()?;
    let dialog = dialog_of(app)?;
    let offered = screen.value(&screen.by_id(dialog, "1001")?)?;
    if offered != format!("{BOOK}.txt") {
        return Err(format!("对话框里给的文件名是“{offered}”"));
    }
    bench.shot("另存对话框");
    press(dialog, &[], Key::Escape)?;
    wait("对话框关上", 5, || (!dialog.exists()).then_some(()))
}

/// 存成这个文件。`replace` 是已经有同名的，要盖掉。
#[cfg(windows)]
pub fn choose(app: &App, file: &Path, replace: bool) -> Done {
    let screen = Screen::new()?;
    let dialog = dialog_of(app)?;
    press(dialog, &[Key::Main], Key::Char('a'))?;
    characters(dialog, &file.to_string_lossy())?;
    press(dialog, &[], Key::Return)?;
    if replace {
        let sure = wait("问要不要盖掉", 5, || {
            let front = Window::foreground();
            let asks = screen.words(front).ok()?.contains("已存在");
            asks.then_some(front)
        })?;
        press(sure, &[], Key::Char('y'))?;
    }
    wait("对话框关上", 5, || (!dialog.exists()).then_some(()))
}

#[cfg(target_os = "macos")]
fn choose_nothing(bench: &Bench, app: &App) -> Done {
    let dialog = desk::sheet_of(app.pid(), 10)?;
    pause(600);
    let offered = desk::words(dialog)?;
    // 系统可能不显示扩展名。
    if !offered.contains(BOOK) {
        return Err(format!("对话框里没有给文件名“{BOOK}”"));
    }
    bench.shot("另存对话框");
    press(dialog, &[], Key::Escape)?;
    wait("对话框关上", 5, || (!dialog.exists()).then_some(()))
}

#[cfg(target_os = "macos")]
pub fn choose(app: &App, file: &Path, replace: bool) -> Done {
    save_to(desk::sheet_of(app.pid(), 10)?, file, replace)
}

/// 存文件的对话框里选文件夹的那一项。
#[cfg(target_os = "macos")]
pub fn where_to(one: &desk::Control) -> bool {
    one.role == "AXPopUpButton"
        && ["位置", "Where"]
            .iter()
            .any(|name| one.name.starts_with(name))
}

/// 名字写进框里；文件夹用 ⇧⌘G 直接去。`dialog` 是存文件的对话框，或者它挂着的那个对话框。
#[cfg(target_os = "macos")]
pub fn save_to(dialog: Window, file: &Path, replace: bool) -> Done {
    let folder = file.parent().ok_or("没有文件夹")?;
    let name = file.file_name().ok_or("没有名字")?.to_string_lossy();
    save_in(dialog, folder, Some(&name), replace)
}

/// 同上。`name` 是空的就不动对话框里给的名字。
#[cfg(target_os = "macos")]
pub fn save_in(dialog: Window, folder: &Path, name: Option<&str>, replace: bool) -> Done {
    pause(600);
    let to = Window::foreground();
    if let Some(name) = name {
        press(to, &[Key::Main], Key::Char('a'))?;
        characters(to, name)?;
    }
    press(to, &[Key::Main, Key::Shift], Key::Char('g'))?;
    pause(800);
    // “前往文件夹”是另外一小块，键盘到了它那里。
    let go = Window::foreground();
    press(go, &[Key::Main], Key::Char('a'))?;
    characters(go, &folder.to_string_lossy())?;
    pause(500);
    press(go, &[], Key::Return)?;
    // 一开始指着 Owner 的“文稿”。没有真的换到自己的文件夹，就不按保存。
    let own = folder.file_name().ok_or("没有名字")?.to_string_lossy();
    let mut at = String::new();
    wait("", 5, || {
        let all = dialog.controls(5000).ok()?;
        at = all.into_iter().find(where_to)?.value;
        (at == own).then_some(())
    })
    .map_err(|_| format!("应当存到“{own}”，对话框指着“{at}”，没有存"))?;
    press(Window::foreground(), &[], Key::Return)?;
    if replace {
        desk::press_button(dialog, &["替换", "Replace"])?;
    }
    wait("对话框关上", 10, || (!dialog.exists()).then_some(()))
}

/// 把里面的服务换成会出毛病的。返回写吩咐的文件。
fn put_faulty(bench: &Bench, portable: &Portable) -> Done<std::path::PathBuf> {
    let programs = portable.programs();
    let service = programs.join(SERVICE);
    fs::rename(&service, programs.join(format!("real{EXE_SUFFIX}"))).map_err(text)?;
    let ours = |name: &str| bench.dir.join(format!("{name}{EXE_SUFFIX}"));
    fs::copy(
        ours("faulty_service"),
        programs.join(format!("faulty{EXE_SUFFIX}")),
    )
    .map_err(text)?;
    fs::copy(ours("driver"), &service).map_err(text)?;
    #[cfg(target_os = "macos")]
    sign_again(portable)?;
    Ok(portable.dir.join("fault.txt"))
}

/// 换过里面的程序，原来的签名就对不上了，系统可能不让打开。
#[cfg(target_os = "macos")]
fn sign_again(portable: &Portable) -> Done {
    let programs = portable.programs();
    let inside = ["real", "faulty", SERVICE].map(|name| programs.join(name));
    let done = Command::new("/usr/bin/codesign")
        .args(["--force", "--sign", "-"])
        .args(inside)
        .arg(&portable.program)
        .output()
        .map_err(text)?;
    if !done.status.success() {
        return Err(String::from_utf8_lossy(&done.stderr).into_owned());
    }
    Ok(())
}

/// 驱动被改名成服务、由软件拉起来时走这里：夹在中间的是 `faulty_service`。
pub fn stand_in(here: &Path) -> ! {
    // 软件结束的是这个进程，要让后面两个跟着没。
    #[cfg(windows)]
    desk::take_children_along();
    let mut faulty = Command::new(here.join(format!("faulty{EXE_SUFFIX}")));
    faulty
        .arg(here.join(format!("real{EXE_SUFFIX}")))
        .arg(fault_file(here))
        .args(std::env::args_os().skip(1));
    #[cfg(windows)]
    let code = {
        let done = faulty.status();
        done.ok().and_then(|status| status.code()).unwrap_or(1)
    };
    // 换成它自己来当这个进程，软件结束的就是它。真的服务发现没有人说话了，也会退出。
    #[cfg(unix)]
    let code = {
        eprintln!("{}", std::os::unix::process::CommandExt::exec(&mut faulty));
        1
    };
    std::process::exit(code)
}

/// 和 [`put_faulty`] 说的是同一个文件。
fn fault_file(programs: &Path) -> std::path::PathBuf {
    if cfg!(target_os = "macos") {
        // 在 `AI7 测试壳.app` 外面，写它不会动到签名。
        programs.join("../../../fault.txt")
    } else {
        programs.join("fault.txt")
    }
}
