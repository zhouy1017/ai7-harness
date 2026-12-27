//! 每条规则各试：该出的出，不该出的不出，不能查的说明为什么。

use ai7_protocol::work::archive::{
    AgeBasis,
    Attribute::{self, *},
    Layer,
};
use ai7_reading::candidates::{Item, Kept, Reason, Report, Rule, Tier};

use super::{Book, unchecked};

/// 这条规则出的各是哪几条、对着哪几条。
fn found(report: &Report, rule: Rule) -> Vec<(Tier, Vec<Item>, Vec<Item>)> {
    let same = report.candidates.iter().filter(|one| one.rule == rule);
    same.map(|one| (one.tier, one.items.clone(), one.against.clone()))
        .collect()
}

/// 只该出这一条：叙述对叙述，挂的是 `items`，对照的是 `against`。
#[track_caller]
fn only(book: &Book, rule: Rule, items: &[Item], against: &[Item]) -> Report {
    let report = book.run();
    let expected = (Tier::Narrated, items.to_vec(), against.to_vec());
    assert_eq!(found(&report, rule), [expected], "{:#?}", report.candidates);
    assert_eq!(report.candidates.len(), 1, "{:#?}", report.candidates);
    report
}

#[track_caller]
fn nothing(book: &Book) -> Report {
    let report = book.run();
    assert!(report.candidates.is_empty(), "{:#?}", report.candidates);
    report
}

// ---- 年龄 ----

/// 1920 年生的人，1937 年说是几岁才对得上：周岁、虚岁、没写明的，宽窄不一样。
#[test]
fn full_nominal_and_unknown_ages_have_their_own_widths() {
    let clash = |age: i64, basis: AgeBasis, words: &str| {
        let mut book = Book::default();
        book.fact(1, "周敏", Birth, "1920年6月", "");
        book.fact(1, "周敏", Birth, "民国九年", "");
        book.fact(2, "周敏", Age, &format!("{words}{age}岁"), "1937年7月7日");
        book.facts[2].age_basis = basis;
        !book.run().candidates.is_empty()
    };
    let fits = |basis, words| {
        (10..25)
            .filter(|&age| !clash(age, basis, words))
            .collect::<Vec<_>>()
    };
    assert_eq!(fits(AgeBasis::Full, ""), [16, 17]);
    assert_eq!(fits(AgeBasis::Nominal, ""), [18]);
    assert_eq!(fits(AgeBasis::Unknown, ""), [16, 17, 18]);
    // 原话写明的，比没标的作准；两边说得不一样，两样都算。
    assert_eq!(fits(AgeBasis::Unknown, "虚岁"), [18]);
    assert_eq!(fits(AgeBasis::Full, "虚岁"), [16, 17, 18]);
}

/// 农历正月以前按头一年算虚岁。
#[test]
fn nominal_age_goes_up_at_the_lunar_new_year() {
    let clash = |age: &str, time: &str| {
        let mut book = Book::default();
        book.fact(1, "周敏", Birth, "1920年6月", "");
        book.fact(1, "周敏", Birth, "1920年6月", "");
        book.fact(2, "周敏", Age, age, time);
        !book.run().candidates.is_empty()
    };
    assert!(!clash("虚岁十八", "1938年1月20日"), "还没过年，还是十八");
    assert!(clash("虚岁十九", "1938年1月20日"));
    assert!(!clash("虚岁十九", "1938年2月1日"), "过了年长一岁");
    assert!(clash("虚岁十八", "1938年2月1日"));
}

#[test]
fn rough_ages_are_never_taken_as_exact() {
    let clash = |value: &str, normalized: Option<&str>| {
        let mut book = Book::default();
        book.fact(1, "周老爷", Birth, "1890年", "");
        book.fact(1, "周老爷", Birth, "1890年", "");
        book.fact(2, "周老爷", Age, value, "1937年");
        book.facts[2].normalized = normalized.map(Into::into);
        let report = book.run();
        (
            !report.candidates.is_empty(),
            !unchecked(&report, Rule::Age, Reason::Mismatch).is_empty(),
        )
    };
    for value in [
        "年近半百",
        "半百",
        "约五十岁",
        "四十多岁",
        "近五十",
        "五十上下",
        "四十六七岁",
    ] {
        assert_eq!(clash(value, None), (false, false), "{value}");
    }
    for value in ["五十岁", "四十出头", "年过半百", "花甲之年", "三十多岁"] {
        assert_eq!(clash(value, None), (true, false), "{value}");
    }
    // 归一时把约数写成了确数，仍然照约数放宽；和原话差得远的先查归一，不出候选。
    assert_eq!(clash("看上去跟他父亲差不多大", Some("50")), (false, false));
    assert_eq!(clash("五十上下", Some("50")), (false, false));
    assert_eq!(clash("四十七岁", Some("74")), (false, true));
}

/// 写在最前面的那条也可能是错的：参照是合得上的最多的那一年，不是最早写的。
#[test]
fn the_reference_is_where_most_agree() {
    let mut book = Book::default();
    let first = book.fact(1, "沈知远", Age, "二十五岁", "1937年");
    for (chapter, age, year) in [
        (2, "十八岁", "1938年"),
        (3, "十九岁", "1939年"),
        (4, "二十二岁", "1942年"),
    ] {
        book.fact(chapter, "沈知远", Age, age, year);
    }
    let last = book.fact(9, "沈知远", Age, "二十岁", "1950年");
    let report = book.run();
    let hung: Vec<Vec<Item>> = found(&report, Rule::Age)
        .into_iter()
        .map(|one| one.1)
        .collect();
    assert_eq!(hung, [vec![first], vec![last]]);
    for one in &report.candidates {
        assert!(one.note.contains("不表示它对") && one.against.len() == 1);
        assert_eq!(
            one.places,
            [&one.items[..], &one.against]
                .concat()
                .iter()
                .map(|at| book.place_of(*at))
                .collect::<Vec<_>>()
        );
    }
}

/// 整本书都没写过哪一年，只说过了十年，也对得出。
#[test]
fn ages_on_a_timeline_without_any_date() {
    let mut book = Book::default();
    let arrive = book.event(1, "沈知远进了城", &["沈知远"], "", "");
    let young = book.fact(1, "沈知远", Age, "十七岁", "当天");
    book.after(young, arrive);
    let grown = book.fact(5, "沈知远", Age, "二十七岁", "十年后");
    book.after(grown, arrive);
    nothing(&book);
    let wrong = book.fact(8, "沈知远", Age, "十八岁", "二十年后");
    book.after(wrong, arrive);
    let report = book.run();
    assert_eq!(found(&report, Rule::Age).len(), 1);
    assert_eq!(report.candidates[0].items, [wrong]);
}

#[test]
fn ages_that_cannot_be_checked_say_why() {
    let mut book = Book::default();
    book.fact(1, "沈知远", Age, "十七岁", "1937年");
    let no_time = book.fact(2, "沈知远", Age, "四十岁", "");
    let stem = book.fact(2, "沈知远", Age, "四十岁", "甲午年");
    let unread = book.fact(2, "沈知远", Age, "四十岁", "打仗那阵");
    let no_anchor = book.fact(2, "沈知远", Age, "四十岁", "三年后");
    let no_age = book.fact(2, "沈知远", Age, "正当年", "1937年");
    let report = nothing(&book);
    for (reason, item) in [
        (Reason::NoTime, no_time),
        (Reason::Uncertain, stem),
        (Reason::Unread, unread),
        (Reason::NoAnchor, no_anchor),
        (Reason::Value, no_age),
    ] {
        assert_eq!(unchecked(&report, Rule::Age, reason), [item], "{reason:?}");
    }
}

/// 更正以前的旧说法不出；更正以后又写回去的照出。
#[test]
fn a_correction_settles_what_came_before_it() {
    let mut book = Book::default();
    book.fact(1, "小满", Age, "十五岁", "1937年");
    book.fact(2, "小满", Age, "十五岁", "1937年");
    book.fact(3, "小满", Age, "其实十二岁，先前记错了", "1937年");
    nothing(&book);
    let relapse = book.fact(9, "小满", Age, "十六岁", "1938年");
    let report = book.run();
    assert_eq!(report.candidates.len(), 1);
    assert_eq!(report.candidates[0].items, [relapse]);
}

// ---- 日期先后 ----

#[test]
fn a_loop_carries_every_statement_on_it() {
    let mut book = Book::default();
    let start = book.event(1, "启程", &["沈知远"], "", "1937年7月7日");
    let river = book.event(2, "过江", &["沈知远"], "", "三天后");
    book.after(river, start);
    let village = book.event(3, "进村", &["沈知远"], "", "第二天");
    book.after(village, river);
    let city = book.event(4, "到汉口", &["沈知远"], "", "1937年7月12日");
    book.after(city, village);
    nothing(&book);
    // 到汉口那一条既写着日子，又写着是进村的第二天。
    book.events[3].time.text = Some("次日".into());
    book.dated(city, "1937-07-12");
    nothing(&book);
    book.dated(city, "1937-08-30");
    let aside = book.event(5, "买船票", &["沈知远"], "", "三天后");
    book.after(aside, start);
    let report = book.run();
    let all = found(&report, Rule::Order);
    assert_eq!((all.len(), report.candidates.len()), (1, 1), "一个环一条");
    let mut on: Vec<Item> = [&all[0].1[..], &all[0].2].concat();
    on.sort_unstable();
    assert_eq!(
        on,
        [start, river, village, city],
        "环上的都带着，不在环上的不带"
    );
    assert_eq!(report.candidates[0].places.len(), 4);
    for said in ["三天后", "第二天", "次日"] {
        assert!(report.candidates[0].note.contains(said));
    }
}

/// 算起的那一头自己没写日子，也在环上，照样带着。
#[test]
fn an_undated_anchor_is_on_the_loop_too() {
    let mut book = Book::default();
    let start = book.event(1, "启程", &["沈知远"], "", "");
    let one = book.event(2, "过江", &["沈知远"], "", "三天后");
    let other = book.event(3, "进城", &["沈知远"], "", "十天后");
    book.after(one, start);
    book.after(other, start);
    book.dated(one, "1937-07-10");
    book.dated(other, "1937-07-17");
    nothing(&book);
    book.dated(other, "1937-09-01");
    let report = book.run();
    assert_eq!(report.candidates.len(), 1);
    for item in [start, one, other] {
        assert!(report.candidates[0].places.contains(&book.place_of(item)));
    }
}

/// 去掉一条再找：同一串里还有别的说不通的，也要找出来。
#[test]
fn a_second_loop_is_found_after_the_first() {
    let mut book = Book::default();
    let start = book.event(1, "启程", &["沈知远"], "", "1937年7月7日");
    let one = book.event(2, "过江", &["沈知远"], "", "三天后");
    book.after(one, start);
    book.dated(one, "1937-09-01");
    let other = book.event(3, "失火", &["掌柜"], "", "两个月后");
    book.after(other, start);
    book.dated(other, "1937-07-20");
    let fine = book.event(4, "开学", &["掌柜"], "", "第二天");
    book.after(fine, other);
    book.dated(fine, "1937-07-21");
    let report = book.run();
    assert_eq!(found(&report, Rule::Order).len(), 2);
    assert!(report.unfinished.is_empty());
    let hung: Vec<&Item> = report
        .candidates
        .iter()
        .flat_map(|one| &one.items)
        .collect();
    assert!(!hung.contains(&&fine));
    // 两处各在一条里，都带着算起的那一头。
    for wrong in [one, other] {
        let with = |item: Item| book.place_of(item);
        let holds = report
            .candidates
            .iter()
            .filter(|one| one.places.contains(&with(wrong)) && one.places.contains(&with(start)));
        assert_eq!(holds.count(), 1);
    }
}

/// 同一串里说不通的太多，找到顶就停，并说明还没找完。
#[test]
fn too_many_loops_are_admitted() {
    let tangled = |count: u32| {
        let mut book = Book::default();
        let start = book.event(1, "启程", &["沈知远"], "", "1937年7月7日");
        for chapter in 2..2 + count {
            let one = book.event(
                chapter,
                &format!("第{chapter}件事"),
                &["沈知远"],
                "",
                "三天后",
            );
            book.after(one, start);
            book.dated(one, "1938-01-01");
        }
        book.run()
    };
    let report = tangled(20);
    assert_eq!((report.candidates.len(), report.unfinished.len()), (20, 0));
    let report = tangled(21);
    assert_eq!(
        (report.candidates.len(), &report.unfinished[..]),
        (20, &[Rule::Order][..])
    );
}

/// 一头一条写着日子，后面的都是从它算起的“三天后”，一共 `count` 条。
fn all_from_one(count: u32, what: Attribute, first: (&str, &str), rest: &str) -> Book {
    let mut book = Book::default();
    let start = book.fact(1, "沈知远", what, first.0, first.1);
    for at in 1..count {
        let one = book.fact(1 + at % 50, "沈知远", what, rest, "三天后");
        book.after(one, start);
    }
    book
}

/// 牵着“三天后”的要两两比，太多了只比前面一些，并说明没比完；刚好没到顶的不说。
#[test]
fn too_many_to_compare_are_admitted() {
    for (what, rule, first, rest) in [
        (Age, Rule::Age, ("十七岁", "1937年"), "十七岁"),
        (Possession, Rule::Thing, ("怀表丢了", "1937年"), "掏出怀表"),
        (Role, Rule::Identity, ("文书", "1937年"), "文书"),
        (
            Role,
            Rule::Identity,
            ("升任营长", "1937年3月5日"),
            "升任营长",
        ),
    ] {
        let full = all_from_one(160, what, first, rest).run();
        assert_eq!(full.unfinished, [], "{rule:?} {rest}");
        let over = all_from_one(161, what, first, rest).run();
        assert_eq!(over.unfinished, [rule], "{rule:?} {rest}");
        // 嘴里说的也算在里面。
        if rule != Rule::Age {
            let mut book = all_from_one(160, what, first, rest);
            book.told(Layer::Dialogue, 60, "沈知远", what, rest, "1937年3月");
            assert_eq!(book.run().unfinished, [rule], "{rule:?} {rest}");
        }
    }
}

/// 太多了两两比不完，各自写明日子的照样一处不漏：写明同一个月的两份差事还要找出来。
#[test]
fn dated_jobs_are_found_however_many_there_are() {
    for (first, rest, one, other) in [
        (("文书", "1937年"), "文书", "教员", "连长"),
        (("校长", "1930年"), "文书", "教员", "连长"),
        (
            ("升任营长", "1937年3月5日"),
            "升任营长",
            "升任团长",
            "升任参谋",
        ),
        (("校长", "1930年"), "文书", "升任团长", "教员"),
    ] {
        for count in [100, 300] {
            let mut book = all_from_one(count, Role, first, rest);
            let one = book.fact(60, "沈知远", Role, one, "1945年3月");
            let two = book.fact(61, "沈知远", Role, other, "1945年3月");
            let report = book.run();
            let ends: Vec<_> = report
                .candidates
                .iter()
                .map(|one| [&one.items[..], &one.against].concat())
                .collect();
            assert_eq!(ends.len(), 1, "{rest} {count} {ends:?}");
            assert!(ends[0].contains(&one) && ends[0].contains(&two), "{ends:?}");
            assert_eq!(report.unfinished.is_empty(), count == 100);
            // 另写明了是三天以后的，是先后两份差事。
            book.facts.last_mut().unwrap().time.text = Some("三天后".into());
            book.dated(two, "1945年3月");
            book.after(two, one);
            nothing(&book);
        }
    }
}

/// 同一段日子里的差事有十几种，再多的不逐种看，也要说明。
#[test]
fn too_many_jobs_at_once_are_admitted() {
    let jobs = |count: u32| {
        let mut book = Book::default();
        book.fact(1, "沈知远", Role, "文书", "1930年");
        for at in 0..count {
            // 都兼着教员，彼此合得上。
            let value = format!("教员兼第{at}号差事");
            book.fact(2 + at, "沈知远", Role, &value, "1937年");
        }
        book.run()
    };
    let (full, over) = (jobs(17), jobs(18));
    assert!(full.candidates.is_empty() && full.unfinished.is_empty());
    assert_eq!(over.unfinished, [Rule::Identity]);
}

/// 一家子里长幼转圈的太多，找到顶就停，并说明。
#[test]
fn too_many_circles_of_age_are_admitted() {
    let circles = |count: u32| {
        let mut book = Book::default();
        for at in 0..count {
            let (one, other) = (format!("甲{at}"), format!("乙{at}"));
            for (name, of) in [("沈知远", &one), (&one, &other), (&other, &"沈知远".into())] {
                book.kin(1 + at, name, of, &format!("{of}的哥哥"));
            }
        }
        let report = book.run();
        (report.candidates.len(), report.unfinished)
    };
    assert_eq!(circles(20), (20, vec![]));
    assert_eq!(circles(21), (20, vec![Rule::Kin]));
}

/// 一串时间里从两处算起的太多，只绕前面一些路，用得着时间的几条规则都要说明。
#[test]
fn too_many_detours_are_admitted() {
    let forks = |count: u32| {
        let mut book = Book::default();
        let start = book.event(1, "启程", &["沈知远"], "", "1937年7月7日");
        for at in 0..count {
            let one = book.event(2 + at, "投宿", &["沈知远"], "", "第二天");
            book.after(one, start);
            let two = book.event(2 + at, "赶路", &["沈知远"], "", "几天后");
            book.after(two, start);
            book.after(two, one);
        }
        let report = book.run();
        assert!(report.candidates.is_empty());
        report.unfinished
    };
    assert_eq!(forks(32), []);
    let rules = [Rule::Life, Rule::Age, Rule::Thing, Rule::Identity];
    let mut found = forks(33);
    found.sort_unstable();
    let mut rules = rules.to_vec();
    rules.sort_unstable();
    assert_eq!(found, rules);
}

/// “次年”按年头数：年底到下一年正月只隔几天；同一年里的不是次年。
#[test]
fn next_year_and_the_day_before() {
    let clash = |from: &str, text: &str, to: &str| {
        let mut book = Book::default();
        let start = book.event(1, "启程", &["沈知远"], "", from);
        let one = book.event(2, "回来", &["沈知远"], "", text);
        book.after(one, start);
        book.dated(one, to);
        !book.run().candidates.is_empty()
    };
    for (from, text, to) in [
        ("1937年12月28日", "次年", "1938-01-03"),
        ("1938年1月24日", "次年正月", "1938-02-03"),
        ("1937年7月7日", "次年", "1938-12-30"),
        ("1937年7月7日", "前一天", "1937-07-06"),
        ("民国二十六年七月七日", "三个月后", "1937-10-01"),
        ("1937年冬", "次年春天", "1938-03-01"),
        ("1937年7月", "几天后", "1937-08-05"),
        ("光绪二十年八月", "次年", "1895-06-01"),
    ] {
        assert!(!clash(from, text, to), "{from} {text} {to}");
    }
    for (from, text, to) in [
        ("1937年3月7日", "次年", "1937-10-01"),
        ("1937年7月7日", "次年", "1940-03-01"),
        ("1937年7月7日", "前一天", "1937-07-08"),
        ("1937年7月7日", "三个月后", "1937-07-20"),
        ("1937年7月7日", "几天后", "1937-08-05"),
        ("光绪二十年八月", "次年", "1897-06-01"),
        ("1937年7月7日", "后来", "1937-07-01"),
    ] {
        assert!(clash(from, text, to), "{from} {text} {to}");
    }
}

/// 换不准的、认不出的、没说从哪儿算起的，不建约束，各记各的。
#[test]
fn dates_not_understood_make_no_constraint() {
    let mut book = Book::default();
    let start = book.event(1, "启程", &["沈知远"], "", "1937年7月7日");
    let stem = book.event(2, "过江", &["沈知远"], "", "甲午年");
    let era = book.event(2, "上任", &["沈知远"], "", "至元三年");
    let vague = book.event(2, "回乡", &["沈知远"], "", "打仗那阵");
    let nowhere = book.event(2, "再见", &["沈知远"], "", "三天后");
    let twisted = book.event(2, "失火", &["沈知远"], "", "");
    book.events[5].time.from = Some("1938".into());
    book.events[5].time.to = Some("1937".into());
    let wrong = book.event(2, "搬家", &["沈知远"], "", "1937年");
    book.dated(wrong, "1941-01-01");
    let silent = book.event(2, "叹气", &["沈知远"], "", "");
    for item in [stem, era, vague, twisted, wrong] {
        book.after(item, start);
    }
    let report = nothing(&book);
    for (reason, items) in [
        (Reason::Uncertain, vec![stem, era]),
        (Reason::Unread, vec![vague]),
        (Reason::NoAnchor, vec![nowhere]),
        (Reason::Backwards, vec![twisted]),
        (Reason::Mismatch, vec![wrong]),
        (Reason::NoTime, vec![]),
    ] {
        assert_eq!(unchecked(&report, Rule::Order, reason), items, "{reason:?}");
    }
    let _ = silent;
}

// ---- 地点 ----

#[test]
fn two_places_at_the_same_time() {
    let mut book = Book::default();
    let hankou = book.fact(1, "沈知远", Whereabouts, "汉口", "1938年3月5日");
    let chongqing = book.event(
        20,
        "沈知远开会",
        &["沈知远"],
        "重庆",
        "民国二十七年三月五日",
    );
    let report = only(&book, Rule::Place, &[chongqing], &[hankou]);
    assert_eq!(report.candidates[0].kept, [Kept::PerhapsInside]);
    // 同一天三处，相邻两处才比：两条，不是三条。
    let changsha = book.fact(8, "沈知远", Whereabouts, "长沙", "1938年3月5日");
    let report = book.run();
    assert_eq!(report.candidates.len(), 2);
    // 又写了一遍汉口的，不多出一条。
    book.fact(9, "沈知远", Whereabouts, "汉口", "1938年3月5日");
    assert_eq!(book.run().candidates.len(), 2);
    let _ = changsha;
}

#[test]
fn getting_there_in_time_is_no_contradiction() {
    let clash = |one: (&str, &str), other: (&str, &str)| {
        let mut book = Book::default();
        book.fact(1, "沈知远", Whereabouts, one.0, one.1);
        book.fact(2, "沈知远", Whereabouts, other.0, other.1);
        !book.run().candidates.is_empty()
    };
    let day = "1938年3月5日";
    for (one, other) in [
        // 写明错开了时候。
        (("汉口", "1938年3月5日上午"), ("重庆", "1938年3月5日晚上")),
        (
            ("汉口", "1938年3月5日上午"),
            ("重庆", "1938年3月5日下午三点"),
        ),
        (("汉口", day), ("重庆", "1938年3月6日")),
        // 一处说得细；一处在路上。
        (("汉口", day), ("汉口江边码头", day)),
        (("汉口", day), ("赶往重庆", day)),
    ] {
        assert!(!clash(one, other), "{one:?} {other:?}");
    }
    for (one, other) in [
        (
            ("汉口", "1938年3月5日上午"),
            ("重庆", "1938年3月5日上午九点"),
        ),
        (("汉口", "1938年3月5日上午"), ("重庆", day)),
        (("在汉口", day), ("到重庆", day)),
    ] {
        assert!(clash(one, other), "{one:?} {other:?}");
    }
}

/// 写的是两个时段，就当先后错开；同一个时段、写到几点又重叠的才比。“夜里”和“晚上”分不开，照比。
#[test]
fn one_part_of_the_day_after_another() {
    let day = "1938年3月5日";
    let clash = |one: &str, other: &str| {
        let run = |one: &str, other: &str| {
            let mut book = Book::default();
            book.fact(1, "沈知远", Whereabouts, "码头", &format!("{day}{one}"));
            book.fact(2, "沈知远", Whereabouts, "茶馆", &format!("{day}{other}"));
            !book.run().candidates.is_empty()
        };
        assert_eq!(run(one, other), run(other, one), "{one} {other}");
        run(one, other)
    };
    let parts = [
        "凌晨", "清晨", "早上", "上午", "中午", "下午", "傍晚", "晚上",
    ];
    for (nth, one) in parts.iter().enumerate() {
        for (other_nth, other) in parts.iter().enumerate() {
            assert_eq!(clash(one, other), nth == other_nth, "{one} {other}");
        }
        assert!(clash(one, ""), "只写了哪一天的，说不清错没错开");
        assert_eq!(clash(one, "夜里"), *one == "晚上", "{one} 夜里");
    }
    for (one, other, expected) in [
        ("傍晚", "黄昏", true),
        ("夜里", "深夜", true),
        ("下午", "下午三点", true),
        ("下午三点", "下午三点半", true),
        ("下午三点", "下午五点", false),
        ("上午", "下午三点", false),
        ("上午九点", "夜里", false),
        ("晚上十点", "夜里", true),
        ("早上", "上午九点", true),
    ] {
        assert_eq!(clash(one, other), expected, "{one} {other}");
    }
}

/// 平常的一天：在家，下午去码头，晚上坐茶馆，夜里回家。只有晚上和夜里分不开，说明为什么留着。
#[test]
fn an_ordinary_day() {
    let mut book = Book::default();
    book.fact(1, "沈知远", Whereabouts, "家里", "1938年3月5日");
    book.fact(2, "沈知远", Whereabouts, "码头", "1938年3月5日下午");
    let tea = book.fact(3, "沈知远", Whereabouts, "茶馆", "1938年3月5日晚上");
    let home = book.fact(4, "沈知远", Whereabouts, "家里", "1938年3月5日上午");
    nothing(&book);
    book.facts[3].time.text = Some("1938年3月5日夜里".into());
    let report = only(&book, Rule::Place, &[home], &[tea]);
    assert_eq!(
        report.candidates[0].kept,
        [Kept::LooseTime, Kept::PerhapsInside]
    );
    // 嘴里说他晚上在码头：上午、下午在哪儿都不碍事，和晚上那处对不上。
    let mut book = Book::default();
    book.fact(1, "沈知远", Whereabouts, "家里", "1938年3月5日上午");
    book.fact(1, "沈知远", Whereabouts, "茶馆", "1938年3月5日上午");
    book.facts[1].time.text = Some("1938年3月5日中午".into());
    let tea = book.fact(3, "沈知远", Whereabouts, "茶馆", "1938年3月5日晚上");
    let said = book.told(
        Layer::Dialogue,
        5,
        "沈知远",
        Whereabouts,
        "码头",
        "1938年3月5日晚上",
    );
    let report = book.run();
    assert_eq!(
        found(&report, Rule::Place),
        [(Tier::Told, vec![said], vec![tea])]
    );
}

/// 只写了哪一年、没写时间的不比，也不拿章序代替。
#[test]
fn places_without_a_day_are_left_alone() {
    let mut book = Book::default();
    let year = book.fact(1, "沈知远", Whereabouts, "汉口", "1938年");
    let other = book.fact(1, "沈知远", Whereabouts, "重庆", "1938年");
    let silent = book.fact(1, "沈知远", Whereabouts, "长沙", "");
    let next = book.fact(1, "沈知远", Whereabouts, "宜昌", "");
    let report = nothing(&book);
    assert_eq!(
        unchecked(&report, Rule::Place, Reason::Coarse),
        [year, other]
    );
    assert_eq!(
        unchecked(&report, Rule::Place, Reason::NoTime),
        [silent, next]
    );
}

/// 都是渡江以后第三天，不知道是哪年哪月也对得出。
#[test]
fn the_same_moment_without_a_date() {
    let mut book = Book::default();
    let ferry = book.event(1, "渡江", &["沈知远"], "", "");
    let one = book.fact(2, "沈知远", Whereabouts, "汉口", "三天后");
    let other = book.fact(3, "沈知远", Whereabouts, "重庆", "三天后");
    let later = book.fact(3, "沈知远", Whereabouts, "长沙", "十天后");
    for item in [one, other, later] {
        book.after(item, ferry);
    }
    let report = book.run();
    assert_eq!(report.candidates.len(), 1);
    let mut both = [
        &report.candidates[0].items[..],
        &report.candidates[0].against,
    ]
    .concat();
    both.sort_unstable();
    assert_eq!(both, [one, other]);
}

// ---- 生死 ----

/// 整个人只出一条，死了以后每一处在场的都带着；倒叙按书中时间算，不按章序。
#[test]
fn a_death_and_everything_after_it() {
    let mut book = Book::default();
    let death = book.fact(10, "老魏", Alive, "中弹身亡", "1939年10月");
    let again = book.fact(12, "老魏", Alive, "已经死了", "1940年");
    book.fact(20, "老魏", Whereabouts, "渡口", "1935年");
    book.fact(9, "老魏", Health, "咳嗽", "1939年春");
    book.event(11, "给老魏出殡", &["老魏"], "后山", "1939年11月");
    book.fact(21, "老魏", Health, "遗体已经火化", "1939年11月");
    nothing(&book);
    let tea = book.fact(5, "老魏", Whereabouts, "茶馆", "1942年");
    let row = book.event(18, "老魏和人争吵", &["老魏", "掌柜"], "", "1943年6月");
    let alive = book.fact(19, "老魏", Alive, "活着", "1944年");
    let report = only(&book, Rule::Life, &[tea, row, alive], &[death]);
    assert_eq!(report.candidates[0].places.len(), 4);
    let _ = again;
}

#[test]
fn deaths_without_a_time_are_not_guessed_at() {
    let mut book = Book::default();
    let death = book.fact(3, "老魏", Alive, "死了", "");
    let tea = book.fact(5, "老魏", Whereabouts, "茶馆", "1942年");
    let report = nothing(&book);
    assert_eq!(unchecked(&report, Rule::Life, Reason::NoTime), [death]);
    let _ = tea;
    // 知道是死后第三年的，没写哪年哪月也对得出。
    let mut book = Book::default();
    let death = book.fact(3, "老魏", Alive, "死了", "");
    let tea = book.fact(5, "老魏", Whereabouts, "茶馆", "三年后");
    book.after(tea, death);
    only(&book, Rule::Life, &[tea], &[death]);
}

#[test]
fn not_every_mention_of_death_is_one() {
    for value in ["差点死了", "生死不明", "据说死了", "险些丧命"] {
        let mut book = Book::default();
        let unsure = book.fact(3, "老魏", Alive, value, "1939年");
        book.fact(5, "老魏", Whereabouts, "茶馆", "1942年");
        let report = nothing(&book);
        assert_eq!(
            unchecked(&report, Rule::Life, Reason::Value),
            [unsure],
            "{value}"
        );
    }
    // 误传、假死的，前面写的不算；又写死了一次的，从那时算起。
    let mut book = Book::default();
    book.fact(3, "老魏", Alive, "战死", "1939年");
    book.fact(6, "老魏", Alive, "原来没死，是误传", "1941年");
    book.fact(8, "老魏", Whereabouts, "茶馆", "1942年");
    nothing(&book);
    let death = book.fact(10, "老魏", Alive, "病故", "1943年");
    let back = book.fact(12, "老魏", Whereabouts, "茶馆", "1945年");
    only(&book, Rule::Life, &[back], &[death]);
}

#[test]
fn one_person_cannot_die_twice() {
    let mut book = Book::default();
    let early = book.fact(3, "老魏", Alive, "死于1939年", "1939年");
    let late = book.fact(9, "老魏", Alive, "1945年去世", "1945年");
    only(&book, Rule::Life, &[late], &[early]);
}

/// 叙述写他死了、后来又在，嘴里也说他死了：说的是一回事，还是一条。
#[test]
fn hearsay_that_agrees_with_the_death_adds_nothing() {
    let mut book = Book::default();
    let death = book.fact(3, "老魏", Alive, "战死", "1939年");
    book.told(Layer::Dialogue, 4, "老魏", Alive, "死了", "1939年");
    let back = book.fact(9, "老魏", Whereabouts, "茶馆", "1945年");
    only(&book, Rule::Life, &[back], &[death]);
    // 嘴里说的死期更早，那时候叙述里人还在：另列一条。
    let early = book.told(Layer::Dialogue, 5, "老魏", Alive, "死了", "1935年");
    let seen = book.fact(1, "老魏", Whereabouts, "渡口", "1937年");
    let report = book.run();
    let all = found(&report, Rule::Life);
    assert_eq!(all.len(), 2);
    assert_eq!(all[1], (Tier::Told, vec![early], vec![seen]));
}

// ---- 亲属 ----

#[test]
fn the_same_two_people_are_related_one_way() {
    let mut book = Book::default();
    let father = book.kin(1, "周老爷", "周敏", "周敏的父亲");
    book.kin(2, "周老爷", "周敏", "周敏的爸爸");
    nothing(&book);
    let uncle = book.kin(3, "周老爷", "周敏", "周敏的舅舅");
    only(&book, Rule::Kin, &[uncle], &[father]);
}

/// 几条连起来才看得出辈分不对，路上每一条都带着。
#[test]
fn generations_that_do_not_add_up() {
    let mut book = Book::default();
    let one = book.kin(1, "周老爷", "周敏", "周敏的父亲");
    let two = book.kin(2, "周敏", "小满", "小满的母亲");
    book.kin(3, "周老爷", "小满", "小满的外公");
    book.kin(3, "沈知远", "周敏", "周敏的丈夫");
    nothing(&book);
    let wrong = book.kin(9, "小满", "周老爷", "周老爷的弟弟");
    let report = only(&book, Rule::Kin, &[wrong], &[one, two]);
    assert_eq!(report.candidates[0].places.len(), 3);
}

/// 绕得太远的说明没能检查，不是没有。
#[test]
fn relations_too_far_apart_are_admitted() {
    let far = |steps: u32| {
        let mut book = Book::default();
        for at in 0..steps {
            book.kin(
                at + 1,
                &format!("第{at}代"),
                &format!("第{}代", at + 1),
                "父亲",
            );
        }
        let wrong = book.kin(steps + 1, "第0代", &format!("第{steps}代"), "哥哥");
        let report = book.run();
        (
            report.candidates.len(),
            unchecked(&report, Rule::Kin, Reason::TooFar) == [wrong],
        )
    };
    assert_eq!(far(12), (1, false));
    assert_eq!(far(13), (0, true));
}

#[test]
fn elder_brothers_in_a_circle() {
    let mut book = Book::default();
    book.kin(1, "大柱", "二柱", "二柱的哥哥");
    book.kin(2, "二柱", "三柱", "三柱的哥哥");
    book.kin(3, "三柱", "大柱", "大柱的弟弟");
    nothing(&book);
    book.kin(4, "三柱", "四柱", "四柱的哥哥");
    book.kin(5, "四柱", "大柱", "大柱的哥哥");
    let report = book.run();
    assert_eq!(report.candidates.len(), 1);
    let one = &report.candidates[0];
    assert_eq!((one.rule, one.places.len()), (Rule::Kin, 4), "{one:#?}");
}

#[test]
fn a_man_here_and_a_woman_there() {
    let mut book = Book::default();
    let sir = book.fact(1, "掌柜", Address, "魏大爷", "");
    book.fact(2, "掌柜", Address, "魏大叔", "");
    nothing(&book);
    let lady = book.fact(9, "掌柜", Address, "魏大娘", "");
    only(&book, Rule::Kin, &[lady], &[sir]);
    // 书里写明是扮的。
    book.fact(10, "掌柜", Address, "扮作魏大娘", "");
    nothing(&book);
}

#[test]
fn a_relation_without_the_other_end_is_not_guessed() {
    let mut book = Book::default();
    let one = book.fact(1, "周老爷", Kinship, "周敏的父亲", "");
    let other = book.fact(2, "周老爷", Kinship, "周敏的舅舅", "");
    let odd = book.kin(3, "周老爷", "周敏", "周敏的邻居");
    let report = nothing(&book);
    assert_eq!(unchecked(&report, Rule::Kin, Reason::NoOther), [one, other]);
    assert_eq!(unchecked(&report, Rule::Kin, Reason::Value), [odd]);
}

// ---- 物件与伤病 ----

/// 丢一回出一条，丢了以后、找回来以前的都带着。
#[test]
fn a_lost_thing_in_use_again() {
    let mut book = Book::default();
    book.fact(1, "沈知远", Possession, "一块怀表", "1936年");
    let lost = book.fact(20, "沈知远", Possession, "怀表丢了", "1937年8月");
    book.fact(3, "沈知远", Possession, "钢笔", "1938年5月");
    nothing(&book);
    let one = book.fact(4, "沈知远", Possession, "掏出怀表", "1938年5月");
    let two = book.fact(5, "沈知远", Possession, "戴着怀表", "1938年9月");
    let report = only(&book, Rule::Thing, &[one, two], &[lost]);
    assert!(report.candidates[0].kept.is_empty());
    book.fact(6, "沈知远", Possession, "怀表找回来了", "1939年1月");
    book.fact(7, "沈知远", Possession, "掏出怀表", "1939年3月");
    only(&book, Rule::Thing, &[one, two], &[lost]);
    let sold = book.fact(8, "沈知远", Possession, "怀表当掉了", "1940年");
    let three = book.fact(9, "沈知远", Possession, "掏出怀表", "1942年");
    let report = book.run();
    let all = found(&report, Rule::Thing);
    assert_eq!(all.len(), 2);
    assert!(all.contains(&(Tier::Narrated, vec![three], vec![sold])));
}

/// 同一回丢失写了好几遍，有粗有细：拿哪一遍比得出来就算哪一遍，多写一句合得上的，矛盾不会没了。
#[test]
fn a_loss_told_loosely_and_exactly() {
    let mut book = Book::default();
    let lost = book.fact(1, "沈知远", Possession, "怀表丢了", "1937年6月22日");
    let used = book.fact(2, "沈知远", Possession, "掏出怀表", "1937年12月2日");
    only(&book, Rule::Thing, &[used], &[lost]);
    for loose in ["1937年", "1937年上半年", "1930年代"] {
        for chapter in [1, 9] {
            let mut book = book.clone();
            book.fact(chapter, "沈知远", Possession, "怀表丢了", loose);
            only(&book, Rule::Thing, &[used], &[lost]);
        }
    }
    // 先丢了、找回来，又丢了：头一回写得粗，第二回写得细。
    let mut book = Book::default();
    book.fact(1, "沈知远", Possession, "怀表丢了", "1937年");
    book.fact(2, "沈知远", Possession, "怀表找回来了", "1938年3月");
    let again = book.fact(3, "沈知远", Possession, "怀表丢了", "1938年5月6日");
    let used = book.fact(4, "沈知远", Possession, "掏出怀表", "1938年9月");
    only(&book, Rule::Thing, &[used], &[again]);
    // 嘴里说的也一样比：丢了几遍里有一遍能说清先后就行。
    let mut book = Book::default();
    let lost = book.fact(1, "沈知远", Possession, "怀表丢了", "1937年6月22日");
    book.fact(1, "沈知远", Possession, "怀表丢了", "1937年");
    let said = book.told(
        Layer::Dialogue,
        2,
        "沈知远",
        Possession,
        "掏出怀表",
        "1937年12月2日",
    );
    let report = book.run();
    assert_eq!(
        found(&report, Rule::Thing),
        [(Tier::Told, vec![said], vec![lost])]
    );
}

/// 只写了哪一年找回来的，那一年里丢了又在用，不算。
#[test]
fn found_some_time_that_year() {
    let mut book = Book::default();
    let lost = book.fact(1, "沈知远", Possession, "怀表丢了", "1938年3月");
    let back = book.fact(2, "沈知远", Possession, "怀表找回来了", "1938年");
    let used = book.fact(3, "沈知远", Possession, "掏出怀表", "1938年9月");
    nothing(&book);
    book.facts[1].time.text = Some("1939年".into());
    only(&book, Rule::Thing, &[used], &[lost]);
    let _ = back;
}

#[test]
fn found_again_or_another_one() {
    // 找回来了，没写什么时候：留着，说明可能是找回来了。
    let mut book = Book::default();
    let lost = book.fact(1, "沈知远", Possession, "怀表丢了", "1937年");
    let used = book.fact(3, "沈知远", Possession, "掏出怀表", "1940年");
    let back = book.fact(2, "沈知远", Possession, "怀表找回来了", "");
    let report = only(&book, Rule::Thing, &[used], &[lost]);
    assert_eq!(report.candidates[0].kept, [Kept::PerhapsRecovered]);
    assert_eq!(unchecked(&report, Rule::Thing, Reason::NoTime), [back]);
    // 金的丢了，银的还在。
    let mut book = Book::default();
    book.fact(1, "沈知远", Possession, "金怀表丢了", "1937年");
    book.fact(2, "沈知远", Possession, "银怀表", "1940年");
    nothing(&book);
}

#[test]
fn a_lost_leg_does_not_grow_back() {
    let mut book = Book::default();
    let lost = book.fact(1, "赵团长", Health, "左腿截肢", "1940年");
    book.fact(2, "赵团长", Health, "右腿完好", "1942年");
    book.fact(2, "赵团长", Health, "看得见远处", "1942年");
    nothing(&book);
    let runs = book.fact(3, "赵团长", Health, "双腿健步如飞", "1943年");
    only(&book, Rule::Thing, &[runs], &[lost]);
    book.fact(4, "赵团长", Health, "左腿装了假肢", "1941年");
    nothing(&book);
}

// ---- 称谓身份 ----

#[test]
fn two_jobs_at_the_same_time() {
    let mut book = Book::default();
    let clerk = book.fact(1, "孙二", Role, "文书", "1941年");
    book.fact(2, "孙二", Role, "连部文书", "1941年");
    book.fact(3, "孙二", Role, "升任排长", "1941年");
    book.fact(4, "孙二", Role, "连长", "1945年");
    nothing(&book);
    let cook = book.fact(5, "孙二", Role, "炊事班长", "1941年秋");
    let report = only(&book, Rule::Identity, &[cook], &[clerk]);
    assert_eq!(report.candidates[0].kept, [Kept::LooseTime]);
    // 没写时间的留着，说明可能是前后变了。
    let mut book = Book::default();
    let clerk = book.fact(1, "孙二", Role, "文书", "1941年");
    let cook = book.fact(5, "孙二", Role, "炊事班长", "");
    let report = only(&book, Rule::Identity, &[cook], &[clerk]);
    assert_eq!(report.candidates[0].kept, [Kept::NoTime]);
}

/// 先换过差事的人，后面同一段日子里写成两种，照样出；嘴里说的和同一段日子里的叙述比。
#[test]
fn two_jobs_after_an_earlier_one() {
    for before in [0, 1, 2] {
        let mut book = Book::default();
        for (value, year) in [("学徒", "1930年"), ("邮差", "1935年")].iter().take(before) {
            book.fact(1, "孙二", Role, value, year);
        }
        let teacher = book.fact(8, "孙二", Role, "教员", "1945年3月");
        let clerk = book.fact(9, "孙二", Role, "税务局职员", "1945年3月");
        let report = only(&book, Rule::Identity, &[clerk], &[teacher]);
        assert_eq!(report.candidates[0].kept, [Kept::LooseTime]);
        book.facts.last_mut().unwrap().layer = Layer::Dialogue;
        let report = book.run();
        assert_eq!(
            found(&report, Rule::Identity),
            [(Tier::Told, vec![clerk], vec![teacher])]
        );
        // 又换了一次，后来再写成两种。
        book.fact(12, "孙二", Role, "县长", "1950年");
        let other = book.fact(13, "孙二", Role, "木匠", "1950年5月");
        let report = book.run();
        assert_eq!(found(&report, Rule::Identity).len(), 2);
        assert_eq!(report.candidates[0].items, [other]);
    }
    // 嘴里说的差事，叙述里别的时候真做过，这时候却是另一种。
    let mut book = Book::default();
    let clerk = book.fact(1, "孙二", Role, "文书", "1930年");
    book.fact(2, "孙二", Role, "连长", "1945年");
    let said = book.told(Layer::Dialogue, 3, "孙二", Role, "连长", "1930年");
    let report = book.run();
    assert_eq!(
        found(&report, Rule::Identity),
        [(Tier::Told, vec![said], vec![clerk])]
    );
    book.facts[2].time.text = Some("1945年".into());
    nothing(&book);
}

/// 同一种差事写了两回，拿来对照的是时候碰得上的那回，不是最早那回。
#[test]
fn the_reference_is_from_the_same_days() {
    let mut book = Book::default();
    book.fact(1, "孙二", Role, "文书", "1930年");
    let clerk = book.fact(4, "孙二", Role, "文书", "1941年");
    let captain = book.fact(9, "孙二", Role, "连长", "1941年");
    only(&book, Rule::Identity, &[captain], &[clerk]);
}

/// 籍贯、排行不随时间变；说得更细的不算两种。
#[test]
fn where_someone_is_from_does_not_change() {
    let mut book = Book::default();
    let suzhou = book.fact(1, "周敏", Origin, "苏州人", "1937年");
    book.fact(2, "周敏", Origin, "江苏苏州", "1940年");
    book.fact(3, "周敏", Origin, "祖籍绍兴", "1940年");
    book.fact(3, "周敏", Address, "二姐", "1940年");
    book.fact(3, "周敏", Address, "周家二姐", "1940年");
    book.fact(3, "周敏", Address, "周小姐", "1940年");
    nothing(&book);
    let ningbo = book.fact(9, "周敏", Origin, "宁波人", "1945年");
    let report = only(&book, Rule::Identity, &[ningbo], &[suzhou]);
    assert!(report.candidates[0].kept.is_empty());
    let third = book.fact(9, "周敏", Address, "三姐", "1945年");
    let report = book.run();
    assert_eq!(report.candidates.len(), 2);
    assert!(report.candidates.iter().any(|one| one.items == [third]));
}

// ---- 对白、回忆和梦 ----

/// 不和别的一起定参照，对不上的另列一档、排在后面，一条不丢。
#[test]
fn what_people_say_never_sets_the_reference() {
    let mut book = Book::default();
    let age = book.fact(1, "沈知远", Age, "十七岁", "1937年");
    let place = book.fact(1, "沈知远", Whereabouts, "汉口", "1938年3月5日");
    let watch = book.fact(1, "沈知远", Possession, "怀表丢了", "1937年8月");
    let father = book.kin(1, "周老爷", "沈知远", "沈知远的父亲");
    let role = book.fact(1, "沈知远", Role, "学生", "1937年");
    let death = book.fact(1, "老魏", Alive, "战死", "1939年");
    let start = book.event(1, "启程", &["沈知远"], "", "1937年7月7日");
    let mut said = Vec::new();
    for layer in [Layer::Dialogue, Layer::Memory, Layer::Dream, Layer::Unknown] {
        said.push((book.told(layer, 2, "沈知远", Age, "三十岁", "1937年"), age));
    }
    said.push((
        book.told(
            Layer::Dialogue,
            2,
            "沈知远",
            Whereabouts,
            "重庆",
            "1938年3月5日",
        ),
        place,
    ));
    said.push((
        book.told(
            Layer::Dialogue,
            2,
            "沈知远",
            Possession,
            "掏出怀表",
            "1940年",
        ),
        watch,
    ));
    let uncle = book.kin(2, "周老爷", "沈知远", "沈知远的舅舅");
    book.facts.last_mut().unwrap().layer = Layer::Dialogue;
    said.push((uncle, father));
    said.push((
        book.told(Layer::Dialogue, 2, "沈知远", Role, "营长", "1937年"),
        role,
    ));
    said.push((
        book.told(Layer::Dialogue, 2, "老魏", Whereabouts, "茶馆", "1942年"),
        death,
    ));
    let when = book.told(Layer::Dialogue, 2, "掌柜", Knowledge, "听说了", "三天后");
    book.after(when, start);
    book.dated(when, "1937-09-01");
    said.push((when, start));
    let report = book.run();
    let mut hung: Vec<(Item, Item)> = Vec::new();
    for one in &report.candidates {
        assert_eq!(one.tier, Tier::Told, "{one:#?}");
        assert!(one.kept.contains(&Kept::Told));
        hung.push((one.items[0], one.against[0]));
    }
    hung.sort_unstable();
    said.sort_unstable();
    assert_eq!(hung, said);
    // 叙述里真有一处对不上，排在它们前面。
    let wrong = book.fact(30, "沈知远", Age, "十八岁", "1950年");
    let report = book.run();
    assert_eq!(report.candidates.len(), said.len() + 1);
    assert_eq!(
        (report.candidates[0].tier, &report.candidates[0].items[..]),
        (Tier::Narrated, &[wrong][..])
    );
}

/// 叙述里的“三天后”从对白里说起的事算起，那件事靠不住，不建约束，也不拿它推别处的时间。
#[test]
fn narration_is_not_dated_from_what_people_say() {
    let mut book = Book::default();
    let boast = book.told(
        Layer::Dialogue,
        1,
        "沈知远",
        Knowledge,
        "打过仗",
        "1920年5月1日",
    );
    let ferry = book.event(2, "过江", &["沈知远"], "", "三天后");
    book.after(ferry, boast);
    book.dated(ferry, "1937-07-10");
    let grown = book.fact(3, "沈知远", Age, "十七岁", "三天后");
    book.after(grown, boast);
    book.fact(4, "沈知远", Age, "三十岁", "1950年");
    let report = nothing(&book);
    assert_eq!(
        unchecked(&report, Rule::Order, Reason::Apart),
        [ferry, grown]
    );
    assert_eq!(unchecked(&report, Rule::Age, Reason::Apart), [grown]);
}

/// 只有人物嘴里的说法，没有叙述可以对，不出。
#[test]
fn hearsay_is_not_compared_with_hearsay() {
    let mut book = Book::default();
    for (age, place) in [("十七岁", "汉口"), ("四十岁", "重庆")] {
        book.told(Layer::Dialogue, 1, "沈知远", Age, age, "1937年");
        book.told(
            Layer::Dialogue,
            1,
            "沈知远",
            Whereabouts,
            place,
            "1938年3月5日",
        );
        book.told(Layer::Dialogue, 1, "沈知远", Origin, place, "");
        book.told(Layer::Dialogue, 1, "沈知远", Role, place, "");
    }
    book.told(Layer::Dialogue, 1, "沈知远", Alive, "死了", "1937年");
    nothing(&book);
}

/// 没认定是同一个人的，同名也不对账；认定了的，叫法不同也对。
#[test]
fn only_people_known_to_be_the_same_are_compared() {
    let fill = |name: &str| {
        let mut book = Book::default();
        book.fact(1, "李明", Age, "十七岁", "1937年");
        book.fact(1, "李明", Origin, "苏州人", "");
        book.fact(1, "李明", Alive, "战死", "1937年");
        book.fact(2, name, Age, "四十岁", "1938年");
        book.fact(2, name, Origin, "宁波人", "");
        book.fact(2, name, Whereabouts, "茶馆", "1938年");
        book
    };
    nothing(&fill("李明#二"));
    assert_eq!(fill("李明").run().candidates.len(), 3);
    // 一行都没给，谁也不认识谁。
    let mut book = fill("李明");
    book.people.clear();
    nothing(&book);
    // 两行里有同一处，就是一个人。
    let mut book = fill("老李");
    nothing(&book);
    let shared = book.who(2, "老李");
    book.people.get_mut("李明").unwrap().insert(2, shared);
    assert_eq!(book.run().candidates.len(), 3);
}
