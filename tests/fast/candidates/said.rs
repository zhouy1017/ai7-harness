//! 一句话到底是怎么说的：没能、没有、差点、大约、更正、各种称呼。认反了，真矛盾会不声不响地没了。

use ai7_protocol::work::archive::{AgeBasis, Attribute::*, Layer};
use ai7_reading::candidates::{Item, Kept, Reason, Report, Rule, Tier};

use super::{Book, unchecked};

/// 只该出这一条。
#[track_caller]
fn only(
    book: &Book,
    rule: Rule,
    tier: Tier,
    items: &[Item],
    against: &[Item],
    why: &str,
) -> Report {
    let report = book.run();
    assert_eq!(report.candidates.len(), 1, "{why} {:#?}", report.candidates);
    let one = &report.candidates[0];
    assert_eq!(
        (one.rule, one.tier, &one.items[..], &one.against[..]),
        (rule, tier, items, against),
        "{why}"
    );
    report
}

#[track_caller]
fn nothing(book: &Book, why: &str) -> Report {
    let report = book.run();
    assert!(
        report.candidates.is_empty(),
        "{why} {:#?}",
        report.candidates
    );
    report
}

// ---- 生死 ----

/// 说没活下来的话都是死了：后来又在的出一条，后来又说一遍死了的不算人还在。
#[test]
fn not_coming_back_alive_is_a_death() {
    for value in [
        "没能活着回来",
        "没有活着回来",
        "再没活着回来",
        "没救活",
        "没能救活",
        "没能把他救活",
        "谁也没能把他救活",
        "救不活了，当天就断了气",
        "没能救活，当夜就咽了气",
        "当场死了，没救过来",
        "全队无人生还",
        "没有一个人生还",
        "无一幸存",
        "已不在世",
        "早就不在世了",
        "已经不在人世",
        "撒手人寰",
        "遇难",
        "投江死了",
        "活着的时候常来，去年病逝",
        "不是假死，是真的死了",
    ] {
        for normalized in [None, Some("死亡"), Some("已死亡")] {
            let mut book = Book::default();
            let death = book.fact(3, "老魏", Alive, value, "1939年10月");
            book.facts[0].normalized = normalized.map(Into::into);
            let tea = book.fact(9, "老魏", Whereabouts, "茶馆", "1942年春");
            let report = only(&book, Rule::Life, Tier::Narrated, &[tea], &[death], value);
            assert!(unchecked(&report, Rule::Life, Reason::Value).is_empty());
            // 先写战死，后来又提一句死了：说的是一回事。
            let mut book = Book::default();
            book.fact(3, "老魏", Alive, "战死", "1939年");
            book.fact(9, "老魏", Alive, value, "1942年");
            book.facts[1].normalized = normalized.map(Into::into);
            nothing(&book, value);
        }
    }
}

/// 没死的话还是没死。
#[test]
fn not_dying_is_not_a_death() {
    for value in [
        "没死",
        "没有死",
        "没断气",
        "并没有牺牲",
        "活着回来了",
        "没过多久就救活了",
        "被人救活了",
        "死里逃生",
        "大家都以为他死了，其实还活着",
        "差点死了，好在救活了",
        "幸存",
        "还在世",
        "不但活着，还升了官",
    ] {
        let mut book = Book::default();
        let alive = book.fact(3, "老魏", Alive, value, "1939年");
        book.fact(9, "老魏", Whereabouts, "茶馆", "1942年");
        let report = nothing(&book, value);
        assert!(unchecked(&report, Rule::Life, Reason::Value).is_empty());
        // 真的认成了活着：先死了的，这就是人还在。
        let death = book.fact(1, "老魏", Alive, "战死", "1935年");
        let report = book.run();
        assert_eq!(report.candidates.len(), 1, "{value}");
        assert_eq!(report.candidates[0].against, [death]);
        assert!(report.candidates[0].items.contains(&alive), "{value}");
    }
}

/// 原话说活着、规范值说死了，听谁的都不对：不当他死了，也不当他还在，记下来。
#[test]
fn words_and_their_summary_that_disagree_are_recorded() {
    for (value, normalized) in [("好好地活着", "死亡"), ("当场死了", "活着")] {
        let mut book = Book::default();
        let odd = book.fact(3, "老魏", Alive, value, "1939年");
        book.facts[0].normalized = Some(normalized.into());
        book.fact(9, "老魏", Whereabouts, "茶馆", "1942年");
        let report = nothing(&book, value);
        assert_eq!(unchecked(&report, Rule::Life, Reason::Mismatch), [odd]);
    }
    // 原话没说准的，照旧看规范值；原话明说没准的，规范值说死了也不算。
    let mut book = Book::default();
    let death = book.fact(3, "老魏", Alive, "一去不回", "1939年");
    book.facts[0].normalized = Some("死亡".into());
    let tea = book.fact(9, "老魏", Whereabouts, "茶馆", "1942年");
    only(&book, Rule::Life, Tier::Narrated, &[tea], &[death], "");
    book.facts[0].value = "据说没能活着回来".into();
    let report = nothing(&book, "据说");
    assert_eq!(unchecked(&report, Rule::Life, Reason::Value), [death]);
}

/// 交代了没死，只免掉书中时间在那以前的死，和写在第几章没有关系。
#[test]
fn a_false_death_goes_by_the_time_in_the_book() {
    // 先写结局再倒叙：结局里的死是真的。
    let mut book = Book::default();
    let real = book.fact(1, "老魏", Alive, "病故", "1950年4月");
    book.fact(8, "老魏", Alive, "战死", "1939年");
    book.fact(10, "老魏", Alive, "原来没死，是误传", "1941年");
    book.fact(20, "老魏", Whereabouts, "渡口", "1945年");
    nothing(&book, "误传以后还在");
    let tea = book.fact(28, "老魏", Whereabouts, "茶馆", "1953年");
    let report = only(&book, Rule::Life, Tier::Narrated, &[tea], &[real], "真死");
    assert!(report.candidates[0].kept.is_empty());
    // 先揭底再倒叙：早交代过没死。
    let mut book = Book::default();
    book.fact(1, "老魏", Alive, "原来当年没死，是诈死", "1945年");
    book.fact(5, "老魏", Alive, "被流弹打中死了", "1939年");
    book.fact(9, "老魏", Whereabouts, "茶馆", "1946年");
    nothing(&book, "先揭底");
}

/// 交代没死的那句没写时间，或者分不清先后：不替书里圆，照出，说明为什么留着。
#[test]
fn a_false_death_without_a_time_is_kept_with_a_reason() {
    for (told, sure) in [("", false), ("1939年", false), ("1938年", true)] {
        let mut book = Book::default();
        let death = book.fact(3, "老魏", Alive, "战死", "1939年10月");
        book.fact(6, "老魏", Alive, "原来没死，是误传", told);
        let tea = book.fact(9, "老魏", Whereabouts, "茶馆", "1942年");
        let report = only(&book, Rule::Life, Tier::Narrated, &[tea], &[death], told);
        let kept = &report.candidates[0].kept;
        assert_eq!(kept.contains(&Kept::PerhapsNotDead), !sure, "{told}");
    }
}

/// 嘴里说的死期、嘴里说的没死，和叙述对不上：另列一条，不丢。
#[test]
fn what_people_say_about_a_death() {
    let mut book = Book::default();
    let death = book.fact(3, "老魏", Alive, "1939年战死", "1939年");
    let said = book.told(Layer::Dialogue, 7, "老魏", Alive, "1945年去世", "1945年");
    only(&book, Rule::Life, Tier::Told, &[said], &[death], "死期晚了");
    // 叙述没把日子写在话里，也知道最晚死在那时候。
    book.facts[0].value = "战死".into();
    only(&book, Rule::Life, Tier::Told, &[said], &[death], "死期晚了");
    book.facts[0].value = "1939年战死".into();
    book.facts[1].value = "死了".into();
    nothing(&book, "只说那时候已经死了");
    book.facts[1].time.text = Some("1935年".into());
    only(&book, Rule::Life, Tier::Told, &[said], &[death], "死期早了");
    // 叙述没写过他没死，嘴里说没死。
    book.facts[1].value = "其实没死，是误传".into();
    book.facts[1].time.text = Some("1942年".into());
    only(
        &book,
        Rule::Life,
        Tier::Told,
        &[said],
        &[death],
        "嘴里说没死",
    );
    // 叙述里两处死期，一处写在话里、一处只写了时间，也是死了两回。
    let mut book = Book::default();
    let early = book.fact(3, "老魏", Alive, "战死", "1939年");
    let late = book.fact(9, "老魏", Alive, "1945年去世", "1945年");
    only(
        &book,
        Rule::Life,
        Tier::Narrated,
        &[late],
        &[early],
        "死两回",
    );
}

// ---- 物件与伤病 ----

/// 没找回来就是还丢着：后来又在用，出一条。
#[test]
fn never_found_is_still_lost() {
    for value in [
        "怀表掉进江里，再也没找回来",
        "怀表丢了，一直没找到",
        "怀表丢了，没能找回",
        "怀表被抢走了，始终没要回来",
        "怀表再也没找回来",
        "怀表丢了，没能把它找回来",
        "怀表丢了，未能寻回",
        "怀表丢了，再也没有找到",
        "怀表丢了，谁也找不到",
        "怀表找不到了",
        "怀表摔坏了，没修好",
        "怀表摔坏了，修不好了",
        "丢了怀表，没有办法",
        "怀表没收了",
        "找回来过，怀表又丢了，再没找到",
    ] {
        for normalized in [None, Some("怀表"), Some("怀表丢失")] {
            let mut book = Book::default();
            let lost = book.fact(1, "沈知远", Possession, value, "1938年3月");
            book.facts[0].normalized = normalized.map(Into::into);
            let used = book.fact(5, "沈知远", Possession, "掏出怀表", "1940年8月");
            only(&book, Rule::Thing, Tier::Narrated, &[used], &[lost], value);
        }
    }
}

/// 找回来了、没丢、说不准的，不出；说不准的记下来。
#[test]
fn found_or_never_lost() {
    for (value, unsure) in [
        ("怀表丢了，没过多久就找回来了", false),
        ("怀表丢了，好不容易才找回来", false),
        ("怀表丢了，不料又找回来了", false),
        ("怀表丢了，一直没找到，前年才找回来", false),
        ("怀表被没收，后来要回来了", false),
        ("怀表没有丢", false),
        ("怀表没有被抢走", false),
        ("怀表从没丢过", false),
        ("怀表丢了，另买了一块一模一样的怀表", false),
        ("差点丢了怀表", true),
        ("没有怀表", true),
        ("没带怀表", true),
    ] {
        let mut book = Book::default();
        let said = book.fact(1, "沈知远", Possession, value, "1938年3月");
        book.facts[0].normalized = Some("怀表".into());
        book.fact(5, "沈知远", Possession, "掏出怀表", "1940年8月");
        let report = nothing(&book, value);
        let odd = unchecked(&report, Rule::Thing, Reason::Value);
        assert_eq!(odd, if unsure { vec![said] } else { vec![] }, "{value}");
    }
}

/// 没治好、动了手术把腿锯了，都是还残着。
#[test]
fn never_cured_is_still_injured() {
    for value in [
        "左腿做了截肢手术",
        "做了手术，左腿还是没保住，截肢了",
        "左腿没能保住",
        "左腿截肢，伤口治好了",
        "双目失明，没能治好",
        "双目失明，再没治好",
        "双目失明，治不好了",
        "眼睛动了手术，还是瞎了",
        "双腿瘫痪，没有知觉",
        "双腿瘫痪，一直没有治愈",
        "左腿残了",
    ] {
        let mut book = Book::default();
        let lost = book.fact(1, "赵团长", Health, value, "1938年3月");
        let fit = "双腿健步如飞，双眼看得见";
        let well = book.fact(5, "赵团长", Health, fit, "1943年");
        only(&book, Rule::Thing, Tier::Narrated, &[well], &[lost], value);
    }
    for value in [
        "双目失明，后来复明了",
        "双目失明，没过几年就治好了",
        "双眼做了手术，重见光明",
        "左腿截肢，装了假肢",
        "双目并没有失明",
        "差点瞎了眼",
        "左腿骨折",
    ] {
        let mut book = Book::default();
        book.fact(1, "赵团长", Health, value, "1938年3月");
        book.fact(5, "赵团长", Health, "双腿健步如飞，双眼看得见", "1943年");
        let report = nothing(&book, value);
        assert!(
            unchecked(&report, Rule::Thing, Reason::Value).is_empty(),
            "{value}"
        );
    }
}

/// 认不出是残了还是好了的伤病，记下来。
#[test]
fn an_unreadable_injury_is_recorded() {
    let mut book = Book::default();
    let odd = [
        book.fact(1, "赵团长", Health, "左腿不中用", "1938年"),
        book.fact(1, "赵团长", Health, "落下残疾", "1938年"),
        book.fact(1, "赵团长", Health, "眼睛看不见", "1938年"),
    ];
    book.fact(2, "赵团长", Health, "受了凉，咳嗽", "1938年");
    let report = nothing(&book, "");
    assert_eq!(unchecked(&report, Rule::Thing, Reason::Value), odd);
}

// ---- 年龄 ----

/// 约数的说法不管离数字隔着什么字、写在前面还是后面，都不当确数。
#[test]
fn rough_ages_however_they_are_put() {
    let run = |value: &str, layer: Layer| {
        let mut book = Book::default();
        book.fact(1, "周老爷", Birth, "1890年6月", "");
        book.fact(1, "周老爷", Birth, "1890年6月", "");
        book.told(layer, 2, "周老爷", Age, value, "1935年8月");
        book.run()
    };
    for value in [
        "看上去有四十岁",
        "大约有四十岁",
        "约莫有四十岁",
        "看起来四十岁",
        "看着像四十岁",
        "看上去像是有四十岁",
        "估计四十岁",
        "估摸着有四十岁",
        "怕有四十岁了",
        "总有四十岁了",
        "大概今年四十岁",
        "看上去不过四十岁",
        "四十岁的样子",
        "四十岁的光景",
        "四十岁的模样",
        "四十岁上下的年纪",
        "五十岁不到",
        "五十岁还不到",
        "五十不到",
        "快要五十岁了",
        "眼看五十岁了",
        "眼看就要五十岁了",
        "奔五十岁的人",
        "奔五十的人了",
        "少说有四十岁",
        "四十岁早过了",
        "看上去四十岁",
        "四十岁光景",
        "看上去四十出头",
    ] {
        for layer in [Layer::Narration, Layer::Dialogue] {
            let report = run(value, layer);
            assert!(report.candidates.is_empty(), "{value}");
            assert!(
                unchecked(&report, Rule::Age, Reason::Value).is_empty(),
                "{value}"
            );
        }
    }
    // 差得远的还是出；确数照样是确数，前半句的“看着”管不到后半句。
    for value in [
        "看上去有三十岁",
        "三十岁的样子",
        "三十岁不到",
        "奔六十岁的人",
        "四十岁的人",
        "今年四十岁",
        "看着老相，其实才四十岁",
        "才四十岁",
    ] {
        let report = run(value, Layer::Narration);
        assert_eq!(report.candidates.len(), 1, "{value}");
    }
}

// ---- 更正 ----

/// “其实”“应是”不是更正：前面真有的矛盾照出。
#[test]
fn only_an_admitted_mistake_is_a_correction() {
    for value in [
        "看着老相，其实才三十岁",
        "应是三十岁",
        "实际是三十岁",
        "没有记错，三十岁",
        "三十岁",
    ] {
        let mut book = Book::default();
        book.fact(1, "沈知远", Age, "十七岁", "1937年");
        book.fact(2, "沈知远", Age, "十八岁", "1938年");
        let wrong = book.fact(3, "沈知远", Age, "二十五岁", "1939年");
        book.fact(20, "沈知远", Age, value, "1950年");
        let report = book.run();
        assert_eq!(report.candidates.len(), 1, "{value} {report:#?}");
        assert_eq!(report.candidates[0].items, [wrong], "{value}");
    }
    let mut book = Book::default();
    let clerk = book.fact(1, "孙二", Role, "文书", "1941年");
    let cook = book.fact(2, "孙二", Role, "炊事班长", "1941年");
    book.fact(20, "孙二", Role, "其实是地下党", "1945年");
    only(&book, Rule::Identity, Tier::Narrated, &[cook], &[clerk], "");
    let mut book = Book::default();
    let father = book.kin(1, "周老爷", "周敏", "周敏的父亲");
    let uncle = book.kin(2, "周老爷", "周敏", "周敏的舅舅");
    book.kin(20, "周老爷", "周敏", "其实是周敏的父亲");
    only(&book, Rule::Kin, Tier::Narrated, &[uncle], &[father], "");
}

/// 真的更正了：只免掉它以前、和它对不上、说的又是同一回事的，免掉哪几条写得出来。
#[test]
fn what_a_correction_settles_is_written_down() {
    let mut book = Book::default();
    let old = book.fact(1, "小满", Age, "十五岁", "1937年");
    book.fact(2, "小满", Age, "十三岁", "1938年");
    let heard = book.told(Layer::Dialogue, 2, "小满", Age, "三十岁", "1937年");
    book.fact(3, "小满", Age, "十二岁，先前记错了", "1937年");
    let report = nothing(&book, "年龄");
    assert_eq!(
        unchecked(&report, Rule::Age, Reason::Corrected),
        [old, heard]
    );
    // 更正的是 1945 年的差事，1941 年那两种说法不归它管。
    let mut book = Book::default();
    let clerk = book.fact(1, "孙二", Role, "文书", "1941年");
    let cook = book.fact(2, "孙二", Role, "炊事班长", "1941年");
    let wrong = book.fact(3, "孙二", Role, "账房", "1945年");
    book.fact(20, "孙二", Role, "教员，先前写错了", "1945年");
    let report = only(&book, Rule::Identity, Tier::Narrated, &[cook], &[clerk], "");
    assert_eq!(
        unchecked(&report, Rule::Identity, Reason::Corrected),
        [wrong]
    );
    let mut book = Book::default();
    let uncle = book.kin(1, "周老爷", "周敏", "周敏的舅舅");
    book.kin(3, "周老爷", "周敏", "先前说错了，是周敏的父亲");
    let report = nothing(&book, "亲属");
    assert_eq!(unchecked(&report, Rule::Kin, Reason::Corrected), [uncle]);
}

// ---- 亲属 ----

/// 冒号、“是”字打头，或者只有这些的，认得出就认，认不出记下来，不能崩。
#[test]
fn a_relation_that_starts_with_a_colon() {
    for (value, normalized, reads) in [
        ("：周敏的父亲", None, true),
        ("：父亲", None, true),
        ("父亲", Some(":父亲"), true),
        ("是：周敏的父亲", None, true),
        ("：：是：周敏的父亲", None, true),
        ("叫：老周", None, false),
        (":", None, false),
        ("是:", None, false),
        ("父亲：", None, true),
        ("为", None, false),
    ] {
        let mut book = Book::default();
        book.fact(1, "周老爷", Whereabouts, "汉口", "1938年3月5日");
        let odd = book.kin(1, "周老爷", "周敏", value);
        book.facts[1].normalized = normalized.map(Into::into);
        let report = nothing(&book, value);
        let expected = if reads { vec![] } else { vec![odd] };
        assert_eq!(
            unchecked(&report, Rule::Kin, Reason::Value),
            expected,
            "{value}"
        );
    }
    let long = format!("{}父亲", "是：".repeat(200_000));
    let mut book = Book::default();
    book.kin(1, "周老爷", "周敏", &long);
    nothing(&book, "很长");
}

/// 一个正常的四代之家，常见的称呼都用上，一条不出；不是亲属的记下来。
#[test]
fn ordinary_words_for_an_ordinary_family() {
    let family: &[&[(&str, &str, &str)]] = &[
        &[
            ("甲", "乙", "乙的父亲"),
            ("乙", "丙", "丙的父亲"),
            ("丙", "丁", "丁的父亲"),
            ("甲", "丁", "丁的曾祖父"),
            ("甲", "丁", "丁的太爷爷"),
            ("丁", "甲", "甲的曾孙女"),
            ("丁", "甲", "甲的重孙女"),
            ("丁", "戊", "戊的母亲"),
            ("甲", "戊", "戊的高祖父"),
            ("戊", "甲", "甲的玄孙"),
        ],
        &[
            ("周大", "周二", "周二的哥哥"),
            ("周大", "周二", "周二的兄弟"),
            ("周二", "周大", "周大的兄弟"),
            ("周二", "周大", "兄弟"),
        ],
        &[
            ("周大", "周兰", "周兰的哥哥"),
            ("周大", "周兰", "兄妹"),
            ("周兰", "周大", "兄妹"),
            ("周兰", "周竹", "周竹的姐姐"),
            ("周兰", "周竹", "姐妹"),
            ("周兰", "周松", "姐弟"),
            ("周松", "周兰", "周兰的弟弟"),
        ],
        &[
            ("沈少爷", "周敏", "夫妻"),
            ("沈少爷", "周敏", "周敏的丈夫"),
            ("周敏", "沈少爷", "夫妻"),
            ("周敏", "沈少爷", "沈少爷的妻子"),
            ("沈少爷", "周敏", "周敏的爱人"),
        ],
        &[
            ("周大", "林氏", "林氏的丈夫"),
            ("周二", "周大", "周大的弟弟"),
            ("周二", "林氏", "林氏的小叔"),
            ("林氏", "周二", "周二的嫂子"),
            ("周三", "周大", "周大的哥哥"),
            ("周三", "林氏", "林氏的大伯"),
            ("林氏", "周三", "周三的弟媳"),
            ("林二妹", "林氏", "林氏的妹妹"),
            ("林二妹", "周大", "周大的小姨"),
            ("周大", "林二妹", "林二妹的姐夫"),
            ("小宝", "周大", "周大的儿子"),
            ("周二", "小宝", "小宝的小叔"),
            ("小宝", "周二", "周二的侄子"),
            ("林二妹", "小宝", "小宝的小姨"),
            ("小宝", "林二妹", "林二妹的外甥"),
            ("周大", "周大娘家", "周大娘家的女婿"),
        ],
    ];
    for ties in family {
        let mut book = Book::default();
        for (chapter, (one, other, value)) in ties.iter().enumerate() {
            book.kin(chapter as u32 + 1, one, other, value);
        }
        let report = nothing(&book, ties[0].2);
        assert!(unchecked(&report, Rule::Kin, Reason::Value).is_empty());
    }
    for value in [
        "师父",
        "师兄",
        "周敏的师父",
        "周敏的大师兄",
        "干爹",
        "徒弟",
        "周家的小姐",
        "老板娘",
        "把兄弟",
        "孙女婿",
    ] {
        let mut book = Book::default();
        book.kin(1, "老魏", "周敏", "周敏的叔叔");
        let odd = book.kin(2, "老魏", "周敏", value);
        let report = nothing(&book, value);
        assert_eq!(
            unchecked(&report, Rule::Kin, Reason::Value),
            [odd],
            "{value}"
        );
    }
}

/// 有两种意思的称呼，两种意思都说不通的还是出。
#[test]
fn two_meanings_and_neither_fits() {
    let mut book = Book::default();
    let one = book.kin(1, "周大", "周二", "周二的父亲");
    let two = book.kin(2, "周二", "小宝", "小宝的父亲");
    let wrong = book.kin(3, "周大", "小宝", "小宝的大伯");
    only(
        &book,
        Rule::Kin,
        Tier::Narrated,
        &[wrong],
        &[one, two],
        "差两辈",
    );
}

/// 同两个人的关系从两头各写一次，也要对得上。
#[test]
fn the_same_two_people_from_both_ends() {
    for (one, other) in [
        ("周敏的父亲", "周老爷的侄女"),
        ("周敏的父亲", "周老爷的儿媳"),
        ("周敏的舅舅", "周老爷的女儿"),
        ("周敏的丈夫", "周老爷的妹妹"),
        ("周敏的爷爷", "周老爷的外孙女"),
        ("周敏的哥哥", "周老爷的姐姐"),
        ("周敏的岳父", "周老爷的女儿"),
        ("周敏的姐夫", "周老爷的弟媳"),
        ("周敏的大伯", "周老爷的女儿"),
    ] {
        let mut book = Book::default();
        let first = book.kin(1, "周老爷", "周敏", one);
        let second = book.kin(2, "周敏", "周老爷", other);
        let report = book.run();
        assert_eq!(report.candidates.len(), 1, "{one} {other} {report:#?}");
        let found = &report.candidates[0];
        let mut both = [&found.items[..], &found.against].concat();
        both.sort_unstable();
        assert_eq!(
            (found.tier, &both[..]),
            (Tier::Narrated, &[first, second][..])
        );
        // 又照头一种说了一遍，多数那种作参照。
        book.kin(3, "周老爷", "周敏", one);
        only(&book, Rule::Kin, Tier::Narrated, &[second], &[first], other);
    }
    for (one, other) in [
        ("周敏的父亲", "周老爷的女儿"),
        ("周敏的继父", "周老爷的养女"),
        ("周敏的叔叔", "周老爷的侄女"),
        ("周敏的姑父", "周老爷的侄女"),
        ("周敏的舅舅", "周老爷的外甥女"),
        ("周敏的姨父", "周老爷的外甥女"),
        ("周敏的丈夫", "周老爷的妻子"),
        ("周敏的爷爷", "周老爷的孙女"),
        ("周敏的外公", "周老爷的外孙女"),
        ("周敏的堂哥", "周老爷的妹妹"),
        ("周敏的公公", "周老爷的儿媳妇"),
        ("周敏的小叔", "周老爷的嫂子"),
        ("周敏的小叔", "周老爷的侄女"),
        ("周敏的曾祖父", "周老爷的曾孙女"),
    ] {
        let mut book = Book::default();
        book.kin(1, "周老爷", "周敏", one);
        book.kin(2, "周敏", "周老爷", other);
        nothing(&book, other);
    }
}

/// 嘴里说的亲属关系：反方向写的、连出来的辈分、长幼、男女，对不上的都另列一条，自己不进关系图。
#[test]
fn what_people_say_about_family() {
    type Tie = (&'static str, &'static str, &'static str);
    let cases: &[(&[Tie], Tie, &[usize])] = &[
        (
            &[("周老爷", "周敏", "父亲")],
            ("周敏", "周老爷", "妹妹"),
            &[0],
        ),
        (&[("人0", "人1", "女儿")], ("人1", "人0", "爷爷"), &[0]),
        (&[("人0", "人1", "弟弟")], ("人1", "人0", "弟弟"), &[0]),
        (
            &[("周老爷", "周大", "父亲"), ("周大", "周敏", "父亲")],
            ("周老爷", "周敏", "哥哥"),
            &[0, 1],
        ),
        (
            &[("大柱", "二柱", "哥哥"), ("二柱", "三柱", "哥哥")],
            ("三柱", "大柱", "哥哥"),
            &[0, 1],
        ),
        (
            &[("大柱", "二柱", "哥哥"), ("三柱", "二柱", "弟弟")],
            ("大柱", "三柱", "弟弟"),
            &[0, 1],
        ),
        (&[("魏氏", "小魏", "母亲")], ("魏氏", "老魏", "哥哥"), &[0]),
    ];
    for (ties, (one, other, value), against) in cases {
        for layer in [Layer::Dialogue, Layer::Memory, Layer::Dream] {
            let mut book = Book::default();
            for (chapter, (one, other, value)) in ties.iter().enumerate() {
                book.kin(chapter as u32 + 1, one, other, value);
            }
            nothing(&book, value);
            let said = book.kin(9, one, other, value);
            book.facts.last_mut().unwrap().layer = layer;
            let against: Vec<Item> = against.iter().map(|&at| Item::Fact(at)).collect();
            let report = only(&book, Rule::Kin, Tier::Told, &[said], &against, value);
            assert_eq!(report.candidates[0].kept, [Kept::Told]);
            // 它没进关系图：叙述里再写一条合得上的，不会反过来说叙述错了。
            let (one, other, value) = ties[0];
            book.kin(12, one, other, value);
            let report = book.run();
            assert_eq!(
                (report.candidates.len(), report.candidates[0].tier),
                (1, Tier::Told)
            );
        }
    }
    // 合得上的不出。
    let mut book = Book::default();
    book.kin(1, "周老爷", "周大", "父亲");
    book.kin(2, "周大", "周敏", "父亲");
    for (one, other, value) in [
        ("周敏", "周老爷", "孙女"),
        ("周敏", "周大", "女儿"),
        ("周大", "林氏", "丈夫"),
    ] {
        book.kin(9, one, other, value);
        book.facts.last_mut().unwrap().layer = Layer::Dialogue;
    }
    nothing(&book, "合得上");
    // 称呼。
    let mut book = Book::default();
    let sir = book.fact(1, "掌柜", Address, "魏大爷", "");
    let lady = book.told(Layer::Dialogue, 2, "掌柜", Address, "魏大娘", "");
    book.told(Layer::Dialogue, 2, "掌柜", Address, "魏大叔", "");
    only(&book, Rule::Kin, Tier::Told, &[lady], &[sir], "称呼");
}

/// “父亲是周老爷”说的是对方是这个人的父亲，不是反过来，也不说这个人是男的。
#[test]
fn whose_father_is_who() {
    let mut book = Book::default();
    let whose = book.kin(1, "周敏", "周老爷", "父亲是周老爷");
    book.kin(2, "周老爷", "周敏", "父亲");
    book.kin(3, "周敏", "周老爷", "女儿");
    book.fact(4, "周敏", Address, "周小姐", "");
    nothing(&book, "说的是一回事");
    book.facts.truncate(1);
    book.kin.truncate(1);
    let said = book.kin(5, "周敏", "周老爷", "父亲");
    book.facts.last_mut().unwrap().layer = Layer::Dialogue;
    only(&book, Rule::Kin, Tier::Told, &[said], &[whose], "说反了");
}

/// 周岁、虚岁写在约数旁边，也一样认。
#[test]
fn a_rough_nominal_age() {
    let mut book = Book::default();
    book.fact(1, "周老爷", Birth, "1890年6月", "");
    book.fact(1, "周老爷", Birth, "1890年6月", "");
    book.fact(2, "周老爷", Age, "大约虚岁四十", "1935年8月");
    book.facts[2].age_basis = AgeBasis::Nominal;
    let report = nothing(&book, "");
    assert!(unchecked(&report, Rule::Age, Reason::Value).is_empty());
}
