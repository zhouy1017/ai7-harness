//! 出事的时候：服务没了、版本不符、确认丢失、越权的命令；另存对话框；关闭时还有没存的。

use std::{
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

use serde_json::json;
use windows::Win32::UI::Input::KeyboardAndMouse::*;

use crate::{
    app::{App, Portable},
    bench::{Bench, pick, splice},
    desk::{self, Done, Window, characters, pause, press, text, wait},
    screen::Screen,
};

const BOOK: &str = "luxun-nahan";

pub fn run(bench: &mut Bench) {
    bench.check(4, "服务没了自动重开一次，再没了就停下，文字能另存", |bench| {
        let (portable, mut wanted) = bench.portable(BOOK)?;
        let place = pick(&wanted, 1)[0];
        let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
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
        let screen = Screen::new()?;
        let folder = bench.dir.join("work").join("另存 的");
        fs::create_dir_all(&folder).map_err(text)?;
        let file = folder.join("没存的.txt");
        let _ = fs::remove_file(&file);
        app.click_button(&mut page, "把文字另存成文件")?;
        let dialog = dialog_of(&app)?;
        let offered = screen.value(&screen.by_id(dialog, "1001")?)?;
        if offered != format!("{BOOK}.txt") {
            return Err(format!("对话框里给的文件名是“{offered}”"));
        }
        bench.shot("另存对话框");
        press(dialog, &[], VK_ESCAPE)?;
        wait("对话框关上", 5, || (!dialog.exists()).then_some(()))?;
        page.wait_notice("后台服务接连中断", 3)?;

        let mut whole = on_page.join("\n");
        whole.push('\n');
        for round in 1..=2 {
            app.click_button(&mut page, "把文字另存成文件")?;
            let dialog = dialog_of(&app)?;
            press(dialog, &[VK_CONTROL], VK_A)?;
            characters(dialog, &file.to_string_lossy())?;
            press(dialog, &[], VK_RETURN)?;
            if round == 2 {
                let sure = wait("问要不要盖掉", 5, || {
                    let front = Window::foreground();
                    let asks = screen.words(front).ok()?.contains("已存在");
                    asks.then_some(front)
                })?;
                press(sure, &[], VK_Y)?;
            }
            wait("对话框关上", 5, || (!dialog.exists()).then_some(()))?;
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
            let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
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
            let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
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
        let (app, mut page) = App::open_page(&portable.program, &portable.browser(), "")?;
        let notice = page.wait_notice("后台服务还是旧的", 20)?;
        app.close()?;
        bench.library_is(&portable.data(), &wanted)?;
        Ok(notice)
    });

    bench.check(4, "页面叫不动没放行的命令，也送不出表外的操作", |bench| {
        let (portable, wanted) = bench.portable(BOOK)?;
        let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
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
        let app = App::open_with(
            &portable.program,
            &["--sample-book".into(), bench.book(BOOK)],
            &[("AI7_DATA_DIR", &elsewhere.to_string_lossy())],
        )?;
        let screen = Screen::new()?;
        wait("“还没有稿件”", 20, || {
            screen
                .words(app.window)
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
        "再开一次不会有第二个，也不影响第一个",
        |bench| {
            let (portable, wanted) = bench.portable(BOOK)?;
            let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
            let mut second = Command::new(&portable.program).spawn().map_err(text)?;
            wait("第二个自己退出", 10, || {
                second.try_wait().ok().flatten()
            })?;
            if page.paragraphs()? != wanted {
                return Err("第一个受了影响".into());
            }
            app.window.bring_forward()?;
            app.close()?;
            Ok("第二个自己退出。它没有把第一个的窗口叫到前面".into())
        },
    );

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
                let (app, mut page) =
                    App::open_watched_with(&portable.program, &portable.browser(), more)?;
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

/// 页面能用来联网的办法，各试一次。换页放在最后。
const TRY_EVERYTHING: &str = r"(async () => {
  const to = (what) => `http://ADDRESS/${what}`;
  const tries = [
    () => fetch(to('fetch'), { mode: 'no-cors' }),
    () => { const x = new XMLHttpRequest(); x.open('GET', to('xhr')); x.send(); },
    () => navigator.sendBeacon(to('beacon'), 'x'),
    () => new WebSocket('ws://ADDRESS/ws'),
    () => new EventSource(to('events')),
    () => { new Image().src = to('image'); },
    ...['script', 'iframe', 'embed'].map((tag) => () => {
      const one = document.createElement(tag); one.src = to(tag); document.body.append(one);
    }),
    ...['stylesheet', 'prefetch', 'preconnect', 'preload'].map((rel) => () => {
      const one = document.createElement('link'); one.rel = rel; one.as = 'image';
      one.href = to(rel); document.head.append(one);
    }),
    () => { const one = document.createElement('div');
      one.style.backgroundImage = `url(${to('css')})`; document.body.append(one); },
    () => window.open(to('open')),
    () => { const one = document.createElement('form'); one.action = to('form'); one.target = '_blank';
      document.body.append(one); one.submit(); },
    () => { location.href = to('leave'); },
  ];
  for (const one of tries) {
    try { void Promise.resolve(one()).catch(() => {}); } catch { /* 当场拒绝也是拒绝 */ }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
})()";

/// 软件弹出来的系统对话框。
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

/// 把便携版里的服务换成会出毛病的。返回写吩咐的文件。
fn put_faulty(bench: &Bench, portable: &Portable) -> Done<std::path::PathBuf> {
    let service = portable.dir.join("ai7-backend.exe");
    fs::rename(&service, portable.dir.join("real.exe")).map_err(text)?;
    fs::copy(
        bench.dir.join("faulty_service.exe"),
        portable.dir.join("faulty.exe"),
    )
    .map_err(text)?;
    fs::copy(bench.dir.join("driver.exe"), &service).map_err(text)?;
    Ok(portable.dir.join("fault.txt"))
}

/// 驱动被改名成服务、由软件拉起来时走这里：夹在中间的是 `faulty_service`。
pub fn stand_in(here: &Path) -> ! {
    // 软件结束的是这个进程，要让后面两个跟着没。
    desk::take_children_along();
    let done = Command::new(here.join("faulty.exe"))
        .arg(here.join("real.exe"))
        .arg(here.join("fault.txt"))
        .args(std::env::args_os().skip(1))
        .status();
    std::process::exit(done.ok().and_then(|status| status.code()).unwrap_or(1));
}
