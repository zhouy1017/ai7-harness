//! 引号配对：引得对的不报，错一处只报一条，报在写错的那个记号上。

use ai7_protocol::work::standard::Level;
use ai7_rules::{Candidate, Check};

use super::{check, check_with, paragraphs, rules, standard};

/// 没有收起的引号问题：原字和改法。
fn unpaired(texts: &[&str], level: Level) -> Vec<(String, Option<String>)> {
    check(texts, level)
        .iter()
        .filter(|one: &&Candidate| one.check == Check::Unpaired && one.collapsed.is_none())
        .map(|one| (one.original.clone(), one.suggestion.clone()))
        .collect()
}

#[test]
fn quotations_three_deep_or_running_on_are_not_errors() {
    let cases: [&[&str]; 8] = [
        &["他说：“老王讲：‘你听过“守株待兔”吗？’我说没有。”"],
        // 话里引信，信里引话，再引话。
        &[
            "右边人道：“前日有人对掌柜说：‘我问土人：“这包袱是谁的？”土人道：“不知何人放的。”都摇摇头。’掌柜听了很喜欢。”",
        ],
        &["主人笑道：‘俗话说的好，“斩草要除根”，就是这个道理。’大家叹口气就散了。"],
        &[
            "他又指着书说：‘请看这一段：“难者将曰：百姓怨恨。”贾生说：“昔年治水，尚且为之。”’且又说：‘“小不忍则乱大谋”，如何？’",
        ],
        &["他写道：“老师说：‘第一件事。", "“‘第二件事。’就这些。”"],
        &[
            "他写道：“第一件事。",
            "“老师说：‘第二件事。’",
            "“第三件事。”",
        ],
        // 整段引文不在每段开头重打开引号。
        &["他写道：“第一件事。", "第二件事。", "第三件事。”"],
        // 句号打成了冒号，引号本身没有错。
        &["他吩咐：“是我的。”那店主忙道：“请便，小店知道：”"],
    ];
    for texts in cases {
        for level in [Level::Original, Level::Contemporary] {
            let found = unpaired(texts, level);
            assert!(found.is_empty(), "{level:?} {texts:?} {found:?}");
        }
    }
}

#[test]
fn one_wrong_quotation_mark_is_reported_once_and_where_it_is() {
    type Case = (&'static str, &'static str, Option<&'static str>);
    let cases: [Case; 12] = [
        // 双引号里又用双引号：里面那一对合成一条。
        (
            "他说：“你这叫“守株待兔”，没用的。”",
            "“守株待兔”",
            Some("‘守株待兔’"),
        ),
        (
            "他道：“药里要用一个“雪虾蟆”，我托你去买。”",
            "“雪虾蟆”",
            Some("‘雪虾蟆’"),
        ),
        // 收引号打成了开引号。
        ("他道：“两个姑娘正好。“当下回到家里。", "“", Some("”")),
        ("他道：“不上一年多。“说着，留他吃饭。", "“", Some("”")),
        // 开引号打成了收引号。
        ("他摇头道：”二三百两是不能。”", "”", Some("“")),
        ("看门的说：”你家老爷知道了。”", "”", Some("“")),
        // 里层的单引号打成了双引号。
        (
            "他道：“母后说道：“三年之前温又暖。’这便是凭据。”",
            "“",
            Some("‘"),
        ),
        (
            "他道：“我问他：“那草还有没有？’他就给了我。”",
            "“",
            Some("‘"),
        ),
        (
            "他道：“大家都看，说：“若不是方府，怎做得这样大事！’你自然在场。”",
            "“",
            Some("‘"),
        ),
        // 单引号的收引号打成了双引号。
        (
            "他道：“同坐的说：‘目下就有一个人。”宫保问：‘是谁？’”",
            "”",
            Some("’"),
        ),
        // 前一句话漏了收引号，后面的话是好的。
        ("她说：“有了法子了。放下箜篌，又说：“你击磬罢！”", "“", None),
        ("他说：“好』，就走了。", "』", Some("”")),
    ];
    for (text, original, suggestion) in cases {
        let found = unpaired(&[text], Level::Contemporary);
        assert_eq!(
            found,
            [(original.to_owned(), suggestion.map(str::to_owned))],
            "{text}"
        );
    }
    // 漏掉收引号的是前一个，不是后一个。
    let text = "她说：“有了法子了。放下箜篌，又说：“你击磬罢！”";
    assert_eq!(check(&[text], Level::Original)[0].at.start, 3);
}

#[test]
fn a_missing_mark_and_a_stray_one_far_apart_do_not_turn_the_speeches_between_into_errors() {
    let texts = [
        "他说：“我们走吧。",
        "众人都道：“好。”掌柜的又问：“几时动身？”他答：“明日。”",
        "说完便散了。”",
    ];
    let found = unpaired(&texts, Level::Original);
    assert_eq!(found.len(), 2, "{found:?}");
    assert!(
        found
            .iter()
            .all(|(original, _)| original.chars().count() == 1)
    );
}

/// 一章三百多个引号，只有开头漏了一个收号。
fn long_chapter(first: &str, rest: &str) -> Vec<String> {
    let mut texts = vec![first.to_owned()];
    texts.extend(std::iter::repeat_n(rest.to_owned(), 170));
    texts
}

#[test]
fn one_slip_at_the_start_of_a_long_run_stays_one_report() {
    let texts = long_chapter(
        "老周说：“账对不上了。他把本子一合。",
        "他抬头：“谁经手的？”",
    );
    let texts: Vec<&str> = texts.iter().map(String::as_str).collect();
    let found = check(&texts, Level::Contemporary);
    let [one] = &found[..] else {
        panic!("只该有一条，实际 {} 条", found.len());
    };
    assert_eq!((one.check, one.original.as_str()), (Check::Unpaired, "“"));
    assert_eq!(one.at.start, 4);
}

#[test]
fn a_long_letter_quoting_many_people_is_not_cut_in_two() {
    let mut texts = long_chapter("他在信里写道：“见字如面。", "母亲问：‘几时回来？’");
    texts.push("就写到这里。”".to_owned());
    let texts: Vec<&str> = texts.iter().map(String::as_str).collect();
    let found = unpaired(&texts, Level::Contemporary);
    assert!(found.is_empty(), "{found:?}");
}

#[test]
fn a_mark_closed_in_by_a_finished_pair_does_not_wait_for_later_paragraphs() {
    // 里面漏了一个单引号，隔两段又多出来一个：两处错各报各的，外面写对的双引号不受牵连。
    let texts = ["他说：“看‘这个。”", "天色晚了。", "那个’不要。"];
    let found = unpaired(&texts, Level::Contemporary);
    assert_eq!(found, [("‘".to_owned(), None), ("’".to_owned(), None)]);
}

#[test]
fn a_mark_left_open_in_one_chapter_does_not_reach_into_the_next() {
    let mut texts = paragraphs(&["他说：“我们走吧。", "天色晚了。”"]);
    for one in &mut texts {
        one.chapter = Some(ai7_protocol::ids::ChapterId::random());
    }
    let report = check_with(
        &texts,
        &standard(Level::Original),
        &rules(Vec::new()),
        &[],
        &[],
    );
    assert_eq!(report.candidates.len(), 2, "{:?}", report.candidates);
}

#[test]
fn a_book_that_uses_only_corner_quotes_is_told_so_once() {
    let found = check(
        &["他说「好」。", "她说「不好」。", "又说「罢了」。"],
        Level::Contemporary,
    );
    let corner = found.iter().filter(|one| one.check == Check::CornerQuotes);
    assert_eq!(corner.count(), 1, "{found:?}");
}
