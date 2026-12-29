//! 各种窗口大小和放大倍数下操作长稿，以及快慢和内存。

use std::time::Instant;

use crate::{
    app::{App, Portable, check_cursor},
    bench::{Bench, UNVERIFIED, pick, splice},
    desk::{self, Button, Done, characters, family, keys, pause, wait, wheel},
    page::Page,
};

/// 868 段，33 万字。
const LONG: &str = "wujingzi-rulin-waishi";
const SHORT: &str = "sample1";

pub fn run(bench: &mut Bench) {
    #[cfg(windows)]
    scales(bench);
    #[cfg(target_os = "macos")]
    for (name, inside) in [
        ("1024×720", Some((1024, 720))),
        ("1440×900", Some((1440, 900))),
        ("占满屏幕", None),
    ] {
        // 屏幕的缩放是使用者自己的设置，不去改它。
        bench.check(2, &format!("长稿 {name}"), |bench| {
            long_book(bench, name, inside, desk::scale())
        });
    }

    bench.check_timed(2, "快慢和内存", |bench| {
        let (mut seen, mut memories) = (Vec::new(), Vec::new());
        for book in [SHORT, LONG] {
            let (portable, paragraphs) = bench.portable(book)?;
            let place = pick(&paragraphs, 1)[0];
            // 头一次打开要建浏览器缓存，第二次才是平常的样子。
            let first = time_to_open(&portable)?;
            let again = time_to_open(&portable)?;
            let mut fonts = Vec::new();
            for _ in 0..3 {
                let (app, mut page) = App::open_watched(&portable)?;
                #[cfg(windows)]
                page.load_again()?;
                fonts.push(fonts_ready(&mut page)?);
                app.close()?;
            }
            let (app, mut page) = App::open_watched(&portable)?;
            page.eval(MEASURE)?;
            app.put_cursor(&mut page, place, 5)?;
            let typing = measure(&app, &mut page, Kind::Typing)?;
            let pinyin = measure(&app, &mut page, Kind::Pinyin)?;
            page.wait_saved()?;
            let rolling = roll(&app, &mut page)?;
            let memory = desk::memory_mb(&family(app.pid()));
            memories.push(memory);
            let memory = said_memory(memory);
            // 同一个窗口、同样多的字，放在浏览器自带的文本框里，拿来比。
            page.eval("ai7Measure.box()")?;
            pause(500);
            app.click_at(&mut page, "[400, 300]", Button::Left)?;
            pause(300);
            let plain = measure(&app, &mut page, Kind::Typing)?;
            let plain_pinyin = measure(&app, &mut page, Kind::Pinyin)?;
            seen.push(format!(
                "{} 段 {} 字：头一次打开 {first} 毫秒、再打开 {again} 毫秒；从页面开始算，三次分别是{}；按键到画出 {typing}（文本框 {plain}）；组字 {pinyin}（文本框 {plain_pinyin}）；滚轮每帧 {rolling}；内存 {memory}",
                paragraphs.len(),
                paragraphs.iter().map(|one| one.chars().count()).sum::<usize>(),
                fonts.join("、"),
            ));
            drop(app);
        }
        all_read(&memories, seen.join("。"))
    });
}

fn said_memory(memory: Option<u64>) -> String {
    memory.map_or("没读到".into(), |all| format!("{all} MB"))
}

/// 这一项里有内存数。有一次没读到，这一项就是没能验证，量到的别的数照样写出来。
fn all_read(memories: &[Option<u64>], said: String) -> Done<String> {
    if memories.iter().all(Option::is_some) {
        return Ok(said);
    }
    Err(format!("{UNVERIFIED}内存有没读到的。{said}"))
}

#[cfg(windows)]
fn scales(bench: &mut Bench) {
    for (name, inside, scale) in [
        ("1024×720", Some((1024, 720)), 100),
        ("1440×900", Some((1440, 900)), 100),
        ("1920×1080 满屏", None, 100),
        ("1920×1080 放大到 125%", None, 125),
        ("1920×1080 放大到 150%", None, 150),
    ] {
        bench.check(2, &format!("长稿 {name}"), |bench| {
            let before = desk::set_scale(scale)?;
            let done = long_book(bench, name, inside, scale);
            desk::set_scale(before)?;
            done
        });
    }

    bench.check(2, "开着的时候改屏幕缩放", |bench| {
        let (portable, mut wanted) = bench.portable(LONG)?;
        let place = pick(&wanted, 1)[0];
        let (app, mut page) = App::open_watched(&portable)?;
        app.put_cursor(&mut page, place, 5)?;
        characters(app.window, "改前")?;
        let before = desk::set_scale(150)?;
        let done = (|| {
            fits_screen(&app)?;
            is_whole(&mut page, 150)?;
            characters(app.window, "改后")?;
            page.wait_saved()?;
            bench.shot("改了缩放");
            check_cursor(&mut page, (place, 9), (place, 9))
        })();
        desk::set_scale(before)?;
        done?;
        is_whole(&mut page, before)?;
        app.close()?;
        splice(&mut wanted[place], 5, 0, "改前改后");
        bench.library_is(&portable.data(), &wanted)?;
        Ok("100% → 150% → 100%，窗口都在屏幕里，光标没有动，前后打的字都存上".into())
    });
}

/// 桌面只有 1024×768 的机器上，窗口也要整个看得见。
#[cfg(windows)]
pub fn small(bench: &mut Bench) {
    bench.check(2, "桌面只有 1024×768", |bench| {
        long_book(bench, "1024×768 桌面", None, 100)
    });
}

fn long_book(bench: &Bench, name: &str, inside: Option<(i32, i32)>, scale: u32) -> Done<String> {
    let (portable, mut wanted) = bench.portable(LONG)?;
    let places = pick(&wanted, 2);
    let (app, mut page) = App::open_watched(&portable)?;
    fits_screen(&app)?;
    let to = app.window;
    match inside {
        Some((width, height)) => to.resize_inside(width, height)?,
        None => to.fill()?,
    }
    is_whole(&mut page, scale)?;
    let size = page.string("`${innerWidth}×${innerHeight}`")?;

    // 点得准、打得进。
    app.put_cursor(&mut page, places[0], 5)?;
    characters(to, "长稿")?;
    splice(&mut wanted[places[0]], 5, 0, "长稿");
    page.wait_saved()?;
    bench.shot(&format!("长稿-{name}"));

    // 离开再回来：光标、滚到哪里都不变。
    let before = page.number("scrollY")?;
    to.minimize()?;
    to.bring_forward()?;
    pause(500);
    check_cursor(&mut page, (places[0], 7), (places[0], 7))?;
    if page.number("scrollY")? != before {
        return Err("最小化再回来，滚动的位置变了".into());
    }
    characters(to, "回")?;
    splice(&mut wanted[places[0]], 7, 0, "回");

    // 翻到最后、最前，再滚轮往下读。
    desk::to_end(to)?;
    let last = wanted.len() - 1;
    let end = (last, wanted[last].encode_utf16().count());
    check_cursor(&mut page, end, end)?;
    let shown = "(() => { const last = ai7Driver.paragraphs().at(-1).getBoundingClientRect(); return last.top >= 0 && last.bottom < innerHeight + 10; })()";
    wait("最后一段滚到眼前", 5, || {
        (page.eval(shown).ok()? == true).then_some(())
    })?;
    desk::to_start(to)?;
    wait("滚到最前", 5, || {
        (page.number("scrollY").ok()? < 200.0).then_some(())
    })?;
    let area = to.inside();
    let (x, y) = ((area.left + area.right) / 2, (area.top + area.bottom) / 2);
    for _ in 0..15 {
        wheel(to, x, y, -1)?;
    }
    pause(1000);
    if page.number("scrollY")? < 500.0 {
        return Err("滚轮滚不动稿件".into());
    }

    // 改窗口大小，正在读的那一行要留在原处。
    page.eval("window.ai7Line = ai7Driver.reading()")?;
    if inside.is_none() {
        to.unfill()?;
    }
    // 不能小过软件定的最小尺寸，屏幕大的机器上是 1024×720。
    let (width, height) = if cfg!(windows) {
        (1030, 640)
    } else {
        (1030, 730)
    };
    let units = |size: i32| (f64::from(size) * desk::screen_units(f64::from(scale) / 100.0)) as i32;
    to.resize_inside(units(width), units(height))?;
    pause(700);
    let moved = page.number("ai7Driver.lineMoved(ai7Line)")?.round();
    fits(&mut page)?;
    app.close()?;
    bench.library_is(&portable.data(), &wanted)?;
    Ok(format!(
        "页面 {size}，没有横向溢出，状态栏看得见；最小化再回来位置不变；改窗口大小后，正在读的那一行移动了 {moved} 像素（一行 34 像素）"
    ))
}

/// 窗口没有伸到屏幕外面或者任务栏底下。
fn fits_screen(app: &App) -> Done {
    let slack = app.window.hidden_frame();
    let (window, room) = (app.window.rect(), desk::work_area());
    if window.left < room.left - slack
        || window.top < room.top - slack
        || window.right > room.right + slack
        || window.bottom > room.bottom + slack
    {
        return Err(format!("窗口 {window:?} 超出了屏幕能用的 {room:?}"));
    }
    Ok(())
}

fn is_whole(page: &mut Page, scale: u32) -> Done {
    let ratio = f64::from(scale) / 100.0;
    wait(&format!("页面放大到 {ratio}"), 5, || {
        (page.number("devicePixelRatio").ok()? == ratio).then_some(())
    })?;
    fits(page)
}

/// 没有横向溢出，状态栏在看得见的地方。
fn fits(page: &mut Page) -> Done {
    let whole = page.eval(
        "(() => { const root = document.documentElement;
           const status = document.querySelector('[role=status]').getBoundingClientRect();
           return root.scrollWidth <= root.clientWidth && status.top >= 0 && status.right <= innerWidth; })()",
    )?;
    if whole != true {
        return Err("页面横向溢出，或者状态栏看不见".into());
    }
    Ok(())
}

/// 稿件和正文字体谁先好。字体后到，稿件就要重排一次。
fn fonts_ready(page: &mut Page) -> Done<String> {
    let moved = wait("正文字体装好", 15, || {
        page.number("ai7Driver.opened.moved").ok()
    })?;
    if page.eval("ai7Driver.opened.early")? != true {
        return Ok("（接上时稿件已经出来，没赶上看）".into());
    }
    let text = page.number("ai7Driver.opened.text")?;
    let font = page.number("ai7Driver.opened.font")?;
    Ok(format!(
        "稿件 {text:.0} 毫秒出来、字体 {font:.0} 毫秒装好、末尾移动 {moved:.0} 像素"
    ))
}

/// 从启动程序到状态变成“已保存”，不接调试口，用读屏接口看。
fn time_to_open(portable: &Portable) -> Done<u128> {
    let begun = Instant::now();
    let app = App::open(&portable.program, &portable.env())?;
    wait("状态“已保存”", 30, || {
        desk::words(app.window)
            .ok()?
            .contains("已保存")
            .then_some(())
    })?;
    let taken = begun.elapsed().as_millis();
    app.close()?;
    Ok(taken)
}

enum Kind {
    Typing,
    Pinyin,
}

/// 从系统收到按键，到这一帧画完，用了几毫秒：中位数和第 95 百分位。
fn measure(app: &App, page: &mut Page, kind: Kind) -> Done<String> {
    page.eval("ai7Measure.start()")?;
    match kind {
        Kind::Typing => {
            for _ in 0..60 {
                characters(app.window, "字")?;
                pause(60);
            }
        }
        Kind::Pinyin => {
            desk::pinyin()?;
            for _ in 0..10 {
                keys(app.window, "nihao ", 70)?;
                pause(80);
            }
            desk::latin()?;
        }
    }
    pause(200);
    page.string("ai7Measure.summary()")
}

fn roll(app: &App, page: &mut Page) -> Done<String> {
    let area = app.window.inside();
    let (x, y) = ((area.left + area.right) / 2, (area.top + area.bottom) / 2);
    page.eval("ai7Measure.frames()")?;
    for _ in 0..40 {
        wheel(app.window, x, y, -1)?;
    }
    page.string("ai7Measure.summary()")
}

pub const MEASURE: &str = r"(() => {
  let taken = [];
  let frames = false;
  window.addEventListener('input', (event) => {
    const pressed = event.timeStamp;
    const list = taken;
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => list.push(performance.now() - pressed);
      channel.port2.postMessage(0);
    });
  }, true);
  window.ai7Measure = {
    start() { taken = []; frames = false; },
    count() { return taken.length; },
    p95() {
      const sorted = taken.toSorted((a, b) => a - b);
      return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? null;
    },
    frames() {
      const list = taken = []; frames = true;
      let last;
      const next = (now) => { if (last) list.push(now - last); last = now;
        if (frames && taken === list) requestAnimationFrame(next); };
      requestAnimationFrame(next);
    },
    summary() {
      frames = false;
      const sorted = taken.toSorted((a, b) => a - b);
      const at = (part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))].toFixed(1);
      return `中位 ${at(0.5)}、95% ${at(0.95)}、最长 ${at(1)} 毫秒（${sorted.length} 次）`;
    },
    box() {
      const box = document.createElement('textarea');
      box.value = [...document.querySelectorAll('.ai7-editor p')].map((one) => one.textContent).join('\n');
      box.style.cssText = 'position:fixed;inset:0;z-index:9;font:18px/1.9 serif;';
      document.body.append(box);
    },
  };
})()";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speed_and_memory_are_not_verified_without_the_memory() {
        let said = || "内存 没读到".to_owned();
        assert_eq!(all_read(&[Some(300), Some(500)], said()), Ok(said()));
        for memories in [[Some(300), None], [None, Some(500)], [None, None]] {
            let why = all_read(&memories, said()).unwrap_err();
            assert!(
                why.starts_with(UNVERIFIED) && why.ends_with(&said()),
                "{why}"
            );
        }
    }
}
