use ai7_protocol::{
    ids::{AttemptId, BookId, RoundId, TaskId, VersionId},
    ops::findings::Standing,
    work::{
        order::{AuthScope, GapWhy, Grant},
        status::{AttemptStage, Denial, Refusal, SendOutcome, UnknownWhy},
    },
};

use super::sample;
use crate::gate::{Answer, Ask, Kept, Refused, Sent, Verdict, decide};

const NOW: i64 = 1_800_000_000;

struct Case {
    task: TaskId,
    redo: bool,
    grant: Grant,
    now: Grant,
    kept: Option<Kept>,
    sent: Vec<Sent>,
    agreed: Vec<AttemptId>,
}

fn case() -> Case {
    let grant = sample("normal").order.grant;
    Case {
        task: TaskId::random(),
        redo: false,
        now: grant.clone(),
        grant,
        kept: None,
        sent: vec![],
        agreed: vec![],
    }
}

impl Case {
    fn verdict(&self) -> Verdict {
        decide(&Ask {
            task: self.task,
            redo: self.redo,
            frozen: &self.grant,
            now: &self.now,
            at: NOW,
            kept: self.kept.as_ref(),
            sent: &self.sent,
            agreed: &self.agreed,
        })
    }

    /// 别的任务做成过一份，合格。
    fn with_old(mut self) -> Self {
        self.kept = Some(Kept {
            same_key: true,
            task: TaskId::random(),
            scope: self.grant.scope.clone(),
            standing: None,
            placed: true,
            valid_until: None,
            rolled_back: false,
        });
        self
    }

    fn old(&mut self) -> &mut Kept {
        self.kept.as_mut().unwrap()
    }

    /// 这个任务以前发过一次。
    fn sent(&self, stage: AttemptStage, outcome: Option<SendOutcome>) -> Sent {
        Sent {
            attempt: AttemptId::random(),
            task: self.task,
            same_send: true,
            stage,
            outcome,
            why: None,
            sender_gone: false,
            resends: None,
            answer: Answer::Unread,
        }
    }

    fn received(&self, outcome: SendOutcome) -> Sent {
        self.sent(AttemptStage::Received, Some(outcome))
    }
}

const SEND: Verdict = Verdict::Send {
    resends: None,
    not_reused: None,
};

fn refused(denial: Denial, why: GapWhy) -> Verdict {
    let why = Some(why);
    Verdict::Refused(Refused { denial, why })
}

/// 没有用上旧结果，可以发。
fn sends_because(denial: Denial, why: Option<GapWhy>) -> Verdict {
    Verdict::Send {
        resends: None,
        not_reused: Some(Refused { denial, why }),
    }
}

fn unknown_result() -> Verdict {
    refused(Denial::ResultUnknown, GapWhy::ResultUnknown {})
}

#[test]
fn nothing_done_before_is_sent() {
    let verdict = case().verdict();
    assert_eq!(verdict, SEND);
    assert_eq!(verdict.denial(), None);
}

/// 先看旧结果：能用的直接用，不去看发送那边怎么样。
#[test]
fn a_good_old_result_is_used_before_anything_is_sent() {
    let mut case = case().with_old();
    assert_eq!(case.verdict(), Verdict::Reuse);
    assert_eq!(case.verdict().denial(), Some(Denial::AlreadyDone));
    // 比过、仍然有效的照用，键对不上也一样。
    for same_key in [true, false] {
        case.old().same_key = same_key;
        case.old().standing = Some(Standing::Keep);
        assert_eq!(case.verdict(), Verdict::Reuse);
    }
    // 同一件事有一次结果不明、有一次正在发，都不妨碍用已经合格的那一份。
    case.sent = vec![
        case.received(SendOutcome::Unknown),
        case.sent(AttemptStage::MaybeSent, None),
    ];
    assert_eq!(case.verdict(), Verdict::Reuse);
}

/// 旧结果不能直接用的每一种，各说各的原因，然后接着看能不能发。
#[test]
fn an_unfit_old_result_says_why_and_is_done_again() {
    let unfit = |change: fn(&mut Kept), denial, why| {
        let mut case = case().with_old();
        change(case.old());
        assert_eq!(case.verdict(), sends_because(denial, why));
        // 不能用的旧结果，盖不住上一次的结果不明。
        case.sent = vec![case.received(SendOutcome::Unknown)];
        assert_eq!(case.verdict(), unknown_result());
    };
    unfit(
        |old| old.rolled_back = true,
        Denial::RolledBack,
        Some(GapWhy::RolledBack {}),
    );
    unfit(
        |old| {
            old.scope.0.insert(BookId::random());
        },
        Denial::OutsideGrant,
        Some(GapWhy::OutsideGrant {}),
    );
    unfit(
        |old| old.placed = false,
        Denial::StaleResult,
        Some(GapWhy::Unplaced {}),
    );
    unfit(
        |old| old.valid_until = Some(NOW - 1),
        Denial::StaleResult,
        None,
    );
    unfit(
        |old| old.standing = Some(Standing::Redo),
        Denial::StaleResult,
        None,
    );
}

/// 仍然有效的也要重看来源、位置、权限和技能，不是比过就免检。
#[test]
fn a_kept_conclusion_is_still_checked() {
    for change in [
        (|old| old.rolled_back = true) as fn(&mut Kept),
        |old| old.scope = AuthScope([BookId::random()].into()),
        |old| old.placed = false,
        |old| old.valid_until = Some(NOW),
    ] {
        let mut case = case().with_old();
        case.old().same_key = false;
        case.old().standing = Some(Standing::Keep);
        change(case.old());
        assert!(matches!(
            case.verdict(),
            Verdict::Send {
                not_reused: Some(_),
                ..
            }
        ));
    }
}

/// 有效期到那一刻就算过期。
#[test]
fn a_source_expires_on_the_second() {
    let mut case = case().with_old();
    case.old().valid_until = Some(NOW + 1);
    assert_eq!(case.verdict(), Verdict::Reuse);
    case.old().valid_until = Some(NOW);
    assert_ne!(case.verdict(), Verdict::Reuse);
}

/// 只用了授权里几本书的旧结果可以用；反过来不行。
#[test]
fn an_old_result_from_fewer_books_is_fine() {
    let mut case = case().with_old();
    case.grant.scope.0.insert(BookId::random());
    case.now = case.grant.clone();
    assert_eq!(case.verdict(), Verdict::Reuse);
}

/// 该照改动更新而没有更新的，既不当成核过的，也不照原样再问一遍；还没有比过的，先比。
#[test]
fn a_conclusion_that_needs_updating_is_not_taken_as_checked() {
    let stale = Verdict::Refused(Refused {
        denial: Denial::StaleResult,
        why: None,
    });
    let mut case = case().with_old();
    case.old().standing = Some(Standing::Update);
    assert_eq!(case.verdict(), stale);
    case.old().same_key = false;
    case.old().standing = None;
    assert_eq!(case.verdict(), stale);
    // 换成带着旧结论和改动的问法，键不同了，可以发。
    case.old().standing = Some(Standing::Update);
    assert_eq!(case.verdict(), sends_because(Denial::StaleResult, None));
}

/// 编辑要全部重读：别的任务做的不用，这个任务自己刚做好的照用，不会做两遍。
#[test]
fn redoing_only_trusts_what_this_task_made() {
    let mut case = case().with_old();
    case.redo = true;
    assert_eq!(case.verdict(), SEND);
    let mut answered = case.received(SendOutcome::Completed);
    answered.task = TaskId::random();
    for answer in [Answer::Unread, Answer::Taken] {
        case.sent = vec![Sent { answer, ..answered }];
        let resends = Some(answered.attempt);
        let again = Verdict::Send {
            resends,
            not_reused: None,
        };
        assert_eq!(case.verdict(), again, "{answer:?}");
    }
    // 重做也绕不过结果不明。
    case.sent[0].outcome = Some(SendOutcome::Unknown);
    assert_eq!(case.verdict(), unknown_result());
    case.sent.clear();
    case.old().task = case.task;
    assert_eq!(case.verdict(), Verdict::Reuse);
}

/// 授权变了的，旧结果再好也不用，更不发。
#[test]
fn a_changed_grant_stops_before_the_old_result() {
    let stops = |change: fn(&mut Grant), denial, why: GapWhy| {
        let mut case = case().with_old();
        change(&mut case.now);
        assert_eq!(case.verdict(), refused(denial, why.clone()));
        case.kept = None;
        assert_eq!(case.verdict(), refused(denial, why));
    };
    stops(
        |now| now.revocation += 1,
        Denial::RolledBack,
        GapWhy::RolledBack {},
    );
    stops(
        |now| now.scope = AuthScope([BookId::random()].into()),
        Denial::OutsideGrant,
        GapWhy::OutsideGrant {},
    );
    stops(
        |now| now.epoch += 1,
        Denial::GrantChanged,
        GapWhy::Withdrawn {},
    );
    stops(
        |now| now.round = RoundId::random(),
        Denial::GrantChanged,
        GapWhy::DraftReplaced {},
    );
    // 几样一起变，先说撤销。
    stops(
        |now| {
            now.revocation += 1;
            now.epoch += 1;
            now.scope.0.clear();
        },
        Denial::RolledBack,
        GapWhy::RolledBack {},
    );
    // 开工以后稿件又改了，这张单做的还是它冻结的那一版。
    let mut case = case().with_old();
    case.now.version = VersionId::random();
    assert_eq!(case.verdict(), Verdict::Reuse);
}

/// 同一件事正在发的，等它，不管是哪个任务、哪个模型发的。
#[test]
fn the_same_thing_in_flight_is_waited_for() {
    for stage in [AttemptStage::Registered, AttemptStage::MaybeSent] {
        for (same_send, same_task) in [(true, true), (false, true), (true, false), (false, false)] {
            let mut case = case();
            let mut one = case.sent(stage, None);
            one.same_send = same_send;
            if !same_task {
                one.task = TaskId::random();
            }
            case.sent = vec![one];
            let wait = Verdict::Wait {
                attempt: one.attempt,
            };
            assert_eq!(case.verdict(), wait);
            assert_eq!(wait.denial(), Some(Denial::InFlight));
        }
    }
}

/// 上一次结果不明的，换模型、换服务商、换任务号都一样挂起，编辑同意了才重发。
#[test]
fn an_unknown_result_holds_whoever_asks_again() {
    let mut case = case();
    let unknown = [
        (AttemptStage::Received, Some(SendOutcome::Unknown), false),
        // 有了结果却没有写是哪一种，当作不明。
        (AttemptStage::Received, None, false),
        // 标了可能已发出，发它的进程没了。
        (AttemptStage::MaybeSent, None, true),
    ];
    for (stage, outcome, sender_gone) in unknown {
        for same_send in [true, false] {
            for task in [case.task, TaskId::random()] {
                let one = Sent {
                    task,
                    same_send,
                    sender_gone,
                    ..case.sent(stage, outcome)
                };
                // 后面又有别的一次没有被受理，也盖不住它。
                case.sent = vec![one, case.received(SendOutcome::RateLimited)];
                case.agreed = vec![case.sent[1].attempt];
                assert_eq!(case.verdict(), unknown_result());
                case.agreed = vec![one.attempt];
                let agreed = Verdict::Send {
                    resends: Some(one.attempt),
                    not_reused: None,
                };
                assert_eq!(case.verdict(), agreed);
            }
        }
    }
}

/// 几次不明，要编辑逐次同意；同意重发的那一次又不明，还要再问。
#[test]
fn agreeing_once_allows_one_resend() {
    let mut case = case();
    let first = case.received(SendOutcome::Unknown);
    let other = Sent {
        same_send: false,
        ..case.received(SendOutcome::Unknown)
    };
    case.sent = vec![first, other];
    case.agreed = vec![first.attempt];
    assert_eq!(case.verdict(), unknown_result());

    let mut again = case.received(SendOutcome::Unknown);
    again.resends = Some(first.attempt);
    case.sent = vec![first, again];
    assert_eq!(case.verdict(), unknown_result());
    // 重发的那一次答了：以它为准，不再提原来的那一次。
    case.sent[1].outcome = Some(SendOutcome::Completed);
    let collect = Verdict::Collect {
        attempt: again.attempt,
    };
    assert_eq!(case.verdict(), collect);
    case.agreed.clear();
    assert_eq!(case.verdict(), collect);
}

/// 同意重发以后，重发的那一次没有被受理：原来的不明还在，同意也还作数，不用再问一遍编辑，也不当成从没发过。
#[test]
fn a_resend_that_was_turned_away_uses_nothing_up() {
    let mut case = case();
    let first = case.received(SendOutcome::Unknown);
    let turned_away = Sent {
        resends: Some(first.attempt),
        ..case.received(SendOutcome::RateLimited)
    };
    case.sent = vec![first, turned_away];
    assert_eq!(case.verdict(), unknown_result());
    case.agreed = vec![first.attempt];
    let again = Verdict::Send {
        resends: Some(first.attempt),
        not_reused: None,
    };
    assert_eq!(case.verdict(), again);
    // 格式坏了重问的那一次也是。
    case.agreed.clear();
    case.sent[0].outcome = Some(SendOutcome::Completed);
    case.sent[0].answer = Answer::Malformed;
    assert_eq!(case.verdict(), again);
}

/// 说得清怎么不明的，各说各的，编辑才知道该去换密钥、换模型，还是同意重发。
#[test]
fn an_unknown_result_says_what_happened() {
    let mut case = case();
    for why in UnknownWhy::ALL {
        let mut one = case.received(SendOutcome::Unknown);
        one.why = Some(why);
        case.sent = vec![one];
        let gap = match why {
            UnknownWhy::KeyRejected => GapWhy::KeyRejected {},
            UnknownWhy::ModelMissing => GapWhy::ModelMissing {},
            UnknownWhy::WouldNotAnswer => GapWhy::WouldNotAnswer {},
            UnknownWhy::ProviderError => GapWhy::ProviderError { status: None },
            UnknownWhy::NotReadWhole => GapWhy::NotReadWhole {},
            _ => GapWhy::ResultUnknown {},
        };
        assert_eq!(case.verdict(), refused(Denial::ResultUnknown, gap));
    }
}

/// 确定没有受理的，可以再发，不算重发。
#[test]
fn what_was_certainly_not_accepted_can_be_sent_again() {
    let mut case = case();
    let mut never_left = case.sent(AttemptStage::Registered, None);
    never_left.sender_gone = true;
    let cancelled = case.sent(AttemptStage::Cancelled, None);
    let refusals = [
        SendOutcome::RateLimited,
        SendOutcome::BalanceExhausted,
        SendOutcome::WindowExhausted,
        SendOutcome::ContextTooLong,
    ];
    let mut sent: Vec<_> = refusals.map(|outcome| case.received(outcome)).into();
    sent.extend([never_left, cancelled]);
    for one in &sent {
        case.sent = vec![*one];
        assert_eq!(case.verdict(), SEND, "{one:?}");
    }
    case.sent = sent;
    assert_eq!(case.verdict(), SEND);
}

/// 应答已经在本机、软件却关掉了：取来用，不再问一遍。换了模型、换了任务也一样。
#[test]
fn an_answer_already_here_is_collected() {
    let mut case = case();
    for (same_send, task) in [(true, case.task), (false, TaskId::random())] {
        for outcome in [SendOutcome::Completed, SendOutcome::Truncated] {
            let one = Sent {
                same_send,
                task,
                ..case.received(outcome)
            };
            case.sent = vec![one];
            let collect = Verdict::Collect {
                attempt: one.attempt,
            };
            assert_eq!(case.verdict(), collect);
            assert_eq!(collect.denial(), Some(Denial::AlreadyDone));
        }
        // 说是取用过了，结果却不在：再取一遍，还是不用问。
        case.sent[0].outcome = Some(SendOutcome::Completed);
        case.sent[0].answer = Answer::Taken;
        assert!(matches!(case.verdict(), Verdict::Collect { .. }));
    }
}

/// 答过、也取用成了结果，只是结果后来用不上了：要重新问，不是把那份应答再取一遍。
#[test]
fn an_answer_whose_result_went_stale_is_asked_again() {
    let mut case = case().with_old();
    case.old().valid_until = Some(NOW);
    let one = Sent {
        answer: Answer::Taken,
        ..case.received(SendOutcome::Completed)
    };
    case.sent = vec![one];
    let stale = Refused {
        denial: Denial::StaleResult,
        why: None,
    };
    let again = Verdict::Send {
        resends: Some(one.attempt),
        not_reused: Some(stale),
    };
    assert_eq!(case.verdict(), again);
}

/// 格式不对的原样重问一次；再坏就停，不一直问下去。
#[test]
fn a_malformed_answer_is_asked_again_once() {
    let mut case = case();
    let first = Sent {
        answer: Answer::Malformed,
        ..case.received(SendOutcome::Completed)
    };
    case.sent = vec![first];
    let again = |resends: Sent| Verdict::Send {
        resends: Some(resends.attempt),
        not_reused: None,
    };
    assert_eq!(case.verdict(), again(first));
    let second = Sent {
        attempt: AttemptId::random(),
        resends: Some(first.attempt),
        ..first
    };
    let stop = refused(Denial::SameError, GapWhy::BadAnswer {});
    case.sent = vec![first, second];
    assert_eq!(case.verdict(), stop);
    // 忘了写替哪一次重发的，也数得出是第二次。
    case.sent[1].resends = None;
    assert_eq!(case.verdict(), stop);
    case.sent[1].resends = Some(first.attempt);

    // 换一个模型答过一次坏的，不占这一个的次数。
    case.sent[0].same_send = false;
    assert_eq!(case.verdict(), again(second));
    // 编辑另开一个任务再做，从头算。
    case.sent[0].same_send = true;
    case.task = TaskId::random();
    assert_eq!(case.verdict(), again(second));
}

/// 写到上限的，写完的几条已经存下：只补缺的，不把原来那一窗再问一遍。
#[test]
fn a_cut_off_answer_is_not_asked_whole_again() {
    let mut case = case();
    let cut = Sent {
        answer: Answer::Taken,
        ..case.received(SendOutcome::Truncated)
    };
    case.sent = vec![cut];
    let refusal = Refusal::Truncated;
    let stop = refused(Denial::AlreadyDone, GapWhy::Refused { refusal });
    assert_eq!(case.verdict(), stop);
    case.task = TaskId::random();
    let again = Verdict::Send {
        resends: Some(cut.attempt),
        not_reused: None,
    };
    assert_eq!(case.verdict(), again);
}

/// 几次外发，谁先谁后给，判出来都一样。
#[test]
fn the_order_of_attempts_does_not_matter() {
    let mut case = case();
    let stages = [
        (AttemptStage::Registered, None),
        (AttemptStage::Cancelled, None),
        (AttemptStage::MaybeSent, None),
        (AttemptStage::Received, Some(SendOutcome::Unknown)),
        (AttemptStage::Received, Some(SendOutcome::Completed)),
        (AttemptStage::Received, Some(SendOutcome::Truncated)),
        (AttemptStage::Received, Some(SendOutcome::RateLimited)),
    ];
    // 每一种情形各两次，逐个组合着看。
    for picked in 0_u32..1 << stages.len() {
        let mut sent = Vec::new();
        for (at, (stage, outcome)) in stages.into_iter().enumerate() {
            if picked & (1 << at) != 0 {
                sent.push(case.sent(stage, outcome));
                let answer = [Answer::Taken, Answer::Malformed][at % 2];
                sent.push(Sent {
                    answer,
                    sender_gone: at == 2,
                    ..case.sent(stage, outcome)
                });
            }
        }
        case.agreed = sent
            .iter()
            .skip(1)
            .step_by(2)
            .map(|one| one.attempt)
            .collect();
        case.sent = sent;
        let verdict = case.verdict();
        case.sent.reverse();
        case.agreed.reverse();
        assert_eq!(case.verdict(), verdict, "{picked:b}");
        let half = case.sent.len() / 2;
        case.sent.rotate_left(half);
        assert_eq!(case.verdict(), verdict, "{picked:b}");
    }
}
