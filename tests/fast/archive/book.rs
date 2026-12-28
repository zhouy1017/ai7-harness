//! 条目的存取、应答的认法、普通模式读不到。

use std::fs;

use ai7_archive::{
    Attribute, BookTime, EntryKind, Event, Layer, MentionKey, NewEntry, Reading, Reveal, Thread,
    chapter_inputs, chapter_question, entries, names, read_chapter_answer,
};

use super::{Book, Draft, ids, reading};

fn answer() -> String {
    serde_json::json!({
        "summary": "主人公返乡。",
        "people": [{ "key": "n1", "names": ["沈知远", "墨生"] }, { "key": "n2", "names": ["市长"] }],
        "facts": [
            { "who": "n1", "subject": "沈知远", "attr": "年龄", "value": "十七", "voice": "叙述",
              "p": 1, "quote": "十七岁" },
            { "who": "n1", "subject": "沈知远", "attr": "籍贯出身", "value": "绍兴",
              "voice": "人物口中", "said_by": "市长", "p": 2, "quote": "绍兴人" },
            { "who": "n1", "subject": "沈知远", "attr": "生死", "value": "死了", "voice": "传闻",
              "p": 2, "quote": "绍兴人" },
            { "who": "n1", "subject": "沈知远", "attr": "年龄", "value": "九十", "voice": "叙述",
              "p": 1, "quote": "原文里没有的话" },
            { "who": "n1", "subject": "缺了值", "attr": "年龄" }
        ],
        "events": [{ "gist": "回镇", "who": ["n1"], "p": 1, "quote": "回到镇上" }],
        "quotable": [{ "p": 2, "reason": "口气" }, { "p": 99, "reason": "没有这一段" }],
        "style": [{ "p": 2, "note": "用“俺”" }],
        "notes": [{ "item": "语言", "good": false, "p": 1, "reason": "这里写得不好" }]
    })
    .to_string()
}

#[test]
fn a_chapter_answer_keeps_only_what_the_text_bears_out() {
    let draft = Draft::new(&["沈知远十七岁，回到镇上。", "市长说他是绍兴人。"]);
    let chapter = draft.chapter();
    assert_eq!(chapter_question(&chapter).paragraphs[1].p, 2);
    assert_eq!(chapter_inputs(&chapter).len(), 2);
    let found = read_chapter_answer(&chapter, &answer()).unwrap();
    assert_eq!(found.facts.len(), 3, "找不到出处和缺了值的丢掉");
    assert_eq!(found.unlocated, 2);
    let narrated: Vec<bool> = found.facts.iter().map(|one| one.is_narrated()).collect();
    assert_eq!(
        narrated,
        [true, false, false],
        "对白和认不得的叙述层不算叙述事实"
    );
    assert_eq!(found.facts[2].layer, Layer::Unknown);
    assert_eq!(found.facts[1].attribute, Attribute::Origin);
    assert_eq!(found.facts[0].time.text, None, "缺的写不明");
    // 同一句在段里出现两处的，条目留着、位置空着。
    let twice = Draft::new(&["走走走。"]);
    let said = serde_json::json!({
        "people": [], "events": [{ "gist": "走", "p": 1, "quote": "走" }]
    });
    let found_twice = read_chapter_answer(&twice.chapter(), &said.to_string()).unwrap();
    assert_eq!(found_twice.events[0].at, None);

    let stored = format!("{}{}", found.body, found.notes);
    for quote in ["回到镇上", "绍兴人", "这里写得不好"] {
        assert!(
            !stored.contains(quote),
            "{quote}：只记位置，不抄原文、不下对错的结论"
        );
    }
    let note = &found.notes["items"][0];
    assert_eq!(note["example"], "negative");
    assert!(note.as_object().unwrap().len() == 3);
    assert!(read_chapter_answer(&chapter, "模型没按格式答").is_none());
}

#[test]
fn only_identical_archive_inputs_can_share_a_row() {
    let book = Book::new();
    let draft = Draft::new(&["自拟的一段。"]);
    let live = ids(std::slice::from_ref(&draft));
    let mut entry = book.entry(draft.id, &[]);
    entry.inputs = chapter_inputs(&draft.chapter());
    entry.inputs.push(entry.inputs[0].clone());
    let saved = book.save(100, &live, entry.clone());
    assert_eq!(
        book.one::<i64>(&format!(
            "SELECT count(*) FROM result_inputs WHERE result = '{}'",
            saved.id
        )),
        1
    );

    // 同一段的摘要或权重自相矛盾，整份回滚，不能只写第一条。
    let mut changed = entry.clone();
    let ai7_protocol::work::inputs::Seen::Paragraph { digest, .. } = &mut changed.inputs[1].read
    else {
        panic!("应为段落依据");
    };
    *digest = ai7_runtime::gate::text_digest("另一版段落。");
    entry.inputs[1].weight = ai7_protocol::work::inputs::Weight::Reference;
    for bad in [entry, changed] {
        let live = live.clone();
        let clash = book
            .store
            .run(move |write| ai7_archive::save(write, 110, &live, &bad));
        assert!(clash.is_err());
        assert_eq!(book.one::<i64>("SELECT count(*) FROM archive_entries"), 1);
        assert_eq!(book.one::<i64>("SELECT count(*) FROM result_inputs"), 1);
    }
}

#[test]
fn what_is_saved_reads_back_and_an_unchanged_structure_stops_there() {
    let book = Book::new();
    let draft = Draft::new(&["沈知远十七岁，回到镇上。", "市长说他是绍兴人。"]);
    let parsed = read_chapter_answer(&draft.chapter(), &answer()).unwrap();
    let live = ids(std::slice::from_ref(&draft));
    let made = |book: &Book| {
        let mut entry: NewEntry = book.entry(draft.id, &[]);
        entry.body = parsed.body.clone();
        entry.people = parsed.people.clone();
        entry.facts = parsed.facts.clone();
        entry.events = parsed.events.clone();
        entry.inputs = chapter_inputs(&draft.chapter());
        entry
    };
    let first = book.save(100, &live, made(&book));
    assert!(first.changed);

    let reader = book.store.read().unwrap();
    let held = entries(&reader, &reading(), EntryKind::Chapter, &live).unwrap();
    let entry = &held.get()[0];
    assert_eq!(entry.people.len(), 2);
    let facts: Vec<_> = entry.facts.iter().map(|one| one.1.clone()).collect();
    assert_eq!(facts, parsed.facts, "事实原样读回来");
    assert_eq!(entry.events[0].1.who, parsed.events[0].who);
    let all = names(&reader, &reading(), &live).unwrap();
    assert_eq!(all.get(), &["墨生", "市长", "沈知远"], "称谓也算名称");
    drop(reader);
    let inputs: i64 = book.one(&format!(
        "SELECT count(*) FROM result_inputs WHERE result = '{}'",
        first.id
    ));
    assert_eq!(inputs, 2);

    // 只改措辞：没变。改一个值：变了。
    let mut reworded = made(&book);
    reworded.body = serde_json::json!({ "summary": "换了一种说法。" });
    reworded.events[0].gist = "回到镇里".to_owned();
    assert!(!book.save(110, &live, reworded).changed);
    let mut aged = made(&book);
    aged.facts[0].value = "十九".to_owned();
    assert!(book.save(120, &live, aged).changed);
    let count: i64 = book.one("SELECT count(*) FROM archive_entries");
    assert_eq!(count, 3, "只追加");

    // 删掉的章没有条目。
    let reader = book.store.read().unwrap();
    let gone = entries(&reader, &reading(), EntryKind::Chapter, &[]).unwrap();
    assert!(gone.get().is_empty());
    drop(reader);
    book.done();
}

#[test]
fn normal_mode_has_no_way_to_read_it() {
    assert!(Reading::developer(false).is_none());
    assert!(Reading::developer(true).is_some());

    let book = Book::new();
    let draft = Draft::new(&["甲。"]);
    let live = ids(std::slice::from_ref(&draft));
    let mut entry = book.entry(draft.id, &[&["标志串人名"]]);
    entry.body = serde_json::json!({ "summary": "标志串概要" });
    book.save(100, &live, entry);
    let reader = book.store.read().unwrap();
    let held = entries(&reader, &reading(), EntryKind::Chapter, &live).unwrap();
    let printed = format!("{held:?} {:?}", held);
    assert!(!printed.contains("标志串"), "打印不出内容：{printed}");
    drop(reader);
    book.done();

    // 协议里发给前端的操作不带档案的类型。
    let ops = ai7_tests::fixture("../../crates/ai7-protocol/src/ops");
    for file in fs::read_dir(ops).unwrap() {
        let path = file.unwrap().path();
        let text = fs::read_to_string(&path).unwrap();
        assert!(
            !text.contains("work::archive") && !text.contains("ai7_archive"),
            "{}",
            path.display()
        );
    }
}

#[test]
fn the_version_last_read_through_is_kept_apart_from_the_one_updated_to() {
    let book = Book::new();
    let draft = Draft::new(&["甲。"]);
    let live = ids(std::slice::from_ref(&draft));
    let mut entry = book.entry(draft.id, &[]);
    entry.version = "版三".to_owned();
    entry.read_version = "版一".to_owned();
    book.save(100, &live, entry);
    let reader = book.store.read().unwrap();
    let held = entries(&reader, &reading(), EntryKind::Chapter, &live).unwrap();
    let found = &held.get()[0];
    assert_eq!(
        (found.version.as_str(), found.read_version.as_str()),
        ("版三", "版一")
    );
    drop(reader);
    book.done();
}

#[test]
fn a_new_person_name_thread_or_reveal_is_a_change() {
    let book = Book::new();
    let draft = Draft::new(&["甲。"]);
    let live = ids(std::slice::from_ref(&draft));
    let save = |at, entry| book.save(at, &live, entry).changed;
    save(100, book.entry(draft.id, &[&["沈知远"]]));
    assert!(!save(101, book.entry(draft.id, &[&["沈知远"]])));
    assert!(
        save(102, book.entry(draft.id, &[&["沈知远", "墨生"]])),
        "称呼"
    );
    let two = || book.entry(draft.id, &[&["沈知远", "墨生"], &["市长"]]);
    assert!(save(103, two()), "人");
    let mut threaded = two();
    threaded.threads.push(Thread {
        gist: "自拟线索".to_owned(),
        opened: None,
        closed: None,
    });
    assert!(save(104, threaded.clone()), "线索");
    threaded.reveals.push(Reveal {
        secret: "自拟谜底".to_owned(),
        chapter: draft.id,
        at: None,
    });
    assert!(save(105, threaded.clone()), "泄底");
    assert!(!save(106, threaded));
    book.done();
}

#[test]
fn an_event_with_other_people_another_place_or_another_time_is_a_change() {
    let book = Book::new();
    let draft = Draft::new(&["甲。"]);
    let live = ids(std::slice::from_ref(&draft));
    let happened = |who: u32, place: &str, when: &str| {
        let mut entry = book.entry(draft.id, &[&["沈知远"], &["墨生"]]);
        entry.events.push(Event {
            gist: "自拟".to_owned(),
            who: vec![MentionKey {
                chapter: draft.id,
                number: who,
            }],
            place: Some(place.to_owned()),
            time: BookTime {
                text: Some(when.to_owned()),
                from: None,
                to: None,
            },
            at: None,
        });
        entry
    };
    // 人号沿用上一条的：同一章里同样的称呼。
    let save = |at, entry| book.save(at, &live, entry).changed;
    save(100, happened(1, "城里", "春天"));
    assert!(!save(101, happened(1, "城里", "春天")));
    assert!(save(102, happened(2, "城里", "春天")), "人");
    assert!(save(103, happened(2, "乡下", "春天")), "地点");
    assert!(save(104, happened(2, "乡下", "秋天")), "时间");
    book.done();
}

#[test]
fn a_conflict_review_is_atomic_and_bound_to_its_sides() {
    use ai7_archive::{ConflictReview, conflict_review, review_conflict};
    let book = Book::new();
    let save = |now, rule: &'static str, side: &'static str, finding: Option<String>| {
        book.store.run(move |write| {
            review_conflict(
                write,
                now,
                &ConflictReview {
                    key: "pair".into(),
                    rule: rule.into(),
                    sides: serde_json::json!([side, "乙"]),
                    verdict: "consistent".into(),
                    reason: "依据".into(),
                    finding: finding.clone(),
                    step: "核对".into(),
                    model: "自拟".into(),
                },
            )
        })
    };
    let read = || conflict_review(&book.store.read().unwrap(), &super::reading(), "pair").unwrap();
    save(100, "原规则", "甲", None).unwrap();
    assert!(save(101, "新规则", "丙", Some("无此发现".into())).is_err());
    assert_eq!(
        read().get().as_ref().unwrap().sides,
        serde_json::json!(["甲", "乙"])
    );
    save(10, "新规则", "丙", None).unwrap();
    assert_eq!(book.one::<String>("SELECT rule FROM conflicts"), "原规则");
    assert_eq!(
        book.one::<i64>("SELECT at FROM conflict_verdicts ORDER BY seq DESC LIMIT 1"),
        100
    );
    let result = read();
    let current = result.get().as_ref().unwrap();
    assert_eq!(current.rule, "新规则");
    assert_eq!(current.reason, "依据");
    assert_eq!(current.sides, serde_json::json!(["丙", "乙"]));
    book.run("UPDATE conflicts SET sides=json_set(sides,'$.rule','原规则')".into());
    assert!(read().get().is_none());
    book.done();
}
