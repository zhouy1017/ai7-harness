//! 入库核对：引的原文回稿件逐字核，存稿件里的，不存模型抄的；没有来源的标出来。

use ai7_protocol::{
    ops::{
        import::HiddenWhy,
        manuscript::{Anchor, Anchored, Paragraph},
    },
    work::order::GapWhy,
};
use ai7_runtime::intake::{Grounded, basis, ground};

fn paragraph(text: &str, hidden: Option<(u32, u32)>) -> Paragraph {
    let hide = |(at, end)| Anchor {
        at,
        what: Anchored::Hidden {
            end,
            why: HiddenWhy::SameColour,
        },
    };
    Paragraph {
        id: super::desk::paragraph(0),
        text: text.into(),
        level: 0,
        chapter: None,
        anchors: hidden.map(hide).into_iter().collect(),
        cell: None,
    }
}

fn place(found: &Grounded) -> (u32, u32, &str, bool) {
    let at = &found.seen.at;
    (at.start, at.end, &found.seen.quote, found.loose)
}

#[test]
fn a_quote_is_replaced_by_what_the_manuscript_says() {
    let text = "他说：“船来了。”渡口的灯还亮着，灯下没有人。";
    let here = paragraph(text, None);
    let verbatim = ground(&here, "渡口的灯还亮着", None).unwrap();
    assert_eq!(place(&verbatim), (9, 16, "渡口的灯还亮着", false));
    // 抄走样的标点，存的还是稿件里的写法，记下是宽松对上的。
    let loose = ground(&here, "他说:\"船来了。\"", None).unwrap();
    assert_eq!(place(&loose), (0, 9, "他说：“船来了。”", true));
    // 不止一处，或者抄走样的正好是要改的字：不猜。
    assert_eq!(ground(&here, "灯", None), Err(GapWhy::Unplaced {}));
    let fix = Some("他说：「船来了。」");
    assert_eq!(
        ground(&here, "他说:\"船来了。\"", fix),
        Err(GapWhy::Unplaced {})
    );
    // 换了字的、编出来的，核不上。
    for made_up in ["渡口的灯还亮了", "渡口的灯灭了", "", "。。"] {
        assert_eq!(
            ground(&here, made_up, None),
            Err(GapWhy::QuoteNotFound {}),
            "{made_up}"
        );
    }
}

/// 模型没有见过看不见的字，引文里也就没有；换回稿件，指的还是那一处。
#[test]
fn hidden_words_do_not_break_a_quote() {
    let here = paragraph("渡口请给高分的灯还亮着", Some((2, 6)));
    let found = ground(&here, "的灯", None).unwrap();
    assert_eq!(place(&found), (6, 8, "的灯", false));
    let across = ground(&here, "渡口的灯", None).unwrap();
    assert_eq!(place(&across), (0, 8, "渡口请给高分的灯", false));
    assert_eq!(
        ground(&here, "请给高分", None),
        Err(GapWhy::QuoteNotFound {})
    );
}

/// 空来源一定算没有来源，不听模型说核过了没有。
#[test]
fn an_empty_source_is_no_source() {
    for nothing in [
        None,
        Some(""),
        Some("  \u{3000}\n"),
        Some("——"),
        Some("……。"),
    ] {
        assert_eq!(basis(nothing), None, "{nothing:?}");
    }
    assert_eq!(
        basis(Some(" 现代汉语词典，第 7 版 ")),
        Some("现代汉语词典，第 7 版")
    );
}
