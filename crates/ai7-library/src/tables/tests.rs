use super::*;

fn one(line: &str, wrong: &str, right: &str, evidence: &str) -> Option<Strength> {
    direction::find(line, wrong, right, evidence).map(|found| found.strength)
}

#[test]
fn every_cue_points_one_way_only() {
    let mut lines: Vec<(String, &str)> = Vec::new();
    for cue in tuning::FORWARD {
        lines.push((format!("“按装”{cue}“安装”"), cue));
    }
    for cue in tuning::REVERSE {
        lines.push((format!("“安装”，{cue}“按装”"), cue));
    }
    lines.push(("按装× 安装√".to_owned(), "×"));
    lines.push(("安装（√），按装（×）".to_owned(), "×"));
    lines.push(("错：按装；对：安装".to_owned(), "错"));
    for (line, evidence) in &lines {
        assert!(one(line, "按装", "安装", evidence).is_some(), "{line}");
        assert!(
            one(line, "安装", "按装", evidence).is_none(),
            "反过来也收了：{line}"
        );
    }
}

#[test]
fn a_form_glued_to_other_words_is_not_that_form() {
    for (line, wrong, right) in [
        ("按装应作安装", "装", "安装"),
        ("按装应作安装", "按装", "安"),
        ("他按装应作安装", "按装", "安装"),
        ("安装不作按装的写法", "按装", "安装"),
    ] {
        assert_eq!(one(line, wrong, right, "作"), None, "{line}");
    }
    assert_eq!(one("按装不用，安装", "安装", "按装", "不用"), None);
    assert_eq!(one("按装应作安装", "按装", "安装", "→"), None);
    assert_eq!(one("按装应作安装", "按装", "安装", ""), None);
}

fn rows(lines: &[&str]) -> Vec<Vec<String>> {
    lines
        .iter()
        .map(|line| line.split('\t').map(str::to_owned).collect())
        .collect()
}

#[test]
fn a_condition_on_the_next_line_holds_the_entry() {
    for second in ["（人名除外）", "　用于机器时", "仅限公文", "注：口语可用"]
    {
        let table = rows(&["按装应作安装", second]);
        let proposals = BTreeSet::from([Proposal {
            row: 1,
            wrong: "按装".into(),
            right: "安装".into(),
            evidence: "应作".into(),
        }]);
        let progress = Progress {
            batches: vec![Asked {
                attempts: 1,
                done: true,
                proposals,
            }],
        };
        let arranged = arrange(&table, &progress);
        assert!(arranged.entries.is_empty(), "{second}");
        assert_eq!(arranged.pending[0].why, Why::MoreSaid, "{second}");
        assert_eq!(arranged.unused.len(), 2);
    }
}

#[test]
fn the_row_trouble_names_match() {
    let names = serde_json::to_string(&(
        RowTrouble::NoRight,
        RowTrouble::NoWrong,
        Column::Unused,
        Column::Unsure,
    ));
    assert_eq!(
        names.unwrap(),
        r#"["no_right","no_wrong","unused","unsure"]"#
    );
}

#[test]
fn quantities_are_not_list_markers() {
    let table = rows(&["2 月→二月", "3 日→三日"]);
    let mut progress = Progress::default();
    let proposals = [(1, "月", "二月"), (2, "日", "三日")].map(|(row, wrong, right)| Proposal {
        row,
        wrong: wrong.into(),
        right: right.into(),
        evidence: "→".into(),
    });
    let reply = Reply {
        end: End::Done,
        proposals: proposals.into(),
    };
    let round = receive(&table, &mut progress, 1, &reply).unwrap();
    assert!(round.accepted.is_empty());
    assert_eq!(round.pending.len(), 2);
}

#[test]
fn alternatives_are_not_a_single_form() {
    assert!(!is_regular(&rows(&["grey→gray or grey"])));
    assert!(!regular::usable("grey", "gray OR grey"));
    assert!(regular::usable("Oregon", "Portland OR"));
}

#[test]
fn the_number_column_cannot_hide_a_condition() {
    assert!(!is_regular(&rows(&[
        "序号\t错误\t正确",
        "1（人名除外）\t按装\t安装"
    ])));
}

#[test]
fn gaps_can_exceed_the_number_of_rows() {
    for table in [
        rows(&["1. 按装→安装", "10. 帐户→账户"]),
        rows(&["序号\t错误\t正确", "1\t按装\t安装", "10\t帐户\t账户"]),
        rows(&["错误\t正确\t序号", "按装\t安装\t1", "帐户\t账户\t10"]),
    ] {
        assert_eq!(
            arrange(&table, &Progress::default()).missing_numbers,
            Some(8)
        );
    }
}

#[test]
fn years_in_the_wrong_column_are_not_numbering() {
    let table = rows(&["错误\t正确", "1980\t1981", "1990\t1991"]);
    assert_eq!(arrange(&table, &Progress::default()).missing_numbers, None);
}
