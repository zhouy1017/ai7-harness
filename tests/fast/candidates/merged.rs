//! 模型读稿时提的并进来；排先后、分批、看数目对不对劲。

use ai7_protocol::work::archive::{Attribute::*, Layer};
use ai7_reading::candidates::{Alarm, Item, Reason, Report, Rule, Tier};

use super::{Book, kept, unchecked};

/// 一个人前后说了两个岁数。
fn quarrel() -> (Book, Item, Item) {
    let mut book = Book::default();
    let one = book.fact(1, "沈知远", Age, "17", "1937");
    book.fact(2, "沈知远", Age, "18", "1938");
    let other = book.fact(3, "沈知远", Age, "30", "1937");
    (book, one, other)
}

#[test]
fn the_same_spot_from_both_sides_is_one_candidate() {
    let (mut book, one, other) = quarrel();
    let alone = book.run();
    book.propose(Rule::Age, &[one, other], "第一章十七，第三章三十");
    book.propose(Rule::Other, &[other, Item::Fact(1)], "岁数怪怪的");
    let report = book.run();
    assert_eq!(report.candidates.len(), 1);
    let both = &report.candidates[0];
    assert_eq!(
        (&both.items[..], &both.proposals[..]),
        (&[other][..], &[0, 1][..]),
        "两路来源都记着"
    );
    assert_eq!(both.key, alone.candidates[0].key, "模型提不提，键都一样");
    // 模型说的那一处没有丢：程序拿来对照的是另一条，它指的也带上。
    for item in [one, Item::Fact(1), other] {
        assert!(both.places.contains(&book.place_of(item)));
    }
}

/// 只碰着一头的是另一回事；同一段里不挨着的字也是。
#[test]
fn sharing_one_end_is_not_the_same_spot() {
    let (mut book, _, other) = quarrel();
    let scar = book.fact(8, "沈知远", Appearance, "右眉有疤", "");
    book.propose(Rule::Age, &[other, scar], "说不清");
    let (one, two) = (book.place_of(Item::Fact(0)), book.place_of(other));
    book.propose(Rule::Age, &[other, Item::Fact(0)], "别处");
    for (end, place) in book.proposals[1].ends.iter_mut().zip([two, one]) {
        *end = place;
        (end.start, end.end) = (60, 80);
    }
    let report = book.run();
    assert_eq!(report.candidates.len(), 3);
    assert_eq!(
        report
            .candidates
            .iter()
            .filter(|one| one.items.is_empty())
            .count(),
        2
    );
}

#[test]
fn what_only_the_model_noticed_is_kept_once() {
    let mut book = Book::default();
    let left = book.fact(1, "沈知远", Appearance, "左眉有疤", "");
    let right = book.fact(9, "沈知远", Appearance, "右眉有疤", "");
    book.propose(Rule::Other, &[left, right], "疤换了一边");
    book.propose(Rule::Other, &[right, left], "左眉和右眉");
    book.propose(Rule::Other, &[left, left], "只有一处");
    book.propose(Rule::Place, &[right], "只给了一头");
    let report = book.run();
    assert_eq!(report.candidates.len(), 1);
    let one = &report.candidates[0];
    assert_eq!(
        (one.rule, one.tier, one.items.len(), one.places.len()),
        (Rule::Other, Tier::Narrated, 0, 2)
    );
    let mut proposals = one.proposals.clone();
    proposals.sort_unstable();
    assert_eq!(proposals, [0, 1]);
    assert!(["疤换了一边", "左眉和右眉"].contains(&one.note.as_str()));
    assert_eq!(
        unchecked(&report, Rule::Other, Reason::OneEnd),
        [Item::Proposal(2)]
    );
    assert_eq!(
        unchecked(&report, Rule::Place, Reason::OneEnd),
        [Item::Proposal(3)]
    );
    // 处置过的，换个先后、换句话再提，还认得出。
    let key = one.key.clone();
    book.known = kept(&report);
    book.proposals.reverse();
    book.proposals[3].reason = "眉毛上的疤".into();
    let again = book.run();
    assert_eq!(
        (
            &again.candidates[0].key,
            again.candidates[0].known,
            again.candidates[0].changed
        ),
        (&key, true, false)
    );
}

/// 叙述对叙述的在前，两路都提的更前，规则拿不准的靠后，嘴里说的最后。
#[test]
fn what_to_check_first() {
    let (mut book, ..) = quarrel();
    let lie = book.told(Layer::Dialogue, 1, "周敏", Origin, "籍贯|宁波", "");
    book.fact(1, "周敏", Origin, "籍贯|苏州", "");
    let clerk = book.fact(1, "孙二", Role, "文书", "");
    let cook = book.fact(2, "孙二", Role, "炊事班长", "");
    let death = book.fact(20, "老魏", Alive, "死亡", "1939");
    let back = book.fact(21, "老魏", Whereabouts, "茶馆", "1942");
    let lost = book.fact(25, "周敏", Possession, "怀表|失去", "1937");
    let used = book.fact(26, "周敏", Possession, "怀表|在手", "1942");
    book.propose(Rule::Thing, &[lost, used], "怀表丢过了");
    let report = book.run();
    let order: Vec<Item> = report.candidates.iter().map(|one| one.items[0]).collect();
    assert_eq!(order, [used, back, Item::Fact(2), cook, lie]);
    let _ = (clerk, death);
}

fn crowd(count: u32, value: impl Fn(u32) -> &'static str) -> Book {
    let mut book = Book::default();
    for at in 0..count {
        let name = format!("路人{at}");
        book.fact(1 + at % 30, &name, Origin, "籍贯|苏州", "");
        book.fact(1 + (at + 7) % 30, &name, Origin, value(at), "");
    }
    book
}

/// 一批至多十条，字数也有顶；一条自己就超过的单独一批。接起来一条不少。
#[test]
fn batches_cover_everything_in_order() {
    let whole = |report: &Report| {
        let mut next = 0;
        for batch in &report.batches {
            assert_eq!(batch.start, next);
            assert!(!batch.is_empty() && batch.len() <= 10);
            next = batch.end;
        }
        assert_eq!(next, report.candidates.len());
        report
            .batches
            .iter()
            .map(|batch| batch.len())
            .collect::<Vec<_>>()
    };
    let mut book = crowd(25, |_| "籍贯|宁波");
    book.fill(2_000);
    assert_eq!(whole(&book.run()), [10, 10, 5]);
    // 每段一千字，每处带上前后几段，一条就有八千字以上，两条放不进一批。
    for chapter in &mut book.chapters {
        chapter.paragraphs.iter_mut().for_each(|one| one.1 = 1_000);
    }
    let sizes = whole(&book.run());
    assert!(
        sizes.len() > 15 && sizes.iter().all(|size| *size <= 2),
        "{sizes:?}"
    );
    for chapter in &mut book.chapters {
        chapter.paragraphs.iter_mut().for_each(|one| one.1 = 50_000);
    }
    assert_eq!(whole(&book.run()), [1; 25]);
    assert!(whole(&Book::default().run()).is_empty());
}

/// 一条规则占了一半以上、总数超过预计三倍，各标出来；候选一条不少。
#[test]
fn a_flood_says_to_look_at_normalizing_first() {
    // 十万字预计十条，三倍是三十条。
    let sized = |count: u32| {
        let mut book = crowd(count, |_| "籍贯|宁波");
        book.paragraph(30);
        book.fill(3_400);
        let chars: usize = book
            .chapters
            .iter()
            .flat_map(|one| &one.paragraphs)
            .map(|one| one.1)
            .sum();
        assert_eq!(chars, 102_000);
        book.run()
    };
    let half = |count: usize| Alarm::OneRule {
        rule: Rule::Identity,
        count,
        total: count,
    };
    let report = sized(30);
    assert_eq!(
        (report.candidates.len(), &report.alarms[..]),
        (30, &[half(30)][..])
    );
    let report = sized(31);
    assert_eq!(report.candidates.len(), 31);
    assert_eq!(
        report.alarms,
        [
            half(31),
            Alarm::TooMany {
                total: 31,
                expected: 10
            }
        ]
    );
    // 只有几条的时候，占了一半说明不了什么。
    assert!(sized(9).alarms.is_empty());
    // 正好一半也标；不到一半的不标。
    let mixed = |origins: u32, others: u32| {
        let mut book = crowd(origins, |_| "籍贯|宁波");
        for at in 0..others {
            let name = format!("别人{at}");
            let place = if at % 2 == 0 { "汉口" } else { "重庆" };
            if at % 2 == 0 {
                book.fact(1, &name, Whereabouts, place, "1938-03-05");
                book.fact(2, &name, Whereabouts, "长沙", "1938-03-05");
            } else {
                book.fact(1, &name, Alive, "死亡", "1938-03-05");
                book.fact(2, &name, Whereabouts, place, "1940-03-05");
            }
        }
        book.fill(5_000);
        let report = book.run();
        assert_eq!(report.candidates.len() as u32, origins + others);
        report.alarms
    };
    assert_eq!(
        mixed(6, 6),
        [Alarm::OneRule {
            rule: Rule::Identity,
            count: 6,
            total: 12
        }]
    );
    assert!(mixed(6, 8).is_empty());
}

#[test]
fn settled_and_pending_are_batched_separately() {
    let mut book = crowd(2, |_| "籍贯|宁波");
    book.known = super::kept(&book.run());
    book.known[0].settled = false;
    let report = book.run();
    assert_eq!(report.candidates[0].key, book.known[0].key);
    assert!(
        report
            .candidates
            .iter()
            .all(|one| one.known && !one.changed)
    );
    assert_eq!(report.batches.len(), 1);
    assert_eq!(report.batches[0], 0..1);
}
