//! 桌面驱动：在测试机的桌面会话里，用系统键盘鼠标操作打好的包，逐项核对。
//!
//! 由 `run.py` 编译、拷过去、在桌面会话里启动。不随包交付。
//!
//! `driver <哪一组> --dir <工作目录> [--only <检查名里的几个字>]`
#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
mod app;
#[cfg(windows)]
mod bench;
#[cfg(windows)]
mod desk;
#[cfg(windows)]
mod edit;
#[cfg(windows)]
mod ime;
#[cfg(windows)]
mod install;
#[cfg(windows)]
mod layout;
#[cfg(windows)]
mod library;
#[cfg(windows)]
mod page;
#[cfg(windows)]
mod screen;
#[cfg(windows)]
mod system;
#[cfg(windows)]
mod trouble;

#[cfg(windows)]
fn main() {
    let own = std::env::current_exe().unwrap();
    if own
        .file_name()
        .is_some_and(|name| name == "ai7-backend.exe")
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
    let dir = std::path::PathBuf::from(dir.expect("要写工作目录").replace('/', "\\"));
    // 没有控制台，出错就写进文件。
    let log = dir.join("out/panic.txt");
    std::panic::set_hook(Box::new(move |panic| {
        let _ = std::fs::write(&log, panic.to_string());
    }));

    desk::per_monitor_dpi();
    let mut bench = bench::Bench::new(dir.clone(), only).unwrap();
    match group.as_str() {
        "locked" => edit::locked(&mut bench),
        "restarted" => edit::after_restart(&mut bench),
        "edit" => edit::run(&mut bench),
        "ime" => ime::run(&mut bench),
        "install" => install::run(&mut bench),
        "offline" => install::offline(&mut bench),
        "layout" => layout::run(&mut bench),
        "small" => layout::small(&mut bench),
        "system" => system::run(&mut bench),
        "trouble" => trouble::run(&mut bench),
        _ => panic!("没有这一组：{group}"),
    }
    std::fs::write(dir.join("out/done"), "").unwrap();
}

/// Mac 的那一半由 T-007 补：`desk`、`screen` 换成 Mac 的做法，其余照用。
#[cfg(not(windows))]
fn main() {
    eprintln!("这个平台的桌面驱动还没有做（T-007）。");
    std::process::exit(2);
}
