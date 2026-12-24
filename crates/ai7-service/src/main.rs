//! 服务程序：在标准输入输出上接壳的一条连接。
//!
//! `ai7-service --data-dir <目录> [--sample-book <docx>]`

use std::{ffi::OsString, path::PathBuf, process::exit};

use ai7_service::{DataDirError, Options, PANIC_EXIT_CODE, Stopped, serve};

fn main() {
    // 任何线程出了没处理的错误，整个进程就退出，由壳重启；不留一个半死的服务。
    // 只记位置：错误说明里可能引用稿件文字。
    std::panic::set_hook(Box::new(|panic| {
        if let Some(at) = panic.location() {
            eprintln!("服务出了未处理的错误：{}:{}", at.file(), at.line());
        }
        exit(PANIC_EXIT_CODE);
    }));
    let Some(options) = parse(std::env::args_os().skip(1)) else {
        eprintln!("用法：ai7-service --data-dir <目录> [--sample-book <docx>]");
        exit(2);
    };
    let runtime = tokio::runtime::Runtime::new().expect("系统开不出线程");
    let ended = runtime.block_on(serve(tokio::io::stdin(), tokio::io::stdout(), options));
    // 不等读标准输入的那个线程，它停不下来。
    exit(match ended {
        Ok(()) => 0,
        Err(stopped) => {
            eprintln!("服务停下了：{stopped:?}");
            match stopped {
                Stopped::Refused => 3,
                Stopped::DataDir(DataDirError::InUse) => 4,
                Stopped::DataDir(DataDirError::Io(_)) | Stopped::Broken(_) | Stopped::Io(_) => 1,
            }
        }
    });
}

fn parse(mut args: impl Iterator<Item = OsString>) -> Option<Options> {
    let (mut data_dir, mut sample_book) = (None, None);
    while let Some(name) = args.next() {
        let slot = match name.to_str()? {
            "--data-dir" => &mut data_dir,
            "--sample-book" => &mut sample_book,
            _ => return None,
        };
        *slot = Some(PathBuf::from(args.next()?));
    }
    Some(Options {
        data_dir: data_dir?,
        sample_book,
    })
}
