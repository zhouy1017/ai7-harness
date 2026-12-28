//! 放不放得下：装得太满，客户端会把前文压成摘要，看着像读完了，其实漏读。所以放不下的不启动。

use super::OfficialClient;

/// 这一次的窗口和要留出来的地方，单位都是服务商的计费单位（token）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Room {
    /// 这个模型在这个客户端里的窗口。
    pub window: u64,
    /// 留给应答（连思考）的。
    pub reserved_output: u64,
}

/// 放不下。要先分窗，或者少留一些输出。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DoesNotFit {
    pub needed: u64,
    pub limit: u64,
}

/// 三家各自的数。全部【待验】，实测以后再放宽。
struct Limits {
    /// 不管窗口多大，一次最多用到这里。初值出自 `docs/0.9/research/04-reduce-and-long-document.md`
    /// 的“有效长度初值”；`agy` 那里没有，取一个小的。
    most: u64,
    /// 它自己的说明占的地方。`agy` 的官方示例里，一句话的问题就报了三万多。
    own_words: u64,
}

impl OfficialClient {
    fn limits(self) -> Limits {
        let (most, own_words) = match self {
            Self::Claude => (300_000, 10_000),
            Self::Codex => (200_000, 20_000),
            Self::Agy => (100_000, 40_000),
        };
        Limits { most, own_words }
    }

    /// 装到多满它就会压缩。
    ///
    /// - `claude`：官方写明 40 万的窗口在约 36.7 万压缩，100 万的在约 96.7 万，都是留 3.3 万
    ///   （<https://code.claude.com/docs/en/model-config>，2026-12-28 查）。我们已经关掉了，照样不越过去。
    /// - `codex`：窗口的九成（公开源码 `codex-rs/protocol/src/openai_models.rs` 的
    ///   `auto_compact_token_limit`，2026-12-28 查）。关不掉。
    /// - `agy`：没有写。
    fn compacts_at(self, window: u64) -> u64 {
        match self {
            Self::Claude => window.saturating_sub(33_000),
            Self::Codex | Self::Agy => window / 10 * 9,
        }
    }
}

/// `chars` 是连说明带稿件的总字数。一个字先按一个计费单位算，宁多勿少。
pub fn check_room(client: OfficialClient, chars: u64, room: Room) -> Result<(), DoesNotFit> {
    let limits = client.limits();
    let limit = limits.most.min(client.compacts_at(room.window));
    let needed = chars
        .saturating_add(limits.own_words)
        .saturating_add(room.reserved_output);
    if needed <= limit {
        Ok(())
    } else {
        Err(DoesNotFit { needed, limit })
    }
}

impl DoesNotFit {
    pub fn for_editor(self) -> &'static str {
        "这一段太长，客户端一次读不完，会漏读。请分成几段再读。"
    }
}
