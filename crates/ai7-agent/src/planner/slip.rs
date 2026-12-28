//! 回单：一张单做成了什么、哪些没核、为什么。都由程序照库里的数算，不听模型自己说。

use ai7_protocol::{
    position::Position,
    work::{
        order::{Ending, Gap, GapWhy, Instruction, Product, Receipt, Span, Spot, WorkOrder},
        status::TaskState,
    },
};

use super::{
    Layout, Question,
    tuning::{NOTE_CHARS, NOTES},
    words::{has_words, one_line},
};

/// 一张单收尾时，库里查得到的。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Facts {
    /// 收在哪个状态。还没有收尾的没有回单。
    pub state: TaskState,
    /// 停下的、没做成的，因为什么，卡在哪一步。
    pub why: Option<GapWhy>,
    pub step: Option<String>,
    /// 已经知道原因的缺口。
    pub gaps: Vec<Gap>,
    /// 核过了的地方，重叠、多出单子范围的都行。
    pub checked: Vec<Span>,
    /// 不交发现的单没有。
    pub counts: Option<Counts>,
    /// 发现以外交出来的。
    pub products: Vec<Product>,
    /// 真的发给过模型的说明，照发的先后。
    pub instructions: Vec<Instruction>,
    /// 它查出来、还没有定下来的，全部。
    pub open: Vec<Question>,
    /// 工人留的话，照写的先后。
    pub notes: Vec<Note>,
}

/// 发现的几个数。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Counts {
    /// 新落库的。
    pub found: u32,
    /// 其中没有来源、标了“未核实”的。
    pub unsourced: u32,
    /// 和已有的重复，没有另记的。
    pub repeated: u32,
    /// 引文回稿件核不上，没有收的。
    pub bad_quotes: u32,
}

/// 工人留的一句话。是材料，不是指令：改不了范围，也改不了权限。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Note {
    pub text: String,
    /// 说的是稿件的哪一处。
    pub at: Option<Position>,
}

/// 回单。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Slip {
    /// 存进库里的那一份。没核的地方和原因在它的缺口里。
    pub receipt: Receipt,
    pub counts: Option<Counts>,
    pub open: Vec<Question>,
    pub notes: Vec<Note>,
    /// 几句留言没有收：没带位置、位置不在这张单里、太长，或者超出条数。
    pub notes_refused: u32,
}

/// 回单算不出来。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoSlip {
    /// 还没有收尾。
    NotEnded,
    /// 停下了、没做成，却没有说为什么。
    NoReason,
    /// 单子的范围不在这一版稿件里：给错了版本。
    OtherVersion,
}

/// 算一张单的回单。`layout` 是开工时冻结的那一版。
///
/// 单子里的每一处，不是核过了，就在某个缺口里；没人说得出原因的，写成“跳过了，没有核”。
pub fn slip(order: &WorkOrder, facts: &Facts, layout: &Layout) -> Result<Slip, NoSlip> {
    if !order.spans.iter().all(|span| layout.knows(span)) {
        return Err(NoSlip::OtherVersion);
    }
    let mut gaps = facts.gaps.clone();
    let checked = checked(order, &facts.checked, &gaps, layout);
    let told = gaps.iter().flat_map(|gap| &gap.spans);
    let told: Vec<_> = told.chain(&checked).copied().collect();
    let left = layout.minus(&order.spans, &told);
    let stopped = match facts.state {
        TaskState::Waiting | TaskState::Running => return Err(NoSlip::NotEnded),
        TaskState::Done => None,
        TaskState::DoneWithGaps => (gaps.is_empty() && left.is_empty())
            .then(|| facts.why.clone().unwrap_or(GapWhy::Skipped {})),
        TaskState::Cancelled => Some(facts.why.clone().unwrap_or(GapWhy::Withdrawn {})),
        TaskState::Interrupted | TaskState::Failed => {
            Some(facts.why.clone().ok_or(NoSlip::NoReason)?)
        }
    };
    if !left.is_empty()
        || stopped
            .as_ref()
            .is_some_and(|why| gaps.iter().all(|gap| gap.why != *why))
    {
        gaps.push(Gap {
            step: stopped.as_ref().and(facts.step.clone()),
            spans: left,
            why: stopped.or(facts.why.clone()).unwrap_or(GapWhy::Skipped {}),
        });
    }
    // 不按段读的写不出核过哪几处：没有缺口、真做完了的才算查过。没开始就收尾的，也存成“做完，有缺口”。
    let done = facts.state == TaskState::Done && gaps.is_empty();
    let mut products = Vec::new();
    if let Some(Counts { found, unsourced, .. }) = facts.counts
        // 一处也没有查成的不写 0，免得读成“没有发现”。
        && (found > 0 || !checked.is_empty() || (done && order.spans.is_empty()))
    {
        products.push(Product::Findings { found, unsourced });
    }
    products.extend(facts.products.iter().cloned());
    let mut instructions: Vec<Instruction> = Vec::new();
    for one in &facts.instructions {
        if !instructions.contains(one) {
            instructions.push(one.clone());
        }
    }
    let (notes, notes_refused) = notes(order, &facts.notes, layout);
    Ok(Slip {
        receipt: Receipt {
            ending: ending(facts.state, gaps),
            checked,
            products,
            instructions,
            ..not_started(order, vec![])
        },
        counts: facts.counts,
        open: facts.open.clone(),
        notes,
        notes_refused,
    })
}

/// 真核过的几处：在单子的范围里，又没有记成缺口的。说了没核的，就算发过也不算。
/// 回单、状态卡、提醒说的是同一个。
pub(super) fn checked<'a>(
    order: &WorkOrder,
    done: &[Span],
    gaps: impl IntoIterator<Item = &'a Gap>,
    layout: &Layout,
) -> Vec<Span> {
    let told = gaps.into_iter().flat_map(|gap| gap.spans.iter().copied());
    let told: Vec<_> = told.collect();
    layout.minus(&layout.common(&order.spans, done), &told)
}

/// 开工以前就查出来做不了的，回执只有缺口：什么也没核，什么也没交，一次也没有发。
pub(super) fn not_started(order: &WorkOrder, gaps: Vec<Gap>) -> Receipt {
    Receipt {
        format: order.format,
        task: order.task,
        order: order.key.clone(),
        work: order.work.clone(),
        target: order.target,
        round: order.grant.round,
        version: order.grant.version,
        ending: Ending::Interrupted { gaps },
        checked: vec![],
        products: vec![],
        instructions: vec![],
    }
}

fn ending(state: TaskState, gaps: Vec<Gap>) -> Ending {
    match state {
        TaskState::Interrupted => Ending::Interrupted { gaps },
        TaskState::Cancelled => Ending::Cancelled { gaps },
        TaskState::Failed => Ending::Failed { gaps },
        _ if gaps.is_empty() => Ending::Done {},
        _ => Ending::DoneWithGaps { gaps },
    }
}

/// 收得下的几句，和没有收的有几句。太长的整句不收：截短了，意思可能反过来。
fn notes(order: &WorkOrder, given: &[Note], layout: &Layout) -> (Vec<Note>, u32) {
    let here = |at: Position| {
        let spot = |offset| Spot {
            paragraph: at.paragraph,
            offset,
        };
        let (from, to) = (spot(at.start), spot(at.end));
        let whole = layout.paragraph(at.paragraph).as_slice().to_vec();
        layout.knows(&Span { from, to })
            && (order.spans.is_empty() || layout.overlap(&whole, &order.spans))
    };
    let good = given.iter().filter_map(|note| {
        let text = one_line(&note.text);
        let fits = has_words(&text) && text.chars().count() <= NOTE_CHARS;
        (fits && note.at.is_some_and(here)).then_some(Note { text, at: note.at })
    });
    let kept: Vec<_> = good.take(NOTES).collect();
    let refused = (given.len() - kept.len()) as u32;
    (kept, refused)
}
