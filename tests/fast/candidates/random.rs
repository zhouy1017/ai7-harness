//! 随机造出来的书：人、日子、地方都先定好，再照着写事实，所以一定没有矛盾，一条也不该出。
//! 再往里埋一处，就该正好出那一条。

use std::collections::BTreeSet;

use ai7_protocol::work::archive::{AgeBasis, Attribute::*, Layer};
use ai7_reading::candidates::{Item, Reason, Rule};

use super::{Book, Dice, unchecked};

const CITIES: [&str; 8] = [
    "汉口", "重庆", "长沙", "宜昌", "上海", "南京", "昆明", "桂林",
];
const HOMES: [&str; 4] = ["籍贯|苏州", "籍贯|宁波", "籍贯|湘潭", "籍贯|巴县"];
const JOBS: [&str; 6] = ["学徒", "账房", "教员", "报社编辑", "药铺掌柜", "邮差"];
const THINGS: [&str; 6] = ["怀表", "钢笔", "皮箱", "口琴", "手摇留声机", "枪"];

/// 人人查得到的几个农历日子，和它们在公历的哪一天。
const LUNAR_DAYS: [(&str, (i64, i64, i64)); 8] = [
    ("农历1937-08-15", (1937, 9, 19)),
    ("农历1938-01-01", (1938, 1, 31)),
    ("农历1938-闰07-01", (1938, 8, 25)),
    ("1938-01-30", (1938, 1, 30)),
    ("农历1937-05-29", (1937, 7, 7)),
    ("农历1939-01-01", (1939, 2, 19)),
    ("农历1940-05-05", (1940, 6, 10)),
    ("农历1941-08-15", (1941, 10, 5)),
];

/// 最早从哪一年数起。
const SINCE: i64 = 1860;

/// 从那年元旦数起的第几天。
fn day(year: i64, month: i64, date: i64) -> i64 {
    let leap = |year: i64| year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let years: i64 = (SINCE..year).map(|year| 365 + i64::from(leap(year))).sum();
    let months: i64 = (1..month).map(|month| length(leap(year), month)).sum();
    years + months + date - 1
}

fn length(leap: bool, month: i64) -> i64 {
    match month {
        2 => 28 + i64::from(leap),
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn date(at: i64) -> (i64, i64, i64) {
    let mut year = SINCE;
    while day(year + 1, 1, 1) <= at {
        year += 1;
    }
    let mut month = 1;
    while month < 12 && day(year, month + 1, 1) <= at {
        month += 1;
    }
    (year, month, at - day(year, month, 1) + 1)
}

/// 用当时的年号写。
fn reign(year: i64) -> String {
    let (name, before) = match year {
        1912.. => ("民国", 1911),
        1909..=1911 => ("宣统", 1908),
        1875..=1908 => ("光绪", 1874),
        _ => ("同治", 1861),
    };
    format!("{name}{}", year - before)
}

struct Person {
    name: String,
    male: bool,
    born: i64,
    died: Option<i64>,
    home: usize,
    /// 哪几天换了差事，各换成什么。
    jobs: Vec<(i64, &'static str)>,
    /// 一样东西，哪天丢的，哪天找回来的。
    thing: &'static str,
    lost: Option<(i64, Option<i64>)>,
    /// 哪天没了左腿。
    leg: Option<i64>,
}

impl Person {
    fn alive(&self, at: i64) -> bool {
        self.died.is_none_or(|died| at < died)
    }

    fn job(&self, at: i64) -> &'static str {
        self.jobs.iter().rev().find(|job| job.0 <= at).unwrap().1
    }
}

struct World {
    book: Book,
    dice: Dice,
    people: Vec<Person>,
    /// 谁是谁的什么人。
    kin: Vec<(usize, usize, &'static str)>,
    /// 写过的叙述，各在哪一天。
    written: Vec<(Item, i64)>,
}

/// 一家几口。
const FAMILY: usize = 8;
const FIRST: i64 = 1932;
const LAST: i64 = 1946;

/// 每五天换一个地方。
fn city(who: usize, at: i64) -> &'static str {
    CITIES[(who as i64 * 3 + at / 5) as usize % CITIES.len()]
}

impl World {
    fn new(seed: u64, entries: usize) -> Self {
        let mut world = Self {
            book: Book::default(),
            dice: Dice::new(seed),
            people: Vec::new(),
            kin: Vec::new(),
            written: Vec::new(),
        };
        for family in 0..4 {
            world.family(family);
        }
        for _ in 0..entries {
            world.write();
        }
        // 丢了又找回来的，书里总要交代一句。
        for who in 0..world.people.len() {
            let one = &world.people[who];
            if let Some((_, Some(found))) = one.lost
                && one.alive(found)
            {
                let (name, value) = (one.name.clone(), format!("{}|失而复得", one.thing));
                world.exact(20, &name, Possession, &value, found);
            }
        }
        world
    }

    /// 祖父、父母、叔叔、三个孩子，最后是曾祖父。
    fn family(&mut self, family: usize) {
        let first = self.people.len();
        let root = 1890 + family as i64;
        let births = [
            root,
            root + 20,
            root + 21,
            root + 23,
            root + 40,
            root + 42,
            root + 45,
            root - 22,
        ];
        let males = [
            true,
            true,
            false,
            true,
            self.dice.below(2) == 0,
            self.dice.below(2) == 0,
            self.dice.below(2) == 0,
            true,
        ];
        for (nth, (year, male)) in births.into_iter().zip(males).enumerate() {
            // 全年随机抽取，包含春节以前和年末。
            let born = self.dice.between(day(year, 1, 1), day(year + 1, 1, 1) - 1);
            let mut jobs = vec![(0, *self.dice.pick(&JOBS))];
            if self.dice.below(2) == 0 {
                // 年头换的差事：只写到哪一年的也说得清。
                jobs.push((
                    day(self.dice.between(FIRST + 1, LAST), 1, 1),
                    *self.dice.pick(&JOBS),
                ));
            }
            let lost = (self.dice.below(2) == 0).then(|| {
                let lost = day(self.dice.between(FIRST, LAST - 4), 6, 1);
                (lost, (self.dice.below(2) == 0).then_some(lost + 400))
            });
            self.people.push(Person {
                name: format!("甲{family}乙{nth}"),
                male,
                born,
                died: (nth % 7 == 0 || self.dice.below(5) == 0)
                    .then(|| day(self.dice.between(LAST - 6, LAST), 5, 5)),
                home: self.dice.below(HOMES.len()),
                jobs,
                thing: self.dice.pick(&THINGS),
                lost,
                leg: (self.dice.below(4) == 0)
                    .then(|| day(self.dice.between(FIRST + 1, LAST), 9, 9)),
            });
        }
        let (grand, father, mother, uncle) = (first, first + 1, first + 2, first + 3);
        self.kin.extend([
            (grand, father, "父亲"),
            (grand, uncle, "父亲"),
            (father, grand, "儿子"),
            (father, mother, "丈夫"),
            (mother, father, "妻子"),
            (father, uncle, "哥哥"),
            (uncle, father, "弟弟"),
            (grand, mother, "公公"),
        ]);
        let great = first + 7;
        // 不分长幼、不定男女的，有两种意思的，四代人里都用得上。
        self.kin.extend([
            (great, grand, "父亲"),
            (grand, great, "儿子"),
            (great, father, "祖父"),
            (father, great, "孙子"),
            (father, uncle, "兄弟"),
            (uncle, father, "兄弟"),
            (father, mother, "丈夫"),
            (mother, father, "妻子"),
            (uncle, mother, "小叔子"),
            (mother, uncle, "嫂子"),
        ]);
        for child in first + 4..great {
            let male = self.people[child].male;
            let by = |man, woman| if male { man } else { woman };
            self.kin.extend([
                (father, child, "父亲"),
                (mother, child, "母亲"),
                (grand, child, "祖父"),
                (uncle, child, "叔父"),
                (child, father, by("儿子", "女儿")),
                (child, grand, by("孙子", "孙女")),
                (child, uncle, by("侄子", "侄女")),
                (uncle, child, "叔父"),
                (great, child, "曾祖父"),
                (great, child, "曾祖父"),
                (child, great, by("曾孙", "曾孙女")),
                (child, great, by("曾孙", "曾孙女")),
            ]);
            for younger in child + 1..great {
                let elder = by("哥哥", "姐姐");
                let small = if self.people[younger].male {
                    "弟弟"
                } else {
                    "妹妹"
                };
                self.kin.extend([
                    (child, younger, elder),
                    (younger, child, small),
                    (child, younger, by("兄弟", "姐妹")),
                    (
                        younger,
                        child,
                        if self.people[younger].male {
                            "兄弟"
                        } else {
                            "姐妹"
                        },
                    ),
                ]);
            }
        }
    }

    /// 那一天用一种说法写出来：历法、粗细都随便挑。
    fn spell(&mut self, at: i64) -> String {
        let (year, month, date) = date(at);
        if let Some((text, _)) = LUNAR_DAYS.iter().find(|one| one.1 == (year, month, date)) {
            return (*text).into();
        }
        match self.dice.below(12) {
            0..=5 => format!("{year}-{month:02}-{date:02}"),
            6 => format!("{year}-{month:02}"),
            7 => year.to_string(),
            8 => format!("民国{}", year - 1911),
            9 => format!("{year}-01..{year}-12"),
            10 => format!(
                "{year}-{month:02}-{date:02} {}",
                self.dice.pick(&["上午", "下午", "晚上"])
            ),
            _ => format!("民国{}-{month:02}-{date:02}", year - 1911),
        }
    }

    fn gap(&mut self, from: i64, at: i64) -> String {
        let days = at - from;
        let months = (days.abs() + 15) / 30;
        if (2..=11).contains(&months) && self.dice.below(2) == 0 {
            format!("{:+}个月", months * days.signum())
        } else if days.abs() > 365 && self.dice.below(3) == 0 {
            format!("{:+}年", date(at).0 - date(from).0)
        } else {
            format!("{days:+}天")
        }
    }

    /// 给刚写的这一条配上时间：写日子，或者从写过的哪一条算起，或者两样都写，或者不写。
    fn time(&mut self, item: Item, at: i64, narrated: bool) {
        let text = match self.dice.below(10) {
            0 => String::new(),
            1..=3 if !self.written.is_empty() => {
                let mut pick = *self.dice.pick(&self.written);
                // 多挑几回，挑个离得近的，说法多一些。
                for _ in 0..30 {
                    let next = *self.dice.pick(&self.written);
                    if (next.1 - at).abs() < (pick.1 - at).abs() {
                        pick = next;
                    }
                }
                self.book.after(item, pick.0);
                self.gap(pick.1, at)
            }
            _ => self.spell(at),
        };
        let time = match item {
            Item::Fact(at) => &mut self.book.facts[at].time,
            Item::Event(at) => &mut self.book.events[at].time,
            Item::Proposal(_) => unreachable!(),
        };
        *time = super::written(&text);
        if narrated {
            self.written.push((item, at));
        }
    }

    fn moment(&mut self) -> i64 {
        if self.dice.below(10) == 0 {
            let (year, month, date) = self.dice.pick(&LUNAR_DAYS).1;
            return day(year, month, date);
        }
        // 都落在三月以后，虚岁好算。
        day(
            self.dice.between(FIRST, LAST),
            self.dice.between(3, 12),
            self.dice.between(1, 28),
        )
    }

    /// 写一条：谁、哪一天、哪一章都随便挑，章和日子没有关系，倒叙到处都是。
    fn write(&mut self) {
        let mut at = self.moment();
        let chapter = self.dice.between(1, 40) as u32;
        let who = self.dice.below(self.people.len());
        let layer = *self.dice.pick(&[
            Layer::Narration,
            Layer::Narration,
            Layer::Narration,
            Layer::Dialogue,
            Layer::Memory,
        ]);
        let person = &self.people[who];
        let (name, alive, male) = (person.name.clone(), person.alive(at), person.male);
        let steady = person.jobs.iter().all(|job| job.1 == person.jobs[0].1);
        let mut basis = AgeBasis::Unknown;
        let (attribute, value) = match self.dice.below(11) {
            0 | 1 if alive && at > person.born + 800 => {
                let ((year, month, date_), (first, born, birthday)) = (date(at), date(person.born));
                let full = year - first - i64::from((month, date_) < (born, birthday));
                let value = match self.dice.below(6) {
                    0 if month >= 3 && born >= 3 => {
                        basis = AgeBasis::Nominal;
                        (year - first + 1).to_string()
                    }
                    1 => {
                        basis = AgeBasis::Full;
                        full.to_string()
                    }
                    2 => format!("{}-{}", full / 10 * 10, full / 10 * 10 + 9),
                    3 => format!("{}-{}", full - 1, full + 2),
                    4 => format!("{}-{}", full, full + 1),
                    _ => full.to_string(),
                };
                (Age, value)
            }
            2 => {
                let (year, month, date) = date(person.born);
                let value = match self.dice.below(3) {
                    0 => year.to_string(),
                    1 => format!("{year}-{month:02}-{date:02}"),
                    _ if year < 1912 && month <= 2 => format!("{year}-{month:02}"),
                    _ => reign(year),
                };
                (Birth, value)
            }
            3 | 4 if alive => (Whereabouts, city(who, at).to_owned()),
            5 if alive => (Role, person.job(at).to_owned()),
            6 => {
                let home = HOMES[person.home];
                (Origin, home.to_owned())
            }
            7 if alive => {
                let thing = person.thing;
                let value = match person.lost {
                    Some((lost, _)) if at == lost => format!("{thing}|失去"),
                    Some((lost, None)) if at > lost => format!("{thing}|失去"),
                    Some((lost, Some(found))) if at > lost && at < found => {
                        format!("{thing}|失去")
                    }
                    Some((_, Some(found))) if at >= found && at < found + 60 => {
                        format!("{thing}|失而复得")
                    }
                    _ => format!("{thing}|在手"),
                };
                (Possession, value)
            }
            8 if alive => {
                let value = match person.leg {
                    Some(lost) if at >= lost => "左腿|失去",
                    _ => *self.dice.pick(&["左腿|完好", "左腿|伤病", "双目|完好"]),
                };
                (Health, value.to_owned())
            }
            9 => (Address, if male { "男|不明" } else { "女|不明" }.to_owned()),
            _ if alive => {
                if self.dice.below(3) == 0 {
                    (Alive, "在世".to_owned())
                } else {
                    let place = if self.dice.below(2) == 0 {
                        city(who, at)
                    } else {
                        ""
                    };
                    let item =
                        self.book
                            .event(chapter, &format!("{name}写信"), &[&name], place, "");
                    return self.time(item, at, true);
                }
            }
            _ => {
                if self.dice.below(2) == 0 {
                    let item = self
                        .book
                        .event(chapter, &format!("给{name}上坟"), &[], "", "");
                    return self.time(item, at, true);
                }
                at = person.died.unwrap();
                (Alive, "死亡".to_owned())
            }
        };
        let item = if self.dice.below(6) == 0 {
            let (one, other, term) = *self.dice.pick(&self.kin);
            let (one, other) = (
                self.people[one].name.clone(),
                self.people[other].name.clone(),
            );
            self.book.kin(chapter, &one, &other, term)
        } else {
            self.book.fact(chapter, &name, attribute, &value, "")
        };
        let fact = self.book.facts.last_mut().unwrap();
        (fact.layer, fact.age_basis) = (layer, basis);
        // 岁数和物件精确到日，写过死期的人在场也写清日子。换过差事的写清是哪一年：光说“四十年代”“那几年”，规则分不清是换了还是写错了，会留着。
        if fact.attribute == Age
            || matches!(fact.attribute, Alive | Possession | Health | Whereabouts)
                && (!alive || person.died.is_some() || fact.attribute == Possession)
        {
            let (y, m, d) = date(at);
            fact.time = super::written(&format!("{y}-{m:02}-{d:02}"));
        } else if fact.attribute == Role && !steady {
            fact.time = super::written(&date(at).0.to_string());
        } else {
            self.time(item, at, layer == Layer::Narration);
        }
    }

    /// 叙述里一条写明了哪一天的。
    fn exact(
        &mut self,
        chapter: u32,
        name: &str,
        attribute: ai7_protocol::work::archive::Attribute,
        value: &str,
        at: i64,
    ) -> Item {
        let (year, month, date) = date(at);
        self.book.fact(
            chapter,
            name,
            attribute,
            value,
            &format!("{year}-{month:02}-{date:02}"),
        )
    }
}

/// 六十本各不相同的书，没有矛盾的一条不出；写了时间的都读懂了，不是靠看不懂才不出。
#[test]
fn a_consistent_book_has_no_candidates() {
    for seed in 1..=60 {
        let world = World::new(seed, 400);
        let report = world.book.run();
        let shown = |item: &Item| match item {
            Item::Fact(at) => format!("{:#?}", world.book.facts[*at]),
            Item::Event(at) => format!("{:#?}", world.book.events[*at]),
            Item::Proposal(_) => String::new(),
        };
        if let Some(one) = report.candidates.first() {
            let ends: Vec<String> = one.items.iter().chain(&one.against).map(shown).collect();
            panic!("第{seed}本：{one:#?}\n{}", ends.join("\n"));
        }
        assert!(report.alarms.is_empty() && report.unfinished.is_empty());
        for one in &report.unchecked {
            let odd = matches!(
                one.reason,
                Reason::Unread
                    | Reason::Uncertain
                    | Reason::Backwards
                    | Reason::Value
                    | Reason::NoAnchor
            );
            assert!(
                !odd,
                "第{seed}本 {:?} {:?}：{}",
                one.rule,
                one.reason,
                shown(&one.items[0])
            );
        }
        // 真的在比：岁数十条里至少有八条进了对账，地点至少有一半写到了哪一天。
        let count = |attribute| {
            world
                .book
                .facts
                .iter()
                .filter(|fact| fact.attribute == attribute)
                .count()
        };
        let ages = count(Age) + count(Birth);
        let left: usize = [Reason::NoTime, Reason::Apart]
            .map(|reason| unchecked(&report, Rule::Age, reason).len())
            .iter()
            .sum();
        assert!(left * 5 <= ages, "第{seed}本 {left}/{ages}");
        let left: usize = [Reason::NoTime, Reason::Apart, Reason::Coarse]
            .map(|reason| unchecked(&report, Rule::Place, reason).len())
            .iter()
            .sum();
        assert!(
            left * 10 <= (count(Whereabouts) + world.book.events.len()) * 7,
            "第{seed}本 {left}"
        );
    }
}

/// 没有矛盾的书里埋一处，正好出那一处，不多不少。
#[test]
fn one_planted_contradiction_is_the_only_candidate() {
    for seed in 1..=42 {
        let mut world = World::new(seed, 400);
        let who = world.dice.below(world.people.len());
        let name = world.people[who].name.clone();
        let at = day(1937, 6, 15);
        let (rule, items): (Rule, Vec<Item>) = match seed % 7 {
            0 => {
                // 写明哪年生的有两处，参照就是它。
                let born = date(world.people[who].born).0.to_string();
                world.exact(1, &name, Birth, &born, at);
                world.exact(2, &name, Birth, &born, at);
                let wrong = world.exact(33, &name, Age, "99", at);
                (Rule::Age, vec![wrong])
            }
            1 => {
                let known = world.exact(3, &name, Whereabouts, city(who, at), at);
                let other = world.exact(30, &name, Whereabouts, city(who, at + 5), at);
                (Rule::Place, vec![known, other])
            }
            2 => {
                let start = world.exact(2, &name, Origin, HOMES[world.people[who].home], at);
                let late = world.exact(12, &name, Origin, HOMES[world.people[who].home], at + 100);
                world.book.facts.last_mut().unwrap().time = super::written("+5天");
                let (year, month, date) = date(at + 100);
                world
                    .book
                    .also_on(late, &format!("{year}-{month:02}-{date:02}"));
                world.book.after(late, start);
                (Rule::Order, vec![start, late])
            }
            3 => {
                // 祖父先死，三年后又听说了什么。书里可能早写过他死了，对照的是最早那一处。
                let grand = who / FAMILY * FAMILY;
                let name = world.people[grand].name.clone();
                world.exact(5, &name, Alive, "死亡", world.people[grand].died.unwrap());
                let back = world.exact(6, &name, Alive, "在世", day(LAST + 4, 5, 5));
                (Rule::Life, vec![back])
            }
            4 => {
                let grand = who / FAMILY * FAMILY;
                let (one, other) = (
                    world.people[grand].name.clone(),
                    world.people[grand + 4].name.clone(),
                );
                world.book.kin(7, &one, &other, "祖父");
                world.book.kin(8, &one, &other, "祖父");
                (Rule::Kin, vec![world.book.kin(9, &one, &other, "舅父")])
            }
            5 => {
                let lost = world.exact(7, &name, Possession, "玉佩|失去", at);
                (
                    Rule::Thing,
                    vec![
                        lost,
                        world.exact(4, &name, Possession, "玉佩|在手", at + 700),
                    ],
                )
            }
            _ => {
                world.exact(1, &name, Origin, HOMES[world.people[who].home], at);
                (
                    Rule::Identity,
                    vec![world.exact(14, &name, Origin, "籍贯|天水", at)],
                )
            }
        };
        let report = world.book.run();
        assert_eq!(
            report.candidates.len(),
            1,
            "第{seed}本 {rule:?} {:#?}",
            report.candidates
        );
        let one = &report.candidates[0];
        let inside: BTreeSet<Item> = one.items.iter().chain(&one.against).copied().collect();
        assert!(
            one.rule == rule && items.iter().all(|item| inside.contains(item)),
            "第{seed}本 {one:#?}"
        );
    }
}

/// 乱写一气的书：每条事实在每条规则下最多挂一次，总数有顶，一条不丢，键不重样。
#[test]
fn a_hopeless_book_stays_within_bounds() {
    let words: [(ai7_protocol::work::archive::Attribute, &[&str]); 10] = [
        (Age, &["17", "40", "30", "20-24", "更正|50"]),
        (Birth, &["1920", "农历民国9-12", "光绪20", "1899"]),
        (Alive, &["死亡", "在世", "原来没死", "传闻已死"]),
        (Whereabouts, &["汉口", "重庆", "长沙"]),
        (
            Health,
            &["左腿|失去", "左腿|完好", "双目|失去", "双目|完好"],
        ),
        (
            Possession,
            &["怀表|失去", "怀表|在手", "怀表|失而复得", "金怀表|在手"],
        ),
        (Role, &["文书", "连长", "教员"]),
        (Address, &["女|2", "女|3", "男|不明", "女|不明"]),
        (Origin, &["籍贯|苏州", "籍贯|宁波", "籍贯|绍兴"]),
        (Kinship, &["父亲", "舅父", "哥哥", "儿子", "祖父"]),
    ];
    let times = [
        "1937",
        "1938-03-05",
        "+3天",
        "+1年",
        "-1天",
        "",
        "1938-03-05 上午",
        "1940-10",
        "未知1",
    ];
    for seed in 1..=40 {
        let mut dice = Dice::new(seed);
        let mut book = Book::default();
        for _ in 0..300 {
            let chapter = dice.between(1, 6) as u32;
            let name = format!("人{}", dice.below(5));
            let (attribute, values) = *dice.pick(&words);
            let (value, time) = (*dice.pick(values), *dice.pick(&times));
            let layer = *dice.pick(&[Layer::Narration, Layer::Narration, Layer::Dialogue]);
            let item = if attribute == Kinship {
                let other = format!("人{}", dice.below(5));
                book.kin(chapter, &name, &other, value)
            } else {
                book.fact(chapter, &name, attribute, value, "")
            };
            let fact = book.facts.last_mut().unwrap();
            fact.layer = layer;
            fact.time = super::written(time);
            if dice.below(3) > 0 {
                let from = Item::Fact(dice.below(book.facts.len()));
                book.after(item, from);
            }
            if dice.below(8) == 0 {
                book.dated(item, "1939-01-01");
            }
        }
        let report = book.run();
        let mut hung = BTreeSet::new();
        let mut keys = BTreeSet::new();
        for one in &report.candidates {
            assert!(
                !one.items.is_empty() && !one.against.is_empty(),
                "第{seed}本 {one:#?}"
            );
            assert!(keys.insert(&one.key), "第{seed}本有两条键一样");
            for item in &one.items {
                assert!(
                    hung.insert((one.rule, *item)),
                    "第{seed}本 {item:?} 挂了两次 {:?}",
                    one.rule
                );
            }
            // 两头的原文位置一处不少。
            for item in one.items.iter().chain(&one.against) {
                assert!(one.places.contains(&book.place_of(*item)));
            }
        }
        assert!(report.candidates.len() > 50 && report.candidates.len() <= book.facts.len() * 7);
        let covered: usize = report.batches.iter().map(|batch| batch.len()).sum();
        assert_eq!(covered, report.candidates.len());
    }
}

/// 认不出的话、对不上号的序号、倒着的位置、大得没边的数：都不能崩，也不当成矛盾的依据丢掉别的。
#[test]
fn nonsense_never_breaks_it() {
    let marks: Vec<char> = "零一二三四五六七八九十百千万两几半多0123456789-/~、约近不到过出头岁周虚年月日号正腊闰初廿前后次隔第天个星期：:，。“”‘’（）()《》！？!?；;、·—…～ \u{3000}叫为之一没未能不再也无民国光绪至元甲子午丁丑春夏秋冬除夕中秋上下早晚点时死活丢找回左腿眼的是父哥叔二姐".chars().collect();
    let kinds = [
        Age,
        Birth,
        Alive,
        Whereabouts,
        Health,
        Possession,
        Role,
        Address,
        Origin,
        Kinship,
    ];
    for seed in 1..=30 {
        let mut dice = Dice::new(seed);
        let mut book = Book::default();
        let text = |dice: &mut Dice| {
            let count = dice.below(14);
            (0..count).map(|_| *dice.pick(&marks)).collect::<String>()
        };
        for at in 0..200 {
            let name = format!("人{}", dice.below(3));
            let (value, time) = (text(&mut dice), text(&mut dice));
            book.fact(1 + at % 5, &name, *dice.pick(&kinds), &value, &time);
            let place = book.facts.last_mut().unwrap().at.as_mut().unwrap();
            (place.start, place.end) = (dice.below(90) as u32, dice.below(90) as u32);
            let end = |dice: &mut Dice| match dice.below(3) {
                0 => Item::Fact(dice.below(400)),
                1 => Item::Event(dice.below(400)),
                _ => Item::Proposal(dice.below(400)),
            };
            let pair = (end(&mut dice), end(&mut dice));
            book.since.push(pair);
            let other = book.who(1, "人0");
            book.kin.push((dice.below(400), other));
            let ends = [
                Item::Fact(dice.below(book.facts.len())),
                Item::Fact(dice.below(book.facts.len())),
            ];
            book.propose(Rule::Other, &ends, &value);
        }
        for value in [
            "99999999999999999999年",
            "九千九百九十九万亿年后",
            "9999-12-31",
            "1年1月1日",
            "公元前9999年",
            "第9999999999年",
        ] {
            book.fact(1, "人1", Birth, value, value);
            book.fact(1, "人1", Age, "九十九万九千岁", value);
        }
        book.facts[0].at = None;
        book.run();
        // 一章都没给，也算得出来，只是先后不照稿子。
        book.chapters.clear();
        let report = book.run();
        assert_eq!(
            report
                .batches
                .iter()
                .map(|batch| batch.len())
                .sum::<usize>(),
            report.candidates.len()
        );
    }
}

/// 没给原文位置的照样对账，说清有几处取不到。
#[test]
fn a_fact_without_a_place_is_counted() {
    let mut book = Book::default();
    let death = book.fact(3, "老魏", Alive, "死亡", "1939");
    let back = book.fact(5, "老魏", Whereabouts, "茶馆", "1942");
    book.facts[1].at = None;
    let report = book.run();
    let one = &report.candidates[0];
    assert_eq!(
        (&one.items[..], &one.against[..]),
        (&[back][..], &[death][..])
    );
    assert_eq!(
        (one.unplaced, &one.places[..]),
        (1, &[book.place_of(death)][..])
    );
}
