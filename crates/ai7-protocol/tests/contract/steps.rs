//! 样例应答说得出编辑该做什么：停下的说清为什么，每个下一步都有事可办，总览数得出还剩几条。
//!
//! 前端几块照样例做，改不了协议。这里对不上，做出来就是一个点了没有用的按钮。

use std::collections::BTreeSet;

use serde_json::Value;

use crate::replies;

/// 一种读操作的全部样例应答。
fn answers(name: &str) -> Vec<Value> {
    let all = replies::read_replies().into_iter();
    all.map(|(_, one)| serde_json::to_value(one).unwrap())
        .filter(|one| one["name"] == name)
        .map(|one| one["value"].clone())
        .collect()
}

/// 分页给的，把各份样例里的都放在一起。
fn rows(name: &str) -> Vec<Value> {
    let pages = answers(name);
    let rows = pages
        .iter()
        .flat_map(|page| page["items"].as_array().unwrap());
    rows.cloned().collect()
}

fn has(all: &Value, one: &str) -> bool {
    all.as_array().unwrap().iter().any(|value| value == one)
}

fn number(value: &Value) -> u64 {
    value.as_u64().unwrap_or_else(|| panic!("不是数：{value}"))
}

/// 密钥被拒、没有这个模型，重发多少次都一样：说成“不知道收没收到”，编辑就去重发了。
#[test]
fn what_the_settings_can_fix_points_to_the_settings() {
    let (tasks, gaps) = (rows("tasks.page"), rows("coverage.gaps"));
    for why in ["no_model", "tool_missing", "key_rejected", "model_missing"] {
        let because = |one: &&Value| one["why"]["kind"] == why;
        let task = tasks.iter().find(because);
        let task = task.unwrap_or_else(|| panic!("没有因为 {why} 停下的任务"));
        assert_eq!(task["group"], "needs_editor", "{why}");
        assert_eq!(task["actions"][0], "set_up_model", "{why}");
        let gap = gaps.iter().find(because);
        let gap = gap.unwrap_or_else(|| panic!("没有因为 {why} 留下的缺口"));
        assert_eq!(gap["next"], "set_up_model", "{why}");
    }
    // 模型不肯答、服务商报错，设置里改不了，也各有各的说法。
    for why in ["would_not_answer", "provider_error"] {
        let task = tasks.iter().find(|one| one["why"]["kind"] == why);
        let task = task.unwrap_or_else(|| panic!("没有因为 {why} 停下的任务"));
        assert_eq!(task["group"], "needs_editor", "{why}");
        assert!(!has(&task["actions"], "set_up_model"), "{why}");
    }
    // 话说对了，规则不变：结果不明的一律要编辑同意才重发。
    for task in &tasks {
        let unknown = number(&task["unknown"]) > 0;
        assert_eq!(has(&task["actions"], "resend"), unknown, "{task}");
    }
}

/// 结果不明的每一次都说得出是怎么不明的，别的不带。
#[test]
fn an_unknown_send_says_why_it_is_unknown() {
    let sends = rows("tasks.sends");
    let previews = answers("tasks.preview");
    let asked = previews
        .iter()
        .flat_map(|one| one["unknown"].as_array().unwrap());
    let mut told = BTreeSet::new();
    for one in sends.iter().chain(asked) {
        let unknown = one["outcome"] == "unknown";
        assert_eq!(one["why"].is_string(), unknown, "{one}");
        told.extend(one["why"].as_str());
    }
    let expected = ["key_rejected", "model_missing", "would_not_answer"];
    assert!(expected.iter().all(|one| told.contains(one)), "{told:?}");
    let noted = sends.iter().filter(|one| one["note"]["status"] == 401);
    let whys: Vec<_> = noted.map(|one| one["why"].clone()).collect();
    assert_eq!(whys, ["key_rejected"], "状态、原因码、请求标识带得出来");
}

/// 到点以后探路又被拒：没有新的重置时间、根本不是时段额度的事，都说得出来。
#[test]
fn a_plan_says_why_it_did_not_go_on() {
    let tasks = rows("tasks.page");
    let stopped = |why: &str| {
        let found = tasks.iter().filter(|one| one["plan"]["why"] == why);
        let found: Vec<_> = found.cloned().collect();
        assert!(!found.is_empty(), "没有因为 {why} 停下的计划");
        assert!(found.iter().all(|one| one["plan"]["state"] == "stopped"));
        found
    };
    for task in stopped("no_reset_time") {
        assert_eq!(task["why"]["refusal"], "window_exhausted");
    }
    let mut others = BTreeSet::new();
    for task in stopped("probe_refused") {
        assert_ne!(task["why"]["refusal"], "window_exhausted");
        others.insert(task["why"]["kind"].as_str().unwrap().to_owned());
    }
    assert!(others.len() >= 2, "余额用尽、密钥被拒都算：{others:?}");
}

/// 总览上写的是还剩几条，处置完的说“没有了”。
#[test]
fn the_overview_knows_what_is_still_waiting() {
    let mut states = BTreeSet::new();
    let mut views = BTreeSet::new();
    for one in rows("findings.page") {
        let landed = one["fate"] == "landed";
        assert_eq!(one["mark"].is_string(), landed, "{one}");
        assert_eq!(one["mark_state"].is_string(), landed, "{one}");
        states.extend(one["mark_state"].as_str().map(str::to_owned));
        let of = one["views"].as_array().unwrap().iter();
        views.extend(of.map(|view| view.as_str().unwrap().to_owned()));
    }
    let of = |all: &BTreeSet<String>| all.iter().cloned().collect::<Vec<_>>();
    assert_eq!(of(&states), ["accepted", "open", "rejected", "resolved"]);
    assert_eq!(of(&views), ["batch", "by_chapter", "with_author"]);

    let (mut some_left, mut all_done) = (false, false);
    for counts in answers("findings.counts") {
        for view in counts["views"].as_array().unwrap() {
            let (total, open) = (number(&view["total"]), number(&view["open"]));
            assert!(open <= total, "{view}");
            some_left |= 0 < open && open < total;
            all_done |= open == 0 && total > 0;
        }
    }
    assert!(some_left && all_done);
    for chapter in rows("coverage.chapters") {
        assert!(number(&chapter["open"]) <= number(&chapter["findings"]));
    }
}

/// 缺口的下一步都有东西可办：要号的带着号，只补低把握的说得出只补它。
#[test]
fn every_gap_leads_somewhere() {
    let findings = rows("findings.page");
    let mut nexts = BTreeSet::new();
    for gap in rows("coverage.gaps") {
        let next = gap["next"].as_str().unwrap();
        nexts.insert(next.to_owned());
        let finding = findings.iter().find(|one| one["id"] == gap["finding"]);
        match next {
            "place" => {
                assert!(gap["mark"].is_string(), "重新定位要标记号：{gap}");
                assert_eq!(finding.unwrap()["mark"], gap["mark"]);
            }
            "see_finding" => assert!(finding.unwrap()["seen"].is_null(), "{gap}"),
            "fill_low" => {
                assert_eq!(gap["state"], "low", "{gap}");
                assert_eq!(finding.unwrap()["low"], true);
            }
            "continue" | "see_sends" => assert!(gap["task"].is_string(), "{gap}"),
            _ => {}
        }
        // 定不了位、也没有标记可挪的，不许说“重新定位”。
        assert!(next == "place" || gap["mark"].is_null(), "{gap}");
    }
    assert!(nexts.contains("see_finding"), "{nexts:?}");
    let low = replies::calls().into_iter().any(|(_, call)| {
        let call = serde_json::to_value(call).unwrap();
        let range = &call["op"]["params"]["request"]["range"];
        range["kind"] == "gaps" && range["states"] == serde_json::json!(["low"])
    });
    assert!(low, "补缺口时说不出只补低把握的");
}
