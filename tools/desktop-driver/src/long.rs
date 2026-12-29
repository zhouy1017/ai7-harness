//! 长稿：按键、内存、打开、位置，照 `docs/0.9/trials/r2-long-manuscript.md` 末尾的清单量。
//!
//! 合成稿由 `run.py` 现造、拷过来，名字见 `suite_r2.py`。这里只量、只和预算比，不下结论。

use std::time::Instant;

use serde_json::Value;

use crate::{
    app::{App, Portable, check_cursor},
    bench::{Bench, UNVERIFIED},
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

impl Place {
    const ALL: [Self; 3] = [Self::Start, Self::Middle, Self::End];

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

/// 预算只写在 `tools/perf/budgets.json` 一处。长稿用里面 `long.` 开头的那几项。
const BUDGETS: &str = include_str!("../../perf/budgets.json");

fn limit(windows: bool, name: &str) -> f64 {
    let all: Value = serde_json::from_str(BUDGETS).expect("budgets.json 读不懂");
    let platform = if windows { "windows" } else { "mac" };
    all[platform]["limits"][name]["limit"]
        .as_f64()
        .unwrap_or_else(|| panic!("budgets.json 里没有 {platform} 的 {name}"))
}

/// 按键到画出的预算，毫秒。100 万字又全是短段的单列，只有 Windows 另定过（assumptions 第 147 条）。
fn budget(windows: bool, book: &str) -> f64 {
    let own = windows && book == SHORT_BIG;
    limit(
        windows,
        if own {
            "million_short.key_p95"
        } else {
            "long.key_p95"
        },
    )
}

/// 一轮按这么多下，量到的少于它的不算数。
const PRESSES: usize = 60;

/// 一轮量到的 95% 和次数。
type Round = (f64, usize);

/// 每一处取最差的一轮和预算比。说的话里每一轮的数和次数都在。
fn judge(cells: &[(Place, Vec<Round>)], budget: f64) -> Done<String> {
    let mut over = false;
    let said: Vec<_> = cells
        .iter()
        .map(|(place, rounds)| {
            let counted = rounds.iter().filter(|(_, count)| *count >= PRESSES);
            let worst = counted.clone().map(|one| one.0).fold(f64::NAN, f64::max);
            // 一轮没有量成、没有量够，不能当成没超。
            over |= rounds.is_empty() || counted.count() < rounds.len();
            over |= worst.is_nan() || worst > budget;
            let rounds: Vec<_> = rounds
                .iter()
                .map(|&(p95, count)| {
                    if count < PRESSES {
                        format!("只量到 {count} 下（不够 {PRESSES}，不算数）")
                    } else {
                        format!("{p95:.1}（{count} 下）")
                    }
                })
                .collect();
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

/// 一种段长的一次打开：10 万字和 100 万字各是（从启动算，重新载入）毫秒。`nth` 是 0 头一次，1 再打开。
/// 两样各有上限，100 万字比 10 万字多用的也有。
fn judge_round(windows: bool, nth: usize, small: (f64, f64), big: (f64, f64)) -> bool {
    let launch = launch_budget(windows, nth);
    let shown = limit(windows, "long.shown");
    let growth = limit(windows, "long.shown_growth");
    small.0 <= launch
        && big.0 <= launch
        && big.0 - small.0 <= growth
        && small.1 <= shown
        && big.1 <= shown
        && big.1 - small.1 <= growth
}

/// 从启动到能编辑的预算，毫秒。
fn launch_budget(windows: bool, nth: usize) -> f64 {
    limit(windows, ["long.first", "long.again"][nth])
}

#[derive(Debug, Clone, Copy)]
enum Step {
    /// 软件关着时往库里放这几本，排在后面的算最近处理过。
    Add(&'static [&'static str]),
    /// 打开软件。它自己打开最近处理过的那一本，标题应当是这个。
    Start(&'static str),
    Switch(&'static str),
    /// 打字、滚动。
    Work,
    /// 记一次整组进程。
    Measure,
    /// 刚换到第四本，等放掉的那本真的还回来，见 `settled`。
    Settle,
    Close,
}

/// 前两个数在只有长稿的库里量。另外三本关掉以后才放进去，第四本排在最前面放，免得软件重开时
/// 自己打开它。`big` 是那本百万字稿。
fn memory_steps(big: &'static str) -> [Step; 16] {
    [
        Step::Start(big),
        Step::Measure,
        Step::Work,
        Step::Measure,
        Step::Close,
        Step::Add(&[OTHERS[2], OTHERS[1], OTHERS[0]]),
        Step::Start(OTHERS[0]),
        Step::Switch(big),
        Step::Switch(OTHERS[0]),
        Step::Switch(OTHERS[1]),
        Step::Switch(OTHERS[0]),
        Step::Switch(OTHERS[1]),
        Step::Measure,
        Step::Switch(OTHERS[2]),
        Step::Settle,
        Step::Close,
    ]
}

/// 换到第四本以后隔几秒量一次，最多量几次：一共最多等 60 秒。
const EVERY_S: u64 = 5;
const TIMES: usize = 12;

/// 放掉一本书，浏览器内核过一会儿才还内存。一次一次量，到比 `three` 少了为止，返回每一次量到的。
/// 读不到进程的那次是空的，不算数：当成 0 兆就成了“回落”。
fn settled(three: u64, mut read: impl FnMut() -> Option<u64>) -> Vec<Option<u64>> {
    let mut all = Vec::new();
    while all.len() < TIMES {
        // 合计是 0 的也是没读到。
        let one = read().filter(|&one| one > 0);
        all.push(one);
        if one.is_some_and(|one| judge_memory(three, one)) {
            break;
        }
    }
    all
}

/// 最后量到的。最后一次没读到就是没能验证：前面还没回落，不等于最后也没有。
fn last_read(all: &[Option<u64>]) -> Done<u64> {
    let read = all.iter().flatten().count();
    let unread = format!(
        "{UNVERIFIED}量了 {} 次进程的内存，读到 {read} 次，最后一次没有读到",
        all.len()
    );
    all.last().copied().flatten().ok_or(unread)
}

/// 换到第四本时应当回落。
fn judge_memory(three: u64, four: u64) -> bool {
    four < three
}

pub fn run(bench: &mut Bench) {
    bench.check_timed(1, "按键：长段 100 万字", |bench| {
        keys(bench, LONG_BIG, &Place::ALL)
    });
    bench.check_timed(1, "按键：短段 100 万字开头", |bench| {
        keys(bench, SHORT_BIG, &[Place::Start])
    });
    bench.check_timed(1, "按键：短段 100 万字中间", |bench| {
        keys(bench, SHORT_BIG, &[Place::Middle])
    });
    bench.check_timed(1, "按键：短段 100 万字末尾", |bench| {
        keys(bench, SHORT_BIG, &[Place::End])
    });
    bench.check(
        1,
        "内存：长段 100 万字打开、打字滚动、换书",
        |bench| memory(bench, LONG_BIG),
    );
    bench.check(
        1,
        "内存：短段 100 万字打开、打字滚动、换书",
        |bench| memory(bench, SHORT_BIG),
    );
    bench.check_timed(1, "打开：10 万字和 100 万字，头一次和再打开", opening);
    bench.check(1, "位置：100 万字稿末尾，重开还是那一行", position);
}

fn keys(bench: &Bench, book: &str, places: &[Place]) -> Done<String> {
    judge(&typed(bench, book, places)?, budget(cfg!(windows), book))
}

/// 在这几处各按 60 下，三轮。返回每一处每一轮的 95% 和量到的次数。
fn typed(bench: &Bench, book: &str, places: &[Place]) -> Done<Vec<(Place, Vec<Round>)>> {
    let (portable, paragraphs) = bench.portable(book)?;
    let mut found: Vec<_> = places.iter().map(|&place| (place, Vec::new())).collect();
    for _ in 0..3 {
        let (app, mut page) = App::open_watched(&portable)?;
        page.eval(MEASURE)?;
        for (place, rounds) in &mut found {
            app.put_cursor(&mut page, place.paragraph(paragraphs.len()), 5)?;
            page.eval("ai7Measure.start()")?;
            for _ in 0..PRESSES {
                characters(app.window, "字")?;
                pause(60);
            }
            pause(200);
            let count = page.number("ai7Measure.count()")? as usize;
            // 一下也没有量到时没有百分位。
            let p95 = page.number("ai7Measure.p95() ?? 0")?;
            rounds.push((p95, count));
        }
        page.wait_saved()?;
        app.close()?;
    }
    Ok(found)
}

/// 写进报告：从启动算的数换过算法。
const NEW_LAUNCH: &str = "“从启动到能编辑”是新算法：工具不再每问一次调试口白等 10 秒，比以前量的数少算了这一段，旧数不能直接比";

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
            within &= judge_round(cfg!(windows), nth, small, big);
            seen.push(format!(
                "{shape}{name}：从启动到能编辑 10 万字 {:.0}、100 万字 {:.0} 毫秒（预算 {}）；重新载入 {:.0}、{:.0} 毫秒，差 {:.0}",
                small.0,
                big.0,
                launch_budget(cfg!(windows), nth),
                small.1,
                big.1,
                big.1 - small.1
            ));
        }
    }
    seen.push(NEW_LAUNCH.to_owned());
    let said = seen.join("。");
    if within { Ok(said) } else { Err(said) }
}

fn position(bench: &Bench) -> Done<String> {
    let mut seen = Vec::new();
    for (shape, book) in [("长段", LONG_BIG), ("短段", SHORT_BIG)] {
        let (portable, paragraphs) = bench.portable(book)?;
        let (app, mut page) = App::open_watched(&portable)?;
        desk::to_end(app.window)?;
        pause(1500);
        // 光标没到末段，读着的就不是末尾，重开还在原处也说明不了什么。
        let end = end_of(&paragraphs);
        check_cursor(&mut page, end, end).map_err(|why| format!("{shape}没有到末尾：{why}"))?;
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

/// 最后一段的最后面。
fn end_of(paragraphs: &[String]) -> (usize, usize) {
    let last = paragraphs.len() - 1;
    (last, paragraphs[last].encode_utf16().count())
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

/// 半路断了，已经量到的数也写进失败说明。
fn keeping<T>(ended: Done<T>, read: &[u64]) -> Done<T> {
    ended.map_err(|why| match read {
        [] => why,
        _ => format!("{why}。断掉以前量到的整组进程（MB）：{read:?}"),
    })
}

/// 一步一步做，记下内存的那几步交回一个数。半路断了，前面量到的写进失败说明。
fn walk(steps: &[Step], mut perform: impl FnMut(Step) -> Done<Option<u64>>) -> Done<Vec<u64>> {
    let mut read = Vec::new();
    let ended = steps.iter().try_for_each(|&step| {
        read.extend(perform(step)?);
        Ok(())
    });
    keeping(ended, &read)?;
    Ok(read)
}

fn memory(bench: &Bench, big: &'static str) -> Done<String> {
    let (portable, _) = bench.portable(big)?;
    let mut running = None;
    let (mut last, mut waited) = (0, Vec::new());
    let read = walk(&memory_steps(big), |step| {
        match step {
            Step::Add(books) => {
                let books: Vec<_> = books.iter().map(|name| bench.book(name)).collect();
                library::add(&bench.service(), &portable.data(), &books)?;
            }
            Step::Start(title) => {
                let (app, mut page, _) = open_editable(&portable)?;
                // 多开着一本，内存数就不是清单要的那个了。
                let shown = page.string("document.querySelector('.ai7-bar h1')?.textContent")?;
                if shown != title {
                    return Err(format!("打开的应当是《{title}》，实际是《{shown}》"));
                }
                running = Some((app, page));
            }
            Step::Close => running.take().ok_or("软件没有开着")?.0.close()?,
            Step::Switch(book) => {
                let (app, page) = running.as_mut().ok_or("软件没有开着")?;
                open_book(app, page, book)?;
            }
            Step::Work => {
                let (app, page) = running.as_mut().ok_or("软件没有开着")?;
                work(app, page)?;
            }
            Step::Measure => {
                let (app, _) = running.as_ref().ok_or("软件没有开着")?;
                // 读到一次就够，读不到的那次作废，再量。
                last = last_read(&settled(u64::MAX, || memory_later(app)))?;
                return Ok(Some(last));
            }
            Step::Settle => {
                let (app, _) = running.as_ref().ok_or("软件没有开着")?;
                waited = settled(last, || memory_later(app));
                return last_read(&waited).map(Some);
            }
        }
        Ok(None)
    })?;
    let [opened, worked, three, four] = read[..] else {
        return Err(format!("应当记下四个数，记下的是 {read:?}"));
    };
    let said = format!(
        "整组进程：长稿刚打开 {opened} MB，打过字滚过 {worked} MB，再开两本换来换去 {three} MB，换到第四本 {four} MB（每 {EVERY_S} 秒量一次，等了 {} 秒：{}）。预算怎么定要问 Owner",
        waited.len() as u64 * EVERY_S,
        waited
            .iter()
            .map(|one| one.map_or("没读到".into(), |one| one.to_string()))
            .collect::<Vec<_>>()
            .join("、")
    );
    if judge_memory(three, four) {
        Ok(said)
    } else {
        Err(format!("换到第四本没有回落。{said}"))
    }
}

fn memory_later(app: &App) -> Option<u64> {
    pause(EVERY_S * 1000);
    desk::memory_mb(&family(app.pid()))
}

/// 打几十个字，再往下滚一段。
fn work(app: &App, page: &mut Page) -> Done {
    app.put_cursor(page, 100, 5)?;
    for _ in 0..30 {
        characters(app.window, "字")?;
        pause(60);
    }
    let area = app.window.inside();
    let (x, y) = ((area.left + area.right) / 2, (area.top + area.bottom) / 2);
    for _ in 0..40 {
        wheel(app.window, x, y, -1)?;
    }
    page.wait_saved()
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
    use std::collections::BTreeSet;

    use super::*;

    #[test]
    fn only_the_million_character_book_of_short_paragraphs_has_its_own_budget() {
        assert_eq!(budget(true, SHORT_BIG), 25.0);
        for book in [LONG_BIG, SHORT_SMALL, LONG_SMALL] {
            assert_eq!(budget(true, book), 12.0, "{book}");
        }
        assert_eq!(budget(false, SHORT_BIG), 16.7);
        assert_eq!(budget(false, LONG_BIG), 16.7);
    }

    #[test]
    fn memory_is_read_until_it_falls_or_a_minute_is_over() {
        let mut falls = [900, 850, 700, 600].into_iter();
        let read = settled(800, || falls.next());
        assert_eq!(read, [Some(900), Some(850), Some(700)]);
        assert_eq!(settled(800, || Some(799)), [Some(799)]);
        let never = settled(800, || Some(800));
        assert_eq!(never.len() as u64 * EVERY_S, 60);
        assert!(!judge_memory(800, last_read(&never).unwrap()));
    }

    #[test]
    fn memory_that_could_not_be_read_is_not_a_fall() {
        let _alone = desk::tests::alone();
        let _held = desk::tests::some_memory();
        // 夹在中间的作废，接着量。
        let mut some = [Some(900), None, Some(700)].into_iter();
        let read = settled(800, || some.next().unwrap());
        assert_eq!(read, [Some(900), None, Some(700)]);
        // 合计是 0 的一样作废，不是回落。
        let mut zero = [Some(800), Some(0), Some(700)].into_iter();
        let read = settled(800, || zero.next().unwrap());
        assert_eq!(read, [Some(800), None, Some(700)]);
        // 后来一直没读到、合计是 0，或者一次也没读到，都是没能验证，不判回落没回落。
        for (first, later) in [(800, Some(0)), (900, None), (0, Some(0)), (0, None)] {
            let mut first = [Some(first)].into_iter();
            let read = settled(800, || first.next().unwrap_or(later));
            assert_eq!(read.len(), TIMES);
            let why = last_read(&read).unwrap_err();
            assert!(why.starts_with(UNVERIFIED), "{why}");
        }
        // 读不到的进程不当成 0 兆。
        assert_eq!(desk::memory_mb(&[]), None);
        let mut own = family(std::process::id());
        assert!(desk::memory_mb(&own).is_some_and(|all| all > 0));
        own[0].pid = u32::MAX;
        assert_eq!(desk::memory_mb(&own), None);
    }

    #[test]
    fn the_worst_round_is_held_to_the_budget() {
        let round = |p95| (p95, 60);
        let cells = |worst| vec![(Place::Start, vec![round(3.0), round(worst), round(4.0)])];
        assert!(judge(&cells(12.0), 12.0).unwrap().contains("最差 12.0"));
        assert!(judge(&cells(12.1), 12.0).is_err());
        assert!(judge(&[(Place::End, Vec::new())], 12.0).is_err());
        // 一处超了，别的处的数也要在。
        let both = [
            (Place::Start, vec![round(13.0)]),
            (Place::End, vec![round(2.0)]),
        ];
        assert!(judge(&both, 12.0).unwrap_err().contains("末尾"));
    }

    #[test]
    fn a_round_with_fewer_than_sixty_presses_does_not_count() {
        let cells = |count| vec![(Place::Start, vec![(3.0, 60), (3.0, count), (3.0, 61)])];
        assert!(judge(&cells(60), 12.0).unwrap().contains("61 下"));
        let why = judge(&cells(59), 12.0).unwrap_err();
        assert!(why.contains("只量到 59 下"), "{why}");
        assert!(judge(&[(Place::End, vec![(0.0, 0)])], 12.0).is_err());
    }

    #[test]
    fn typing_places_stay_inside_the_book() {
        assert_eq!(Place::ALL.map(|one| one.paragraph(2641)), [0, 1320, 2639]);
    }

    #[test]
    fn a_slow_first_opening_is_over_budget() {
        let fine = (2000.0, 400.0);
        assert!(judge_round(true, 0, fine, fine));
        assert!(!judge_round(true, 0, fine, (15_000.0, 400.0)));
        assert!(judge_round(true, 0, (3000.0, 400.0), fine));
        assert!(!judge_round(true, 1, (2501.0, 400.0), fine));
        assert!(judge_round(false, 0, (2000.0, 400.0), fine));
        assert!(!judge_round(false, 0, (2001.0, 400.0), fine));
        assert!(!judge_round(false, 1, fine, (1501.0, 400.0)));
    }

    #[test]
    fn a_million_characters_may_not_open_much_slower_than_a_hundred_thousand() {
        let small = (1000.0, 400.0);
        for nth in [0, 1] {
            assert!(judge_round(true, nth, small, (1300.0, 700.0)));
            // 头一次打开，从启动算的差也要看。
            assert!(!judge_round(true, nth, small, (1301.0, 400.0)));
            assert!(!judge_round(true, nth, small, (1000.0, 701.0)));
        }
        assert!(!judge_round(true, 0, (900.0, 1001.0), (900.0, 1001.0)));
    }

    #[test]
    fn memory_is_read_with_only_the_books_it_names_in_memory() {
        let mut added: Vec<&str> = Vec::new();
        let mut held = BTreeSet::new();
        let mut read = Vec::new();
        for big in [LONG_BIG, SHORT_BIG] {
            for step in memory_steps(big) {
                match step {
                    Step::Add(books) => added.extend(books),
                    Step::Start(title) => {
                        assert_eq!(title, *added.last().unwrap_or(&big));
                        held = BTreeSet::from([title]);
                    }
                    Step::Switch(book) => {
                        held.insert(book);
                    }
                    Step::Work | Step::Close => {}
                    Step::Measure | Step::Settle => read.push(held.clone()),
                }
            }
            let long = BTreeSet::from([big]);
            let three = BTreeSet::from([big, OTHERS[0], OTHERS[1]]);
            let four = BTreeSet::from([big, OTHERS[0], OTHERS[1], OTHERS[2]]);
            assert_eq!(read, [long.clone(), long, three, four]);
            (added, held, read) = (Vec::new(), BTreeSet::new(), Vec::new());
        }
    }

    #[test]
    fn a_step_that_fails_midway_leaves_the_numbers_already_read() {
        let mut measured = [512, 640].into_iter();
        let why = walk(&memory_steps(LONG_BIG), |step| match step {
            Step::Measure | Step::Settle => Ok(measured.next()),
            Step::Switch(_) => Err("换不过去".to_owned()),
            _ => Ok(None),
        })
        .unwrap_err();
        assert!(why.starts_with("换不过去"), "{why}");
        assert!(why.contains("[512, 640]"), "{why}");
        assert_eq!(
            walk(&[Step::Measure], |_| Ok(Some(7))),
            Ok(vec![7]),
            "量到的要交回来"
        );
    }

    #[test]
    fn the_end_of_a_book_is_after_its_last_character() {
        let paragraphs = ["甲".to_owned(), "乙𠮷".to_owned()];
        assert_eq!(end_of(&paragraphs), (1, 3));
    }

    #[test]
    fn numbers_already_read_are_not_lost_when_a_later_step_fails() {
        let broken = || Err::<(), _>("打开的不对".to_owned());
        let why = keeping(broken(), &[512, 640]).unwrap_err();
        assert!(why.starts_with("打开的不对"), "{why}");
        assert!(why.contains("512") && why.contains("640"), "{why}");
        assert_eq!(keeping(broken(), &[]), broken());
        assert_eq!(keeping(Ok(()), &[512]), Ok(()));
    }

    #[test]
    fn memory_and_position_criteria() {
        assert!(judge_memory(300, 299));
        assert!(!judge_memory(300, 300));
        assert!(same_line((1, 2, 100.0), (1, 2, 102.0)));
        assert!(!same_line((1, 2, 100.0), (1, 3, 100.0)));
        assert!(!same_line((1, 2, 100.0), (1, 2, 103.0)));
    }
}
