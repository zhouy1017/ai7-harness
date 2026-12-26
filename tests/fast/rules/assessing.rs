//! 不调模型定标准：自拟的当代稿、民国故事、今人导读加旧作。

use ai7_protocol::{
    ids::ChapterId,
    work::standard::{Level, SetBy, StandardPart},
};
use ai7_rules::{Form, Paragraph, Script, assess};

use super::*;

const MODERN: [&str; 4] = [
    "她推开门，问道：“你吃饭了吗？”",
    "他摇摇头，说还没有。它趴在地上，一动不动。",
    "“哪家店还开着呢？”她看了看表。",
    "他们一起走到街口，她笑了。“那就去那家吧，你还记得吗？”",
];

#[test]
fn a_contemporary_manuscript_is_judged_by_todays_rules() {
    let found = assess(&paragraphs(&MODERN));
    assert_eq!(found.standard.book.level, Level::Contemporary);
    assert_eq!(found.standard.book.set_by, SetBy::Ai7);
    let basis = &found.standard.book.basis;
    assert!(basis.iter().any(|one| one.seen.is_some()), "依据带原文位置");
}

#[test]
fn a_story_about_the_republic_written_today_is_still_contemporary() {
    let mut texts = vec!["民国二十六年的冬天，雪下得很大。"];
    texts.extend(MODERN);
    texts.push("二〇二一年八月，改定于武汉。");
    let found = assess(&paragraphs(&texts));
    assert_eq!(found.standard.book.level, Level::Contemporary);
    assert_eq!(found.written_year, Some(2021), "故事里的年份不算写作年代");
}

/// 一章导读加一章旧作正文。导读是说明文的写法，通篇只说“他”。
fn introduced(title: &str, introduction: &[&str]) -> (Vec<Paragraph>, ChapterId) {
    let (front, body) = (ChapterId::random(), ChapterId::random());
    let in_chapter = |chapter, form, text: &str| Paragraph {
        chapter: Some(chapter),
        form,
        ..paragraph(text)
    };
    let mut texts = vec![in_chapter(front, Form::Heading, title)];
    texts.extend(
        introduction
            .iter()
            .map(|one| in_chapter(front, Form::Prose, one)),
    );
    texts.push(in_chapter(body, Form::Heading, "正文"));
    texts.extend(
        [
            "他那里知道这些事，只笑著说道：“你来么？”",
            "他看著他母亲，听著他说话，他便走了。他又回来。那知他已睡了。",
            "他道：“他去么？”他拿著书，站著看他，他不答。",
            "（一九二二年十月。）",
        ]
        .map(|one| in_chapter(body, Form::Prose, one)),
    );
    (texts, front)
}

#[test]
fn a_modern_introduction_is_told_apart_from_the_old_work_behind_it() {
    let cases: [(&str, &[&str]); 3] = [
        (
            "导读",
            &[
                "鲁迅写这组作品时，他正处在思想转变的时期。他回忆童年，也借回忆议论时事。",
                "他笔下的人物大多有原型，他对他们的态度是复杂的。他后来说过，他并不满意。",
                "今天的读者读他的文字，会觉得有些用词陌生，这是他那个时代的习惯。",
                "他在文中写道“他笑著说：你来么？”，这是旧时的写法。他常这样用。",
            ],
        ),
        (
            "出版说明",
            &["本书依据初版本整理，保留作者的用字习惯，仅改正明显的排印错误。"],
        ),
        (
            "编者前言",
            &["本编收录的作品写于二十世纪二十年代，反映了当时的社会风貌。"],
        ),
    ];
    for (title, introduction) in cases {
        let (texts, front) = introduced(title, introduction);
        let found = assess(&texts);
        assert_eq!(found.standard.book.level, Level::Original, "{title}");
        assert_eq!(found.written_year, Some(1922));
        let [only] = &found.standard.parts[..] else {
            panic!("{title} 只另定导读：{:?}", found.standard.parts);
        };
        assert_eq!(
            only.part,
            StandardPart::Chapters {
                chapters: vec![front]
            }
        );
        assert_eq!(only.standard.level, Level::Contemporary);
        assert!(!only.standard.basis.is_empty());
    }
    // 章名像导读、写法却是旧的，不另定。
    let (texts, _) = introduced(
        "编者的话",
        &[
            "他笑著说道：“你来么？”他看著我，听著我说话。",
            "你去么？他来么？",
        ],
    );
    assert!(assess(&texts).standard.parts.is_empty());
}

/// 当代人写的战争年代故事，落款在书末。
const WAR_STORY: [&str; 6] = [
    "她推开门，问道：“你吃饭了吗？”",
    "他摇摇头，说还没有。它趴在地上，一动不动。",
    "“哪家店还开着呢？”她看了看表。",
    "他们一起走到街口，她笑了。“那就去那家吧，你还记得吗？”",
    "铺子里的帐本还摊着，她合上它，没有说话。",
    "（二〇二三年五月，写于长沙。）",
];

#[test]
fn a_date_inside_the_story_is_not_when_the_book_was_written() {
    let chapter = |chapter, form, text: &str| Paragraph {
        chapter: Some(chapter),
        form,
        ..paragraph(text)
    };
    let story = |title: &str, first: &str, letter: &str| {
        let (one, two) = (ChapterId::random(), ChapterId::random());
        let mut texts = vec![
            chapter(one, Form::Heading, title),
            chapter(one, Form::Prose, first),
        ];
        texts.extend(
            WAR_STORY[..3]
                .iter()
                .map(|text| chapter(one, Form::Prose, text)),
        );
        texts.push(chapter(one, Form::Prose, letter));
        texts.push(chapter(two, Form::Heading, "二"));
        texts.extend(
            WAR_STORY[3..]
                .iter()
                .map(|text| chapter(two, Form::Prose, text)),
        );
        texts
    };
    for (title, first, letter) in [
        ("一", "1937年冬", "信写完了。"),
        ("一九三七年十月", "民国二十六年，冬。", "信写完了。"),
        ("一", "天很冷。", "民国二十六年十月三日"),
        ("一", "天很冷。", "（一九三七年十月。）"),
        ("一", "天很冷。", "一九三七年冬，他写了一封信。"),
    ] {
        let found = assess(&story(title, first, letter));
        assert_eq!(
            (found.standard.book.level, found.written_year),
            (Level::Contemporary, Some(2023)),
            "{title} {first} {letter} {:?}",
            found.standard.book.basis
        );
    }
    // 没有后来的落款，今天的白话里早年的括号日期也归故事年代。
    let mut texts = WAR_STORY[..4].to_vec();
    texts.push("（一九三七年十月。）");
    let found = assess(&paragraphs(&texts));
    assert_eq!(
        (found.standard.book.level, found.written_year),
        (Level::Contemporary, None)
    );
}

#[test]
fn an_early_colophon_under_prose_that_is_not_todays_keeps_the_book_as_printed() {
    let found = assess(&paragraphs(&[
        "天色已晚，众人各自散去。",
        "一九二七年七月十一日，写完于广州寓楼之西窗下。",
    ]));
    assert_eq!(found.standard.book.level, Level::Original);
    assert_eq!(found.written_year, Some(1927));
}

/// 当代人讲古书。
const LECTURE: [&str; 6] = [
    "昨天视频电话里，她问我：“古书还有人读吗？”我说有，它没有过时。",
    "子曰：“学而不思则罔。”又曰：“三人行，必有我师焉。”",
    "曾子曰：“传不习乎？”有子曰：“不亦君子乎？”",
    "他发朋友圈，引了一句“逝者如斯夫，不舍昼夜，岂不哀哉”。",
    "“有朋自远方来，不亦乐乎”，她说这句最熟，孩子也会背，不是吗？",
    "“朝闻道，夕死可矣”，哪一代人读它，都有自己的体会。",
];

#[test]
fn quoting_the_classics_does_not_age_a_contemporary_book() {
    let found = assess(&paragraphs(&LECTURE));
    assert_eq!(
        found.standard.book.level,
        Level::Contemporary,
        "{:?}",
        found.standard.book.basis
    );
}

#[test]
fn a_cast_of_men_and_a_turn_of_speech_do_not_keep_a_new_story_as_printed() {
    let mut texts = vec![
        "外卖员把手机递过来：“你看看这单是你的吗？”",
        "老张对着电脑坐了一夜，它还是没反应。“哪里出了毛病呢？是哪个零件？”",
        "他问儿子吃了没有，儿子说吃过了，问他：“你还不睡吗？”",
        "“那能怎么办？”他把它关了。“那能睡得着？”",
    ];
    texts.extend(std::iter::repeat_n("他走了，他又回来，他坐下。", 4));
    let found = assess(&paragraphs(&texts));
    assert_eq!(
        found.standard.book.level,
        Level::Contemporary,
        "{:?}",
        found.standard.book.basis
    );
}

#[test]
fn each_basis_points_back_at_the_words_and_quoted_verse_is_set_apart() {
    let mut texts = paragraphs(&MODERN);
    texts.push(Paragraph {
        form: Form::Verse,
        ..paragraph("床前明月光")
    });
    texts.push(Paragraph {
        form: Form::Quotation,
        ..paragraph("逝者如斯")
    });
    let found = assess(&texts);
    let parts: Vec<_> = found
        .standard
        .parts
        .iter()
        .map(|one| (&one.part, one.standard.level))
        .collect();
    assert_eq!(
        parts,
        [
            (&StandardPart::Verse {}, Level::Original),
            (&StandardPart::Quotations {}, Level::Original)
        ]
    );
    let every = std::iter::once(&found.standard.book)
        .chain(found.standard.parts.iter().map(|one| &one.standard));
    for basis in every.flat_map(|one| &one.basis) {
        let seen = basis.seen.as_ref().expect("都是正文里看见的");
        let text = &texts
            .iter()
            .find(|one| one.id == seen.at.paragraph)
            .unwrap()
            .text;
        let units: Vec<u16> = text.encode_utf16().collect();
        let at = &units[seen.at.start as usize..seen.at.end as usize];
        assert!(!seen.quote.is_empty());
        assert_eq!(
            String::from_utf16(at).unwrap(),
            seen.quote,
            "{}",
            basis.says
        );
    }
}

#[test]
fn simplified_traditional_and_mixed_are_told_apart() {
    for (text, script) in [
        ("这个时候我们来说说。", Script::Simplified),
        ("這個時候我們來說說。", Script::Traditional),
        ("這個时候我們来说說。", Script::Mixed),
    ] {
        assert_eq!(assess(&paragraphs(&[text])).script, script, "{text}");
    }
}

#[test]
fn too_little_to_tell_takes_the_wider_level() {
    let found = assess(&paragraphs(&["天色已晚。"]));
    assert_eq!(found.standard.book.level, Level::Light);
    assert!(!found.standard.book.basis.is_empty(), "说明是看不出来");
}

/// 几百字的当代稿，带着容易被当成旧小说套语的说法。
const LONG_MODERN: [&str; 12] = [
    "第二天他回到公司，打开邮箱，看到十几封没有回复的邮件。",
    "第二天回家的路上，地铁里挤满了人，她靠着车门看手机。",
    "话说回来，这个项目拖了半年，谁也说不清问题出在哪一步。",
    "话说得好听，预算却一分没批。她抿了一口咖啡，没有接话。",
    "他想解释，她却说不用了。窗外的雨还在下，车灯一盏接一盏。",
    "换句话说，项目黄了。用他的话说，大家白忙了一场。",
    "他劝了半天，她却说算了。经理推门进来，问道：“你们吃饭了吗？”",
    "“什么？”她抬起头。“怎么？这么快就定了？那么，多么可惜。”",
    "我在车站，那里有一家咖啡馆，那里有热水，也有插座。",
    "周末他们又去了一趟，那里还是老样子，狗趴在门口，它认得她。",
    "“哪天再来？”店员问。“下个月吧。”他说。",
    "回去以后，他把方案删了，重新写了一版，发给了所有人。",
];

#[test]
fn a_long_contemporary_manuscript_is_not_mistaken_for_an_old_novel() {
    let found = assess(&paragraphs(&LONG_MODERN));
    assert_eq!(
        found.standard.book.level,
        Level::Contemporary,
        "{:?}",
        found.standard.book.basis
    );
}

#[test]
fn a_republic_story_written_today_with_the_same_turns_is_contemporary() {
    let mut texts = vec!["民国二十六年的冬天，雪下得很大。她却说不冷。"];
    texts.extend([
        "话说回来，那时候的人过日子，也没有什么？不过是熬。",
        "第二天她回到铺子里，掌柜的问她吃过了没有。",
        "“你还认得那条路吗？”他问。那里有一棵老槐树。",
        "她却说不出话来，只是看着它。哪里还有什么树呢。",
        "用他的话说，日子总要过下去。那么，走吧。",
        "“账还记得吗？”掌柜的又问。狗在门槛上卧着，它不肯挪窝。",
    ]);
    let found = assess(&paragraphs(&texts));
    assert_eq!(
        found.standard.book.level,
        Level::Contemporary,
        "{:?}",
        found.standard.book.basis
    );
}

#[test]
fn everyday_words_are_not_old_usage() {
    // 没有“吗”和“她”的非虚构稿：看不出年代，但不是旧书。
    let found = assess(&paragraphs(&[
        "这意味着什么？过去三年的数字给出了答案。",
        "为什么会这样？成本上升，订单几乎减半，似乎没有人在乎。",
        "那么，怎么办？那里有一套现成的办法，那里还有两笔存款。",
        "要么收缩，要么转型，几乎没有第三条路，似乎也不必在乎。",
    ]));
    assert_ne!(found.standard.book.level, Level::Original);
    assert!(
        found.standard.book.allowed.is_empty(),
        "{:?}",
        found.standard.book.allowed
    );
}

#[test]
fn one_old_trace_among_plain_modern_writing_does_not_keep_the_book_as_printed() {
    let mut texts = LONG_MODERN.to_vec();
    texts.extend([
        "却说那天夜里停了电。",
        "却说第二天一早来了电。",
        "却说这件事传开了。",
    ]);
    let found = assess(&paragraphs(&texts));
    assert_eq!(found.standard.book.level, Level::Light);
}

#[test]
fn a_chaptered_novel_is_still_told_by_its_formulas_and_headings() {
    for texts in [
        [
            "话说山东有个老客人。",
            "却说那客人进了城。欲知后事如何，且听下回分解。",
            "话说次日天明。",
        ],
        ["第一回 老客人进城", "众人闲话。", "第二回　小伙计报信"],
    ] {
        let found = assess(&paragraphs(&texts));
        assert_eq!(found.standard.book.level, Level::Original, "{texts:?}");
    }
}

/// 用“她、它、吗、哪”写的民国文字，没有“么”问话，也没有“著”。
const REPUBLIC: [&str; 6] = [
    "我底母亲坐在院子里，她问我吃过了吗。",
    "进去罢，外面凉。它还在那里叫，哪肯停呢。",
    "你到底计画什么呢？她看着我，又问了一遍。",
    "那末，就照她说的办罢。你还记得吗？",
    "身分很低的人，也有他的脾气。",
    "帐本还摊在桌上，她没有收，也不记得是哪一天的事。",
];

#[test]
fn a_signed_early_date_at_the_end_is_when_the_book_was_written() {
    for (colophon, year) in [
        ("一九三二年十月，写于北平。", 1932),
        ("一九三六年五月，写于青岛。", 1936),
        ("一九四〇年十二月二十日，香港完稿。", 1940),
        ("民国二十五年五月，作者记于青岛。", 1936),
    ] {
        let mut texts = REPUBLIC.to_vec();
        texts.push(colophon);
        let found = assess(&paragraphs(&texts));
        assert_eq!(
            (found.standard.book.level, found.written_year),
            (Level::Original, Some(year)),
            "{colophon} {:?}",
            found.standard.book.basis
        );
        let said = &found.standard.book.basis;
        assert!(said.iter().any(|one| one.says.contains(&year.to_string())));
    }
}

fn in_chapter(chapter: ChapterId, title: &str, body: &[&str]) -> Vec<Paragraph> {
    let mut texts = vec![Paragraph {
        chapter: Some(chapter),
        form: Form::Heading,
        ..paragraph(title)
    }];
    texts.extend(body.iter().map(|one| Paragraph {
        chapter: Some(chapter),
        ..paragraph(one)
    }));
    texts
}

#[test]
fn a_modern_preface_does_not_date_the_older_work_behind_it() {
    for title in ["前言", "序"] {
        let front = ChapterId::random();
        let mut texts = in_chapter(
            front,
            title,
            &["这本小书里的文字一律照旧。", "二〇二二年三月，写于北京。"],
        );
        let mut body = REPUBLIC.to_vec();
        body.push("一九三二年十月，写于北平。");
        texts.extend(in_chapter(ChapterId::random(), "正文", &body));
        let found = assess(&texts);
        assert_eq!(
            (found.standard.book.level, found.written_year),
            (Level::Original, Some(1932)),
            "{title}"
        );
        let [only] = &found.standard.parts[..] else {
            panic!("{title} 只另定今人写的一章：{:?}", found.standard.parts);
        };
        assert_eq!(
            (&only.part, only.standard.level),
            (
                &StandardPart::Chapters {
                    chapters: vec![front]
                },
                Level::Contemporary
            )
        );
    }
}

#[test]
fn an_editorial_note_dated_early_is_not_taken_for_todays() {
    let (texts, _) = introduced(
        "出版说明",
        &["本书依初版整理。", "一九三五年六月，记于上海。"],
    );
    assert!(assess(&texts).standard.parts.is_empty());
}

#[test]
fn old_usage_quoted_by_a_modern_introduction_does_not_age_it() {
    let (texts, front) = introduced(
        "导读",
        &[
            "他常写“他笑著看著我，听著我说话，坐著不动”。",
            "又如“你来么？你去么？你看么？”都是那时的问法。",
        ],
    );
    let found = assess(&texts);
    let [only] = &found.standard.parts[..] else {
        panic!("{:?}", found.standard.parts);
    };
    assert_eq!(
        only.part,
        StandardPart::Chapters {
            chapters: vec![front]
        }
    );
}

#[test]
fn of_two_late_dates_the_later_one_is_when_it_was_finished() {
    let mut texts = MODERN.to_vec();
    texts.push("二〇一九年五月，写于长沙。");
    texts.push("二〇二二年八月，改定于武汉。");
    assert_eq!(assess(&paragraphs(&texts)).written_year, Some(2022));
}

#[test]
fn a_date_in_the_middle_of_a_chapter_or_on_the_imprint_page_is_not_a_colophon() {
    for line in ["一九三二年十月，写于北平。", "二〇一九年一月出版者记。"]
    {
        let mut texts = vec!["天色已晚。", line];
        if line.starts_with('一') {
            texts.push("众人各自散去。");
        }
        assert_eq!(assess(&paragraphs(&texts)).written_year, None, "{line}");
    }
}

#[test]
fn a_narrator_still_writing_zhu_is_not_dated_by_a_modern_reprint() {
    let found = assess(&paragraphs(&[
        "她看著它，问道：“你吃了吗？”",
        "她笑著说，它还坐著不动，哪里也不去吗。",
        "二〇二二年八月，改定于武汉。",
    ]));
    assert_eq!(
        found.standard.book.level,
        Level::Light,
        "{:?}",
        found.standard.book.basis
    );
}

#[test]
fn an_early_date_with_todays_colophon_right_under_it_is_the_storys() {
    let mut texts = MODERN.to_vec();
    texts.push("民国二十六年十月三日，写于汉口。");
    texts.push("二〇二三年五月，写于武汉。");
    let found = assess(&paragraphs(&texts));
    assert_eq!(
        (found.standard.book.level, found.written_year),
        (Level::Contemporary, Some(2023))
    );
}

#[test]
fn an_editors_afterword_does_not_turn_the_authors_date_into_the_storys() {
    // 旧作里看不出旧痕迹时，只能靠章名分清这行今人的日期是谁的。
    for title in ["编后记", "出版后记", "重版后记", "整理说明", "点校说明"] {
        let mut body = REPUBLIC.to_vec();
        body.push("一九三二年十月，写于北平。");
        let mut texts = in_chapter(ChapterId::random(), "正文", &body);
        texts.extend(in_chapter(
            ChapterId::random(),
            title,
            &["二〇二二年三月，写于北京。"],
        ));
        let found = assess(&texts);
        assert_eq!(
            (found.standard.book.level, found.written_year),
            (Level::Original, Some(1932)),
            "{title}"
        );
    }
}

#[test]
fn two_old_traces_outweigh_a_modern_date() {
    let mut texts = vec!["第一回　老客人进城"];
    texts.extend(MODERN);
    texts.push("第二回　小伙计报信");
    texts.push("二〇二二年八月，改定于武汉。");
    let found = assess(&paragraphs(&texts));
    assert_eq!(found.standard.book.level, Level::Light);
}
