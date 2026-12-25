//! 安装包和便携 ZIP：全新安装、覆盖、卸载、移动、几个版本各放各的、缺运行库。

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant, SystemTime},
};

use crate::{
    app::{App, Portable, copy_dir},
    bench::{Bench, UNVERIFIED, names_in, splice},
    desk::{self, Done, Key, Window, characters, hidden, pause, press, text, wait},
    screen::Screen,
};
const BOOK: &str = "sample1";

pub fn run(bench: &mut Bench) {
    let (official, preview) = (Installed::new("AI7", "app.ai7.desktop"), {
        let mut preview = Installed::new("AI7-Preview", "app.ai7.desktop.preview");
        preview.product = "AI7 预览版";
        preview
    });
    let old = OldLibrary::put(&bench.dir);

    bench.check(
        5,
        "从网上下载的安装包，像编辑那样点开装好",
        |bench| {
            let old = old.as_ref()?;
            for one in [&official, &preview] {
                if let Some(had) = one.places().into_iter().find(|place| place.exists()) {
                    return Err(format!("这台机器上本来就有 {}，不敢动它", had.display()));
                }
            }
            // 从这里起装上去的都是自己的，半路断了 `run.py` 会来收。
            fs::write(bench.dir.join("installed"), "").map_err(text)?;
            let runtime = runtimes()?;
            let screen = Screen::new()?;
            let first = open_downloaded(bench, &screen, &bench.package("-setup.exe")?, "安装包")?;
            let setup = wizard(&screen, "AI7 安装", "下一步")?;
            setup.bring_forward()?;
            screen.press_button(setup, "下一步")?;
            pause(600);
            let page = screen.values(setup)?;
            let place = official.program_dir();
            if !page.contains(&place.to_string_lossy().into_owned()) {
                return Err(format!(
                    "安装位置应当是 {}，页面上是：{page:?}",
                    place.display()
                ));
            }
            bench.shot("安装位置");
            screen.press_button(setup, "下一步")?;
            pause(1000);
            wait("装完", 120, || {
                screen.press_button_now(setup, "下一步").ok()
            })?;
            pause(600);
            bench.shot("装完");
            // 最后一页默认勾着“运行 AI7”。
            screen.press_button(setup, "完成")?;
            let window = wait("装完自动打开的 AI7", 30, || {
                titled("AI7").filter(|window| window.pid() != setup.pid())
            })?;
            wait("“还没有稿件”", 30, || {
                screen
                    .words(window)
                    .ok()?
                    .contains("还没有稿件")
                    .then_some(())
            })?;
            let pid = window.pid();
            window.close();
            wait("关上", 15, || (!desk::alive(pid)).then_some(()))?;
            official.is_installed("0.9.0")?;
            old.untouched()?;
            if runtimes()? != runtime {
                return Err("系统里的 WebView2 运行库变了".into());
            }
            with_reminder(&first, format!(
                "{first}；没有要管理员权限；装在 Programs 下面自己的文件夹，旧版的稿件文件夹没有动；系统里已有的运行库 {runtime:?} 没有动"
            ))
        },
    );

    bench.check(5, "安装版改稿、覆盖安装、卸载、再装，稿件都在", |bench| {
        let (seed, mut wanted) = bench.seed(BOOK)?;
        let _ = fs::remove_dir_all(official.data());
        copy_dir(&seed, &official.data())?;
        let setup = bench.package("-setup.exe")?;
        edit(&official.program(), "装好后", &mut wanted)?;
        bench.library_is(&official.data(), &wanted)?;

        // 开着的时候覆盖安装：安装程序会把它关掉，打好的字不能丢。
        let app = App::open(&official.program(), &[])?;
        shows(&app, "已保存")?;
        app.window.bring_forward()?;
        characters(app.window, "覆盖前")?;
        splice(&mut wanted[0], 0, 0, "覆盖前");
        install(&setup, &[])?;
        wait("开着的那个关上", 20, || (!desk::alive(app.pid())).then_some(()))?;
        drop(app);
        official.is_installed("0.9.0")?;
        bench.library_is(&official.data(), &wanted)?;
        edit(&official.program(), "覆盖后", &mut wanted)?;

        // 卸载，还勾上“删除应用程序数据”。
        let screen = Screen::new()?;
        Command::new(official.program_dir().join("uninstall.exe")).spawn().map_err(text)?;
        let window = wizard(&screen, "AI7 卸载", "删除应用程序数据")?;
        window.bring_forward()?;
        let tick = screen.checkbox(window)?;
        screen.click(window, &tick)?;
        if !screen.is_ticked(&tick)? {
            return Err("“删除应用程序数据”没有勾上".into());
        }
        bench.shot("卸载");
        screen.press_button(window, "卸载")?;
        wait("卸载完", 60, || (!official.program().exists()).then_some(()))?;
        wait("卸载程序做完", 60, || {
            screen.press_button_now(window, "关闭").ok()
        })?;
        wait("浏览器缓存删掉", 10, || (!official.browser().exists()).then_some(()))?;
        if official.registered()?.is_some() {
            return Err("卸载以后系统里还登记着".into());
        }
        bench.library_is(&official.data(), &wanted)?;

        install(&setup, &[])?;
        edit(&official.program(), "再装后", &mut wanted)?;
        bench.library_is(&official.data(), &wanted)?;
        old.as_ref()?.untouched()?;
        Ok("开着的时候覆盖安装，先打的字存上了；卸载时勾了“删除应用程序数据”，删掉的是浏览器缓存，稿件还在；再装后接着改".into())
    });

    bench.check(5, "装到带中文和空格的文件夹", |bench| {
        uninstall(&official)?;
        let place = bench.dir.join("work").join("编辑部 软件").join("AI7");
        install(
            &bench.package("-setup.exe")?,
            &[&format!("/D={}", place.display())],
        )?;
        let program = place.join("AI7.exe");
        let mut wanted = crate::library::read(&bench.service(), &official.data())?;
        edit(&program, "中文路径", &mut wanted)?;
        bench.library_is(&official.data(), &wanted)?;
        uninstall_from(&place)?;
        install(&bench.package("-setup.exe")?, &[])?;
        official.is_installed("0.9.0")?;
        // 便携版上得到的结果能不能算到安装版头上，看两边的程序是不是同一份。
        let zip = bench.empty_portable("便携 版")?;
        let differ = |name: &str| {
            let [one, other] =
                [zip.dir.join(name), official.program_dir().join(name)].map(fs::read);
            let (one, other) = (one.map_err(text)?, other.map_err(text)?);
            let count = one.iter().zip(&other).filter(|(one, other)| one != other).count();
            Ok::<_, String>(count + one.len().abs_diff(other.len()))
        };
        if differ("ai7-backend.exe")? != 0 {
            return Err("安装包和 ZIP 里的服务不是同一份".into());
        }
        Ok(format!(
            "静默安装、改稿、卸载都正常，用的还是原来的稿件；和 ZIP 比，服务逐字节相同，AI7.exe 差 {} 个字节",
            differ("AI7.exe")?
        ))
    });

    bench.check(5, "预览版递增覆盖，和正式版、便携版同时开也各放各的", |bench| {
        let (seed, mut in_preview) = bench.seed(BOOK)?;
        install(&bench.preview(1)?, &[])?;
        preview.is_installed("0.9.0-preview.1")?;
        // 安装程序模板原来的位置，正式版的那个就是旧版放稿件的文件夹。
        if local().join(preview.product).exists() {
            return Err("安装程序在原来的位置留下了一个空文件夹".into());
        }
        copy_dir(&seed, &preview.data())?;
        edit(&preview.program(), "预览一", &mut in_preview)?;
        install(&bench.preview(2)?, &[])?;
        preview.is_installed("0.9.0-preview.2")?;
        official.is_installed("0.9.0")?;

        let mut in_official = crate::library::read(&bench.service(), &official.data())?;
        let (portable, mut in_portable) = bench.portable(BOOK)?;
        let all = [
            App::open(&official.program(), &[])?,
            App::open(&preview.program(), &[])?,
            App::open(&portable.program, &portable.env())?,
        ];
        let titles: Vec<_> = all.iter().map(|app| app.window.title()).collect();
        for (app, words) in all.iter().zip(["正式", "预览", "便携"]) {
            shows(app, "已保存")?;
            app.window.bring_forward()?;
            characters(app.window, words)?;
        }
        bench.shot("三个版本同时开");
        for app in all {
            app.close()?;
        }
        splice(&mut in_official[0], 0, 0, "正式");
        splice(&mut in_preview[0], 0, 0, "预览");
        splice(&mut in_portable[0], 0, 0, "便携");
        bench.library_is(&official.data(), &in_official)?;
        bench.library_is(&preview.data(), &in_preview)?;
        bench.library_is(&portable.data(), &in_portable)?;
        uninstall(&preview)?;
        official.is_installed("0.9.0")?;
        bench.library_is(&official.data(), &in_official)?;
        Ok(format!("三个窗口的标题是 {titles:?}，各存各的；预览 1 → 2 覆盖后稿件还在；卸掉预览版不影响正式版"))
    });

    bench.check(
        5,
        "便携版：资源管理器解压，移动、改名、换盘符后读原来的稿件",
        |bench| {
            let (seed, mut wanted) = bench.seed(BOOK)?;
            let place = bench.dir.join("work").join("下载");
            let _ = fs::remove_dir_all(&place);
            fs::create_dir_all(&place).map_err(text)?;
            let package = place.join("便携.zip");
            fs::copy(bench.package("-portable.zip")?, &package).map_err(text)?;
            if !is_marked(&package) {
                return Err("压缩包上没有“来自互联网”的标记".into());
            }
            let screen = Screen::new()?;
            explorer_unzip(&screen, &package, &place)?;
            let first = Portable::at(place.join("便携").join("AI7"));
            let seen = open_downloaded(bench, &screen, &first.program, "便携版")?;
            let window = wait("便携版的窗口", 30, || titled("AI7"))?;
            wait("“还没有稿件”", 30, || {
                screen
                    .words(window)
                    .ok()?
                    .contains("还没有稿件")
                    .then_some(())
            })?;
            let pid = window.pid();
            window.close();
            wait("关上", 15, || (!desk::alive(pid)).then_some(()))?;
            pause(1500);
            fs::remove_dir_all(first.data()).map_err(text)?;
            copy_dir(&seed, &first.data())?;
            edit(&first.program, "搬家前", &mut wanted)?;

            let elsewhere = bench.dir.join("work").join("搬到 这里");
            let _ = fs::remove_dir_all(&elsewhere);
            fs::create_dir_all(&elsewhere).map_err(text)?;
            let moved = Portable::at(elsewhere.join("我的 AI7"));
            fs::rename(&first.dir, &moved.dir).map_err(|error| format!("搬不动：{error}"))?;
            edit(&moved.program, "搬家后", &mut wanted)?;
            bench.library_is(&moved.data(), &wanted)?;

            // 没有第二块盘，用一个新盘符指过去，程序看到的路径整个变了。
            run_and_wait(Path::new("subst"), &["X:", &elsewhere.to_string_lossy()])?;
            let other_drive = Portable::at(PathBuf::from(r"X:\我的 AI7"));
            let done = edit(&other_drive.program, "换盘后", &mut wanted);
            run_and_wait(Path::new("subst"), &["X:", "/D"])?;
            done?;
            bench.library_is(&moved.data(), &wanted)?;
            with_reminder(
                &seen,
                format!("解压后程序带着标记；{seen}；移动、改名、换盘符后都接着读写原来的稿件"),
            )
        },
    );

    bench.check(5, "打不开时说得出原因，不碰稿件", |bench| {
        let before = files_in(&official.data())?;
        let mut seen = Vec::new();

        // 在压缩包里直接双击，系统只取出这一个文件。
        let alone = bench.dir.join("work").join("只有一个文件");
        let _ = fs::remove_dir_all(&alone);
        fs::create_dir_all(&alone).map_err(text)?;
        let portable = bench.empty_portable("便携 版")?;
        fs::copy(&portable.program, alone.join("AI7.exe")).map_err(text)?;
        seen.push(refused(bench, &alone.join("AI7.exe"), &[], "程序文件不全")?);
        if fs::read_dir(&alone).map_err(text)?.count() != 1 {
            return Err("只有一个程序文件时，旁边多出了东西".into());
        }

        let deny = format!("{}:(WD,AD)", env::var("USERNAME").map_err(text)?);
        let dir = portable.dir.to_string_lossy().into_owned();
        run_and_wait(Path::new("icacls"), &[&dir, "/deny", &deny])?;
        let unwritable = refused(bench, &portable.program, &[], "写不进去");
        run_and_wait(Path::new("icacls"), &[&dir, "/reset"])?;
        seen.push(unwritable?);

        // 指一个不存在的运行库目录，和没有装一样。不动系统里的。
        let missing = [("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", r"C:\ai7\没有这个目录")];
        for program in [&official.program(), &portable.program] {
            seen.push(refused(bench, program, &missing, "缺少 WebView2 运行库")?);
        }
        if files_in(&official.data())? != before {
            return Err("安装版的稿件文件夹变了".into());
        }
        // 运行库回来以后照常能开。
        let mut wanted = crate::library::read(&bench.service(), &official.data())?;
        edit(&official.program(), "补好后", &mut wanted)?;
        bench.library_is(&official.data(), &wanted)?;
        Ok(seen.join("；"))
    });

    bench.check(5, "收拾干净", |_| {
        uninstall(&official)?;
        uninstall(&preview)?;
        old?.remove()?;
        for one in [&official, &preview] {
            for place in one.places() {
                if place.exists() {
                    fs::remove_dir_all(&place).map_err(text)?;
                }
            }
            if one.registered()?.is_some() || !one.shortcuts().is_empty() {
                return Err(format!("{} 卸载后还留着登记或快捷方式", one.product));
            }
        }
        Ok("卸载后没有留下登记和快捷方式".into())
    });
}

/// 被测程序连不上网时：静默安装、打开、改稿、重开。防火墙规则由 `run.py` 加和撤。
pub fn offline(bench: &mut Bench) {
    bench.check(5, "断网也能装、能改、能存", |bench| {
        let until = Instant::now() + Duration::from_secs(50);
        let no_net = || {
            Err(format!(
                "{UNVERIFIED}测试机等了将近一分钟都没有网，证明不了是规则拦住的"
            ))
        };
        // 先证明规则有用：同一个程序，不拦时连得上，拦了就连不上。
        if !online(until) {
            return no_net();
        }
        if reaches(&bench.dir.join("blocked").join("curl.exe"), 8) {
            return Err("防火墙规则没有起作用".into());
        }
        // 刚才连不上，也可能是网正好断了。
        if !online(until) {
            return no_net();
        }
        let blocked = bench.dir.join("blocked");
        let setup = blocked.join("setup.exe");
        let place = blocked.join("AI7");
        install(&setup, &[&format!("/D={}", place.display())])?;
        fs::write(place.join("portable.txt"), "").map_err(text)?;
        let app = Portable::at(place.clone());
        let (seed, mut wanted) = bench.seed(BOOK)?;
        copy_dir(&seed, &app.data())?;
        for words in ["断网一", "断网二"] {
            edit(&app.program, words, &mut wanted)?;
            bench.library_is(&app.data(), &wanted)?;
        }
        uninstall_from(&place)?;
        Ok("安装程序、软件、服务和浏览器内核都连不上网，安装、打开、改稿、重开正常".into())
    });
}

/// 真的没有 WebView2、也真的没有网的电脑：便携版说得出原因，点开安装包就补上了。
/// 运行库由 `run.py` 卸，外网也由它断。
pub fn no_runtime(bench: &mut Bench) {
    bench.check(5, "没有 WebView2 的电脑，断着网用安装包补上", |bench| {
        let nothing = registered_runtimes()?;
        if !nothing.is_empty() {
            return Err(format!("{UNVERIFIED}这台电脑上还有运行库：{nothing:?}"));
        }
        let no_net = || !reaches(Path::new("curl.exe"), 8);
        if !no_net() {
            return Err(format!("{UNVERIFIED}这台电脑还连得上网"));
        }
        let official = Installed::new("AI7", "app.ai7.desktop");
        if let Some(had) = official.places().into_iter().find(|place| place.exists()) {
            return Err(format!("这台机器上本来就有 {}，不敢动它", had.display()));
        }
        let (seed, mut wanted) = bench.seed(BOOK)?;
        let (portable, mut in_portable) = bench.portable(BOOK)?;
        let said = refused(bench, &portable.program, &[], "缺少 WebView2 运行库")?;
        bench.library_is(&portable.data(), &in_portable)?;

        fs::write(bench.dir.join("installed"), "").map_err(text)?;
        let screen = Screen::new()?;
        let first = open_downloaded(bench, &screen, &bench.package("-setup.exe")?, "安装包")?;
        let setup = wizard(&screen, "AI7 安装", "下一步")?;
        setup.bring_forward()?;
        screen.press_button(setup, "下一步")?;
        pause(600);
        screen.press_button(setup, "下一步")?;
        let begun = Instant::now();
        pause(3000);
        bench.shot("正在补运行库");
        wait("装完", 600, || {
            screen.press_button_now(setup, "下一步").ok()
        })?;
        let took = begun.elapsed().as_secs();
        pause(600);
        bench.shot("补完装完");
        screen.press_button(setup, "完成")?;
        let window = wait("装完自动打开的 AI7", 60, || {
            titled("AI7").filter(|window| window.pid() != setup.pid())
        })?;
        wait("“还没有稿件”", 60, || {
            screen
                .words(window)
                .ok()?
                .contains("还没有稿件")
                .then_some(())
        })?;
        bench.shot("补好后打开");
        let pid = window.pid();
        window.close();
        wait("关上", 15, || (!desk::alive(pid)).then_some(()))?;
        official.is_installed("0.9.0")?;
        let now = registered_runtimes()?;
        if now.is_empty() {
            return Err("AI7 打开了，系统里却没有登记运行库".into());
        }

        let _ = fs::remove_dir_all(official.data());
        copy_dir(&seed, &official.data())?;
        for words in ["补好一", "补好二"] {
            edit(&official.program(), words, &mut wanted)?;
            bench.library_is(&official.data(), &wanted)?;
        }
        // 先前打不开的便携版，现在也能用了。
        edit(&portable.program, "也能开", &mut in_portable)?;
        bench.library_is(&portable.data(), &in_portable)?;
        if !no_net() {
            return Err(format!("{UNVERIFIED}中途网又通了，证明不了是离线补上的"));
        }
        uninstall(&official)?;
        if registered_runtimes()? != now {
            return Err("卸载 AI7 时把运行库也带走了".into());
        }
        Ok(format!(
            "便携版{said}，稿件没动；{first}；安装用了 {took} 秒，没有要管理员权限，补上的是 {now:?}；打开、改稿、重开正常，便携版也能开了；卸载 AI7 不带走运行库"
        ))
    });
}

/// 登记着的 WebView2 运行库：给整台电脑装的，和只给这个用户装的。软件也是看这两处。
fn registered_runtimes() -> Done<Vec<String>> {
    let mut found = Vec::new();
    for (whose, root) in [
        ("整台电脑", r"HKLM\SOFTWARE\WOW6432Node"),
        ("这个用户", r"HKCU\Software"),
    ] {
        let key = format!(
            r"{root}\Microsoft\EdgeUpdate\Clients\{{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}}"
        );
        let asked = hidden(Path::new("reg"))
            .args(["query", &key, "/v", "pv"])
            .output()
            .map_err(text)?;
        let words = String::from_utf8_lossy(&asked.stdout).into_owned();
        // 没有登记时退出码是 1。别的都是没有查成。
        match (asked.status.code(), words.split_whitespace().last()) {
            (Some(0), Some("0.0.0.0" | "pv" | "REG_SZ")) | (Some(1), _) => {}
            (Some(0), Some(version)) => found.push(format!("{whose} {version}")),
            _ => return Err(format!("查不了运行库的登记：{asked:?}")),
        }
    }
    Ok(found)
}

/// 这个程序连不连得上网，最多等几秒。
fn reaches(curl: &Path, seconds: u64) -> bool {
    let address = "http://www.msftconnecttest.com/connecttest.txt";
    hidden(curl)
        .args(["-s", "-o", "NUL", "-m", &seconds.to_string(), address])
        .status()
        .is_ok_and(|done| done.success())
}

/// 测试机现在有没有网。外网会闪断，到 `until` 为止隔几秒试一次。
fn online(until: Instant) -> bool {
    loop {
        if reaches(Path::new("curl.exe"), 8) {
            return true;
        }
        if Instant::now() > until {
            return false;
        }
        pause(4000);
    }
}

/// 打开，在最前面键入，等存好，关上。
fn edit(program: &Path, words: &str, wanted: &mut [String]) -> Done {
    let app = App::open(program, &[])?;
    shows(&app, "已保存")?;
    app.window.bring_forward()?;
    characters(app.window, words)?;
    pause(1200);
    shows(&app, "已保存")?;
    app.close()?;
    splice(&mut wanted[0], 0, 0, words);
    Ok(())
}

fn shows(app: &App, words: &str) -> Done {
    let screen = Screen::new()?;
    wait(&format!("页面上的“{words}”"), 30, || {
        screen.words(app.window).ok()?.contains(words).then_some(())
    })
}

/// 应当打不开，并弹出带这句话的提示。
fn refused(bench: &Bench, program: &Path, env: &[(&str, &str)], why: &str) -> Done<String> {
    let mut child = Command::new(program)
        .envs(env.iter().copied())
        .spawn()
        .map_err(text)?;
    let screen = Screen::new()?;
    let pid = child.id();
    let seen = (|| {
        let notice = wait("“AI7 打不开”的提示", 20, || {
            Window::all_of(pid)
                .into_iter()
                .find(|window| window.title() == "AI7 打不开")
        })?;
        let words = screen.words(notice)?;
        // 等它淡入完。
        pause(400);
        bench.shot(&format!("打不开-{why}"));
        if !words.contains(why) {
            return Err(format!("应当说“{why}”，说的是：{words}"));
        }
        notice.bring_forward()?;
        press(notice, &[], Key::Return)?;
        wait("提示关上以后退出", 10, || {
            child.try_wait().ok().flatten()
        })?;
        Ok(format!("说了“{why}”"))
    })();
    let _ = child.kill();
    seen
}

fn titled(title: &str) -> Option<Window> {
    Window::all()
        .into_iter()
        .find(|window| window.title().trim() == title)
}

/// 安装、卸载程序的窗口。它先出一个同名的小窗口核对自己，要等到页面上有这几个字的那个。
fn wizard(screen: &Screen, title: &str, words: &str) -> Done<Window> {
    wait(&format!("“{title}”的窗口"), 60, || {
        titled(title).filter(|window| screen.words(*window).is_ok_and(|all| all.contains(words)))
    })
}

/// 系统里装着的 WebView2 运行库的版本。
fn runtimes() -> Done<Vec<String>> {
    let mut all = names_in(Path::new(
        r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application",
    ))?;
    all.retain(|name| name.starts_with(|first: char| first.is_ascii_digit()));
    Ok(all)
}

/// 测试机没有网时，系统的提醒换成了这一种。
const NO_NET_REMINDER: &str = "无法访问 SmartScreen";

/// 没有看到平常的那种提醒，就不能说首次打开验证过了，哪怕别的都对。
fn with_reminder(seen: &str, detail: String) -> Done<String> {
    if seen.contains(NO_NET_REMINDER) {
        return Err(format!("{UNVERIFIED}{detail}"));
    }
    Ok(detail)
}

/// 像编辑那样从资源管理器打开下载来的程序，过系统的提醒。返回看到了什么。
fn open_downloaded(bench: &Bench, screen: &Screen, file: &Path, name: &str) -> Done<String> {
    if !is_marked(file) {
        return Err(format!("{name}上没有“来自互联网”的标记"));
    }
    let warning = || {
        Window::all().into_iter().find(|window| {
            window.class() == "ApplicationFrameWindow"
                && screen.words(*window).is_ok_and(|words| {
                    words.contains("已保护你的电脑") || words.contains("无法访问")
                })
        })
    };
    // 上一次半路断了留下的，会挡在前面。
    if let Some(left) = warning() {
        screen.press_button(left, "不运行")?;
        wait("上一次的提醒关上", 10, || {
            warning().is_none().then_some(())
        })?;
    }
    // 提醒要联网才查得出来，先等网通。
    online(Instant::now() + Duration::from_secs(50));
    Command::new("explorer.exe")
        .arg(file)
        .spawn()
        .map_err(text)?;
    let warning = wait("系统的提醒", 40, warning)?;
    pause(500);
    bench.shot(&format!("系统提醒-{name}"));
    if screen.words(warning)?.contains("无法访问") {
        screen.press_button(warning, "运行")?;
        return Ok(format!(
            "测试机这时没有网，{name}先出的是“目前{NO_NET_REMINDER}”，点“运行”能继续，没有看到平常的提醒"
        ));
    }
    let more = screen.named(warning, "更多信息")?;
    screen.click(warning, &more)?;
    pause(700);
    bench.shot(&format!("系统提醒-{name}-更多信息"));
    let words = screen.words(warning)?;
    let run = screen.named(warning, "仍要运行")?;
    screen.click(warning, &run)?;
    let publisher = if words.contains("发布者未知") {
        "写着“发布者未知”"
    } else {
        "没有写发布者"
    };
    Ok(format!(
        "{name}先出“Windows 已保护你的电脑”，{publisher}，点“更多信息 → 仍要运行”能继续"
    ))
}

fn is_marked(file: &Path) -> bool {
    let mut stream = file.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    // 后面跟着的来处用的是系统的老编码，按字节看。
    fs::read(stream).is_ok_and(|mark| mark.windows(8).any(|part| part == b"ZoneId=3"))
}

/// 用资源管理器右键里的“全部解压缩”，会不会把标记带过去由它定。
fn explorer_unzip(screen: &Screen, package: &Path, to: &Path) -> Done {
    let script = format!(
        "$folder = (New-Object -ComObject Shell.Application).NameSpace('{}'); \
         $verb = $folder.ParseName('{}').Verbs() | Where-Object Name -like '全部解压缩*'; \
         $verb.DoIt(); Start-Sleep 60",
        to.display(),
        package.file_name().unwrap().to_string_lossy()
    );
    let mut asked = hidden(Path::new("powershell"))
        .args(["-NoProfile", "-Command", &script])
        .spawn()
        .map_err(text)?;
    let done = (|| {
        let window = wait("“全部解压缩”的窗口", 20, || {
            Window::all().into_iter().find(|window| {
                screen
                    .words(*window)
                    .is_ok_and(|words| words.contains("提取压缩(Zipped)文件夹"))
            })
        })?;
        window.bring_forward()?;
        screen.press_button(window, "提取")?;
        wait("解压完", 60, || {
            to.join(r"便携\AI7\portable.txt").exists().then_some(())
        })
    })();
    let _ = asked.kill();
    pause(1500);
    done
}

fn install(setup: &Path, more: &[&str]) -> Done {
    // `/D=` 要放在最后，而且不能加引号，所以整行自己拼。
    use std::os::windows::process::CommandExt;
    let done = Command::new(setup)
        .raw_arg(format!("/S {}", more.join(" ")))
        .status()
        .map_err(text)?;
    done.success()
        .then_some(())
        .ok_or(format!("安装程序报错：{done}"))
}

fn uninstall(what: &Installed) -> Done {
    if !what.program().exists() {
        return Ok(());
    }
    uninstall_from(&what.program_dir())?;
    if what.program_dir().exists() || what.registered()?.is_some() {
        return Err("卸载做完了，程序或者登记还在".into());
    }
    Ok(())
}

/// 静默卸载，等它真的做完。
///
/// 卸载程序另起一份自己来做，原来的马上退出。那一份先删程序，再删快捷方式和登记：只等程序没了就
/// 接着装，新的会装回老地方，刚写的登记也会被它删掉。所以要等那一份退出。
fn uninstall_from(place: &Path) -> Done {
    let before = desk::processes();
    let mut first = hidden(&place.join("uninstall.exe"))
        .arg("/S")
        .spawn()
        .map_err(text)?;
    let first_pid = first.id();
    let done = first.wait().map_err(text)?;
    if !done.success() {
        return Err(format!("卸载程序报错：{done}"));
    }
    wait("卸载程序做完", 60, || {
        let mut its = desk::processes();
        // 本来就在的，是以前用过同一个编号的进程拉起来的。
        its.retain(|one| one.parent == first_pid && before.iter().all(|had| had.pid != one.pid));
        its.is_empty().then_some(())
    })?;
    let program = place.join("AI7.exe");
    if program.exists() {
        return Err(format!("卸载做完了，{} 还在", program.display()));
    }
    Ok(())
}

fn run_and_wait(program: &Path, args: &[&str]) -> Done {
    let done = hidden(program).args(args).status().map_err(text)?;
    done.success()
        .then_some(())
        .ok_or(format!("{} 报错：{done}", program.display()))
}

/// 装上去的一个版本。
struct Installed {
    product: &'static str,
    name: &'static str,
    identifier: &'static str,
}

impl Installed {
    fn new(name: &'static str, identifier: &'static str) -> Self {
        Self {
            product: name,
            name,
            identifier,
        }
    }

    fn program_dir(&self) -> PathBuf {
        local().join("Programs").join(self.identifier)
    }

    fn program(&self) -> PathBuf {
        self.program_dir().join(format!("{}.exe", self.name))
    }

    fn data(&self) -> PathBuf {
        local().join(format!("{}.library", self.identifier))
    }

    fn browser(&self) -> PathBuf {
        local().join(self.identifier)
    }

    fn places(&self) -> [PathBuf; 3] {
        [self.program_dir(), self.data(), self.browser()]
    }

    /// “设置 → 应用”里登记的版本。
    fn registered(&self) -> Done<Option<String>> {
        let key = format!(
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\{}",
            self.product
        );
        let found = hidden(Path::new("reg"))
            .args(["query", &key, "/v", "DisplayVersion"])
            .output()
            .map_err(text)?;
        let words = String::from_utf8_lossy(&found.stdout).into_owned();
        // 没有登记时退出码是 1。别的都是没有查成，不能当成没有登记。
        match (found.status.code(), words.split_whitespace().last()) {
            (Some(0), Some(version)) => Ok(Some(version.to_owned())),
            (Some(1), _) => Ok(None),
            _ => Err(format!("查不了登记：{found:?}")),
        }
    }

    fn shortcuts(&self) -> Vec<PathBuf> {
        let link = format!("{}.lnk", self.product);
        let menu = env::var("APPDATA")
            .map(|roaming| Path::new(&roaming).join(r"Microsoft\Windows\Start Menu\Programs"));
        let desktop = env::var("USERPROFILE").map(|home| Path::new(&home).join("Desktop"));
        [menu, desktop]
            .into_iter()
            .flatten()
            .map(|place| place.join(&link))
            .filter(|link| link.exists())
            .collect()
    }

    fn is_installed(&self, version: &str) -> Done {
        if !self.program().exists() {
            return Err(format!("没有装在 {}", self.program().display()));
        }
        let program = format!("{}.exe", self.name);
        let wanted = [
            program.as_str(),
            "ai7-backend.exe",
            "licenses",
            "uninstall.exe",
        ];
        if names_in(&self.program_dir())? != wanted {
            return Err(format!(
                "装出来的文件不对：{:?}",
                names_in(&self.program_dir())?
            ));
        }
        match self.registered()? {
            Some(found) if found == version => {}
            found => return Err(format!("登记的版本应当是 {version}，实际是 {found:?}")),
        }
        if self.shortcuts().is_empty() {
            return Err("开始菜单里没有它".into());
        }
        Ok(())
    }
}

fn local() -> PathBuf {
    env::var_os("LOCALAPPDATA").expect("Windows 上总有").into()
}

/// 在 0.8.2 放稿件的地方摆几个假文件，看安装、卸载和软件会不会碰到它们。
/// 本来就有的一概不动，只核对没有变。
struct OldLibrary {
    made: Option<PathBuf>,
    before: Vec<(PathBuf, u64, SystemTime)>,
}

impl OldLibrary {
    fn places() -> [PathBuf; 2] {
        let roaming: PathBuf = env::var_os("APPDATA").expect("Windows 上总有").into();
        [local().join("ai7"), roaming.join("AI7")]
    }

    fn put(dir: &Path) -> Done<Self> {
        let [root, _] = Self::places();
        let made = if root.exists() {
            None
        } else {
            // 只有带着这个记号，`run.py` 才敢替我们收走假旧库。
            fs::write(dir.join("made-old-library"), "").map_err(text)?;
            let store = root.join("production").join("store");
            fs::create_dir_all(&store).map_err(text)?;
            fs::write(store.join("ai7.sqlite"), "假的旧库，谁也不该动它").map_err(text)?;
            fs::write(root.join("startup-data-location.json"), "{}").map_err(text)?;
            Some(root)
        };
        Ok(Self {
            made,
            before: Self::all()?,
        })
    }

    fn all() -> Done<Vec<(PathBuf, u64, SystemTime)>> {
        let mut found = Vec::new();
        for place in Self::places().iter().filter(|place| place.exists()) {
            found.extend(files_in(place)?);
        }
        Ok(found)
    }

    fn untouched(&self) -> Done {
        if Self::all()? != self.before {
            return Err("旧版放稿件的地方变了".into());
        }
        Ok(())
    }

    fn remove(self) -> Done {
        self.untouched()?;
        match self.made {
            Some(made) => fs::remove_dir_all(made).map_err(text),
            None => Ok(()),
        }
    }
}

/// 目录里的全部文件：路径、大小、改动时间。只读。
fn files_in(place: &Path) -> Done<Vec<(PathBuf, u64, SystemTime)>> {
    let mut found = Vec::new();
    for entry in fs::read_dir(place).map_err(text)? {
        let entry = entry.map_err(text)?;
        let about = entry.metadata().map_err(text)?;
        if about.is_dir() {
            found.extend(files_in(&entry.path())?);
        } else {
            found.push((entry.path(), about.len(), about.modified().map_err(text)?));
        }
    }
    found.sort();
    Ok(found)
}
