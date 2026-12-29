//! 桌面驱动：用系统键盘鼠标操作打好的包，逐项核对。
//!
//! 由 `run.py` 编译、拷过去、启动。不随包交付。Windows 上它自己在桌面会话里按键；Mac 上它从 ssh
//! 里跑，请 `mac/hands.swift` 代按。
//!
//! `driver <哪一组> --dir <工作目录> [--only <检查名里的几个字>]`
#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]

mod app;
mod bench;
mod desk;
mod edit;
mod files;
mod idle;
mod ime;
#[cfg(windows)]
mod install;
mod interrupt;
mod layout;
mod library;
mod long;
#[cfg(target_os = "macos")]
mod mac_own;
#[cfg(target_os = "macos")]
mod official;
#[cfg(target_os = "macos")]
mod package;
mod page;
#[cfg(windows)]
mod screen;
mod system;
mod trouble;

fn main() {
    let own = std::env::current_exe().unwrap();
    if own
        .file_name()
        .is_some_and(|name| name == ai7_desktop::place::SERVICE)
    {
        trouble::stand_in(own.parent().unwrap());
    }

    let mut args = std::env::args().skip(1);
    let group = args.next().expect("要写哪一组");
    let (mut dir, mut only) = (None, None);
    while let Some(name) = args.next() {
        let value = args.next();
        match name.as_str() {
            "--dir" => dir = value,
            "--only" => only = value,
            _ => panic!("不认识 {name}"),
        }
    }
    let dir = dir.expect("要写工作目录");
    let dir = std::path::PathBuf::from(if cfg!(windows) {
        dir.replace('/', "\\")
    } else {
        dir
    });
    // 没有控制台，出错就写进文件。
    let log = dir.join("out/panic.txt");
    std::panic::set_hook(Box::new(move |panic| {
        let _ = std::fs::write(&log, panic.to_string());
    }));

    let mut bench = bench::Bench::new(dir.clone(), only).unwrap();
    run(&group, &mut bench);
    std::fs::write(dir.join("out/done"), "").unwrap();
}

#[cfg(windows)]
fn run(group: &str, bench: &mut bench::Bench) {
    desk::per_monitor_dpi();
    match group {
        "locked" => edit::locked(bench),
        "restarted" => edit::after_restart(bench),
        "edit" => edit::run(bench),
        "files" => files::run(bench),
        "ime" => ime::run(bench),
        "ime-long" => ime::run_long(bench),
        "interrupt" => interrupt::run(bench),
        "long" => long::run(bench),
        "install" => install::run(bench),
        "offline" => install::offline(bench),
        "no-runtime" => install::no_runtime(bench),
        "layout" => layout::run(bench),
        "small" => layout::small(bench),
        "system" => system::run(bench),
        "trouble" => trouble::run(bench),
        _ => panic!("没有这一组：{group}"),
    }
}

#[cfg(target_os = "macos")]
fn run(group: &str, bench: &mut bench::Bench) {
    // 这两组不碰桌面。
    match group {
        "package" => return package::run(bench),
        "refused" => return package::refused(bench),
        _ => {}
    }
    // 接不上、没有权限、锁着屏，都到这里为止，一项也不算做过。
    desk::connect(&bench.dir).unwrap();
    desk::ready().unwrap();
    match group {
        "locked" => edit::locked(bench),
        "restarted" => edit::after_restart(bench),
        "edit" => edit::run(bench),
        "files" => files::run(bench),
        "ime" => ime::run(bench),
        "ime-long" => ime::run_long(bench),
        "interrupt" => interrupt::run(bench),
        "long" => long::run(bench),
        "mac-own" => mac_own::run(bench),
        "layout" => layout::run(bench),
        "system" => system::run(bench),
        "trouble" => trouble::run(bench),
        "official" => official::run(bench),
        "rehearse" => official::rehearse(bench),
        "first-open" => official::first_open(bench),
        "opened" => official::opened(bench),
        _ => panic!("没有这一组：{group}"),
    }
}
