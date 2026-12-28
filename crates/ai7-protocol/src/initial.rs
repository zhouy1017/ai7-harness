//! 初值：还没有实测依据、先这样用的数，第三阶段几个包都要用的放在这里。
//!
//! 它们不上线，换数只改这一处，协议版本号不动。只归一个包用的不在这里：文字配对的在 `ai7-text` 的
//! `tuning.rs`，节流、断路的在 `ai7-tasks` 的 `engine/limits.rs`，三道超时在 `ai7-model` 的 `send/timeouts.rs`。

/// 额度到点自动继续（FR-TSK-050 至 052）。
pub mod auto_continue {
    use std::time::Duration;

    const MINUTE: u64 = 60;
    const HOUR: u64 = 60 * MINUTE;

    /// 比服务商说的重置时间晚这么久再继续，免得两边的钟差一点。
    pub const AFTER_RESET: Duration = Duration::from_secs(MINUTE);
    /// 到点了线路还被占着，最多再等这么久。
    pub const GRACE: Duration = Duration::from_secs(10 * MINUTE);
    /// 错过了比这更久，就不自己继续，只告诉编辑。正好这么久的还继续。
    pub const TOO_LATE: Duration = Duration::from_secs(24 * HOUR);
    /// 重置时间比这更远的不排。
    pub const LONGEST: Duration = Duration::from_secs(31 * 24 * HOUR);
    /// 连着这么多次到点都没有进展，停下。
    pub const NO_PROGRESS: u32 = 3;
}

/// 停滞计数到几做什么。这三个数 Owner 已经定了（2026-12-25），不是初值，放在这里免得各写各的。
pub mod stalled {
    pub const REMIND: u32 = 1;
    pub const REPLAN: u32 = 2;
    pub const STOP: u32 = 3;
}

/// 稿件改动以后，旧结论算哪一档（ADR 0012 第 3、6、7 条）。只数计入的改动。
pub mod changed {
    use std::time::Duration;

    /// 累计改动不超过一章的百分之几，还算小改。
    pub const MINOR_PERCENT: u32 = 5;
    /// 其中一次返稿带来的不超过百分之几。
    pub const MINOR_RETURNED_PERCENT: u32 = 2;
    /// 一段里改动不超过这么多字。
    pub const MINOR_PARAGRAPH_CHARS: u32 = 30;
    /// 超过一章的百分之几，或者段落增删超过百分之几，这一章要重读。
    pub const REWRITTEN_PERCENT: u32 = 20;
    /// 超过全书的百分之几，或者重写、增删的章超过百分之几，算全书大改。
    pub const BOOK_PERCENT: u32 = 20;
    /// 这么久以内还改过的章，不自动更新。
    pub const QUIET: Duration = Duration::from_secs(10 * 60);
}

/// 一次请求装多少。超出的分批，不丢。
pub mod request {
    /// 分段细查一块多少字。
    pub const CHECK_CHARS: u32 = 3_000;
    /// 不能靠字面判的规则，一批几条。
    pub const RULES: u32 = 12;
    /// 检查技能，一次几项。
    pub const SKILLS: u32 = 3;
    /// 没发过的内容不到百分之几时，只发没发过的那一部分。
    pub const ONLY_NEW_BELOW_PERCENT: u32 = 20;
}
