//! 归并的账：删章、重读、两台电脑、时钟往回拨、身份揭示，和归并里归这里的几样。

use std::collections::BTreeMap;

use ai7_archive::{
    AgeBasis, Attribute, Baselines, BookTime, Conclusion, ConclusionKind, Fact, Layer, Mention,
    MentionKey, MergeGroup, NewEntry, Now, Why, apply_merge, assess, changed_inputs, lexicon,
    merge_question, plan_update, read_merge_answer, resolve, revoke,
};
use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    work::{
        archive::Verdict,
        inputs::{Input, InputKind, Seen, Weight},
    },
};

use super::{Book, Draft, borrowed, groups, ids};

fn said(number: u32, chapter: ChapterId, attribute: Attribute, value: &str) -> Fact {
    Fact {
        mention: MentionKey { chapter, number },
        subject: "自拟".to_owned(),
        attribute,
        value: value.to_owned(),
        normalized: None,
        time: BookTime::default(),
        said_by: None,
        layer: Layer::Narration,
        age_basis: AgeBasis::Unknown,
        at: None,
    }
}

/// 两章各有一个张伟，程序合上记了账，编辑又说不是同一个人。
fn split(book: &Book) -> (Vec<Draft>, String, String) {
    let chapters = vec![Draft::new(&["张伟进了门。"]), Draft::new(&["张伟出了城。"])];
    let live = ids(&chapters);
    let mut people = Vec::new();
    for chapter in &chapters {
        let saved = book.save(100, &live, book.entry(chapter.id, &[&["张伟"]]));
        people.push(saved.people[&1].clone());
    }
    assert_eq!(book.settle(&chapters), 1);
    assert_eq!(groups(book.table(&chapters).get(), &chapters), [vec![0, 1]]);
    book.link(110, &people[0], &people[1], Verdict::Different);
    let found = book.table(&chapters);
    assert_eq!(groups(found.get(), &chapters), [vec![0], vec![1]]);
    let (first, second) = (people.remove(0), people.remove(0));
    (chapters, first, second)
}

#[test]
fn saying_they_differ_survives_a_reread_of_the_chapter() {
    let book = Book::new();
    let (chapters, _, second) = split(&book);
    let live = ids(&chapters);
    // 重读以后这个人多了一个称呼，章里的号也变了：还是同一个号。
    let mut entry = book.entry(chapters[1].id, &[&["老王"], &["张伟", "小张"]]);
    entry.people[0].number = 7;
    let saved = book.save(120, &live, entry);
    assert_eq!(saved.people[&2], second);
    let found = book.table(&chapters);
    assert_eq!(groups(found.get(), &chapters).len(), 3);
    assert!(found.get().people.iter().all(|one| one.records.len() == 1));
    book.done();
}

#[test]
fn saying_they_differ_survives_when_the_reread_cannot_tell_them_apart() {
    let book = Book::new();
    let (chapters, _, second) = split(&book);
    let live = ids(&chapters);
    // 重读以后这一章里分出了两个张伟：说不清哪个是原来的，哪个都不能悄悄合回去。
    let saved = book.save(
        120,
        &live,
        book.entry(chapters[1].id, &[&["张伟"], &["张伟"]]),
    );
    assert!(saved.people.values().all(|one| *one != second));
    let found = book.table(&chapters);
    assert_eq!(groups(found.get(), &chapters), [vec![0], vec![1], vec![1]]);
    // 程序自己的账照记，记了以后人还是分开的。
    book.settle(&chapters);
    assert_eq!(groups(book.table(&chapters).get(), &chapters).len(), 3);
    book.done();
}

#[test]
fn saying_they_differ_survives_the_chapter_being_deleted() {
    let book = Book::new();
    let (mut chapters, _, _) = split(&book);
    // 第二章删了，后来新添的一章里又有张伟：认不出是谁的，不合。
    chapters[1] = Draft::new(&["张伟回来了。"]);
    let live = ids(&chapters);
    book.save(120, &live, book.entry(chapters[1].id, &[&["张伟", "张工"]]));
    let found = book.table(&chapters);
    assert_eq!(groups(found.get(), &chapters), [vec![0], vec![1]]);
    assert_eq!(book.settle(&chapters), 0);
    book.done();
}

#[test]
fn saying_they_are_the_same_survives_renumbering_and_a_deleted_chapter() {
    let book = Book::new();
    let mut chapters = vec![Draft::new(&["沈知远回家。"]), Draft::new(&["墨生写字。"])];
    let live = ids(&chapters);
    let first = book.save(100, &live, book.entry(chapters[0].id, &[&["沈知远"]]));
    let second = book.save(100, &live, book.entry(chapters[1].id, &[&["墨生"]]));
    book.link(110, &first.people[&1], &second.people[&1], Verdict::Same);
    assert_eq!(groups(book.table(&chapters).get(), &chapters), [vec![0, 1]]);
    // 第二章删了重建（章号换了），重读后序号也不同：没撤的“同一人”仍算数。
    chapters[1] = Draft::new(&["墨生写字。"]);
    let mut entry = book.entry(chapters[1].id, &[&["老王"], &["墨生"]]);
    entry.people[1].number = 9;
    let saved = book.save(120, &ids(&chapters), entry);
    assert_eq!(saved.people[&9], second.people[&1]);
    let found = book.table(&chapters);
    assert_eq!(
        groups(found.get(), &chapters),
        [vec![0, 1], vec![1]],
        "墨生还是和沈知远一个人"
    );
    book.done();
}

#[test]
fn a_decision_taken_back_leaves_the_table_as_if_it_was_never_made() {
    let book = Book::new();
    let chapters = vec![Draft::new(&["沈知远回家。"]), Draft::new(&["墨生写字。"])];
    let live = ids(&chapters);
    let first = book.save(100, &live, book.entry(chapters[0].id, &[&["沈知远"]]));
    let second = book.save(100, &live, book.entry(chapters[1].id, &[&["墨生"]]));
    let plain = book.table(&chapters);
    let link = book.link(110, &first.people[&1], &second.people[&1], Verdict::Same);
    assert_eq!(book.table(&chapters).get().people.len(), 1);
    book.store
        .run(move |write| revoke(write, 120, &link))
        .unwrap();
    assert_eq!(book.table(&chapters).get(), plain.get());
    book.done();
}

#[test]
fn a_program_merge_taken_apart_stays_apart_after_the_chapter_is_read_again() {
    let book = Book::new();
    let chapters = vec![Draft::new(&["张伟进了门。"]), Draft::new(&["张伟出了城。"])];
    let live = ids(&chapters);
    for chapter in &chapters {
        book.save(100, &live, book.entry(chapter.id, &[&["张伟"]]));
    }
    assert_eq!(book.settle(&chapters), 1);
    let link: String = book.one("SELECT id FROM person_links");
    book.store
        .run(move |write| revoke(write, 110, &link))
        .unwrap();
    assert_eq!(book.table(&chapters).get().people.len(), 2);
    // 第二章重读分出两个张伟，原来那个号认不出是哪个。
    let entry = book.entry(chapters[1].id, &[&["张伟"], &["张伟"]]);
    book.save(120, &live, entry);
    assert_eq!(
        groups(book.table(&chapters).get(), &chapters),
        [vec![0], vec![1], vec![1]]
    );
    book.done();
}

/// 另一台电脑读同一章得到的条目：同一个人给了另一个号。合并以后两条都在，用时刻晚的那一条。
fn other_computer(book: &Book, chapter: ChapterId, names: &str, at: i64) -> String {
    let person = format!("另一台-{names}-{at}");
    let entry = format!("另一台条目-{names}-{at}");
    let task: String = book.one("SELECT id FROM tasks");
    book.run(format!(
        "INSERT INTO archive_entries
             (id, kind, chapter, version, read_version, model, skills, task, digest, at, body)
         VALUES ('{entry}', 'chapter', '{chapter}', '版一', '版一', '自拟', '[]', '{task}',
                 x'00', {at}, '{{}}');
         INSERT INTO archive_people (entry, number, person, names)
         VALUES ('{entry}', 1, '{person}', '[\"{names}\"]');"
    ));
    person
}

#[test]
fn two_computers_reading_one_chapter_do_not_lose_what_the_editor_said() {
    let book = Book::new();
    let chapters = vec![Draft::new(&["沈知远回家。"]), Draft::new(&["墨生写字。"])];
    let live = ids(&chapters);
    let first = book.save(100, &live, book.entry(chapters[0].id, &[&["沈知远"]]));
    let second = book.save(100, &live, book.entry(chapters[1].id, &[&["墨生"]]));
    book.link(110, &first.people[&1], &second.people[&1], Verdict::Same);
    // 那一台给第二章的墨生另一个号，合并以后盖过了这一台的。
    let theirs = other_computer(&book, chapters[1].id, "墨生", 200);
    let found = book.table(&chapters);
    assert_eq!(groups(found.get(), &chapters), [vec![0, 1]]);
    assert_eq!(found.get().people[0].records[1].id, theirs);
    // 重读接着沿用现在这个号，编辑的话照样认得。
    let again = book.save(210, &live, book.entry(chapters[1].id, &[&["墨生"]]));
    assert_eq!(again.people[&1], theirs);
    assert_eq!(groups(book.table(&chapters).get(), &chapters), [vec![0, 1]]);
    book.done();
}

#[test]
fn two_computers_do_not_let_separated_namesakes_merge_again() {
    let book = Book::new();
    let (chapters, _, _) = split(&book);
    other_computer(&book, chapters[1].id, "张伟", 200);
    let found = book.table(&chapters);
    assert_eq!(groups(found.get(), &chapters), [vec![0], vec![1]]);
    assert_eq!(book.settle(&chapters), 0);
    book.done();
}

#[test]
fn turning_the_clock_back_does_not_bring_an_older_row_to_the_front() {
    let book = Book::new();
    let chapters = vec![Draft::new(&["甲。"]), Draft::new(&["乙。"])];
    let live = ids(&chapters);
    let old = book.save(1_000, &live, book.entry(chapters[0].id, &[&["沈知远"]]));
    let mut entry = book.entry(chapters[0].id, &[&["沈知远"]]);
    entry.version = "版二".to_owned();
    let new = book.save(500, &live, entry);
    assert_ne!(old.id, new.id);
    let at: i64 = book.one("SELECT at FROM archive_entries ORDER BY seq DESC LIMIT 1");
    assert_eq!(at, 1_000);
    let reader = book.store.read().unwrap();
    let current = ai7_archive::entries(
        &reader,
        &super::reading(),
        ai7_archive::EntryKind::Chapter,
        &live,
    )
    .unwrap();
    assert_eq!(current.get()[0].version, "版二");
    drop(reader);

    let other = book.save(1_000, &live, book.entry(chapters[1].id, &[&["墨生"]]));
    book.link(900, &new.people[&1], &other.people[&1], Verdict::Same);
    book.link(10, &new.people[&1], &other.people[&1], Verdict::Different);
    let at: i64 = book.one("SELECT min(at) FROM person_links");
    assert_eq!(at, 900);
    let link: String = book.one("SELECT id FROM person_links ORDER BY seq LIMIT 1");
    book.store
        .run(move |write| revoke(write, 1, &link))
        .unwrap();
    let at: i64 = book.one("SELECT at FROM person_links ORDER BY seq DESC LIMIT 1");
    assert_eq!(at, 900);
    book.done();
}

#[test]
fn an_identity_reveal_keeps_two_people_and_is_not_asked_again() {
    let book = Book::new();
    let chapters = vec![
        Draft::new(&["黑衣客和沈知远各走各路。"]),
        Draft::new(&["原来黑衣客就是沈知远。"]),
    ];
    let live = ids(&chapters);
    let mut first = book.entry(chapters[0].id, &[&["沈知远"], &["黑衣客"]]);
    for (number, value) in [(1, "县衙书办"), (2, "县衙刺客")] {
        first
            .facts
            .push(said(number, chapters[0].id, Attribute::Role, value));
    }
    let first = book.save(100, &live, first);
    let held = book.table(&chapters);
    // 问之前先让这一对进候选：共用的字不够，这里直接组问题。
    let question = vec![ai7_archive::MergeGroup {
        people: held
            .get()
            .people
            .iter()
            .map(|one| one.records.clone())
            .collect(),
        ruled_out: Vec::new(),
    }];
    let reveal = chapters[1].paragraphs[0].0;
    let answer = serde_json::json!({ "pairs": [{
        "first": first.people[&1], "second": first.people[&2], "verdict": "same_from",
        "evidence": [reveal], "revealed": reveal, "basis": "第二章说破"
    }]});
    let answers = read_merge_answer(&answer.to_string());
    let kept = chapters.clone();
    let done = book
        .store
        .run(move |write| apply_merge(write, 200, &borrowed(&kept), &question, &answers))
        .unwrap();
    assert_eq!((done.saved.len(), done.refused), (1, 0));
    let found = book.table(&chapters);
    let found = found.get();
    assert_eq!(found.people.len(), 2);
    assert!(found.candidates.is_empty() || !found.candidates[0].ruled_out.is_empty());
    assert_eq!(found.revealed[0].from.paragraph, reveal);
    assert_eq!(found.revealed[0].from.chapter, chapters[1].id);
    let inputs: i64 = book.one(&format!(
        "SELECT count(*) FROM result_inputs WHERE result = '{}' AND result_kind = 'archive'
             AND input_kind = 'paragraph' AND input = '{reveal}'",
        done.saved[0]
    ));
    assert_eq!(inputs, 1, "依据记进输入表");
    let basis: String = book.one("SELECT basis FROM person_links");
    assert_eq!(basis, "第二章说破");
    book.done();
}

#[test]
fn a_pair_told_apart_by_a_reveal_is_not_listed_as_open_again() {
    let mention = |chapter, name: &str| Mention {
        key: MentionKey { chapter, number: 1 },
        names: vec![name.to_owned()],
    };
    let (one, two) = (ChapterId::random(), ChapterId::random());
    let mentions = [mention(one, "张伟"), mention(two, "张伟")];
    let reveal = ai7_archive::MergeDecision {
        id: 1,
        first: mentions[0].key,
        second: mentions[1].key,
        verdict: ai7_archive::Verdict::SameFrom {
            chapter: two,
            paragraph: ai7_protocol::ids::ParagraphId::random(),
        },
        by: ai7_archive::DecidedBy::Model,
        basis: String::new(),
        revoked: false,
    };
    let found = resolve(&mentions, &[], &[], &[reveal]);
    assert_eq!(found.people.len(), 2, "不合");
    assert!(
        found.candidates.iter().all(|one| !one.ruled_out.is_empty()),
        "{:?}",
        found.candidates
    );
}

#[test]
fn the_editor_being_unsure_says_nothing() {
    let book = Book::new();
    let (chapters, first, second) = {
        let chapters = vec![Draft::new(&["张伟。"]), Draft::new(&["张伟。"])];
        let live = ids(&chapters);
        let one = book.save(100, &live, book.entry(chapters[0].id, &[&["张伟"]]));
        let two = book.save(100, &live, book.entry(chapters[1].id, &[&["张伟"]]));
        (chapters, one.people[&1].clone(), two.people[&1].clone())
    };
    book.link(110, &first, &second, Verdict::Unsure);
    assert_eq!(groups(book.table(&chapters).get(), &chapters), [vec![0, 1]]);
    book.done();
}

#[test]
fn a_model_answer_is_kept_only_with_evidence_that_names_the_people() {
    let book = Book::new();
    let chapters = vec![
        Draft::new(&["沈知远回家。", "天气很好。"]),
        Draft::new(&["知远写字。"]),
    ];
    let live = ids(&chapters);
    let first = book.save(100, &live, book.entry(chapters[0].id, &[&["沈知远"]]));
    let second = book.save(100, &live, book.entry(chapters[1].id, &[&["知远"]]));
    let question = merge_question(book.table(&chapters).get());
    assert_eq!(question.len(), 1, "全名和去姓的名列候选");
    assert_eq!(question[0].people.len(), 2);
    assert_eq!(question[0].people[0][0].chapter, chapters[0].id);
    let (a, b) = (&first.people[&1], &second.people[&1]);
    let answer = |evidence: Vec<String>, second: &str| {
        serde_json::json!({ "pairs": [{
            "first": a, "second": second, "verdict": "same", "evidence": evidence
        }]})
        .to_string()
    };
    let apply = |text: String| {
        let (kept, question) = (chapters.clone(), question.clone());
        let answers = read_merge_answer(&text);
        book.store
            .run(move |write| apply_merge(write, 200, &borrowed(&kept), &question, &answers))
            .unwrap()
    };
    let paragraph = |at: usize, n: usize| chapters[at].paragraphs[n].0.to_string();
    assert_eq!(apply(answer(Vec::new(), b)).refused, 1, "没给依据");
    assert_eq!(
        apply(answer(vec![paragraph(0, 1)], b)).refused,
        1,
        "段里没有称呼"
    );
    assert_eq!(apply(answer(vec![paragraph(0, 0)], "没问过")).refused, 1);
    assert!(read_merge_answer("不是 JSON").is_empty());
    assert_eq!(apply(answer(vec![paragraph(1, 0)], b)).saved.len(), 1);
    assert_eq!(book.table(&chapters).get().people.len(), 1);
    // 依据的段落改了，模型的“同一人”不再作数，要重问。
    let mut changed = chapters.clone();
    changed[1].paragraphs[0].1 = "知远在写字。".to_owned();
    assert_eq!(book.table(&changed).get().people.len(), 2);
    book.done();
}

fn asked_why(chapters: &[Draft], book: &Book) -> Vec<Why> {
    let found = book.table(chapters);
    let groups = &found.get().candidates;
    groups
        .iter()
        .flat_map(|one| &one.links)
        .map(|one| one.why)
        .collect()
}

fn one_each(book: &Book, chapters: &[Draft], names: [&str; 2]) {
    let live = ids(chapters);
    for (chapter, name) in chapters.iter().zip(names) {
        book.save(100, &live, book.entry(chapter.id, &[&[name]]));
    }
}

#[test]
fn spellings_and_shortened_forms_are_listed_but_never_merged() {
    for (names, why) in [
        (["张伟", "張偉"], Why::Variant),
        (["Ａ君", "A君"], Why::Variant),
        // 姓氏表认不得“蘧”也照样列。
        (["蘧公孙", "公孙"], Why::FullAndGiven),
        (["大牯牛", "牯牛"], Why::Suffix),
    ] {
        let book = Book::new();
        let chapters = vec![Draft::new(&["甲。"]), Draft::new(&["乙。"])];
        one_each(&book, &chapters, names);
        let found = book.table(&chapters);
        assert_eq!(found.get().people.len(), 2, "{names:?}");
        let whys = asked_why(&chapters, &book);
        assert!(whys.contains(&why), "{names:?} {whys:?}");
        book.done();
    }
}

#[test]
fn a_shortened_form_of_a_name_outside_the_surname_list_is_listed() {
    let book = Book::new();
    let chapters = vec![Draft::new(&["甲。"]), Draft::new(&["乙。"])];
    one_each(&book, &chapters, ["鮀太虚", "太虚"]);
    assert_eq!(asked_why(&chapters, &book), [Why::Suffix]);
    book.done();
}

#[test]
fn an_alias_written_in_the_text_is_listed() {
    let book = Book::new();
    let chapters = vec![
        Draft::new(&["沈知远，字墨生，是城里人。"]),
        Draft::new(&["墨生写字。"]),
    ];
    one_each(&book, &chapters, ["沈知远", "墨生"]);
    assert_eq!(asked_why(&chapters, &book), [Why::Alias]);
    book.done();
}

#[test]
fn a_rare_character_and_shared_words_about_who_they_are_are_listed() {
    let book = Book::new();
    let chapters = vec![Draft::new(&["甲。"]), Draft::new(&["乙。"])];
    let live = ids(&chapters);
    for (chapter, name) in chapters.iter().zip(["翀云", "阿翀"]) {
        let mut entry = book.entry(chapter.id, &[&[name]]);
        entry
            .facts
            .push(said(1, chapter.id, Attribute::Role, "县衙书办"));
        book.save(100, &live, entry);
    }
    assert_eq!(asked_why(&chapters, &book), [Why::SharedRare]);
    book.done();
}

#[test]
fn the_standard_name_is_the_rules_then_a_sure_full_name_then_the_earliest() {
    let chapter = |n: u32| ChapterId::random_for(n);
    let mention = |n: u32, names: &[&str]| Mention {
        key: MentionKey {
            chapter: chapter(n),
            number: 1,
        },
        names: names.iter().map(|&one| one.to_owned()).collect(),
    };
    let same = |a: &Mention, b: &Mention| ai7_archive::MergeDecision {
        id: 1,
        first: a.key,
        second: b.key,
        verdict: ai7_archive::Verdict::Same,
        by: ai7_archive::DecidedBy::Editor,
        basis: String::new(),
        revoked: false,
    };
    let names = |a: Mention, b: Mention, standard: &[&str]| {
        let decisions = [same(&a, &b)];
        let hints = ai7_archive::Hints {
            standard: standard.iter().map(|&one| one.to_owned()).collect(),
            aliases: Vec::new(),
        };
        ai7_archive::resolve_with(&[a, b], &[], &[], &decisions, &hints).people[0]
            .name
            .clone()
    };
    // “张法医”拿不准是不是名字，“沈知远”拿得准。
    let (a, b) = (mention(1, &["张法医"]), mention(2, &["沈知远"]));
    assert_eq!(names(a, b, &[]), "沈知远");
    let (a, b) = (mention(1, &["三叔"]), mention(2, &["张法医"]));
    assert_eq!(names(a, b, &[]), "三叔", "没有拿得准的全名，用最早的称呼");
    let (a, b) = (mention(1, &["沈知远"]), mention(2, &["墨生"]));
    assert_eq!(names(a, b, &["墨生"]), "墨生");
}

trait ChapterSeed {
    fn random_for(n: u32) -> Self;
}

impl ChapterSeed for ChapterId {
    fn random_for(n: u32) -> Self {
        format!("00000000-0000-4000-8000-{n:012}").parse().unwrap()
    }
}

#[test]
fn a_merge_changes_what_is_known_about_a_name_and_old_conclusions_notice() {
    let book = Book::new();
    let chapters = vec![Draft::new(&["沈知远回家。"]), Draft::new(&["墨生写字。"])];
    let live = ids(&chapters);
    let mut people = Vec::new();
    for (chapter, (name, value)) in chapters.iter().zip([("沈知远", "回家"), ("墨生", "写字")])
    {
        let mut entry = book.entry(chapter.id, &[&[name]]);
        entry
            .facts
            .push(said(1, chapter.id, Attribute::Whereabouts, value));
        people.push(book.save(100, &live, entry).people[&1].clone());
    }
    let digest = ai7_archive::person_digest(book.table(&chapters).get(), "沈知远");
    let mut entry = book.entry(chapters[0].id, &[]);
    entry.kind = ai7_archive::EntryKind::Book;
    entry.chapter = None;
    entry.inputs = vec![Input {
        read: Seen::Person {
            name: "沈知远".to_owned(),
            digest,
        },
        weight: Weight::Decisive,
    }];
    let saved = book.save(100, &live, entry);
    let changed = || {
        let table = book.table(&chapters);
        let mut now = Now::default();
        now.set(
            InputKind::Person,
            "沈知远",
            ai7_archive::person_digest(table.get(), "沈知远"),
        );
        let reader = book.store.read().unwrap();
        changed_inputs(&reader, &super::reading(), &saved.id, &now).unwrap()
    };
    assert!(changed().is_empty());
    book.link(110, &people[0], &people[1], Verdict::Same);
    assert_eq!(changed(), [(InputKind::Person, "沈知远".to_owned())]);
    assert_eq!(reviewed(&chapters, changed()), [1]);
    book.done();
}

/// 稿子一个字没改，一条全书判断的输入表里这几样变了：排更新时哪几条待复核。
fn reviewed(chapters: &[Draft], changed: Vec<(InputKind, String)>) -> Vec<u64> {
    let book = borrowed(chapters);
    let conclusions = [Conclusion::new(1, ConclusionKind::Judgment)];
    let report = assess(
        &Baselines::all(&book),
        &book,
        &lexicon(&[]),
        &[],
        &BTreeMap::new(),
        (&[], &[]),
        &conclusions,
        false,
    );
    plan_update(
        &conclusions,
        &BTreeMap::new(),
        &report.conclusions,
        &Baselines::all(&book),
        &book,
        &BTreeMap::from([(1, changed)]),
    )
    .review
}

/// 每章各读一个人，交出各自的号。
fn read_each(book: &Book, chapters: &[Draft], names: &[&[&str]]) -> Vec<String> {
    let live = ids(chapters);
    chapters
        .iter()
        .zip(names)
        .map(|(chapter, &names)| {
            book.save(100, &live, book.entry(chapter.id, &[names]))
                .people[&1]
                .clone()
        })
        .collect()
}

/// 一章里的几个人，各带一条身份。
fn with_roles(book: &Book, chapter: ChapterId, people: &[(&str, &str)]) -> NewEntry {
    let names: Vec<[&str; 1]> = people.iter().map(|one| [one.0]).collect();
    let names: Vec<&[&str]> = names.iter().map(|one| &one[..]).collect();
    let mut entry = book.entry(chapter, &names);
    for (number, &(_, role)) in (1..).zip(people) {
        entry
            .facts
            .push(said(number, chapter, Attribute::Role, role));
    }
    entry
}

fn drafts(count: usize) -> Vec<Draft> {
    (0..count).map(|_| Draft::new(&["甲。"])).collect()
}

/// 哪两章的记录落在同一个人身上。
fn together(book: &Book, chapters: &[Draft], one: usize, other: usize) -> bool {
    groups(book.table(chapters).get(), chapters)
        .iter()
        .any(|person| person.contains(&one) && person.contains(&other))
}

#[test]
fn a_title_or_a_pronoun_does_not_hand_an_id_to_someone_else() {
    for title in ["先生", "他"] {
        let book = Book::new();
        let chapters = drafts(2);
        let people = read_each(&book, &chapters, &[&["王建国", title], &["老王头"]]);
        book.link(110, &people[0], &people[1], Verdict::Same);
        let entry = book.entry(chapters[0].id, &[&["赵德柱", title]]);
        let again = book.save(120, &ids(&chapters), entry);
        assert_ne!(again.people[&1], people[0], "{title}");
        assert!(!together(&book, &chapters, 0, 1), "{title}");
        book.done();
    }
    // 删掉的章里只剩称谓相同，不跨章认。
    let book = Book::new();
    let mut chapters = drafts(2);
    let people = read_each(&book, &chapters, &[&["沈知远"], &["老师"]]);
    book.link(110, &people[0], &people[1], Verdict::Same);
    chapters[1] = Draft::new(&["甲。"]);
    let entry = book.entry(chapters[1].id, &[&["赵德柱", "老师"]]);
    let new = book.save(120, &ids(&chapters), entry);
    assert_ne!(new.people[&1], people[1]);
    assert!(!together(&book, &chapters, 0, 1));
    book.done();
    // 同一章、两边都只有称谓，照旧认得。
    let book = Book::new();
    let chapters = drafts(1);
    let people = read_each(&book, &chapters, &[&["老师"]]);
    let entry = book.entry(chapters[0].id, &[&["老师"]]);
    assert_eq!(book.save(120, &ids(&chapters), entry).people[&1], people[0]);
    book.done();
}

#[test]
fn a_namesake_whose_identity_says_otherwise_gets_a_new_id() {
    // 同一章换了人：靠称呼也对不上来区分，不靠身份和生年。
    let book = Book::new();
    let chapters = drafts(1);
    let live = ids(&chapters);
    let first = book.save(100, &live, book.entry(chapters[0].id, &[&["张伟", "先生"]]));
    let second = book.save(110, &live, book.entry(chapters[0].id, &[&["李强", "先生"]]));
    assert_ne!(first.people[&1], second.people[&1], "同一章换了人");
    book.done();

    let book = Book::new();
    let mut chapters = drafts(1);
    let entry = with_roles(&book, chapters[0].id, &[("张伟", "木匠")]);
    let first = book.save(100, &ids(&chapters), entry);
    chapters[0] = Draft::new(&["甲。"]);
    let entry = with_roles(&book, chapters[0].id, &[("张伟", "县令")]);
    let second = book.save(110, &ids(&chapters), entry);
    assert_ne!(
        first.people[&1], second.people[&1],
        "删掉的章里是另一个张伟"
    );
    book.done();
}

#[test]
fn the_same_person_worded_differently_is_still_recognised() {
    let book = Book::new();
    let chapters = drafts(2);
    let live = ids(&chapters);
    let first = book.save(
        100,
        &live,
        with_roles(&book, chapters[0].id, &[("老张", "木匠")]),
    );
    let second = book.save(100, &live, book.entry(chapters[1].id, &[&["张建国"]]));
    book.link(110, &first.people[&1], &second.people[&1], Verdict::Same);
    let entry = with_roles(&book, chapters[0].id, &[("老张", "老木匠")]);
    let again = book.save(120, &live, entry);
    assert_eq!(again.people[&1], first.people[&1]);
    assert_eq!(groups(book.table(&chapters).get(), &chapters), [vec![0, 1]]);
    // 另一台电脑读同一章，身份又是一种写法。
    let theirs = other_computer(&book, chapters[0].id, "老张", 200);
    book.run(format!(
        "INSERT INTO facts (entry, number, person, subject, attribute, value, layer, age_basis)
         VALUES ('另一台条目-老张-200', 1, '{theirs}', '老张', 'role', '做木工的', 'narration',
                 'unknown')"
    ));
    assert_eq!(groups(book.table(&chapters).get(), &chapters), [vec![0, 1]]);
    book.done();
}

#[test]
fn separated_namesakes_stay_apart_when_the_chapter_of_one_is_deleted() {
    let book = Book::new();
    let mut chapters = drafts(3);
    let live = ids(&chapters);
    let first = book.save(
        100,
        &live,
        with_roles(&book, chapters[0].id, &[("张伟", "木匠")]),
    );
    book.save(
        100,
        &live,
        with_roles(&book, chapters[1].id, &[("张伟", "县令")]),
    );
    let third = book.save(100, &live, book.entry(chapters[2].id, &[&["老伟"]]));
    book.link(110, &first.people[&1], &third.people[&1], Verdict::Same);
    assert_eq!(
        groups(book.table(&chapters).get(), &chapters),
        [vec![0, 2], vec![1]]
    );
    chapters.remove(0);
    assert_eq!(
        groups(book.table(&chapters).get(), &chapters),
        [vec![0], vec![1]],
        "县令和认作老伟的木匠不许合到一起"
    );
    book.done();
}

#[test]
fn two_namesakes_read_back_as_one_do_not_chain_what_was_said_of_each() {
    // 一回编辑说过两人不是同一个；一回没说，但两人同条出现过、重读只剩认得出的一个。
    for told_apart in [true, false] {
        let book = Book::new();
        let chapters = drafts(3);
        let live = ids(&chapters);
        let two = [("张伟", "木匠"), ("张伟", "县令")];
        let both = book.save(100, &live, with_roles(&book, chapters[0].id, &two));
        let ink = book.save(100, &live, book.entry(chapters[1].id, &[&["墨生"]]));
        let black = book.save(100, &live, book.entry(chapters[2].id, &[&["黑衣客"]]));
        if told_apart {
            book.link(110, &both.people[&1], &both.people[&2], Verdict::Different);
        }
        book.link(110, &both.people[&1], &ink.people[&1], Verdict::Same);
        book.link(110, &both.people[&2], &black.people[&1], Verdict::Same);
        assert!(!together(&book, &chapters, 1, 2));
        let entry = if told_apart {
            book.entry(chapters[0].id, &[&["张伟"]])
        } else {
            with_roles(&book, chapters[0].id, &two[..1])
        };
        book.save(120, &live, entry);
        assert!(!together(&book, &chapters, 1, 2), "{told_apart}");
        book.done();
    }
}

#[test]
fn an_id_used_again_while_its_chapter_was_deleted_is_one_person() {
    // 章删了、新章沿用了号、再撤销删章：同一个号在两章里。
    let book = Book::new();
    let chapters = drafts(1);
    read_each(&book, &chapters, &[&["张伟"]]);
    let new = drafts(1);
    read_each(&book, &new, &[&["张伟"]]);
    let both = [chapters[0].clone(), new[0].clone()];
    book.settle(&both);
    book.settle(&both);
    assert_eq!(groups(book.table(&both).get(), &both), [vec![0, 1]]);
    book.done();

    for verdict in [Verdict::Same, Verdict::Different] {
        let book = Book::new();
        let old = drafts(2);
        let people = read_each(&book, &old, &[&["墨生"], &["沈知远"]]);
        let new = Draft::new(&["甲。"]);
        let live = [old[1].id, new.id];
        let entry = book.entry(new.id, &[&["墨生"]]);
        let reused = book.save(120, &live, entry).people[&1].clone();
        assert_eq!(reused, people[0]);
        book.link(130, &reused, &people[1], verdict);
        let all = [old[0].clone(), old[1].clone(), new];
        book.settle(&all);
        let wanted: &[Vec<usize>] = match verdict {
            Verdict::Same => &[vec![0, 1, 2]],
            _ => &[vec![0, 2], vec![1]],
        };
        assert_eq!(groups(book.table(&all).get(), &all), wanted, "{verdict:?}");
        book.done();
    }
}

#[test]
fn taking_one_namesake_out_then_deleting_the_first_chapter_keeps_the_rest_together() {
    let book = Book::new();
    let mut chapters = drafts(6);
    let people = read_each(&book, &chapters, &[&["张伟"][..]; 6]);
    book.settle(&chapters);
    book.link(110, &people[3], &people[1], Verdict::Different);
    assert_eq!(
        groups(book.table(&chapters).get(), &chapters),
        [vec![0, 1, 2, 4, 5], vec![3]]
    );
    chapters.remove(0);
    for _ in 0..2 {
        assert_eq!(
            groups(book.table(&chapters).get(), &chapters),
            [vec![0, 1, 3, 4], vec![2]]
        );
        book.settle(&chapters);
    }
    book.done();
}

#[test]
fn another_computers_reading_of_one_chapter_stays_with_the_rest() {
    let book = Book::new();
    let chapters = drafts(4);
    let people = read_each(&book, &chapters, &[&["张伟"][..]; 4]);
    book.settle(&chapters);
    book.link(110, &people[3], &people[0], Verdict::Different);
    other_computer(&book, chapters[1].id, "张伟", 200);
    assert_eq!(
        groups(book.table(&chapters).get(), &chapters),
        [vec![0, 1, 2], vec![3]]
    );
    book.done();
}

#[test]
fn after_a_chapter_is_deleted_reading_an_unchanged_one_changes_nothing() {
    let book = Book::new();
    let mut chapters = drafts(3);
    let people = read_each(&book, &chapters, &[&["张伟"][..]; 3]);
    chapters.remove(1);
    for at in [120, 130, 140] {
        let entry = book.entry(chapters[0].id, &[&["张伟"]]);
        let again = book.save(at, &ids(&chapters), entry);
        assert_eq!((again.changed, &again.people[&1]), (false, &people[0]));
    }
    book.done();
}

#[test]
fn the_word_said_later_wins_whichever_row_was_copied_in_first() {
    let rows = [("different", 200), ("same", 150)];
    for order in [[rows[0], rows[1]], [rows[1], rows[0]]] {
        let book = Book::new();
        let chapters = drafts(2);
        let people = read_each(&book, &chapters, &[&["沈知远"], &["墨生"]]);
        for (verdict, at) in order {
            book.run(format!(
                "INSERT INTO person_links (id, first, second, verdict, decided_by, basis, at)
                 VALUES ('{verdict}', '{}', '{}', '{verdict}', 'editor', '', {at})",
                people[0], people[1]
            ));
        }
        assert!(!together(&book, &chapters, 0, 1), "{order:?}");
        book.done();
    }
}

/// 第一章两个人，第二章说破。模型照这一段记了身份揭示。
struct Unmasked {
    book: Book,
    chapters: Vec<Draft>,
    people: [String; 2],
}

impl Unmasked {
    fn new() -> Self {
        let book = Book::new();
        let chapters = vec![
            Draft::new(&["黑衣客和沈知远各走各路。"]),
            Draft::new(&["原来黑衣客就是沈知远。"]),
        ];
        let entry = book.entry(chapters[0].id, &[&["沈知远"], &["黑衣客"]]);
        let saved = book.save(100, &ids(&chapters), entry);
        let people = [saved.people[&1].clone(), saved.people[&2].clone()];
        let this = Self {
            book,
            chapters,
            people,
        };
        let reveal = this.chapters[1].paragraphs[0].0;
        assert_eq!(this.answer(&this.chapters, "same_from", reveal), 1);
        assert_eq!(this.book.table(&this.chapters).get().revealed.len(), 1);
        this
    }

    /// 模型对这一对答一句，依据是 `evidence` 这一段。交出记了几条。
    fn answer(&self, chapters: &[Draft], verdict: &str, evidence: ParagraphId) -> usize {
        let held = self.book.table(&self.chapters);
        let records = held.get().people.iter().flat_map(|one| &one.records);
        let question = vec![MergeGroup {
            people: records.map(|one| vec![one.clone()]).collect(),
            ruled_out: Vec::new(),
        }];
        let answer = serde_json::json!({ "pairs": [{
            "first": self.people[0], "second": self.people[1], "verdict": verdict,
            "evidence": [evidence], "revealed": evidence
        }]});
        let answers = read_merge_answer(&answer.to_string());
        let kept = chapters.to_vec();
        self.book
            .store
            .run(move |write| apply_merge(write, 200, &borrowed(&kept), &question, &answers))
            .unwrap()
            .saved
            .len()
    }

    fn reopened(&self, chapters: &[Draft]) -> bool {
        asked_why(chapters, &self.book).contains(&Why::Reopened)
    }
}

#[test]
fn a_reveal_is_no_longer_listed_after_the_editor_says_otherwise_or_it_is_taken_back() {
    let it = Unmasked::new();
    let [a, b] = &it.people;
    it.book.link(300, a, b, Verdict::Different);
    assert!(it.book.table(&it.chapters).get().revealed.is_empty());
    it.book.done();

    let it = Unmasked::new();
    let link: String = it.book.one("SELECT id FROM person_links");
    it.book
        .store
        .run(move |write| revoke(write, 300, &link))
        .unwrap();
    assert!(it.book.table(&it.chapters).get().revealed.is_empty());
    it.book.done();
}

#[test]
fn a_reveal_whose_paragraph_is_gone_or_rewritten_is_asked_again() {
    let it = Unmasked::new();
    assert!(!it.reopened(&it.chapters));
    let gone = it.chapters[..1].to_vec();
    let mut rewritten = it.chapters.clone();
    rewritten[1].paragraphs[0].1 = "黑衣客到底是谁，沈知远也说不上来。".to_owned();
    for changed in [gone, rewritten] {
        let found = it.book.table(&changed);
        assert!(found.get().revealed.is_empty());
        assert_eq!(found.get().people.len(), 2);
        assert!(it.reopened(&changed));
    }
    // 重问过了、答拿不准的，不再一直问。
    let mut rewritten = it.chapters.clone();
    rewritten[1].paragraphs[0].1 = "黑衣客到底是谁，沈知远也说不上来。".to_owned();
    assert_eq!(
        it.answer(&rewritten, "unsure", rewritten[1].paragraphs[0].0),
        1
    );
    assert!(!it.reopened(&rewritten));
    it.book.done();
}

#[test]
fn a_later_answer_from_the_model_counts_after_an_outdated_or_unsure_one() {
    let it = Unmasked::new();
    let both = it.chapters[0].paragraphs[0].0;
    let mut chapters = it.chapters.clone();
    // 揭示依据的段改了；重问以后答同一人。
    chapters[1].paragraphs[0].1 = "原来黑衣客正是沈知远。".to_owned();
    assert_eq!(it.answer(&chapters, "same", both), 1);
    assert_eq!(it.book.table(&chapters).get().people.len(), 1);
    // 依据段又改了一个字：散开、重问，同样的话再答一次要算数。
    chapters[0].paragraphs[0].1 = "黑衣客和沈知远各走各的路。".to_owned();
    assert_eq!(it.book.table(&chapters).get().people.len(), 2);
    assert_eq!(it.answer(&chapters, "same", both), 1);
    assert_eq!(it.book.table(&chapters).get().people.len(), 1);
    it.book.done();

    for (first, second, people) in [("unsure", "same", 1), ("different", "same", 2)] {
        let book = Book::new();
        let chapters = vec![
            Draft::new(&["沈知远回家。"]),
            Draft::new(&["墨生就是沈知远。"]),
        ];
        let ids = read_each(&book, &chapters, &[&["沈知远"], &["墨生"]]);
        let it = Unmasked {
            people: [ids[0].clone(), ids[1].clone()],
            book,
            chapters,
        };
        let proof = it.chapters[1].paragraphs[0].0;
        assert_eq!(it.answer(&it.chapters, first, proof), 1);
        assert_eq!(it.answer(&it.chapters, second, proof), 1);
        assert_eq!(
            it.book.table(&it.chapters).get().people.len(),
            people,
            "{first} {second}"
        );
        it.book.done();
    }
}

#[test]
fn taking_namesakes_apart_changes_what_is_known_about_the_name() {
    for editor in [false, true] {
        let book = Book::new();
        let chapters = drafts(2);
        let live = ids(&chapters);
        let mut people = Vec::new();
        for (chapter, place) in chapters.iter().zip(["北京", "上海"]) {
            let mut entry = book.entry(chapter.id, &[&["张伟"]]);
            entry
                .facts
                .push(said(1, chapter.id, Attribute::Whereabouts, place));
            people.push(book.save(100, &live, entry).people[&1].clone());
        }
        assert_eq!(book.settle(&chapters), 1);
        let digest = || ai7_archive::person_digest(book.table(&chapters).get(), "张伟");
        let merged = digest();
        if editor {
            book.link(110, &people[0], &people[1], Verdict::Different);
        } else {
            let link: String = book.one("SELECT id FROM person_links");
            book.store
                .run(move |write| revoke(write, 110, &link))
                .unwrap();
        }
        assert_eq!(book.table(&chapters).get().people.len(), 2);
        assert_ne!(digest(), merged, "{editor}");
        let apart = vec![(InputKind::Person, "张伟".to_owned())];
        assert_eq!(reviewed(&chapters, apart), [1]);
        book.done();
    }
}

#[test]
fn the_namesake_left_over_is_not_taken_for_the_one_recognised() {
    let book = Book::new();
    let chapters = drafts(3);
    let live = ids(&chapters);
    let two = book.entry(chapters[0].id, &[&["张伟", "大张"], &["张伟"]]);
    let both = book.save(100, &live, two);
    let ink = book.save(100, &live, book.entry(chapters[1].id, &[&["墨生"]]));
    let black = book.save(100, &live, book.entry(chapters[2].id, &[&["黑衣客"]]));
    book.link(110, &both.people[&1], &ink.people[&1], Verdict::Same);
    book.link(110, &both.people[&2], &black.people[&1], Verdict::Same);
    book.link(110, &both.people[&1], &both.people[&2], Verdict::Different);
    // 重读只剩叫“大张”的那一个：另一个张伟说过不是他，不能认成他。
    let entry = book.entry(chapters[0].id, &[&["张伟", "大张"]]);
    assert_eq!(book.save(120, &live, entry).people[&1], both.people[&1]);
    assert!(together(&book, &chapters, 0, 1));
    assert!(!together(&book, &chapters, 1, 2));
    book.done();
}

#[test]
fn the_editors_reveal_is_not_listed_once_its_paragraph_is_gone() {
    let it = Unmasked::new();
    it.book.run(
        "INSERT INTO person_links (id, first, second, verdict, revealed, decided_by, basis, at)
         SELECT '编辑', first, second, verdict, revealed, 'editor', '', at + 1 FROM person_links"
            .to_owned(),
    );
    assert_eq!(it.book.table(&it.chapters).get().revealed.len(), 1);
    let found = it.book.table(&it.chapters[..1]);
    assert!(found.get().revealed.is_empty());
    // 编辑的话不拿去重问。
    assert!(!it.reopened(&it.chapters[..1]));
    it.book.done();
}

#[test]
fn an_outdated_reveal_does_not_let_the_namesakes_merge_by_themselves() {
    let book = Book::new();
    let chapters = vec![
        Draft::new(&["张伟进了门。"]),
        Draft::new(&["原来两个张伟是一个。"]),
    ];
    let people = read_each(&book, &chapters, &[&["张伟"], &["张伟"]]);
    let it = Unmasked {
        people: [people[0].clone(), people[1].clone()],
        book,
        chapters,
    };
    let reveal = it.chapters[1].paragraphs[0].0;
    assert_eq!(it.answer(&it.chapters, "same_from", reveal), 1);
    let mut rewritten = it.chapters.clone();
    rewritten[1].paragraphs[0].1 = "两个张伟到底是不是一个，没人说得准。".to_owned();
    assert_eq!(it.book.table(&rewritten).get().people.len(), 2);
    assert!(it.reopened(&rewritten));
    it.book.done();
}

#[test]
fn another_computers_id_survives_rebuilding_the_chapter() {
    let book = Book::new();
    let mut chapters = drafts(2);
    let people = read_each(&book, &chapters, &[&["沈知远"], &["墨生"]]);
    book.link(110, &people[0], &people[1], Verdict::Same);
    let other = other_computer(&book, chapters[1].id, "墨生", 200);
    chapters[1] = Draft::new(&["墨生写字。"]);
    let saved = book.save(
        210,
        &ids(&chapters),
        book.entry(chapters[1].id, &[&["墨生"]]),
    );
    assert_eq!(saved.people[&1], other);
    assert!(together(&book, &chapters, 0, 1));
    book.done();
}

#[test]
fn a_reveal_follows_its_paragraph_to_a_new_chapter() {
    let mut it = Unmasked::new();
    let moved = it.chapters.remove(1);
    it.chapters[0].paragraphs.extend(moved.paragraphs);
    let table = it.book.table(&it.chapters);
    assert_eq!(table.get().revealed[0].from.chapter, it.chapters[0].id);
    it.book.done();
}
