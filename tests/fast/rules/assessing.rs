//! 不调模型定标准。按原则排，每条都有该定严的和不该定严的；多半是公开样书加一两句造出来的。

use std::ops::RangeInclusive;

use ai7_protocol::work::standard::StandardPart;
use ai7_rules::{Assessment, Script, assess};

use super::*;

type Years = Option<RangeInclusive<u16>>;

const ZHAOHUA: &str = "luxun-zhaohua-xishi.docx";
const TODAY: &str = "二〇二二年三月，写于北京。";

fn judged(texts: &[Paragraph]) -> (Level, Years) {
    let found = assess(texts);
    (found.standard.book.level, found.written)
}

/// 另定当代标准的几章。
fn set_apart<'a>(texts: &'a [Paragraph], found: &Assessment) -> Vec<Vec<&'a Paragraph>> {
    let held = |id: &ChapterId| {
        texts
            .iter()
            .filter(|one| one.chapter == Some(*id))
            .collect()
    };
    let mut apart = Vec::new();
    for one in &found.standard.parts {
        if let StandardPart::Chapters { chapters } = &one.part {
            assert_eq!(one.standard.level, Level::Contemporary);
            assert!(!one.standard.basis.is_empty());
            apart.extend(chapters.iter().map(held));
        }
    }
    apart
}

fn titles(texts: &[Paragraph]) -> Vec<String> {
    let apart = set_apart(texts, &assess(texts));
    apart.iter().map(|one| one[0].text.clone()).collect()
}

fn says(found: &Assessment, word: &str) -> bool {
    let basis = &found.standard.book.basis;
    basis.iter().any(|one| one.says.contains(word))
}

/// 在书末、也就是最后一章里，添一行。
fn signed(mut texts: Vec<Paragraph>, line: &str) -> Vec<Paragraph> {
    texts.push(Paragraph {
        chapter: texts.last().expect("有正文").chapter,
        ..paragraph(line)
    });
    texts
}

/// 把一行放到第几段后面，归那一段所在的章。
fn after(texts: &[Paragraph], places: &[(usize, &str)]) -> Vec<Paragraph> {
    let mut texts = texts.to_vec();
    for (at, line) in places.iter().rev() {
        let chapter = texts[*at].chapter;
        texts.insert(
            at + 1,
            Paragraph {
                chapter,
                ..paragraph(line)
            },
        );
    }
    texts
}

/// 《朝花夕拾》去掉各篇的落款。
fn undated() -> Vec<Paragraph> {
    let mut texts = book(ZHAOHUA);
    texts.retain(|one| one.text.chars().count() > 40 || !one.text.starts_with("一九二"));
    texts
}

/// 旧写法换成今天的，`keep` 里的留着。换完只剩“她、它、吗、哪”这样的白话。
fn respelled(mut texts: Vec<Paragraph>, keep: &str) -> Vec<Paragraph> {
    for one in &mut texts {
        let mut before = ' ';
        let mut rest = one.text.chars().peekable();
        let mut text = String::new();
        while let Some(this) = rest.next() {
            let asks = matches!(rest.peek(), Some('？' | '！')) && !"什甚怎这那多".contains(before);
            text.push(match this {
                _ if keep.contains(this) => this,
                '著' => '着',
                '罢' => '吧',
                '么' if asks => '吗',
                _ => this,
            });
            before = this;
        }
        one.text = text;
    }
    texts
}

/// 只留章名是这个的一章。
fn only(mut texts: Vec<Paragraph>, title: &str) -> Vec<Paragraph> {
    let found = texts.iter().find(|one| one.text.contains(title));
    let chapter = found.expect("有这一章").chapter;
    texts.retain(|one| one.chapter == chapter);
    texts
}

// 一、当代标准要有正面证据

#[test]
fn todays_grammar_alone_is_no_proof_of_today() {
    let old = respelled(undated(), "");
    let found = assess(&old);
    assert_eq!(judged(&old), (Level::Light, None));
    assert!(found.standard.parts.is_empty() && found.standard.book.allowed.is_empty());
    assert!(says(&found, "先取较宽的一档"));
    // 当代样稿只在一句里说到手机和电子邮件，十几处“电话”民国就有：不够作证，但写进依据。
    let sample = book("sample1.docx");
    let found = assess(&sample);
    assert_eq!(judged(&sample), (Level::Light, None));
    assert!(says(&found, "手机") && says(&found, "电子邮件") && !says(&found, "电话"));
}

#[test]
fn things_of_today_said_all_through_the_book_are_proof() {
    let sample = book("sample1.docx");
    let (one, two) = ("他去了一趟超市。", "超市关门了。");
    let enough = after(&sample, &[(55, one), (75, two)]);
    let found = assess(&enough);
    assert_eq!(judged(&enough), (Level::Contemporary, None));
    assert!(found.standard.parts.is_empty() && says(&found, "超市"));
    // 样数不够；散得不够开，像只有前言里说到。
    for places in [
        [(55, "他接了一个电话。"), (75, "电影散场了。")],
        [(55, "他放下手机。"), (75, "他拿起手机。")],
        [(15, one), (55, two)],
        [(15, "他打开电脑，连上网络。"), (16, one)],
    ] {
        let texts = after(&sample, &places);
        assert_eq!(judged(&texts).0, Level::Light, "{places:?}");
        assert!(titles(&texts).is_empty(), "{places:?}");
    }
    // 去掉落了款的最后一章，前面的照样够，那行落款就是全书的。
    let texts = signed(after(&enough, &[(40, one)]), TODAY);
    assert_eq!(judged(&texts), (Level::Contemporary, Some(2022..=2022)));
    assert!(titles(&texts).is_empty());
}

#[test]
fn a_late_colophon_speaks_for_its_own_chapter() {
    let sample = book("sample1.docx");
    let texts = signed(sample.clone(), TODAY);
    let found = assess(&texts);
    assert_eq!(judged(&texts), (Level::Light, None));
    assert_eq!(titles(&texts), ["贰"]);
    assert!(says(&found, "2022"), "全书那一份也看得到这个年份");

    // 只有一章，或者章章都有，就是全书的。
    let last = only(sample.clone(), "贰");
    for (line, wanted) in [
        ("一九七九年一月，写于武汉。", (Level::Contemporary, 1979)),
        ("一九七八年十二月，写于武汉。", (Level::Light, 1978)),
    ] {
        let texts = signed(last.clone(), line);
        let years = Some(wanted.1..=wanted.1);
        assert_eq!(judged(&texts), (wanted.0, years), "{line}");
    }
    let each = after(&sample, &[(49, "二〇一九年五月，写于武汉。")]);
    let texts = signed(each, TODAY);
    assert_eq!(judged(&texts), (Level::Contemporary, Some(2019..=2022)));
    assert!(titles(&texts).is_empty());
}

#[test]
fn no_part_with_old_traces_is_held_to_todays_standard() {
    // 每一章末尾都添一行今人的日期，五百字以上的章没有一章被当成今天的。
    for name in OLD_BOOKS {
        let mut texts: Vec<Paragraph> = Vec::new();
        for chapter in chapters(&book(name)) {
            texts.extend(signed(chapter, "二〇二二年三月，校点者记于南京。"));
        }
        let found = assess(&texts);
        assert_eq!(found.standard.book.level, Level::Original, "{name}");
        for one in set_apart(&texts, &found) {
            let chars: usize = one.iter().map(|one| one.text.chars().count()).sum();
            assert!(chars < 500, "{name} {}", one[0].text);
        }
    }
    // 满篇今天的事物，有旧痕迹的照样不定严。
    let modern = "手机、电脑、网络都有了。";
    let filled: Vec<_> = (0..300).step_by(10).map(|at| (at, modern)).collect();
    assert_eq!(judged(&after(&undated(), &filled)).0, Level::Original);
    // 一处“罢”可能是引来的，两处才算。
    let part = only(book("sample1.docx"), "壹");
    for (times, level) in [(1, Level::Contemporary), (2, Level::Light)] {
        let texts = after(&part, &vec![(5, "也只好这样罢。"); times]);
        assert_eq!(judged(&signed(texts, TODAY)).0, level, "{times}");
    }
}

#[test]
fn notes_added_later_do_not_date_the_text() {
    let mut texts = respelled(undated(), "");
    let notes = [
        "手机、电脑、网络，都是后来才有的。他们笑著说：“你来么？你去么？”",
        TODAY,
    ];
    for at in (1..texts.len()).step_by(5).rev() {
        for text in notes {
            let note = Paragraph {
                form: Form::Note,
                chapter: texts[at].chapter,
                ..paragraph(text)
            };
            texts.insert(at + 1, note);
        }
    }
    let found = assess(&texts);
    assert_eq!(judged(&texts), (Level::Light, None));
    assert!(found.standard.parts.is_empty());
}

// 二、原貌保留

#[test]
fn two_old_ways_of_writing_keep_a_book_as_printed_and_one_does_not() {
    for (keep, level, allowed) in [
        ("", Level::Light, 0),
        ("罢", Level::Light, 1),
        ("著", Level::Light, 1),
        ("么", Level::Light, 1),
        ("罢著", Level::Original, 2),
        ("么罢", Level::Original, 2),
    ] {
        let texts = respelled(undated(), keep);
        let found = assess(&texts).standard.book;
        assert_eq!(
            (found.level, found.allowed.len()),
            (level, allowed),
            "{keep}"
        );
    }
    // 直角引号也是一样；“名著、著作”里的“著”，“什么”里的“么”，“也罢”都不是。
    let corner: Vec<Paragraph> = book("sample1.docx")
        .into_iter()
        .map(|one| Paragraph {
            text: one.text.replace('“', "「").replace('”', "」"),
            ..one
        })
        .collect();
    let found = assess(&corner).standard.book;
    assert_eq!((found.level, found.allowed.len()), (Level::Light, 1));
    let texts = paragraphs(&[
        "这部名著，这本专著，他的著作。为什么？怎么？要么？",
        "去也罢，不去也罢，只得作罢。说罢，他走了。",
    ]);
    assert!(assess(&texts).standard.book.allowed.is_empty());
}

#[test]
fn chapter_couplets_or_classical_prose_are_enough_by_themselves() {
    let sample = book("sample1.docx");
    let titled = |titles: [&str; 2]| {
        let mut texts = sample.clone();
        (texts[3].text, texts[50].text) = (titles[0].to_owned(), titles[1].to_owned());
        judged(&texts).0
    };
    assert_eq!(titled(["第一回　得书", "第二回　问字"]), Level::Original);
    assert_eq!(titled(["第一回　得书", "第二回合"]), Level::Light);

    let last = only(book("wujingzi-rulin-waishi.docx"), "第五十六回");
    let preface = only(book("liue-laocan-youji.docx"), "自叙");
    for texts in [last, preface] {
        let found = assess(&texts);
        assert_eq!(found.standard.book.level, Level::Original);
        assert!(says(&found, "文言"));
    }
    // 半文半白的后记不到那么密；引来的古话不是书自己的话。
    let afterword = respelled(only(undated(), "后记"), "");
    let quoting = ["子曰：“学而不思则罔矣，思而不学则殆矣。”"; 40];
    let quoting = paragraphs(&quoting);
    let short = paragraphs(&["天色已晚，众人散去矣。"]);
    for texts in [afterword, quoting, short] {
        assert_eq!(judged(&texts).0, Level::Light);
    }
}

#[test]
fn an_early_colophon_keeps_a_book_as_printed_wherever_the_piece_ends() {
    // 换成今天的写法，只剩落款作证：自序的、篇末的、书末的都算。
    let texts = respelled(book(ZHAOHUA), "");
    assert_eq!(judged(&texts), (Level::Original, Some(1926..=1927)));
    let bare = respelled(undated(), "");
    let line = "一九三二年十月，写于北平。";
    let ends: Vec<usize> = (1..bare.len())
        .filter(|at| bare[*at].form == Form::Heading)
        .map(|at| at - 1)
        .collect();
    let appended = |line: &str, more: &[&str]| {
        let mut texts = signed(bare.clone(), line);
        for one in more {
            texts = signed(texts, one);
        }
        texts
    };
    let year = Some(1932..=1932);
    for texts in [
        after(&bare, &[(ends[1], line)]),
        after(&bare, &[(ends[6], line)]),
        appended(line, &[]),
        appended(line, &["作者", "", "（全书完）"]),
        [appended(line, &[]), chapter("附录", &["作者小传。"])].concat(),
    ] {
        assert_eq!(judged(&texts), (Level::Original, year.clone()));
    }
    // 后面还有正文的，看不出是不是写作时间，只写进依据。
    for inside in [
        after(&bare, &[(ends[6] - 3, line)]),
        appended(line, &["那年北平冬天的雪下得比往年都大"]),
    ] {
        assert_eq!(judged(&inside), (Level::Light, None));
        assert!(says(&assess(&inside), "1932"));
    }

    for (line, level, year) in [
        ("一九四九年九月，写于北平。", Level::Original, 1949),
        ("一九五〇年一月，写于北京。", Level::Light, 1950),
        ("一九五六年三月，改定于北京。", Level::Light, 1956),
    ] {
        let found = judged(&appended(line, &[]));
        assert_eq!(found, (level, Some(year..=year)), "{line}");
    }
}

// 三、写作年代只看落款，对不上就空着

#[test]
fn a_colophon_is_read_in_the_ways_people_write_it() {
    let piece = respelled(only(undated(), "五猖会"), "");
    let read = |line: &str| judged(&signed(piece.clone(), line)).1;
    for (line, from, to) in [
        ("民国元年一月，作者识。", 1912, 1912),
        ("民国二十五年五月，作者记于青岛。", 1936, 1936),
        ("民国廿六年十月", 1937, 1937),
        ("民國三十八年，寫於廣州寓所。", 1949, 1949),
        ("（一九三二年十月。）", 1932, 1932),
        ("鲁迅 一九三二年十月", 1932, 1932),
        ("一九三五，六，十", 1935, 1935),
        ("1932.10.8", 1932, 1932),
        ("１９３２年秋，于上海", 1932, 1932),
        ("一九四〇年十二月二十日，香港完稿。", 1940, 1940),
        ("一九三二年初稿，一九三六年改定。", 1932, 1936),
    ] {
        assert_eq!(read(line), Some(from..=to), "{line}");
    }
    for line in [
        "一九三七年冬，他写了一封信。",
        "那是一九三七年。",
        "“一九三七年十月。”",
        "民国二十六年的冬天，雪下得很大。",
        "一九三七年冬，日军攻占南京。",
        "二十世纪一九三〇年代。",
        "一九三二年十月初版。",
        "共1932字。",
        "编号21932.10",
        "一九三七年冬，工厂内迁，机器拆成零件，装船溯江而上，沿途炸沉三艘，到重庆时只剩一半，厂史里写在头一页",
    ] {
        assert_eq!(read(line), None, "{line}");
    }
}

#[test]
fn a_chronology_is_not_a_colophon() {
    for rows in [
        ["1881年 出生", "1909年 回国教书", "1936年10月19日 逝世"],
        ["1881年 出生", "1936年 五十五岁", "10月19日 逝世"],
    ] {
        let texts = [book(ZHAOHUA), chapter("年表", &rows)].concat();
        assert_eq!(judged(&texts).1, Some(1926..=1927), "{rows:?}");
    }
    // 一行一稿的，和只有两行日期的，不是年表。
    let piece = respelled(only(undated(), "五猖会"), "");
    for (lines, years) in [
        (
            &["一九三一年初稿", "一九三二年二稿", "一九三四年定稿"][..],
            1931..=1934,
        ),
        (&["一九三二年十月", "一九三三年一月"], 1932..=1933),
    ] {
        let lines = lines.iter();
        let texts = lines.fold(piece.clone(), |texts, line| signed(texts, line));
        assert_eq!(judged(&texts), (Level::Original, Some(years)));
    }
}

#[test]
fn years_that_disagree_are_all_shown_and_none_is_picked() {
    // 看不出新旧的正文，一处早年落款，一处今人的。
    let old = respelled(book(ZHAOHUA), "");
    let texts = [chapter("前言", &["文字一律照旧。", TODAY]), old.clone()].concat();
    assert_eq!(judged(&texts), (Level::Original, None));
    let found = assess(&texts);
    assert!(
        ["1926", "1927", "2022"]
            .iter()
            .all(|year| says(&found, year))
    );

    let texts = signed(old, "一九五六年三月，改定于北京。");
    assert_eq!(judged(&texts), (Level::Original, None));
    assert!(says(&assess(&texts), "1956"));

    // 当代稿里夹着早年的信：不说它写于 1937 年，也不替人定成 2022 年。
    let sample = book("sample1.docx");
    for letter in ["民国二十六年十月三日，写于汉口。", "（一九三七年十月。）"]
    {
        let texts = signed(after(&sample, &[(49, letter)]), TODAY);
        let found = assess(&texts);
        assert_eq!(found.written, None, "{letter}");
        assert!(says(&found, "1937") && says(&found, "2022"));
        assert_eq!(titles(&texts), ["贰"]);
    }
    // 章首的时间行是故事里的日子，不碍着这一章的落款；像落款的一行就看不准了。
    let part = only(sample, "壹");
    for (line, wanted) in [
        ("1937年冬", (Level::Contemporary, Some(2022..=2022))),
        ("（一九三七年十月。）", (Level::Light, None)),
    ] {
        let texts = signed(after(&part, &[(20, line)]), TODAY);
        assert_eq!(judged(&texts), wanted, "{line}");
        assert!(says(&assess(&texts), "1937"));
    }
}

#[test]
fn each_piece_of_a_collection_may_carry_its_own_year() {
    let found = judged(&book("luxun-nahan.docx"));
    assert_eq!(found, (Level::Original, Some(1918..=1922)));
}

// 四、今人写的章另定，全书仍照旧作

#[test]
fn what_people_add_today_is_set_apart_and_the_old_work_stays_as_printed() {
    let old = book(ZHAOHUA);
    let years = Some(1926..=1927);
    let note = ["《朝花夕拾》收录了十篇回忆散文，文字一律照旧。", TODAY];
    let texts = [
        chapter("前言", &note),
        old.clone(),
        chapter(
            "编后记",
            &["问过编辑吗？问过，这部名著的著作权早已过期。", TODAY],
        ),
    ]
    .concat();
    assert_eq!(judged(&texts), (Level::Original, years.clone()));
    let found = assess(&texts);
    assert_eq!(titles(&texts), ["前言", "编后记"]);
    assert!(says(&found, "2022"));

    // 没有落款的导读：说的是今天的事物，也算；什么证据也没有的跟着旧作，只会少报。
    for (line, wanted) in [
        ("放下手机，关掉电脑，离开网络，读一读他。", vec!["导读"]),
        ("今天的读者读他，会觉得有些用词陌生。", vec![]),
    ] {
        let texts = [chapter("导读", &[line]), old.clone()].concat();
        assert_eq!(judged(&texts), (Level::Original, years.clone()));
        assert_eq!(titles(&texts), wanted, "{line}");
    }
    // 导读比旧作还长，它说到的事物也不给旧作作证。
    let long = ["放下手机，关掉电脑，离开网络，读一读他。"; 400];
    let piece = respelled(only(undated(), "五猖会"), "");
    let texts = [chapter("导读", &long), piece].concat();
    assert_eq!(judged(&texts).0, Level::Light);
    assert_eq!(titles(&texts), ["导读"]);
    // 早年的编者写的，不是今天的。
    let early = chapter(
        "出版说明",
        &["本书依初稿整理。", "一九三五年六月，记于上海。"],
    );
    let texts = [early, old].concat();
    assert!(titles(&texts).is_empty());
}

#[test]
fn an_old_piece_inside_a_new_book_is_set_apart_too() {
    let old = only(undated(), "五猖会");
    let sample = book("sample1.docx");
    let filled = after(&sample, &[55, 65, 75, 85].map(|at| (at, "超市关门了。")));
    for (new, level) in [(filled, Level::Contemporary), (sample, Level::Light)] {
        // 新写的占绝大多数，旧的那一章合在里面数不出来。
        let texts = [new.clone(), new.clone(), new, old.clone()].concat();
        let found = assess(&texts);
        assert_eq!(found.standard.book.level, level);
        let [only] = &found.standard.parts[..] else {
            panic!("{:?}", found.standard.parts);
        };
        let chapters = vec![old[0].chapter.unwrap()];
        assert_eq!(only.part, StandardPart::Chapters { chapters });
        assert_eq!(only.standard.level, Level::Original);
        assert!(!only.standard.allowed.is_empty() && !only.standard.basis.is_empty());
    }
}

#[test]
fn a_date_added_under_an_old_book_changes_nothing() {
    for name in OLD_BOOKS {
        let old = book(name);
        let before = judged(&old);
        for line in ["二〇二二年三月，校点者记于南京。", "（二〇二二年三月。）"]
        {
            let texts = signed(old.clone(), line);
            let found = assess(&texts);
            assert_eq!(judged(&texts), before, "{name} {line}");
            assert!(titles(&texts).is_empty(), "{name} {line}");
            assert!(says(&found, "2022"), "{name} {line}");
        }
    }
}

/// 没有章号，也没有标题样式。
fn flat(texts: &[Paragraph]) -> Vec<Paragraph> {
    let plain = texts.iter().map(|one| Paragraph {
        chapter: None,
        form: Form::Prose,
        ..one.clone()
    });
    plain.collect()
}

#[test]
fn without_chapter_marks_a_colophon_still_reaches_only_its_own_piece() {
    let front = chapter("前言", &["文字一律照旧。", TODAY]);
    let back = chapter("后记", &["手机、电脑、网络都有了。", "编者", TODAY]);
    for (old, wanted) in [
        (book(ZHAOHUA), (Level::Original, Some(1926..=1927))),
        (respelled(undated(), ""), (Level::Light, None)),
        (
            only(respelled(undated(), ""), "五猖会"),
            (Level::Light, None),
        ),
    ] {
        let mut texts = [front.clone(), old, back.clone()].concat();
        assert_eq!(judged(&flat(&texts)), wanted);
        for one in &mut texts {
            one.chapter = None;
        }
        assert_eq!(judged(&texts), wanted);
        assert!(assess(&texts).standard.parts.is_empty(), "没有章号可指");
    }
    // 只有一篇的，前面是书名、作者名，后面署名和日期分两行，落款照样管到全篇。
    let mut story = only(book("sample1.docx"), "贰");
    story.insert(1, paragraph("刘醒龙"));
    let unfinished = "他一路念着信封上的地址省博物馆背后进东湖公园大门过小梅岭";
    story.insert(20, paragraph(unfinished));
    let texts = signed(signed(flat(&story), "刘醒龙"), "2022年3月于武汉");
    assert_eq!(judged(&texts), (Level::Contemporary, Some(2022..=2022)));
}

#[test]
fn old_words_quoted_by_a_modern_chapter_are_left_alone() {
    let line = "他写作“帐本”，今天帐本不这样写。";
    let texts = [chapter("导读", &[line, TODAY]), book(ZHAOHUA)].concat();
    let found = assess(&texts);
    assert_eq!(titles(&texts), ["导读"]);
    let report = check_with(
        &texts[..3],
        &found.standard,
        &rules(Vec::new()),
        &usual_tables(),
        &[],
    );
    let places: Vec<_> = report.candidates.iter().map(|one| one.at.start).collect();
    assert_eq!(places, [10], "只报引号外面的那一处");
}

// 依据、引文诗词、繁简

#[test]
fn each_basis_points_back_at_the_words_and_quoted_verse_is_set_apart() {
    let mut texts = signed(only(book("sample1.docx"), "贰"), "他放下手机。");
    for (form, text) in [(Form::Verse, "床前明月光"), (Form::Quotation, "逝者如斯")] {
        texts.push(Paragraph {
            form,
            chapter: texts[0].chapter,
            ..paragraph(text)
        });
    }
    let texts = signed(texts, TODAY);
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
    let old = book(ZHAOHUA);
    let other = assess(&old);
    let every = [(&texts, &found), (&old, &other)];
    for (texts, found) in every {
        assert_eq!(found.standard.book.set_by, SetBy::Ai7);
        let parts = found.standard.parts.iter().map(|one| &one.standard);
        let basis = std::iter::once(&found.standard.book).chain(parts);
        for basis in basis.flat_map(|one| &one.basis) {
            let seen = basis.seen.as_ref().expect("都是正文里看见的");
            let mut held = texts.iter();
            let text = &held.find(|one| one.id == seen.at.paragraph).unwrap().text;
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
}

#[test]
fn simplified_traditional_and_mixed_are_told_apart() {
    for (text, script) in [
        ("这个时候我们来说说。", Script::Simplified),
        ("這個時候我們來說說。", Script::Traditional),
        ("這个時候我们来说說。", Script::Mixed),
    ] {
        assert_eq!(assess(&paragraphs(&[text])).script, script, "{text}");
    }
}

#[test]
fn too_little_to_tell_takes_the_wider_level() {
    for texts in [&[][..], &["天色已晚。"]] {
        let found = assess(&paragraphs(texts));
        assert_eq!(found.standard.book.level, Level::Light);
        assert!(!found.standard.book.basis.is_empty(), "说明是看不出来");
    }
}
