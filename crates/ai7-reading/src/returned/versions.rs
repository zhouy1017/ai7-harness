//! 新版本交接。先计算分档和复用依据。只有持久层确认已另存，才能按编辑的选择形成更新请求。
//! 此处不存库、不把历史写成新稿已核、不发请求。
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use ai7_archive::{self as archive, Baselines, Conclusion, Fact, Harmless};
use ai7_docx::model::Document;
use ai7_protocol::{
    ids::{BookId, ChapterId, ManuscriptId, ParagraphId, VersionId},
    work::{
        inputs::{Input as Read, ResultRef},
        keys::{Digest, Vote},
        order::{Grant, Span, Target, WorkOrder},
    },
};
use ai7_runtime::gate::{Keys, text_digest};
use ai7_text::Lexicon;

use super::{Preview, ReviewError, Row, reuse};

/// 旧版的实际号与新版拟分配的号。尚未确定去向的新段须另分配新号。
#[derive(Clone, Copy)]
pub struct Edition<'a> {
    pub book: BookId,
    pub manuscript: ManuscriptId,
    pub grant: &'a Grant,
    pub chapters: &'a [archive::Chapter<'a>],
}

/// 保存的工单资料和当时记下的键。两者各自完整才能复核。缺资料的产物仍留在 Product 中。
#[derive(Clone)]
pub struct Proof {
    pub keys: Keys,
    pub order: WorkOrder,
    /// 本次实际问的窗口，可能只是工单的一部分。
    pub window: Vec<Span>,
    /// 当时交给算键入口的正文外输入，不能从结果键反推。
    pub inputs: Vec<Read>,
    /// 规则集合的摘要会与技能混在同一把结果键里，必须保留原来的两个清单。
    pub skills: BTreeSet<Digest>,
    pub rules: BTreeSet<Digest>,
    pub vote: Vote,
    pub batch: bool,
}

/// 保留原结果身份和内容摘要，不复制产物。缺任一侧的完整依据也应交进来，列为未复核。
pub struct Product<'a> {
    pub result: ResultRef,
    pub digest: Digest,
    pub conclusion: &'a Conclusion,
    pub previous: Option<Proof>,
    pub current: Option<Proof>,
}

pub struct VersionInput<'a> {
    pub previous: Edition<'a>,
    pub current: Edition<'a>,
    pub baselines: Baselines<'a, 'a>,
    pub lexicon: &'a Lexicon,
    pub harmless: &'a [Harmless],
    pub largest_returns: &'a BTreeMap<ChapterId, usize>,
    pub facts: (&'a [Fact], &'a [Fact]),
    pub products: &'a [Product<'a>],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    Missing,
    Permission,
    Basis,
    Context,
    Archive,
    Dependency,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Reusable,
    /// 保留旧决定与历史。不能据此扣分或记为本稿已核。
    Unchecked(Reason),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reviewed {
    pub result: ResultRef,
    pub status: Status,
}

/// 交接时对照版本和实际落库的稿件快照。保存失败、未保存时没有回执。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Receipt {
    pub previous: VersionId,
    pub saved: VersionId,
    pub snapshot: Digest,
}

/// 持久层须另存新稿，保留原件、旧版、全部历史、未决项及本轮决定。这里只借用它们。
pub struct Transfer<'a> {
    preview: &'a Preview<'a>,
    input: VersionInput<'a>,
    archive: archive::Report,
    review: Vec<Reviewed>,
    expected: Receipt,
}

impl Preview<'_> {
    pub fn draft_texts(&self) -> Vec<&str> {
        self.draft.texts()
    }

    /// 由编辑选择“存为新版本”时调用。十次以内也允许主动选择。
    pub fn prepare_version<'a>(
        &'a self,
        input: VersionInput<'a>,
    ) -> Result<Transfer<'a>, ReviewError> {
        if !self.ready() {
            return Err(ReviewError::BodyPending);
        }
        let a = input.previous;
        let b = input.current;
        if a.book != b.book
            || a.manuscript != b.manuscript
            || a.grant.version == b.grant.version
            || !a.grant.scope.0.contains(&a.book)
            || !b.grant.scope.0.contains(&b.book)
        {
            return Err(ReviewError::WrongVersion);
        }
        let mut results = HashSet::new();
        let mut numbers = HashSet::new();
        for item in input.products {
            if !results.insert(&item.result) || !numbers.insert(item.conclusion.key) {
                return Err(ReviewError::InvalidChoice);
            }
        }
        let (archive, review) = reuse::assess(self, &input)?;
        let expected = receipt(self, &input, &archive, &review);
        Ok(Transfer {
            preview: self,
            input,
            archive,
            review,
            expected,
        })
    }
}

impl Transfer<'_> {
    pub fn source(&self) -> &Document {
        self.preview.draft.document
    }
    pub fn ledger(&self) -> &[Row] {
        self.preview.draft.ledger
    }
    pub fn preview(&self) -> &Preview<'_> {
        self.preview
    }
    pub fn previous(&self) -> Edition<'_> {
        self.input.previous
    }
    pub fn current(&self) -> Edition<'_> {
        self.input.current
    }
    pub fn products(&self) -> &[Product<'_>] {
        self.input.products
    }
    pub fn archive(&self) -> &archive::Report {
        &self.archive
    }
    pub fn review(&self) -> &[Reviewed] {
        &self.review
    }
    pub fn expected(&self) -> Receipt {
        self.expected
    }

    /// 接库方在另存事务提交成功后回填真实回执，不可用预计值冒充。此步不选范围。
    pub fn recorded(self, actual: Receipt) -> Result<Saved, ReviewError> {
        if actual != self.expected {
            return Err(ReviewError::WrongVersion);
        }
        let current = self.input.current.chapters;
        let homes: HashMap<_, _> = current
            .iter()
            .flat_map(|c| c.paragraphs.iter().map(move |p| (p.id, c.id)))
            .collect();
        let owners = super::chapters::owners(
            self.preview.input.new_chapters,
            self.preview.draft.laid().len(),
        );
        let chapters: HashSet<_> = current.iter().map(|c| c.id).collect();
        // 换了段号、还没生成新依据的旧结果恰好需要单独重查。候选只用于查冲突，不授予继承权。
        let mut destinations = HashMap::new();
        for link in self.preview.pairing.links() {
            for &i in &link.old {
                destinations.insert(self.preview.input.old[i].id, &link.new);
            }
        }
        // 待更新的旧记录可能恰好少了输入表。窗口里的每一段都算读过，首尾两段删了也不例外。
        let layout = |chapters: &[archive::Chapter<'_>]| -> Vec<(ParagraphId, u32, usize)> {
            chapters
                .iter()
                .enumerate()
                .flat_map(|(i, c)| c.paragraphs.iter().map(move |p| (i, p)))
                .map(|(i, p)| (p.id, ai7_text::utf16_len(p.text), i))
                .collect()
        };
        let index = |rows: &[(ParagraphId, u32, usize)]| -> HashMap<_, _> {
            rows.iter().enumerate().map(|(i, r)| (r.0, i)).collect()
        };
        let (was, now) = (layout(self.input.previous.chapters), layout(current));
        let (was_at, now_at) = (index(&was), index(&now));
        let mut next_chapters = vec![HashSet::new(); self.input.previous.chapters.len()];
        for (i, c) in self.input.previous.chapters.iter().enumerate() {
            for para in &c.paragraphs {
                if let Some(js) = destinations.get(&para.id) {
                    next_chapters[i]
                        .extend(js.iter().filter_map(|&j| owners[j].map(|n| current[n].id)));
                }
            }
        }
        let mut items = HashMap::new();
        for product in self.input.products {
            let one = product.conclusion;
            let mut parts: HashSet<_> = one
                .chapters
                .iter()
                .filter(|id| chapters.contains(id))
                .copied()
                .collect();
            let mut paragraphs = one.paragraphs.clone();
            for (prior, record) in [(true, &product.previous), (false, &product.current)] {
                let Some(proof) = record else {
                    continue;
                };
                for target in [
                    proof.order.target,
                    proof.keys.result.target,
                    proof.keys.send.target,
                ] {
                    if let Target::Chapter { chapter } = target
                        && chapters.contains(&chapter)
                    {
                        parts.insert(chapter);
                    }
                }
                for seen in proof.keys.read.iter().chain(&proof.inputs) {
                    if let ai7_protocol::work::inputs::Seen::Paragraph { paragraph, .. } = seen.read
                    {
                        paragraphs.push(paragraph);
                    }
                }
                for span in proof
                    .window
                    .iter()
                    .chain(&proof.keys.send.spans)
                    .chain(&proof.order.spans)
                {
                    let (a, b) = (span.from.paragraph, span.to.paragraph);
                    let (rows, at) = if prior {
                        (&was, &was_at)
                    } else {
                        (&now, &now_at)
                    };
                    let (Some(&i), Some(&j)) = (at.get(&a), at.get(&b)) else {
                        paragraphs.extend([a, b]);
                        continue;
                    };
                    if i > j {
                        paragraphs.extend([a, b]);
                        continue;
                    }
                    let ((i, _), (j, _)) =
                        reuse::trim((i, span.from.offset), (j, span.to.offset), |k| rows[k].1);
                    if i > j {
                        continue;
                    }
                    let (start, end) = (rows[i].2, rows[j].2);
                    if !prior {
                        parts.extend(current[start..=end].iter().map(|c| c.id));
                        continue;
                    }
                    // 中间整章按章取。首尾两章只取窗口盖到的段。
                    for ch in next_chapters.iter().take(end).skip(start + 1) {
                        parts.extend(ch.iter().copied());
                    }
                    let covered = &rows[i..=j];
                    let head = covered.iter().take_while(|r| r.2 == start);
                    let tail = covered.iter().rev().take_while(|r| r.2 == end);
                    paragraphs.extend(head.chain(tail).map(|r| r.0));
                }
            }
            for id in paragraphs {
                parts.extend(homes.get(&id).copied());
                if let Some(candidates) = destinations.get(&id) {
                    parts.extend(
                        candidates
                            .iter()
                            .filter_map(|&j| owners[j].map(|c| current[c].id)),
                    );
                }
            }
            items.insert(product.result.clone(), parts);
        }
        Ok(Saved {
            receipt: actual,
            chapters,
            items,
            review: self.review,
        })
    }
}

/// 只计算摘要，回执和更新范围里均无稿件内容。段界、章界、编号、先后、授权和处置改变都会使旧回执失效。
fn receipt(
    p: &Preview<'_>,
    input: &VersionInput<'_>,
    archive: &archive::Report,
    review: &[Reviewed],
) -> Receipt {
    fn proof(x: &Proof) -> Digest {
        let k = &x.keys;
        let raw = serde_json::to_string(&(
            (
                &x.order, &x.window, &x.inputs, &x.skills, &x.rules, x.vote, x.batch,
            ),
            &k.result,
            &k.send,
            &k.purpose,
            &k.series,
            &k.grounds,
            &k.items,
            &k.read,
        ))
        .expect("工单依据可以编码");
        text_digest(&raw)
    }
    let shape = |e: Edition<'_>| {
        e.chapters
            .iter()
            .map(|c| {
                (
                    c.id,
                    c.level,
                    c.paragraphs
                        .iter()
                        .map(|v| (v.id, text_digest(v.text)))
                        .collect::<Vec<_>>(),
                )
            })
            .collect::<Vec<_>>()
    };
    let a = input.previous;
    let b = input.current;
    let products: Vec<_> = input
        .products
        .iter()
        .map(|x| {
            (
                &x.result,
                x.digest,
                x.conclusion,
                x.previous.as_ref().map(proof),
                x.current.as_ref().map(proof),
            )
        })
        .collect();
    let links: Vec<_> = p
        .pairing
        .links()
        .iter()
        .map(|l| (&l.old, &l.new, l.kind as u8, l.moved))
        .collect();
    let snapshot = serde_json::to_string(&(
        a.book,
        a.manuscript,
        a.grant,
        shape(a),
        b.manuscript,
        b.grant,
        shape(b),
        products,
        links,
        archive,
        text_digest(&format!("{review:?}")),
        // 快照只在交接时生成一次。非协议对象逐项取摘要，不把原字写进回执。
        text_digest(&format!("{:?}", p.decisions())),
        (
            text_digest(&format!("{:?}", p.input.held)),
            text_digest(&format!("{:?}", p.draft.ledger)),
            text_digest(&format!("{:?}", p.draft.document)),
            text_digest(&format!("{:?}", p.draft.signers)),
            text_digest(&format!("{:?}", p.draft.bounded)),
            text_digest(&format!("{:?}", p.report())),
            text_digest(&format!("{:?}", p.draft.anchors)),
            text_digest(&format!("{:?}", p.input.old_chapters)),
            text_digest(&format!("{:?}", p.input.new_chapters)),
        ),
    ))
    .expect("编号和摘要可以编码");
    Receipt {
        previous: a.grant.version,
        saved: b.grant.version,
        snapshot: text_digest(&snapshot),
    }
}

/// 已经另存。只有这个状态才能形成请求，没有预选项。
pub struct Saved {
    receipt: Receipt,
    chapters: HashSet<ChapterId>,
    items: HashMap<ResultRef, HashSet<ChapterId>>,
    review: Vec<Reviewed>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Scope {
    Chapter(ChapterId),
    Result(ResultRef),
    All,
}

pub struct UpdateRequest {
    version: VersionId,
    scopes: Vec<Scope>,
}

impl UpdateRequest {
    pub fn version(&self) -> VersionId {
        self.version
    }
    pub fn scopes(&self) -> &[Scope] {
        &self.scopes
    }
}

impl Saved {
    pub fn review(&self) -> &[Reviewed] {
        &self.review
    }

    /// 传入主动选定的范围和持久层重新核对的当前回执。拒绝混选全书、
    /// 重复选择同一项或同时选一章和已经落在该章里的结果。
    pub fn request(
        &self,
        current: Receipt,
        selected: &[Scope],
    ) -> Result<UpdateRequest, ReviewError> {
        if self.receipt != current {
            return Err(ReviewError::Stale);
        }
        if selected.is_empty() {
            return Err(ReviewError::InvalidScope);
        }
        let mut seen = HashSet::new();
        for choice in selected {
            let valid = match choice {
                Scope::All => selected.len() == 1,
                Scope::Chapter(id) => self.chapters.contains(id),
                Scope::Result(id) => self.items.contains_key(id),
            };
            if !valid || !seen.insert(choice) {
                return Err(ReviewError::InvalidScope);
            }
        }
        for choice in selected {
            if let Scope::Result(id) = choice
                && self.items[id]
                    .iter()
                    .any(|c| seen.contains(&Scope::Chapter(*c)))
            {
                return Err(ReviewError::InvalidScope);
            }
        }
        Ok(UpdateRequest {
            version: current.saved,
            scopes: selected.to_vec(),
        })
    }
}
