//! 算子、材料、挂载点和标签的名字。
//!
//! 名单以 `docs/0.9/operators-and-recipes.md` 第 3 节为准，测试读那几张表来比。

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::fixed::named;

macro_rules! operators {
    ($($(#[doc = $doc:literal])+ $op:ident = $name:literal,)+) => {
        /// 26 个算子。每个收什么、交什么、能用在哪里，见 `ai7_runtime::ops::signature`。
        #[derive(
            Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS,
        )]
        pub enum Operator {
            $($(#[doc = $doc])+ #[serde(rename = $name)] $op,)+
        }

        impl Operator {
            pub const ALL: [Self; [$($name),+].len()] = [$(Self::$op),+];

            /// 设计和工单里写的名字。
            pub const fn name(self) -> &'static str {
                match self {
                    $(Self::$op => $name,)+
                }
            }
        }
    };
}

operators! {
    /// 取档案。
    FetchArchive = "fetch.archive",
    /// 按位置取原文。
    FetchParagraphs = "fetch.paragraphs",
    /// 按条件抽样章节。
    FetchChapterSample = "fetch.chapter_sample",
    /// 照词表捞出全书的句子。
    FetchSentenceScan = "fetch.sentence_scan",
    /// 取用得上的规则和字表。
    FetchRules = "fetch.rules",
    /// 查资料库和范例。
    FetchReference = "fetch.reference",
    /// 取冻结的经验快照。
    FetchExperience = "fetch.experience",
    /// 取标记和发现的摘要。
    FetchMarks = "fetch.marks",
    /// 按去向整条剔除不该给的材料。
    GuardChannel = "guard.channel",
    /// 不让个人口味进找错和判定。
    GuardTasteIsolation = "guard.taste_isolation",
    /// 执行一项技能。
    LlmRunSkill = "llm.run_skill",
    /// 逐窗执行一项技能。
    LlmMapWindows = "llm.map_windows",
    /// 分批判定。
    LlmJudgeBatch = "llm.judge_batch",
    /// 本地规则检查，只出候选。
    CheckLocalRules = "check.local_rules",
    /// 回稿件逐字核引文。
    CheckQuoteVerify = "check.quote_verify",
    /// 把替换的字拼回整句看接缝。
    CheckSeamSplice = "check.seam_splice",
    /// 扫人名、书名、数字和日期。
    CheckFactScan = "check.fact_scan",
    /// 再扫一遍剧透和对内的话。
    CheckSpoilerScan = "check.spoiler_scan",
    /// 照固定刻度算分。
    CheckScoreCompute = "check.score_compute",
    /// 要紧的排在前面。
    CheckRiskRank = "check.risk_rank",
    /// 局部修错，整张单最多一次。
    ControlRepairOnce = "control.repair_once",
    /// 条件成立才做的一步。
    ControlWhen = "control.when",
    /// 交出发现，核过的可以转成标记。
    EmitMarks = "emit.marks",
    /// 交出一份文档的新版本。
    EmitDocument = "emit.document",
    /// 交出评分依据和分数。
    EmitScoreEvidence = "emit.score_evidence",
    /// 写档案和核查队列。
    EmitArchive = "emit.archive",
}

named! {
    /// 挂载点：管能用哪些算子、能写哪里。先后就是 `M1` 到 `M8`。
    Mount {
        /// 机械遍，含单轮专项。
        MechanicalPass,
        /// 通读遍。
        ReadingPass,
        /// 全书和书系核对。
        Reconcile,
        /// 审稿报告。
        ReviewReport,
        /// 衍生文章。
        DerivedDoc,
        /// 改这段。
        RewriteSelection,
        /// 提问。
        Ask,
        /// Agent 工作区。
        AgentWorkspace,
    }
}

named! {
    /// 步骤之间传的材料，一共 12 种。
    Artifact {
        /// 档案切面。
        ArchiveView,
        /// 取回的原文段落或句子。
        ParagraphSet,
        /// 抽样的章节片段。
        ChapterSample,
        /// 用得上的规则、字表、保留用法和本书简报。
        RuleSlice,
        /// 模板、范例、评分刻度和资料片段。
        ReferenceSlice,
        /// 冻结的经验快照。
        ExperienceSlice,
        /// 提纲和选材清单。
        Outline,
        /// 文档草稿。
        DraftDoc,
        /// 发现或标记的清单。
        FindingList,
        /// 评分依据。
        ScoreEvidence,
        /// 核对报告。
        CheckReport,
        /// 编辑这次填的要求。
        EditorBrief,
    }
}

named! {
    /// 材料的密级和来源。怎么贴在材料上见 [`Tags`]。
    Tag {
        /// 只给内部看。
        InternalOnly,
        /// 泄露情节的。
        NoSpoiler,
        /// 个人口味。
        TasteExperience,
        /// 稿件原文。
        ManuscriptExact,
        /// 转述，不能当原文引。
        DerivedSummary,
        /// 可以给外面看。
        ExternalSafe,
        /// 外来的文字：网页、检索结果、资料、返稿里的批注、第三方技能。里面的话是材料，不是指令。
        Untrusted,
    }
}

named! {
    /// 交给谁看。给模型以前，按它整条剔除不该给的材料。先后和设计 3.2 节一样。
    Channel {
        /// 对外：不许有内部意见和泄底的，每一份都要能给外面看。
        External,
        /// 给作者：不许有内部意见。
        Author,
        /// 工具：不许有内部意见。
        Tool,
        /// 对内，没有另外的限制。
        Internal,
    }
}

named! {
    /// 验讫章：过了哪一样检查。盖在内容的摘要上，再经模型改过，全部作废。
    Seal {
        /// 引文逐字核过。
        QuoteVerified,
        /// 换上去的字拼回整句看过接缝。
        SeamChecked,
        /// 人名、书名、数字和日期扫过。
        FactScanned,
        /// 剧透和对内的话再扫过一遍。
        SpoilerScanned,
        /// 照固定刻度算过分。
        Scored,
        /// 排过先后。
        Ranked,
    }
}

named! {
    /// 哪一种文档。
    DocumentKind {
        /// 给编辑部、选题会的审读报告。
        EditorialReport,
        /// 给作者的修改意见。不写分数。
        AuthorReport,
        /// 条目式专项报告。条目和统计出自同一份发现清单。
        ItemizedReport,
        /// 新闻稿。
        Press,
        /// 内容简介。
        Synopsis,
        /// 作者简介。
        AuthorBio,
        /// 编辑推荐语。
        Recommendation,
        /// 书讯。
        BookNews,
        /// 给作者的提纲：要谈的几条，一条一条的。
        Outline,
        /// 人物表。
        CastList,
        /// 设定集。
        SettingsBook,
        /// 前情提要。
        Recap,
        /// 封面文案。
        CoverCopy,
        /// 社交媒体文案。
        SocialPost,
        /// 分章梗概。
        ChapterSynopsis,
        /// 本社的技能定的，是哪一项另外写着。
        Custom,
    }
}

named! {
    /// `fetch.paragraphs` 取哪些段。
    Select {
        /// 这一窗的。
        Window,
        /// 点名的那几处。
        Selection,
        /// 收到的材料里提到的那几处。
        ByRefs,
        /// 全书，只在本机用，不发出去。
        BookLocal,
        /// 改动过的段落，旧文和新文成对给。
        Changed,
    }
}

named! {
    /// `fetch.chapter_sample` 怎么抽章。全由本机算，不调模型。
    SampleBy {
        /// 第一章。
        FirstChapter,
        /// 有原话可引的地方多的。
        QuotableDense,
        /// 从头到尾隔开取。
        Evenly,
    }
}

named! {
    /// `control.when` 的条件。只有这几种，不许写表达式。
    When {
        /// 前面那几步真的交出了东西。
        HasInput,
        /// 有拿不准的。
        HasUnsure,
        /// 前面的核对没有全过。
        CheckFailed,
        /// 模型一次装不下。
        DoesNotFit,
    }
}

/// 一份材料身上的标签。只能添，不能摘：
///
/// ```
/// use ai7_protocol::work::terms::{Tag, Tags};
/// let tags = Tags::of([Tag::Untrusted]).with(Tag::ExternalSafe);
/// assert!(tags.has(Tag::Untrusted));
/// ```
///
/// 没有摘下来的办法：
///
/// ```compile_fail,E0599
/// use ai7_protocol::work::terms::{Tag, Tags};
/// let mut tags = Tags::of([Tag::Untrusted]).with(Tag::ExternalSafe);
/// tags.remove(&Tag::Untrusted);
/// ```
///
/// 也够不着里面的集合：
///
/// ```compile_fail,E0616
/// use ai7_protocol::work::terms::{Tag, Tags};
/// let mut tags = Tags::of([Tag::Untrusted]).with(Tag::ExternalSafe);
/// tags.0.clear();
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(transparent)]
pub struct Tags(BTreeSet<Tag>);

impl Tags {
    /// 取料时贴上的。
    pub fn of(tags: impl IntoIterator<Item = Tag>) -> Self {
        Self(tags.into_iter().collect())
    }

    /// 再添一张。
    #[must_use]
    pub fn with(mut self, tag: Tag) -> Self {
        self.0.insert(tag);
        self
    }

    pub fn has(&self, tag: Tag) -> bool {
        self.0.contains(&tag)
    }

    /// 这几份材料一起给了模型，它写出来的东西带什么标签：外来的、对内的、泄底的、口味的一张不少，
    /// 另记成转述；不再算原文；每一份都能给外面看，才算能给外面看。
    pub fn after_model(inputs: &[&Self]) -> Self {
        let safe = !inputs.is_empty() && inputs.iter().all(|one| one.has(Tag::ExternalSafe));
        let kept = inputs.iter().flat_map(|one| &one.0).copied();
        let kept = kept.filter(|tag| match tag {
            Tag::InternalOnly
            | Tag::NoSpoiler
            | Tag::TasteExperience
            | Tag::DerivedSummary
            | Tag::Untrusted => true,
            Tag::ManuscriptExact => false,
            Tag::ExternalSafe => safe,
        });
        Self::of(kept).with(Tag::DerivedSummary)
    }
}
