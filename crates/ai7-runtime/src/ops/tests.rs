use std::collections::HashMap;

use ai7_protocol::work::{
    order::{Ending, GapWhy, WorkKind, WorkOrder},
    samples::{SAMPLES, sample},
    terms::{Artifact, Mount, Operator},
};

use super::*;

const DESIGN: &str = include_str!("../../../../docs/0.9/operators-and-recipes.md");

/// 设计第 3.4 节目录表的一行，去掉反引号和空格。
struct Row {
    op: String,
    takes: String,
    gives: String,
    mounts: String,
}

fn rows() -> Vec<Row> {
    let (_, section) = DESIGN.split_once("### 3.4").unwrap();
    let table = section.lines().skip_while(|line| !line.starts_with('|'));
    table
        .take_while(|line| line.starts_with('|'))
        .skip(2)
        .map(|line| {
            let cells: Vec<_> = line.trim_matches('|').split('|').map(str::trim).collect();
            assert_eq!(cells.len(), 9, "目录表的列变了：{line}");
            let plain = |cell: &str| cell.replace(['`', ' '], "");
            Row {
                op: plain(cells[1]),
                takes: without_notes(&plain(cells[3])),
                gives: without_notes(&plain(cells[4])),
                mounts: cells[7].to_owned(),
            }
        })
        .collect()
}

/// 去掉只作说明的括号，如“含句号编号”。括号里点到了材料的是约定，留着。
fn without_notes(cell: &str) -> String {
    let mut kept = String::new();
    let mut rest = cell;
    while let Some((before, after)) = rest.split_once('（') {
        let (note, after) = after.split_once('）').expect("括号没有收尾");
        kept += before;
        if Artifact::ALL.iter().any(|one| note.contains(&named(*one))) {
            kept += &format!("（{note}）");
        }
        rest = after;
    }
    kept + rest
}

fn named(artifact: Artifact) -> String {
    format!("{artifact:?}")
}

fn number(mount: Mount) -> usize {
    1 + Mount::ALL.iter().position(|one| *one == mount).unwrap()
}

fn say_take(take: Take) -> String {
    match take {
        Take::Of(kinds) => {
            let kinds: Vec<_> = kinds.iter().copied().map(named).collect();
            kinds.join("/")
        }
        Take::Anything => "任何材料".into(),
        Take::Located => "带para_id材料".into(),
        Take::Undecided => "待判条目".into(),
        Take::ExactText => "ManuscriptExact原文".into(),
        Take::StepOutput => "目标步产出".into(),
        Take::AsSkillSays => "按技能io声明".into(),
    }
}

fn say_give(give: Give) -> String {
    match give {
        Give::A(kind) => named(kind),
        Give::Same => "同类型".into(),
        Give::AsSkillSays => "按技能io声明".into(),
        Give::LastOfBranch => "分支最后产出".into(),
    }
}

/// 照设计的写法把一格说出来：平常的排在前面，分情形的跟在后面。
fn say<T: Copy>(ports: &[(When, T)], one: impl Fn(T) -> String, also: &str) -> (String, String) {
    let mut plain = Vec::new();
    let mut cases = Vec::new();
    for (when, what) in ports {
        let what = one(*what);
        match when {
            When::Always => plain.push(what),
            When::Optional => plain.push(format!("可选{what}")),
            When::In(mount) => cases.push(format!("M{}{also}{what}", number(*mount))),
            When::ItemizedReport => cases.push(format!("条目式专项报告直接收{what}")),
        }
    }
    (plain.join("、"), cases.join("；"))
}

/// 26 行，一行不差地和设计比：收什么、交什么、能用在哪里、焊没焊死。
#[test]
fn every_operator_is_the_one_in_the_design() {
    let rows = rows();
    let written: Vec<_> = rows.iter().map(|row| row.op.as_str()).collect();
    assert_eq!(Operator::ALL.map(Operator::name).as_slice(), written);
    assert_eq!(rows.len(), 26);

    for (op, row) in Operator::ALL.into_iter().zip(&rows) {
        let ours = signature(op);
        let name = op.name();

        let (plain, cases) = say(ours.takes, say_take, "另收");
        let takes = match (plain.is_empty(), cases.is_empty()) {
            (true, true) => "—".to_owned(),
            (_, true) => plain,
            (_, false) => format!("{plain}（{cases}）"),
        };
        assert_eq!(takes, row.takes.replace('+', "、"), "{name} 收的");

        let (plain, cases) = say(ours.gives, say_give, "另出");
        let gives = match (plain.is_empty(), cases.is_empty()) {
            (true, true) => "—".to_owned(),
            (_, true) => plain,
            (_, false) => format!("{plain}；{cases}"),
        };
        let written = row
            .gives
            .replace('+', "、")
            .replace("与目标同类型", "同类型");
        assert_eq!(gives, written, "{name} 交的");

        assert_eq!(
            (ours.mounts.to_vec(), ours.scan_only, ours.place),
            mounts(&row.mounts),
            "{name} 能用在哪里"
        );
    }
}

/// 读“可用挂载点”那一格：挂载点、在 M1 是不是只给专项、焊在哪一头。
fn mounts(cell: &str) -> (Vec<Mount>, bool, Place) {
    let (mut scan_only, mut place) = (false, Place::Free);
    let mut plain = String::new();
    let mut rest = cell;
    while let Some((before, after)) = rest.split_once('（') {
        let (note, after) = after.split_once('）').expect("括号没有收尾");
        match note {
            "头部焊死" => place = Place::Head,
            "尾部焊死" => place = Place::Tail,
            "限专项" => {
                assert!(before.trim_end().ends_with("M1"), "只有 M1 分专项：{cell}");
                scan_only = true;
            }
            other => panic!("挂载点一格多了认不得的说法：{other}"),
        }
        plain += before;
        rest = after;
    }
    plain += rest;
    if plain.trim() == "全部" {
        return (Mount::ALL.to_vec(), scan_only, place);
    }
    let at = |code: &str| -> usize { code.strip_prefix('M').unwrap().parse().unwrap() };
    let listed = plain.split_whitespace().flat_map(|one| {
        let (first, last) = one.split_once('–').unwrap_or((one, one));
        at(first)..=at(last)
    });
    let listed = listed.map(|number| Mount::ALL[number - 1]).collect();
    (listed, scan_only, place)
}

/// 单轮专项和细查同在 M1，能写的不一样：专项能交条目式报告，谁都不能写档案。
#[test]
fn a_scan_and_a_close_check_do_not_write_the_same_things() {
    let allowed = |op, work| signature(op).allows(work);
    assert!(allowed(Operator::EmitDocument, WorkKind::Scan));
    assert!(!allowed(Operator::EmitDocument, WorkKind::CloseCheck));
    assert!(!allowed(Operator::EmitArchive, WorkKind::Scan));
    assert!(!allowed(Operator::EmitArchive, WorkKind::CloseCheck));
    assert!(allowed(Operator::EmitArchive, WorkKind::DeepRead));
    // 提问没有写任何东西的权限。
    for op in Operator::ALL {
        if op.name().starts_with("emit.") {
            assert!(!allowed(op, WorkKind::Ask), "{}", op.name());
        }
    }
}

/// 一步收到的材料，类型配不配得上签名。技能自己声明的那几种配什么都行。
fn fits(order: &WorkOrder) -> Result<(), String> {
    let mut made: HashMap<&str, Vec<Option<Artifact>>> = HashMap::new();
    for step in &order.steps {
        let ours = signature(step.op);
        let fit = |take: Take, kinds: &[Option<Artifact>]| match take {
            Take::Of(wanted) => kinds
                .iter()
                .any(|kind| kind.is_none_or(|kind| wanted.contains(&kind))),
            _ => true,
        };
        let from = |id: &String| made[id.as_str()].as_slice();
        let got = |take: Take| step.takes.iter().any(|id| fit(take, from(id)));
        let mut takes = ours.takes.iter();
        let itemized = takes.any(|(when, take)| *when == When::ItemizedReport && got(*take));
        for (when, take) in ours.takes {
            if *when == When::Always && !itemized && !got(*take) {
                return Err(format!("{} 少收了 {take:?}", step.id));
            }
        }
        for id in &step.takes {
            if !ours.takes.iter().any(|(_, take)| fit(*take, from(id))) {
                return Err(format!("{} 用不上 {id}", step.id));
            }
        }
        let mut gives = Vec::new();
        for (when, give) in ours.gives {
            match (when, give) {
                (When::In(mount), _) if *mount != order.work.kind().mount() => {}
                (_, Give::A(kind)) => gives.push(Some(*kind)),
                (_, Give::Same) => gives.extend(step.takes.iter().flat_map(from)),
                (_, Give::AsSkillSays | Give::LastOfBranch) => gives.push(None),
            }
        }
        made.insert(&step.id, gives);
    }
    Ok(())
}

/// 样例工单照签名都排得通；只有越权那一张多用了一个算子，回执指的正是它。
#[test]
fn the_sample_orders_keep_to_the_signatures() {
    for (name, _) in SAMPLES {
        let one = sample(name);
        let work = one.order.work.kind();
        assert_eq!(fits(&one.order), Ok(()), "{name}");
        let mut beyond = Vec::new();
        for step in &one.order.steps {
            let ours = signature(step.op);
            assert_eq!(ours.place, Place::Free, "{name}：焊死在头尾的由程序补");
            if !ours.allows(work) {
                beyond.push((step.id.clone(), GapWhy::OpNotAllowed { op: step.op }));
            }
        }
        let told: Vec<_> = match &one.receipt.ending {
            Ending::Interrupted { gaps } => gaps
                .iter()
                .filter(|gap| matches!(gap.why, GapWhy::OpNotAllowed { .. }))
                .map(|gap| (gap.step.clone().unwrap(), gap.why.clone()))
                .collect(),
            _ => vec![],
        };
        assert_eq!(beyond, told, "{name}");
        assert_eq!(beyond.len(), usize::from(name == "out_of_bounds"));
    }
}
