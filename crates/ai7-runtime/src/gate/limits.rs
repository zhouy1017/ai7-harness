//! 轻门用到的数字，照 `docs/0.9/research/08-agent-planning-and-prompts.md` 3.7 节。
//! 都是初值，还没有实测依据【待验】。

/// 没核过的不到这么多（百分之几），就只发没核过的那几处。正好这么多的照发。
pub(super) const SMALL_PART_PERCENT: u64 = 20;

/// 停滞到第几级提醒、重排、停下。
pub(super) const REMIND_AT: u32 = 1;
pub(super) const REPLAN_AT: u32 = 2;
pub(super) const STOP_AT: u32 = 3;
/// 同一件事定了又翻开，第几次起算来回翻案。
pub(super) const REOPENED_TOO_OFTEN: u32 = 2;
/// 同一件事连着几次只添证据、定不下来，算一次停滞。
pub(super) const EVIDENCE_ONLY: u32 = 4;

/// 同样的错在同一类工作上连着出几次就停。
pub(super) const SAME_ERRORS: u32 = 3;
/// 应答格式坏了，同一个任务里原样重问几次。
pub(super) const ASK_AGAIN: usize = 1;

/// 模型连着几次取同一样东西、拿到同样的结果，算一次打转。
pub(super) const SAME_CALLS: usize = 4;
/// 两样东西来回取几轮，算一次打转。
pub(super) const ROUNDS_OF_TWO: usize = 3;
