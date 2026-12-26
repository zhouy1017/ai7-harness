//! 公开样书：标准在动手检查以前定得对，旧作不按今天的尺子报。

use std::{collections::BTreeMap, fs, path::PathBuf};

use ai7_docx::import::{self, RevisionChoice};
use ai7_protocol::{ids::ChapterId, work::standard::Level};
use ai7_rules::{Check, Form, Paragraph, assess, tables};

use super::*;

fn book(name: &str) -> Vec<Paragraph> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../SampleBooks")
        .join(name);
    let preview = import::open(name, &fs::read(path).unwrap()).unwrap();
    let stored = preview.manuscript(RevisionChoice::AsMarks);
    let mut chapter = None;
    stored
        .paragraphs
        .iter()
        .map(|one| {
            let heading = one.level > 0;
            if heading {
                chapter = Some(ChapterId::random());
            }
            Paragraph {
                chapter,
                form: if heading { Form::Heading } else { Form::Prose },
                ..paragraph(&one.text)
            }
        })
        .collect()
}

#[test]
fn the_old_works_are_kept_as_printed() {
    for name in [
        "luxun-nahan.docx",
        "luxun-zhaohua-xishi.docx",
        "liue-laocan-youji.docx",
        "wujingzi-rulin-waishi.docx",
    ] {
        let texts = book(name);
        let found = assess(&texts);
        assert_eq!(found.standard.book.level, Level::Original, "{name}");
        // 《呐喊》里的“什么话说么”“第一回是民国元年”不是章回小说的套语。
        if name == "luxun-nahan.docx" {
            let basis = &found.standard.book.basis;
            assert!(
                basis.iter().all(|one| !one.says.contains("章回")),
                "{basis:?}"
            );
        }
        let report = check_with(
            &texts,
            &found.standard,
            &rules(Vec::new()),
            &usual_tables(),
            &[],
        );
        let mut by_check: BTreeMap<Check, Vec<String>> = BTreeMap::new();
        for one in &report.candidates {
            by_check
                .entry(one.check)
                .or_default()
                .push(one.original.clone());
        }
        for (check, found) in &by_check {
            let mut shown = found.clone();
            shown.sort_unstable();
            shown.dedup();
            shown.truncate(12);
            println!("{name} {check:?} {} 处：{shown:?}", found.len());
        }
        println!(
            "{name} 重复 {} 处，候选共 {}",
            report.duplicates.len(),
            report.candidates.len()
        );
        for banned in [
            Check::WordForm,
            Check::CharacterForm,
            Check::OffTable,
            Check::CornerQuotes,
        ] {
            assert!(!by_check.contains_key(&banned), "{name} 不该有 {banned:?}");
        }
        // 0.8.2 在这几本上报过几千条“著”改“着”。
        assert!(
            report.candidates.iter().all(|one| one.original != "著"),
            "{name}"
        );
        let per_ten_thousand = report.candidates.len() * 10_000
            / texts
                .iter()
                .map(|one| one.text.chars().count())
                .sum::<usize>();
        assert!(per_ten_thousand < 10, "{name} 每万字 {per_ten_thousand} 条");
    }
}

#[test]
fn the_contemporary_sample_is_judged_by_todays_rules_and_stays_quiet() {
    let texts = book("sample1.docx");
    let found = assess(&texts);
    assert_eq!(found.standard.book.level, Level::Contemporary);
    let report = check_with(
        &texts,
        &found.standard,
        &rules(Vec::new()),
        &[tables::builtin_characters()],
        &[],
    );
    for one in &report.candidates {
        println!("sample1 {:?} {} {:?}", one.check, one.original, one.context);
    }
    assert!(report.candidates.len() < 20);
}

#[test]
fn a_cast_of_names_brings_up_only_a_handful_of_likely_slips() {
    let casts: [(&str, &[&str]); 3] = [
        (
            "liue-laocan-youji.docx",
            &[
                "老残",
                "黄人瑞",
                "申子平",
                "玙姑",
                "黄龙子",
                "翠环",
                "翠花",
                "宫保",
            ],
        ),
        (
            "wujingzi-rulin-waishi.docx",
            &[
                "匡超人",
                "马二先生",
                "杜少卿",
                "王冕",
                "娄公子",
                "范进",
                "严监生",
                "虞博士",
                "鲍文卿",
                "牛布衣",
            ],
        ),
        (
            "sample1.docx",
            &["曾本之", "郑雄", "曾小安", "安静", "郝嘉"],
        ),
    ];
    for (name, cast) in casts {
        let texts = book(name);
        let report = check_with(
            &texts,
            &standard(Level::Original),
            &rules(Vec::new()),
            &[],
            cast,
        );
        let found: Vec<_> = report
            .candidates
            .iter()
            .filter(|one| one.check == Check::ProperName)
            .map(|one| (&one.original, &one.suggestion))
            .collect();
        println!("{name} {found:?}");
        assert!(found.len() <= 5, "{name} {found:?}");
    }
}

#[test]
fn a_few_ordinary_turns_of_speech_do_not_age_the_contemporary_sample() {
    let mut texts = book("sample1.docx");
    for one in [
        "他想解释，她却说不用了。",
        "换句话说，项目黄了。",
        "他劝了半天，她却说算了。",
    ] {
        texts.push(paragraph(one));
    }
    assert_eq!(assess(&texts).standard.book.level, Level::Contemporary);
}

#[test]
fn losing_the_headings_does_not_add_quotation_reports() {
    for name in ["liue-laocan-youji.docx", "wujingzi-rulin-waishi.docx"] {
        let count = |texts: &[Paragraph]| {
            let mut found: Vec<_> = check_with(
                texts,
                &standard(Level::Original),
                &rules(Vec::new()),
                &[],
                &[],
            )
            .candidates
            .iter()
            .filter(|one| one.check == Check::Unpaired)
            .map(|one| {
                let nth = texts.iter().position(|p| p.id == one.at.paragraph).unwrap();
                (
                    nth,
                    one.at.start,
                    one.original.clone(),
                    one.suggestion.clone(),
                )
            })
            .collect();
            found.sort();
            found
        };
        let headed = book(name);
        let flat: Vec<Paragraph> = headed
            .iter()
            .map(|one| Paragraph {
                chapter: None,
                form: Form::Prose,
                ..one.clone()
            })
            .collect();
        let (flat, headed) = (count(&flat), count(&headed));
        if name == "liue-laocan-youji.docx" {
            assert_eq!(flat, headed);
        } else {
            // 没有章的分界，落单的引号可能和隔章多出来的另一半配上，只会少报。
            assert!(
                flat.len() <= headed.len(),
                "{} {}",
                flat.len(),
                headed.len()
            );
        }
    }
}

#[test]
fn the_afterword_alone_is_still_an_old_work() {
    let texts = book("luxun-zhaohua-xishi.docx");
    let from = texts
        .iter()
        .rposition(|one| one.form == Form::Heading && one.text.contains("后记"))
        .expect("有后记");
    let found = assess(&texts[from..]);
    assert_eq!(found.written_year, Some(1927));
    assert_eq!(found.standard.book.level, Level::Original);
}

#[test]
fn a_long_contemporary_book_with_a_few_turns_of_speech_is_not_aged() {
    let sample = book("sample1.docx");
    let mut texts: Vec<Paragraph> = Vec::new();
    while texts
        .iter()
        .map(|one| one.text.chars().count())
        .sum::<usize>()
        < 100_000
    {
        texts.extend(sample.iter().cloned());
    }
    for one in [
        "“那能怎么办？”",
        "“那能一样？”",
        "话说到了年底。",
        "话说那一天。",
        "话说这件事。",
    ] {
        texts.push(paragraph(one));
    }
    let found = assess(&texts);
    assert_ne!(
        found.standard.book.level,
        Level::Original,
        "{:?}",
        found.standard.book.basis
    );
    assert!(
        found
            .standard
            .book
            .allowed
            .iter()
            .all(|one| !one.contains('哪')),
        "{:?}",
        found.standard.book.allowed
    );
}

/// 一章今人加的文字。
fn added(title: &str, body: &[&str]) -> Vec<Paragraph> {
    let chapter = Some(ChapterId::random());
    let mut texts = vec![Paragraph {
        chapter,
        form: Form::Heading,
        ..paragraph(title)
    }];
    texts.extend(body.iter().map(|one| Paragraph {
        chapter,
        ..paragraph(one)
    }));
    texts
}

#[test]
fn a_modern_front_or_back_matter_leaves_the_old_work_as_printed() {
    let old = book("luxun-zhaohua-xishi.docx");
    let note = [
        "《朝花夕拾》收录了十篇回忆散文，文字一律照旧。",
        "二〇二二年三月，写于北京。",
    ];
    for title in [
        "前言",
        "序",
        "代序",
        "编后记",
        "出版后记",
        "重版后记",
        "整理说明",
        "点校说明",
        "附录",
    ] {
        for before in [true, false] {
            let extra = added(title, &note);
            let texts = if before {
                [extra, old.clone()].concat()
            } else {
                [old.clone(), extra].concat()
            };
            let found = assess(&texts);
            assert_eq!(
                (found.standard.book.level, found.written_year),
                (Level::Original, Some(1927)),
                "{title} {before} {:?}",
                found.standard.book.basis
            );
        }
    }
    // 书前书后都有。
    let texts = [
        added("前言", &note),
        old.clone(),
        added("编后记", &["问过编辑吗？问过。", note[1]]),
    ]
    .concat();
    let found = assess(&texts);
    assert_eq!(
        (found.standard.book.level, found.written_year),
        (Level::Original, Some(1927))
    );
    // 书末只多一行日期。
    let mut texts = old.clone();
    texts.push(Paragraph {
        chapter: old.last().unwrap().chapter,
        ..paragraph("（二〇二二年三月。）")
    });
    let found = assess(&texts);
    assert_eq!(
        (found.standard.book.level, found.written_year),
        (Level::Original, Some(1927))
    );
    assert!(
        found
            .standard
            .book
            .basis
            .iter()
            .any(|one| one.says.contains("2022")),
        "两个年份都写进依据"
    );
}

/// 样书里第二章末尾插一段。
fn with_letter(sample: &[Paragraph], letter: &str) -> Vec<Paragraph> {
    let at = sample
        .iter()
        .enumerate()
        .filter(|(_, one)| one.form == Form::Heading)
        .map(|(at, _)| at)
        .nth(2)
        .unwrap_or(sample.len() / 2);
    let mut texts = sample.to_vec();
    texts.insert(
        at,
        Paragraph {
            chapter: sample[at - 1].chapter,
            ..paragraph(letter)
        },
    );
    texts
}

#[test]
fn a_letter_dated_inside_the_contemporary_sample_is_the_storys_day() {
    let sample = book("sample1.docx");
    for letter in ["民国二十六年十月三日，写于汉口。", "（一九三七年十月。）"]
    {
        for times in [1, 12] {
            let mut texts: Vec<Paragraph> = Vec::new();
            for _ in 0..times {
                texts.extend(with_letter(&sample, letter));
            }
            let without_colophon = assess(&texts);
            assert_eq!(
                (
                    without_colophon.standard.book.level,
                    without_colophon.written_year
                ),
                (Level::Contemporary, None),
                "{letter} {times}"
            );
            texts.push(paragraph("二〇二三年五月，写于武汉。"));
            let found = assess(&texts);
            assert_eq!(
                (found.standard.book.level, found.written_year),
                (Level::Contemporary, Some(2023)),
                "{letter} {times} {:?}",
                found.standard.book.basis
            );
        }
    }
}

#[test]
fn three_openings_that_sound_like_a_storyteller_do_not_age_a_long_new_book() {
    let sample = book("sample1.docx");
    for times in [12, 120] {
        let mut texts: Vec<Paragraph> = Vec::new();
        for _ in 0..times {
            texts.extend(sample.iter().cloned());
        }
        for one in [
            "话说公司年会那天，大家都到了。",
            "话说这个项目拖了半年。",
            "话说老周回到家，已经很晚。",
        ] {
            texts.push(paragraph(one));
        }
        let found = assess(&texts);
        assert_eq!(
            found.standard.book.level,
            Level::Contemporary,
            "{times} {:?}",
            found.standard.book.basis
        );
    }
}
