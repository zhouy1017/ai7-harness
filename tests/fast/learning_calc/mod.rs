//! 学习里只算的那一半：门槛、扣回、升级、停用。

use ai7_learning::calc::{
    Dismissed, Disposal, Input, LiveHabit, Offer, Output, Period, Scope, StoppedHabit, Subject,
    TooLong, calculate, habit_needs, limits, rule_needs,
};
use ai7_protocol::{
    ids::{BookId, ChapterId, EventId, IntentId, MarkId, RuleId, SeriesId},
    ops::{findings::FindingCategory, marks::MarkState},
};

/// 造事件：每条默认是一处新地方、按先后递增的时间。
#[derive(Default)]
struct Log {
    events: Vec<Disposal>,
    clock: i64,
}

#[derive(Clone, Copy)]
struct Place {
    book: BookId,
    chapters: [ChapterId; 2],
}

impl Place {
    fn new() -> Self {
        Self {
            book: BookId::random(),
            chapters: [ChapterId::random(), ChapterId::random()],
        }
    }
}

impl Log {
    fn push(&mut self, place: Place, state: MarkState) -> &mut Disposal {
        self.clock += 10;
        let chapter = place.chapters[self.events.len() % 2];
        self.events.push(Disposal {
            event: EventId::random(),
            book: place.book,
            chapter: Some(chapter),
            mark: MarkId::random(),
            wording: Some("做为".to_owned()),
            category: Some(FindingCategory::Wording),
            rule: None,
            state,
            amended: false,
            ai_wrong: false,
            reason: None,
            batch: None,
            habit: None,
            withdrawn: false,
            at: self.clock,
        });
        self.events.last_mut().unwrap()
    }

    fn many(&mut self, place: Place, state: MarkState, count: u32) {
        for _ in 0..count {
            self.push(place, state);
        }
    }

    fn reject(&mut self, place: Place, count: u32) {
        self.many(place, MarkState::Rejected, count);
    }

    fn accept(&mut self, place: Place, count: u32) {
        self.many(place, MarkState::Accepted, count);
    }

    fn input(&self) -> Input {
        Input {
            events: self.events.clone(),
            ..Input::default()
        }
    }

    fn run(&self) -> Output {
        calculate(&self.input()).unwrap()
    }
}

fn word() -> Subject {
    Subject::Wording("做为".to_owned())
}

fn proposed(output: &Output, subject: &Subject) -> bool {
    output.suggestions.iter().any(|s| &s.subject == subject)
}

#[test]
fn every_cell_of_the_table() {
    let table = [3, 5, 6, 8, 9, 11, 12];
    for (accepted, needed) in table.into_iter().enumerate() {
        let accepted = u32::try_from(accepted).unwrap();
        assert_eq!(rule_needs(accepted), Some(needed), "m={accepted}");
        for rejected in [needed - 1, needed] {
            let place = Place::new();
            let mut log = Log::default();
            log.accept(place, accepted);
            log.reject(place, rejected);
            assert_eq!(
                proposed(&log.run(), &word()),
                rejected == needed,
                "m={accepted} k={rejected}"
            );
        }
    }
}

/// 表外的按二项和算：这里用大整数之外的另一种写法（杨辉三角）独立核一遍。
#[test]
fn beyond_the_table_follows_the_formula() {
    fn by_triangle(accepted: u32, tenths_of_percent: u128) -> u32 {
        (3..)
            .find(|&k| {
                let n = (k + accepted + 1) as usize;
                let mut row = vec![1u128];
                for _ in 0..n {
                    let mut next = vec![1u128];
                    next.extend(row.windows(2).map(|w| w[0] + w[1]));
                    next.push(1);
                    row = next;
                }
                row[..=k as usize].iter().sum::<u128>() * 1000 >= tenths_of_percent << n
            })
            .unwrap()
    }
    for accepted in 7..=27 {
        assert_eq!(rule_needs(accepted), Some(by_triangle(accepted, 900)));
    }
    let needed = rule_needs(7).unwrap();
    for rejected in [needed - 1, needed] {
        let place = Place::new();
        let mut log = Log::default();
        log.accept(place, 7);
        log.reject(place, rejected);
        assert_eq!(proposed(&log.run(), &word()), rejected == needed);
    }
}

#[test]
fn habits_need_more() {
    for (accepted, needed) in [(0, 5), (1, 6), (2, 8), (3, 9)] {
        assert_eq!(habit_needs(accepted), Some(needed));
        for rejected in [needed - 1, needed] {
            let place = Place::new();
            let mut log = Log::default();
            log.accept(place, accepted);
            log.reject(place, rejected);
            assert_eq!(
                !log.run().habits.is_empty(),
                rejected == needed,
                "m={accepted} k={rejected}"
            );
        }
    }
}

/// 固定种子打乱，不靠随机库。
fn shuffle<T>(items: &mut [T], seed: &mut u64) {
    for last in (1..items.len()).rev() {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 7;
        *seed ^= *seed << 17;
        items.swap(last, usize::try_from(*seed % (last as u64 + 1)).unwrap());
    }
}

/// 同一处反复、撤销、一批、关着时段都有，数目卡在门槛边上：认错任何一处的最后一件，结果就不同。
#[test]
fn order_replay_and_splitting_do_not_matter() {
    let place = Place::new();
    let mut log = Log::default();
    // 先接受后拒绝：算拒绝。
    let mark = log.push(place, MarkState::Accepted).mark;
    log.push(place, MarkState::Rejected).mark = mark;
    // 先拒绝后接受：算接受。
    let mark = log.push(place, MarkState::Rejected).mark;
    log.push(place, MarkState::Accepted).mark = mark;
    // 拒绝后重新打开：不算。
    let mark = log.push(place, MarkState::Rejected).mark;
    log.push(place, MarkState::Open).mark = mark;
    // 拒绝后撤销，撤销的那一件是原事件号、同一时间重交的：不算。
    let mut undone = log.push(place, MarkState::Rejected).clone();
    undone.withdrawn = true;
    log.events.push(undone);
    // 一批三件算一次。
    let batch = IntentId::random();
    for _ in 0..3 {
        log.push(place, MarkState::Rejected).batch = Some(batch);
    }
    // 关着的时候的一件不数。
    let shut = log.push(place, MarkState::Rejected).at;
    log.reject(place, 3);

    let mut input = log.input();
    input.off.push(Period {
        from: shut,
        until: Some(shut + 1),
    });
    let straight = calculate(&input).unwrap();
    let suggestion = &straight.suggestions[0];
    assert_eq!((suggestion.rejected, suggestion.accepted), (5, 1));
    let events = input.events.clone();
    let check = |events: Vec<Disposal>, how: &str| {
        let mut input = input.clone();
        input.events = events;
        assert_eq!(calculate(&input).unwrap(), straight, "{how}");
    };

    let mut reversed = events.clone();
    reversed.reverse();
    check(reversed, "倒序");
    for by in 1..events.len() {
        let mut rotated = events.clone();
        rotated.rotate_left(by);
        check(rotated, "轮转");
    }
    let mut seed = 0x9e37_79b9_7f4a_7c15;
    for _ in 0..200 {
        let mut shuffled = events.clone();
        shuffle(&mut shuffled, &mut seed);
        check(shuffled.clone(), "打乱");
        // 一部分重放，夹在前后都行。
        let mut replayed = shuffled[..events.len() / 2].to_vec();
        replayed.extend(events.clone());
        replayed.extend_from_slice(&shuffled[events.len() / 3..]);
        check(replayed, "重放");
    }
}

#[test]
fn one_batch_counts_once() {
    let place = Place::new();
    let mut log = Log::default();
    let batch = IntentId::random();
    for _ in 0..6 {
        log.push(place, MarkState::Rejected).batch = Some(batch);
    }
    log.reject(place, 1);
    assert!(!proposed(&log.run(), &word()));
    log.reject(place, 1);
    let output = log.run();
    assert!(proposed(&output, &word()));
    assert_eq!(output.suggestions[0].rejected, 3);
    assert_eq!(output.suggestions[0].evidence.len(), 8);
}

#[test]
fn one_batch_with_an_amended_item_is_still_one_acceptance() {
    let first = Place::new();
    let mut log = Log::default();
    log.reject(first, 5);
    let batch = IntentId::random();
    for _ in 0..3 {
        log.push(first, MarkState::Accepted).batch = Some(batch);
    }
    log.events[6].amended = true;
    // 接受只加 1，卡在 m=1、k=5 上。
    let output = log.run();
    assert!(proposed(&output, &word()));
    assert_eq!(output.suggestions[0].accepted, 1);
}

#[test]
fn a_batch_with_any_amended_item_is_overturned_once() {
    let place = Place::new();
    let mut log = Log::default();
    for _ in 0..3 {
        let batch = IntentId::random();
        for amended in [true, false] {
            let event = log.push(place, MarkState::Accepted);
            event.batch = Some(batch);
            event.amended = amended;
            event.habit = Some("h1".to_owned());
        }
    }
    let mut input = log.input();
    input.habits.push(live("h1"));
    let retired = &calculate(&input).unwrap().retired[0];
    assert_eq!((retired.overturned, retired.total), (3, 3));
}

#[test]
fn one_place_counts_once() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 2);
    let again = log.events[0].mark;
    for _ in 0..4 {
        log.push(place, MarkState::Rejected).mark = again;
    }
    assert!(!proposed(&log.run(), &word()));
}

#[test]
fn undo_takes_it_back() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 3);
    assert!(proposed(&log.run(), &word()));
    let undone = log.events[2].mark;

    let mut by_flag = Log {
        events: log.events.clone(),
        clock: log.clock,
    };
    let event = by_flag.push(place, MarkState::Rejected);
    event.mark = undone;
    event.withdrawn = true;
    assert!(!proposed(&by_flag.run(), &word()));

    // 重新打开和撤销一样；同一秒里撤销算在后面。
    let same_second = log.events[2].at;
    let event = log.push(place, MarkState::Open);
    event.mark = undone;
    event.at = same_second;
    assert!(!proposed(&log.run(), &word()));

    // 撤了以后又拒绝，算回来。
    log.push(place, MarkState::Rejected).mark = undone;
    assert!(proposed(&log.run(), &word()));
}

#[test]
fn needs_two_chapters() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 6);
    for event in &mut log.events {
        event.chapter = Some(place.chapters[0]);
    }
    let output = log.run();
    assert!(output.suggestions.is_empty() && output.habits.is_empty());
    log.events[0].chapter = Some(place.chapters[1]);
    assert!(proposed(&log.run(), &word()));
}

#[test]
fn only_the_latest_thirty_opportunities() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 10);
    log.accept(place, 28);
    // 窗里剩 2 条拒绝、28 条接受。
    assert!(!proposed(&log.run(), &word()));

    let mut log = Log::default();
    log.accept(place, 40);
    log.reject(place, 25);
    // 早先的接受滑出去，窗里 25 比 5。
    let output = log.run();
    assert_eq!(
        (
            output.suggestions[0].rejected,
            output.suggestions[0].accepted
        ),
        (25, 5)
    );
}

#[test]
fn silence_and_handled_comments_are_not_agreement() {
    let place = Place::new();
    let mut log = Log::default();
    log.many(place, MarkState::Open, 9);
    log.many(place, MarkState::Resolved, 9);
    log.reject(place, 3);
    let output = log.run();
    assert_eq!(output.suggestions[0].accepted, 0);
}

#[test]
fn amended_acceptance_is_not_a_rejection() {
    let place = Place::new();
    let mut log = Log::default();
    log.accept(place, 1);
    log.events[0].amended = true;
    log.reject(place, 4);
    assert!(!proposed(&log.run(), &word()));
}

#[test]
fn ai_wrong_is_counted_apart() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 6);
    for event in &mut log.events[..4] {
        event.ai_wrong = true;
    }
    let output = log.run();
    assert!(output.suggestions.is_empty() && output.habits.is_empty());
    let tally = output.tallies.iter().find(|t| t.subject == word()).unwrap();
    assert_eq!((tally.rejected, tally.ai_wrong), (2, 4));

    let batch = IntentId::random();
    for event in &mut log.events[..4] {
        event.batch = Some(batch);
    }
    let output = log.run();
    let tally = output.tallies.iter().find(|t| t.subject == word()).unwrap();
    assert_eq!(tally.ai_wrong, 1);
}

#[test]
fn hard_errors_only_offer_keeping_the_wording() {
    use FindingCategory as C;
    let hard = [
        C::Typo,
        C::Naming,
        C::Plot,
        C::Timeline,
        C::Character,
        C::Fact,
        C::Other,
    ];
    let cases = hard.map(Some).into_iter().chain([None]);
    for category in cases {
        let place = Place::new();
        let rule = RuleId::random();
        let mut log = Log::default();
        log.reject(place, 9);
        for event in &mut log.events {
            event.category = category;
            event.rule = Some(rule);
        }
        let output = log.run();
        assert_eq!(output.suggestions.len(), 1, "{category:?}");
        assert_eq!(output.suggestions[0].offer, Offer::KeepWording);
        assert!(output.habits.is_empty(), "{category:?}");

        for event in &mut log.events {
            event.wording = None;
        }
        assert!(log.run().suggestions.is_empty(), "{category:?}");
    }
}

#[test]
fn soft_categories_and_rules_may_stop_checking() {
    let place = Place::new();
    let rule = RuleId::random();
    for (with_rule, subject) in [
        (true, Subject::Rule(rule)),
        (false, Subject::Category(FindingCategory::Punctuation)),
    ] {
        let mut log = Log::default();
        log.reject(place, 3);
        for event in &mut log.events {
            event.wording = None;
            event.category = Some(FindingCategory::Punctuation);
            event.rule = with_rule.then_some(rule);
        }
        let output = log.run();
        assert_eq!(output.suggestions.len(), 1);
        assert_eq!(output.suggestions[0].subject, subject);
        assert_eq!(output.suggestions[0].offer, Offer::StopChecking);
    }
}

#[test]
fn dismissed_stays_dismissed() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 3);
    let first = log.run().suggestions.remove(0);
    let mut input = log.input();
    input.dismissed.push(Dismissed {
        subject: first.subject,
        evidence: first.evidence,
    });
    // 同一件事换成“按类别”“按规则”来说，也认得出。
    assert!(calculate(&input).unwrap().suggestions.is_empty());

    // 以后依据大多是新的了，这条写法照样不再提，也不换成“按类别”来提。
    log.reject(place, 5);
    input.events = log.events.clone();
    assert!(calculate(&input).unwrap().suggestions.is_empty());
    // 写法前后多了空格还是那一条。
    for event in &mut input.events {
        event.wording = Some(" 做为 ".to_owned());
    }
    assert!(!proposed(&calculate(&input).unwrap(), &word()));
}

/// 排除掉现在提出来的第一条。
fn dismiss(log: &Log) -> Input {
    let first = log.run().suggestions.remove(0);
    let mut input = log.input();
    input.dismissed.push(Dismissed {
        subject: first.subject,
        evidence: first.evidence,
    });
    input
}

fn after(input: &Input, log: &Log) -> Output {
    let mut input = input.clone();
    input.events = log.events.clone();
    calculate(&input).unwrap()
}

#[test]
fn a_dismissed_wording_does_not_come_back_as_its_category() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 3);
    let input = dismiss(&log);
    log.reject(place, 5);
    log.push(place, MarkState::Rejected).wording = Some("其它".to_owned());
    assert!(after(&input, &log).suggestions.is_empty());
}

#[test]
fn a_dismissed_rule_does_not_come_back_as_its_category() {
    let place = Place::new();
    let rule = RuleId::random();
    let mut log = Log::default();
    let by_rule = |log: &mut Log, count| {
        for _ in 0..count {
            let event = log.push(place, MarkState::Rejected);
            event.wording = None;
            event.rule = Some(rule);
        }
    };
    by_rule(&mut log, 3);
    let input = dismiss(&log);
    assert_eq!(input.dismissed[0].subject, Subject::Rule(rule));
    by_rule(&mut log, 4);
    log.push(place, MarkState::Rejected).wording = None;
    assert!(after(&input, &log).suggestions.is_empty());
}

/// 认“还是当时那些”按处认：重新拒绝一遍事件号是新的。过半才算旧的。
#[test]
fn mostly_the_same_places_stay_dismissed() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 3);
    let input = dismiss(&log);
    let marks: Vec<_> = log.events.iter().map(|one| one.mark).collect();
    for mark in marks {
        let event = log.push(place, MarkState::Rejected);
        event.mark = mark;
        event.wording = None;
    }
    assert!(after(&input, &log).suggestions.is_empty());
    for new in 1..=3 {
        log.push(place, MarkState::Rejected).wording = None;
        // 五处里三处是旧的还不提；六处里三处不过半，是新的一条。
        assert_eq!(
            after(&input, &log).suggestions.is_empty(),
            new < 3,
            "new={new}"
        );
    }
}

/// 只挡更宽的说法：排除了“这一类”，以后某个写法够格了还能提。
#[test]
fn a_dismissed_category_does_not_block_a_wording() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 3);
    for event in &mut log.events {
        event.wording = None;
    }
    let input = dismiss(&log);
    log.reject(place, 3);
    assert!(proposed(&after(&input, &log), &word()));
}

#[test]
fn a_rule_that_also_finds_hard_errors_is_never_stopped() {
    let [a, b] = [Place::new(), Place::new()];
    let rule = RuleId::random();
    // 硬伤在依据里、是 AI 说错了的、滑出窗的、别的书的、接受了的真错。
    for case in ["evidence", "ai_wrong", "old", "other_book", "accepted"] {
        let mut log = Log::default();
        let under = |log: &mut Log, place, state, category, count| {
            for _ in 0..count {
                let event = log.push(place, state);
                event.wording = None;
                event.rule = Some(rule);
                event.category = Some(category);
                event.ai_wrong = case == "ai_wrong" && category == FindingCategory::Fact;
            }
        };
        let (place, state, count) = match case {
            "other_book" => (b, MarkState::Rejected, 3),
            "old" => (a, MarkState::Rejected, 5),
            "accepted" => (a, MarkState::Accepted, 1),
            _ => (a, MarkState::Rejected, 3),
        };
        under(&mut log, place, state, FindingCategory::Fact, count);
        let soft = match case {
            "old" => 30,
            "accepted" => 5,
            _ => 3,
        };
        under(
            &mut log,
            a,
            MarkState::Rejected,
            FindingCategory::Wording,
            soft,
        );
        assert!(!proposed(&log.run(), &Subject::Rule(rule)), "{case}");
    }
}

#[test]
fn stopped_and_live_habits_are_not_proposed_again() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 6);
    assert_eq!(log.run().habits[0].category, FindingCategory::Wording);

    let mut input = log.input();
    input.stopped.push(StoppedHabit {
        category: FindingCategory::Wording,
    });
    assert!(calculate(&input).unwrap().habits.is_empty());

    let mut input = log.input();
    input.habits.push(LiveHabit {
        id: "h1".to_owned(),
        category: FindingCategory::Wording,
    });
    assert!(calculate(&input).unwrap().habits.is_empty());
}

fn live(id: &str) -> LiveHabit {
    LiveHabit {
        id: id.to_owned(),
        category: FindingCategory::Wording,
    }
}

fn influenced(overturned: u32, kept: u32) -> Output {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, overturned);
    log.accept(place, kept);
    for event in &mut log.events {
        event.habit = Some("h1".to_owned());
    }
    let mut input = log.input();
    input.habits.push(LiveHabit {
        id: "h1".to_owned(),
        category: FindingCategory::Wording,
    });
    calculate(&input).unwrap()
}

#[test]
fn a_habit_that_is_overturned_retires_itself() {
    assert!(influenced(2, 0).retired.is_empty());
    assert!(influenced(3, 3).retired.is_empty());
    let output = influenced(4, 3);
    let retired = &output.retired[0];
    assert_eq!(
        (retired.id.as_str(), retired.overturned, retired.total),
        ("h1", 4, 7)
    );
    assert!(retired.reason().contains('4') && retired.reason().contains("停用"));
    assert!(output.habits.is_empty());
    assert_eq!(influenced(3, 0).retired.len(), 1);
}

#[test]
fn amended_counts_as_overturned_but_ai_wrong_does_not() {
    let place = Place::new();
    let mut log = Log::default();
    log.accept(place, 3);
    for event in &mut log.events {
        event.habit = Some("h1".to_owned());
        event.amended = true;
    }
    let mut input = log.input();
    input.habits.push(LiveHabit {
        id: "h1".to_owned(),
        category: FindingCategory::Wording,
    });
    assert_eq!(calculate(&input).unwrap().retired.len(), 1);
    for event in &mut input.events {
        event.amended = false;
        event.state = MarkState::Rejected;
        event.ai_wrong = true;
    }
    assert!(calculate(&input).unwrap().retired.is_empty());
}

fn spread(books: &[(Place, Option<SeriesId>)], each: u32) -> Output {
    let mut log = Log::default();
    for (place, _) in books {
        log.reject(*place, each);
    }
    let mut input = log.input();
    for (place, series) in books {
        if let Some(series) = series {
            input.series.insert(place.book, *series);
        }
    }
    calculate(&input).unwrap()
}

fn scopes(output: &Output) -> Vec<Scope> {
    let subject = word();
    let of_word = output.suggestions.iter().filter(|s| s.subject == subject);
    of_word.map(|s| s.scope).collect()
}

#[test]
fn moving_up_to_series_and_house() {
    let series = SeriesId::random();
    let [a, b, c] = [Place::new(), Place::new(), Place::new()];

    let one = spread(&[(a, Some(series))], 3);
    assert_eq!(scopes(&one), [Scope::Book(a.book)]);

    let two = spread(&[(a, Some(series)), (b, Some(series))], 2);
    assert_eq!(scopes(&two), [Scope::Series(series)]);

    // 书系里只有一本够两条，不升。
    let mut log = Log::default();
    log.reject(a, 3);
    log.reject(b, 1);
    let mut input = log.input();
    input.series.insert(a.book, series);
    input.series.insert(b.book, series);
    assert_eq!(scopes(&calculate(&input).unwrap()), [Scope::Book(a.book)]);

    let house = spread(&[(a, None), (b, None), (c, None)], 1);
    assert_eq!(scopes(&house), [Scope::House]);
    assert!(scopes(&spread(&[(a, None), (b, None)], 2)).is_empty());

    // 同一书系的几本是相干的，只算一家。
    let related = spread(&[(a, Some(series)), (b, Some(series)), (c, None)], 2);
    assert_eq!(scopes(&related), [Scope::Series(series)]);
}

#[test]
fn moving_up_still_needs_enough_rejections_and_share() {
    let series = SeriesId::random();
    let [a, b, c] = [Place::new(), Place::new(), Place::new()];

    // 三本不相干的书各拒一次，接受多了：不提本社。
    let mut log = Log::default();
    for place in [a, b, c] {
        log.reject(place, 1);
    }
    log.accept(a, 3);
    assert!(scopes(&log.run()).is_empty());

    // 书系两本各拒两次，接受多了：不提书系。
    let mut log = Log::default();
    log.reject(a, 2);
    log.reject(b, 2);
    log.accept(a, 4);
    let mut input = log.input();
    input.series.insert(a.book, series);
    input.series.insert(b.book, series);
    assert!(scopes(&calculate(&input).unwrap()).is_empty());
}

#[test]
fn a_batch_is_one_piece_of_evidence_for_a_series() {
    let series = SeriesId::random();
    let books = [Place::new(), Place::new(), Place::new()];
    let mut log = Log::default();
    for place in books {
        let batch = IntentId::random();
        for _ in 0..2 {
            log.push(place, MarkState::Rejected).batch = Some(batch);
        }
    }
    let mut input = log.input();
    for place in books {
        input.series.insert(place.book, series);
    }
    assert!(scopes(&calculate(&input).unwrap()).is_empty());
}

#[test]
fn only_the_overturned_habit_retires() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 4);
    log.accept(place, 1);
    for (i, event) in log.events.iter_mut().enumerate() {
        event.habit = Some(if i < 4 { "h1" } else { "h2" }.to_owned());
    }
    let mut input = log.input();
    input.habits = vec![live("h1"), live("h2")];
    let retired = calculate(&input).unwrap().retired;
    let ids: Vec<_> = retired.iter().map(|one| one.id.as_str()).collect();
    assert_eq!(ids, ["h1"]);
}

#[test]
fn excluding_one_book_leaves_the_others() {
    let [a, b] = [Place::new(), Place::new()];
    let mut log = Log::default();
    log.reject(a, 3);
    log.reject(b, 3);
    let mut input = log.input();
    input.excluded.push((
        a.book,
        Period {
            from: 0,
            until: None,
        },
    ));
    assert_eq!(scopes(&calculate(&input).unwrap()), [Scope::Book(b.book)]);
}

#[test]
fn excluded_books_and_off_periods_never_count() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 6);

    let mut input = log.input();
    input.excluded.push((
        place.book,
        Period {
            from: 1_000,
            until: None,
        },
    ));
    let output = calculate(&input).unwrap();
    assert_eq!(output, Output::default());

    // 排除过又放回来：那段时间里的不补数。
    let during = Period {
        from: 0,
        until: Some(31),
    };
    let mut input = log.input();
    input.excluded.push((place.book, during));
    assert_eq!(calculate(&input).unwrap().suggestions[0].rejected, 3);
    let mut input = log.input();
    input.off.push(during);
    assert_eq!(calculate(&input).unwrap().suggestions[0].rejected, 3);

    let mut input = log.input();
    input.off.push(Period {
        from: 1_000,
        until: None,
    });
    assert_eq!(calculate(&input).unwrap(), Output::default());
}

#[test]
fn undo_while_learning_is_off_still_takes_it_back() {
    let place = Place::new();
    let mut log = Log::default();
    log.reject(place, 3);
    let undone = log.events[0].mark;
    let event = log.push(place, MarkState::Open);
    event.mark = undone;
    let at = event.at;
    let mut input = log.input();
    input.off.push(Period {
        from: at,
        until: Some(at + 1),
    });
    assert!(calculate(&input).unwrap().suggestions.is_empty());
}

#[test]
fn long_text_is_sent_back() {
    let place = Place::new();
    let fits = "字".repeat(limits::MAX_TEXT_CHARS);
    let long = "字".repeat(limits::MAX_TEXT_CHARS + 1);
    for field in ["wording", "reason", "habit"] {
        let mut log = Log::default();
        log.reject(place, 1);
        let event = &mut log.events[0];
        let slot = match field {
            "wording" => &mut event.wording,
            "reason" => &mut event.reason,
            _ => &mut event.habit,
        };
        *slot = Some(fits.clone());
        assert!(calculate(&log.input()).is_ok());
        let event = &mut log.events[0];
        let slot = match field {
            "wording" => &mut event.wording,
            "reason" => &mut event.reason,
            _ => &mut event.habit,
        };
        *slot = Some(long.clone());
        let id = log.events[0].event;
        let error: TooLong = calculate(&log.input()).unwrap_err();
        assert_eq!((error.event, error.field), (Some(id), field));
        assert_eq!(error.code(), "learning.text_too_long");
        assert!(
            !error
                .to_string()
                .contains('字'.to_string().repeat(20).as_str())
        );
    }
}

#[test]
fn long_text_in_the_lists_is_sent_back() {
    let fits = "字".repeat(limits::MAX_TEXT_CHARS);
    let long = "字".repeat(limits::MAX_TEXT_CHARS + 1);
    for field in ["habit", "dismissed"] {
        for (text, ok) in [(&fits, true), (&long, false)] {
            let mut input = Input::default();
            if field == "habit" {
                input.habits.push(live(text));
            } else {
                input.dismissed.push(Dismissed {
                    subject: Subject::Wording(text.clone()),
                    evidence: Vec::new(),
                });
            }
            let result = calculate(&input);
            if ok {
                assert!(result.is_ok(), "{field}");
            } else {
                let error = result.unwrap_err();
                assert_eq!((error.event, error.field), (None, field));
            }
        }
    }
}
