//! 任务页的摘要跟着书库走：变了就送过去，对不上就照书库重算。

use ai7_protocol::{
    ids::TaskId,
    work::status::{Denial, SendOutcome},
};
use ai7_runtime::{guard, listing};
use ai7_store::{
    queue::{Store, Target},
    relay,
};
use rusqlite::types::Value;

use super::desk::{Desk, denied, go, receipt, through};
use crate::{
    restore::{Machine, book},
    store::rows,
};

/// 送到本社库去，和服务做的一样。
fn hand_over(machine: &Machine) -> usize {
    let store = machine.shelf().book(book(0));
    let library = (machine.shelf().library(), Target::Library);
    relay::deliver(&store, library, |write, event| {
        assert_eq!(event.kind, listing::LISTED);
        listing::apply(write, event)
    })
    .unwrap()
}

fn deliver(desk: &Desk) -> usize {
    hand_over(&desk.machine)
}

fn relist(desk: &Desk) -> usize {
    let count = listing::relist(desk.machine.shelf().library(), &desk.store(), book(0)).unwrap();
    deliver(desk);
    count
}

fn row(desk: &Desk, task: TaskId, what: &str) -> Vec<String> {
    let sql = format!("SELECT CAST({what} AS TEXT) FROM task_list WHERE task = '{task}'");
    desk.machine.in_library(&sql)
}

const UNKNOWN: &str = "json_extract(detail, '$.unknown')";

fn post(desk: &Desk, task: TaskId) {
    desk.write(move |write| listing::post(write, task));
}

/// 结果不明的多一处、少一处，任务页都跟着变，不用谁记得去改。
#[test]
fn the_list_follows_unknown_results() {
    let mut desk = Desk::new();
    let order = desk.open(1);
    let (piece, line) = (desk.whole(&order), through("甲模型"));
    let unknown = |desk: &Desk| {
        deliver(desk);
        row(desk, order.task, UNKNOWN)
    };
    post(&desk, order.task);
    assert_eq!(unknown(&desk), ["0"]);
    let lost = desk.send(&piece, &line).attempt();
    desk.receive(lost, receipt(SendOutcome::Unknown));
    assert_eq!(unknown(&desk), ["1"]);

    // 同意重发，正在发，就不再挂着；没有被受理的，原来那一处又回来了；登记以后取消的也一样。
    let mut agreed = piece.clone();
    agreed.agreed = vec![lost];
    let again = desk.send(&agreed, &line).attempt();
    assert_eq!(unknown(&desk), ["0"]);
    desk.receive(again, receipt(SendOutcome::RateLimited));
    assert_eq!(unknown(&desk), ["1"]);
    let permit = go(desk.register(&agreed, &line));
    assert_eq!(unknown(&desk), ["0"]);
    permit.cancel(&desk.store()).unwrap();
    assert_eq!(unknown(&desk), ["1"]);

    // 重发的又断在半路：重启收拾以后，不明的是后面那一次。
    let _ = desk.send(&agreed, &line);
    assert_eq!(unknown(&desk), ["0"]);
    desk.restart();
    let process = desk.process;
    desk.write(move |write| guard::settle(write, process));
    assert_eq!(unknown(&desk), ["1"]);
    // 同意的是前一次，不是这一次。
    assert_eq!(denied(desk.register(&agreed, &line)), Denial::ResultUnknown);
    // 送过的不再送。
    assert_eq!(deliver(&desk), 0);
}

/// 状态、步数、缺口从书库里来；恢复计划只在任务停着的时候列，做起来就不在了。
#[test]
fn a_plan_is_listed_only_while_the_task_is_stopped() {
    let desk = Desk::new();
    let order = desk.open(3);
    let task = order.task;
    let refused = desk
        .send(&desk.window(&order, 0, 0, 0), &through("甲模型"))
        .attempt();
    desk.receive(refused, receipt(SendOutcome::WindowExhausted));
    desk.sql(&format!(
        "UPDATE tasks SET state = 'interrupted', page = 'needs_editor', why = '{{\"kind\":\"blocked\",\"order\":\"read-1\"}}'
            WHERE id = '{task}';
         INSERT INTO recovery_plans (id, task, attempt, pool, window, resets_at, continue_at, grace_until, frozen)
            VALUES ('计划', '{task}', '{refused}', '池', 'weekly', 1000, 1060, 90000, '{{}}');
         INSERT INTO task_events (id, task, kind, at) VALUES ('停下', '{task}', 'state', 4000000000);"
    ));
    post(&desk, task);
    deliver(&desk);
    let line = "state || ' ' || page || ' ' || done_steps || '/' || all_steps || ' ' || coalesce(continue_at, '-')
        || ' ' || coalesce(json_extract(detail, '$.plan.state'), '-') || ' ' || changed_at";
    assert_eq!(
        row(&desk, task, line),
        ["interrupted needs_editor 0/3 1060 scheduled 4000000000"]
    );

    desk.sql(&format!(
        "UPDATE tasks SET state = 'running', page = 'running', why = NULL WHERE id = '{task}';
         UPDATE recovery_plans SET state = 'triggering', process = '进程';
         UPDATE run_steps SET state = 'done' WHERE place = 0;"
    ));
    post(&desk, task);
    deliver(&desk);
    assert_eq!(
        row(&desk, task, line),
        ["running running 1/3 - - 4000000000"]
    );
    let now = "json_extract(detail, '$.now.work')";
    assert_eq!(row(&desk, task, now), ["close_check"]);
}

/// 任务页那张表定的时候，取数的写法留在 `tests/fast/store/listing.rs`。两边各算一遍，一格不差：停着的任务照它列
/// 恢复计划；书稿里的话一个字也没有带过来。
#[test]
fn the_rows_are_what_the_table_was_designed_for() {
    let machine = Machine::with_two_books();
    // 那边的任务号是短号，这里要真的。
    let ids = ["任务0", "等额度0", "做完0"].map(|name| (name, TaskId::random().to_string()));
    let edit = |sql: &str| {
        let named = |sql: String, (name, id): &(&str, String)| sql.replace(name, id);
        machine.edit(0, &ids.iter().fold(sql.to_owned(), named));
    };
    edit(&rows::book(0, "自拟的书稿原文"));
    edit(
        r#"UPDATE tasks SET state = 'interrupted', page = 'needs_editor', why = '{"kind":"restored"}' WHERE id = '等额度0';
           INSERT INTO work_orders (task, key, kind, target, state, body, receipt, place) VALUES
               ('任务0', 'check-9', 'close_check', '章0', 'done_with_gaps', '{}', '{"ending":{"gaps":[{},{}]}}', 1),
               ('等额度0', 'check-1', 'close_check', '章0', 'waiting', '{}', NULL, 0);"#,
    );
    let library = machine.shelf().library();
    let store = machine.shelf().book(book(0));
    assert_eq!(listing::relist(library, &store, book(0)).unwrap(), 3);
    hand_over(&machine);

    let (_, designed) = include_str!("../store/listing.rs")
        .split_once("const FROM_BOOK: &str = \"")
        .unwrap();
    let (designed, _) = designed.split_once("\";").unwrap();
    let read = |store: &Store, sql: &str| -> Vec<Vec<Value>> {
        let reader = store.read().unwrap();
        let mut query = reader.prepare(sql).unwrap();
        let columns = query.column_count();
        let row = |row: &rusqlite::Row<'_>| (0..columns).map(|at| row.get(at)).collect();
        let all = query.query_map([], row).unwrap();
        all.collect::<Result<_, _>>().unwrap()
    };
    let listed = "SELECT task, kind, title, state, why, page, done_steps, all_steps, continue_at,
        started_at, changed_at, detail FROM task_list ORDER BY task";
    let listed = read(library, listed);
    assert_eq!(listed, read(&store, designed));
    assert_eq!(listed.len(), 3);
    assert!(!format!("{listed:?}").contains("书稿原文"));
}

/// 打开书的时候对一遍：改错了的、少了的、多出来的都照书库改回来，对得上的不动。
#[test]
fn opening_a_book_puts_the_list_right() {
    let mut desk = Desk::new();
    let orders = [desk.open(1), desk.open(2), desk.open(3)];
    assert_eq!(relist(&desk), 3, "本社库里一行也没有");
    let all =
        "SELECT json_array(task, state, done_steps, all_steps, started_at, changed_at, detail)
        FROM task_list ORDER BY task";
    let right = desk.machine.in_library(all);
    assert_eq!(right.len(), 3);
    assert_eq!(relist(&desk), 0);

    let gone = TaskId::random();
    desk.machine.catalog(&format!(
        "UPDATE task_list SET done_steps = 9 WHERE task = '{}';
         DELETE FROM task_list WHERE task = '{}';
         INSERT INTO task_list (task, book, kind, title, state, page, started_at, changed_at)
            VALUES ('{gone}', '{}', 'review', '别处来的', 'done', 'finished', 1, 2);",
        orders[0].task,
        orders[1].task,
        book(0)
    ));
    assert_ne!(desk.machine.in_library(all), right);
    desk.restart();
    assert_eq!(relist(&desk), 3);
    assert_eq!(desk.machine.in_library(all), right);
    assert_eq!(relist(&desk), 0);
}

/// 重算的那一刻书库又变了：后送的算数，不会拿旧的盖掉新的。
#[test]
fn a_late_recount_does_not_undo_a_newer_change() {
    let desk = Desk::new();
    let order = desk.open(2);
    let library = desk.machine.shelf().library();
    assert_eq!(listing::relist(library, &desk.store(), book(0)).unwrap(), 1);
    // 重算的那一件还没有送到，又做完了一步。
    desk.sql("UPDATE run_steps SET state = 'done' WHERE place = 0");
    post(&desk, order.task);
    assert_eq!(deliver(&desk), 2);
    assert_eq!(row(&desk, order.task, "done_steps"), ["1"]);
}

#[test]
fn another_tasks_resend_refreshes_the_original_task() {
    let mut desk = Desk::new();
    let a = desk.open(1);
    let mut b = desk.whole(&desk.open(1));
    let line = through("甲模型");
    let lost = desk.send(&desk.whole(&a), &line).attempt();
    desk.receive(lost, receipt(SendOutcome::Unknown));
    b.agreed = vec![lost];
    let check = |desk: &Desk, value: &str| {
        deliver(desk);
        assert_eq!(row(desk, a.task, UNKNOWN), [value]);
    };
    check(&desk, "1");
    let permit = go(desk.register(&b, &line));
    check(&desk, "0");
    permit.cancel(&desk.store()).unwrap();
    check(&desk, "1");
    let again = desk.send(&b, &line).attempt();
    check(&desk, "0");
    desk.receive(again, receipt(SendOutcome::RateLimited));
    check(&desk, "1");
    let _permit = go(desk.register(&b, &line));
    check(&desk, "0");
    desk.restart();
    let process = desk.process;
    desk.write(move |write| guard::settle(write, process));
    check(&desk, "1");
    desk.done(&b, &line);
    check(&desk, "0");
}
