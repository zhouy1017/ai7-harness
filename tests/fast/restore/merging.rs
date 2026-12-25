//! 合并。

use ai7_protocol::{
    error::{ErrorKind, PackageRefused},
    ops::restore::{MergeBookResult, MergeChoice, MergeSide, MergeWhat},
};
use ai7_store::{backup::Scope, restore::clean_history};

use super::*;

fn results(machine: &Machine, package: &std::path::Path) -> Vec<MergeBookResult> {
    let books = machine.preview(package).books(None);
    books.items.into_iter().map(|one| one.result).collect()
}

/// 两台各改各的：都留下。同一个包再合一次什么也不变、不重启。
#[test]
fn edits_on_both_machines_are_kept_and_merging_twice_changes_nothing() {
    let mut here = Machine::with_two_books();
    let mut there = here.copy();
    here.edit(
        0,
        "UPDATE paragraphs SET text = '这边改的。' WHERE id = '段0-0'",
    );
    there.edit(
        0,
        "UPDATE paragraphs SET text = '那边改的。' WHERE id = '段0-1'",
    );
    there.edit(
        0,
        "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end, quote, body)
             VALUES ('标0', '稿0', 'note', '段0-2', 0, 1, '第', '那边的便签')",
    );
    let package = there.backup(Scope::Library);
    let report = here.merge(&package, None);
    assert!(report.restarting);
    assert_eq!(here.texts(0), ["这边改的。", "那边改的。", "第三段。"]);
    assert_eq!(here.in_book(0, "SELECT body FROM marks"), ["那边的便签"]);
    assert!(here.is_tidy());

    let again = here.preview(&package);
    assert!(!again.changes, "{:?}", again.preview.lines);
    assert_eq!(again.preview.conflicts, 0);
    assert!(!here.merge(&package, None).restarting);

    // 反过来并回那台，两边一样，不再有冲突。
    let back = here.backup(Scope::Library);
    assert_eq!(there.preview(&back).preview.conflicts, 0);
    there.merge(&back, None);
    assert_eq!(there.texts(0), here.texts(0));
    assert!(!there.preview(&back).changes);
}

/// 一边删、一边改，整本正文交编辑选；只有一边动过的跟着删；删掉的不会被旧包带回来。
#[test]
fn deletions_follow_and_delete_against_edit_is_a_conflict() {
    let here = Machine::with_two_books();
    let old = here.backup(Scope::Library);
    let mut there = here.copy();
    there.edit(0, "DELETE FROM paragraphs WHERE id = '段0-1'");
    let mut here = here;
    here.edit(
        0,
        "UPDATE paragraphs SET text = '这边改过第二段。' WHERE id = '段0-1'",
    );
    let package = there.backup(Scope::Library);

    let seen = here.preview(&package);
    let conflicts = seen.conflicts(None).items;
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].what, MergeWhat::Text);
    assert!(
        conflicts[0]
            .ours
            .as_ref()
            .unwrap()
            .contains("这边改过第二段。")
    );
    assert!(conflicts[0].theirs.as_ref().unwrap().contains("第三段。"));

    // 没选完不做。
    let opened = here.open(&package).unwrap();
    let seen = opened.preview_merge(here.shelf(), &mut go).unwrap();
    let error = here.apply(&opened, &seen, &[], None).unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::PackageRefused(PackageRefused::Undecided { conflicts: 1 })
    );
    let keep = [MergeChoice {
        record: conflicts[0].record.clone(),
        take: MergeSide::Ours,
    }];
    here.apply(&opened, &seen, &keep, None).unwrap();
    drop(opened);
    here.restart();
    assert_eq!(here.texts(0), ["第一段。", "这边改过第二段。", "第三段。"]);
    // 选过的不再问。
    assert!(!here.preview(&package).changes);

    // 删掉的不因合并旧包回来。
    there.merge(&old, None);
    assert_eq!(there.texts(0), ["第一段。", "第三段。"]);
}

/// 整本删掉和另一边的改稿撞上也交给编辑；选删掉，稿子里的改动仍并进回收的那一本。
#[test]
fn removing_a_book_against_editing_it_is_a_conflict() {
    let mut here = Machine::with_two_books();
    let there = here.copy();
    here.catalog(&format!(
        "UPDATE books SET state = 'removed' WHERE id = '{}'",
        BOOKS[0]
    ));
    there.edit(
        0,
        "UPDATE paragraphs SET text = '删的时候那边还在改。' WHERE id = '段0-0'",
    );
    let package = there.backup(Scope::Library);
    let conflicts = here.preview(&package).conflicts(None).items;
    assert_eq!(conflicts.len(), 1, "{conflicts:?}");
    assert_eq!(conflicts[0].what, MergeWhat::Books);
    assert_eq!(conflicts[0].ours, None);
    here.merge(&package, Some(MergeSide::Ours));
    assert_eq!(here.titles(), ["渡口"]);
    assert_eq!(here.texts(0)[0], "删的时候那边还在改。");
    assert!(!here.preview(&package).changes);

    // 那边删、这边没动过：跟着删；再合旧包不复活。
    let mut third = there.copy();
    let before = third.backup(Scope::Library);
    there.catalog(&format!(
        "UPDATE books SET state = 'removed' WHERE id = '{}'",
        BOOKS[1]
    ));
    third.merge(&there.backup(Scope::Library), None);
    assert_eq!(third.titles(), ["秋夜集"]);
    third.merge(&before, None);
    assert_eq!(third.titles(), ["秋夜集"]);
}

/// 同名不是同一本：只跳过这一本，别的照常。
#[test]
fn a_different_book_with_the_same_title_is_skipped_alone() {
    let mut here = Machine::empty();
    here.add_book(0, "秋夜集", &["这边的秋夜。"]);
    let there = Machine::empty();
    there.add_book(1, "秋夜集", &["那边另一本秋夜。"]);
    there.add_book(2, "渡口", &["新书。"]);
    let package = there.backup(Scope::Library);
    assert_eq!(
        results(&here, &package),
        [
            MergeBookResult::SameTitle { here: book(0) },
            MergeBookResult::Added
        ]
    );
    here.merge(&package, None);
    assert_eq!(here.titles(), ["秋夜集", "渡口"]);
    assert_eq!(here.texts(0), ["这边的秋夜。"]);
    assert_eq!(here.texts(2), ["新书。"]);
}

/// 两台各收了一个“第 2 稿”：重排稿次号，不当成冲突，也能再并回去。
#[test]
fn two_second_rounds_are_renumbered_not_contested() {
    let round = |id: &str, number: u32, at: u32| {
        format!(
            "INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
                 VALUES ('版{id}', '稿0', 'round', '{id}', 1, 1);
             INSERT INTO rounds (id, manuscript, number, name, content, received_at)
                 VALUES ('{id}', '稿0', {number}, '{id}', '版{id}', {at})"
        )
    };
    let mut here = Machine::with_two_books();
    here.edit(0, &round("初稿", 1, 100));
    let mut there = here.copy();
    here.edit(0, &round("这边的二稿", 2, 300));
    there.edit(0, &round("那边的二稿", 2, 200));
    let package = there.backup(Scope::Library);
    assert_eq!(here.preview(&package).preview.conflicts, 0);
    here.merge(&package, None);
    let rounds = "SELECT number || name FROM rounds ORDER BY number";
    let expected = ["1初稿", "2那边的二稿", "3这边的二稿"];
    assert_eq!(here.in_book(0, rounds), expected);
    assert!(!here.preview(&package).changes);
    there.merge(&here.backup(Scope::Library), None);
    assert_eq!(there.in_book(0, rounds), expected);
}

/// 清掉别处不会用到的来历以后，对同一份旧备份的判断不变。
#[test]
fn cleaning_history_does_not_change_what_a_merge_decides() {
    let here = Machine::with_two_books();
    let there = here.copy();
    there.edit(
        0,
        "UPDATE paragraphs SET text = '那边改的。' WHERE id = '段0-1'",
    );
    let package = there.backup(Scope::Library);
    for nth in 0..20 {
        here.edit(
            0,
            &format!("UPDATE paragraphs SET text = '改第 {nth} 遍。' WHERE id = '段0-0'"),
        );
    }
    let preview = |machine: &Machine| {
        let merge = machine.preview(&package);
        (merge.preview.lines.clone(), merge.conflicts(None).items)
    };
    let before = preview(&here);
    here.backup(Scope::Library);
    let rows = "SELECT CAST(count(*) AS TEXT) FROM record_history";
    let had: u32 = here.in_book(0, rows)[0].parse().unwrap();
    clean_history(here.shelf(), &mut go).unwrap();
    let has: u32 = here.in_book(0, rows)[0].parse().unwrap();
    assert!(has < had, "{had} -> {has}");
    assert_eq!(preview(&here), before);
}

/// 包里缺了的书跳过，不当成删除；这边读不出来的书不动它，照实说。别的书照合。
#[test]
fn missing_and_unreadable_books_are_reported_and_left_alone() {
    let mut here = Machine::with_two_books();
    here.add_book(2, "第三本", &["第三本的字。"]);
    let mut there = here.copy();
    let file = |machine: &Machine, at: usize| {
        machine
            .dir
            .join("books")
            .join(format!("{}.sqlite", BOOKS[at]))
    };
    there.edit(
        2,
        "UPDATE paragraphs SET text = '那边改的。' WHERE id = '段2-0'",
    );
    there.catalog("UPDATE books SET stage = '那边的阶段'");
    there.restart();
    std::fs::write(file(&there, 1), "坏了".repeat(2000)).unwrap();
    let package = there.backup(Scope::Library);
    here.restart();
    let spoiled = "坏了".repeat(2000);
    std::fs::write(file(&here, 0), &spoiled).unwrap();

    assert_eq!(
        results(&here, &package),
        [
            MergeBookResult::Unreadable,
            MergeBookResult::Updated,
            MergeBookResult::Missing
        ]
    );
    here.merge(&package, Some(MergeSide::Theirs));
    assert_eq!(here.titles(), ["秋夜集", "渡口", "第三本"]);
    assert_eq!(std::fs::read(file(&here, 0)).unwrap(), spoiled.as_bytes());
    assert_eq!(here.texts(1).len(), 2);
    assert_eq!(here.texts(2), ["那边改的。"]);
    assert_eq!(
        here.in_library("SELECT ifnull(stage, '没动') FROM books ORDER BY id"),
        ["没动", "没动", "那边的阶段"]
    );
}

/// 那边删了整本、这边没动过：要明说合并以后会收进“删掉的书”。只有这边改过、删过的，说保持不动，不说“一样”。
#[test]
fn removed_and_kept_books_are_told_apart_from_same_ones() {
    let mut here = Machine::with_two_books();
    here.add_book(2, "第三本", &["第三本的字。"]);
    let there = here.copy();
    let remove = |machine: &Machine, at: usize| {
        machine.catalog(&format!(
            "UPDATE books SET state = 'removed' WHERE id = '{}'",
            BOOKS[at]
        ));
    };
    remove(&there, 0);
    here.edit(
        1,
        "UPDATE paragraphs SET text = '这边改的。' WHERE id = '段1-0'",
    );
    remove(&here, 2);
    let package = there.backup(Scope::Library);
    assert_eq!(
        results(&here, &package),
        [
            MergeBookResult::Removed,
            MergeBookResult::Kept,
            MergeBookResult::Kept
        ]
    );
    here.merge(&package, None);
    assert_eq!(here.titles(), ["渡口"]);
    assert_eq!(here.texts(1)[0], "这边改的。");
    assert!(!here.preview(&package).changes);
}

/// 那边删了整本、这边改过，选了“用现在的”：同一个包再合一次不再问，书也不会没了。
#[test]
fn a_book_kept_against_its_removal_is_not_asked_again() {
    let mut here = Machine::with_two_books();
    let there = here.copy();
    there.catalog(&format!(
        "UPDATE books SET state = 'removed' WHERE id = '{}'",
        BOOKS[0]
    ));
    here.edit(
        0,
        "UPDATE paragraphs SET text = '这边还在改。' WHERE id = '段0-0'",
    );
    let package = there.backup(Scope::Library);
    assert_eq!(
        results(&here, &package)[0],
        MergeBookResult::Conflicts { count: 1 }
    );
    here.merge(&package, Some(MergeSide::Ours));
    assert_eq!(here.titles(), ["秋夜集", "渡口"]);

    let again = here.preview(&package);
    assert_eq!(again.preview.conflicts, 0);
    assert!(!again.changes, "{:?}", again.preview.lines);
    assert!(!here.merge(&package, Some(MergeSide::Theirs)).restarting);
    assert_eq!(here.titles(), ["秋夜集", "渡口"]);
    // 以后又改了，也还是不问。
    here.edit(
        0,
        "UPDATE paragraphs SET text = '接着改。' WHERE id = '段0-0'",
    );
    assert_eq!(here.preview(&package).preview.conflicts, 0);
}
