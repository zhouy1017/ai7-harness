//! 三档各自该报什么、不该报什么。每一档两边一样多。

use ai7_protocol::work::standard::Level;
use ai7_rules::Check;

use super::check;

/// 一段文字和应该报出的那一项连同改法；空的是什么都不该报。
type Case = (&'static [&'static str], Option<&'static str>);

const ORIGINAL: &[Case] = &[
    // 应报：几乎肯定的错字，和本书自己前后不一致的。
    (&["他说：“我们走吧。"], Some("Unpaired “")),
    (&["天色晚了，，大家散去。"], Some("Repeated ，，→，")),
    (&["共１2人到场。"], Some("MixedDigits １2")),
    (
        &["账本、账本、账本、账本都在，只有一页帐本不见了。"],
        Some("Inconsistent 帐本→账本"),
    ),
    (
        &["一个，两个，三个，四个，还有一個。"],
        Some("Inconsistent 個→个"),
    ),
    (&["只听得。。"], Some("Repeated 。。→。")),
    (
        &["他来，她走，风起，云涌,天暗。"],
        Some("Inconsistent ,→，"),
    ),
    // 不应报：旧式用字、旧标点、异形词。
    (&["那帐本上记著许多名目。"], None),
    (&["笔划虽多，身分却低。"], None),
    (&["他笑著说道：『你那里知道！』"], None),
    (&["我底母亲坐在院子里，看著伊们。"], None),
    (&["只听得一阵…响。"], None),
    (&["好一个--英雄！"], None),
    (&["他姓龘。"], None),
];

const LIGHT: &[Case] = &[
    (&["账本和帐本混在一起。"], Some("WordForm 帐本→账本")),
    (&["他拿了一個杯子。"], Some("CharacterForm 個→个")),
    (&["风很大,雨也很大。"], Some("HalfWidth ,→，")),
    (
        &["他想了想。。。还是走了。"],
        Some("DotsAsEllipsis 。。。→……"),
    ),
    (&["涨幅只有.5%而已。"], Some("LeadingZero .5%→0.5%")),
    (&["利润在5～10%之间。"], Some("RangeUnit 5～10%→5%～10%")),
    (&["那个字写作喆，也写作堃。"], None),
    (&["他笑著说道。"], None),
    (&["好一个--英雄！"], None),
    (&["只听得一阵…响。"], None),
    (&["书里写着「山高水长」四个字，“一字不差”。"], None),
    (&["他著书立说，写成专著。"], None),
];

const CONTEMPORARY: &[Case] = &[
    (&["账本和帐本混在一起。"], Some("WordForm 帐本→账本")),
    (&["只听得一阵…响。"], Some("ShortEllipsis …→……")),
    (&["好一个--英雄！"], Some("HyphenAsDash --→——")),
    (
        &["他说“好”，又说「不好」，再说“罢了”。"],
        Some("CornerQuotes 「→“"),
    ),
    (&["风很大,雨也很大。"], Some("HalfWidth ,→，")),
    (&["利润在3～5万元之间。"], Some("RangeUnit 3～5万→3万～5万")),
    (&["他著书立说，写成专著。"], None),
    (&["一共1,000元，涨了0.5%，比例是3:1。"], None),
    (&["他想了想……还是走了——头也不回。"], None),
    (&["温度在5%～10%之间，约3万～5万人，2019—2020年。"], None),
    (&["John's book isn’t here。"], None),
    (&["分两步：1）登记；2）核对。"], None),
];

fn run(level: Level, cases: &[Case]) {
    let reported = cases.iter().filter(|(_, want)| want.is_some()).count();
    assert_eq!(reported * 2, cases.len(), "应报和不应报要一样多");
    for (texts, want) in cases {
        // 改法是以后要写进稿子的字，一起比。
        let found: Vec<String> = check(texts, level)
            .iter()
            .filter(|one| one.collapsed.is_none())
            .map(|one| match &one.suggestion {
                Some(to) => format!("{:?} {}→{to}", one.check, one.original),
                None => format!("{:?} {}", one.check, one.original),
            })
            .collect();
        match want {
            Some(want) => assert!(
                found.iter().any(|one| one == want),
                "{level:?} {texts:?} 应报 {want}，实际 {found:?}"
            ),
            None => assert!(
                found.is_empty(),
                "{level:?} {texts:?} 不应报，实际 {found:?}"
            ),
        }
    }
}

#[test]
fn original_keeps_the_old_way_of_writing() {
    run(Level::Original, ORIGINAL);
}

#[test]
fn light_reports_slips_and_leaves_style() {
    run(Level::Light, LIGHT);
}

#[test]
fn contemporary_reports_by_todays_rules() {
    run(Level::Contemporary, CONTEMPORARY);
}

#[test]
fn a_rare_character_is_reported_once_the_book_is_not_kept_as_printed() {
    let text = "他姓龘，单名一个龘字。";
    for (level, times) in [
        (Level::Original, 0),
        (Level::Light, 2),
        (Level::Contemporary, 2),
    ] {
        let found = check(&[text], level);
        let off = found.iter().filter(|one| one.check == Check::OffTable);
        assert_eq!(off.count(), times, "{level:?}");
    }
    let groups = ai7_rules::group(&check(&[text], Level::Contemporary));
    assert_eq!(groups.len(), 1, "同一个表外字全书合成一组");
    assert_eq!(groups[0].places.len(), 2, "每一处都列出");
}

#[test]
fn every_check_says_which_levels_it_is_for() {
    use Level::{Contemporary, Light, Original};
    assert_eq!(Check::WordForm.levels(), [Light, Contemporary]);
    assert_eq!(Check::OffTable.levels(), [Light, Contemporary]);
    assert_eq!(Check::CornerQuotes.levels(), [Contemporary]);
    assert_eq!(Check::ProperName.levels(), [Original, Light, Contemporary]);
}
