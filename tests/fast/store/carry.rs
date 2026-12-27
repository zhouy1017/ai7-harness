//! 第三阶段的表带到另一台电脑、恢复回来、两台合并，各是什么样子。

use std::collections::BTreeSet;

use ai7_model::send::Outcome;
use ai7_protocol::ops::{backup::BackupScope, restore::MergeWhat};
use ai7_store::{backup::Scope, digest::Digest, migrate::BOOK, not_written};
use rusqlite::{Connection, types::Value};

use super::{
    rows,
    tables::{before_stage_three, dump, open, tables},
};
use crate::restore::{BOOKS, Machine, book, real};

/// 一台电脑，第一本书正做到一半，见 `rows.rs`。
fn at_work() -> Machine {
    let machine = Machine::with_two_books();
    machine.edit(0, &rows::book(0, "甲书的字"));
    machine.catalog(&rows::library("自拟"));
    machine.catalog(&rows::listed(0, BOOKS[0], "甲书"));
    machine
}

/// 写得进去没有。
fn try_edit(machine: &Machine, sql: &str) -> bool {
    let sql = real(sql);
    let store = machine.shelf().book(book(0));
    store
        .run(move |write| write.execute_batch(&sql).map_err(not_written))
        .is_ok()
}

fn send(key: &str, id: &str, number: u32, resends: &str) -> String {
    format!(
        "INSERT INTO attempts (id, send_key, number, resends, step, process, stage, route, sent) VALUES
             ('{id}', '{key}', {number}, {resends}, '任务0/check-1/read/1', '新进程', 'registered', '{{}}', '{{}}');"
    )
}

fn receive(id: &str, outcome: &str) -> String {
    format!(
        "UPDATE attempts SET stage = 'maybe_sent' WHERE id = '{id}';
         UPDATE attempts SET stage = 'received', outcome = '{outcome}', receipt = '{{\"为\":\"{id}\"}}'
             WHERE id = '{id}';"
    )
}

const ATTEMPTS: &str = "SELECT id || ' ' || coalesce(outcome, stage) FROM attempts ORDER BY id";
const TASKS: &str = "SELECT id || ' ' || state || ' ' || page || ' ' || coalesce(why, '')
                     FROM tasks ORDER BY id";

/// 正在做的带到另一台电脑上都是停下的，也不许当成没发过再发一次；这一台不受影响，照样往下做。
#[test]
fn what_is_under_way_does_not_run_on_in_the_copy() {
    let mut here = at_work();
    let whole = here.backup(Scope::Library);
    let one = here.backup(Scope::Book { book: book(0) });
    let mut there = Machine::empty();
    there.restore(&whole, BackupScope::Library).unwrap();
    let mut single = Machine::empty();
    single
        .restore(&one, BackupScope::Book { book: book(0) })
        .unwrap();

    for copy in [&there, &single] {
        assert_eq!(
            copy.in_book(0, ATTEMPTS),
            [
                "不明0 unknown",
                "在途0 unknown",
                "拒单0 window_exhausted",
                "收到0 completed",
                "登记0 unknown",
            ]
        );
        // 改过的回执，发送那边照样读得懂。
        for receipt in copy.in_book(0, "SELECT receipt FROM attempts") {
            serde_json::from_str::<Outcome>(&receipt).unwrap();
        }
        assert_eq!(
            copy.in_book(0, "SELECT state || ' ' || why FROM recovery_plans"),
            ["stopped restored"]
        );
        assert_eq!(
            copy.in_book(0, "SELECT place || state FROM run_steps ORDER BY place"),
            ["0done", "1unknown", "2ready"]
        );
        let stopped = [
            "任务0 interrupted needs_editor restored",
            "做完0 done finished ",
            "等额度0 interrupted needs_editor restored",
        ];
        assert_eq!(copy.in_book(0, TASKS), stopped);
        let list = "SELECT task || ' ' || state || ' ' || page || ' ' || coalesce(why, '')
                        || coalesce(continue_at, '') FROM task_list ORDER BY task";
        assert_eq!(copy.in_library(list), stopped);
        assert_eq!(
            copy.in_book(
                0,
                "SELECT state || why FROM work_orders WHERE task = '任务0'"
            ),
            ["interruptedrestored"]
        );
        // 同样的内容再发要编辑同意；换一家也一样。
        assert!(!try_edit(copy, &send("键在途0", "再发", 2, "NULL")));
        assert!(!try_edit(
            copy,
            &format!(
                "INSERT INTO repeat_guard_keys (key, result_key, body) VALUES ('换一家', '结果登记0', '{{}}'); {}",
                send("换一家", "再发", 1, "NULL")
            )
        ));
        assert!(try_edit(copy, &send("键在途0", "再发", 2, "'在途0'")));
        // 断路器和额度只说原来那台的事。
        let local = "SELECT (SELECT count(*) FROM failure_counts) || (SELECT count(*) FROM quota_snapshots)";
        assert_eq!(copy.in_library(local), ["00"]);
        assert_eq!(
            copy.in_book(0, "SELECT times || '' FROM failure_counts"),
            ["2"]
        );
    }

    let running =
        "SELECT stage || (SELECT state FROM recovery_plans) FROM attempts WHERE id = '在途0'";
    assert_eq!(here.in_book(0, running), ["maybe_sentscheduled"]);
    assert_eq!(here.in_book(0, TASKS)[0], "任务0 running running ");
    here.restart();
    assert_eq!(
        here.in_library("SELECT count(*) || '' FROM failure_counts"),
        ["1"]
    );
}

/// 恢复过一次、后来做完了的，再备份一次不会又变回停下的。
#[test]
fn a_task_finished_after_a_restore_stays_finished() {
    let there = at_work().copy();
    there.edit(
        0,
        "UPDATE tasks SET state = 'done', page = 'finished', why = NULL",
    );
    let again = there.copy();
    let states = "SELECT DISTINCT state || page FROM tasks";
    assert_eq!(again.in_book(0, states), ["donefinished"]);
}

/// 书库里第三阶段加的表。新旧结论的对比不并，并完重新比，所以不算。
fn new_tables() -> Vec<String> {
    let old = tables(&open(&before_stage_three(&BOOK)));
    let mut all = tables(&open(&BOOK));
    all.retain(|table| !old.contains(table) && table != "standings");
    all
}

/// 一个书库里第三阶段的各表，一行一行的。`seq` 和“第几次”是各库自己排的，不比。
fn contents(machine: &mut Machine, file: &str) -> Vec<(String, String)> {
    machine.close();
    let connection = Connection::open(machine.dir.join(file)).unwrap();
    let mut found = Vec::new();
    for table in new_tables() {
        let columns: Vec<String> = connection
            .prepare("SELECT name FROM pragma_table_info(?1)")
            .unwrap()
            .query_map([&table], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        for row in dump(&connection, &table) {
            let row: Vec<(&String, Value)> = columns
                .iter()
                .zip(row)
                .filter(|(column, _)| !matches!(column.as_str(), "seq" | "number"))
                .collect();
            found.push((table.clone(), format!("{row:?}")));
        }
    }
    drop(connection);
    machine.start();
    found.sort();
    found
}

fn book_file() -> String {
    format!("books/{}.sqlite", BOOKS[0])
}

/// 两台各做了各的任务，合起来一行不少；同一个包再合一次什么也不变；并回去以后两台一样。
#[test]
fn what_both_machines_did_is_kept_and_merging_twice_changes_nothing() {
    let mut here = at_work().copy();
    let there = here.copy();
    here.edit(0, &rows::book(8, "这边的字"));
    there.edit(0, &rows::book(9, "那边的字"));
    // 从头恢复一遍，在做的先停稳，好逐行比。
    let mut there = there.copy();
    let package = there.backup(Scope::Library);

    let seen = here.preview(&package);
    assert_eq!(seen.preview.conflicts, 0);
    let records = seen.preview.lines.iter();
    let records = records.clone().find(|line| line.what == MergeWhat::Records);
    let added = records.unwrap().added;
    assert_eq!(added, 4, "预览里数三个任务和一份草稿，不数每一条事实");
    here.merge(&package, None);
    let (ours, theirs) = (
        contents(&mut here, &book_file()),
        contents(&mut there, &book_file()),
    );
    let filled: BTreeSet<&str> = theirs.iter().map(|(table, _)| &**table).collect();
    let new = new_tables();
    assert_eq!(
        filled,
        new.iter().map(|table| &**table).collect(),
        "有的表没有放内容"
    );
    for row in &theirs {
        assert!(ours.contains(row), "没有并过来：{row:?}");
    }
    let mine =
        |rows: &[(String, String)]| rows.iter().filter(|row| row.1.contains("这边的字")).count();
    assert_eq!(mine(&ours), 23, "这边自己的一处不少");

    assert!(!here.preview(&package).changes);
    let back = here.backup(Scope::Library);
    there.merge(&back, None);
    assert!(!there.preview(&back).changes);
    // 刚并进来的在做的那几件，装包时已经停下。
    let mut here = here.copy();
    assert_eq!(
        contents(&mut here, &book_file()),
        contents(&mut there, &book_file())
    );
}

/// 那边接着做完的，这边跟着算做完；反过来，拿旧包来合不会把做完的退回去。
#[test]
fn work_finished_on_the_other_machine_is_finished_here() {
    let mut here = at_work();
    let old = here.backup(Scope::Library);
    let there = here.copy();
    there.edit(
        0,
        &format!(
            "{} {}
             INSERT INTO artifacts (id, task, step, kind, version, tags, digest, body) VALUES
                 ('那边做的', '任务0', '任务0/check-1/read/1', 'finding_list', '版0', '[]', x'09', '自拟');
             UPDATE subscriptions SET delivery = 'received' WHERE send_key = '键在途0';
             UPDATE run_steps SET state = 'done', why = NULL, result = '那边做的' WHERE place = 1;
             UPDATE attempts SET outcome = 'completed', receipt = '{{\"查清\":1}}' WHERE id = '不明0';
             UPDATE work_orders SET state = 'done', why = NULL, receipt = '{{}}' WHERE task = '任务0';
             UPDATE tasks SET state = 'done', page = 'finished', why = NULL WHERE id IN ('任务0', '等额度0');
             UPDATE asides SET adopted = '标0-5';",
            send("键在途0", "再发", 2, "'在途0'"),
            receive("再发", "completed")
        ),
    );
    there.catalog(
        "UPDATE task_list SET state = 'done', page = 'finished', why = NULL, continue_at = NULL",
    );
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    assert_eq!(
        here.in_book(0, TASKS).join(","),
        there.in_book(0, TASKS).join(",")
    );
    assert_eq!(
        here.in_book(
            0,
            "SELECT place || state || coalesce(result, '') FROM run_steps ORDER BY place"
        ),
        ["0done材料0", "1done那边做的", "2running"]
    );
    assert_eq!(
        here.in_book(
            0,
            "SELECT delivery FROM subscriptions WHERE send_key = '键在途0'"
        ),
        ["received"]
    );
    // 那边查清的跟着查清。这边在途的那一次，下落还是这边自己来写。
    assert_eq!(
        here.in_book(0, ATTEMPTS),
        [
            "不明0 completed",
            "再发 completed",
            "在途0 maybe_sent",
            "拒单0 window_exhausted",
            "收到0 completed",
            "登记0 registered",
        ]
    );
    // 在那边做完的，这边不到点又自己接着做。
    assert_eq!(
        here.in_book(0, "SELECT state || why FROM recovery_plans"),
        ["stoppedfinished"]
    );
    assert_eq!(
        here.in_library("SELECT DISTINCT state || page FROM task_list"),
        ["donefinished"]
    );
    assert_eq!(
        here.in_book(0, "SELECT count(adopted) || '' FROM asides"),
        ["1"]
    );

    let after = contents(&mut here, &book_file());
    if here.preview(&old).changes {
        here.merge(&old, None);
    }
    assert_eq!(
        contents(&mut here, &book_file()),
        after,
        "旧包把做完的退回去了"
    );
}

/// 分开以后，两台各把同一件事发了一次：两次都留着，号不撞；一台不明、另一台没提的，还是不明。
#[test]
fn sends_from_both_machines_are_all_on_record() {
    let mut here = at_work().copy();
    let there = here.copy();
    for (machine, id) in [(&here, "这边"), (&there, "那边")] {
        machine.edit(
            0,
            &format!(
                "INSERT INTO repeat_guard_keys (key, result_key, body) VALUES ('同一个键', '同一件', '{{}}');
                 {} {}",
                send("同一个键", id, 1, "NULL"),
                receive(id, "completed")
            ),
        );
    }
    there.edit(
        0,
        &format!(
            "UPDATE attempts SET outcome = 'completed', receipt = '{{}}' WHERE id = '在途0'; {} {}",
            send("键拒单0", "再试", 2, "NULL"),
            receive("再试", "unknown")
        ),
    );
    here.merge(&there.backup(Scope::Library), None);
    let numbers = "SELECT id || number FROM attempts WHERE send_key IN ('同一个键', '键拒单0')
                   ORDER BY send_key, number";
    assert_eq!(
        here.in_book(0, numbers),
        ["这边1", "那边2", "拒单01", "再试2"]
    );
    let states = here.in_book(0, ATTEMPTS);
    assert!(
        states.contains(&"在途0 completed".to_owned()),
        "那边查清了的"
    );
    assert!(states.contains(&"不明0 unknown".to_owned()));
    // 两次的格式都坏了要重问，写明替哪一次就行，不会被另一次一直挡着。
    assert!(!try_edit(&here, &send("同一个键", "再问", 3, "NULL")));
    assert!(try_edit(&here, &send("同一个键", "再问", 3, "'这边'")));
    for key in ["键不明0", "键拒单0", "键登记0"] {
        assert!(!try_edit(&here, &send(key, "又发", 9, "NULL")), "{key}");
    }
}

const DRAFT: &str = "SELECT content FROM document_drafts";
const SAVED: &str =
    "SELECT made_by || content FROM document_versions WHERE id <> '文版0' ORDER BY content";

fn write_draft(machine: &Machine, text: &str) {
    machine.edit(0, &format!("UPDATE document_drafts SET content = '{text}'"));
}

/// 没存成一版的草稿：只有一边改过的跟着改；两边都改过的两份都在，不问编辑，再并一次不多出来。
#[test]
fn no_draft_is_lost() {
    let mut here = at_work().copy();
    let mut there = here.copy();
    write_draft(&there, "那边改的");
    here.merge(&there.backup(Scope::Library), None);
    assert_eq!(here.in_book(0, DRAFT), ["那边改的"]);
    assert!(here.in_book(0, SAVED).is_empty());

    write_draft(&here, "这边又改的");
    write_draft(&there, "那边又改的");
    let package = there.backup(Scope::Library);
    let seen = here.preview(&package);
    assert!(seen.changes);
    assert_eq!(seen.preview.conflicts, 0);
    here.merge(&package, None);
    assert_eq!(here.in_book(0, DRAFT), ["这边又改的"]);
    assert_eq!(here.in_book(0, SAVED), ["merge那边又改的"]);
    // 留下的那一版和别的版一样，编号认得出来。
    let id = &here.in_book(
        0,
        "SELECT id FROM document_versions WHERE made_by = 'merge'",
    )[0];
    id.parse::<ai7_protocol::ids::VersionId>().unwrap();
    assert!(!here.preview(&package).changes);

    there.merge(&here.backup(Scope::Library), None);
    assert_eq!(there.in_book(0, DRAFT), ["这边又改的"]);
    assert_eq!(there.in_book(0, SAVED), ["merge那边又改的"]);

    // 两台碰巧改成了一样的，不多留一份。
    for (machine, at) in [(&here, 1), (&there, 2)] {
        write_draft(machine, "想到一处");
        machine.edit(0, &format!("UPDATE document_drafts SET at = {at}"));
    }
    here.merge(&there.backup(Scope::Library), None);
    assert_eq!(here.in_book(0, SAVED).len(), 1);

    // 那边存成了一版，草稿就没了：这边没动过，跟着没有。
    there.edit(
        0,
        "INSERT INTO document_versions (id, document, from_version, made_by, title, digest, content)
             SELECT '存下的', id, from_version, 'editor', title, x'01', content FROM document_drafts;
         DELETE FROM document_drafts;",
    );
    let package = there.backup(Scope::Library);
    // 另一台在它存下以前又写了几句：那几句还是草稿。
    let mut third = here.copy();
    write_draft(&third, "第三台写的");
    here.merge(&package, None);
    assert!(here.in_book(0, DRAFT).is_empty());
    assert_eq!(here.in_book(0, SAVED).len(), 2);
    third.merge(&package, None);
    assert_eq!(third.in_book(0, DRAFT), ["第三台写的"]);
    here.merge(&third.backup(Scope::Library), None);
    assert_eq!(here.in_book(0, DRAFT), ["第三台写的"]);
}

/// 在一段上记“查过”，查的是 `text` 这几个字。
fn checked(machine: &Machine, paragraph: &str, text: &str, state: &str) {
    let content = Digest::default().text(text).done();
    let content: String = content.iter().map(|byte| format!("{byte:02x}")).collect();
    machine.edit(
        0,
        &format!(
            "INSERT OR REPLACE INTO coverage (stage, unit_kind, unit, chapter, state, content, task)
             VALUES ('close_check', 'paragraph', '{paragraph}', '章0', '{state}', x'{content}', '任务0')"
        ),
    );
}

/// 查过哪里跟着正文走：两台查的是不同的写法，合完只有现在这样写的那一段算查过。
#[test]
fn only_the_wording_that_was_checked_counts_as_checked() {
    let mut here = at_work().copy();
    let there = here.copy();
    let change = |machine: &Machine, paragraph: &str, text: &str| {
        machine.edit(
            0,
            &format!("UPDATE paragraphs SET text = '{text}' WHERE id = '{paragraph}'"),
        );
    };
    // 第一段：这边改过字，那边查的是改以前的。
    change(&here, "段0-0", "这边改的。");
    checked(&there, "段0-0", "第一段。", "checked");
    // 第二段：那边改过又查过，这边查的是改以前的。
    checked(&here, "段0-1", "第二段。", "checked");
    change(&there, "段0-1", "那边改的。");
    checked(&there, "段0-1", "那边改的。", "checked");
    // 第三段：都没改，这边没查成，那边查成了。
    checked(&here, "段0-2", "第三段。", "refused");
    checked(&there, "段0-2", "第三段。", "checked");
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    assert_eq!(here.texts(0), ["这边改的。", "那边改的。", "第三段。"]);
    let mut counted = Vec::new();
    for (place, text) in here.texts(0).iter().enumerate() {
        let content = Digest::default().text(text).done();
        let content: String = content.iter().map(|byte| format!("{byte:02X}")).collect();
        let now = format!(
            "SELECT state FROM coverage WHERE unit = '段0-{place}' AND hex(content) = '{content}'"
        );
        counted.push(here.in_book(0, &now).join(""));
    }
    assert_eq!(counted, ["", "checked", "checked"]);
    assert!(!here.preview(&package).changes);
}

/// 本社库：两台各建了一版技能，都在；用哪个包各台自己定；那边撤回过的，这边从头处理。
#[test]
fn releases_from_both_machines_come_together() {
    let mut here = at_work();
    here.catalog(
        "UPDATE revocations SET stage = 'finished'; UPDATE repair_queue SET state = 'done'",
    );
    let there = here.copy();
    for (machine, version) in [(&here, "这边"), (&there, "那边")] {
        machine.catalog(&format!(
            "INSERT INTO skill_versions (skill, version, number, body, origin)
                 VALUES ('技能', '{version}', 2, x'07', '{{}}');
             INSERT INTO bundle_versions (bundle, purpose, body) VALUES ('{version}包', 'full_review', '{{}}');
             INSERT INTO bundle_skills (bundle, skill, version) VALUES ('{version}包', '技能', '{version}');
             UPDATE recipe_pointers SET bundle = '{version}包', epoch = 2;
             INSERT INTO experience_events (id, kind, body) VALUES ('{version}经验', 'decided', '{{}}');
             UPDATE model_accounts SET label = '{version}改的名字';"
        ));
    }
    there.catalog(
        "INSERT INTO revocations (id, kind, target, reason, stage)
             VALUES ('那边撤的', 'skill', '技一', '自拟', 'finished');
         INSERT INTO model_accounts (id, label, provider, site, pool, address)
             VALUES ('新连接', '那边加的', 'openai', 'cn', '池二', x'08')",
    );
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    assert_eq!(
        here.in_library("SELECT version || number FROM skill_versions ORDER BY number"),
        ["技一1", "这边2", "那边3"]
    );
    assert_eq!(
        here.in_library("SELECT bundle || epoch FROM recipe_pointers"),
        ["这边包2"]
    );
    assert_eq!(
        here.in_library("SELECT id FROM experience_events ORDER BY seq"),
        ["经验", "这边经验", "那边经验"]
    );
    assert_eq!(
        here.in_library("SELECT id || stage FROM revocations ORDER BY seq"),
        ["撤回0finished", "那边撤的noted"]
    );
    // 从包里来的书，这里撤回过的每一次都要重新看：里面可能有撤回以前做的。
    assert_eq!(
        here.in_library("SELECT revocation || state FROM repair_queue ORDER BY book, revocation"),
        [
            "撤回0waiting",
            "那边撤的waiting",
            "撤回0waiting",
            "那边撤的waiting"
        ]
    );
    assert_eq!(
        here.in_library("SELECT label FROM model_accounts ORDER BY id"),
        ["那边加的", "这边改的名字"]
    );
    assert!(!here.preview(&package).changes);
}

/// 把删掉的一本书恢复回来：它的任务照包里的列，别的书的不动；这里撤回过的，这本要重新修。
#[test]
fn one_book_brought_back_brings_its_own_tasks_and_waits_for_repairs() {
    let mut here = at_work();
    here.catalog(&rows::listed(1, BOOKS[1], "乙书"));
    let package = here.backup(Scope::Book { book: book(0) });
    here.catalog(&format!(
        "INSERT INTO task_list (task, book, kind, title, state, page, started_at)
             VALUES ('备份以后', '{}', 'ask', '问', 'done', 'finished', 1);
         UPDATE repair_queue SET state = 'done';
         INSERT INTO revocations (id, kind, target, reason) VALUES ('后来撤的', 'recipe', '配一', '自拟');
         UPDATE books SET state = 'removed' WHERE id = '{}'",
        BOOKS[0], BOOKS[0]
    ));
    here.edit(
        0,
        "UPDATE tasks SET state = 'done', page = 'finished' WHERE id = '任务0'",
    );
    here.restore(&package, BackupScope::Book { book: book(0) })
        .unwrap();
    assert_eq!(
        here.in_library("SELECT task || ' ' || state FROM task_list ORDER BY book, task"),
        [
            "任务0 interrupted",
            "做完0 done",
            "等额度0 interrupted",
            "任务1 running",
            "做完1 done",
            "等额度1 waiting",
        ]
    );
    assert_eq!(
        here.in_book(0, TASKS)[0],
        "任务0 interrupted needs_editor restored"
    );
    assert_eq!(
        here.in_library("SELECT revocation || state FROM repair_queue ORDER BY book, revocation"),
        [
            "后来撤的waiting",
            "撤回0waiting",
            "撤回1waiting",
            "撤回1done"
        ]
    );
}

/// 一本书删干净，本社库里它的任务和待修也没了；撤回过什么、积累的经验还在。
#[test]
fn deleting_a_book_takes_its_tasks_and_repairs_along() {
    let here = at_work();
    here.catalog(&format!(
        "INSERT INTO experience_events (id, kind, book, body) VALUES ('这本的', 'decided', '{}', '{{}}');
         DELETE FROM books WHERE id = '{}'",
        BOOKS[0], BOOKS[0]
    ));
    let left = "SELECT (SELECT count(*) FROM task_list) || (SELECT count(*) FROM repair_queue)
                    || (SELECT count(*) FROM revocations) || (SELECT count(*) FROM experience_events)";
    assert_eq!(here.in_library(left), ["0012"]);
}
