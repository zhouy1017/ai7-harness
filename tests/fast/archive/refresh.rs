//! 改过稿以后：给不给模型、动哪几章、问什么、哪些旧结论要重审。

use std::collections::{BTreeMap, BTreeSet};

use ai7_archive::{
    AgeBasis, Attribute, Baselines, BookTime, ChapterGrade, Conclusion, ConclusionKind, EntryKind,
    Fact, Fate, Freshness, Layer, Level, ListChange, MentionKey, Now, Plan, Report, Stance,
    Structured, UpdateAnswer, UpdateQuestion, assess, changed_inputs, chapter_inputs,
    chapter_list_input, due, for_model, lexicon, plan_update, settle_update, unplaced,
};
use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    work::{
        inputs::{Input, InputKind, ResultRef, Seen, Weight},
        keys::{Digest, Vote},
        samples::sample,
    },
};
use ai7_runtime::gate::{Question, Via, text_digest};

use super::{Book, Draft, borrowed, ids, reading};

fn book() -> Vec<Draft> {
    let filler = "他沿着河走了很久，直到天色暗下来，才想起要回去。";
    [
        "沈知远今年十七岁。",
        "沈知远在县城读书。",
        "墨生开了一家铺子。",
        "第二年春天墨生走了。",
    ]
    .into_iter()
    .map(|first| Draft::new(&[first, filler, filler, filler, filler, filler]))
    .collect()
}

fn judge(before: &[Draft], after: &[Draft], conclusions: &[Conclusion], facts: &[Fact]) -> Report {
    let (before, after) = (borrowed(before), borrowed(after));
    assess(
        &Baselines::all(&before),
        &after,
        &lexicon(&["沈知远", "墨生", "沈文远"]),
        &[],
        &BTreeMap::new(),
        (facts, facts),
        conclusions,
        false,
    )
}

/// 四条旧结论：章条目、指着第一段的发现、涉及先后的全书层、用过沈知远事实的全书判断。
fn conclusions(before: &[Draft]) -> Vec<Conclusion> {
    let mut entry = Conclusion::new(1, ConclusionKind::ChapterEntry);
    entry.chapters = vec![before[1].id];
    let mut finding = Conclusion::new(2, ConclusionKind::Finding);
    finding.paragraphs = vec![before[0].paragraphs[0].0];
    let mut order = Conclusion::new(3, ConclusionKind::BookLayer);
    order.ordered = true;
    order.chapters = vec![before[2].id, before[3].id];
    let mut judgment = Conclusion::new(4, ConclusionKind::Judgment);
    judgment.people = vec!["沈知远".to_owned()];
    vec![entry, finding, order, judgment]
}

fn texts() -> BTreeMap<u64, String> {
    (1..=4).map(|key| (key, format!("旧结论{key}"))).collect()
}

/// 要重审的是哪几条。
fn again(report: &Report) -> BTreeSet<u64> {
    let found = report.conclusions.iter();
    found
        .filter(|one| one.fate != Fate::Keep)
        .map(|one| one.key)
        .collect()
}

#[test]
fn a_rename_brings_back_what_quoted_or_used_the_name() {
    let before = book();
    let mut after = before.clone();
    after[0].paragraphs[0].1 = "沈文远今年十七岁。".to_owned();
    let conclusions = conclusions(&before);
    let report = judge(&before, &after, &conclusions, &[]);
    assert_eq!(again(&report), [2, 4].into());
    let plan = plan_update(
        &conclusions,
        &texts(),
        &report.conclusions,
        &Baselines::all(&borrowed(&before)),
        &borrowed(&after),
        &BTreeMap::new(),
    );
    assert_eq!(plan.ask.len(), 2, "发现一张，全书判断一张");
    for ask in &plan.ask {
        assert_eq!(ask.changes.len(), 1, "只发改过的那一段的旧文新文");
        assert_eq!(ask.changes[0].before.as_deref(), Some("沈知远今年十七岁。"));
        assert_eq!(ask.items.len(), 1);
    }
    assert_eq!(plan.ask[0].items[0].cited, [before[0].paragraphs[0].0]);
}

#[test]
fn swapped_chapters_are_asked_with_their_order_and_no_text() {
    let before = book();
    let after = vec![
        before[0].clone(),
        before[1].clone(),
        before[3].clone(),
        before[2].clone(),
    ];
    let conclusions = conclusions(&before);
    let report = judge(&before, &after, &conclusions, &[]);
    assert!(again(&report).contains(&3));
    let plan = plan_update(
        &conclusions,
        &texts(),
        &report.conclusions,
        &Baselines::all(&borrowed(&before)),
        &borrowed(&after),
        &BTreeMap::new(),
    );
    assert!(plan.ask.iter().all(|one| one.changes.is_empty()));
    let ask = plan
        .ask
        .iter()
        .find(|one| one.items.iter().any(|item| item.key == 3));
    let ask = ask.unwrap();
    let moved: Vec<(u32, u32)> = ask
        .order
        .iter()
        .map(|one| (one.before, one.after))
        .collect();
    assert_eq!(moved, [(4, 3), (3, 4)]);
}

#[test]
fn nothing_changed_or_only_paragraphs_moved_asks_nothing() {
    let before = book();
    let mut moved = before.clone();
    moved[0].paragraphs.swap(0, 1);
    for after in [before.clone(), moved] {
        let conclusions = conclusions(&before);
        let report = judge(&before, &after, &conclusions, &[]);
        let plan = plan_update(
            &conclusions,
            &texts(),
            &report.conclusions,
            &Baselines::all(&borrowed(&before)),
            &borrowed(&after),
            &BTreeMap::new(),
        );
        assert!(plan.ask.is_empty(), "没有正文、没有章序就不去问");
    }
}

#[test]
fn a_repeated_line_added_elsewhere_is_what_gets_sent() {
    let before = book();
    let mut after = before.clone();
    let line = after[0].paragraphs[0].1.clone();
    let id = ai7_protocol::ids::ParagraphId::random();
    after[1].paragraphs.push((id, line));
    let mut conclusions = conclusions(&before);
    conclusions[0].not_found = vec!["十七岁".to_owned()];
    let report = judge(&before, &after, &conclusions, &[]);
    assert_eq!(again(&report), [1, 4].into(), "当时搜不到的现在有了");
    let plan = plan_update(
        &conclusions,
        &texts(),
        &report.conclusions,
        &Baselines::all(&borrowed(&before)),
        &borrowed(&after),
        &BTreeMap::new(),
    );
    assert!(sent(&plan).contains(&id));
}

#[test]
fn correcting_an_earlier_part_brings_back_what_used_the_fact() {
    let before = book();
    let mut after = before.clone();
    after[0].paragraphs[0].1 = "沈知远今年十九岁。".to_owned();
    let age = |value: &str| Fact {
        mention: MentionKey {
            chapter: before[0].id,
            number: 1,
        },
        subject: "沈知远".to_owned(),
        attribute: Attribute::Age,
        value: value.to_owned(),
        normalized: None,
        time: BookTime::default(),
        said_by: None,
        layer: Layer::Narration,
        age_basis: AgeBasis::Unknown,
        at: None,
    };
    let mut conclusions = conclusions(&before);
    conclusions[0].facts = vec![age("十七").content()];
    let (old, new) = ([age("十七")], [age("十九")]);
    let (was, now) = (borrowed(&before), borrowed(&after));
    let report = assess(
        &Baselines::all(&was),
        &now,
        &lexicon(&["沈知远"]),
        &[],
        &BTreeMap::new(),
        (&old, &new),
        &conclusions,
        false,
    );
    assert_eq!(again(&report), [1, 2, 4].into());
}

#[test]
fn a_void_conclusion_starts_over_and_missing_answers_are_not_agreement() {
    let before = book();
    let mut after = before.clone();
    for (_, text) in &mut after[1].paragraphs {
        *text = "这一章整个重写了，换了一套说法和情节。".to_owned();
    }
    let conclusions = conclusions(&before);
    let report = judge(&before, &after, &conclusions, &[]);
    let plan = plan_update(
        &conclusions,
        &texts(),
        &report.conclusions,
        &Baselines::all(&borrowed(&before)),
        &borrowed(&after),
        &BTreeMap::new(),
    );
    assert!(plan.redo.contains(&1), "作废的从头问");
    assert!(asked(&plan).iter().all(|key| !plan.redo.contains(key)));

    let mut after = before.clone();
    after[0].paragraphs[0].1 = "沈知远今年十九岁。".to_owned();
    let report = judge(&before, &after, &conclusions, &[]);
    let asks = plan_update(
        &conclusions,
        &texts(),
        &report.conclusions,
        &Baselines::all(&borrowed(&before)),
        &borrowed(&after),
        &BTreeMap::new(),
    )
    .ask;
    // 发现和全书判断各一张。
    let settle = |said: &[UpdateAnswer]| {
        let all = asks.iter().flat_map(|one| settle_update(one, said));
        all.collect::<BTreeMap<_, _>>()
    };
    let answer = |key, stance, evidence| UpdateAnswer {
        key,
        stance,
        evidence,
    };
    let fresh = after[0].paragraphs[0].0;
    let said = [answer(2, Stance::Keep, Vec::new())];
    let found = settle(&said);
    assert_eq!(
        found[&2],
        Stance::Insufficient,
        "引用的段落改了，没有新依据不能维持"
    );
    assert_eq!(found[&4], Stance::Insufficient, "漏答的");
    let said = [answer(2, Stance::Keep, vec![fresh])];
    assert_eq!(settle(&said)[&2], Stance::Keep);
}

#[test]
fn two_ways_of_moving_chapters_give_two_keys() {
    let chapters = book();
    let order = sample("normal").order;
    let key = |arranged: &[Draft]| {
        let mut item = Conclusion::new(3, ConclusionKind::BookLayer);
        item.ordered = true;
        item.chapters = ids(&chapters);
        let plan = planned(
            &Baselines::all(&borrowed(&chapters)),
            arranged,
            &[item],
            (&[], &[]),
        );
        let read = &one(&plan).read;
        assert_eq!(read, &[chapter_list_input(&borrowed(arranged))]);
        assert!(matches!(read[0].read, Seen::ChapterList { .. }));
        assert_eq!(read[0].weight, Weight::Decisive);
        let question = Question {
            order: &order,
            draft: &[],
            spans: &[],
            read,
            update: None,
            versions: &BTreeSet::new(),
            rules: &BTreeSet::new(),
            vote: Vote::FIRST,
        };
        let via = Via {
            provider: "自拟",
            line: "自拟",
            model: "自拟",
        };
        question.keys(&via).unwrap().result
    };
    let [a, b, c, d] = <[Draft; 4]>::try_from(chapters.clone()).unwrap();
    let one = [b.clone(), a.clone(), c.clone(), d.clone()];
    let two = [a.clone(), b.clone(), d.clone(), c.clone()];
    assert_ne!(key(&one), key(&two));
}

#[test]
fn each_decisive_input_that_changed_is_found_and_reference_ones_are_not() {
    let book = Book::new();
    let draft = Draft::new(&["甲。"]);
    let digest = |text: &str| text_digest(text);
    let mut entry = book.entry(draft.id, &[]);
    let seen = [
        (
            Seen::ChapterList {
                digest: digest("清单"),
            },
            Weight::Decisive,
        ),
        (
            Seen::Fact {
                fact: "条/1".to_owned(),
                digest: digest("事实"),
            },
            Weight::Decisive,
        ),
        (
            Seen::Result {
                result: ResultRef::Archive {
                    entry: "别的".to_owned(),
                },
                digest: digest("结果"),
            },
            Weight::Decisive,
        ),
        (
            Seen::NotFound {
                word: "铜锁".to_owned(),
            },
            Weight::Decisive,
        ),
        (
            Seen::Paragraph {
                paragraph: draft.paragraphs[0].0,
                digest: digest("邻句"),
            },
            Weight::Reference,
        ),
    ];
    entry.inputs = seen
        .into_iter()
        .map(|(read, weight)| Input { read, weight })
        .collect();
    let saved = book.save(100, &[draft.id], entry);
    let mut now = Now::default();
    now.set(InputKind::ChapterList, "chapter_list", digest("清单"));
    now.set(InputKind::Fact, "条/1", digest("事实"));
    now.set(InputKind::Result, "archive/别的", digest("结果"));
    let changed = |now: &Now| {
        let reader = book.store.read().unwrap();
        changed_inputs(&reader, &super::reading(), &saved.id, now).unwrap()
    };
    assert!(changed(&now).is_empty());
    let mut gone = now.clone();
    gone.current.remove(&(InputKind::Fact, "条/1".to_owned()));
    assert_eq!(
        changed(&gone),
        [(InputKind::Fact, "条/1".to_owned())],
        "现在没有了的也是变了"
    );
    for (kind, input) in [
        (InputKind::ChapterList, "chapter_list"),
        (InputKind::Fact, "条/1"),
        (InputKind::Result, "archive/别的"),
    ] {
        let mut now = now.clone();
        now.set(kind, input, digest("改了"));
        assert_eq!(changed(&now), [(kind, input.to_owned())]);
    }
    now.found.insert("铜锁".to_owned());
    assert_eq!(changed(&now), [(InputKind::NotFound, "铜锁".to_owned())]);
    let _: Digest = digest("");
    book.done();
}

#[test]
fn stale_entries_are_given_with_a_note_and_void_ones_are_not() {
    let book = Book::new();
    let drafts: Vec<Draft> = (0..5).map(|_| Draft::new(&["甲。"])).collect();
    let live = ids(&drafts);
    for draft in &drafts[..4] {
        book.save(100, &live, book.entry(draft.id, &[]));
    }
    let levels = [
        Level::Untouched,
        Level::Minor,
        Level::Changed,
        Level::Rewritten,
        Level::Untouched,
    ];
    let report = report(&live, &levels);
    let reader = book.store.read().unwrap();
    let held = for_model(&reader, &reading(), EntryKind::Chapter, &report).unwrap();
    let found: Vec<(Freshness, bool)> = held
        .get()
        .iter()
        .map(|one| (one.freshness, one.entry.is_some()))
        .collect();
    assert_eq!(
        found,
        [
            (Freshness::Fresh, true),
            (Freshness::Minor, true),
            (Freshness::Stale, true),
            (Freshness::Void, false),
            (Freshness::Missing, false),
        ]
    );
    drop(reader);
    book.done();
}

fn report(live: &[ChapterId], levels: &[Level]) -> Report {
    Report {
        chapters: live
            .iter()
            .zip(levels)
            .map(|(&chapter, &level)| ChapterGrade {
                chapter,
                level,
                moved: false,
                unchecked: Vec::new(),
            })
            .collect(),
        removed: Vec::new(),
        verdict: ai7_archive::BookVerdict::Update,
        conclusions: Vec::new(),
    }
}

#[test]
fn only_automatic_refresh_waits_ten_quiet_minutes() {
    let before: Vec<Draft> = (0..3).map(|_| Draft::new(&["甲。", "乙。"])).collect();
    let mut after = before.clone();
    after
        .iter_mut()
        .for_each(|one| one.paragraphs[0].1 = "丙。".to_owned());
    let live = ids(&before);
    let texts = (&borrowed(&before)[..], &borrowed(&after)[..]);
    let report = report(&live, &[Level::Changed, Level::Rewritten, Level::Changed]);
    let now = 10_000;
    let changed_at = BTreeMap::from([
        (live[0], now - 599),
        (live[1], now - 600),
        // 时钟往回拨过：改动时刻在将来。
        (live[2], now + 5_000),
    ]);
    let automatic = due(&report, texts, &changed_at, now, true);
    assert_eq!(
        (automatic.update, automatic.reread),
        (vec![], vec![live[1]])
    );
    let asked = due(&report, texts, &changed_at, now, false);
    assert_eq!(asked.update, [live[0], live[2]]);

    // 只挪了段、一个字没改的章，没有正文可发。
    let mut moved = before.clone();
    moved[0].paragraphs.swap(0, 1);
    let texts = (&borrowed(&before)[..], &borrowed(&moved)[..]);
    let asked = due(&report, texts, &changed_at, now, false);
    assert!(asked.update.is_empty(), "{:?}", asked.update);
}

#[test]
fn a_short_line_that_moved_is_told_as_unplaced() {
    let filler = "他沿着河走了很久，直到天色暗下来。";
    let before = vec![Draft::new(&[
        "好。",
        filler,
        "不好。",
        "天黑了，他回家去了。",
    ])];
    let mut after = before.clone();
    after[0].paragraphs.swap(0, 2);
    // 返稿没有旧段号。
    for (id, _) in &mut after[0].paragraphs {
        *id = ai7_protocol::ids::ParagraphId::random();
    }
    let found = unplaced(&borrowed(&before), &borrowed(&after));
    assert!(found.contains_key(&before[0].id), "{found:?}");
    assert!(unplaced(&borrowed(&before), &borrowed(&before)).is_empty());
}

/// 照 `before` 判去留，再排更新。
fn planned(
    before: &Baselines,
    after: &[Draft],
    conclusions: &[Conclusion],
    facts: (&[Fact], &[Fact]),
) -> Plan {
    let after = borrowed(after);
    let report = assess(
        before,
        &after,
        &lexicon(&["沈知远", "墨生"]),
        &[],
        &BTreeMap::new(),
        facts,
        conclusions,
        false,
    );
    plan_update(
        conclusions,
        &texts(),
        &report.conclusions,
        before,
        &after,
        &BTreeMap::new(),
    )
}

/// 只有一张问题。
fn one(plan: &Plan) -> &UpdateQuestion {
    assert_eq!(plan.ask.len(), 1, "{plan:?}");
    &plan.ask[0]
}

fn asked(plan: &Plan) -> Vec<u64> {
    let items = plan.ask.iter().flat_map(|one| &one.items);
    items.map(|one| one.key).collect()
}

fn sent(plan: &Plan) -> Vec<ParagraphId> {
    let changes = plan.ask.iter().flat_map(|one| &one.changes);
    changes.map(|one| one.paragraph).collect()
}

#[test]
fn what_was_not_found_before_is_sent_with_the_line_that_has_it_now() {
    let before = book();
    let mut finding = Conclusion::new(1, ConclusionKind::Finding);
    finding.paragraphs = vec![before[0].paragraphs[0].0];
    let mut bare = Conclusion::new(2, ConclusionKind::Finding);
    bare.chapters = vec![before[1].id];
    let mut entry = Conclusion::new(3, ConclusionKind::ChapterEntry);
    entry.chapters = vec![before[0].id];
    let mut conclusions = vec![finding, bare, entry];
    for one in &mut conclusions {
        one.not_found = vec!["铜锁".to_owned()];
    }
    let mut after = before.clone();
    let id = ParagraphId::random();
    after[3]
        .paragraphs
        .push((id, "后来他在柜子里找到了那把铜锁。".to_owned()));
    for unrelated in [false, true] {
        if unrelated {
            after[0].paragraphs[1].1 =
                "他沿着河走了很久，直到天色黑下来，才想起要回去。".to_owned();
        }
        let was = borrowed(&before);
        let plan = planned(&Baselines::all(&was), &after, &conclusions, (&[], &[]));
        assert_eq!(asked(&plan), [1, 2, 3], "{unrelated}");
        assert!(sent(&plan).contains(&id), "{unrelated}");
        assert!(plan.keep.is_empty());
    }
}

#[test]
fn a_paragraph_moved_into_another_chapter_is_sent_to_both() {
    let before = book();
    let mut after = before.clone();
    let moved = after[0].paragraphs.remove(0);
    let id = moved.0;
    after[1].paragraphs.push(moved);
    let conclusions: Vec<Conclusion> = (1..)
        .zip(&before[..2])
        .map(|(key, chapter)| {
            let mut one = Conclusion::new(key, ConclusionKind::ChapterEntry);
            one.chapters = vec![chapter.id];
            one
        })
        .collect();
    let was = borrowed(&before);
    let plan = planned(&Baselines::all(&was), &after, &conclusions, (&[], &[]));
    assert_eq!(asked(&plan), [1, 2]);
    assert_eq!(sent(&plan), [id]);
}

#[test]
fn a_chapter_split_in_two_is_told_even_though_no_word_changed() {
    let before: Vec<Draft> = (0..20).map(|_| Draft::new(&["甲。", "乙。"])).collect();
    let mut after = before.clone();
    let tail = after[0].paragraphs.split_off(1);
    let mut new = Draft::new(&[]);
    new.paragraphs = tail;
    after.insert(1, new);
    let layer = Conclusion::new(1, ConclusionKind::BookLayer);
    let judgment = Conclusion::new(2, ConclusionKind::Judgment);
    let was = borrowed(&before);
    let plan = planned(
        &Baselines::all(&was),
        &after,
        &[layer, judgment],
        (&[], &[]),
    );
    assert_eq!(asked(&plan), [1, 2], "{plan:?}");
    assert!(plan.keep.is_empty());
    let added = ListChange {
        chapter: after[1].id,
        before: None,
        after: Some(2),
    };
    assert!(
        plan.ask.iter().all(|one| one.listed == [added]),
        "带上新增的那一章"
    );
}

#[test]
fn each_layer_is_updated_from_its_own_starting_text() {
    let before = book();
    let mut after = before.clone();
    after[0].paragraphs[0].1 = "沈知远今年十九岁。".to_owned();
    let mut judgment = Conclusion::new(1, ConclusionKind::Judgment);
    judgment.paragraphs = vec![before[0].paragraphs[0].0];
    let (was, now) = (borrowed(&before), borrowed(&after));
    // 章条目和全书层已经更新过，全书的判断还停在旧稿。
    let mut baselines = Baselines::all(&was);
    baselines.updated = &now;
    baselines.layer_updated = &now;
    let plan = planned(&baselines, &after, &[judgment], (&[], &[]));
    assert_eq!(asked(&plan), [1], "{plan:?}");
    assert_eq!(sent(&plan), [before[0].paragraphs[0].0]);
}

#[test]
fn a_conclusion_whose_facts_changed_is_marked_for_review() {
    let before = book();
    let age = |value: &str| Fact {
        mention: MentionKey {
            chapter: before[0].id,
            number: 1,
        },
        subject: "沈知远".to_owned(),
        attribute: Attribute::Age,
        value: value.to_owned(),
        normalized: None,
        time: BookTime::default(),
        said_by: None,
        layer: Layer::Narration,
        age_basis: AgeBasis::Unknown,
        at: None,
    };
    let mut layer = Conclusion::new(1, ConclusionKind::BookLayer);
    layer.people = vec!["沈知远".to_owned()];
    let mut entry = Conclusion::new(2, ConclusionKind::ChapterEntry);
    entry.chapters = vec![before[1].id];
    entry.facts = vec![age("十七").content()];
    let conclusions = [layer, entry];
    let (old, new) = ([age("十七")], [age("三十")]);
    let mut after = before.clone();
    for unrelated in [false, true] {
        if unrelated {
            after[1].paragraphs[1].1 =
                "他沿着河走了很久，直到天色黑下来，才想起要回去。".to_owned();
        }
        let was = borrowed(&before);
        let plan = planned(&Baselines::all(&was), &after, &conclusions, (&old, &new));
        assert_eq!(plan.review, [1, 2], "{unrelated} {plan:?}");
        assert!(asked(&plan).is_empty() && plan.keep.is_empty());
    }
}

#[test]
fn a_heading_level_changed_alone_does_not_leave_the_judgment_as_it_was() {
    let before: Vec<Draft> = (0..20).map(|_| Draft::new(&["甲。", "乙。"])).collect();
    let judgment = [Conclusion::new(1, ConclusionKind::Judgment)];
    let was = borrowed(&before);
    let mut now = borrowed(&before);
    now[0].level = 2;
    let report = assess(
        &Baselines::all(&was),
        &now,
        &lexicon(&[]),
        &[],
        &BTreeMap::new(),
        (&[], &[]),
        &judgment,
        false,
    );
    let plan = plan_update(
        &judgment,
        &texts(),
        &report.conclusions,
        &Baselines::all(&was),
        &now,
        &BTreeMap::new(),
    );
    assert!(plan.keep.is_empty(), "{plan:?}");
    assert_eq!(plan.review, [1]);
}

#[test]
fn the_book_layer_is_updated_from_its_own_starting_text() {
    let before = book();
    let mut updated = before.clone();
    updated[0].paragraphs[0].1 = "沈知远今年十九岁。".to_owned();
    let mut after = updated.clone();
    after[1].paragraphs[1].1 = "他沿着河走了很久，直到天色黑下来，才想起要回去。".to_owned();
    let mut layer = Conclusion::new(1, ConclusionKind::BookLayer);
    layer.paragraphs = vec![before[0].paragraphs[0].0];
    let (was, mid) = (borrowed(&before), borrowed(&updated));
    let mut baselines = Baselines::all(&was);
    baselines.updated = &mid;
    let plan = planned(&baselines, &after, &[layer], (&[], &[]));
    let id = before[0].paragraphs[0].0;
    assert!(sent(&plan).contains(&id), "{plan:?}");
    let ask = one(&plan);
    assert_eq!(ask.items[0].cited, [id]);
    assert_eq!(ask.items[0].text, "旧结论1", "问的时候带着旧结论的话");
    let said = [UpdateAnswer {
        key: 1,
        stance: Stance::Keep,
        evidence: Vec::new(),
    }];
    assert_eq!(settle_update(ask, &said), [(1, Stance::Insufficient)]);
}

#[test]
fn a_word_already_written_somewhere_the_changes_do_not_show_is_reviewed() {
    let mut before = book();
    before[3]
        .paragraphs
        .push((ParagraphId::random(), "柜子里有一把铜锁。".to_owned()));
    let mut after = before.clone();
    after[0].paragraphs[1].1 = "他沿着河走了很久，直到天色黑下来，才想起要回去。".to_owned();
    let mut entry = Conclusion::new(1, ConclusionKind::ChapterEntry);
    entry.chapters = vec![before[0].id];
    entry.not_found = vec!["铜锁".to_owned()];
    let was = borrowed(&before);
    let plan = planned(&Baselines::all(&was), &after, &[entry], (&[], &[]));
    assert_eq!(plan.review, [1], "{plan:?}");
    assert!(asked(&plan).is_empty());
}

#[test]
fn what_reading_a_chapter_saw_is_all_decisive() {
    let held = Book::new();
    let mut draft = Draft::new(&["甲。", "乙。"]);
    let mut entry = held.entry(draft.id, &[]);
    entry.inputs = chapter_inputs(&draft.chapter());
    assert!(
        entry
            .inputs
            .iter()
            .all(|one| one.weight == Weight::Decisive)
    );
    let saved = held.save(100, &[draft.id], entry);
    draft.paragraphs[1].1 = "丙。".to_owned();
    let mut now = Now::default();
    for (id, text) in &draft.paragraphs {
        now.set(InputKind::Paragraph, id.to_string(), text_digest(text));
    }
    let reader = held.store.read().unwrap();
    assert_eq!(
        changed_inputs(&reader, &super::reading(), &saved.id, &now).unwrap(),
        [(InputKind::Paragraph, draft.paragraphs[1].0.to_string())]
    );
    drop(reader);
    held.done();
}

#[test]
fn each_layer_is_asked_with_its_own_order_of_chapters() {
    let before: Vec<Draft> = (0..8).map(|_| Draft::new(&["甲。"])).collect();
    // 第一稿对调第 3、6 章，全书层更新到这一稿；现稿再对调第 6、8 位。全书判断还停在最初的稿。
    let mut updated = before.clone();
    updated.swap(2, 5);
    let mut after = updated.clone();
    after.swap(5, 7);
    let conclusions = [
        Conclusion::new(1, ConclusionKind::BookLayer),
        Conclusion::new(2, ConclusionKind::Judgment),
    ];
    let (was, mid, now) = (borrowed(&before), borrowed(&updated), borrowed(&after));
    let mut baselines = Baselines::all(&was);
    baselines.updated = &mid;
    baselines.layer_updated = &mid;
    let report = assess(
        &baselines,
        &now,
        &lexicon(&[]),
        &[],
        &BTreeMap::new(),
        (&[], &[]),
        &conclusions,
        false,
    );
    let plan = planned(&baselines, &after, &conclusions, (&[], &[]));
    assert_eq!(plan.ask.len(), 2, "{plan:?}");
    for (ask, judged) in plan.ask.iter().zip(&report.conclusions) {
        assert_eq!(ask.items.len(), 1);
        assert_eq!(ask.items[0].key, judged.key);
        let mut order = judged.order.clone();
        order.sort_by_key(|one| one.after);
        assert_eq!(ask.order, order, "{}", judged.key);
    }
}

#[test]
fn facts_that_changed_because_of_a_merge_reach_the_old_conclusion() {
    let draft = book().remove(0);
    let chapters = borrowed(std::slice::from_ref(&draft));
    let mut entry = Conclusion::new(1, ConclusionKind::ChapterEntry);
    entry.chapters = vec![draft.id];
    let conclusions = [entry];
    let report = judge(
        std::slice::from_ref(&draft),
        std::slice::from_ref(&draft),
        &conclusions,
        &[],
    );
    let planned = |changed: &[(InputKind, &str)]| {
        let changed = changed
            .iter()
            .map(|one| (one.0, one.1.to_owned()))
            .collect();
        plan_update(
            &conclusions,
            &texts(),
            &report.conclusions,
            &Baselines::all(&chapters),
            &chapters,
            &BTreeMap::from([(1, changed)]),
        )
    };
    // 正文段落的改动由分级判，判了照旧的照旧。
    assert_eq!(planned(&[(InputKind::Paragraph, "段")]).keep, [1]);
    for kind in [InputKind::Person, InputKind::Fact, InputKind::Result] {
        assert_eq!(planned(&[(kind, "沈知远")]).review, [1], "{kind:?}");
    }

    // 要更新的也一样：问题里带不出新旧事实。
    let mut after = draft.clone();
    after.paragraphs[0].1 = "沈知远回来了。".to_owned();
    let report = judge(
        std::slice::from_ref(&draft),
        std::slice::from_ref(&after),
        &conclusions,
        &[],
    );
    let after = borrowed(std::slice::from_ref(&after));
    for (kind, reviewed) in [(InputKind::Paragraph, false), (InputKind::Person, true)] {
        let plan = plan_update(
            &conclusions,
            &texts(),
            &report.conclusions,
            &Baselines::all(&chapters),
            &after,
            &BTreeMap::from([(1, vec![(kind, "沈知远".to_owned())])]),
        );
        assert_eq!(plan.review.contains(&1), reviewed, "{kind:?} {plan:?}");
    }
}

#[test]
fn a_local_shuffle_does_not_cover_a_decisive_change_of_order() {
    let before = book();
    let mut after = before.clone();
    after[1].paragraphs.swap(0, 1);
    after.swap(2, 3);
    let items = &conclusions(&before)[..1];
    let report = judge(&before, &after, items, &[]);
    assert_eq!(report.conclusions[0].fate, Fate::Update);
    let plan = plan_update(
        items,
        &texts(),
        &report.conclusions,
        &Baselines::all(&borrowed(&before)),
        &borrowed(&after),
        &BTreeMap::from([(1, vec![(InputKind::ChapterList, String::new())])]),
    );
    assert_eq!(plan.review, [1]);
}
