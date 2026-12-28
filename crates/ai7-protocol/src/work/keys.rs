//! 两把防重键。先查 [`ResultKey`]：这件事做过没有；没做过，再查 [`SendKey`]：能不能发。

use std::{collections::BTreeSet, fmt};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::order::{AuthScope, Span, Target, WorkKind};

/// 发送键：管在途撞单和重复发送。
///
/// 没有账号，也没有任务号和工单号：换号、换单都绕不过去。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SendKey {
    pub scope: AuthScope,
    pub provider: String,
    /// 服务商的哪个站点，或者哪个官方客户端。
    pub line: String,
    pub model: String,
    pub work: WorkKind,
    pub target: Target,
    pub spans: Vec<Span>,
    /// 发出去的内容和它依据的东西，每份的摘要。只作参考的也算。
    pub inputs: Vec<Digest>,
    /// 用到的技能和规则。技能一项一份摘要；规则不逐条放，这一次用上的全部规则合成一份摘要，
    /// 少一条、多一条、改一条都不同。
    pub versions: BTreeSet<Digest>,
    pub vote: Vote,
}

/// 结果键：管这件事做过没有。没有服务商和模型，换了模型，做完的不重做。
///
/// ```
/// use ai7_protocol::{ids::ManuscriptId, work::{keys::*, order::*}};
/// let key = ResultKey {
///     scope: AuthScope([].into()),
///     work: WorkKind::DeepRead,
///     target: Target::Manuscript { manuscript: ManuscriptId::random() },
///     decisive: vec![Digest::from([7; 32])],
///     versions: [].into(),
///     vote: Vote::FIRST,
/// };
/// ```
///
/// 没有放服务商和模型的地方：
///
/// ```compile_fail,E0560
/// use ai7_protocol::{ids::ManuscriptId, work::{keys::*, order::*}};
/// let key = ResultKey {
///     scope: AuthScope([].into()),
///     work: WorkKind::DeepRead,
///     target: Target::Manuscript { manuscript: ManuscriptId::random() },
///     decisive: vec![Digest::from([7; 32])],
///     versions: [].into(),
///     vote: Vote::FIRST,
///     model: "claude-opus-5-5".to_owned(),
/// };
/// ```
///
/// 名字也混不进摘要里：
///
/// ```compile_fail,E0277
/// use ai7_protocol::{ids::ManuscriptId, work::{keys::*, order::*}};
/// let key = ResultKey {
///     scope: AuthScope([].into()),
///     work: WorkKind::DeepRead,
///     target: Target::Manuscript { manuscript: ManuscriptId::random() },
///     decisive: vec![Digest::from("claude-opus-5-5")],
///     versions: [].into(),
///     vote: Vote::FIRST,
/// };
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ResultKey {
    pub scope: AuthScope,
    pub work: WorkKind,
    pub target: Target,
    /// 决定性输入的摘要，按读的先后：正文段落、命中的规则、编辑确认的豁免、审阅标准这些，变了要重判的。
    /// 只作参考的（本章底账、只读的邻句）不放进来，放了，底账一更新全书就要重查。
    pub decisive: Vec<Digest>,
    /// 用到的技能和规则。技能一项一份摘要；规则不逐条放，这一次用上的全部规则合成一份摘要，
    /// 少一条、多一条、改一条都不同。
    pub versions: BTreeSet<Digest>,
    pub vote: Vote,
}

/// 一份内容的 SHA-256。写成 64 个小写的十六进制字。
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(try_from = "String", into = "String")]
#[ts(type = "string")]
pub struct Digest([u8; 32]);

impl From<[u8; 32]> for Digest {
    fn from(hash: [u8; 32]) -> Self {
        Self(hash)
    }
}

impl TryFrom<String> for Digest {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        const WRONG: &str = "摘要要写成 64 个小写的十六进制字";
        let digit = |byte: u8| match byte {
            b'0'..=b'9' => Ok(byte - b'0'),
            b'a'..=b'f' => Ok(byte - b'a' + 10),
            _ => Err(WRONG),
        };
        let mut hash = [0; 32];
        if text.len() != 2 * hash.len() {
            return Err(WRONG);
        }
        let (pairs, _) = text.as_bytes().as_chunks::<2>();
        for (byte, [high, low]) in hash.iter_mut().zip(pairs) {
            *byte = digit(*high)? << 4 | digit(*low)?;
        }
        Ok(Self(hash))
    }
}

impl From<Digest> for String {
    fn from(digest: Digest) -> Self {
        digest.to_string()
    }
}

impl fmt::Display for Digest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.iter().try_for_each(|byte| write!(f, "{byte:02x}"))
    }
}

impl fmt::Debug for Digest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Digest({self})")
    }
}

/// 第几票，1 至 3。要紧的条目拿不准时才再问，由程序往下数。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(try_from = "u8", into = "u8")]
#[ts(type = "number")]
pub struct Vote(u8);

impl Vote {
    pub const FIRST: Self = Self(1);
    const LAST: u8 = 3;

    /// 再问一票。问满了就没有了。
    pub fn next(self) -> Option<Self> {
        (self.0 < Self::LAST).then_some(Self(self.0 + 1))
    }

    pub fn number(self) -> u8 {
        self.0
    }
}

impl TryFrom<u8> for Vote {
    type Error = &'static str;

    fn try_from(number: u8) -> Result<Self, Self::Error> {
        if (Self::FIRST.0..=Self::LAST).contains(&number) {
            Ok(Self(number))
        } else {
            Err("第几票只能是 1 至 3")
        }
    }
}

impl From<Vote> for u8 {
    fn from(vote: Vote) -> Self {
        vote.0
    }
}
