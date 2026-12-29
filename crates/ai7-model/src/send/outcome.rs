//! 一次发送的结局，和五类拒单。权威定义在 ADR 0020 第 12 条。

use std::fmt;

use serde::{Deserialize, Serialize};

/// 模型写的文字。打印时只露字数。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Text(pub String);

impl fmt::Debug for Text {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Text({} 字)", self.0.chars().count())
    }
}

/// 服务商拒单时的原话，里面可能夹着稿件文字。
///
/// 不能序列化，打印时只露字节数，所以进不了日志、用量账和发送记录。只有调用方能取出来。
#[derive(Clone, PartialEq, Eq)]
pub struct RefusalText(String);

/// 原话最多留这么多字节。
const REFUSAL_TEXT_LIMIT: usize = 4 * 1024;

impl RefusalText {
    /// 超长的截掉后面。什么都没有就是没有。
    pub(crate) fn new(mut text: String) -> Option<Self> {
        text.truncate(text.floor_char_boundary(REFUSAL_TEXT_LIMIT));
        (!text.is_empty()).then_some(Self(text))
    }

    /// 取出原话。拿到的文字按稿件对待，只许放在放稿件的地方。
    pub fn reveal(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for RefusalText {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "RefusalText({} 字节)", self.0.len())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Answer {
    pub text: Text,
    /// 应答里自报的模型。客户端不报的留空，不拿请求里的冒充。
    pub model: Option<String>,
}

/// 一次发送的结局。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Outcome {
    /// 回执完整成功。交付格式对不对由上层查。
    Completed(Answer),
    Refused(Refusal),
}

/// 五类拒单。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "class", rename_all = "snake_case")]
pub enum Refusal {
    /// ① 短时限流，明确未受理。
    RateLimited { wait_seconds: Option<u64> },
    /// ②a 余额、预付款或超额用尽，明确未受理。
    BalanceExhausted,
    /// ②b 时段、周或月窗口用尽，明确未受理。时间是 Unix 秒，不知道就留空。
    WindowExhausted { resets_at: Option<u64> },
    /// ③ 上下文装不下，明确未受理。
    ContextTooLong,
    /// ④ 写到上限被截断。已受理，已写出的部分交给上层逐条核对。
    Truncated { partial: Answer },
    /// ⑤ 结果不明。
    Unknown { reason: UnknownReason },
}

/// 能不能再发，怎么再发。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Retry {
    /// 等一会儿自动再发，最多一次。没给秒数就用共用的退避时间。
    OnceAfter { wait_seconds: Option<u64> },
    /// 同一家同一个模型换下一个额度池，没有就停下，等额度恢复后由编辑继续。
    NextPoolOrPause,
    /// 到这个时刻自动继续。Unix 秒。
    At { unix_seconds: u64 },
    /// 不知道何时恢复，只能由编辑点“立即重试”。
    EditorOnly,
    /// 缩小这一段再发。原样重发没有用。
    WithLessInput,
    /// 只补缺的部分。
    MissingPartOnly,
    /// 永不自动重发。
    Never,
}

/// 为什么结果不明。这里只有固定的几种，不带服务商的原话，原话里可能有稿件文字。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UnknownReason {
    /// 没连上。
    NotConnected,
    /// 客户端没启动起来。
    ClientNotStarted,
    /// 连接断了，或者收完了也没见到可信的结束状态。
    NoEnding,
    /// 等第一个字节超时。
    FirstByteTimeout,
    /// 中途太久没动静。
    SilenceTimeout,
    /// 超过总时限。
    TotalTimeout,
    /// 客户端异常退出。
    AbnormalExit,
    /// 应答读不懂，或者前后矛盾。
    Malformed,
    /// 应答的模型和要的不一样，或者没报。
    WrongModel,
    /// 已经开始应答，中途报错。
    FailedMidway,
    /// 服务商拒绝或报错，但不属于前四类。密钥不对、模型不存在、服务过载都在这里。
    OtherRefusal { status: Option<u16> },
    /// 结束了，但不是正常写完，例如模型拒答。
    StoppedOtherwise,
    /// 客户端自己重试过，前一次可能已受理。
    ClientRetried,
    /// 客户端动用了工具。
    ToolUsed,
    /// 客户端压缩过输入，这一次作废。
    Compacted,
    /// 客户端说额度用完了，但证明不了前面没有受理过。
    ClientSaysLimit,
    /// 客户端说装不下，但证明不了前面没有受理过。
    ClientSaysTooLong,
}

/// 限额窗口最长认 31 天。
const LONGEST_WINDOW: u64 = 31 * 24 * 3600;
/// 要等这么久以上的，不算短时限流。
pub const LONGEST_SHORT_WAIT: u64 = 120;

impl Refusal {
    /// 按服务商要求等的秒数，分成短时限流和窗口用尽。
    pub(crate) fn wait(wait_seconds: Option<u64>, now: u64) -> Self {
        match wait_seconds {
            Some(wait) if wait > LONGEST_SHORT_WAIT => {
                Self::window(Some(now.saturating_add(wait)), now)
            }
            _ => Self::RateLimited { wait_seconds },
        }
    }

    /// 已经过去的、超过 31 天的重置时间都不可信，当作不知道。
    pub(crate) fn window(resets_at: Option<u64>, now: u64) -> Self {
        Self::WindowExhausted {
            resets_at: resets_at.filter(|at| *at > now && at - now <= LONGEST_WINDOW),
        }
    }

    pub fn retry(&self) -> Retry {
        match self {
            Self::RateLimited { wait_seconds } => Retry::OnceAfter {
                wait_seconds: *wait_seconds,
            },
            Self::BalanceExhausted => Retry::NextPoolOrPause,
            Self::WindowExhausted {
                resets_at: Some(at),
            } => Retry::At { unix_seconds: *at },
            Self::WindowExhausted { resets_at: None } => Retry::EditorOnly,
            Self::ContextTooLong => Retry::WithLessInput,
            Self::Truncated { .. } => Retry::MissingPartOnly,
            Self::Unknown { .. } => Retry::Never,
        }
    }
}

impl Outcome {
    pub(crate) fn unknown(reason: UnknownReason) -> Self {
        Self::Refused(Refusal::Unknown { reason })
    }

    pub(crate) fn completed(text: String, model: Option<String>) -> Self {
        Self::Completed(Answer {
            text: Text(text),
            model,
        })
    }

    pub(crate) fn truncated(text: String, model: Option<String>) -> Self {
        Self::Refused(Refusal::Truncated {
            partial: Answer {
                text: Text(text),
                model,
            },
        })
    }

    /// 服务商明确没受理，也就没有计费。只有这时同一个键才能再发。
    pub fn certainly_not_accepted(&self) -> bool {
        match self {
            Self::Completed(_) => false,
            Self::Refused(refusal) => match refusal {
                Refusal::RateLimited { .. }
                | Refusal::BalanceExhausted
                | Refusal::WindowExhausted { .. }
                | Refusal::ContextTooLong => true,
                Refusal::Truncated { .. } | Refusal::Unknown { .. } => false,
            },
        }
    }
}

/// 应答自报的模型是不是要的那个。只容许多一个日期后缀，如 `-20251001`、`-2025-10-01`。
pub(crate) fn same_model(asked: &str, reported: &str) -> bool {
    let Some(rest) = reported.strip_prefix(asked) else {
        return false;
    };
    let Some(date) = rest.strip_prefix('-') else {
        return rest.is_empty();
    };
    let digits = date.bytes().filter(u8::is_ascii_digit).count();
    digits == 8 && date.bytes().all(|b| b.is_ascii_digit() || b == b'-')
}
