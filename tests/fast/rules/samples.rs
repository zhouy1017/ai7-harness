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
