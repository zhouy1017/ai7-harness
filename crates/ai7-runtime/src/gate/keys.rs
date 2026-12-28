//! 两把键怎么算、怎么写。
//!
//! 照 `docs/0.9/research/00-selection-proposal.md` 第 12 节的 A1、A16：
//!
//! | | 发送键 | 结果键 |
//! |---|---|---|
//! | 服务商、站点、模型 | 在 | 不在 |
//! | 读哪几处、决定性输入、技能和规则、第几票 | 在 | 在 |
//! | 给谁看、写哪种文档 | 在 | 在，不然给作者的会拿到给编辑部的那一份 |
//! | 只作参考的输入（本章底账、只读的邻句） | 在，它也发出去了 | 不在，只记进输入表 |
//! | 账号、任务号、工单号、工单里写的“为什么做” | 不在 | 不在 |
//!
//! 参考性输入变了，发送键跟着变，但是放行先看结果键：同一把结果键下正在发的、结果不明的，照样等着、
//! 照样挂起（见 [`decide`](super::decide)），所以多不出一次外发。
//!
//! 稿件一改，两把键都会变。旧结论还是不是这件事的、没有改的段落还算不算核过，看另外两样：
//! [`Keys::purpose`] 和 [`Keys::grounds`]。决定性输入分三种，各算各的：
//!
//! | | 算在哪里 | 变了怎么办 |
//! |---|---|---|
//! | 编辑定的：标准、原话、豁免、简报；没有说分到这一次、却命中了的规则 | `purpose` | 是另一件事，没有旧结论 |
//! | 从稿件别处、别的步骤来的：事实、某人、某词、没搜到、章节清单、别的结果、这几处以外的段落 | `grounds` | 还是那件事，旧结论算不算数由比对说 |
//! | 从这几处正文里算出来的：分到这一次的规则，命中了哪几条 | 都不算 | 那几段的文字已经变了，认得出来 |
//!
//! 分到这一次的是哪几条规则（[`Question::rules`]），和技能的版本、第几票一样算在 `purpose` 里。一条条问的，问的是
//! 哪几条也算在里面，另外单列一份 [`Keys::items`]。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::{
    ids::ParagraphId,
    work::{
        inputs::{Input, ResultRef, Seen, Weight},
        keys::{Digest, ResultKey, SendKey, Vote},
        order::{GapWhy, Span, WorkKind, WorkOrder},
    },
};
use serde::{Deserialize, Serialize};

use super::places::{Para, expand, join};

/// 键的写法是第几版。
///
/// 写法一变，盘上存着的旧键就都认不出来，发过的、结果不明的会再发一遍。所以要变就加一，并且照存下的
/// 各项把旧键重算。协议里给键加项、改名、换先后也算变，用例里写死了几个数，会变红。
const FORMAT: u32 = 1;

/// 要问模型的一件事。
#[derive(Debug, Clone, Copy)]
pub struct Question<'a> {
    /// 授权域、工作类别、目标、审阅标准、编辑的原话、给谁看、写哪种文档，都从工单里取。
    pub order: &'a WorkOrder,
    /// 这一稿的段落。整本或者整章都行，要按先后、中间不少。
    pub draft: &'a [Para],
    /// 这一次读哪几处，也就是这一窗。不读正文的空着。
    pub spans: &'a [Span],
    /// 正文以外还读了什么：命中的规则、豁免、简报、事实、别的步骤的结果、查过的清单和没搜到的词，
    /// 以及只作参考的底账和邻句。标准和编辑的原话由这里补上。
    ///
    /// 豁免和简报照整份工作的给，裁小了也不跟着少给：少一条，问的就是另一件事。复审哪几条候选、
    /// 核哪几处矛盾、专项查哪几个词，要一条一条放进来（候选、矛盾和别的分批判定的条目算别的步骤的结果，词算
    /// 查过的词），不然两条分不开，重新分批以后也认不出哪几条已经问过。判它们时凭的不要也放成别的步骤的结果：
    /// 几批都带着同一份，会当成问了同一条，这一批要等那一批。
    /// 查的是哪几条规则，不靠命中的分，靠 `rules`。
    pub read: &'a [Input],
    /// 照改动更新旧结论的才有。
    pub update: Option<Update<'a>>,
    /// 用到的技能，每份的摘要，用 `ai7_skills::core::version_of` 的那个数。
    pub versions: &'a BTreeSet<Digest>,
    /// 这一次查的是哪几条规则，每条的摘要，正文命中没命中都给。和命中时写进 [`Seen::Rule`] 的是同一个数，
    /// 管哪里、什么情况下用、让给哪几条，也都要算在这个数里。
    ///
    /// 一次查全的，给启用的整套。规则多、同一处分几次查的，或者专项只查几条的，只给分到这一次的：给了整套，
    /// 没有查过的那几条会当成核过。分好以后，改了稿、裁小了都不重分：多一条少一条，就是另一件事，要整份重发。
    pub rules: &'a BTreeSet<Digest>,
    pub vote: Vote,
}

/// 照改动更新旧结论，另外给的两样。旧结论的版本、改动的内容，变了一样就是另一次更新。
#[derive(Debug, Clone, Copy)]
pub struct Update<'a> {
    /// 更新的是哪几条旧结论，和它们那一版内容的摘要。
    pub old: &'a [(ResultRef, Digest)],
    pub changes: &'a [Change],
}

/// 一段改动。新加的没有以前，删掉的没有以后。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Change {
    pub paragraph: ParagraphId,
    pub before: Option<Digest>,
    pub after: Option<Digest>,
}

/// 发到哪里。没有放账号的地方：换号绕不过防重。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Via<'a> {
    pub provider: &'a str,
    /// 服务商的哪个站点，或者哪个官方客户端。
    pub line: &'a str,
    pub model: &'a str,
}

/// 一件事的两把键。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Keys {
    pub result: ResultKey,
    pub send: SendKey,
    /// 问的是不是同一件事：不看问的是哪几段、稿件现在怎么写，也不看是从头问还是照改动更新。
    /// 同一处分几次查规则的，每一次是一件事。和结果一起存下。
    ///
    /// 改稿以前的结论，它相同的才能拿来用；核过的地方按它分开记，见 [`Checked`](super::Checked)。
    pub purpose: String,
    /// 不看问的是哪几条的 `purpose`：一条条问的分成几批，各批的 `purpose` 不同，它一样。别的工作两样说的是一回事。
    pub series: String,
    /// 这几处正文以外，还凭了稿件别处的什么。和结果一起存下。
    ///
    /// 它变了，没有改过的段落也可能要重查，不能只发改过的那几段，见 [`Kept::grounds`](super::Kept)。
    pub grounds: String,
    /// 一条条问的，问的是哪几条。和发送记录一起存下：重新分批以后 `purpose` 就变了，靠它认出沾着的那几条。
    pub items: Items,
    /// 读过的全部输入，参考性的也在内，每样一条。正文那几段排在最前面。
    pub read: Vec<Input>,
}

/// 一条条问的，问的是哪几条。只看是哪一条，不看它现在的内容。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Items {
    /// 不是一条条问的：问的就是那几段。
    No,
    /// 一批批答的：哪几条候选、哪几处矛盾。给看哪几段原文，问的都是那几条。
    Batch(BTreeSet<Digest>),
    /// 一窗窗找的：哪几个词。同样的词，换一窗就是另一处。
    Words(BTreeSet<Digest>),
}

impl Items {
    /// 同一步的两次，问到的有没有一样的。`touch` 是问的那几段沾没沾着，见 [`overlaps`](super::overlaps)。
    ///
    /// 说不出是哪几条的，只看那几段。
    pub fn meet(&self, other: &Self, touch: bool) -> bool {
        let same = |one: &BTreeSet<_>, other: &BTreeSet<_>| {
            (!one.is_empty() && !other.is_empty()).then(|| !one.is_disjoint(other))
        };
        match (self, other) {
            (Self::Batch(one), Self::Batch(other)) => same(one, other).unwrap_or(touch),
            (Self::Words(one), Self::Words(other)) => touch && same(one, other).unwrap_or(true),
            _ => touch,
        }
    }
}

impl Question<'_> {
    /// 算两把键。这一次要读的地方在稿件里指不准，算不出来。
    ///
    /// 分批判定的一步不用它，用 [`batch_keys`](Self::batch_keys)。
    pub fn keys(&self, via: &Via<'_>) -> Result<Keys, GapWhy> {
        self.keys_by(via, by_item(self.order.work.kind()))
    }

    /// 分批判定的一步（`llm.judge_batch`）的两把键。不管是哪一类工作，问的都是那几条，不是给它看的那几段：
    /// 用了 [`keys`](Self::keys)，这一批会拿到另一批的答案。
    pub fn batch_keys(&self, via: &Via<'_>) -> Result<Keys, GapWhy> {
        self.keys_by(via, Some(ByItem::Batch))
    }

    fn keys_by(&self, via: &Via<'_>, by_item: Option<ByItem>) -> Result<Keys, GapWhy> {
        let order = self.order;
        let pieces = expand(self.draft, self.spans)?;
        let spans = join(self.draft, &pieces);
        let text = pieces.iter().map(|&(at, _)| Seen::Paragraph {
            paragraph: self.draft[at].id,
            digest: self.draft[at].text,
        });
        let text: Vec<Seen> = text.collect();

        // 正文以外的是一堆，谁先谁后不算数，重的只算一次。
        let mut decisive = Heap::default();
        let mut reference = Heap::default();
        for Input { read, weight } in self.read {
            match weight {
                Weight::Decisive => decisive.add(read.clone()),
                Weight::Reference => reference.add(read.clone()),
            }
        }
        if let Some(standard) = order.work.standard() {
            decisive.add(Seen::Standard {
                digest: digest("standard", standard),
            });
        }
        // 编辑这次问的话不算进来，第二问会拿到第一问的答案。
        if let Some(asked) = &order.asked {
            decisive.add(Seen::Request {
                digest: text_digest(asked),
            });
        }
        // 每样只记一条：正文里有的不再另记，已经算决定性的不再当参考。
        for seen in &text {
            decisive.drop(seen);
            reference.drop(seen);
        }
        // 查过这几条规则，不等于也查过别的几条。合成一份，混不进技能的那些里去。
        let mut versions = self.versions.clone();
        if !self.rules.is_empty() {
            versions.insert(digest("rules", self.rules));
        }
        // 给谁看、写哪种文档不同，写出来的就不是一样东西，不能互相顶替。
        let mut made_for = digest("made_for", &(order.channel, order.document));
        // 分批判定与普通成稿即使读了完全一样的材料，问的也不是一件事。
        if matches!(by_item, Some(ByItem::Batch))
            && !matches!(self::by_item(order.work.kind()), Some(ByItem::Batch))
        {
            made_for = digest("judge_batch", &made_for);
        }
        let mut asks = vec![made_for];
        let mut grounds = Vec::new();
        let mut every = BTreeSet::new();
        let mut asked = BTreeSet::new();
        for seen in decisive.0.values() {
            match role(seen, self.rules) {
                Role::Asked => asks.push(digest("decisive", seen)),
                Role::Hit => {}
                Role::Ground => {
                    grounds.push(digest("decisive", seen));
                    let work = order.work.kind();
                    let id = item(work, seen);
                    every.extend(id);
                    if by_item.is_some_and(|by| by.asks_about(work, seen)) {
                        asked.extend(id);
                    }
                }
            }
        }
        // 分不出哪几样是问的、哪几样只是凭据，就都算：宁可多等一次。
        let asked = if asked.is_empty() {
            every.clone()
        } else {
            asked
        };
        let items = match by_item {
            None => Items::No,
            Some(ByItem::Batch) => Items::Batch(asked),
            Some(ByItem::Words) => Items::Words(asked),
        };
        let mut result = ResultKey {
            scope: order.grant.scope.clone(),
            work: order.work.kind(),
            target: order.target,
            decisive: asks,
            versions,
            vote: self.vote,
        };
        let series = written("series", &result);
        if by_item.is_some() {
            result.decisive.extend(every);
        }
        let purpose = written("purpose", &result);
        let grounds = written("grounds", &grounds);

        // 照改动更新的是同一件事的另一次：目的不变，键要变。
        let mut changes = BTreeSet::new();
        if let Some(update) = self.update {
            for (result, digest) in update.old {
                decisive.add(Seen::Result {
                    result: result.clone(),
                    digest: *digest,
                });
            }
            changes.extend(update.changes.iter().map(|one| digest("change", one)));
        }
        for seen in decisive.0.values() {
            reference.drop(seen);
        }

        let mut inputs = Vec::new();
        if !text.is_empty() {
            // 同一段里的不同几句也是两件事，所以范围也算。
            inputs.push(digest("spans", &spans));
        }
        inputs.extend(text.iter().map(|seen| digest("decisive", seen)));
        inputs.push(made_for);
        inputs.extend(decisive.digests("decisive"));
        inputs.extend(changes);

        result.decisive.clone_from(&inputs);
        inputs.extend(reference.digests("reference"));
        let send = SendKey {
            scope: result.scope.clone(),
            provider: via.provider.to_owned(),
            line: via.line.to_owned(),
            model: via.model.to_owned(),
            work: result.work,
            target: result.target,
            spans,
            inputs,
            versions: result.versions.clone(),
            vote: result.vote,
        };

        let weighed = |weight| move |read| Input { read, weight };
        let read = text.into_iter().chain(decisive.0.into_values());
        let read = read.map(weighed(Weight::Decisive));
        let read = read.chain(reference.0.into_values().map(weighed(Weight::Reference)));
        Ok(Keys {
            result,
            send,
            purpose,
            series,
            grounds,
            items,
            read: read.collect(),
        })
    }
}

/// 一样决定性输入，算在哪里。见这个文件开头的表。
enum Role {
    /// 编辑定的，和没有说分到这一次、却命中了的规则：说不清以前查过没有，当作另问的。
    Asked,
    /// 从这几处正文里算出来的：分到这一次的规则里命中了的。
    Hit,
    /// 从稿件别处、别的步骤来的。
    Ground,
}

fn role(seen: &Seen, rules: &BTreeSet<Digest>) -> Role {
    match seen {
        Seen::Standard { .. }
        | Seen::Request { .. }
        | Seen::Exemption { .. }
        | Seen::Habit { .. }
        | Seen::Brief { .. } => Role::Asked,
        Seen::Rule { digest, .. } if rules.contains(digest) => Role::Hit,
        Seen::Rule { .. } => Role::Asked,
        Seen::Paragraph { .. }
        | Seen::Fact { .. }
        | Seen::Result { .. }
        | Seen::ChapterList { .. }
        | Seen::Person { .. }
        | Seen::Word { .. }
        | Seen::NotFound { .. }
        | Seen::Claim { .. }
        | Seen::Excerpt { .. }
        | Seen::Material { .. }
        | Seen::Feedback { .. } => Role::Ground,
    }
}

/// 一条条问的是哪一种。
#[derive(Clone, Copy)]
enum ByItem {
    Batch,
    Words,
}

impl ByItem {
    /// 读进来的这一样，是问的那几条里的一条，还是判它的时候凭的。照 [`Question::read`] 说的放法认：几批候选凭着
    /// 同一条事实，还是各问各的。
    const fn asks_about(self, work: WorkKind, seen: &Seen) -> bool {
        match self {
            Self::Batch if matches!(work, WorkKind::FactCheck) => {
                matches!(seen, Seen::Claim { .. })
            }
            Self::Batch if matches!(work, WorkKind::Translate | WorkKind::ArrangeWords) => {
                matches!(seen, Seen::Material { .. })
            }
            Self::Batch => matches!(seen, Seen::Result { .. }),
            Self::Words => matches!(seen, Seen::Word { .. } | Seen::NotFound { .. }),
        }
    }
}

/// 一条条问的：哪几条候选、哪几处矛盾、哪几个词、哪几段资料，也算“问的是什么”，不然这一条会拿到另一条的答案。
///
/// 别的工作不算：同一份报告，采纳一条建议就少凭一条发现，还是那份报告。它们里头分批判定的那一步算。
const fn by_item(work: WorkKind) -> Option<ByItem> {
    match work {
        WorkKind::Recheck
        | WorkKind::Reconcile
        | WorkKind::FactCheck
        | WorkKind::CompareDocument
        | WorkKind::CompareVolumes
        | WorkKind::SampleReview
        | WorkKind::Translate
        | WorkKind::ArrangeWords => Some(ByItem::Batch),
        WorkKind::Scan => Some(ByItem::Words),
        WorkKind::LocalCheck
        | WorkKind::CloseCheck
        | WorkKind::DeepRead
        | WorkKind::Report
        | WorkKind::RewriteSelection
        | WorkKind::Ask
        | WorkKind::SetStandard
        | WorkKind::BuildArchive
        | WorkKind::RewriteComments
        | WorkKind::DerivedDocument
        | WorkKind::Plan
        | WorkKind::SeriesArchive
        | WorkKind::DraftSkill
        | WorkKind::Learn
        | WorkKind::Converse => None,
    }
}

/// 是哪一条，不看它现在的内容。同一个词，搜到了和没搜到是同一条。
fn item(work: WorkKind, seen: &Seen) -> Option<Digest> {
    match seen {
        Seen::Fact { fact, .. } => Some(digest("fact", fact)),
        Seen::Person { name, .. } => Some(digest("person", name)),
        Seen::Word { word, .. } | Seen::NotFound { word } => Some(digest("word", word)),
        Seen::Result { result, .. } => Some(digest("result", result)),
        Seen::Claim { claim, .. } => Some(digest("claim", claim)),
        // 译的、整理的就是这一段。别的工作里资料是依据：多取回一段，问的还是那一条。
        Seen::Material { material, .. }
            if matches!(work, WorkKind::Translate | WorkKind::ArrangeWords) =>
        {
            Some(digest("material", material))
        }
        Seen::Paragraph { .. }
        | Seen::Rule { .. }
        | Seen::Exemption { .. }
        | Seen::Standard { .. }
        | Seen::Brief { .. }
        | Seen::Request { .. }
        | Seen::ChapterList { .. }
        | Seen::Excerpt { .. }
        | Seen::Material { .. }
        | Seen::Habit { .. }
        | Seen::Feedback { .. } => None,
    }
}

/// 一堆输入，按内容排，不按给的先后。
#[derive(Default)]
struct Heap(BTreeMap<String, Seen>);

impl Heap {
    fn add(&mut self, seen: Seen) {
        self.0.insert(json(&seen), seen);
    }

    fn drop(&mut self, seen: &Seen) {
        self.0.remove(&json(seen));
    }

    fn digests(&self, what: &str) -> impl Iterator<Item = Digest> {
        self.0.values().map(move |seen| digest(what, seen))
    }
}

/// 一段文字的摘要。和库里 `ai7_digest(text)` 算的是同一个数。
pub fn text_digest(text: &str) -> Digest {
    ai7_store::digest::Digest::default()
        .text(text)
        .done()
        .into()
}

/// 发送键存进库里、拿去比较的写法。前面带着是哪一把、第几版写法。
pub fn send_text(key: &SendKey) -> String {
    written("send", key)
}

/// 结果键存进库里、拿去比较的写法。
pub fn result_text(key: &ResultKey) -> String {
    written("result", key)
}

fn written(kind: &str, key: &impl Serialize) -> String {
    format!("{kind}:{FORMAT}:{}", digest(kind, key))
}

/// 一样东西的摘要。先写成 JSON，所以哪一项是哪一项分得清：里面夹着引号、逗号，空着和没有，
/// 挪到隔壁一项，都是不同的数。`what` 是它的种类，种类不同，内容再像也不同。
fn digest(what: &str, of: &impl Serialize) -> Digest {
    let digest = ai7_store::digest::Digest::default();
    digest.text(what).text(&json(of)).done().into()
}

pub(super) fn json(of: &impl Serialize) -> String {
    serde_json::to_string(of).expect("键里的东西都写得成 JSON")
}
