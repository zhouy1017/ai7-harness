//! 联网核查：断言的队列、结论和来源，编辑怎么处置。归“发现与覆盖”分区。
//!
//! 开始核查是一个任务，见 [`TaskRequest::FactCheck`](super::tasks::TaskRequest::FactCheck)，随审阅一起做的
//! 写在审阅的要求里。发给搜索服务的只有检索词，没有稿件原文；断言和它所在的那一句，只发给编辑选的模型。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    fixed::named,
    ids::{BookId, ChapterId, ManuscriptId, MarkId, MaterialId},
    message::DataVersion,
    page::Cursor,
    work::standard::Quoted,
};

named! {
    /// 查到哪一档，编辑开始以前选。没有条数上限。
    Necessity {
        /// 不查。断言照样挑出来、打分、留着。
        Off,
        /// 只查很有必要的。
        High,
        /// 有必要的也查。
        MediumHigh,
        /// 全部都查。
        All,
    }
}

named! {
    /// 一条断言的结论。
    ClaimVerdict {
        /// 无误。
        Confirmed,
        /// 有误。
        Wrong,
        /// 未决：查过，定不下来。
        Undecided,
    }
}

named! {
    /// 为什么定不下来。
    UndecidedWhy {
        /// 可信的来源说法不一。
        Conflict,
        /// 只有不够可信的来源。
        Weak,
        /// 查过，没有查到。
        NotFound,
        /// 可信的来源打不开了。
        SourceDown,
        /// 拟的检索词都带着稿件的原句，没有发出去。
        NotSent,
    }
}

named! {
    /// 一条断言的结论现在还算不算数。
    ClaimStanding {
        /// 算数。
        Settled,
        /// 过了有效期，要重新核实。
        Expired,
        /// 稿件里这一条的说法变了，要重新核实。
        Changed,
        /// 还没有查。
        Unchecked,
        /// 发出去了，不知道结果。不自动重发。
        Unknown,
    }
}

named! {
    /// 来源可不可信，分四级。最弱的一级不作依据。
    SourceTier {
        /// 最可信，如国家标准、权威辞书。
        A,
        B,
        C,
        /// 不作依据。
        D,
    }
}

named! {
    /// 一份来源对这条断言怎么说。
    EvidenceStance {
        /// 支持。
        Supports,
        /// 反驳。
        Refutes,
        /// 没有说到。
        Unrelated,
        /// 服务商只给了链接，没给原文，要编辑点开看。
        LinkOnly,
    }
}

named! {
    /// 编辑怎么处置一条结论。
    ClaimDecision {
        /// 采用。
        Adopted,
        /// 不采用。
        Rejected,
        /// 要重新核实。
        Recheck,
    }
}

named! {
    /// 拟的一条检索词为什么没有发出去。
    QueryBlocked {
        /// 是空的。
        Empty,
        /// 太长。
        TooLong,
        /// 夹着稿件的原句。
        Copied,
        /// 几条拼起来是稿件的原句。
        Reassembled,
        /// 带着书名。
        Title,
        /// 带着作者的名字。
        Author,
    }
}

named! {
    /// 走哪条路查的。
    SearchPath {
        /// 模型服务商自带的联网搜索。
        Provider,
        /// 设置里配的搜索服务。
        Service,
        /// 本机资料库里就有，没有联网。
        Library,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadClaimCounts {
    pub manuscript: ManuscriptId,
}

/// 各有几条，分开写，不合成一个数。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ClaimCounts {
    pub claims: u32,
    pub confirmed: u32,
    pub wrong: u32,
    pub undecided: u32,
    /// 未核查。
    pub unchecked: u32,
    pub unknown: u32,
    /// 要重新核实的：过期的、说法变了的、编辑要求的。
    pub recheck: u32,
    /// 按哪一档各要查几条，已经有结论的不算在内。
    pub picks: Vec<NecessityCount>,
    /// 建议选哪一档：照体裁，没有写体裁的照上一次选的。
    pub suggested: Necessity,
    /// 能不能查。没有搜索服务，选的模型又不自带搜索，是空的。
    pub path: Option<SearchPath>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct NecessityCount {
    pub necessity: Necessity,
    pub claims: u32,
}

/// 核查队列，必要度高的在前，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadClaims {
    pub manuscript: ManuscriptId,
    pub filter: ClaimFilter,
    pub after: Option<Cursor>,
}

/// 每一项给几种就是其中任一种，空的是都要。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ClaimFilter {
    pub standings: Vec<ClaimStanding>,
    pub verdicts: Vec<ClaimVerdict>,
    pub tiers: Vec<SourceTier>,
    pub chapters: Vec<ChapterId>,
    /// 只要挂在这条标记上的。
    pub mark: Option<MarkId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Claim {
    /// 哪一条，照原样交回来。
    pub claim: String,
    pub text: String,
    /// 必要度，0 到 100，程序照四样分类查表得的。
    pub score: u8,
    /// 为什么是这个分，一句话。
    pub why: Option<String>,
    /// 在稿件的哪几处。
    pub seen: Vec<Quoted>,
    pub standing: ClaimStanding,
    pub verdict: Option<ClaimVerdict>,
    pub undecided: Option<UndecidedWhy>,
    pub path: Option<SearchPath>,
    /// 哪一天核的。Unix 秒。
    pub checked_at: Option<i64>,
    pub valid_until: Option<i64>,
    /// 从哪一卷拿来的，写“已在某卷核实”。自己核的没有。
    pub reused_from: Option<ReusedClaim>,
    pub decision: Option<ClaimDecision>,
    pub mark: Option<MarkId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ReusedClaim {
    pub book: BookId,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadClaim {
    pub manuscript: ManuscriptId,
    pub claim: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ClaimDetail {
    pub claim: Claim,
    pub evidence: Vec<Evidence>,
    pub tries: Vec<SearchTry>,
}

/// 一份来源。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Evidence {
    pub address: Option<String>,
    pub title: String,
    pub publisher: Option<String>,
    pub tier: SourceTier,
    pub stance: EvidenceStance,
    /// 逐字摘自取回的内容，程序核对过。只给了链接的没有。
    pub excerpt: Option<String>,
    /// 摘录对不上取回的内容，作废了，不算依据。
    pub voided: bool,
    /// 网页打不开了。存下的摘录还在。
    pub gone: bool,
    /// 本机资料库里的哪一份。
    pub material: Option<MaterialId>,
    pub fetched_at: i64,
}

/// 查过的一次，或者拟了没有发的一次。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SearchTry {
    pub query: String,
    pub path: SearchPath,
    /// 发给了哪一家。没有发的是空的。
    pub service: Option<String>,
    pub blocked: Option<QueryBlocked>,
    /// 搜到几条。
    pub found: Option<u32>,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DecideClaims {
    pub manuscript: ManuscriptId,
    pub base: DataVersion,
    pub claims: Vec<String>,
    pub decision: ClaimDecision,
    pub reason: Option<String>,
}
