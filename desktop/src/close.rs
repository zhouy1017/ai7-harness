//! 点了关闭以后怎么办：先问页面；页面没有反应时，再点一次就关。

use std::time::{Duration, Instant};

#[derive(Debug, Default)]
pub struct CloseGate {
    /// 页面装起来了，问得到它。
    up: bool,
    asked: Option<Instant>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum OnClose {
    /// 先别关，让页面把没交的文字交出去。
    AskPage,
    Close,
}

impl CloseGate {
    /// 页面装好了来接上。崩了以后重装的是新的一页，以前问的它没有听见，要重新问起。
    pub fn page_came_up(&mut self) {
        *self = Self {
            up: true,
            asked: None,
        };
    }

    /// 点了一次关闭。
    pub fn click(&mut self, now: Instant, grace: Duration) -> OnClose {
        let waited = self.asked.map(|asked| now.duration_since(asked));
        if !self.up || waited.is_some_and(|waited| waited >= grace) {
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

    fn with_page() -> CloseGate {
        let mut gate = CloseGate::default();
        gate.page_came_up();
        gate
    }

    #[test]
    fn a_page_that_answers_is_always_asked_first() {
        let mut gate = with_page();
        let now = Instant::now();
        assert_eq!(gate.click(now, GRACE), OnClose::AskPage);
        gate.answered();
        // 编辑选了留下，过了很久再点，还是要先问。
        assert_eq!(gate.click(now + GRACE * 100, GRACE), OnClose::AskPage);
    }

    #[test]
    fn a_silent_page_cannot_keep_the_window_open() {
        let mut gate = with_page();
        let now = Instant::now();
        assert_eq!(gate.click(now, GRACE), OnClose::AskPage);
        assert_eq!(gate.click(now + GRACE / 2, GRACE), OnClose::AskPage);
        assert_eq!(gate.click(now + GRACE, GRACE), OnClose::Close);
    }

    #[test]
    fn a_page_that_never_came_up_is_not_asked() {
        let mut gate = CloseGate::default();
        assert_eq!(gate.click(Instant::now(), GRACE), OnClose::Close);
    }

    #[test]
    fn a_page_that_was_reloaded_is_asked_again() {
        let mut gate = with_page();
        let now = Instant::now();
        assert_eq!(gate.click(now, GRACE), OnClose::AskPage);
        // 没有答复就崩了，重装好了又接上来。
        gate.page_came_up();
        assert_eq!(gate.click(now + GRACE, GRACE), OnClose::AskPage);
        assert_eq!(gate.click(now + GRACE * 2, GRACE), OnClose::Close);
    }
}
