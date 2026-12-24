//! 真实拼音：发物理键码，由系统自带的微软拼音组字。不发合成的组字事件。

use serde_json::Value;
use windows::Win32::UI::Input::KeyboardAndMouse::*;

use crate::{
    app::App,
    bench::{Bench, pick, splice},
    desk::{Done, characters, copy, keys, pause, press, wait},
    page::Page,
};

const BOOK: &str = "luxun-nahan";
const PENDING: &str = "有改动，马上保存…";

pub fn run(bench: &mut Bench) {
    bench.check(
        1,
        "真实拼音三次冷启动：提交、取消、选词、保存确认到达",
        |bench| {
            let (portable, mut wanted) = bench.portable(BOOK)?;
            let places = pick(&wanted, 5);
            let mut seen = Vec::new();
            for round in 1..=3 {
                let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
                let to = app.window;

                // 前面刚打的字正在存，就开始组字；存好的确认要在组字当中到。
                app.put_cursor(&mut page, places[0], 5)?;
                page.events()?;
                characters(to, "先")?;
                compose(&app, &mut page, "nihao")?;
                // 前面的存好了，手头还有没组完的：状态会是这一句。
                page.wait_status(PENDING, 5)?;
                // 组字没有结束，等得再久也不能把拼音存进去。
                pause(1200);
                if !composing(&mut page)? {
                    return Err("保存确认到达以后，组字被打断了".into());
                }
                if round == 1 {
                    bench.shot("组字当中");
                }
                press(to, &[], VK_SPACE)?;
                splice(&mut wanted[places[0]], 5, 0, "先你好");
                page_is(&mut page, &wanted)?;
                page.wait_saved()?;
                let events = page.events()?;
                seen.push(describe(&events)?);

                // 取消。
                compose(&app, &mut page, "beijing")?;
                press(to, &[], VK_ESCAPE)?;
                wait_not_composing(&mut page)?;
                page_is(&mut page, &wanted)?;

                // 按数字选第二个词，选到什么由输入法定。
                app.put_cursor(&mut page, places[1], 4)?;
                compose(&app, &mut page, "shi")?;
                keys(to, "2", 30)?;
                wait_not_composing(&mut page)?;
                let chosen: String = page.paragraph(places[1])?.chars().skip(4).take(1).collect();
                if chosen.is_ascii() {
                    return Err(format!("选词得到的不是汉字：“{chosen}”"));
                }
                splice(&mut wanted[places[1]], 4, 0, &chosen);
                page_is(&mut page, &wanted)?;

                // 按回车把拼音原样留下。不能当成要分段。
                app.put_cursor(&mut page, places[1], 1)?;
                compose(&app, &mut page, "pdf")?;
                press(to, &[], VK_RETURN)?;
                wait_not_composing(&mut page)?;
                splice(&mut wanted[places[1]], 1, 0, "pdf");
                page_is(&mut page, &wanted)?;
                if let notice @ 1.. = page.notice()?.len() {
                    return Err(format!("不该有提示，却有 {notice} 字节的提示"));
                }

                // 一模一样的字夹在中间，组出来的还是一样的字，位置不能错。
                app.put_cursor(&mut page, places[2], 0)?;
                copy("重复重复重复")?;
                press(to, &[VK_CONTROL], VK_V)?;
                page.wait_saved()?;
                app.put_cursor(&mut page, places[2], 4)?;
                compose(&app, &mut page, "chongfu")?;
                press(to, &[], VK_SPACE)?;
                splice(&mut wanted[places[2]], 0, 0, "重复重复重复重复");
                page_is(&mut page, &wanted)?;
                crate::app::check_cursor(&mut page, (places[2], 6), (places[2], 6))?;

                // 选中几个字，用拼音替换。
                app.put_cursor(&mut page, places[3], 2)?;
                app.select_forward(&mut page, 3)?;
                compose(&app, &mut page, "women")?;
                press(to, &[], VK_SPACE)?;
                splice(&mut wanted[places[3]], 2, 3, "我们");
                page_is(&mut page, &wanted)?;

                // 中文标点：引号自动成对。
                app.put_cursor(&mut page, places[4], 3)?;
                press(to, &[VK_SHIFT], VK_OEM_7)?;
                press(to, &[VK_SHIFT], VK_OEM_7)?;
                pause(200);
                splice(&mut wanted[places[4]], 3, 0, "“”");
                page_is(&mut page, &wanted)?;

                page.wait_saved()?;
                app.close()?;
                bench
                    .library_is(&portable.data(), &wanted)
                    .map_err(|why| format!("第 {round} 次：{why}"))?;
            }
            Ok(format!(
                "三次的页面和库逐段相同。第一段组字的事件：{}",
                seen.join("；")
            ))
        },
    );

    bench.check(
        1,
        "组字当中服务断开又接上，不丢不重",
        |bench| {
            let (portable, mut wanted) = bench.portable(BOOK)?;
            let place = pick(&wanted, 1)[0];
            let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
            app.put_cursor(&mut page, place, 5)?;
            characters(app.window, "断前")?;
            compose(&app, &mut page, "nihao")?;
            let old = app.service();
            app.kill_service()?;
            wait("服务自动重新打开", 15, || {
                app.service().filter(|now| Some(*now) != old)
            })?;
            page.wait_status(PENDING, 10)?;
            if !composing(&mut page)? {
                return Err("服务断开把组字打断了".into());
            }
            press(app.window, &[], VK_SPACE)?;
            splice(&mut wanted[place], 5, 0, "断前你好");
            page_is(&mut page, &wanted)?;
            page.wait_saved()?;
            app.close()?;
            bench.library_is(&portable.data(), &wanted)?;
            Ok("服务断开、自动重开之后组字还在，提交后只存了一次".into())
        },
    );

    bench.check(1, "组字当中直接关窗口", |bench| {
        let (portable, mut wanted) = bench.portable(BOOK)?;
        let place = pick(&wanted, 1)[0];
        let (app, mut page) = App::open_watched(&portable.program, &portable.browser())?;
        app.put_cursor(&mut page, place, 5)?;
        characters(app.window, "关前")?;
        compose(&app, &mut page, "nihao")?;
        app.close()?;
        let found = crate::library::read(&bench.service(), &portable.data())?;
        let before = wanted[place].clone();
        splice(&mut wanted[place], 5, 0, "关前");
        let kept: String = found[place]
            .chars()
            .skip(7)
            .take(found[place].chars().count() - before.chars().count() - 2)
            .collect();
        splice(&mut wanted[place], 7, 0, &kept);
        if found != wanted {
            return Err(format!("存下来的不对：“{}”", found[place]));
        }
        Ok(format!(
            "组字前打的“关前”存上了；没提交的拼音留下的是“{kept}”"
        ))
    });
}

/// 敲拼音，并核对输入法真的开始组字了。
pub fn compose(app: &App, page: &mut Page, pinyin: &str) -> Done {
    let (first, rest) = pinyin.split_at(1);
    keys(app.window, first, 0)?;
    wait("输入法开始组字", 3, || {
        composing(page).ok()?.then_some(())
    })
    .map_err(|why| format!("{why}（测试机的输入法可能是英文状态）"))?;
    keys(app.window, rest, 90)?;
    pause(250);
    Ok(())
}

fn composing(page: &mut Page) -> Done<bool> {
    Ok(page.eval("ai7Driver.composing()")? == true)
}

fn wait_not_composing(page: &mut Page) -> Done {
    wait("组字结束", 3, || (!composing(page).ok()?).then_some(()))?;
    // 组字刚结束时，最后一次改动还要过一小会儿才到。
    pause(120);
    Ok(())
}

fn page_is(page: &mut Page, wanted: &[String]) -> Done {
    wait_not_composing(page)?;
    let found = page.paragraphs()?;
    match found.iter().zip(wanted).find(|(one, other)| one != other) {
        None if found.len() == wanted.len() => Ok(()),
        None => Err("页面上的段数不对".into()),
        Some((found, wanted)) => Err(format!("页面上应当是“{wanted}”，实际是“{found}”")),
    }
}

/// 一次组字收到了什么，顺带核对每一个事件都是系统发来的，保存确认确实在组字当中到。
fn describe(events: &[Value]) -> Done<String> {
    let count = |kind: &str| events.iter().filter(|one| one["kind"] == kind).count();
    let at = |kind: &str| events.iter().position(|one| one["kind"] == kind);
    // 这个内核把 `compositionend` 一律标成不是系统发的，页面和编辑器里都没有人发它。
    let fake = |one: &&Value| one["real"] == false && one["kind"] != "compositionend";
    if let Some(fake) = events.iter().find(fake) {
        return Err(format!("有一个事件不是系统发来的：{fake}"));
    }
    let (Some(start), Some(end)) = (at("compositionstart"), at("compositionend")) else {
        return Err("没有收到组字事件".into());
    };
    let statuses: Vec<_> = events[start..end]
        .iter()
        .filter(|one| one["kind"] == "status")
        .map(|one| one["status"].as_str().unwrap_or_default())
        .collect();
    let saved = statuses
        .windows(2)
        .any(|pair| pair == ["正在保存…", PENDING]);
    if !saved {
        return Err(format!(
            "保存确认没有在组字当中到，这一次不算数：{statuses:?}"
        ));
    }
    Ok(format!(
        "开始 {}、更新 {}、结束 {}（“{}”），组字当中收到保存确认",
        count("compositionstart"),
        count("compositionupdate"),
        count("compositionend"),
        events[end]["data"].as_str().unwrap_or_default()
    ))
}
