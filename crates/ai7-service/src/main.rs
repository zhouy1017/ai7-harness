//! 服务程序：在标准输入输出上接壳的一条连接。
//!
//! `ai7-service --data-dir <目录>`
//!
//! 调试时编的另外认四个测试用的参数，见 [`Trial`]：`--sample-book <docx>`、`--slow-list <毫秒>`、
//! `--slow-steps <毫秒>`、`--panic-on-edit`。正式的服务里没有它们。

use std::{
    ffi::OsString, panic::PanicHookInfo, path::PathBuf, process, sync::Arc, thread, time::Duration,
};

use ai7_model::vault::Vault;
use ai7_protocol::exit;
use ai7_service::{
    DataDirError, Options, Stopped, Trial, default_old_libraries,
    log::{self, Entry},
    serve,
};
use ai7_store::runs::Detail;

// 退出记录按这个码认出“没处理的错误”，两边要一样。
const _: () = assert!(exit::UNHANDLED_ERROR == ai7_store::runs::PANIC_EXIT_CODE);

fn main() {
    let options = parse(std::env::args_os().skip(1), cfg!(debug_assertions));
    let activity = options.as_ref().map(|options| options.activity.clone());
    std::panic::set_hook(Box::new(move |panic| {
        failed(panic, || {
            activity.as_ref().and_then(|now| now.detail_if_free())
        });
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

/// 有线程出了没处理的错误：记下在哪里，整个进程退出，由壳重启，不留一个半死的服务。
///
/// 没起名字的线程只记不退。服务自己的线程都有名字，没名字的是临时开来读外来文件的，开它的那一头
/// 等着结果：读坏文件出的错，`ai7_docx::import::open` 接住了，回编辑“文件损坏”；没人接住的，
/// 等结果的那一头跟着出错，它有名字，照样退出。
fn failed(panic: &PanicHookInfo<'_>, detail: impl FnOnce() -> Option<Detail>) {
    if let Some(at) = panic.location() {
        log::write(&Entry::Unhandled(at, detail()));
    }
    if thread::current().name().is_some() {
        process::exit(exit::UNHANDLED_ERROR);
    }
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
    use std::process::Command;

    use super::*;

    /// 出错的线程起了什么名字，由这个变量告诉重新启动的自己。
    const THREAD: &str = "AI7_TEST_FAILING_THREAD";

    /// 出错会带走整个进程，所以把测试程序自己再启动一份，在那边出错。
    #[test]
    fn a_bad_file_does_not_take_the_service_down() {
        if let Some(name) = std::env::var_os(THREAD) {
            fail_in(name.to_str().unwrap());
        }
        let ended = |name: &str| {
            let done = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "tests::a_bad_file_does_not_take_the_service_down",
                ])
                .arg("--nocapture")
                .env(THREAD, name)
                .output()
                .unwrap();
            let log = String::from_utf8_lossy(&done.stderr).into_owned();
            assert!(log.contains("未处理的错误"), "在哪里出的错要记下来：{log}");
            assert!(!log.contains("书稿里的字"), "{log}");
            done.status.code()
        };
        assert_eq!(ended(""), Some(ANSWERED), "接住了的，服务接着办事");
        for name in ["没人接住", "act"] {
            assert_eq!(ended(name), Some(exit::UNHANDLED_ERROR), "{name}");
        }
    }

    /// 接住了错误，照样回了话。
    const ANSWERED: i32 = 42;

    /// `name` 是空的：没名字的线程出错，自己接住，和读坏文件一样。`没人接住`：没名字的线程出错，
    /// 等它的这一头跟着出错。别的：叫这个名字的线程出错，哪怕接住了。
    fn fail_in(name: &str) -> ! {
        std::panic::set_hook(Box::new(|panic| failed(panic, || None)));
        let read = || -> usize { panic!("书稿里的字") };
        let caught = move || std::panic::catch_unwind(read).unwrap_or(0);
        match name {
            "" => assert_eq!(thread::spawn(caught).join().unwrap(), 0),
            "没人接住" => {
                thread::spawn(read).join().expect("等着的这一头");
            }
            name => {
                let named = thread::Builder::new().name(name.into());
                named.spawn(caught).unwrap().join().unwrap();
            }
        }
        process::exit(ANSWERED);
    }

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
