//! 系统的选文件对话框，和把稿件里的字拖出去。清单见 `suite_r2.py` 的“文件”。
//!
//! 选来的只有公版样书和这里自己造的东西；旧版书库的默认位置指到一个空的假目录（见
//! `Portable::env`），不去看真的。

use std::{fs, path::Path};

#[cfg(any(windows, test))]
use serde_json::Value;

#[cfg(any(windows, test))]
use crate::bench::UNVERIFIED;
#[cfg(target_os = "macos")]
use crate::desk;
use crate::{
    app::App,
    bench::{Bench, names_in},
    desk::{Done, Key, Window, characters, pause, press, text, wait},
    library,
    page::Page,
};
#[cfg(windows)]
use crate::{bench::pick, screen::Screen};

const BOOK: &str = "luxun-nahan";
const CHOOSE_PAGE: &str = "选一个稿件文件";
/// 读完稿件以后导入页上的章节清单。
const PREVIEW: &str =
    "document.querySelectorAll('.ai7-import section[aria-label=\"章节\"] li').length";
/// 备份那一块说的结果里，列出来的书。
const LISTED: &str = "[...document.querySelectorAll('[aria-labelledby=ai7-backup] [aria-live] li')]\
    .map((one) => one.textContent).join()";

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
    // 读出来了才有章节清单；读不出来页面会退回去，或者弹出提示。
    if wait("章节清单", 60, || {
        (page.number(PREVIEW).ok()? > 0.0).then_some(())
    })
    .is_err()
    {
        let notice = page.notice()?;
        return Err(format!("选了以后没有走到下一步。提示：“{notice}”"));
    }
    bench.shot("选了稿件以后");
    app.close()?;
    Ok("取消了页面不变；选公版样书以后列出了章节".into())
}

fn backup(bench: &Bench) -> Done<String> {
    let (portable, _) = bench.portable(BOOK)?;
    let folder = bench.dir.join("work").join("备份 放这里");
    // 里面只能有这一次写出来的。
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).map_err(text)?;
    let (app, mut page) = App::open_watched(&portable)?;
    app.click_button(&mut page, "设置")?;
    click_when_there(&app, &mut page, "写备份")?;
    let dialog = system_dialog(&app)?;
    let offered = offered_name(dialog)?;
    bench.shot("写备份对话框");
    save_offered(dialog, &folder)?;
    wait("文件夹里出现写完整的备份包", 120, || {
        backup_written(&folder).then_some(())
    })?;
    let mut names = names_in(&folder)?;
    names.retain(|name| !name.starts_with('.'));
    judge_backup(&offered, &names)?;
    let file = folder.join(&names[0]);
    let written = fs::read(&file).map_err(text)?;
    if !written.starts_with(b"PK") || !complete_zip(&written) {
        return Err("写出来的不是完整的 zip".into());
    }

    click_when_there(&app, &mut page, "核对备份")?;
    pick_file(system_dialog(&app)?, &file)?;
    // 核对的结果要列出这本书。
    wait("核对出来的书里有这一本", 120, || {
        page.string(LISTED).ok()?.contains(BOOK).then_some(())
    })?;
    bench.shot("核对完了");
    app.close()?;
    fs::remove_file(&file).map_err(text)?;
    Ok(format!(
        "建议的名字是“{offered}”，原样存出“{}”，{} 字节，是完整的 zip，核对列出了这本书",
        names[0],
        written.len()
    ))
}

fn old_folder(bench: &Bench) -> Done<String> {
    const FOLDER: &str = "document.querySelector('[aria-labelledby=ai7-legacy] input').value";
    // 还在看的时候有进度条，那时的话不算结果。
    const ANSWER: &str =
        "(() => { const said = document.querySelector('[aria-labelledby=ai7-legacy] [aria-live]');
        if (!said || said.querySelector('progress')) return '';
        return said.querySelector('h3, .ai7-attention')?.outerHTML ?? ''; })()";
    let (portable, _) = bench.portable(BOOK)?;
    let chosen = bench.dir.join("work").join("自拟 旧版文件夹");
    fs::create_dir_all(&chosen).map_err(text)?;
    let (app, mut page) = App::open_page(&portable, "")?;
    page.wait_status("已保存", 30)?;
    page.listen_again()?;
    app.window.bring_forward()?;
    app.click_button(&mut page, "设置")?;
    click_when_there(&app, &mut page, "选文件夹")?;
    let before = page.string(FOLDER)?;
    dismiss(system_dialog(&app)?)?;
    pause(500);
    if page.string(FOLDER)? != before || !page.string(ANSWER)?.is_empty() {
        return Err("取消了，页面却变了".into());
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
    let answer = wait("马上开始看，说出结果", 30, || {
        page.string(ANSWER).ok().filter(|said| !said.is_empty())
    })?;
    bench.shot("选了旧版文件夹");
    app.close()?;
    // 软件退出以后直接问服务同一个文件夹，页面上说的要对得上。
    let why = library::why_not_old(&bench.service(), &portable.data(), &wanted)?;
    judge_old_folder(&answer, why.as_deref())?;
    Ok("取消了页面不变；选了以后路径填进框里，马上看了，说的和服务对这个文件夹的答复一致".into())
}

/// `shown` 是页面上结果那一块，`why` 是服务说这个文件夹看不成的原因，看得成就没有。
fn judge_old_folder(shown: &str, why: Option<&str>) -> Done {
    let matches = match why {
        Some(why) => shown.contains("ai7-attention") && shown.contains(why),
        None => shown.starts_with("<h3"),
    };
    matches
        .then_some(())
        .ok_or_else(|| format!("页面上说的和服务答的对不上。页面：{shown}；服务：{why:?}"))
}

/// 在稿件里选中三个字，拖到下面松手。
#[cfg(windows)]
fn drag_words(bench: &Bench) -> Done<String> {
    // 书名栏，和是不是在导入页。
    const TITLE: &str = "document.querySelector('.ai7-bar h1')?.textContent ?? ''";
    const IMPORTING: &str = "!!document.querySelector('.ai7-import')";
    let (portable, wanted) = bench.portable(BOOK)?;
    let place = pick(&wanted, 1)[0];
    let (app, mut page) = App::open_watched(&portable)?;
    app.put_cursor(&mut page, place, 4)?;
    app.select_forward(&mut page, 3)?;
    let title = page.string(TITLE)?;
    page.events()?;
    app.drag(&mut page, &format!("ai7Driver.place({place}, 5)"), 150)?;
    pause(1500);
    let events = page.events()?;
    let notice = page.notice()?;
    let stayed = page.string(TITLE)? == title && page.eval(IMPORTING)? == false;
    bench.shot("拖字以后");
    judge_drag(&events, &notice, stayed)?;
    if page.paragraphs()? != wanted {
        return Err("稿件里的字变了".into());
    }
    app.close()?;
    bench.library_is(&portable.data(), &wanted)?;
    Ok(format!(
        "拖起来了，还在这本书上，字没有变；提示是“{notice}”"
    ))
}

/// 真的拖起来了才算数；拖的是字，页面不能换。页面收到了落下的事件时，提示是稿件自己说的；没有收到
/// 时页面什么都不该说，有话就是外面把它当别的东西收了。
#[cfg(any(windows, test))]
fn judge_drag(events: &[Value], notice: &str, stayed: bool) -> Done {
    let seen = |kind: &str| events.iter().any(|one| one["kind"] == kind);
    if !seen("dragstart") {
        return Err(format!("{UNVERIFIED}字没有拖起来"));
    }
    if !stayed {
        return Err("拖字以后页面换了".into());
    }
    if !seen("drop") && !notice.is_empty() {
        return Err(format!("拖字被当成了别的：“{notice}”"));
    }
    Ok(())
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

/// 服务先写 `.part`，读回核对、记好原库以后才改名，改了名的才算写好了。
fn backup_written(folder: &Path) -> bool {
    names_in(folder).is_ok_and(|names| {
        names.iter().any(|name| {
            !name.ends_with(".part")
                && fs::read(folder.join(name)).is_ok_and(|one| complete_zip(&one))
        })
    })
}

/// 开头和结尾记录都在。看不出写完了没有：包里原样存着的 Word 原稿自带结尾记录。
fn complete_zip(bytes: &[u8]) -> bool {
    let tail = &bytes[bytes.len().saturating_sub(22 + 0xffff)..];
    bytes.starts_with(b"PK") && tail.windows(4).any(|part| part == b"PK\x05\x06")
}

/// 建议的名字，和照它原样存出来的文件。系统可能把扩展名藏起来，显示出来的就要是 zip。
fn judge_backup(offered: &str, written: &[String]) -> Done {
    let shown_wrong = offered
        .rsplit_once('.')
        .is_some_and(|(_, ending)| !ending.eq_ignore_ascii_case("zip"));
    if !offered.starts_with("AI7备份-") || shown_wrong {
        return Err(format!("对话框里建议的文件名不对：“{offered}”"));
    }
    match written {
        [name] if name.starts_with("AI7备份-") && name.ends_with(".zip") => Ok(()),
        _ => Err(format!(
            "照建议的名字“{offered}”存，应当只写出一个 AI7备份-*.zip，实际是 {written:?}"
        )),
    }
}

/// 写备份的对话框里给的文件名。
#[cfg(windows)]
fn offered_name(dialog: Window) -> Done<String> {
    let screen = Screen::new()?;
    screen.value(&screen.by_id(dialog, "1001")?)
}

#[cfg(target_os = "macos")]
fn offered_name(dialog: Window) -> Done<String> {
    let mut values = dialog.controls(5000)?.into_iter().map(|one| one.value);
    values
        .find(|value| value.starts_with("AI7备份-"))
        .ok_or_else(|| "对话框里没有以 AI7备份- 开头的文件名".into())
}

/// 只换到这个文件夹就保存，不动建议的文件名。没有真的换过去就不存。
#[cfg(windows)]
fn save_offered(dialog: Window, folder: &Path) -> Done {
    let offered = offered_name(dialog)?;
    // 路径写在地址栏里，文件名框不碰。
    press(dialog, &[Key::Alt], Key::Char('d'))?;
    characters(dialog, &folder.to_string_lossy())?;
    press(dialog, &[], Key::Return)?;
    let screen = Screen::new()?;
    let own = folder.file_name().ok_or("没有文件夹名")?.to_string_lossy();
    wait("对话框换到自己的文件夹", 5, || {
        screen.words(dialog).ok()?.contains(&*own).then_some(())
    })?;
    let now = offered_name(dialog)?;
    if now != offered {
        return Err(format!(
            "换文件夹以后名字从“{offered}”变成了“{now}”，没有存"
        ));
    }
    screen.press_button(dialog, "保存")?;
    wait("对话框关上", 10, || (!dialog.exists()).then_some(()))
}

#[cfg(target_os = "macos")]
fn save_offered(dialog: Window, folder: &Path) -> Done {
    crate::trouble::save_in(dialog, folder, None, false)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_zip_without_its_end_record_is_not_complete() {
        let mut whole = b"PK\x03\x04data".to_vec();
        assert!(!complete_zip(&whole));
        whole.extend(b"PK\x05\x06");
        whole.extend([0; 18]);
        assert!(complete_zip(&whole));
        assert!(!complete_zip(&whole[..whole.len() - 20]));
        assert!(!complete_zip(b""));
    }

    #[test]
    fn a_backup_is_written_only_once_the_service_has_renamed_it() {
        let folder = ai7_tests::new_data_dir();
        // 改名以前内容已经齐了（包里的原稿还自带 zip 的结尾记号）。
        let part = folder.join("AI7备份-20261227.zip.part");
        fs::write(
            &part,
            [b"PK\x03\x04PK\x05\x06".as_slice(), &[0; 18]].concat(),
        )
        .unwrap();
        assert!(!backup_written(&folder));
        fs::rename(&part, folder.join("AI7备份-20261227.zip")).unwrap();
        assert!(backup_written(&folder));
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn the_old_folder_answer_has_to_be_the_services_own() {
        let refused = r#"<p class="ai7-attention">这里没有旧版的库。请另选。</p>"#;
        assert!(judge_old_folder(refused, Some("这里没有旧版的库。")).is_ok());
        assert!(judge_old_folder(refused, Some("旧版太新。")).is_err());
        assert!(judge_old_folder(refused, None).is_err());
        assert!(judge_old_folder("<h3>导入以前先看一看</h3>", None).is_ok());
        assert!(judge_old_folder("<h3>导入以前先看一看</h3>", Some("没有")).is_err());
    }

    #[test]
    fn a_drag_that_never_started_or_was_taken_as_a_file_does_not_pass() {
        let one = |kind: &str| json!({ "kind": kind });
        let started = [one("dragstart")];
        let dropped = [one("dragstart"), one("drop")];
        assert!(
            judge_drag(&[], "", true)
                .unwrap_err()
                .starts_with(UNVERIFIED)
        );
        assert!(judge_drag(&started, "", true).is_ok());
        assert!(judge_drag(&dropped, "稿件自己的话", true).is_ok());
        assert!(judge_drag(&started, "只能读一个文件", true).is_err());
        assert!(judge_drag(&dropped, "", false).is_err());
    }

    #[test]
    fn the_suggested_backup_name_has_to_end_in_zip() {
        let written = |name: &str| vec![name.to_owned()];
        let good = written("AI7备份-20261227.zip");
        assert!(judge_backup("AI7备份-20261227.zip", &good).is_ok());
        // 系统把扩展名藏起来的时候，看写出来的文件。
        assert!(judge_backup("AI7备份-20261227", &good).is_ok());
        assert!(judge_backup("AI7备份-20261227.txt", &good).is_err());
        let bare = written("AI7备份-20261227");
        assert!(judge_backup("AI7备份-20261227", &bare).is_err());
        let wrong = written("AI7备份-20261227.txt");
        assert!(judge_backup("AI7备份-20261227", &wrong).is_err());
        assert!(judge_backup("AI7备份-20261227", &[]).is_err());
        let other = written("别的.zip");
        assert!(judge_backup("AI7备份-20261227", &other).is_err());
    }
}
