//! ADR 0033 的四张样例：模型写一份计划，得到的工单和回单同协议里存的那一份逐字段一样。

use std::path::PathBuf;

use ai7_agent::planner::{Counts, Dispatch, Facts, Slip, slip};
use ai7_protocol::work::{
    order::{Ending, Gap, GapWhy, Receipt, WorkKind},
    samples::Sample,
    status::TaskState,
};
use ai7_skills::core::{Library, check_recipe, load};

use super::*;
use crate::skills::Signatures;

/// 样例那几部稿件：段号和长短照样例里写到的来，没有写到的都是 30 个字。
fn sample_layout() -> Layout {
    Layout::new((0x10..=0x4f).map(|number| Block {
        paragraph: id(number),
        len: match number {
            0x1f => 42,
            0x3f => 27,
            0x4f => 18,
            _ => 30,
        },
        chapter: Some((number - 0x10) / 16 + 1),
    }))
}

/// 搭出这张样例的场面：片段是它的步骤，范围是它的范围，授权和标准也是它的。
fn room(sample: &Sample, scope: &str) -> Room {
    let order = &sample.order;
    let manuscript = match order.target {
        Target::Manuscript { manuscript } => manuscript,
        _ => id(0xb1),
    };
    let asked: Vec<_> = order.asked.as_deref().into_iter().collect();
    Room {
        grant: order.grant.clone(),
        standard: order.work.standard().cloned(),
        fragments: vec![Fragment {
            id: "sample".into(),
            about: "样例的做法".into(),
            work: order.work.kind(),
            channel: order.channel,
            document: order.document,
            steps: order.steps.clone(),
        }],
        places: vec![Place {
            id: scope.into(),
            book: *order.grant.scope.0.first().unwrap(),
            manuscript,
            target: order.target,
            spans: order.spans.clone(),
        }],
        layout: sample_layout(),
        ..Room::new(&asked)
    }
}

/// 照样例的 `why` 当总管那句话，排出它那一张。
fn planned(sample: &Sample, room: &Room, orders: Value) -> Plan {
    let reply = json!({"intent": sample.order.why, "orders": orders}).to_string();
    let desk = Desk {
        task: sample.order.task,
        ..room.desk()
    };
    match check(&reply, 0, &desk) {
        Outcome::Planned(plan) => *plan,
        other => panic!("应当合格：{other:#?}"),
    }
}

/// 从头做到尾，全核过。
fn all_done(order: &WorkOrder, counts: Counts) -> Facts {
    let said = order.steps.iter().flat_map(|step| &step.instructions);
    Facts {
        state: TaskState::Done,
        why: None,
        step: None,
        gaps: vec![],
        checked: order.spans.clone(),
        counts: Some(counts),
        products: vec![],
        instructions: said.cloned().collect(),
        open: vec![],
        notes: vec![],
    }
}

#[track_caller]
fn receipt(order: &WorkOrder, facts: &Facts) -> Receipt {
    let Slip { receipt, .. } = slip(order, facts, &sample_layout()).unwrap();
    receipt
}

/// 正常：通读完再细查第三章，补的是“还没有细查过”。
#[test]
fn normal() {
    let sample = sample("normal");
    let mut room = room(&sample, "ch3");
    room.say("通读一遍，再细查第三章。");
    room.wonder(1, &sample.order.spans, None);
    room.questions[0].text = sample.order.why.clone();
    let read = Fragment {
        id: "read".into(),
        work: WorkKind::DeepRead,
        ..room.fragments[0].clone()
    };
    room.fragments.push(read);
    let plan = planned(
        &sample,
        &room,
        json!([
            order("read-1", "read", "ch3", "E1"),
            after("check-3", "sample", "ch3", "Q1", &["read-1"]),
        ]),
    );
    let check = named(&plan, "check-3");
    assert_eq!(check.order, sample.order);
    assert_eq!(check.stopped, None);
    assert_eq!(check.dispatch, Dispatch::EachWindow);

    let counts = Counts {
        found: 2,
        ..Counts::default()
    };
    let facts = all_done(&check.order, counts);
    assert_eq!(receipt(&check.order, &facts), sample.receipt);
}

/// 越权、缺工具：开工以前就查出来，回执只有缺口，一条发现也不列，一次也没有发。
#[test]
fn out_of_bounds_and_tool_missing() {
    for (name, fragment) in [("out_of_bounds", "era"), ("tool_missing", "ask")] {
        let sample = sample(name);
        let mut room = room(&sample, "book");
        room.fragments[0].id = fragment.into();
        room.can.clear();
        let key = &sample.order.key.0;
        let plan = planned(&sample, &room, json!([order(key, fragment, "book", "E1")]));
        let one = named(&plan, key);
        assert_eq!(one.order, sample.order, "{name}");
        assert_eq!(one.stopped.as_ref(), Some(&sample.receipt), "{name}");
        assert!(matches!(sample.receipt.ending, Ending::Interrupted { .. }));

        // 收尾时照库里存的缺口再算一遍，得的是同一张。
        let gaps = sample.receipt.ending.gaps().to_vec();
        let facts = Facts {
            state: TaskState::Interrupted,
            why: gaps.first().map(|gap| gap.why.clone()),
            step: gaps[0].step.clone(),
            gaps,
            checked: vec![],
            instructions: vec![],
            ..all_done(&one.order, Counts::default())
        };
        assert_eq!(receipt(&one.order, &facts), sample.receipt, "{name}");
    }
}

/// 空来源：三条都收下，没有依据的那一条另外数出来。
#[test]
fn no_source() {
    let sample = sample("no_source");
    let room = room(&sample, "book");
    let plan = planned(
        &sample,
        &room,
        json!([order("era-words", "sample", "book", "E1")]),
    );
    let one = named(&plan, "era-words");
    assert_eq!(one.order, sample.order);
    let counts = Counts {
        found: 3,
        unsourced: 1,
        ..Counts::default()
    };
    let facts = Facts {
        products: sample.receipt.products[1..].to_vec(),
        ..all_done(&one.order, counts)
    };
    assert_eq!(receipt(&one.order, &facts), sample.receipt);
}

/// 用内置技能搭一张配方，校验过再做成片段。`{…}` 里是技能的名字。
fn recipe(work: &str, steps: &str) -> Fragment {
    let assets = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../assets/skills");
    let mut skills = Library::default();
    let mut steps = steps.to_owned();
    for one in load(&assets, &Signatures).unwrap().skills {
        let pinned = format!("skill={}@{}", one.id(), one.version());
        steps = steps.replace(&format!("{{{}}}", one.id()), &pinned);
        skills.add(one);
    }
    let text = format!("---\nformat: 1\nid: r-1\nname: 起手式\nwork: {work}\n---\n{steps}\n");
    let recipe = check_recipe("r.md", &text, &skills, &Signatures).unwrap();
    let judge = |op| model("", op, "判一批").instructions;
    Fragment::of(
        &recipe,
        &skills,
        Channel::Internal,
        None,
        |_| 7,
        |op| match op {
            Operator::LlmJudgeBatch => judge(op),
            _ => vec![],
        },
    )
    .unwrap()
}

/// 内置技能搭的配方，做成片段就能排进计划；技能的全文跟着工单走。
#[test]
fn a_real_recipe_becomes_an_order() {
    let close = recipe(
        "CloseCheck",
        "step: text | fetch.paragraphs
step: rules | fetch.rules | takes=text
step: find | llm.map_windows | takes=text,rules | {mechanical.typos}
step: sure | llm.judge_batch | takes=find,text
step: rank | check.risk_rank | takes=sure
step: save | emit.marks | takes=rank",
    );
    let mut room = Room::new(&["细查第一章。"]);
    room.fragments = vec![close.clone()];
    let plan = room.plan(json!([order("check-1", "r-1", "ch1", "E1")]));
    let one = named(&plan, "check-1");
    assert_eq!(one.stopped, None);
    assert_eq!(one.order.steps, close.steps);
    let find = &one.order.steps[2].instructions;
    assert_eq!((find.len(), find[0].version), (1, 7));
    assert!(find[0].text.contains("不适用的情形"));
    // 没有锁技能、又要调模型的，用调用方给的固定说明；不调模型的没有说明。
    assert_eq!(one.order.steps[3].instructions[0].name, "判一批");
    assert_eq!(one.order.steps[4].instructions, []);
}

/// 配方写了要多轮取材料，锁的技能没有写：现在没有这样能力的，照样开不了工。
#[test]
fn what_the_recipe_needs_is_not_lost() {
    let check = recipe(
        "CloseCheck\nneeds: ToolLoop",
        "step: text | fetch.paragraphs
step: rules | fetch.rules | takes=text
step: find | llm.map_windows | takes=text,rules | {mechanical.typos}
step: rank | check.risk_rank | takes=find
step: save | emit.marks | takes=rank",
    );
    let mut room = Room::new(&["细查第一章。"]);
    room.fragments = vec![check];
    let orders = json!([order("check-1", "r-1", "ch1", "E1")]);
    assert_eq!(named(&room.plan(orders.clone()), "check-1").stopped, None);
    room.can.clear();
    let plan = room.plan(orders);
    let stopped = named(&plan, "check-1").stopped.as_ref().unwrap();
    let need = Need::ToolLoop;
    let why: Vec<_> = stopped.ending.gaps().iter().map(|gap| &gap.why).collect();
    assert_eq!(why, [&GapWhy::ToolMissing { need }]);
}

/// 协议里的缺口原因，状态卡都有一句中文；只有“没有做到”，没有“没有问题”。
#[test]
fn every_gap_is_said_as_not_done() {
    let mut room = Room::new(&["细查第一章。"]);
    let gap = |why| ai7_agent::planner::OpenGap {
        order: OrderKey("check-1".into()),
        gap: Gap {
            step: None,
            spans: vec![],
            why,
        },
    };
    room.gaps = GapWhy::every().into_iter().map(gap).collect();
    let page = cards::page(&room);
    let lines = page.lines().filter(|line| line.starts_with('G'));
    let said: BTreeSet<_> = lines
        .map(|line| line.split_once("check-1，").unwrap().1)
        .collect();
    assert_eq!(said.len(), room.gaps.len(), "每一种说法都不同");
    for one in said {
        assert!(!one.contains("没有发现") && !one.contains("没有问题"));
        assert!(!one.is_ascii(), "{one}");
    }
}
