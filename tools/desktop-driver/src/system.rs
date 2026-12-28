//! 和系统打交道的：打印、快捷键、右键菜单、字体。

#[cfg(windows)]
use std::fs;

#[cfg(windows)]
use serde_json::json;

#[cfg(windows)]
use crate::screen::Screen;
use crate::{
    app::App,
    bench::{Bench, pick, splice},
    desk::{self, Button, Done, Key, Window, characters, pause, press, wait},
    page::Page,
};

const BOOK: &str = "luxun-nahan";
/// 光标在查找框里。
pub const FIND: &str = "document.activeElement?.getAttribute('aria-label') === '查找内容'";
/// 查找栏开着。
pub const FINDING: &str = "!!document.querySelector('input[aria-label=\"查找内容\"]')";

pub fn run(bench: &mut Bench) {
    printing(bench);

    bench.check(3, "浏览器自带的快捷键都不起作用，编辑用的都在", |bench| {
        let (portable, mut wanted) = bench.portable(BOOK)?;
        let [place, other] = pick(&wanted, 2)[..] else {
            unreachable!()
        };
        let (app, mut page) = App::open_watched(&portable)?;
        let to = app.window;
        app.put_cursor(&mut page, place, 5)?;
        page.eval("window.ai7Mark = true")?;
        let usual = look(&app, &mut page)?;
        let dead = dead_keys();
        for &(held, key, name) in dead {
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

        // 查找是软件自己的快捷键：打开查找栏，Esc 收起来。
        press(to, &[Key::Main], Key::Char('f'))?;
        wait("打开查找栏", 5, || {
            (page.eval(FIND).ok()? == true).then_some(())
        })?;
        press(to, &[], Key::Escape)?;
        wait("收起查找栏", 5, || {
            (page.eval(FINDING).ok()? == false).then_some(())
        })?;

        // 撤销由软件自己做：只退掉刚打的这一个字，不能让浏览器自己撤。
        app.put_cursor(&mut page, other, 5)?;
        characters(to, "撤")?;
        page.wait_saved()?;
        press(to, &[Key::Main], Key::Char('z'))?;
        wait("撤销退掉刚打的字", 10, || {
            (page.paragraph(other).ok()? == wanted[other]).then_some(())
        })?;
        page.wait_saved()?;
        if page.paragraphs()? != wanted {
            return Err("撤销以后，别处的文字变了".into());
        }
        if !page.in_manuscript()? {
            return Err("撤销以后光标不在稿件里".into());
        }
        app.put_cursor(&mut page, place, 5)?;

        desk::to_start(to)?;
        crate::app::check_cursor(&mut page, (0, 0), (0, 0))?;
        desk::to_end(to)?;
        let last = wanted.len() - 1;
        let end = (last, wanted[last].encode_utf16().count());
        crate::app::check_cursor(&mut page, end, end)?;
        press(to, &[Key::Main], Key::Char('a'))?;
        let copied = copy(to, &mut page)?;
        let lines: Vec<_> = copied.lines().filter(|line| !line.is_empty()).collect();
        let kept: Vec<_> = wanted.iter().filter(|one| !one.is_empty()).collect();
        if lines != kept {
            return Err("全选复制出来的文字和稿件不同".into());
        }
        app.close()?;
        bench.library_is(&portable.data(), &wanted)?;
        Ok(format!("{} 个键都没有反应，刚打还没存的字都在；查找打开又收起；撤销只退掉刚打的字，光标还在稿件里；全选、复制、到开头、到末尾正常", dead.len()))
    });

    bench.check(3, "右键菜单", |bench| {
        let (portable, wanted) = bench.portable(BOOK)?;
        let place = pick(&wanted, 1)[0];
        let (app, mut page) = App::open_watched(&portable)?;
        app.put_cursor(&mut page, place, 5)?;
        let inside = right_click(
            bench,
            &app,
            &mut page,
            &format!("ai7Driver.place({place}, 8)"),
            "稿件里",
        )?;
        let outside = right_click(bench, &app, &mut page, "[300, 20]", "稿件外")?;
        if !outside.is_empty() {
            return Err(format!("稿件外不该有菜单，却有：{outside:?}"));
        }
        #[cfg(target_os = "macos")]
        if inside != crate::official::MENU {
            return Err(format!("稿件里的菜单不对：{inside:?}"));
        }
        if inside.is_empty()
            || inside
                .iter()
                .any(|one| one.contains("新载入") || one.contains("Reload"))
        {
            return Err(format!("稿件里的菜单不对：{inside:?}"));
        }
        app.close()?;
        bench.library_is(&portable.data(), &wanted)?;
        Ok(format!("稿件里：{}；稿件外没有菜单", inside.join("、")))
    });

    fonts(bench);
    #[cfg(target_os = "macos")]
    bench.check(3, "系统不替编辑改字", nothing_is_rewritten);
}

#[cfg(windows)]
fn printing(bench: &mut Bench) {
    bench.check(
        3,
        "打印走系统对话框：取消，和真的打成 PDF",
        |bench| {
            // 打一整部要一分多钟，用短的。
            let (portable, mut wanted) = bench.portable("sample1")?;
            let (app, mut page) = App::open_watched(&portable)?;
            let screen = Screen::new()?;
            let print = || {
                press(app.window, &[Key::Main], Key::Char('p'))?;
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
            press(save, &[], Key::Return)?;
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
}

/// 按复制，返回剪贴板里的字。
#[cfg(windows)]
fn copy(to: Window, _: &mut Page) -> Done<String> {
    press(to, &[Key::Main], Key::Char('c'))?;
    wait("全选复制的字", 5, || {
        desk::copied().ok().filter(|copied| copied.len() > 1000)
    })
}

/// 看剪贴板会弹框问人，就在页面里看它放进去的是什么，再核对剪贴板真的换了内容。
#[cfg(target_os = "macos")]
fn copy(to: Window, page: &mut Page) -> Done<String> {
    page.eval(
        "window.addEventListener('copy', (event) => {
           window.ai7Copied = event.clipboardData.getData('text/plain');
         })",
    )?;
    let before = desk::copies()?;
    press(to, &[Key::Main], Key::Char('c'))?;
    wait("剪贴板换了内容", 5, || {
        (desk::copies().ok()? > before).then_some(())
    })?;
    page.string("window.ai7Copied ?? ''")
}

/// 对话框是挂在窗口上的一块。这里只看它出来、能取消；存成 PDF 在 `official.rs` 里。
#[cfg(target_os = "macos")]
fn printing(bench: &mut Bench) {
    bench.check(
        3,
        "打印走系统对话框，取消以后照常能改",
        |bench| {
            let (portable, mut wanted) = bench.portable("sample1")?;
            let (app, mut page) = App::open_watched(&portable)?;
            press(app.window, &[Key::Main], Key::Char('p'))?;
            let dialog = desk::sheet_of(app.pid(), 20)?;
            pause(1500);
            bench.shot("打印对话框");
            desk::press_button(dialog, &["取消", "Cancel"])?;
            wait("打印对话框关上", 10, || {
                (!dialog.exists()).then_some(())
            })?;
            app.window.bring_forward()?;
            characters(app.window, "取消后")?;
            page.wait_saved()?;
            splice(&mut wanted[0], 0, 0, "取消后");
            app.close()?;
            bench.library_is(&portable.data(), &wanted)?;
            Ok("⌘P 打开系统的打印对话框，取消后照常能改能存".into())
        },
    );
}

/// 边打边纠正、换引号、连字符变破折号，这些系统自带的习惯都不能动到稿件。
#[cfg(target_os = "macos")]
fn nothing_is_rewritten(bench: &Bench) -> Done<String> {
    const TYPED: &str = "teh \"x\" -- (c) ";
    let (portable, mut wanted) = bench.portable(BOOK)?;
    let place = pick(&wanted, 1)[0];
    let (app, mut page) = App::open_watched(&portable)?;
    app.put_cursor(&mut page, place, 5)?;
    characters(app.window, TYPED)?;
    pause(1500);
    page.wait_saved()?;
    splice(&mut wanted[place], 5, 0, TYPED);
    app.close()?;
    bench.library_is(&portable.data(), &wanted)?;
    Ok(format!("打进去的“{TYPED}”一个字符都没有变"))
}

/// 界面上三处字各用的是哪种字体，要随包的那一种。
const WRITTEN: [(&str, &str, &str); 3] = [
    ("标题栏", ".ai7-bar h1", "Noto Sans SC"),
    ("状态", "[role=status]", "Noto Sans SC"),
    ("正文", ".ai7-editor p:nth-child(3)", "Noto Serif SC"),
];

/// 当场撤掉页面带的字体，剩下的就是系统里有的。
const TAKE_AWAY: &str = "(() => { for (const sheet of document.styleSheets)
  for (let at = sheet.cssRules.length - 1; at >= 0; at--)
    if (sheet.cssRules[at] instanceof CSSFontFaceRule) sheet.deleteRule(at);
  return [...document.fonts].filter((one) => one.family.includes('Noto')).length; })()";

/// 用的要是随包的，不是系统里碰巧装着的同名字体。撤掉随包的再看一遍，证明分得清。
fn fonts(bench: &mut Bench) {
    bench.check(3, "字体：用的是随包的", |bench| {
        let (portable, _) = bench.portable(BOOK)?;
        let (app, mut page) = App::open_watched(&portable)?;
        wait("字体装好", 15, || {
            (page.eval("document.fonts.status === 'loaded'").ok()? == true).then_some(())
        })?;
        prepare_fonts(&mut page)?;
        let mut seen = Vec::new();
        for (name, at, family) in WRITTEN {
            let (bundled, used) = font_at(&mut page, at)?;
            if !bundled || !used.contains(family) {
                return Err(format!("{name}用的不是随包的 {family}，是{used}"));
            }
            seen.push(format!("{name}：随包的 {used}"));
        }
        if page.number(TAKE_AWAY)? != 0.0 {
            return Err("撤不掉随包的字体，这项检查没有用".into());
        }
        pause(500);
        let mut left = Vec::new();
        for (name, at, _) in WRITTEN {
            let (bundled, used) = font_at(&mut page, at)?;
            if bundled {
                return Err(format!("撤掉以后{name}还说是随包的，这项检查没有用"));
            }
            left.push(format!("{name} {used}"));
        }
        app.close()?;
        Ok(format!(
            "{}。撤掉随包的，这台电脑上会变成：{}",
            seen.join("；"),
            left.join("、")
        ))
    });
}

#[cfg(windows)]
fn prepare_fonts(page: &mut Page) -> Done {
    page.call("DOM.enable", json!({}))?;
    page.call("CSS.enable", json!({}))?;
    Ok(())
}

/// 这一处的字是不是全用随包的画的，用的是哪种。内核自己说得出来。
#[cfg(windows)]
fn font_at(page: &mut Page, at: &str) -> Done<(bool, String)> {
    let root = page.call("DOM.getDocument", json!({}))?["root"]["nodeId"].clone();
    let node = page.call(
        "DOM.querySelector",
        json!({ "nodeId": root, "selector": at }),
    )?;
    let fonts = page.call(
        "CSS.getPlatformFontsForNode",
        json!({ "nodeId": node["nodeId"] }),
    )?;
    let fonts = fonts["fonts"].as_array().ok_or("读不到字体")?;
    let used: Vec<_> = fonts
        .iter()
        .map(|font| {
            format!(
                "{} {} 字",
                font["familyName"].as_str().unwrap_or(""),
                font["glyphCount"]
            )
        })
        .collect();
    let bundled = !fonts.is_empty() && fonts.iter().all(|font| font["isCustomFont"] == true);
    Ok((bundled, used.join("、")))
}

/// Mac 的内核说不出每个字用的是哪种字体。把随包的文件另起一个系统里不会有的名字装上，同一行字
/// 画两遍，画出来一点不差的就是它。
#[cfg(target_os = "macos")]
fn prepare_fonts(page: &mut Page) -> Done {
    page.eval(
        r#"(() => {
          const draw = (font, weight) => {
            const to = document.createElement('canvas');
            to.width = 900; to.height = 60;
            const pen = to.getContext('2d');
            pen.font = `${weight} 32px ${font}`;
            pen.fillText('编辑部里“落日”永远骨直，AaGg 0123', 4, 42);
            return to.toDataURL();
          };
          const own = [];
          const ready = (async () => {
            for (const sheet of document.styleSheets) for (const rule of sheet.cssRules) {
              if (!(rule instanceof CSSFontFaceRule)) continue;
              const says = (what) => rule.style.getPropertyValue(what);
              const url = new URL(/url\("?([^")]+)/.exec(says('src'))[1], sheet.href);
              const name = `随包的第 ${own.length} 个`;
              const face = new FontFace(name, `url("${url}")`, { weight: says('font-weight') });
              own.push({ name, family: says('font-family').replaceAll('"', ''), face });
              await face.load();
              document.fonts.add(face);
            }
          })();
          ready.then(() => { window.ai7Own = own.length; }, (why) => { window.ai7Own = String(why); });
          window.ai7Font = (at) => {
            const { fontFamily, fontWeight } = getComputedStyle(document.querySelector(at));
            const now = draw(fontFamily, fontWeight);
            const mine = own.find((one) => draw(`"${one.name}"`, fontWeight) === now);
            const none = draw('"没有这种字体"', fontWeight);
            const named = fontFamily.split(',').map((one) => one.trim())
              .find((one) => draw(one, fontWeight) !== none && draw(one, fontWeight) === now);
            // 页面带着这个名字的字体，而且装好了，系统里同名的就轮不到。
            const loaded = [...document.fonts].some((one) => one.status === 'loaded' && !own.some(({ face }) => face === one)
              && mine && one.family.replaceAll('"', '') === mine.family);
            return [Boolean(mine) && loaded, mine?.family ?? named ?? '说不出是哪一种'];
          };
        })()"#,
    )?;
    let count = wait("随包的字体另装一份", 20, || {
        page.eval("window.ai7Own ?? null")
            .ok()
            .filter(|found| !found.is_null())
    })?;
    if count != 4 {
        return Err(format!("页面应当带四个字体文件，得到 {count}"));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn font_at(page: &mut Page, at: &str) -> Done<(bool, String)> {
    let at = serde_json::to_string(at).map_err(desk::text)?;
    let found = page.eval(&format!("ai7Font({at})"))?;
    serde_json::from_value(found).map_err(desk::text)
}

/// 浏览器自带的快捷键，按了都不该有反应。
#[cfg(windows)]
fn dead_keys() -> &'static [(&'static [Key], Key, &'static str)] {
    use Key::*;
    &[
        (&[], F(5), "F5"),
        (&[Main], Char('r'), "Ctrl+R"),
        (&[Main, Shift], Char('r'), "Ctrl+Shift+R"),
        (&[], F(3), "F3"),
        (&[Main], Char('g'), "Ctrl+G"),
        (&[], F(7), "F7"),
        (&[], F(12), "F12"),
        (&[Main, Shift], Char('i'), "Ctrl+Shift+I"),
        (&[Main], Char('u'), "Ctrl+U"),
        (&[Main], Char('s'), "Ctrl+S"),
        (&[Main], Char('o'), "Ctrl+O"),
        (&[Main], Char('n'), "Ctrl+N"),
        (&[Main], Char('j'), "Ctrl+J"),
        (&[Alt], Left, "Alt+←"),
        (&[Main], Char('='), "Ctrl+加号"),
    ]
}

/// ⌘W、⌘Q、⌘H、⌘M 是系统的，照常起作用，不在这里。
#[cfg(target_os = "macos")]
fn dead_keys() -> &'static [(&'static [Key], Key, &'static str)] {
    use Key::*;
    &[
        (&[], F(5), "F5"),
        (&[Main], Char('r'), "⌘R"),
        (&[Main, Shift], Char('r'), "⇧⌘R"),
        (&[Main, Alt], Char('r'), "⌥⌘R"),
        (&[Main], Char('g'), "⌘G"),
        (&[Main, Alt], Char('i'), "⌥⌘I"),
        (&[Main], Char('u'), "⌘U"),
        (&[Main], Char('s'), "⌘S"),
        (&[Main], Char('o'), "⌘O"),
        (&[Main], Char('n'), "⌘N"),
        (&[Main], Char('t'), "⌘T"),
        (&[Main], Char('l'), "⌘L"),
        (&[Main], Char('['), "⌘["),
        (&[Main], Char('='), "⌘加号"),
        (&[Main], Char('b'), "⌘B"),
        (&[Main], Char('i'), "⌘I"),
    ]
}

/// 点右键，看出来的菜单里有哪几项，再关掉。
fn right_click(
    bench: &Bench,
    app: &App,
    page: &mut Page,
    point: &str,
    name: &str,
) -> Done<Vec<String>> {
    #[cfg(windows)]
    let before = Window::all();
    app.click_at(page, point, Button::Right)?;
    pause(900);
    bench.shot(&format!("右键-{name}"));
    #[cfg(windows)]
    let items = {
        let screen = Screen::new()?;
        let mut items = Vec::new();
        for window in Window::all()
            .into_iter()
            .filter(|one| !before.contains(one))
        {
            items.extend(screen.menu_items(window)?);
        }
        items
    };
    #[cfg(target_os = "macos")]
    let items = desk::open_menu(app.pid())?;
    // 菜单开着的时候，前台仍然算软件的窗口，按键由菜单收。
    press(Window::foreground(), &[], Key::Escape)?;
    pause(300);
    Ok(items)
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
