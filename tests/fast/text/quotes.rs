//! 引文宽松核对：放过什么、不放过什么，返回的都要是原稿的真实文字和位置。

use ai7_text::{Grounding, QuoteForm, TextRange, ground_quote, utf16_len};

/// 找到时写成“逐字|宽松 起..止 原稿文字”。位置和文字在这里核对一致。
fn ground(text: &str, quote: &str, replacement: Option<&str>) -> String {
    match ground_quote(text, quote, replacement) {
        Grounding::Found {
            range,
            text: found,
            form,
        } => {
            assert_eq!(range.slice(text), Ok(found), "{text} {quote}");
            assert_eq!(range.expand(text), Ok(range), "切开了一个字：{text}");
            let form = match form {
                QuoteForm::Verbatim => "逐字",
                QuoteForm::Loose => "宽松",
            };
            format!("{form} {}..{} {found}", range.start, range.end)
        }
        Grounding::NotUnique(ranges) => {
            assert!(ranges.len() > 1 && ranges.is_sorted());
            let parts: Vec<_> = ranges.iter().map(|one| one.slice(text).unwrap()).collect();
            format!("不唯一 {}", parts.join("|"))
        }
        Grounding::Clash => "重叠".to_owned(),
        Grounding::Missing => "没有".to_owned(),
    }
}

#[test]
fn only_listed_differences_are_let_through() {
    for (text, quote, expected) in [
        // 逐字优先。
        ("他说：“走吧。”", "“走吧。”", "逐字 3..8 “走吧。”"),
        (
            "“走吧”，他说“走吧”，她说「走吧」",
            "「走吧」",
            "逐字 14..18 「走吧」",
        ),
        // 空白。
        (
            "　　他 说：走吧。",
            "他说：走吧。",
            "宽松 2..9 他 说：走吧。",
        ),
        (
            "他说：走吧。",
            " 他说：\u{3000}走吧。\n",
            "宽松 0..6 他说：走吧。",
        ),
        (
            "他\u{200B}说：走吧。",
            "他说：走吧。",
            "宽松 0..7 他\u{200B}说：走吧。",
        ),
        ("a  lone wolf", "a lone wolf", "宽松 0..12 a  lone wolf"),
        ("他在a lone wolf里", "alone wolf", "没有"),
        ("卖出1 000件", "卖出1000件", "没有"),
        ("第1. 5个苹果", "第1.5个苹果", "没有"),
        // 全半角。
        (
            "第１２章，归途！",
            "第12章,归途!",
            "宽松 0..8 第１２章，归途！",
        ),
        ("他走了。", "他走了.", "宽松 0..4 他走了。"),
        ("长3。5米", "长3.5米", "没有"),
        ("甲、乙来了", "甲,乙来了", "没有"),
        ("他走了；她没走。", "他走了，她没走。", "没有"),
        // 引号。
        (
            "他说：“走吧。”她没动",
            "他说:\"走吧。\"",
            "宽松 0..8 他说：“走吧。”",
        ),
        (
            "他说：“走吧。”她没动",
            "他说：「走吧。」",
            "宽松 0..8 他说：“走吧。”",
        ),
        (
            "他说：“走吧。”她没动",
            "他说：『走吧。』",
            "宽松 0..8 他说：“走吧。”",
        ),
        ("他说：“走吧。”她没动", "他说：走吧。", "没有"),
        ("他说：《走吧》", "他说：“走吧”", "没有"),
        // 省略号。
        ("我……不去", "我...不去", "宽松 0..5 我……不去"),
        ("我......不去", "我…不去", "宽松 0..9 我......不去"),
        ("我… …不去", "我……不去", "宽松 0..6 我… …不去"),
        ("我……不去", "我…", "逐字 0..2 我…"),
        ("我......不去", "我……", "宽松 0..7 我......"),
        ("他走了。……来", "他走了。...来", "宽松 0..7 他走了。……来"),
        ("他走了。……来", "他走了……来", "没有"),
        ("我不去", "我……不去", "没有"),
        ("我..不去", "我……不去", "没有"),
        // 破折号。
        ("那是——海", "那是—海", "宽松 0..5 那是——海"),
        ("那是──海", "那是--海", "宽松 0..5 那是──海"),
        ("降到-3度", "降到—3度", "没有"),
        ("那是一海", "那是—海", "没有"),
        // 不放过。
        ("他說：走吧。", "他说:走吧。", "没有"),
        ("他慢慢的走，走了", "他慢慢地走,走了", "没有"),
        ("他十七岁，走了", "他17岁,走了", "没有"),
        ("气温−3度，走了", "气温3度,走了", "没有"),
        ("账号，走了", "帐号,走了", "没有"),
        // 只剩标点的不放宽。
        ("我……不去", "...", "没有"),
        ("我不去", " ", "没有"),
        ("我不去", "", "没有"),
        ("", "我", "没有"),
        // 多处。
        (
            "“走吧。”他说。“走吧。”",
            "\"走吧。\"",
            "不唯一 “走吧。”|“走吧。”",
        ),
        (
            "“走吧。”他说。「走吧。」",
            "\"走吧。\"",
            "不唯一 “走吧。”|「走吧。」",
        ),
        ("哈，哈，哈", "哈,哈", "不唯一 哈，哈|哈，哈"),
    ] {
        assert_eq!(ground(text, quote, None), expected, "{text} ← {quote}");
    }
}

#[test]
fn positions_survive_folding() {
    // 前面有代理对、合成表情和会变短的省略号，后面的位置仍要对得上。
    let text = "𠮷田……👨‍👩‍👧说：“cafe\u{301}——关了。”";
    let quote = "说:\"cafe\u{301}-- 关了.\"";
    let start = utf16_len("𠮷田……👨‍👩‍👧");
    let Grounding::Found {
        range,
        text: found,
        form,
    } = ground_quote(text, quote, None)
    else {
        panic!("没找到");
    };
    assert_eq!(range, TextRange::new(start, utf16_len(text)));
    assert_eq!(
        (found, form),
        ("说：“cafe\u{301}——关了。”", QuoteForm::Loose)
    );
    // 不切开一个完整的字。
    assert_eq!(ground("他，cafe\u{301}", "他,cafe", None), "没有");
    assert_eq!(ground("他，👨‍👩‍👧", "他,👨", None), "没有");
    assert_eq!(ground("他，𠮷田", "他,𠮷", None), "宽松 0..4 他，𠮷");
}

#[test]
fn a_miscopied_spot_that_is_to_be_changed_is_refused() {
    let text = "他说：“走 吧……”然后走了。";
    let quote = "他说:\"走吧...\"然后走了。";
    let whole = "宽松 0..15 他说：“走 吧……”然后走了。";
    for (replacement, expected) in [
        // 要改的字抄得没错。
        ("他说:\"走吧...\"然后跑了。", whole),
        ("她说:\"走吧...\"然后走了。", whole),
        ("他说:\"快走吧...\"然后走了。", whole),
        ("他说:\"走吧...\"然后走了。", whole),
        // 正要改冒号、引号、省略号。
        ("他说：\"走吧...\"然后走了。", "重叠"),
        ("他说:走吧...然后走了。", "重叠"),
        ("他说:\"走吧……\"然后走了。", "重叠"),
        ("他说:\"走吧。\"然后走了。", "重叠"),
        // 原稿这里有空白，正要在这里加字。
        ("他说:\"走开吧...\"然后走了。", "重叠"),
        ("全都换掉", "重叠"),
        ("", "重叠"),
    ] {
        assert_eq!(
            ground(text, quote, Some(replacement)),
            expected,
            "{replacement}"
        );
    }
    // 逐字相符的没有走样的地方，改什么都行。
    assert_eq!(
        ground("他说：“走吧”", "他说：“走吧”", Some("他说：走吧")),
        "逐字 0..7 他说：“走吧”"
    );
    // 逗号重了一个，删的是哪一个说不清，其中一个抄走了样。
    assert_eq!(ground("好，,走", "好,,走", Some("好,走")), "重叠");
    // 引文开头的空白是抄多的，正要删它。
    assert_eq!(ground("他说：走", "　他说:走", Some("他说:走")), "重叠");
    // 多处的先报不唯一。
    assert_eq!(
        ground("他，走。他，走。", "他,走。", Some("他;走。")),
        "不唯一 他，走。|他，走。"
    );
}
