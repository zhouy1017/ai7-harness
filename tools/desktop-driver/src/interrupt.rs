//! 中断：页面进程、浏览器主进程、服务没了，关窗口时有写到一半的字。清单见 `suite_r2.py` 的“中断”。

#[cfg(windows)]
use std::path::Path;
use std::{fs, time::Instant};

#[cfg(windows)]
use crate::desk::hidden;
use crate::{
    app::{App, Portable},
    bench::{Bench, UNVERIFIED, pick, splice},
    desk::{self, Done, characters, family, pause, text, wait},
    files::click_when_there,
    long::{EDITABLE, open_editable},
    page::Page,
};

const BOOK: &str = "luxun-nahan";
/// 写到一半、没有交上去的字。
const HALF: &str = "写到一半";
const STAYING: &str = "窗口先没有关";

pub fn run(bench: &mut Bench) {
    bench.check(3, "页面进程没了", page_gone);
    #[cfg(windows)]
    bench.check(3, "浏览器主进程没了", browser_gone);
    bench.check(3, "服务没了", service_gone);
    bench.check(3, "关窗口：批注写到一半", |bench| {
        half_written(bench, false)
    });
    bench.check(3, "关窗口：回复写到一半", |bench| {
        half_written(bench, true)
    });
    #[cfg(target_os = "macos")]
    bench.check(3, "关窗口：⌘Q 同样先问", quit_key);
    bench.check(3, "关到一半页面崩了", gone_while_closing);
}

fn page_gone(bench: &Bench) -> Done<String> {
    let (portable, mut wanted) = bench.portable(BOOK)?;
    let place = pick(&wanted, 1)[0];
    let (app, mut page) = App::open_watched(&portable)?;
    app.put_cursor(&mut page, place, 5)?;
    let pids = renderers(&app)?;
    characters(app.window, "进程前")?;
    let kept = recorded(&mut page, "进程前")?;
    kill_all(&pids)?;
    splice(&mut wanted[place], 5, 0, "进程前");
    back_again(&portable, &mut page)?;
    page_is(&mut page, &wanted)?;
    page.wait_saved()?;
    #[cfg(windows)]
    let seen = {
        // 10 秒内再结束一次：不该再装了。
        kill_all(&renderers(&app)?)?;
        pause(6000);
        let again = renderers(&app)?;
        bench.shot("第二次结束渲染进程");
        if !again.is_empty() {
            return Err(format!("第二次结束以后又装了一次，渲染进程 {again:?}"));
        }
        let clicks = shut(app)?;
        format!(
            "{kept}，马上结束渲染进程，自己重新装入，字都在；第二次不再装，点 {clicks} 次关闭关掉了"
        )
    };
    #[cfg(target_os = "macos")]
    let seen = {
        app.close()?;
        format!("{kept}，马上结束页面进程，自己重新装入，字都在")
    };
    bench.library_is(&portable.data(), &wanted)?;
    Ok(seen)
}

#[cfg(windows)]
fn browser_gone(bench: &Bench) -> Done<String> {
    let (portable, mut wanted) = bench.portable(BOOK)?;
    let place = pick(&wanted, 1)[0];
    let (app, mut page) = App::open_watched(&portable)?;
    app.put_cursor(&mut page, place, 5)?;
    characters(app.window, "内核前")?;
    page.wait_saved()?;
    splice(&mut wanted[place], 5, 0, "内核前");
    kill_all(&browsers(&app)?)?;
    pause(3000);
    bench.shot("浏览器主进程没了");
    let seen = window_after(desk::words(app.window));
    let clicks = shut(app)?;
    let (app, mut page, _) = open_editable(&portable)?;
    page_is(&mut page, &wanted)?;
    app.close()?;
    bench.library_is(&portable.data(), &wanted)?;
    Ok(format!(
        "结束以后{seen}；点 {clicks} 次关闭关掉了，重开字都在"
    ))
}

/// 浏览器主进程没了以后，读屏接口从窗口里看到了什么。
#[cfg(windows)]
fn window_after(words: Done<String>) -> String {
    match words {
        Ok(words) if words.contains("已保存") => "窗口还看得到字".into(),
        Ok(_) => "窗口是空白的".into(),
        Err(why) => format!("读不到窗口里的文字（{why}）"),
    }
}

fn service_gone(bench: &Bench) -> Done<String> {
    let (portable, mut wanted) = bench.portable(BOOK)?;
    let place = pick(&wanted, 1)[0];
    let folder = bench.dir.join("work").join("另存 中断");
    fs::create_dir_all(&folder).map_err(text)?;
    let file = folder.join("停下以后.txt");
    let _ = fs::remove_file(&file);
    let (mut app, mut page) = App::open_watched(&portable)?;
    app.put_cursor(&mut page, place, 5)?;
    let first = app.service();
    characters(app.window, "途中")?;
    app.kill_service()?;
    characters(app.window, "照打")?;
    wait("服务自动重新打开", 15, || {
        app.service().filter(|now| Some(*now) != first)
    })?;
    page.wait_saved()?;
    splice(&mut wanted[place], 5, 0, "途中照打");
    page_is(&mut page, &wanted)?;

    app.kill_service()?;
    page.wait_notice("后台服务接连中断", 15)?;
    page.wait_status("后台服务已停下", 5)?;
    app.click_button(&mut page, "把文字另存成文件")?;
    crate::trouble::choose(&app, &file, false)?;
    page.wait_status("已另存成文件", 5)?;
    let saved = fs::read_to_string(&file).map_err(text)?;
    if saved != wanted.join("\n") + "\n" {
        return Err("另存的文件和页面上的文字不同".into());
    }
    app.window.close();
    app.wait_gone()
        .map_err(|why| format!("字都存好了，应当直接关掉：{why}"))?;
    bench.library_is(&portable.data(), &wanted)?;
    Ok("途中结束照样能打，接上后只存一次；第二次停下，另存内容对，直接关掉了".into())
}

/// 新加的批注，或者卡片里的回复，写到一半点关闭，三个按钮各走一次。
fn half_written(bench: &Bench, reply: bool) -> Done<String> {
    let (portable, paragraphs) = bench.portable(BOOK)?;
    let label = if reply {
        "回复内容"
    } else {
        "批注内容"
    };
    let (mut app, mut page) = App::open_watched(&portable)?;
    begin_comment(&app, &mut page, pick(&paragraphs, 1)[0])?;
    if reply {
        type_into(&app, &mut page, "批注内容", "原批注")?;
        app.click_button(&mut page, "记下")?;
        click_when_there(&app, &mut page, "回复")?;
    }
    type_into(&app, &mut page, label, HALF)?;

    app.window.close();
    page.wait_notice(STAYING, 10)?;
    app.click_button(&mut page, "回去接着写")?;
    let focused = format!("document.activeElement?.getAttribute('aria-label') === '{label}'");
    wait("光标回到写到一半的那一条", 10, || {
        (page.eval(&focused).ok()? == true).then_some(())
    })?;

    app.window.close();
    page.wait_notice(STAYING, 10)?;
    app.click_button(&mut page, "先关，下次接着写")?;
    app.wait_gone()?;
    let (mut app, mut page, _) = open_editable(&portable)?;
    let written = format!("document.querySelector('input[aria-label=\"{label}\"]')?.value ?? ''");
    wait("重开以后写到一半的字还在", 15, || {
        (page.string(&written).ok()? == HALF).then_some(())
    })?;
    bench.shot(&format!("重开以后-{label}"));

    app.window.bring_forward()?;
    app.window.close();
    page.wait_notice(STAYING, 10)?;
    app.click_button(&mut page, "不要这些字，直接关")?;
    app.wait_gone()?;
    let (app, mut page, _) = open_editable(&portable)?;
    pause(3000);
    let left = page.string(&written)?;
    if !left.is_empty() {
        return Err(format!("说了不要，重开还有“{left}”"));
    }
    app.close()?;
    bench.library_is(&portable.data(), &paragraphs)?;
    Ok("先问；回去接着写落在原处；先关以后重开还在；不要以后重开没有了；稿件没有变".into())
}

#[cfg(target_os = "macos")]
fn quit_key(bench: &Bench) -> Done<String> {
    let (portable, paragraphs) = bench.portable(BOOK)?;
    let (mut app, mut page) = App::open_watched(&portable)?;
    begin_comment(&app, &mut page, pick(&paragraphs, 1)[0])?;
    type_into(&app, &mut page, "批注内容", HALF)?;
    desk::press(app.window, &[desk::Key::Main], desk::Key::Char('q'))?;
    page.wait_notice(STAYING, 10)?;
    app.click_button(&mut page, "不要这些字，直接关")?;
    app.wait_gone()?;
    bench.library_is(&portable.data(), &paragraphs)?;
    Ok("⌘Q 也先问".into())
}

/// 选中三个字，点开右栏的批注，开始加一条。
fn begin_comment(app: &App, page: &mut Page, place: usize) -> Done {
    app.put_cursor(page, place, 4)?;
    app.select_forward(page, 3)?;
    app.click_button(page, "批注")?;
    click_when_there(app, page, "加批注")
}

/// 点进这个框里打字。
fn type_into(app: &App, page: &mut Page, label: &str, words: &str) -> Done {
    let point = format!(
        "(() => {{ const one = document.querySelector('input[aria-label=\"{label}\"]');
           if (!one) return null; one.scrollIntoView({{ block: 'nearest' }});
           const box = one.getBoundingClientRect();
           return [box.left + box.width / 2, box.top + box.height / 2]; }})()"
    );
    wait(&format!("“{label}”的框"), 10, || {
        app.click_at(page, &point, desk::Button::Left).ok()
    })?;
    characters(app.window, words)?;
    recorded(page, words).map(drop)
}

/// 打完的字最多等这么久记下来。
const RECORD_S: u64 = 15;

/// 等到刚打的字有了着落：记进这台电脑上的草稿库，或者服务已经存好。返回是哪一样、等了多久。
///
/// 打完到这时候以前页面没了，字本来就保不住（`editor.ts` 的 `SKETCH_MS`，加上写盘的工夫），
/// 不能拿那一段来说丢字；用了多久写进报告，机器慢不慢一看就知道。
///
/// 还要看到这几个字在页面上已经打全：机器忙时按键到得晚，头一个字先存好了，也写着“已保存”。
fn recorded(page: &mut Page, words: &str) -> Done<String> {
    let begun = Instant::now();
    let quoted = serde_json::to_string(words).map_err(text)?;
    let look = format!(
        "new Promise((resolve, reject) => {{
           const log = window.ai7Driver.log;
           const since = log.slice(log.findLastIndex((one) => one.kind === 'beforeinput') + 1);
           // 字画出来了、状态还没有改的那一下也写着“已保存”，要看到它存过。
           const boxes = [...document.querySelectorAll('textarea, input')].map((one) => one.value);
           const lines = ai7Driver.paragraphs().map((one) => one.textContent);
           const whole = [...lines, ...boxes].some((one) => one.includes({quoted}));
           const saved = since.some((one) => one.status === '正在保存…') && since.at(-1).status === '已保存';
           const asked = indexedDB.open('ai7-drafts');
           // 库是软件建的。还没有就不替它建：建出个空的，软件就再也建不成了。
           asked.onupgradeneeded = () => asked.transaction.abort();
           asked.onerror = () => reject(asked.error);
           asked.onsuccess = () => {{
             const read = asked.result.transaction('drafts').objectStore('drafts').getAll();
             read.onsuccess = () => {{
               asked.result.close();
               const here = JSON.stringify(read.result).includes({quoted});
               resolve(!whole ? '' : here ? '记进这台电脑' : saved ? '服务存好' : '');
             }};
           }};
         }})"
    );
    let how = wait("", RECORD_S, || {
        page.string(&look).ok().filter(|how| !how.is_empty())
    })
    .map_err(|_| {
        format!(
            "“{words}”没有记下来：打完等了 {RECORD_S} 秒，这台电脑的草稿库里没有，服务也没有说存好"
        )
    })?;
    Ok(format!("打完 {} 毫秒{how}", begun.elapsed().as_millis()))
}

fn gone_while_closing(bench: &Bench) -> Done<String> {
    let (portable, mut wanted) = bench.portable(BOOK)?;
    let place = pick(&wanted, 1)[0];
    let (mut app, mut page) = App::open_watched(&portable)?;
    app.put_cursor(&mut page, place, 5)?;
    // 先找好，关闭一点下去就结束它。
    let pids = renderers(&app)?;
    characters(app.window, "关一")?;
    let kept = recorded(&mut page, "关一")?;
    app.window.close();
    if let Err(why) = kill_all(&pids) {
        return Err(format!("{UNVERIFIED}没赶上结束渲染进程：{why}"));
    }
    pause(1500);
    if !desk::alive(app.pid()) {
        return Err(format!(
            "{UNVERIFIED}页面答得太快，结束渲染进程时窗口已经关了"
        ));
    }
    back_again(&portable, &mut page)?;
    splice(&mut wanted[place], 5, 0, "关一");
    page_is(&mut page, &wanted)?;
    pause(5000);
    app.window.bring_forward()?;
    app.put_cursor(&mut page, place, 0)?;
    characters(app.window, "关二")?;
    pause(100);
    app.window.close();
    app.wait_gone()?;
    splice(&mut wanted[place], 0, 0, "关二");
    bench.library_is(&portable.data(), &wanted)?;
    Ok(format!(
        "{kept}，点关闭马上结束渲染进程，字都在；装好以后过 5 秒再点关闭，刚打的字先存上才关"
    ))
}

/// 渲染进程结束以后，等页面自己重新装好。
fn back_again(portable: &Portable, page: &mut Page) -> Done {
    pause(1500);
    // Windows 上原来的调试连接跟着旧进程没了，重新接。
    #[cfg(windows)]
    {
        *page = Page::open(&portable.browser())?;
    }
    #[cfg(target_os = "macos")]
    let _ = portable;
    wait("页面自己重新装好", 30, || {
        (page.eval(EDITABLE).ok()? == true).then_some(())
    })?;
    page.listen_again()
}

fn page_is(page: &mut Page, wanted: &[String]) -> Done {
    let found = page.paragraphs()?;
    match found.iter().zip(wanted).find(|(one, other)| one != other) {
        None if found.len() == wanted.len() => Ok(()),
        None => Err(format!(
            "页面上应当有 {} 段，实际 {} 段",
            wanted.len(),
            found.len()
        )),
        Some((found, wanted)) => Err(format!("页面上应当是“{wanted}”，实际是“{found}”")),
    }
}

/// 页面没了以后点关闭：头一次问页面没有回话，过了宽限再点一次。返回点了几次。
#[cfg(windows)]
fn shut(mut app: App) -> Done<u32> {
    app.still_there()?;
    let pid = app.pid();
    app.window.close();
    if wait("关掉", 8, || (!desk::alive(pid)).then_some(())).is_ok() {
        return Ok(1);
    }
    app.window.close();
    app.wait_gone()
        .map_err(|why| format!("点两次关闭还关不掉：{why}"))?;
    Ok(2)
}

fn kill_all(pids: &[u32]) -> Done {
    if pids.is_empty() {
        return Err("没有找到要结束的进程".into());
    }
    pids.iter().try_for_each(|&pid| desk::kill(pid))
}

/// 这个软件的渲染进程。
#[cfg(windows)]
fn renderers(app: &App) -> Done<Vec<u32>> {
    webview(app, true)
}

#[cfg(windows)]
fn browsers(app: &App) -> Done<Vec<u32>> {
    webview(app, false)
}

#[cfg(windows)]
fn webview(app: &App, renderer: bool) -> Done<Vec<u32>> {
    let done = hidden(Path::new("powershell"))
        .args(["-NoProfile", "-Command"])
        .arg(
            "Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | \
             ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }",
        )
        .output()
        .map_err(text)?;
    if !done.status.success() {
        return Err(format!("列不出进程：{done:?}"));
    }
    let ours: Vec<u32> = family(app.pid()).iter().map(|one| one.pid).collect();
    let listing = String::from_utf8_lossy(&done.stdout);
    Ok(pick_webview(&listing, &ours, renderer))
}

/// `listing` 一行一个“进程号 命令行”。渲染进程带 `--type=renderer`，主进程什么类型也不带。
#[cfg(any(windows, test))]
fn pick_webview(listing: &str, ours: &[u32], renderer: bool) -> Vec<u32> {
    listing
        .lines()
        .filter_map(|line| {
            let (pid, command) = line.trim().split_once(' ')?;
            let wanted = if renderer {
                command.contains("--type=renderer")
            } else {
                !command.contains("--type=")
            };
            let pid = pid.parse().ok()?;
            (wanted && ours.contains(&pid)).then_some(pid)
        })
        .collect()
}

/// Mac 上是“网页内容”进程。
#[cfg(target_os = "macos")]
fn renderers(app: &App) -> Done<Vec<u32>> {
    let all = family(app.pid());
    let content = all
        .iter()
        .filter(|one| one.name.contains("WebKit.WebContent"));
    Ok(content.map(|one| one.pid).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_own_webview_processes_are_picked() {
        let listing = "11 msedgewebview2.exe --embedded-browser-webview=1\r\n\
                       12 msedgewebview2.exe --type=renderer --lang=zh\r\n\
                       13 msedgewebview2.exe --type=gpu-process\r\n\
                       99 msedgewebview2.exe --type=renderer\r\n";
        let ours = [11, 12, 13];
        assert_eq!(pick_webview(listing, &ours, true), [12]);
        assert_eq!(pick_webview(listing, &ours, false), [11]);
    }

    #[cfg(windows)]
    #[test]
    fn software_that_crashed_was_not_closed_by_the_button() {
        let _alone = crate::desk::tests::alone();
        let why = shut(crate::app::tests::gone_app()).unwrap_err();
        assert!(why.contains("软件自己没了"), "{why}");
    }

    #[cfg(windows)]
    #[test]
    fn a_window_that_cannot_be_read_is_not_called_blank() {
        assert!(window_after(Ok("已保存".into())).contains("还看得到字"));
        assert!(window_after(Ok(String::new())).contains("空白"));
        let unread = window_after(Err("读不出来".into()));
        assert!(
            unread.contains("读不到") && !unread.contains("空白"),
            "{unread}"
        );
    }
}
