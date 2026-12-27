//! 整库恢复到旧备份：备份以后在这台上撤回过的仍算撤回，生效指针不许又指回撤回的包。

use std::fs;

use ai7_protocol::ops::backup::BackupScope;
use ai7_store::backup::Scope;
use rusqlite::Connection;

use super::rows;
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

const POINTER: &str = "SELECT coalesce(bundle, '停用') FROM recipe_pointers";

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

/// 现在的本社库坏了一截，正要靠恢复来救：读得出来的撤回照样算数。
#[test]
fn a_damaged_library_still_says_what_was_revoked() {
    let mut here = at_work();
    let old = here.backup(Scope::Library);
    here.catalog(&bundle(1));
    here.catalog(&revoke("后来撤的", "bundle", "整包"));
    here.catalog(&switch(Some("包新1")));
    here.close();
    let library = here.dir.join("library.sqlite");
    let connection = Connection::open(&library).unwrap();
    // 配方那张表的头一页写坏，别的还读得出来。
    let (page, size): (i64, i64) = connection
        .query_row(
            "SELECT (SELECT rootpage FROM sqlite_schema WHERE name = 'recipe_versions'),
                    (SELECT page_size FROM pragma_page_size)",
            [],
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
    let waiting = "SELECT revocation || CASE book WHEN '00000000-0000-4000-8000-000000000001' THEN '甲' ELSE '乙' END || state
         FROM repair_queue ORDER BY 1";
    assert_eq!(
        here.in_library(waiting),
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

/// 包里缺了、恢复时留下来的那本书，也照样排着等修。
#[test]
fn a_book_kept_because_the_backup_lacks_it_waits_too() {
    let mut here = at_work();
    here.catalog("DELETE FROM repair_queue");
    let file = here.dir.join(format!("books/{}.sqlite", BOOKS[0]));
    let aside = here.dir.join("先挪开");
    here.close();
    fs::rename(&file, &aside).unwrap();
    here.start();
    let old = here.backup(Scope::Library);
    here.close();
    fs::rename(&aside, &file).unwrap();
    here.start();
    here.catalog(&revoke("后来撤的", "bundle", "整包"));
    assert!(here.restore(&old, BackupScope::Library).unwrap());
    let used = "SELECT count(*) || '' FROM tasks WHERE bundle = '整包'";
    assert_eq!(here.in_book(0, used), ["1"], "这本留下来了");
    handled_again(&here, "后来撤的");
    let before = "SELECT book FROM repair_queue WHERE revocation = '撤回0'";
    assert_eq!(here.in_library(before), [BOOKS[0]]);
}
