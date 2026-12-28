use std::collections::BTreeSet;

use ai7_protocol::{
    ids::{AttemptId, BookId, FindingId, RoundId, RuleId, TaskId, VersionId},
    ops::findings::Standing,
    work::{
        inputs::{Input, ResultRef, Seen},
        keys::Digest,
        order::{AuthScope, GapWhy, Grant, Work},
        status::{AttemptStage, Denial, Refusal, SendOutcome, UnknownWhy},
    },
};

use super::{Keys, OTHER_THINGS, Setup, all, decisive, sample, span, text_digest};
use crate::gate::{Answer, Ask, Checked, Cut, Kept, Refused, Sent, Verdict, decide};

const NOW: i64 = 1_800_000_000;

struct Case {
    task: TaskId,
    purpose: String,
    grounds: String,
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
        purpose: "细查第七章".into(),
        grounds: "没有凭别的".into(),
        redo: false,
        now: grant.clone(),
        grant,
        kept: None,
        sent: vec![],
        agreed: vec![],
    }
}

impl Case {
    fn ask(&self) -> Ask<'_> {
        Ask {
            task: self.task,
            purpose: &self.purpose,
            grounds: &self.grounds,
            redo: self.redo,
            frozen: &self.grant,
            now: &self.now,
            at: NOW,
            kept: self.kept.as_ref(),
            sent: &self.sent,
            agreed: &self.agreed,
        }
    }

    fn verdict(&self) -> Verdict {
        decide(&self.ask())
    }

    /// 别的任务做成过一份，合格。
    fn with_old(mut self) -> Self {
        self.kept = Some(Kept {
            same_key: true,
            purpose: self.purpose.clone(),
            grounds: self.grounds.clone(),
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

    /// 改稿以前做成一份，比过了；现在问的是改过以后的。
    fn edited(before: &Keys, after: &Keys, standing: Standing) -> Self {
        let mut case = case();
        case.purpose.clone_from(&before.purpose);
        case.grounds.clone_from(&before.grounds);
        let mut case = case.with_old();
        case.old().same_key = before.result == after.result;
        case.old().standing = Some(standing);
        case.purpose.clone_from(&after.purpose);
        case.grounds.clone_from(&after.grounds);
        case
    }

    /// 可以发的，整份发不发。
    fn whole(&self) -> bool {
        match self.verdict() {
            Verdict::Send { whole, .. } => whole,
            other => panic!("{other:?}"),
        }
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
    whole: false,
};

fn refused(denial: Denial, why: GapWhy) -> Verdict {
    let why = Some(why);
    Verdict::Refused(Refused { denial, why })
}

/// 旧结果作废了，整份重发。
fn sends_because(denial: Denial, why: Option<GapWhy>) -> Verdict {
    Verdict::Send {
        resends: None,
        not_reused: Some(Refused { denial, why }),
        whole: true,
    }
}

/// 替这一次重发。
fn sends_again(one: &Sent) -> Verdict {
    Verdict::Send {
        resends: Some(one.attempt),
        not_reused: None,
        whole: false,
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
    // 比过、仍然有效的照用。改过稿、键对不上也一样，只要问的是同一件事。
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

/// 改稿以前的结论仍然有效，也只给问同一件事的用：换了问的话、标准、技能版本、第几票，都当作没有旧结果。
#[test]
fn a_conclusion_about_something_else_is_never_used() {
    let setup = Setup::new();
    let mut case = case().with_old();
    case.purpose = setup.keys().purpose;
    for same_key in [true, false] {
        case.old().same_key = same_key;
        case.old().standing = Some(Standing::Keep);
        for change in OTHER_THINGS {
            let mut other = setup.clone();
            change(&mut other);
            case.old().purpose = other.keys().purpose;
            assert_eq!(case.verdict(), SEND);
            // 这件事自己的应答取用过、结果却不在：照样取来用，别的事的结果顶不了。
            let mut taken = case.received(SendOutcome::Completed);
            taken.answer = Answer::Taken;
            case.sent = vec![taken];
            assert!(matches!(case.verdict(), Verdict::Collect { .. }));
            case.sent.clear();
        }
        case.old().purpose = case.purpose.clone();
        assert_eq!(case.verdict(), Verdict::Reuse);
    }
}

/// 旧结果作废了，它核过的地方也就不算核过：刚说了要发，不许接着又裁成“都核过了，用旧的”。
///
/// 只是照改动更新的，没有改的段落还算核过，只发改过的那一段。
#[test]
fn what_a_void_result_had_checked_is_not_trimmed() {
    let mut setup = Setup::new();
    let mut checked = Checked::of(setup.keys().purpose);
    checked.add(&setup.draft, &setup.spans).unwrap();
    // 编辑改了最后一段。
    setup.draft[9].text = text_digest("第9天，渡船来了呀。");
    let edited = Cut::Only(vec![span(&setup.draft, (9, 0), (9, 10))]);

    let cut = |standing, same_key, change: fn(&mut Case)| {
        let mut case = case().with_old();
        case.old().same_key = same_key;
        case.old().standing = standing;
        change(&mut case);
        let verdict = case.verdict();
        let Verdict::Send { whole, .. } = verdict else {
            panic!("{verdict:?}");
        };
        // 从库里排出核过哪里时，问的也是同一个答案。
        let counts = case.kept.as_ref().unwrap().still_counts(&case.ask());
        assert_eq!(counts, !whole);
        let cut = checked.cut(&setup.question(), &setup.keys(), whole);
        cut.unwrap()
    };
    let (keep, update, redo) = (Standing::Keep, Standing::Update, Standing::Redo);
    let voids: [fn(&mut Case); 4] = [
        |it| it.redo = true,
        |it| it.old().rolled_back = true,
        |it| it.old().valid_until = Some(NOW),
        |it| it.old().scope = AuthScope([BookId::random()].into()),
    ];
    for void in voids {
        for (standing, same_key) in [
            (None, true),
            (Some(keep), true),
            (Some(keep), false),
            (Some(update), false),
        ] {
            assert_eq!(cut(standing, same_key, void), Cut::Whole, "{standing:?}");
        }
    }
    for same_key in [true, false] {
        assert_eq!(cut(Some(redo), same_key, |_| {}), Cut::Whole);
        let unplaced = cut(Some(keep), same_key, |it| it.old().placed = false);
        assert_eq!(unplaced, Cut::Whole);
    }
    assert_eq!(cut(Some(update), false, |_| {}), edited);
    // 改过的段落里那几条，位置本来就指不准了，反正要重查；没有改的段落不受牵连。
    let unplaced = cut(Some(update), false, |it| it.old().placed = false);
    assert_eq!(unplaced, edited);
}

/// 核过的地方算不算数，和判旧结果是同一个答案：没有和现在的稿件比过的、该更新却原样又问的、
/// 问的是另一件事的，都不算。从库里排核过的账只有这一道筛子。
#[test]
fn only_a_result_that_still_stands_counts_as_checked() {
    let mut case = case().with_old();
    let mut counts = |same_key, standing| {
        case.old().same_key = same_key;
        case.old().standing = standing;
        let old = case.kept.clone().unwrap();
        let here = old.still_counts(&case.ask());
        let elsewhere = Ask {
            purpose: "细查第八章",
            ..case.ask()
        };
        assert!(!old.still_counts(&elsewhere), "{same_key} {standing:?}");
        here
    };
    let (keep, update, redo) = (Standing::Keep, Standing::Update, Standing::Redo);
    assert!(counts(true, None));
    assert!(counts(true, Some(keep)));
    assert!(counts(false, Some(keep)));
    assert!(counts(false, Some(update)));
    assert!(!counts(false, None));
    assert!(!counts(true, Some(update)));
    assert!(!counts(true, Some(redo)));
    assert!(!counts(false, Some(redo)));
}

/// 一次问好几份旧结果，各判各的，不看这一次找到的是哪一份。
#[test]
fn each_old_result_is_judged_on_its_own() {
    let mut case = case().with_old();
    let good = case.kept.clone().unwrap();
    let expired = Kept {
        valid_until: Some(NOW),
        ..good.clone()
    };
    for found in [None, Some(good.clone()), Some(expired.clone())] {
        case.kept = found;
        assert!(good.still_counts(&case.ask()));
        assert!(!expired.still_counts(&case.ask()));
    }
}

fn rule(text: &str) -> Input {
    decisive(Seen::Rule {
        rule: RuleId::random(),
        digest: text_digest(text),
    })
}

/// 分到的就是这几条。
fn allot(rules: &[Input]) -> BTreeSet<Digest> {
    let digest = |one: &Input| match one.read {
        Seen::Rule { digest, .. } => digest,
        _ => panic!("{one:?}"),
    };
    rules.iter().map(digest).collect()
}

/// 采纳了一条错别字，旧写法不再命中那条规则：问的还是那件事。仍然有效的照用，
/// 要照改动更新的也只发改过的那一段，不会整章重发。
#[test]
fn a_rule_that_no_longer_hits_does_not_send_the_whole_chapter() {
    let mut setup = Setup::new();
    setup.read = vec![rule("“座”不写成“坐”"), rule("年份用数字")];
    setup.rules = allot(&setup.read);
    let before = setup.keys();
    let mut checked = Checked::of(before.purpose.clone());
    checked.add(&setup.draft, &setup.spans).unwrap();

    setup.draft[6].text = text_digest("第6天，渡船来了呀。");
    setup.read.remove(0);
    let after = setup.keys();
    assert_ne!(after.result, before.result);
    let kept = Case::edited(&before, &after, Standing::Keep);
    assert_eq!(kept.verdict(), Verdict::Reuse);
    let update = Case::edited(&before, &after, Standing::Update);
    let cut = checked.cut(&setup.question(), &after, update.whole());
    let only = vec![span(&setup.draft, (6, 0), (6, 10))];
    assert_eq!(cut, Ok(Cut::Only(only.clone())));

    // 只问那一段，命中的又少一条，核完记的还是同一本账：再问整章，一处不剩。
    setup.spans = only.clone();
    setup.read.clear();
    assert_eq!(setup.keys().purpose, before.purpose);
    checked.add(&setup.draft, &only).unwrap();
    setup.spans = all(&setup.draft);
    let cut = checked.cut(&setup.question(), &setup.keys(), false);
    assert_eq!(cut, Ok(Cut::Nothing));
}

/// 规则一次带不完，同一章分两次问：头一次核过、仍然有效，后几条照样要问，不能说成都核过了。
/// 只差查哪几条规则的两张专项单也一样，哪怕一条都没有命中；技能的版本里顺手写上了启用的整套，也分得开。
#[test]
fn rules_asked_in_another_round_are_not_taken_as_checked() {
    let rules: Vec<Input> = (0..24).map(|at| rule(&format!("第{at}条"))).collect();
    let (early, late) = rules.split_at(12);
    let close = Setup::new();
    let mut scan = close.clone();
    let standard = close.order.work.standard().unwrap().clone();
    scan.order.work = Work::Scan { standard };
    let mut both = close.clone();
    both.versions.extend(allot(&rules));
    for (mut setup, hits) in [(close, 12), (both, 12), (scan.clone(), 1), (scan, 0)] {
        let ask = |setup: &mut Setup, rules: &[Input], hits: usize| {
            setup.rules = allot(rules);
            setup.read = rules[..hits].to_vec();
            setup.keys()
        };
        let checked = |setup: &Setup| {
            let mut checked = Checked::of(setup.keys().purpose);
            checked.add(&setup.draft, &setup.spans).unwrap();
            checked
        };
        let first = ask(&mut setup, early, hits);
        let done = checked(&setup);
        let second = ask(&mut setup, late, hits);
        assert_ne!(second.result, first.result);
        assert_ne!(second.send, first.send);
        let other = Case::edited(&first, &second, Standing::Keep);
        assert_eq!(other.verdict(), SEND);
        assert!(!other.kept.as_ref().unwrap().still_counts(&other.ask()));
        let cut = done.cut(&setup.question(), &second, false);
        assert_eq!(cut, Ok(Cut::Whole));

        // 后几条也核过了，编辑采纳了一条，旧写法不再命中：还是那件事，只发改过的那一段。
        let done = checked(&setup);
        setup.draft[6].text = text_digest("第6天，渡船来了呀。");
        let after = ask(&mut setup, late, hits.saturating_sub(1));
        assert_eq!(after.purpose, second.purpose);
        let update = Case::edited(&second, &after, Standing::Update);
        let cut = done.cut(&setup.question(), &after, update.whole());
        let only = vec![span(&setup.draft, (6, 0), (6, 10))];
        assert_eq!(cut, Ok(Cut::Only(only)));
    }
}

/// 正文以外凭的东西变了，这几段一个字没有改：比过、仍然有效的照用；要更新的整份重查，
/// 不能因为一段都没有改过，就裁成“都核过了，用旧的”。
#[test]
fn an_update_for_something_outside_these_paragraphs_is_sent_whole() {
    let fact = |value: &str| {
        decisive(Seen::Fact {
            fact: "3/12".into(),
            digest: text_digest(value),
        })
    };
    let mut setup = Setup::new();
    setup.read = vec![fact("二姐十七岁")];
    let before = setup.keys();
    let mut checked = Checked::of(before.purpose.clone());
    checked.add(&setup.draft, &setup.spans).unwrap();

    setup.read = vec![fact("二姐十九岁")];
    let after = setup.keys();
    let kept = Case::edited(&before, &after, Standing::Keep);
    assert_eq!(kept.verdict(), Verdict::Reuse);
    assert!(kept.kept.as_ref().unwrap().still_counts(&kept.ask()));

    let update = Case::edited(&before, &after, Standing::Update);
    assert_eq!(
        update.verdict(),
        sends_because(Denial::StaleResult, Some(GapWhy::MustRedo {}))
    );
    assert!(!update.kept.as_ref().unwrap().still_counts(&update.ask()));
    let cut = checked.cut(&setup.question(), &after, update.whole());
    assert_eq!(cut, Ok(Cut::Whole));
}

/// 同一段里两条候选，分两次复审：第二条拿不到第一条的答案。
#[test]
fn one_candidate_never_gets_the_answer_of_another() {
    let mut setup = Setup::new();
    let standard = setup.order.work.standard().unwrap().clone();
    setup.order.work = Work::Recheck { standard };
    let candidate = || {
        decisive(Seen::Result {
            result: ResultRef::Finding {
                finding: FindingId::random(),
            },
            digest: text_digest("“坐”疑是“座”"),
        })
    };
    setup.read = vec![candidate()];
    let first = setup.keys();
    setup.read = vec![candidate()];
    let second = setup.keys();
    let other = Case::edited(&first, &second, Standing::Keep);
    assert_eq!(other.verdict(), SEND);
    let same = Case::edited(&second, &second, Standing::Keep);
    assert_eq!(same.verdict(), Verdict::Reuse);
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
        Some(GapWhy::SourceStale {}),
    );
    unfit(
        |old| old.standing = Some(Standing::Redo),
        Denial::StaleResult,
        Some(GapWhy::MustRedo {}),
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
    let stale = refused(Denial::StaleResult, GapWhy::OldNotUpdated {});
    let mut case = case().with_old();
    case.old().standing = Some(Standing::Update);
    assert_eq!(case.verdict(), stale);
    case.old().same_key = false;
    case.old().standing = None;
    assert_eq!(
        case.verdict(),
        refused(Denial::StaleResult, GapWhy::NotCompared {})
    );
    // 比过、键也不同了，可以发；没有改的段落还算核过，裁得动。
    case.old().standing = Some(Standing::Update);
    let update = Verdict::Send {
        resends: None,
        not_reused: Some(Refused {
            denial: Denial::StaleResult,
            why: Some(GapWhy::OldNotUpdated {}),
        }),
        whole: false,
    };
    assert_eq!(case.verdict(), update);
}

/// 编辑要全部重读：别的任务做的不用，这个任务自己刚做好的照用，不会做两遍。
#[test]
fn redoing_only_trusts_what_this_task_made() {
    let mut case = case().with_old();
    case.redo = true;
    let whole = |resends| Verdict::Send {
        resends,
        not_reused: None,
        whole: true,
    };
    assert_eq!(case.verdict(), whole(None));
    // 换了切法，一份旧结果也对不上的，也一样：别的任务核过哪里都不算。
    let none = Case {
        kept: None,
        redo: true,
        ..self::case()
    };
    assert_eq!(none.verdict(), whole(None));
    let mut answered = case.received(SendOutcome::Completed);
    answered.task = TaskId::random();
    for answer in [Answer::Unread, Answer::Taken] {
        case.sent = vec![Sent { answer, ..answered }];
        let again = whole(Some(answered.attempt));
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
                assert_eq!(
                    case.verdict(),
                    if same_send {
                        sends_again(&one)
                    } else {
                        unknown_result()
                    }
                );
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
    let again = sends_again(&first);
    assert_eq!(case.verdict(), again);
    // 格式坏了重问的那一次也是。
    case.agreed.clear();
    case.sent[0].outcome = Some(SendOutcome::Completed);
    case.sent[0].answer = Answer::Malformed;
    assert_eq!(case.verdict(), again);
}

/// 结果不明的那一次由别的模型重发、答了，再换回原来的模型：原来的键还占着，要写明替的是最后作数的那一次。
/// 不写，发送账不给登记，叫人去等一次永远不会来的结果。
#[test]
fn going_back_to_the_first_model_says_whom_it_resends() {
    let mut case = case();
    case.redo = true;
    let sent = |same_send, outcome, resends: Option<&Sent>| Sent {
        attempt: AttemptId::random(),
        task: TaskId::random(),
        same_send,
        resends: resends.map(|one| one.attempt),
        answer: Answer::Taken,
        ..case.received(outcome)
    };
    let first = sent(true, SendOutcome::Unknown, None);
    let other = sent(false, SendOutcome::Completed, Some(&first));
    let third = sent(false, SendOutcome::Completed, Some(&other));
    let back = sent(true, SendOutcome::Completed, Some(&third));
    // 又一个模型自己答过一次，和这一串不相干，不管编号排在前还是后。
    let apart: Vec<_> = (0..20)
        .map(|_| sent(false, SendOutcome::Completed, None))
        .collect();
    let turned_away = sent(false, SendOutcome::RateLimited, Some(&other));
    let mut resends = |chain: &[Sent]| {
        case.sent = [chain, &apart].concat();
        let verdict = case.verdict();
        case.sent.reverse();
        assert_eq!(case.verdict(), verdict);
        match verdict {
            Verdict::Send { resends, .. } => resends,
            verdict => panic!("{verdict:?}"),
        }
    };
    assert_eq!(resends(&[]), None);
    assert_eq!(resends(&[first, other]), Some(other.attempt));
    // 替它重发而没有被受理的，不算替上了。
    let chain = [first, other, turned_away];
    assert_eq!(resends(&chain), Some(other.attempt));
    assert_eq!(resends(&[first, other, third]), Some(third.attempt));
    assert_eq!(resends(&[first, other, third, back]), Some(back.attempt));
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
    // 同一发送键下全都没有受理。即使附了这些号，也只算正常发送，不登记成代重发。
    case.agreed = case.sent.iter().map(|one| one.attempt).collect();
    assert_eq!(case.verdict(), SEND);
    case.sent[0].same_send = false;
    assert_eq!(case.verdict(), unknown_result());
    case.sent[0].same_send = true;
    case.agreed.push(AttemptId::random());
    assert_eq!(case.verdict(), unknown_result());
    case.sent.clear();
    assert_eq!(case.verdict(), unknown_result());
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
        why: Some(GapWhy::SourceStale {}),
    };
    let again = Verdict::Send {
        resends: Some(one.attempt),
        not_reused: Some(stale),
        whole: true,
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
    assert_eq!(case.verdict(), sends_again(&first));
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
    assert_eq!(case.verdict(), sends_again(&second));
    // 编辑另开一个任务再做，从头算。
    case.sent[0].same_send = true;
    case.task = TaskId::random();
    assert_eq!(case.verdict(), sends_again(&second));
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
    assert_eq!(case.verdict(), sends_again(&cut));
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

/// 编辑点过“继续试”的坏应答：不再去取，也不算问过几次；要重问，照样写明替的是它。
#[test]
fn a_forgiven_answer_is_neither_collected_nor_counted() {
    let mut case = case();
    let first = Sent {
        answer: Answer::Passed,
        ..case.received(SendOutcome::Completed)
    };
    let second = Sent {
        attempt: AttemptId::random(),
        resends: Some(first.attempt),
        ..first
    };
    case.sent = vec![first, second];
    assert_eq!(case.verdict(), sends_again(&second));
    case.sent[1].answer = Answer::Malformed;
    assert_eq!(case.verdict(), sends_again(&second));
}
