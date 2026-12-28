//! 任务页靠本社库里的一张摘要。书库里的才算数：摘要没了、对不上，照书库重算得回来；
//! 任务页要显示的，不打开书库也答得出。

use ai7_protocol::ops::backup::BackupScope;
use ai7_store::{backup::Scope, not_written};
use rusqlite::{params_from_iter, types::Value};

use super::rows;
use crate::restore::{BOOKS, Machine, book, real};

/// 摘要里的每一格从书库的哪里来。
const FROM_BOOK: &str = "
SELECT task.id, task.kind, task.title, task.state, task.why, task.page,
    (SELECT count(*) FROM run_steps WHERE task = task.id AND state = 'done'),
    -- 有的单还没有展开成一步一步的，就还说不出一共几步。
    CASE WHEN NOT EXISTS (SELECT 1 FROM work_orders AS one WHERE one.task = task.id
            AND one.state IN ('waiting', 'running', 'interrupted') AND NOT EXISTS (
                SELECT 1 FROM run_steps WHERE task = one.task AND order_key = one.key))
        THEN (SELECT count(*) FROM run_steps WHERE task = task.id) END,
    CASE WHEN plan.state IN ('scheduled', 'triggering') THEN plan.continue_at END,
    task.at,
    coalesce((SELECT max(at) FROM task_events WHERE task = task.id), task.at),
    json_patch('{}', json_object(
        'now', json((SELECT json_object('work', one.kind, 'chapter', json_extract(one.body, '$.target.chapter'),
                'number', (SELECT nullif(count(*), 0) FROM chapters AS up
                    JOIN paragraphs AS opens ON opens.id = up.opens
                    WHERE opens.place <= (SELECT place FROM chapters AS this JOIN paragraphs AS its
                        ON its.id = this.opens WHERE this.id = json_extract(one.body, '$.target.chapter'))))
            FROM run_steps AS step JOIN work_orders AS one ON one.task = step.task AND one.key = step.order_key
            WHERE step.task = task.id AND step.state = 'running' ORDER BY step.at DESC, step.id LIMIT 1)),
        'plan', json(CASE WHEN plan.id IS NOT NULL THEN json_object('plan', plan.id, 'state', plan.state,
            'why', json(plan.why), 'window', plan.window, 'resets_at', plan.resets_at,
            'continue_at', plan.continue_at, 'rescheduled', plan.rescheduled) END),
        'gaps', (SELECT coalesce(sum(json_array_length(receipt, '$.ending.gaps')), 0) FROM work_orders
            WHERE task = task.id),
        'unknown', (SELECT count(*) FROM attempts JOIN run_steps AS step ON step.id = attempts.step
            WHERE step.task = task.id AND attempts.outcome = 'unknown' AND NOT EXISTS (
                SELECT 1 FROM attempts_replaced AS again WHERE again.id = attempts.id))))
FROM tasks AS task LEFT JOIN recovery_plans AS plan ON plan.id = (
    SELECT id FROM recovery_plans WHERE task = task.id ORDER BY at DESC, id DESC LIMIT 1)
ORDER BY task.id";

/// 照第一本书重算它的那几行。
fn relist(machine: &Machine) {
    let store = machine.shelf().book(book(0));
    let reader = store.read().unwrap();
    let mut query = reader.prepare(FROM_BOOK).unwrap();
    let columns = query.column_count();
    let listed: Vec<Vec<Value>> = query
        .query_map([], |row| (0..columns).map(|at| row.get(at)).collect())
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    machine
        .shelf()
        .library()
        .run(move |write| {
            write
                .execute("DELETE FROM task_list WHERE book = ?1", [BOOKS[0]])
                .map_err(not_written)?;
            for row in &listed {
                write
                    .execute(
                        &format!(
                            "INSERT INTO task_list (book, task, kind, title, state, why, page, done_steps,
                                 all_steps, continue_at, started_at, changed_at, detail)
                             VALUES ('{}', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                            BOOKS[0]
                        ),
                        params_from_iter(row),
                    )
                    .map_err(not_written)?;
            }
            Ok(())
        })
        .unwrap();
}

/// 现在的整张摘要。`detail` 里各项的先后不算。
fn listed(machine: &Machine) -> Vec<serde_json::Value> {
    let all =
        "SELECT json_object('task', task, 'title', title, 'state', state, 'why', why, 'page', page,
            'done', done_steps, 'all', all_steps, 'continue', continue_at, 'started', started_at,
            'changed', changed_at,
            'detail', json(detail)) FROM task_list ORDER BY task";
    machine
        .in_library(all)
        .iter()
        .map(|row| serde_json::from_str(row).unwrap())
        .collect()
}

/// 第一本书正做到一半，摘要照它列好，还有一张做完了、有两处缺口的单。
fn listed_machine() -> Machine {
    let machine = Machine::with_two_books();
    machine.edit(0, &rows::book(0, "自拟"));
    machine.edit(
        0,
        r#"INSERT INTO work_orders (task, key, place, kind, target, state, body, receipt) VALUES
               ('任务0', 'check-9', 8, 'close_check', '章0', 'done_with_gaps', '{}', '{"ending":{"gaps":[{},{}]}}'),
               ('等额度0', 'check-1', 0, 'close_check', '章0', 'waiting', '{}', NULL)"#,
    );
    relist(&machine);
    machine
}

/// 编辑取消自动继续以后，任务页照样说得出原来几点、能不能恢复；启动时不再为它打开书，也不算在等额度的里面。
#[test]
fn a_cancelled_continuation_is_still_there_to_put_back() {
    let mut machine = listed_machine();
    let waiting = "SELECT task FROM task_list WHERE continue_at IS NOT NULL";
    let plan = "SELECT json_extract(detail, '$.plan.plan') || ' ' || json_extract(detail, '$.plan.state')
            || ' ' || json_extract(detail, '$.plan.continue_at') FROM task_list WHERE task = '等额度0'";
    assert_eq!(machine.in_library(waiting), ["等额度0"]);

    machine.edit(0, "UPDATE recovery_plans SET state = 'cancelled'");
    relist(&machine);
    machine.restart();
    assert_eq!(machine.in_library(plan), ["计划0 cancelled 1060"]);
    assert!(machine.in_library(waiting).is_empty());

    machine.edit(
        0,
        "UPDATE recovery_plans SET state = 'scheduled', rescheduled = 1",
    );
    relist(&machine);
    assert_eq!(machine.in_library(plan), ["计划0 scheduled 1060"]);
    assert_eq!(machine.in_library(waiting), ["等额度0"]);
}

/// 什么时候开始的一直是那个时刻；又有动静，变的只是最近变化，任务页上排到最前。
#[test]
fn what_happens_later_moves_the_change_not_the_start() {
    let machine = listed_machine();
    let started = |machine: &Machine| -> Vec<_> {
        let all = listed(machine);
        all.iter().map(|one| one["started"].clone()).collect()
    };
    let before = started(&machine);
    machine.edit(
        0,
        "INSERT INTO task_events (id, task, kind, at) VALUES ('重排', '等额度0', 'replanned', 4000000000)",
    );
    relist(&machine);
    assert_eq!(started(&machine), before);
    let first = "SELECT task || changed_at FROM task_list WHERE page = 'running'
         ORDER BY changed_at DESC, task DESC LIMIT 1";
    assert_eq!(machine.in_library(first), ["等额度04000000000"]);
}

/// 摘要整张没了，照书库重算回来的和原来一样，该有的都在。
#[test]
fn a_lost_list_is_made_again_from_the_books() {
    let machine = listed_machine();
    let before = listed(&machine);
    let row = |at: usize| {
        (
            &before[at]["done"],
            &before[at]["all"],
            &before[at]["detail"],
        )
    };
    let running = serde_json::json!({
        "now": { "work": "close_check", "chapter": real("'章0'").trim_matches('\'') },
        "gaps": 2, "unknown": 1,
    });
    assert_eq!(row(0), (&1.into(), &3.into(), &running));
    // 计划还没有排完的，不编一个总数。
    assert_eq!(row(2).1, &serde_json::Value::Null);
    machine.catalog("DELETE FROM task_list");
    assert!(listed(&machine).is_empty());
    relist(&machine);
    assert_eq!(listed(&machine), before);
}

/// 包里的摘要和包里的书说的是一回事：在做的都停下了，计划不再排着，刚停下的外发算结果不明。
#[test]
fn the_list_in_a_package_agrees_with_the_book_in_it() {
    let here = listed_machine();
    let whole = here.backup(Scope::Library);
    let one = here.backup(Scope::Book { book: book(0) });
    for (package, scope) in [
        (whole, BackupScope::Library),
        (one, BackupScope::Book { book: book(0) }),
    ] {
        let mut there = Machine::empty();
        there.restore(&package, scope).unwrap();
        let brought = listed(&there);
        assert_eq!(brought.len(), 3);
        assert_eq!(brought[0]["detail"]["unknown"], 3);
        assert_eq!(brought[2]["detail"]["plan"]["state"], "stopped");
        relist(&there);
        assert_eq!(brought, listed(&there));
    }
}

/// 编辑同意重发以后，重发的那一次没有被受理：什么也没有发成，任务页上那处不明还在，照样等编辑处理。
/// 真发出去了才不再算。带到另一台电脑上，摘要和书说的也一样。
#[test]
fn an_unknown_result_stays_listed_until_a_resend_gets_through() {
    let machine = listed_machine();
    let unknown = |machine: &Machine| {
        relist(machine);
        listed(machine)[0]["detail"]["unknown"].clone()
    };
    assert_eq!(unknown(&machine), 1);
    for (number, turned_away) in (2..).zip(["cancelled", "rate_limited", "window_exhausted"]) {
        machine.edit(
            0,
            &format!(
                "INSERT INTO attempts (id, send_key, number, resends, step, process, stage, route, sent)
                     SELECT '{turned_away}', send_key, {number}, id, step, '进程', 'registered', '{{}}', '[]'
                     FROM attempts WHERE id = '不明0';"
            ),
        );
        assert_eq!(unknown(&machine), 0, "正在重发");
        let settle = match turned_away {
            "cancelled" => "stage = 'cancelled'".to_owned(),
            outcome => format!("stage = 'received', outcome = '{outcome}', receipt = '{{}}'"),
        };
        if turned_away != "cancelled" {
            let depart =
                format!("UPDATE attempts SET stage = 'maybe_sent' WHERE id = '{turned_away}'");
            machine.edit(0, &depart);
        }
        machine.edit(
            0,
            &format!("UPDATE attempts SET {settle} WHERE id = '{turned_away}'"),
        );
        assert_eq!(unknown(&machine), 1, "{turned_away}");
    }
    let mut there = Machine::empty();
    let package = machine.backup(Scope::Library);
    there.restore(&package, BackupScope::Library).unwrap();
    let brought = listed(&there);
    assert_eq!(brought[0]["detail"]["unknown"], 3);
    relist(&there);
    assert_eq!(brought, listed(&there));
}
