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
//! 分到这一次的是哪几条规则（[`Question::rules`]），和技能的版本、第几票一样算在 `purpose` 里。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::{
    ids::ParagraphId,
    work::{
        inputs::{Input, ResultRef, Seen, Weight},
        keys::{Digest, ResultKey, SendKey, Vote},
        order::{GapWhy, Span, WorkKind, WorkOrder},
    },
};
use serde::Serialize;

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
    /// 核哪几处矛盾、专项查哪几个词，要放进来（候选和矛盾算别的步骤的结果），不然两条分不开。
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
    /// 这几处正文以外，还凭了稿件别处的什么。和结果一起存下。
    ///
    /// 它变了，没有改过的段落也可能要重查，不能只发改过的那几段，见 [`Kept::grounds`](super::Kept)。
    pub grounds: String,
    /// 读过的全部输入，参考性的也在内，每样一条。照着写进输入表。
    pub read: Vec<Input>,
}

impl Question<'_> {
    /// 算两把键。这一次要读的地方在稿件里指不准，算不出来。
    pub fn keys(&self, via: &Via<'_>) -> Result<Keys, GapWhy> {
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
        let made_for = digest("made_for", &(order.channel, order.document));
        let mut asks = vec![made_for];
        let mut grounds = Vec::new();
        let mut items = BTreeSet::new();
        for seen in decisive.0.values() {
            match role(seen, self.rules) {
                Role::Asked => asks.push(digest("decisive", seen)),
                Role::Hit => {}
                Role::Ground => {
                    grounds.push(digest("decisive", seen));
                    items.extend(item(order.work.kind(), seen));
                }
            }
        }
        if by_item(order.work.kind()) {
            asks.extend(items);
        }
        let mut result = ResultKey {
            scope: order.grant.scope.clone(),
            work: order.work.kind(),
            target: order.target,
            decisive: asks,
            versions,
            vote: self.vote,
        };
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
            grounds,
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

/// 一条条问的：哪几条候选、哪几处矛盾、哪几个词、哪几段资料，也算“问的是什么”，不然这一条会拿到另一条的答案。
///
/// 别的工作不算：同一份报告，采纳一条建议就少凭一条发现，还是那份报告。
const fn by_item(work: WorkKind) -> bool {
    match work {
        WorkKind::Recheck
        | WorkKind::Reconcile
        | WorkKind::Scan
        | WorkKind::FactCheck
        | WorkKind::CompareDocument
        | WorkKind::CompareVolumes
        | WorkKind::SampleReview
        | WorkKind::Translate
        | WorkKind::ArrangeWords => true,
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
        | WorkKind::Converse => false,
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
        _ => None,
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
