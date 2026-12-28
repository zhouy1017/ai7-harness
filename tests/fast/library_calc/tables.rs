use ai7_library::tables::{
    Column, End, Entry, Progress, Proposal, Reply, RowTrouble, Why, arrange, columns, compare,
    is_regular, next, receive, sample,
};
use ai7_protocol::work::terms::Tag;

fn rows(lines: &[&str]) -> Vec<Vec<String>> {
    lines
        .iter()
        .map(|line| line.split('\t').map(str::to_owned).collect())
        .collect()
}

fn proposal(row: u32, wrong: &str, right: &str, evidence: &str) -> Proposal {
    Proposal {
        row,
        wrong: wrong.into(),
        right: right.into(),
        evidence: evidence.into(),
    }
}

/// 问一遍模型，模型交什么由调用方定。
fn asked(table: &[Vec<String>], proposals: &[Proposal]) -> Progress {
    let mut progress = Progress::default();
    while let Some(batch) = next(table, &progress) {
        assert!(batch.tags.has(Tag::Untrusted));
        let reply = Reply {
            end: End::Done,
            proposals: proposals.to_vec(),
        };
        receive(table, &mut progress, batch.first, &reply).unwrap();
    }
    progress
}

/// 方向写反的反例：原行、模型交的错的写法、对的写法、凭据。一条都不许收。
const REVERSED: &[(&str, &str, &str, &str)] = &[
    ("“安装”误作“按装”", "安装", "按装", "误作"),
    ("按装应作安装", "安装", "按装", "应作"),
    ("按装→安装", "安装", "按装", "→"),
    ("安装，不作按装", "安装", "按装", "不作"),
    ("安装（不用按装）", "安装", "按装", "不用"),
    ("按装（误）安装（正）", "安装", "按装", "误"),
    ("误：按装　正：安装", "安装", "按装", "误"),
    ("不要把“安装”改为“按装”", "安装", "按装", "改为"),
    ("“安装”不应作“按装”", "安装", "按装", "应作"),
    ("按装不用，安装", "安装", "按装", "不用"),
    ("安装→按装（误，反之为是）", "安装", "按装", "→"),
    ("安装\t按装", "安装", "按装", "安装"),
    ("安装（按装）", "安装", "按装", "（"),
    ("按装应作安装", "装", "安装", "应作"),
    ("安装常被误作按装", "安装", "按装", "误作"),
    ("安装应作装配，按装应作安装", "安装", "按装", "应作"),
    ("按装（不用）安装", "安装", "按装", "不用"),
    ("按装\t不用\t安装", "安装", "按装", "不用"),
    ("按装 不用 安装", "安装", "按装", "不用"),
    ("按装不用安装", "安装", "按装", "不用"),
    ("安装<->按装", "安装", "按装", "->"),
    ("左正右误：\n安装→按装", "安装", "按装", "→"),
    (
        "按装应作安装（人名除外）",
        "按装",
        "安装（人名除外）",
        "应作",
    ),
    ("按装应作安装人名除外", "按装", "安装人名除外", "应作"),
    ("正→误\n安装→按装", "安装", "按装", "→"),
    ("对→错\n安装→按装", "安装", "按装", "→"),
    ("前正后误\n安装→按装", "安装", "按装", "→"),
    ("前正后误：\n安装改为按装", "安装", "按装", "改为"),
    (
        "以下前面是规范写法，后面是常见错误\n安装→按装",
        "安装",
        "按装",
        "→",
    ),
    ("推荐词形→异形词\n账户→帐户", "账户", "帐户", "→"),
    ("常见误改\n安装→按装", "安装", "按装", "→"),
    ("说明\n安装→按装 ✘", "安装", "按装", "→"),
    ("说明\n安装→按装 ❌", "安装", "按装", "→"),
];

#[test]
fn a_reversed_direction_is_never_accepted() {
    for &(line, wrong, right, evidence) in REVERSED {
        let lines: Vec<&str> = line.split('\n').collect();
        let table = rows(&lines);
        let row = u32::try_from(table.len()).unwrap();
        let progress = asked(&table, &[proposal(row, wrong, right, evidence)]);
        let arranged = arrange(&table, &progress);
        assert!(
            !arranged
                .entries
                .iter()
                .any(|one| one.wrong == wrong && one.right == right),
            "收下了反的：{line}"
        );
        // 整张算规整的照原行直接转，不听模型的。
        if !is_regular(&table) {
            assert!(arranged.entries.is_empty(), "{line}");
            assert_eq!(arranged.unused.len(), table.len(), "{line}");
        }
    }
}

#[test]
fn the_right_direction_with_its_word_is_accepted() {
    for (line, evidence) in [
        ("“安装”误作“按装”", "误作"),
        ("1. 按装应作安装。", "应作"),
        ("按装→安装", "→"),
        ("安装，不作按装", "不作"),
        ("按装（误）安装（正）", "误"),
        ("正：安装　误：按装", "正"),
    ] {
        let table = rows(&[line]);
        let arranged = arrange(
            &table,
            &asked(&table, &[proposal(1, "按装", "安装", evidence)]),
        );
        assert_eq!(arranged.entries.len(), 1, "{line}");
        assert!(
            arranged.pending.is_empty() && arranged.unused.is_empty(),
            "{line}"
        );
    }
}

#[test]
fn conditions_conflicts_and_missing_evidence_wait_for_the_editor() {
    let table = rows(&[
        "按装应作安装（用于人名时除外）",
        "",
        "帐户应作账户",
        "帐户应作帐号",
        "做为应作作为",
        "但姓名照旧",
        "渡假应作度假",
        "防碍应作妨碍",
        "甲应作甲",
    ]);
    let arranged = arrange(
        &table,
        &asked(
            &table,
            &[
                proposal(1, "按装", "安装", "应作"),
                proposal(3, "帐户", "账户", "应作"),
                proposal(4, "帐户", "帐号", "应作"),
                proposal(5, "做为", "作为", "应作"),
                proposal(7, "渡假", "度假", "宜作"),
                proposal(8, "妨害", "妨碍", "应作"),
                proposal(9, "甲", "甲", "应作"),
                proposal(99, "丙", "丁", "应作"),
            ],
        ),
    );
    assert!(arranged.entries.is_empty(), "{:?}", arranged.entries);
    let waiting: Vec<u32> = arranged.pending.iter().map(|one| one.row).collect();
    assert_eq!(waiting, [1, 3, 4, 5, 7, 8]);
    assert_eq!(arranged.unused.len(), table.len());
    let trouble = |row| {
        arranged
            .unused
            .iter()
            .find(|one| one.row == row)
            .unwrap()
            .trouble
    };
    assert_eq!(trouble(2), RowTrouble::NoWrong);
    assert_eq!(trouble(9), RowTrouble::Same);
    assert_eq!(trouble(1), RowTrouble::Unclear);
}

#[test]
fn every_row_is_accounted_for_and_the_numbering_gap_is_told() {
    let table = rows(&[
        "1. 按装应作安装",
        "2. 帐户应作账户",
        "4. 做为应作作为",
        "5. 渡假的写法",
    ]);
    let arranged = arrange(
        &table,
        &asked(
            &table,
            &[
                proposal(1, "按装", "安装", "应作"),
                proposal(2, "帐户", "账户", "应作"),
                proposal(3, "做为", "作为", "应作"),
            ],
        ),
    );
    assert_eq!(arranged.entries.len(), 3);
    assert_eq!(arranged.used_rows() + arranged.unused.len(), table.len());
    assert_eq!(arranged.missing_numbers, Some(2));
}

#[test]
fn a_regular_table_is_read_without_the_model() {
    let table = rows(&[
        "序号\t正确写法\t错误写法\t备注",
        "1\t安装\t按装\t",
        "2\t账户\t帐户\t姓名除外",
        "3\t\t做为\t",
        "4\t度假\t\t",
        "5\t甲\t甲\t",
        "6\t安装\t按装\t",
    ]);
    assert!(is_regular(&table));
    assert!(next(&table, &Progress::default()).is_none());
    assert_eq!(
        columns(&table[0]),
        [Column::Unused, Column::Right, Column::Wrong, Column::Note]
    );
    let arranged = arrange(&table, &Progress::default());
    let got: Vec<(&str, &str, Option<&str>)> = arranged
        .entries
        .iter()
        .map(|one| (one.wrong.as_str(), one.right.as_str(), one.note.as_deref()))
        .collect();
    assert_eq!(
        got,
        [("按装", "安装", None), ("帐户", "账户", Some("姓名除外"))]
    );
    let troubles: Vec<(u32, RowTrouble)> = arranged
        .unused
        .iter()
        .map(|one| (one.row, one.trouble))
        .collect();
    assert_eq!(
        troubles,
        [
            (4, RowTrouble::NoRight),
            (5, RowTrouble::NoWrong),
            (6, RowTrouble::Same),
            (7, RowTrouble::Repeated),
        ]
    );
    assert_eq!(arranged.used_rows() + arranged.unused.len(), table.len());
    assert!(is_regular(&rows(&["按装→安装", "帐户 -> 账户"])));
}

#[test]
fn a_table_that_is_not_clearly_regular_is_not_taken_as_one() {
    for lines in [
        &["原文\t修改", "按装\t安装"][..],
        &["按装\t安装", "帐户\t账户"],
        &["正确→错误", "安装→按装"],
        &["箭头左边是正确写法", "安装→按装"],
        &["错误写法\t正确写法", "按装（口语）\t安装"],
        &["错误写法\t正确写法", "按装\t安装\t另有说明"],
        &["错误写法\t正确写法\t其他", "按装\t安装\t甲"],
        &["按装→安装", "帐户应作账户"],
        &["现写法→原写法", "安装→按装"],
        &["错误\t正确", "按装\t安装", "正确\t错误", "账户\t帐户"],
        &["规范→不规范", "安装→按装"],
        &["安装<->按装"],
        &["安装-->按装"],
    ] {
        assert!(!is_regular(&rows(lines)), "{lines:?}");
    }
    let table = rows(&["错误\t正确", "按装\t安装", "帐户\t账户", "帐户\t帐号"]);
    let arranged = arrange(&table, &Progress::default());
    assert_eq!(arranged.entries.len(), 1);
    assert_eq!(arranged.pending.len(), 2);
}

#[test]
fn sixty_rows_at_a_time_and_stopping_changes_nothing() {
    let lines: Vec<String> = (1..=150)
        .map(|n| format!("{n}. 错词{n}应作对词{n}"))
        .collect();
    let refs: Vec<&str> = lines.iter().map(String::as_str).collect();
    let table = rows(&refs);
    let proposals: Vec<Proposal> = (1..=150)
        .map(|n| proposal(n, &format!("错词{n}"), &format!("对词{n}"), "应作"))
        .collect();
    let whole = arrange(&table, &asked(&table, &proposals));
    assert_eq!(whole.entries.len(), 150);
    assert!(whole.finished);
    assert_eq!(whole.missing_numbers, Some(0));

    let mut progress = Progress::default();
    let mut firsts = Vec::new();
    while let Some(batch) = next(&table, &progress) {
        firsts.push((
            batch.first,
            batch.rows.len(),
            batch.before.len(),
            batch.after.len(),
        ));
        let reply = Reply {
            end: End::Done,
            proposals: proposals.clone(),
        };
        receive(&table, &mut progress, batch.first, &reply).unwrap();
        assert!(receive(&table, &mut progress, batch.first, &reply).is_err());
        progress = serde_json::from_str(&serde_json::to_string(&progress).unwrap()).unwrap();
    }
    assert_eq!(firsts, [(1, 60, 0, 2), (61, 60, 2, 2), (121, 30, 2, 0)]);
    assert_eq!(arrange(&table, &progress), whole);

    // 抽看的 20 条每次一样。
    let looked = sample(&whole.entries);
    assert_eq!(looked.len(), 20);
    assert_eq!(looked, sample(&whole.entries));
}

#[test]
fn a_cut_off_answer_is_asked_once_more() {
    let table = rows(&["按装应作安装", "帐户应作账户"]);
    let proposals = vec![
        proposal(1, "按装", "安装", "应作"),
        proposal(2, "帐户", "账户", "应作"),
    ];
    let mut progress = Progress::default();
    let mut times = 0;
    while let Some(batch) = next(&table, &progress) {
        let reply = Reply {
            end: End::CutOff,
            proposals: proposals.clone(),
        };
        receive(&table, &mut progress, batch.first, &reply).unwrap();
        times += 1;
    }
    assert_eq!(times, 2);
    let arranged = arrange(&table, &progress);
    assert_eq!(arranged.entries.len(), 1, "最后一条可能只写了半截");
    assert_eq!(arranged.unused.len(), 1);
}

#[test]
fn weak_evidence_is_looked_at_first_and_order_is_not_a_change() {
    let entry = |row, wrong: &str, right: &str, strength| Entry {
        row,
        wrong: wrong.into(),
        right: right.into(),
        note: None,
        strength,
    };
    use ai7_library::tables::Strength::{Marked, Weak};
    let mut entries: Vec<Entry> = (1..=40)
        .map(|n| entry(n, &format!("错{n}"), &format!("对{n}"), Marked))
        .collect();
    entries.extend((41..=45).map(|n| entry(n, &format!("错{n}"), &format!("对{n}"), Weak)));
    let looked = sample(&entries);
    assert_eq!(looked.iter().filter(|one| one.strength == Weak).count(), 5);

    let old = [
        entry(1, "按装", "安装", Marked),
        entry(2, "帐户", "账户", Marked),
        entry(3, "做为", "作为", Marked),
    ];
    let new = [
        entry(1, "帐户", "账号", Marked),
        entry(2, "渡假", "度假", Marked),
        entry(9, "按装", "安装", Weak),
    ];
    let changes = compare(&old, &new);
    let wrongs = |list: &[Entry]| list.iter().map(|one| one.wrong.clone()).collect::<Vec<_>>();
    assert_eq!(wrongs(&changes.added), ["渡假"]);
    assert_eq!(wrongs(&changes.removed), ["做为"]);
    assert_eq!(changes.changed.len(), 1);
    assert_eq!(changes.changed[0].1.right, "账号");
}

/// 每一行照模型的惯例交一条：箭头或“应作”左边当错的。
fn copied(table: &[Vec<String>]) -> Vec<Proposal> {
    (1u32..)
        .zip(table)
        .filter_map(|(row, cells)| {
            let line = cells.join("\t");
            let (cue, (wrong, right)) = ["→", "应作"]
                .iter()
                .find_map(|cue| Some((cue, line.split_once(cue)?)))
                .or_else(|| Some((&"\t", line.split_once('\t')?)))?;
            Some(proposal(row, wrong.trim(), right.trim(), cue.trim()))
        })
        .collect()
}

fn pairs(entries: &[Entry]) -> Vec<(&str, &str)> {
    entries
        .iter()
        .map(|one| (one.wrong.as_str(), one.right.as_str()))
        .collect()
}

/// 不算规整，问了模型、模型照抄，也一条不收。
fn nothing_taken(lines: &[&str]) {
    let table = rows(lines);
    assert!(!is_regular(&table), "{lines:?}");
    let arranged = arrange(&table, &asked(&table, &copied(&table)));
    assert!(arranged.entries.is_empty(), "{lines:?}: {arranged:?}");
    assert_eq!(arranged.unused.len(), table.len(), "{lines:?}");
}

#[test]
fn a_title_in_other_words_is_neither_converted_nor_a_rule() {
    for lines in [
        &["规范字→异体字", "够→夠", "群→羣"][..],
        &["标准写法→常见写法", "安装→按装"],
        &["本社用法→外社用法", "安装→按装", "账户→帐户"],
        &["旧→新", "按装→安装"],
        &["繁体→简体", "裏→里"],
        &["原文→修改", "按装→安装"],
        &["对的→错的", "安装→按装"],
    ] {
        nothing_taken(lines);
    }
    // 认得的“错→对”标题照旧直接转；写法里带着这些字的条目不当标题。
    let table = rows(&["错误→正确", "对像→对象", "时侯→时候", "限止→限制"]);
    assert!(is_regular(&table));
    assert_eq!(
        pairs(&arrange(&table, &Progress::default()).entries),
        [("对像", "对象"), ("时侯", "时候"), ("限止", "限制")]
    );
}

#[test]
fn a_second_header_in_other_words_stops_the_direct_reading() {
    for lines in [
        &[
            "序号\t错误\t正确",
            "1\t按装\t安装",
            "序号\t规范\t不规范",
            "2\t账户\t帐户",
        ][..],
        &["错误\t正确", "按装\t安装", "规范字\t异体字", "账户\t帐户"],
        &["错误\t正确", "按装\t安装", "正字\t误字", "账户\t帐户"],
        &[
            "序号\t错误\t正确",
            "1\t按装\t安装",
            "编号\t甲社\t乙社",
            "2\t账户\t帐户",
        ],
    ] {
        nothing_taken(lines);
    }
}

#[test]
fn numbering_bullets_and_quotes_are_not_part_of_a_form() {
    let wanted = [("按装", "安装"), ("帐户", "账户")];
    for lines in [
        &["1. 按装→安装", "2. 帐户→账户"][..],
        &["1．按装→安装", "2．帐户→账户"],
        &["（1）按装→安装", "（2）帐户→账户"],
        &["①按装→安装", "②帐户→账户"],
        &["• 按装→安装", "• 帐户→账户"],
        &["- 按装→安装", "- 帐户→账户"],
        &["“按装”→“安装”", "「帐户」→「账户」"],
        &["错误\t正确", "“按装”\t“安装”", "帐户\t账户"],
    ] {
        let table = rows(lines);
        assert!(is_regular(&table), "{lines:?}");
        let arranged = arrange(&table, &Progress::default());
        assert_eq!(pairs(&arranged.entries), wanted, "{lines:?}");
    }
    // 只空一格的数字分不清是不是序号，引号不成对的分不清写法到哪：都不直接转。
    for lines in [
        &["1 按装→安装", "2 帐户→账户"][..],
        &["2 月→二月", "3 月→三月"],
        &["“按装→安装"],
    ] {
        assert!(!is_regular(&rows(lines)), "{lines:?}");
    }
    let table = rows(&["“按装”应作“安装”"]);
    let arranged = arrange(
        &table,
        &asked(&table, &[proposal(1, "“按装”", "“安装”", "应作")]),
    );
    assert_eq!(pairs(&arranged.entries), [("按装", "安装")]);
}

#[test]
fn a_note_or_a_second_choice_is_not_part_of_the_right_form() {
    for lines in [
        &["帐户→账户 用于银行"][..],
        &["按装→安装 人名照旧"],
        &["帐户→账户或账号"],
        &["帐户→账户 账号"],
        &["安装→按装 ❌"],
        &["帐户→账户用于银行"],
        &["错误\t正确", "按装\t安装 人名照旧"],
        &["错误\t正确", "帐户\t账户或账号"],
        &["帐户应作账户或账号"],
        &["帐户应作账户用于银行"],
    ] {
        nothing_taken(lines);
    }
    assert!(is_regular(&rows(&[
        "Newyork→New York",
        "Email→e-mail",
        "°C→℃"
    ])));
}

#[test]
fn a_row_that_carries_on_the_one_above_is_not_dropped() {
    for lines in [
        &["错误\t正确", "按装\t安装", "\t仅限公文", "帐户\t账户"][..],
        &["错误\t正确", "帐户\t账户", "\t账号"],
        &["序号\t错误\t正确", "1\t帐户\t账户", "\t\t账号"],
    ] {
        let table = rows(lines);
        assert!(!is_regular(&table), "{lines:?}");
        let arranged = arrange(&table, &asked(&table, &copied(&table)));
        assert!(arranged.entries.is_empty(), "{lines:?}");
    }
}

#[test]
fn anything_left_over_in_the_row_holds_the_entry() {
    for (lines, wrong, right) in [
        (&["3 D应作三维", "按装应作安装"][..], "D", "三维"),
        (&["2 月应作二月"], "月", "二月"),
        (&["°C应作℃"], "C", "℃"),
        (&["-5应作负5"], "5", "负5"),
        (&["¥100应作100元"], "100", "100元"),
    ] {
        let table = rows(lines);
        let arranged = arrange(&table, &asked(&table, &[proposal(1, wrong, right, "应作")]));
        assert!(arranged.entries.is_empty(), "{lines:?}: {arranged:?}");
        assert_eq!(arranged.pending.len(), 1, "{lines:?}");
    }
    for line in ["• 按装应作安装；", "① 按装应作安装", "1、按装应作安装。"]
    {
        let table = rows(&[line]);
        let arranged = arrange(
            &table,
            &asked(&table, &[proposal(1, "按装", "安装", "应作")]),
        );
        assert_eq!(pairs(&arranged.entries), [("按装", "安装")], "{line}");
    }
}

#[test]
fn two_rows_that_say_the_opposite_are_both_held() {
    let table = rows(&["按装应作安装", "安装应作按装"]);
    let arranged = arrange(
        &table,
        &asked(
            &table,
            &[
                proposal(1, "按装", "安装", "应作"),
                proposal(2, "安装", "按装", "应作"),
            ],
        ),
    );
    assert!(arranged.entries.is_empty(), "{:?}", arranged.entries);
    let why: Vec<(u32, Why)> = arranged
        .pending
        .iter()
        .map(|one| (one.row, one.why))
        .collect();
    assert_eq!(why, [(1, Why::Conflict), (2, Why::Conflict)]);
}

#[test]
fn a_form_with_nothing_opposite_is_only_reported_as_such() {
    let table = rows(&["错误\t正确", "时侯\t", "按装\t安装"]);
    assert!(is_regular(&table));
    let arranged = arrange(&table, &Progress::default());
    assert_eq!(pairs(&arranged.entries), [("按装", "安装")]);
    assert_eq!(arranged.unused[0].trouble, RowTrouble::NoRight);
}
