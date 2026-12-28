//! 认人和归并的几种走法：误读改正、同场的同名人、身份换了写法、泛称、并列的旧号。

use ai7_archive::{
    Attribute, BookTime, Event, Fact, Layer, MentionKey, MergeGroup, NewEntry, Why, apply_merge,
    read_merge_answer,
};
use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    work::archive::Verdict,
};

use super::{Book, Draft, borrowed, groups, ids};

fn drafts(count: usize) -> Vec<Draft> {
    (0..count).map(|_| Draft::new(&["甲。"])).collect()
}

fn fact(number: u32, chapter: ChapterId, attribute: Attribute, value: &str) -> Fact {
    Fact {
        mention: MentionKey { chapter, number },
        subject: "自拟".to_owned(),
        attribute,
        value: value.to_owned(),
        normalized: matches!(attribute, Attribute::Birth | Attribute::Origin)
            .then(|| value.to_owned()),
        time: BookTime::default(),
        said_by: None,
        layer: Layer::Narration,
        age_basis: ai7_archive::AgeBasis::Unknown,
        at: None,
    }
}

/// 一章里的几个人；身份空着的不记。
fn with_roles(book: &Book, chapter: ChapterId, people: &[(&[&str], &str)]) -> NewEntry {
    let names: Vec<&[&str]> = people.iter().map(|one| one.0).collect();
    let mut entry = book.entry(chapter, &names);
    for (number, &(_, role)) in (1..).zip(people) {
        if !role.is_empty() {
            let said = fact(number, chapter, Attribute::Role, role);
            entry.facts.push(said);
        }
    }
    entry
}

/// 读一章，交出各人的号。
fn read(book: &Book, chapters: &[Draft], at: usize, people: &[&[&str]]) -> Vec<String> {
    let entry = book.entry(chapters[at].id, people);
    let saved = book.save(100, &ids(chapters), entry);
    saved.people.into_values().collect()
}

/// 哪两章的记录落在同一个人身上。
fn together(book: &Book, chapters: &[Draft], one: usize, other: usize) -> bool {
    groups(book.table(chapters).get(), chapters)
        .iter()
        .any(|person| person.contains(&one) && person.contains(&other))
}

fn chained(book: &Book, chapters: &[Draft], one: &str, other: &str) -> bool {
    let table = book.table(chapters);
    let mut people = table.get().people.iter();
    people.any(|person| person.names.contains(one) && person.names.contains(other))
}

#[test]
fn a_misreading_put_right_does_not_leave_two_people_chained() {
    let (shen, zhao): (&[&str], &[&str]) = (&["沈知远"], &["赵德柱"]);
    for reread in [true, false] {
        let book = Book::new();
        let mut chapters = drafts(3);
        for at in 0..2 {
            read(&book, &chapters, at, &[shen, zhao]);
        }
        book.settle(&chapters);
        read(&book, &chapters, 2, &[&["沈知远", "赵德柱"]]);
        book.settle(&chapters);
        if reread {
            read(&book, &chapters, 2, &[shen, zhao]);
        } else {
            chapters.pop();
        }
        for _ in 0..2 {
            assert!(!chained(&book, &chapters, "沈知远", "赵德柱"), "{reread}");
            book.settle(&chapters);
        }
        book.done();
    }
    // 改正以后编辑再说一句“这两个不是同一人”。
    let book = Book::new();
    let chapters = drafts(3);
    read(&book, &chapters, 0, &[shen]);
    read(&book, &chapters, 1, &[zhao]);
    read(&book, &chapters, 2, &[&["沈知远", "赵德柱"]]);
    book.settle(&chapters);
    let two = read(&book, &chapters, 2, &[shen, zhao]);
    book.link(110, &two[0], &two[1], Verdict::Different);
    assert!(!together(&book, &chapters, 0, 1));
    book.done();
}

#[test]
fn namesakes_seen_in_one_scene_stay_apart_after_their_chapter_changes() {
    for (delete, all_named_so) in [(true, false), (false, false), (true, true), (false, true)] {
        let book = Book::new();
        let mut chapters = drafts(3);
        let others: [&str; 2] = match all_named_so {
            true => ["张伟", "张伟"],
            false => ["墨生", "黑衣客"],
        };
        let zhang: &[&str] = &["张伟"];
        let mut entry = book.entry(chapters[0].id, &[zhang, zhang]);
        entry.events.push(Event {
            gist: "两人对坐".to_owned(),
            who: (1..=2)
                .map(|number| MentionKey {
                    chapter: chapters[0].id,
                    number,
                })
                .collect(),
            place: None,
            time: BookTime::default(),
            at: None,
        });
        let both = book.save(100, &ids(&chapters), entry);
        for (at, name) in [(1, others[0]), (2, others[1])] {
            let one = read(&book, &chapters, at, &[&[name]]);
            book.link(110, &both.people[&(at as u32)], &one[0], Verdict::Same);
        }
        book.settle(&chapters);
        assert!(!together(&book, &chapters, 1, 2));
        if delete {
            chapters.remove(0);
        } else {
            read(&book, &chapters, 0, &[zhang]);
        }
        let (one, other) = if delete { (0, 1) } else { (1, 2) };
        for _ in 0..2 {
            assert!(
                !together(&book, &chapters, one, other),
                "{delete} {all_named_so}"
            );
            book.settle(&chapters);
        }
        book.done();
    }
}

/// 第一章一个张伟，第二章两个；编辑说第一章那个和第二章头一个不是同一人。
fn told_apart(book: &Book) -> (Vec<Draft>, String, String) {
    let chapters = drafts(2);
    let live = ids(&chapters);
    let entry = with_roles(book, chapters[0].id, &[(&["张伟"], "老县令")]);
    let first = book.save(100, &live, entry);
    let two: [(&[&str], &str); 2] = [(&["张伟"], "县令"), (&["张伟", "大张"], "木匠")];
    let second = book.save(100, &live, with_roles(book, chapters[1].id, &two));
    book.link(
        110,
        &first.people[&1],
        &second.people[&1],
        Verdict::Different,
    );
    assert!(!together(book, &chapters, 0, 1));
    let second = second.people;
    (chapters, second[&1].clone(), second[&2].clone())
}

#[test]
fn a_reworded_identity_does_not_lose_that_two_namesakes_differ() {
    // 各认得回来的：独有的称呼对得上，或别人都配完只剩这一个。
    for (other, alias) in [("木匠", true), ("老木匠", true), ("木匠", false)] {
        let book = Book::new();
        let (chapters, county, carpenter) = told_apart(&book);
        let names: &[&str] = if alias {
            &["张伟", "大张"]
        } else {
            &["张伟"]
        };
        let two = [(&["张伟"][..], "老县令"), (names, other)];
        let again = book.save(
            120,
            &ids(&chapters),
            with_roles(&book, chapters[1].id, &two),
        );
        assert_eq!(again.people[&1], county, "{other} {alias}");
        assert_eq!(again.people[&2], carpenter, "{other} {alias}");
        assert!(!together(&book, &chapters, 0, 1), "{other} {alias}");
        book.done();
    }
    // 认不回来的：说过的“不是”落到这一章每个叫张伟的新号上。
    for settled in [false, true] {
        let book = Book::new();
        let (chapters, county, _) = told_apart(&book);
        if settled {
            book.settle(&chapters);
        }
        let two = [(&["张伟"][..], "老县令"), (&["张伟"][..], "铁匠")];
        let again = book.save(
            120,
            &ids(&chapters),
            with_roles(&book, chapters[1].id, &two),
        );
        assert!(again.people.values().all(|one| *one != county));
        for _ in 0..2 {
            assert!(!together(&book, &chapters, 0, 1), "{settled}");
            book.settle(&chapters);
        }
        book.done();
    }
}

#[test]
fn two_names_said_to_be_one_person_and_read_as_one_keep_the_rest() {
    let book = Book::new();
    let chapters = drafts(2);
    let two = read(&book, &chapters, 0, &[&["墨生"], &["老墨"]]);
    let shen = read(&book, &chapters, 1, &[&["沈知远"]]);
    book.link(110, &two[0], &two[1], Verdict::Same);
    book.link(110, &two[0], &shen[0], Verdict::Same);
    read(&book, &chapters, 0, &[&["墨生", "老墨"]]);
    assert_eq!(groups(book.table(&chapters).get(), &chapters), [vec![0, 1]]);
    book.done();
}

#[test]
fn the_only_one_of_a_name_in_a_chapter_is_the_same_one_however_it_is_described() {
    for (attribute, before, after) in [
        (Attribute::Origin, "绍兴", "浙江绍兴"),
        (Attribute::Birth, "1950", "1950-05-01"),
        (Attribute::Birth, "1950", "1951"),
    ] {
        let book = Book::new();
        let chapters = drafts(2);
        let live = ids(&chapters);
        let entry = |value: &str| {
            let mut entry = book.entry(chapters[0].id, &[&["老张"]]);
            entry.facts.push(fact(1, chapters[0].id, attribute, value));
            entry
        };
        let first = book.save(100, &live, entry(before));
        let other = read(&book, &chapters, 1, &[&["张建国"]]);
        book.link(110, &first.people[&1], &other[0], Verdict::Same);
        let again = book.save(120, &live, entry(after));
        assert_eq!(again.people[&1], first.people[&1], "{after}");
        assert!(together(&book, &chapters, 0, 1), "{after}");
        book.done();
    }
}

#[test]
fn what_the_book_no_longer_says_does_not_split_namesakes() {
    let zhang: &[&str] = &["张伟"];
    let book = Book::new();
    let mut chapters = drafts(4);
    let entry = with_roles(&book, chapters[0].id, &[(zhang, "木匠")]);
    book.save(100, &ids(&chapters), entry);
    for at in 1..4 {
        read(&book, &chapters, at, &[zhang]);
    }
    book.settle(&chapters);
    chapters.remove(0);
    let entry = with_roles(&book, chapters[0].id, &[(zhang, "县令")]);
    book.save(120, &ids(&chapters), entry);
    assert_eq!(
        groups(book.table(&chapters).get(), &chapters),
        [vec![0, 1, 2]]
    );
    book.done();
}

/// 模型对 `first`、`second` 这一对记身份揭示：依据在 `evidence`，说破处在 `revealed`。
fn unmask(
    book: &Book,
    chapters: &[Draft],
    pair: [&str; 2],
    evidence: ParagraphId,
    revealed: ParagraphId,
) {
    let table = book.table(chapters);
    let records = table.get().people.iter().flat_map(|one| &one.records);
    let question = vec![MergeGroup {
        people: records.map(|one| vec![one.clone()]).collect(),
        ruled_out: Vec::new(),
    }];
    let answer = serde_json::json!({ "pairs": [{
        "first": pair[0], "second": pair[1], "verdict": "same_from",
        "evidence": [evidence], "revealed": revealed
    }]});
    let answers = read_merge_answer(&answer.to_string());
    let kept = chapters.to_vec();
    let done = book
        .store
        .run(move |write| apply_merge(write, 200, &borrowed(&kept), &question, &answers))
        .unwrap();
    assert_eq!(done.saved.len(), 1);
}

#[test]
fn a_reveal_recorded_on_a_chapter_that_is_gone_is_still_listed() {
    let (shen, black): (&[&str], &[&str]) = (&["沈知远"], &["黑衣客"]);
    for delete in [true, false] {
        let book = Book::new();
        let mut chapters = drafts(3);
        chapters.push(Draft::new(&["原来黑衣客就是沈知远。"]));
        let first = read(&book, &chapters, 0, &[shen, black]);
        read(&book, &chapters, 1, &[shen]);
        let third = read(&book, &chapters, 2, &[black]);
        book.link(110, &first[1], &third[0], Verdict::Same);
        let reveal = chapters[3].paragraphs[0].0;
        unmask(&book, &chapters, [&first[0], &first[1]], reveal, reveal);
        assert_eq!(book.table(&chapters).get().revealed.len(), 1);
        if delete {
            chapters.remove(0);
        } else {
            read(&book, &chapters, 0, &[shen]);
        }
        assert_eq!(book.table(&chapters).get().revealed.len(), 1, "{delete}");
        book.done();
    }
}

#[test]
fn a_reveal_whose_evidence_alone_was_rewritten_is_asked_again() {
    let book = Book::new();
    let chapters = vec![
        Draft::new(&["黑衣客走路像沈知远。"]),
        Draft::new(&["原来黑衣客就是沈知远。"]),
    ];
    let two = read(&book, &chapters, 0, &[&["沈知远"], &["黑衣客"]]);
    let (evidence, reveal) = (chapters[0].paragraphs[0].0, chapters[1].paragraphs[0].0);
    unmask(&book, &chapters, [&two[0], &two[1]], evidence, reveal);
    assert_eq!(book.table(&chapters).get().revealed.len(), 1);
    let mut changed = chapters.clone();
    changed[0].paragraphs[0].1 = "黑衣客走路不像沈知远。".to_owned();
    let found = book.table(&changed);
    assert!(found.get().revealed.is_empty());
    let mut links = found.get().candidates.iter().flat_map(|one| &one.links);
    assert!(links.any(|one| one.why == Why::Reopened));
    book.done();
}

#[test]
fn a_common_word_for_someone_does_not_hand_an_id_to_another() {
    for word in [
        "老头",
        "女人",
        "老人",
        "那人",
        "孩子",
        "少年",
        "壮汉",
        "掌柜的",
        "老板娘",
        "店小二",
    ] {
        // 同一章重读换了人。
        let book = Book::new();
        let chapters = drafts(2);
        let first = read(&book, &chapters, 0, &[&["王建国", word]]);
        let other = read(&book, &chapters, 1, &[&["老王头"]]);
        book.link(110, &first[0], &other[0], Verdict::Same);
        let again = read(&book, &chapters, 0, &[&["赵德柱", word]]);
        assert_ne!(again[0], first[0], "{word}");
        assert!(!together(&book, &chapters, 0, 1), "{word}");
        book.done();
        // 删掉的章，新章里另一个人也这么叫。
        let book = Book::new();
        let mut chapters = drafts(2);
        let first = read(&book, &chapters, 0, &[&["沈知远"]]);
        let other = read(&book, &chapters, 1, &[&[word]]);
        book.link(110, &first[0], &other[0], Verdict::Same);
        chapters[1] = Draft::new(&["甲。"]);
        let new = read(&book, &chapters, 1, &[&["赵德柱", word]]);
        assert_ne!(new[0], other[0], "{word}");
        assert!(!together(&book, &chapters, 0, 1), "{word}");
        book.done();
    }
    // 两边各有一个全名、全名不同的，别的称呼再一样也不认。
    let book = Book::new();
    let chapters = drafts(1);
    let first = read(&book, &chapters, 0, &[&["王建国", "黑衣客"]]);
    let again = read(&book, &chapters, 0, &[&["赵德柱", "黑衣客"]]);
    assert_ne!(again[0], first[0]);
    book.done();
}

#[test]
fn old_ids_already_said_to_be_one_person_are_not_a_tie() {
    for delete_both in [false, true] {
        let book = Book::new();
        let mut chapters = drafts(3);
        let shen = read(&book, &chapters, 0, &[&["沈知远"]]);
        for at in 1..3 {
            let ink = read(&book, &chapters, at, &[&["墨生"]]);
            book.link(110, &shen[0], &ink[0], Verdict::Same);
        }
        chapters.pop();
        chapters[1] = Draft::new(&["甲。"]);
        if delete_both {
            chapters.push(Draft::new(&["甲。"]));
            read(&book, &chapters, 2, &[&["墨生"]]);
        }
        read(&book, &chapters, 1, &[&["墨生"]]);
        assert!(together(&book, &chapters, 0, 1), "{delete_both}");
        book.done();
    }
}

#[test]
fn an_older_entry_copied_in_later_does_not_replace_the_newer_one() {
    let book = Book::new();
    let chapters = drafts(1);
    let ours = read(&book, &chapters, 0, &[&["张伟"]]);
    let task: String = book.one("SELECT id FROM tasks");
    book.run(format!(
        "INSERT INTO archive_entries
             (id, kind, chapter, version, read_version, model, skills, task, digest, at, body)
         VALUES ('旧条目', 'chapter', '{}', '版零', '版零', '自拟', '[]', '{task}', x'00', 50, '{{}}');
         INSERT INTO archive_people (entry, number, person, names)
         VALUES ('旧条目', 1, '旧号', '[\"张伟\"]');",
        chapters[0].id
    ));
    assert_eq!(book.table(&chapters).get().people[0].records[0].id, ours[0]);
    book.done();
}

#[test]
fn two_new_chapters_do_not_share_an_id_left_by_a_deleted_one() {
    let book = Book::new();
    let old = drafts(1);
    let first = read(&book, &old, 0, &[&["张伟"]]);
    let new = drafts(2);
    let one = read(&book, &new, 0, &[&["张伟"]]);
    let two = read(&book, &new, 1, &[&["张伟"]]);
    assert_eq!(one, first);
    assert_ne!(two, one);
    book.done();
}

#[test]
fn a_surname_title_alone_cannot_transfer_a_decision() {
    for (name, title, new) in [("张建国", "张总", "张伟"), ("王建国", "老王", "王伟")]
    {
        let book = Book::new();
        let mut chapters = drafts(2);
        let a = read(&book, &chapters, 0, &[&[name]]);
        let b = read(&book, &chapters, 1, &[&[title]]);
        book.link(110, &a[0], &b[0], Verdict::Same);
        chapters[1] = Draft::new(&["甲。"]);
        let c = read(&book, &chapters, 1, &[&[new, title]]);
        assert_ne!(b, c);
        let table = book.table(&chapters);
        assert_eq!(table.get().people.len(), 2);
        assert_eq!(table.get().candidates.len(), 1);
        book.done();
    }
}

#[test]
fn unsure_cannot_restore_a_deleted_identity() {
    let book = Book::new();
    let chapters = drafts(3);
    let mut people = Vec::new();
    for (chapter, role) in chapters.iter().zip(["木匠", "县令", ""]) {
        let entry = with_roles(&book, chapter.id, &[(&["张伟"], role)]);
        people.push(book.save(100, &ids(&chapters), entry).people[&1].clone());
    }
    let live = &chapters[1..];
    assert!(together(&book, live, 0, 1));
    book.link(110, &people[0], &people[1], Verdict::Unsure);
    assert!(together(&book, live, 0, 1));
    book.done();
}
