//! 有没有进展，要不要停。
//!
//! 照 `docs/0.9/research/08-agent-planning-and-prompts.md` 3.7 节。全由程序数，模型说自己有进展不算。

use std::collections::BTreeMap;

use ai7_protocol::{
    ids::ParagraphId,
    position::Position,
    work::{
        order::GapWhy,
        status::{Denial, ReplanWhy},
    },
};
use serde::{Deserialize, Serialize};

use super::{
    Refused, limits,
    places::{Ranges, minus, size, tidy},
};

/// 一支活的停滞账。和这一批的结果在同一个事务里存下，重启不清零。里面只有编号、位置和计数，没有稿件文字。
///
/// 总管每发一批、收齐了，调一次 [`Tally::after`]。一张单里规则分几批查的，各批都收齐了才算一批：一批批调，
/// 同一处查第二批规则时没有新核的字，会当成没有进展。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tally {
    stalled: u32,
    /// 编辑点过几次“继续试”。
    resumed: u32,
    demands: u32,
    items: BTreeMap<String, Known>,
    /// 引过、算过数的原文位置。
    cited: BTreeMap<ParagraphId, Ranges>,
}

/// 记得的一件未决的事。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Known {
    closed: bool,
    ever_closed: bool,
    reopened: u32,
    /// 连着几次只添证据、定不下来。
    evidence_only: u32,
}

/// 一批做完以后的事实。
#[derive(Debug, Clone, Copy)]
pub struct Batch<'a> {
    /// 新核了多少字：这一批每一处 [`Checked::add`](super::Checked::add) 交回的数加起来。
    pub newly_checked: u64,
    /// 这一批碰过的未决项，按编号。编号由程序给，不用原话。
    pub items: &'a BTreeMap<String, Item>,
    /// 开工以后，编辑到现在一共又提过几次要求。
    pub demands: u32,
    /// 模型自己取材料时打转了几次，见 [`spins`](super::spins)。
    pub spins: u32,
}

/// 一件未决的事，这一批以后的样子。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    pub state: ItemState,
    /// 这一批添的证据。
    pub evidence: Vec<Evidence>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ItemState {
    /// 还没有定。
    Open,
    /// 定了。
    Settled,
    /// 确定查不到。
    NotFindable,
}

/// 引的一处原文。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Evidence {
    pub at: Position,
    /// 引文回稿件核过，对得上。
    pub verified: bool,
    /// 支持还是反对。没有标明的空着。
    pub stance: Option<Stance>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stance {
    Supports,
    Opposes,
}

/// 下一步怎么办，凭什么。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Judged {
    pub next: Next,
    pub because: Vec<Because>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Next {
    /// 照发。
    GoOn,
    /// 把事实告诉总管：哪里核过了、结果在哪里、还没有定的是哪几件（[`Tally::open`]）。
    Remind,
    /// 一定要重排。新的单和旧的不能同键。
    Replan(ReplanWhy),
    /// 停这一支。没有定的列成缺口，成果留着。编辑点“继续试”才接着做。
    Stop(GapWhy),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Because {
    /// 有进展：新核了这么多字。
    NewlyChecked { units: u64 },
    /// 有进展：这一件头一回有了结论，或者确定查不到。
    Closed { item: String },
    /// 有进展：这一件多了一处以前没有引过的原文。
    NewEvidence { item: String },
    /// 有进展：编辑又提了要求。
    NewDemand,
    /// 上面的一样也没有。
    NoProgress,
    /// 来回翻案：这一件定了又翻开，第几次了。
    BackAndForth { item: String, times: u32 },
    /// 这一件连着几次只添证据，定不下来。
    EvidenceOnly { item: String },
    /// 模型反复取同样的东西，几次。
    Spinning { times: u32 },
    /// 早就停下了，在等编辑。
    AlreadyStopped,
}

impl Tally {
    /// 停滞计数。1 提醒，2 重排，3 停下。
    pub fn stalled(&self) -> u32 {
        self.stalled
    }

    /// 还没有定的是哪几件，按编号。
    pub fn open(&self) -> impl Iterator<Item = &str> {
        let open = self.items.iter().filter(|(_, known)| !known.closed);
        open.map(|(id, _)| id.as_str())
    }

    /// 这一支还能不能发。停下了的一条也不发，等编辑点“继续试”。
    pub fn allow(&self) -> Result<(), Refused> {
        if self.stalled >= limits::STOP_AT {
            return Err(Refused::told(Denial::NoProgress, GapWhy::NoProgress {}));
        }
        Ok(())
    }

    /// 编辑点了“继续试”：计数清零一次，记下来。引过哪里、定过什么照样记得，不会再算一遍进展。
    pub fn try_again(&mut self) {
        self.stalled = 0;
        self.resumed += 1;
    }

    /// 记下一批，判下一步。
    ///
    /// 有进展减一，没有进展加一；来回翻案、只添证据、打转各再加一。一批最多往上走一级：先提醒，再重排，
    /// 重排过还不行才停，哪一级都不跳过去。
    pub fn after(&mut self, batch: &Batch<'_>) -> Judged {
        let before = self.stalled;
        let mut progress = Vec::new();
        let mut setbacks = Vec::new();
        if batch.newly_checked > 0 {
            progress.push(Because::NewlyChecked {
                units: batch.newly_checked,
            });
        }
        if batch.demands > self.demands {
            self.demands = batch.demands;
            progress.push(Because::NewDemand);
        }
        for (id, item) in batch.items {
            self.take(id, item, &mut progress, &mut setbacks);
        }
        let mut worse = setbacks.len() as u32;
        if batch.spins > 0 {
            worse = worse.saturating_add(batch.spins);
            setbacks.push(Because::Spinning { times: batch.spins });
        }
        // 停下以后才到的结果照样记，但不让它自己又动起来。
        if before >= limits::STOP_AT {
            return Judged {
                next: next(before),
                because: vec![Because::AlreadyStopped],
            };
        }
        let mut now = before.saturating_sub(1);
        if progress.is_empty() {
            now = before + 1;
            progress.push(Because::NoProgress);
        }
        self.stalled = now.saturating_add(worse).min(before + 1);
        progress.extend(setbacks);
        Judged {
            next: next(self.stalled),
            because: progress,
        }
    }

    fn take(
        &mut self,
        id: &str,
        item: &Item,
        progress: &mut Vec<Because>,
        setbacks: &mut Vec<Because>,
    ) {
        let item_id = || id.to_owned();
        if self.cite(&item.evidence) {
            progress.push(Because::NewEvidence { item: item_id() });
        }
        let known = self.items.entry(item_id()).or_default();
        let closed = item.state != ItemState::Open;
        match (known.closed, closed) {
            (false, true) if !known.ever_closed => {
                known.ever_closed = true;
                progress.push(Because::Closed { item: item_id() });
            }
            (true, false) => {
                known.reopened += 1;
                if known.reopened >= limits::REOPENED_TOO_OFTEN {
                    setbacks.push(Because::BackAndForth {
                        item: item_id(),
                        times: known.reopened,
                    });
                }
            }
            _ => {}
        }
        if known.closed != closed {
            known.evidence_only = 0;
        } else if !closed && !item.evidence.is_empty() {
            known.evidence_only += 1;
            if known.evidence_only >= limits::EVIDENCE_ONLY {
                known.evidence_only = 0;
                setbacks.push(Because::EvidenceOnly { item: item_id() });
            }
        }
        known.closed = closed;
    }

    /// 这几处里有没有以前没引过的。核得上、标明了支持还是反对的才算；和引过的沾着一点的，还是那一处。
    fn cite(&mut self, evidence: &[Evidence]) -> bool {
        // 先全部和以前的比，再一起记下：先看哪一处都一样。
        let mut new = Vec::new();
        for one in evidence {
            let Position {
                paragraph,
                start,
                end,
            } = one.at;
            if !one.verified || one.stance.is_none() || start >= end {
                continue;
            }
            let cited = self.cited.get(&paragraph).map_or(&[][..], Vec::as_slice);
            if size(&minus(&[(start, end)], cited)) == u64::from(end - start) {
                new.push((paragraph, (start, end)));
            }
        }
        let any = !new.is_empty();
        for (paragraph, range) in new {
            let cited = self.cited.entry(paragraph).or_default();
            cited.push(range);
            *cited = tidy(std::mem::take(cited));
        }
        any
    }
}

fn next(stalled: u32) -> Next {
    if stalled >= limits::STOP_AT {
        Next::Stop(GapWhy::NoProgress {})
    } else if stalled >= limits::REPLAN_AT {
        Next::Replan(ReplanWhy::Stalled)
    } else if stalled >= limits::REMIND_AT {
        Next::Remind
    } else {
        Next::GoOn
    }
}
