//! 服务程序：在标准输入输出上接壳的一条连接。
//!
//! `ai7-service --data-dir <目录>`
//!
//! 调试时编的另外认四个测试用的参数，见 [`Trial`]：`--sample-book <docx>`、`--slow-list <毫秒>`、
//! `--slow-steps <毫秒>`、`--panic-on-edit`。正式的服务里没有它们。

use std::{ffi::OsString, path::PathBuf, process, sync::Arc, time::Duration};

use ai7_model::vault::Vault;
use ai7_protocol::exit;
use ai7_service::{
    DataDirError, Options, Stopped, Trial, default_old_libraries,
    log::{self, Entry},
    serve,
};

// 退出记录按这个码认出“没处理的错误”，两边要一样。
const _: () = assert!(exit::UNHANDLED_ERROR == ai7_store::runs::PANIC_EXIT_CODE);

fn main() {
    let options = parse(std::env::args_os().skip(1), cfg!(debug_assertions));
    let activity = options.as_ref().map(|options| options.activity.clone());
    // 任何线程出了没处理的错误，整个进程就退出，由壳重启；不留一个半死的服务。
    std::panic::set_hook(Box::new(move |panic| {
        if let Some(at) = panic.location() {
            let detail = activity.as_ref().and_then(|now| now.detail_if_free());
            log::write(&Entry::Unhandled(at, detail));
        }
        process::exit(exit::UNHANDLED_ERROR);
    }));
    let Some(mut options) = options else {
        eprintln!("用法：ai7-service --data-dir <目录>");
        process::exit(exit::USAGE);
    };
    #[cfg(target_os = "macos")]
    allow_more_files();
    options.vault = Some(Arc::new(Vault::system()));
    options.old_libraries = default_old_libraries();
    let runtime = tokio::runtime::Runtime::new().expect("系统开不出线程");
    let ended = runtime.block_on(serve(tokio::io::stdin(), tokio::io::stdout(), options));
    // 不等读标准输入的那个线程，它停不下来。
    process::exit(match ended {
        Ok(()) => exit::NORMAL,
        Err(stopped) => {
            log::write(&Entry::Stopped(&stopped));
            match stopped {
                Stopped::Restart => exit::RESTART,
                Stopped::Refused => exit::REFUSED,
                Stopped::DataDir(DataDirError::InUse) => exit::DATA_DIR_IN_USE,
                Stopped::DataDir(DataDirError::Io(_)) => exit::DATA_DIR_UNUSABLE,
                Stopped::Broken(_) | Stopped::Io(_) => exit::CHANNEL_BROKEN,
            }
        }
    });
}

/// Mac 默认一个程序只能同时开 256 个文件，整库备份一本书要占三个左右，八十多本就不够了。
/// 提到系统给一般程序的上限；提不上去也照常启动，书少的时候够用。
#[cfg(target_os = "macos")]
fn allow_more_files() {
    use rustix::process::{Resource, Rlimit, getrlimit, setrlimit};

    /// `OPEN_MAX`：软上限超过它，系统不收，哪怕硬上限写的是不限。
    const MOST: u64 = 10240;
    let now = getrlimit(Resource::Nofile);
    let wanted = now.maximum.map_or(MOST, |hard| hard.min(MOST));
    if now.current.is_some_and(|soft| soft < wanted) {
        let _ = setrlimit(
            Resource::Nofile,
            Rlimit {
                current: Some(wanted),
                maximum: now.maximum,
            },
        );
    }
}

/// `trial` 是认不认测试用的参数。不认得的参数一律不启动。
fn parse(mut args: impl Iterator<Item = OsString>, trial: bool) -> Option<Options> {
    let (mut data_dir, mut trying) = (None, Trial::default());
    while let Some(name) = args.next() {
        match name.to_str()? {
            "--data-dir" => data_dir = Some(PathBuf::from(args.next()?)),
            "--sample-book" if trial => trying.sample_book = Some(args.next()?.into()),
            "--slow-list" if trial => trying.slow_list = Some(milliseconds(args.next()?)?),
            "--slow-steps" if trial => trying.slow_steps = Some(milliseconds(args.next()?)?),
            "--panic-on-edit" if trial => trying.panic_on_edit = true,
            _ => return None,
        }
    }
    Some(Options {
        trial: trying,
        ..Options::new(data_dir?)
    })
}

fn milliseconds(value: OsString) -> Option<Duration> {
    Some(Duration::from_millis(value.to_str()?.parse().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_released_service_has_no_way_in_for_tests() {
        let try_with = |args: &[&str], trial| {
            let args = ["--data-dir", "数据"].iter().chain(args);
            parse(args.map(OsString::from), trial)
        };
        assert!(try_with(&[], false).is_some());
        for args in [
            &["--sample-book", "样书.docx"][..],
            &["--slow-list", "10"],
            &["--slow-steps", "10"],
            &["--panic-on-edit"],
        ] {
            assert!(try_with(args, true).is_some(), "{args:?}");
            assert!(try_with(args, false).is_none(), "{args:?}");
        }
        // 这是给 `faulty_service` 的吩咐，服务自己什么时候都不认。
        for trial in [true, false] {
            let order = &["die_at", "backup.restore", "300"];
            assert!(try_with(order, trial).is_none());
        }
    }
}
