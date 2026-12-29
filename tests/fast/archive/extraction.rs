//! 【待验】只用会填错的假应答，未向服务商和客户端发请求。
use ai7_archive::{
    EntryKind, Reference, chapter_question, entries, read_chapter_answer, reconciliation,
};
use ai7_protocol::work::norm::{Body, Hold, Kin, Life, Moment, Norm, Part, Root, Sex, Tense, Unit};
use ai7_reading::candidates::{Input, Item, reconcile};
use serde_json::{Value, json};

use super::{Book, Draft, reading};

fn date() -> Value {
    json!({"cal":"","era":"","year":-1,"month":-1,"day":-1,"part":"","leap":false,
        "end_year":-1,"end_month":-1,"end_day":-1,"end_part":"","end_leap":false})
}
fn time() -> Value {
    let mut t = date();
    t.as_object_mut().unwrap().extend(
        json!({"text":"","kind":"","anchor":"","dir":"","n_min":-1,"n_max":-1,"unit":""})
            .as_object()
            .unwrap()
            .clone(),
    );
    t
}
fn relative(anchor: &str) -> Value {
    let mut t = time();
    t["text"] = json!("三天后");
    t["kind"] = json!("relative");
    t["dir"] = json!("after");
    t["unit"] = json!("天");
    t["n_min"] = json!(3);
    t["n_max"] = json!(3);
    t["anchor"] = json!(anchor);
    t
}
fn fact(attr: &str) -> Value {
    json!({"who":"n1","subject":"小林","attr":attr,"value":"原话","voice":"叙述","said_by":"","age_basis":"",
        "time":time(),"p":1,"quote":"原话","places":[],"birth":date(),
        "parts":{"corrects":false,"min":-1,"max":-1,"rank":-1,"detail":"","life":"","body":"","hold":"","kin":"","tense":"","sex":"","root":""}})
}
fn life() -> Value {
    let mut f = fact("生死");
    f["parts"]["life"] = json!("死亡");
    f
}
fn event(quote: &str) -> Value {
    json!({"gist":"一件事","who":["n1"],"p":1,"quote":quote,"place":"","time":time()})
}
fn answer(facts: Vec<Value>, events: Vec<Value>) -> Value {
    json!({"people":[{"key":"n1","names":["小林"]},{"key":"n2","names":["小江","江生"]}],
        "facts":facts,"events":events,"summary":"","threads":[],"reveals":[],"quotable":[],"style":[],"notes":[],"end":true})
}

fn absolute(year: i32) -> Value {
    let mut t = time();
    t["kind"] = json!("absolute");
    t["cal"] = json!("公历");
    t["year"] = json!(year);
    t["text"] = json!(format!("{year}年"));
    t
}

#[test]
fn partial_dates_and_missing_anchors_do_not_erase_valid_facts() {
    let d = Draft::new(&["原话。"]);
    let mut cases = vec![life(); 4];
    cases[0]["time"] = relative("");
    let mut lunar = absolute(-1);
    lunar["cal"] = json!("农历");
    lunar["text"] = json!("腊月初八");
    lunar["month"] = json!(12);
    lunar["day"] = json!(8);
    cases[1]["time"] = lunar;
    cases[2]["time"] = absolute(1937);
    cases[2]["time"]["cal"] = json!("");
    let mut vague = relative("");
    vague["text"] = json!("过了几天");
    vague["n_min"] = json!(-1);
    vague["n_max"] = json!(-1);
    cases[3]["time"] = vague;
    let found = read_chapter_answer(&d.chapter(), &answer(cases, vec![]).to_string()).unwrap();
    assert!(
        found
            .facts
            .iter()
            .all(|f| f.normalized.as_deref() == Some("死亡"))
    );
    assert_eq!(found.receipt.invalid, 0);
    assert_eq!(found.facts[0].time.from.as_deref(), Some("+3天"));
    for f in &found.facts[1..3] {
        assert!(f.time.text.is_some() && f.time.from.is_none() && f.time.to.is_none());
    }
    assert_eq!(found.facts[3].time.from.as_deref(), Some("+2天"));
    assert_eq!(found.facts[3].time.to.as_deref(), Some("+9天"));
}

#[test]
fn time_and_fact_errors_are_independent_and_counted_once() {
    let d = Draft::new(&["原话。"]);
    let mut bad = life();
    bad["time"] = absolute(1937);
    bad["parts"]["life"] = json!("死忙");
    let mut wrong_time = life();
    wrong_time["time"] = relative("e1");
    wrong_time["time"]["unit"] = json!("天堂");
    let mut both = wrong_time.clone();
    both["parts"]["life"] = json!("死忙");
    let result = read_chapter_answer(
        &d.chapter(),
        &answer(vec![bad, wrong_time, both], vec![]).to_string(),
    )
    .unwrap();
    assert_eq!(result.receipt.invalid, 3);
    assert_eq!(result.facts[0].time.from.as_deref(), Some("1937"));
    assert_eq!(result.facts[1].normalized.as_deref(), Some("死亡"));
    assert_eq!(result.facts[1].time.from, None);
}

#[test]
fn malformed_rows_are_counted_even_without_a_usable_value_or_position() {
    let d = Draft::new(&["原话。"]);
    let mut bad = fact("年龄");
    bad["value"] = json!(17);
    bad["p"] = json!("1");
    let mut a = answer(vec![bad; 5], vec![]);
    let parse = |v: &Value| read_chapter_answer(&d.chapter(), &v.to_string()).unwrap();
    let result = parse(&a);
    assert_eq!((result.receipt.checked, result.receipt.invalid), (5, 5));
    assert_eq!(result.facts.len(), 5);
    assert!(
        result
            .facts
            .iter()
            .all(|f| f.value == "17" && f.normalized.is_none() && f.at.is_none())
    );
    assert!(result.receipt.warning().is_some());
    a["facts"][0]["value"] = json!("十七");
    a["facts"][1] = json!(false);
    a["events"] = json!([null,{"gist":"出门","p":"1"}]);
    let result = parse(&a);
    assert_eq!((result.receipt.checked, result.receipt.invalid), (7, 7));
    assert_eq!(result.facts[0].value, "十七");
    assert!(
        result
            .facts
            .iter()
            .all(|f| f.at.is_none() && f.normalized.is_none())
    );
    assert!(result.events[0].at.is_none());
    let mut no_quote = life();
    no_quote["quote"] = json!("");
    let mut no_position = life();
    no_position["p"] = json!(-1);
    let broken = parse(&answer(vec![no_quote, no_position], vec![]));
    assert_eq!(broken.receipt.invalid, 2);
    assert!(
        broken
            .facts
            .iter()
            .all(|f| f.at.is_none() && f.normalized.is_none())
    );
}

#[test]
fn a_broken_envelope_cannot_look_like_an_empty_chapter() {
    let d = Draft::new(&["原话。"]);
    let a = answer(vec![], vec![]);
    let warning = |v: &Value| {
        let receipt = read_chapter_answer(&d.chapter(), &v.to_string())
            .unwrap()
            .receipt;
        assert_eq!(receipt.incomplete, receipt.warning().is_some());
        receipt.warning()
    };
    assert!(warning(&a).is_none());
    for field in [
        "facts", "events", "people", "threads", "style", "quotable", "notes", "reveals", "end",
    ] {
        let mut bad = a.clone();
        bad.as_object_mut().unwrap().remove(field);
        assert!(warning(&bad).is_some(), "{field}");
        bad[field] = json!(false);
        assert!(warning(&bad).is_some(), "{field}");
    }
}

fn stored(d: &Draft, a: Value) -> ai7_archive::Reconciliation {
    let book = Book::new();
    let parsed = read_chapter_answer(&d.chapter(), &a.to_string()).unwrap();
    let mut entry = book.entry(d.id, &[]);
    entry.people = parsed.people;
    entry.facts = parsed.facts;
    entry.events = parsed.events;
    book.save(1, &[d.id], entry);
    let rows = entries(
        &book.store.read().unwrap(),
        &reading(),
        EntryKind::Chapter,
        &[d.id],
    )
    .unwrap();
    let data = reconciliation(rows.get(), book.table(std::slice::from_ref(d)).get());
    book.done();
    data
}

#[test]
fn an_unknown_participant_does_not_hide_a_known_person_at_the_scene() {
    let d = Draft::new(&["1937年小林死了，1938年小林出门。"]);
    let mut death = life();
    death["value"] = json!("死了");
    death["quote"] = json!("死了");
    death["time"] = absolute(1937);
    let mut e = event("出门");
    e["time"] = absolute(1938);
    e["who"] = json!(["n1", "n9"]);
    let reply = answer(vec![death], vec![e]);
    let parsed = read_chapter_answer(&d.chapter(), &reply.to_string()).unwrap();
    assert_eq!(parsed.receipt.invalid, 1);
    let data = stored(&d, reply);
    assert_eq!(data.facts[0].mention.number, 1);
    assert_eq!(data.events[0].who, [data.facts[0].mention]);
    let report = reconcile(&Input {
        facts: &data.facts,
        events: &data.events,
        people: &data.people,
        ..Default::default()
    });
    assert_eq!(report.candidates.len(), 1);
    assert_eq!(
        report.candidates[0].rule,
        ai7_reading::candidates::Rule::Life
    );
}

#[test]
fn a_malformed_event_cannot_put_a_dead_person_at_the_scene() {
    let d = Draft::new(&["1937年小林死了，1938年小林出门。"]);
    let mut death = life();
    death["value"] = json!("死了");
    death["quote"] = json!("死了");
    death["time"] = absolute(1937);
    for (field, bad) in [("p", json!("1")), ("quote", json!(""))] {
        let mut e = event("出门");
        e["time"] = absolute(1938);
        e[field] = bad;
        let reply = answer(vec![death.clone()], vec![e]);
        let parsed = read_chapter_answer(&d.chapter(), &reply.to_string()).unwrap();
        assert_eq!(parsed.receipt.invalid, 1);
        let data = stored(&d, reply);
        let e = &data.events[0];
        assert_eq!(e.time.text.as_deref(), Some("1938年"));
        assert_eq!(e.gist, "一件事");
        let report = reconcile(&Input {
            facts: &data.facts,
            events: &data.events,
            people: &data.people,
            ..Default::default()
        });
        assert!(report.candidates.is_empty());
        assert!(e.time.from.is_none() && e.time.to.is_none());
    }
}

#[test]
fn unrelated_unresolved_facts_do_not_change_an_existing_candidate_key() {
    let d = Draft::new(&["另有一人。甲死在乙死后三天，乙死在甲死后三天。"]);
    let unknown = |subject: &str, quote: &str| {
        let mut f = life();
        f["who"] = json!("");
        f["subject"] = json!(subject);
        f["quote"] = json!(quote);
        f["value"] = json!(quote);
        f
    };
    let extra = unknown("丙", "另有一人");
    let check = |mut facts: Vec<Value>, quote: &str| {
        let mut a = unknown("甲", "甲死在乙死后三天");
        a["quote"] = json!(quote);
        let mut b = unknown("乙", "乙死在甲死后三天");
        a["time"] = relative(&format!("f{}", facts.len() + 2));
        b["time"] = relative(&format!("f{}", facts.len() + 1));
        facts.extend([a, b]);
        let data = stored(&d, answer(facts, vec![]));
        let ids: std::collections::BTreeSet<_> =
            data.facts.iter().map(|f| f.mention.number).collect();
        assert_eq!(ids.len(), data.facts.len());
        assert!(ids.iter().all(|&id| id > 2));
        let item = |r| match r {
            Reference::Fact(i) => Item::Fact(i),
            Reference::Event(i) => Item::Event(i),
        };
        let since: Vec<_> = data
            .since
            .iter()
            .map(|&(a, b)| (item(a), item(b)))
            .collect();
        let report = reconcile(&Input {
            facts: &data.facts,
            people: &data.people,
            since: &since,
            ..Default::default()
        });
        assert_eq!(report.candidates.len(), 1);
        assert_eq!(
            report.candidates[0].rule,
            ai7_reading::candidates::Rule::Order
        );
        report.candidates[0].key.clone()
    };
    let quote = "甲死在乙死后三天";
    let key = check(vec![], quote);
    assert_eq!(key, check(vec![extra.clone()], quote));
    assert_eq!(key, check(vec![extra.clone(), extra], quote));
    assert_eq!(key, check(vec![], "甲死在乙死后三天，"));
}

#[test]
fn unresolved_mentions_never_create_a_posthumous_appearance() {
    let d = Draft::new(&["1937年小林死了，1938年小江在上海。"]);
    let mut death = life();
    death["who"] = json!("n9");
    death["quote"] = json!("死了");
    death["value"] = json!("死了");
    death["time"] = absolute(1937);
    let mut here = fact("所在地");
    here["subject"] = json!("小江");
    here["who"] = json!("");
    here["quote"] = json!("上海");
    here["value"] = json!("上海");
    here["places"] = json!(["上海"]);
    here["time"] = absolute(1938);
    let mut a = answer(vec![death, here], vec![]);
    let check = |d: &Draft, a: Value| {
        let data = stored(d, a);
        assert_eq!(data.facts.len(), 2);
        assert!(data.facts.iter().all(|f| f.normalized.is_some()));
        reconcile(&Input {
            facts: &data.facts,
            people: &data.people,
            ..Default::default()
        })
        .candidates
    };
    assert!(check(&d, a.clone()).is_empty());
    assert_eq!(
        read_chapter_answer(&d.chapter(), &a.to_string())
            .unwrap()
            .receipt
            .invalid,
        1
    );
    for f in a["facts"].as_array_mut().unwrap() {
        f["who"] = json!("n1");
        f["subject"] = json!("小林");
    }
    let same = Draft::new(&["1937年小林死了，1938年小林在上海。"]);
    let candidates = check(&same, a);
    assert_eq!(candidates.len(), 1);
    assert_eq!(candidates[0].rule, ai7_reading::candidates::Rule::Life);
}

#[test]
fn repeated_keys_and_unknown_event_participants_are_not_people() {
    let d = Draft::new(&["原话，出门。"]);
    let mut a = answer(
        vec![life()],
        vec![event("出门"), event("出门"), event("出门")],
    );
    a["people"][1]["key"] = json!("n1");
    a["events"][1]["who"] = json!(["n9", "n10"]);
    a["events"][2]["who"] = json!([]);
    let parsed = read_chapter_answer(&d.chapter(), &a.to_string()).unwrap();
    assert_eq!(parsed.facts[0].mention.number, 0);
    assert!(parsed.events.iter().all(|e| e.who.is_empty()));
    assert_eq!(parsed.receipt.invalid, 3);
}

#[test]
fn generic_titles_cannot_identify_a_relative_even_when_unique() {
    let d = Draft::new(&["原话。"]);
    for title in ["母亲", "老师", "她"] {
        let mut f = fact("亲属关系");
        f["parts"]["kin"] = json!("女儿");
        f["parts"]["detail"] = json!(title);
        let mut a = answer(vec![f], vec![]);
        a["people"][1]["names"] = json!([title]);
        let data = stored(&d, a);
        assert!(data.kin.is_empty());
        assert_eq!(data.facts[0].normalized, Some(format!("女儿|{title}")));
    }
}

#[test]
fn typo_and_missing_event_keep_words_and_warn_only_above_one_fifth() {
    let d = Draft::new(&["原话，出门。"]);
    let mut bad = life();
    bad["parts"]["life"] = json!("死忙");
    let mut reply = answer(vec![bad, life(), life(), life(), life()], vec![]);
    let parse = |v: &Value| read_chapter_answer(&d.chapter(), &v.to_string()).unwrap();
    let fifth = parse(&reply);
    assert_eq!(fifth.facts[0].value, "原话");
    assert_eq!(fifth.facts[0].normalized, None);
    assert_eq!(fifth.receipt.invalid, 1);
    assert_eq!(fifth.receipt.checked, 5);
    assert!(fifth.receipt.warning().is_none());
    reply["facts"][1]["time"] = relative("e99");
    let found = parse(&reply);
    assert_eq!(found.facts.len(), 5);
    assert_eq!(found.facts[1].value, "原话");
    assert_eq!(found.facts[1].normalized.as_deref(), Some("死亡"));
    assert_eq!(found.facts[1].time.text.as_deref(), Some("三天后"));
    assert_eq!(found.facts[1].time.from, None);
    assert_eq!(found.receipt.invalid, 2);
    assert!(found.receipt.warning().unwrap().contains('2'));
    let mut e = event("出门");
    e["time"] = relative("e9");
    let result = parse(&answer(vec![], vec![e]));
    assert_eq!(result.events[0].time.to, None);
    assert_eq!(result.receipt.invalid, 1);
    let mut raw = event("出门");
    raw["time"] = json!("三天后");
    let result = parse(&answer(vec![], vec![raw]));
    assert_eq!(result.events[0].time.text.as_deref(), Some("三天后"));
    assert_eq!(result.receipt.invalid, 1);
}

#[test]
fn a_relative_range_reverses_before_the_anchor_and_never_guesses_a_tie() {
    let d = Draft::new(&["原话，出门。"]);
    let mut e = event("出门");
    e["time"] = relative("f1");
    e["time"]["text"] = json!("几天前");
    e["time"]["dir"] = json!("before");
    e["time"]["n_min"] = json!(-1);
    e["time"]["n_max"] = json!(-1);
    let parse = |v: &Value| read_chapter_answer(&d.chapter(), &v.to_string()).unwrap();
    let mut reply = answer(vec![life()], vec![e]);
    let found = parse(&reply);
    let t = &found.events[0].time;
    assert!(t.from.as_deref().unwrap().starts_with("-9天@f:"));
    assert!(t.to.as_deref().unwrap().starts_with("-2天@f:"));
    reply["facts"].as_array_mut().unwrap().push(life());
    let ambiguous = parse(&reply);
    assert_eq!(ambiguous.events[0].time.from, None);
    assert_eq!(ambiguous.receipt.invalid, 1);
    assert_eq!(ambiguous.events[0].time.text.as_deref(), Some("几天前"));
}

#[test]
fn malformed_parts_never_lose_the_fact_or_poison_a_neighbor() {
    let d = Draft::new(&["原话。"]);
    let mut cases = vec![life(); 9];
    cases[0]["parts"]
        .as_object_mut()
        .unwrap()
        .remove("corrects");
    cases[1]["parts"]["extra"] = json!(1);
    cases[2]["parts"]["life"] = json!("他死了");
    cases[3]["parts"] = json!("死亡");
    cases[4]["normalized"] = json!("死亡");
    cases[5]["parts"]["min"] = json!("十岁");
    cases[6].as_object_mut().unwrap().remove("attr");
    cases[7]["voice"] = json!(1);
    let result = read_chapter_answer(&d.chapter(), &answer(cases, vec![]).to_string()).unwrap();
    assert_eq!(result.facts.len(), 9);
    assert_eq!(result.receipt.invalid, 8);
    assert!(
        result.facts[..8]
            .iter()
            .all(|f| f.normalized.is_none() && f.value == "原话")
    );
    assert_eq!(result.facts[8].normalized.as_deref(), Some("死亡"));
}

fn check_shape(schema: &Value, depth: usize) {
    assert!(depth <= 4);
    let object = schema.as_object().unwrap();
    assert!(object.keys().all(|k| matches!(
        k.as_str(),
        "type" | "properties" | "items" | "required" | "enum" | "additionalProperties"
    )));
    match schema["type"].as_str().unwrap() {
        "object" => {
            assert_eq!(schema["additionalProperties"], false);
            let fields = schema["properties"].as_object().unwrap();
            let required = schema["required"].as_array().unwrap();
            assert_eq!(fields.len(), required.len());
            for (name, child) in fields {
                assert!(required.contains(&json!(name)));
                check_shape(child, depth + 1);
            }
        }
        "array" => check_shape(&schema["items"], depth + 1),
        "string" | "integer" | "boolean" => {}
        _ => panic!("格式不通用"),
    }
}

#[test]
fn schema_and_lists_are_fixed_across_windows() {
    let a = chapter_question(&Draft::new(&["甲"]).chapter());
    let b = chapter_question(&Draft::new(&["乙", "丙"]).chapter());
    assert_eq!(a.instructions, b.instructions);
    assert_eq!(a.schema.to_string(), b.schema.to_string());
    check_shape(a.schema, 0);
    let fields = &a.schema["properties"]["facts"]["items"]["properties"];
    macro_rules! check {
        ($group:literal,$key:literal,$kind:ident) => {{
            let words: Vec<_> = $kind::ALL.iter().map(|k| k.word()).collect();
            assert!(a.instructions.contains(&words.join("、")));
            let mut options = vec![""];
            options.extend(words);
            assert_eq!(fields[$group]["properties"][$key]["enum"], json!(options));
        }};
    }
    check!("parts", "life", Life);
    check!("parts", "body", Body);
    check!("parts", "hold", Hold);
    check!("parts", "kin", Kin);
    check!("parts", "tense", Tense);
    check!("parts", "root", Root);
    check!("parts", "sex", Sex);
    check!("time", "part", Part);
    check!("time", "unit", Unit);
    for term in [
        "传闻",
        "范围",
        "师徒",
        "结拜",
        "籍贯",
        "葬在",
        "想去",
        "职务",
        "更正前文",
        "当时在场",
        "被说起",
        "想念",
        "办后事",
        "死者",
        "丢东西",
    ] {
        assert!(a.instructions.contains(term), "{term}");
    }
}

#[test]
fn every_kind_round_trips_through_the_book_and_protocol() {
    let book = Book::new();
    let d = Draft::new(&["原话，出门。"]);
    let mut facts = vec![];
    let mut expected = vec![];
    for (attr, field, word, detail, out) in [
        ("生死", "life", "原来没死", "", "原来没死"),
        ("伤病", "body", "失去", "左腿", "左腿|失去"),
        ("持有物", "hold", "失而复得", "手表", "手表|失而复得"),
        ("亲属关系", "kin", "妹妹", "江生", "妹妹|江生"),
        ("身份职务", "tense", "曾任", "教员", "教员|曾任"),
        ("籍贯出身", "root", "籍贯", "绍兴", "籍贯|绍兴"),
        ("称呼", "sex", "女", "", "女|不明"),
    ] {
        let mut f = fact(attr);
        f["parts"][field] = json!(word);
        f["parts"]["detail"] = json!(detail);
        facts.push(f);
        expected.push(out);
    }
    let mut age = fact("年龄");
    age["parts"]["min"] = json!(40);
    age["parts"]["max"] = json!(49);
    age["parts"]["corrects"] = json!(true);
    let mut born = fact("出生");
    born["birth"]["cal"] = json!("公历");
    born["birth"]["year"] = json!(1911);
    let mut here = fact("所在地");
    here["places"] = json!(["上海", "闸北"]);
    here["time"] = relative("e1");
    facts.extend([age, born, here]);
    expected.extend(["更正|40-49", "1911", "上海/闸北"]);
    let mut e = event("出门");
    for (field, v) in [
        ("text", json!("七月七日早晨")),
        ("kind", json!("absolute")),
        ("cal", json!("公历")),
        ("year", json!(1937)),
        ("month", json!(7)),
        ("day", json!(7)),
        ("part", json!("早晨")),
    ] {
        e["time"][field] = v;
    }
    let found = read_chapter_answer(&d.chapter(), &answer(facts, vec![e]).to_string()).unwrap();
    assert_eq!(found.receipt.invalid, 0);
    let mut entry = book.entry(d.id, &[]);
    entry.people = found.people;
    entry.facts = found.facts;
    entry.events = found.events;
    book.save(1, &[d.id], entry);
    let conn = book.store.read().unwrap();
    let rows = entries(&conn, &reading(), EntryKind::Chapter, &[d.id]).unwrap();
    let table = book.table(std::slice::from_ref(&d));
    let data = reconciliation(rows.get(), table.get());
    assert_eq!(data.facts.len(), expected.len());
    for (f, s) in data.facts.iter().zip(expected) {
        assert_eq!(f.normalized.as_deref(), Some(s));
        assert!(Norm::parse(f.attribute, s).is_some());
    }
    assert_eq!(data.events[0].time.from.as_deref(), Some("1937-07-07 早晨"));
    assert!(Moment::parse(data.facts[9].time.to.as_ref().unwrap()).is_some());
    assert_eq!(data.people.len(), 2);
    assert_eq!(data.kin[0].0, 3);
    assert_eq!(data.kin[0].1.number, 2);
    assert_eq!(data.since, [(Reference::Fact(9), Reference::Event(0))]);
    let item = |r| match r {
        Reference::Fact(i) => Item::Fact(i),
        Reference::Event(i) => Item::Event(i),
    };
    let since: Vec<_> = data
        .since
        .iter()
        .map(|&(a, b)| (item(a), item(b)))
        .collect();
    let _ = reconcile(&Input {
        facts: &data.facts,
        events: &data.events,
        people: &data.people,
        kin: &data.kin,
        since: &since,
        ..Default::default()
    });
    drop(conn);
    book.done();
}

#[test]
fn rereading_reorders_events_without_retargeting_and_ambiguous_kin_stay_names() {
    let d = Draft::new(&["原话，出门，回家。"]);
    let mut kin = fact("亲属关系");
    kin["parts"]["kin"] = json!("姐姐");
    kin["parts"]["detail"] = json!("江生");
    kin["time"] = relative("e2");
    let mut a = answer(vec![kin], vec![event("回家"), event("出门")]);
    a["people"]
        .as_array_mut()
        .unwrap()
        .push(json!({"key":"n3","names":["江生"]}));
    let parse = |v: &Value| read_chapter_answer(&d.chapter(), &v.to_string()).unwrap();
    let first = parse(&a);
    a["events"].as_array_mut().unwrap().reverse();
    a["facts"][0]["time"]["anchor"] = json!("e1");
    let second = parse(&a);
    assert!(first.facts[0].time.from.is_some());
    assert_eq!(first.facts[0].time, second.facts[0].time);
    let book = Book::new();
    let mut entry = book.entry(d.id, &[]);
    entry.people = second.people;
    entry.facts = second.facts;
    entry.events = second.events;
    book.save(1, &[d.id], entry);
    let rows = entries(
        &book.store.read().unwrap(),
        &reading(),
        EntryKind::Chapter,
        &[d.id],
    )
    .unwrap();
    let data = reconciliation(rows.get(), book.table(&[d]).get());
    assert!(data.kin.is_empty());
    assert_eq!(data.facts[0].normalized.as_deref(), Some("姐姐|江生"));
    assert_eq!(data.since, [(Reference::Fact(0), Reference::Event(0))]);
    a["events"][0]["quote"] = json!("没写过");
    // 不因第一条没定位而把第二条补成第一条。
    let draft = Draft::new(&["原话，出门，回家。"]);
    let found = read_chapter_answer(&draft.chapter(), &a.to_string()).unwrap();
    assert_eq!(found.facts[0].time.from, None);
}
