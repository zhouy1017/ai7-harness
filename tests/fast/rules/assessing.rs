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
