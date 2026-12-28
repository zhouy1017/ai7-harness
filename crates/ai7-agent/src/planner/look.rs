//! 每发完一批、数过一次停滞以后看一眼：照计划往下做、提醒、重排，还是停下哪一支。
//!
//! 重排只有四种情况，都由程序看，不问模型。

use std::collections::BTreeSet;

use ai7_protocol::{
    initial::stalled::{REMIND, REPLAN, STOP},
    work::{
        order::{Gap, GapWhy, OrderKey, Span, WorkKind},
        status::{ReplanWhy, TaskState},
    },
};

use super::{Desk, Existing, Question, Ref, desk::Stand, tuning::STALL_REPLANS, words::one_line};

/// 看完以后要做的。三样都空就是照计划往下做。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Look {
    /// 为什么要重排，照 [`ReplanWhy::ALL`] 的先后。空的不用。
    pub replan: Vec<ReplanWhy>,
    pub remind: Vec<Reminder>,
    pub stop: Vec<Halt>,
}

/// 把事实告诉总管的一句话。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reminder {
    pub order: OrderKey,
    pub text: String,
}

/// 第三次没有进展，或者重排的次数用完了、它又停着：停下这一支，告诉编辑。交出来的照留。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Halt {
    pub order: OrderKey,
    /// 没核的地方，记进回执。
    pub gap: Gap,
    /// 等着它的几张，一起停，原因写“等着的那一张没有做成”。原来就停着的不再说一遍。
    pub behind: Vec<OrderKey>,
}

/// 用 `desk` 里的旧单、话、未决项，和上次排计划时存下的比。只看不改。还没有排过计划的，不会叫重排。
///
/// 停滞数是 [`OrderStatus::stalled`](ai7_protocol::work::status::OrderStatus::stalled)，调用方照轻门数的填；
/// 顶替别的单的从 [`Planned::stalled`](super::Planned::stalled) 数起。自己还没有数过一次的，数再大也不管。
pub fn look(desk: &Desk<'_>) -> Look {
    let mut look = Look::default();
    let mut stalled = false;
    for old in desk.orders.iter().filter(|old| old.counted) {
        let state = old.status.state;
        match old.status.stalled {
            // 答坏了、没做成的也停：不然顶替它的再答坏，还是叫重排，永远停不下来。
            STOP.. => {
                let stopped = old.status.why == Some(GapWhy::NoProgress {});
                if (old.open() || state == TaskState::Failed) && !stopped {
                    look.stop.push(halt(old, desk));
                }
            }
            REPLAN.. if desk.basis.stalls < STALL_REPLANS => {
                stalled |= desk.stand(old) == Stand::Stalled;
            }
            // 次数用完了，它又停着：不会再有下一批，数不到第三次，等着它的就一直等下去。
            REPLAN.. if desk.stand(old) == Stand::Stalled && old.stopped() => {
                look.stop.push(halt(old, desk));
            }
            REMIND.. if matches!(state, TaskState::Waiting | TaskState::Running) => {
                look.remind.push(remind(old, desk));
            }
            _ => {}
        }
    }
    if !desk.basis.planned {
        return look;
    }
    let now: Vec<_> = desk.active().collect();
    let before = (1..).zip(&desk.basis.requests);
    let before: Vec<_> = before.filter(|(_, one)| !one.withdrawn).collect();
    let new = |one: &&Question| !desk.basis.questions.contains(&one.number);
    look.replan = ReplanWhy::ALL
        .into_iter()
        .filter(|why| match why {
            ReplanWhy::Blocked => blocked(desk),
            ReplanWhy::NewQuestions => desk
                .questions
                .iter()
                .filter(new)
                .any(|one| !planned_for(one, desk)),
            ReplanWhy::RequestChanged => now != before,
            ReplanWhy::Stalled => stalled,
        })
        .collect();
    look
}

/// 有一张停放了、开不了工，后面还有单等着它。
fn blocked(desk: &Desk<'_>) -> bool {
    let parked = desk.orders.iter();
    let parked = parked.filter(|old| matches!(desk.stand(old), Stand::Parked | Stand::Stuck));
    let parked: BTreeSet<_> = parked.map(|old| &old.order.key).collect();
    // 只看还在等的，和验计划时查的一样：查过了的不会再叫。
    let mut waiting = desk.orders.iter().filter(|old| old.waiting());
    waiting.any(|old| old.order.depends_on.iter().any(|key| parked.contains(key)))
}

/// 计划里已经有人会去定这件事：还没做完的跨章核对或复审，管得到它说的每一处。
///
/// 别的活只管自己那一遍，不回头去定别人查出来的事。
fn planned_for(question: &Question, desk: &Desk<'_>) -> bool {
    desk.orders.iter().any(|old| {
        let order = &old.order;
        let settles = matches!(order.work.kind(), WorkKind::Reconcile | WorkKind::Recheck);
        // 缺工具开不了工的、停着的、跟着别的一起停的，都不会去做。
        let coming = matches!(desk.stand(old), Stand::Unbegun | Stand::Going);
        let covers = |all: Vec<Span>| {
            let left = desk.layout.minus(&all, &desk.checked(old));
            desk.layout.within(&question.at, &left)
        };
        settles
            && coming
            && question.by.as_ref() != Some(&order.key)
            && !question.at.is_empty()
            && desk.reach(order.target, &order.spans).is_some_and(covers)
    })
}

fn remind(old: &Existing, desk: &Desk<'_>) -> Reminder {
    let key = &old.order.key;
    let mut text = format!("{} 上一批没有新进展。", key.0);
    if old.status.stalled >= REPLAN {
        text += "为没有进展重排的次数用完了，再有一批还是这样就停下。";
    }
    let said = desk.checked(old);
    let said: Vec<_> = said.iter().map(|span| desk.layout.say(span)).collect();
    if !said.is_empty() {
        text += &format!(
            "{}已经核过，结果按单号 {} 去取，不用再核。",
            said.join("、"),
            key.0
        );
    }
    let open = desk.questions.iter().filter(|one| {
        let taken = desk
            .refs(old)
            .any(|mine| *mine == Ref::Question(one.number));
        taken || one.by.as_ref() == Some(key)
    });
    let open: Vec<_> = open
        .map(|one| format!("Q{} {}", one.number, one_line(&one.text)))
        .collect();
    if !open.is_empty() {
        text += &format!("还没解决的：{}。", open.join("；"));
    }
    Reminder {
        order: key.clone(),
        text,
    }
}

fn halt(old: &Existing, desk: &Desk<'_>) -> Halt {
    let mut behind: Vec<OrderKey> = Vec::new();
    let mut from = 0;
    loop {
        let stopped = behind.get(..from).unwrap_or_default();
        let more = desk.orders.iter().filter(|other| {
            let key = &other.order.key;
            let waits = |on: &OrderKey| *on == old.order.key || stopped.contains(on);
            let going = match desk.stand(other) {
                Stand::Unbegun | Stand::Going => true,
                Stand::Stalled => !other.stopped(),
                _ => false,
            };
            going && !behind.contains(key) && other.order.depends_on.iter().any(waits)
        });
        let more: Vec<_> = more.map(|other| other.order.key.clone()).collect();
        if more.is_empty() && from == behind.len() {
            break;
        }
        from = behind.len();
        behind.extend(more);
    }
    Halt {
        order: old.order.key.clone(),
        gap: Gap {
            step: None,
            // 核了又记成缺口的几处，那一条缺口还在，不另记。
            spans: desk.layout.minus(&old.order.spans, &old.checked),
            why: GapWhy::NoProgress {},
        },
        behind,
    }
}
