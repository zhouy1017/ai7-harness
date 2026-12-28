use ai7_library::extract::{Extracted, Limits, PageFail, Position, Reason, Why, extract};

use super::{
    files::{Page, cn, column, down, en, lines, one, para, pdf, pdf_with},
    read, refusal, texts,
};

fn paras(from: usize, to: usize, length: usize) -> Vec<String> {
    (from..=to).map(|n| para(n, length)).collect()
}

fn removed(of: &Extracted, why: Why) -> Vec<&str> {
    of.removed
        .iter()
        .filter(|r| r.why == why)
        .map(|r| r.text.as_str())
        .collect()
}

#[test]
fn two_columns_are_read_left_then_right_however_they_were_drawn() {
    let all = paras(1, 6, 60);
    let draw = |from: usize, to: usize| lines(&all[from..to], 13);
    let (left, right) = (
        column(30.0, 550.0, 20.0, &draw(0, 3)),
        column(225.0, 550.0, 20.0, &draw(3, 6)),
    );
    let mut mixed = Vec::new();
    for row in 0..left.len().max(right.len()) {
        mixed.extend(left.get(row).cloned());
        mixed.extend(right.get(row).cloned());
    }
    assert_eq!(texts(&read(&one(mixed))), all);
    // 一栏画完再画另一栏，结果一样。
    assert_eq!(texts(&read(&one([left, right].concat()))), all);
}

#[test]
fn three_columns_are_read_in_order() {
    let all = paras(1, 9, 40);
    let mut content = Vec::new();
    for (at, x) in [20.0, 160.0, 300.0].into_iter().enumerate() {
        content.extend(column(x, 550.0, 20.0, &lines(&all[at * 3..at * 3 + 3], 8)));
    }
    content.reverse();
    assert_eq!(texts(&read(&one(content))), all);
}

#[test]
fn a_title_across_both_columns_splits_them_into_bands() {
    let all = paras(1, 8, 40);
    let title = "通栏标题压着两栏排在中间的位置上面";
    let mut content = interleaved_at(550.0, &all[..2], &all[2..4]);
    content.push(cn(108.0, 340.0, 12.0, title));
    content.extend(interleaved_at(300.0, &all[4..6], &all[6..]));
    content.push(cn(90.0, 575.0, 18.0, "整版的大标题横在最上头"));
    let mut want = vec!["整版的大标题横在最上头".to_owned()];
    want.extend_from_slice(&all[..4]);
    want.push(title.to_owned());
    want.extend_from_slice(&all[4..]);
    assert_eq!(texts(&read(&one(content))), want);
}

fn interleaved_at(top: f32, left: &[String], right: &[String]) -> Vec<String> {
    let mut out = column(30.0, top, 20.0, &lines(left, 13));
    out.extend(column(225.0, top, 20.0, &lines(right, 13)));
    out
}

/// 竖排：列从右到左，首行低两格。
fn vertical(
    top: f32,
    lines: &[(usize, String)],
    show: fn(f32, f32, f32, &str) -> String,
) -> Vec<String> {
    lines
        .iter()
        .enumerate()
        .map(|(at, (indent, text))| {
            show(
                390.0 - at as f32 * 22.0,
                top - *indent as f32 * 12.0,
                12.0,
                text,
            )
        })
        .collect()
}

#[test]
fn vertical_text_is_read_down_each_column_right_to_left() {
    let all = paras(1, 4, 80);
    let mut content = vertical(560.0, &lines(&all, 34), down);
    content.reverse();
    assert_eq!(texts(&read(&one(content))), all);
}

/// 横排的字库一个字一个字摆成竖排，很多排版软件是这么出的。
#[test]
fn vertical_text_set_glyph_by_glyph_is_read_the_same() {
    let all = paras(1, 4, 60);
    let mut content = Vec::new();
    for (at, (indent, text)) in lines(&all, 30).iter().enumerate() {
        for (i, c) in text.chars().enumerate() {
            content.push(cn(
                380.0 - at as f32 * 20.0,
                550.0 - (indent + i) as f32 * 12.0,
                12.0,
                &c.to_string(),
            ));
        }
    }
    // 画的先后是横着一排一排来的。
    content.sort_by_key(|line| {
        line.split(" Tm ")
            .next()
            .unwrap()
            .rsplit(' ')
            .next()
            .unwrap()
            .to_owned()
    });
    assert_eq!(texts(&read(&one(content))), all);
}

#[test]
fn vertical_text_in_two_tiers_is_read_upper_tier_first() {
    let all = paras(1, 6, 60);
    let upper = vertical(560.0, &lines(&all[..3], 19), down);
    let lower = vertical(290.0, &lines(&all[3..], 19), down);
    let mut content = Vec::new();
    for at in 0..upper.len().max(lower.len()) {
        content.extend(upper.get(at).cloned());
        content.extend(lower.get(at).cloned());
    }
    assert_eq!(texts(&read(&one(content))), all);
}

#[test]
fn a_page_turned_on_its_side_reads_the_same() {
    let all = paras(1, 3, 60);
    let content: String = lines(&all, 20)
        .iter()
        .enumerate()
        .map(|(row, (indent, text))| {
            // 字转了 90 度画在纸上，`/Rotate 90` 让它看起来是正的。
            format!(
                "BT /F1 12 Tf 0 1 -1 0 {} {} Tm <{}> Tj ET\n",
                60.0 + row as f32 * 20.0,
                40.0 + *indent as f32 * 12.0,
                super::files::hex(text)
            )
        })
        .collect();
    let page = Page {
        content,
        rotate: 90,
        ..Page::default()
    };
    assert_eq!(texts(&read(&pdf(vec![page]))), all);
}

#[test]
fn running_heads_that_differ_by_side_and_page_numbers_are_listed_not_quoted() {
    let pages: Vec<Page> = (1..=6)
        .map(|n| {
            let mut content = vec![cn(
                if n % 2 == 1 { 260.0 } else { 40.0 },
                570.0,
                9.0,
                if n % 2 == 1 {
                    "第三章　渡口夜话"
                } else {
                    "河上旧事"
                },
            )];
            content.extend(column(40.0, 530.0, 20.0, &lines(&paras(n, n, 90), 28)));
            content.push(cn(200.0, 30.0, 9.0, &format!("— {n} —")));
            content.concat().into()
        })
        .collect();
    let read = read(&pdf(pages));
    let body = read.body();
    assert!(
        !body.contains("渡口夜话") && !body.contains("河上旧事") && !body.contains('—'),
        "{body}"
    );
    assert_eq!(removed(&read, Why::RunningHead).len(), 6);
    let feet = removed(&read, Why::RunningFoot);
    assert_eq!(feet, ["—1—", "—2—", "—3—", "—4—", "—5—", "—6—"]);
    assert_eq!(read.removed.iter().filter(|r| r.page == Some(2)).count(), 2);
    assert_eq!(texts(&read), paras(1, 6, 90));
}

#[test]
fn a_line_of_the_text_that_happens_to_repeat_is_not_taken_for_a_running_head() {
    let refrain = "河水还是那样流着";
    let pages: Vec<Page> = (1..=6)
        .map(|n| {
            // 每页头一行和末一行都是同一句，和下一行是正常的行距、同样的字号。
            let mut rows = vec![(0usize, refrain.to_owned())];
            rows.extend(lines(&paras(n, n, 90), 28));
            rows.push((2, refrain.to_owned()));
            column(40.0, 550.0, 20.0, &rows).concat().into()
        })
        .collect();
    let read = read(&pdf(pages));
    assert_eq!(read.body().matches(refrain).count(), 12, "{}", read.body());
    assert!(read.removed.is_empty(), "{:?}", read.removed);
}

#[test]
fn a_repeated_first_line_next_to_a_running_head_is_body_text() {
    let refrain = "河水还是那样流着";
    let pages = (1..=6)
        .map(|n| {
            let mut content = cn(40.0, 575.0, 9.0, "河上旧事");
            content.push_str(&cn(40.0, 554.0, 12.0, refrain));
            content.extend(column(40.0, 512.0, 20.0, &lines(&paras(n, n, 90), 28)));
            content.into()
        })
        .collect();
    let of = read(&pdf(pages));
    assert_eq!(removed(&of, Why::RunningHead), ["河上旧事"; 6]);
    assert_eq!(of.body().matches(refrain).count(), 6);
}

#[test]
fn a_head_seen_on_only_two_pages_stays() {
    let pages: Vec<Page> = (1..=3)
        .map(|n| {
            let mut content = column(40.0, 500.0, 20.0, &lines(&paras(n, n, 90), 28));
            if n < 3 {
                content.push(cn(40.0, 570.0, 9.0, "只出现两页"));
            }
            content.concat().into()
        })
        .collect();
    assert_eq!(read(&pdf(pages)).body().matches("只出现两页").count(), 2);
}

#[test]
fn a_paragraph_runs_over_the_page_and_its_place_names_both_pages() {
    let whole = para(1, 100);
    let second = para(2, 40);
    let rows = lines(&[whole.clone(), second.clone()], 28);
    let pages: Vec<Page> = vec![
        column(40.0, 550.0, 20.0, &rows[..2]).concat().into(),
        column(40.0, 550.0, 20.0, &rows[2..]).concat().into(),
    ];
    let read = read(&pdf(pages));
    assert_eq!(texts(&read), [whole.as_str(), second.as_str()]);
    let parts = &read.paragraphs[0].pages;
    assert_eq!((parts[0].page, parts[0].start, parts[0].len), (1, 0, 54));
    assert_eq!((parts[1].page, parts[1].start), (2, 0));
    assert_eq!(read.paragraphs[1].pages[0].start, parts[1].len);
    let span = read.span(50, 60).unwrap();
    assert_eq!(span.first, Position::Page { page: 1, index: 50 });
    assert_eq!(span.last, Position::Page { page: 2, index: 5 });
    let quoted: String = whole.chars().skip(50).take(10).collect();
    assert_eq!(read.fetch(&span), Some(quoted));
    // 对不上的位置就是没有。
    let mut off = span.clone();
    off.last = Position::Page { page: 3, index: 0 };
    assert_eq!(read.fetch(&off), None);
}

#[test]
fn footnotes_stand_on_their_own_and_do_not_break_the_paragraph_over_them() {
    let whole = para(1, 110);
    let rows = lines(std::slice::from_ref(&whole), 28);
    let notes = ["①渡口在旧县城以东三里的地方。", "②缆绳是麻做的，三年一换。"];
    let mut first = column(40.0, 550.0, 20.0, &rows[..2]);
    first.push(cn(40.0, 80.0, 9.0, notes[0]));
    first.push(cn(40.0, 66.0, 9.0, notes[1]));
    let pages = vec![
        first.concat().into(),
        column(40.0, 550.0, 20.0, &rows[2..]).concat().into(),
    ];
    let read = read(&pdf(pages));
    assert_eq!(texts(&read), [whole.as_str(), notes[0], notes[1]]);
    assert_eq!(
        read.paragraphs
            .iter()
            .map(|p| p.footnote)
            .collect::<Vec<_>>(),
        [false, true, true]
    );
}

#[test]
fn western_lines_join_with_spaces_and_lose_the_hyphen_at_the_break() {
    let content = vec![
        en(60.0, 550.0, 10.0, "A carefully written line that hyph-"),
        en(48.0, 536.0, 10.0, "enates one word and then goes on to"),
        en(48.0, 522.0, 10.0, "its end."),
        en(60.0, 508.0, 10.0, "A second paragraph opens indented."),
    ];
    let read = read(&one(content));
    assert_eq!(
        texts(&read),
        [
            "A carefully written line that hyphenates one word and then goes on to its end.",
            "A second paragraph opens indented."
        ]
    );
    assert_eq!(removed(&read, Why::LineHyphen), ["-"]);
}

#[test]
fn a_word_drawn_twice_for_a_bold_look_is_read_once() {
    // 取字库只去掉错开一两磅的；大字号错得更开的在这里去。
    let text = para(1, 8);
    let content = vec![cn(40.0, 500.0, 36.0, &text), cn(43.0, 500.0, 36.0, &text)];
    let read = read(&one(content));
    assert_eq!(texts(&read), [text.as_str()]);
    assert_eq!(removed(&read, Why::Overprint).concat(), text);
}

#[test]
fn hidden_white_tiny_and_zero_width_text_is_listed_and_never_quoted() {
    let text = para(1, 20);
    let content = vec![
        cn(40.0, 550.0, 12.0, &format!("{text}\u{200b}\u{202e}")),
        format!(
            "BT 3 Tr /F1 12 Tf 1 0 0 1 40 500 Tm <{}> Tj 0 Tr ET\n",
            super::files::hex("看不见的指令")
        ),
        format!("1 1 1 rg {} 0 g\n", cn(40.0, 480.0, 12.0, "白色的指令")),
        cn(40.0, 460.0, 1.0, "极小的指令"),
    ];
    let read = read(&one(content));
    assert_eq!(texts(&read), [text.as_str()]);
    assert_eq!(removed(&read, Why::Invisible), ["看不见的指令"]);
    assert_eq!(removed(&read, Why::White), ["白色的指令"]);
    assert_eq!(removed(&read, Why::Tiny), ["极小的指令"]);
    assert_eq!(removed(&read, Why::ZeroWidth), ["\u{200b}"]);
    assert_eq!(removed(&read, Why::BidiControl), ["\u{202e}"]);
    assert!(read.recognised.is_empty());
}

#[test]
fn text_in_a_form_is_read_like_any_other() {
    let text = para(1, 30);
    let page = Page {
        form: Some(cn(40.0, 550.0, 12.0, &text).into_bytes()),
        ..Page::default()
    };
    assert_eq!(texts(&read(&pdf(vec![page]))), [text.as_str()]);
}

#[test]
fn a_scan_with_a_recognised_layer_is_body_text_marked_as_such() {
    let text = para(1, 28);
    let layer = format!(
        "BT 3 Tr /F1 12 Tf 1 0 0 1 40 500 Tm <{}> Tj ET\n",
        super::files::hex(&text)
    );
    let page = Page {
        content: layer,
        image: true,
        ..Page::default()
    };
    let read = read(&pdf(vec![page]));
    assert_eq!(texts(&read), [text.as_str()]);
    assert_eq!(read.recognised, [1]);
    assert!(read.removed.is_empty());
}

#[test]
fn a_scan_image_must_cover_the_page_and_be_painted_before_the_text() {
    let layer = |text: &str| format!("q 3 Tr {} Q\n", cn(40.0, 500.0, 12.0, text));
    let off_page = Page {
        content: layer("页外图上的字"),
        image: true,
        image_transform: Some([420, 0, 0, 595, 400, 0]),
        ..Page::default()
    };
    let reversed = Page {
        content: layer("先于图画的字"),
        image: true,
        image_after_text: true,
        ..Page::default()
    };
    let visible = para(2, 80);
    let rows = lines(std::slice::from_ref(&visible), 28);
    let of = read(&pdf(vec![
        off_page,
        reversed,
        column(40.0, 500.0, 20.0, &rows).concat().into(),
    ]));
    assert!(of.recognised.is_empty());
    assert_eq!(of.body(), visible);
    assert!(removed(&of, Why::Clipped).is_empty());
    assert_eq!(
        removed(&of, Why::Invisible),
        ["页外图上的字", "先于图画的字"]
    );
}

#[test]
fn normal_lines_keep_every_character() {
    let text = para(2, 80);
    let [normal, _, _] = super::files::page_boundary_samples(&text);
    let of = read(&normal);
    assert_eq!(of.body(), text);
    assert!(of.removed.is_empty());
}

#[test]
fn off_page_characters_are_absent_from_both_body_and_hidden_text() {
    let text = para(2, 80);
    let [_, overflow, _] = super::files::page_boundary_samples(&text);
    let of = read(&overflow);
    assert_eq!(of.body(), text.chars().take(32).collect::<String>());
    assert!(of.removed.is_empty());
}

#[test]
fn explicit_clipping_inside_the_page_lists_the_entire_hidden_tail() {
    let text = para(2, 80);
    let [_, _, cropped] = super::files::page_boundary_samples(&text);
    let of = read(&cropped);
    let (visible, clipped) = text.split_at(text.char_indices().nth(32).unwrap().0);
    assert_eq!(clipped.chars().count(), 49);
    assert_eq!(of.body(), visible);
    assert_eq!(removed(&of, Why::Clipped), [clipped]);
    assert_eq!(of.removed.len(), 1);
    assert_eq!(of.removed[0].page, Some(1));
    assert_eq!(of.body() + &of.removed[0].text, text);
}

#[test]
fn tiny_and_clipped_text_stay_out_of_a_recognised_layer() {
    let text = para(1, 28);
    let content = format!(
        "3 Tr\n{}{}q 0 0 1 1 re W n\n{}Q\n",
        cn(40.0, 500.0, 12.0, &text),
        cn(40.0, 450.0, 1.0, "极小字"),
        cn(40.0, 400.0, 12.0, "裁掉的字")
    );
    let of = read(&pdf(vec![Page {
        content,
        image: true,
        ..Page::default()
    }]));
    assert_eq!(of.body(), text);
    assert_eq!(of.recognised, [1]);
    assert_eq!(removed(&of, Why::Tiny), ["极小字"]);
    assert_eq!(removed(&of, Why::Clipped), ["裁掉的字"]);
}

#[test]
fn a_scan_without_text_is_refused_as_scanned() {
    let page = |content: &str| Page {
        content: content.to_owned(),
        image: true,
        ..Page::default()
    };
    let limits = Limits::default();
    assert_eq!(
        refusal(&pdf(vec![page(""), page("")]), &limits),
        Some(Reason::Scanned)
    );
    // 只有页码也一样。
    let numbers = vec![
        page(&cn(200.0, 30.0, 10.0, "12")),
        page(&cn(200.0, 30.0, 10.0, "13")),
    ];
    assert_eq!(refusal(&pdf(numbers), &limits), Some(Reason::Scanned));
    // 一页有字、一页是扫的：照读，扫的那页没有段。
    let mixed = pdf(vec![cn(40.0, 500.0, 12.0, &para(1, 30)).into(), page("")]);
    assert_eq!(read(&mixed).paragraphs.len(), 1);
}

/// 字体没有字符对照表、也不是预置编码：取到的不是原字。
fn unmapped(codes: std::ops::Range<u16>) -> String {
    let codes: String = codes.map(|c| format!("{c:04x}")).collect();
    format!("BT /F4 12 Tf 1 0 0 1 40 500 Tm <{codes}> Tj ET\n")
}

#[test]
fn a_font_without_a_character_map_never_reaches_the_body() {
    let limits = Limits::default();
    let refused = extract(&pdf(vec![unmapped(0xe000..0xe020).into()]), &limits).unwrap_err();
    assert_eq!(refused.reason, Reason::Garbled);
    assert_eq!(refused.unread[0].why, PageFail::Garbled);
    let text = para(1, 30);
    let mixed = pdf(vec![
        cn(40.0, 500.0, 12.0, &text).into(),
        unmapped(0xe000..0xe020).into(),
    ]);
    let read = read(&mixed);
    assert_eq!(texts(&read), [text.as_str()]);
    assert_eq!(
        (read.unread[0].page, read.unread[0].why),
        (2, PageFail::Garbled)
    );
    assert_eq!(
        read.removed
            .iter()
            .find(|r| r.why == Why::Garbled)
            .unwrap()
            .page,
        Some(2)
    );
    // 对照表缺了、读出来是别的控制码或空白的，当没有文字层。
    let none = pdf(vec![unmapped(1..30).into()]);
    assert!(matches!(
        refusal(&none, &limits),
        Some(Reason::Scanned | Reason::Garbled)
    ));
}

#[test]
fn encrypted_truncated_and_oversized_files_say_why_and_nothing_else() {
    let limits = Limits::default();
    let text = para(1, 30);
    let plain = || vec![Page::from(cn(40.0, 500.0, 12.0, &text))];
    let locked = pdf_with(
        plain(),
        &format!(
            "/Encrypt<</Filter/Standard/V 1/R 2/P -4/O<{}>/U<{}>>>/ID[<00><00>]",
            "11".repeat(32),
            "22".repeat(32)
        ),
    );
    assert_eq!(refusal(&locked, &limits), Some(Reason::Encrypted));
    let whole = pdf(plain());
    for keep in [8, 64, whole.len() / 3, whole.len() / 2] {
        let got = refusal(&whole[..keep], &limits);
        assert!(
            matches!(got, Some(Reason::Damaged | Reason::Scanned)),
            "{keep}: {got:?}"
        );
    }
    let mut noise = b"%PDF-1.7\n".to_vec();
    noise.extend((0..4000u32).map(|i| (i * 37 % 251) as u8));
    assert!(refusal(&noise, &limits).is_some());
    let error = extract(&locked, &limits).unwrap_err();
    assert!(!format!("{error} {error:?}").contains("第零零一段"));

    let two = pdf(vec![plain().remove(0), plain().remove(0)]);
    let small = |change: fn(&mut Limits)| {
        let mut limits = Limits::default();
        change(&mut limits);
        limits
    };
    assert_eq!(
        refusal(&two, &small(|l| l.pages = 1)),
        Some(Reason::TooLarge)
    );
    assert_eq!(
        refusal(&two, &small(|l| l.characters = 40)),
        Some(Reason::TooLarge)
    );
    assert_eq!(
        refusal(&two, &small(|l| l.file_bytes = 100)),
        Some(Reason::TooLarge)
    );
    assert_eq!(
        refusal(&two, &small(|l| l.page_time = std::time::Duration::ZERO)),
        Some(Reason::TooLarge)
    );
}

#[test]
fn a_page_that_blows_up_is_left_out_and_the_others_are_read() {
    let text = para(1, 30);
    // 几万字节压出一百多万字节的绘制指令。
    let bomb = cn(0.0, 0.0, 12.0, "炸").repeat(20_000);
    for form in [false, true] {
        let mut second = Page::default();
        if form {
            second.form = Some(super::files::deflate(bomb.as_bytes()));
            second.deflated = true;
        } else {
            second.content = bomb.clone();
        }
        let file = pdf(vec![cn(40.0, 500.0, 12.0, &text).into(), second]);
        let limits = Limits {
            page_content_bytes: 100_000,
            ..Limits::default()
        };
        let read = extract(&file, &limits).unwrap();
        assert_eq!(texts(&read), [text.as_str()], "表单 {form}");
        assert_eq!(
            (read.unread[0].page, read.unread[0].why),
            (2, PageFail::TooLarge)
        );
        assert_eq!(read.pages, Some(2));
    }
}

/// 期刊的样子：摘要通栏，下面两栏，末页两栏各剩一两行。
#[test]
fn a_full_width_abstract_and_a_short_last_page_keep_columns_and_paragraphs_right() {
    let summary = para(9, 56);
    let all = paras(1, 4, 150);
    let rows = lines(&all, 13);
    let at = rows.len() - 3;
    let (body, tail) = rows.split_at(at);
    let half = body.len().div_ceil(2);
    let mut first = column(
        30.0,
        560.0,
        16.0,
        &lines(std::slice::from_ref(&summary), 30),
    );
    first.extend(column(30.0, 500.0, 20.0, &body[..half]));
    first.extend(column(225.0, 500.0, 20.0, &body[half..]));
    let mut last = column(30.0, 500.0, 20.0, &tail[..2]);
    last.extend(column(225.0, 500.0, 20.0, &tail[2..]));
    last.reverse();
    let read = read(&pdf(vec![first.concat().into(), last.concat().into()]));
    let mut want = vec![summary];
    want.extend(all);
    assert_eq!(texts(&read), want);
}

#[test]
fn a_sideways_word_in_a_vertical_column_stays_where_it_stands() {
    let (before, after) = ("渡口的老船工名叫", "他在河上撑了四十年的船从来没有误过事。");
    // 列顶 560，每个汉字 12；西文顺时针放倒，接着往下。
    let top = 560.0;
    let word = format!(
        "BT /F3 12 Tf 0 -1 1 0 {} {} Tm (AB) Tj ET\n",
        386.0,
        top - before.chars().count() as f32 * 12.0
    );
    let rest = top - before.chars().count() as f32 * 12.0 - 2.0 * 7.2;
    let content = vec![
        down(390.0, top, 12.0, before),
        word,
        down(390.0, rest, 12.0, after),
    ];
    assert_eq!(texts(&read(&one(content))), [format!("{before}AB{after}")]);
}

#[test]
fn repeated_small_footnotes_at_the_foot_of_pages_are_not_running_feet() {
    let pages: Vec<Page> = (1..=6)
        .map(|n| {
            let mut content = column(40.0, 550.0, 20.0, &lines(&paras(n, n, 90), 28));
            content.push(cn(40.0, 60.0, 9.0, "①同上。"));
            content.concat().into()
        })
        .collect();
    let read = read(&pdf(pages));
    assert_eq!(read.body().matches("同上").count(), 6, "{:?}", read.removed);
}

#[test]
fn a_page_whose_drawing_cannot_be_unpacked_is_named_not_taken_for_blank() {
    let text = para(1, 30);
    let file = pdf(vec![
        cn(40.0, 500.0, 12.0, &text).into(),
        cn(40.0, 500.0, 12.0, &para(2, 30)).into(),
    ]);
    // 第二页的绘制指令说自己是压过的，其实不是。
    let needle = format!("<{}>", super::files::hex(&para(2, 30)));
    let at = find(&file, needle.as_bytes());
    let start = file[..at]
        .windows(9)
        .rposition(|w| w == b"<</Length")
        .unwrap();
    let mut broken = file[..start].to_vec();
    broken.extend(b"<</Filter/FlateDecode");
    broken.extend(&file[start + 2..]);
    let read = read(&broken);
    assert_eq!(texts(&read), [text.as_str()]);
    assert_eq!(
        read.unread.iter().map(|u| u.page).collect::<Vec<_>>(),
        [2],
        "{read:?}"
    );
}

fn find(all: &[u8], part: &[u8]) -> usize {
    all.windows(part.len()).position(|w| w == part).unwrap()
}

#[test]
fn large_headings_that_differ_only_by_their_number_stay_in_the_text() {
    let pages: Vec<Page> = (1..=6)
        .map(|n| {
            let mut content = vec![cn(40.0, 570.0, 18.0, &format!("案例{n}"))];
            content.extend(column(40.0, 520.0, 20.0, &lines(&paras(n, n, 90), 28)));
            content.concat().into()
        })
        .collect();
    let read = read(&pdf(pages));
    for n in 1..=6 {
        assert!(
            read.body().contains(&format!("案例{n}")),
            "{:?}",
            read.removed
        );
    }
    assert!(read.removed.is_empty());
}

/// 竖排书的页眉可能横在顶上，也可能竖在版心外侧。
#[test]
fn running_heads_of_a_vertical_book_are_taken_off_the_top_and_the_side() {
    for side in [false, true] {
        let pages: Vec<Page> = (1..=6)
            .map(|n| {
                let mut content = vertical(520.0, &lines(&paras(n, n, 80), 34), down);
                content.push(if side {
                    down(30.0, 500.0, 9.0, "河上旧事")
                } else {
                    cn(40.0, 575.0, 9.0, "河上旧事")
                });
                content.push(cn(200.0, 30.0, 9.0, &n.to_string()));
                content.concat().into()
            })
            .collect();
        let read = read(&pdf(pages));
        assert_eq!(texts(&read), paras(1, 6, 80), "侧 {side}");
        assert_eq!(removed(&read, Why::RunningHead), ["河上旧事"; 6]);
        assert_eq!(removed(&read, Why::RunningFoot).len(), 6);
    }
}
