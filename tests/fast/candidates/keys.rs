//! 去重键：换了先后、加了别的事实、参照换了人，处置过的都还认得出。

use ai7_protocol::{
    ids::ParagraphId,
    work::archive::{
        Attribute::{self, *},
        Layer, Place,
    },
};
use ai7_reading::candidates::{Candidate, Item, Known, Proposal, Report, Rule, Tier};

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
        more.fact(chapter, &name, Age, &(20 + chapter * 3).to_string(), "1937");
        more.fact(
            chapter,
            &name,
            Whereabouts,
            ["汉口", "重庆"][chapter as usize % 2],
            "1938-03-05",
        );
        more.event(chapter, "开会", &["周敏", &name], "", "1941");
    }
    // 原来那几个人也多写了几处，都合得上。
    more.fact(1, "沈知远", Age, "18", "1938");
    more.fact(2, "沈知远", Age, "19", "1939");
    more.fact(1, "周敏", Age, "20", "1940");
    more.fact(1, "孙二", Role, "文书", "1941");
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
    book.fact(5, "沈知远", Age, "17", "1937");
    book.fact(6, "沈知远", Age, "18", "1938");
    book.fact(7, "沈知远", Age, "30", "1937");
    book.kin(5, "周老爷", "周敏", "父亲");
    book.kin(6, "周老爷", "周敏", "父亲");
    book.kin(7, "周老爷", "周敏", "舅父");
    book.fact(5, "孙二", Role, "文书", "1941");
    book.fact(7, "孙二", Role, "炊事班长", "1941");
    let first = book.run();
    assert_eq!(first.candidates.len(), 3);
    // 各添一条写在前头的，参照就换成它。
    let added = [
        book.fact(1, "沈知远", Birth, "1920-06", ""),
        book.kin(1, "周老爷", "周敏", "父亲"),
        book.fact(1, "孙二", Role, "学徒", "1941"),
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
    let one = book.fact(1, "沈知远", Age, "17", "1937");
    book.fact(2, "沈知远", Age, "18", "1938");
    let other = book.fact(3, "沈知远", Age, "30", "1937");
    let first = book.run();
    assert_eq!(first.candidates[0].items, [other]);
    assert!(!first.candidates[0].known);
    book.known = kept(&first);
    book.fact(4, "沈知远", Age, "31", "1938");
    book.fact(5, "沈知远", Age, "32", "1939");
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
    // 新旧都处置以后不再按待办优先，按键比较内容。
    let (mut now, mut old) = (fixed(&again), fixed(&flipped));
    now.sort();
    old.sort();
    assert_eq!(now, old);
    assert!(again.batches.is_empty());
}

/// 同一条又添了一处，键不变，但要重看。
#[test]
fn a_known_candidate_with_a_new_place_is_marked() {
    let mut book = Book::default();
    book.fact(3, "老魏", Alive, "死亡", "1939");
    book.fact(5, "老魏", Whereabouts, "茶馆", "1942");
    let first = book.run();
    book.known = kept(&first);
    let same = book.run();
    assert!(same.candidates[0].known && !same.candidates[0].changed);
    book.fact(8, "老魏", Whereabouts, "渡口", "1943");
    let more = book.run();
    assert_eq!(more.candidates.len(), 1);
    assert!(more.candidates[0].known && more.candidates[0].changed);
    assert_eq!(more.candidates[0].key, first.candidates[0].key);
}

/// 改好了就不再出，列在“没有再出的”里；又改回去，还是原来的键。
#[test]
fn a_fixed_contradiction_is_reported_gone() {
    let mut book = Book::default();
    book.fact(1, "沈知远", Age, "17", "1937");
    book.fact(2, "沈知远", Age, "18", "1938");
    book.fact(3, "沈知远", Age, "30", "1937");
    let first = book.run();
    book.known = kept(&first);
    let wrong = std::mem::replace(book.facts[2].normalized.as_mut().unwrap(), "17".into());
    let fixed = book.run();
    assert!(fixed.candidates.is_empty());
    assert_eq!(fixed.gone, [first.candidates[0].key.clone()]);
    *book.facts[2].normalized.as_mut().unwrap() = wrong;
    let back = book.run();
    assert_eq!(back.candidates[0].key, first.candidates[0].key);
    assert!(back.candidates[0].known && back.gone.is_empty());
    // 压根不是这里的键，照样说一声。
    book.known.push(Known {
        settled: true,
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
        book.fact(1, name, Alive, "死亡", "1939");
        book.fact(5, name, Whereabouts, "茶馆", "1942");
        book.fact(2, name, Origin, "籍贯|苏州", "");
        book.fact(6, name, Origin, "籍贯|宁波", "");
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

/// 在同一段里再记一条事实，占哪几个字自己定。
fn beside(
    book: &mut Book,
    item: Item,
    name: &str,
    attribute: ai7_protocol::work::archive::Attribute,
    value: &str,
    (start, end): (u32, u32),
) -> Item {
    let place = book.place_of(item);
    let number = book
        .chapters
        .iter()
        .position(|one| one.id == place.chapter)
        .unwrap() as u32
        + 1;
    let added = book.fact(number, name, attribute, value, "");
    book.facts.last_mut().unwrap().at = Some(Place {
        start,
        end,
        ..place
    });
    added
}

/// 这一条还是原来那条：键没变，处置认得出，也不用重看，没有别的说是没了。
#[track_caller]
fn still(book: &Book, first: &Report) -> Report {
    let report = book.run();
    assert_eq!(first.candidates.len(), 1);
    assert_eq!(report.candidates.len(), 1, "{:#?}", report.candidates);
    let (old, now) = (&first.candidates[0], &report.candidates[0]);
    assert_eq!((&now.key, now.known), (&old.key, true), "{now:#?}");
    assert!(!now.changed && report.gone.is_empty(), "{report:#?}");
    report
}

/// 模型提的那条，照它自己指的地方认：那句话里多记一条事实、同一处又提了一遍，键都不变。
#[test]
fn what_the_model_noticed_keeps_its_key() {
    let mut book = Book::default();
    let left = book.fact(1, "沈知远", Appearance, "左眉有疤", "");
    let right = book.fact(9, "沈知远", Appearance, "右眉有疤", "");
    book.propose(Rule::Other, &[left, right], "疤换了一边");
    let bare = {
        // 两头什么事实都没压着的。
        let mut book = book.clone();
        book.facts.clear();
        book
    };
    for mut book in [bare, book.clone()] {
        let first = book.run();
        book.known = kept(&first);
        still(&book, &first);
        // 那句话里又记了不相干的：换多少种写法都一样。
        for nth in 0..40 {
            let mut book = book.clone();
            for (end, name) in ["人甲", "人乙"].into_iter().enumerate() {
                let place = book.proposals[0].ends[end].clone();
                book.fact(1, name, Role, &format!("第{nth}号差事"), "");
                book.facts.last_mut().unwrap().at = Some(Place {
                    start: 12,
                    end: 18,
                    ..place
                });
            }
            still(&book, &first);
        }
        // 又提了一遍，圈的字多两个；换一条先看到也一样；原来那遍没了，只剩新的也一样。
        let mut again = book.proposals[0].clone();
        for end in &mut again.ends {
            (end.start, end.end) = (8, 30);
        }
        book.proposals.push(again);
        still(&book, &first);
        book.proposals.reverse();
        still(&book, &first);
        book.proposals.pop();
        let report = still(&book, &first);
        // 照这回的存下来，再算还是它。
        book.known = kept(&report);
        still(&book, &first);
    }
}

/// 模型先提、处置过，后来程序也对出同一处；反过来，程序的那条没了，模型还在提：都是同一条。
#[test]
fn from_the_model_to_the_program_and_back() {
    let mut book = Book::default();
    let one = book.fact(1, "周敏", Appearance, "圆脸", "");
    let other = book.fact(9, "周敏", Appearance, "长脸", "");
    book.propose(Rule::Other, &[one, other], "两处说得不一样");
    let first = book.run();
    book.known = kept(&first);
    let suzhou = beside(&mut book, one, "周敏", Origin, "籍贯|苏州", (14, 24));
    let ningbo = beside(&mut book, other, "周敏", Origin, "籍贯|宁波", (14, 24));
    let report = still(&book, &first);
    assert_eq!(
        (
            &report.candidates[0].items[..],
            &report.candidates[0].against[..]
        ),
        (&[ningbo][..], &[suzhou][..])
    );
    // 照程序那条存的，籍贯又重读没了：靠模型还指着的那两处认。
    let mut gone = book.clone();
    gone.known = kept(&report);
    gone.facts.truncate(2);
    still(&gone, &first);
    // 先是程序对出来的，后来说不准是不是同一个人、程序不对了，模型却提了：靠压着的事实认。
    let mut late = book.clone();
    late.known.clear();
    let proposals = std::mem::take(&mut late.proposals);
    let program = late.run();
    late.known = kept(&program);
    late.proposals = proposals;
    late.people.clear();
    still(&late, &program);
}

/// 碰着一头、或者同一段里不挨着的，是另一回事，不能把别人的处置拿走。
#[test]
fn another_spot_does_not_take_the_disposition() {
    let mut book = Book::default();
    let one = book.fact(1, "周敏", Appearance, "圆脸", "");
    let other = book.fact(9, "周敏", Appearance, "长脸", "");
    let third = book.fact(12, "周敏", Appearance, "方脸", "");
    book.propose(Rule::Other, &[one, other], "两处说得不一样");
    let first = book.run();
    book.known = kept(&first);
    let ends = |items: [Item; 2], shift: u32, book: &Book| -> Vec<Place> {
        let place = |item: Item| {
            let mut place = book.place_of(item);
            (place.start, place.end) = (place.start + shift, place.end + shift);
            place
        };
        items.map(place).to_vec()
    };
    for ends in [ends([one, third], 0, &book), ends([one, other], 40, &book)] {
        let mut book = book.clone();
        book.proposals = vec![Proposal {
            rule: Rule::Other,
            ends,
            reason: "别的地方".into(),
        }];
        let report = book.run();
        assert_eq!(report.candidates.len(), 1);
        assert!(!report.candidates[0].known, "{report:#?}");
        assert_ne!(report.candidates[0].key, first.candidates[0].key);
        assert_eq!(report.gone, [first.candidates[0].key.clone()]);
    }
}

/// 同一回丢失书里又提了一次，不管写得粗还是细、写在前还是后，还是那一条。
#[test]
fn the_same_loss_told_again_keeps_the_key() {
    for (when, again) in [
        ("1938-05-26", "1938"),
        ("1938-05-26", "1938-05-20"),
        ("1938-05-26", "1938-08"),
        ("1938", "1938-05-26"),
    ] {
        let mut book = Book::default();
        book.fact(3, "沈知远", Possession, "怀表|失去", when);
        let used = book.fact(5, "沈知远", Possession, "怀表|在手", "1939-08-14");
        let first = book.run();
        book.known = kept(&first);
        for chapter in [1, 9] {
            let mut book = book.clone();
            book.fact(chapter, "沈知远", Possession, "怀表|失去", again);
            let report = still(&book, &first);
            assert_eq!(report.candidates[0].items, [used]);
        }
    }
}

/// 同名的另一个人出了一样的矛盾，处置过的那条不换主人。
#[test]
fn a_namesake_does_not_take_the_disposition() {
    let trouble = |book: &mut Book, chapter: u32, name: &str| {
        [
            book.fact(chapter, name, Alive, "死亡", "1939"),
            book.fact(chapter, name, Whereabouts, "茶馆", "1942"),
            book.fact(chapter, name, Origin, "籍贯|苏州", ""),
            book.fact(chapter, name, Origin, "籍贯|宁波", ""),
        ]
    };
    let mut book = Book::default();
    let own = trouble(&mut book, 10, "王强");
    let first = book.run();
    assert_eq!(first.candidates.len(), 2);
    let of = |report: &Report, items: &[Item]| -> Vec<Candidate> {
        let all = report.candidates.iter().cloned();
        all.filter(|one| one.items.iter().any(|item| items.contains(item)))
            .collect()
    };
    book.known = kept(&first);
    let other = trouble(&mut book, 1, "王强#二");
    let report = book.run();
    assert_eq!(report.candidates.len(), 4);
    for old in &first.candidates {
        let now = report.candidates.iter().find(|one| one.key == old.key);
        let now = now.unwrap();
        assert_eq!(
            (&now.items, now.known, now.changed),
            (&old.items, true, false)
        );
    }
    for new in of(&report, &other) {
        assert!(!new.known && !new.changed, "{new:#?}");
    }
    assert!(report.gone.is_empty());
    // 两个人的都处置过，改好其中一个：剩下的键和处置不变，改好的那两条说是没有再出。
    book.known = kept(&report);
    for (fixed, left) in [(other, own), (own, other)] {
        let mut book = book.clone();
        for (item, value) in [(fixed[0], "在世"), (fixed[3], "籍贯|苏州")] {
            let Item::Fact(at) = item else { unreachable!() };
            book.facts[at].normalized = Some(value.into());
        }
        let after = book.run();
        assert_eq!(after.candidates.len(), 2, "{after:#?}");
        for old in of(&report, &left) {
            let now = of(&after, &old.items);
            assert_eq!(
                (&now[0].key, now[0].known, now[0].changed),
                (&old.key, true, false)
            );
        }
        let mut gone: Vec<String> = of(&report, &fixed).into_iter().map(|one| one.key).collect();
        gone.sort_unstable();
        assert_eq!(after.gone, gone);
    }
}

/// 只处置过一个人的，他那条改好了，同名的另一个人才写出一样的矛盾：是新的一条，键也不能和旧的重样。
#[test]
fn a_new_namesake_after_the_old_one_is_fixed() {
    let mut book = Book::default();
    let death = book.fact(1, "王强", Alive, "死亡", "1939");
    book.fact(2, "王强", Whereabouts, "茶馆", "1942");
    let first = book.run();
    book.known = kept(&first);
    let Item::Fact(at) = death else {
        unreachable!()
    };
    book.facts[at].normalized = Some("在世".into());
    book.fact(10, "王强#二", Alive, "死亡", "1939");
    book.fact(11, "王强#二", Whereabouts, "渡口", "1942");
    let report = book.run();
    assert_eq!(report.candidates.len(), 1);
    assert!(!report.candidates[0].known, "{report:#?}");
    assert_ne!(report.candidates[0].key, first.candidates[0].key);
    assert_eq!(report.gone, [first.candidates[0].key.clone()]);
}

/// 一句话里两种说法都有，模型圈了整句、又圈了后面一处；后面那处删了，参照也换了个说法：靠那句话里的两条事实还认得出。
#[test]
fn both_ends_in_one_sentence_are_two_ends() {
    let mut book = Book::default();
    let suzhou = book.fact(3, "周敏", Origin, "籍贯|苏州", "");
    let ningbo = beside(&mut book, suzhou, "周敏", Origin, "籍贯|宁波", (14, 24));
    let again = book.fact(5, "周敏", Origin, "籍贯|苏州", "");
    book.propose(Rule::Identity, &[suzhou, again], "籍贯两样");
    let first = book.run();
    assert_eq!(first.candidates[0].items, [ningbo]);
    book.known = kept(&first);
    book.proposals.clear();
    book.facts.pop();
    book.fact(1, "周敏", Origin, "籍贯|宁波", "");
    let report = still(&book, &first);
    assert_eq!(report.candidates[0].items, [suzhou]);
}

/// 只有一个人叫这个名字的，两处原文都重写过、一条旧的都认不出了，还是说他：键不变，要重看。
#[test]
fn both_ends_rewritten_is_still_the_same_person() {
    let mut book = Book::default();
    book.fact(1, "王强", Alive, "死亡", "1939");
    book.fact(2, "王强", Whereabouts, "茶馆", "1942");
    let first = book.run();
    book.known = kept(&first);
    book.facts[0].normalized = Some("死亡".into());
    book.facts[1].normalized = Some("渡口".into());
    let report = book.run();
    let now = &report.candidates[0];
    assert_eq!(now.key, first.candidates[0].key);
    assert!(now.known && now.changed && report.gone.is_empty());
}

/// 挂出来的那处挪到了新的段落，对照的那处没动：还是这一条，要重看。那句话里还说到别人也不碍事。
#[test]
fn the_untouched_end_is_enough_for_the_same_person() {
    let mut book = Book::default();
    let death = book.fact(1, "王强", Alive, "死亡", "1939");
    let present = book.fact(2, "王强", Whereabouts, "茶馆", "1942");
    beside(&mut book, death, "周敏", Appearance, "圆脸", (14, 24));
    book.propose(Rule::Life, &[death, present], "死了又在");
    let first = book.run();
    assert_eq!(first.candidates.len(), 1);
    book.known = kept(&first);
    book.proposals.clear();
    book.facts[1].at = Some(book.paragraph(9));
    let report = book.run();
    let now = &report.candidates[0];
    assert_eq!(now.key, first.candidates[0].key);
    assert!(now.known && now.changed && report.gone.is_empty());
}

/// 随便写的小书，好几个人同名：存一遍，再添几条、改一条，处置不换主人，没动过的那些键不变。
#[test]
fn dispositions_stay_with_their_people() {
    let names = ["王强", "王强#二", "王强#三", "李明", "李明#二"];
    let values = [
        (Alive, "死亡"),
        (Alive, "在世"),
        (Whereabouts, "茶馆"),
        (Whereabouts, "渡口"),
        (Origin, "籍贯|苏州"),
        (Origin, "籍贯|宁波"),
        (Possession, "怀表|失去"),
        (Possession, "怀表|在手"),
        (Role, "文书"),
        (Role, "连长"),
        (Age, "18"),
        (Age, "40"),
    ];
    let relations = ["父亲", "叔父", "儿子", "哥哥"];
    let times = ["", "1937", "1938-03-05", "1938-03", "1940", "1942"];
    let add = |book: &mut Book, dice: &mut Dice| {
        let (chapter, name) = (dice.between(1, 6) as u32, *dice.pick(&names));
        let other = *dice.pick(&names);
        if dice.below(5) == 0 && other != name {
            book.kin(chapter, name, other, dice.pick(&relations));
        } else {
            let (attribute, value) = *dice.pick(&values);
            book.fact(chapter, name, attribute, value, dice.pick(&times));
        }
    };
    let (mut same, mut moved, mut fresh) = (0, 0, 0);
    for seed in 1..=2_000 {
        let mut dice = Dice::new(seed);
        let mut book = Book::default();
        for _ in 0..dice.between(8, 24) {
            add(&mut book, &mut dice);
        }
        for _ in 0..dice.below(3) {
            let mut end = || Item::Fact(dice.below(book.facts.len()));
            let ends = [end(), end()];
            book.propose(Rule::Other, &ends, "说得不一样");
        }
        let first = book.run();
        book.known = kept(&first);
        let edited = (dice.below(2) == 0).then(|| dice.below(book.facts.len()));
        if let Some(at) = edited {
            let same = book.facts[at].attribute;
            let other = values.iter().filter(|one| one.0 == same);
            if let Some(other) = other
                .map(|one| one.1)
                .find(|one| *one != book.facts[at].value)
            {
                book.facts[at].normalized = Some(other.into());
            }
        }
        for _ in 0..dice.below(4) {
            add(&mut book, &mut dice);
        }
        let report = book.run();
        let people = |one: &Candidate| -> std::collections::BTreeSet<&str> {
            let at = |item: &Item| match item {
                Item::Fact(at) => *at,
                _ => unreachable!(),
            };
            let facts: Vec<usize> = one.items.iter().chain(&one.against).map(at).collect();
            let heads = facts.iter().flat_map(|at| {
                let other = book.kin.iter().find(|kin| kin.0 == *at).map(|kin| kin.1);
                [Some(book.facts[*at].mention), other]
            });
            let name = |mention| {
                let mut all = book.people.iter();
                let found = all.find(|one| one.1.values().any(|known| *known == mention));
                found.unwrap().0.as_str()
            };
            heads.flatten().map(name).collect()
        };
        let old = |key: &str| first.candidates.iter().find(|one| one.key == key);
        let mut keys: Vec<&str> = Vec::new();
        for now in &report.candidates {
            let before = old(&now.key);
            assert_eq!(now.known, before.is_some(), "第{seed}本 {now:#?}");
            keys.push(&now.key);
            let Some(before) = before else {
                fresh += 1;
                continue;
            };
            let both = [before, now].map(|one| !one.items.is_empty());
            if both == [true, true] {
                let shared = people(before).intersection(&people(now)).count();
                assert!(shared > 0, "第{seed}本 {before:#?} {now:#?}");
                assert_eq!(before.rule, now.rule, "第{seed}本 {before:#?} {now:#?}");
            }
            moved += 1;
        }
        keys.extend(report.gone.iter().map(String::as_str));
        let count = keys.len();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(count, keys.len(), "第{seed}本：键重样了");
        for before in &first.candidates {
            assert!(keys.contains(&before.key.as_str()), "第{seed}本：键不见了");
            let touched = |item: &Item| edited.map(Item::Fact) == Some(*item);
            if before.items.iter().chain(&before.against).any(touched) {
                continue;
            }
            let mut now = report.candidates.iter();
            let now = now.find(|now| {
                (now.rule, &now.items, &now.against)
                    == (before.rule, &before.items, &before.against)
                    && now.places == before.places
            });
            if let Some(now) = now {
                assert_eq!((&now.key, now.changed), (&before.key, false), "第{seed}本");
                same += 1;
            }
        }
    }
    assert!(
        same > 2_000 && moved > same && fresh > 300,
        "{same} {moved} {fresh}"
    );
}

const TOWNS: [&str; 10] = [
    "茶馆", "渡口", "汉口", "重庆", "长沙", "宜昌", "上海", "南京", "昆明", "桂林",
];

/// 同一天在两个地方，处置过了；哪一处又写了一遍、写成一件事、换一种历法，都还是那一条。
#[test]
fn the_same_place_told_again_keeps_the_key() {
    for place in TOWNS.into_iter().filter(|place| *place != "码头") {
        let mut book = Book::default();
        book.fact(5, "老魏", Whereabouts, place, "1938-03-05");
        book.fact(6, "老魏", Whereabouts, "码头", "1938-03-05");
        let first = book.run();
        assert_eq!(first.candidates.len(), 1);
        for (again, time) in [place, "码头"].into_iter().flat_map(|place| {
            let times = ["1938-03-05", "民国27-03-05"];
            times.map(|time| (place, time))
        }) {
            for chapter in 1..=9 {
                let mut book = book.clone();
                book.fact(chapter, "老魏", Whereabouts, again, time);
                let mut event = book.clone();
                event.facts.pop();
                event.event(chapter, "碰头", &["老魏", "周敏"], again, time);
                for mut book in [book, event] {
                    let fresh = book.run();
                    assert_eq!(fresh.candidates[0].key, first.candidates[0].key);
                    // 新添的那处也在候选里，不管站在哪一头。
                    assert_eq!(
                        fresh.candidates[0].items.len() + fresh.candidates[0].against.len(),
                        3
                    );
                    book.known = kept(&first);
                    let report = book.run();
                    assert_eq!(report.candidates.len(), 1, "{again} {chapter}");
                    let now = &report.candidates[0];
                    assert_eq!((&now.key, now.known), (&first.candidates[0].key, true));
                    assert!(report.gone.is_empty(), "{again} {chapter}");
                }
            }
        }
    }
}

/// 不知道是哪一天的，和嘴里说的，也认得出。
#[test]
fn the_same_place_on_an_unknown_day_keeps_the_key() {
    use ai7_protocol::work::archive::Layer;
    for place in TOWNS {
        for (date, gap) in [("", "+0天"), ("1938", "+1天"), ("1938-03-05", "+0天")] {
            for layer in [Layer::Narration, Layer::Dialogue] {
                let mut book = Book::default();
                let ferry = book.event(5, "渡江", &["周敏"], "", date);
                let one = book.fact(5, "老魏", Whereabouts, place, gap);
                let two = book.told(layer, 6, "老魏", Whereabouts, "码头", gap);
                book.after(one, ferry);
                book.after(two, ferry);
                let first = book.run();
                assert_eq!(first.candidates.len(), 1);
                book.known = kept(&first);
                // 嘴里说的那处，叙述里也写了，就换成叙述和叙述对不上，不是原来那条了。
                let narrated = layer == Layer::Narration;
                let again = [place, "码头"].into_iter().take(1 + usize::from(narrated));
                for chapter in 1..=9 {
                    for again in again.clone() {
                        let mut book = book.clone();
                        let more = book.fact(chapter, "老魏", Whereabouts, again, gap);
                        book.after(more, ferry);
                        let report = book.run();
                        let known = report.candidates.iter().filter(|one| one.known).count();
                        assert_eq!(known, 1, "{place} {again} {chapter} {report:#?}");
                        assert!(report.gone.is_empty(), "{place} {again} {chapter}");
                        // 对照的那处多写了一遍，不算换了参照。
                        let old = report.candidates.iter().find(|one| one.known).unwrap();
                        let new = old.items.contains(&more);
                        assert_eq!(old.changed, new, "{place} {again} {chapter}");
                    }
                }
            }
        }
    }
}

/// 处置过的是时间先后对不上；改了一处以后变成了生死、岁数对不上，那是另一条，不能说已经处置过。
#[test]
fn another_rule_does_not_take_the_disposition() {
    let change = |book: &mut Book, at: usize, date: &str| {
        let time = &mut book.facts[at].time;
        *time = super::written(date);
    };
    let check = |mut book: Book, at: usize, date: &str, rule: Rule| {
        let first = book.run();
        let old = &first.candidates;
        assert_eq!((old.len(), old[0].rule), (1, Rule::Order), "{first:#?}");
        book.known = kept(&first);
        change(&mut book, at, date);
        let report = book.run();
        let now = &report.candidates;
        assert_eq!((now.len(), now[0].rule), (1, rule), "{report:#?}");
        assert!(!now[0].known && !now[0].changed, "{:#?}", now[0]);
        assert_ne!(now[0].key, old[0].key);
        assert_eq!(report.gone, [old[0].key.clone()]);
        // 换成模型提的，说的是同样两处，还是认得出：它不照规则提。
        let ends = [now[0].items[0], now[0].against[0]];
        book.people.clear();
        book.known = kept(&first);
        book.propose(Rule::Other, &ends, "说不到一块儿");
        let lone = &book.run().candidates;
        assert_eq!((lone.len(), lone[0].known), (1, true));
        assert_eq!(lone[0].key, old[0].key);
    };
    let mut book = Book::default();
    let death = book.fact(3, "老魏", Alive, "死亡", "1940");
    let later = book.fact(5, "老魏", Whereabouts, "长沙", "+3天");
    book.after(later, death);
    book.also_on(later, "1939-03-05");
    check(book, 0, "1939-03-02", Rule::Life);
    let mut book = Book::default();
    let young = book.fact(3, "沈知远", Age, "17", "1930");
    let grown = book.fact(5, "沈知远", Age, "25", "+1天..+4天");
    book.after(grown, young);
    book.also_on(grown, "1938-03-05");
    check(book, 0, "1938-03-04", Rule::Age);
    let mut book = Book::default();
    let lost = book.fact(3, "沈知远", Possession, "怀表|失去", "1940");
    let used = book.fact(5, "沈知远", Possession, "怀表|在手", "+4天");
    book.after(used, lost);
    book.also_on(used, "1939-03-05");
    check(book, 0, "1939-03-02", Rule::Thing);
}

/// 一处接不上的，又添了一处和它也接不上：原来那一头还算在里面，处置不丢。
#[test]
fn a_second_contradiction_does_not_push_the_first_out() {
    let check = |mut book: Book, more: &dyn Fn(&mut Book), why: &str| {
        let first = book.run();
        assert_eq!(first.candidates.len(), 1, "{why} {first:#?}");
        book.known = kept(&first);
        more(&mut book);
        let report = book.run();
        assert!(report.gone.is_empty(), "{why} {report:#?}");
        let now = report.candidates.iter().find(|one| one.known);
        let now = now.unwrap_or_else(|| panic!("{why} {report:#?}"));
        assert_eq!(now.key, first.candidates[0].key, "{why}");
    };
    for relative in ["哥哥", "父亲", "弟弟", "舅父"] {
        for times in 1..=3 {
            for chapter in 1..=9 {
                let mut book = Book::default();
                book.kin(5, "周敏", "阿兰", "姐姐");
                book.fact(6, "周敏", Address, "男|不明", "");
                let more = |book: &mut Book| {
                    for _ in 0..times {
                        book.kin(chapter, "周敏", "阿兰", relative);
                    }
                };
                check(book, &more, &format!("{relative} {times} {chapter}"));
            }
        }
    }
    for (more, date) in [("左腿|失去", "1938"), ("右腿|伤病", "1937-03")] {
        for chapter in 1..=9 {
            let mut book = Book::default();
            book.fact(5, "赵团长", Health, "左腿|失去", "1937-06");
            book.fact(6, "赵团长", Health, "左腿|完好", "1940");
            let add = |book: &mut Book| {
                book.fact(chapter, "赵团长", Health, more, date);
            };
            check(book, &add, &format!("{more} {chapter}"));
        }
    }
    // 两样都添上。
    let mut book = Book::default();
    book.fact(5, "赵团长", Health, "左腿|失去", "1937-06");
    book.fact(6, "赵团长", Health, "左腿|完好", "1940");
    let add = |book: &mut Book| {
        book.fact(1, "赵团长", Health, "左腿|失去", "1938");
        book.fact(2, "赵团长", Health, "右腿|伤病", "1937-03");
    };
    check(book, &add, "两样");
}

/// 处置过一条以后，同一处又撞上了另一回事：不能当成已经看过。同一回事又写一遍的，不用重看。
#[test]
fn another_contradiction_on_the_same_end_is_marked() {
    type More = Box<dyn Fn(&mut Book, u32)>;
    let check = |book: &Book, more: &More, marked: bool, why: &str| {
        let first = book.run();
        let old: Vec<&str> = first.candidates.iter().map(|one| &one.key[..]).collect();
        assert!(!old.is_empty(), "{why}");
        for chapter in 1..=9 {
            let mut book = book.clone();
            book.known = kept(&first);
            more(&mut book, chapter);
            let report = book.run();
            assert!(report.gone.is_empty(), "{why} {report:#?}");
            // 要么另出一条新的，要么原来那条标出要重看。
            let all = report.candidates.iter();
            let seen = all.clone().filter(|one| !one.known || one.changed).count();
            assert_eq!(seen > 0, marked, "{why} {chapter} {:#?}", report.candidates);
            for key in &old {
                assert!(all.clone().any(|one| one.key == *key && one.known), "{why}");
            }
        }
    };
    let fact = |name: &'static str, attribute: Attribute, value: &'static str, time| -> More {
        Box::new(move |book, chapter| {
            book.fact(chapter, name, attribute, value, time);
        })
    };
    let kin = |value: &'static str| -> More {
        Box::new(move |book, chapter| {
            book.kin(chapter, "周敏", "老魏", value);
        })
    };
    // 哪一次死。
    let mut life = Book::default();
    life.fact(3, "老魏", Alive, "死亡", "1938");
    life.event(5, "老魏和周敏一起喝茶", &["老魏", "周敏"], "", "1940");
    // 哪一条腿。
    let mut legs = Book::default();
    legs.fact(3, "老魏", Health, "左腿|失去", "1937");
    legs.fact(5, "老魏", Health, "左腿|完好", "1940");
    legs.fact(5, "老魏", Health, "右腿|完好", "1940");
    // 谁在哪里。
    let mut place = Book::default();
    place.fact(3, "老魏", Whereabouts, "码头", "1938-03-05");
    let both = ["老魏", "周敏"];
    place.event(5, "老魏和周敏碰头", &both, "茶馆", "1938-03-05");
    // 哪一种关系。
    let mut family = Book::default();
    family.kin(3, "周敏", "老魏", "儿子");
    family.fact(5, "周敏", Address, "女|不明", "");
    for (book, more, marked) in [
        (&life, fact("周敏", Alive, "死亡", "1939"), true),
        (&life, fact("老魏", Alive, "死亡", "1938"), false),
        (&life, fact("老魏", Alive, "死亡", "1938-03"), false),
        (&legs, fact("老魏", Health, "右腿|失去", "1938"), true),
        (&legs, fact("老魏", Health, "左腿|失去", "1937"), false),
        (&legs, fact("老魏", Health, "左腿|失去", "1937-06"), false),
        (
            &place,
            fact("周敏", Whereabouts, "医院", "1938-03-05"),
            true,
        ),
        (
            &place,
            fact("老魏", Whereabouts, "码头", "1938-03-05"),
            false,
        ),
        (&family, kin("妻子"), true),
        (&family, kin("儿子"), false),
    ] {
        let why = format!("{:?}", {
            let mut book = Book::default();
            more(&mut book, 1);
            (
                book.facts[0].subject.clone(),
                book.facts[0].value.clone(),
                book.facts[0].time.text.clone(),
            )
        });
        check(book, &more, marked, &why);
    }
}

/// 随便写的小书，处置过以后又写一条，有时是原样再写一遍，有时是别的：
/// 原来那条标出要重看的，一定多了没见过的说法；没标的，一定没有多出另一回接不上。
#[test]
fn only_what_was_not_there_before_is_marked() {
    let names = ["老魏", "周敏"];
    let values = [
        (Alive, "死亡"),
        (Alive, "死亡"),
        (Whereabouts, "茶馆"),
        (Whereabouts, "渡口"),
        (Possession, "怀表|失去"),
        (Possession, "怀表|在手"),
        (Health, "左腿|失去"),
        (Health, "右腿|失去"),
        (Health, "左腿|完好"),
        (Address, "女|不明"),
        (Address, "男|不明"),
        (Role, "文书"),
        (Role, "连长"),
        (Role, "营长|新任"),
    ];
    let relations = ["父亲", "叔父", "儿子", "哥哥", "妻子"];
    let times = ["1937", "1938-03-05", "1938-03-05", "1940", "+3天", "+0天"];
    let add = |book: &mut Book, dice: &mut Dice| {
        let chapter = dice.between(1, 9) as u32;
        let (name, other) = (*dice.pick(&names), *dice.pick(&names));
        let time = *dice.pick(&times);
        let (attribute, value) = *dice.pick(&values);
        let item = match dice.below(7) {
            0 if other != name => {
                let relation = dice.pick(&relations);
                return book.kin(chapter, name, other, relation);
            }
            1 | 2 => {
                let who = if other == name {
                    vec![name]
                } else {
                    vec![name, other]
                };
                book.event(chapter, "碰头", &who, "码头", time)
            }
            3 => book.told(Layer::Dialogue, chapter, name, attribute, value, time),
            _ => book.fact(chapter, name, attribute, value, time),
        };
        if ["+3天", "+0天"].contains(&time) && !book.events.is_empty() {
            let from = Item::Event(dice.below(book.events.len()));
            if from != item {
                book.after(item, from);
            }
        }
        item
    };
    // 哪几个人、说的是什么。
    let said = |book: &Book, item: &Item| match *item {
        Item::Fact(at) => {
            let fact = &book.facts[at];
            (
                fact.subject.clone(),
                format!("{:?}|{:?}", fact.layer, fact.normalized),
            )
        }
        Item::Event(at) => (String::new(), book.events[at].place.clone().unwrap()),
        Item::Proposal(_) => unreachable!(),
    };
    let (mut marked, mut quiet) = (0, 0);
    for seed in 1..=2_000 {
        let mut dice = Dice::new(seed);
        let mut book = Book::default();
        for _ in 0..dice.between(4, 14) {
            add(&mut book, &mut dice);
        }
        let first = book.run();
        book.known = kept(&first);
        if dice.below(2) == 0 && !book.facts.is_empty() {
            let at = dice.below(book.facts.len());
            let old = book.facts[at].clone();
            let time = old.time.text.unwrap_or_default();
            let chapter = *dice.pick(&[1, 5, 10]);
            let new = book.told(
                old.layer,
                chapter,
                &old.subject,
                old.attribute,
                &old.value,
                &time,
            );
            let from = book
                .since
                .iter()
                .find(|one| one.0 == Item::Fact(at))
                .map(|one| one.1);
            book.since.extend(from.map(|from| (new, from)));
            let other = book.kin.iter().find(|one| one.0 == at).map(|one| one.1);
            let copy = book.facts.len() - 1;
            book.kin.extend(other.map(|other| (copy, other)));
        } else {
            add(&mut book, &mut dice);
        }
        let report = book.run();
        for now in report.candidates.iter().filter(|one| one.known) {
            let old = first.candidates.iter().find(|one| one.key == now.key);
            let old = old.unwrap();
            let before = |item: &Item| old.items.contains(item) || old.against.contains(item);
            if !now.items.iter().all(before) {
                assert!(now.changed);
                continue;
            }
            let all: Vec<_> = old.items.iter().chain(&old.against).collect();
            let all: Vec<_> = all.into_iter().map(|item| said(&book, item)).collect();
            let fresh = now
                .against
                .iter()
                .any(|item| !all.contains(&said(&book, item)));
            let why = || {
                format!(
                    "第{seed}本 {old:#?} {now:#?} {:#?} {:#?}",
                    book.facts, book.events
                )
            };
            if now.changed {
                assert!(fresh, "{}", why());
                marked += 1;
            } else {
                // 嘴里说的死，对照的是后来还在的地方，换一处还是那一回。
                let same = now.rule == Rule::Kin || now.tier == Tier::Told;
                assert!(same || !fresh, "{}", why());
                quiet += 1;
            }
        }
    }
    assert!(marked > 0 && quiet > 1_000, "{marked} {quiet}");
}
