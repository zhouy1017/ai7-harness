//! 不调模型定标准：自拟的当代稿、民国故事、今人导读加旧作。

use ai7_protocol::{
    ids::ChapterId,
    work::standard::{Level, SetBy, StandardPart},
};
use ai7_rules::{Form, Paragraph, assess};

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

#[test]
fn a_modern_introduction_is_told_apart_from_the_old_work_behind_it() {
    let (introduction, body) = (ChapterId::random(), ChapterId::random());
    let in_chapter = |chapter, form, text: &str| Paragraph {
        chapter: Some(chapter),
        form,
        ..paragraph(text)
    };
    let mut texts = vec![in_chapter(introduction, Form::Heading, "导读")];
    texts.extend(
        MODERN
            .iter()
            .map(|one| in_chapter(introduction, Form::Prose, one)),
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
    let found = assess(&texts);
    assert_eq!(found.standard.book.level, Level::Original);
    assert_eq!(found.written_year, Some(1922));
    let [only] = &found.standard.parts[..] else {
        panic!("只另定导读：{:?}", found.standard.parts);
    };
    assert_eq!(
        only.part,
        StandardPart::Chapters {
            chapters: vec![introduction]
        }
    );
    assert_eq!(only.standard.level, Level::Contemporary);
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
