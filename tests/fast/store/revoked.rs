//! 整库恢复到旧备份：备份以后在这台上撤回过的仍算撤回，生效指针不许又指回撤回的包。

#[cfg(windows)]
use std::path::Path;
use std::{fs, ops::ControlFlow, path::PathBuf};

use ai7_protocol::{
    error::{Cancelled, ErrorKind},
    ops::backup::BackupScope,
};
#[cfg(windows)]
use ai7_store::migrate::LIBRARY;
use ai7_store::{backup::Scope, restore::Step};
use rusqlite::Connection;

use super::{kill, rows};
use crate::restore::{BOOKS, Machine, book};

/// 本社库里又有一套可用的：另一个配方、另一条经验、另一个包，和现在用的互不相干。`n` 接在每个号后面。
fn bundle(n: u32) -> String {
    format!(
        "INSERT INTO skill_versions (skill, version, number, body, origin)
             VALUES ('技能', '技新{n}', 1 + {n}, x'05', '{{}}');
         INSERT INTO recipe_versions (recipe, version, number, body, origin)
             VALUES ('配方', '配新{n}', 1 + {n}, '{{}}', '{{}}');
         INSERT INTO experience_events (id, kind, body) VALUES ('经验新{n}', 'decided', '{{}}');
         INSERT INTO experience_snapshots (id, purpose) VALUES ('快照新{n}', 'full_review');
         INSERT INTO snapshot_members (snapshot, event) VALUES ('快照新{n}', '经验新{n}');
         INSERT INTO bundle_versions (bundle, purpose, snapshot, body)
             VALUES ('包新{n}', 'full_review', '快照新{n}', '{{}}');
         INSERT INTO bundle_skills (bundle, skill, version) VALUES ('包新{n}', '技能', '技新{n}');
         INSERT INTO bundle_recipes (bundle, recipe, version) VALUES ('包新{n}', '配方', '配新{n}');"
    )
}

/// 换指针，和退版的第一步一样，指针和流水一起写。
fn switch(to: Option<&str>) -> String {
    let to = to.map_or("NULL".to_owned(), |bundle| format!("'{bundle}'"));
    format!(
        "UPDATE recipe_pointers SET bundle = {to}, epoch = epoch + 1;
         INSERT INTO switch_events (id, purpose, to_bundle, epoch, reason)
             SELECT '换到' || epoch, purpose, bundle, epoch, '自拟' FROM recipe_pointers;"
    )
}

/// 撤回一样，处理完了：在途的停了，各本书修过了。
fn revoke(id: &str, kind: &str, target: &str) -> String {
    format!(
        "INSERT INTO revocations (id, kind, target, reason) VALUES ('{id}', '{kind}', '{target}', '自拟');
         INSERT INTO repair_queue (revocation, book, state) SELECT '{id}', id, 'done' FROM books;
         UPDATE revocations SET step = 'finish', finished_at = 9 WHERE id = '{id}';"
    )
}

fn at_work() -> Machine {
    let machine = Machine::with_two_books();
    machine.edit(0, &rows::book(0, "甲书的字"));
    machine.catalog(&rows::library("自拟"));
    machine.catalog(&rows::listed(0, BOOKS[0], "甲书"));
    machine
}

#[cfg(windows)]
const IN_USE: ErrorKind = ErrorKind::StorageFailed(ai7_protocol::error::StorageFailed::InUse);
const POINTER: &str = "SELECT coalesce(bundle, '停用') FROM recipe_pointers";

/// 每一次撤回要修哪几本：甲是第一本书，乙是第二本。
const QUEUE: &str = "SELECT revocation || CASE book WHEN '00000000-0000-4000-8000-000000000001' THEN '甲' ELSE '乙' END
        || state FROM repair_queue ORDER BY 1";
const LISTED: &str = "SELECT task || ' ' || state FROM task_list ORDER BY book, task";

/// 恢复以后，这一次撤回要从头处理，两本书都排着待修。
fn handled_again(machine: &Machine, id: &str) {
    let open = format!("SELECT step FROM revocations WHERE id = '{id}' AND finished_at IS NULL");
    assert_eq!(machine.in_library(&open), ["close_gate"], "{id}");
    let waiting = format!(
        "SELECT book FROM repair_queue WHERE revocation = '{id}' AND state = 'waiting' ORDER BY book"
    );
    assert_eq!(machine.in_library(&waiting), BOOKS[..2], "{id}");
}

/// 撤回了技能、配方、经验或者整个包，恢复到撤回以前的备份：都还算撤回，用着它的包不再生效，
/// 换到这台上现在用的那一个，它要的东西也带过去。
#[test]
fn an_old_backup_does_not_bring_back_what_was_revoked_since() {
    for (kind, target) in [
        ("skill", "技一"),
        ("recipe", "配一"),
        ("experience", "经验"),
        ("bundle", "整包"),
    ] {
        let mut here = at_work();
        let old = here.backup(Scope::Library);
        here.catalog(&bundle(1));
        here.catalog(&revoke("后来撤的", kind, target));
        here.catalog(&switch(Some("包新1")));
        here.restore(&old, BackupScope::Library).unwrap();

        handled_again(&here, "后来撤的");
        // 备份以前就撤了的，照备份里的样子，不重来。
        let before =
            "SELECT book FROM repair_queue WHERE revocation = '撤回0' AND state = 'waiting'";
        assert!(here.in_library(before).contains(&BOOKS[0].to_owned()));
        assert_eq!(here.in_library(POINTER), ["包新1"], "{kind}");
        let last = "SELECT from_bundle || to_bundle || epoch FROM switch_events ORDER BY epoch DESC LIMIT 1";
        assert_eq!(here.in_library(last), ["整包包新12"]);
        let whole = "SELECT version FROM bundle_skills WHERE bundle = '包新1'
             UNION ALL SELECT version FROM bundle_recipes WHERE bundle = '包新1'
             UNION ALL SELECT event FROM bundle_versions JOIN snapshot_members USING (snapshot)
                 WHERE bundle = '包新1'";
        assert_eq!(here.in_library(whole), ["技新1", "配新1", "经验新1"]);
        // 在途的都是停下的，照撤回时那样再查一遍影响。
        let running = "SELECT count(*) || '' FROM tasks WHERE state IN ('waiting', 'running')";
        assert_eq!(here.in_book(0, running), ["0"]);
        let used = "SELECT count(*) || '' FROM tasks WHERE bundle = '整包'";
        assert_eq!(here.in_book(0, used), ["1"]);
    }
}

/// 这台上现在停用着，就从备份里的流水往回找没有撤回的那一个；一个也没有就停用。
#[test]
fn without_a_safe_one_here_the_last_safe_one_in_the_backup_is_used() {
    for earlier in [true, false] {
        let mut here = at_work();
        if earlier {
            here.catalog(&bundle(1));
            here.catalog(&bundle(2));
            here.catalog(
                &[
                    switch(Some("包新1")),
                    switch(Some("包新2")),
                    switch(Some("整包")),
                ]
                .concat(),
            );
        }
        let old = here.backup(Scope::Library);
        here.catalog(&[revoke("撤整包", "bundle", "整包"), switch(None)].concat());
        if earlier {
            here.catalog(&revoke("撤新二", "skill", "技新2"));
        }
        here.restore(&old, BackupScope::Library).unwrap();
        let expected = if earlier { "包新1" } else { "停用" };
        assert_eq!(here.in_library(POINTER), [expected]);
        handled_again(&here, "撤整包");
    }
}

/// 没有牵连的指针不动；没有撤回过的，恢复就是备份里的样子。
#[test]
fn what_was_not_revoked_is_restored_as_it_was() {
    let mut here = at_work();
    let old = here.backup(Scope::Library);
    here.catalog(&bundle(1));
    here.catalog(&switch(Some("包新1")));
    here.catalog(&revoke("撤别的", "skill", "没有人用的"));
    here.restore(&old, BackupScope::Library).unwrap();
    let pointer = "SELECT bundle || epoch FROM recipe_pointers";
    assert_eq!(here.in_library(pointer), ["整包1"]);
    assert_eq!(
        here.in_library("SELECT count(*) || '' FROM bundle_versions"),
        ["1"]
    );
}

/// 本社库里这张表的头一页写坏，别的还读得出来。库要先关着。
fn spoil(machine: &Machine, table: &str) {
    let library = machine.dir.join("library.sqlite");
    let connection = Connection::open(&library).unwrap();
    let (page, size): (i64, i64) = connection
        .query_row(
            "SELECT (SELECT rootpage FROM sqlite_schema WHERE name = ?1),
                    (SELECT page_size FROM pragma_page_size)",
            [table],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    connection
        .pragma_update(None, "journal_mode", "DELETE")
        .unwrap();
    drop(connection);
    let mut bytes = fs::read(&library).unwrap();
    let (page, size) = (page as usize, size as usize);
    bytes[(page - 1) * size..page * size].fill(0xff);
    fs::write(&library, bytes).unwrap();
}

/// 现在的本社库坏了一截，正要靠恢复来救：读得出来的撤回照样算数。
#[test]
fn a_damaged_library_still_says_what_was_revoked() {
    let mut here = at_work();
    let old = here.backup(Scope::Library);
    here.catalog(&bundle(1));
    here.catalog(&revoke("后来撤的", "bundle", "整包"));
    here.catalog(&switch(Some("包新1")));
    here.close();
    spoil(&here, "recipe_versions");
    here.start();

    here.restore(&old, BackupScope::Library).unwrap();
    handled_again(&here, "后来撤的");
    assert_eq!(
        here.in_library(POINTER),
        ["停用"],
        "带不过来的不硬带，也不指回撤回的"
    );
}

/// 单本退回来：这里撤回过的、包里记着这里没有的，都给这本书重新排上；别的书不动。
#[test]
fn one_book_put_back_waits_for_every_revocation() {
    let mut there = at_work();
    let mut here = there.copy();
    there.catalog(&format!(
        "INSERT INTO revocations (id, kind, target, reason) VALUES ('那边撤的', 'skill', '技一', '自拟');
         INSERT INTO repair_queue (revocation, book) VALUES ('那边撤的', '{}')",
        BOOKS[0]
    ));
    here.catalog(&revoke("这边撤的", "recipe", "配一"));
    here.catalog("UPDATE repair_queue SET state = 'done'");
    let scope = BackupScope::Book { book: book(0) };
    let package = there.backup(Scope::Book { book: book(0) });
    assert!(!here.restore(&package, scope).unwrap());
    assert_eq!(
        here.in_library(QUEUE),
        [
            "撤回0甲waiting",
            "这边撤的乙done",
            "这边撤的甲waiting",
            "那边撤的甲waiting"
        ]
    );
    assert!(
        there.restore(&package, BackupScope::Library).is_err(),
        "单书包不能当整库用"
    );
}

/// 备份的时候第一本书不在：包里写明缺了它。备完了书还在原处。
fn backup_without_the_first(machine: &mut Machine) -> PathBuf {
    let file = machine.dir.join(format!("books/{}.sqlite", BOOKS[0]));
    let aside = machine.dir.join("先挪开");
    machine.close();
    fs::rename(&file, &aside).unwrap();
    machine.start();
    let package = machine.backup(Scope::Library);
    machine.close();
    fs::rename(&aside, &file).unwrap();
    machine.start();
    package
}

/// 包里缺了、恢复时留下来的那本书，也照样排着等修。
#[test]
fn a_book_kept_because_the_backup_lacks_it_waits_too() {
    let mut here = at_work();
    here.catalog("DELETE FROM repair_queue");
    let old = backup_without_the_first(&mut here);
    here.catalog(&revoke("后来撤的", "bundle", "整包"));
    assert!(here.restore(&old, BackupScope::Library).unwrap());
    let used = "SELECT count(*) || '' FROM tasks WHERE bundle = '整包'";
    assert_eq!(here.in_book(0, used), ["1"], "这本留下来了");
    handled_again(&here, "后来撤的");
    let before = "SELECT book FROM repair_queue WHERE revocation = '撤回0'";
    assert_eq!(here.in_library(before), [BOOKS[0]]);
}

/// 撤回处理完、书也修过了，书坏了，这时备份了整个库；用撤回以前的单本备份找回来，再恢复那个整库备份：包里缺了
/// 这本，留下来的是找回来的旧内容。它还等着修，不能因为包里写着修过了就算修过；它的任务也照现在的列。
#[test]
fn a_book_found_again_is_not_said_to_be_repaired_by_an_older_backup() {
    let mut here = at_work();
    here.catalog(&rows::listed(1, BOOKS[1], "乙书"));
    let one = here.backup(Scope::Book { book: book(0) });
    here.catalog(&revoke("后来撤的", "bundle", "整包"));
    here.catalog("UPDATE repair_queue SET state = 'done', body = '{\"修了\":1}'");
    here.close();
    let file = here.dir.join(format!("books/{}.sqlite", BOOKS[0]));
    fs::write(&file, "坏了").unwrap();
    here.start();
    let whole = here.backup(Scope::Library);

    let scope = BackupScope::Book { book: book(0) };
    assert!(!here.restore(&one, scope).unwrap());
    let waiting = ["后来撤的甲waiting", "撤回0甲waiting", "撤回1甲waiting"];
    let first = |machine: &Machine| -> Vec<String> {
        let all = machine.in_library(QUEUE);
        all.into_iter().filter(|one| one.contains('甲')).collect()
    };
    assert_eq!(first(&here), waiting);
    // 找回来以后又做了一件，包里没有。
    here.catalog(&format!(
        "INSERT INTO task_list (task, book, kind, title, state, page, started_at, changed_at)
             VALUES ('找回以后', '{}', 'ask', '问', 'running', 'running', 1, 1);
         UPDATE task_list SET state = 'failed' WHERE task = '任务0';",
        BOOKS[0]
    ));
    assert!(here.restore(&whole, BackupScope::Library).unwrap());
    assert_eq!(here.texts(0)[0], "第一段。");
    assert_eq!(first(&here), waiting);
    assert_eq!(
        here.in_library("SELECT DISTINCT body FROM repair_queue WHERE state = 'waiting'"),
        ["{}"]
    );
    assert_eq!(
        here.in_library(LISTED),
        [
            "任务0 failed",
            "做完0 done",
            "找回以后 running",
            "等额度0 interrupted",
            // 别的书照包里的。
            "任务1 interrupted",
            "做完1 done",
            "等额度1 interrupted",
        ]
    );
}

/// 现在的本社库坏了、没有了，或者记任务的那张表坏了：留下来的书只能照包里的列。修过没有也说不出来，重新修。
#[test]
fn with_a_broken_library_a_kept_book_is_listed_as_the_backup_says_and_waits() {
    for broken in ["整个坏了", "没有了", "坏了一张表"] {
        let mut here = at_work();
        here.catalog("UPDATE repair_queue SET state = 'done'");
        let whole = backup_without_the_first(&mut here);
        here.catalog("DELETE FROM task_list WHERE task = '做完0'");
        here.edit(
            0,
            "UPDATE paragraphs SET text = '后来改的。' WHERE id = '段0-0'",
        );
        here.close();
        let library = here.dir.join("library.sqlite");
        match broken {
            "整个坏了" => fs::write(&library, "坏了").unwrap(),
            "没有了" => fs::remove_file(&library).unwrap(),
            _ => spoil(&here, "task_list"),
        }
        here.start();
        assert!(here.restore(&whole, BackupScope::Library).unwrap());
        assert_eq!(here.texts(0)[0], "后来改的。", "{broken}");
        let listed = ["任务0 interrupted", "做完0 done", "等额度0 interrupted"];
        assert_eq!(here.in_library(LISTED), listed, "{broken}");
        assert_eq!(here.in_library(QUEUE), ["撤回0甲waiting"], "{broken}");
    }
}

/// 单本退回来，最后一次能叫停的时候叫停：说的是什么都没有写，待修就一样也没有排上，包里的撤回也没有记过来。
#[test]
fn stopping_before_the_switch_leaves_nothing_queued() {
    let there = at_work();
    let here = there.copy();
    there.catalog(&format!(
        "INSERT INTO revocations (id, kind, target, reason) VALUES ('那边撤的', 'skill', '技一', '自拟');
         INSERT INTO repair_queue (revocation, book) VALUES ('那边撤的', '{}')",
        BOOKS[0]
    ));
    here.catalog(&revoke("这边撤的", "recipe", "配一"));
    here.catalog("UPDATE repair_queue SET state = 'done'");
    let opened = here
        .open(&there.backup(Scope::Book { book: book(0) }))
        .unwrap();
    let scope = BackupScope::Book { book: book(0) };
    let all = "SELECT id FROM revocations ORDER BY id";
    let before = (here.in_library(all), here.in_library(QUEUE));
    let last = Step::Preparing { done: 1, total: 1 };
    let error = opened
        .restore(here.shelf(), scope, &mut |step| {
            if step == last {
                ControlFlow::Break(())
            } else {
                ControlFlow::Continue(())
            }
        })
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Cancelled(Cancelled::NothingWritten));
    assert_eq!((here.in_library(all), here.in_library(QUEUE)), before);
    // 不叫停就照样换，待修都排上了。
    let go = &mut |_| ControlFlow::Continue(());
    opened.restore(here.shelf(), scope, go).unwrap();
    assert_eq!(
        here.in_library(QUEUE),
        [
            "撤回0甲waiting",
            "这边撤的乙done",
            "这边撤的甲waiting",
            "那边撤的甲waiting"
        ]
    );
}

/// 先排上待修、再换库：旧库刚挪走就断电，重开以后换上来的是旧内容，每一次撤回都还等着修它，不会漏。
#[test]
fn a_book_put_back_halfway_already_waits_for_repairs() {
    let mut here = at_work();
    let package = here.backup(Scope::Book { book: book(0) });
    fs::copy(&package, here.dir.join("包.zip")).unwrap();
    here.edit(
        0,
        "UPDATE paragraphs SET text = '后来改的。' WHERE id = '段0-0'",
    );
    here.catalog(&revoke("后来撤的", "bundle", "整包"));
    here.catalog("UPDATE repair_queue SET state = 'done'");
    here.close();
    kill::kill_at(&here.dir, "put back:Switching(Out(0))");
    here.start();
    assert_eq!(here.texts(0)[0], "第一段。", "换上来的是备份里的");
    assert_eq!(
        here.in_library(QUEUE),
        ["后来撤的乙done", "后来撤的甲waiting", "撤回0甲waiting"]
    );
}

/// 现在的库没有坏，只是备料的时候别的程序正好锁着它的日志，刚写的几行一时读不出来：要说正被占着，不能当成没有
/// 就换掉。日志里是撤回的，少了它撤回过的又能用；是现在用着的那个包的，带不过来就换回旧的。
#[cfg(windows)]
#[test]
fn what_cannot_be_read_right_now_is_not_taken_as_missing() {
    let mut here = at_work();
    let old = here.backup(Scope::Library);
    here.catalog(&bundle(1));
    here.catalog(&revoke("撤整包", "bundle", "整包"));
    here.catalog(&switch(Some("包新1")));
    let busy = |here: &mut Machine, package: &Path, sql: &str, from: Step, until: Step| {
        // 重开以后日志是空的，里面只有下面这几行。
        here.restart();
        let log = here.dir.join("library.sqlite-wal");
        let library = Connection::open(here.dir.join("library.sqlite")).unwrap();
        library.execute_batch(sql).unwrap();
        drop(library);
        let opened = here.open(package).unwrap();
        let mut held = None;
        let error = opened
            .restore(here.shelf(), BackupScope::Library, &mut |step| {
                if step == from && held.is_none() {
                    let log = fs::File::open(&log).unwrap();
                    log.try_lock().unwrap();
                    held = Some(log);
                } else if step == until {
                    held = None;
                }
                ControlFlow::Continue(())
            })
            .expect_err(sql);
        assert_eq!(error.kind, IN_USE, "{:?}\n{sql}", error.detail);
        assert!(!here.shelf().closed(), "现在的库没有动");
    };
    let (from, until) = (
        Step::Preparing { done: 2, total: 3 },
        Step::Preparing { done: 1, total: 1 },
    );
    for sql in [
        "INSERT INTO revocations (id, kind, target, reason) VALUES ('后来撤的', 'recipe', '没有人用的', '自拟')",
        "INSERT INTO recipe_versions (recipe, version, number, body, origin) VALUES ('配方', '刚写的', 9, '{}', '{}')",
    ] {
        busy(&mut here, &old, sql, from, until);
    }
    // 放开以后照样恢复，一样不少。
    here.restore(&old, BackupScope::Library).unwrap();
    handled_again(&here, "撤整包");
    handled_again(&here, "后来撤的");
    assert_eq!(here.in_library(POINTER), ["包新1"]);

    // 包里缺了、要留下来的书也一样：它的任务读不出来、整个本社库这会儿读不了，都不能就照包里的列。书大一些，抄它的
    // 时候才会问要不要停，好在那时放开。
    let mut here = at_work();
    here.edit(
        0,
        "INSERT INTO checkpoints (id, task, kind, body) VALUES ('很长', '任务0', 'plan', hex(zeroblob(2200000)))",
    );
    let without = backup_without_the_first(&mut here);
    let (from, until) = (
        Step::Preparing { done: 1, total: 2 },
        Step::Preparing { done: 2, total: 2 },
    );
    for sql in [
        "UPDATE task_list SET state = 'failed', page = 'needs_editor' WHERE task = '任务0'",
        // 库的头一页，打开它先要读的。
        &format!("PRAGMA user_version = {}", LIBRARY.latest()),
    ] {
        busy(&mut here, &without, sql, from, until);
    }
    here.restore(&without, BackupScope::Library).unwrap();
    assert_eq!(here.in_library(LISTED)[0], "任务0 failed");
}
