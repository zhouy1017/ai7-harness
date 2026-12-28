//! 改这段：增减清单、改动幅度、接缝和标点。全是提示。

use ai7_documents::check::{
    Check, Hint, HintWhy, ItemKind, Person, Report, Rewrite, State, check_rewrite,
};
use ai7_protocol::work::terms::Seal;

const PEOPLE: [Person; 3] = [
    Person {
        names: &["林晚", "林老师"],
    },
    Person {
        names: &["林晚秋"]
    },
    Person {
        names: &["周砚", "周"],
    },
];
const TITLES: [&str; 1] = ["雪夜无人归"];

fn rewrite<'a>(old: &'a str, new: &'a str) -> Rewrite<'a> {
    Rewrite {
        before: "",
        old,
        new,
        after: "",
        fix_only: false,
        people: &PEOPLE,
        titles: &TITLES,
    }
}

/// 清单上的每一条：哪一种、原来那里写的、改过以后那里写的。
fn changes(old: &str, new: &str) -> Vec<(HintWhy, String, String)> {
    let report = check_rewrite(&rewrite(old, new));
    let listed = report.hints.into_iter().filter(|hint| {
        use HintWhy::{Added, Moved, Removed};
        matches!(hint.why, Added(_) | Removed(_) | Moved(_))
    });
    listed
        .map(|hint| {
            let was = hint.old.expect("比对改写的都带原来那一处");
            assert_eq!(was.range.slice(old).unwrap(), was.words);
            assert_eq!(hint.at[0].range.slice(new).unwrap(), hint.at[0].words);
            (hint.why, was.words, hint.at[0].words.clone())
        })
        .collect()
}

fn one(why: HintWhy, was: &str, now: &str) -> Vec<(HintWhy, String, String)> {
    vec![(why, was.to_owned(), now.to_owned())]
}

#[test]
fn what_came_and_went_is_listed_one_by_one() {
    use HintWhy::{Added, Moved, Removed};
    use ItemKind::{Date, Negation, Number, Person, Title};
    for (old, new, listed) in [
        ("林晚推开门。", "周砚推开门。", {
            let mut both = one(Added(Person), "林晚", "周砚");
            both.extend(one(Removed(Person), "林晚", "周砚"));
            both
        }),
        (
            "她推开门。",
            "林晚推开门。",
            one(Added(Person), "她", "林晚"),
        ),
        // 名字套名字的，认长的。
        ("林晚秋推开门。", "林晚推开门。", {
            let mut both = one(Added(Person), "林晚秋", "林晚");
            both.extend(one(Removed(Person), "林晚秋", "林晚"));
            both
        }),
        (
            "她读过《雪夜无人归》。",
            "她读过这本书。",
            one(Removed(Title), "《雪夜无人归》", "这本书"),
        ),
        ("他欠了三千元。", "他欠了五千元。", {
            let mut both = one(Added(Number), "三千", "五千");
            both.extend(one(Removed(Number), "三千", "五千"));
            both
        }),
        ("他不去。", "他去。", one(Removed(Negation), "不", "")),
        ("他去。", "他没去。", one(Added(Negation), "", "没")),
        // 单看一段认不出的“不”，比着看才知道多了。
        ("他管孩子。", "他不管孩子。", one(Added(Negation), "", "不")),
        // 字没有多也没有少，否定的换了人。
        (
            "他不去，我去。",
            "他去，我不去。",
            one(Moved(Negation), "不", "不"),
        ),
        (
            "林晚打了周砚。",
            "周砚打了林晚。",
            one(Moved(Person), "林晚", "林晚"),
        ),
    ] {
        let found = changes(old, new);
        for expected in &listed {
            let same = |one: &&(HintWhy, String, String)| one.0 == expected.0;
            assert!(
                found.iter().any(|one| same(&one)),
                "{old} → {new}：{found:?}"
            );
        }
        assert_eq!(found.len(), listed.len(), "{old} → {new}：{found:?}");
    }
    let dates = changes("一九三七年三月，他走了。", "一九三八年三月，他走了。");
    assert_eq!(dates.len(), 2, "{dates:?}");
    assert!(dates.iter().any(|one| one.0 == Added(Date)));
    assert!(dates.iter().any(|one| one.0 == Removed(Date)));
}

/// 标点和字面写法不算变。
#[test]
fn another_way_of_writing_the_same_thing_is_not_a_change() {
    for (old, new) in [
        ("他等了三十五年。", "他等了35年。"),
        ("他等了35年。", "他等了３５年。"),
        ("一九三七年三月五日，雪。", "1937年3月5日，雪。"),
        // “十、廿、卅”打头的月、日、分，也和前面的年、月、点是一个日期。
        (
            "一九四九年十月一日，桂兰站在村口。",
            "1949年10月1日，桂兰站在村口。",
        ),
        ("一九四九年十一月，雪。", "1949年11月，雪。"),
        ("一九四九年十二月，雪。", "1949年12月，雪。"),
        ("十月十日，雪。", "10月10日，雪。"),
        ("十月十五日，雪。", "10月15日，雪。"),
        ("腊月廿三日，十二月卅日。", "腊月23日，12月30日。"),
        ("八月初五，雪。", "8月初5，雪。"),
        ("三点十五分，雪。", "3点15分，雪。"),
        ("来了两百人。", "来了200人。"),
        ("林晚，周砚都没来！", "林晚、周砚都没来。"),
        ("他说：\"不去。\"", "他说：“不去。”"),
        ("他没有去。", "他没去。"),
        // 一个字的称呼太容易撞上别的词，不查。
        ("周围很静。", "附近很静。"),
        ("《雪夜无人归》出版了。", "〈雪夜无人归〉出版了。"),
    ] {
        assert_eq!(changes(old, new), [], "{old} → {new}");
    }
}

#[test]
fn every_change_says_what_happened_in_plain_words() {
    let report = check_rewrite(&rewrite("他不去，林晚去。", "他去。"));
    let mut says: Vec<_> = report.hints.iter().map(|hint| hint.says.as_str()).collect();
    says.sort_unstable();
    assert_eq!(
        says,
        [
            "原文 6 个字，改过以后 2 个字，长短变化比较大。",
            "原文里的人名“林晚”，改过以后没有了。",
            "原文里的否定词“不”，改过以后没有了。",
        ]
    );
    assert_eq!(report.blocks, []);
}

fn count(hints: &[Hint], why: HintWhy) -> usize {
    hints.iter().filter(|hint| hint.why == why).count()
}

/// 字数变化超过三成才提示；只要改错的，动了一半以上的字才提示。标点不算字。
#[test]
fn size_is_flagged_just_past_the_line() {
    let ten = "春风吹过河岸的柳树梢";
    let changed = |new: &str, fix_only| {
        let report = check_rewrite(&Rewrite {
            fix_only,
            ..rewrite(ten, new)
        });
        let size = count(&report.hints, HintWhy::SizeChanged);
        (size, count(&report.hints, HintWhy::FixedTooMuch))
    };
    assert_eq!(ten.chars().count(), 10);
    assert_eq!(changed("春风吹过河岸的", false), (0, 0));
    assert_eq!(changed("春风吹过河岸", false), (1, 0));
    assert_eq!(changed("春风吹过河岸的柳树梢啊啊啊", false), (0, 0));
    assert_eq!(changed("春风吹过河岸的柳树梢啊啊啊啊", false), (1, 0));
    assert_eq!(changed("春风，吹过——河岸的……柳树梢！！！", false), (0, 0));
    assert_eq!(changed("春风吹过河岸甲乙丙丁", true), (0, 0));
    assert_eq!(changed("春风吹过河甲乙丙丁戊", true), (0, 1));
    assert_eq!(changed("春风吹过河甲乙丙丁戊", false), (0, 0));
}

fn seam(before: &str, old: &str, new: &str, after: &str) -> Vec<(HintWhy, String)> {
    let report = check_rewrite(&Rewrite {
        before,
        after,
        ..rewrite(old, new)
    });
    let flaws = report.hints.into_iter().filter(|hint| {
        use HintWhy::{DoubledMarks, Repeated, Unpaired};
        matches!(hint.why, Repeated | DoubledMarks | Unpaired)
    });
    flaws.map(|hint| (hint.why, hint.says)).collect()
}

#[test]
fn a_bad_seam_is_shown_and_an_old_flaw_is_not() {
    use HintWhy::{DoubledMarks, Repeated, Unpaired};
    let whys =
        |flaws: Vec<(HintWhy, String)>| flaws.into_iter().map(|one| one.0).collect::<Vec<_>>();
    // 前后接起来重了。
    let twice = seam("那天夜里，她推开了", "窗。", "推开了窗。", "风很大。");
    assert_eq!(whys(twice.clone()), [Repeated]);
    assert!(twice[0].1.contains("“推开了”"), "{twice:?}");
    assert_eq!(
        whys(seam("她", "走了，", "走到河边，河边", "河边有一棵树。")),
        [Repeated]
    );
    // 整段删掉，剩下的两头接到一起。
    assert_eq!(whys(seam("她推开门，", "风很大，", "", "推开门。")), []);
    assert_eq!(
        whys(seam("她推开门", "，风很大，", "", "推开门。")),
        [Repeated]
    );
    // 叠字、数字和本来就重的不算。
    assert_eq!(whys(seam("她慢", "慢地走。", "慢走着。", "")), []);
    assert_eq!(whys(seam("共 1", "0 人", "1 人", "")), []);
    assert_eq!(whys(seam("好，好", "好休息。", "好歇着。", "")), []);
    assert_eq!(
        whys(seam("她想，她想", "她想不通。", "她想不明白。", "")),
        []
    );
    // 标点。
    assert_eq!(
        whys(seam("她走了，", "又回来。", "，又回来。", "")),
        [DoubledMarks]
    );
    assert_eq!(
        whys(seam("她走了", "，", "。", "，又回来。")),
        [DoubledMarks]
    );
    assert_eq!(whys(seam("什么", "？", "？！", "")), []);
    assert_eq!(whys(seam("她走了，，", "又回来。", "又来了。", "")), []);
    assert_eq!(whys(seam("他说：“", "走吧。", "走吧。”", "”")), [Unpaired]);
    assert_eq!(whys(seam("他说：“", "走吧。", "快走。", "”")), []);
    assert_eq!(whys(seam("", "（见附录）", "（见附录", "。")), [Unpaired]);
    assert_eq!(
        whys(seam("他说：“走吧。", "他走了。", "他走远了。", "")),
        []
    );
}

/// 毛病落在后文里的，指到改稿的末尾；前后文里本来就有的，盖不住改稿新添的同一种。
#[test]
fn a_seam_flaw_is_always_shown_inside_the_new_words() {
    let found = |before: &str, old: &str, new: &str, after: &str| {
        let report = check_rewrite(&Rewrite {
            before,
            after,
            ..rewrite(old, new)
        });
        let flaws = report
            .hints
            .into_iter()
            .filter(|hint| matches!(hint.why, HintWhy::DoubledMarks | HintWhy::Unpaired));
        let flaws = flaws.map(|hint| {
            let at = &hint.at[0];
            assert_eq!(at.passage, 0);
            assert_eq!(at.range.slice(new).unwrap(), at.words, "{hint:?}");
            (hint.why, at.range.start, at.range.end)
        });
        flaws.collect::<Vec<_>>()
    };
    use HintWhy::{DoubledMarks, Unpaired};
    // 一半在改稿里，一半在后文里。
    assert_eq!(
        found("", "她走了", "她走远了，", "。风很大。"),
        [(DoubledMarks, 4, 5)]
    );
    // 整个在后文里：改稿删掉了前引号，后引号落了单。
    let [(Unpaired, from, to)] = found("", "他说：“快", "他说快", "走吧，走吧，走吧。”")[..]
    else {
        panic!();
    };
    assert!(from <= to && to == 3, "{from} {to}");
    // 前文里已经有一处“，，”，改稿又添了一处。
    assert_eq!(
        found("她走了，，", "又回来。", "又，，回来。", ""),
        [(DoubledMarks, 1, 3)]
    );
    assert_eq!(found("她走了，，", "又回来。", "又来了。", ""), []);
}

/// 没有人物表就不算查全；换一个字，验讫就对不上。
#[test]
fn a_stamp_holds_for_these_words_only() {
    let change = Rewrite {
        before: "她推开门，",
        after: "风很大。",
        ..rewrite("走了。", "走远了。")
    };
    let report: Report = check_rewrite(&change);
    let stamps = report.stamps();
    let seals: Vec<_> = stamps.iter().map(|one| one.seal()).collect();
    assert_eq!(seals, [Seal::SeamChecked]);
    assert!(stamps[0].holds_rewrite(&change));
    for other in [
        Rewrite {
            new: "走远了！",
            ..change
        },
        Rewrite {
            before: "她推开门",
            new: "，走远了。",
            ..change
        },
        // 改稿一个字没动，前文、后文换了。
        Rewrite {
            before: "她推开窗，",
            ..change
        },
        Rewrite {
            before: "",
            ..change
        },
        Rewrite {
            after: "风很大",
            ..change
        },
    ] {
        assert!(!stamps[0].holds_rewrite(&other), "{other:?}");
    }
    assert!(matches!(report.items[&Check::Changes], State::Done(_)));
    let blind = check_rewrite(&Rewrite {
        people: &[],
        ..change
    });
    let State::Partly(says) = &blind.items[&Check::Changes] else {
        panic!("{:?}", blind.items);
    };
    assert!(says.contains("人名没有查"), "{says}");
}
