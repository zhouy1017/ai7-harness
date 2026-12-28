//! 和笨办法对照：小书里两两全比，凡是一定说不到一块儿的两处，至少有一处挂了出来；挂出来的也都真说不到一块儿。

use ai7_protocol::work::archive::{Attribute::*, Layer};
use ai7_reading::candidates::{Item, Rule, Tier};

use super::{Book, Dice};

/// 从 1930 年元旦数起，一个月都按三十一天算，只用来比先后。
type Range = (i64, i64);

/// 写成一年、一个月或者一天，和它的起止。
fn time(dice: &mut Dice) -> (String, Range) {
    let year = dice.between(1930, 1934);
    let (month, date) = (dice.between(1, 12), dice.between(1, 28));
    let day = |month: i64, date: i64| ((year - 1930) * 12 + month - 1) * 31 + date;
    match dice.below(3) {
        0 => (year.to_string(), (day(1, 1), day(12, 31))),
        1 => (
            format!("{year}-{month:02}"),
            (day(month, 1), day(month, 31)),
        ),
        _ => {
            let at = day(month, date);
            (format!("{year}-{month:02}-{date:02}"), (at, at))
        }
    }
}

fn layer(dice: &mut Dice) -> Layer {
    *dice.pick(&[
        Layer::Narration,
        Layer::Narration,
        Layer::Narration,
        Layer::Dialogue,
    ])
}

fn touch(one: Range, other: Range) -> bool {
    one.0 <= other.1 && other.0 <= one.1
}

/// 每条候选挂出来的各是哪几条、在哪一档。
fn hung(book: &Book, rule: Rule) -> Vec<(Item, Tier)> {
    let report = book.run();
    let mut all = Vec::new();
    for one in report.candidates.iter().filter(|one| one.rule == rule) {
        all.extend(one.items.iter().map(|item| (*item, one.tier)));
    }
    all
}

/// 丢了以后还在用：叙述对叙述、嘴里对叙述，该出的一条不漏，不该出的一条不出。
#[test]
fn every_lost_thing_in_use_is_found() {
    let states = [
        "怀表|失去",
        "怀表|失去",
        "怀表|在手",
        "怀表|在手",
        "怀表|失而复得",
    ];
    let (mut some, mut heard) = (0, 0);
    for seed in 1..=3_000 {
        let mut dice = Dice::new(seed);
        let mut book = Book::default();
        let mut all = Vec::new();
        for _ in 0..dice.between(2, 8) {
            let (text, range) = time(&mut dice);
            let (value, layer) = (*dice.pick(&states), layer(&mut dice));
            let chapter = dice.between(1, 9) as u32;
            let item = book.told(layer, chapter, "沈知远", Possession, value, &text);
            all.push((item, value, range, layer == Layer::Narration));
        }
        let hung = hung(&book, Rule::Thing);
        let conflict = |lost: Range, used: Range| {
            let back = |one: &&(Item, &str, Range, bool)| {
                one.3 && one.1 == "怀表|失而复得" && touch(one.2, (lost.0, used.1))
            };
            lost.1 < used.0 && !all.iter().any(|one| back(&one))
        };
        let narrated = |value: &str| {
            let same = move |one: &&(Item, &str, Range, bool)| one.3 && one.1.contains(value);
            all.iter().filter(same).map(|one| one.2).collect::<Vec<_>>()
        };
        for (item, value, range, own) in &all {
            let expected = match *value {
                "怀表|在手" => narrated("失去").iter().any(|lost| conflict(*lost, *range)),
                "怀表|失去" if !own => {
                    narrated("在手").iter().any(|used| conflict(*range, *used))
                }
                _ => false,
            };
            let tier = if *own { Tier::Narrated } else { Tier::Told };
            let found = hung.contains(&(*item, tier));
            assert_eq!(found, expected, "第{seed}本 {item:?} {:#?}", book.facts);
            *(if *own { &mut some } else { &mut heard }) += usize::from(found);
        }
    }
    assert!(some > 300 && heard > 100, "{some} {heard}");
}

/// 同一段日子里两种差事：两处叙述至少有一处挂出来；嘴里说的和同一段日子的叙述对不上就挂出来。
#[test]
fn every_pair_of_jobs_is_covered() {
    let jobs = ["学徒", "文书", "连长", "教员"];
    let (mut some, mut heard) = (0, 0);
    for seed in 1..=3_000 {
        let mut dice = Dice::new(seed);
        let mut book = Book::default();
        let mut all = Vec::new();
        for _ in 0..dice.between(2, 8) {
            let (text, range) = time(&mut dice);
            let (value, layer) = (*dice.pick(&jobs), layer(&mut dice));
            let chapter = dice.between(1, 9) as u32;
            let item = book.told(layer, chapter, "孙二", Role, value, &text);
            all.push((item, value, range, layer == Layer::Narration));
        }
        let hung = hung(&book, Rule::Identity);
        let out = |item: Item| hung.iter().any(|one| one.0 == item);
        let narrated: Vec<_> = all.iter().filter(|one| one.3).collect();
        for (nth, one) in narrated.iter().enumerate() {
            let clash =
                |other: &&&(Item, &str, Range, bool)| other.1 != one.1 && touch(other.2, one.2);
            for other in narrated[nth + 1..].iter().filter(clash) {
                assert!(out(one.0) || out(other.0), "第{seed}本 {:#?}", book.facts);
                some += 1;
            }
            if out(one.0) {
                assert!(narrated.iter().any(|other| clash(&other)), "第{seed}本");
            }
        }
        for one in all.iter().filter(|one| !one.3) {
            let near = || narrated.iter().filter(|other| touch(other.2, one.2));
            let expected = near().next().is_some() && near().all(|other| other.1 != one.1);
            assert_eq!(out(one.0), expected, "第{seed}本 {one:?} {:#?}", book.facts);
            heard += usize::from(expected);
        }
    }
    assert!(some > 1_000 && heard > 300, "{some} {heard}");
}

/// 亲属：同两个人不管从哪一头写，对不上的至少有一处挂出来；嘴里说的和叙述的反方向也比。
#[test]
fn every_pair_of_relatives_is_covered() {
    // 说的是哪一种关系、反过来是哪一种。
    let words = [
        ("父亲", 1, 2),
        ("女儿", 2, 1),
        ("叔父", 3, 4),
        ("侄女", 4, 3),
        ("舅父", 5, 6),
        ("外甥女", 6, 5),
        ("祖父", 7, 8),
        ("孙女", 8, 7),
        ("妹妹", 9, 10),
        ("哥哥", 10, 9),
    ];
    // 弟弟、妹妹反过来是哥哥或者姐姐，这里只用一男一女两个人，凑成一对。
    let mut heard = 0;
    for seed in 1..=2_000 {
        let mut dice = Dice::new(seed);
        let mut book = Book::default();
        let mut all = Vec::new();
        for _ in 0..dice.between(2, 5) {
            let (word, kind, back) = *dice.pick(&words);
            // 甲是男的，乙是女的：男的称呼都写甲。
            let male = ["父亲", "叔父", "舅父", "祖父", "哥哥"].contains(&word);
            let (one, other, seen) = if male {
                ("甲", "乙", kind)
            } else {
                ("乙", "甲", back)
            };
            let item = book.kin(dice.between(1, 9) as u32, one, other, word);
            let layer = layer(&mut dice);
            book.facts.last_mut().unwrap().layer = layer;
            all.push((item, seen, layer == Layer::Narration));
        }
        let hung = hung(&book, Rule::Kin);
        let out = |item: Item| hung.iter().any(|one| one.0 == item);
        let narrated: Vec<_> = all.iter().filter(|one| one.2).collect();
        for (nth, one) in narrated.iter().enumerate() {
            for other in &narrated[nth + 1..] {
                let covered = one.1 == other.1 || out(one.0) || out(other.0);
                assert!(covered, "第{seed}本 {:#?}", book.facts);
            }
            let alone = narrated.iter().all(|other| other.1 == one.1);
            assert!(!alone || !out(one.0), "第{seed}本 {:#?}", book.facts);
        }
        for one in all.iter().filter(|one| !one.2) {
            if !narrated.is_empty() && narrated.iter().all(|other| other.1 != one.1) {
                assert!(out(one.0), "第{seed}本 {one:?} {:#?}", book.facts);
                heard += 1;
            }
            if narrated.iter().all(|other| other.1 == one.1) {
                assert!(!out(one.0), "第{seed}本 {one:?} {:#?}", book.facts);
            }
        }
    }
    assert!(heard > 300, "{heard}");
}
