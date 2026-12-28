use std::collections::BTreeMap;

use ai7_protocol::{
    ids::ParagraphId,
    position::Position,
    work::{
        order::GapWhy,
        status::{Denial, ReplanWhy},
    },
};

use crate::gate::{
    Batch, Because, Evidence, Item, ItemState, Judged, Next, Refused, Stance, Tally,
};

const REPLAN: Next = Next::Replan(ReplanWhy::Stalled);
const STOP: Next = Next::Stop(GapWhy::NoProgress {});

/// 一批的事实，缺省是什么都没有做出来。
#[derive(Default)]
struct Done {
    checked: u64,
    items: BTreeMap<String, Item>,
    demands: u32,
    spins: u32,
}

impl Done {
    fn nothing() -> Self {
        Self::default()
    }

    fn checked(units: u64) -> Self {
        Self {
            checked: units,
            ..Self::default()
        }
    }

    fn item(id: &str, state: ItemState, evidence: Vec<Evidence>) -> Self {
        Self::nothing().and(id, state, evidence)
    }

    fn and(mut self, id: &str, state: ItemState, evidence: Vec<Evidence>) -> Self {
        self.items.insert(id.into(), Item { state, evidence });
        self
    }

    fn into(self, tally: &mut Tally) -> Judged {
        tally.after(&Batch {
            newly_checked: self.checked,
            items: &self.items,
            demands: self.demands,
            spins: self.spins,
        })
    }
}

fn quote(paragraph: ParagraphId, start: u32, end: u32) -> Evidence {
    Evidence {
        at: Position {
            paragraph,
            start,
            end,
        },
        verified: true,
        stance: Some(Stance::Supports),
    }
}

/// 没有引过的一处。
fn fresh() -> Evidence {
    quote(ParagraphId::random(), 0, 5)
}

fn item(id: &str) -> String {
    id.to_owned()
}

/// 三批没有进展：先提醒，再重排，再停，一级也不跳。
#[test]
fn three_batches_without_progress_stop_the_branch() {
    let mut tally = Tally::default();
    for (at, next) in [(1, Next::Remind), (2, REPLAN), (3, STOP)] {
        let judged = Done::nothing().into(&mut tally);
        let because = vec![Because::NoProgress];
        assert_eq!(judged, Judged { next, because });
        assert_eq!(tally.stalled(), at);
    }
}

/// 有进展减一，减到零为止；不是一有进展就清零。
#[test]
fn progress_takes_one_back() {
    let mut tally = Tally::default();
    assert_eq!(Done::checked(1).into(&mut tally).next, Next::GoOn);
    assert_eq!(tally.stalled(), 0);
    Done::nothing().into(&mut tally);
    Done::nothing().into(&mut tally);
    assert_eq!(tally.stalled(), 2);
    let judged = Done::checked(300).into(&mut tally);
    assert_eq!(judged.next, Next::Remind);
    assert_eq!(judged.because, [Because::NewlyChecked { units: 300 }]);
    assert_eq!(Done::checked(1).into(&mut tally).next, Next::GoOn);
    // 走两步退一步，也停得下来。
    for done in [0, 0, 1, 0] {
        Done::checked(done).into(&mut tally);
    }
    assert_eq!(tally.stalled(), 2);
    assert_eq!(Done::nothing().into(&mut tally).next, STOP);
}

/// 算进展的四样，每样单独出现都算，说得出是哪一样。
#[test]
fn each_kind_of_progress_counts_alone() {
    let new_demand = Done {
        demands: 1,
        ..Done::default()
    };
    for (done, because) in [
        (Done::checked(1), Because::NewlyChecked { units: 1 }),
        (
            Done::item("他几岁", ItemState::Settled, vec![]),
            Because::Closed {
                item: item("他几岁"),
            },
        ),
        (
            Done::item("他几岁", ItemState::NotFindable, vec![]),
            Because::Closed {
                item: item("他几岁"),
            },
        ),
        (
            Done::item("他几岁", ItemState::Open, vec![fresh()]),
            Because::NewEvidence {
                item: item("他几岁"),
            },
        ),
        (new_demand, Because::NewDemand),
    ] {
        let mut tally = Tally::default();
        Done::nothing().into(&mut tally);
        let judged = done.into(&mut tally);
        assert_eq!(judged.next, Next::GoOn, "{because:?}");
        assert_eq!(judged.because, [because]);
        assert_eq!(tally.stalled(), 0);
    }
}

/// 看着像在动、其实不算的。
#[test]
fn what_only_looks_like_progress_does_not_count() {
    let place = ParagraphId::random();
    let mut tally = Tally::default();
    // 开头：定了一件，引过一处，编辑提过一次要求。
    Done {
        demands: 1,
        ..Done::item("他几岁", ItemState::Settled, vec![quote(place, 10, 20)])
    }
    .into(&mut tally);
    let again = |state, evidence| Done {
        demands: 1,
        ..Done::item("他几岁", state, evidence)
    };
    let unverified = Evidence {
        verified: false,
        ..fresh()
    };
    let unmarked = Evidence {
        stance: None,
        ..fresh()
    };
    let opposite = Evidence {
        stance: Some(Stance::Opposes),
        ..quote(place, 10, 20)
    };
    for (what, done) in [
        ("又说一遍定了", again(ItemState::Settled, vec![])),
        ("改说查不到", again(ItemState::NotFindable, vec![])),
        (
            "重复引同一处",
            again(ItemState::Settled, vec![quote(place, 10, 20)]),
        ),
        ("同一处反过来说", again(ItemState::Settled, vec![opposite])),
        (
            "同一处多引几个字",
            again(ItemState::Settled, vec![quote(place, 8, 22)]),
        ),
        ("引文对不上", again(ItemState::Settled, vec![unverified])),
        (
            "没说支持还是反对",
            again(ItemState::Settled, vec![unmarked]),
        ),
        (
            "引了个空",
            again(ItemState::Settled, vec![quote(ParagraphId::random(), 4, 4)]),
        ),
        (
            "头尾倒着",
            again(ItemState::Settled, vec![quote(ParagraphId::random(), 9, 4)]),
        ),
        // 作废旧条目，这一批就不再报它。
        (
            "没有再提",
            Done {
                demands: 1,
                ..Done::default()
            },
        ),
        (
            "新开一件，什么也没查到",
            again(ItemState::Settled, vec![]).and("谁送的信", ItemState::Open, vec![]),
        ),
    ] {
        let mut tally = tally.clone();
        let judged = done.into(&mut tally);
        assert_eq!(judged.because, [Because::NoProgress], "{what}");
        assert_eq!(judged.next, Next::Remind, "{what}");
    }
    // 同一段里隔着的另一处，是新的。
    let judged = again(ItemState::Settled, vec![quote(place, 20, 25)]).into(&mut tally);
    let because = [Because::NewEvidence {
        item: item("他几岁"),
    }];
    assert_eq!(judged.because, because);
}

/// 同一处换一件事再引，还是引过的；同一批里引了两件，都算。
#[test]
fn a_quote_is_new_only_once() {
    let place = ParagraphId::random();
    let mut tally = Tally::default();
    let open = |id| Done::item(id, ItemState::Open, vec![quote(place, 0, 9)]);
    open("他几岁").into(&mut tally);
    let judged = open("谁送的信").into(&mut tally);
    assert_eq!(judged.because, [Because::NoProgress]);
    // 一批里给的几处互相叠着，先给哪一处都算新的。
    for two in [[(0, 5), (3, 9)], [(3, 9), (0, 5)]] {
        let mut tally = Tally::default();
        let evidence = two.map(|(start, end)| quote(place, start, end));
        let judged = Done::item("他几岁", ItemState::Open, evidence.into()).into(&mut tally);
        assert_eq!(judged.because.len(), 1);
    }
}

/// 同一段里先引后面、再引前面，前面那一处再引一遍还是引过的。
#[test]
fn quoting_backwards_is_remembered_too() {
    let place = ParagraphId::random();
    let mut tally = Tally::default();
    let counts = [(20, 25), (10, 15), (10, 15), (10, 15), (10, 15)].map(|(start, end)| {
        let evidence = vec![quote(place, start, end)];
        Done::item("他几岁", ItemState::Settled, evidence).into(&mut tally);
        tally.stalled()
    });
    assert_eq!(counts, [0, 0, 1, 2, 3]);
}

/// 定了又翻开，第一次不罚，第二次起记“来回翻案”，每次加一。
#[test]
fn going_back_and_forth_is_a_setback() {
    let mut tally = Tally::default();
    // 每批都核到新的字，还是拦得住来回翻案。
    let mut batch = |state| {
        let done = Done {
            checked: 10,
            ..Done::item("他几岁", state, vec![])
        };
        let judged = done.into(&mut tally);
        let flips = judged.because.into_iter().find_map(|one| match one {
            Because::BackAndForth { item, times } => Some((item, times)),
            _ => None,
        });
        (flips, tally.stalled())
    };
    assert_eq!(batch(ItemState::Settled), (None, 0));
    assert_eq!(batch(ItemState::Open), (None, 0));
    assert_eq!(batch(ItemState::NotFindable), (None, 0));
    assert_eq!(batch(ItemState::Open), (Some((item("他几岁"), 2)), 1));
    // 没有再翻，不再罚。
    assert_eq!(batch(ItemState::Open), (None, 0));
    assert_eq!(batch(ItemState::Settled), (None, 0));
    assert_eq!(batch(ItemState::Open), (Some((item("他几岁"), 3)), 1));
}

/// 翻开以后再定，不是第一次定，不算进展。
#[test]
fn settling_again_is_not_new_progress() {
    let mut tally = Tally::default();
    Done::item("他几岁", ItemState::Settled, vec![]).into(&mut tally);
    Done::item("他几岁", ItemState::Open, vec![]).into(&mut tally);
    let judged = Done::item("他几岁", ItemState::Settled, vec![]).into(&mut tally);
    assert_eq!(judged.because, [Because::NoProgress]);
    assert_eq!(judged.next, REPLAN);
}

/// 同一件事连着四次只添证据、定不下来，算一次停滞，然后重新数。
#[test]
fn four_rounds_of_evidence_without_a_conclusion_is_a_setback() {
    let mut tally = Tally::default();
    let mut because = Vec::new();
    for at in 1..=8 {
        let judged = Done::item("他几岁", ItemState::Open, vec![fresh()]).into(&mut tally);
        if judged.because.contains(&Because::EvidenceOnly {
            item: item("他几岁"),
        }) {
            because.push(at);
            assert_eq!(tally.stalled(), 1);
        } else {
            assert_eq!(tally.stalled(), 0);
        }
    }
    assert_eq!(because, [4, 8]);

    // 中间定过一次，从头数。
    let mut tally = Tally::default();
    for state in [
        ItemState::Open,
        ItemState::Open,
        ItemState::Open,
        ItemState::Settled,
        ItemState::Open,
        ItemState::Open,
        ItemState::Open,
        ItemState::Open,
    ] {
        let judged = Done::item("他几岁", state, vec![fresh()]).into(&mut tally);
        assert_eq!(judged.next, Next::GoOn);
    }
}

/// 只是列着、还没有查到什么的，不算“只添证据”：别处在往前走，不为它受罚。
#[test]
fn an_open_item_without_evidence_costs_nothing() {
    let mut tally = Tally::default();
    for _ in 0..8 {
        let done = Done::checked(500).and("谁送的信", ItemState::Open, vec![]);
        assert_eq!(done.into(&mut tally).next, Next::GoOn);
    }
}

/// 打转算一次停滞，有别的进展也扣。
#[test]
fn going_round_in_circles_is_a_setback() {
    let mut tally = Tally::default();
    let judged = Done {
        spins: 1,
        ..Done::checked(5)
    }
    .into(&mut tally);
    let because = [
        Because::NewlyChecked { units: 5 },
        Because::Spinning { times: 1 },
    ];
    assert_eq!(judged.because, because);
    assert_eq!(judged.next, Next::Remind);
}

/// 几样不好的凑在一批，也只走一级：总要先提醒、再重排，才停。
#[test]
fn one_bad_batch_never_skips_a_step() {
    let mut tally = Tally::default();
    for next in [Next::Remind, REPLAN, STOP] {
        let judged = Done {
            spins: u32::MAX,
            ..Done::nothing()
        }
        .into(&mut tally);
        assert_eq!(judged.next, next);
        assert_eq!(judged.because.len(), 2);
    }
}

/// 停下以后，迟到的结果照记，但不会自己又动起来；编辑点“继续试”才行，计数清零一次。
#[test]
fn only_the_editor_starts_a_stopped_branch_again() {
    let mut tally = Tally::default();
    for _ in 0..3 {
        Done::item("谁送的信", ItemState::Open, vec![]).into(&mut tally);
    }
    let late = Done::item("他几岁", ItemState::Settled, vec![]);
    let judged = late.into(&mut tally);
    assert_eq!(judged.next, STOP);
    assert_eq!(judged.because, [Because::AlreadyStopped]);
    // 没有定的那一件列得出来当缺口，定了的不列。
    assert_eq!(tally.open().collect::<Vec<_>>(), ["谁送的信"]);

    let resumed = |tally: &Tally| serde_json::to_value(tally).unwrap()["resumed"].clone();
    assert_eq!(resumed(&tally), 0);
    tally.try_again();
    assert_eq!(resumed(&tally), 1);
    assert_eq!(tally.stalled(), 0);
    // 以前定过的，不会再算一回进展。
    let judged = Done::item("他几岁", ItemState::Settled, vec![]).into(&mut tally);
    assert_eq!(judged.because, [Because::NoProgress]);
}

/// 账存下再读出来，接着数的结果一样；里面没有稿件文字可存。
#[test]
fn a_restart_does_not_reset_the_count() {
    let place = ParagraphId::random();
    let batches = || {
        [
            Done::item("他几岁", ItemState::Settled, vec![quote(place, 0, 4)]),
            Done::item("他几岁", ItemState::Open, vec![quote(place, 0, 4)]),
            Done::item("他几岁", ItemState::Settled, vec![]),
            Done::item("他几岁", ItemState::Open, vec![quote(place, 2, 6)]),
        ]
    };
    let mut kept = Tally::default();
    let mut restarted = Tally::default();
    for (one, two) in batches().into_iter().zip(batches()) {
        let stored = serde_json::to_string(&restarted).unwrap();
        restarted = serde_json::from_str(&stored).unwrap();
        assert_eq!(one.into(&mut kept), two.into(&mut restarted));
        assert_eq!(kept, restarted);
    }
    assert_eq!(kept.stalled(), 3);
}

/// 有进展抵掉一级，同一批里又有两样不好，照样加上去：一批最多往上走一级，该重排的时候就重排。
#[test]
fn progress_does_not_hide_two_setbacks() {
    let mut tally = Tally::default();
    // 这一件定了两回、翻开过一回；另一件已经连着三次只添证据。
    let (first, other) = (item("一"), item("二"));
    let evidence = || vec![fresh()];
    for state in [ItemState::Settled, ItemState::Open, ItemState::Settled] {
        let batch = Done::item(&first, state, vec![]).and(&other, ItemState::Open, evidence());
        batch.into(&mut tally);
    }
    assert_eq!(tally.stalled(), 0);
    assert_eq!(Done::nothing().into(&mut tally).next, Next::Remind);
    let mut bad = Done::item(&first, ItemState::Open, vec![]);
    bad = bad.and(&other, ItemState::Open, evidence());
    bad.checked = 500;
    let judged = bad.into(&mut tally);
    assert_eq!(judged.next, REPLAN, "{:?}", judged.because);
    let setbacks = [
        Because::BackAndForth {
            item: first,
            times: 2,
        },
        Because::EvidenceOnly { item: other },
    ];
    assert!(
        judged
            .because
            .contains(&Because::NewlyChecked { units: 500 })
    );
    assert!(setbacks.iter().all(|one| judged.because.contains(one)));
}

/// 停下以前都能发；停下以后一条也不发，编辑点了“继续试”才接着来。
#[test]
fn a_stopped_branch_sends_nothing() {
    let mut tally = Tally::default();
    for _ in 0..3 {
        assert_eq!(tally.allow(), Ok(()));
        Done::nothing().into(&mut tally);
    }
    let stopped = Refused {
        denial: Denial::NoProgress,
        why: Some(GapWhy::NoProgress {}),
    };
    assert_eq!(tally.allow(), Err(stopped.clone()));
    // 晚到的结果不算数。
    Done::checked(900).into(&mut tally);
    assert_eq!(tally.allow(), Err(stopped));
    tally.try_again();
    assert_eq!(tally.allow(), Ok(()));
}
