//! 条数翻倍，用时大致翻倍：哪种形状的书都不会拖成平方。

use std::time::{Duration, Instant};

use ai7_protocol::work::archive::{Attribute::*, Layer};
use ai7_reading::candidates::{Item, Rule};

use super::{Book, kept};

/// 平常的书：两百个人，各类事实都有，一多半的时间从别处算起。
fn ordinary(count: usize) -> Book {
    let mut book = Book::default();
    for at in 0..count {
        let (chapter, name) = (
            1 + at as u32 * 100 / count as u32,
            format!("人{}", at % 200),
        );
        let year = 1930 + at % 17;
        let time = format!("{year}年{}月{}日", at % 12 + 1, at % 28 + 1);
        match at % 8 {
            0 => book.fact(chapter, &name, Age, &format!("{}岁", year - 1910), &time),
            1 => book.fact(
                chapter,
                &name,
                Whereabouts,
                ["汉口", "重庆"][at % 3 % 2],
                &time,
            ),
            2 => book.fact(chapter, &name, Role, ["文书", "连长"][at % 2], &time),
            3 => book.fact(
                chapter,
                &name,
                Possession,
                ["怀表", "怀表丢了"][at % 5 % 2],
                &time,
            ),
            4 => book.fact(chapter, &name, Health, "左腿骨折", &time),
            5 => book.kin(chapter, &name, &format!("人{}", at % 200 + 200), "父亲"),
            _ => {
                let item = book.event(chapter, "写信", &[&name], "汉口", "三天后");
                book.after(item, Item::Event((at / 4).saturating_sub(1) % (at / 8 + 1)));
                item
            }
        };
    }
    book
}

/// 一个人占了全部，每条都和别的说不到一块儿；嘴里说的、模型提的、以前存的也都多。
fn one_person(count: usize) -> Book {
    let mut book = Book::default();
    for at in 0..count {
        let chapter = 1 + at as u32 * 100 / count as u32;
        match at % 6 {
            0 => book.fact(
                chapter,
                "沈知远",
                Age,
                &format!("{}岁", at % 90 + 1),
                "1937年",
            ),
            1 => book.fact(
                chapter,
                "沈知远",
                Whereabouts,
                &format!("第{at}街"),
                "1938年3月5日",
            ),
            2 => book.fact(chapter, "沈知远", Role, &format!("第{at}号差事"), "1937年"),
            3 => book.fact(
                chapter,
                "沈知远",
                Possession,
                ["怀表", "怀表丢了"][at / 6 % 2],
                &format!("{}年", 1900 + at % 97),
            ),
            4 => book.kin(
                chapter,
                "沈知远",
                &format!("人{}", at % 50),
                ["父亲", "哥哥", "儿子"][at / 6 % 3],
            ),
            _ => book.fact(
                chapter,
                "沈知远",
                Alive,
                ["死了", "活着"][at / 6 % 2],
                &format!("{}年", 1900 + at % 97),
            ),
        };
        if at % 5 == 0 {
            book.facts.last_mut().unwrap().layer = Layer::Dialogue;
        }
        if at % 10 == 9 {
            book.propose(
                Rule::Other,
                &[Item::Fact(at), Item::Fact(at / 2)],
                "说不到一块儿",
            );
        }
    }
    book.known = kept(&book.run());
    book
}

/// 全都同名，各有一条一模一样的矛盾，都处置过；还有一样东西丢了、用了说过许多遍。
fn namesakes(count: usize) -> Book {
    let mut book = Book::default();
    for at in 0..count / 4 {
        let (chapter, name) = (1 + at as u32 % 100, format!("王强#{at}"));
        book.fact(chapter, &name, Alive, "战死", "1939年");
        book.fact(chapter, &name, Whereabouts, "茶馆", "1942年");
        for (value, year) in [("怀表丢了", 1900), ("掏出怀表", 1901)] {
            let time = format!("{}年", year + at % 97);
            book.fact(chapter, "沈知远", Possession, value, &time);
            if at % 3 == 0 {
                book.facts.last_mut().unwrap().layer = Layer::Dialogue;
            }
        }
    }
    book.known = kept(&book.run());
    book
}

/// 一整串“第二天”连到底，末了的日子对不上。
fn one_chain(count: usize) -> Book {
    let mut book = Book::default();
    for at in 0..count {
        let chapter = 1 + at as u32 * 100 / count as u32;
        let item = book.event(
            chapter,
            "赶路",
            &["沈知远"],
            "",
            if at == 0 {
                "1900年1月1日"
            } else {
                "第二天"
            },
        );
        if at > 0 {
            book.after(item, Item::Event(at - 1));
        }
    }
    book.dated(Item::Event(count - 1), "1990-01-01");
    book
}

/// 时间全靠“第二天”牵着：生死、东西、差事、年龄、地点都有。`each` 条归一个人，一个人一串。
fn told_day_by_day(count: usize, each: usize) -> Book {
    let mut book = Book::default();
    for at in 0..count {
        let chapter = 1 + at as u32 * 100 / count as u32;
        let name = format!("人{}", at / each);
        let time = if at % each == 0 {
            "1937年3月5日"
        } else {
            "第二天"
        };
        let (what, value) = match at % 7 {
            0 => (Whereabouts, format!("第{at}街")),
            1 => (Possession, "怀表丢了".to_owned()),
            2 => (Possession, "掏出怀表".to_owned()),
            3 => (Role, format!("第{at}号差事")),
            4 => (Age, format!("{}岁", at % 90 + 1)),
            5 => (Health, "左腿截肢".to_owned()),
            _ => (Alive, ["活着", "战死"][at / 7 % 2].to_owned()),
        };
        let item = book.fact(chapter, &name, what, &value, time);
        if at % each > 0 {
            book.after(item, Item::Fact(at - 1));
        }
    }
    book
}

fn short_chains(count: usize) -> Book {
    told_day_by_day(count, 50)
}

fn one_life_in_a_chain(count: usize) -> Book {
    told_day_by_day(count, count)
}

/// 一个人有许多样东西，叫法一个套着一个，说不准是哪一样的也多。一半是东西，一半是别的。
fn many_things(count: usize) -> Book {
    let mut book = Book::default();
    for at in 0..count {
        let chapter = 1 + at as u32 * 100 / count as u32;
        let name = match at % 5 {
            0 => "望远镜".to_owned(),
            1 => "镜".to_owned(),
            _ => format!("{}号望远镜", at / 10),
        };
        let value = match at / 5 % 4 {
            0 => format!("{name}丢了"),
            1 => format!("掏出{name}"),
            2 => format!("端详{name}"),
            _ => format!("周敏把{name}拿走了"),
        };
        let time = format!("{}年", 1900 + at % 97);
        let what = [Possession, Appearance][at / 20 % 2];
        book.fact(chapter, "沈知远", what, &value, &time);
    }
    book
}

/// 算一遍要多久。
fn spent(book: &Book) -> Duration {
    let start = Instant::now();
    let report = book.run();
    assert!(!report.unchecked.is_empty() || !report.candidates.is_empty());
    start.elapsed()
}

#[test]
fn twice_the_facts_take_about_twice_as_long() {
    for (what, make) in [
        ("平常", ordinary as fn(usize) -> Book),
        ("一个人", one_person),
        ("同名", namesakes),
        ("一长串", one_chain),
        ("一人一串", short_chains),
        ("一个人一长串", one_life_in_a_chain),
        ("许多样东西", many_things),
    ] {
        let (few, many) = (make(2_500), make(10_000));
        let (mut small, mut large) = (Duration::MAX, Duration::MAX);
        // 四倍的条数，照翻倍算是四倍的时间，成平方就是十六倍。中间划线，留出机器忙闲的余地。
        let mut times = f64::MAX;
        // 两头轮着算，各取最快的一遍：机器忙只会算得更慢，多算几遍就露出真正要用的时间；
        // 真成了平方的，算多少遍也还是十六倍。
        for round in 0..12 {
            if round >= 3 && times < 9.0 {
                break;
            }
            (small, large) = (small.min(spent(&few)), large.min(spent(&many)));
            times = large.as_secs_f64() / small.as_secs_f64();
        }
        assert!(times < 9.0, "{what}：{small:?} 到 {large:?}，{times:.1} 倍");
        // 发布版一秒内；这里没有优化，放宽到几倍。
        assert!(
            large < Duration::from_secs(5),
            "{what}：一万条用了 {large:?}"
        );
        println!("{what}：{small:?} 到 {large:?}");
    }
}
