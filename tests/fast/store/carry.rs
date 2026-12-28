//! 第三阶段的表带到另一台电脑、恢复回来、两台合并，各是什么样子。

use std::{collections::BTreeSet, fs, ops::ControlFlow, path::Path};

use ai7_model::send::Outcome;
use ai7_protocol::{
    ops::{
        backup::BackupScope,
        restore::{BookHere, MergeWhat},
    },
    work::{
        order::GapWhy,
        status::{PlanStopped, UnknownWhy},
    },
};
use ai7_store::{
    backup::{self, IfDamaged, Scope},
    digest::Digest,
    migrate::BOOK,
    not_written,
};
use rusqlite::{Connection, types::Value};

use super::{
    rows,
    tables::{before_stage_three, dump, open, tables},
    upgrades::older,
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
             ('{id}', '{key}', {number}, {resends}, '任务0/check-1/read/1', '新进程', 'registered', '{{}}', '[]');"
    )
}

fn receive(id: &str, outcome: &str) -> String {
    let why = if outcome == "unknown" {
        r#"'"no_ending"'"#
    } else {
        "NULL"
    };
    format!(
        "UPDATE attempts SET stage = 'maybe_sent' WHERE id = '{id}';
         UPDATE attempts SET stage = 'received', outcome = '{outcome}', why = {why}, receipt = '{{\"为\":\"{id}\"}}'
             WHERE id = '{id}';"
    )
}

const ATTEMPTS: &str = "SELECT id || ' ' || coalesce(outcome, stage) FROM attempts ORDER BY id";
const TASKS: &str =
    "SELECT id || ' ' || state || ' ' || page || ' ' || coalesce(why ->> 'kind', '')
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
        // 为什么停下，写的是协议里的那几种，前端说得出来。
        let why = |sql: &str| copy.in_book(0, sql).remove(0);
        let plan: PlanStopped =
            serde_json::from_str(&why("SELECT why FROM recovery_plans")).unwrap();
        let task: GapWhy =
            serde_json::from_str(&why("SELECT why FROM tasks WHERE id = '任务0'")).unwrap();
        let sent: UnknownWhy =
            serde_json::from_str(&why("SELECT why FROM attempts WHERE id = '在途0'")).unwrap();
        assert_eq!(
            (plan, task, sent),
            (
                PlanStopped::Restored,
                GapWhy::Restored {},
                UnknownWhy::AppStopped
            )
        );
        let listed = "SELECT json_quote(json_extract(detail, '$.plan.why')) FROM task_list
             WHERE json_extract(detail, '$.plan.state') = 'stopped'";
        let listed: PlanStopped = serde_json::from_str(&copy.in_library(listed)[0]).unwrap();
        assert_eq!(listed, PlanStopped::Restored);
        // 改过的回执，发送那边照样读得懂。
        for receipt in copy.in_book(0, "SELECT receipt FROM attempts") {
            serde_json::from_str::<Outcome>(&receipt).unwrap();
        }
        assert_eq!(
            copy.in_book(0, "SELECT state || ' ' || why FROM recovery_plans"),
            [r#"stopped "restored""#]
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
        let list =
            "SELECT task || ' ' || state || ' ' || page || ' ' || coalesce(why ->> 'kind', '')
                        || coalesce(continue_at, '') FROM task_list ORDER BY task";
        assert_eq!(copy.in_library(list), stopped);
        assert_eq!(
            copy.in_book(
                0,
                "SELECT state || why FROM work_orders WHERE task = '任务0'"
            ),
            [r#"interrupted{"kind":"restored"}"#]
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

/// 停下了、计划却还排着的任务（探路做到一半断了就是这样）：到了那边计划不再算数，不会自己继续，停着的原因也跟着
/// 改成从备份恢复。计划早就停了的、没有计划的，说的还是原来的原因。
#[test]
fn a_stopped_task_whose_plan_was_still_on_says_it_was_restored() {
    let here = at_work();
    let why = r#"{"kind":"service_down"}"#;
    here.edit(
        0,
        &format!(
            "UPDATE tasks SET state = 'interrupted', page = 'needs_editor', why = '{why}' WHERE id = '等额度0';
             INSERT INTO tasks (id, kind, title, state, why, page, frozen) VALUES
                 ('计划停了0', 'review', '全面审阅', 'interrupted', '{why}', 'needs_editor', '{{}}'),
                 ('没有计划0', 'review', '全面审阅', 'interrupted', '{why}', 'needs_editor', '{{}}');
             INSERT INTO recovery_plans (id, task, attempt, pool, window, resets_at, continue_at, grace_until,
                     frozen, state, why)
                 VALUES ('停了的', '计划停了0', '拒单0', '池', 'weekly', 1000, 1060, 90000, '{{}}', 'stopped',
                     '\"too_late\"');"
        ),
    );
    here.catalog(&format!(
        "UPDATE task_list SET state = 'interrupted', page = 'needs_editor', why = '{why}' WHERE task = '等额度0';
         INSERT INTO task_list (task, book, kind, title, state, why, page, started_at, changed_at) VALUES
             ('计划停了0', '{id}', 'review', '自拟', 'interrupted', '{why}', 'needs_editor', 1, 2),
             ('没有计划0', '{id}', 'review', '自拟', 'interrupted', '{why}', 'needs_editor', 1, 2)",
        id = BOOKS[0]
    ));
    let one = here.backup(Scope::Book { book: book(0) });
    let mut single = Machine::empty();
    single
        .restore(&one, BackupScope::Book { book: book(0) })
        .unwrap();
    for copy in [&here.copy(), &single] {
        let stopped = [
            "任务0 interrupted needs_editor restored",
            "做完0 done finished ",
            "没有计划0 interrupted needs_editor service_down",
            "等额度0 interrupted needs_editor restored",
            "计划停了0 interrupted needs_editor service_down",
        ];
        assert_eq!(copy.in_book(0, TASKS), stopped);
        let list =
            "SELECT task || ' ' || state || ' ' || page || ' ' || coalesce(why ->> 'kind', '')
                        || coalesce(continue_at, '') FROM task_list ORDER BY task";
        assert_eq!(copy.in_library(list), stopped);
        assert_eq!(
            copy.in_book(0, "SELECT state || why FROM recovery_plans ORDER BY id"),
            [r#"stopped"too_late""#, r#"stopped"restored""#]
        );
    }
    assert_eq!(
        here.in_book(0, TASKS)[3],
        "等额度0 interrupted needs_editor service_down",
        "原来那台不受影响"
    );
}

/// 工单照计划的先后读。单是乱着写进去的，行号到哪里都不是计划的先后，编号也不是；恢复、合并以后两台读到的一样。
#[test]
fn orders_are_read_as_planned_on_every_machine() {
    let mut here = at_work().copy();
    let there = here.copy();
    let add = |number: u32| {
        format!(
            "INSERT INTO work_orders (task, key, place, kind, target, body)
                 VALUES ('任务0', 'check-{number}', {}, 'close_check', '章{number}', '{{}}');",
            number - 1
        )
    };
    there.edit(0, &[11, 3, 10, 2, 12].map(add).concat());
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    let planned = "SELECT key FROM work_orders WHERE task = '任务0' ORDER BY place, key";
    let expected = [
        "check-1", "check-2", "check-3", "check-10", "check-11", "check-12",
    ];
    for machine in [&here, &there, &there.copy()] {
        assert_eq!(machine.in_book(0, planned), expected);
    }
    assert!(!here.preview(&package).changes);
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
    let mine = |rows: Vec<(String, String)>| -> Vec<_> {
        let mine = rows.into_iter().filter(|row| row.1.contains("这边的字"));
        mine.collect()
    };
    let before = mine(contents(&mut here, &book_file()));
    // 从头恢复一遍，在做的先停稳，好逐行比。
    let mut there = there.copy();
    let package = there.backup(Scope::Library);

    let seen = here.preview(&package);
    assert_eq!(seen.preview.conflicts, 0);
    // 逐类核对，不把每一条事实算成一份档案。
    for (what, added) in [
        (MergeWhat::Records, 4),
        (MergeWhat::Documents, 6),
        (MergeWhat::Findings, 10),
        (MergeWhat::Archive, 5),
        (MergeWhat::Materials, 3), // 规范、规范版本、资料。资料下的块和译文不单数。
        (MergeWhat::Skills, 1),
        (MergeWhat::Learning, 1),
        (MergeWhat::Delivery, 2),
        (MergeWhat::Talks, 8),
    ] {
        let line = seen
            .preview
            .lines
            .iter()
            .find(|line| line.what == what)
            .unwrap();
        assert_eq!(line.added, added, "{what:?}");
    }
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
    assert_eq!(mine(ours), before, "这边自己的一处不少");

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
             UPDATE attempts SET outcome = 'completed', why = NULL, receipt = '{{\"查清\":1}}' WHERE id = '不明0';
             UPDATE work_orders SET state = 'done', why = NULL, receipt = '{{}}' WHERE task = '任务0';
             UPDATE tasks SET state = 'done', page = 'finished', why = NULL WHERE id IN ('任务0', '等额度0');
             UPDATE asides SET adopted = '标0-5';",
            send("键在途0", "再发", 2, "'在途0'"),
            receive("再发", "completed")
        ),
    );
    there.catalog(
        "UPDATE task_list SET state = 'done', page = 'finished', why = NULL, continue_at = NULL,
             detail = '{}'",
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
        [r#"stopped"nothing_left""#]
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

/// 分开以后两台各自重排，排出两张同号的单，说的不是一件事：这边的单还是这边的，照样往下做；
/// 那边做出来的东西都并过来。
#[test]
fn two_orders_with_one_number_are_not_mixed() {
    let mut here = at_work();
    here.catalog(&rows::listed(1, BOOKS[1], "乙书"));
    let mut there = here.copy();
    here.edit(
        0,
        r#"INSERT INTO work_orders (task, key, place, kind, target, state, body) VALUES
               ('任务0', 'check-2', 1, 'close_check', '章五', 'running', '{"查":"第五章"}');
           INSERT INTO run_steps (id, task, order_key, step, place, op, state) VALUES
               ('任务0/check-2/judge/0', '任务0', 'check-2', 'judge', 0, 'llm.map_windows', 'ready');
           INSERT INTO checkpoints (id, task, kind, body) VALUES ('这边存的', '任务0', 'plan', '第五章没查');"#,
    );
    there.edit(
        0,
        &format!(
            r#"{} {}
           INSERT INTO work_orders (task, key, place, kind, target, state, body, receipt) VALUES
               ('任务0', 'check-2', 1, 'close_check', '章七', 'done', '{{"查":"第七章"}}', '{{"查完":"第七章"}}');
           INSERT INTO artifacts (id, task, step, kind, version, tags, digest, body) VALUES
               ('第七章的结果', '任务0', '任务0/check-2/judge/0', 'finding_list', '版0', '[]', x'09', '自拟');
           INSERT INTO run_steps (id, task, order_key, step, place, op, state, result) VALUES
               ('任务0/check-2/judge/0', '任务0', 'check-2', 'judge', 0, 'llm.map_windows', 'done', '第七章的结果'),
               ('任务0/check-2/emit/0', '任务0', 'check-2', 'emit', 0, 'emit.findings', 'done', '第七章的结果');
           INSERT INTO step_needs (step, needs) VALUES
               ('任务0/check-2/emit/0', '任务0/check-2/judge/0'),
               ('任务0/check-2/judge/0', '任务0/check-1/read/0');
           INSERT INTO subscriptions (send_key, step, delivery) VALUES
               ('第七章的键', '任务0/check-2/judge/0', 'received');
           INSERT INTO checkpoints (id, task, order_key, kind, body) VALUES
               ('那边接力', '任务0', 'check-2', 'relay', '第七章的疑问'), ('那边存的', '任务0', NULL, 'plan', '查完了');
           INSERT INTO findings (id, task, step, work, category, version, reason, sureness, low, mechanical) VALUES
               ('第七章的发现', '任务0', '任务0/check-2/judge/0', 'close_check', 'typo', '版0', '自拟', 'doubt', 0, 0);
           INSERT INTO coverage (stage, unit_kind, unit, state, content, task) VALUES
               ('close_check', 'chapter', '章七', 'checked', x'02', '任务0');
           UPDATE work_orders SET state = 'done', why = NULL, receipt = '{{}}'
               WHERE task = '任务0' AND key = 'check-1';
           UPDATE tasks SET state = 'done', page = 'finished', why = NULL WHERE id = '任务0';"#,
            "INSERT INTO repeat_guard_keys (key, result_key, body) VALUES ('第七章的键', '第七章', '{}');",
            send("第七章的键", "第七章的外发", 1, "NULL")
                .replace("check-1/read/1", "check-2/judge/0")
                + &receive("第七章的外发", "completed"),
        ),
    );
    let done =
        "UPDATE task_list SET state = 'done', page = 'finished', why = NULL WHERE task = '任务0'";
    there.catalog(done);
    let package = there.backup(Scope::Library);
    here.merge(&package, None);

    let order = "SELECT target || state || body || coalesce(receipt, '') FROM work_orders WHERE key = 'check-2'";
    let steps = "SELECT step || ' ' || state || coalesce(result, '') FROM run_steps WHERE order_key = 'check-2'";
    let same = |here: &Machine| {
        assert_eq!(here.in_book(0, order), [r#"章五running{"查":"第五章"}"#]);
        assert_eq!(here.in_book(0, steps), ["judge ready"]);
        for (table, column) in [("step_needs", "needs"), ("subscriptions", "send_key")] {
            let mixed = format!("SELECT {column} FROM {table} WHERE step LIKE '任务0/check-2/%'");
            assert!(here.in_book(0, &mixed).is_empty(), "{table}");
        }
        // 接着做的时候用最后一个存盘点：不能是那边的。
        let last = "SELECT id FROM checkpoints WHERE task = '任务0' AND id <> '存盘0'";
        assert_eq!(here.in_book(0, last), ["这边存的"]);
        // 第五章还没有查，这个任务就没有做完；任务页上也一样。
        assert_eq!(here.in_book(0, TASKS)[0], "任务0 running running ");
        let list = "SELECT state || page FROM task_list WHERE task = '任务0'";
        assert_eq!(here.in_library(list), ["runningrunning"]);
    };
    same(&here);
    for (table, id) in [
        ("artifacts", "第七章的结果"),
        ("findings", "第七章的发现"),
        ("attempts", "第七章的外发"),
        ("coverage", "章七"),
    ] {
        let column = if table == "coverage" { "unit" } else { "id" };
        let found = format!("SELECT {column} FROM {table} WHERE {column} = '{id}'");
        assert_eq!(here.in_book(0, &found), [id]);
    }
    // 说的是同一件事的那一张，照样跟着算做完。
    let first = "SELECT state FROM work_orders WHERE task = '任务0' AND key = 'check-1'";
    assert_eq!(here.in_book(0, first), ["done"]);
    assert!(!here.preview(&package).changes);
    same(&here);

    // 反过来并，那边做完的也还是那边的。
    there.merge(&here.backup(Scope::Library), None);
    assert_eq!(
        there.in_book(0, order),
        [r#"章七done{"查":"第七章"}{"查完":"第七章"}"#]
    );
    assert_eq!(there.in_book(0, TASKS)[0], "任务0 done finished ");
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
            "UPDATE attempts SET outcome = 'completed', why = NULL, receipt = '{{}}' WHERE id = '在途0'; {} {}",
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
const SAVED: &str = "SELECT iif(beside, '另存', '') || content FROM document_versions WHERE id <> '文版0' ORDER BY content";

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
    assert_eq!(here.in_book(0, SAVED), ["另存那边又改的"]);
    // 留下的那一版和别的版一样，编号认得出来。
    let id = &here.in_book(
        0,
        "SELECT id FROM document_versions WHERE beside AND made_by = 'editor' AND name IS NOT NULL",
    )[0];
    id.parse::<ai7_protocol::ids::VersionId>().unwrap();
    assert!(!here.preview(&package).changes);

    there.merge(&here.backup(Scope::Library), None);
    assert_eq!(there.in_book(0, DRAFT), ["这边又改的"]);
    assert_eq!(there.in_book(0, SAVED), ["另存那边又改的"]);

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

/// 两台碰巧改成了一样的字，就算一样：什么时候改的、中间存过几次不同也不要紧，不另存一份。
#[test]
fn the_same_words_reached_by_different_ways_are_the_same() {
    let mut here = at_work().copy();
    let there = here.copy();
    let write = |machine: &Machine, words: &[&str]| {
        for text in words {
            machine.edit(
                0,
                &format!(
                    "UPDATE document_drafts SET content = '{text}', edits = edits + 1, at = at + edits;
                     UPDATE asides SET edited = '{text}', edits = edits + 1"
                ),
            );
        }
    };
    write(&here, &["想到一处"]);
    write(&there, &["先写成别的", "又改过一次", "想到一处"]);
    let package = there.backup(Scope::Library);
    let seen = here.preview(&package).preview;
    let records = seen
        .lines
        .iter()
        .find(|line| line.what == MergeWhat::Records);
    let records = records.unwrap();
    assert_eq!(
        (records.kept, records.updated, records.conflicts),
        (0, 0, 0)
    );
    here.merge(&package, None);
    assert!(here.in_book(0, SAVED).is_empty());
    let all = "SELECT edited FROM asides UNION ALL SELECT content FROM document_drafts";
    assert_eq!(here.in_book(0, all), ["想到一处", "想到一处"]);
}

/// 那边没存成版的手改留在版本清单里，晚到也不会变成最新的一版。
#[test]
fn a_draft_kept_from_the_other_machine_is_never_the_latest_version() {
    let mut here = at_work().copy();
    let there = here.copy();
    write_draft(&here, "这边改的");
    write_draft(&there, "那边改的");
    here.merge(&there.backup(Scope::Library), None);
    assert_eq!(here.in_book(0, SAVED), ["另存那边改的"]);
    let latest = "SELECT id FROM document_versions WHERE document = '文档0' AND beside = 0
         ORDER BY at DESC, seq DESC LIMIT 1";
    assert_eq!(here.in_book(0, latest), ["文版0"]);
}

/// 存盘点、比改动的结果、复审的答复都用时刻最晚的：先并进来还是后并进来，两台看到的是同一条。
#[test]
fn the_latest_is_the_same_on_both_machines() {
    let write = |machine: &Machine, whose: &str, at: u32| {
        machine.edit(
            0,
            &format!(
                "INSERT INTO checkpoints (id, task, order_key, kind, body, at)
                     VALUES ('{whose}', '任务0', 'check-1', 'relay', '{{}}', {at});
                 INSERT INTO change_reports (id, version, body, at) VALUES ('{whose}', '版0', '{{}}', {at});
                 INSERT INTO finding_checks (id, finding, verdict, step, model, at)
                     VALUES ('{whose}', '发现0', 'keep', '步', '模型', {at});"
            ),
        );
    };
    const LATEST: &str = "SELECT (SELECT id FROM checkpoints WHERE task = '任务0' AND order_key = 'check-1'
             AND kind = 'relay' ORDER BY at DESC, seq DESC LIMIT 1)
        || (SELECT id FROM change_reports WHERE version = '版0' ORDER BY at DESC, seq DESC LIMIT 1)
        || (SELECT id FROM finding_checks WHERE finding = '发现0' ORDER BY at DESC, seq DESC LIMIT 1)";
    let mut here = at_work().copy();
    let mut there = here.copy();
    write(&here, "晚的", 4_000_000_002);
    write(&there, "早的", 4_000_000_001);
    let (ours, theirs) = (here.backup(Scope::Library), there.backup(Scope::Library));
    here.merge(&theirs, None);
    there.merge(&ours, None);
    for machine in [&here, &there] {
        assert_eq!(machine.in_book(0, LATEST), ["晚的晚的晚的"]);
        let all = "SELECT count(*) || '' FROM checkpoints WHERE order_key = 'check-1'";
        assert_eq!(machine.in_book(0, all), ["2"]);
    }
}

/// 分开以后只往前走了一步、换了线路、多查了一段、多写了一份文档，也算有新东西：恢复以前要说出来，不能说
/// “没有不同”。自己刚备的包、没有动过的，还是没有不同。
#[test]
fn any_progress_on_either_side_is_something_new() {
    let mut started = at_work().copy();
    started.edit(
        0,
        "INSERT INTO coverage (stage, unit_kind, unit, chapter, state, content, task)
             VALUES ('close_check', 'paragraph', '段0-1', '章0', 'refused', x'02', '任务0')",
    );
    let package = started.backup(Scope::Library);
    let here = |machine: &Machine, package: &Path| {
        let opened = machine.open(package).unwrap();
        opened.preview(machine.shelf()).unwrap().books[0].here
    };
    assert_eq!(here(&started, &package), BookHere::Same);
    let steps = [
        (
            "查过一段",
            "INSERT INTO coverage (stage, unit_kind, unit, chapter, state, content, task)
                 VALUES ('close_check', 'paragraph', '段0-2', '章0', 'checked', x'02', '任务0')",
        ),
        (
            "补查成了",
            "UPDATE coverage SET state = 'checked' WHERE unit = '段0-1'",
        ),
        (
            "多一张单",
            "INSERT INTO work_orders (task, key, place, kind, target, body)
                 VALUES ('任务0', 'check-2', 1, 'close_check', '章0', '{}')",
        ),
        (
            "单做完了",
            "UPDATE work_orders SET state = 'done', why = NULL, receipt = '{}' WHERE task = '任务0'",
        ),
        (
            "展开了下一步",
            "INSERT INTO run_steps (id, task, order_key, step, place, op, state) VALUES
                 ('任务0/check-1/verify/0', '任务0', 'check-1', 'verify', 0, 'code.verify_quotes', 'ready')",
        ),
        (
            "一步做完了",
            "UPDATE run_steps SET state = 'done', result = '材料0' WHERE place = 2",
        ),
        (
            "多一份文档",
            "INSERT INTO documents (id, kind, channel) VALUES ('又一份', 'press', 'external')",
        ),
        (
            "改了草稿",
            "UPDATE document_drafts SET content = '又写几句', edits = edits + 1",
        ),
        (
            "查清了",
            "UPDATE attempts SET outcome = 'completed', why = NULL WHERE id = '不明0'",
        ),
    ];
    let mut all = String::new();
    // 每一样都从同一个样子开始：只把那本书的文件换回来，比整台重抄快得多。
    let mut later = started.copy();
    let file = later.dir.join(book_file());
    later.close();
    let first = fs::read(&file).unwrap();
    later.start();
    for (what, sql) in steps {
        later.close();
        fs::write(&file, &first).unwrap();
        later.start();
        assert_eq!(here(&later, &package), BookHere::Same, "{what}以前");
        later.edit(0, sql);
        assert_eq!(here(&later, &package), BookHere::NewerHere, "{what}");
        all += &format!("{sql};");
    }
    // 反过来看是一样的条件；合过来就没有不同了。
    later.close();
    fs::write(&file, &first).unwrap();
    later.start();
    later.edit(0, &all);
    let newer = later.backup(Scope::Library);
    assert_eq!(here(&started, &newer), BookHere::NewerInPackage);
    started.merge(&newer, None);
    assert_eq!(here(&started, &newer), BookHere::Same);
}

/// 改这段的草稿，没有采用也没有丢弃的。
const DRAFTS: &str = "SELECT id || ' ' || coalesce(edited, '') FROM asides
    WHERE kind = 'rewrite' AND adopted IS NULL AND discarded_at IS NULL ORDER BY id";

fn aside(id: &str, paragraph: &str, edited: &str) -> String {
    format!(
        "INSERT INTO asides (id, kind, task, paragraph, range_start, range_end, quote, asked, answer, edited,
                             edits)
             VALUES ('{id}', 'rewrite', '任务0', '{paragraph}', 0, 1, '第', '改短些', '自拟', {edited},
                     {edited} IS NOT NULL);"
    )
}

/// 改到一半的改稿跟着书和段落保存，重开还在；丢弃的不再列出来，也不能再采用。
#[test]
fn a_rewrite_is_there_after_reopening_until_it_is_discarded() {
    let mut here = at_work();
    here.edit(0, &aside("二稿", "段0-1", "NULL"));
    here.edit(
        0,
        "UPDATE asides SET edited = '改到一半', edits = edits + 1 WHERE id = '二稿'",
    );
    here.restart();
    assert_eq!(here.in_book(0, DRAFTS), ["二稿 改到一半", "改写0 甲书的字"]);
    let on = "SELECT id || edited FROM asides WHERE paragraph = '段0-1'";
    assert_eq!(here.in_book(0, on), ["二稿改到一半"]);

    here.edit(0, "UPDATE asides SET discarded_at = 9 WHERE id = '二稿'");
    here.restart();
    assert_eq!(here.in_book(0, DRAFTS), ["改写0 甲书的字"]);
    assert!(!try_edit(
        &here,
        "UPDATE asides SET adopted = '标0-1' WHERE id = '二稿'"
    ));
}

/// 采用以后又撤销的，又是一份能用的草稿：重开、恢复以后也一样，拿撤销以前的旧包来合，不会又变回采用了的。
#[test]
fn a_rewrite_freed_by_undoing_its_adoption_stays_free() {
    let mut here = at_work();
    here.edit(0, "UPDATE asides SET adopted = '标0-1'");
    assert!(here.in_book(0, DRAFTS).is_empty());
    let old = here.backup(Scope::Library);
    here.edit(0, "UPDATE asides SET adopted = NULL");
    let free = ["改写0 甲书的字"];
    here.restart();
    assert_eq!(here.in_book(0, DRAFTS), free);
    assert_eq!(here.copy().in_book(0, DRAFTS), free);
    here.merge(&old, None);
    assert_eq!(here.in_book(0, DRAFTS), free);
    let whole = here.backup(Scope::Library);
    here.edit(0, "UPDATE asides SET adopted = '标0-2'");
    here.restore(&whole, BackupScope::Library).unwrap();
    assert_eq!(here.in_book(0, DRAFTS), free);
    assert!(try_edit(&here, "UPDATE asides SET adopted = '标0-2'"));
}

/// 两台都采用过同一份改稿，一台后来撤销了：合过去，那台的草稿也能再用。撤销了又采用、撤销了丢弃的，
/// 也照走得更远的那一台。反过来拿没有撤销的来合，不会又变回采用了的。
#[test]
fn an_adoption_undone_on_one_machine_is_undone_on_the_other() {
    let adopted = "UPDATE asides SET adopted = '标0-1' WHERE id = '改写0'";
    let undo = "UPDATE asides SET adopted = NULL WHERE id = '改写0'";
    for (then, left) in [
        ("", "adopted IS NULL AND discarded_at IS NULL"),
        (
            "UPDATE asides SET edited = '又改过', edits = edits + 1;
             UPDATE asides SET adopted = '标0-2'",
            "adopted = '标0-2' AND edited = '又改过'",
        ),
        ("UPDATE asides SET discarded_at = 7", "discarded_at = 7"),
    ] {
        let mut here = at_work();
        here.edit(0, adopted);
        let there = here.copy();
        there.edit(0, undo);
        there.edit(0, then);
        // 没有撤销的来合，撤销了的不动。
        assert!(!there.preview(&here.backup(Scope::Library)).changes);
        let package = there.backup(Scope::Library);
        assert!(here.preview(&package).changes, "{then}");
        here.merge(&package, None);
        let now = format!("SELECT id FROM asides WHERE {left}");
        assert_eq!(here.in_book(0, &now).len(), 1, "{then}");
        assert_eq!(here.in_book(0, "SELECT id FROM asides").len(), 1);
        assert!(!here.preview(&package).changes);
        assert!(!there.preview(&here.backup(Scope::Library)).changes);
    }
}

/// 各自采用以后又合过，两台仍各照各的：来历里见过那边那一版，不等于这边这一版是从它来的。
/// 其中一台再撤销，撤的是它自己的那一次，另一台的不动。
#[test]
fn undoing_one_adoption_leaves_a_different_one_alone() {
    let first = at_work();
    let mut here = first.copy();
    let mut there = first.copy();
    here.edit(0, "UPDATE asides SET adopted = '标0-1'");
    there.edit(0, "UPDATE asides SET discarded_at = 7");
    here.merge(&there.backup(Scope::Library), None);
    there.merge(&here.backup(Scope::Library), None);
    here.edit(0, "UPDATE asides SET adopted = NULL");
    there.merge(&here.backup(Scope::Library), None);
    let now = "SELECT coalesce(adopted, '') || coalesce(discarded_at, '') FROM asides";
    assert_eq!(there.in_book(0, now), ["7"]);
}

/// 改稿在两台电脑上各走各的：了结了的算了结，手改过的字一处不丢，两边都改过的两份都留。
#[test]
fn no_rewrite_is_lost_between_two_machines() {
    let discard =
        |id: &str, at: u32| format!("UPDATE asides SET discarded_at = {at} WHERE id = '{id}';");
    let adopt = |id: &str| format!("UPDATE asides SET adopted = '标0-1' WHERE id = '{id}';");
    let write = |id: &str, text: &str| {
        format!("UPDATE asides SET edited = '{text}', edits = edits + 1 WHERE id = '{id}';")
    };
    let first = at_work();
    first.edit(0, "UPDATE asides SET discarded_at = 1");
    for id in [
        "没动-丢弃",
        "丢弃-没动",
        "手改-没动",
        "没动-手改",
        "手改-手改",
        "手改-丢弃",
        "丢弃-手改",
        "手改-采用",
        "采用-手改",
        "丢弃-采用",
        "同时丢弃",
    ] {
        first.edit(0, &aside(id, "段0-1", "NULL"));
    }
    first.edit(0, &aside("接着改", "段0-1", "'早先改的'"));
    let mut here = first.copy();
    let mut there = first.copy();
    here.edit(
        0,
        &[
            discard("丢弃-没动", 2),
            write("手改-没动", "这边一"),
            write("手改-手改", "这边二"),
            write("手改-丢弃", "这边三"),
            discard("丢弃-手改", 2),
            write("手改-采用", "这边四"),
            adopt("采用-手改"),
            discard("丢弃-采用", 2),
            discard("同时丢弃", 5),
        ]
        .concat(),
    );
    there.edit(
        0,
        &[
            discard("没动-丢弃", 3),
            write("没动-手改", "那边一"),
            write("手改-手改", "那边二"),
            discard("手改-丢弃", 3),
            write("丢弃-手改", "那边三"),
            adopt("手改-采用"),
            write("采用-手改", "那边四"),
            adopt("丢弃-采用"),
            discard("同时丢弃", 5),
            write("接着改", "那边接着改的"),
        ]
        .concat(),
    );
    let package = there.backup(Scope::Library);
    let seen = here.preview(&package);
    assert!(seen.changes);
    assert_eq!(seen.preview.conflicts, 0, "不拿去问编辑");
    here.merge(&package, None);

    // 另存的一份编号是算出来的，这里只看有几份、写着什么。
    let all = "SELECT CASE WHEN length(id) = 36 THEN '另存' ELSE id END || ' ' || coalesce(edited, '')
            || CASE WHEN adopted IS NOT NULL THEN ' 采用' WHEN discarded_at IS NOT NULL THEN ' 丢弃' ELSE '' END
        FROM asides WHERE id <> '改写0' ORDER BY 1";
    let mut expected = vec![
        "没动-丢弃  丢弃",
        "丢弃-没动  丢弃",
        "手改-没动 这边一",
        "没动-手改 那边一",
        "手改-手改 这边二",
        "另存 那边二",
        "手改-丢弃  丢弃",
        "另存 这边三",
        "丢弃-手改  丢弃",
        "另存 那边三",
        "手改-采用  采用",
        "另存 这边四",
        "采用-手改  采用",
        "另存 那边四",
        "丢弃-采用  丢弃",
        "同时丢弃  丢弃",
        "接着改 那边接着改的",
    ];
    expected.sort_unstable();
    assert_eq!(here.in_book(0, all), expected);
    // 另存的那份跟着原来那一段，和别的草稿一样能采用。
    let beside = "SELECT DISTINCT paragraph || asked || quote FROM asides WHERE length(id) = 36";
    assert_eq!(here.in_book(0, beside).len(), 1);
    assert!(!here.preview(&package).changes);

    there.merge(&here.backup(Scope::Library), None);
    // 两台各自了结成两样的，各照各的；别的都一样。
    expected.retain(|line| !line.starts_with("丢弃-采用"));
    expected.push("丢弃-采用  采用");
    expected.sort_unstable();
    assert_eq!(there.in_book(0, all), expected);
    assert!(!there.preview(&here.backup(Scope::Library)).changes);
    assert!(!here.preview(&there.backup(Scope::Library)).changes);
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

/// 查的是同一种写法，用查得更实的：查成了的盖过沿用旧稿的，沿用的盖过没查成的，反过来不行。
#[test]
fn the_better_check_of_the_same_wording_is_kept() {
    let steps = [
        &["refused", "waiting_quota", "unchecked"][..],
        &["minor_kept", "kept_unchecked", "skipped"],
        &["checked", "updated"],
    ];
    let mut here = at_work().copy();
    let there = here.copy();
    let mut expected = Vec::new();
    // 每一对各占一段。
    for (ours, first) in steps
        .iter()
        .enumerate()
        .flat_map(|(at, all)| all.iter().map(move |one| (at, one)))
    {
        for (theirs, second) in steps
            .iter()
            .enumerate()
            .flat_map(|(at, all)| all.iter().map(move |one| (at, one)))
        {
            let unit = format!("{first}-{second}");
            checked(&here, &unit, "一样的。", first);
            checked(&there, &unit, "一样的。", second);
            let better = if theirs > ours { second } else { first };
            expected.push(format!("{unit} {better}"));
        }
    }
    expected.sort();
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    let now = "SELECT unit || ' ' || state FROM coverage WHERE unit LIKE '%-%' AND unit GLOB '[a-z]*' ORDER BY unit";
    let mut now = here.in_book(0, now);
    now.sort();
    assert_eq!(now, expected);
}

/// 本社库：两台各建了一版技能，都在；用哪个包各台自己定；那边撤回过的，这边从头处理。
#[test]
fn releases_from_both_machines_come_together() {
    let mut here = at_work();
    here.catalog(
        "UPDATE revocations SET step = 'finish', finished_at = 9; UPDATE repair_queue SET state = 'done'",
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
             UPDATE model_accounts SET name = '{version}改的名字';"
        ));
    }
    there.catalog(
        "INSERT INTO revocations (id, kind, target, reason, step, finished_at)
             VALUES ('那边撤的', 'skill', '技一', '自拟', 'finish', 9);
         INSERT INTO model_accounts (id, name, provider) VALUES ('新连接', '那边加的', 'openai')",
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
        here.in_library(
            "SELECT id || step || coalesce(finished_at, '') FROM revocations ORDER BY seq"
        ),
        ["撤回0finish9", "那边撤的close_gate"]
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
        here.in_library("SELECT name FROM model_accounts ORDER BY id"),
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
        "INSERT INTO task_list (task, book, kind, title, state, page, started_at, changed_at)
             VALUES ('备份以后', '{}', 'ask', '问', 'done', 'finished', 1, 1);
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

/// 软件升级以后还没有打开过的书，书库是旧格式。书是用到哪本才升级哪本，所以带着它也要备份得了、
/// 恢复得了、合并得了，不能逼编辑把每本书都点开一遍。
#[test]
fn a_book_not_opened_since_the_upgrade_goes_into_every_package() {
    let mut here = at_work();
    let good = here.backup(Scope::Library);
    let mut there = Machine::empty();
    there.restore(&good, BackupScope::Library).unwrap();
    there.edit(
        1,
        "UPDATE paragraphs SET text = '那边改的。' WHERE id = '段1-0'",
    );
    let theirs = there.backup(Scope::Library);

    let path = here.dir.join(format!("books/{}.sqlite", BOOKS[1]));
    let age = |here: &mut Machine| {
        here.close();
        let (dir, old) = older(&path, &BOOK);
        old.close().unwrap();
        for log in ["-wal", "-shm"] {
            let _ = fs::remove_file(path.with_extension(format!("sqlite{log}")));
        }
        fs::copy(dir.join("one.sqlite"), &path).unwrap();
        here.start();
    };
    let version = || -> u32 {
        let book = Connection::open(&path).unwrap();
        book.query_row("SELECT user_version FROM pragma_user_version", [], |row| {
            row.get(0)
        })
        .unwrap()
    };
    let written = |here: &Machine, scope: Scope| {
        let to = ai7_tests::new_data_dir().join("包.zip");
        let go = &mut |_| ControlFlow::Continue(());
        let outcome = backup::write(here.shelf(), scope, &to, IfDamaged::Stop, go).unwrap();
        let backup::Outcome::Written(manifest) = outcome else {
            panic!("说这本书坏了");
        };
        assert!(manifest.missing.is_empty());
        assert_eq!(version(), 20, "备份不该动原来的书");
        to
    };

    age(&mut here);
    let whole = written(&here, Scope::Library);
    let one = written(&here, Scope::Book { book: book(1) });
    let texts = ["渡口的灯还亮着。", "船来了。"];
    let mut again = Machine::empty();
    again.restore(&whole, BackupScope::Library).unwrap();
    assert_eq!(again.texts(1), texts);
    assert_eq!(again.in_book(0, TASKS).len(), 3);
    let mut single = Machine::empty();
    let scope = BackupScope::Book { book: book(1) };
    single.restore(&one, scope).unwrap();
    assert_eq!(single.texts(1), texts);

    // 删掉了、还能找回来的也在备份里。
    here.catalog(&format!(
        "UPDATE books SET state = 'removed' WHERE id = '{}'",
        BOOKS[1]
    ));
    written(&here, Scope::Library);
    // 换库、合并以前都要先给现在的留一份。
    here.restore(&good, BackupScope::Library).unwrap();
    assert_eq!(here.texts(1), texts);
    age(&mut here);
    here.merge(&theirs, None);
    assert_eq!(here.texts(1), ["那边改的。", "船来了。"]);
}

/// 把正在用的一本书退回旧备份：任务页照退回来的列，这里撤回过的每一次都要重新修。
#[test]
fn a_book_put_back_in_place_brings_its_own_tasks_and_waits_for_repairs() {
    let mut here = Machine::with_two_books();
    here.edit(0, &rows::book(0, "甲书的字"));
    here.catalog(&rows::library("自拟"));
    here.catalog(&rows::listed(0, BOOKS[0], "甲书"));
    let package = here.backup(Scope::Book { book: book(0) });
    here.edit(
        0,
        "UPDATE tasks SET state = 'done', page = 'finished' WHERE id = '任务0'",
    );
    here.catalog(&format!(
        "UPDATE task_list SET state = 'done', page = 'finished', continue_at = NULL, detail = '{{}}';
         UPDATE repair_queue SET state = 'done';
         INSERT INTO revocations (id, kind, target, reason) VALUES ('后来撤的', 'recipe', '配一', '自拟');
         INSERT INTO repair_queue (revocation, book, state) VALUES ('后来撤的', '{}', 'done')",
        BOOKS[0]
    ));
    let scope = BackupScope::Book { book: book(0) };
    assert!(
        !here.restore(&package, scope).unwrap(),
        "别的书照常用，不重启"
    );
    let listed = here.in_library("SELECT task || ' ' || state FROM task_list ORDER BY task");
    let repairs =
        here.in_library("SELECT revocation || state FROM repair_queue ORDER BY revocation");
    assert_eq!(
        (listed.join("，"), repairs.join("，")),
        (
            "任务0 interrupted，做完0 done，等额度0 interrupted".to_owned(),
            "后来撤的waiting，撤回0waiting".to_owned()
        )
    );
}
