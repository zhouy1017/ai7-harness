//! 技术日志：数据目录里的 `log.txt`，壳和服务都往里写。只留在这台电脑上，留 14 天，一共不超过 50 MB。
//!
//! 只收操作名、标识、数字、时长和错误码，没有接收任意文字的入口，所以没有稿件文字和路径。
//!
//! 满一天或者太大就抄成 `log-<最后写的时间>.txt`，再把 `log.txt` 清空。不能直接改名：服务一直拿着它，
//! 改了名还会写进旧的那份。抄完到清空之间写进来的几行会丢，时间很短，只影响查问题。

use std::{
    fmt::{self, Display, Formatter},
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use crate::service::{Gone, Unanswered};

const DAY: u64 = 24 * 60 * 60;
/// 旧的一份里最早的一行比最后一行早一天以内，所以少留一天。
const KEEP: u64 = 13 * DAY;
const ROLL_BYTES: u64 = 5 * 1024 * 1024;
/// 给正在写的那一份留出余地。
const OLD_BYTES: u64 = 40 * 1024 * 1024;

pub(crate) enum Entry<'a> {
    CannotStart(io::ErrorKind),
    OtherVersion,
    Gone(&'a Gone),
    /// 没有握手就没了。自己退出的有退出码。
    NeverUp(Option<i32>),
    /// 服务没了时还没有回音的一个请求。
    Unanswered(&'a Unanswered),
    GaveUp,
    /// 页面发来的不在操作表里，或者格式不对。
    PageRefused,
}

pub(crate) struct Log {
    path: PathBuf,
    kept: Mutex<Kept>,
}

#[derive(Default)]
struct Kept {
    /// 正在写的这一份，第一行是什么时候的。
    begun: Option<u64>,
    pruned: u64,
}

impl Log {
    pub(crate) fn new(path: PathBuf) -> Self {
        let kept = Mutex::default();
        Self { path, kept }
    }

    /// 写一行。写不进去也没有别的地方可说。
    pub(crate) fn write(&self, entry: &Entry<'_>) {
        self.tidy(now());
        if let Ok(mut file) = self.open() {
            let line = format!("{} 壳 {entry}\n", now());
            // 一次写出整行，才不会和服务写的混在一起。
            let _ = file.write_all(line.as_bytes());
        }
    }

    /// 给服务当标准错误。
    pub(crate) fn open(&self) -> io::Result<File> {
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
    }

    /// 该换一份就换，过期的删掉。常来问也不费事。
    pub(crate) fn tidy(&self, now: u64) {
        let mut kept = self.kept.lock().unwrap();
        let size = fs::metadata(&self.path).map_or(0, |file| file.len());
        if size == 0 {
            kept.begun = None;
        } else {
            let begun = *kept
                .begun
                .get_or_insert_with(|| first_time(&self.path).unwrap_or(0));
            let due = now.saturating_sub(begun) >= DAY || size >= ROLL_BYTES;
            if due && self.roll().is_ok() {
                kept.begun = None;
                kept.pruned = 0;
            }
        }
        if now.saturating_sub(kept.pruned) >= 60 * 60 {
            kept.pruned = now;
            self.prune(now);
        }
    }

    fn roll(&self) -> io::Result<()> {
        let written = seconds(fs::metadata(&self.path)?.modified()?);
        // 同一秒里已经有一份，就往后数，不能盖掉它。
        let old = (written..)
            .map(|at| self.path.with_file_name(format!("log-{at}.txt")))
            .find(|old| !old.exists())
            .expect("总有没用过的");
        fs::copy(&self.path, old)?;
        OpenOptions::new().write(true).open(&self.path)?.set_len(0)
    }

    /// 从新到旧留到够为止，再旧的删掉。只碰自己起的名字。
    fn prune(&self, now: u64) {
        let folder = self.path.parent().unwrap_or(Path::new("."));
        let mut old: Vec<(u64, u64, PathBuf)> = fs::read_dir(folder)
            .into_iter()
            .flatten()
            .filter_map(|file| {
                let file = file.ok()?;
                let name = file.file_name().into_string().ok()?;
                let at = name.strip_prefix("log-")?.strip_suffix(".txt")?;
                Some((at.parse().ok()?, file.metadata().ok()?.len(), file.path()))
            })
            .collect();
        old.sort();
        let mut total = 0;
        for (at, size, path) in old.into_iter().rev() {
            total += size;
            if now.saturating_sub(at) > KEEP || total > OLD_BYTES {
                let _ = fs::remove_file(path);
            }
        }
    }
}

/// 每一行都以时间开头。
fn first_time(path: &Path) -> Option<u64> {
    let mut start = [0; 20];
    let read = File::open(path).ok()?.read(&mut start).ok()?;
    let start = std::str::from_utf8(&start[..read.min(10)]).ok()?;
    start.split(' ').next()?.parse().ok()
}

pub(crate) fn now() -> u64 {
    seconds(SystemTime::now())
}

fn seconds(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_secs()
}

impl Display for Entry<'_> {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        match self {
            Self::CannotStart(kind) => write!(f, "服务启动不了：{kind:?}"),
            Self::OtherVersion => f.write_str("服务和壳的版本不同"),
            Self::NeverUp(Some(code)) => write!(f, "服务没了：还没有握手，自己退出 {code}"),
            Self::NeverUp(None) => f.write_str("服务没了：还没有握手，被结束"),
            Self::Gone(gone) => {
                write!(f, "服务没了：{} {}", gone.exit.epoch, gone.why)?;
                match gone.status {
                    Some(status) => write!(f, " {status}")?,
                    None => f.write_str(" 不知道退出码")?,
                }
                if let Some(silent) = gone.work.silent_ms {
                    write!(f, " {silent} 毫秒没有心跳")?;
                }
                let last_op = gone.work.last_op.as_deref().unwrap_or("无");
                write!(f, " 最后 {last_op} 在途 {:?}", gone.work.in_flight)
            }
            Self::Unanswered(one) => {
                let end = if one.write {
                    "结果不明"
                } else {
                    "没有做完"
                };
                let waited = one.since.elapsed().as_millis();
                write!(f, "{end} {} 等了 {waited} 毫秒 范围 Request", one.op)
            }
            Self::GaveUp => f.write_str("重启后不久又没了，不再启动"),
            Self::PageRefused => f.write_str("拒绝了页面的一次请求：不在操作表里，或者格式不对"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: u64 = 1_700_000_000;

    fn files(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|file| file.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_day_old_log_is_put_aside_while_the_service_still_holds_it() {
        let dir = ai7_tests::new_data_dir();
        let log = Log::new(dir.join("log.txt"));
        let mut service = log.open().unwrap();
        writeln!(service, "{START} 服务 甲").unwrap();
        log.tidy(START + DAY - 1);
        assert_eq!(files(&dir), ["log.txt"]);
        log.tidy(START + DAY);
        assert_eq!(files(&dir).len(), 2);
        writeln!(service, "{} 服务 乙", START + DAY).unwrap();
        let text = fs::read_to_string(dir.join("log.txt")).unwrap();
        assert_eq!(text, format!("{} 服务 乙\n", START + DAY));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_big_log_is_put_aside_at_once() {
        let dir = ai7_tests::new_data_dir();
        let log = Log::new(dir.join("log.txt"));
        let line = format!("{START} 服务 ");
        fs::write(&log.path, line + &"x".repeat(ROLL_BYTES as usize)).unwrap();
        log.tidy(START + 1);
        assert_eq!(fs::metadata(&log.path).unwrap().len(), 0);
        assert_eq!(files(&dir).len(), 2);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn old_logs_go_by_age_and_by_size_and_nothing_else_is_touched() {
        let dir = ai7_tests::new_data_dir();
        let log = Log::new(dir.join("log.txt"));
        let now = START + 100 * DAY;
        fs::write(dir.join("log-自己放的.txt"), "").unwrap();
        fs::write(dir.join("library.sqlite"), "").unwrap();
        fs::write(dir.join(format!("log-{}.txt", now - KEEP - 1)), "旧").unwrap();
        let recent = |days| format!("log-{}.txt", now - days * DAY);
        fs::write(dir.join(recent(12)), "没过期").unwrap();
        log.tidy(now);
        let mut left = [
            "library.sqlite".to_owned(),
            recent(12),
            "log-自己放的.txt".into(),
        ];
        left.sort();
        assert_eq!(files(&dir), left);

        for days in [1, 2, 3] {
            let file = File::create(dir.join(recent(days))).unwrap();
            file.set_len(OLD_BYTES / 2).unwrap();
        }
        log.tidy(now + 60 * 60);
        let left = files(&dir);
        assert!(left.contains(&recent(1)) && left.contains(&recent(2)));
        assert!(!left.contains(&recent(3)) && !left.contains(&recent(12)));
        fs::remove_dir_all(dir).unwrap();
    }
}
