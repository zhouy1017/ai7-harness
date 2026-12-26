//! Mac 单独的两项：打印存成 PDF，快捷键只认 ⌘。清单见 `suite_r2.py`。

use std::fs;

use crate::{
    app::App,
    bench::{Bench, pick, splice},
    desk::{self, Button, Done, Key, Window, characters, pause, press, wait},
    files::click_when_there,
    page::Page,
    trouble::{save_to, where_to},
};

const LONG: &str = "wujingzi-rulin-waishi";
const BOOK: &str = "luxun-nahan";

pub fn run(bench: &mut Bench) {
    bench.check(4, "打印：按钮和 ⌘P 各存一份 PDF", printing);
    bench.check(4, "快捷键：只认 ⌘", shortcuts);
}

fn printing(bench: &Bench) -> Done<String> {
    let (portable, wanted) = bench.portable(LONG)?;
    let (app, mut page) = App::open_watched(&portable)?;
    let mut pages = Vec::new();
    for (name, by_key) in [("打印按钮", false), ("Command-P", true)] {
        app.window.bring_forward()?;
        if by_key {
            press(app.window, &[Key::Main], Key::Char('p'))?;
        } else {
            click_when_there(&app, &mut page, "打印")?;
        }
        let pdf = save_pdf(bench, &app, name)?;
        // 字体没有嵌进去，说明印的不是页面上那一份。
        if !pdf.windows(11).any(|part| part == b"NotoSerifSC") {
            return Err(format!("{name}存出来的 PDF 里没有嵌随包的字体"));
        }
        pages.push(page_count(&pdf));
    }
    app.close()?;
    bench.library_is(&portable.data(), &wanted)?;
    if pages[0] != pages[1] || pages[0] < 100 {
        return Err(format!("两份应当一样而且是整部书：{pages:?} 页"));
    }
    Ok(format!(
        "两份都是 {} 页，PDF 在结果目录里，边距和断字要人看",
        pages[0]
    ))
}

/// 打印对话框里存成 PDF，放进结果目录。
fn save_pdf(bench: &Bench, app: &App, name: &str) -> Done<Vec<u8>> {
    let dialog = desk::sheet_of(app.pid(), 120)?;
    pause(3000);
    let button = wait("“PDF”按钮", 10, || {
        let all = dialog.controls(2000).ok()?;
        all.into_iter()
            .find(|one| one.role.ends_with("Button") && one.name.contains("PDF"))
    })?;
    desk::click_control(dialog, &button, Button::Left)?;
    wait("存 PDF 的对话框", 10, || {
        dialog
            .controls(2000)
            .ok()?
            .iter()
            .any(where_to)
            .then_some(())
    })?;
    let file = bench.dir.join("out").join(format!("打印-{name}.pdf"));
    let _ = fs::remove_file(&file);
    save_to(dialog, &file, false)?;
    wait("PDF 写完", 300, || {
        pause(1000);
        let pdf = fs::read(&file).ok()?;
        pdf.trim_ascii_end().ends_with(b"%%EOF").then_some(pdf)
    })
}

fn page_count(pdf: &[u8]) -> usize {
    pdf.windows(12)
        .filter(|part| {
            (part.starts_with(b"/Type /Page") && part[11] != b's')
                || (part.starts_with(b"/Type/Page") && part[10] != b's')
        })
        .count()
}

fn shortcuts(bench: &Bench) -> Done<String> {
    const FIND: &str = "document.activeElement?.getAttribute('aria-label') === '查找内容'";
    const FINDING: &str = "!!document.querySelector('input[aria-label=\"查找内容\"]')";
    let (portable, mut wanted) = bench.portable(BOOK)?;
    let place = pick(&wanted, 1)[0];
    let (app, mut page) = App::open_watched(&portable)?;
    let to = app.window;
    app.put_cursor(&mut page, place, 5)?;
    characters(to, "撤")?;
    page.wait_saved()?;
    splice(&mut wanted[place], 5, 0, "撤");

    let windows = Window::all_of(app.pid()).len();
    for letter in ['z', 's', 'f'] {
        press(to, &[Key::Control], Key::Char(letter))?;
        pause(800);
    }
    if page.paragraphs()? != wanted {
        return Err("Ctrl+Z 这几个键改动了稿件".into());
    }
    if page.eval(FINDING)? == true || Window::all_of(app.pid()).len() != windows {
        return Err("Ctrl 加这几个键有反应".into());
    }

    app.put_cursor(&mut page, place, 5)?;
    characters(to, "存")?;
    press(to, &[Key::Main], Key::Char('s'))?;
    page.wait_saved()?;
    if Window::all_of(app.pid()).len() != windows {
        return Err("⌘S 弹出了别的窗口".into());
    }
    press(to, &[Key::Main], Key::Char('z'))?;
    wait_paragraph(&mut page, place, &wanted[place])?;
    press(to, &[Key::Main], Key::Char('f'))?;
    wait("⌘F 打开查找栏", 5, || {
        (page.eval(FIND).ok()? == true).then_some(())
    })?;
    app.close()?;
    bench.library_is(&portable.data(), &wanted)?;
    Ok("Ctrl+Z、Ctrl+S、Ctrl+F 没有反应；⌘S 存上、⌘Z 撤销、⌘F 打开查找".into())
}

fn wait_paragraph(page: &mut Page, place: usize, wanted: &str) -> Done {
    wait("⌘Z 撤销刚打的字", 10, || {
        (page.paragraph(place).ok()? == wanted).then_some(())
    })
}
