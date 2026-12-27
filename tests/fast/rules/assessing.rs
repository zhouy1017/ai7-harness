//! 不调模型定标准：只在原貌保留和轻度规范之间选，今天的东西只写进依据。多半是公开样书加一两句造出来的。

use std::ops::RangeInclusive;

use ai7_protocol::work::standard::StandardPart;
use ai7_rules::{Assessment, Script, assess};

use super::*;

type Years = Option<RangeInclusive<u16>>;

const ZHAOHUA: &str = "luxun-zhaohua-xishi.docx";
const TODAY: &str = "二〇二二年三月，写于北京。";

/// 哪一份里都没有当代标准。
fn judge(texts: &[Paragraph]) -> Assessment {
    let found = assess(texts);
    let parts = found.standard.parts.iter().map(|one| &one.standard);
    let mut every = std::iter::once(&found.standard.book).chain(parts);
    assert!(every.all(|one| one.level != Level::Contemporary));
    found
}

fn judged(texts: &[Paragraph]) -> (Level, Years) {
    let found = judge(texts);
    (found.standard.book.level, found.written)
}

/// 另定原貌保留的几章。
fn set_apart(found: &Assessment) -> Vec<ChapterId> {
    let parts = found.standard.parts.iter();
    let chapters = parts.filter_map(|one| match &one.part {
        StandardPart::Chapters { chapters } => {
            assert_eq!(found.standard.book.level, Level::Light);
            assert_eq!(one.standard.level, Level::Original);
            assert!(!one.standard.allowed.is_empty() && !one.standard.basis.is_empty());
            Some(chapters.clone())
        }
        _ => None,
    });
    chapters.flatten().collect()
}

/// 按定出的标准检查，报出几处。
fn reported(texts: &[Paragraph], found: &Assessment) -> usize {
    let none = rules(Vec::new());
    let report = check_with(texts, &found.standard, &none, &usual_tables(), &[]);
    report.candidates.len()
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

/// 《朝花夕拾》每一篇的落款都写明年份。原书只有头一篇写了，别的只有月日。
fn dated() -> Vec<Paragraph> {
    let mut texts = book(ZHAOHUA);
    let mut added = 0;
    for one in &mut texts {
        if one.text.chars().count() < 10 && one.text.ends_with("日。") {
            one.text.insert_str(0, "一九二六年");
            added += 1;
        }
    }
    assert_eq!(added, 9);
    texts
}

/// 《朝花夕拾》的正文十篇，不要后记：接在书末的落款要落在正文里。
fn without_afterword(texts: Vec<Paragraph>) -> Vec<Paragraph> {
    let mut texts = chapters(&texts);
    let last = texts.pop().expect("有正文");
    assert!(last[0].text.contains("后记"));
    texts.concat()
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

// 一、今天的东西只进依据，不改变档位

#[test]
fn a_text_with_nothing_old_in_it_takes_the_wider_level() {
    let old = respelled(undated(), "");
    let found = assess(&old);
    assert_eq!(judged(&old), (Level::Light, None));
    assert!(found.standard.parts.is_empty() && found.standard.book.allowed.is_empty());
    assert!(says(&found, "先取较宽的一档"));
    let sample = book("sample1.docx");
    let found = assess(&sample);
    assert_eq!(judged(&sample), (Level::Light, None));
    assert!(says(&found, "手机") && says(&found, "电子邮件") && !says(&found, "电话"));
}

#[test]
fn things_of_today_are_written_down_with_their_chapter_and_change_nothing() {
    let shop = [55, 65, 75, 85].map(|at| (at, "超市关门了。"));
    let filled = after(
        &book("sample1.docx"),
        &[&[(30, "他放下手机。")], &shop[..]].concat(),
    );
    let found = assess(&filled);
    assert_eq!(judged(&filled), (Level::Light, None));
    assert!(found.standard.parts.is_empty());
    for line in [
        "“壹”里说到“手机”",
        "“壹”里说到“电子邮件”",
        "“贰”里说到“超市”",
    ] {
        assert!(says(&found, line), "{line}");
    }
    assert!(!says(&found, "“壹”里说到“超市”"));
    // 没有题目的，拿开头几个字称呼它。
    let untitled = "他在街上走了很久，后来在一家超市门口坐下，看着来往的人，一句话也没有说。";
    let line = "“他在街上走了很久，后来在一家超市门口坐下，看着来往……”里说到“超市”";
    assert!(says(&assess(&paragraphs(&[untitled])), line));
    // 中间夹着一处像落款的早年日期，看不准。
    for early in ["（一九三七年十月。）", "一九三七年十月三日。"] {
        let texts = after(&filled, &[(60, early)]);
        assert_eq!(judged(&texts), (Level::Light, None), "{early}");
        assert!(says(&assess(&texts), "“贰”里有一行日期是 1937 年"));
    }
    // 落款只管它所在的那一章，写作年代不替全书定。
    let texts = signed(filled, TODAY);
    assert_eq!(judged(&texts), (Level::Light, None));
    assert!(says(&assess(&texts), "“贰”的落款写于 2022 年"));
}

#[test]
fn a_thing_of_today_counts_only_as_a_word_of_its_own() {
    let texts = book(ZHAOHUA);
    let joined = "他两手机械地搓着。她稍微信了几分。这里要提高铁路的运价。";
    let found = assess(&after(&texts, &[(20, joined)]));
    for word in ["手机", "微信", "高铁"] {
        assert!(!says(&found, word), "{word}");
    }
    // “手机短信”在词典里是一个词。
    let found = assess(&after(&texts, &[(20, "他看完手机短信，坐高铁走了。")]));
    assert!(says(&found, "手机") && says(&found, "高铁"));
}

/// 自拟的三首旧诗，一句一行，不加标点，也没有数字。
fn poems() -> Vec<Paragraph> {
    let poems = [
        [
            "夜泊",
            "江上孤舟夜未眠",
            "渔灯数点隔寒烟",
            "故人书到无来处",
            "几片芦花落枕边",
        ],
        [
            "秋砧",
            "谁家砧杵送秋声",
            "月过中庭分外明",
            "欲寄寒衣无觅处",
            "雁行远去不堪听",
        ],
        [
            "旧宅",
            "门前老柳半枯黄",
            "燕子归来认短墙",
            "多少年来人事改",
            "苔痕依旧上回廊",
        ],
    ];
    poems.map(|one| chapter(one[0], &one[1..])).concat()
}

/// 开头几章，每个字换一换，换成空的就是去掉。
fn recast(name: &str, change: impl Fn(char) -> Option<char>) -> Vec<Paragraph> {
    let mut texts: Vec<_> = chapters(&book(name))
        .into_iter()
        .take(8)
        .flatten()
        .collect();
    for one in &mut texts {
        one.text = one.text.chars().filter_map(&change).collect();
    }
    texts
}

#[test]
fn an_old_work_without_full_stops_is_still_the_text_of_the_book() {
    const RULIN: &str = "wujingzi-rulin-waishi.docx";
    let bare = |one| (!"，。！？；：、…—“”‘’（）《》".contains(one)).then_some(one);
    let half = |one| {
        Some(match one {
            '，' => ',',
            '。' => '.',
            '！' => '!',
            '？' => '?',
            _ => one,
        })
    };
    let front = chapter("前言", &["这本书初版于许多年前。", "文字一律照旧。", TODAY]);
    let back = chapter("编后记", &["手机、电脑、网络都有了。", "编者", TODAY]);
    // 没有写日期的导读，说到今天的事物。
    let guide = chapter("导读", &["放下手机，关掉电脑，离开网络，读一读他。"]);
    for (name, old, level) in [
        ("儒林外史，白文", recast(RULIN, bare), Level::Original),
        ("儒林外史，半角", recast(RULIN, half), Level::Original),
        ("朝花夕拾，半角", recast(ZHAOHUA, half), Level::Original),
        ("旧诗", poems(), Level::Light),
    ] {
        let alone = assess(&old);
        assert_eq!(alone.standard.book.level, level, "{name}");
        let wanted = reported(&old, &alone);
        for (added, texts) in [
            ("前言", [front.clone(), old.clone()].concat()),
            ("编后记", [old.clone(), back.clone()].concat()),
            ("两头", [front.clone(), old.clone(), back.clone()].concat()),
            ("导读", [guide.clone(), old.clone()].concat()),
        ] {
            let found = assess(&texts);
            assert_eq!(
                judged(&texts),
                (level, alone.written.clone()),
                "{name} {added}"
            );
            assert_eq!(reported(&old, &found), wanted, "{name} {added}");
            assert_eq!(judged(&flat(&texts)).0, level, "{name} {added} 没有章号");
        }
    }
}

const MORE: &str = "他的文章几代人都读过，各人读出来的东西并不一样，不必急着下结论。";

/// 今人写的导读和编后记，都没有落款，合起来说到三样今天的事物。`more` 是各自再长几段。
fn unsigned(more: usize) -> [Vec<Paragraph>; 2] {
    let piece = |title: &str, body: [&str; 2]| {
        let body: Vec<&str> = body.into_iter().chain(vec![MORE; more]).collect();
        chapter(title, &body)
    };
    let guide = [
        "今天的读者放下手机读他，会觉得有些用词陌生。这不要紧，读几页就惯了。",
        "那时候的人这样说话，也这样写信。",
    ];
    let back = [
        "稿子先在电脑上排好，再对照初版校过两遍。",
        "有几处拿不准的，从网络上查了旧刊的影印件，仍旧照初版。",
    ];
    [piece("导读", guide), piece("编后记", back)]
}

/// 自拟的民国白话两章，没有落款。
fn plain_old() -> Vec<Paragraph> {
    let one = [
        "天色晚了，铺子都上了门板，只有药店里还点着一盏洋灯。",
        "她把信交给跑街的，问他几时能到汉口。跑街的说，轮船要走三天。",
    ];
    let two = [
        "第二天早上下雨，黄包车都不肯过桥。先生走到学堂，袍子下摆全湿了。",
        "校工说，今天停课，城外又打起来了。先生坐在空的教室里，没有说话。",
    ];
    [chapter("一", &one), chapter("二", &two)].concat()
}

#[test]
fn an_old_work_between_two_unsigned_pieces_of_today_is_not_held_to_todays_standard() {
    let nahan = chapters(&book("luxun-nahan.docx"));
    let diary = nahan.iter().position(|one| one[0].text == "狂人日记");
    let curly = |mut texts: Vec<Paragraph>| {
        for one in &mut texts {
            one.text = one
                .text
                .replace(['「', '『'], "“")
                .replace(['」', '』'], "”");
        }
        texts
    };
    let bare = |mut texts: Vec<Paragraph>| {
        texts.retain(|one| colophon_free(&one.text));
        for one in &mut texts {
            one.text
                .retain(|one| !"，。！？；：、…—“”‘’「」『』（）《》".contains(one));
        }
        texts
    };
    let piece = respelled(only(undated(), "五猖会"), "");
    // 没有标题样式时，这样的题目认不出来，和前面的导读连成一篇。
    let mut asking = piece.clone();
    asking[0].text = "会到哪里去看？".to_owned();
    for (name, old) in [
        ("狂人日记，二，原文", nahan[diary.unwrap() + 2].clone()),
        ("阿Q正传，第四章", curly(only(nahan.concat(), "第四章"))),
        ("呐喊前十二章，白文", bare(nahan[..12].concat())),
        ("五猖会", piece),
        ("问句作题目", asking),
        ("民国白话", plain_old()),
        ("旧诗", poems()),
    ] {
        let alone = assess(&old);
        assert_eq!(alone.standard.book.level, Level::Light, "{name}");
        let wanted = reported(&old, &alone);
        // 这两篇合起来比旧作短的，和比旧作还长的。
        for more in [0, 15] {
            let [front, back] = unsigned(more);
            let mut texts = [front, old.clone(), back].concat();
            let found = assess(&texts);
            assert_eq!(judged(&texts), (Level::Light, None), "{name} {more}");
            assert!(says(&found, "“导读”里说到“手机”"), "{name} {more}");
            assert_eq!(reported(&old, &found), wanted, "{name} {more}");
            assert_eq!(judged(&flat(&texts)).0, Level::Light, "{name} {more} 全平");
            for one in &mut texts {
                one.chapter = None;
            }
            assert_eq!(judged(&texts).0, Level::Light, "{name} {more} 没有章号");
        }
    }
}

/// 今人写在旧作同一章里的话，句句说到今天的事物。
const REMARKS: [&str; 4] = [
    "今天的网络上还有人拿这几句话来说笑，说的人未必读过原文。",
    "像现在低头看手机的人，走在街上也听不见别人说话。",
    "编辑在电脑上放大了旧刊，才看清这一行的字。",
    "这样的铺子今天早换成了超市，只有招牌还认得出来。",
];

/// 今人在每一章里都添几句，至少一句，添到占全章的百分之 `share`。`title` 是前面另起一行“赏析”，
/// 用标题样式，或者只是普通的一行；`place` 是添在旧作的百分之几后面，0 是紧接着章名，100 是章末。
fn remarked(
    old: &[Vec<Paragraph>],
    title: Option<Form>,
    share: usize,
    place: usize,
) -> Vec<Vec<Paragraph>> {
    let length = |one: &Paragraph| one.text.chars().count();
    let old = old.iter().enumerate().map(|(nth, one)| {
        let own: usize = one.iter().map(length).sum();
        // 每一章从不同的一句说起。
        let mut chars = 0;
        let mut lines = REMARKS.iter().cycle().skip(nth);
        let mut added = Vec::new();
        while added.is_empty() || chars * 100 < (own + chars) * share {
            let line = paragraph(lines.next().unwrap());
            chars += length(&line);
            added.push(line);
        }
        if let Some(form) = title {
            let title = paragraph("赏析");
            added.insert(0, Paragraph { form, ..title });
        }
        for added in &mut added {
            added.chapter = one[0].chapter;
        }
        let mut passed = 0;
        let ahead = one.iter().take_while(|one| {
            passed += length(one);
            passed * 100 <= own * place
        });
        let at = ahead.count().max(1);
        [&one[..at], &added, &one[at..]].concat()
    });
    old.collect()
}

/// 看不出新旧的几本：《狂人日记》短的几则，原文一字未改；《阿Q正传》九章和《朝花夕拾》十二篇，换成今天的写法；
/// 自拟的民国白话，一章两段，差不多长。
fn unmarked() -> [(&'static str, Vec<Vec<Paragraph>>); 4] {
    let nahan = chapters(&book("luxun-nahan.docx"));
    let start = nahan.iter().position(|one| one[0].text == "狂人日记");
    let diary = nahan[start.unwrap()..][..14].iter();
    let diary = diary.filter(|one| ["二", "九", "十一", "十二"].contains(&&*one[0].text));
    let ah_q = nahan
        .iter()
        .filter(|one| one[0].text.starts_with('第'))
        .map(|one| {
            let mut one = respelled(one.clone(), "");
            one.retain(|one| colophon_free(&one.text));
            for one in &mut one {
                one.text = one
                    .text
                    .replace(['「', '『'], "“")
                    .replace(['」', '』'], "”");
            }
            one
        });
    let zhaohua = chapters(&respelled(undated(), ""))[1..].to_vec();
    [
        ("狂人日记", diary.cloned().collect()),
        ("阿Q正传", ah_q.collect()),
        ("朝花夕拾", zhaohua),
        ("民国白话", chapters(&[plain_old(), plain_old()].concat())),
    ]
}

#[test]
fn an_old_work_annotated_today_in_every_chapter_is_never_taken_for_todays() {
    for (name, old) in unmarked() {
        assert!(old.len() >= 4, "{name}");
        let whole = old.concat();
        let alone = assess(&whole);
        assert_eq!(alone.standard.book.level, Level::Light, "{name}");
        let wanted = reported(&whole, &alone);
        let check = |texts: &[Paragraph], case: &str| {
            let found = assess(texts);
            assert_eq!(judged(texts), (Level::Light, None), "{name} {case}");
            assert!(found.standard.parts.is_empty(), "{name} {case}");
            assert_eq!(reported(&whole, &found), wanted, "{name} {case}");
            found
        };
        for (title, share, place) in [
            (None, 0, 50),
            (None, 40, 100),
            (Some(Form::Heading), 70, 100),
            (Some(Form::Prose), 0, 100),
        ] {
            let case = format!("{title:?} {share} {place}");
            let every = remarked(&old, title, share, place);
            let found = check(&every.concat(), &case);
            assert!(says(&found, "民国时还没有"), "{name} {case}");
            // 赏析自己落了款的，管的是那一节：每一章都落了，也不是旧作的写作年代。
            if title.is_some() {
                let every = every.into_iter().map(|one| signed(one, TODAY));
                let found = check(&every.collect::<Vec<_>>().concat(), &case);
                for one in &old {
                    let line = format!("“{}”的落款写于 2022 年", one[0].text);
                    assert!(says(&found, &line), "{name} {case} {line}");
                }
            }
        }
        // 每一篇隔开夹两句，各说到一样今天的事物。
        let twice = remarked(&remarked(&old, None, 0, 30), None, 0, 70);
        check(&twice.concat(), "夹两句");
        // 只有最后一章的后面有编后记，题目是普通的一行。
        let mut texts = whole.clone();
        for line in ["编后记", REMARKS[1], REMARKS[2], TODAY] {
            texts = signed(texts, line);
        }
        check(&texts, "编后记");
        // 篇末写着早年的日期，后面才是赏析：看不准，写进依据。
        let dated = old
            .iter()
            .map(|one| signed(one.clone(), "一九二五年十月在北京"));
        let dated: Vec<_> = dated.collect();
        let texts = remarked(&dated, Some(Form::Heading), 0, 100).concat();
        assert!(says(&check(&texts, "1925"), "1925"), "{name}");
    }
}

#[test]
fn a_guide_that_runs_into_the_old_text_proves_nothing_about_it() {
    // 《狂人日记》“二”没有题目那一行，和前面的导读连成一篇。
    let old = unmarked()[0].1[0][1..].to_vec();
    let guide = [
        "放下手机，关掉电脑，离开网络，读一读他。",
        "这一篇写在许多年以前，那时候的人这样说话，也这样写信。",
    ];
    let [_, back] = unsigned(0);
    let texts = [chapter("导读", &guide), old.clone(), back].concat();
    let mut together = texts.clone();
    for one in &mut together {
        one.chapter = texts[0].chapter;
    }
    for texts in [flat(&texts), together, texts] {
        let found = assess(&texts);
        assert_eq!(judged(&texts), (Level::Light, None));
        let old = texts
            .iter()
            .filter(|one| old.iter().any(|old| old.id == one.id));
        let old: Vec<_> = old.cloned().collect();
        let none = rules(Vec::new());
        let report = check_with(&old, &found.standard, &none, &usual_tables(), &[]);
        assert!(report.candidates.is_empty(), "{:?}", report.candidates);
    }
}

/// 不是单独一行日期。
fn colophon_free(text: &str) -> bool {
    text.chars().count() > 40 || !text.trim_start_matches('（').starts_with("一九")
}

#[test]
fn what_is_added_after_an_old_piece_does_not_reach_back_over_it() {
    // 只留整段的：短短一句对白，没有章号时会当成标题，把这一篇切碎。
    let mut piece = respelled(only(undated(), "五猖会"), "");
    piece.retain(|one| one.form == Form::Heading || one.text.chars().count() > 40);
    let long = "这一回的校订到此为止，凡是与初版不同的地方都写在各篇的后面。";
    // 没有章号；连编后记也没有标点，或者全是半角的。
    for (note, comma, stop) in [
        (long, "，", "。"),
        (long, "", ""),
        ("校订到此为止。", ",", "."),
    ] {
        let back = chapter("编后记", &[note, "编者", TODAY]);
        let mut texts = flat(&[piece.clone(), back].concat());
        for one in &mut texts {
            one.text = one.text.replace('，', comma);
            one.text = one.text.replace(['。', '！', '？', '…', '；'], stop);
        }
        assert_eq!(judged(&texts), (Level::Light, None), "{note}{stop}");
    }
    // 篇末提到今天的一年，说的不是写作。
    for line in [
        "1990年 逝世",
        "二〇〇五年 校",
        "1988年5月10日于北京逝世。",
        "1988年 写完《回忆录》",
        "1985年 与人创办杂志",
    ] {
        let texts = signed(piece.clone(), line);
        assert_eq!(judged(&texts), (Level::Light, None), "{line}");
    }
    // 拆成两行也一样；作者署名的，才是他写的日子。
    for (lines, wanted) in [
        (["1988年5月10日", "于北京逝世"], (Level::Light, None)),
        (["1988年5月10日", "病逝於北京"], (Level::Light, None)),
        (["1988年5月10日", "逝世"], (Level::Light, None)),
        (["逝世", "1988年5月10日"], (Level::Light, None)),
        (["编者", "1988年5月"], (Level::Light, None)),
        (["1988年5月", "校点者"], (Level::Light, None)),
        (
            ["刘醒龙", "1988年5月，写于武汉"],
            (Level::Light, Some(1988..=1988)),
        ),
    ] {
        let texts = signed(signed(piece.clone(), lines[0]), lines[1]);
        assert_eq!(judged(&texts), wanted, "{lines:?}");
    }
}

#[test]
fn a_book_signed_today_may_have_a_title_page_but_not_an_early_date_on_it() {
    let sample = book("sample1.docx");
    let each = after(&sample, &[(49, "二〇二二年五月，写于武汉。")]);
    let texts = signed(each, "二〇二二年十月，写于北京。");
    let page = chapter("旧事", &["长篇小说", "某某 著"]);
    let found = judged(&[page, texts.clone()].concat());
    assert_eq!(found, (Level::Light, Some(2022..=2022)));

    let page = chapter("题词", &["献给外祖父", "一九三七年冬"]);
    let texts = [page, texts].concat();
    let found = assess(&texts);
    assert_eq!(judged(&texts), (Level::Original, None));
    let years = ["1937", "2022"];
    assert!(years.iter().all(|year| says(&found, year)));
}

#[test]
fn a_late_colophon_speaks_for_its_own_chapter() {
    let sample = book("sample1.docx");
    let texts = signed(sample.clone(), TODAY);
    assert_eq!(judged(&texts), (Level::Light, None));
    let line = "“贰”的落款写于 2022 年，只管它所在的那一部分";
    assert!(says(&assess(&texts), line));

    // 只有一章，或者章章都有，就是全书的。
    let last = only(sample.clone(), "贰");
    for (line, wanted) in [
        ("一九七九年一月，写于武汉。", 1979),
        ("一九七八年十二月，写于武汉。", 1978),
    ] {
        let texts = signed(last.clone(), line);
        let wanted = (Level::Light, Some(wanted..=wanted));
        assert_eq!(judged(&texts), wanted, "{line}");
    }
    // 两篇差着一年，后一篇可能是后人的跋。
    for (line, years) in [
        ("二〇二二年一月，写于武汉。", Some(2022..=2022)),
        ("二〇二一年五月，写于武汉。", None),
    ] {
        let texts = signed(after(&sample, &[(49, line)]), TODAY);
        assert_eq!(judged(&texts), (Level::Light, years), "{line}");
    }
}

#[test]
fn an_old_work_full_of_things_of_today_is_still_kept_as_printed() {
    let modern = "手机、电脑、网络都有了。";
    for name in OLD_BOOKS {
        // 每一章末尾都添一行今人的日期。
        let mut texts: Vec<Paragraph> = Vec::new();
        for chapter in chapters(&book(name)) {
            texts.extend(signed(chapter, "二〇二二年三月，校点者记于南京。"));
        }
        assert_eq!(judged(&texts).0, Level::Original, "{name}");
        // 满篇今天的事物。
        let places: Vec<_> = (0..texts.len()).step_by(10).collect();
        let places: Vec<_> = places.into_iter().map(|at| (at, modern)).collect();
        assert_eq!(judged(&after(&texts, &places)).0, Level::Original, "{name}");
    }
    // 一处“罢”可能是引来的，两处才算一样旧痕迹。有旧痕迹的，今天的落款不算它的写作年代。
    let part = only(book("sample1.docx"), "壹");
    for (times, years) in [(1, Some(2022..=2022)), (2, None)] {
        let texts = signed(after(&part, &vec![(5, "也只好这样罢。"); times]), TODAY);
        assert_eq!(judged(&texts), (Level::Light, years), "{times}");
        let allowed = assess(&texts).standard.book.allowed;
        assert_eq!(allowed.len(), times - 1, "{times}");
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

    // 一条回目算一样旧痕迹，再有一样就够：单独成稿的一回，前面接着今天的正文，都一样。
    for (name, title) in [
        ("liue-laocan-youji.docx", "第十一回"),
        ("wujingzi-rulin-waishi.docx", "第三十三回"),
        ("wujingzi-rulin-waishi.docx", "第四十一回"),
        ("wujingzi-rulin-waishi.docx", "第四十二回"),
        ("wujingzi-rulin-waishi.docx", "第四十六回"),
    ] {
        let one = only(book(name), title);
        let found = assess(&one);
        assert_eq!(found.standard.book.level, Level::Original, "{title}");
        assert!(says(&found, "回目") && says(&found, "著"), "{title}");
        let texts = [new_chapters("他走了。"), one.clone()].concat();
        let found = assess(&texts);
        assert_eq!(set_apart(&found), [one[0].chapter.unwrap()], "{title}");
    }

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
    let texts = respelled(dated(), "");
    assert_eq!(judged(&texts), (Level::Original, Some(1926..=1926)));
    let bare = respelled(without_afterword(undated()), "");
    let line = "一九三二年十月，写于北平。";
    let ends: Vec<usize> = (1..bare.len())
        .filter(|at| bare[*at].form == Form::Heading)
        .map(|at| at - 1)
        .collect();
    let appended = |old: &[Paragraph], line: &str, more: &[&str]| {
        let mut texts = signed(old.to_vec(), line);
        for one in more {
            texts = signed(texts, one);
        }
        texts
    };
    // 自序的落款也作证，可是不当作正文的写作年代。
    let preface = after(&bare, &[(ends[1], line)]);
    assert_eq!(judged(&preface), (Level::Original, None));
    assert!(says(&assess(&preface), "小引”的落款写于 1932 年"));
    // 十篇里只有一篇落了款的，管不到别的几篇；只有一篇的书，落款就是全书的。
    let piece = only(bare.clone(), "五猖会");
    for (old, year) in [(&bare, None), (&piece, Some(1932..=1932))] {
        for texts in [
            appended(old, line, &[]),
            appended(old, line, &["作者", "", "（全书完）"]),
            [appended(old, line, &[]), chapter("附录", &["作者小传。"])].concat(),
        ] {
            assert_eq!(judged(&texts), (Level::Original, year.clone()));
        }
    }
    for at in [ends[2], ends[6]] {
        let texts = after(&bare, &[(at, line)]);
        assert_eq!(judged(&texts), (Level::Original, None));
        assert!(says(&assess(&texts), "只管它所在的那一部分"));
    }
    // 后面还有正文的，看不出是不是写作时间，只写进依据。
    for inside in [
        after(&bare, &[(ends[6] - 3, line)]),
        appended(&bare, line, &["那年北平冬天的雪下得比往年都大"]),
    ] {
        assert_eq!(judged(&inside), (Level::Light, None));
        assert!(says(&assess(&inside), "1932"));
    }

    for (line, level, year) in [
        ("一九四九年九月，写于北平。", Level::Original, 1949),
        ("一九五〇年一月，写于北京。", Level::Light, 1950),
        ("一九五六年三月，改定于北京。", Level::Light, 1956),
    ] {
        let found = judged(&appended(&piece, line, &[]));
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
        ("鲁迅，一九三二年十月，写于上海", 1932, 1932),
        ("一九三二年十月一日，鲁迅于广州白云楼记。", 1932, 1932),
        ("一九三二年十月三日夜，于武汉", 1932, 1932),
        ("一九三二年十月三日夜，鲁迅题记", 1932, 1932),
        ("一九三六年冬至，写于上海", 1936, 1936),
        ("1932年10月创作于上海", 1932, 1932),
        ("1932年5月第二稿", 1932, 1932),
        ("一九三五，六，十", 1935, 1935),
        ("1932.10.8", 1932, 1932),
        ("１９３２年秋，于上海", 1932, 1932),
        ("一九四〇年十二月二十日，香港完稿。", 1940, 1940),
        ("一九三二年初稿，一九三六年改定。", 1932, 1936),
        ("一九三二年十月八日晚", 1932, 1932),
        ("1926-1936", 1926, 1936),
        ("一九二六—一九二七", 1926, 1927),
        ("（1926——1936。）", 1926, 1936),
        ("1926～1936年", 1926, 1936),
        ("1926 至 1936 年间", 1926, 1936),
        ("1926.10-1927.3", 1926, 1927),
        ("民国十五年至二十五年，写于上海。", 1926, 1936),
        ("民国十五至十六年", 1926, 1927),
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
        "书号 978710000000012345",
        // 说的不一定是写作。
        "1936年 逝世",
        "1936年10月19日 逝世",
        "逝世于1936年10月19日",
        "卒于 1936年",
        "逝世1936年",
        "（1881—1936）",
        "鲁迅（1881—1936）",
        "鲁迅 一九三二年十月",
        "逝世 1936年10月19日",
        "1936年10月19日于上海逝世。",
        "一九三六年十月十九日于上海寓所病逝，享年五十五岁。",
        "1933年2月于上海与萧伯纳合影",
        "1935年春于上海演讲",
        "1918年 写完《狂人日记》",
        "1921年 《药》脱稿",
        "1907年 筹办杂志",
        "1925年 相识于北京",
        "1910年 教书于绍兴",
        "1935年 代人作序",
        // 起止年份没有读全。
        "一九三四年十月至次年三月写于上海",
        "1934年10月—次年3月作于上海",
        "写于一九三四年冬至次年春",
        "写于一九三四年冬至翌春",
        "1934年11月至2月，写于上海",
        "1926—27年",
        "1926-27",
        "写于一九二六、二七年",
        "民国十五、六年",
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
        let texts = [dated(), chapter("年表", &rows)].concat();
        assert_eq!(judged(&texts).1, Some(1926..=1926), "{rows:?}");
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
fn the_dates_of_a_life_are_not_the_years_of_writing() {
    let laocan = book("liue-laocan-youji.docx");
    let zhaohua = dated();
    let life = [
        "1881年 出生",
        "1909年 回国教书",
        "1918年 发表小说，开始用笔名。",
        "1936年10月19日 逝世",
    ];
    let [born, _, _, died] = life;
    for rows in [
        [&life[..], &["（编者辑）"]].concat(),
        [&life[..], &["编者辑于二〇二二年三月"]].concat(),
        vec![born, died],
        vec!["生于1881年", "卒于1936年"],
        vec!["出生 1881年", "逝世 1936年"],
        vec!["1881年", "出生", "1936年", "逝世"],
        vec!["1881年", "1909年", "1936年", "（编者辑）"],
        vec!["鲁迅（1881—1936）"],
        vec!["鲁迅", "（1881—1936）"],
        vec![
            "鲁迅先生的一生，这里只记首尾两件事，别的见全集。",
            "卒于 1936年",
        ],
        vec![died],
    ] {
        let table = chapter("附录年表", &rows);
        let texts = [laocan.clone(), table.clone()].concat();
        for texts in [flat(&texts), texts] {
            assert_eq!(judged(&texts), (Level::Original, None), "{rows:?}");
            assert!(says(&assess(&texts), "1936"), "{rows:?}");
        }
        // 正文写明的照给，或者空着，不把生卒年并进去。
        let texts = [zhaohua.clone(), table].concat();
        for texts in [flat(&texts), texts] {
            let years = judged(&texts).1;
            assert!(
                years.is_none() || years == Some(1926..=1926),
                "{rows:?} {years:?}"
            );
        }
    }
    // 说到在哪里、做什么的，写着“写完”的，年表里只写了地方的，都一样。
    let about = "关于他的生平，知道的不多，这里只记下查得到的几件事，别的留给读者。";
    for rows in [
        vec![about, "一九〇九年八月二十三日于迪化病逝。"],
        vec![about, "1936年10月19日于上海逝世。"],
        vec![
            "1881年9月25日于浙江绍兴出生。",
            "1936年10月19日于上海逝世。",
        ],
        vec![
            "1881年 出生",
            "1909年 回国",
            "1918年 写完《狂人日记》",
            "1936年 于上海病逝",
        ],
        vec![
            "1881年 出生",
            "1909年 回国",
            "1926年 于厦门",
            "1936年 写于上海",
        ],
        vec![
            "1881年 9月25日于浙江绍兴出生。",
            "1902年 往日本留学。",
            "1909年 回国教书。",
            "1918年 发表小说，开始用笔名。",
            "1927年 定居上海。",
            "1936年 10月19日于上海寓所逝世，享年五十五岁。",
        ],
        vec![
            "姓名 鲁迅",
            "出生 1881年9月25日，浙江绍兴",
            "逝世 1936年10月19日",
        ],
    ] {
        let table = chapter("附录 作者小传", &rows);
        for (old, wanted) in [(&laocan, None), (&zhaohua, Some(1926..=1926))] {
            let texts = [old.clone(), table.clone()].concat();
            for texts in [flat(&texts), texts] {
                let years = judged(&texts).1;
                assert!(years.is_none() || years == wanted, "{rows:?} {years:?}");
                let found = assess(&texts);
                assert!(says(&found, "1936") || says(&found, "1909"), "{rows:?}");
            }
        }
    }
    // 扉页上的是出版的日子，旁边只有作者名的，看上去和落款没有两样。
    for name in ["鲁迅", "鲁迅 著"] {
        let page = chapter("呐喊", &[name, "一九二三年八月"]);
        let texts = [page, book("luxun-nahan.docx")].concat();
        assert_eq!(judged(&texts), (Level::Original, None), "{name}");
        assert!(says(&assess(&texts), "1923"), "{name}");
    }
    let page = chapter("老残游记", &["洪都百炼生 著", "一九〇七年"]);
    let texts = [page, laocan].concat();
    assert_eq!(judged(&texts), (Level::Original, None));
    assert!(says(&assess(&texts), "1907"));
}

#[test]
fn a_colophon_that_is_no_longer_at_the_end_leaves_the_years_empty() {
    let note = "注：这里说的是当时的情形，后来的读者未必知道。";
    // 《呐喊》一九一八、一九一九年的几篇，《朝花夕拾》的每一篇。日期后面没有句号的也一样。
    let nahan = book("luxun-nahan.docx");
    for (name, mut texts, years, stop) in [
        ("呐喊", nahan, ["1918", "1919"], "。"),
        ("朝花夕拾", dated(), ["1926"; 2], "。"),
        ("朝花夕拾，没有句号", dated(), ["1926"; 2], ""),
    ] {
        for one in &mut texts {
            if one.text.starts_with("一九二六年") && one.text.chars().count() < 20 {
                one.text = one.text.replace('。', stop);
            }
        }
        let places: Vec<(usize, &str)> = (0..texts.len())
            .filter(|at| {
                let line = texts[*at].text.trim_start_matches('（');
                ["一九一八年", "一九一九年", "一九二六年"]
                    .iter()
                    .any(|year| line.starts_with(year) && line.chars().count() < 20)
            })
            .map(|at| (at, note))
            .collect();
        assert!(!places.is_empty(), "{name}");
        let noted = after(&texts, &places);
        // 附记是编者写的，前面那个日期不是。
        let by_editor = places
            .iter()
            .flat_map(|(at, _)| [(*at, note), (*at, "编者")]);
        let by_editor = after(&texts, &by_editor.collect::<Vec<_>>());
        for texts in [flat(&noted), noted, by_editor] {
            let found = assess(&texts);
            assert_eq!(judged(&texts), (Level::Original, None), "{name}");
            assert!(years.iter().all(|year| says(&found, year)), "{name}");
            assert!(!says(&found, "不当作写作时间"), "{name}");
        }
    }
}

#[test]
fn an_early_colophon_on_a_text_that_knows_today_leaves_the_years_empty() {
    let sample = book("sample1.docx");
    let line = "民国二十六年十月三日，写于汉口。";
    let modern = [(20, "他放下手机，打开电脑。"), (60, "网络断了，高铁停了。")];
    for texts in [
        after(&sample, &[(49, line)]),
        signed(sample.clone(), line),
        signed(after(&sample, &modern), line),
        signed(sample, "一九六五年三月，写于汉口。"),
    ] {
        let found = assess(&texts);
        assert_eq!(judged(&texts).1, None);
        assert!(says(&found, "手机"));
        assert!(says(&found, "1937") || says(&found, "1965"));
    }
}

#[test]
fn years_that_disagree_are_all_shown_and_none_is_picked() {
    // 看不出新旧的正文，一处早年落款，一处今人的。前言写明了是前言，不碍着正文；别的说不准。
    let old = respelled(without_afterword(dated()), "");
    for (title, years) in [("前言", Some(1926..=1926)), ("读他的书", None)] {
        let texts = [chapter(title, &["文字一律照旧。", TODAY]), old.clone()].concat();
        assert_eq!(judged(&texts), (Level::Original, years), "{title}");
        let found = assess(&texts);
        let years = ["1926", "1927", "2022"];
        assert!(years.iter().all(|year| says(&found, year)), "{title}");
    }

    // 有旧痕迹也一样：一九五六年可能是作者改定，也可能是别人校订。
    for old in [old, without_afterword(dated())] {
        for line in ["一九五六年三月，改定于北京。", "1956年 北京"] {
            let texts = signed(old.clone(), line);
            assert_eq!(judged(&texts), (Level::Original, None), "{line}");
            let found = assess(&texts);
            assert!(says(&found, "1956") && says(&found, "1927"), "{line}");
        }
    }

    // 有旧痕迹、只有这么一处的，也说不准是谁写的。
    let texts = signed(without_afterword(undated()), "一九五六年三月，改定于北京。");
    assert_eq!(judged(&texts), (Level::Original, None));

    // 当代稿里夹着早年的信：不说它写于 1937 年，也不替人定成 2022 年。
    let sample = book("sample1.docx");
    for letter in ["民国二十六年十月三日，写于汉口。", "（一九三七年十月。）"]
    {
        let texts = signed(after(&sample, &[(49, letter)]), TODAY);
        let found = assess(&texts);
        assert_eq!(found.written, None, "{letter}");
        assert!(says(&found, "1937") && says(&found, "2022"));
    }
    // 章首的时间行是故事里的日子，不碍着这一章的落款；像落款的一行就看不准了。
    let part = only(sample, "壹");
    for (line, wanted) in [
        ("1937年冬", (Level::Light, Some(2022..=2022))),
        ("（一九三七年十月。）", (Level::Light, None)),
    ] {
        let texts = signed(after(&part, &[(20, line)]), TODAY);
        assert_eq!(judged(&texts), wanted, "{line}");
        assert!(says(&assess(&texts), "1937"));
    }
}

#[test]
fn each_piece_of_a_collection_may_carry_its_own_year() {
    let nahan = book("luxun-nahan.docx");
    // 《鸭的喜剧》没有写，别的篇篇都写了，看得出是作者的习惯。没有标题样式也一样。
    for texts in [flat(&nahan), nahan.clone()] {
        assert_eq!(judged(&texts), (Level::Original, Some(1918..=1922)));
    }
    // 《朝花夕拾》只有头一篇写了年份，别的不替它推；看到的都写进依据。
    let found = judge(&book(ZHAOHUA));
    assert_eq!(found.written, None);
    assert!(says(
        &found,
        "“狗·猫·鼠”的落款写于 1926 年，只管它所在的那一部分"
    ));
    assert!(says(&found, "1927"));
    // 编了号的几节，落款写在最后一节：《狂人日记》《阿Q正传》单独成书，和题目不编号的开头。
    let each = chapters(&nahan);
    for (first, count, year) in [
        ("狂人日记", 14, 1918),
        ("药", 5, 1919),
        ("阿Q正传", 10, 1921),
    ] {
        let start = each.iter().position(|one| one[0].text == first).unwrap();
        let texts = each[start..start + count].concat();
        assert_eq!(judged(&texts).1, Some(year..=year), "{first}");
        // 少了中间一节，前面的是不是同一篇就说不准。
        let mut texts = each[start..start + count].to_vec();
        texts.remove(count - 2);
        assert_eq!(judged(&texts.concat()).1, None, "{first}");
    }
}

/// 一张扉页，三十六个字，没有一句成句的话。
fn title_page(date: &str) -> Vec<Paragraph> {
    let lines = ["鲁迅作回忆散文十篇", "北平未名社出版部印行", date];
    chapter("未名新集之一", &lines)
}

#[test]
fn a_preface_or_a_reprint_note_by_others_does_not_date_an_old_work() {
    const PLAIN: [&str; 2] = [
        "民国十四年十一月七日，胡适记于上海。",
        "一九三五年六月，记于上海。",
    ];
    // 写着编者、校者、重印、再版的；署名常常另占一行。
    const EDITED: [&[&str]; 9] = [
        &["一九三五年六月，编者记于上海。"],
        &["一九三五年六月，校点者识。"],
        &["一九三五年六月", "编　　者"],
        &["本书编者　一九三五年六月"],
        &["編者", "一九三五年六月"],
        &["一九三五年六月，重印时记。"],
        &["1935年6月再版"],
        &["一九五六年三月，编者记于北京。"],
        &["二〇二二年三月，编者记于北京。"],
    ];
    let note = |lines: &[&str]| {
        let body = ["这部书多年没有印过了，这一回依初印本排出，文字一律照旧。"];
        chapter("重印说明", &[&body[..], lines].concat())
    };
    // 放在前面，和不分章放在后面。
    let around = |old: &[Paragraph], lines: &[&str]| {
        let front = [note(lines), old.to_vec()].concat();
        let back = [old.to_vec(), note(lines)].concat();
        [front, flat(&back)].map(|texts| judge(&texts))
    };
    let every = PLAIN.iter().map(std::slice::from_ref);
    let every: Vec<&[&str]> = every.chain(EDITED).collect();
    // 有回目的，哪怕只选了一回，文言的，谁的落款都不算。
    const RULIN: &str = "wujingzi-rulin-waishi.docx";
    const LAOCAN: &str = "liue-laocan-youji.docx";
    for (name, old, lines) in [
        ("儒林外史", book(RULIN), &every[..3]),
        ("老残游记", book(LAOCAN), &every[..3]),
        ("儒林外史，一回", only(book(RULIN), "第二回"), &every[..]),
        ("老残游记，自叙", only(book(LAOCAN), "自叙"), &every[..]),
    ] {
        for lines in lines {
            for found in around(&old, lines) {
                assert_eq!(found.standard.book.level, Level::Original, "{name}");
                assert_eq!(found.written, None, "{name} {lines:?}");
                assert!(says(&found, "“重印说明”的落款"), "{name} {lines:?}");
            }
        }
    }
    // 题目认不出是序跋的，扉页写了好几行的，不另起题目、接在末一回后面的，都一样。
    for (name, old) in [
        ("儒林外史", book(RULIN)),
        ("老残游记", book(LAOCAN)),
        ("儒林外史，一回", only(book(RULIN), "第二回")),
        ("老残游记，自叙", only(book(LAOCAN), "自叙")),
    ] {
        let line = "民国二十七年六月一日，蔡元培识。";
        let note = chapter("后序", &[MORE, line]);
        for texts in [
            [note.clone(), old.clone()].concat(),
            [old.clone(), note].concat(),
            [title_page("民国二十七年十二月"), old.clone()].concat(),
            signed(signed(old, MORE), line),
        ] {
            let found = judge(&texts);
            assert_eq!(found.standard.book.level, Level::Original, "{name}");
            assert_eq!(found.written, None, "{name}");
            assert!(says(&found, "1938"), "{name}");
        }
    }
    // 正文自己有落款的，照正文的。
    let nahan = book("luxun-nahan.docx");
    for (name, old, years) in [
        ("呐喊", nahan, 1918..=1922),
        ("朝花夕拾", dated(), 1926..=1926),
    ] {
        for lines in EDITED {
            for found in around(&old, lines) {
                assert_eq!(found.written, Some(years.clone()), "{name} {lines:?}");
                assert!(says(&found, "不当作写作年代"), "{name} {lines:?}");
            }
        }
    }
    // 后人的话比文言的正文还长，也一样。
    let long = chapter("序", &[MORE; 300]);
    let texts = [signed(long, PLAIN[0]), only(book(LAOCAN), "自叙")].concat();
    assert_eq!(judged(&texts).1, None);
    // 文言写的短文，合起来才看得出。
    let short = ["山高月小，水落石出矣。", "归而记之，亦可乐也。"];
    let mut texts = ["甲", "乙", "丙"]
        .map(|title| chapter(title, &short))
        .concat();
    texts.extend(signed(chapter("序", &[MORE; 2]), PLAIN[0]));
    assert_eq!(judged(&texts), (Level::Original, None));
    // 没有别的落款，也不拿它顶。
    let piece = respelled(only(undated(), "五猖会"), "");
    for lines in EDITED {
        let texts = lines
            .iter()
            .fold(piece.clone(), |texts, line| signed(texts, line));
        assert_eq!(judged(&texts).1, None, "{lines:?}");
        assert!(says(&assess(&texts), "不当作写作年代"), "{lines:?}");
    }
    // 接在作者的落款后面的，不碍着作者的。
    for more in [
        &["一九三五年六月，编者再记。"][..],
        &["1935年6月再版", "1948年再版"],
    ] {
        let texts = signed(piece.clone(), "一九三二年十月，写于北平。");
        let texts = more.iter().fold(texts, |texts, line| signed(texts, line));
        assert_eq!(judged(&texts).1, Some(1932..=1932), "{more:?}");
    }
}

/// 换掉每一章的题目。
fn retitled(old: Vec<Vec<Paragraph>>, title: impl Fn(usize, &str) -> String) -> Vec<Paragraph> {
    let each = old.into_iter().enumerate().map(|(nth, mut one)| {
        one[0].text = title(nth, &one[0].text);
        one
    });
    each.collect::<Vec<_>>().concat()
}

#[test]
fn only_the_text_itself_dates_the_book() {
    let nahan = chapters(&book("luxun-nahan.docx"))[..26].concat();
    let mut bare = nahan.clone();
    bare.retain(|one| colophon_free(&one.text));
    // 古典白话，题目不写“第几回”。
    let laocan = chapters(&book("liue-laocan-youji.docx"))[2..6].to_vec();
    let laocan = retitled(laocan, |_, title| {
        title.replace('第', "卷").replacen('回', "", 1)
    });
    let rulin = chapters(&book("wujingzi-rulin-waishi.docx"))[1..3].to_vec();
    let rulin = retitled(rulin, |nth, _| ["王冕", "范进中举"][nth].to_owned());
    let books = [
        ("呐喊", nahan, Some(1918..=1920)),
        ("呐喊，没有落款", bare, None),
        ("朝花夕拾", dated(), Some(1926..=1926)),
        ("朝花夕拾，没有落款", undated(), None),
        ("朝花夕拾，今天的写法", respelled(undated(), ""), None),
        ("老残游记，分卷", laocan, None),
        ("儒林外史，两篇", rulin, None),
    ];
    let body = "这部书多年没有印过了，这一回依初印本排出，文字一律照旧。";
    let notes = [
        (
            "重印说明",
            &["民国十四年十一月七日，胡适记于上海。"][..],
            "1925",
        ),
        ("说　明", &["一九三五年六月，记于上海。"], "1935"),
        ("序", &["民国二十七年六月一日，蔡元培识。"], "1938"),
        (
            "出版说明",
            &["人民文学出版社编辑部", "一九五八年四月"],
            "1958",
        ),
        ("編後記", &["汪原放　一九四〇年十一月于上海"], "1940"),
        ("附录一　作者小传", &["一九四八年四月"], "1948"),
    ];
    for (name, old, years) in &books {
        for (nth, (title, lines, year)) in notes.into_iter().enumerate() {
            // 一回放在前面，一回放在后面；分章的，和不分章也没有标题样式的。
            let note = chapter(title, &[&[body], lines].concat());
            let front = [note.clone(), old.clone()].concat();
            let back = [old.clone(), note].concat();
            let texts = match nth % 2 {
                0 => [front, flat(&back)],
                _ => [back, flat(&front)],
            };
            // 序跋写得比正文还早，对不上，空着。
            let noted: u16 = year.parse().unwrap();
            let years = years.clone().filter(|years| *years.start() <= noted);
            for texts in texts {
                let found = judge(&texts);
                assert_eq!(found.written, years, "{name} {title}");
                assert!(says(&found, &format!("“{title}”")), "{name} {title}");
                assert!(says(&found, year), "{name} {title}");
            }
        }
    }
    // 今天的书也一样：章章落了款，序是后来加的。
    let sample = book("sample1.docx");
    let each = after(&sample, &[(49, "二〇二二年五月，写于武汉。")]);
    let texts = signed(each, "二〇二二年十月，写于北京。");
    let preface = chapter("自序", &[body, "二〇二五年一月，写于武汉。"]);
    let texts = [preface, texts].concat();
    assert_eq!(judged(&texts).1, Some(2022..=2022));
    // 题目里有这几个字的词不是。
    for title in ["秩序", "引力", "说明书", "第一章　序"] {
        let texts = chapter(title, &[body, "一九三一年四月，写于上海。"]);
        assert_eq!(judged(&texts).1, Some(1931..=1931), "{title}");
    }
}

#[test]
fn a_preface_in_several_parts_does_not_date_the_book_either() {
    let body = "这部书多年没有印过了，这一回依初印本排出，文字一律照旧。";
    let date = "民国二十七年六月一日，蔡元培识。";
    let mut nahan = book("luxun-nahan.docx");
    nahan.truncate(119);
    let bare = undated();
    let heads = |titles: &[&str]| {
        let every = titles.iter().map(|title| chapter(title, &[body]));
        every.collect::<Vec<_>>().concat()
    };
    for (name, note) in [
        // 序里又分一、二、三，落款在最后一节。
        ("分节", signed(heads(&["序", "一", "二", "三"]), date)),
        // “附录”自己只有一行，里面的几篇另有题目。
        (
            "附录",
            [
                chapter("附录", &[]),
                signed(heads(&["读后"]), date),
                signed(heads(&["他的一生"]), date),
            ]
            .concat(),
        ),
        // 题目下面另起一行署名；中间有不成句的短行。
        (
            "署名",
            chapter("序", &["蔡元培", body, "初印本的样子", body, date]),
        ),
    ] {
        for (old, years) in [(&nahan, Some(1918..=1918)), (&bare, None)] {
            for texts in [
                [note.clone(), old.clone()].concat(),
                [old.clone(), note.clone()].concat(),
            ] {
                for texts in [flat(&texts), texts] {
                    let found = judge(&texts);
                    let given = found.written.clone();
                    assert!(given.is_none() || given == years, "{name} {given:?}");
                    assert!(says(&found, "1938"), "{name}");
                }
            }
        }
    }
    // 没有落款的说明后面，正文照常；编了号的章总是正文。
    let texts = [heads(&["出版说明"]), dated()].concat();
    assert_eq!(judged(&texts).1, Some(1926..=1926));
    let novel = heads(&["出版说明", "第一章　序", "第二章　归来"]);
    let novel = signed(novel, "一九三三年十月，写于北平。");
    for texts in [flat(&novel), novel] {
        assert_eq!(judged(&texts).1, Some(1933..=1933));
    }
    // 前面的目录里也有“附录”，那不是它开始的地方。
    let contents = paragraphs(&["目录", "自序", "狂人日记", "孔乙己", "附录", "后记"]);
    let texts = flat(&[contents, book("luxun-nahan.docx")].concat());
    assert_eq!(judged(&texts).1, Some(1918..=1922));
}

#[test]
fn what_others_add_under_any_title_never_gives_a_wrong_year() {
    let body = "这部书多年没有印过了，这一回依初印本排出，文字一律照旧。";
    // 序里又分了带题目的小节，落款在第二节。
    let parts = |line: &str| {
        let first = chapter("一　作者的生平", &[body, body]);
        let second = chapter("二　这部书的版本", &[body, line]);
        [chapter("序", &[body]), first, second].concat()
    };
    let nahan = book("luxun-nahan.docx");
    let mut bare = nahan.clone();
    bare.retain(|one| colophon_free(&one.text));
    let laocan = chapters(&book("liue-laocan-youji.docx"))[2..6].to_vec();
    let laocan = retitled(laocan, |_, title| {
        title.replace('第', "卷").replacen('回', "", 1)
    });
    let piece = respelled(only(undated(), "五猖会"), "");
    let dated_piece = signed(piece.clone(), "一九三二年十月，写于北平。");
    const FAR: [&str; 2] = [
        "民国二十七年六月一日，蔡元培识。",
        "一九五七年三月，记于北京。",
    ];
    // 后面的一行离正文的年份很近，只差一年。
    for (name, old, years, near) in [
        (
            "呐喊",
            nahan.clone(),
            Some(1918..=1922),
            "民国十二年八月，胡适记于上海。",
        ),
        ("呐喊，没有落款", bare, None, "一九二三年八月"),
        (
            "朝花夕拾",
            book(ZHAOHUA),
            None,
            "一九二七年五月，记于广州。",
        ),
        (
            "朝花夕拾，篇篇落款",
            dated(),
            Some(1926..=1926),
            "一九二七年五月，记于广州。",
        ),
        ("朝花夕拾，没有落款", undated(), None, "一九二六年十月"),
        ("老残游记，分卷", laocan, None, "一九〇七年"),
        ("五猖会", piece.clone(), None, "一九二六年十月"),
        (
            "五猖会，有落款",
            dated_piece.clone(),
            Some(1932..=1932),
            "一九三三年六月，记于上海。",
        ),
    ] {
        assert_eq!(judged(&old).1, years, "{name}");
        let lines = [near, FAR[0], FAR[1]];
        for (nth, title) in ["后序", "绪言", "校勘记", "编后语", "分节", "扉页"]
            .into_iter()
            .enumerate()
        {
            let note = |line: &str| match title {
                "分节" => parts(line),
                "扉页" => title_page(line),
                _ => chapter(title, &[body, line]),
            };
            // 放在前面的，不分章放在后面的，一前一后两篇同一年的。
            let [one, two, three] = [0, 1, 2].map(|more| lines[(nth + more) % 3]);
            let front = [note(one), old.clone()].concat();
            let back = flat(&[old.clone(), note(two)].concat());
            let both = [note(three), old.clone(), chapter("再记", &[body, three])].concat();
            let near = [note(near), old.clone(), chapter("再记", &[body, near])].concat();
            for texts in [front, back, both, near] {
                let given = judged(&texts).1;
                assert!(
                    given.is_none() || given == years,
                    "{name} {title} {given:?}"
                );
            }
        }
    }

    // 后人写的比旧作长得多，或者一前一后都是，旧作自己没有落款。
    let line = FAR[0];
    let long = signed(chapter("后序", &[MORE; 800]), line);
    // 没有标题样式时，这样的题目认不出来，和前面的导读连成一篇。
    let mut asking = piece.clone();
    asking[0].text = "会到哪里去看？".to_owned();
    let short = |title: &str| chapter(title, &[body, line]);
    let headed = |mut texts: Vec<Paragraph>| {
        for one in &mut texts {
            one.chapter = None;
        }
        texts
    };
    for texts in [
        [long.clone(), piece.clone()].concat(),
        [piece.clone(), long].concat(),
        flat(&[chapter("导读", &[body]), asking.clone(), short("后序")].concat()),
        // 正文自己有落款，也分不清那一处是不是导读的。
        flat(
            &[
                chapter("导读", &[body]),
                signed(asking, "一九三二年十月，写于北平。"),
                short("后序"),
            ]
            .concat(),
        ),
        // 只有标题样式，不分章，正文没有题目。
        headed([chapter("导读", &[body]), piece[1..].to_vec(), short("后序")].concat()),
        flat(
            &[
                chapter("序", &[body, "一九三八年六月"]),
                poems(),
                short("再记"),
            ]
            .concat(),
        ),
    ] {
        assert_eq!(judged(&texts).1, None);
    }
    // 没有落款的导读，几句话不碍着正文的落款；长的，里面可能就是一篇没有落款的正文。
    for (more, years) in [(0, Some(1932..=1932)), (100, None)] {
        let guide = chapter("导读", &vec![MORE; more]);
        for texts in layouts([guide, dated_piece.clone()].concat()) {
            assert_eq!(judged(&texts).1, years, "{more}");
        }
    }
    // 篇篇后面都有后人的评点，一篇也没有漏。
    let old = chapters(&respelled(undated(), ""))[1..].to_vec();
    let every = old.into_iter().map(|one| {
        let mut note = chapter("评点", &[MORE; 120]);
        for one_line in &mut note {
            one_line.chapter = one[0].chapter;
        }
        signed([one, note].concat(), line)
    });
    assert_eq!(judged(&every.collect::<Vec<_>>().concat()).1, None);
    // 三篇都比正文晚两年：中间断开了。
    let three = ["后序", "绪言", "编后语"].map(|title| chapter(title, &[body, "一九二四年三月"]));
    assert_eq!(judged(&[nahan.clone(), three.concat()].concat()).1, None);
    // 扉页上写着出版的，不碍着正文；没有写的看不准，不说成落款。
    let found = judge(&[title_page("一九二八年九月"), nahan.clone()].concat());
    assert_eq!(found.written, Some(1918..=1922));
    assert!(says(&found, "1928 年，编者、校者、出版社写的"));
    let lines = ["鲁迅作短篇小说十五篇", "北京北新书局", "一九二八年九月"];
    let found = judge(&[chapter("乌合丛书之一", &lines), nahan.clone()].concat());
    assert_eq!(found.written, None);
    assert!(says(&found, "里有一行日期是 1928 年，看不准"));
    // 写明是附录的，里面的几篇不算正文。
    let review = |title: &str| chapter(title, &[body, "一九二三年十月，记于北京。"]);
    let inside = ["读后", "他的一生", "再读"].map(review).concat();
    let texts = [nahan, chapter("附录", &[]), inside].concat();
    assert_eq!(judged(&texts).1, Some(1918..=1922));
}

#[test]
fn a_line_with_a_name_a_date_and_a_place_is_not_passed_over() {
    let piece = respelled(only(undated(), "五猖会"), "");
    // 早年的：看不准是不是写作时间，档位取宽，写进依据。
    for line in [
        "巴金　一九三二年十月于上海",
        "沈从文　一九三二年三月二十三日　北平",
        "一九三二年十月，沈从文于北平",
        "一九三二年十月，沈从文于北平。",
        "民国二十一年十月茅盾于上海",
        "1932年10月10日，巴金于上海",
        "一九三二年端午节于上海",
        "一九三二年十月草成于上海",
        "一九三二年秋，青岛海滨",
        "一九三二年秋，青岛海滨。",
        "开明书店编辑部　一九三二年十月",
        // 书斋名带着引号，出版社、出版部署名，版权页。
        "一九三二年十月写于“绿漪书屋”",
        "一九三二年十月，写于“且介亭”。",
        "一九三二年十月，鲁迅于「且介亭」。",
        "“绿漪书屋”　一九三二年十月",
        "一九三二年十月，“绿漪书屋”。",
        "一九三二年十月写于“说剑楼”",
        "一九三二年十月，上海“且介亭”。",
        "开明书店出版部　一九三二年十月",
        "上海生活书店出版部，一九三二年十月",
        "一九三二年十月，上海生活书店出版部。",
        "北新书局印行　一九三二年十月",
        "1932年10月第1版",
    ] {
        let texts = signed(piece.clone(), line);
        for texts in [flat(&texts), texts] {
            assert_eq!(judged(&texts), (Level::Original, None), "{line}");
            assert!(says(&assess(&texts), "1932"), "{line}");
        }
    }
    // 拆成两行的也一样。
    for lines in [
        ["一九三二年十月", "写于“绿漪书屋”"],
        ["开明书店出版部", "一九三二年十月"],
        ["一九三二年十月", "上海生活书店出版部"],
    ] {
        let texts = signed(signed(piece.clone(), lines[0]), lines[1]);
        for texts in [flat(&texts), texts] {
            assert_eq!(judged(&texts), (Level::Original, None), "{lines:?}");
            assert!(says(&assess(&texts), "1932"), "{lines:?}");
        }
    }
    // 今天的：在前言末尾，在书末，都写进依据。
    for (line, year) in [
        ("刘醒龙　2022年3月于武汉", "2022"),
        ("2022年3月5日草于武汉", "2022"),
        ("2022年3月5日草于武汉。", "2022"),
        ("王安忆 2022年3月5日 上海", "2022"),
        ("2005年国庆节于北京", "2005"),
        ("人民文学出版社编辑部　2022年3月", "2022"),
        ("人民文学出版社　2022年3月", "2022"),
        ("上海古籍出版社　二〇〇五年三月", "2005"),
        ("二〇〇五年三月，上海古籍出版社。", "2005"),
        ("二〇二二年三月写于“听雨轩”", "2022"),
        ("2022年3月，写于“听涛阁”。", "2022"),
    ] {
        let front = signed(chapter("前言", &["文字一律照旧。"]), line);
        for texts in [
            [front.clone(), piece.clone()].concat(),
            [front.clone(), book(ZHAOHUA)].concat(),
            signed(book("sample1.docx"), line),
        ] {
            let before = judged(&[&texts[..texts.len() - 1]].concat()).0;
            for texts in [flat(&texts), texts] {
                assert_eq!(judged(&texts).0, before, "{line}");
                assert!(says(&assess(&texts), year), "{line}");
            }
        }
    }
    // 两篇的集子，头一篇的年份对不上。
    let other = respelled(only(undated(), "无常"), "");
    let texts = [
        signed(piece.clone(), "巴金　一九三一年四月于上海"),
        signed(other, "一九三六年五月，写于北平。"),
    ]
    .concat();
    let found = judge(&texts);
    assert_eq!(found.written, None);
    assert!(says(&found, "1931") && says(&found, "1936"));
    // 整行是一句引语的，不是落款。
    for line in [
        "“一九三七年十月”",
        "“一九三七年十月，城里起了火。”",
        "「民国二十六年冬，搬到汉口」。",
        "“一九三七年冬，城破了，",
    ] {
        let texts = signed(piece.clone(), line);
        assert_eq!(judged(&texts), (Level::Light, None), "{line}");
        assert!(!says(&assess(&texts), "1937"), "{line}");
    }
    // 叙事的话写在篇末，和落款分不清，取宽；写在正文中间的不管。
    for line in [
        "一九三七年冬，“大世界”门口落下两颗炸弹。",
        "一九三七年冬，日军攻占南京。",
        "民国二十六年的冬天，雪下得很大。",
        "一九三七年冬，城里的铺子都上了门板……",
    ] {
        let texts = signed(piece.clone(), line);
        assert_eq!(judged(&texts), (Level::Original, None), "{line}");
        assert!(says(&assess(&texts), "1937"), "{line}");
        let texts = after(&piece, &[(3, line)]);
        assert_eq!(judged(&texts), (Level::Light, None), "{line}");
        assert!(!says(&assess(&texts), "1937"), "{line}");
    }
}

/// 三种排法：分了章的，没有章号只有标题样式的，两样都没有的。
fn layouts(texts: Vec<Paragraph>) -> [Vec<Paragraph>; 3] {
    let headed = texts.iter().map(|one| Paragraph {
        chapter: None,
        ..one.clone()
    });
    [headed.collect(), flat(&texts), texts]
}

/// 几本没有落款的旧作：一篇，换成今天写法的一篇，编了号的整部。
fn undated_works() -> Vec<(&'static str, Vec<Paragraph>)> {
    let mut nahan = book("luxun-nahan.docx");
    nahan.retain(|one| colophon_free(&one.text));
    let nahan = chapters(&nahan);
    let whole = |title: &str, count: usize| {
        let start = nahan.iter().position(|one| one[0].text == title).unwrap();
        nahan[start..start + count].concat()
    };
    let piece = only(undated(), "五猖会");
    vec![
        ("五猖会，今天的写法", respelled(piece.clone(), "")),
        ("五猖会", piece),
        ("狂人日记", whole("狂人日记", 14)),
        ("阿Q正传", whole("阿Q正传", 10)),
    ]
}

#[test]
fn a_republican_year_given_as_one_of_two_is_not_joined_into_a_later_one() {
    let works = undated_works();
    for (line, year) in [
        ("民国三十七八年间写于北平", 1948),
        ("民国二十六七年", 1937),
        ("民国二十三四年写于上海", 1934),
        ("民国廿三四年间", 1934),
        ("民国三十一二年，写于重庆。", 1942),
        ("民国十二三年间，写于北京。", 1923),
        ("民国元二年间，写于绍兴。", 1912),
        ("民国七八年间，写于北京。", 1918),
        ("民国十五至十六七年，写于厦门。", 1926),
        ("民国二十三、四年间写于上海", 1934),
        ("一九三七八年间写于汉口", 1937),
    ] {
        for (name, old) in &works {
            for texts in layouts(signed(old.clone(), line)) {
                let found = judge(&texts);
                assert_eq!(judged(&texts), (Level::Original, None), "{name} {line}");
                assert!(says(&found, &format!(" {year} 年")), "{name} {line}");
                // 没有别的年份。
                let basis = found.standard.book.basis.iter();
                let dates = basis.filter(|one| one.says.contains(" 年"));
                assert!(dates.count() <= 2, "{name} {line}");
            }
        }
    }
    // 年份没有写成约数的照读。
    for (line, year) in [
        ("民国十年间，写于北京。", 1921),
        ("民国二六年十月，写于上海。", 1937),
        ("民国二三年十月，写于上海。", 1934),
        ("民国一百零二年三月，写于台北。", 2013),
        ("民国一一二年三月，写于台北。", 2023),
    ] {
        let texts = signed(works[0].1.clone(), line);
        assert_eq!(judged(&texts).1, Some(year..=year), "{line}");
    }
}

#[test]
fn a_year_at_the_end_is_never_dropped_whatever_else_the_line_says() {
    let piece = respelled(only(undated(), "五猖会"), "");
    let whole = respelled(undated(), "");
    // 早年的：说不准的看不准，说得准的给年代；都定原貌保留，写进依据。
    for (line, years) in [
        ("一九三二年十月，北平西四牌楼。", None),
        ("（原载一九三二年十月《小说月报》）", None),
        ("原载《小说月报》一九三二年第十号。", None),
        ("是为序。一九三二年十月于上海", None),
        ("书成，记了几句话。一九三二年十月于上海。", None),
        ("一九三二年十月，改了三遍。", None),
        ("一九三二年十月写于说剑楼", Some(1932..=1932)),
        ("公元一九三二年十月", Some(1932..=1932)),
        ("西元1932年10月", None),
        (
            "一九三二年十月八日初稿于北平西城绒线胡同寓所，一九三三年二月二十六日改定于上海闸北景云里。",
            Some(1932..=1933),
        ),
        (
            "民国二十一年十月二十八日初稿于北平西城绒线胡同寓所，民国二十二年十二月二十六日改定于上海闸北施高塔路大陆新村，时大雪。",
            None,
        ),
    ] {
        for texts in layouts(signed(piece.clone(), line)) {
            let found = judged(&texts);
            assert_eq!(found, (Level::Original, years.clone()), "{line}");
            assert!(says(&assess(&texts), "1932"), "{line}");
        }
        for texts in layouts(signed(whole.clone(), line)) {
            assert_eq!(judged(&texts), (Level::Original, None), "{line}");
            assert!(says(&assess(&texts), "1932"), "{line}");
        }
    }
    // 后面还有一两段附注的，和写得清楚的落款一样，只写进依据。
    let note = "注：这里说的是当时的情形，后来的读者未必知道。";
    for line in [
        "一九三二年十月，北平西四牌楼。",
        "是为序。一九三二年十月于上海。",
    ] {
        for notes in [1, 2] {
            let texts = signed(piece.clone(), line);
            let texts = (0..notes).fold(texts, |texts, _| signed(texts, note));
            for texts in layouts(texts) {
                assert_eq!(judged(&texts), (Level::Light, None), "{line} {notes}");
                assert!(says(&assess(&texts), "1932"), "{line} {notes}");
            }
        }
    }
    // 今天的：在书末，在前言末尾，前言和旧作在同一章里，都交给模型。
    for line in [
        "2022年3月5日，武汉东湖梨园。",
        "是为序。2022年3月于北京。",
        "公元2022年3月",
        "（原载《小说月报》2022年第3期）",
        "2022年3月，写了又改，改了又写。",
        "2022年3月5日初稿于武汉东湖梨园，2022年10月12日改定于北京朝阳区寓所。",
    ] {
        let front = signed(chapter("前言", &["文字一律照旧。"]), line);
        let mut together = [front.clone(), piece.clone()].concat();
        for one in &mut together {
            one.chapter = front[0].chapter;
        }
        for (name, texts) in [
            ("书末", signed(book("sample1.docx"), line)),
            ("前言", [front.clone(), book(ZHAOHUA)].concat()),
            ("前言，五猖会", [front, piece.clone()].concat()),
            ("同一章", together),
        ] {
            for texts in layouts(texts) {
                assert!(says(&assess(&texts), "2022"), "{name} {line}");
                assert_eq!(assess(&texts).written, None, "{name} {line}");
            }
        }
    }
}

#[test]
fn a_date_beside_somebody_elses_name_or_note_does_not_date_the_text() {
    let note = "这部书多年没有印过了，这一回依初印本排出，文字一律照旧。";
    let date = "民国二十七年六月一日，蔡元培识。";
    let bare = "民国二十七年六月";
    let headed = |label: &str| format!("{label}{note}");
    let joined = [
        "重印说明：",
        "编者按：",
        "【重印附记】",
        "重印说明　",
        "几句话：",
    ]
    .map(headed);
    let mut endings: Vec<Vec<&str>> = joined
        .iter()
        .flat_map(|joined| [vec![joined, date], vec![joined, MORE, date]])
        .collect();
    endings.extend([
        vec!["重印说明：", note, date],
        vec!["为什么重印这篇旧文？", note, date],
        vec!["旧文何以又见天日？", note, date],
        vec!["旧文何以又见天日？", note, MORE, date],
        // 说明长的，题目写明了是说明，一样另算一篇。
        vec![&joined[0], MORE, MORE, MORE, date],
        vec!["为什么重印这篇旧文？", note, MORE, MORE, date],
    ]);
    // 名字和日期分成两行，和写在一行一样认不出是作者。
    for name in [
        "开明书店",
        "上海北新书局",
        "胡适校点",
        "整理者",
        "注释者",
        "标点者",
        "蔡元培",
        "编辑委员会",
        "商务印书馆编译所",
        "中华全国文艺界抗敌协会上海分会",
    ] {
        endings.push(vec![name, bare]);
        endings.push(vec![name, "（民国二十七年六月。）"]);
        endings.push(vec![bare, name]);
    }
    endings.extend([
        vec!["开明书店", "民国二十七年六月，写于上海。"],
        vec!["民国二十七年六月于上海", "开明书店"],
        // 写着“识、记于”，也明说了不是作者。
        vec!["整理者识", bare],
        vec!["标点者", "民国二十七年六月，记于上海。"],
        vec!["民国二十七年六月，注者识。"],
        vec!["民国二十七年六月，译者记于上海。"],
        vec!["民国二十七年六月，开明书店记于上海。"],
        vec!["编译所识", bare],
        vec!["民国二十七年六月，书局谨识。"],
    ]);
    for (name, old) in undated_works() {
        for lines in &endings {
            let add = |texts, line: &&str| signed(texts, line);
            for texts in layouts(lines.iter().fold(old.clone(), add)) {
                let found = judge(&texts);
                assert_eq!(found.written, None, "{name} {lines:?}");
                assert!(says(&found, "1938"), "{name} {lines:?}");
            }
        }
        let texts = signed(signed(old, &joined[0]), "一九五七年三月，记于北京。");
        assert_eq!(judged(&texts).1, None, "{name}");
    }
    // 自己的落款拆成两行，前面一段是对白的，照给。
    let piece = respelled(only(undated(), "五猖会"), "");
    for lines in [
        &["一九三二年十月", "写于北平"][..],
        &["作者识", "一九三二年十月"],
        &["写于北平西四牌楼二十三号寓所", "一九三二年十月"],
        &["一九三二年十月", "写于北平西四牌楼"],
        &["鲁迅", "一九三二年十月，写于北平。", "（全书完）"],
        &["他戴上帽子说：", "“再见罢，我走了。”", "一九三二年十月"],
        &["他说：“再见，我走了。”", "一九三二年十月"],
    ] {
        let add = |texts, line: &&str| signed(texts, line);
        for texts in layouts(lines.iter().fold(piece.clone(), add)) {
            let wanted = (Level::Original, Some(1932..=1932));
            assert_eq!(judged(&texts), wanted, "{lines:?}");
        }
    }
    // 地方写得长的，不给年代，档位照样取宽。
    let texts = signed(piece, "一九三二年十月");
    let texts = signed(texts, "写于上海北四川路底施高塔路大陆新村九号");
    for texts in layouts(texts) {
        assert_eq!(judged(&texts), (Level::Original, None));
    }
}

#[test]
fn an_old_work_inside_the_chapter_of_a_preface_is_still_text_without_a_date() {
    let note = "这部书多年没有印过了，这一回依初印本排出，文字一律照旧。";
    let mut works = undated_works();
    works.push(("朝花夕拾", undated()));
    for (name, old) in works {
        for (front, back, line) in [
            ("前言", "后序", "民国二十七年六月一日，蔡元培识。"),
            ("序", "校勘记", "一九三三年十月，记于北平。"),
            ("导读", "编后语", "一九五七年三月，记于北京。"),
            ("出版说明", "后序", "民国二十七年六月一日，蔡元培识。"),
            ("凡例", "校勘记", "一九三三年十月，记于北平。"),
        ] {
            let back = chapter(back, &[note, line]);
            // 旧作自己的题目那一行留着，或者没有。
            for skip in [0, 1] {
                let mut inside = chapter(front, &[note]);
                let (chapter, form) = (inside[0].chapter, Form::Prose);
                let old = old[skip..].iter().cloned();
                inside.extend(old.map(|one| Paragraph {
                    chapter,
                    form,
                    ..one
                }));
                for texts in layouts([inside, back.clone()].concat()) {
                    assert_eq!(judged(&texts).1, None, "{name} {front} {skip}");
                }
            }
        }
    }
}

#[test]
fn a_title_with_a_year_in_it_still_opens_a_piece() {
    let piece = |title| respelled(only(undated(), title), "");
    let first = signed(piece("五猖会"), "一九三一年十月，写于北平。");
    let mut second = piece("无常");
    second[0].text = "民国二十六年的汉口码头".to_owned();
    let texts = flat(&[first, second].concat());
    assert_eq!(judged(&texts).0, Level::Original);
    assert!(says(&assess(&texts), "的落款写于 1931 年"));
    // 后人的序跋题目里带着年份，没有标题样式也还是另一篇：落款管不到前面的正文。
    for title in ["民国二十七年重印后记", "民国二十七年序", "一九三八年版后序"]
    {
        let lines = [MORE, "民国二十七年六月一日，蔡元培识。"];
        let texts = flat(&[piece("五猖会"), chapter(title, &lines)].concat());
        let found = judge(&texts);
        assert_eq!(found.written, None, "{title}");
        assert!(says(&found, "1938"), "{title}");
    }
}

// 四、旧作和今人写的在一本书里：旧作照旧，今人写的跟着取宽

#[test]
fn what_people_add_today_leaves_the_old_work_as_printed() {
    let old = dated();
    let wanted = (Level::Original, Some(1926..=1926));
    let note = ["《朝花夕拾》收录了十篇回忆散文，文字一律照旧。", TODAY];
    let guide = ["放下手机，关掉电脑，离开网络，读一读他。"];
    let back = ["问过编辑吗？问过，这部名著的著作权早已过期。", TODAY];
    for (texts, lines) in [
        (
            [
                chapter("前言", &note),
                old.clone(),
                chapter("编后记", &back),
            ]
            .concat(),
            &["“前言”的落款写于 2022 年", "“编后记”的落款写于 2022 年"][..],
        ),
        (
            [chapter("导读", &guide), old.clone()].concat(),
            &["“导读”里说到“手机”", "“导读”里说到“网络”"],
        ),
    ] {
        let found = assess(&texts);
        assert_eq!(judged(&texts), wanted);
        assert!(found.standard.parts.is_empty());
        for line in lines {
            assert!(says(&found, line), "{line}");
        }
    }
    // 旧作自己的章里说到的，看不准是夹批，还是今人仿写的：年代空着。
    let texts = after(&old, &[(20, "他放下手机。")]);
    assert_eq!(judged(&texts), (Level::Original, None));
    // 导读比旧作还长，说到的事物也不给旧作作证。
    let piece = respelled(only(undated(), "五猖会"), "");
    let texts = [chapter("导读", &[guide[0]; 400]), piece].concat();
    assert_eq!(judged(&texts).0, Level::Light);
    assert!(assess(&texts).standard.parts.is_empty());
}

/// 今人写的六章，对白里满是“吗、吧”，每一章末尾都有这么一行。
fn new_chapters(line: &str) -> Vec<Paragraph> {
    let last = only(book("sample1.docx"), "贰");
    let talk = (1..last.len()).step_by(2);
    let talk: Vec<_> = talk.map(|at| (at, "“你还来吗？”“你们先走吧。”")).collect();
    let mut texts = Vec::new();
    for _ in 0..6 {
        let chapter = Some(ChapterId::random());
        let one = signed(after(&last, &talk), line).into_iter();
        texts.extend(one.map(|one| Paragraph { chapter, ..one }));
    }
    texts
}

#[test]
fn however_much_is_added_today_the_old_chapters_stay_as_printed() {
    // 《狂人日记》短的几则单看没有旧痕迹，和别的几则合起来才看得出。落款去掉，不靠它作证。
    let mut nahan = book("luxun-nahan.docx");
    nahan.retain(|one| colophon_free(&one.text));
    let mut old = chapters(&nahan)[2..21].to_vec();
    let bare = |one: &&Vec<Paragraph>| assess(one).standard.book.allowed.is_empty();
    assert!(old.iter().filter(bare).count() > 5);
    let all: Vec<_> = old.iter().map(|one| one[0].chapter.unwrap()).collect();
    // 旧作里批了一句今天的话，自己有一样旧痕迹的，也还照旧。
    let one_way = old.iter().position(|one| one[0].text == "四").unwrap();
    assert_eq!(assess(&old[one_way]).standard.book.allowed.len(), 1);
    old[one_way] = after(&old[one_way], &[(2, REMARKS[0])]);
    for line in [
        TODAY,
        "二〇二二年三月，编者记于北京。",
        "刘醒龙　2022年3月于武汉",
        "他放下手机。",
    ] {
        let texts = [new_chapters(line), old.concat()].concat();
        assert_eq!(judged(&texts).0, Level::Light, "今人写的占了多半");
        assert_eq!(set_apart(&assess(&texts)), all, "{line}");
        // 没有章号的没法另定，全书跟着旧作。
        let found = assess(&flat(&texts)).standard.book;
        assert_eq!(found.level, Level::Original, "{line}");
        assert!(found.allowed.len() >= 2, "{line}");
    }
    // 每一章都只有一处旧写法，又都批了今天的话，合起来还是旧作。
    let line = ["天色晚了，明天再看罢。", "你明天来么？", REMARKS[0]];
    let texts = ["一", "二", "三"]
        .map(|title| chapter(title, &line))
        .concat();
    let found = judge(&texts).standard.book;
    assert_eq!((found.level, found.allowed.len()), (Level::Original, 2));
}

#[test]
fn an_old_piece_inside_a_new_book_is_set_apart() {
    // 末尾一首诗。
    let with_verse = |mut texts: Vec<Paragraph>| {
        let chapter = texts[0].chapter;
        texts.push(Paragraph {
            form: Form::Verse,
            chapter,
            ..paragraph("床前明月光")
        });
        texts
    };
    let old = with_verse(only(undated(), "五猖会"));
    // 新写的占绝大多数，旧的那一章合在里面数不出来。前面几行书名没有章号。
    let sample = chapters(&book("sample1.docx"))[1..].concat();
    let unsigned = [sample.clone(), sample.clone(), sample].concat();
    for new in [unsigned, new_chapters(TODAY)] {
        let texts = [paragraphs(&["旧事", "某某 著"]), new, old.clone()].concat();
        assert_eq!(judged(&texts).0, Level::Light);
        assert_eq!(set_apart(&assess(&texts)), [old[0].chapter.unwrap()]);
        assert_eq!(assess(&texts).standard.parts.len(), 1, "诗已经在旧作里");
    }
    // 没有章号的没法另定，只有里面的诗另列。
    let short = [
        "天色晚了，明天再看罢，也只好这样罢。",
        "你明天来么？他也来么？",
    ];
    let short = with_verse(chapter("旧稿", &short));
    assert_eq!(judged(&short).0, Level::Original);
    let mut texts = [new_chapters("他走了。"), short].concat();
    for one in &mut texts {
        one.chapter = None;
    }
    let found = judge(&texts).standard;
    assert_eq!(found.book.level, Level::Light);
    assert_eq!(found.parts.len(), 1);
    assert_eq!(found.parts[0].part, StandardPart::Verse {});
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
            assert!(found.standard.parts.is_empty(), "{name} {line}");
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
        (dated(), (Level::Original, Some(1926..=1926))),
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
    assert_eq!(judged(&texts), (Level::Light, Some(2022..=2022)));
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
            let held = held.find(|one| one.id == seen.at.paragraph).unwrap();
            // 今天的东西和日期写明在哪一章。
            if ["落款", "日期", "说到"]
                .iter()
                .any(|one| basis.says.contains(one))
            {
                let title = texts.iter().find(|one| one.chapter == held.chapter);
                let title = format!("“{}”", title.unwrap().text);
                assert!(basis.says.starts_with(&title), "{}", basis.says);
            }
            let text = &held.text;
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

// 随机拼

/// 固定种子的随机数。
struct Dice(u64);

impl Dice {
    fn below(&mut self, limit: usize) -> usize {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005);
        self.0 = self.0.wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as usize % limit
    }
}

#[test]
fn no_way_of_mixing_old_and_new_is_held_to_todays_standard() {
    let mut pool: Vec<Vec<Paragraph>> = Vec::new();
    for name in OLD_BOOKS.iter().chain(&["sample1.docx"]) {
        pool.extend(chapters(&book(name)));
    }
    let undated = chapters(&respelled(undated(), ""));
    let kept = |one: &Vec<Paragraph>| assess(one).standard.book.level == Level::Original;
    let kept: Vec<bool> = pool.iter().map(kept).collect();
    let mut news: Vec<Vec<Paragraph>> = unsigned(3).to_vec();
    news.push(chapter("赏析", &REMARKS));
    news.push(chapter("编者的话", &[REMARKS[1], "编者", TODAY]));
    news.extend(undated);
    let mut dice = Dice(411);
    for round in 0..120 {
        let mut texts = Vec::new();
        // 原样放进去、单看就该原貌保留的章；说到了今天的事物的章，今人落了款的章。
        let (mut old, mut told, mut dated) = (Vec::new(), Vec::new(), Vec::new());
        for _ in 0..1 + dice.below(6) {
            let nth = dice.below(pool.len() + news.len());
            let mut one = pool.iter().chain(&news).nth(nth).unwrap().clone();
            let chapter = Some(ChapterId::random());
            for one in &mut one {
                one.chapter = chapter;
            }
            let lines = ["赏析", "编后记", "编者", TODAY, "刘醒龙　2022年3月于武汉"];
            let lines = [&REMARKS[..], &lines].concat();
            let added = [0, 0, 1, 3, 12][dice.below(5)];
            for _ in 0..added {
                let (at, line) = (dice.below(one.len()), dice.below(lines.len()));
                one = after(&one, &[(at, lines[line])]);
                if line == 0 {
                    told.push(chapter);
                }
                if lines[line].contains(['二', '2']) {
                    dated.push(chapter);
                }
            }
            if added == 0 && kept.get(nth) == Some(&true) {
                old.push(chapter);
            }
            texts.extend(one);
        }
        judge(&flat(&texts));
        let found = judge(&texts);
        let apart = set_apart(&found);
        let whole = found.standard.book.level == Level::Original;
        let stays = |one: &Option<ChapterId>| whole || apart.contains(&one.unwrap());
        assert!(old.iter().all(stays), "第 {round} 次");
        // 说到了的每一章，依据里都有，位置也在那一章里。
        for (says, wanted) in [("说到“网络”", told), (" 2022 年", dated)] {
            let basis = found.standard.book.basis.iter();
            let basis = basis.filter(|one| one.says.contains(says));
            let shown: Vec<_> = basis
                .map(|one| {
                    let at = one.seen.as_ref().unwrap().at.paragraph;
                    texts.iter().find(|one| one.id == at).unwrap().chapter
                })
                .collect();
            let there = |one| shown.contains(one);
            assert!(wanted.iter().all(there), "第 {round} 次，{says}");
        }
    }
}
