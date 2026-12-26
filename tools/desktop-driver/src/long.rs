//! 长稿：按键、内存、打开、位置，照 `docs/0.9/trials/r2-long-manuscript.md` 末尾的清单量。
//!
//! 合成稿由 `run.py` 现造、拷过来，名字见 `suite_r2.py`。这里只量、只和预算比，不下结论。

use std::time::Instant;

use crate::{
    app::{App, Portable},
    bench::Bench,
    desk::{self, Done, characters, family, pause, wait, wheel},
    layout::MEASURE,
    library,
    page::Page,
};

const LONG_SMALL: &str = "synthetic-long-100000";
const LONG_BIG: &str = "synthetic-long-1000000";
const SHORT_SMALL: &str = "synthetic-short-100000";
const SHORT_BIG: &str = "synthetic-short-1000000";
/// 换书时另外开的三本公版样书。
const OTHERS: [&str; 3] = ["sample1", "luxun-nahan", "wujingzi-rulin-waishi"];

/// 稿件出来了，而且能改。
pub const EDITABLE: &str = "!!document.querySelector('.ai7-editor p') \
    && document.querySelector('[role=status]')?.textContent === '已保存'";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    Start,
    Middle,
    End,
}

const ALL: [Place; 3] = [Place::Start, Place::Middle, Place::End];

impl Place {
    fn name(self) -> &'static str {
        match self {
            Self::Start => "开头",
            Self::Middle => "中间",
            Self::End => "末尾",
        }
    }

    /// 在哪一段打字。最后一段可能只有几个字，用倒数第二段。
    fn paragraph(self, count: usize) -> usize {
        match self {
            Self::Start => 0,
            Self::Middle => count / 2,
            Self::End => count.saturating_sub(2),
        }
    }
}

/// 按键到画出的预算，毫秒。
fn budget(windows: bool) -> f64 {
    if windows { 12.0 } else { 16.7 }
}

/// R2 实测时超了预算的格子，都在 100 万字短段稿上。单列，不和别的混在一起。
fn over(windows: bool) -> &'static [Place] {
    if windows {
        &[Place::Start]
    } else {
        &[Place::Start, Place::Middle]
    }
}

fn within(windows: bool) -> Vec<Place> {
    let over = over(windows);
    ALL.into_iter().filter(|one| !over.contains(one)).collect()
}

/// 每一处取最差的一轮和预算比。说的话里每一轮的数都在。
fn judge(cells: &[(Place, Vec<f64>)], budget: f64) -> Done<String> {
    let mut over = false;
    let said: Vec<_> = cells
        .iter()
        .map(|(place, rounds)| {
            let worst = rounds.iter().copied().fold(f64::NAN, f64::max);
            // 一轮也没有量成，不能当成没超。
            over |= rounds.is_empty() || worst.is_nan() || worst > budget;
            let rounds: Vec<_> = rounds.iter().map(|one| format!("{one:.1}")).collect();
            format!(
                "{} 95% {} 毫秒，最差 {worst:.1}",
                place.name(),
                rounds.join("、")
            )
        })
        .collect();
    let said = format!("{}（预算 {budget} 毫秒）", said.join("；"));
    if over { Err(said) } else { Ok(said) }
}

/// 打开到能编辑不超过 1 秒；100 万字比 10 万字多用不超过 0.3 秒。
fn judge_opening(small: f64, big: f64) -> bool {
    small <= 1000.0 && big <= 1000.0 && big - small <= 300.0
}

/// 换到第四本时应当回落。
fn judge_memory(three: u64, four: u64) -> bool {
    four < three
}

pub fn run(bench: &mut Bench) {
    let windows = cfg!(windows);
    bench.check(1, "按键：长段 100 万字", |bench| {
        judge(&typed(bench, LONG_BIG, &ALL)?, budget(windows))
    });
    bench.check(
        1,
        "按键：短段 100 万字中预算内的几格",
        |bench| judge(&typed(bench, SHORT_BIG, &within(windows))?, budget(windows)),
    );
    bench.check(1, "超预算格子：短段 100 万字开头", |bench| {
        judge(&typed(bench, SHORT_BIG, &[Place::Start])?, budget(windows))
    });
    if over(windows).contains(&Place::Middle) {
        bench.check(1, "超预算格子：短段 100 万字中间", |bench| {
            judge(&typed(bench, SHORT_BIG, &[Place::Middle])?, budget(windows))
        });
    }
    bench.check(1, "内存：打开、打字滚动、换书", memory);
    bench.check(1, "打开：10 万字和 100 万字，头一次和再打开", opening);
    bench.check(1, "位置：100 万字稿末尾，重开还是那一行", position);
}

/// 在这几处各按 60 下，三轮。返回每一处每一轮的 95%。
fn typed(bench: &Bench, book: &str, places: &[Place]) -> Done<Vec<(Place, Vec<f64>)>> {
    let (portable, paragraphs) = bench.portable(book)?;
    let mut found: Vec<_> = places.iter().map(|&place| (place, Vec::new())).collect();
    for _ in 0..3 {
        let (app, mut page) = App::open_watched(&portable)?;
        page.eval(MEASURE)?;
        for (place, rounds) in &mut found {
            app.put_cursor(&mut page, place.paragraph(paragraphs.len()), 5)?;
            page.eval("ai7Measure.start()")?;
            for _ in 0..60 {
                characters(app.window, "字")?;
                pause(60);
            }
            pause(200);
            rounds.push(page.number("ai7Measure.p95()")?);
        }
        page.wait_saved()?;
        app.close()?;
    }
    Ok(found)
}

/// 打开软件直到能编辑，返回用了几毫秒。
pub fn open_editable(portable: &Portable) -> Done<(App, Page, f64)> {
    let begun = Instant::now();
    let (app, mut page) = App::open_page(portable, "")?;
    wait("稿件能编辑", 90, || {
        (page.eval(EDITABLE).ok()? == true).then_some(())
    })?;
    let taken = begun.elapsed().as_secs_f64() * 1000.0;
    page.listen_again()?;
    app.window.bring_forward()?;
    Ok((app, page, taken))
}

/// 服务已经在跑，页面重新打开到能编辑，页面自己数的毫秒。开窗口和启动服务不随字数变。
fn page_open(page: &mut Page) -> Done<f64> {
    let before = page.number("performance.timeOrigin")?;
    page.eval("setTimeout(() => location.reload(), 0)")?;
    let shown =
        format!("performance.timeOrigin !== {before} && {EDITABLE} ? performance.now() : null");
    let taken = wait("页面重新打开到能编辑", 90, || {
        page.number(&shown).ok()
    })?;
    page.listen_again()?;
    Ok(taken)
}

fn opening(bench: &Bench) -> Done<String> {
    let mut seen = Vec::new();
    let mut within = true;
    for (shape, books) in [
        ("长段", [LONG_SMALL, LONG_BIG]),
        ("短段", [SHORT_SMALL, SHORT_BIG]),
    ] {
        let mut taken = Vec::new();
        for book in books {
            let (portable, _) = bench.portable(book)?;
            let mut twice = Vec::new();
            // 头一次打开要建浏览器缓存，第二次才是平常的样子。
            for _ in 0..2 {
                let (app, mut page, launch) = open_editable(&portable)?;
                twice.push((launch, page_open(&mut page)?));
                app.close()?;
            }
            taken.push(twice);
        }
        for (nth, name) in ["头一次", "再打开"].into_iter().enumerate() {
            let (small, big) = (taken[0][nth], taken[1][nth]);
            within &= judge_opening(small.1, big.1);
            seen.push(format!(
                "{shape}{name}：页面打开 10 万字 {:.0}、100 万字 {:.0} 毫秒，差 {:.0}；从启动算 {:.0}、{:.0} 毫秒",
                small.1,
                big.1,
                big.1 - small.1,
                small.0,
                big.0
            ));
        }
    }
    let said = seen.join("。");
    if within { Ok(said) } else { Err(said) }
}

fn position(bench: &Bench) -> Done<String> {
    let mut seen = Vec::new();
    for (shape, book) in [("长段", LONG_BIG), ("短段", SHORT_BIG)] {
        let (portable, _) = bench.portable(book)?;
        let (app, mut page) = App::open_watched(&portable)?;
        desk::to_end(app.window)?;
        pause(1500);
        let before = reading(&mut page)?;
        app.close()?;
        let (app, mut page, _) = open_editable(&portable)?;
        pause(1000);
        let after = reading(&mut page)?;
        pause(1000);
        let later = reading(&mut page)?;
        bench.shot(&format!("重开以后-{shape}"));
        app.close()?;
        if !same_line(before, after) || !same_line(after, later) {
            return Err(format!(
                "{shape}：关掉前读着（段，字，高）{before:?}，重开是 {after:?}，一秒后 {later:?}"
            ));
        }
        seen.push(format!("{shape}第 {} 段第 {} 个字", before.0 + 1, before.1));
    }
    Ok(format!(
        "重开后还是原来那一行，过一秒也不跳：{}",
        seen.join("；")
    ))
}

/// 正在读的那一行：第几段、第几个字、离窗口上边多高。
fn reading(page: &mut Page) -> Done<(u64, u64, f64)> {
    let found = page.eval("ai7Driver.reading()")?;
    match (
        found["index"].as_u64(),
        found["offset"].as_u64(),
        found["top"].as_f64(),
    ) {
        (Some(index), Some(offset), Some(top)) => Ok((index, offset, top)),
        _ => Err(format!("看不出读到哪里：{found}")),
    }
}

fn same_line(one: (u64, u64, f64), other: (u64, u64, f64)) -> bool {
    (one.0, one.1) == (other.0, other.1) && (one.2 - other.2).abs() <= 2.0
}

fn memory(bench: &Bench) -> Done<String> {
    let (portable, _) = bench.portable(LONG_BIG)?;
    let others = OTHERS.map(|name| bench.book(name));
    library::add(&bench.service(), &portable.data(), &others)?;
    let (app, mut page, _) = open_editable(&portable)?;
    let used = |app: &App| {
        pause(5000);
        desk::memory_mb(&family(app.pid()))
    };

    open_book(&app, &mut page, LONG_BIG)?;
    let opened = used(&app);
    app.put_cursor(&mut page, 100, 5)?;
    for _ in 0..30 {
        characters(app.window, "字")?;
        pause(60);
    }
    let area = app.window.inside();
    let (x, y) = ((area.left + area.right) / 2, (area.top + area.bottom) / 2);
    for _ in 0..40 {
        wheel(app.window, x, y, -1)?;
    }
    page.wait_saved()?;
    let worked = used(&app);
    // 换着三本看，长稿放在最久没用的位置上。
    for book in [OTHERS[0], OTHERS[1], OTHERS[0], OTHERS[1]] {
        open_book(&app, &mut page, book)?;
    }
    let three = used(&app);
    open_book(&app, &mut page, OTHERS[2])?;
    let four = used(&app);
    app.close()?;
    let said = format!(
        "整组进程：长稿刚打开 {opened} MB，打过字滚过 {worked} MB，再开两本换来换去 {three} MB，换到第四本 {four} MB。预算怎么定要问 Owner"
    );
    if judge_memory(three, four) {
        Ok(said)
    } else {
        Err(format!("换到第四本没有回落。{said}"))
    }
}

/// 去书库点开这本。书名就是合成稿的文件名。
fn open_book(app: &App, page: &mut Page, title: &str) -> Done {
    app.click_button(page, "书库")?;
    wait("书库里的这本", 30, || {
        app.click_button(page, title).ok()
    })?;
    let shown =
        format!("document.querySelector('.ai7-bar h1')?.textContent === '{title}' && {EDITABLE}");
    wait("换过去、能编辑", 90, || {
        (page.eval(&shown).ok()? == true).then_some(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_three_cells_over_budget_are_listed_apart() {
        assert_eq!(over(true), [Place::Start]);
        assert_eq!(over(false), [Place::Start, Place::Middle]);
        assert_eq!(over(true).len() + over(false).len(), 3);
        assert_eq!(within(true), [Place::Middle, Place::End]);
        assert_eq!(within(false), [Place::End]);
        assert_eq!((budget(true), budget(false)), (12.0, 16.7));
    }

    #[test]
    fn the_worst_round_is_held_to_the_budget() {
        let cells = |worst| vec![(Place::Start, vec![3.0, worst, 4.0])];
        assert!(judge(&cells(12.0), 12.0).unwrap().contains("最差 12.0"));
        assert!(judge(&cells(12.1), 12.0).is_err());
        assert!(judge(&[(Place::End, Vec::new())], 12.0).is_err());
        // 一处超了，别的处的数也要在。
        let both = [(Place::Start, vec![13.0]), (Place::End, vec![2.0])];
        assert!(judge(&both, 12.0).unwrap_err().contains("末尾"));
    }

    #[test]
    fn typing_places_stay_inside_the_book() {
        assert_eq!(ALL.map(|one| one.paragraph(2641)), [0, 1320, 2639]);
    }

    #[test]
    fn opening_and_memory_criteria() {
        assert!(judge_opening(700.0, 1000.0));
        assert!(!judge_opening(699.0, 1000.0));
        assert!(!judge_opening(900.0, 1001.0));
        assert!(judge_memory(300, 299));
        assert!(!judge_memory(300, 300));
        assert!(same_line((1, 2, 100.0), (1, 2, 102.0)));
        assert!(!same_line((1, 2, 100.0), (1, 3, 100.0)));
        assert!(!same_line((1, 2, 100.0), (1, 2, 103.0)));
    }
}
