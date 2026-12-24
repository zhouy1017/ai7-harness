//! 点了关闭以后怎么办：先问页面；页面没有反应时，再点一次就关。

use std::time::{Duration, Instant};

#[derive(Debug, Default)]
pub struct CloseGate {
    asked: Option<Instant>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum OnClose {
    /// 先别关，让页面把没交的文字交出去。
    AskPage,
    Close,
}

impl CloseGate {
    /// 点了一次关闭。
    pub fn click(&mut self, now: Instant, page_is_up: bool, grace: Duration) -> OnClose {
        let waited = self.asked.map(|asked| now.duration_since(asked));
        if !page_is_up || waited.is_some_and(|waited| waited >= grace) {
            return OnClose::Close;
        }
        self.asked.get_or_insert(now);
        OnClose::AskPage
    }

    /// 页面有回应了，下次点关闭重新问起。
    pub fn answered(&mut self) {
        self.asked = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GRACE: Duration = Duration::from_secs(5);

    #[test]
    fn a_page_that_answers_is_always_asked_first() {
        let mut gate = CloseGate::default();
        let now = Instant::now();
        assert_eq!(gate.click(now, true, GRACE), OnClose::AskPage);
        gate.answered();
        // 编辑选了留下，过了很久再点，还是要先问。
        assert_eq!(gate.click(now + GRACE * 100, true, GRACE), OnClose::AskPage);
    }

    #[test]
    fn a_silent_page_cannot_keep_the_window_open() {
        let mut gate = CloseGate::default();
        let now = Instant::now();
        assert_eq!(gate.click(now, true, GRACE), OnClose::AskPage);
        assert_eq!(gate.click(now + GRACE / 2, true, GRACE), OnClose::AskPage);
        assert_eq!(gate.click(now + GRACE, true, GRACE), OnClose::Close);
    }

    #[test]
    fn a_page_that_never_came_up_is_not_asked() {
        let mut gate = CloseGate::default();
        assert_eq!(gate.click(Instant::now(), false, GRACE), OnClose::Close);
    }
}
