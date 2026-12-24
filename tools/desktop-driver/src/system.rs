//! 和系统打交道的：打印、快捷键、右键菜单、字体。

use std::fs;

use serde_json::json;
use windows::Win32::UI::Input::KeyboardAndMouse::*;

use crate::{
    app::App,
    bench::{Bench, pick, splice},
    desk::{self, Done, Window, characters, pause, press, wait},
    page::Page,
    screen::Screen,
};

const BOOK: &str = "luxun-nahan";

pub fn run(bench: &mut Bench) {
    bench.check(
        3,
        "打印走系统对话框：取消，和真的打成 PDF",
        |bench| {
            // 打一整部要一分多钟，用短的。
            let (portable, mut wanted) = bench.portable("sample1")?;
            let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
            let screen = Screen::new()?;
            let print = || {
                press(app.window, &[VK_CONTROL], VK_P)?;
                let dialog = wait("系统打印对话框", 15, || {
                    let front = Window::foreground();
                    (front.title().ends_with(" - 打印") && front.pid() != app.pid())
                        .then_some(front)
                })?;
                screen.find(
                    dialog,
                    windows::Win32::UI::Accessibility::UIA_ButtonControlTypeId,
                    "取消",
                )?;
                pause(800);
                Ok::<_, String>(dialog)
            };

            let dialog = print()?;
            bench.shot("打印对话框");
            screen.press_button(dialog, "取消")?;
            wait("打印对话框关上", 10, || {
                (Window::foreground() == app.window).then_some(())
            })?;
            characters(app.window, "取消后")?;
            page.wait_saved()?;
            splice(&mut wanted[0], 0, 0, "取消后");

            let file = bench.dir.join("out").join("打印 出来的.pdf");
            let dialog = print()?;
            if !screen.words(dialog)?.contains("Microsoft Print to PDF") {
                return Err("测试机上没有选中 Microsoft Print to PDF".into());
            }
            screen.press_button(dialog, "打印")?;
            let save = wait("“将打印输出另存为”", 30, || {
                let front = Window::foreground();
                (front.class() == "#32770" && front.title().contains("另存为")).then_some(front)
            })?;
            pause(500);
            characters(save, &file.to_string_lossy())?;
            press(save, &[], VK_RETURN)?;
            // 边打边写，写到结尾标记才算完。
            let pdf = wait("PDF 写完", 60, || {
                pause(500);
                let pdf = fs::read(&file).ok()?;
                pdf.trim_ascii_end().ends_with(b"%%EOF").then_some(pdf)
            })?;
            let pages = pdf
                .windows(12)
                .filter(|part| part.starts_with(b"/Type /Page") && part[11] != b's')
                .count();
            if !pdf.starts_with(b"%PDF") || pages < 5 {
                return Err(format!("打出来的不对，只有 {pages} 页"));
            }
            app.window.bring_forward()?;
            characters(app.window, "打完后")?;
            page.wait_saved()?;
            splice(&mut wanted[0], 3, 0, "打完后");
            app.close()?;
            bench.library_is(&portable.data(), &wanted)?;
            Ok(format!(
                "取消后照常能改；打出的 PDF 有 {pages} 页，打完照常能改"
            ))
        },
    );

    bench.check(3, "浏览器自带的快捷键都不起作用，编辑用的都在", |bench| {
        let (portable, mut wanted) = bench.portable(BOOK)?;
        let place = pick(&wanted, 1)[0];
        let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
        let to = app.window;
        app.put_cursor(&mut page, place, 5)?;
        page.eval("window.ai7Mark = true")?;
        let usual = look(&app, &mut page)?;
        let (ctrl, shift, alt) = (VK_CONTROL, VK_SHIFT, VK_MENU);
        let dead: [(&[VIRTUAL_KEY], VIRTUAL_KEY, &str); 16] = [
            (&[], VK_F5, "F5"),
            (&[ctrl], VK_R, "Ctrl+R"),
            (&[ctrl, shift], VK_R, "Ctrl+Shift+R"),
            (&[ctrl], VK_F, "Ctrl+F"),
            (&[], VK_F3, "F3"),
            (&[ctrl], VK_G, "Ctrl+G"),
            (&[], VK_F7, "F7"),
            (&[], VK_F12, "F12"),
            (&[ctrl, shift], VK_I, "Ctrl+Shift+I"),
            (&[ctrl], VK_U, "Ctrl+U"),
            (&[ctrl], VK_S, "Ctrl+S"),
            (&[ctrl], VK_O, "Ctrl+O"),
            (&[ctrl], VK_N, "Ctrl+N"),
            (&[ctrl], VK_J, "Ctrl+J"),
            (&[alt], VK_LEFT, "Alt+←"),
            (&[ctrl], VK_OEM_PLUS, "Ctrl+加号"),
        ];
        for (held, key, name) in dead {
            // 每次都先打一个字、不等它存，刷新了就会丢。
            characters(to, "刷")?;
            press(to, held, key)?;
            pause(350);
            if page.eval("window.ai7Mark === true")? != true {
                return Err(format!("{name} 让页面重新载入了"));
            }
            let now = look(&app, &mut page)?;
            if now != usual {
                return Err(format!("{name} 有反应：原来 {usual:?}，现在 {now:?}"));
            }
        }
        splice(&mut wanted[place], 5, 0, &"刷".repeat(dead.len()));
        page.wait_saved()?;
        if page.paragraphs()? != wanted {
            return Err("按过这些键以后，文字不对".into());
        }

        // 撤销还没有做，要照实说，不能让浏览器自己撤。
        press(to, &[ctrl], VK_Z)?;
        page.wait_notice("还不能撤销", 3)?;
        app.click_button(&mut page, "知道了")?;
        let stays = page.in_manuscript()?;
        app.put_cursor(&mut page, place, 5)?;

        press(to, &[ctrl], VK_HOME)?;
        crate::app::check_cursor(&mut page, (0, 0), (0, 0))?;
        press(to, &[ctrl], VK_END)?;
        let last = wanted.len() - 1;
        let end = (last, wanted[last].encode_utf16().count());
        crate::app::check_cursor(&mut page, end, end)?;
        press(to, &[ctrl], VK_A)?;
        press(to, &[ctrl], VK_C)?;
        let copied = wait("全选复制的字", 5, || {
            desk::copied().ok().filter(|copied| copied.len() > 1000)
        })?;
        let lines: Vec<_> = copied.lines().filter(|line| !line.is_empty()).collect();
        let kept: Vec<_> = wanted.iter().filter(|one| !one.is_empty()).collect();
        if lines != kept {
            return Err("全选复制出来的文字和稿件不同".into());
        }
        app.close()?;
        bench.library_is(&portable.data(), &wanted)?;
        Ok(format!("{} 个键都没有反应，刚打还没存的字都在；全选、复制、到开头、到末尾正常；撤销照实说还没有，点“知道了”以后光标{}在稿件里", dead.len(), if stays { "还" } else { "不" }))
    });

    bench.check(3, "右键菜单", |bench| {
        let (portable, wanted) = bench.portable(BOOK)?;
        let place = pick(&wanted, 1)[0];
        let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
        app.put_cursor(&mut page, place, 5)?;
        let mut menus = Vec::new();
        for (name, point) in [
            ("稿件里", format!("ai7Driver.place({place}, 8)")),
            ("稿件外", "[300, 20]".to_owned()),
        ] {
            let before = Window::all();
            app.click_at(&mut page, &point, MOUSEEVENTF_RIGHTDOWN)?;
            pause(900);
            bench.shot(&format!("右键-{name}"));
            let screen = Screen::new()?;
            let mut items = Vec::new();
            for window in Window::all()
                .into_iter()
                .filter(|one| !before.contains(one))
            {
                items.extend(screen.menu_items(window)?);
            }
            press_anywhere(VK_ESCAPE)?;
            pause(300);
            menus.push(format!("{name}：{}", items.join("、")));
        }
        app.close()?;
        bench.library_is(&portable.data(), &wanted)?;
        Ok(menus.join("；"))
    });

    bench.check(3, "字体：实际用上的是哪一种", |bench| {
        let (portable, _) = bench.portable(BOOK)?;
        let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
        page.call("DOM.enable", json!({}))?;
        page.call("CSS.enable", json!({}))?;
        let root = page.call("DOM.getDocument", json!({}))?["root"]["nodeId"].clone();
        let mut seen = Vec::new();
        for (name, at) in [
            ("标题栏", ".ai7-bar h1"),
            ("状态", "[role=status]"),
            ("正文", ".ai7-editor p:nth-child(3)"),
        ] {
            let node = page.call(
                "DOM.querySelector",
                json!({ "nodeId": root, "selector": at }),
            )?;
            let fonts = page.call(
                "CSS.getPlatformFontsForNode",
                json!({ "nodeId": node["nodeId"] }),
            )?;
            let fonts: Vec<_> = fonts["fonts"]
                .as_array()
                .ok_or("读不到字体")?
                .iter()
                .map(|font| {
                    format!(
                        "{} {} 字",
                        font["familyName"].as_str().unwrap_or(""),
                        font["glyphCount"]
                    )
                })
                .collect();
            seen.push(format!("{name}：{}", fonts.join("、")));
        }
        app.close()?;
        Ok(seen.join("；"))
    });
}

/// 有哪些窗口、放大了多少。快捷键有反应的话，这里会变。
fn look(app: &App, page: &mut Page) -> Done<(Vec<String>, f64)> {
    let mut windows: Vec<String> = desk::family(app.pid())
        .iter()
        .flat_map(|one| Window::all_of(one.pid))
        .map(|window| format!("{}（{}）", window.title(), window.class()))
        .collect();
    windows.sort();
    Ok((windows, page.number("devicePixelRatio")?))
}

/// 菜单开着的时候，前台仍然算软件的窗口，按键由菜单收。
fn press_anywhere(key: VIRTUAL_KEY) -> Done {
    press(Window::foreground(), &[], key)
}
