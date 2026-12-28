//! 看得见里面的几样：区间怎么算，答复怎么读，装不装得下。走全程的用例在 `tests/fast/planner`。

use ai7_protocol::{
    ids::ParagraphId,
    work::order::{Span, Spot},
};
use serde_json::Value;

use super::{
    Block, Layout, PLAN_RETURNS,
    read::{Found, echo, read},
    tuning::{ECHO_CHARS, SAID_CHARS},
    words::{has_words, one_line},
};

fn paragraph(number: u32) -> ParagraphId {
    format!("00000000-0000-4000-8000-{number:012x}")
        .parse()
        .unwrap()
}

/// 从第几段的第几个字，到第几段的第几个字。
fn span(from: (u32, u32), to: (u32, u32)) -> Span {
    let spot = |(number, offset)| Spot {
        paragraph: paragraph(number),
        offset,
    };
    Span {
        from: spot(from),
        to: spot(to),
    }
}

/// 五段：10 个字、空的、5 个字、另一章的 8 个字、不在哪一章里的 3 个字。
fn layout() -> Layout {
    let rows = [
        (10, Some(1)),
        (0, Some(1)),
        (5, Some(1)),
        (8, Some(2)),
        (3, None),
    ];
    Layout::new((1..).zip(rows).map(|(number, (len, chapter))| Block {
        paragraph: paragraph(number),
        len,
        chapter,
    }))
}

/// 挨着的接成一片，隔着字的不接；重叠、次序不影响。
#[test]
fn places_next_to_each_other_join() {
    let layout = layout();
    let whole = vec![span((1, 0), (3, 5))];
    for parts in [
        &[span((1, 0), (1, 10)), span((2, 0), (3, 5))][..],
        &[span((3, 0), (3, 5)), span((1, 0), (2, 0))][..],
        &[span((1, 0), (3, 2)), span((1, 4), (3, 5))][..],
        &[span((1, 0), (1, 10)), span((1, 10), (3, 5))][..],
    ] {
        assert_eq!(layout.union(parts), whole, "{parts:?}");
    }
    // 中间那一段空的没有算进来，也是一处没核。
    let apart = [span((1, 0), (1, 10)), span((3, 0), (3, 5))];
    assert_eq!(layout.union(&apart), apart);
    assert_eq!(
        layout.minus(&whole, &apart),
        [span((2, 0), (2, 0))],
        "空段也占一处"
    );
    let apart = [span((1, 0), (1, 4)), span((1, 5), (1, 10))];
    assert_eq!(layout.union(&apart), apart);
}

#[test]
fn what_is_left_is_exact() {
    let layout = layout();
    let whole = [span((1, 0), (5, 3))];
    let taken = [span((1, 3), (1, 7)), span((3, 2), (4, 8))];
    let left = [
        span((1, 0), (1, 3)),
        span((1, 7), (3, 2)),
        span((5, 0), (5, 3)),
    ];
    assert_eq!(layout.minus(&whole, &taken), left);
    assert_eq!(layout.common(&whole, &taken), taken);
    assert!(!layout.overlap(&left, &taken));
    assert_eq!(layout.union(&[&left[..], &taken[..]].concat()), whole);
    assert_eq!(layout.minus(&whole, &whole), []);
    assert_eq!(layout.minus(&whole, &[]), whole);
    assert_eq!(layout.minus(&[], &whole), []);
}

/// 整本从头到尾，章外的也在内；补全一章，不带出别的章，也不带出章外的。
#[test]
fn whole_books_and_chapters_are_complete() {
    let layout = layout();
    assert_eq!(layout.whole(), [span((1, 0), (5, 3))]);
    assert_eq!(Layout::default().whole(), []);
    let first = span((1, 0), (3, 5));
    let second = span((4, 0), (4, 8));
    for (some, all) in [
        (&[span((3, 1), (3, 2))][..], &[first][..]),
        (&[span((2, 0), (2, 0))], &[first]),
        (&[span((3, 4), (4, 1))], &[span((1, 0), (4, 8))]),
        (&[span((4, 7), (5, 2))], &[span((4, 0), (5, 2))]),
        (&[span((5, 1), (5, 2))], &[span((5, 1), (5, 2))]),
        (&[second, span((9, 0), (9, 1))], &[second]),
        (&[], &[]),
    ] {
        assert_eq!(layout.chapters(some), all, "{some:?}");
    }
}

/// 随便切几刀：核过的和没核的合起来正好是全部，两边不重叠，再算一遍也不变。
#[test]
fn checked_and_left_always_add_up() {
    let layout = layout();
    let lens = [10, 0, 5, 8, 3];
    let spots: Vec<(u32, u32)> = (1..)
        .zip(lens)
        .flat_map(|(number, len)| (0..=len).map(move |offset| (number, offset)))
        .collect();
    let whole = [span((1, 0), (5, 3))];
    for (at, &from) in spots.iter().enumerate() {
        for &to in &spots[at..] {
            for other in [span((1, 2), (3, 1)), span((4, 0), (4, 8))] {
                let taken = [span(from, to), other];
                let (left, both) = (layout.minus(&whole, &taken), layout.common(&whole, &taken));
                assert!(!layout.overlap(&left, &both), "{taken:?}");
                let all = [&left[..], &both[..]].concat();
                assert_eq!(layout.union(&all), whole, "{taken:?}");
                assert_eq!(layout.union(&both), both, "{taken:?}");
                assert_eq!(layout.union(&left), left, "{taken:?}");
            }
        }
    }
}

/// 倒着的、超出段末的、别的版本的都不认，不自动修正。
#[test]
fn bad_places_are_not_known() {
    let layout = layout();
    for bad in [
        span((3, 0), (1, 0)),
        span((1, 5), (1, 4)),
        span((1, 0), (1, 11)),
        span((1, 0), (9, 0)),
    ] {
        assert!(!layout.knows(&bad), "{bad:?}");
        assert!(!layout.within(&[bad], &[span((1, 0), (5, 3))]), "{bad:?}");
        assert_eq!(layout.union(&[bad]), []);
        assert_eq!(layout.say(&bad), "这一版稿件里找不到的一处");
    }
    assert!(layout.knows(&span((2, 0), (2, 0))));
}

#[test]
fn places_are_said_by_chapter() {
    let layout = layout();
    for (one, said) in [
        (span((1, 0), (1, 10)), "第 1 章第 1 段"),
        (span((1, 3), (1, 3)), "第 1 章第 1 段"),
        (span((2, 0), (2, 0)), "第 1 章第 2 段"),
        (span((1, 0), (3, 5)), "第 1 章第 1 段到第 3 段"),
        // 从上一段的末尾起，就是从下一段起。
        (span((1, 10), (3, 5)), "第 1 章第 2 段到第 3 段"),
        // 到下一段的开头止，没有碰到下一段。
        (span((1, 0), (3, 0)), "第 1 章第 1 段到第 2 段"),
        (span((3, 0), (4, 1)), "第 1 章第 3 段到第 2 章第 1 段"),
        (span((5, 0), (5, 3)), "章外第 1 段"),
    ] {
        assert_eq!(layout.say(&one), said, "{one:?}");
    }
}

/// 读一份答复，列出问题：代码和位置。
fn read_problems(reply: &str) -> Vec<(&'static str, String)> {
    let mut found = Found::default();
    read(reply, &mut found);
    found.0.into_iter().map(|one| (one.code, one.at)).collect()
}

/// 发给模型的格式和收的格式是同一个：照着例子写的，一处也不退。
#[test]
fn the_example_reads_as_it_is_written() {
    let (_, rest) = PLAN_RETURNS.split_once('\n').unwrap();
    let (example, _) = rest.split_once("\n- ").unwrap();
    let mut found = Found::default();
    let draft = read(example, &mut found).unwrap();
    assert_eq!(found.0, []);
    assert_eq!(draft.intent, "打算做什么，一句话");
    let order = &draft.orders[0];
    assert_eq!(order.key.as_deref(), Some("check-3"));
    assert_eq!(order.params.len(), 1);
    assert_eq!(order.gap_ref.len(), 2);
    assert_eq!(draft.lacks[0].need.as_deref(), Some("tool_loop"));
    let olds = [&draft.drop, &order.instead_of, &draft.lacks[0].instead_of];
    assert_eq!(
        olds.map(|olds| olds[0].text.as_str()),
        ["scan-1", "check-2", "ask-1"]
    );
    // 例子里每一项都写着，去掉哪一项必写的都会说。
    let Value::Object(example) = serde_json::from_str(example).unwrap() else {
        panic!("例子不是一个对象");
    };
    for must in ["intent", "orders"] {
        let mut without = example.clone();
        without.remove(must);
        let problems = read_problems(&Value::Object(without).to_string());
        assert_eq!(problems, [("E_MISSING_FIELD", must.to_owned())]);
    }
}

/// 模型写的话以后每一轮都在卡上，太长的退回去写短；上限和约定的返回里说的是同一个数。
#[test]
fn long_words_are_sent_back() {
    let reply = |count: usize| {
        let said = "字".repeat(count);
        let lack = format!(r#"{{"need":"{said}","why":"{said}","gap_ref":["E1"]}}"#);
        read_problems(&format!(
            r#"{{"intent":"{said}","orders":[],"cannot_do":[{lack}]}}"#
        ))
    };
    assert_eq!(reply(SAID_CHARS), []);
    let at: Vec<_> = reply(SAID_CHARS + 1).into_iter().map(|one| one.1).collect();
    assert_eq!(at, ["intent", "cannot_do[0].need", "cannot_do[0].why"]);
    assert!(PLAN_RETURNS.contains(&format!("各最多 {SAID_CHARS} 个字")));
}

/// 写重了的不挑一个用，两种写法都报。
#[test]
fn a_field_written_twice_is_reported() {
    for (reply, at) in [
        (r#"{"intent":"一","intent":"二","orders":[]}"#, "整份答复"),
        (r#"{"intent":"一","orders":[],"orders":[]}"#, "整份答复"),
        // 换成转义写也是同一个名字。
        (
            r#"{"intent":"一","\u0069ntent":"二","orders":[]}"#,
            "整份答复",
        ),
        (
            r#"{"intent":"一","orders":[{"key":"a","key":"b","fragment":"f","scope":["s"],"gap_ref":["E1"]}]}"#,
            "orders[0]",
        ),
    ] {
        let problems = read_problems(reply);
        assert_eq!(problems, [("E_UNKNOWN_FIELD", at.to_owned())], "{reply}");
    }
}

/// 不是一个 JSON 对象的说出在哪里；套着代码框的照收；套得再深也只是读不成，不会崩。
#[test]
fn a_reply_that_is_not_a_plan_is_said_once() {
    for (reply, code) in [
        ("", "E_SCHEMA_VERSION"),
        ("好的，计划如下：{}", "E_SCHEMA_VERSION"),
        (r#"{"intent":"一","orders":[]} 完"#, "E_SCHEMA_VERSION"),
        (r#"{"intent":"一","orders":[]"#, "E_SCHEMA_VERSION"),
        ("[]", "E_TYPE_MISMATCH"),
        ("null", "E_TYPE_MISMATCH"),
    ] {
        let problems = read_problems(reply);
        assert_eq!(problems.len(), 1, "{reply}");
        assert_eq!(problems[0].0, code, "{reply}");
    }
    let deep = "[".repeat(200_000);
    assert_eq!(read_problems(&deep)[0].0, "E_SCHEMA_VERSION");
    let fenced = "```json\n{\"intent\":\"一\",\"orders\":[]}\n```\n";
    assert_eq!(read_problems(fenced), []);
}

/// 照抄模型的字时压成一行、截短，截了就写明。
#[test]
fn quoted_words_stay_on_one_short_line() {
    assert_eq!(
        echo("甲\n【缺口】没有\r\n\u{2028}乙"),
        "“甲 【缺口】没有 乙”"
    );
    let long = "字".repeat(ECHO_CHARS);
    assert_eq!(echo(&long), format!("“{long}”"));
    assert_eq!(echo(&format!("{long}尾")), format!("“{long}……”"));
    assert_eq!(one_line("\n\n"), "");
    for (text, words) in [
        ("灯", true),
        ("3", true),
        ("", false),
        (" 。……\u{200b}", false),
        ("\u{3164}", false),
    ] {
        assert_eq!(has_words(text), words, "{text:?}");
    }
}

#[test]
fn points_must_be_inside_the_given_ranges() {
    let layout = layout();
    let part = [span((1, 3), (1, 7))];
    for (offset, inside) in [(2, false), (3, true), (6, true), (7, false)] {
        let at = (1, offset);
        assert_eq!(layout.within(&[span(at, at)], &part), inside);
    }
    let end = span((1, 10), (1, 10));
    let empty = span((2, 0), (2, 0));
    assert!(!layout.within(&[end], &[empty]));
    assert!(layout.within(&[empty], &[empty]));
    assert!(!layout.within(&[empty], &[span((1, 0), (1, 10))]));
    assert!(!layout.within(&[span((1, 4), (1, 4))], &[]));
    assert!(!layout.within(&[part[0], end], &part));
}
