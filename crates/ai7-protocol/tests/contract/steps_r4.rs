//! 第四阶段的契约守得住的几件事：每一种操作都问得到，花钱、外发的说清发什么、发给谁，分数是十分之一分，
//! 多带的字段不悄悄丢掉，停下的归对了类，说的下一步真有用。

use std::collections::BTreeSet;

use ai7_protocol::{
    error::{ErrorKind, NextStep, ServiceError, TaskRefused},
    message::{Area, Call},
    ops::{ActOp, ReadOp, WriteOp, tasks::TaskPreview},
    work::{
        order::{GapWhy, WorkKind},
        status::Pause,
    },
    write::interrupted_act,
};
use serde_json::{Value, json};
use ts_rs::{Config, TS};

use crate::{calls_r4, read_replies, replies};

fn answers(name: &str) -> Vec<(&'static str, Value)> {
    let all = read_replies().into_iter();
    all.map(|(which, one)| (which, serde_json::to_value(one).unwrap()))
        .filter(|(_, one)| one["name"] == name)
        .map(|(which, one)| (which, one["value"].clone()))
        .collect()
}

fn all_calls() -> impl Iterator<Item = (&'static str, Call)> {
    replies::calls().into_iter().chain(calls_r4::calls())
}

/// 协议里登记了、样例里没有问过的：前端、服务两边都没有人会发现它没有接上。
#[test]
fn every_operation_is_asked_at_least_once() {
    /// 前两个阶段的，各有各的测试。
    const EARLIER: [&str; 11] = [
        "system",
        "library",
        "manuscript",
        "versions",
        "marks",
        "import",
        "merge",
        "credential",
        "legacy",
        "backup",
        "export",
    ];
    let cfg = Config::new();
    let declared = [
        ReadOp::inline(&cfg),
        WriteOp::inline(&cfg),
        ActOp::inline(&cfg),
    ]
    .concat();
    let mut left: BTreeSet<_> = declared
        .split(r#""name": ""#)
        .skip(1)
        .map(|rest| rest.split_once('"').unwrap().0.to_owned())
        .filter(|name| !EARLIER.contains(&name.split_once('.').unwrap().0))
        .collect();
    assert!(left.len() > 150, "{}", left.len());
    for (_, call) in all_calls() {
        left.remove(call.name());
    }
    assert!(left.is_empty(), "没有样例的操作：{left:?}");
}

/// 要花钱、要外发的，开工以前说清发哪几类、各多少、发给谁；要联网的另说检索词给哪一家。
#[test]
fn what_is_sent_and_to_whom_is_said_before_it_starts() {
    let mut told = BTreeSet::new();
    for (which, preview) in answers("tasks.preview") {
        let preview: TaskPreview = serde_json::from_value(preview).unwrap();
        let Some(sending) = &preview.sending else {
            continue;
        };
        assert!(!sending.is_empty(), "{which}");
        assert!(sending.iter().all(|one| one.characters > 0), "{which}");
        assert!(
            preview.routes.iter().any(|one| one.route.is_some()),
            "{which}"
        );
        let checks = serde_json::to_value(preview.kind).unwrap() == "fact_check";
        assert_eq!(preview.search.is_some(), checks, "{which}");
        if let Some(search) = &preview.search {
            // 说不出发给谁，就是开始不了，要写着缺什么。
            assert_eq!(search.to.is_none(), !preview.missing.is_empty(), "{which}");
        }
        told.insert(serde_json::to_value(preview.kind).unwrap().to_string());
    }
    assert!(told.len() >= 9, "{told:?}");
}

/// 只发稿件以外的东西的几件事，也说得出发了什么、发给谁。
#[test]
fn a_test_says_what_it_sent() {
    let acts = crate::act_replies().into_iter();
    let acts = acts.map(|(which, one)| (which, serde_json::to_value(one).unwrap()));
    let mut said = 0;
    for (which, one) in acts {
        let value = &one["value"];
        match one["name"].as_str().unwrap() {
            "search.test" => {
                assert!(value["sent"].as_str().is_some_and(|one| !one.is_empty()));
                assert!(value["to"].as_str().is_some_and(|one| !one.is_empty()));
            }
            "clients.check" => {
                assert!(value["sent"].as_str().is_some_and(|one| !one.is_empty()));
            }
            // 从本机收的不联网，给网址的说把网址发给了谁。
            "skills.open" => {
                assert_eq!(value["asked"].is_string(), which == "from_an_address");
            }
            _ => continue,
        }
        said += 1;
    }
    assert!(said >= 5, "{said}");
}

/// 分数全是十分之一分：总分就是各项加起来，每一项都不超过它的满分。
#[test]
fn scores_are_whole_tenths_that_add_up() {
    let number = |value: &Value| value.as_u64();
    let mut scored = 0;
    for (which, detail) in answers("documents.one") {
        let score = &detail["score"];
        let Some(items) = score["items"].as_array() else {
            continue;
        };
        let mut sum = Some(0);
        for item in items {
            let full = number(&item["full"]).unwrap();
            assert_eq!(full, 200, "满分二十分写 200：{which}");
            let one = number(&item["edited"]).or_else(|| number(&item["computed"]));
            assert!(one.is_none_or(|one| one <= full), "{which}");
            sum = sum.zip(one).map(|(sum, one)| sum + one);
        }
        assert_eq!(number(&score["total"]), sum, "{which}");
        scored += 1;
    }
    assert!(scored >= 3);
    for (which, all) in answers("evaluation.page") {
        for item in all["schemes"].as_array().unwrap().iter().flat_map(|one| {
            let items = one["items"].as_array().unwrap();
            items.iter()
        }) {
            let full = number(&item["full"]).unwrap();
            let steps = item["steps"].as_array().unwrap();
            assert_eq!(steps.len(), 5, "五档都要写分：{which}");
            let scores: Vec<_> = steps.iter().map(|one| number(&one["score"])).collect();
            assert!(scores.is_sorted(), "{which}");
            assert!(scores.iter().all(|one| one.unwrap() <= full), "{which}");
        }
    }
}

/// 多写一个字段就读不进来，不悄悄丢掉：写错了名字的授权、开关，编辑会以为已经给了。
#[test]
fn a_field_nobody_knows_is_refused() {
    let mut tried = 0;
    for (sample, call) in all_calls() {
        let mut value = serde_json::to_value(&call).unwrap();
        assert_eq!(serde_json::from_value::<Call>(value.clone()).unwrap(), call);
        let Some(params) = value["op"]["params"].as_object_mut() else {
            continue;
        };
        params.insert("另外的".into(), json!(1));
        assert!(serde_json::from_value::<Call>(value).is_err(), "{sample}");
        tried += 1;
    }
    assert!(tried > 150, "{tried}");
}

/// 新加的七种原因，出了授权的停下等人，别的只是缺口。
#[test]
fn the_new_reasons_stop_only_what_went_out_of_bounds() {
    for (why, pause) in [
        (GapWhy::ForeignText {}, Some(Pause::OutOfBounds)),
        (GapWhy::PersonalTaste {}, Some(Pause::OutOfBounds)),
        (GapWhy::ToolsNotProvenOff {}, Some(Pause::OutOfBounds)),
        (GapWhy::OldNotUpdated {}, None),
        (GapWhy::SourceStale {}, None),
        (GapWhy::MustRedo {}, None),
        (GapWhy::NotCompared {}, None),
    ] {
        assert_eq!(why.pause(), pause, "{why:?}");
    }
}

/// 缺的东西去哪里补，说得出来，不只是“知道了”。
#[test]
fn what_is_missing_points_to_where_it_is_set_up() {
    for (why, next) in [
        (TaskRefused::NoSearch, NextStep::SetUpSearch),
        (TaskRefused::NoArchive, NextStep::StartReview),
        (TaskRefused::ToolsNotProvenOff, NextStep::SetUpModel),
        (
            TaskRefused::AddressUnconfirmed {
                account: replies::n(81),
            },
            NextStep::SetUpModel,
        ),
    ] {
        let error = ServiceError::from(ErrorKind::TaskRefused(why));
        assert_eq!((error.next, error.retryable), (next, false), "{error:?}");
    }
}

/// 办到一半服务没了，一律说不准：不能说什么都没有改动。
#[test]
fn an_act_cut_short_is_never_reported_as_undone() {
    for (sample, call) in calls_r4::calls() {
        if let Call::Act { op, .. } = call {
            let error = interrupted_act(&op);
            assert_eq!(error.next, NextStep::CheckStatus, "{sample}");
            assert!(!error.retryable, "{sample}");
        }
    }
}

/// 资料、技能、学习本社和每本书各有一份，通知要连着哪本书一起说。
#[test]
fn the_new_partitions_are_kept_for_each_book() {
    for area in [Area::Materials, Area::Skills, Area::Learning, Area::Talks] {
        assert!(area.in_book(), "{area:?}");
    }
    // 整理字表和别的几种一样，自己是一种工作。
    assert!(WorkKind::ALL.contains(&WorkKind::ArrangeWords));
}
