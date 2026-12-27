//! 去重键：换了先后、加了别的事实、参照换了人，处置过的都还认得出。

use ai7_protocol::{ids::ParagraphId, work::archive::Attribute::*};
use ai7_reading::candidates::{Candidate, Item, Known, Report, Rule};

use super::{Book, Dice, book::novel, kept};

/// 一条候选里和传进来的先后无关的那些。
type Fixed = (String, Rule, Vec<ParagraphId>, Vec<String>, String);

fn fixed(report: &Report) -> Vec<Fixed> {
    let one = |one: &Candidate| {
        let places = one.places.iter().map(|place| place.paragraph).collect();
        (
            one.key.clone(),
            one.rule,
            places,
            one.ends.clone(),
            one.note.clone(),
        )
    };
    report.candidates.iter().map(one).collect()
}

/// 同一本书，几张表里的先后全打乱。
fn shuffled(book: &Book, dice: &mut Dice) -> (Book, Vec<usize>, Vec<usize>) {
    let order = |count: usize, dice: &mut Dice| {
        let mut order: Vec<usize> = (0..count).collect();
        dice.shuffle(&mut order);
        order
    };
    let facts = order(book.facts.len(), dice);
    let events = order(book.events.len(), dice);
    let now = |item: Item| match item {
        Item::Fact(at) => Item::Fact(facts.iter().position(|old| *old == at).unwrap()),
        Item::Event(at) => Item::Event(events.iter().position(|old| *old == at).unwrap()),
        Item::Proposal(at) => Item::Proposal(at),
    };
    let mut other = book.clone();
    other.facts = facts.iter().map(|&at| book.facts[at].clone()).collect();
    other.events = events.iter().map(|&at| book.events[at].clone()).collect();
    other.since = book
        .since
        .iter()
        .map(|&(item, from)| (now(item), now(from)))
        .collect();
    let fact = |at: usize| match now(Item::Fact(at)) {
        Item::Fact(at) => at,
        _ => unreachable!(),
    };
    other.kin = book
        .kin
        .iter()
        .map(|&(at, mention)| (fact(at), mention))
        .collect();
    dice.shuffle(&mut other.since);
    dice.shuffle(&mut other.kin);
    dice.shuffle(&mut other.known);
    dice.shuffle(&mut other.proposals);
    (other, facts, events)
}

#[test]
fn the_order_things_come_in_changes_nothing() {
    let (mut book, ..) = novel();
    book.propose(Rule::Age, &[Item::Fact(0), Item::Fact(2)], "岁数对不上");
    book.propose(Rule::Other, &[Item::Fact(0), Item::Fact(9)], "口音变了");
    book.propose(Rule::Other, &[Item::Fact(9), Item::Fact(0)], "口音不一样");
    let first = book.run();
    book.known = kept(&first)[..6].to_vec();
    let first = book.run();
    for seed in 1..=20 {
        let (other, facts, events) = shuffled(&book, &mut Dice::new(seed));
        let report = other.run();
        assert_eq!(fixed(&report), fixed(&first), "第{seed}次");
        assert_eq!(
            (&report.batches, &report.alarms),
            (&first.batches, &first.alarms)
        );
        // 没能检查的也是那几条，换回原来的序号一比就知道。
        let before = |item: &Item| match *item {
            Item::Fact(at) => Item::Fact(facts[at]),
            Item::Event(at) => Item::Event(events[at]),
            other => other,
        };
        for (one, old) in report.unchecked.iter().zip(&first.unchecked) {
            let items: Vec<Item> = one.items.iter().map(before).collect();
            assert_eq!(
                (one.rule, one.reason, &items),
                (old.rule, old.reason, &old.items)
            );
        }
        assert_eq!(report.unchecked.len(), first.unchecked.len());
    }
}

/// 表格里谁先谁后也一样：行的先后、一行里的先后，还有拆成两行写的。
#[test]
fn how_the_people_table_is_written_does_not_matter() {
    use ai7_reading::candidates::{Input, reconcile};
    let (book, ..) = novel();
    let first = fixed(&book.run());
    let mut rows: Vec<Vec<_>> = book
        .people
        .values()
        .map(|one| one.values().copied().collect())
        .collect();
    for seed in 1..=10 {
        let mut dice = Dice::new(seed);
        dice.shuffle(&mut rows);
        let mut split = Vec::new();
        for row in &mut rows {
            dice.shuffle(row);
            // 拆成两行，中间那一处两行都有。
            let half = row.len() / 2;
            split.push(row[..=half].to_vec());
            split.push(row[half..].to_vec());
        }
        let report = reconcile(&Input {
            chapters: &book.chapters,
            facts: &book.facts,
            events: &book.events,
            people: &split,
            since: &book.since,
            kin: &book.kin,
            ..Default::default()
        });
        assert_eq!(fixed(&report), first);
    }
}

/// 加了别的事实，原来那些键一个不变；没有把以前的传进来也不变。
#[test]
fn unrelated_facts_leave_the_keys_alone() {
    let (book, ..) = novel();
    let first: Vec<String> = book
        .run()
        .candidates
        .into_iter()
        .map(|one| one.key)
        .collect();
    let mut more = book.clone();
    for chapter in 1..=30 {
        let name = format!("路人{}", chapter % 4);
        more.fact(
            chapter,
            &name,
            Age,
            &format!("{}岁", 20 + chapter * 3),
            "1937年",
        );
        more.fact(
            chapter,
            &name,
            Whereabouts,
            ["汉口", "重庆"][chapter as usize % 2],
            "1938年3月5日",
        );
        more.event(chapter, "开会", &["周敏", &name], "", "1941年");
    }
    // 原来那几个人也多写了几处，都合得上。
    more.fact(1, "沈知远", Age, "十八岁", "1938年");
    more.fact(2, "沈知远", Age, "十九岁", "1939年");
    more.fact(1, "周敏", Age, "二十岁", "1940年");
    more.fact(1, "孙二", Role, "文书", "1941年");
    let keys: Vec<String> = more
        .run()
        .candidates
        .into_iter()
        .map(|one| one.key)
        .collect();
    assert!(keys.len() > first.len());
    for key in &first {
        assert!(keys.contains(key));
    }
}

/// 拿来对照的那一头换了，键也不变：存着的处置还在，只标出要重看。
#[test]
fn a_new_reference_does_not_change_the_key() {
    let mut book = Book::default();
    book.fact(5, "沈知远", Age, "十七岁", "1937年");
    book.fact(6, "沈知远", Age, "十八岁", "1938年");
    book.fact(7, "沈知远", Age, "三十岁", "1937年");
    book.kin(5, "周老爷", "周敏", "周敏的父亲");
    book.kin(6, "周老爷", "周敏", "周敏的父亲");
    book.kin(7, "周老爷", "周敏", "周敏的舅舅");
    book.fact(5, "孙二", Role, "文书", "1941年");
    book.fact(7, "孙二", Role, "炊事班长", "1941年");
    let first = book.run();
    assert_eq!(first.candidates.len(), 3);
    // 各添一条写在前头的，参照就换成它。
    let added = [
        book.fact(1, "沈知远", Birth, "1920年6月", ""),
        book.kin(1, "周老爷", "周敏", "周敏的爸爸"),
        book.fact(1, "孙二", Role, "学徒", "1941年"),
    ];
    for known in [Vec::new(), kept(&first)] {
        book.known = known;
        let report = book.run();
        for old in &first.candidates {
            let now = report.candidates.iter().find(|one| one.key == old.key);
            let now = now.unwrap_or_else(|| panic!("没有了：{old:#?}"));
            assert_eq!(now.items, old.items);
            assert!(added.contains(&now.against[0]), "{now:#?}");
            // 岁数和亲属换来换去还是同一种说法，不用重看；差事换成了另一种说法。
            assert_eq!(now.changed, now.known && now.rule == Rule::Identity);
        }
        assert!(report.gone.is_empty());
    }
}

/// 多数变成了少数，挂出来的换成另一头，说的还是这两头：键和处置跟着走。
#[test]
fn the_key_survives_when_the_reference_flips() {
    let mut book = Book::default();
    let one = book.fact(1, "沈知远", Age, "十七岁", "1937年");
    book.fact(2, "沈知远", Age, "十八岁", "1938年");
    let other = book.fact(3, "沈知远", Age, "三十岁", "1937年");
    let first = book.run();
    assert_eq!(first.candidates[0].items, [other]);
    assert!(!first.candidates[0].known);
    book.known = kept(&first);
    book.fact(4, "沈知远", Age, "三十一岁", "1938年");
    book.fact(5, "沈知远", Age, "三十二岁", "1939年");
    let flipped = book.run();
    let old: Vec<&Candidate> = flipped.candidates.iter().filter(|one| one.known).collect();
    assert_eq!((flipped.candidates.len(), old.len()), (2, 1));
    assert_eq!(old[0].key, first.candidates[0].key);
    assert!(flipped.gone.is_empty());
    let _ = one;
    // 存下来再算一遍，还是这两条。
    book.known = kept(&flipped);
    let again = book.run();
    assert!(again.candidates.iter().all(|one| one.known && !one.changed));
    assert_eq!(fixed(&again), fixed(&flipped));
}

/// 同一条又添了一处，键不变，但要重看。
#[test]
fn a_known_candidate_with_a_new_place_is_marked() {
    let mut book = Book::default();
    book.fact(3, "老魏", Alive, "战死", "1939年");
    book.fact(5, "老魏", Whereabouts, "茶馆", "1942年");
    let first = book.run();
    book.known = kept(&first);
    let same = book.run();
    assert!(same.candidates[0].known && !same.candidates[0].changed);
    book.fact(8, "老魏", Whereabouts, "渡口", "1943年");
    let more = book.run();
    assert_eq!(more.candidates.len(), 1);
    assert!(more.candidates[0].known && more.candidates[0].changed);
    assert_eq!(more.candidates[0].key, first.candidates[0].key);
}

/// 改好了就不再出，列在“没有再出的”里；又改回去，还是原来的键。
#[test]
fn a_fixed_contradiction_is_reported_gone() {
    let mut book = Book::default();
    book.fact(1, "沈知远", Age, "十七岁", "1937年");
    book.fact(2, "沈知远", Age, "十八岁", "1938年");
    book.fact(3, "沈知远", Age, "三十岁", "1937年");
    let first = book.run();
    book.known = kept(&first);
    let wrong = std::mem::replace(&mut book.facts[2].value, "十七岁".into());
    let fixed = book.run();
    assert!(fixed.candidates.is_empty());
    assert_eq!(fixed.gone, [first.candidates[0].key.clone()]);
    book.facts[2].value = wrong;
    let back = book.run();
    assert_eq!(back.candidates[0].key, first.candidates[0].key);
    assert!(back.candidates[0].known && back.gone.is_empty());
    // 压根不是这里的键，照样说一声。
    book.known.push(Known {
        key: "没见过".into(),
        ends: vec!["甲".into(), "乙".into()],
    });
    assert_eq!(book.run().gone, ["没见过"]);
}

/// 同名的两个人各有各的矛盾，键不重样，先后换了也不串。
#[test]
fn two_people_with_one_name_have_two_keys() {
    let mut book = Book::default();
    for name in ["李明", "李明#二"] {
        book.fact(1, name, Alive, "战死", "1939年");
        book.fact(5, name, Whereabouts, "茶馆", "1942年");
        book.fact(2, name, Origin, "苏州人", "");
        book.fact(6, name, Origin, "宁波人", "");
    }
    let first = book.run();
    let mut keys: Vec<&String> = first.candidates.iter().map(|one| &one.key).collect();
    keys.sort_unstable();
    keys.dedup();
    assert_eq!((keys.len(), first.candidates.len()), (4, 4));
    for seed in 1..=5 {
        let (other, ..) = shuffled(&book, &mut Dice::new(seed));
        assert_eq!(fixed(&other.run()), fixed(&first));
    }
}
