//! “三天后”“两年后”：先后照两条之间实际隔了多久算，不先各换成日子再比。
//! 日子写得粗、压根没写，前头多一条不相干的，都不该把说得清的先后弄丢。

use ai7_protocol::work::archive::{AgeBasis, Attribute, Attribute::*, Fact, Layer};
use ai7_reading::candidates::{Item, Kept, Reason, Rule, Tier};

use super::{Book, Dice, kept, shape, unchecked};

/// 死期、丢的日子写得多粗都一样。
const LOOSE: [&str; 6] = [
    "",
    "1938年",
    "1938年秋",
    "1938年3月",
    "民国二十七年",
    "1930年代",
];
const GAPS: [&str; 7] = [
    "第二天",
    "三天后",
    "几天后",
    "两个月后",
    "半年后",
    "次年",
    "两年多后",
];

/// 前面写的是什么、后面写的是什么、照哪条规则出。
const BEFORE_AND_AFTER: [(Attribute, &str, Attribute, &str, Rule); 4] = [
    (Alive, "战死", Whereabouts, "茶馆", Rule::Life),
    (Possession, "怀表丢了", Possession, "掏出怀表", Rule::Thing),
    (Health, "左腿截肢", Health, "双腿健步如飞", Rule::Thing),
    (Health, "双目失明", Health, "双眼看得见", Rule::Thing),
];

#[test]
fn a_loose_date_does_not_hide_three_days_later() {
    for (first, one, second, other, rule) in BEFORE_AND_AFTER {
        for date in LOOSE {
            for gap in GAPS {
                let mut book = Book::default();
                let start = book.fact(3, "老魏", first, one, date);
                let later = book.fact(5, "老魏", second, other, gap);
                book.after(later, start);
                let expected = (rule, Tier::Narrated, vec![later], vec![start]);
                assert_eq!(shape(&book.run()), [expected], "{one} {date} {gap}");
                // 反过来写在前三天、当天，都说不上接不上。
                for fine in ["三天前", "当天", "此前"] {
                    let mut book = book.clone();
                    let Item::Fact(at) = later else {
                        unreachable!()
                    };
                    book.facts[at].time.text = Some(fine.into());
                    assert!(book.run().candidates.is_empty(), "{one} {date} {fine}");
                }
            }
        }
    }
}

/// 两条都从同一件事算起，那件事写得粗。
#[test]
fn both_counted_from_one_event() {
    for (first, one, second, other, rule) in BEFORE_AND_AFTER {
        for date in LOOSE {
            let mut book = Book::default();
            let battle = book.event(1, "渡江之战", &["周敏"], "", date);
            let start = book.fact(3, "老魏", first, one, "当天");
            let later = book.fact(5, "老魏", second, other, "三天后");
            book.after(start, battle);
            book.after(later, battle);
            let expected = (rule, Tier::Narrated, vec![later], vec![start]);
            assert_eq!(shape(&book.run()), [expected], "{one} {date}");
            // “后来”隔零天到无限，单说分不清；再接一句“两年后”就清楚了。
            let mut book = Book::default();
            let start = book.fact(3, "老魏", first, one, date);
            let middle = book.event(4, "渡江之战", &["周敏"], "", "后来");
            let later = book.fact(5, "老魏", second, other, "两年后");
            book.after(middle, start);
            book.after(later, middle);
            let expected = (rule, Tier::Narrated, vec![later], vec![start]);
            assert_eq!(shape(&book.run()), [expected], "{one} {date} 后来");
        }
    }
}

/// 没写日子的一条线，前头多一条不相干的，什么都不该变：处置过的还在，也不说是改好了。
#[test]
fn an_unrelated_line_in_front_changes_nothing() {
    for (first, one, second, other, _) in BEFORE_AND_AFTER {
        for date in LOOSE {
            let mut book = Book::default();
            let start = book.fact(3, "老魏", first, one, date);
            let later = book.fact(5, "老魏", second, other, "三天后");
            book.after(later, start);
            let before = book.run();
            assert_eq!(before.candidates.len(), 1);
            book.known = kept(&before);
            for (gap, from) in [
                ("几个月后", start),
                ("后来", later),
                ("两年前", start),
                ("此前", later),
            ] {
                let mut book = book.clone();
                let face = book.fact(1, "周敏", Appearance, "圆脸", gap);
                book.after(face, from);
                let now = book.run();
                assert!(now.gone.is_empty(), "{one} {date} {gap}");
                assert_eq!(shape(&now), shape(&before), "{one} {date} {gap}");
                assert!(now.candidates[0].known && !now.candidates[0].changed);
            }
        }
    }
}

/// 时间词前面多一个“大”“小”“上”“至少”，隔了多久就不一样：照改过的意思算，对得上的不出，差远了的照出。
#[test]
fn a_word_in_front_changes_how_long() {
    for (gap, fine, wrong) in [
        (
            "大前天",
            &["1938-06-17"][..],
            &["1938-06-18", "1938-06-16"][..],
        ),
        ("大后天", &["1938-06-23"], &["1938-06-22", "1938-06-24"]),
        (
            "大前年",
            &["1935-06-17", "1935-12-30"],
            &["1936-06-17", "1934-06-17"],
        ),
        ("大后年", &["1941-06-23"], &["1940-06-23", "1942-06-23"]),
        (
            "上上个月",
            &["1938-04-03", "1938-04-30"],
            &["1938-05-30", "1938-03-01"],
        ),
        ("大上个月", &["1938-04-03"], &["1938-05-30"]),
        (
            "下下个月",
            &["1938-08-03", "1938-08-31"],
            &["1938-07-10", "1938-10-10"],
        ),
        (
            "大半个月后",
            &["1938-07-10", "1938-07-18"],
            &["1938-06-25", "1938-08-10"],
        ),
        (
            "过了大半个月",
            &["1938-07-10"],
            &["1938-06-25", "1938-08-10"],
        ),
        ("小半个月后", &["1938-06-30"], &["1938-06-21", "1938-07-20"]),
        (
            "大半年后",
            &["1939-01-20", "1939-05-05"],
            &["1938-09-20", "1939-07-20"],
        ),
        ("大半年前", &["1937-11-20"], &["1938-03-20", "1937-05-20"]),
        (
            "小半年后",
            &["1938-10-01", "1938-11-05"],
            &["1938-07-20", "1939-02-20"],
        ),
        ("至少三年后", &["1941-06-20", "1948-06-20"], &["1939-06-20"]),
        ("至少三年前", &["1935-06-20", "1928-06-20"], &["1937-06-20"]),
        ("起码半年后", &["1939-01-10", "1940-06-20"], &["1938-08-20"]),
        ("最多三年后", &["1938-08-20", "1941-06-20"], &["1943-06-20"]),
        ("顶多过了三天", &["1938-06-21"], &["1938-07-20"]),
        (
            "近半年后",
            &["1938-10-25", "1938-12-10"],
            &["1938-08-20", "1939-03-20"],
        ),
        ("将近三年后", &["1940-09-20"], &["1939-06-20", "1943-06-20"]),
        ("快三个月后", &["1938-08-28"], &["1938-07-20"]),
        // 前面的字不改隔了多久的，照旧。
        ("又三年后", &["1941-06-20"], &["1943-06-20"]),
        ("整整三年后", &["1941-06-20"], &["1943-06-20"]),
    ] {
        for (dates, clash) in [(fine, false), (wrong, true)] {
            for date in dates {
                let mut book = Book::default();
                let start = book.fact(1, "老魏", Whereabouts, "进城", "1938年6月20日");
                let later = book.fact(2, "老魏", Whereabouts, "离乡", gap);
                book.after(later, start);
                book.dated(later, date);
                let report = book.run();
                let found = report.candidates.iter().any(|one| one.rule == Rule::Order);
                assert_eq!(found, clash, "{gap} {date}");
            }
        }
    }
    let mut book = Book::default();
    let left = book.event(1, "离家", &["老魏"], "", "1937年3月1日");
    let death = book.fact(5, "老魏", Alive, "病故", "大半年后");
    book.after(death, left);
    book.fact(6, "老魏", Whereabouts, "茶馆", "1937年10月20日");
    assert!(book.run().candidates.is_empty());
}

/// 前面那个字没见过、又可能改了意思的，不当没看见，记没能检查；说天冷天晚的“大”不碍事。
#[test]
fn an_unknown_word_in_front_is_recorded() {
    let unread = |text: &str| {
        let mut book = Book::default();
        let start = book.fact(1, "周敏", Whereabouts, "进城", "1938年6月20日");
        let later = book.fact(2, "老魏", Whereabouts, "茶馆", text);
        book.after(later, start);
        unchecked(&book.run(), Rule::Place, Reason::Unread) == [later]
    };
    for text in [
        "大大前天",
        "上上上个月",
        "大三天后",
        "小三年后",
        "下三天后",
        "上三天后",
        "多半年后",
        "快第二天",
        "近次年",
        "大第二年",
        "1938年快到中秋",
        "1938年临近端午",
        "1938年快入冬时",
        "1938年小阳春",
        "近1938年",
    ] {
        assert!(unread(text), "{text}");
    }
    for text in [
        "1938年大冬天",
        "1938年3月5日大半夜",
        "1938年3月5日大中午",
        "1938年大年初一",
        "第二天大清早",
        "大约三年后",
        "1938年3月5日上午",
        "1938年上半年",
    ] {
        assert!(!unread(text), "{text}");
    }
}

/// 没写日子的线上，同一天、隔了几天的岁数也照样比，和谁排在最前没有关系。
#[test]
fn ages_on_an_undated_line() {
    let found = |ages: [(&str, &str); 2], front: Option<&str>| {
        let mut book = Book::default();
        let start = book.fact(3, "沈知远", Age, ages[0].0, ages[0].1);
        let later = book.fact(5, "沈知远", Age, ages[1].0, ages[1].1);
        book.after(later, start);
        if let Some(gap) = front {
            let face = book.fact(1, "周敏", Appearance, "圆脸", gap);
            book.after(face, start);
        }
        let report = book.run();
        assert!(report.candidates.iter().all(|one| one.rule == Rule::Age));
        report.candidates.len()
    };
    for front in [None, Some("两年后"), Some("几年前"), Some("后来")] {
        for date in ["", "1938年", "1938年秋"] {
            for (one, other, gap) in [
                ("十七岁", "虚岁二十一", "当天"),
                ("十七岁", "二十五岁", "当天"),
                ("十七岁", "十七岁", "五年后"),
                ("十七岁", "十二岁", "第二天"),
                ("二十岁", "二十二岁", "十年后"),
            ] {
                let count = found([(one, date), (other, gap)], front);
                assert_eq!(count, 1, "{one} {other} {date} {gap} {front:?}");
            }
            for (one, other, gap) in [
                ("十七岁", "虚岁十八", "当天"),
                ("十七岁", "十八岁", "当天"),
                ("十七岁", "十八岁", "几天后"),
                ("十七岁", "二十二岁", "五年后"),
                ("十七岁", "二十三岁", "五年后"),
                ("十七岁", "四十岁", "后来"),
            ] {
                let count = found([(one, date), (other, gap)], front);
                assert_eq!(count, 0, "{one} {other} {date} {gap} {front:?}");
            }
        }
    }
}

/// 差事、地点也一样：没写日子的，谁排在最前都不该改变结果。
#[test]
fn jobs_and_places_on_an_undated_line() {
    for front in [None, Some("两年后"), Some("几年前"), Some("后来")] {
        let make = |attribute, one: (&str, &str), other: (&str, &str)| {
            let mut book = Book::default();
            let ferry = book.event(2, "渡江", &["周敏"], "", "");
            let first = book.fact(3, "孙二", attribute, one.0, one.1);
            let second = book.fact(5, "孙二", attribute, other.0, other.1);
            book.after(first, ferry);
            book.after(second, ferry);
            if let Some(gap) = front {
                let face = book.fact(1, "周敏", Appearance, "圆脸", gap);
                book.after(face, first);
            }
            let report = book.run();
            let kept = report.candidates.first().map(|one| one.kept.clone());
            (report.candidates.len(), kept.unwrap_or_default())
        };
        // 隔了十年，是两段日子；同一天，就是说不到一块儿。
        let jobs = make(Role, ("文书", "三天后"), ("连长", "十年后"));
        assert_eq!(jobs, (0, vec![]), "{front:?}");
        let jobs = make(Role, ("文书", "三天后"), ("连长", "几天后"));
        assert_eq!(jobs, (1, vec![Kept::LooseTime]), "{front:?}");
        let jobs = make(Role, ("文书", "第二天"), ("连长", "第二天"));
        assert_eq!(jobs, (1, vec![Kept::LooseTime]), "{front:?}");
        for (one, other, count) in [
            ("第二天", "第二天", 1),
            ("第二天", "次日", 1),
            ("三天后", "三天后", 1),
            ("第二天", "前一天", 0),
            ("三天后", "十天后", 0),
            ("当天上午", "当天晚上", 0),
            ("当天上午", "当天上午", 1),
        ] {
            let places = make(Whereabouts, ("汉口", one), ("重庆", other));
            assert_eq!(places.0, count, "{one} {other} {front:?}");
        }
        // 绕了一道弯的同一天：第二天，和第二天的当天。
        let mut book = Book::default();
        let ferry = book.event(2, "渡江", &["周敏"], "", "");
        let one = book.fact(3, "孙二", Whereabouts, "汉口", "第二天");
        let feast = book.event(4, "摆酒", &["周敏"], "", "次日");
        let other = book.fact(5, "孙二", Whereabouts, "重庆", "当天");
        for (item, from) in [(one, ferry), (feast, ferry), (other, feast)] {
            book.after(item, from);
        }
        if let Some(gap) = front {
            let face = book.fact(1, "周敏", Appearance, "圆脸", gap);
            book.after(face, ferry);
        }
        assert_eq!(book.run().candidates.len(), 1, "{front:?}");
    }
}

/// 上午死的，当天晚上又在，不知道是哪一天也说得清；反过来就不算。
#[test]
fn morning_and_evening_of_an_unknown_day() {
    for (death, seen, count) in [
        ("当天上午", "当天晚上", 1),
        ("当天晚上", "当天上午", 0),
        ("当天上午", "当天", 0),
        ("当天", "当天晚上", 0),
        ("当天晚上", "第二天清晨", 1),
    ] {
        let mut book = Book::default();
        let ferry = book.event(1, "渡江", &["周敏"], "", "1938年");
        let one = book.fact(2, "老魏", Alive, "战死", death);
        let two = book.fact(3, "老魏", Whereabouts, "茶馆", seen);
        book.after(one, ferry);
        book.after(two, ferry);
        assert_eq!(book.run().candidates.len(), count, "{death} {seen}");
    }
}

/// 两头不在一条线上、又都没有日子的，说一声没能检查。
#[test]
fn two_lines_that_never_meet_are_admitted() {
    for (first, one, second, other, rule) in BEFORE_AND_AFTER {
        let mut book = Book::default();
        let ferry = book.event(1, "渡江", &["周敏"], "", "");
        let start = book.fact(3, "老魏", first, one, "三天后");
        book.after(start, ferry);
        let later = book.fact(5, "老魏", second, other, "1942年");
        let report = book.run();
        assert!(report.candidates.is_empty(), "{one}");
        assert_eq!(
            unchecked(&report, rule, Reason::Apart),
            [start, later],
            "{one}"
        );
    }
    let mut book = Book::default();
    let ferry = book.event(1, "渡江", &["周敏"], "", "");
    let young = book.fact(3, "老魏", Age, "十七岁", "三天后");
    book.after(young, ferry);
    book.fact(5, "老魏", Age, "四十岁", "1942年");
    let report = book.run();
    assert_eq!(unchecked(&report, Rule::Age, Reason::Apart), [young]);
}

// ---- 和笨办法对照 ----

const FAR: i64 = 1 << 40;

/// 隔了多久的几种说法，各是几天到几天。
const SPELLED: [(&str, i64, i64); 13] = [
    ("当天", 0, 0),
    ("第二天", 1, 1),
    ("前一天", -1, -1),
    ("三天后", 2, 4),
    ("三天前", -4, -2),
    ("几天后", 2, 9),
    ("两个月后", 41, 77),
    ("半年后", 150, 200),
    ("半年前", -200, -150),
    ("两年后", 547, 915),
    ("两年多后", 730, 1098),
    ("后来", 0, FAR),
    ("此前", -FAR, 0),
];

/// 从 1930 年元旦数起，那天是第几天。
fn day(year: i64, month: i64, date: i64) -> i64 {
    let leap = |year: i64| i64::from(year % 4 == 0);
    let lengths = |year| [31, 28 + leap(year), 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let years: i64 = (1930..year).map(|year| 365 + leap(year)).sum();
    let months: i64 = lengths(year)[..month as usize - 1].iter().sum();
    years + months + date - 1
}

/// 随便写的一处日子，和它的起止。
fn date(dice: &mut Dice) -> (String, i64, i64) {
    let (year, month) = (dice.between(1930, 1935), dice.between(1, 11));
    match dice.below(4) {
        0 => (format!("{year}年"), day(year, 1, 1), day(year, 12, 31)),
        1 => (
            format!("{year}年{month}月"),
            day(year, month, 1),
            day(year, month + 1, 1) - 1,
        ),
        _ => {
            let date = dice.between(1, 28);
            let at = day(year, month, date);
            (format!("{year}年{month}月{date}日"), at, at)
        }
    }
}

/// 每条写的是什么、什么时候、从哪一条算起，对不上时看。
fn told(book: &Book) -> String {
    let line = |(at, fact): (usize, &Fact)| {
        let since = book.since.iter().filter(|one| one.0 == Item::Fact(at));
        let from: String = since.map(|one| format!(" 从{:?}算起", one.1)).collect();
        let (time, layer) = (&fact.time, fact.layer);
        format!(
            "{at} {layer:?} {} {:?} {:?}{from}\n",
            fact.value, time.text, time.from
        )
    };
    book.facts.iter().enumerate().map(line).collect()
}

/// 一小本书的时间：谁比谁至少晚几天，全部两两算出来。第零个是日子的原点。
struct Net(Vec<Vec<i64>>);

impl Net {
    fn new(count: usize) -> Self {
        let one = |at| {
            (0..=count)
                .map(|to| if at == to { 0 } else { -FAR })
                .collect()
        };
        Self((0..=count).map(one).collect())
    }

    fn bind(&mut self, from: usize, to: usize, low: i64, high: i64) {
        self.0[from][to] = self.0[from][to].max(low);
        self.0[to][from] = self.0[to][from].max(-high);
    }

    /// 全部两两算一遍。说不通的是 `false`。
    fn settle(&mut self) -> bool {
        let count = self.0.len();
        for by in 0..count {
            for from in 0..count {
                for to in 0..count {
                    let (one, two) = (self.0[from][by], self.0[by][to]);
                    if one > -FAR / 2 && two > -FAR / 2 {
                        self.0[from][to] = self.0[from][to].max(one + two);
                    }
                }
            }
        }
        (0..count).all(|at| self.0[at][at] == 0)
    }

    /// `one` 一定在 `other` 前面。
    fn before(&self, one: usize, other: usize) -> bool {
        self.0[one + 1][other + 1] >= 1
    }

    /// 两条之间说得上先后：都知道大概的日子，或者互相牵着。
    fn bounded(&self, one: usize, other: usize) -> bool {
        let known = |from: usize, to: usize| self.0[from][to] > -FAR / 2;
        known(one + 1, other + 1) || known(other + 1, one + 1)
    }
}

/// 一本小书：几条事实，各写着日子，或者从哪一条算起，或者两样都写，也可能什么都没写。
struct Tangle {
    book: Book,
    net: Net,
    items: Vec<(Item, usize, bool)>,
}

/// `values` 里随便挑。说不通的重来。
fn tangle(seed: u64, values: &[(Attribute, &str)], heard: bool) -> Tangle {
    let mut dice = Dice::new(seed);
    loop {
        let mut book = Book::default();
        let count = dice.between(3, 8) as usize;
        let (mut net, mut items) = (Net::new(count), Vec::new());
        for nth in 0..count {
            let what = dice.below(values.len());
            let (attribute, value) = values[what];
            let own = !heard || dice.below(4) > 0;
            let layer = if own {
                Layer::Narration
            } else {
                Layer::Dialogue
            };
            let chapter = dice.between(1, 9) as u32;
            // 有的说的是别人，只把两头牵起来。
            let name = if attribute == Appearance {
                "周敏"
            } else {
                "老魏"
            };
            items.push((
                book.told(layer, chapter, name, attribute, value, ""),
                what,
                own,
            ));
            assert_eq!(items[nth].0, Item::Fact(nth));
        }
        for nth in 0..count {
            let (dated, linked) =
                [(true, false), (true, true), (false, true), (false, true)][dice.below(4)];
            // 嘴里说的不拿来推叙述，对照的办法里也不放进去。
            let own = items[nth].2;
            if dated {
                let (text, from, to) = date(&mut dice);
                if linked && own {
                    let day = text.to_string();
                    let short = day.replace(['年', '月'], "-").replace('日', "");
                    book.dated(items[nth].0, short.trim_end_matches('-'));
                } else {
                    book.facts[nth].time.text = Some(text);
                }
                net.bind(0, nth + 1, from, to);
            }
            if linked && (own || !dated) {
                let from = dice.below(count);
                if from == nth || own && !items[from].2 || !own && !items[from].2 {
                    continue;
                }
                let (text, low, high) = *dice.pick(&SPELLED);
                book.facts[nth].time.text = Some(text.into());
                book.after(items[nth].0, items[from].0);
                net.bind(from + 1, nth + 1, low, high);
                // 偶尔从两条算起，两条路都推得到。
                let from = dice.below(count);
                if own && from != nth && items[from].2 && dice.below(4) == 0 {
                    book.after(items[nth].0, items[from].0);
                    net.bind(from + 1, nth + 1, low, high);
                }
            }
        }
        if net.settle() {
            return Tangle { book, net, items };
        }
    }
}

/// 每条候选挂出来的各是哪几条、在哪一档。
fn hung(book: &Book, rule: Rule) -> Vec<(Item, Tier)> {
    let report = book.run();
    let order: Vec<_> = report
        .candidates
        .iter()
        .filter(|one| one.rule == Rule::Order)
        .collect();
    assert!(order.is_empty(), "时间说得通的书\n{}", told(book));
    let same = report.candidates.iter().filter(|one| one.rule == rule);
    same.flat_map(|one| one.items.iter().map(|item| (*item, one.tier)))
        .collect()
}

/// 死了以后还在：叙述对叙述，嘴里对叙述，该出的一条不漏，不该出的一条不出。
#[test]
fn every_life_after_death_is_found() {
    let values = [
        (Alive, "战死"),
        (Whereabouts, "茶馆"),
        (Whereabouts, "渡口"),
        (Appearance, "圆脸"),
    ];
    let (mut some, mut heard) = (0, 0);
    for seed in 1..=6_000 {
        let Tangle { book, net, items } = tangle(seed, &values, true);
        let hung = hung(&book, Rule::Life);
        let dies = |nth: usize| items[nth].1 == 0;
        for (nth, &(item, what, own)) in items.iter().enumerate() {
            if !(1..=2).contains(&what) {
                continue;
            }
            let died = (0..items.len()).any(|at| dies(at) && items[at].2 && net.before(at, nth));
            let tier = if own { Tier::Narrated } else { Tier::Told };
            assert_eq!(
                hung.contains(&(item, tier)),
                died,
                "第{seed}本 {item:?} \n{}",
                told(&book)
            );
            *(if own { &mut some } else { &mut heard }) += usize::from(died);
        }
    }
    assert!(some > 1_500 && heard > 300, "{some} {heard}");
}

/// 丢了、残了以后还在用：中间可能找回来过、治好过的不算。
#[test]
fn every_lost_thing_in_use_is_found_by_the_gaps() {
    let things = [
        (Possession, "怀表丢了"),
        (Possession, "掏出怀表"),
        (Possession, "怀表找回来了"),
        (Appearance, "圆脸"),
    ];
    let limbs = [
        (Health, "双目失明"),
        (Health, "双眼看得见"),
        (Health, "双目复明"),
        (Appearance, "圆脸"),
    ];
    let (mut some, mut heard, mut back) = (0, 0, 0);
    for seed in 1..=8_000 {
        let values = if seed % 2 == 0 { &things } else { &limbs };
        let Tangle { book, net, items } = tangle(seed, values, true);
        let hung = hung(&book, Rule::Thing);
        let of = |what: usize| {
            let same = items.iter().enumerate();
            same.filter(move |one| one.1.1 == what && one.1.2)
                .map(|one| one.0)
        };
        let conflict = |lost: usize, used: usize| {
            // 找回来的那处和两头都比不出先后的，不当成找回来过，只说明可能找回来了。
            let between = |at: usize| {
                let near = net.bounded(at, lost) || net.bounded(at, used);
                near && !net.before(at, lost) && !net.before(used, at)
            };
            net.before(lost, used) && !of(2).any(between)
        };
        for (nth, &(item, what, own)) in items.iter().enumerate() {
            let expected = match what {
                1 => of(0).any(|lost| conflict(lost, nth)),
                0 if !own => of(1).any(|used| conflict(nth, used)),
                _ => false,
            };
            let tier = if own { Tier::Narrated } else { Tier::Told };
            let found = hung.contains(&(item, tier));
            assert_eq!(found, expected, "第{seed}本 {item:?} \n{}", told(&book));
            *(if own { &mut some } else { &mut heard }) += usize::from(found);
        }
        back += usize::from(of(2).next().is_some());
    }
    assert!(
        some > 800 && heard > 200 && back > 2_000,
        "{some} {heard} {back}"
    );
}

/// 差事：可能是同一天的两种说法至少挂出一处；写明错开的不挂。
#[test]
fn every_pair_of_jobs_is_covered_by_the_gaps() {
    let values = [
        (Role, "文书"),
        (Role, "连长"),
        (Role, "教员"),
        (Appearance, "圆脸"),
    ];
    let mut some = 0;
    for seed in 1..=6_000 {
        let Tangle { book, net, items } = tangle(seed, &values, false);
        let hung = hung(&book, Rule::Identity);
        let out = |nth: usize| hung.iter().any(|one| one.0 == items[nth].0);
        let meets = |one: usize, other: usize| {
            let jobs = items[one].1 < 3 && items[other].1 < 3 && items[one].1 != items[other].1;
            jobs && !net.before(one, other) && !net.before(other, one)
        };
        for one in 0..items.len() {
            for other in one + 1..items.len() {
                if meets(one, other) && net.bounded(one, other) {
                    let shown = format!("第{seed}本 \n{}", told(&book));
                    assert!(out(one) || out(other), "{one} {other} {shown}");
                    some += 1;
                }
            }
            let alone = (0..items.len()).all(|other| !meets(one, other));
            assert!(!alone || !out(one), "第{seed}本 {one} \n{}", told(&book));
        }
    }
    assert!(some > 2_000, "{some}");
}

/// 岁数：两处推出来的生日明明凑不到一起的，至少挂出一处；挂出来的，总有一处和它凑不到一起。
#[test]
fn every_pair_of_ages_is_covered_by_the_gaps() {
    let ages = [17, 18, 19, 21, 24];
    let words = ["十七岁", "十八岁", "十九岁", "二十一岁", "二十四岁"];
    let mut values: Vec<(Attribute, &str)> = words.iter().map(|word| (Age, *word)).collect();
    values.push((Appearance, "圆脸"));
    let (mut some, mut none) = (0, 0);
    for seed in 1..=6_000 {
        let Tangle {
            mut book,
            net,
            items,
        } = tangle(seed, &values, false);
        for fact in &mut book.facts {
            fact.age_basis = AgeBasis::Full;
        }
        let hung = hung(&book, Rule::Age);
        let out = |nth: usize| hung.iter().any(|one| one.0 == items[nth].0);
        // 周岁：生日在几年前到几年零三百六十五天前。历法换来换去差得出一年，留出余地。
        let apart = |one: usize, other: usize, slack: i64| {
            let (Some(young), Some(old)) = (ages.get(items[one].1), ages.get(items[other].1))
            else {
                return false;
            };
            let gap = |from: usize, to: usize| net.0[from + 1][to + 1];
            let most = (old - young + 1) * 365 + slack;
            let least = (old - young - 1) * 365 - slack;
            gap(one, other) > most || -gap(other, one) < least
        };
        for one in 0..items.len() {
            for other in 0..items.len() {
                if one != other && apart(one, other, 370) {
                    let shown = format!("第{seed}本 \n{}", told(&book));
                    assert!(out(one) || out(other), "{one} {other} {shown}");
                    some += 1;
                }
            }
            if out(one) {
                let clash = (0..items.len()).any(|other| other != one && apart(one, other, -8));
                assert!(clash, "第{seed}本 {one} \n{}", told(&book));
            } else {
                none += 1;
            }
        }
    }
    assert!(some > 1_000 && none > 1_000, "{some} {none}");
}

/// 随便一本小书，前头多写一条不相干的、章的先后全换过，挂出来的总是那几条。
#[test]
fn who_comes_first_never_matters() {
    let values = [
        (Alive, "战死"),
        (Whereabouts, "茶馆"),
        (Whereabouts, "渡口"),
        (Possession, "怀表丢了"),
        (Possession, "掏出怀表"),
        (Possession, "怀表找回来了"),
        (Appearance, "圆脸"),
    ];
    let mut some = 0;
    for seed in 1..=4_000 {
        let Tangle {
            mut book, items, ..
        } = tangle(seed, &values, false);
        let mut dice = Dice::new(seed + 1);
        let all = |book: &Book| {
            let shapes = shape(&book.run());
            let mut all: Vec<(Rule, Item)> = shapes
                .into_iter()
                .filter(|one| one.0 != Rule::Place)
                .flat_map(|one| one.2.into_iter().map(move |item| (one.0, item)))
                .collect();
            all.sort_unstable();
            all
        };
        let first = all(&book);
        some += first.len();
        let face = book.fact(1, "周敏", Appearance, "长脸", dice.pick(&SPELLED).0);
        let from = dice.pick(&items).0;
        book.after(face, from);
        // 新添的那一条只牵着一头，不会让别的更清楚，也不该让别的更糊涂。
        assert_eq!(all(&book), first, "第{seed}本 \n{}", told(&book));
        book.chapters.reverse();
        assert_eq!(all(&book), first, "第{seed}本倒过来");
    }
    assert!(some > 1_000, "{some}");
}
