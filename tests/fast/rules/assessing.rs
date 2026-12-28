//! 不调模型定标准：只在原貌保留和轻度规范之间选，今天的东西和写着日期的行只写进依据。多半是公开样书加一两句造出来的。

use std::collections::HashMap;

use ai7_protocol::work::standard::{Basis, StandardPart};
use ai7_rules::{Assessment, Script, assess};

use super::*;

const ZHAOHUA: &str = "luxun-zhaohua-xishi.docx";
const TODAY: &str = "二〇二二年三月，写于北京。";

/// 哪一份里都没有当代标准；每一条依据照位置取出来，就是抄下的那句原话；写着日期的行不换算，也不说是谁写的。
fn judge(texts: &[Paragraph]) -> Assessment {
    let found = assess(texts);
    let texts: HashMap<_, _> = texts.iter().map(|one| (one.id, &one.text)).collect();
    let parts = found.standard.parts.iter().map(|one| &one.standard);
    for one in std::iter::once(&found.standard.book).chain(parts) {
        assert_ne!(one.level, Level::Contemporary);
        for basis in &one.basis {
            if let Some((_, what)) = basis.says.split_once("有一行写着") {
                let what = ["日期，看不出是谁写的", "今天的年份"].contains(&what);
                assert!(what, "{}", basis.says);
            }
            let Some(seen) = &basis.seen else { continue };
            let units: Vec<u16> = texts[&seen.at.paragraph].encode_utf16().collect();
            let held = &units[seen.at.start as usize..seen.at.end as usize];
            assert!(!seen.quote.is_empty());
            assert_eq!(String::from_utf16(held).unwrap(), seen.quote);
        }
    }
    found
}

fn level(texts: &[Paragraph]) -> Level {
    judge(texts).standard.book.level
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

/// 写着日期、抄进依据的每一行：说在哪一章，和原话。
fn dated_lines(found: &Assessment) -> Vec<(&str, &str)> {
    let basis = found.standard.book.basis.iter();
    let basis = basis.filter(|one| one.says.contains("有一行写着"));
    let lines = basis.map(|one| (&*one.says, one.seen.as_ref().unwrap().quote.trim()));
    lines.collect()
}

/// 依据里原样抄着这一行。
fn shows(found: &Assessment, line: &str) -> bool {
    dated_lines(found).iter().any(|(_, quote)| *quote == line)
}

/// 依据里原样抄着这一行，写明是哪一章末尾的。
fn closes(found: &Assessment, title: &str, line: &str) -> bool {
    let says = format!("“{title}”末尾有一行写着日期，看不出是谁写的");
    dated_lines(found).contains(&(&says, line))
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

/// 一行一行添在书末。
fn ended(texts: &[Paragraph], lines: &[&str]) -> Vec<Paragraph> {
    let lines = lines.iter();
    lines.fold(texts.to_vec(), |texts, line| signed(texts, line))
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
    let found = judge(&old);
    assert_eq!(found.standard.book.level, Level::Light);
    assert!(found.standard.parts.is_empty() && found.standard.book.allowed.is_empty());
    assert_eq!(level(&without_afterword(old)), Level::Light);
    let sample = book("sample1.docx");
    let found = judge(&sample);
    assert_eq!(found.standard.book.level, Level::Light);
    assert!(says(&found, "手机") && says(&found, "电子邮件") && !says(&found, "电话"));
}

#[test]
fn things_of_today_are_written_down_with_their_chapter_and_change_nothing() {
    let shop = [55, 65, 75, 85].map(|at| (at, "超市关门了。"));
    let filled = after(
        &book("sample1.docx"),
        &[&[(30, "他放下手机。")], &shop[..]].concat(),
    );
    let found = judge(&filled);
    assert_eq!(found.standard.book.level, Level::Light);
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
    assert!(says(&judge(&paragraphs(&[untitled])), line));
    // 中间夹着一处像落款的早年日期，抄下来，不改变档位。
    for early in ["（一九三七年十月。）", "一九三七年十月三日。"] {
        let found = judge(&after(&filled, &[(60, early)]));
        assert_eq!(found.standard.book.level, Level::Light, "{early}");
        let says = "“贰”里有一行写着日期，看不出是谁写的";
        assert!(dated_lines(&found).contains(&(says, early)), "{early}");
    }
    let found = judge(&signed(filled, TODAY));
    assert_eq!(found.standard.book.level, Level::Light);
    assert!(closes(&found, "贰", TODAY));
}

#[test]
fn every_dated_line_including_early_notes_is_quoted_in_place() {
    let long = format!("{MORE}{MORE}{MORE}二〇二二年他又读了一遍。{MORE}");
    let lines = [
        "1979 年 1 月起不再加印。",
        "“我是2022年来的。”",
        "２０２２年的事，他不肯说。",
        &long,
        "手稿（2022）",
        "手稿 2022.3.5 收到",
        "二OO五年他还年轻。",
        "2100",
    ];
    let mut texts = chapter("二〇二二年版前言", &lines);
    for text in ["见2005年版全集。", "2005年又印。", "一九二七年初版。"] {
        texts.push(Paragraph {
            form: Form::Note,
            ..paragraph(text)
        });
    }
    let found = judge(&texts);
    assert_eq!(found.standard.book.level, Level::Light);
    let dated = dated_lines(&found);
    assert_eq!(dated.len(), texts.len());
    for (says, _) in dated {
        assert!(says.starts_with("“二〇二二年版前言”"));
    }
    for one in &texts {
        assert!(shows(&found, &one.text));
    }
    let note = texts.last().unwrap();
    let basis = found
        .standard
        .book
        .basis
        .iter()
        .find(|basis| {
            basis
                .seen
                .as_ref()
                .is_some_and(|seen| seen.at.paragraph == note.id)
        })
        .expect("旧版日期也要带上注释原文和位置");
    assert_eq!(
        basis.says,
        "“二〇二二年版前言”里有一行写着日期，看不出是谁写的"
    );
    let seen = basis.seen.as_ref().unwrap();
    assert_eq!(seen.quote, "一九二七年初版。");
    assert_eq!(seen.at.start..seen.at.end, 0..8);
    for line in ["编号12022.10", "书号 9787200000002022", "2101", "1 9 7 9"] {
        assert!(!shows(&judge(&[paragraph(line)]), line), "{line}");
    }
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
            let found = judge(&texts);
            assert_eq!(found.standard.book.level, level, "{name} {added}");
            assert_eq!(reported(&old, &found), wanted, "{name} {added}");
            assert_eq!(self::level(&flat(&texts)), level, "{name} {added} 没有章号");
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
            let found = judge(&texts);
            assert_eq!(found.standard.book.level, Level::Light, "{name} {more}");
            assert!(says(&found, "“导读”里说到“手机”"), "{name} {more}");
            assert_eq!(reported(&old, &found), wanted, "{name} {more}");
            assert_eq!(level(&flat(&texts)), Level::Light, "{name} {more} 全平");
            for one in &mut texts {
                one.chapter = None;
            }
            assert_eq!(level(&texts), Level::Light, "{name} {more} 没有章号");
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
            let found = judge(texts);
            assert_eq!(found.standard.book.level, Level::Light, "{name} {case}");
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
            // 赏析自己落了款的，每一章的都抄下来。
            if title.is_some() {
                let every = every.into_iter().map(|one| signed(one, TODAY));
                let found = check(&every.collect::<Vec<_>>().concat(), &case);
                for one in &old {
                    let title = &one[0].text;
                    assert!(closes(&found, title, TODAY), "{name} {case} {title}");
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
        // 早年的日期后面还有赏析，不在篇末，只抄进依据。
        let line = "一九二五年十月在北京";
        let dated = old.iter().map(|one| signed(one.clone(), line));
        let dated: Vec<_> = dated.collect();
        let texts = remarked(&dated, Some(Form::Heading), 0, 100).concat();
        assert!(shows(&check(&texts, line), line), "{name}");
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
        let found = judge(&texts);
        assert_eq!(found.standard.book.level, Level::Light);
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
fn a_book_signed_today_may_have_a_title_page_but_not_an_early_date_on_it() {
    let sample = book("sample1.docx");
    let each = after(&sample, &[(49, "二〇二二年五月，写于武汉。")]);
    let texts = signed(each, "二〇二二年十月，写于北京。");
    let page = chapter("旧事", &["长篇小说", "某某 著"]);
    assert_eq!(level(&[page, texts.clone()].concat()), Level::Light);

    let page = chapter("题词", &["献给外祖父", "一九三七年冬"]);
    let found = judge(&[page, texts].concat());
    assert_eq!(found.standard.book.level, Level::Original);
    assert!(closes(&found, "题词", "一九三七年冬"));
    assert!(closes(&found, "壹", "二〇二二年五月，写于武汉。"));
    assert!(closes(&found, "贰", "二〇二二年十月，写于北京。"));
}

#[test]
fn a_late_colophon_does_not_change_the_level() {
    let sample = book("sample1.docx");
    let last = only(sample.clone(), "贰");
    for line in [
        TODAY,
        "一九七九年一月，写于武汉。",
        "一九七八年十二月，写于武汉。",
        "一九五〇年一月，写于北京。",
    ] {
        for texts in [&sample, &last] {
            let found = judge(&signed(texts.clone(), line));
            assert_eq!(found.standard.book.level, Level::Light, "{line}");
            assert!(closes(&found, "贰", line), "{line}");
        }
    }
    for line in ["二〇二二年一月，写于武汉。", "二〇二一年五月，写于武汉。"]
    {
        let found = judge(&signed(after(&sample, &[(49, line)]), TODAY));
        assert_eq!(found.standard.book.level, Level::Light, "{line}");
        assert!(closes(&found, "壹", line) && closes(&found, "贰", TODAY));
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
        assert_eq!(level(&texts), Level::Original, "{name}");
        // 满篇今天的事物。
        let places: Vec<_> = (0..texts.len()).step_by(10).collect();
        let places: Vec<_> = places.into_iter().map(|at| (at, modern)).collect();
        assert_eq!(level(&after(&texts, &places)), Level::Original, "{name}");
    }
    // 一处“罢”可能是引来的，两处才算一样旧痕迹。
    let part = only(book("sample1.docx"), "壹");
    for times in [1, 2] {
        let texts = signed(after(&part, &vec![(5, "也只好这样罢。"); times]), TODAY);
        let found = judge(&texts).standard.book;
        assert_eq!(found.level, Level::Light, "{times}");
        assert_eq!(found.allowed.len(), times - 1, "{times}");
    }
}

#[test]
fn notes_added_later_do_not_date_the_text() {
    let mut texts = respelled(undated(), "");
    let notes = [
        "手机、电脑、网络，都是后来才有的。他们笑著说：“你来么？你去么？”",
        TODAY,
        "一九三七年十月，写于汉口。",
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
    let found = judge(&texts);
    assert_eq!(found.standard.book.level, Level::Light);
    assert!(!says(&found, "手机"));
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
        level(&texts)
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
        assert_eq!(level(&texts), Level::Light);
    }
}

#[test]
fn an_early_colophon_keeps_a_book_as_printed_wherever_the_piece_ends() {
    // 换成今天的写法，只剩落款作证：自序的、篇末的、书末的都算。
    assert_eq!(level(&respelled(dated(), "")), Level::Original);
    let bare = respelled(without_afterword(undated()), "");
    assert_eq!(level(&bare), Level::Light);
    let line = "一九三二年十月，写于北平。";
    let ends: Vec<usize> = (1..bare.len())
        .filter(|at| bare[*at].form == Form::Heading)
        .map(|at| at - 1)
        .collect();
    for at in [ends[1], ends[2], ends[6]] {
        let found = judge(&after(&bare, &[(at, line)]));
        assert_eq!(found.standard.book.level, Level::Original);
        let title = bare[..at].iter().rfind(|one| one.form == Form::Heading);
        assert!(closes(&found, &title.unwrap().text, line));
    }
    let piece = only(bare.clone(), "五猖会");
    for old in [&bare, &piece] {
        for texts in [
            ended(old, &[line]),
            ended(old, &[line, "", "　"]),
            [ended(old, &[line]), chapter("附录", &["作者小传。"])].concat(),
        ] {
            let found = judge(&texts);
            assert_eq!(found.standard.book.level, Level::Original);
            assert!(shows(&found, line));
        }
    }
    // 后面还有正文的，只写进依据。
    for inside in [
        after(&bare, &[(ends[6] - 3, line)]),
        ended(&bare, &[line, "那年北平冬天的雪下得比往年都大"]),
    ] {
        let found = judge(&inside);
        assert_eq!(found.standard.book.level, Level::Light);
        assert!(shows(&found, line));
    }
    for (line, level) in [
        ("一九四九年九月，写于北平。", Level::Original),
        ("一九五〇年一月，写于北京。", Level::Light),
        ("一九五六年三月，改定于北京。", Level::Light),
    ] {
        let found = judge(&ended(&piece, &[line]));
        assert_eq!(found.standard.book.level, level, "{line}");
        assert!(shows(&found, line), "{line}");
    }
}

// 三、日期行只作原文依据，早年短落款必须独立成行且在已知篇末。

#[test]
fn only_explicit_early_signatures_at_known_ends_keep_the_book_as_printed() {
    for line in [
        "1600",
        "１９４９年",
        "一九三二年十月，写于北平。",
        "民国元年",
        "中華民國二十六年冬",
        "光緒三年",
        "宣统二年",
        "康熙六十一年",
        "（乾隆三年五月）",
    ] {
        let old = chapter("旧稿", &[MORE, line]);
        let next = chapter("后记", &[MORE, TODAY]);
        let mut by_id = [old.clone(), next.clone()].concat();
        for one in &mut by_id {
            one.form = Form::Prose;
        }
        let by_heading = headings(&[old, next].concat());
        for texts in [by_id, by_heading, paragraphs(&[MORE, line])] {
            let found = judge(&texts);
            assert_eq!(found.standard.book.level, Level::Original, "{line}");
            assert!(shows(&found, line));
        }
    }
}

#[test]
fn ambiguous_or_nonfinal_dates_are_evidence_only() {
    for line in [
        "1599年",
        "1950年",
        "1978年",
        "廿六年三月",
        "九八年",
        "一 九 三 七 年",
        "十月三日",
        "一九二七年五月一日，鲁迅于广州白云楼记。",
        "那封信写于1937年。",
        "民国二十六年他到了汉口。",
    ] {
        let found = judge(&chapter("旧事", &[MORE, line]));
        assert_eq!(found.standard.book.level, Level::Light, "{line}");
        assert!(shows(&found, line), "{line}");
    }
    let date = "民国二十六年冬";
    for form in [Form::Heading, Form::Quotation, Form::Verse, Form::Note] {
        let end = Paragraph {
            form,
            ..paragraph(date)
        };
        assert_eq!(level(&[paragraph(MORE), end]), Level::Light);
    }
    // 无样式的短行不是分章依据。
    let found = judge(&paragraphs(&[MORE, date, "二", MORE]));
    assert_eq!(found.standard.book.level, Level::Light);
    assert!(shows(&found, date));
}

#[test]
fn contemporary_story_set_in_the_republic_keeps_story_dates_as_evidence() {
    let first = chapter("码头", &["民国二十六年冬", "渡船停了，大家沿河往回走。"]);
    let last = chapter(
        "回家",
        &["他在1937年回来过一次。", "后来再也没有来过。", TODAY],
    );
    let found = judge(&[first, last].concat());
    assert_eq!(found.standard.book.level, Level::Light);
    assert!(
        dated_lines(&found).contains(&("“码头”里有一行写着日期，看不出是谁写的", "民国二十六年冬"))
    );
    assert!(closes(&found, "回家", TODAY));
}

#[test]
fn line_breaks_and_spaces_preserve_the_exact_utf16_location() {
    let found = judge(&[paragraph("📖正文\r\n　2022年再版  \n  1937年冬　\r\n")]);
    assert_eq!(found.standard.book.level, Level::Original);
    let quotes: Vec<_> = found
        .standard
        .book
        .basis
        .iter()
        .map(|one| one.seen.as_ref().unwrap().quote.as_str())
        .collect();
    assert_eq!(quotes, ["　2022年再版  ", "  1937年冬　"]);
}

#[test]
fn every_dated_line_of_a_collection_is_shown_in_its_own_piece() {
    for (name, count) in [("luxun-nahan.docx", 14), (ZHAOHUA, 3)] {
        let texts = book(name);
        let found = judge(&texts);
        let lines = |one: &&Paragraph| {
            let line = one.text.trim_start_matches('（');
            line.chars().count() < 30 && (line.starts_with("一九") || line.starts_with("七年"))
        };
        let lines: Vec<_> = texts.iter().filter(lines).collect();
        assert!(lines.len() >= count, "{name} {}", lines.len());
        for line in lines {
            let title = texts.iter().find(|one| one.chapter == line.chapter);
            let title = &title.unwrap().text;
            assert!(
                dated_lines(&found)
                    .iter()
                    .any(|(says, quote)| says.contains(title) && *quote == line.text),
                "{title} {}",
                line.text
            );
        }
    }
}

#[test]
fn years_that_disagree_are_all_shown() {
    // 看不出新旧的正文，一处早年落款，一处今人的。
    let old = respelled(without_afterword(dated()), "");
    for title in ["前言", "读他的书"] {
        let texts = [chapter(title, &["文字一律照旧。", TODAY]), old.clone()].concat();
        let found = judge(&texts);
        assert_eq!(found.standard.book.level, Level::Original, "{title}");
        assert!(closes(&found, title, TODAY), "{title}");
        assert!(shows(&found, "一九二六年二月二十一日。"), "{title}");
        assert!(shows(&found, "一九二七年五月一日，鲁迅于广州白云楼记。"));
    }
    // 有旧痕迹也一样：一九五六年可能是作者改定，也可能是别人校订。
    for old in [
        old,
        without_afterword(dated()),
        without_afterword(undated()),
    ] {
        for line in ["一九五六年三月，改定于北京。", "1956年 北京"] {
            let found = judge(&signed(old.clone(), line));
            assert_eq!(found.standard.book.level, Level::Original, "{line}");
            assert!(shows(&found, line), "{line}");
        }
    }
    // 当代稿里夹着早年的信，在一章末尾的取宽，在中间的不管。
    let sample = book("sample1.docx");
    for letter in ["民国二十六年十月三日，写于汉口。", "（一九三七年十月。）"]
    {
        for (at, level) in [(49, Level::Original), (30, Level::Light)] {
            let found = judge(&signed(after(&sample, &[(at, letter)]), TODAY));
            assert_eq!(found.standard.book.level, level, "{letter}");
            assert!(shows(&found, letter) && shows(&found, TODAY));
        }
    }
    // 章首的时间行是故事里的日子，落款不在这里。
    let part = only(sample, "壹");
    for line in ["1937年冬", "（一九三七年十月。）"] {
        let found = judge(&signed(after(&part, &[(20, line)]), TODAY));
        assert_eq!(found.standard.book.level, Level::Light, "{line}");
        assert!(shows(&found, line) && shows(&found, TODAY));
    }
}

// 四、旧作和今人写的在一本书里：旧作照旧，今人写的跟着取宽

#[test]
fn what_people_add_today_leaves_the_old_work_as_printed() {
    let old = dated();
    let note = ["《朝花夕拾》收录了十篇回忆散文，文字一律照旧。", TODAY];
    let guide = ["放下手机，关掉电脑，离开网络，读一读他。"];
    let back = ["问过编辑吗？问过，这部名著的著作权早已过期。", TODAY];
    let around = [
        chapter("前言", &note),
        old.clone(),
        chapter("编后记", &back),
    ];
    let found = judge(&around.concat());
    assert_eq!(found.standard.book.level, Level::Original);
    assert!(found.standard.parts.is_empty());
    assert!(closes(&found, "前言", TODAY) && closes(&found, "编后记", TODAY));
    let found = judge(&[chapter("导读", &guide), old.clone()].concat());
    assert_eq!(found.standard.book.level, Level::Original);
    assert!(found.standard.parts.is_empty());
    assert!(says(&found, "“导读”里说到“手机”") && says(&found, "“导读”里说到“网络”"));
    // 旧作自己的章里说到的，看不准是夹批，还是今人仿写的。
    assert_eq!(
        level(&after(&old, &[(20, "他放下手机。")])),
        Level::Original
    );
    // 导读比旧作还长，说到的事物也不给旧作作证。
    let piece = respelled(only(undated(), "五猖会"), "");
    let found = judge(&[chapter("导读", &[guide[0]; 400]), piece].concat());
    assert_eq!(found.standard.book.level, Level::Light);
    assert!(found.standard.parts.is_empty());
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
    for one in &mut nahan {
        // 小序的落款接在段末。
        one.text = one.text.replace("七年四月二日识。", "");
    }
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
        // 写在每一章末尾的，和写在中间、像一句叙述的。
        let new = chapters(&new_chapters("他走了。")).into_iter();
        let inside = new.flat_map(|one| after(&one, &[(3, line)])).collect();
        for new in [new_chapters(line), inside] {
            let texts = [new, old.concat()].concat();
            assert_eq!(level(&texts), Level::Light, "今人写的占了多半");
            assert_eq!(set_apart(&judge(&texts)), all, "{line}");
            // 没有章号的没法另定，全书跟着旧作。
            let found = judge(&headings(&texts)).standard.book;
            assert_eq!(found.level, Level::Original, "{line}");
            assert!(found.allowed.len() >= 2, "{line}");
        }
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
        assert_eq!(level(&texts), Level::Light);
        assert_eq!(set_apart(&assess(&texts)), [old[0].chapter.unwrap()]);
        assert_eq!(assess(&texts).standard.parts.len(), 1, "诗已经在旧作里");
    }
    // 没有旧痕迹的，只有里面的诗另列。
    let short = with_verse(chapter("旧稿", &["天色晚了，明天再看吧。"]));
    let found = judge(&flat(&[new_chapters("他走了。"), short].concat())).standard;
    assert_eq!(found.book.level, Level::Light);
    let found = judge(&with_verse(new_chapters("他走了。"))).standard;
    assert_eq!(found.book.level, Level::Light);
    assert_eq!(found.parts.len(), 1);
    assert_eq!(found.parts[0].part, StandardPart::Verse {});
}

#[test]
fn an_old_piece_without_a_chapter_makes_the_whole_book_keep_its_writing() {
    // 今人的文字：样书的正文，不说今天的事物，也没有写着年份的行。
    let mut new = book("sample1.docx");
    new.retain(|one| !one.text.contains(['年', '手', '邮', '网']));
    let mut olds = Vec::new();
    for name in OLD_BOOKS {
        for mut one in chapters(&book(name)) {
            one.retain(|one| colophon_free(&one.text));
            olds.push(one);
        }
    }
    // 单看就该原貌保留，又没有一行日期作证的。每四篇试一篇。
    olds.retain(|one| {
        let found = judge(one);
        found.standard.book.level == Level::Original
            && !dated_lines(&found)
                .iter()
                .any(|(says, _)| says.contains("末尾"))
    });
    let mut olds: Vec<_> = olds.into_iter().step_by(4).collect();
    assert!(olds.len() > 20, "{}", olds.len());
    let short = [
        "天色晚了，明天再看罢，也只好这样罢。",
        "你明天来么？他也来么？",
    ];
    olds.push(chapter("旧稿", &short));
    for old in &olds {
        let title = &old[0].text;
        let alone = judge(old);
        for times in [1, 8] {
            let new = vec![new.clone(); times].concat();
            let headed = headings(&[new.clone(), old.clone(), new.clone()].concat());
            // 只有旧作没有章号的，它在第一章以前。
            let bare = headings(old);
            for texts in [headed, [bare, new].concat()] {
                let found = judge(&texts);
                let book = &found.standard.book;
                assert_eq!(book.level, Level::Original, "{title} {times}");
                assert!(found.standard.parts.is_empty(), "{title} {times}");
                // 依据里说得出是从哪里看出来的，旧作上不多报。
                let mut basis = alone.standard.book.basis.iter();
                assert!(basis.any(|one| says(&found, &one.says)), "{title}");
                assert_eq!(reported(old, &found), reported(old, &alone), "{title}");
            }
        }
    }
}

#[test]
fn a_date_added_under_an_old_book_changes_nothing() {
    for name in OLD_BOOKS {
        let old = book(name);
        let before = level(&old);
        for line in ["二〇二二年三月，校点者记于南京。", "（二〇二二年三月。）"]
        {
            let found = judge(&signed(old.clone(), line));
            assert_eq!(found.standard.book.level, before, "{name} {line}");
            assert!(found.standard.parts.is_empty(), "{name} {line}");
            assert!(shows(&found, line), "{name} {line}");
        }
    }
}

/// 只保留标题样式，不给章号。
fn headings(texts: &[Paragraph]) -> Vec<Paragraph> {
    texts
        .iter()
        .map(|one| Paragraph {
            chapter: None,
            ..one.clone()
        })
        .collect()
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
fn headings_alone_keep_the_same_boundaries_as_chapter_ids() {
    let front = chapter("前言", &["文字一律照旧。", TODAY]);
    let back = chapter("后记", &["手机、电脑、网络都有了。", "编者", TODAY]);
    for (mut old, wanted) in [
        (dated(), Level::Original),
        (respelled(undated(), ""), Level::Light),
        (only(respelled(undated(), ""), "五猖会"), Level::Light),
    ] {
        // 整本样书以扉页开头。去掉章号时，给书名标明标题样式，和前言分开。
        old[0].form = Form::Heading;
        let book = [front.clone(), old, back.clone()].concat();
        for texts in [headings(&book), book] {
            let found = judge(&texts);
            assert_eq!(found.standard.book.level, wanted);
            assert!(found.standard.parts.is_empty(), "没有章号可指");
            assert!(closes(&found, "前言", TODAY) && closes(&found, "后记", TODAY));
        }
    }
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
            if ["有一行写着", "说到"]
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
        assert!(says(&found, "先取较宽的一档"));
        assert_eq!(found.standard.book.basis.len(), 1);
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
        for (says, words, wanted) in [
            ("说到“网络”", ["网络"; 2], told),
            ("有一行写着", ["二〇二二年", "2022年"], dated),
        ] {
            let quotes = |one: &Basis| {
                let quote = &one.seen.as_ref().unwrap().quote;
                words.iter().any(|word| quote.contains(word))
            };
            let basis = found.standard.book.basis.iter();
            let basis = basis.filter(|one| one.says.contains(says) && quotes(one));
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
