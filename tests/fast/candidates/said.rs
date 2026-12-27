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
        "没能活下来",
        "没挺过来",
        "没抢救过来",
        "没能抢救过来",
        "终究没抢救过来",
        "抢救了一夜，没抢救过来",
        "没有抢救回来",
        "没能挽救过来",
        "抢救无效",
        "抢救无效死亡",
        "医生没有把他抢救过来",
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
        "抢救过来了",
        "抢救了一夜，抢救回来了",
        "没过多久就抢救过来了",
        "没几天就活着回来了",
        "没等医生来就抢救过来了",
        "侥幸活了下来",
        "好歹保住了命",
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

/// “没”字管不管得到“活着”说不准的，不当他死了，也不当他还在，记下来。
#[test]
fn hardly_anyone_came_back_alive() {
    for value in [
        "没几个活着回来的",
        "没见他活着回来",
        "再没人见他活着",
        "没听说谁还活着",
        "无人见他活着回来",
    ] {
        let mut book = Book::default();
        let odd = book.fact(3, "老魏", Alive, value, "1939年");
        book.fact(9, "老魏", Whereabouts, "茶馆", "1942年");
        let report = nothing(&book, value);
        assert_eq!(unchecked(&report, Rule::Life, Reason::Value), [odd]);
        // 先写了战死的，这句也不是人还在。
        book.fact(1, "老魏", Alive, "战死", "1935年");
        let report = book.run();
        assert_eq!(report.candidates.len(), 1, "{value}");
        assert!(!report.candidates[0].items.contains(&odd), "{value}");
        assert_eq!(unchecked(&report, Rule::Life, Reason::Value), [odd]);
    }
}

/// 死了以后，说的话里带着丧事、别人的死、说起谁：是不是他本人在场，看他在那句话里做什么。
#[test]
fn who_is_there_when_someone_dies_or_is_buried() {
    #[derive(Clone, Copy, PartialEq, Debug)]
    enum Is {
        Present,
        Absent,
        /// 看不出来，记下来。
        Unsure,
    }
    use Is::*;
    let check = |fill: &dyn Fn(&mut Book) -> Item, is: Is, why: &str| {
        let mut book = Book::default();
        let death = book.fact(3, "老魏", Alive, "战死", "1939年3月");
        let after = fill(&mut book);
        let report = book.run();
        let found: Vec<_> = report
            .candidates
            .iter()
            .filter(|one| one.rule == Rule::Life)
            .map(|one| (one.items.clone(), one.against.clone()))
            .collect();
        let expected = if is == Present {
            vec![(vec![after], vec![death])]
        } else {
            vec![]
        };
        assert_eq!(found, expected, "{why}");
        let odd = unchecked(&report, Rule::Life, Reason::Value).contains(&after);
        assert_eq!(odd, is == Unsure, "{why}");
    };
    for (gist, is) in [
        ("老魏和沈知远谈到战局", Present),
        ("沈知远和老魏谈到战局", Present),
        ("老魏带沈知远上坟", Present),
        ("老魏说起自己的老家", Present),
        ("老魏把遗物交给沈知远", Present),
        ("两人去给周老爷送葬", Present),
        ("两人参加追悼会", Present),
        ("老魏安葬了战友", Present),
        ("老魏参加建校十周年庆典", Present),
        ("老魏吓得魂飞魄散", Present),
        ("老魏冥思苦想", Present),
        ("老魏替沈知远收尸", Present),
        ("周老爷病逝，老魏守在床前", Present),
        ("老魏得知周老爷的死讯", Present),
        ("老魏在灵堂前磕头", Present),
        ("老魏在坟前烧纸", Present),
        ("老魏想起从前的日子", Present),
        ("老魏立下遗嘱", Present),
        ("沈知远陪老魏去扫墓", Present),
        ("沈知远得知老魏牺牲的消息", Absent),
        ("沈知远查清老魏的死因", Absent),
        ("沈知远为老魏守灵", Absent),
        ("沈知远给老魏上坟", Absent),
        ("沈知远安葬了老魏", Absent),
        ("沈知远想起老魏", Absent),
        ("沈知远说起老魏生前的事", Absent),
        ("沈知远梦见老魏", Absent),
        ("众人把老魏葬在后山", Absent),
        ("众人祭奠老魏", Absent),
        ("老魏下葬", Absent),
        ("老魏的葬礼", Absent),
        ("老魏的灵柩运回老家", Absent),
        ("老魏之死", Absent),
        ("老魏去世的消息传来", Absent),
        ("老魏被追认为烈士", Absent),
        ("老魏托梦给沈知远", Absent),
        ("老魏逝世三周年", Absent),
        ("沈知远讲起老魏", Absent),
        ("沈知远给老魏烧纸", Absent),
        ("老魏的名字刻在碑上", Absent),
        ("老魏被打死", Absent),
        ("老魏打死一只狼", Present),
        ("老魏死了儿子", Present),
        ("老魏被埋在瓦砾下", Unsure),
        ("老魏家出殡", Unsure),
        // 活着的人整理他的东西、念着他、替他做事：名字是写到了，人不一定在。
        ("沈知远整理老魏留下的信件", Unsure),
        ("沈知远翻看老魏的日记", Unsure),
        ("沈知远穿上老魏的旧军装", Unsure),
        ("沈知远望着老魏的照片出神", Unsure),
        ("沈知远思念老魏", Unsure),
        ("思念老魏", Unsure),
        ("沈知远对老魏念念不忘", Unsure),
        ("沈知远向孩子们讲述老魏的故事", Unsure),
        ("沈知远替老魏照顾老母亲", Unsure),
        ("沈知远领到老魏的抚恤金", Unsure),
        ("沈知远完成了老魏的心愿", Unsure),
        ("沈知远找到老魏的日记", Unsure),
        ("沈知远和老魏的女儿见面", Unsure),
        ("组织上给老魏平反", Unsure),
        ("沈知远替老魏昭雪", Unsure),
        ("沈知远改嫁，离开老魏家", Unsure),
        ("老魏的儿子沈知远结婚", Unsure),
        ("老魏儿子娶亲", Unsure),
        ("老魏同志的先进事迹报告会", Unsure),
        ("沈知远没见到老魏", Unsure),
        ("沈知远把老魏抬回村里", Unsure),
        ("学校以老魏的名字命名", Absent),
        ("老魏被追记一等功", Absent),
        ("老魏被平反", Absent),
        ("老魏被平反后回到县城", Unsure),
        ("老魏的事迹登在报上", Absent),
        // 他自己在做事，或者别人和他一起。
        ("老魏把沈知远送到码头", Present),
        ("老魏给沈知远写信", Present),
        ("老魏替沈知远照顾老母亲", Present),
        ("沈知远请老魏吃饭", Present),
        ("沈知远陪老魏进城", Present),
        ("沈知远跟老魏学打枪", Present),
        ("沈知远和老魏喝茶", Present),
        ("沈知远遇到了老魏", Present),
        ("沈知远在街上碰上老魏", Present),
        ("沈知远对老魏说起往事", Present),
        ("第二天老魏在茶馆等沈知远", Present),
        ("后来老魏进了城", Present),
        ("老魏父子进城", Present),
        ("老魏的确来过", Present),
        ("老魏进了门，沈知远替老魏倒茶", Present),
        ("开会", Present),
    ] {
        let fill = |book: &mut Book| book.event(9, gist, &["老魏", "沈知远"], "", "1942年");
        check(&fill, is, gist);
    }
    for (place, is) in [
        ("死胡同口", Present),
        ("死牢里", Present),
        ("坟地旁的茶馆", Present),
        ("墓园对面的客栈", Present),
        ("老坟前", Present),
        ("埋在后山", Absent),
        ("葬在后山", Absent),
        ("长眠于魏家庄", Absent),
        ("牌位供在祠堂", Absent),
        ("骨头埋在江边", Absent),
        ("碑立在村口", Absent),
        ("骨灰撒在江里", Absent),
        ("停灵在祠堂", Absent),
        ("灵堂", Unsure),
        ("后山坟地", Unsure),
        // 办的是别人的丧事，或者只是带着那几个字的地方。
        ("周老爷的葬礼上", Present),
        ("战友的葬礼", Present),
        ("葬礼现场", Present),
        ("追悼会", Present),
        ("遗体告别仪式", Present),
        ("死囚牢房", Present),
        ("纪念碑下", Present),
        ("碑林", Present),
        ("碑亭", Present),
        ("病床上，快死了", Present),
        // 说到死人，看不出他是哪一头。
        ("守在父亲的遗体旁", Unsure),
        ("殉职同事家里", Unsure),
        ("沈知远去世的医院", Unsure),
        ("战友牺牲的地方", Unsure),
        ("尸横遍野的战场", Unsure),
        ("父亲的骨灰供在家里", Unsure),
        ("周老爷埋在后山，他住在山下", Unsure),
        ("被埋在瓦砾下", Unsure),
        ("老魏的葬礼上", Unsure),
        // 说的就是他自己。
        ("老魏埋在后山", Absent),
        ("他的骨灰供在家里", Absent),
        ("死后葬在周老爷墓旁", Absent),
        ("被安葬在烈士陵园", Absent),
        ("遗体停在祠堂", Absent),
        ("灵柩运回老家", Absent),
        ("坟在后山", Absent),
        ("病逝于汉口医院", Absent),
        ("死在汉口", Absent),
    ] {
        let fill = |book: &mut Book| book.fact(9, "老魏", Whereabouts, place, "1942年");
        check(&fill, is, place);
    }
    for (health, is) in [
        ("咳嗽不止", Present),
        ("疼得要死", Present),
        ("遗体已经火化", Absent),
        ("快死了", Unsure),
        ("已经去世", Absent),
        ("昏迷三天后死亡，遗体火化", Absent),
        ("父亲去世后一病不起", Present),
        ("守着战友的尸体，冻伤了脚", Unsure),
    ] {
        let fill = |book: &mut Book| book.fact(9, "老魏", Health, health, "1942年");
        check(&fill, is, health);
    }
    for (known, is) in [
        ("得知儿子牺牲", Present),
        ("知道周老爷病死了", Present),
        ("听说老周葬在后山", Present),
        ("生前知道这件事", Absent),
        ("临终前才知道", Absent),
        ("直到临终才知道真相", Absent),
        ("老魏生前就知道", Absent),
        ("死后才被人知道", Absent),
        ("知道父亲临终的嘱托", Present),
        ("得知父亲生前的秘密", Present),
        ("知道母亲死后葬在哪里", Present),
        ("知道周老爷的遗言", Present),
        ("留下遗言说钥匙在柜子里", Unsure),
        ("生前的事都记得", Unsure),
    ] {
        let fill = |book: &mut Book| book.fact(9, "老魏", Knowledge, known, "1942年");
        check(&fill, is, known);
    }
    // 没写过他死了的，说不说得准都不用提。
    let mut book = Book::default();
    book.fact(9, "老魏", Whereabouts, "灵堂", "1942年");
    let report = nothing(&book, "没死过");
    assert!(unchecked(&report, Rule::Life, Reason::Value).is_empty());
}

/// 书里换各种说法交代没死：写在后面、说得明白的，前面那次死不算；只说没死的，照出，说明可能没死。
#[test]
fn however_the_book_says_he_did_not_die() {
    let run = |value: &str| {
        let mut book = Book::default();
        book.fact(3, "老魏", Alive, "坠崖身亡", "1939年3月");
        let said = book.fact(6, "老魏", Alive, value, "1942年9月");
        book.fact(9, "老魏", Whereabouts, "茶馆", "1942年10月");
        (book.run(), said)
    };
    for value in [
        "原来他没死",
        "原来当年没死",
        "其实没有死",
        "并没有真的死",
        "当年没死，被人救起",
        "死讯有误，人还活着",
        "当年报错了，人没死",
        "还活着，当年的死讯是误报",
        "死讯是假的",
        "去世的消息是假的",
        "原来死的是替身",
        "死的是别人",
        "当年死的不是他",
    ] {
        let (report, said) = run(value);
        assert!(report.candidates.is_empty(), "{value} {report:#?}");
        let odd = unchecked(&report, Rule::Life, Reason::Value);
        assert!(!odd.contains(&said), "{value}");
    }
    for value in [
        "没有死，只是受了重伤",
        "没死成",
        "大难不死",
        "没死",
        "还活着",
        "幸免于难",
    ] {
        let (report, _) = run(value);
        assert_eq!(report.candidates.len(), 1, "{value} {report:#?}");
        assert_eq!(report.candidates[0].kept, [Kept::PerhapsNotDead], "{value}");
    }
    // 又说了一遍他死了的，不是交代没死。
    for value in ["死讯传来", "死讯是真的", "死的正是他", "原来他早就死了"] {
        let (report, _) = run(value);
        assert_eq!(report.candidates.len(), 1, "{value} {report:#?}");
        assert!(report.candidates[0].kept.is_empty(), "{value}");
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

/// 东西没了有许多说法，说的都是丢了；后来又在用，出一条。先丢了、后来又说一遍丢了，不是还在用。
#[test]
fn gone_however_it_is_put() {
    for value in [
        "怀表掉进江里",
        "怀表掉了",
        "怀表落在火车上",
        "怀表落在车上了",
        "怀表砸了",
        "怀表摔成两半",
        "怀表烧了",
        "怀表被烧了",
        "怀表撕了",
        "怀表被人摸走",
        "怀表被拿走了",
        "怀表让人偷了",
        "怀表叫人偷了",
        "怀表被人抢了",
        "怀表被缴了",
        "怀表被搜走",
        "土匪抢走了怀表",
        "怀表进了当铺",
        "怀表换了米",
        "拿怀表换了三斗米",
        "用怀表换了两块大洋",
        "怀表送给周敏",
        "把怀表送给了周敏",
        "怀表给了周敏",
        "把怀表给了周敏",
        "怀表捐了",
        "怀表卖给了当铺",
        "怀表毁于大火",
        "怀表弄丢了",
        "不小心把怀表弄丢了",
        "怀表葬身火海",
        "怀表随船沉没",
        "新买的怀表丢了",
        "找回来的怀表又丢了",
        "修好的怀表丢了",
        "丢了周敏送他的怀表",
        "怀表丢了，买了一支钢笔",
        "怀表让人偷了，没敢告诉周敏",
        "怀表找回来了，没过几天又给了周敏",
        "怀表掉下山崖",
        "怀表充公了",
        "失去了怀表",
        "怀表输给了赵团长",
        "怀表让他当了路费",
    ] {
        for normalized in [None, Some("怀表")] {
            let mut book = Book::default();
            let lost = book.fact(1, "沈知远", Possession, value, "1938年3月");
            book.facts[0].normalized = normalized.map(Into::into);
            let used = book.fact(5, "沈知远", Possession, "掏出怀表", "1940年8月");
            only(&book, Rule::Thing, Tier::Narrated, &[used], &[lost], value);
            let mut book = Book::default();
            book.fact(1, "沈知远", Possession, "怀表丢了", "1937年");
            book.fact(5, "沈知远", Possession, value, "1940年");
            book.facts[1].normalized = normalized.map(Into::into);
            let report = nothing(&book, value);
            let odd = unchecked(&report, Rule::Thing, Reason::Value);
            assert!(odd.is_empty(), "{value}");
        }
    }
    // 话里没提是什么东西，看规范值。
    for value in ["掉进江里", "进了当铺", "被人摸走", "换了米", "送给周敏了"] {
        let mut book = Book::default();
        let lost = book.fact(1, "沈知远", Possession, value, "1938年3月");
        book.facts[0].normalized = Some("怀表".into());
        let used = book.fact(5, "沈知远", Possession, "掏出怀表", "1940年8月");
        only(&book, Rule::Thing, Tier::Narrated, &[used], &[lost], value);
    }
}

/// 又买了一块、别人送的、还回来了，后来在用就不奇怪。
#[test]
fn had_again_however_it_is_put() {
    for value in [
        "买了一块",
        "换了一块",
        "配了一块",
        "周敏送他一块",
        "周敏送给他一块",
        "周敏给了他一块",
        "领到一块",
        "在箱底翻出了",
        "被送回来了",
        "物归原主",
        "周敏把怀表还给了他",
        "周敏把怀表还给了沈知远",
        "买了一块怀表",
        "换了一块怀表",
        "怀表换了一块",
        "怀表换了块新的",
        "周敏送他一块怀表",
        "在箱底翻出了怀表",
        "怀表在箱底翻出了",
        "怀表被送回来了",
        "怀表物归原主",
        "怀表失而复得，原来是掉在床底下了",
        "怀表找回来了，当初是被人偷走的",
        "怀表回来了",
        "怀表又回到他手里",
        "周敏把怀表送了回来",
    ] {
        // 单写一条的，和接在“丢了”后头的。
        for text in [value.to_owned(), format!("怀表丢了，{value}")] {
            let mut book = Book::default();
            book.fact(1, "沈知远", Possession, "怀表丢了", "1937年");
            book.fact(2, "沈知远", Possession, &text, "1938年3月");
            book.facts[1].normalized = Some("怀表".into());
            book.fact(5, "沈知远", Possession, "掏出怀表", "1940年8月");
            let report = nothing(&book, &text);
            let odd = unchecked(&report, Rule::Thing, Reason::Value);
            assert!(odd.is_empty(), "{text}");
        }
    }
}

/// 光说名字，写明了有、戴着、掏出来的，才是在用。
#[test]
fn in_hand_however_it_is_put() {
    for value in [
        "怀表",
        "一块怀表",
        "有块怀表",
        "戴着怀表",
        "拿着怀表",
        "掏出怀表看了看",
        "沈知远从怀里掏出那块怀表",
        "沈知远的怀表",
        "怀表还在",
        "怀表一直带在身上",
        "怀表还放在桌上",
        "怀表完好",
        "怀表没丢",
        "父亲留给他的怀表",
        "掏出父亲留给他的怀表",
        "戴着周敏送的怀表",
        "金怀表",
        "怀表一块",
        "怀表（父亲遗物）",
        "把怀表掏出来看了看",
        "把怀表收好",
        "怀表揣在怀里",
        "只剩下怀表",
        "舍不得当掉怀表",
    ] {
        let mut book = Book::default();
        let lost = book.fact(1, "沈知远", Possession, "怀表丢了", "1937年");
        let used = book.fact(5, "沈知远", Possession, value, "1940年8月");
        only(&book, Rule::Thing, Tier::Narrated, &[used], &[lost], value);
    }
}

/// 没见过的说法不猜：不当还在用，也不当丢了，记下来。
#[test]
fn an_unknown_wording_is_recorded() {
    for value in [
        "怀表喂了鱼",
        "怀表喂鱼",
        "怀表化作尘土",
        "怀表停了",
        "怀表借给周敏",
        "怀表交给周敏保管",
        "怀表掉在地上",
        "怀表掉了漆",
        "怀表换了表带",
        "怀表在周敏手里",
        "怀表玻璃碎了",
        "怀表和钢笔都丢了",
        "从前有块怀表",
        "寻怀表",
        "惦记着怀表",
        "拿走了怀表",
        "偷了怀表",
        "掏出丢失多年的怀表",
        "想把怀表卖掉",
        "没舍得卖掉怀表",
        "擦拭怀表",
        "把怀表留给周敏",
    ] {
        for normalized in [None, Some("怀表")] {
            for (year, lost, used) in [("1940年", "1937年", ""), ("1937年", "", "1940年")] {
                let mut book = Book::default();
                let odd = book.fact(3, "沈知远", Possession, value, year);
                book.facts[0].normalized = normalized.map(Into::into);
                if !lost.is_empty() {
                    book.fact(1, "沈知远", Possession, "怀表丢了", lost);
                    // 找回来过一次，叫法也写明了是哪样。
                    book.fact(1, "沈知远", Possession, "掏出怀表", "1936年");
                }
                if !used.is_empty() {
                    book.fact(5, "沈知远", Possession, "掏出怀表", used);
                }
                let report = nothing(&book, value);
                let found = unchecked(&report, Rule::Thing, Reason::Value);
                assert_eq!(found, [odd], "{value} {year}");
            }
        }
    }
    // 是另一样东西，不是这样东西怎么样了。
    let mut book = Book::default();
    book.fact(1, "沈知远", Possession, "怀表链丢了", "1937年");
    book.fact(2, "沈知远", Possession, "银怀表丢了", "1937年");
    book.fact(5, "沈知远", Possession, "掏出金怀表", "1940年");
    book.fact(5, "沈知远", Possession, "拿着手摇留声机", "1940年");
    let report = nothing(&book, "另一样东西");
    assert!(unchecked(&report, Rule::Thing, Reason::Value).is_empty());
}

/// 自己把东西收起来、带走、拿走，不是丢了。“收了起来”是还在手里；光说“带走了”没说后来怎么样，记下来。
#[test]
fn put_away_or_taken_along_is_not_lost() {
    let recorded = |value: &str, normalized: Option<&str>, used: &str| {
        let mut book = Book::default();
        book.fact(1, "周敏", Role, "教员", "");
        book.fact(1, "赵团长", Role, "团长", "");
        let said = book.fact(1, "老魏", Possession, value, "1938年3月");
        book.facts[2].normalized = normalized.map(Into::into);
        book.fact(5, "老魏", Possession, used, "1940年8月");
        let odd = unchecked(&nothing(&book, value), Rule::Thing, Reason::Value);
        assert!(odd.is_empty() || odd == [said], "{value} {odd:?}");
        !odd.is_empty()
    };
    for value in [
        "把怀表收了起来",
        "怀表收了起来",
        "老魏把怀表收了起来",
        "把周敏的怀表收了起来",
        "怀表被他收了起来",
        "怀表被老魏收了起来",
        "临走把怀表收了起来",
        "把怀表收好",
    ] {
        for normalized in [None, Some("怀表")] {
            assert!(!recorded(value, normalized, "掏出怀表"), "{value}");
        }
        let mut book = Book::default();
        let lost = book.fact(1, "老魏", Possession, "怀表丢了", "1938年3月");
        let kept = book.fact(5, "老魏", Possession, value, "1940年8月");
        only(&book, Rule::Thing, Tier::Narrated, &[kept], &[lost], value);
    }
    for value in [
        "老魏把怀表收了",
        "怀表收了",
        "老魏把怀表带走了",
        "把怀表带走了",
        "把怀表给带走了",
        "怀表带走了",
        "老魏带走了怀表",
        "临走把怀表带走了",
        "临走时把怀表带走了",
        "老魏临走把怀表带走了",
        "他匆匆把怀表带走了",
        "参军时把怀表带走了",
        "参军把怀表带走了",
        "母亲死后把怀表带走了",
        "老魏把怀表拿走了",
        "老魏把怀表取走了",
        "怀表被他带走了",
        "怀表被老魏带走了",
        "怀表让他自己拿走了",
        "把怀表拿走，揣进怀里",
        "老魏把周敏的怀表拿走了",
        "老魏把赵团长的怀表偷走了",
        "当天夜里把怀表偷走了",
        "怀表被他偷走了",
        "怀表被母亲收了起来",
    ] {
        for normalized in [None, Some("怀表")] {
            assert!(recorded(value, normalized, "掏出怀表"), "{value}");
        }
    }
    for (value, used, held) in [
        ("老魏把皮箱拎走了", "提着皮箱", false),
        ("把钥匙拿走了", "掏出钥匙", false),
        ("把手枪收了起来", "掏出手枪", true),
        ("把信收了起来", "拿出信", true),
        ("把照片收了起来", "拿出照片", true),
        ("把望远镜收了起来", "举起望远镜", true),
    ] {
        assert_eq!(recorded(value, None, used), !held, "{value}");
    }
}

/// 写明是别人弄走的，才算没了。
#[test]
fn taken_by_someone_else_is_lost() {
    for value in [
        "怀表被人拿走了",
        "怀表被拿走了",
        "怀表让人拿走了",
        "怀表给人拿走了",
        "怀表被周敏带走了",
        "怀表被他弟弟带走了",
        "周敏把怀表拿走了",
        "周敏拿走了怀表",
        "临走时周敏把怀表拿走了",
        "老魏的弟弟把怀表拿走了",
        "他弟弟把怀表收走了",
        "日本兵把怀表拿走了",
        "那伙人把怀表拿走了",
        "巡警把怀表收走了",
        "赵团长把怀表要走了",
        "债主把怀表取走了",
        "怀表被土匪抢走了",
        "土匪把怀表抢走了",
        "怀表偷走了",
        "小偷偷走了怀表",
    ] {
        for normalized in [None, Some("怀表")] {
            let mut book = Book::default();
            book.fact(1, "周敏", Role, "教员", "");
            let lost = book.fact(1, "老魏", Possession, value, "1938年3月");
            book.facts[1].normalized = normalized.map(Into::into);
            let used = book.fact(5, "老魏", Possession, "掏出怀表", "1940年8月");
            only(&book, Rule::Thing, Tier::Narrated, &[used], &[lost], value);
        }
    }
    // “周敏弄丢了”丢的不是周敏，后来还的也不是。
    let mut book = Book::default();
    book.fact(1, "周敏", Role, "教员", "");
    book.fact(1, "老魏", Possession, "周敏弄丢了", "1938年");
    book.facts[1].normalized = Some("怀表".into());
    book.fact(2, "老魏", Possession, "周敏送给他一块怀表", "1939年");
    book.fact(5, "老魏", Possession, "掏出怀表", "1940年8月");
    let report = nothing(&book, "周敏送的");
    assert!(unchecked(&report, Rule::Thing, Reason::Value).is_empty());
}

/// 名字长的、只有一个字的东西也一样对：后来在用的，不是出就是记，不会两头都没有。
#[test]
fn things_with_long_and_short_names() {
    // 头一种是认得的说法，要出；后面的没见过，至少记下。
    for (lost, used, unknown) in [
        (
            "望远镜丢了",
            "举起望远镜",
            &["端详望远镜", "校正望远镜"][..],
        ),
        ("照相机卖了", "端起照相机", &["摆弄照相机"]),
        ("通行证丢了", "出示通行证", &["晃了晃通行证", "递上通行证"]),
        ("自行车被偷了", "骑上自行车", &["蹬自行车", "骑自行车"]),
        ("驳壳枪丢了", "拔出驳壳枪", &["扣动驳壳枪"]),
        ("小提琴卖了", "拉起小提琴", &["演奏小提琴", "拉小提琴"]),
        ("手电筒丢了", "打开手电筒", &["拧亮手电筒"]),
        ("日记本烧了", "翻开日记本", &["合上日记本"]),
        ("金戒指当了", "摘下金戒指", &["转动金戒指"]),
        ("皮大衣当了", "脱下皮大衣", &["裹紧皮大衣"]),
        ("收音机被没收", "拿出收音机", &["拧开收音机", "听收音机"]),
        ("手摇留声机砸了", "打开手摇留声机", &["摇响手摇留声机"]),
        ("枪丢了", "举着枪", &["举枪", "朝天放枪", "枪举在手里"]),
        ("枪丢了", "有把枪", &["开枪"]),
        ("刀断了", "拔出刀", &["磨刀", "挥刀"]),
        ("信烧了", "拿出信", &["读信", "拆开信"]),
        ("二胡砸了", "拿起二胡", &["拉二胡", "调二胡"]),
        ("怀表丢了", "举起怀表", &["端详怀表"]),
    ] {
        let name = lost.trim_end_matches(|c| "丢卖烧当砸断了被偷没收".contains(c));
        for (norm, other) in [(None, None), (Some(name), None), (Some(name), Some(name))] {
            for bare in [false, true] {
                let mut book = Book::default();
                let gone = book.fact(1, "老魏", Possession, lost, "1938年3月");
                book.facts[0].normalized = norm.map(Into::into);
                let after = book.fact(5, "老魏", Possession, used, "1940年8月");
                book.facts[1].normalized = other.map(Into::into);
                if bare {
                    book.fact(2, "老魏", Possession, name, "1935年");
                }
                only(&book, Rule::Thing, Tier::Narrated, &[after], &[gone], used);
                for value in unknown {
                    let mut book = book.clone();
                    book.facts[1].value = (*value).into();
                    let report = nothing(&book, value);
                    let odd = unchecked(&report, Rule::Thing, Reason::Value);
                    assert_eq!(odd, [after], "{lost} {value}");
                }
            }
        }
    }
}

/// 叫法一个长一个短，说不准是不是同一样：短的有两个字，又只有这一样长的，当同一样；
/// 有两样的、短的只有一个字的，记下来，不当同一样，也不放过。
#[test]
fn the_same_thing_by_a_longer_name() {
    for (lost, used) in [
        ("望远镜丢了", "举起军用望远镜"),
        ("军用望远镜丢了", "举起望远镜"),
        ("照相机被没收", "端起莱卡照相机"),
        ("莱卡照相机被没收", "端起照相机"),
        ("怀表丢了", "掏出金怀表"),
        ("钢笔送给了周敏", "拿着派克钢笔"),
    ] {
        for normalized in [false, true] {
            let mut book = Book::default();
            let gone = book.fact(1, "老魏", Possession, lost, "1938年3月");
            let after = book.fact(5, "老魏", Possession, used, "1940年8月");
            if normalized {
                let end = lost.find(['丢', '被', '送']).unwrap();
                book.facts[0].normalized = Some(lost[..end].into());
                let start = "举起".len();
                book.facts[1].normalized = Some(used[start..].into());
            }
            only(&book, Rule::Thing, Tier::Narrated, &[after], &[gone], used);
        }
    }
    // 规范值写着整个就是叫法。
    let mut book = Book::default();
    let gone = book.fact(1, "老魏", Possession, "钢笔丢了", "1938年3月");
    let after = book.fact(5, "老魏", Possession, "派克钢笔一支", "1940年8月");
    book.facts[1].normalized = Some("派克钢笔".into());
    only(
        &book,
        Rule::Thing,
        Tier::Narrated,
        &[after],
        &[gone],
        "规范值",
    );
    // 说不准是哪一样的那几条。
    for (facts, odd) in [
        (&["枪丢了", "掏出手枪"][..], &[0][..]),
        (&["介绍信丢了", "拿出信"], &[1]),
        (&["怀表丢了", "掏出金怀表", "掏出银怀表"], &[0]),
        (&["金怀表丢了", "掏出怀表", "掏出银怀表"], &[1]),
        (&["金怀表丢了", "端详怀表"], &[1]),
        (&["土匪抢走了怀表", "端详怀表"], &[1]),
        (&["失手打碎了花瓶", "擦亮花瓶"], &[0]),
        (&["弄丢望远镜", "端详望远镜"], &[1]),
        (&["土匪抢走了手枪", "掏出枪"], &[1]),
        (&["失手打碎了表盘", "掏出表"], &[0]),
        (&["信丢了", "掏出信物"], &[1]),
        (&["皮带在火车上丢了", "端详皮带"], &[1]),
        (&["钢笔丢了", "派克钢笔"], &[1]),
        // 在用的比丢的早，不会接不上，不用记。
        (&["掏出枪", "手枪丢了"], &[]),
        (&["掏出信", "掏出介绍信", "信丢了"], &[]),
        (&["枪丢了", "买了一把手枪", "掏出枪"], &[]),
        (&["怀表掉进江里", "端详怀表"], &[1]),
        // 说得准是另一样，什么也不用记。
        (&["金怀表丢了", "掏出银怀表"], &[]),
        (&["步枪丢了", "掏出驳壳枪"], &[]),
        (&["怀表链丢了", "掏出怀表"], &[]),
        (&["土匪抢走了怀表链", "掏出怀表"], &[]),
        (&["土匪抢走了笔记本", "掏出怀表"], &[]),
        (&["信丢了", "掏出信封"], &[]),
        (&["枪丢了", "摸着枪套"], &[]),
        (&["证书丢了", "掏出钢笔"], &[]),
        (&["表格丢了", "掏出表"], &[]),
        (&["口琴丢了", "掏出小提琴"], &[]),
    ] {
        let mut book = Book::default();
        let items: Vec<Item> = (0..)
            .zip(facts)
            .map(|(at, value)| {
                let when = format!("{}年", 1938 + 2 * at);
                book.fact(1 + at, "老魏", Possession, value, &when)
            })
            .collect();
        let report = nothing(&book, &format!("{facts:?}"));
        let odd: Vec<Item> = odd.iter().map(|&at: &usize| items[at]).collect();
        let found = unchecked(&report, Rule::Thing, Reason::Value);
        assert_eq!(found, odd, "{facts:?}");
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

/// 治好了，后来看得见就不奇怪。锯掉的腿，伤口长好了也还是没有。
#[test]
fn cured_however_it_is_put() {
    for value in [
        "手术后恢复了视力",
        "眼疾痊愈",
        "眼睛治好了",
        "视力恢复了",
        "双眼又看得见了",
        "眼睛渐渐好了",
        "双目康复",
    ] {
        let mut book = Book::default();
        book.fact(1, "赵团长", Health, "双目失明", "1937年");
        book.fact(2, "赵团长", Health, value, "1938年3月");
        book.fact(5, "赵团长", Health, "双眼看得见", "1943年");
        let report = nothing(&book, value);
        let odd = unchecked(&report, Rule::Thing, Reason::Value);
        assert!(odd.is_empty(), "{value}");
    }
    for value in ["左腿伤口痊愈", "左腿的伤治好了"] {
        let mut book = Book::default();
        let lost = book.fact(1, "赵团长", Health, "左腿截肢", "1937年");
        book.fact(2, "赵团长", Health, value, "1938年3月");
        let runs = book.fact(5, "赵团长", Health, "双腿健步如飞", "1943年");
        only(&book, Rule::Thing, Tier::Narrated, &[runs], &[lost], value);
    }
    // 先瘸过、治好了，后来才截肢的，中间能跑不奇怪。
    let mut book = Book::default();
    book.fact(1, "赵团长", Health, "左腿瘸了", "1935年");
    book.fact(2, "赵团长", Health, "左腿治好了", "1936年");
    book.fact(3, "赵团长", Health, "双腿健步如飞", "1937年");
    book.fact(4, "赵团长", Health, "左腿截肢", "1938年");
    nothing(&book, "先治好后截肢");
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
    let at = |value: &str, layer: Layer, when: &str| {
        let mut book = Book::default();
        book.fact(1, "周老爷", Birth, "1890年6月", "");
        book.fact(1, "周老爷", Birth, "1890年6月", "");
        book.told(layer, 2, "周老爷", Age, value, when);
        book.run()
    };
    let run = |value: &str, layer: Layer| at(value, layer, "1935年8月");
    for value in [
        "像个四十岁的人",
        "看着像个四十岁的人",
        "看上去是个四十岁的汉子",
        "看样子四十岁",
        "看模样四十岁",
        "看模样这人有四十岁",
        "看面相有四十岁",
        "看他的打扮四十岁",
        "看样子，四十岁",
        "貌似四十岁",
        "四十岁左近",
        "四十岁年纪上下",
        "四十岁的人模样",
        "四十岁的汉子模样",
        "模样四十岁",
        "五年前四十岁",
        "前年四十三岁",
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
    // 还没到的岁数：那年八月他三十八岁。
    for value in [
        "明年四十岁",
        "明年就四十了",
        "过两年就四十岁了",
        "再过两年四十岁",
        "再过两年，就四十岁了",
        "两年后四十岁",
        "还差两年四十岁",
        "过了年就四十岁了",
        "将满四十岁",
        "差一点四十岁",
        "差点就四十岁了",
        "差几个月四十岁",
        "还有几个月就四十岁了",
        "眼瞅着四十岁",
        "眼瞅着就要四十岁了",
        "奔四的人了",
    ] {
        for layer in [Layer::Narration, Layer::Dialogue] {
            let report = at(value, layer, "1928年8月");
            assert!(report.candidates.is_empty(), "{value}");
            let odd = unchecked(&report, Rule::Age, Reason::Value);
            assert!(odd.is_empty(), "{value}");
        }
    }
    // 说的不是他现在多大，记下来。
    for value in [
        "不像四十岁的人",
        "看不出有四十岁",
        "离四十岁还有两年",
        "活不到四十岁",
        "四十岁以后",
        "谎称四十岁",
    ] {
        let report = run(value, Layer::Narration);
        assert!(report.candidates.is_empty(), "{value}");
        let odd = unchecked(&report, Rule::Age, Reason::Value);
        assert_eq!(odd, [Item::Fact(2)], "{value}");
    }
    // 差得远的还是出；确数照样是确数，前半句的“看着”管不到后半句。
    for value in [
        "像个三十岁的人",
        "看模样三十岁",
        "明年三十岁",
        "再过两年四十岁",
        "是个四十岁的汉子",
        "当了将军，四十岁",
        "这位将军四十岁",
        "四十岁的看守",
        "他当年四十岁",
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

// ---- 称谓身份 ----

/// 刚换的、眼下的差事，照时候对；从前做过的、冒充的不对，记下来。
#[test]
fn jobs_however_they_are_put() {
    for value in [
        "现在是税务局职员",
        "如今是税务局职员",
        "当上了税务局职员",
        "成了税务局职员",
        "新任税务局长",
        "调任税务局长",
        "升任税务局长",
        "被提拔为税务局长",
        "辞典编辑",
        "曾家的账房",
        "升旗手",
    ] {
        for layer in [Layer::Narration, Layer::Dialogue] {
            let mut book = Book::default();
            let teacher = book.fact(1, "孙二", Role, "教员", "1945年3月");
            let clerk = book.told(layer, 2, "孙二", Role, value, "1945年3月");
            let tier = if layer == Layer::Narration {
                Tier::Narrated
            } else {
                Tier::Told
            };
            only(&book, Rule::Identity, tier, &[clerk], &[teacher], value);
            // 说的是同一种差事，或者是另一段日子里的，不出。
            for (job, when) in [("税务局职员", "1945年3月"), ("教员", "1939年3月")] {
                if when == "1945年3月" && !value.ends_with(job) {
                    continue;
                }
                let mut book = Book::default();
                book.fact(1, "孙二", Role, job, when);
                book.told(layer, 2, "孙二", Role, value, "1945年3月");
                let report = nothing(&book, value);
                assert!(unchecked(&report, Rule::Identity, Reason::Value).is_empty());
            }
        }
    }
    for value in [
        "曾任税务局职员",
        "曾是税务局职员",
        "原任税务局职员",
        "从前是税务局职员",
        "当过税务局职员",
        "退休职员",
        "前税务局长",
        "不再是税务局职员",
        "冒充税务局职员",
        "化名税务局职员",
    ] {
        let mut book = Book::default();
        book.fact(1, "孙二", Role, "教员", "1945年3月");
        let odd = book.fact(2, "孙二", Role, value, "1945年3月");
        let report = nothing(&book, value);
        let found = unchecked(&report, Rule::Identity, Reason::Value);
        assert_eq!(found, [odd], "{value}");
    }
    // 那一年里先当文书、后升排长，不奇怪；只写到哪一年的，说清楚没比。
    for (clerk, promoted, reason) in [
        ("1941年", "1941年", Some(Reason::Coarse)),
        ("1941年", "", Some(Reason::NoTime)),
        ("1941年", "1941年5月", None),
    ] {
        let mut book = Book::default();
        book.fact(1, "孙二", Role, "文书", clerk);
        let odd = book.fact(2, "孙二", Role, "升任排长", promoted);
        let report = nothing(&book, promoted);
        if let Some(reason) = reason {
            assert_eq!(unchecked(&report, Rule::Identity, reason), [odd]);
        }
    }
}

/// 规范值只留了差事、地名的，是从前的、刚换上的、在哪里出生的，看原话。
#[test]
fn what_the_summary_leaves_out() {
    let run = |attribute, first: &str, (value, normalized): (&str, &str), when: &str| {
        let mut book = Book::default();
        book.fact(1, "孙二", attribute, first, when);
        book.fact(2, "孙二", attribute, value, when);
        book.facts[1].normalized = Some(normalized.into());
        let report = nothing(&book, value);
        let odd = |reason| unchecked(&report, Rule::Identity, reason).len();
        (odd(Reason::Value), odd(Reason::Coarse))
    };
    let clerk = ("从前是税务局职员", "税务局职员");
    assert_eq!(run(Role, "教员", clerk, "1945年3月"), (1, 0));
    assert_eq!(run(Role, "教员", ("前局长", "局长"), "1945年3月"), (1, 0));
    let promoted = ("升任排长", "排长");
    assert_eq!(run(Role, "文书", promoted, "1941年"), (0, 1));
    for (one, value) in [
        ("绍兴", ("生于上海", "上海")),
        ("绍兴", ("祖籍宁波", "宁波")),
        ("上海", ("贫农出身", "贫农")),
    ] {
        assert_eq!(run(Origin, one, value, ""), (0, 0));
    }
}

/// 家里是干什么的，和是哪里人，是两回事；在哪里出生，和籍贯也是两回事。
#[test]
fn what_an_origin_is_about() {
    for (one, other) in [
        ("贫农", "绍兴人"),
        ("地主", "山东人"),
        ("孤儿", "山东济南"),
        ("商人", "苏州人"),
        ("生于上海", "绍兴人"),
        ("出生于上海", "绍兴人"),
        ("回族", "宁夏人"),
        ("江苏人", "苏州人"),
        ("苏州", "江苏省苏州府"),
        ("北平人", "北京人"),
        ("孤儿", "贫农"),
        ("贫农", "贫农出身"),
        ("贫农", "农民家庭"),
        ("祖籍绍兴", "生于上海"),
    ] {
        for (one, other) in [(one, other), (other, one)] {
            for layer in [Layer::Narration, Layer::Dialogue] {
                let mut book = Book::default();
                book.fact(1, "周敏", Origin, one, "");
                book.told(layer, 2, "周敏", Origin, other, "");
                nothing(&book, &format!("{one} {other}"));
            }
        }
    }
    for (one, other, unsure) in [
        ("苏州人", "宁波人", false),
        ("江苏人", "浙江人", false),
        ("江苏人", "宁波人", false),
        ("山东济南", "山东青岛", false),
        ("商丘人", "开封人", false),
        ("生于上海", "生于汉口", false),
        ("贫农", "地主", false),
        // 哪个在哪个里头不知道的，照出，说清楚。
        ("苏州人", "昆山人", true),
        ("山东人", "孤山村人", true),
        ("四川人", "重庆人", true),
    ] {
        for (one, other) in [(one, other), (other, one)] {
            for layer in [Layer::Narration, Layer::Dialogue] {
                let mut book = Book::default();
                let first = book.fact(1, "周敏", Origin, one, "");
                let second = book.told(layer, 2, "周敏", Origin, other, "");
                let report = book.run();
                let found: Vec<_> = report
                    .candidates
                    .iter()
                    .map(|one| (one.rule, one.items.clone(), one.against.clone()))
                    .collect();
                let expected = (Rule::Identity, vec![second], vec![first]);
                assert_eq!(found, [expected], "{one} {other}");
                let kept = report.candidates[0].kept.contains(&Kept::PerhapsInside);
                assert_eq!(kept, unsure, "{one} {other}");
            }
        }
    }
    // 先说得粗的不挡后面两种细的。
    let mut book = Book::default();
    book.fact(1, "周敏", Origin, "江苏人", "");
    let suzhou = book.fact(2, "周敏", Origin, "苏州人", "");
    let wuxi = book.fact(3, "周敏", Origin, "无锡人", "");
    only(
        &book,
        Rule::Identity,
        Tier::Narrated,
        &[wuxi],
        &[suzhou],
        "",
    );
    // 是不是孤儿没有规则，记下来。
    let mut book = Book::default();
    let orphan = book.fact(1, "周敏", Origin, "孤儿", "");
    let report = nothing(&book, "孤儿");
    assert_eq!(unchecked(&report, Rule::Identity, Reason::NoRule), [orphan]);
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
        ("周敏的大伯", "周老爷的女儿"),
        // 长幼、男女反了的，照样出。
        ("周敏的内弟", "周老爷的妹夫"),
        ("周敏的妻兄", "周老爷的姐夫"),
        ("周敏的表姐夫", "周老爷的表哥"),
        ("周敏的大哥", "周老爷的嫂子"),
        ("周敏的表哥", "周老爷的丈夫"),
        ("周敏的亲哥哥", "周老爷的妻子"),
        ("周敏的内弟", "周老爷的弟弟"),
        ("周敏的妹夫", "周老爷的弟媳"),
        ("周敏的爷爷", "周老爷的侄女儿"),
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
        // 句尾多一个“儿”的，不是女儿、孙儿。
        ("周敏的叔叔", "周老爷的侄女儿"),
        ("周敏的舅舅", "周老爷的外甥女儿"),
        ("周敏的奶奶", "周老爷的孙女儿"),
        ("周敏的外公", "周老爷的外孙女儿"),
        ("周敏的外公", "周老爷的外孙儿"),
        ("周敏的曾祖父", "周老爷的重孙女儿"),
        ("周敏的曾祖父", "周老爷的曾孙儿"),
        // 妻子娘家的人。
        ("周敏的内弟", "周老爷的姐夫"),
        ("周敏的妻弟", "周老爷的姐夫"),
        ("周敏的内兄", "周老爷的妹夫"),
        ("周敏的妻兄", "周老爷的妹夫"),
        ("周敏的妻妹", "周老爷的姐夫"),
        ("周敏的妻姐", "周老爷的妹夫"),
        ("周敏的妻舅", "周老爷的姐夫"),
        ("周敏的妻舅", "周老爷的妹夫"),
        ("周敏的小舅子", "周老爷的姐夫"),
        ("周敏的大舅子", "周老爷的妹夫"),
        // 妯娌，连襟，妻子的嫂子。
        ("周敏的嫂子", "周老爷的弟媳"),
        ("周敏的姐夫", "周老爷的妹夫"),
        ("周敏的嫂子", "周老爷的妹夫"),
        // 小舅子的媳妇，丈夫的姐夫。
        ("周敏的姐夫", "周老爷的弟媳"),
        ("周敏的姐夫", "周老爷的弟妹"),
        ("周敏的姐夫", "周老爷的弟媳妇"),
        // 跟着丈夫、妻子叫。
        ("周敏的大哥", "周老爷的弟媳"),
        ("周敏的姐姐", "周老爷的弟媳"),
        ("周敏的姐夫", "周老爷的妹妹"),
        ("周敏的嫂子", "周老爷的弟弟"),
        ("周敏的表姐夫", "周老爷的表弟"),
        ("周敏的表嫂", "周老爷的表弟"),
        ("周敏的堂嫂", "周老爷的堂弟"),
        ("周敏的堂姐夫", "周老爷的堂妹"),
        ("周敏的堂妹夫", "周老爷的堂兄"),
        ("周敏的表妹夫", "周老爷的表哥"),
        // 表兄妹成亲。
        ("周敏的表哥", "周老爷的妻子"),
        ("周敏的表妹", "周老爷的丈夫"),
    ] {
        for (one, other) in [(one, other), (other, one)] {
            let swap = |text: &str| text.replace("周敏的", "").replace("周老爷的", "");
            let mut book = Book::default();
            book.kin(1, "周老爷", "周敏", &swap(one));
            book.kin(2, "周敏", "周老爷", &swap(other));
            nothing(&book, &format!("{one} {other}"));
        }
    }
    // 从同一头写的，两种叫法是一回事。
    for (one, other) in [
        ("内弟", "小舅子"),
        ("妻弟", "内弟"),
        ("内兄", "大舅子"),
        ("妻舅", "小舅子"),
        ("妻舅", "大舅哥"),
        ("妻舅", "小舅"),
        ("妻妹", "小姨子"),
        ("妻姐", "大姨子"),
        ("表哥", "丈夫"),
        ("妻子", "表妹"),
        ("侄女儿", "侄女"),
        ("孙女儿", "孙女"),
        ("外孙女儿", "外孙女"),
        ("外孙儿", "外孙子"),
        ("外甥女儿", "外甥女"),
        ("曾孙女儿", "重孙女"),
        ("玄孙女儿", "玄孙女"),
        ("养女儿", "女儿"),
    ] {
        for (one, other) in [(one, other), (other, one)] {
            let mut book = Book::default();
            book.kin(1, "甲", "乙", one);
            book.kin(2, "甲", "乙", other);
            nothing(&book, &format!("{one} {other}"));
        }
    }
    for (one, other) in [
        ("内弟", "弟弟"),
        ("内兄", "内弟"),
        ("表哥", "妻子"),
        ("堂哥", "丈夫"),
        ("侄女儿", "女儿"),
        ("外孙儿", "孙儿"),
        ("侄女儿", "外甥女儿"),
    ] {
        let mut book = Book::default();
        book.kin(1, "甲", "乙", one);
        book.kin(2, "甲", "乙", other);
        assert!(!book.run().candidates.is_empty(), "{one} {other}");
    }
    // 嫂子未必比小叔子年纪大，不拿来排长幼。
    let mut book = Book::default();
    book.kin(1, "甲", "乙", "嫂子");
    book.kin(1, "乙", "丙", "哥哥");
    book.kin(1, "丙", "甲", "姐姐");
    nothing(&book, "嫂子不排长幼");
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

/// 句末的“模样”“上下”说的是人的样子，前头随便一个数不是岁数；“四旬”是四十岁。
#[test]
fn how_someone_looks_is_not_an_age() {
    let run = |value: &str, normalized: Option<&str>| {
        let mut book = Book::default();
        book.fact(1, "周老爷", Birth, "1890年6月", "");
        book.fact(1, "周老爷", Birth, "1890年6月", "");
        book.fact(2, "周老爷", Age, value, "1935年8月");
        book.facts[2].normalized = normalized.map(Into::into);
        book.run()
    };
    let odd = |report: &Report| {
        let all = [Reason::Value, Reason::Mismatch];
        all.iter()
            .any(|&why| !unchecked(report, Rule::Age, why).is_empty())
    };
    for value in [
        "一副中年人模样",
        "一副老人模样",
        "一脸沧桑的样子",
        "两鬓斑白的样子",
        "一个中年汉子模样",
        "三个孩子的父亲模样",
        "半生潦倒的样子",
    ] {
        let report = run(value, None);
        assert!(report.candidates.is_empty() && odd(&report), "{value}");
        // 给了规范值，照规范值对。
        let report = run(value, Some("四十五岁"));
        assert!(report.candidates.is_empty() && !odd(&report), "{value}");
        let report = run(value, Some("十五岁"));
        assert_eq!(report.candidates.len(), 1, "{value}");
    }
    for value in [
        "四旬上下",
        "年约四旬上下",
        "四旬左右",
        "四旬光景",
        "四旬模样",
        "四旬",
        "四旬老人",
        "年近五旬",
        "四五旬年纪",
        "年过四旬",
        "四十五岁，一个商人模样",
        "四十五岁上下，一副商人模样",
        "四十五岁，两鬓斑白的样子",
        "一个四十五岁的商人模样",
    ] {
        for normalized in [None, Some("四十五岁")] {
            let report = run(value, normalized);
            assert!(report.candidates.is_empty() && !odd(&report), "{value}");
        }
    }
    for value in ["二旬上下", "年近七旬", "七旬老人", "二十上下", "年过六旬"] {
        assert_eq!(run(value, None).candidates.len(), 1, "{value}");
    }
    // 过了三十天，不是三十岁。
    assert!(odd(&run("三旬后痊愈", None)));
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
