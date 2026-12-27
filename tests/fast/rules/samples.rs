//! 公开样书：标准在动手检查以前定得对，旧作不按今天的尺子报。

use std::collections::BTreeMap;

use ai7_rules::{Check, assess, tables};

use super::*;

#[test]
fn the_old_works_are_kept_as_printed() {
    for name in OLD_BOOKS {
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
fn the_contemporary_sample_stays_quiet_even_by_todays_rules() {
    let texts = book("sample1.docx");
    let report = check_with(
        &texts,
        &standard(Level::Contemporary),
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
