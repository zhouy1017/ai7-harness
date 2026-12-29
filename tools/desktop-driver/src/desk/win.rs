//! Windows 的桌面。键盘鼠标只走 `SendInput`，和人按下去是同一条路。

use std::{
    fs::File,
    io::BufWriter,
    mem::size_of,
    path::Path,
    process::{Child, Command},
};

use windows::{
    Win32::{
        Devices::Display::*,
        Foundation::*,
        Graphics::Gdi::*,
        System::{
            DataExchange::*, Diagnostics::ToolHelp::*, JobObjects::*, Memory::*, ProcessStatus::*,
            RemoteDesktop::*, StationsAndDesktops::*, Threading::*,
        },
        UI::{HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    },
    core::{BOOL, PWSTR},
};

use super::{Button, Done, Key, Rect, pause, text, wait};
use crate::screen::Screen;

/// 这个会话现在收不收得到键盘鼠标。
pub fn ready() -> Done {
    let refuse = |why: &str| Err(format!("无法输入：{why}"));
    let mut own = 0;
    unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut own) }.map_err(text)?;
    if own == 0 {
        return refuse("没有桌面会话");
    }
    if own != unsafe { WTSGetActiveConsoleSessionId() } {
        return refuse("这个会话不在屏幕上");
    }
    if locked(own)? {
        return refuse("屏幕锁着");
    }
    let Ok(desktop) =
        (unsafe { OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS) })
    else {
        return refuse("现在是系统的安全桌面");
    };
    let mut name = [0u16; 64];
    let read = unsafe {
        GetUserObjectInformationW(
            HANDLE(desktop.0),
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of::<[u16; 64]>() as u32,
            None,
        )
    };
    let _ = unsafe { CloseDesktop(desktop) };
    read.map_err(text)?;
    if utf16(&name) != "Default" {
        return refuse("现在是系统的安全桌面");
    }
    Ok(())
}

fn locked(session: u32) -> Done<bool> {
    let (mut buffer, mut size) = (PWSTR::null(), 0);
    unsafe {
        WTSQuerySessionInformationW(None, session, WTSSessionInfoEx, &mut buffer, &mut size)
            .map_err(text)?;
        let info = &*buffer.0.cast::<WTSINFOEXW>();
        let flags = info.Data.WTSInfoExLevel1.SessionFlags;
        WTSFreeMemory(buffer.0.cast());
        Ok(flags == WTS_SESSIONSTATE_LOCK as i32)
    }
}

pub fn lock_screen() -> Done {
    unsafe { windows::Win32::System::Shutdown::LockWorkStation() }.map_err(text)
}

impl From<RECT> for Rect {
    fn from(from: RECT) -> Self {
        Self {
            left: from.left,
            top: from.top,
            right: from.right,
            bottom: from.bottom,
        }
    }
}

fn utf16(text: &[u16]) -> String {
    let end = text.iter().position(|&unit| unit == 0);
    String::from_utf16_lossy(&text[..end.unwrap_or(text.len())])
}

// ---- 窗口 ----

/// 一个程序的一个窗口。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Window(pub HWND);

impl Window {
    /// 这个程序现在看得见的顶层窗口，最上面的在前。
    pub fn all_of(pid: u32) -> Vec<Window> {
        Self::all()
            .into_iter()
            .filter(|window| window.pid() == pid)
            .collect()
    }

    pub fn all() -> Vec<Window> {
        extern "system" fn add(window: HWND, list: LPARAM) -> BOOL {
            let list = unsafe { &mut *(list.0 as *mut Vec<Window>) };
            if unsafe { IsWindowVisible(window) }.as_bool() {
                list.push(Window(window));
            }
            true.into()
        }
        let mut list: Vec<Window> = Vec::new();
        let _ = unsafe { EnumWindows(Some(add), LPARAM(&raw mut list as isize)) };
        list
    }

    pub fn foreground() -> Window {
        Window(unsafe { GetForegroundWindow() })
    }

    pub fn pid(self) -> u32 {
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(self.0, Some(&mut pid)) };
        pid
    }

    pub fn title(self) -> String {
        let mut name = [0; 256];
        unsafe { GetWindowTextW(self.0, &mut name) };
        utf16(&name)
    }

    pub fn class(self) -> String {
        let mut name = [0; 128];
        unsafe { GetClassNameW(self.0, &mut name) };
        utf16(&name)
    }

    /// 对话框挡在前面时，后面的窗口点不动。
    pub fn enabled(self) -> bool {
        unsafe { IsWindowEnabled(self.0) }.as_bool()
    }

    pub fn exists(self) -> bool {
        unsafe { IsWindow(Some(self.0)) }.as_bool()
    }

    pub fn rect(self) -> Rect {
        let mut rect = RECT::default();
        let _ = unsafe { GetWindowRect(self.0, &mut rect) };
        rect.into()
    }

    /// 里面那一块（不算边框和标题栏）在屏幕上的位置。
    pub fn inside(self) -> Rect {
        let (mut rect, mut corner) = (RECT::default(), POINT::default());
        unsafe {
            let _ = GetClientRect(self.0, &mut rect);
            let _ = ClientToScreen(self.0, &mut corner);
        }
        Rect {
            left: corner.x,
            top: corner.y,
            right: corner.x + rect.right,
            bottom: corner.y + rect.bottom,
        }
    }

    /// 边框有 8 个像素（放大时更多）是看不见的，伸到屏幕外面不要紧。
    pub fn hidden_frame(self) -> i32 {
        8 * unsafe { GetDpiForWindow(self.0) } as i32 / 96
    }

    /// 把里面那一块调到这么大（物理像素），放在屏幕左上角。
    pub fn resize_inside(self, width: i32, height: i32) -> Done {
        let (outer, inner) = (self.rect(), self.inside());
        let frame = (
            (outer.right - outer.left) - (inner.right - inner.left),
            (outer.bottom - outer.top) - (inner.bottom - inner.top),
        );
        unsafe {
            SetWindowPos(
                self.0,
                None,
                0,
                0,
                width + frame.0,
                height + frame.1,
                SWP_NOZORDER,
            )
        }
        .map_err(text)?;
        pause(300);
        Ok(())
    }

    fn show(self, how: SHOW_WINDOW_CMD) -> Done {
        let _ = unsafe { ShowWindow(self.0, how) };
        pause(400);
        Ok(())
    }

    pub fn minimize(self) -> Done {
        self.show(SW_MINIMIZE)
    }

    /// 占满屏幕。
    pub fn fill(self) -> Done {
        self.show(SW_MAXIMIZE)
    }

    pub fn unfill(self) -> Done {
        self.show(SW_RESTORE)
    }

    /// 请它到前台来。系统可能不让，所以要核对结果。
    pub fn bring_forward(self) -> Done {
        ready()?;
        wait("窗口到前台", 5, || {
            if Window::foreground() == self {
                return Some(());
            }
            unsafe {
                if IsIconic(self.0).as_bool() {
                    let _ = ShowWindow(self.0, SW_RESTORE);
                }
                // 刚有过输入的程序才准换前台：先动一下没有作用的键。
                send(&[key_event(0, 0x7f, KEYEVENTF_SCANCODE)]);
                let _ = SetForegroundWindow(self.0);
            }
            pause(100);
            (Window::foreground() == self).then_some(())
        })
        .map_err(|why| format!("无法输入：{why}，前台是“{}”", Window::foreground().title()))
    }

    /// 键盘现在是不是到这个窗口。对话框的主人是它也算不是，要另拿对话框来核对。
    pub fn takes_keys(self) -> Done {
        ready()?;
        let front = Window::foreground();
        if front == self {
            return Ok(());
        }
        Err(format!(
            "无法输入：要输入到“{}”，前台却是“{}”",
            self.title(),
            front.title()
        ))
    }

    pub fn close(self) {
        let _ = unsafe { PostMessageW(Some(self.0), WM_CLOSE, WPARAM(0), LPARAM(0)) };
    }
}

// ---- 键盘鼠标 ----

fn send(events: &[INPUT]) -> u32 {
    unsafe { SendInput(events, size_of::<INPUT>() as i32) }
}

fn key_event(key: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(key),
                wScan: scan,
                dwFlags: flags,
                ..Default::default()
            },
        },
    }
}

/// 物理键码。输入法看到的和真键盘一样。
fn physical(key: VIRTUAL_KEY, up: bool) -> INPUT {
    let scan = unsafe { MapVirtualKeyW(key.0.into(), MAPVK_VK_TO_VSC) } as u16;
    let mut flags = KEYEVENTF_SCANCODE;
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    let extended = [
        VK_LEFT, VK_RIGHT, VK_UP, VK_DOWN, VK_HOME, VK_END, VK_PRIOR, VK_NEXT, VK_DELETE,
    ];
    if extended.contains(&key) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    key_event(0, scan, flags)
}

fn deliver(to: Window, events: &[INPUT]) -> Done {
    to.takes_keys()?;
    if send(events) as usize != events.len() {
        return Err("无法输入：系统没有收下按键".into());
    }
    Ok(())
}

fn code(key: Key) -> VIRTUAL_KEY {
    match key {
        Key::Main => VK_CONTROL,
        Key::Shift => VK_SHIFT,
        Key::Alt => VK_MENU,
        Key::Back => VK_BACK,
        Key::Delete => VK_DELETE,
        Key::Left => VK_LEFT,
        Key::Right => VK_RIGHT,
        Key::Space => VK_SPACE,
        Key::Escape => VK_ESCAPE,
        Key::Return => VK_RETURN,
        Key::F(number) => VIRTUAL_KEY(VK_F1.0 + u16::from(number) - 1),
        Key::Char('\'') => VK_OEM_7,
        Key::Char('=') => VK_OEM_PLUS,
        Key::Char('[') => VK_OEM_4,
        Key::Char(letter) => VIRTUAL_KEY(letter.to_ascii_uppercase() as u16),
    }
}

/// 稿件的最前面、最后面。
pub fn to_start(to: Window) -> Done {
    tap(to, &[VK_CONTROL], VK_HOME)
}

pub fn to_end(to: Window) -> Done {
    tap(to, &[VK_CONTROL], VK_END)
}

/// 按一下，前面几个键一直按着。
pub fn press(to: Window, held: &[Key], key: Key) -> Done {
    let held: Vec<_> = held.iter().map(|&key| code(key)).collect();
    tap(to, &held, code(key))
}

fn tap(to: Window, held: &[VIRTUAL_KEY], key: VIRTUAL_KEY) -> Done {
    let mut events: Vec<_> = held.iter().map(|&key| physical(key, false)).collect();
    events.extend([physical(key, false), physical(key, true)]);
    events.extend(held.iter().rev().map(|&key| physical(key, true)));
    deliver(to, &events)?;
    pause(25);
    Ok(())
}

/// 逐键敲一串小写字母、数字或空格。开着中文输入法，敲进去的就是拼音。
pub fn keys(to: Window, letters: &str, every_ms: u64) -> Done {
    for letter in letters.chars() {
        let key = match letter {
            ' ' => VK_SPACE,
            _ => code(Key::Char(letter)),
        };
        deliver(to, &[physical(key, false), physical(key, true)])?;
        pause(every_ms);
    }
    Ok(())
}

/// 直接送字，不经过输入法。
pub fn characters(to: Window, what: &str) -> Done {
    for unit in what.encode_utf16() {
        let down = key_event(0, unit, KEYEVENTF_UNICODE);
        let up = key_event(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
        deliver(to, &[down, up])?;
        pause(8);
    }
    Ok(())
}

/// 在屏幕上的这一点按一下鼠标。那一点上必须就是这个窗口。
pub fn click(to: Window, x: i32, y: i32, button: Button) -> Done {
    move_mouse(to, x, y)?;
    let button = match button {
        Button::Left => MOUSEEVENTF_LEFTDOWN,
        Button::Right => MOUSEEVENTF_RIGHTDOWN,
    };
    let up = MOUSE_EVENT_FLAGS(button.0 << 1);
    for flags in [button, up] {
        if send(&[mouse_event(0, 0, 0, flags)]) != 1 {
            return Err("无法输入：系统没有收下鼠标".into());
        }
        pause(20);
    }
    pause(60);
    Ok(())
}

/// 按住左键从一点拖到另一点。拖的途中系统会在指针下放一张影子，所以只在起点核对窗口。
///
/// 先只挪几个像素，等 `begun` 说拖起来了（或者等不到了）再走远。页面忙的时候，几下挪动会并成一下；
/// 一下就跳出十几个像素，内核当成重新选字，不当成拖。
pub fn drag(to: Window, from: (i32, i32), end: (i32, i32), begun: impl FnOnce()) -> Done {
    move_mouse(to, from.0, from.1)?;
    let button = |flags| {
        let sent = send(&[mouse_event(0, 0, 0, flags)]) == 1;
        pause(80);
        sent.then_some(())
            .ok_or_else(|| "无法输入：系统没有收下鼠标".to_owned())
    };
    button(MOUSEEVENTF_LEFTDOWN)?;
    for step in 1..=6 {
        point_at(from.0, from.1 + step);
    }
    begun();
    for step in 1..=10 {
        let part = |a: i32, b: i32| a + (b - a) * step / 10;
        point_at(part(from.0, end.0), part(from.1, end.1));
    }
    button(MOUSEEVENTF_LEFTUP)
}

pub fn wheel(to: Window, x: i32, y: i32, notches: i32) -> Done {
    move_mouse(to, x, y)?;
    send(&[mouse_event(0, 0, notches * 120, MOUSEEVENTF_WHEEL)]);
    pause(20);
    Ok(())
}

fn move_mouse(to: Window, x: i32, y: i32) -> Done {
    ready()?;
    let there = Window(unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) });
    if there != to {
        return Err(format!(
            "无法输入：({x}, {y}) 这一点上不是“{}”，是“{}”",
            to.title(),
            there.title()
        ));
    }
    point_at(x, y);
    Ok(())
}

fn point_at(x: i32, y: i32) {
    let (width, height) = screen();
    let scale = |at: i32, full: i32| ((at * 65536 + full / 2) / full).clamp(0, 65535);
    let flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE;
    send(&[mouse_event(scale(x, width), scale(y, height), 0, flags)]);
    pause(30);
}

fn mouse_event(dx: i32, dy: i32, data: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: data as u32,
                dwFlags: flags,
                ..Default::default()
            },
        },
    }
}

// ---- 剪贴板 ----

const CF_UNICODETEXT: u32 = 13;

pub fn copy(what: &str) -> Done {
    let units: Vec<u16> = what.encode_utf16().chain([0]).collect();
    open_clipboard()?;
    let put = || unsafe {
        EmptyClipboard().map_err(text)?;
        let memory = GlobalAlloc(GMEM_MOVEABLE, units.len() * 2).map_err(text)?;
        let to = GlobalLock(memory).cast::<u16>();
        to.copy_from_nonoverlapping(units.as_ptr(), units.len());
        let _ = GlobalUnlock(memory);
        SetClipboardData(CF_UNICODETEXT, Some(HANDLE(memory.0))).map_err(text)
    };
    let done = put();
    let _ = unsafe { CloseClipboard() };
    done.map(|_| ())
}

pub fn copied() -> Done<String> {
    open_clipboard()?;
    let get = || unsafe {
        let memory = GetClipboardData(CF_UNICODETEXT).map_err(text)?;
        let from = GlobalLock(HGLOBAL(memory.0)).cast::<u16>();
        let found = PWSTR(from).to_string().map_err(text);
        let _ = GlobalUnlock(HGLOBAL(memory.0));
        found
    };
    let found = get();
    let _ = unsafe { CloseClipboard() };
    found
}

/// 别的程序正占着就等一等。
fn open_clipboard() -> Done {
    wait("剪贴板空出来", 3, || {
        unsafe { OpenClipboard(None) }.ok()
    })
}

// ---- 屏幕 ----

pub fn screen() -> (i32, i32) {
    unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) }
}

/// 除去任务栏还剩多大。
pub fn work_area() -> Rect {
    let mut area = RECT::default();
    let _ = unsafe {
        SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some((&raw mut area).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };
    area.into()
}

pub fn per_monitor_dpi() {
    let _ = unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
}

pub fn picture(to: &Path) -> Done {
    let (width, height) = screen();
    let mut pixels = vec![0u8; (width * height * 4) as usize];
    unsafe {
        let from = GetDC(None);
        let memory = CreateCompatibleDC(Some(from));
        let bitmap = CreateCompatibleBitmap(from, width, height);
        let old = SelectObject(memory, bitmap.into());
        let copied = BitBlt(memory, 0, 0, width, height, Some(from), 0, 0, SRCCOPY);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        GetDIBits(
            memory,
            bitmap,
            0,
            height as u32,
            Some(pixels.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        SelectObject(memory, old);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(memory);
        ReleaseDC(None, from);
        copied.map_err(text)?;
    }
    let rgb: Vec<u8> = pixels
        .as_chunks::<4>()
        .0
        .iter()
        .flat_map(|pixel| [pixel[2], pixel[1], pixel[0]])
        .collect();
    let file = BufWriter::new(File::create(to).map_err(text)?);
    let mut image = png::Encoder::new(file, width as u32, height as u32);
    image.set_color(png::ColorType::Rgb);
    image.set_compression(png::Compression::Fast);
    let mut image = image.write_header().map_err(text)?;
    image.write_image_data(&rgb).map_err(text)
}

/// 主屏的缩放，和“设置”里改是同一个地方：100、125、150……返回原来的。
///
/// 系统没有公开的接口。用的是“设置”自己用的那两个编号，多年没有变过。
pub fn set_scale(percent: u32) -> Done<u32> {
    const STEPS: [u32; 12] = [100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500];
    #[repr(C)]
    struct Get {
        header: DISPLAYCONFIG_DEVICE_INFO_HEADER,
        lowest: i32,
        now: i32,
        highest: i32,
    }
    #[repr(C)]
    struct Set {
        header: DISPLAYCONFIG_DEVICE_INFO_HEADER,
        to: i32,
    }
    let (mut paths, mut modes) = (0, 0);
    let path = unsafe {
        GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut paths, &mut modes)
            .ok()
            .map_err(text)?;
        let mut path = vec![DISPLAYCONFIG_PATH_INFO::default(); paths as usize];
        let mut mode = vec![DISPLAYCONFIG_MODE_INFO::default(); modes as usize];
        QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut paths,
            path.as_mut_ptr(),
            &mut modes,
            mode.as_mut_ptr(),
            None,
        )
        .ok()
        .map_err(text)?;
        path[0]
    };
    let header = |kind, size| DISPLAYCONFIG_DEVICE_INFO_HEADER {
        r#type: DISPLAYCONFIG_DEVICE_INFO_TYPE(kind),
        size: size as u32,
        adapterId: path.sourceInfo.adapterId,
        id: path.sourceInfo.id,
    };
    let mut get = Get {
        header: header(-3, size_of::<Get>()),
        lowest: 0,
        now: 0,
        highest: 0,
    };
    if unsafe { DisplayConfigGetDeviceInfo(&mut get.header) } != 0 {
        return Err("读不到屏幕缩放".into());
    }
    let advised = -get.lowest;
    let before = STEPS[(advised + get.now) as usize];
    let wanted = STEPS
        .iter()
        .position(|&step| step == percent)
        .ok_or("没有这一档缩放")? as i32;
    if wanted - advised > get.highest {
        let most = STEPS[(advised + get.highest) as usize];
        return Err(format!("这块屏幕最多放大到 {most}%"));
    }
    let set = Set {
        header: header(-4, size_of::<Set>()),
        to: wanted - advised,
    };
    if unsafe { DisplayConfigSetDeviceInfo(&set.header) } != 0 {
        return Err("改不了屏幕缩放".into());
    }
    pause(1500);
    Ok(before)
}

/// 页面上的一点，换成屏幕上的一点要乘多少。`ratio` 是页面自己说的放大倍数。
pub fn screen_units(ratio: f64) -> f64 {
    ratio
}

// ---- 进程 ----

/// 驱动打开的一个程序。
pub struct Running(Child);

impl Running {
    pub fn pid(&self) -> u32 {
        self.0.id()
    }

    pub fn gone(&mut self) -> bool {
        !matches!(self.0.try_wait(), Ok(None))
    }

    pub fn kill(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub fn launch(program: &Path, args: &[&Path], env: &[(&str, String)]) -> Done<Running> {
    let env = env.iter().map(|(name, value)| (name, value));
    Command::new(program)
        .args(args)
        .envs(env)
        .spawn()
        .map(Running)
        .map_err(|error| format!("打不开 {}：{error}", program.display()))
}

/// 命令行程序都要这样起，不开窗口。开了的话，系统把窗口交给“终端”，它一关，紧接着起的下一个
/// 有时会被一起关掉（退出码 0xC000013A），看上去像是命令没有做成。
pub fn hidden(program: &Path) -> Command {
    use std::os::windows::process::CommandExt;
    const NO_WINDOW: u32 = 0x0800_0000;
    let mut command = Command::new(program);
    command.creation_flags(NO_WINDOW);
    command
}

/// 软件自己的窗口，不算它弹出来的对话框。
pub fn main_window(pid: u32) -> Option<Window> {
    Window::all_of(pid)
        .into_iter()
        .find(|window| window.title().starts_with("AI7") && window.class() != "#32770")
}

/// 窗口里的全部文字，用读屏接口看。
pub fn words(window: Window) -> Done<String> {
    Screen::new()?.words(window)
}

/// 用中文输入法。测试机上一直开着，直接送字不经过它，所以不用换。
pub fn pinyin() -> Done {
    Ok(())
}

pub fn latin() -> Done {
    Ok(())
}

#[derive(Debug, Clone)]
pub struct Process {
    pub pid: u32,
    pub parent: u32,
    pub name: String,
    /// 什么时候开始的。编号会给后来的进程再用，要连着这个才认得出是不是同一个。
    /// 不归这个用户管的系统进程看不到，是空的。
    started: Option<u64>,
}

pub fn processes() -> Vec<Process> {
    let mut found = Vec::new();
    unsafe {
        let Ok(all) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return found;
        };
        let mut one = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(all, &mut one).is_ok();
        while more {
            found.push(Process {
                pid: one.th32ProcessID,
                parent: one.th32ParentProcessID,
                name: utf16(&one.szExeFile),
                started: started(one.th32ProcessID),
            });
            more = Process32NextW(all, &mut one).is_ok();
        }
        let _ = CloseHandle(all);
    }
    found
}

fn started(pid: u32) -> Option<u64> {
    let mut times = [FILETIME::default(); 4];
    let [created, exited, kernel, user] = &mut times;
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let done = GetProcessTimes(process, created, exited, kernel, user);
        let _ = CloseHandle(process);
        done.ok()?;
    }
    Some(u64::from(times[0].dwHighDateTime) << 32 | u64::from(times[0].dwLowDateTime))
}

/// 它自己和它拉起来的全部进程。内核有时会顺手拉起系统的更新程序，那个不归软件管，它自己会走。
pub fn family(pid: u32) -> Vec<Process> {
    let mut all = processes();
    all.retain(|one| one.name != "MicrosoftEdgeUpdate.exe");
    let mut found: Vec<Process> = all.iter().filter(|one| one.pid == pid).cloned().collect();
    let mut at = 0;
    while at < found.len() {
        let (parent, since) = (found[at].pid, found[at].started);
        for one in &all {
            // 比它还早的，是以前用过同一个编号的进程拉起来的。
            if one.parent == parent
                && one.pid != parent
                && one.started.is_some()
                && one.started >= since
                && found.iter().all(|had| had.pid != one.pid)
            {
                found.push(one.clone());
            }
        }
        at += 1;
    }
    found
}

impl Process {
    pub fn alive(&self) -> bool {
        processes()
            .iter()
            .any(|one| one.pid == self.pid && one.started == self.started)
    }
}

pub fn alive(pid: u32) -> bool {
    processes().iter().any(|one| one.pid == pid)
}

pub fn kill(pid: u32) -> Done {
    unsafe {
        let process = OpenProcess(PROCESS_TERMINATE, false, pid).map_err(text)?;
        let done = TerminateProcess(process, 1).map_err(text);
        let _ = CloseHandle(process);
        done
    }
}

/// 这个进程没了，它以后拉起来的也一起没。
pub fn take_children_along() {
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    unsafe {
        // 句柄不关，一直留到这个进程没了，由系统来关。
        let job = CreateJobObjectW(None, None).unwrap();
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )
        .unwrap();
        AssignProcessToJobObject(job, GetCurrentProcess()).unwrap();
    }
}

/// 这些进程自己占的内存一共多少兆，和“任务管理器”里的“内存”一栏同一个口径。
/// 有一个读不到，加起来就少了，整次不算，返回空的。
pub fn memory_mb(pids: &[Process]) -> Option<u64> {
    let of = |pid: u32| unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut counters = PROCESS_MEMORY_COUNTERS_EX2::default();
        let size = size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32;
        let to = (&raw mut counters).cast::<PROCESS_MEMORY_COUNTERS>();
        let read = GetProcessMemoryInfo(process, to, size);
        let _ = CloseHandle(process);
        read.ok().map(|()| counters.PrivateWorkingSetSize as u64)
    };
    let each: Option<Vec<_>> = pids.iter().map(|one| of(one.pid)).collect();
    each.filter(|all| !all.is_empty())
        .map(|all| all.iter().sum::<u64>() / 1024 / 1024)
}
