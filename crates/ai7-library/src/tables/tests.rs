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
