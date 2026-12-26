//! 系统的选文件对话框，和把稿件里的字拖出去。清单见 `suite_r2.py` 的“文件”。
//!
//! 选来的只有公版样书和这里自己造的东西；旧版书库的默认位置指到一个空的假目录，不去看真的。

use std::{fs, path::Path};

#[cfg(target_os = "macos")]
use crate::desk;
use crate::{
    app::App,
    bench::Bench,
    desk::{Done, Key, Window, characters, pause, press, text, wait},
    page::Page,
};
#[cfg(windows)]
use crate::{bench::pick, screen::Screen};

const BOOK: &str = "luxun-nahan";
const CHOOSE_PAGE: &str = "选一个稿件文件";

pub fn run(bench: &mut Bench) {
    bench.check(2, "选稿件：对话框、过滤、取消和选中", choose_manuscript);
    bench.check(2, "备份：写备份和核对备份包", backup);
    bench.check(2, "旧版导入：选文件夹", old_folder);
    #[cfg(windows)]
    bench.check(2, "拖字：松手不当成拖文件", drag_words);
}

fn choose_manuscript(bench: &Bench) -> Done<String> {
    let (portable, _) = bench.portable(BOOK)?;
    let (app, mut page) = App::open_watched(&portable)?;
    app.click_button(&mut page, "书库")?;
    click_when_there(&app, &mut page, "导入新书")?;
    click_when_there(&app, &mut page, "选择文件")?;
    let dialog = system_dialog(&app)?;
    bench.shot("选稿件对话框");
    #[cfg(windows)]
    {
        if app.window.enabled() {
            return Err("对话框开着，后面的窗口还点得动，没有挡在前面".into());
        }
        let words = Screen::new()?.words(dialog)?;
        let values = Screen::new()?.values(dialog)?.join("\n");
        let shown = format!("{words}\n{values}");
        if !shown.contains("Word 文件") || shown.contains("所有文件") {
            return Err("对话框的文件类型不是只有“Word 文件”".into());
        }
    }
    dismiss(dialog)?;
    wait_text(&mut page, CHOOSE_PAGE, 5)?;

    click_when_there(&app, &mut page, "选择文件")?;
    pick_file(system_dialog(&app)?, &bench.book("sample1"))?;
    wait("离开选文件那一步", 60, || {
        (!body(&mut page).ok()?.contains(CHOOSE_PAGE)).then_some(())
    })?;
    // 读不出来的话，过一会儿会退回来，或者弹出提示。
    pause(5000);
    let now = body(&mut page)?;
    let notice = page.notice()?;
    if now.contains("找不到这个文件") || now.contains(CHOOSE_PAGE) {
        return Err(format!("选了以后没有走到下一步。提示：“{notice}”"));
    }
    bench.shot("选了稿件以后");
    app.close()?;
    Ok("取消了页面不变；选公版样书走到了下一步".into())
}

fn backup(bench: &Bench) -> Done<String> {
    let (portable, _) = bench.portable(BOOK)?;
    let folder = bench.dir.join("work").join("备份 放这里");
    fs::create_dir_all(&folder).map_err(text)?;
    let file = folder.join("自拟的备份.zip");
    let _ = fs::remove_file(&file);
    let (app, mut page) = App::open_watched(&portable)?;
    app.click_button(&mut page, "设置")?;
    click_when_there(&app, &mut page, "写备份")?;
    let dialog = system_dialog(&app)?;
    #[cfg(windows)]
    let offered = {
        let screen = Screen::new()?;
        screen.value(&screen.by_id(dialog, "1001")?)?
    };
    #[cfg(target_os = "macos")]
    let offered = desk::words(dialog)?;
    // 系统可能不显示扩展名，写出来的文件另核对。
    if !offered.contains("AI7备份-") {
        return Err(format!("对话框里建议的文件名不对：“{offered}”"));
    }
    bench.shot("写备份对话框");
    crate::trouble::choose(&app, &file, false)?;
    wait_text(&mut page, "备份写好了", 120)?;
    let written = fs::read(&file).map_err(|_| "选的地方没有写出备份包".to_owned())?;
    if !written.starts_with(b"PK") {
        return Err("写出来的不是 zip".into());
    }

    click_when_there(&app, &mut page, "核对备份")?;
    pick_file(system_dialog(&app)?, &file)?;
    wait_text(&mut page, "核对完了", 120)?;
    bench.shot("核对完了");
    app.close()?;
    fs::remove_file(&file).map_err(text)?;
    Ok(format!("写到选的地方 {} 字节，核对通过", written.len()))
}

fn old_folder(bench: &Bench) -> Done<String> {
    const FOLDER: &str = "document.querySelector('[aria-labelledby=ai7-legacy] input').value";
    const ANSWERED: &str = "!!(document.querySelector('[aria-labelledby=ai7-legacy] [aria-live]')\
        ?.textContent || document.querySelector('[role=alert]:not([hidden]) p')?.textContent)";
    let (portable, _) = bench.portable(BOOK)?;
    let chosen = bench.dir.join("work").join("自拟 旧版文件夹");
    let pretend = bench.dir.join("work").join("假的本机目录");
    for one in [&chosen, &pretend] {
        fs::create_dir_all(one).map_err(text)?;
    }
    // Windows 上旧版默认放在本机目录下，指到空的地方。Mac 上的家目录本来就换过。
    let pretend = [("LOCALAPPDATA", pretend.to_string_lossy().into_owned())];
    let extra: &[_] = if cfg!(windows) { &pretend } else { &[] };
    let (app, mut page) = App::open_page_with(&portable, "", extra)?;
    page.wait_status("已保存", 30)?;
    page.listen_again()?;
    app.window.bring_forward()?;
    app.click_button(&mut page, "设置")?;
    click_when_there(&app, &mut page, "选文件夹")?;
    let before = page.string(FOLDER)?;
    dismiss(system_dialog(&app)?)?;
    pause(500);
    if page.string(FOLDER)? != before {
        return Err("取消了，框里却变了".into());
    }
    click_when_there(&app, &mut page, "选文件夹")?;
    pick_folder(system_dialog(&app)?, &chosen)?;
    let wanted = chosen.to_string_lossy();
    let mut found = String::new();
    wait("", 10, || {
        found = page.string(FOLDER).ok()?;
        (found == wanted).then_some(())
    })
    .map_err(|_| format!("框里应当是“{wanted}”，实际是“{found}”"))?;
    wait("马上开始看，说出结果", 30, || {
        (page.eval(ANSWERED).ok()? == true).then_some(())
    })?;
    bench.shot("选了旧版文件夹");
    app.close()?;
    Ok("取消了框里不变；选了以后路径填进框里，马上看了".into())
}

/// 在稿件里选中三个字，拖到下面松手。
#[cfg(windows)]
fn drag_words(bench: &Bench) -> Done<String> {
    let (portable, wanted) = bench.portable(BOOK)?;
    let place = pick(&wanted, 1)[0];
    let (app, mut page) = App::open_watched(&portable)?;
    app.put_cursor(&mut page, place, 4)?;
    app.select_forward(&mut page, 3)?;
    app.drag(&mut page, &format!("ai7Driver.place({place}, 5)"), 150)?;
    pause(1500);
    let notice = page.notice()?;
    bench.shot("拖字以后");
    if notice.contains("只能拖") {
        return Err(format!("拖字被当成拖文件：“{notice}”"));
    }
    if page.paragraphs()? != wanted {
        return Err("稿件里的字变了".into());
    }
    app.close()?;
    bench.library_is(&portable.data(), &wanted)?;
    Ok(format!("字没有变；提示是“{notice}”"))
}

pub fn click_when_there(app: &App, page: &mut Page, label: &str) -> Done {
    wait(&format!("“{label}”按钮"), 30, || {
        app.click_button(page, label).ok()
    })
}

fn body(page: &mut Page) -> Done<String> {
    page.string("document.body.innerText")
}

fn wait_text(page: &mut Page, part: &str, seconds: u64) -> Done {
    wait(&format!("页面上出现“{part}”"), seconds, || {
        body(page).ok()?.contains(part).then_some(())
    })
}

/// 软件弹出来的系统对话框。
fn system_dialog(app: &App) -> Done<Window> {
    #[cfg(windows)]
    return crate::trouble::dialog_of(app);
    #[cfg(target_os = "macos")]
    {
        let dialog = desk::sheet_of(app.pid(), 10)?;
        pause(600);
        Ok(dialog)
    }
}

fn dismiss(dialog: Window) -> Done {
    press(dialog, &[], Key::Escape)?;
    wait("对话框关上", 5, || (!dialog.exists()).then_some(()))
}

#[cfg(windows)]
fn pick_file(dialog: Window, file: &Path) -> Done {
    press(dialog, &[Key::Main], Key::Char('a'))?;
    characters(dialog, &file.to_string_lossy())?;
    press(dialog, &[], Key::Return)?;
    wait("对话框关上", 10, || (!dialog.exists()).then_some(()))
}

#[cfg(windows)]
fn pick_folder(dialog: Window, folder: &Path) -> Done {
    let screen = Screen::new()?;
    let name = screen.by_id(dialog, "1152")?;
    screen.click(dialog, &name)?;
    press(dialog, &[Key::Main], Key::Char('a'))?;
    characters(dialog, &folder.to_string_lossy())?;
    screen.press_button(dialog, "选择文件夹")?;
    wait("对话框关上", 10, || (!dialog.exists()).then_some(()))
}

/// ⇧⌘G 直接写路径：文件、文件夹都一样。
#[cfg(target_os = "macos")]
fn pick_file(dialog: Window, file: &Path) -> Done {
    press(
        Window::foreground(),
        &[Key::Main, Key::Shift],
        Key::Char('g'),
    )?;
    pause(800);
    let go = Window::foreground();
    press(go, &[Key::Main], Key::Char('a'))?;
    characters(go, &file.to_string_lossy())?;
    pause(500);
    press(go, &[], Key::Return)?;
    pause(800);
    press(Window::foreground(), &[], Key::Return)?;
    wait("对话框关上", 10, || (!dialog.exists()).then_some(()))
}

#[cfg(target_os = "macos")]
fn pick_folder(dialog: Window, folder: &Path) -> Done {
    pick_file(dialog, folder)
}
