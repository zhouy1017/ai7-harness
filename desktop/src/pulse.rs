//! 按心跳判断服务是不是挂死了。时间由调用方给，所以测试里可以让它跳。

use std::time::{Duration, Instant};

use crate::limits::Limits;

pub(crate) struct Pulse {
    asked: u32,
    answered: u32,
    /// 上一次来看是什么时候。
    looked: Instant,
    /// 上一次有回应是什么时候。
    heard: Instant,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Beat {
    /// 用这个编号问一次。
    Ask(u32),
    /// 挂死了，这么久没有回应。
    Lost(Duration),
}

impl Pulse {
    pub(crate) fn new(now: Instant) -> Self {
        Self {
            asked: 0,
            answered: 0,
            looked: now,
            heard: now,
        }
    }

    pub(crate) fn heard(&mut self, number: u32, now: Instant) {
        if number > self.answered && number <= self.asked {
            self.answered = number;
        }
        self.heard = now;
    }

    /// 到点了来看一次。
    pub(crate) fn tick(&mut self, now: Instant, limits: &Limits) -> Beat {
        // 隔得比该隔的久得多，是电脑睡着了，或者壳自己被卡住。这段时间没有人在问，不能算服务没有回应。
        if now.duration_since(self.looked) > 2 * limits.heartbeat_every {
            self.answered = self.asked;
            self.heard = now;
        }
        self.looked = now;
        if self.asked - self.answered >= limits.heartbeats_lost {
            return Beat::Lost(now.duration_since(self.heard));
        }
        self.asked += 1;
        Beat::Ask(self.asked)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 一直照点来看，服务答不答由 `answers` 定。返回过了多久被判成挂死。
    fn lost_after(pulse: &mut Pulse, from: Instant, ticks: u32, answers: bool) -> Option<Duration> {
        let limits = Limits::default();
        for tick in 1..=ticks {
            let now = from + tick * limits.heartbeat_every;
            match pulse.tick(now, &limits) {
                Beat::Ask(number) if answers => pulse.heard(number, now),
                Beat::Ask(_) => {}
                Beat::Lost(silent) => return Some(silent),
            }
        }
        None
    }

    #[test]
    fn a_silent_service_is_lost_after_five_beats() {
        let start = Instant::now();
        let mut pulse = Pulse::new(start);
        assert_eq!(lost_after(&mut pulse, start, 1000, true), None);
        let start = start + 1000 * Limits::default().heartbeat_every;
        let silent = lost_after(&mut pulse, start, 1000, false);
        assert_eq!(silent, Some(Duration::from_secs(12)));
    }

    /// 睡下时可能正有几次没有回应，醒来时钟一下跳过八小时。
    #[test]
    fn sleeping_is_not_silence() {
        let limits = Limits::default();
        for unanswered in 0..=limits.heartbeats_lost {
            let start = Instant::now();
            let mut pulse = Pulse::new(start);
            assert_eq!(lost_after(&mut pulse, start, unanswered, false), None);
            let woken = start + Duration::from_secs(8 * 60 * 60);
            let Beat::Ask(number) = pulse.tick(woken, &limits) else {
                panic!("睡下前有 {unanswered} 次没回应，醒来就被当成挂死");
            };
            // 睡下以前问的，这时才答，也不能把数弄乱。
            pulse.heard(1, woken);
            pulse.heard(number, woken);
            assert_eq!(lost_after(&mut pulse, woken, 100, true), None);
        }
    }

    #[test]
    fn a_service_that_hangs_after_waking_is_still_caught() {
        let start = Instant::now();
        let mut pulse = Pulse::new(start);
        assert_eq!(lost_after(&mut pulse, start, 3, false), None);
        let woken = start + Duration::from_secs(8 * 60 * 60);
        let silent = lost_after(&mut pulse, woken, 100, false);
        assert_eq!(silent, Some(Duration::from_secs(10)));
    }
}
