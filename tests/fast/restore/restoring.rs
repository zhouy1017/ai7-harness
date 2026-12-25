//! 恢复。

use std::{fs, io::Write, ops::ControlFlow};

use ai7_protocol::{
    error::{Cancelled, ErrorKind, PackageRefused, StorageFailed},
    ops::{backup::BackupScope, restore::BookHere},
};
use ai7_store::{backup::Scope, restore::Step};

use super::*;

/// 备份以后两边都动过：恢复回备份时点，换下来的那一份还能找回来，版本号比原来的都高。
#[test]
fn a_whole_restore_goes_back_and_the_replaced_library_can_be_brought_back() {
    let mut machine = Machine::with_two_books();
    machine.catalog("INSERT INTO settings (id, value, local) VALUES ('本机', '留着', 1)");
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '备份以后改的。' WHERE id = '段0-0'",
    );
    machine.add_book(2, "后来建的书", &["只在现在的库里。"]);
    let before = machine.text_version(0);

    let preview = machine
        .open(&package)
        .unwrap()
        .preview(machine.shelf())
        .unwrap();
    assert_eq!(preview.books[0].here, BookHere::NewerHere);
    assert_eq!(preview.books[1].here, BookHere::Same);
    assert_eq!(preview.only_here.len(), 1);
    assert_eq!(preview.only_here[0].title, "后来建的书");

    let opened = machine.open(&package).unwrap();
    let done = opened
        .restore(machine.shelf(), BackupScope::Library, &mut go)
        .unwrap();
    drop(opened);
    assert!(done.restarting && machine.shelf().closed());
    machine.restart();
    assert_eq!(machine.texts(0)[0], "第一段。");
    assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
    assert!(machine.text_version(0) > before, "本机草稿不能以为基线没变");
    assert_eq!(
        machine.in_library("SELECT value FROM settings WHERE local = 1"),
        ["留着"]
    );
    assert!(machine.is_tidy());

    // 换下来的那一份本身就是一个能用的备份包。
    let kept = std::path::PathBuf::from(done.replaced);
    assert!(kept.starts_with(machine.dir.join("backups")));
    machine.restore(&kept, BackupScope::Library).unwrap();
    assert_eq!(machine.texts(0)[0], "备份以后改的。");
    assert_eq!(machine.titles().len(), 3);
}

/// 只换一本：别的书不动，服务不用重启。
#[test]
fn restoring_one_book_leaves_the_others_alone() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '改甲。' WHERE id = '段0-0'",
    );
    machine.edit(
        1,
        "UPDATE paragraphs SET text = '改乙。' WHERE id = '段1-0'",
    );
    let before = machine.text_version(0);
    let restarting = machine
        .restore(&package, BackupScope::Book { book: book(0) })
        .unwrap();
    assert!(!restarting);
    assert_eq!(machine.texts(0)[0], "第一段。");
    assert_eq!(machine.texts(1)[0], "改乙。");
    assert!(machine.text_version(0) > before);
}

/// 现在库里没有的书，用单本备份找回来；别的书照旧。
#[test]
fn restoring_a_book_that_is_not_here_adds_it() {
    let source = Machine::with_two_books();
    source.catalog(&format!(
        "INSERT INTO people (id, name) VALUES ('人', '作者甲');
         INSERT INTO book_people (id, book, person, role) VALUES ('任', '{}', '人', 'author')",
        BOOKS[0]
    ));
    let package = source.backup(Scope::Book { book: book(0) });
    let mut machine = Machine::empty();
    machine.add_book(2, "本来就有的书", &["不动。"]);
    machine
        .restore(&package, BackupScope::Book { book: book(0) })
        .unwrap();
    assert_eq!(machine.titles(), ["秋夜集", "本来就有的书"]);
    assert_eq!(machine.texts(0).len(), 3);
    assert_eq!(machine.in_library("SELECT name FROM people"), ["作者甲"]);
}

/// 单本备份绝不拿去换整个书库。
#[test]
fn a_single_book_package_never_replaces_the_library() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Book { book: book(0) });
    let error = machine.restore(&package, BackupScope::Library).unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::PackageRefused(PackageRefused::OneBookOnly)
    );
    assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
}

/// 包坏了、被改过、里面的库多了别人塞的触发器：都在打开时就拒绝，现在的库不动。
#[test]
fn a_damaged_or_altered_package_is_refused() {
    let machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    let good = fs::read(&package).unwrap();
    let dir = ai7_tests::new_data_dir();
    let mut cut = good.clone();
    cut.truncate(good.len() / 2);
    let mut flipped = good.clone();
    flipped[good.len() / 3] ^= 1;
    for (name, bytes) in [("cut", cut), ("flipped", flipped), ("junk", b"x".to_vec())] {
        let path = dir.join(name);
        fs::File::create(&path).unwrap().write_all(&bytes).unwrap();
        let error = machine.open(&path).err().unwrap();
        assert_eq!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::PackageDamaged),
            "{name}"
        );
    }

    // 做包以前往库里塞一个触发器：包本身是完好的，结构不对。
    machine.edit(
        0,
        "CREATE TRIGGER planted AFTER UPDATE ON paragraphs BEGIN DELETE FROM marks; END",
    );
    let planted = machine.backup(Scope::Library);
    let error = machine.open(&planted).err().unwrap();
    assert_eq!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::PackageDamaged)
    );
    assert!(machine.is_tidy());
}

#[test]
fn a_full_disk_changes_nothing() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '现在的。' WHERE id = '段0-0'",
    );
    let opened = machine.open(&package).unwrap();
    machine.restart_full();
    let error = opened
        .restore(machine.shelf(), BackupScope::Library, &mut go)
        .unwrap_err();
    assert!(
        matches!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::DiskLow { .. })
        ),
        "{error:?}"
    );
    assert!(!machine.shelf().closed());
    assert_eq!(machine.texts(0)[0], "现在的。");
}

/// 换以前任何一步点“停下”，库原样，临时文件清掉，书照常能改。
#[test]
fn stopping_before_the_switch_changes_nothing() {
    let machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '现在的。' WHERE id = '段0-0'",
    );
    for stop_at in ["Saving", "Preparing"] {
        let opened = machine.open(&package).unwrap();
        let error = opened
            .restore(machine.shelf(), BackupScope::Library, &mut |step| {
                if format!("{step:?}").starts_with(stop_at) {
                    ControlFlow::Break(())
                } else {
                    ControlFlow::Continue(())
                }
            })
            .unwrap_err();
        assert_eq!(
            error.kind,
            ErrorKind::Cancelled(Cancelled::NothingWritten),
            "{stop_at}"
        );
        drop(opened);
        assert!(!machine.shelf().closed() && machine.is_tidy(), "{stop_at}");
    }
    machine.edit(
        0,
        "UPDATE paragraphs SET text = '还能改。' WHERE id = '段0-0'",
    );
    assert_eq!(machine.texts(0)[0], "还能改。");
}

/// 备的途中现在的库又有人写：不能悄悄丢掉那一笔，整个不换。
#[test]
fn a_write_made_while_preparing_stops_the_restore() {
    let mut machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    let opened = machine.open(&package).unwrap();
    let mut written = false;
    let error = opened
        .restore(machine.shelf(), BackupScope::Library, &mut |step| {
            if matches!(step, Step::Preparing { .. }) && !written {
                written = true;
                machine.edit(
                    1,
                    "UPDATE paragraphs SET text = '途中写的。' WHERE id = '段1-0'",
                );
            }
            ControlFlow::Continue(())
        })
        .unwrap_err();
    assert!(matches!(error.kind, ErrorKind::EditStale(_)), "{error:?}");
    drop(opened);
    if machine.shelf().closed() {
        machine.restart();
    }
    assert_eq!(machine.texts(1)[0], "途中写的。");
}

/// 做包时坏了一本：恢复整库时，现在库里还好的那一本留着。
#[test]
fn a_book_missing_from_the_package_is_not_thrown_away() {
    let mut machine = Machine::with_two_books();
    let file = machine
        .dir
        .join("books")
        .join(format!("{}.sqlite", BOOKS[1]));
    let good = fs::read(&file).unwrap();
    machine.restart();
    fs::write(&file, "坏了".repeat(2000)).unwrap();
    let package = machine.backup(Scope::Library);
    fs::write(&file, good).unwrap();
    let preview = machine
        .open(&package)
        .unwrap()
        .preview(machine.shelf())
        .unwrap();
    assert_eq!(preview.missing.len(), 1);
    assert!(preview.only_here.is_empty(), "缺了的不算只在这里");
    machine.restore(&package, BackupScope::Library).unwrap();
    assert_eq!(machine.titles(), ["秋夜集", "渡口"]);
    assert_eq!(machine.texts(1).len(), 2);
}
