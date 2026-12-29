//! Mac 的桌面。看窗口、按键、点鼠标都请 `mac/hands.swift` 代办：只有它有“辅助功能”权限，
//! 每一下之前的核对也在它那里。驱动自己从 ssh 里跑，碰不到桌面。

use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::net::UnixStream,
    path::Path,
    process::Command,
    sync::{Mutex, PoisonError},
    time::Duration,
};

use serde_json::{Value, json};

use crate::bench::UNVERIFIED;

use super::{Button, Done, Key, Rect, added_mb, pause, printed, text, wait};

static HANDS: Mutex<Option<BufReader<UnixStream>>> = Mutex::new(None);

/// 接上替驱动按键的那个程序。它由 `run.py` 在桌面会话里启动。
pub fn connect(dir: &Path) -> Done {
    let stream = UnixStream::connect(dir.join("hands.sock"))
        .map_err(|_| "无法输入：替驱动按键的程序没有在桌面会话里运行")?;
    // 打开软件最多要等 30 秒。
    stream
        .set_read_timeout(Some(Duration::from_secs(40)))
        .map_err(text)?;
    *HANDS.lock().unwrap() = Some(BufReader::new(stream));
    Ok(())
}

pub fn disconnect() {
    *HANDS.lock().unwrap() = None;
}

/// 说一句，等回话。
pub fn ask(what: Value) -> Done<Value> {
    let mut hands = HANDS.lock().unwrap();
    let stream = hands.as_mut().ok_or("无法输入：没有接上替驱动按键的程序")?;
    let mut answer = String::new();
    let talked = writeln!(stream.get_mut(), "{what}").and_then(|()| stream.read_line(&mut answer));
    if !matches!(talked, Ok(1..)) {
        // 断了就不再用这条，免得下一句收到上一句的回话。
        *hands = None;
        return Err("无法输入：替驱动按键的程序没有回话".into());
    }
    heard(&answer)
}

fn heard(answer: &str) -> Done<Value> {
    let mut answer: Value = serde_json::from_str(answer).map_err(text)?;
    match answer["no"].as_str() {
        Some(why) => Err(why.into()),
        None => Ok(answer["ok"].take()),
    }
}

pub fn ready() -> Done {
    ask(json!({ "do": "ready" })).map(|_| ())
}

/// 锁屏要 Owner 亲手按 ⌃⌘Q，这里只等。
pub fn lock_screen() -> Done {
    wait("Owner 锁上屏幕", 120, || {
        ready().is_err_and(|why| why.contains("锁着")).then_some(())
    })
}

// ---- 窗口 ----

/// 一个程序的一个窗口，或者窗口上挂着的对话框。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Window {
    pid: u32,
    id: u64,
}

#[derive(serde::Deserialize)]
struct Seen {
    window: u64,
    role: String,
    title: String,
    place: [i32; 4],
}

impl Window {
    /// 这个程序现在有的窗口，最上面的在前。
    pub fn all_of(pid: u32) -> Vec<Window> {
        let all = Self::seen(pid).unwrap_or_default();
        all.iter()
            .map(|one| Window {
                pid,
                id: one.window,
            })
            .collect()
    }

    fn seen(pid: u32) -> Done<Vec<Seen>> {
        let all = ask(json!({ "do": "windows", "pid": pid }))?;
        serde_json::from_value(all).map_err(text)
    }

    fn now(self) -> Option<Seen> {
        let all = Self::seen(self.pid).ok()?;
        all.into_iter().find(|one| one.window == self.id)
    }

    pub fn foreground() -> Window {
        let front = ask(json!({ "do": "front" })).unwrap_or_default();
        Window {
            pid: front["pid"].as_u64().unwrap_or(0) as u32,
            id: front["window"].as_u64().unwrap_or(0),
        }
    }

    pub fn title(self) -> String {
        self.now().map(|one| one.title).unwrap_or_default()
    }

    /// 是哪一种：`AXWindow` 是平常的窗口，`AXSheet` 是挂在窗口上的对话框。
    pub fn class(self) -> String {
        self.now().map(|one| one.role).unwrap_or_default()
    }

    pub fn exists(self) -> bool {
        self.now().is_some()
    }

    pub fn rect(self) -> Rect {
        self.now().map(|one| rect(one.place)).unwrap_or_default()
    }

    /// 看得见页面的那一块（不算标题栏）在屏幕上的位置。
    pub fn inside(self) -> Rect {
        let controls = self.controls(40).unwrap_or_default();
        seen_part(&controls).unwrap_or_default()
    }

    pub fn hidden_frame(self) -> i32 {
        0
    }

    fn act(self, what: Value) -> Done {
        let mut what = what;
        what["pid"] = json!(self.pid);
        what["window"] = json!(self.id);
        ask(what).map(|_| ())
    }

    /// 把页面那一块调到这么大，放在菜单栏下面的左上角。
    pub fn resize_inside(self, width: i32, height: i32) -> Done {
        let (outer, inner) = (self.rect(), self.inside());
        let frame = (
            (outer.right - outer.left) - (inner.right - inner.left),
            (outer.bottom - outer.top) - (inner.bottom - inner.top),
        );
        let room = work_area();
        self.place(room.left, room.top, width + frame.0, height + frame.1)?;
        let inner = self.inside();
        let got = (inner.right - inner.left, inner.bottom - inner.top);
        if got != (width, height) {
            return Err(format!("窗口调不到 {width}×{height}，实际是 {got:?}"));
        }
        Ok(())
    }

    fn place(self, x: i32, y: i32, w: i32, h: i32) -> Done {
        self.act(json!({ "do": "place", "x": x, "y": y, "w": w, "h": h }))?;
        pause(500);
        Ok(())
    }

    pub fn minimize(self) -> Done {
        self.act(json!({ "do": "minimize" }))?;
        pause(900);
        Ok(())
    }

    /// 占满菜单栏和程序坞以外的地方。不用绿色按钮，那个会切到单独的一屏。
    pub fn fill(self) -> Done {
        let room = work_area();
        let (width, height) = (room.right - room.left, room.bottom - room.top);
        self.place(room.left, room.top, width, height)
    }

    /// 接着就会另外调大小，这里不用做什么。
    pub fn unfill(self) -> Done {
        Ok(())
    }

    /// 请它到前台来，并核对结果。
    pub fn bring_forward(self) -> Done {
        wait("窗口到前台", 5, || {
            if Window::foreground() != self {
                let _ = self.act(json!({ "do": "raise" }));
                pause(200);
            }
            (Window::foreground() == self).then_some(())
        })
        .map_err(|why| format!("无法输入：{why}"))
    }

    /// 键盘现在是不是到这个窗口。窗口上挂着对话框时也算不是，要另拿对话框来核对。
    pub fn takes_keys(self) -> Done {
        self.act(json!({ "do": "takes_keys" }))
    }

    pub fn close(self) {
        let _ = self.act(json!({ "do": "close" }));
    }

    /// 窗口里的控件，从外到里，最多这么多个。
    pub fn controls(self, most: usize) -> Done<Vec<Control>> {
        controls(self.pid, self.id, most)
    }
}

/// 软件自己的窗口，不算它弹出来的对话框。
pub fn main_window(pid: u32) -> Option<Window> {
    Window::seen(pid)
        .ok()?
        .iter()
        .find(|one| one.role == "AXWindow" && one.title.starts_with("AI7"))
        .map(|one| Window {
            pid,
            id: one.window,
        })
}

/// 等软件窗口上挂出对话框，键盘也到了它那里。
pub fn sheet_of(pid: u32, seconds: u64) -> Done<Window> {
    wait("窗口上的对话框", seconds, || {
        let sheet = Window::seen(pid)
            .ok()?
            .iter()
            .find(|one| one.role == "AXSheet")
            .map(|one| Window {
                pid,
                id: one.window,
            })?;
        sheet.takes_keys().is_ok().then_some(sheet)
    })
    .map_err(|why| {
        // 说清当时有哪些窗口、键盘在哪一个。窗口标题只有 AI7 自己的。
        let all: Vec<_> = Window::seen(pid)
            .unwrap_or_default()
            .into_iter()
            .map(|one| {
                let window = Window {
                    pid,
                    id: one.window,
                };
                (one.window, one.role, one.title, window.takes_keys())
            })
            .collect();
        let front = ask(json!({ "do": "front" }));
        let mut inside: Vec<_> = controls(pid, 0, 20_000)
            .unwrap_or_default()
            .into_iter()
            .filter(|one| !one.role.contains("Menu") && !one.role.contains("StaticText"))
            .map(|one| format!("{}{} {}", " ".repeat(one.depth), one.role, one.name))
            .collect();
        inside.truncate(120);
        format!("{why}；窗口 {all:?}；前台 {front:?}；控件 {inside:?}")
    })
}

/// `AXWebArea` 是整篇稿子，有几十万点高；看得见的是装着它的那个滚动区。
fn seen_part(all: &[Control]) -> Option<Rect> {
    let page = all.iter().position(|one| one.role == "AXWebArea")?;
    let around = all[..page]
        .iter()
        .rfind(|one| one.depth < all[page].depth)?;
    (around.role == "AXScrollArea").then(|| rect(around.place))
}

fn rect([x, y, width, height]: [i32; 4]) -> Rect {
    Rect {
        left: x,
        top: y,
        right: x + width,
        bottom: y + height,
    }
}

// ---- 控件 ----

/// 读屏软件看到的一个控件。
#[derive(Debug, Clone, serde::Deserialize)]
pub struct Control {
    pub depth: usize,
    pub role: String,
    pub name: String,
    pub value: String,
    pub enabled: bool,
    pub focused: bool,
    place: [i32; 4],
}

/// 一本长稿有一千多个，够用了。
const ALL: usize = 20_000;

fn controls(pid: u32, window: u64, most: usize) -> Done<Vec<Control>> {
    let all = ask(json!({ "do": "tree", "pid": pid, "window": window, "most": most }))?;
    serde_json::from_value(all).map_err(text)
}

/// 窗口里的全部文字，一行一个控件。
pub fn words(window: Window) -> Done<String> {
    let mut found = String::new();
    for one in window.controls(ALL)? {
        for part in [one.name, one.value] {
            if !part.is_empty() {
                found.push_str(&part);
                found.push('\n');
            }
        }
    }
    Ok(found)
}

/// 屏幕上方菜单栏以外，现在开着的菜单里有哪几项。
pub fn open_menu(pid: u32) -> Done<Vec<String>> {
    Ok(menu_items(&controls(pid, 0, ALL)?))
}

/// 点现在开着的菜单里的一项。
pub fn choose(window: Window, name: &str) -> Done {
    let all = controls(window.pid, 0, ALL)?;
    let item = below_bar(&all)
        .into_iter()
        .find(|one| one.role == "AXMenuItem" && one.name == name)
        .ok_or_else(|| format!("菜单里没有“{name}”"))?;
    click_control(window, item, Button::Left)
}

fn menu_items(all: &[Control]) -> Vec<String> {
    below_bar(all)
        .into_iter()
        .filter(|one| one.role == "AXMenuItem" && !one.name.is_empty())
        .map(|one| one.name.clone())
        .collect()
}

/// 菜单栏以外的控件。
fn below_bar(all: &[Control]) -> Vec<&Control> {
    let mut in_bar = None;
    let mut found = Vec::new();
    for one in all {
        if in_bar.is_some_and(|depth| one.depth <= depth) {
            in_bar = None;
        }
        if one.role == "AXMenuBar" {
            in_bar = Some(one.depth);
        }
        if in_bar.is_none() {
            found.push(one);
        }
    }
    found
}

/// 点得动的按钮，用鼠标点它的正中间。名字给几种写法，碰到哪个算哪个。
pub fn press_button(window: Window, names: &[&str]) -> Done {
    let button =
        wait(&format!("按钮 {names:?}"), 10, || {
            window.controls(ALL).ok()?.into_iter().find(|one| {
                one.role == "AXButton" && one.enabled && names.contains(&one.name.as_str())
            })
        })?;
    click_control(window, &button, Button::Left)
}

pub fn click_control(window: Window, control: &Control, button: Button) -> Done {
    let [x, y, width, height] = control.place;
    click(window, x + width / 2, y + height / 2, button)
}

// ---- 键盘鼠标 ----

/// 美式键盘上的物理键码。拼音输入法也按这个排。
fn code(key: Key) -> Done<u16> {
    const LETTERS: [u16; 26] = [
        0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16,
        6,
    ];
    const DIGITS: [u16; 10] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25];
    const FUNCTIONS: [u16; 12] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111];
    Ok(match key {
        Key::Main => 55,
        Key::Control => 59,
        Key::Shift => 56,
        Key::Alt => 58,
        Key::Back => 51,
        Key::Delete => 117,
        Key::Right => 124,
        Key::Space => 49,
        Key::Escape => 53,
        Key::Return => 36,
        Key::F(number @ 1..=12) => FUNCTIONS[usize::from(number) - 1],
        Key::Char('\'') => 39,
        Key::Char('=') => 24,
        Key::Char('[') => 33,
        Key::Char(letter @ 'a'..='z') => LETTERS[letter as usize - 'a' as usize],
        Key::Char(digit @ '0'..='9') => DIGITS[digit as usize - '0' as usize],
        _ => return Err(format!("没有这个键：{key:?}")),
    })
}

const DOWN: u16 = 125;
const UP: u16 = 126;

fn tap(to: Window, held: &[u16], key: u16) -> Done {
    to.act(json!({ "do": "press", "key": key, "held": held }))
}

/// 按一下，前面几个键一直按着。
pub fn press(to: Window, held: &[Key], key: Key) -> Done {
    let held = held
        .iter()
        .map(|&key| code(key))
        .collect::<Done<Vec<_>>>()?;
    tap(to, &held, code(key)?)?;
    pause(25);
    Ok(())
}

/// 稿件的最前面、最后面。
pub fn to_start(to: Window) -> Done {
    tap(to, &[code(Key::Main)?], UP)
}

pub fn to_end(to: Window) -> Done {
    tap(to, &[code(Key::Main)?], DOWN)
}

/// 逐键敲一串小写字母、数字或空格。开着中文输入法，敲进去的就是拼音。
pub fn keys(to: Window, letters: &str, every_ms: u64) -> Done {
    for letter in letters.chars() {
        let key = match letter {
            ' ' => Key::Space,
            _ => Key::Char(letter),
        };
        tap(to, &[], code(key)?)?;
        pause(every_ms);
    }
    Ok(())
}

/// 直接送字，不经过键盘布局。
pub fn characters(to: Window, what: &str) -> Done {
    for one in what.chars() {
        to.act(json!({ "do": "type", "text": one }))?;
        pause(8);
    }
    Ok(())
}

/// 在屏幕上的这一点按一下鼠标。那一点上必须就是这个窗口的程序。
pub fn click(to: Window, x: i32, y: i32, button: Button) -> Done {
    let right = matches!(button, Button::Right);
    to.act(json!({ "do": "click", "x": x, "y": y, "right": right }))?;
    pause(60);
    Ok(())
}

/// 正数往回滚，负数往下滚。
pub fn wheel(to: Window, x: i32, y: i32, notches: i32) -> Done {
    // Windows 滚一格是三行。
    to.act(json!({ "do": "wheel", "x": x, "y": y, "lines": notches * 3 }))
}

// ---- 输入法 ----

const PINYIN: &str = "com.apple.inputmethod.SCIM.ITABC";
pub const LATIN: &str = "com.apple.keylayout.US";

/// 用系统自带的简体拼音。
pub fn pinyin() -> Done {
    input(PINYIN)
}

/// 用英文键盘。
pub fn latin() -> Done {
    input(LATIN)
}

/// 原来用的那个，代按的程序退出时换回去。
fn input(name: &str) -> Done {
    ask(json!({ "do": "input", "use": name })).map(|_| ())
}

// ---- 剪贴板 ----

pub fn copy(what: &str) -> Done {
    ask(json!({ "do": "copy", "text": what })).map(|_| ())
}

/// 剪贴板换过几次内容。不看内容：别的软件放进去的，看了系统会弹框问人。
pub fn copies() -> Done<u64> {
    ask(json!({ "do": "copies" }))?
        .as_u64()
        .ok_or("数不出来".into())
}

// ---- 屏幕 ----

fn screen() -> Value {
    ask(json!({ "do": "screen" })).unwrap_or_default()
}

/// 除去菜单栏和程序坞还剩多大。
pub fn work_area() -> Rect {
    let room = serde_json::from_value(screen()["room"].clone());
    room.map(rect).unwrap_or_default()
}

/// 屏幕放大多少，按百分数。高分屏是 200。
pub fn scale() -> u32 {
    (screen()["scale"].as_f64().unwrap_or(1.0) * 100.0) as u32
}

/// 不录屏，不要那个权限。记下最前面那个 AI7 窗口里有哪些控件，出错时够看。
/// 不记菜单栏：苹果菜单里有 Owner 最近打开的文件。
pub fn picture(to: &Path) -> Done {
    let all = controls(Window::foreground().pid, 0, ALL)?;
    let lines: Vec<_> = below_bar(&all)
        .into_iter()
        .filter(|one| !(one.name.is_empty() && one.value.is_empty()) || one.focused)
        .map(|one| {
            format!(
                "{}{} “{}” “{}” {:?}{}",
                "  ".repeat(one.depth),
                one.role,
                one.name,
                one.value,
                one.place,
                if one.focused { " 有焦点" } else { "" }
            )
        })
        .collect();
    fs::write(to, lines.join("\n")).map_err(text)
}

/// 页面上的一点，换成屏幕上的一点要乘多少。这里都按点数，高分屏也一样。
pub fn screen_units(_: f64) -> f64 {
    1.0
}

// ---- 进程 ----

/// 驱动打开的一个软件。由系统来打开，不是驱动的子进程。
pub struct Running(Process);

impl Running {
    pub fn pid(&self) -> u32 {
        self.0.pid
    }

    pub fn gone(&mut self) -> bool {
        !self.0.alive()
    }

    pub fn kill(&mut self) {
        let _ = kill(self.0.pid);
    }
}

/// `program` 是整个 `.app`。
pub fn launch(program: &Path, args: &[&Path], env: &[(&str, String)]) -> Done<Running> {
    let env: HashMap<_, _> = env.iter().map(|(name, value)| (*name, value)).collect();
    let pid = ask(json!({ "do": "open", "app": program, "args": args, "env": env }))?;
    let pid = pid.as_u64().ok_or("没有说打开的是哪一个")? as u32;
    running(pid)
}

/// 接手一个已经开着的，例如 Owner 自己打开的那个。
pub fn running(pid: u32) -> Done<Running> {
    let all = processes().ok_or(format!("{UNVERIFIED}列不出进程"))?;
    let found = all.into_iter().find(|one| one.pid == pid);
    found.map(Running).ok_or("打开就退出了".into())
}

/// Owner 自己打开的 AI7：编号，和放在哪里。
pub fn opened_by_hand(app: &str) -> Option<u32> {
    let all = ask(json!({ "do": "running" })).ok()?;
    let found = all.as_array()?.iter().find(|one| one["app"] == app)?;
    Some(found["pid"].as_u64()? as u32)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    pub parent: u32,
    pub name: String,
    /// 什么时候开始的。编号会给后来的进程再用，要连着这个才认得出是不是同一个。
    started: String,
}

/// 列一次最多等多久。平常几十毫秒就完。
const LIST_WITHIN: Duration = Duration::from_secs(5);

/// 现在的全部进程。`ps` 出了错、几秒没有回来，就是没读到，返回空的：半截的单子上没有，不等于没有。
///
/// `ps` 自己不在里面：它也是驱动拉起来的，列完就退，再去读它的内存就读不到。
/// 一次只列一份：两处同时列，会把对方的 `ps` 列进来。
pub fn processes() -> Option<Vec<Process>> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _alone = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let mut ps = Command::new("/bin/ps");
    ps.args(["-axo", "pid=,ppid=,lstart=,comm="])
        .env("LC_ALL", "C");
    let (itself, listed) = printed(&mut ps, LIST_WITHIN)?;
    let mut all: Vec<Process> = String::from_utf8_lossy(&listed)
        .lines()
        .filter_map(process)
        .collect();
    all.retain(|one| one.pid != itself);
    Some(all)
}

/// `  501     1 Thu Dec 24 21:00:00 2026     /路径/程序`
fn process(line: &str) -> Option<Process> {
    let mut rest = line;
    let mut word = || {
        rest = rest.trim_start();
        let end = rest.find(' ')?;
        let (word, more) = rest.split_at(end);
        rest = more;
        Some(word)
    };
    let (pid, parent) = (word()?.parse().ok()?, word()?.parse().ok()?);
    let started = [word()?, word()?, word()?, word()?, word()?].join(" ");
    let name = rest.trim().rsplit('/').next()?.to_owned();
    Some(Process {
        pid,
        parent,
        name,
        started,
    })
}

unsafe extern "C" {
    /// 这个进程替谁干活。“活动监视器”就是这样把网页内核的进程算到软件头上的。没有公开。
    fn responsibility_get_pid_responsible_for_pid(pid: i32) -> i32;
    fn proc_pid_rusage(pid: i32, flavor: i32, into: *mut u64) -> i32;
}

/// 它自己和它拉起来的全部进程。网页内核的几个由系统代为拉起，要问系统它们替谁干活。没读到是空的。
pub fn family(pid: u32) -> Vec<Process> {
    let all = processes().unwrap_or_default();
    let mut found: Vec<Process> = all.iter().filter(|one| one.pid == pid).cloned().collect();
    let mut at = 0;
    while at < found.len() {
        let parent = found[at].pid;
        for one in &all {
            let webkit = one.name.starts_with("com.apple.WebKit")
                && unsafe { responsibility_get_pid_responsible_for_pid(one.pid as i32) }
                    == parent as i32;
            if (one.parent == parent || webkit) && !found.contains(one) {
                found.push(one.clone());
            }
        }
        at += 1;
    }
    found
}

impl Process {
    /// 没读到的不能说它没了。
    pub fn alive(&self) -> bool {
        processes().is_none_or(|all| all.contains(self))
    }
}

/// 同上。
pub fn alive(pid: u32) -> bool {
    processes().is_none_or(|all| all.iter().any(|one| one.pid == pid))
}

pub fn kill(pid: u32) -> Done {
    let done = Command::new("/bin/kill")
        .args(["-9", &pid.to_string()])
        .status()
        .map_err(text)?;
    done.success().then_some(()).ok_or("结束不了".into())
}

/// 这些进程一共占多少兆内存，和“活动监视器”里的“内存”一栏同一个口径。
/// 没量全的那次不算，返回空的，见 `added_mb`。
pub fn memory_mb(pids: &[Process]) -> Option<u64> {
    let of = |pid: u32| {
        // 系统头文件里的 `rusage_info_v0`，第十个数是 `ri_phys_footprint`。
        let mut usage = [0u64; 12];
        let read = unsafe { proc_pid_rusage(pid as i32, 0, usage.as_mut_ptr()) };
        (read == 0).then_some(usage[9])
    };
    added_mb(pids.iter().map(|one| of(one.pid)))
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixListener;

    use super::*;

    #[test]
    fn keys_are_the_physical_ones() {
        let codes = |keys: &str| -> Vec<u16> {
            keys.chars()
                .map(|key| code(Key::Char(key)).unwrap())
                .collect()
        };
        // 对照系统头文件 `HIToolbox/Events.h`。
        assert_eq!(codes("nihao"), [45, 34, 4, 0, 31]);
        assert_eq!(codes("xcvz2'"), [7, 8, 9, 6, 19, 39]);
        assert_eq!(code(Key::F(5)).unwrap(), 96);
        assert!(code(Key::Char('，')).is_err());
        assert!(code(Key::F(13)).is_err());
    }

    #[test]
    fn a_refusal_is_never_taken_for_done() {
        assert_eq!(
            heard(r#"{"no":"无法输入：屏幕锁着"}"#),
            Err("无法输入：屏幕锁着".into())
        );
        assert_eq!(heard(r#"{"ok":7}"#), Ok(json!(7)));
        assert!(heard("").is_err());
    }

    #[test]
    fn no_helper_or_a_silent_one_means_no_input() {
        let dir = ai7_tests::new_data_dir();
        // 套接字的名字不能太长。
        let short = std::env::temp_dir().join(format!("t{}", std::process::id()));
        fs::create_dir_all(&short).unwrap();
        assert!(connect(&short).unwrap_err().starts_with("无法输入"));

        let listener = UnixListener::bind(short.join("hands.sock")).unwrap();
        connect(&short).unwrap();
        drop(listener.accept().unwrap());
        let window = Window { pid: 1, id: 1 };
        assert!(
            characters(window, "字")
                .unwrap_err()
                .starts_with("无法输入")
        );
        // 断了以后，接着的每一下也都要拒绝。
        assert!(
            press(window, &[], Key::Back)
                .unwrap_err()
                .starts_with("无法输入")
        );
        fs::remove_dir_all(short).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn processes_are_told_apart() {
        let _alone = crate::desk::tests::alone();
        let _held = crate::desk::tests::some_memory();
        let one = process("  501     1 Thu Dec 24 21:00:00 2026     /Applications/A B.app/C D");
        let one = one.unwrap();
        assert_eq!((one.pid, one.parent, one.name.as_str()), (501, 1, "C D"));
        let own = family(std::process::id());
        assert!(own[0].alive());
        assert!(memory_mb(&own).is_some_and(|all| all > 0));
    }

    #[test]
    fn listing_processes_does_not_list_the_lister() {
        let _alone = crate::desk::tests::alone();
        let own = std::process::id();
        let list = || {
            let all = processes().unwrap();
            assert!(all.iter().any(|one| one.pid == own));
            assert!(all.iter().all(|one| one.parent != own || one.name != "ps"));
        };
        std::thread::scope(|both| {
            both.spawn(list);
            both.spawn(list);
        });
    }

    #[test]
    fn only_the_menu_that_popped_up_counts() {
        let control = |depth, role: &str, name: &str| Control {
            depth,
            role: role.into(),
            name: name.into(),
            value: String::new(),
            enabled: true,
            focused: false,
            place: [0; 4],
        };
        let all = [
            control(0, "AXApplication", "AI7"),
            control(1, "AXMenuBar", ""),
            control(2, "AXMenuItem", "文件"),
            control(1, "AXWindow", "AI7"),
            control(2, "AXMenu", ""),
            control(3, "AXMenuItem", "拷贝"),
            control(3, "AXMenuItem", ""),
        ];
        assert_eq!(menu_items(&all), ["拷贝"]);
        // 菜单栏里有 Owner 最近打开的文件，留证据时也不能带上。
        assert!(below_bar(&all).iter().all(|one| one.name != "文件"));
    }

    #[test]
    fn a_long_page_is_only_as_big_as_the_window_shows() {
        let control = |depth, role: &str, place| Control {
            depth,
            role: role.into(),
            name: String::new(),
            value: String::new(),
            enabled: true,
            focused: false,
            place,
        };
        let mut all = vec![
            control(1, "AXWindow", [320, 114, 1280, 801]),
            control(3, "AXGroup", [320, 146, 1280, 769]),
            control(4, "AXScrollArea", [320, 146, 1280, 769]),
            control(5, "AXWebArea", [320, -26524, 1280, 82384]),
        ];
        assert_eq!(seen_part(&all), Some(rect([320, 146, 1280, 769])));
        // 打印对话框开着时没有滚动区，不能拿整篇稿子充数。
        all.remove(2);
        assert_eq!(seen_part(&all), None);
    }
}
