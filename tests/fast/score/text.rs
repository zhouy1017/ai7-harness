//! 引文占位怎么填，引号里的话核不核得上，没读完时的全书断言。

use std::collections::BTreeMap;

use ai7_documents::calc::{absence_claims, fill};
use ai7_protocol::ids::ParagraphId;

use super::paragraph;

fn source() -> BTreeMap<ParagraphId, String> {
    BTreeMap::from([
        (
            paragraph(1),
            "渡口很冷。“船要绕到对岸。”他说。\n".to_owned(),
        ),
        (paragraph(2), "𠮷田三十里外就看见了灯。".to_owned()),
    ])
}

fn mark(n: u32, tail: &str) -> String {
    format!("{{{{quote:{}:{tail}}}}}", paragraph(n))
}

#[test]
fn placeholders_are_filled_from_the_source_by_position() {
    let draft = format!("开头写道：{}结尾是{}", mark(1, "s2"), mark(2, "s1"));
    let filled = fill(&draft, &source());
    assert_eq!(
        filled.text,
        "开头写道：“船要绕到对岸。”结尾是𠮷田三十里外就看见了灯。"
    );
    assert_eq!(filled.dropped, 0);
    assert_eq!(filled.quotes[0].quote, "“船要绕到对岸。”");
    assert_eq!(
        (filled.quotes[0].at.start, filled.quotes[0].at.end),
        (5, 14)
    );
    assert!(filled.unverified.is_empty());

    let range = fill(&mark(1, "s1-s2"), &source());
    assert_eq!(range.text, "渡口很冷。“船要绕到对岸。”");
}

#[test]
fn a_placeholder_that_matches_nothing_leaves_and_is_counted() {
    for tail in ["s9", "s0", "s2-s1", "s1-s9", "s", "2", "s1-2", "s01x"] {
        let filled = fill(&format!("甲{}乙", mark(1, tail)), &source());
        assert_eq!(
            (filled.text.as_str(), filled.dropped),
            ("甲乙", 1),
            "{tail}"
        );
    }
    let filled = fill(&format!("甲{}乙", mark(7, "s1")), &source());
    assert_eq!((filled.text.as_str(), filled.dropped), ("甲乙", 1));
    // 带着的引号一起走，不留一对空引号。
    let filled = fill(&format!("甲“{}”乙", mark(7, "s1")), &source());
    assert_eq!(filled.text, "甲乙");
}

#[test]
fn no_broken_placeholder_ever_reaches_the_text() {
    let good = mark(1, "s1");
    let id = paragraph(1);
    let broken = [
        format!("{{{{quote:{id}:s1"),
        format!("{{{{quote:{id}:s1}}"),
        format!("{{quote:{id}:s1}}"),
        format!("{{{{{{quote:{id}:s1}}}}}}"),
        format!("quote:{id}:s1}}}}"),
        format!("｛｛quote：{id}：s1｝｝"),
        format!("{{{{ quote : {id} : s1 }}}}"),
        format!("{{{{Quote:{id}:s1}}}}"),
        format!("{{{{{id}:s1}}}}"),
        "{{quote:第三段:s1}}".to_owned(),
        "{{quote:".to_owned(),
        "{{".to_owned(),
        "}}".to_owned(),
        format!("{{{{quote:{{{{quote:{id}:s1}}}}}}}}"),
        format!("{{ {{quote:{id}:s1}} }}"),
        "{{quo".to_owned(),
    ];
    for one in broken {
        let filled = fill(&format!("甲{one}乙"), &source());
        assert!(
            !filled.text.contains(['{', '}', '｛', '｝'])
                && !filled.text.to_lowercase().contains("quote")
                && !filled.text.contains(&id.to_string()[..8]),
            "{one} -> {}",
            filled.text
        );
        assert!(
            filled.text.starts_with('甲') && filled.text.ends_with('乙'),
            "{one}"
        );
        assert!(filled.dropped >= 1, "{one}");
    }
    // 紧挨着写重了，只填一次。
    let twice = fill(&format!("{good}{good}"), &source());
    assert_eq!((twice.text.as_str(), twice.dropped), ("渡口很冷。", 1));
    // 半截的后面跟着好的，好的照填。
    let mixed = fill(&format!("{{{{quote:{id}:s\n{good}"), &source());
    assert_eq!(mixed.text, "\n渡口很冷。");
}

#[test]
fn quoted_words_outside_placeholders_are_checked() {
    let filled = fill(
        "他写“三十里外就看见了灯”，又写“灯灭了”，还有「船要绕到对岸」和\"没有这句\"。",
        &source(),
    );
    assert_eq!(filled.unverified, ["灯灭了", "没有这句"]);
    // 半个引号也逃不掉。
    assert_eq!(fill("他写“灯灭了。", &source()).unverified, ["灯灭了。"]);
    // 占位填进引号里，不算另一句话；夹了自己的字就要核。
    let wrapped = fill(&format!("“{}”", mark(2, "s1")), &source());
    assert!(wrapped.unverified.is_empty());
    let padded = fill(&format!("“他喊{}”", mark(2, "s1")), &source());
    assert_eq!(padded.unverified.len(), 1);
}

#[test]
fn an_unread_book_may_not_be_said_to_lack_something() {
    let text = "全书没有交代他的下落。结构完整。通篇未见照应！全书无论哪一章都好。全书未免太长。";
    assert_eq!(
        absence_claims(text, false),
        ["全书没有交代他的下落。", "通篇未见照应！"]
    );
    assert!(absence_claims(text, true).is_empty());
    assert_eq!(
        absence_claims("书中从未提到母亲。自始至终没有回应。", false).len(),
        2
    );
}

/// 模型写坏的占位，连里面自己默写的话和段号都不进成稿。
#[test]
fn nothing_inside_a_miswritten_placeholder_survives() {
    let first = format!("{}:s1", paragraph(1));
    let second = format!("{}:s1", paragraph(2));
    let invented = "渡口很冷，风从对岸吹过来，他一个人站在那里等船，等了很久很久也没有等到";
    let broken = [
        format!("{{{{quote:{first}、{second}}}}}"),
        format!("{{{{quote:{first}，{second}}}}}"),
        format!("{{{{quote:{first}; {second}}}}}"),
        format!("{{{{quote:{first}|{}{invented}}}}}", invented),
        format!("{{{{quote:\n{first}}}}}"),
        "{{quote:第三段:s1".to_owned(),
        format!("{{{first}}}"),
        format!("{{quote {first}"),
        format!("{first}}}}}"),
        first.clone(),
        ":s2".to_owned(),
        "：s1-s3".to_owned(),
    ];
    for one in broken {
        let filled = fill(&format!("甲{one}乙"), &source());
        assert_eq!(filled.text, "甲乙", "{one}");
        assert!(filled.dropped >= 1, "{one}");
    }
    // 原话里本来像残片的字不动。
    let odd = BTreeMap::from([(paragraph(3), format!("代号是 {}:s1。", paragraph(9)))]);
    let filled = fill(&mark(3, "s1"), &odd);
    assert_eq!(filled.text, odd[&paragraph(3)]);
    assert_eq!(filled.dropped, 0);
}

#[test]
fn dropping_a_placeholder_never_eats_a_filled_quote_or_the_next_opening_mark() {
    let source = BTreeMap::from([(paragraph(3), "\"你好。\"她说。\"再见。\"".to_owned())]);
    let good = mark(3, "s1");
    let bad = mark(9, "s1");
    let quote = fill(&good, &source).quotes[0].quote.clone();

    let filled = fill(&format!("他写道：\"{good}{good}\"。"), &source);
    assert_eq!(filled.text, format!("他写道：\"{quote}\"。"));

    let filled = fill(&format!("他写道：{good}{bad}\"另一句\"。"), &source);
    assert_eq!(filled.text, format!("他写道：{quote}\"另一句\"。"));
    assert_eq!(filled.unverified, ["另一句"]);

    let filled = fill(&format!("\"渡口很冷\"{bad}\"他走了\""), &source);
    assert_eq!(filled.text, "\"渡口很冷\"\"他走了\"");
    assert_eq!(filled.unverified, ["渡口很冷", "他走了"]);

    // 真是包着它的那一对还是要走。
    assert_eq!(fill(&format!("甲\"{bad}\"乙"), &source).text, "甲乙");
}

#[test]
fn oddly_quoted_words_are_still_checked() {
    for draft in [
        "他写”灯灭了”。",
        "他写”灯灭了“。",
        "他写灯灭了”。",
        "他写“灯灭了“。",
        "他写＂灯灭了＂。",
        "他写〝灯灭了〞。",
        "他写﹁灯灭了﹂。",
        "他写﹃灯灭了﹄。",
        "他写｢灯灭了｣。",
        "他写„灯灭了‟。",
        "他写‘灯灭了’。",
        "他写'灯灭了'。",
        "他写“渡口很冷。\n灯灭了”。",
    ] {
        let unverified = fill(draft, &source()).unverified;
        assert!(
            unverified.iter().any(|one| one.contains("灯灭了")),
            "{draft} -> {unverified:?}"
        );
    }
    // 英文撇号不是引号。
    assert!(fill("It's late, isn't it", &source()).unverified.is_empty());
}

/// 引号字表和 `ai7-text` 的宽松核对一致：它当引号的，这里都当引号。
#[test]
fn every_mark_grounding_treats_as_a_quote_is_checked() {
    let marks: Vec<char> = ('\u{20}'..='\u{FFEF}')
        .filter(|&one| {
            let written = format!("甲{one}乙");
            one != '"'
                && matches!(
                    ai7_text::ground_quote("甲\"乙", &written, None),
                    ai7_text::Grounding::Found { .. }
                )
        })
        .collect();
    assert!(marks.len() > 20);
    for one in marks {
        let draft = format!("他写{one}灯灭了{one}。");
        let unverified = fill(&draft, &source()).unverified;
        assert!(
            unverified.iter().any(|said| said.contains("灯灭了")),
            "{one} {:?}",
            u32::from(one)
        );
    }
}

#[test]
fn positions_count_the_indent_and_wide_characters() {
    let source = BTreeMap::from([(paragraph(4), "　　𠮷田到了。𠮷田走了。".to_owned())]);
    let filled = fill(&mark(4, "s1"), &source);
    assert_eq!(filled.quotes[0].quote, "𠮷田到了。");
    assert_eq!((filled.quotes[0].at.start, filled.quotes[0].at.end), (2, 8));
}

#[test]
fn each_listed_quote_is_matched_with_its_own_source_words() {
    let draft = format!("“{}”，又写“他喊{}”。", mark(1, "s1"), mark(2, "s1"));
    assert_eq!(
        fill(&draft, &source()).unverified,
        ["他喊𠮷田三十里外就看见了灯。"]
    );
}
