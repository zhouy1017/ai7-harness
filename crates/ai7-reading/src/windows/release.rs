//! 哪几章的分段细查现在可以放行。

use ai7_protocol::ids::ChapterId;

#[derive(Debug, Clone)]
pub struct ChapterGate {
    pub chapter: Option<ChapterId>,
    /// 已经有适用的底账。
    pub has_ledger: bool,
    /// 这一次深读在第几个窗口读到这一章，分过的章有几个。这一次不读它的是空的。
    pub windows: Vec<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate {
    /// 放行。`ledger` 是假的，请求里要写明“没有底账”。
    Go { ledger: bool },
    /// 在等深读交出第 `window` 个窗口里这一章的底账。`stopped` 是深读已经停在那里或更前面。
    Wait { window: usize, stopped: bool },
}

/// `delivered` 是交出来并核过出处的：(第几个窗口, 哪一章)。`closed` 是已经收完、不会再交东西的窗口
/// （[`account`](super::account) 说要补缺重开的还没收完）。`stopped_at` 是深读停在第几个窗口。
///
/// 窗口收完而这一章没交的不再等：放行，写明没有底账。
pub fn release(
    chapters: &[ChapterGate],
    delivered: &[(usize, Option<ChapterId>)],
    closed: &[usize],
    stopped_at: Option<usize>,
) -> Vec<(Option<ChapterId>, Gate)> {
    chapters
        .iter()
        .map(|one| {
            let given = |window: &usize| delivered.contains(&(*window, one.chapter));
            let waiting = one
                .windows
                .iter()
                .copied()
                .find(|window| !given(window) && !closed.contains(window));
            let gate = match waiting {
                _ if one.has_ledger => Gate::Go { ledger: true },
                Some(window) => Gate::Wait {
                    window,
                    stopped: stopped_at.is_some_and(|at| at <= window),
                },
                None => Gate::Go {
                    ledger: !one.windows.is_empty() && one.windows.iter().all(given),
                },
            };
            (one.chapter, gate)
        })
        .collect()
}
