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
    let found = judge(&without_afterword(old));
    assert!(says(&found, "先取较宽的一档") && found.standard.book.basis.len() == 1);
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
fn a_year_of_today_is_shown_wherever_it_stands_once_in_each_chapter() {
    let old = book(ZHAOHUA);
    let long = format!("{MORE}{MORE}{MORE}二〇二二年他又读了一遍。{MORE}");
    // 写在话里的，写在对白里的，写在一大段中间的，全角的，拿字母当“〇”的，约数，只写数字的。
    for (line, quote) in [
        ("二〇二二年，他去了武汉。", "二〇二二年，他去了武汉。"),
        ("“我是2022年来的。”", "“我是2022年来的。”"),
        (&long, "二〇二二年他又读了一遍。"),
        ("２０２２年的事，他不肯说。", "２０２２年的事，他不肯说。"),
        ("二OO五年他还年轻。", "二OO五年他还年轻。"),
        ("那是二〇〇七八年间的事。", "那是二〇〇七八年间的事。"),
        ("手稿（2022）", "手稿（2022）"),
        ("手稿 2022.3.5 收到", "手稿 2022.3.5 收到"),
        ("1979 年 1 月起不再加印。", "1979 年 1 月起不再加印。"),
    ] {
        for texts in layouts(after(&old, &[(20, line), (22, line), (24, line)])) {
            let found = judge(&texts);
            assert_eq!(found.standard.book.level, Level::Original);
            let lines = dated_lines(&found);
            let lines = lines.iter().filter(|(_, one)| *one == quote);
            let says: Vec<_> = lines.map(|(says, _)| *says).collect();
            assert_eq!(says, ["“狗·猫·鼠”里有一行写着今天的年份"], "{line}");
        }
    }
    // 篇末的几行，同一年的也都抄：可能是两个人写的。
    let lines = ["2022年3月，写于武汉。", "二〇二二年十月，编者识。"];
    let found = judge(&ended(&old, &lines));
    assert!(lines.iter().all(|one| shows(&found, one)));
    // 标题里的也算；注释里的也抄，别的年份不抄。
    let mut texts = [chapter("二〇二二年版前言", &[MORE]), old].concat();
    for line in ["见2005年版全集。", "2005年又印。", "一九二七年初版。"] {
        let note = Paragraph {
            form: Form::Note,
            chapter: texts[1].chapter,
            ..paragraph(line)
        };
        texts.insert(2, note);
    }
    let found = judge(&texts);
    let says = "“二〇二二年版前言”里有一行写着今天的年份";
    let lines = dated_lines(&found);
    let there: Vec<_> = lines.iter().filter(|(one, _)| *one == says).collect();
    assert_eq!(
        there,
        [&(says, "二〇二二年版前言"), &(says, "2005年又印。")]
    );
    assert!(!shows(&found, "一九二七年初版。"));
    // 没有章号的注释算在它前面那一篇里，后面的正文也还是那一篇的。
    texts.iter_mut().for_each(|one| one.chapter = None);
    let note = Paragraph {
        form: Form::Note,
        ..paragraph("2005年又印。")
    };
    texts.extend([note, paragraph("后来他在2010年来过。")]);
    let found = judge(&texts);
    for piece in ["二〇二二年版前言", "“朝花夕拾”后记"] {
        let says = format!("“{piece}”里有一行写着今天的年份");
        assert!(
            dated_lines(&found).contains(&(&says, "2005年又印。")),
            "{piece}"
        );
    }
    assert!(closes(&found, "“朝花夕拾”后记", "后来他在2010年来过。"));
    // 不是年份的数。
    for line in [
        "共2022字。",
        "编号12022.10",
        "书号 9787200000002022",
        "工资涨到 2000 元。",
        "两千年以前的事。",
    ] {
        let found = judge(&after(&undated(), &[(20, line)]));
        assert!(!shows(&found, line), "{line}");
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

#[test]
fn an_old_piece_in_short_lines_is_not_lost_after_a_long_new_one() {
    // 没有章号，也没有标题样式：一行一句、不加标点的旧作，跟在说到今天的长文后面。
    let line = "「月兒彎彎」照著「九州」";
    let old = chapter("小曲", &[line; 12]);
    assert_eq!(level(&old), Level::Original);
    let new = "二〇二二年，他说：“我看着，听着，记着。”“你呢？”“我也看着。”";
    let new = chapter("新书", &[&[new; 40][..], &[MORE]].concat());
    let found = judge(&flat(&[new, old].concat()));
    assert_eq!(found.standard.book.level, Level::Original);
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
        let line = TODAY.replace('，', comma).replace('。', stop);
        let found = judge(&texts);
        assert_eq!(found.standard.book.level, Level::Light, "{line}");
        assert!(shows(&found, &line), "{line}");
    }
    // 篇末提到今天的一年，说的不是写作；和署名分成两行的。
    for lines in [
        &["1990年 逝世"][..],
        &["二〇〇五年 校"],
        &["1988年5月10日于北京逝世。"],
        &["1988年 写完《回忆录》"],
        &["1985年 与人创办杂志"],
        &["1988年5月10日", "于北京逝世"],
        &["1988年5月10日", "病逝於北京"],
        &["1988年5月10日", "逝世"],
        &["逝世", "1988年5月10日"],
        &["编者", "1988年5月"],
        &["1988年5月", "校点者"],
        &["刘醒龙", "1988年5月，写于武汉"],
    ] {
        let found = judge(&ended(&piece, lines));
        assert_eq!(found.standard.book.level, Level::Light, "{lines:?}");
        let mut lines = lines.iter().filter(|one| one.contains('年'));
        assert!(lines.all(|one| shows(&found, one)), "{lines:?}");
    }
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
            ended(old, &[line, "作者", "", "（全书完）"]),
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

// 三、写着日期的行：原样抄进依据，篇末看不出是 1950 年以后的，全书定原貌保留

/// 早年的，或者看不出是哪一年的。多半是历次复核试出来的写法：从前要换算、要认是谁写的，每一轮都有没认出来的。
const EARLY: &[&str] = &[
    // 民国，写成约数的、两个年份连着的、省字的。
    "民国元年一月，作者识。",
    "民国二十五年五月，作者记于青岛。",
    "民國三十八年，寫於廣州寓所。",
    "民国廿六年十月",
    "民国二六年十月，写于上海。",
    "民国二三年十月，写于上海。",
    "民国二十有六年十月",
    "民国念一年",
    "民廿一年",
    "民卅一年",
    "中华民国二十六年",
    "民国十年间，写于北京。",
    "民国九十年间写于北京",
    "民国三十七八年间写于北平",
    "民国二十六七年",
    "民国二十三四年写于上海",
    "民国廿三四年间",
    "民国三十一二年，写于重庆。",
    "民国十二三年间，写于北京。",
    "民国元二年间，写于绍兴。",
    "民国七八年间，写于北京。",
    "民国二十三、四年间写于上海",
    "民国二十六、七年",
    "民国十五、六年",
    "民国十五至十六年",
    "民国十五年至二十五年，写于上海。",
    "民国十五至十六七年，写于厦门。",
    "民国十六十七年间写于北京",
    "民国十五十六年间，写于厦门。",
    "民国廿六廿七年间写于汉口",
    "民国三十三十一年写于重庆",
    "民国一二十年间写于北京",
    "民国二十六二十七年间写于汉口",
    "民国十九二十年间写于上海",
    "民国二十九三十年写于重庆",
    "民国二十六至七年写于武汉",
    "民国二十六年至七年，写于武汉。",
    "民国廿六到七年间，写于汉口。",
    "民国十六至八年写于北京",
    "民国十六又十七年",
    "民国十六和十七年",
    "民国廿六，七，七",
    "民国一百零二年三月，写于台北。",
    "民国一一二年三月，写于台北。",
    // 省掉民国的，别的朝代，干支。
    "三十五年十二月十五日",
    "三十一年十月，昆明。",
    "三十一年十月写于昆明",
    "廿六年十月写于上海",
    "卅一年十月八日，作者识。",
    "二十六年冬，写于上海。",
    "三十五年于南京",
    "三十一年除夕，昆明",
    "光绪三十三年十月写于上海",
    "作于光绪三十二年，一九三二年改定",
    "宣统二年十月，作者识。",
    "光緒三十二年",
    "昭和七年",
    "大正十二年九月",
    "丁丑年十月",
    "民国丁丑十月",
    "壬寅年",
    "一千九百三十二年",
    "三五年十月，写于上海。",
    "四九年冬，写于北平。",
    "三十五年，写于重庆。",
    "三十五年间写于重庆",
    "巴金三十五年十月于上海",
    "三十一年中秋，昆明。",
    "廿九年岁暮，桂林。",
    // 写着民国，写法稍有不同的；别的年号。
    "民　国　二　十　年",
    "民 国 二 十 六 年 十 月",
    "写于民 国 二 十 六 年冬",
    "民国二十六载十月",
    "民国七载，写于北京。",
    "民国廿六秋",
    "民国二十六岁暮，于上海。",
    "民国纪元二十六年",
    "民国纪元前二年",
    "民国贰拾陆年十月",
    "万历四十三年",
    "萬曆四十三年",
    "崇祯五年",
    "顺治二年",
    "洪宪元年",
    // 四位年份，各种写法。
    "一九三二",
    "1932",
    "（1932）",
    "北平 1932",
    "1932　北平西山",
    "一九三二，北平",
    "一九三五，六，十",
    "1932.10.8",
    "1932 年 10 月",
    "１９３２年秋，于上海",
    "公元一九三二年十月",
    "西元1932年10月",
    "一九三七八年间写于汉口",
    "一九三六三七年",
    "1926—27年",
    "1926-27",
    "写于一九二六、二七年",
    "1926-1936",
    "一九二六—一九二七",
    "（1926——1936。）",
    "1926～1936年",
    "1926 至 1936 年间",
    "1926.10-1927.3",
    "一九三二岁暮，于上海。",
    "一九三二初稿",
    "一 九 三 二 年 十 月",
    "鲁迅写于北平阜成门内西三条寓所，1932。",
    "（上海：商务印书馆，1932）",
    "（上海商务印书馆1932）",
    "写于1932，北平",
    "写于1932北平",
    "生于1881，卒于1936",
    "据1938版校订。",
    "1932除夕于上海",
    "一九三四年十月至次年三月写于上海",
    "写于一九三四年冬至翌春",
    "写于一九三四年冬至次年春",
    "1934年10月—次年3月作于上海",
    "1934年11月至2月，写于上海",
    "二十世纪一九三〇年代。",
    "一九三二年初稿，一九三六年改定。",
    "一九四九年九月，写于北平。",
    // 署名、地名、书斋名、出版社。
    "（一九三二年十月。）",
    "鲁迅，一九三二年十月，写于上海",
    "一九三二年十月一日，鲁迅于广州白云楼记。",
    "一九三二年十月三日夜，鲁迅题记",
    "一九四〇年十二月二十日，香港完稿。",
    "巴金　一九三二年十月于上海",
    "沈从文　一九三二年三月二十三日　北平",
    "一九三二年十月，沈从文于北平。",
    "民国二十一年十月茅盾于上海",
    "一九三二年端午节于上海",
    "一九三二年秋，青岛海滨。",
    "一九三二秋写于青岛",
    "一九三二年十月，北平西四牌楼。",
    "一九三二年十月写于“绿漪书屋”",
    "“绿漪书屋”　一九三二年十月",
    "一九三二年十月，鲁迅于「且介亭」。",
    "一九三二年十月写于说剑楼",
    "开明书店编辑部　一九三二年十月",
    "一九三二年十月，上海生活书店出版部。",
    "北新书局印行　一九三二年十月",
    "1932年10月第1版",
    "1932年5月第二稿",
    "一九三二年十月初版。",
    "1932年10月创作于上海",
    "1932年10月10日，巴金于上海",
    "一九三二年十月草成于上海",
    "一九三二年十月三日夜，于武汉",
    "一九三二年十月八日晚",
    "一九三六年冬至，写于上海",
    "一九三二年十月写于“说剑楼”",
    "一九三二年十月，“绿漪书屋”。",
    "一九三二年十月，上海“且介亭”。",
    "一九三二年十月，写于“且介亭”。",
    "上海生活书店出版部，一九三二年十月",
    "鲁迅 一九三二年十月",
    "（民国二十七年六月。）",
    "民国二十七年六月校勘记",
    "民国二十七年六月重排附记",
    "民国二十七年六月翻印附记。",
    "民国二十七年六月整理附记。",
    "民国二十七年六月标点附记",
    "民国二十七年六月编辑记",
    "民国二十七年六月译记",
    "民国二十七年六月，注者识。",
    "民国二十七年六月，开明书店记于上海。",
    "民国二十七年六月，书局谨识。",
    // 多说了别的事，或者就是一句叙述。
    "（原载一九三二年十月《小说月报》）",
    "原载《小说月报》一九三二年第十号。",
    "是为序。一九三二年十月于上海",
    "书成，记了几句话。一九三二年十月于上海。",
    "一九三二年十月，改了三遍。",
    "一九三二年十月八日初稿于北平西城绒线胡同寓所，一九三三年二月二十六日改定于上海闸北景云里。",
    "民国二十一年十月二十八日初稿于北平西城绒线胡同寓所，民国二十二年十二月二十六日改定于上海闸北施高塔路大陆新村，时大雪。",
    "1936年10月19日于上海逝世。",
    "鲁迅（1881—1936）",
    "1918年 写完《狂人日记》",
    "那是一九三七年。",
    "一九三七年冬，日军攻占南京。",
    "一九三七年冬，“大世界”门口落下两颗炸弹。",
    "民国二十六年的冬天，雪下得很大。",
    "一九三七年冬，城里的铺子都上了门板……",
    "一九三七年冬，他写了一封信。",
    "一九三七年冬，工厂内迁，机器拆成零件，装船溯江而上，沿途炸沉三艘，到重庆时只剩一半，厂史里写在头一页",
    "1881年 9月25日于浙江绍兴出生。",
    "1918年 发表小说，开始用笔名。",
    "1933年2月于上海与萧伯纳合影",
    "1935年春于上海演讲",
    "1936年 五十五岁",
    "1936年 于上海病逝",
    "一九三六年十月十九日于上海寓所病逝，享年五十五岁。",
    "卒于 1936年",
    "逝世于1936年10月19日",
];

/// 1950 年以后的：1950 到 1978 年，和只写后两位、看得出在 1950 年以后的。
const LATER: &[&str] = &[
    "一九五〇年一月，写于北京。",
    "一九五六年三月，改定于北京。",
    "1956年 北京",
    "一九五七年三月，记于北京。",
    "一九五七年三月校订记",
    "一九五八年四月",
    "一九六五年三月，写于汉口。",
    "一九七八年十二月，写于武汉。",
    "一九五六岁末，写于北京。",
    "那是九八年夏天。",
    "那是八六年春天，他刚刚毕业。",
    "那是08年夏天。",
    "零三年十月，写于武汉。",
    "98年10月",
    "七六年十月，他回了城。",
    "五〇年秋，于北京。",
];

/// 今天的。
const LATE: &[&str] = &[
    TODAY,
    "一九七九年一月，写于武汉。",
    "二〇二二年三月整理记",
    "2022年3月于北京。",
    "2022年3月5日，武汉东湖梨园。",
    "刘醒龙，2022年3月，武汉东湖梨园。",
    "2022年3月，写了又改，改了又写。",
    "（2022年3月于武汉东湖梨园）",
    "是为序。2022年3月于北京。",
    "公元2022年3月",
    "（原载《小说月报》2022年第3期）",
    "2022年3月5日初稿于武汉东湖梨园，2022年10月12日改定于北京朝阳区寓所。",
    "刘醒龙　2022年3月于武汉",
    "2022年3月5日草于武汉",
    "王安忆 2022年3月5日 上海",
    "2005年国庆节于北京",
    "人民文学出版社编辑部　2022年3月",
    "人民文学出版社　2022年3月",
    "上海古籍出版社　二〇〇五年三月",
    "二〇〇五年三月，上海古籍出版社。",
    "二〇二二年三月写于“听雨轩”",
    "2022年3月，写于“听涛阁”。",
    "二〇二二年三月，校点者记于南京。",
    "（二〇二二年三月。）",
    "２０２２．３．５",
    "2022-03-05",
    "武汉，2022",
    "2022 武汉",
    "二○○五年三月",
    "二OO五年三月",
    "二〇二二岁末，写于武汉。",
    "二〇二二初冬",
    "2022国庆于北京",
    "2022岁末，武汉",
    "（人民文学出版社，2005）",
    "（人民文学出版社2005）",
    "鲁迅：《鲁迅全集》第一卷，北京：人民文学出版社，2005，第 415 页。",
    "据2005版《鲁迅全集》校订。",
    "《读书》2005第3期",
    "写于2022，武汉",
    "写于 2022 武汉",
    "中华书局2005初版",
    "二千零二十二年",
    "谨以此书纪念1998年的那场大水。",
    "他从大陆2005年去了台北。",
];

/// 单独一行，不是日期，或者是引来的话。
const NOT_DATES: &[&str] = &[
    "“一九三七年十月。”",
    "“一九三七年十月”",
    "“一九三七年十月，城里起了火。”",
    "「民国二十六年冬，搬到汉口」。",
    "“一九三七年冬，城破了，",
    "共1932字。",
    "共 1932 字。",
    "这一处带院子的房子当年只卖了 1932。",
    "这座塔立了 1500 年。",
    "三十年，五个孩子。",
    "那时候已经是民国。",
    "编号19321.10",
    "编号21932.10",
    "1932字。",
    "书号 978710000000012345",
    "这一等，就是二十年。",
    "三十年后，他回来了。",
    "二十年岁月，弹指一挥间。",
    "那一年冬天，他走了。",
    "第二年春天，她也走了。",
    "民国的事，他不肯说。",
    // 说的是过了多久，不是哪一年。
    "他们已经分开三十年，春天又来了。",
    "隔了三年，十月的一个下午，他又来了。",
    "过了五年，除夕夜里，门响了。",
    "三十年，于他不过是一转眼。",
    "他们一起过了三十年春节。",
    "整整二十年春节，他没有回家。",
    "三年级春游那天，她丢了鞋。",
    "五十年春秋，弹指一挥间。",
    "十年青春，都留在了这条街上。",
    "这座塔荒了一百二十年，冬天没有人来。",
    "塔成到现在已有一千三百五十二年。",
    "一百二十年春天，这棵树年年开花。",
    // 是数，不是年份。
    "他住在一八〇六号房。",
    "他还记得那扇门，房号一八〇六。",
    "电话是一八六〇一二三四五六七。",
    "他只要1800块钱。",
    "他把袋子里的钱数了一遍，还剩￥1800。",
    "少于1800字的不收。",
    "他数到1800，于是停下来。",
    "人称民国四公子。",
    "他爱读民国五四那一辈的文章。",
];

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

/// 单看没有旧痕迹的两份旧作，换成了今天的写法：一篇，和编了号的几节。档位只看添上去的那一行。
fn plain_works() -> [(&'static str, Vec<Paragraph>); 2] {
    let [(_, diary), ..] = unmarked();
    let diary = respelled(diary.concat(), "");
    let piece = respelled(only(undated(), "五猖会"), "");
    [("五猖会", piece), ("狂人日记", diary)]
}

#[test]
fn a_dated_line_at_the_end_is_copied_as_it_stands_and_an_early_one_keeps_the_book_as_printed() {
    for (name, old) in plain_works() {
        for (lines, early, dated) in [
            (EARLY, true, true),
            (LATER, false, true),
            (LATE, false, true),
            (NOT_DATES, false, false),
        ] {
            for line in lines {
                let texts = layouts(ended(&old, &[line]));
                for texts in texts {
                    let found = judge(&texts);
                    let wanted = if early { Level::Original } else { Level::Light };
                    assert_eq!(found.standard.book.level, wanted, "{name} {line}");
                    assert_eq!(shows(&found, line), dated, "{name} {line}");
                }
            }
        }
    }
}

#[test]
fn a_dated_line_with_more_after_it_is_copied_and_only_the_end_sets_the_level() {
    // 写在正文中间的：故事里的年份，后面还有几段附注的落款，前言末尾、后面直接接着旧作的落款。
    let notes = [
        "注：这里说的是当时的情形，后来的读者未必知道。",
        "（原载《现代》第三卷第一期，收进集子时改动了几个字。）",
        "本文承几位朋友看过，这里一并致谢，错处仍由作者负责。",
    ];
    let front = "这部书多年没有印过了，这一回依初印本排出，文字一律照旧。";
    let piece = respelled(only(undated(), "五猖会"), "");
    for line in EARLY.iter().chain(LATER).chain(LATE) {
        let together = |mut texts: Vec<Paragraph>| {
            for nth in 1..texts.len() {
                texts[nth].chapter = texts[0].chapter;
            }
            texts
        };
        let before = [&[*line][..], &notes].concat();
        for (case, texts) in [
            ("中间", after(&piece, &[(3, line)])),
            ("一段附注", ended(&piece, &[line, notes[0]])),
            ("三段附注", ended(&piece, &before)),
            (
                "前言接着旧作",
                together([chapter("前言", &[front, line]), piece[1..].to_vec()].concat()),
            ),
            (
                "致谢接着旧作",
                together([ended(&chapter("前言", &[front]), &before), piece.clone()].concat()),
            ),
        ] {
            let found = judge(&texts);
            assert_eq!(found.standard.book.level, Level::Light, "{case} {line}");
            assert!(shows(&found, line), "{case} {line}");
        }
    }
    for line in NOT_DATES {
        let found = judge(&after(&piece, &[(3, line)]));
        assert!(!shows(&found, line), "{line}");
    }
    // 日期后面还有对白的，是一句叙述。
    let line = "那是民国二十六年的冬天。";
    let found = judge(&ended(&piece, &[line, "“走吧。”", "“再等等。”"]));
    assert_eq!(found.standard.book.level, Level::Light);
    assert!(shows(&found, line));
}

#[test]
fn a_date_run_on_to_the_last_paragraph_or_after_a_line_break_still_counts() {
    let piece = respelled(only(undated(), "五猖会"), "");
    let run = format!("{MORE}{MORE}{MORE}他说：“写完了。”");
    for (line, level) in [
        ("（民国二十一年十月。）", Level::Original),
        ("民国二十一年十月，写于北平。", Level::Original),
        ("一九五七年三月，记于北京。", Level::Light),
        (TODAY, Level::Light),
    ] {
        for text in [format!("{run}{line}"), format!("{run}是为序\n　　{line}")] {
            for texts in layouts(ended(&piece, &[&text, "作者"])) {
                let found = judge(&texts);
                assert_eq!(found.standard.book.level, level, "{text}");
                assert!(shows(&found, line), "{text}");
            }
        }
        // 夹在一大段中间的是叙述，今天的才抄。
        let text = format!("{run}{line}{MORE}");
        let found = judge(&ended(&piece, &[&text]));
        assert_eq!(found.standard.book.level, Level::Light, "{text}");
        assert_eq!(shows(&found, line), line == TODAY, "{text}");
    }
    // 标题里的年份是题目：一卷只有一行标题，也不是落款。
    let parts = [chapter("第一部　一九三七年", &[]), chapter("一", &[MORE])];
    let found = judge(&parts.concat());
    assert_eq!(found.standard.book.level, Level::Light);
    assert!(shows(&found, "第一部　一九三七年"));
}

#[test]
fn a_novel_of_today_that_ends_a_chapter_on_a_late_year_or_on_how_long_ago_is_not_kept_as_printed() {
    let long = format!("{MORE}{MORE}{MORE}");
    let sample = book("sample1.docx");
    let durations = NOT_DATES.iter().filter(|one| one.contains('年'));
    for line in durations.chain(LATER) {
        if line.starts_with(['“', '「']) {
            continue;
        }
        // 接在“壹”末尾一大段的后面，和单独成段的。
        for line in [format!("{long}{line}"), line.to_string()] {
            for texts in layouts(after(&sample, &[(49, &line)])) {
                assert_eq!(level(&texts), Level::Light, "{line}");
            }
        }
    }
}

/// 自拟的民国短篇《花楼街》：`told` 写在正文中间，后面一行 `scene` 隔开场景，再往后还有一处。
fn a_story(told: &str, scene: &str) -> Vec<Paragraph> {
    let lines = [
        "德昌里的人都说，王家的老二是被一碗热干面留下来的。",
        "那天他从码头上来，手里只有一只藤箱。巷口的面摊刚支起来，芝麻酱的香味一直飘到江边。",
        "老板娘问他：“吃面吗？”",
        "他点点头，坐下来，一口气吃了两碗。",
        told,
        scene,
        "第二天一早，他就在巷口的布店里当了学徒。",
        "掌柜的不大说话，只把一把尺子交给他，叫他从量布学起。",
        "“量错一寸，扣一天工钱。”掌柜的说。",
        scene,
        "日子过得很快，藤箱放在床底下，落了一层灰。",
        "后来布店关了门，他还住在花楼街，替人看着那间空铺子。",
        "有人问起从前的事，他总是笑一笑，说都忘了。",
    ];
    chapter("花楼街", &lines)
}

#[test]
fn a_line_between_two_scenes_does_not_turn_the_story_before_it_into_an_ending() {
    let scenes = [
        "",
        "* * *",
        "＊＊＊",
        "◇",
        "————————",
        "……",
        "一",
        "2",
        "（二）",
        "第二节",
        "花楼街口",
    ];
    for told in [
        "他第一次来汉口，是在民国十六年。",
        "民国十六年，他第一次来汉口。",
        "民国十六年春，王德昌第一次来汉口。",
        "民国十六年，王德昌终于到了汉口。",
        "那是民国二十六年的冬天。",
        "一九三七年冬，巷子里起了火，烧掉半条街。",
        "一九三七年冬，他写了一封信回家。",
        "花楼街建于民国八年十月。",
        "王德昌死于民国三十四年。",
    ] {
        for scene in scenes {
            for texts in layouts(a_story(told, scene)) {
                let found = judge(&texts);
                assert_eq!(found.standard.book.level, Level::Light, "{told} {scene}");
                let says = "“花楼街”里有一行写着日期，看不出是谁写的";
                assert!(
                    dated_lines(&found).contains(&(says, told)),
                    "{told} {scene}"
                );
            }
        }
    }
    // 分了章的、下一篇有标题样式的，到哪里为止不用猜，讲故事的一句也在篇末。
    let line = "他第一次来汉口，是在民国十六年。";
    let two = [chapter("花楼街", &[MORE, line]), chapter("后来", &[MORE])].concat();
    let wanted = [Level::Original, Level::Light, Level::Original];
    for (texts, wanted) in layouts(two).iter().zip(wanted) {
        let found = judge(texts);
        assert_eq!(found.standard.book.level, wanted);
        assert!(shows(&found, line));
    }
    // 正文中间录了一封信，信末的日期后面是几个符号，信也不是篇末。
    for scene in ["* * *", "◇", "————————"] {
        for texts in layouts(a_story("民国十六年十月，写于汉口。", scene)) {
            assert_eq!(level(&texts), Level::Light, "{scene}");
        }
    }
    // 真是落款的，后面一行只有编号，也还是篇末；中间的几行符号不算数。
    for line in [
        "民国十六年十月，写于汉口。",
        "一九三二年十月，北平西四牌楼。",
        "（一九三七年十月。）",
        "他走了。民国十六年十月于汉口。",
        "民国十六年十月，改了三遍。",
        "民国十六年十月，于汉口的寓所。",
        "民国十六年十月，译了两遍。",
        "改定于民国十六年十月。",
    ] {
        for scene in ["一", "2", "（二）", "花楼街口"] {
            let story = a_story(line, scene);
            for texts in [after(&story, &[(5, "* * *")]), story] {
                let found = judge(&flat(&texts));
                assert_eq!(found.standard.book.level, Level::Original, "{line} {scene}");
                assert!(closes(&found, "花楼街", line), "{line} {scene}");
            }
        }
    }
}

#[test]
fn a_source_or_a_rule_under_the_date_still_leaves_it_at_the_end() {
    let line = "一九三二年十月，写于北平。";
    for below in [
        &["（原载《小说月报》第十三卷第十号）"][..],
        &["（选自《朝花夕拾》，北新书局版）"],
        &["〔原载《小说月报》第十三卷第十号，收进集子时改动了几个字。〕"],
        &["原载《小说月报》第十三卷第十号"],
        &["————————————————————"],
        &["…………………………………………"],
        &["* * * * * * * * * *"],
        &[
            "————————————————————",
            "（原载《小说月报》第十三卷第十号）",
            "作者",
        ],
    ] {
        for (name, old) in plain_works() {
            for texts in layouts(ended(&old, &[&[line], below].concat())) {
                let found = judge(&texts);
                assert_eq!(
                    found.standard.book.level,
                    Level::Original,
                    "{name} {below:?}"
                );
                assert!(shows(&found, line), "{name} {below:?}");
            }
        }
    }
}

#[test]
fn whoever_signs_beside_a_date_the_line_is_copied_and_the_level_follows_the_date() {
    let note = "这部书多年没有印过了，这一回依初印本排出，文字一律照旧。";
    let mut endings: Vec<Vec<String>> = Vec::new();
    let mut add = |lines: &[&str]| endings.push(lines.iter().map(|one| one.to_string()).collect());
    // 名字和日期分成两行，带句号的，不带句号的。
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
        "编者",
        "编者识",
        "编者谨识",
        "整理者识",
        "校点者识",
        "开明书店谨识",
        "亚东图书馆编辑所",
        "作者识",
        "写于北平西四牌楼二十三号寓所",
        "写于上海北四川路底施高塔路大陆新村九号",
        "“绿漪书屋”主人",
    ] {
        for date in [
            "民国二十七年六月",
            "（三十五年十二月十五日。）",
            "二〇二二年三月",
        ] {
            let stopped = format!("{name}。");
            add(&[name, date]);
            add(&[&stopped, date]);
            // 日期后面的一行，十二个字以上又没写“于”的，和不加标点的正文分不开，不算篇末。
            if name.chars().count() < 12 || name.starts_with('写') {
                add(&[date, name]);
                add(&[date, &stopped]);
            }
        }
    }
    // 重印说明、编者按和话写在一段里，各种分隔。
    for title in [
        "重印说明：",
        "编者按：",
        "整理者按：",
        "按：",
        "【重印附记】",
        "重印说明　",
        "编者按 ",
        "重印说明 ",
        "重印说明——",
        "编者按。",
        "《重印说明》",
        "几句话：",
        "为什么重印这篇旧文？",
        "旧文何以又见天日？",
    ] {
        let joined = format!("{title}{note}");
        for date in [
            "民国二十七年六月一日，蔡元培识。",
            "一九五七年三月，记于北京。",
        ] {
            add(&[&joined, date]);
            add(&[&joined, MORE, MORE, date]);
            add(&[title, note, date]);
        }
    }
    // 几行日期的，年表，生卒。
    for lines in [
        &["一九三一年初稿", "一九三二年二稿", "一九三四年定稿"][..],
        &["一九三二年十月", "一九三三年一月"],
        &["鲁迅", "一九三二年十月，写于北平。", "（全书完）"],
        &["一九三二年十月，写于北平。", "1935年6月再版", "1948年再版"],
        &["一九三二年十月，写于北平。", "二〇二二年三月，编者再记。"],
        &["他戴上帽子说：", "“再见罢，我走了。”", "一九三二年十月"],
        &["1881年 出生", "1909年 回国教书", "1936年10月19日 逝世"],
        &["1881年", "出生", "1936年", "逝世", "（编者辑）"],
        &["生于1881年", "卒于1936年"],
    ] {
        add(lines);
    }
    for (name, old) in plain_works() {
        for lines in &endings {
            let lines: Vec<&str> = lines.iter().map(String::as_str).collect();
            // “这部书多年没有印过了”不是日期。
            let dated = lines
                .iter()
                .filter(|one| one.replace("多年", "").contains('年'));
            let new = |one: &&&str| one.starts_with("一九五") || one.starts_with("二〇二");
            let early = dated.clone().any(|one| !new(&one));
            for texts in layouts(ended(&old, &lines)) {
                let found = judge(&texts);
                let wanted = if early { Level::Original } else { Level::Light };
                assert_eq!(found.standard.book.level, wanted, "{name} {lines:?}");
                let copied = dated.clone().all(|one| shows(&found, one));
                assert!(copied, "{name} {lines:?}");
            }
        }
    }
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
            assert!(closes(&found, title, &line.text), "{title} {}", line.text);
        }
    }
}

#[test]
fn a_life_and_dates_a_title_page_carries_are_copied_like_any_other() {
    let laocan = book("liue-laocan-youji.docx");
    let about = "关于他的生平，知道的不多，这里只记下查得到的几件事，别的留给读者。";
    for rows in [
        &["1881年 出生", "1909年 回国教书", "1936年10月19日 逝世"][..],
        &[
            "1881年 出生",
            "1936年10月19日 逝世",
            "编者辑于二〇二二年三月",
        ],
        &["鲁迅（1881—1936）"],
        &["鲁迅", "（1881—1936）"],
        &[about, "一九〇九年八月二十三日于迪化病逝。"],
        &[
            "姓名 鲁迅",
            "出生 1881年9月25日，浙江绍兴",
            "逝世 1936年10月19日",
        ],
        &["1926年 于厦门", "1936年 写于上海"],
    ] {
        let table = chapter("附录年表", rows);
        let with_year = |one: &&&str| one.contains(['年', '—']);
        for old in [&laocan, &dated()] {
            for texts in layouts([old.clone(), table.clone()].concat()) {
                let found = judge(&texts);
                assert_eq!(found.standard.book.level, Level::Original, "{rows:?}");
                let copied = rows.iter().filter(with_year).all(|one| shows(&found, one));
                assert!(copied, "{rows:?}");
            }
        }
    }
    for (old, title, lines) in [
        ("luxun-nahan.docx", "呐喊", ["鲁迅", "一九二三年八月"]),
        ("luxun-nahan.docx", "呐喊", ["鲁迅 著", "一九二三年八月"]),
        (
            "liue-laocan-youji.docx",
            "老残游记",
            ["洪都百炼生 著", "一九〇七年"],
        ),
    ] {
        let found = judge(&[chapter(title, &lines), book(old)].concat());
        assert_eq!(found.standard.book.level, Level::Original, "{title}");
        assert!(closes(&found, title, lines[1]), "{title}");
    }
}

#[test]
fn a_colophon_with_a_note_under_it_is_still_copied() {
    let note = "注：这里说的是当时的情形，后来的读者未必知道。";
    // 《呐喊》一九一八、一九一九年的几篇，《朝花夕拾》的每一篇。日期后面没有句号的也一样。
    let nahan = book("luxun-nahan.docx");
    for (name, mut texts, stop) in [
        ("呐喊", nahan, "。"),
        ("朝花夕拾", dated(), "。"),
        ("朝花夕拾，没有句号", dated(), ""),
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
        let by_editor = places
            .iter()
            .flat_map(|(at, _)| [(*at, note), (*at, "编者")]);
        let by_editor = after(&texts, &by_editor.collect::<Vec<_>>());
        for noted in [flat(&noted), noted, by_editor] {
            let found = judge(&noted);
            assert_eq!(found.standard.book.level, Level::Original, "{name}");
            let mut lines = places.iter().map(|(at, _)| &texts[*at].text);
            assert!(lines.all(|line| shows(&found, line)), "{name}");
        }
    }
}

#[test]
fn an_early_date_on_a_text_that_knows_today_is_shown_beside_what_it_says_of_today() {
    let sample = book("sample1.docx");
    let line = "民国二十六年十月三日，写于汉口。";
    let modern = [(20, "他放下手机，打开电脑。"), (60, "网络断了，高铁停了。")];
    let late = "一九六五年三月，写于汉口。";
    for (texts, line, level) in [
        (after(&sample, &[(49, line)]), line, Level::Original),
        (signed(sample.clone(), line), line, Level::Original),
        (signed(after(&sample, &modern), line), line, Level::Original),
        (signed(sample, late), late, Level::Light),
    ] {
        let found = judge(&texts);
        assert_eq!(found.standard.book.level, level);
        assert!(says(&found, "手机") && shows(&found, line));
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

/// 一张扉页，三十六个字，没有一句成句的话。
fn title_page(date: &str) -> Vec<Paragraph> {
    let lines = ["鲁迅作回忆散文十篇", "北平未名社出版部印行", date];
    chapter("未名新集之一", &lines)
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
fn a_preface_or_a_note_by_others_is_copied_under_its_own_title() {
    const RULIN: &str = "wujingzi-rulin-waishi.docx";
    const LAOCAN: &str = "liue-laocan-youji.docx";
    let nahan = chapters(&book("luxun-nahan.docx"))[..26].concat();
    let mut bare = nahan.clone();
    bare.retain(|one| colophon_free(&one.text));
    // 古典白话，题目不写“第几回”。
    let laocan = chapters(&book(LAOCAN))[2..6].to_vec();
    let laocan = retitled(laocan, |_, title| {
        title.replace('第', "卷").replacen('回', "", 1)
    });
    let rulin = chapters(&book(RULIN))[1..3].to_vec();
    let rulin = retitled(rulin, |nth, _| ["王冕", "范进中举"][nth].to_owned());
    // 文言写的短文，合起来才看得出。
    let short = ["山高月小，水落石出矣。", "归而记之，亦可乐也。"];
    let short = ["甲", "乙", "丙"].map(|title| chapter(title, &short));
    let books = [
        ("呐喊", nahan),
        ("呐喊，没有落款", bare),
        ("朝花夕拾", dated()),
        ("朝花夕拾，没有落款", undated()),
        ("朝花夕拾，今天的写法", respelled(undated(), "")),
        ("五猖会", respelled(only(undated(), "五猖会"), "")),
        ("老残游记，分卷", laocan),
        ("老残游记，自叙", only(book(LAOCAN), "自叙")),
        ("儒林外史，两篇", rulin),
        ("儒林外史，一回", only(book(RULIN), "第二回")),
        ("文言短文", short.concat()),
        ("旧诗", poems()),
    ];
    let body = "这部书多年没有印过了，这一回依初印本排出，文字一律照旧。";
    let early = [
        ("重印说明", &["民国十四年十一月七日，胡适记于上海。"][..]),
        ("说　明", &["一九三五年六月，记于上海。"]),
        ("序", &["民国二十七年六月一日，蔡元培识。"]),
        ("編後記", &["汪原放　一九四〇年十一月于上海"]),
        ("附录一　作者小传", &["一九四八年四月"]),
        ("后序", &["一九三五年六月", "编　　者"]),
        ("绪言", &["編者", "一九三五年六月"]),
        ("校勘记", &["一九三五年六月，重印时记。"]),
        ("第一章　序", &["1935年6月再版"]),
        ("民国二十七年重印后记", &["本书编者　一九三五年六月"]),
    ];
    let late = [
        ("出版说明", &["人民文学出版社编辑部", "一九五八年四月"][..]),
        ("编后语", &["一九五六年三月，编者记于北京。"]),
        ("前言", &["二〇二二年三月，编者记于北京。"]),
    ];
    for (name, old) in &books {
        let alone = level(old);
        let early = early.iter().map(|one| (one, Level::Original));
        for ((title, lines), wanted) in early.chain(late.iter().map(|one| (one, alone))) {
            let note = chapter(title, &[&[body], *lines].concat());
            let line = lines.iter().find(|one| one.contains('年')).unwrap();
            // 一回放在前面，一回放在后面；分章的，和不分章也没有标题样式的。
            let front = [note.clone(), old.clone()].concat();
            let back = [old.clone(), note].concat();
            let (texts, other) = match title.chars().count() % 2 {
                0 => (front, flat(&back)),
                _ => (back, flat(&front)),
            };
            let found = judge(&texts);
            assert_eq!(found.standard.book.level, wanted, "{name} {title}");
            assert!(closes(&found, title, line), "{name} {title}");
            assert!(shows(&judge(&other), line), "{name} {title}");
        }
        // 扉页。
        let page = title_page("民国二十七年十二月");
        let found = judge(&[page, old.clone()].concat());
        assert_eq!(found.standard.book.level, Level::Original, "{name}");
        assert!(closes(&found, "未名新集之一", "民国二十七年十二月"));
    }
}

#[test]
fn a_preface_in_several_parts_still_shows_its_date() {
    let body = "这部书多年没有印过了，这一回依初印本排出，文字一律照旧。";
    let date = "民国二十七年六月一日，蔡元培识。";
    let heads = |titles: &[&str]| {
        let every = titles.iter().map(|title| chapter(title, &[body]));
        every.collect::<Vec<_>>().concat()
    };
    let appendix = [
        chapter("附录", &[]),
        signed(heads(&["读后"]), date),
        signed(heads(&["他的一生"]), date),
    ];
    for (name, title, note) in [
        // 序里又分一、二、三，落款在最后一节。
        ("分节", "三", signed(heads(&["序", "一", "二", "三"]), date)),
        // “附录”自己只有一行，里面的几篇另有题目。
        ("附录", "他的一生", appendix.concat()),
        // 题目下面另起一行署名；中间有不成句的短行。
        (
            "署名",
            "序",
            chapter("序", &["蔡元培", body, "初印本的样子", body, date]),
        ),
    ] {
        for old in [book("luxun-nahan.docx"), respelled(undated(), "")] {
            for texts in [
                [note.clone(), old.clone()].concat(),
                [old.clone(), note.clone()].concat(),
            ] {
                for texts in layouts(texts.clone()) {
                    let found = judge(&texts);
                    assert_eq!(found.standard.book.level, Level::Original, "{name}");
                    assert!(shows(&found, date), "{name}");
                }
                assert!(closes(&judge(&texts), title, date), "{name}");
            }
        }
    }
}

#[test]
fn an_old_work_inside_the_chapter_of_a_preface_takes_the_level_of_the_dates() {
    let note = "这部书多年没有印过了，这一回依初印本排出，文字一律照旧。";
    let mut works = undated_works();
    works.push(("朝花夕拾", undated()));
    for (name, old) in works {
        for (front, back, line) in [
            ("前言", "后序", "民国二十七年六月一日，蔡元培识。"),
            ("序", "校勘记", "一九三三年十月，记于北平。"),
            ("导读", "编后语", "一九五七年三月，记于北京。"),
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
                let alone = layouts(inside.clone()).map(|texts| level(&texts));
                let texts = layouts([inside, back.clone()].concat());
                for (texts, alone) in texts.iter().zip(alone) {
                    let found = judge(texts);
                    let wanted = if line.starts_with("一九五") {
                        alone
                    } else {
                        Level::Original
                    };
                    assert_eq!(found.standard.book.level, wanted, "{name} {front} {skip}");
                    assert!(shows(&found, line), "{name} {front} {skip}");
                }
            }
        }
    }
}

#[test]
fn a_title_with_a_year_in_it_still_opens_a_piece() {
    let piece = |title| respelled(only(undated(), title), "");
    let line = "一九三一年十月，写于北平。";
    let mut second = piece("无常");
    second[0].text = "民国二十六年的汉口码头".to_owned();
    let found = judge(&flat(&[signed(piece("五猖会"), line), second].concat()));
    assert_eq!(found.standard.book.level, Level::Original);
    assert!(closes(&found, "五猖会", line));
    // 上一篇的落款没有句号，下一篇的题目长一点，后面还有一行作者名。
    let mut second = piece("无常");
    second[0].text = "从前往汉口去的那条旧路和码头".to_owned();
    second.insert(1, paragraph("茅盾"));
    let found = judge(&flat(
        &[signed(piece("五猖会"), "一九三一年十月"), second].concat(),
    ));
    assert_eq!(found.standard.book.level, Level::Original);
    assert!(closes(&found, "五猖会", "一九三一年十月"));
    // 前面有一行书名的，几行日期连着的，署名和日期分成两行的，都算在这一篇里。
    for lines in [
        &["一九三一年初稿", "一九三二年二稿", "一九三四年定稿"][..],
        &["鲁迅", "一九三二年十月"],
    ] {
        let texts = [vec![paragraph("朝花夕拾")], ended(&piece("五猖会"), lines)].concat();
        let found = judge(&flat(&texts));
        assert_eq!(found.standard.book.level, Level::Original);
        let dates = lines.iter().filter(|one| one.contains('年'));
        for line in dates {
            assert!(closes(&found, "五猖会", line), "{line}");
        }
    }
    // 题目认不认得出，后人的落款都抄下来。
    for title in ["民国二十七年重印后记", "民国二十七年序", "一九三八年版后序"]
    {
        let line = "民国二十七年六月一日，蔡元培识。";
        let texts = flat(&[piece("五猖会"), chapter(title, &[MORE, line])].concat());
        let found = judge(&texts);
        assert_eq!(found.standard.book.level, Level::Original, "{title}");
        assert!(shows(&found, line) && shows(&found, title), "{title}");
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
            let found = judge(&flat(&texts)).standard.book;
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
        found.standard.book.level == Level::Original && dated_lines(&found).is_empty()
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
            let [headed, plain, _] = layouts([new.clone(), old.clone(), new.clone()].concat());
            // 只有旧作没有章号的，它在第一章以前。
            let [bare, ..] = layouts(old.clone());
            for texts in [headed, plain, [bare, new].concat()] {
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
fn without_chapter_marks_the_level_is_the_same() {
    let front = chapter("前言", &["文字一律照旧。", TODAY]);
    let back = chapter("后记", &["手机、电脑、网络都有了。", "编者", TODAY]);
    for (old, wanted) in [
        (dated(), Level::Original),
        (respelled(undated(), ""), Level::Light),
        (only(respelled(undated(), ""), "五猖会"), Level::Light),
    ] {
        for texts in layouts([front.clone(), old, back.clone()].concat()) {
            let found = judge(&texts);
            assert_eq!(found.standard.book.level, wanted);
            assert!(found.standard.parts.is_empty(), "没有章号可指");
            assert!(closes(&found, "前言", TODAY) && shows(&found, TODAY));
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

/// 随手拼出一行日期。`years` 里的一种年份，后面接着月日、地方、别的话，前面是名字、“写于”，或者整行括起来。
fn any_line(dice: &mut Dice, year: &str) -> String {
    const BEFORE: [&str; 9] = [
        "",
        "",
        "",
        "鲁迅　",
        "写于",
        "是为序。",
        "原载《小说月报》",
        "开明书店，",
        "武汉 ",
    ];
    const AFTER: [&str; 14] = [
        "十月",
        "10月3日。",
        " 3 月",
        "十二月三十日夜",
        "冬，写于北平。",
        "三月五日 武汉",
        "春，编者识。",
        "三月写于“绿漪书屋”",
        "十二月，北平西四牌楼。",
        "除夕，改了三遍。",
        "六月校勘记",
        "十月　蔡元培",
        "十月《小说月报》第十号",
        "十月，写了又改，改了又写，到这时候才算写完。",
    ];
    let before = BEFORE[dice.below(BEFORE.len())];
    let after = AFTER[dice.below(AFTER.len())];
    match dice.below(5) {
        0 => format!("（{year}{after}）"),
        _ => format!("{before}{year}{after}"),
    }
}

#[test]
fn however_a_date_is_written_and_wherever_it_stands_the_same_few_rules_hold() {
    const OLD_YEARS: [&str; 28] = [
        "民国二十六年",
        "民國卅一年",
        "民国三十七八年",
        "民国十六又十七年",
        "民国二十六至七年",
        "民国十五、六年",
        "民国元二年",
        "民国丁丑年",
        "民国二十有六年",
        "民国一一二年",
        "光绪三十三年",
        "宣统二年",
        "昭和七年",
        "三十五年",
        "廿六年",
        "丁丑年",
        "丁丑",
        "一千九百三十二年",
        "一九三二年",
        "1932 年",
        "１９３２年",
        "公元1926年",
        "一九三七八年",
        "1926—1936年",
        "民国二十六载",
        "民　国　二　十　六　年",
        "崇祯五年",
        "民国贰拾陆年",
    ];
    const LATER_YEARS: [&str; 5] = ["1956年", "一九七八年", "１９６５年", "九八年", "零三年"];
    const NEW_YEARS: [&[&str]; 3] = [
        &["2022年", "二〇二二年", "２０２２年", "公元 2022 年"],
        &["1979年", "一九七九年"],
        &["2005年", "二○○五年", "二OO五年", "二零零五年"],
    ];
    // 单看没有一样旧痕迹、也没有早年日期的，和别的。
    let mut plain = chapters(&respelled(undated(), ""));
    plain.extend(chapters(&book("sample1.docx")));
    plain.extend(unsigned(3));
    plain.push(chapter("赏析", &REMARKS));
    let mut pool: Vec<_> = plain.into_iter().map(|one| (one, true)).collect();
    for name in OLD_BOOKS {
        let every = chapters(&book(name)).into_iter();
        pool.extend(every.map(|one| (one, false)));
    }
    pool.retain(|(one, _)| one[0].form == Form::Heading);
    let mut dice = Dice(166);
    let (mut early, mut late) = (0, 0);
    for round in 0..250 {
        let mut texts = Vec::new();
        let (mut only_plain, mut closing) = (true, false);
        let mut shown: Vec<(Option<ChapterId>, Vec<String>)> = Vec::new();
        for _ in 0..1 + dice.below(5) {
            let half = [27, pool.len()][dice.below(2)];
            let (one, is_plain) = &pool[dice.below(half)];
            let mut one = one.clone();
            only_plain &= is_plain;
            let chapter = Some(ChapterId::random());
            for one in &mut one {
                one.chapter = chapter;
            }
            // 正文中间的几行，早年的、今天的都有。
            for _ in 0..dice.below(4) {
                let at = 1 + dice.below(one.len().max(5) - 4);
                if at + 2 >= one.len() {
                    continue;
                }
                let new = NEW_YEARS[dice.below(3)];
                let (year, forms) = match dice.below(3) {
                    0 => (OLD_YEARS[dice.below(OLD_YEARS.len())], None),
                    1 => (LATER_YEARS[dice.below(LATER_YEARS.len())], None),
                    _ => (new[dice.below(new.len())], Some(new)),
                };
                let line = any_line(&mut dice, year);
                let line = match dice.below(4) {
                    0 => format!("“{line}”"),
                    1 => format!("{MORE}{MORE}{MORE}{line}。{MORE}"),
                    _ => line,
                };
                let quoted = line.starts_with('“');
                one = after(&one, &[(at, &line)]);
                match forms {
                    Some(forms) => {
                        shown.push((chapter, forms.iter().map(|one| one.to_string()).collect()))
                    }
                    None if !quoted && line.chars().count() <= 80 => {
                        shown.push((chapter, vec![line]))
                    }
                    None => {}
                }
            }
            // 篇末的一行，后面可能还有署名。
            let tail = dice.below(4);
            if tail > 0 {
                let new = NEW_YEARS[dice.below(3)];
                let year = match tail {
                    1 => OLD_YEARS[dice.below(OLD_YEARS.len())],
                    2 => LATER_YEARS[dice.below(LATER_YEARS.len())],
                    _ => new[dice.below(new.len())],
                };
                let line = any_line(&mut dice, year);
                let ends: [&[&str]; 6] = [
                    &[],
                    &[],
                    &["作者"],
                    &["编者识。"],
                    &["", "（全书完）"],
                    &["写于北平西四牌楼二十三号寓所"],
                ];
                let run = format!("{MORE}{MORE}{MORE}\n{line}");
                let written = if dice.below(4) == 0 { &run } else { &line };
                one = ended(&one, &[&[written.as_str()], ends[dice.below(6)]].concat());
                closing |= tail == 1;
                early += usize::from(tail == 1);
                late += usize::from(tail == 3);
                shown.push((chapter, vec![year.to_owned()]));
            }
            texts.extend(one);
        }
        for (case, held) in layouts(texts.clone()).iter().enumerate() {
            let found = judge(held);
            let level = found.standard.book.level;
            assert!(!closing || level == Level::Original, "第 {round} 次 {case}");
            assert!(
                closing || !only_plain || level == Level::Light,
                "第 {round} 次 {case}"
            );
            // 该抄的行都在依据里，在它那一章。
            for (chapter, forms) in &shown {
                let there = found.standard.book.basis.iter().any(|one| {
                    let seen = one
                        .seen
                        .as_ref()
                        .map(|seen| (seen.at.paragraph, &seen.quote));
                    one.says.contains("有一行写着")
                        && seen.is_some_and(|(id, quote)| {
                            let at = texts.iter().find(|one| one.id == id).unwrap();
                            at.chapter == *chapter
                                && forms.iter().any(|form| quote.contains(form.as_str()))
                        })
                });
                assert!(there, "第 {round} 次 {case} {forms:?}");
            }
        }
    }
    assert!(early > 100 && late > 100, "{early} {late}");
}
