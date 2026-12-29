//! 量时间以前先看这台电脑闲不闲。忙的时候量出来的是别的程序，不是 AI7。

use std::{
    process::Output,
    time::{Duration, Instant},
};

use crate::{
    bench::UNVERIFIED,
    desk::{Done, pause, text},
};

/// 一次驱动最多等这么久。几项合着算：一直忙的电脑，不用每一项都再等一遍。
pub const PATIENCE: Duration = Duration::from_secs(30 * 60);
/// 盘上平均排着的不到这么多，处理器用着的不到这么多（百分之几），才算闲。
const QUEUE: f64 = 3.0;
const BUSY: f64 = 90.0;

/// 10 秒里平均下来的。
#[derive(Debug, Clone, Copy, PartialEq)]
struct Load {
    /// Mac 上系统不报这个数，没有。
    queue: Option<f64>,
    cpu: f64,
}

impl Load {
    fn calm(self) -> bool {
        self.queue.is_none_or(|queue| queue < QUEUE) && self.cpu < BUSY
    }

    fn said(self) -> String {
        let queue = self
            .queue
            .map_or("量不到".into(), |queue| format!("{queue:.1}"));
        format!("盘队列 {queue}、处理器 {:.0}%", self.cpu)
    }
}

/// 等到闲下来，返回当时多忙。等满 `left` 还忙，或者量不出来，就是“没能验证”。用掉的从 `left` 里扣。
pub fn wait(left: &mut Duration) -> Done<String> {
    let begun = Instant::now();
    let ended = until_calm(*left, measure, || begun.elapsed(), || pause(20_000));
    *left = left.saturating_sub(begun.elapsed());
    ended
}

fn until_calm(
    limit: Duration,
    mut measure: impl FnMut() -> Done<Load>,
    taken: impl Fn() -> Duration,
    rest: impl Fn(),
) -> Done<String> {
    loop {
        let load = measure().map_err(|why| format!("{UNVERIFIED}量不出这台电脑闲不闲：{why}"))?;
        if load.calm() {
            return Ok(load.said());
        }
        let taken = taken();
        if taken >= limit {
            return Err(format!(
                "{UNVERIFIED}这台电脑一直忙，又等了 {} 分钟（一次驱动一共最多等 30 分钟），最后一次量到{}。要盘队列小于 {QUEUE}、处理器低于 {BUSY}% 才量时间",
                taken.as_secs() / 60,
                load.said()
            ));
        }
        rest();
    }
}

/// 隔 10 秒读两次系统记的累计数，相减。用原始的计数，名字不随系统的语言变。
#[cfg(windows)]
fn measure() -> Done<Load> {
    const READ: &str = "$ErrorActionPreference = 'Stop'
function Read-Load {
  Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk | Where-Object Name -eq _Total
  Get-CimInstance Win32_PerfRawData_PerfOS_Processor | Where-Object Name -eq _Total
}
$a = Read-Load
Start-Sleep 10
$b = Read-Load
$part = { param($nth, $name) ($b[$nth].$name - $a[$nth].$name) / ($b[$nth].Timestamp_Sys100NS - $a[$nth].Timestamp_Sys100NS) }
$all = (& $part 0 AvgDiskQueueLength), (100 * (1 - (& $part 1 PercentProcessorTime)))
($all | ForEach-Object { $_.ToString([Globalization.CultureInfo]::InvariantCulture) }) -join ' '";
    let done = crate::desk::hidden(std::path::Path::new("powershell.exe"))
        .args(["-NoProfile", "-NonInteractive", "-Command", READ])
        .output()
        .map_err(text)?;
    read_windows(&said(&done)?)
}

#[cfg(target_os = "macos")]
fn measure() -> Done<Load> {
    let done = std::process::Command::new("/usr/bin/top")
        .args(["-l", "2", "-s", "10", "-n", "0"])
        .output()
        .map_err(text)?;
    read_mac(&said(&done)?)
}

fn said(done: &Output) -> Done<String> {
    if done.status.success() {
        return Ok(String::from_utf8_lossy(&done.stdout).into_owned());
    }
    Err(String::from_utf8_lossy(&done.stderr).trim().to_owned())
}

#[cfg(any(windows, test))]
fn read_windows(said: &str) -> Done<Load> {
    let found: Vec<f64> = said
        .split_whitespace()
        .filter_map(|one| one.parse().ok())
        .filter(|one: &f64| one.is_finite())
        .collect();
    match found[..] {
        [queue, cpu] => Ok(Load {
            queue: Some(queue),
            cpu,
        }),
        _ => Err(format!("看不懂系统报的数：{said}")),
    }
}

/// `top` 报两遍，头一遍是开机以来的，后一遍才是这 10 秒的。
#[cfg(any(target_os = "macos", test))]
fn read_mac(said: &str) -> Done<Load> {
    let idle = said
        .lines()
        .filter(|line| line.starts_with("CPU usage:"))
        .nth(1)
        .and_then(|line| {
            line.split(", ")
                .last()?
                .split('%')
                .next()?
                .parse::<f64>()
                .ok()
        })
        .ok_or_else(|| format!("看不懂 top 报的数：{said}"))?;
    Ok(Load {
        queue: None,
        cpu: 100.0 - idle,
    })
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    const fn load(queue: f64, cpu: f64) -> Load {
        Load {
            queue: Some(queue),
            cpu,
        }
    }

    #[test]
    fn a_busy_disk_or_processor_is_not_calm() {
        assert!(load(2.9, 89.9).calm());
        assert!(!load(3.0, 5.0).calm());
        assert!(!load(0.0, 90.0).calm());
        let mac = |cpu| Load { queue: None, cpu };
        assert!(mac(89.0).calm() && !mac(90.0).calm());
    }

    /// 每量一次、歇一次算过了一分钟。返回说的话和量了几次。
    fn waited(minutes: u64, loads: &[Load]) -> (Done<String>, usize) {
        let (nth, taken) = (Cell::new(0), Cell::new(Duration::ZERO));
        let ended = until_calm(
            Duration::from_secs(60 * minutes),
            || {
                let one = loads[nth.get().min(loads.len() - 1)];
                nth.set(nth.get() + 1);
                Ok(one)
            },
            || taken.get(),
            || taken.set(taken.get() + Duration::from_secs(60)),
        );
        (ended, nth.get())
    }

    #[test]
    fn it_waits_until_the_machine_is_calm_and_then_says_how_calm() {
        let (ended, times) = waited(30, &[load(9.0, 20.0), load(1.0, 95.0), load(0.2, 12.0)]);
        assert_eq!(ended.unwrap(), "盘队列 0.2、处理器 12%");
        assert_eq!(times, 3);
    }

    #[test]
    fn a_machine_that_stays_busy_is_neither_a_pass_nor_a_failure() {
        let (ended, times) = waited(30, &[load(5.0, 20.0)]);
        let why = ended.unwrap_err();
        assert!(why.starts_with(UNVERIFIED), "{why}");
        assert!(
            why.contains("盘队列 5.0") && why.contains("30 分钟"),
            "{why}"
        );
        assert_eq!(times, 31);
        // 前面几项把 30 分钟等完了，后面的只看一眼。
        assert_eq!(waited(0, &[load(5.0, 20.0)]).1, 1);
    }

    #[test]
    fn a_load_that_cannot_be_read_does_not_count_as_calm() {
        let broken = || Err("没有这个计数".to_owned());
        let why = until_calm(PATIENCE, broken, || Duration::ZERO, || {}).unwrap_err();
        assert!(
            why.starts_with(UNVERIFIED) && why.contains("没有这个计数"),
            "{why}"
        );
    }

    #[test]
    fn what_the_system_says_is_read() {
        assert_eq!(read_windows("0.25 41.5\r\n"), Ok(load(0.25, 41.5)));
        for wrong in ["", "0.25", "0.25 NaN", "拒绝访问"] {
            assert!(read_windows(wrong).is_err(), "{wrong}");
        }
        let twice = "Processes: 500 total\nCPU usage: 50.0% user, 40.0% sys, 10.0% idle\n\
                     Processes: 500 total\nCPU usage: 4.5% user, 5.5% sys, 90.0% idle\n";
        let mac = read_mac(twice).unwrap();
        assert_eq!((mac.queue, mac.cpu), (None, 10.0));
        assert!(read_mac("CPU usage: 50.0% user, 40.0% sys, 10.0% idle").is_err());
    }

    /// 真的量一次这台电脑，只看读得出数来。
    #[cfg(windows)]
    #[test]
    fn this_machine_can_be_read() {
        let found = measure().unwrap();
        assert!(found.queue.is_some_and(|queue| queue >= 0.0), "{found:?}");
        assert!((-1.0..=101.0).contains(&found.cpu), "{found:?}");
    }
}
