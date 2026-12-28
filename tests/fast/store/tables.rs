//! 第三阶段起的表自己拦得住的事：同一件不发两次、三步只往前走、恢复计划只有一条、做完的不改，说不通的写不进来。

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    work::archive::Place,
};
use ai7_store::migrate::{self, BOOK, Format, LIBRARY, Target};
use rusqlite::{Connection, types::Value};
use serde_json::json;

use super::{Fixture, rows};

pub fn open(format: &Format) -> Connection {
    let dir = ai7_tests::new_data_dir();
    let target = Target {
        path: &dir.join("one.sqlite"),
        copies: &dir.join("copies"),
        low_water: 0,
    };
    migrate::open(&target, format, Some("号"), &mut |_| {}).unwrap()
}

/// 第三阶段的脚本从 21 号起。这是那以前的库。
pub fn before_stage_three(format: &Format) -> Format {
    let old = format.migrations.partition_point(|one| one.0 <= 20);
    Format {
        kind: format.kind,
        application_id: format.application_id,
        migrations: &format.migrations[..old],
    }
}

/// 一本书的书库，两个任务，一张单，一步。
fn book() -> Connection {
    let book = open(&BOOK);
    book.execute_batch(
        "INSERT INTO tasks (id, kind, title, frozen) VALUES
             ('任务', 'review', '全面审阅', '{}'), ('别的', 'ask', '提问', '{}');
         INSERT INTO work_orders (task, key, place, kind, target, body) VALUES
             ('任务', 'check-1', 0, 'close_check', '章', '{}');
         INSERT INTO run_steps (id, task, order_key, step, place, op, state) VALUES
             ('任务/check-1/read/0', '任务', 'check-1', 'read', 0, 'llm.map_windows', 'running');
         INSERT INTO repeat_guard_keys (key, result_key, body) VALUES
             ('甲', '同一件', '{}'), ('乙', '同一件', '{}'), ('丙', '另一件', '{}');",
    )
    .unwrap();
    book
}

fn refused(connection: &Connection, sql: &str) {
    assert!(connection.execute_batch(sql).is_err(), "该拦下：{sql}");
}

fn done(connection: &Connection, sql: &str) {
    connection
        .execute_batch(sql)
        .unwrap_or_else(|error| panic!("{error}\n{sql}"));
}

fn one<T: rusqlite::types::FromSql>(connection: &Connection, sql: &str) -> T {
    connection.query_row(sql, [], |row| row.get(0)).unwrap()
}

/// 登记一次。`resends` 是替哪一次重发的。
fn register(id: &str, key: &str, number: u32, resends: Option<&str>) -> String {
    let resends = resends.map_or("NULL".to_owned(), |id| format!("'{id}'"));
    format!(
        "INTO attempts (id, send_key, number, resends, step, process, stage, route, sent)
         VALUES ('{id}', '{key}', {number}, {resends}, '任务/check-1/read/0', '进程', 'registered', '{{}}', '[]')"
    )
}

fn depart(id: &str) -> String {
    format!("UPDATE attempts SET stage = 'maybe_sent' WHERE id = '{id}'")
}

fn receive(id: &str, outcome: &str) -> String {
    let why = if outcome == "unknown" {
        r#"'"no_ending"'"#
    } else {
        "NULL"
    };
    format!(
        "UPDATE attempts SET stage = 'received', outcome = '{outcome}', why = {why}, receipt = '{{}}'
         WHERE id = '{id}'"
    )
}

/// 一次从登记走到有回执。
fn sent(book: &Connection, id: &str, key: &str, number: u32, outcome: &str) {
    done(book, &format!("INSERT {}", register(id, key, number, None)));
    done(book, &depart(id));
    done(book, &receive(id, outcome));
}

/// 换哪种写法都一样：键被占着就报错，一行也不多，原来的也不动。
fn no_way_in(book: &Connection, row: &str) {
    let all = "SELECT group_concat(id || send_key || number || stage || coalesce(outcome, ''))
               FROM attempts";
    let before: String = one(book, all);
    for how in ["INSERT", "INSERT OR IGNORE", "INSERT OR REPLACE"] {
        refused(book, &format!("{how} {row}"));
        assert_eq!(one::<String>(book, all), before, "{how}");
    }
}

#[test]
fn the_same_content_is_not_sent_twice() {
    let book = book();
    for how in ["INSERT", "INSERT OR IGNORE", "INSERT OR REPLACE"] {
        refused(
            &book,
            &format!(
                "{how} INTO repeat_guard_keys (key, result_key, body) VALUES ('甲', '换了', '1')"
            ),
        );
    }
    let key = "SELECT result_key || body FROM repeat_guard_keys WHERE key = '甲'";
    assert_eq!(one::<String>(&book, key), "同一件{}");

    // 在路上的时候。
    done(&book, &format!("INSERT {}", register("一", "甲", 1, None)));
    no_way_in(&book, &register("二", "甲", 2, None));
    done(&book, &depart("一"));
    no_way_in(&book, &register("二", "甲", 2, None));
    // 没有登记就标“可能已出站”的也不行。
    refused(
        &book,
        &format!("INSERT {}", register("二", "丙", 1, None)).replace("registered", "maybe_sent"),
    );
    // 成了的。
    done(&book, &receive("一", "completed"));
    no_way_in(&book, &register("二", "甲", 2, None));
    // 应答格式坏，写明替哪一次重问的才行，而且只能一次。
    done(
        &book,
        &format!("INSERT {}", register("二", "甲", 2, Some("一"))),
    );
    done(&book, &depart("二"));
    done(&book, &receive("二", "completed"));
    no_way_in(&book, &register("三", "甲", 3, Some("一")));
    // 用过的号不能再用。
    no_way_in(&book, &register("二", "丙", 1, None));
    no_way_in(&book, &register("三", "甲", 1, None));
}

#[test]
fn only_what_was_surely_not_taken_is_sent_again() {
    let book = book();
    for (number, outcome) in (1..).zip([
        "rate_limited",
        "balance_exhausted",
        "window_exhausted",
        "context_too_long",
    ]) {
        sent(&book, outcome, "丙", number, outcome);
    }
    for (number, id) in (5..).zip(["取消一", "取消二"]) {
        done(
            &book,
            &format!("INSERT {}", register(id, "丙", number, None)),
        );
        done(
            &book,
            &format!("UPDATE attempts SET stage = 'cancelled' WHERE id = '{id}'"),
        );
    }
    sent(&book, "截断", "丙", 7, "truncated");
    no_way_in(&book, &register("再发", "丙", 8, None));
}

/// 结果不明的，换一家、换一个模型也一样要先弄清：发送键不同，事情还是那件。
#[test]
fn an_unknown_result_holds_the_work_not_just_the_key() {
    let book = book();
    sent(&book, "不明", "甲", 1, "unknown");
    no_way_in(&book, &register("再发", "甲", 2, None));
    no_way_in(&book, &register("换一家", "乙", 1, None));
    done(
        &book,
        &format!("INSERT {}", register("别的", "丙", 1, None)),
    );
    done(
        &book,
        "UPDATE attempts SET stage = 'cancelled' WHERE id = '别的'",
    );
    // 编辑看过说明、同意再发。
    done(
        &book,
        &format!("INSERT {}", register("换一家", "乙", 1, Some("不明"))),
    );
    no_way_in(&book, &register("又一次", "甲", 2, Some("不明")));
    done(&book, &depart("换一家"));
    done(&book, &receive("换一家", "completed"));
    // 替的不是同一件事、那一次根本没有受理，都不算数。
    sent(&book, "限流", "丙", 2, "rate_limited");
    no_way_in(&book, &register("乱指", "丙", 3, Some("换一家")));
    no_way_in(&book, &register("乱指", "丙", 3, Some("限流")));
    // 后来查清那一次其实成了。
    done(
        &book,
        &receive("不明", "completed").replace("stage = 'received', ", ""),
    );
}

/// 重发的那一次没有发成（取消了、服务商没有受理），什么也没有替掉：原来那一次还在，不写明替它的照样拦，
/// 换一家也一样；写明了的放行。真发出去一次，才算替过。
#[test]
fn a_resend_that_was_turned_away_uses_nothing_up() {
    let not_taken = [
        "cancelled",
        "rate_limited",
        "balance_exhausted",
        "window_exhausted",
        "context_too_long",
    ];
    let mut got_through = ["maybe_sent", "unknown", "completed", "truncated"]
        .into_iter()
        .cycle();
    for (first, turned_away) in ["unknown", "completed", "truncated"]
        .into_iter()
        .flat_map(|first| not_taken.map(|turned_away| (first, turned_away)))
    {
        let book = book();
        sent(&book, "原来", "甲", 1, first);
        let resend = register("没发成", "乙", 1, Some("原来"));
        done(&book, &format!("INSERT {resend}"));
        // 正要发的时候也算替着，不能同时再替一次。
        no_way_in(&book, &register("再替", "甲", 2, Some("原来")));
        if turned_away == "cancelled" {
            let cancel = "UPDATE attempts SET stage = 'cancelled' WHERE id = '没发成'";
            done(&book, cancel);
        } else {
            done(&book, &depart("没发成"));
            done(&book, &receive("没发成", turned_away));
        }
        no_way_in(&book, &register("不写", "甲", 2, None));
        if first == "unknown" {
            no_way_in(&book, &register("不写", "乙", 2, None));
        }
        no_way_in(&book, &register("指错", "甲", 2, Some("没发成")));

        let again = register("再替", "甲", 2, Some("原来"));
        done(&book, &format!("INSERT {again}"));
        done(&book, &depart("再替"));
        match got_through.next().unwrap() {
            "maybe_sent" => {}
            outcome => done(&book, &receive("再替", outcome)),
        }
        no_way_in(&book, &register("第三次", "乙", 2, Some("原来")));
    }
}

#[test]
fn an_attempt_only_goes_forward() {
    let book = book();
    done(&book, &format!("INSERT {}", register("一", "甲", 1, None)));
    let set = |what: &str| format!("UPDATE attempts SET {what} WHERE id = '一'");
    // 没有标“可能已出站”就写回执；改写谁发的、发给谁。
    refused(&book, &receive("一", "completed"));
    refused(&book, &set("send_key = '丙'"));
    refused(&book, &set("route = '{\"model\":\"换了\"}'"));
    refused(&book, &set("process = '别的进程', stage = 'maybe_sent'"));
    done(&book, &depart("一"));
    // 可能发出去了，就不能当没发过。
    refused(&book, &set("stage = 'registered'"));
    refused(&book, &set("stage = 'cancelled'"));
    refused(&book, &set("stage = 'received'"));
    done(&book, &receive("一", "unknown"));
    for outcome in [
        "rate_limited",
        "balance_exhausted",
        "window_exhausted",
        "context_too_long",
    ] {
        refused(&book, &receive("一", outcome));
    }
    refused(
        &book,
        &set("stage = 'maybe_sent', outcome = NULL, why = NULL, receipt = NULL"),
    );
    refused(&book, "DELETE FROM attempts");
    done(&book, &receive("一", "completed"));
    refused(&book, &receive("一", "unknown"));
}

const PLAN: &str = "INSERT INTO recovery_plans
    (id, task, attempt, pool, window, resets_at, continue_at, grace_until, frozen) VALUES";

#[test]
fn a_task_waits_on_one_plan_at_a_time() {
    let book = book();
    sent(&book, "拒单", "丙", 1, "window_exhausted");
    let plan = |id: &str, task: &str| {
        format!("{PLAN} ('{id}', '{task}', '拒单', '池', 'weekly', 10, 70, 670, '{{}}')")
    };
    let set = |id: &str, what: &str| format!("UPDATE recovery_plans SET {what} WHERE id = '{id}'");
    done(&book, &plan("一", "任务"));
    refused(&book, &plan("二", "任务"));
    done(&book, &plan("别的", "别的"));
    // 抢到的、放回去改期的，还是那一条。
    done(&book, &set("一", "state = 'triggering', process = '进程'"));
    refused(&book, &plan("二", "任务"));
    done(
        &book,
        &set("一", "state = 'scheduled', process = NULL, idle = idle + 1"),
    );
    // 编辑取消以后不会自己触发，重新排上才行。
    done(&book, &set("一", "state = 'cancelled'"));
    refused(&book, &set("一", "state = 'triggering', process = '进程'"));
    done(&book, &plan("二", "任务"));
    refused(&book, &set("一", "state = 'scheduled'"));
    done(
        &book,
        &set("二", r#"state = 'stopped', why = '"too_late"'"#),
    );
    refused(&book, &set("二", "state = 'scheduled', why = NULL"));
    done(&book, &set("一", "state = 'scheduled'"));
}

/// 哪一次外发是探路不另记，重启接手时照表里写着的找：同一个任务、计划记着的进程、比被拒的那一次更晚的最近一次。
#[test]
fn the_probe_of_a_plan_is_found_without_being_written_down() {
    let book = book();
    sent(&book, "拒单", "丙", 1, "window_exhausted");
    let probe = || -> Option<String> {
        one(
            &book,
            "SELECT (SELECT probe.id FROM recovery_plans AS plan
                 JOIN attempts AS refused ON refused.id = plan.attempt
                 JOIN run_steps AS step ON step.task = plan.task
                 JOIN attempts AS probe ON probe.step = step.id AND probe.seq > refused.seq
                     AND probe.process = plan.process
             WHERE plan.id = '计' ORDER BY probe.seq DESC LIMIT 1)",
        )
    };
    let send = |id: &str, key: &str, number: u32, process: &str| {
        let row = register(id, key, number, None).replace("'进程'", &format!("'{process}'"));
        done(&book, &format!("INSERT {row}"));
    };
    done(
        &book,
        &format!("{PLAN} ('计', '任务', '拒单', '池', 'weekly', 10, 70, 670, '{{}}')"),
    );
    assert_eq!(probe(), None, "还没有触发");
    // 被拒的那一次就是这个进程发的，比它早，不算。
    done(
        &book,
        "UPDATE recovery_plans SET state = 'triggering', process = '进程'",
    );
    assert_eq!(probe(), None, "抢到了，还没有登记");
    // 别的任务的、别的进程的都不算。
    done(
        &book,
        "INSERT INTO work_orders (task, key, place, kind, target, body) VALUES ('别的', 'ask-1', 0, 'ask', '章', '{}');
         INSERT INTO run_steps (id, task, order_key, step, place, op, state) VALUES
             ('别的/ask-1/read/0', '别的', 'ask-1', 'read', 0, 'llm.once', 'running');",
    );
    let other = register("别的任务的", "甲", 1, None).replace("任务/check-1", "别的/ask-1");
    done(&book, &format!("INSERT {other}"));
    done(
        &book,
        "UPDATE attempts SET stage = 'cancelled' WHERE id = '别的任务的'",
    );
    send("先前的进程", "甲", 2, "旧进程");
    assert_eq!(probe(), None);
    send("探路", "丙", 2, "进程");
    assert_eq!(probe().as_deref(), Some("探路"));
    // 又被拒、改期以后，从新被拒的那一次往后数。
    done(&book, &depart("探路"));
    done(&book, &receive("探路", "window_exhausted"));
    done(&book, "UPDATE recovery_plans SET attempt = '探路'");
    assert_eq!(probe(), None);
}

/// 拒单和恢复计划要么都写下，要么都没写。
#[test]
fn a_refusal_and_its_plan_are_written_together() {
    let fixture = Fixture::new(&["秋夜"]);
    let step = "任务/check-1/read/0";
    fixture
        .sql(&format!(
            "INSERT INTO tasks (id, kind, title, frozen) VALUES ('任务', 'review', '审', '{{}}');
             INSERT INTO work_orders (task, key, place, kind, target, body) VALUES
                 ('任务', 'check-1', 0, 'close_check', '章', '{{}}');
             INSERT INTO run_steps (id, task, order_key, step, place, op, state) VALUES
                 ('{step}', '任务', 'check-1', 'read', 0, 'llm.map_windows', 'running');
             INSERT INTO repeat_guard_keys (key, result_key, body) VALUES ('甲', '事', '{{}}');
             INSERT {}; {}",
            register("一", "甲", 1, None),
            depart("一")
        ))
        .unwrap();
    let refusal = receive("一", "window_exhausted");
    // 到点的时间早于重置时间，计划写不进去，拒单也不算收到。
    let bad = format!("{refusal}; {PLAN} ('计', '任务', '一', '池', 'weekly', 10, 9, 670, '{{}}')");
    assert!(fixture.sql(&bad).is_err());
    let now = "SELECT stage || (SELECT count(*) FROM recovery_plans) FROM attempts";
    assert_eq!(fixture.one::<String>(now), "maybe_sent0");
    let good =
        format!("{refusal}; {PLAN} ('计', '任务', '一', '池', 'weekly', 10, 70, 670, '{{}}')");
    fixture.sql(&good).unwrap();
    assert_eq!(fixture.one::<String>(now), "received1");
}

/// 一张表里的全部内容，好比对有没有动过。
pub fn dump(connection: &Connection, table: &str) -> Vec<Vec<Value>> {
    let mut query = connection
        .prepare(&format!("SELECT * FROM \"{table}\" ORDER BY 1, 2"))
        .unwrap();
    let columns = query.column_count();
    query
        .query_map([], |row| (0..columns).map(|at| row.get(at)).collect())
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// 存内容的表。全文索引自己带的那几张不算，它们照资料的各块重算得出来。
pub fn tables(connection: &Connection) -> Vec<String> {
    connection
        .prepare(
            "SELECT name FROM pragma_table_list
             WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// 用量和额度只给人看：清空、整张拿掉，别的表一行不变，该做的事照样做得成。
#[test]
fn usage_and_quota_hang_on_nothing_and_nothing_hangs_on_them() {
    let (book, library) = (open(&BOOK), open(&LIBRARY));
    done(&book, &rows::book(0, "自拟"));
    done(&library, &rows::library("自拟"));
    for (connection, alone) in [(&book, "usage_journal"), (&library, "quota_snapshots")] {
        let tied: i64 = one(
            connection,
            &format!(
                "SELECT count(*) FROM sqlite_schema AS one, pragma_foreign_key_list(one.name) AS tie
                 WHERE one.type = 'table' AND '{alone}' IN (one.name, tie.\"table\")"
            ),
        );
        assert_eq!(tied, 0, "{alone} 和别的表之间有外键");
        let others = || -> Vec<_> {
            tables(connection)
                .into_iter()
                .filter(|table| table != alone)
                .map(|table| (dump(connection, &table), table))
                .collect()
        };
        let before = others();
        done(connection, &format!("DELETE FROM {alone}"));
        assert!(others() == before, "清空 {alone} 动了别的表");
        done(connection, &format!("DROP TABLE {alone}"));
        assert!(others() == before);
    }
    done(&book, &receive("在途0", "completed"));
    done(
        &book,
        "UPDATE run_steps SET state = 'done', result = '材料0' WHERE place = 1",
    );
    done(
        &library,
        "UPDATE recipe_pointers SET bundle = NULL, epoch = 2",
    );
    migrate::check(&book).unwrap();
}

/// 只追加的，改一个字、删一行都不行。
#[test]
fn what_is_only_added_to_cannot_be_changed_or_taken_away() {
    let (book, library) = (open(&BOOK), open(&LIBRARY));
    done(&book, &rows::book(0, "自拟"));
    done(&library, &rows::library("自拟"));
    done(
        &library,
        &format!(
            "INSERT INTO books (id, manuscript, title, state) VALUES ('哪本', '哪稿', '自拟', 'ready'); {}",
            rows::listed(0, "哪本", "自拟")
        ),
    );
    let kept_in_book = [
        "task_events",
        "checkpoints",
        "repeat_guard_keys",
        "findings",
        "finding_checks",
        "finding_fates",
        "archive_entries",
        "person_links",
        "conflicts",
        "conflict_verdicts",
        "documents",
        "document_versions",
        "scores",
        "document_shelves",
        "document_checks",
        "claim_verdicts",
        "claim_evidence",
        "claim_decisions",
        "search_tries",
        "delivery_packages",
        "maintenance_records",
        "messages",
        "conversation_steps",
        "scenes",
        "proposals",
        "proposal_fates",
        "asked_questions",
        "archive_corrections",
    ];
    let kept_in_library = [
        "skill_versions",
        "recipe_versions",
        "bundle_versions",
        "switch_events",
        "experience_events",
        "evaluation_versions",
        "outcomes",
        "learning_switches",
        "comparisons",
        "release_cards",
        "release_decisions",
        "series_links",
        "series_conflicts",
        "series_verdicts",
        "series_corrections",
        "series_exclusions",
        "reuse_grants",
    ];
    for (connection, table) in kept_in_book
        .iter()
        .map(|table| (&book, table))
        .chain(kept_in_library.iter().map(|table| (&library, table)))
    {
        refused(connection, &format!("UPDATE {table} SET at = at + 1"));
        refused(connection, &format!("DELETE FROM {table}"));
    }
    // 跟着上面那些走的，和材料一样，没有自己的时间。
    for (table, column) in [
        ("artifacts", "body"),
        ("result_inputs", "weight"),
        ("claims", "claim"),
        ("archive_people", "names"),
        ("facts", "value"),
        ("events", "gist"),
        ("threads", "gist"),
        ("reveals", "secret"),
        ("delivery_items", "checks"),
    ] {
        refused(&book, &format!("UPDATE {table} SET {column} = 0"));
    }
    refused(&book, "DELETE FROM delivery_items");
    // 跟着规范文件、资料、稿次走的：不能改，那一份删了就一起没有。
    done(
        &library,
        "INSERT INTO books (id, manuscript, title, series) VALUES ('书', '稿', '自拟', NULL);
         INSERT INTO series (id, name) VALUES ('书系', '自拟');
         INSERT INTO series_volumes (series, book, entries) VALUES ('书系', '书', '[]');
         INSERT INTO series_facts (series, book, number, kind, subject, value)
             VALUES ('书系', '书', 1, 'fact', '甲', '乙');",
    );
    for (connection, table, column) in [
        (&book, "standard_versions", "missed"),
        (&book, "standard_clauses", "text"),
        (&book, "material_chunks", "text"),
        (&book, "material_translations", "text"),
        (&book, "returned_notes", "text"),
        (&book, "returned_note_fates", "fate"),
        (&book, "round_changes", "grade"),
        (&library, "series_facts", "value"),
    ] {
        refused(connection, &format!("UPDATE {table} SET {column} = '改了'"));
    }
    refused(&book, "DELETE FROM conversations");
    for (connection, gone, left) in [
        (
            &book,
            "DELETE FROM standards",
            "SELECT (SELECT count(*) FROM standard_versions) + (SELECT count(*) FROM standard_clauses)",
        ),
        (
            &book,
            "DELETE FROM materials",
            "SELECT (SELECT count(*) FROM material_chunks) + (SELECT count(*) FROM material_translations)",
        ),
        (
            &book,
            "DELETE FROM rounds",
            "SELECT (SELECT count(*) FROM returned_notes) + (SELECT count(*) FROM returned_note_fates)
                 + (SELECT count(*) FROM round_changes)",
        ),
        (
            &library,
            "DELETE FROM series_volumes",
            "SELECT count(*) FROM series_facts",
        ),
    ] {
        assert!(one::<i64>(connection, left) > 0);
        done(connection, gone);
        assert_eq!(one::<i64>(connection, left), 0, "{gone}");
    }
    for table in ["bundle_skills", "bundle_recipes"] {
        refused(&library, &format!("UPDATE {table} SET version = '换'"));
    }
}

/// 做完的不再动，订阅只收一次。迟到的回执叫不醒撤掉的那一步。
#[test]
fn what_is_finished_stays_finished() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    for refused_now in [
        "UPDATE run_steps SET state = 'ready' WHERE place = 0",
        "UPDATE work_orders SET state = 'waiting' WHERE task = '做完0'",
        // 没有交出回执的单不算做完。
        "UPDATE work_orders SET state = 'done' WHERE task = '任务0'",
        "UPDATE subscriptions SET delivery = 'waiting' WHERE send_key = '键收到0'",
        // 开工时定下的不改。
        "UPDATE tasks SET frozen = '1'",
        "UPDATE tasks SET bundle = '换了' WHERE id = '任务0'",
        "UPDATE tasks SET at = at + 1",
        "DELETE FROM tasks",
    ] {
        refused(&book, refused_now);
    }
    done(
        &book,
        "UPDATE subscriptions SET delivery = 'withdrawn' WHERE send_key = '键在途0'",
    );
    refused(
        &book,
        "UPDATE subscriptions SET delivery = 'received' WHERE send_key = '键在途0'",
    );
    // 有缺口的补齐以后可以算做完。
    let order = |state: &str| {
        format!("UPDATE work_orders SET state = '{state}', receipt = '{{}}' WHERE task = '任务0'")
    };
    done(&book, &order("done_with_gaps"));
    done(&book, &order("done"));
    refused(&book, &order("done_with_gaps"));
}

/// 工单照计划的先后读，不照键：check-10 不会排到 check-3 前面。重排时没做完的跟着改，没说排第几的写不进来。
#[test]
fn orders_are_read_in_the_order_they_were_planned() {
    let book = book();
    let add = |number: u32, place: &str| {
        format!(
            "INSERT INTO work_orders (task, key, place, kind, target, body)
             VALUES ('任务', 'check-{number}', {place}, 'close_check', '章', '{{}}')"
        )
    };
    for number in [10, 3, 11, 2] {
        done(&book, &add(number, &(number - 1).to_string()));
    }
    let planned = || -> String {
        one(
            &book,
            "SELECT group_concat(key, ' ') FROM
                 (SELECT key FROM work_orders WHERE task = '任务' ORDER BY place, key)",
        )
    };
    assert_eq!(planned(), "check-1 check-2 check-3 check-10 check-11");
    refused(&book, &add(12, "NULL"));
    refused(&book, &add(12, "-1"));
    refused(&book, &add(12, "'最后'"));
    refused(
        &book,
        &add(12, "0").replace(" place,", "").replace(" 0,", ""),
    );

    done(
        &book,
        "UPDATE work_orders SET state = 'done', receipt = '{}' WHERE key = 'check-2'",
    );
    let first =
        |number: u32| format!("UPDATE work_orders SET place = 0 WHERE key = 'check-{number}'");
    done(&book, &first(11));
    refused(&book, &first(2));
    assert_eq!(planned(), "check-1 check-11 check-2 check-3 check-10");
}

/// 参照的那一头换了，还是这一条冲突：两边的说法跟着换，编辑的结论不用另找。键、规则、头一次的时刻和格式不动，
/// 也不许删。
#[test]
fn only_the_sides_of_a_conflict_follow_the_facts() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    let same = || -> String {
        one(
            &book,
            "SELECT key || rule || at || format || (SELECT group_concat(id) FROM conflict_verdicts
                 WHERE conflict = key) FROM conflicts",
        )
    };
    let sides = || -> String { one(&book, "SELECT sides FROM conflicts") };
    let before = same();
    done(&book, "UPDATE conflicts SET sides = '参照的换了'");
    assert_eq!(sides(), "参照的换了");
    // 对账不用先问有没有这一条。
    done(
        &book,
        "INSERT INTO conflicts (key, rule, sides, at) VALUES ('冲突0', 'age', '又添了一处', 9)
             ON CONFLICT DO UPDATE SET sides = excluded.sides",
    );
    assert_eq!((sides().as_str(), same()), ("又添了一处", before.clone()));
    for frozen in [
        "key = '换了'",
        "rule = 'timeline'",
        "at = at + 1",
        "format = 2",
    ] {
        refused(&book, &format!("UPDATE conflicts SET {frozen}"));
        refused(
            &book,
            &format!("UPDATE conflicts SET sides = '捎带着换', {frozen}"),
        );
    }
    refused(&book, "DELETE FROM conflicts");
    assert_eq!((sides().as_str(), same()), ("又添了一处", before));
}

/// 去向看时间最晚的一条。合并时抄来一条早的，不会把现在的盖掉。
#[test]
fn a_finding_is_where_its_latest_fate_says() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    let fate = |id: &str, fate: &str, at: u32| {
        format!(
            "INSERT INTO finding_fates (id, finding, fate, went, reason, at)
             VALUES ('{id}', '发现0', '{fate}', '哪里', '为什么', {at})"
        )
    };
    done(&book, "INSERT INTO findings (id, task, step, work, category, version, reason, sureness, low, mechanical)
                 VALUES ('没去向', '任务0', '步', 'close_check', 'typo', '版', '自拟', 'doubt', 1, 0)");
    let now = "SELECT group_concat(fate) FROM (SELECT fate FROM findings ORDER BY id)";
    assert_eq!(one::<String>(&book, now), "landed,open");
    done(&book, &fate("撤", "withdrawn", 4_000_000_000));
    done(&book, &fate("早", "dropped", 1));
    assert_eq!(one::<String>(&book, now), "withdrawn,open");
    // 去向不明不白的不收：转成标记要说哪一条，舍弃要说为什么。
    refused(
        &book,
        "INSERT INTO finding_fates (id, finding, fate) VALUES ('空', '发现0', 'landed')",
    );
    refused(
        &book,
        "INSERT INTO finding_fates (id, finding, fate) VALUES ('空', '发现0', 'dropped')",
    );
}

/// 没能定位的发现可以只知道大概在哪一段；说得出引文的，段和起止也要说得出。引文是宽松对上的、这一条是判断类的，
/// 两件事分开记。
#[test]
fn a_finding_says_how_well_it_was_placed() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    let finding = |id: &str, place: &str, kind: &str| {
        format!(
            "INSERT INTO findings (id, task, step, work, category, version, reason, sureness, low,
                 paragraph, range_start, range_end, quote, mechanical, loose)
             VALUES ('{id}', '任务0', '步', 'close_check', 'typo', '版', '自拟', 'doubt', 1, {place}, {kind})"
        )
    };
    let placed = "'段', 0, 2, '引文'";
    done(&book, &finding("大概", "'段', NULL, NULL, NULL", "0, 0"));
    done(
        &book,
        &finding("全不知道", "NULL, NULL, NULL, NULL", "0, 0"),
    );
    for (id, kind) in [
        ("成批", "1, 0"),
        ("宽松", "1, 1"),
        ("判断", "0, 0"),
        ("宽松判断", "0, 1"),
    ] {
        done(&book, &finding(id, placed, kind));
    }
    let batch = "SELECT group_concat(id) FROM findings WHERE mechanical AND NOT loose";
    assert_eq!(one::<String>(&book, batch), "成批");
    for (place, kind) in [
        ("NULL, NULL, NULL, '模型抄的'", "0, 0"),
        ("'段', NULL, NULL, '模型抄的'", "0, 0"),
        ("NULL, 0, 2, '引文'", "0, 0"),
        ("'段', 0, 2, NULL", "0, 0"),
        ("'段', NULL, NULL, NULL", "0, 1"),
    ] {
        refused(&book, &finding("说不通", place, kind));
    }
}

/// 章条目和评估笔记说得出是哪一章，全书层和全书的判断不对着一章。
#[test]
fn a_chapter_entry_names_its_chapter() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    let entry = |kind: &str| {
        format!(
            "INSERT INTO archive_entries (id, kind, version, read_version, model, skills, task, digest, body)
             VALUES ('{kind}', '{kind}', '版', '版', '模型', '[]', '任务0', x'01', '{{}}')"
        )
    };
    refused(&book, &entry("chapter"));
    refused(&book, &entry("notes"));
    done(&book, &entry("book"));
    done(&book, &entry("judgment"));
}

/// 身份揭示要说得出从哪里起是同一个人；别的几种没有这一处，撤掉一条的那一行也没有。
#[test]
fn who_turns_out_to_be_someone_else_says_from_where() {
    let book = open(&BOOK);
    let link = |id: &str, verdict: &str, revealed: &str| {
        let (verdict, revokes) = match verdict {
            "撤掉" => ("NULL".to_owned(), "'先前'"),
            verdict => (format!("'{verdict}'"), "NULL"),
        };
        format!(
            "INSERT INTO person_links (id, first, second, verdict, revealed, decided_by, basis, revokes)
             VALUES ('{id}', '周二', '账房先生', {verdict}, {revealed}, 'model', '自拟', {revokes})"
        )
    };
    let place = Place {
        chapter: ChapterId::random(),
        paragraph: ParagraphId::random(),
        start: 0,
        end: 4,
        fingerprint: "ab".into(),
    };
    let written = format!("'{}'", json!(place));
    done(&book, &link("揭示", "same_from", &written));
    let back: String = one(&book, "SELECT revealed FROM person_links");
    assert_eq!(serde_json::from_str::<Place>(&back).unwrap(), place);
    for missing in ["NULL", "'null'", "'第三章'", "''"] {
        refused(&book, &link("没说从哪里", "same_from", missing));
    }
    for verdict in ["same", "different", "unsure", "撤掉"] {
        refused(&book, &link(verdict, verdict, &written));
        done(&book, &link(verdict, verdict, "NULL"));
    }
}

/// 存过几次只用来防覆盖：对得上才存得进去；只有它变了，不算草稿有了新内容。
#[test]
fn saving_a_draft_is_counted_but_the_count_is_not_content() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    let save = |table: &str, column: &str, text: &str, seen: u32| {
        let sql = format!(
            "UPDATE {table} SET {column} = '{text}', edits = edits + 1 WHERE edits = {seen}"
        );
        book.execute(&sql, []).unwrap()
    };
    for (table, column, kind) in [
        ("document_drafts", "content", "document_draft"),
        ("asides", "edited", "aside"),
    ] {
        assert_eq!(save(table, column, "先存的", 1), 1);
        assert_eq!(save(table, column, "后存的，照旧的次数", 1), 0);
        let now = format!("SELECT {column} || edits FROM {table}");
        assert_eq!(one::<String>(&book, &now), "先存的2");
        let known = format!("SELECT count(*) FROM record_history WHERE kind = '{kind}'");
        let before: i64 = one(&book, &known);
        done(&book, &format!("UPDATE {table} SET edits = 9"));
        assert_eq!(one::<i64>(&book, &known), before);
        refused(&book, &format!("UPDATE {table} SET edits = 0"));
    }
    // 没动过笔的是 0 次；提问一定有问的话，没有改稿。
    refused(&book, "UPDATE asides SET edited = NULL");
    let aside = |id: &str, kind: &str, asked: &str| {
        format!(
            "INSERT INTO asides (id, kind, task, paragraph, range_start, range_end, asked, answer)
             VALUES ('{id}', '{kind}', '任务0', '段', 0, 1, {asked}, '{{}}')"
        )
    };
    done(&book, &aside("没说要求", "rewrite", "NULL"));
    done(&book, &aside("提问", "ask", "'这是谁'"));
    refused(&book, &aside("没问", "ask", "NULL"));
    refused(
        &book,
        "UPDATE asides SET edited = '改', edits = 1 WHERE id = '提问'",
    );
}

/// 核定不出的站点和额度池留空。空串看着像一个池，两条没核定的会被当成共用一份额度。
#[test]
fn what_is_not_known_about_an_account_is_left_empty() {
    let library = open(&LIBRARY);
    done(
        &library,
        "INSERT INTO model_accounts (id, name, provider) VALUES ('一', '自拟', 'relay')",
    );
    for column in ["site", "pool", "address"] {
        let is = |value: &str| format!("UPDATE model_accounts SET {column} = {value}");
        done(&library, &is("'有'"));
        refused(&library, &is("''"));
        done(&library, &is("NULL"));
    }
}

/// 整包、里面的技能、配方、经验，哪一样撤回了，指针都不能再指到这个包上，头一次写也不行。
#[test]
fn a_pointer_never_goes_to_a_revoked_bundle() {
    for (kind, target) in [
        ("bundle", "整包"),
        ("skill", "技一"),
        ("recipe", "配一"),
        ("experience", "经验"),
    ] {
        let library = open(&LIBRARY);
        done(&library, &rows::library("自拟"));
        done(
            &library,
            &format!(
                "INSERT INTO bundle_versions (bundle, purpose, body) VALUES ('好的', 'full_review', '{{}}');
                 INSERT INTO revocations (id, kind, target, reason) VALUES ('撤', '{kind}', '{target}', '自拟')"
            ),
        );
        let switch =
            |to: &str| format!("UPDATE recipe_pointers SET bundle = {to}, epoch = epoch + 1");
        done(&library, &switch("'好的'"));
        refused(&library, &switch("'整包'"));
        done(&library, &switch("NULL"));
        for how in ["INSERT", "INSERT OR IGNORE", "INSERT OR REPLACE"] {
            refused(
                &library,
                &format!("{how} INTO recipe_pointers (purpose, bundle) VALUES ('ask', '整包')"),
            );
        }
        let used = "SELECT group_concat(bundle || revocation) FROM revoked_bundles";
        assert_eq!(one::<String>(&library, used), "整包撤", "{kind}");
    }
}

/// 切换带着看到的那一代来写。别人先改了，这一次就落空，要重新看过再切。
#[test]
fn a_pointer_moves_one_step_at_a_time_and_a_revocation_only_forward() {
    let library = open(&LIBRARY);
    done(&library, &rows::library("自拟"));
    let switch = "UPDATE recipe_pointers SET bundle = NULL, epoch = epoch + 1
                  WHERE purpose = 'full_review' AND epoch = 1";
    assert_eq!(library.execute(switch, []).unwrap(), 1);
    assert_eq!(library.execute(switch, []).unwrap(), 0);
    for refused_now in [
        "UPDATE recipe_pointers SET bundle = '整包'",
        "UPDATE recipe_pointers SET epoch = 9",
        "UPDATE recipe_pointers SET epoch = 1",
        "UPDATE recipe_pointers SET bundle = '没有这个包', epoch = 3",
        "DELETE FROM recipe_pointers",
    ] {
        refused(&library, refused_now);
    }
    done(
        &library,
        "INSERT INTO revocations (id, kind, target, reason) VALUES ('一', 'recipe', '配一', '自拟')",
    );
    let step = |step: &str| format!("UPDATE revocations SET step = '{step}'");
    for next in [
        "stop_in_flight",
        "find_affected",
        "mark_gaps",
        "mark_gaps",
        "finish",
    ] {
        // 五步没走到头，不能说做完了。
        refused(&library, "UPDATE revocations SET finished_at = 1");
        done(&library, &step(next));
    }
    refused(&library, &step("close_gate"));
    done(&library, "UPDATE revocations SET finished_at = 1");
    for back in [
        "finished_at = NULL",
        "finished_at = 2",
        "step = 'mark_gaps'",
    ] {
        refused(&library, &format!("UPDATE revocations SET {back}"));
    }
    refused(&library, "UPDATE revocations SET target = '别的'");
    refused(&library, "DELETE FROM revocations");
    // 撤销代只增不减。
    done(
        &library,
        "INSERT INTO revocations (id, kind, target, reason) VALUES ('二', 'recipe', '配二', '自拟')",
    );
    let seq = "SELECT group_concat(seq) FROM revocations";
    assert_eq!(one::<String>(&library, seq), "1,2");
}

/// 从旧版带来的报告、发现和做过的审阅放得下：没有稿件版本、没有哪个技能写的，不用编一个；发现照样有去向。
#[test]
fn what_comes_from_the_old_version_has_a_place() {
    let book = open(&BOOK);
    done(
        &book,
        "INSERT INTO tasks (id, kind, title, state, page, frozen, at)
             VALUES ('旧审阅', 'review', '全面审阅', 'done', 'finished', '{}', 1);
         INSERT INTO findings (id, task, step, work, category, version, reason, sureness, low, mechanical, at)
             VALUES ('旧发现', '旧审阅', '旧审阅', 'close_check', 'typo', '旧版', '自拟', 'doubt', 0, 0, 2);
         INSERT INTO finding_fates (id, finding, fate, reason, at)
             VALUES ('旧去向', '旧发现', 'dropped', '自拟', 3);
         INSERT INTO documents (id, kind, channel, at) VALUES ('旧报告', 'editorial_report', 'internal', 4);
         INSERT INTO document_versions (id, document, made_by, title, digest, at, content)
             VALUES ('旧一版', '旧报告', 'legacy', '审稿意见', x'01', 4, '{}');
         INSERT INTO scores (id, document, version, made_by, method, format, body, at)
             VALUES ('旧分', '旧报告', '旧一版', 'legacy', '旧', 1, '{}', 4);",
    );
    let fate = "SELECT fate FROM findings";
    assert_eq!(one::<String>(&book, fate), "dropped");
}

/// 改稿没有采用、没有丢弃以前随便改；定了就不再动，也不会两样都算。
#[test]
fn a_rewrite_is_settled_once() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    let set = |what: &str| format!("UPDATE asides SET {what}");
    done(&book, &set("edited = '改到一半', edits = edits + 1"));
    done(&book, &set("edited = '又改几个字', edits = edits + 1"));
    for refused_now in [
        "answer = '换掉模型写的'",
        "quote = '换了'",
        "paragraph = '别的段'",
    ] {
        refused(&book, &set(refused_now));
    }
    refused(&book, &set("adopted = '标', discarded_at = 1"));
    done(&book, &set("discarded_at = 1"));
    for refused_now in [
        "discarded_at = NULL",
        "discarded_at = 2",
        "edited = '还想改', edits = edits + 1",
    ] {
        refused(&book, &set(refused_now));
    }
    refused(&book, &set("discarded_at = NULL, adopted = '标'"));
    refused(&book, "DELETE FROM asides");
    // 来历一版不少，合并时靠它认出两边谁先谁后。
    let known = "SELECT count(*) FROM record_history WHERE kind = 'aside'";
    assert_eq!(one::<i64>(&book, known), 4);
}

/// 采用以后又撤销的，草稿还是那一份：能接着改、再采用、丢弃。采用着的时候不能改，也不能直接换成另一条标记；
/// 撤销就只是撤销，不许捎带改别的。
#[test]
fn a_rewrite_can_be_used_again_once_its_adoption_is_undone() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    let set = |what: &str| format!("UPDATE asides SET {what}");
    let now = "SELECT coalesce(edited, '') || ' ' || coalesce(adopted, '') FROM asides";
    done(&book, &set("edited = '改好的', edits = edits + 1"));
    done(&book, &set("adopted = '标一'"));
    for refused_now in [
        "adopted = '标二'",
        "edited = '还想改', edits = edits + 1",
        "discarded_at = 1",
        "adopted = NULL, edited = '捎带改的', edits = edits + 1",
        "adopted = NULL, edited = NULL",
        "adopted = NULL, answer = '捎带换的'",
        "adopted = NULL, discarded_at = 1",
    ] {
        refused(&book, &set(refused_now));
    }
    assert_eq!(one::<String>(&book, now), "改好的 标一");

    done(&book, &set("adopted = NULL"));
    assert_eq!(one::<String>(&book, now), "改好的 ");
    done(&book, &set("edited = '撤销以后又改', edits = edits + 1"));
    refused(&book, &set("answer = '换掉模型写的'"));
    done(&book, &set("adopted = '标二'"));
    assert_eq!(one::<String>(&book, now), "撤销以后又改 标二");
    done(&book, &set("adopted = NULL"));
    done(&book, &set("discarded_at = 1"));
    refused(&book, &set("discarded_at = NULL"));
    refused(&book, &set("adopted = '标三'"));
    // 撤销也记一版，合并时才看得出它比采用的那一版晚。
    let known = "SELECT count(*) FROM record_history WHERE kind = 'aside'";
    assert_eq!(one::<i64>(&book, known), 8);
}

/// 任务页上“到点自动继续”只有一个说法：计划取消了，时刻就不能还排着；还排着，也不能没有时刻。
#[test]
fn a_task_is_listed_to_continue_only_while_its_plan_is_on() {
    let library = open(&LIBRARY);
    done(
        &library,
        &format!(
            "INSERT INTO books (id, manuscript, title) VALUES ('书', '稿', '自拟'); {}",
            rows::listed(0, "书", "自拟")
        ),
    );
    let set = |what: &str| format!("UPDATE task_list SET {what} WHERE task = '等额度0'");
    let cancelled = "detail = json_set(detail, '$.plan.state', 'cancelled')";
    refused(&library, &set("continue_at = NULL"));
    refused(&library, &set("continue_at = 9999"));
    refused(&library, &set(cancelled));
    done(&library, &set(&format!("{cancelled}, continue_at = NULL")));
    refused(&library, &set("continue_at = 1060"));
}

/// 第四阶段的每张表，说不通的写不进来。前一句是说得通的，好看出拦下的是后面改坏的那一处。
#[test]
fn what_does_not_add_up_is_not_written() {
    type Case = (&'static str, &'static [(&'static str, &'static str)]);
    // 每一条：能写进去的一句，和换掉哪几个字就写不进去。
    const IN_BOOK: &[Case] = &[
        (
            "INSERT INTO standards (id, layer, title) VALUES ('新', 'book', '自拟')",
            &[
                ("'book'", "'series'"),
                ("'book'", "'哪一层'"),
                ("'book'", "NULL"),
                ("'自拟'", "NULL"),
            ],
        ),
        (
            "INSERT INTO standard_versions (id, standard) VALUES ('新', '规范0')",
            &[("'规范0'", "'没有'"), ("'新'", "'规范版0'")],
        ),
        (
            "INSERT INTO standard_clauses (version, place, text) VALUES ('规范版0', 7, '自拟')",
            &[
                ("'规范版0'", "'没有'"),
                ("7", "-1"),
                ("7", "0"),
                ("'自拟'", "NULL"),
            ],
        ),
        (
            "INSERT INTO materials (id, layer, use_state, title, kind) VALUES ('新', 'book', 'in_use', '自拟', 'text')",
            &[
                ("'book'", "NULL"),
                ("'book'", "'series'"),
                ("'book'", "'哪一层'"),
            ],
        ),
        (
            "INSERT INTO materials (id, layer, use_state, title, kind) VALUES ('没定', NULL, 'undecided', '自拟', 'text')",
            &[("'undecided'", "'in_use'"), ("'undecided'", "NULL")],
        ),
        (
            "INSERT INTO material_chunks (id, material, place, text, words, digest)
             VALUES ('新', '资料0', 5, '自拟', '自 拟', x'01')",
            &[
                ("'资料0'", "'没有'"),
                ("5", "0"),
                ("5", "-1"),
                ("'新'", "'块0'"),
                ("'自 拟'", "NULL"),
            ],
        ),
        (
            "INSERT INTO material_translations (id, chunk, language, task, model, text, words)
             VALUES ('新', '块0', 'zh', '任务0', '模型', '自拟', '自 拟')",
            &[("'块0'", "'没有'"), ("'自拟'", "NULL")],
        ),
        (
            // 找回是另写一行。放进交付包的不能删。
            "INSERT INTO document_shelves (id, document, shelf) VALUES ('新', '文档0', 'active')",
            &[("'文档0'", "'没有'"), ("'active'", "'deleted'")],
        ),
        (
            "INSERT INTO document_checks (id, document, version, entry, task, verdict)
             VALUES ('新', '文档0', '文版0', '条', '任务0', 'agrees')",
            &[
                ("'文档0'", "'没有'"),
                ("'文版0'", "'没有'"),
                ("'任务0'", "'没有'"),
            ],
        ),
        (
            "INSERT INTO skill_uses (id, layer, skill, version, mode) VALUES ('book//甲', 'book', '甲', '一', 'automatic')",
            &[
                ("'book//甲'", "'随便'"),
                ("'book//甲'", "'house//甲'"),
                ("'book', ", "'series', "),
            ],
        ),
        (
            "INSERT INTO rule_suggestions (id, layer, subject, offer, words, rejected, accepted, evidence, origin,
                 state, rule, decided_at)
             VALUES ('新', 'book', '{}', 'keep_wording', '自拟', 3, 0, '[]', 'learning', 'accepted', '规', 1)",
            &[
                ("'规'", "NULL"),
                ("1)", "NULL)"),
                ("'accepted'", "'waiting'"),
                (" 3,", " -1,"),
                ("'book'", "'series'"),
            ],
        ),
        (
            "INSERT INTO claim_verdicts (id, key, verdict, why, body, volatility, checked_day, task)
             VALUES ('新', '键', 'undecided', '\"weak\"', '{}', 'slow', 1, '任务0')",
            &[
                ("'undecided'", "'confirmed'"),
                ("'\"weak\"'", "'weak'"),
                ("'\"weak\"'", "'{}'"),
                ("'任务0'", "'没有'"),
            ],
        ),
        (
            "INSERT INTO claim_evidence (id, verdict, url, tier, stance, fetched_at)
             VALUES ('新', '结论0', 'https://example.com/', 'a', 'supports', 1)",
            &[
                ("'https://example.com/'", "NULL"),
                ("'结论0'", "'没有'"),
            ],
        ),
        (
            "INSERT INTO claim_decisions (id, key, verdict, decision) VALUES ('新', '键', '结论0', 'recheck')",
            &[("'结论0'", "'没有'")],
        ),
        (
            "INSERT INTO search_tries (id, key, task, round, query, blocked) VALUES ('新', '键', '任务0', 1, '词', 'copied')",
            &[("1,", "0,"), ("'任务0'", "'没有'")],
        ),
        (
            "INSERT INTO search_tries (id, key, task, round, query, blocked, attempt, found)
             VALUES ('发了', '键', '任务0', 1, '词', NULL, '收到0', 0)",
            &[
                // 拦下的没有发出去，也没有搜到几条。
                ("NULL, '收到0', 0", "'copied', '收到0', NULL"),
                ("NULL, '收到0', 0", "'copied', NULL, 0"),
                ("'收到0'", "'没有'"),
                (", 0)", ", -1)"),
            ],
        ),
        (
            "INSERT INTO returned_notes (id, round, kind, text, mark, how)
             VALUES ('新', (SELECT id FROM rounds), 'comment', '自拟', '标', 'number')",
            &[
                ("'number'", "NULL"),
                ("'标'", "NULL"),
                ("(SELECT id FROM rounds)", "'没有'"),
            ],
        ),
        (
            "INSERT INTO returned_note_fates (id, note, fate) VALUES ('新', '返批0', 'seen')",
            &[("'seen'", "'assigned'"), ("'返批0'", "'没有'")],
        ),
        (
            "INSERT INTO round_changes (round, chapter, grade) VALUES ((SELECT id FROM rounds), '章', 'same')",
            &[("(SELECT id FROM rounds)", "'没有'"), ("'章'", "'章0'")],
        ),
        (
            "INSERT INTO agreements (id, text, state) VALUES ('新', '自拟', 'kept')",
            &[("'自拟'", "NULL"), ("'kept'", "NULL")],
        ),
        (
            "INSERT INTO delivery_packages (id, final, version, reviewed, digest)
             VALUES ('新', '发稿0', '版', 'never', x'01')",
            &[("'发稿0'", "'没有'"), ("'never'", "NULL")],
        ),
        (
            "INSERT INTO delivery_items (package, place, kind, ref, digest, included)
             VALUES ('交付0', 7, 'report', '文版0', x'01', 1)",
            &[
                ("'文版0'", "NULL"),
                ("x'01'", "NULL"),
                (", 1)", ", 0)"),
                ("'交付0'", "'没有'"),
            ],
        ),
        (
            "INSERT INTO delivery_items (package, place, kind, included, reason)
             VALUES ('交付0', 8, 'report', 0, 'missing')",
            &[("'missing'", "NULL"), (" 0,", " 1,")],
        ),
        (
            "INSERT INTO maintenance_records (id, matter, kind, from_final, to_final, body, state)
             VALUES ('新', '事', 'reprint', '发稿0', '发稿0', '{}', 'active')",
            &[
                ("'发稿0', '发稿0'", "'没有', '发稿0'"),
                ("'发稿0', '发稿0'", "'发稿0', '没有'"),
                ("'发稿0', '发稿0'", "NULL, '发稿0'"),
            ],
        ),
        (
            "INSERT INTO messages (id, conversation, role, body) VALUES ('新', '对话0', 'ai7', '{}')",
            &[("'对话0'", "'没有'"), ("'{}'", "NULL")],
        ),
        (
            "INSERT INTO conversation_steps (id, conversation, message, tool, body)
             VALUES ('新', '对话0', '话0', 'read', '{}')",
            &[("'对话0'", "'没有'"), ("'话0'", "'没有'")],
        ),
        (
            "INSERT INTO scenes (id, conversation, upto, body, tainted) VALUES ('新', '对话0', '话0', '{}', 1)",
            &[("'话0'", "'没有'"), ("1)", "2)")],
        ),
        (
            "INSERT INTO work_files (id, conversation, path, content) VALUES ('对话0/甲', '对话0', '甲', '自拟')",
            &[
                ("'对话0/甲'", "'随便'"),
                ("'对话0/甲', '对话0', '甲'", "'对话0/', '对话0', ''"),
                ("'对话0/甲', '对话0'", "'没有/甲', '没有'"),
                ("'对话0/甲', '对话0', '甲'", "'对话0/草稿.md', '对话0', '草稿.md'"),
            ],
        ),
        (
            "INSERT INTO proposals (id, conversation, batch, place, quote, becomes, finding)
             VALUES ('新', '对话0', '组', '{}', '甲', '乙', '发现0')",
            &[("'发现0'", "'没有'"), ("'对话0'", "'没有'")],
        ),
        (
            "INSERT INTO proposal_fates (id, proposal, fate) VALUES ('新', '提议0', 'dropped')",
            &[("'dropped'", "'agreed'"), ("'提议0'", "'没有'")],
        ),
        (
            "INSERT INTO asked_questions (id, conversation, question, digest, allowed)
             VALUES ('新', '对话0', '自拟', x'01', 0)",
            &[("0)", "2)"), ("x'01'", "NULL"), ("'对话0'", "'没有'")],
        ),
        (
            "INSERT INTO archive_corrections (id, finding, conflict, reason, revokes)
             VALUES ('新更正', '发现0', NULL, '这是同一个人的两个称呼', NULL)",
            &[
                ("'发现0'", "NULL"),
                ("'发现0'", "'没有'"),
                ("'这是同一个人的两个称呼'", "NULL"),
                ("NULL)", "'新更正')"),
            ],
        ),
        (
            "INSERT INTO archive_corrections (id, finding, conflict, reason, revokes)
             VALUES ('撤更正', '发现0', '冲突0', '', '更正0')",
            &[("'冲突0'", "NULL"), ("'冲突0'", "'没有'")],
        ),
    ];
    const IN_LIBRARY: &[Case] = &[
        (
            "INSERT INTO exemplars (id, kind, title, content) VALUES ('新', 'press', '自拟', '自拟')",
            &[("'自拟')", "NULL)")],
        ),
        (
            "INSERT INTO evaluation_versions (scheme, version, number, body, origin)
             VALUES ('方案', '案二', 2, '{}', '{}')",
            &[("'案二'", "'案一'"), (" 2,", " 1,"), (" 2,", " 0,")],
        ),
        (
            "INSERT INTO outcomes (id, book, kind, value) VALUES ('新', '书', 'sales', '一千')",
            &[("'一千'", "NULL"), ("'书'", "NULL")],
        ),
        (
            "INSERT INTO skill_drafts (id, name, text, result) VALUES ('新', '自拟', '自拟', 'whole')",
            &[("'whole'", "NULL")],
        ),
        (
            "INSERT INTO habits (id, category, text, rejected, accepted, evidence, state, retired)
             VALUES ('新', 'typo', '自拟', 3, 0, '[]', 'stopped', '又被改掉了')",
            &[("'又被改掉了'", "NULL"), (" 3,", " -3,")],
        ),
        (
            "INSERT INTO learning_switches (id, book, is_on) VALUES ('新', '书', 0)",
            &[("0)", "2)"), ("0)", "NULL)")],
        ),
        (
            "INSERT INTO comparisons (id, purpose, candidate, incumbent, book, tasks, tried, looks, body)
             VALUES ('新', 'full_review', '整包', '整包', '书', '[]', 1, 0, '{}')",
            &[
                ("'整包', '整包'", "'没有', '整包'"),
                ("'整包', '整包'", "'整包', '没有'"),
                (" 1,", " 0,"),
                (" 0,", " -1,"),
            ],
        ),
        (
            "INSERT INTO release_cards (id, bundle, purpose, seen_epoch, comparison, body, expires_at)
             VALUES ('新', '整包', 'full_review', 1, NULL, '{}', 9)",
            &[
                ("'整包'", "'没有'"),
                ("NULL", "'没有'"),
                (" 1,", " -1,"),
                ("9)", "NULL)"),
            ],
        ),
        (
            "INSERT INTO release_decisions (id, card, decision, event) VALUES ('新', '卡', 'later', NULL)",
            &[
                ("'later'", "'approved'"),
                ("NULL", "'切换'"),
                ("'卡'", "'没有'"),
            ],
        ),
        (
            "INSERT INTO series_volumes (series, book, entries) VALUES ('书系', '书', '[]')",
            &[("'书系'", "'没有'"), ("'书'", "'没有'"), ("'[]'", "NULL")],
        ),
        (
            "INSERT INTO series_facts (series, book, number, kind, subject, value)
             VALUES ('书系', '书', 1, 'fact', '甲', '乙')",
            &[("'书'", "'没有'"), ("'书系'", "'没有'")],
        ),
        (
            "INSERT INTO series_links (id, series, first, second, verdict, revealed, decided_by, basis, revokes)
             VALUES ('新', '书系', '甲', '乙', 'same', NULL, 'model', '自拟', NULL)",
            &[
                ("'same'", "'same_from'"),
                ("'same'", "NULL"),
                ("'same', NULL", "'same', '{}'"),
                ("'same', NULL", "'same_from', '第三章'"),
                ("'自拟', NULL", "'自拟', '卷归并'"),
            ],
        ),
        (
            "INSERT INTO series_conflicts (key, series, rule, sides) VALUES ('新', '书系', 'age', '{}')",
            &[("'新'", "'卷冲突'"), ("'{}'", "NULL")],
        ),
        (
            "INSERT INTO series_verdicts (id, conflict, verdict, settled, book, finding, model)
             VALUES ('新', '卷冲突', 'contradiction', NULL, '书', '发现', '模型')",
            &[
                ("'卷冲突'", "'没有'"),
                ("'发现'", "NULL"),
                ("'书'", "NULL"),
                ("NULL", "'fix_here'"),
            ],
        ),
        (
            "INSERT INTO series_exclusions (id, series, book, is_on) VALUES ('新', '书系', '书', 1)",
            &[("1)", "2)")],
        ),
        (
            "INSERT INTO reuse_grants (id, series, from_book, to_book, what, is_on)
             VALUES ('新', '书系', '甲', '乙', 'materials', 1)",
            &[("1)", "3)"), ("'乙'", "NULL")],
        ),
        (
            "INSERT INTO search_services (id, name, provider, address) VALUES ('新', '自拟', 'x', 'https://example.com/')",
            &[("'https://example.com/'", "''"), ("'自拟'", "NULL")],
        ),
        (
            "INSERT INTO login_slots (id, client, own, name, folder) VALUES ('新', 'agy', 0, '自拟', '夹')",
            &[("'夹'", "NULL"), (" 0,", " 1,"), (" 0,", " 2,")],
        ),
    ];
    let (book, library) = (open(&BOOK), open(&LIBRARY));
    done(&book, &rows::book(0, "自拟"));
    done(&library, &rows::library("自拟"));
    done(
        &library,
        "INSERT INTO books (id, manuscript, title) VALUES ('书', '稿', '自拟');
         INSERT INTO series (id, name) VALUES ('书系', '自拟')",
    );
    let mut tried: Vec<&str> = Vec::new();
    for (connection, cases) in [(&book, IN_BOOK), (&library, IN_LIBRARY)] {
        for (good, bad) in cases {
            for (was, instead) in *bad {
                assert!(good.contains(was), "{was}\n{good}");
                refused(connection, &good.replacen(was, instead, 1));
            }
            done(connection, good);
            tried.extend(good.split(' ').nth(2));
        }
        migrate::check(connection).unwrap();
    }
    // 没有可违反的：只有一个必填的标题，和只追加的两段文字。
    tried.extend(["conversations", "series_corrections"]);
    let new = |format: &'static Format, since: u32| {
        let old = format.migrations.partition_point(|one| one.0 < since);
        let old = tables(&open(&Format {
            migrations: &format.migrations[..old],
            ..*format
        }));
        let mut all = tables(&open(format));
        all.retain(|table| !old.contains(table));
        all
    };
    for table in new(&BOOK, 31).iter().chain(&new(&LIBRARY, 31)) {
        assert!(tried.contains(&table.as_str()), "{table} 没有试过");
    }
}

/// 一篇文档归档、删除、找回都是另写一行，看时刻最晚的；放进过交付包的只能归档。
#[test]
fn a_delivered_document_can_be_put_away_but_not_deleted() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    let shelve = |id: &str, document: &str, shelf: &str, at: u32| {
        format!(
            "INSERT INTO document_shelves (id, document, shelf, at) VALUES ('{id}', '{document}', '{shelf}', {at})"
        )
    };
    done(
        &book,
        "INSERT INTO documents (id, kind, channel) VALUES ('没交付', 'press', 'external');
         INSERT INTO document_versions (id, document, made_by, title, digest, content)
             VALUES ('没交付一', '没交付', 'editor', '自拟', x'01', '{}');
         INSERT INTO delivery_items (package, place, kind, ref, included, reason)
             VALUES ('交付0', 2, 'document', '没交付一', 0, 'not_chosen');",
    );
    for how in ["INSERT", "INSERT OR IGNORE", "INSERT OR REPLACE"] {
        let delete = shelve("删", "文档0", "deleted", 9).replace("INSERT", how);
        refused(&book, &delete);
    }
    done(&book, &shelve("放起来", "文档0", "archived", 4_000_000_000));
    // 清单里写着没有放进去的，不算交付过。
    done(&book, &shelve("删", "没交付", "deleted", 10));
    done(&book, &shelve("找回", "没交付", "active", 11));
    let now = "SELECT shelf FROM document_shelves WHERE document = '没交付'
               ORDER BY at DESC, seq DESC LIMIT 1";
    assert_eq!(one::<String>(&book, now), "active");
}

/// 改过几次的习惯，每一版都留着，说得出一份草稿当时受的是哪一版影响。
#[test]
fn every_version_of_a_habit_is_kept() {
    let library = open(&LIBRARY);
    done(&library, &rows::library("自拟"));
    done(&library, "UPDATE habits SET text = '改过的'");
    done(&library, "UPDATE habits SET state = 'off'");
    // 学到的时刻不算内容。
    done(&library, "UPDATE habits SET at = at + 1");
    done(&library, "DELETE FROM habits");
    let kept =
        "SELECT group_concat(coalesce(content ->> 'text' || (content ->> 'state'), '删了'), ' ')
                FROM (SELECT content FROM record_history WHERE record = '习惯' ORDER BY seq)";
    assert_eq!(
        one::<String>(&library, kept),
        "自拟on 改过的on 改过的off 删了"
    );
}

/// 档案更正记录只追加：至少指明发现或冲突之一，撤回另写一行，读有效更正时跳过被撤回的。
#[test]
fn an_archive_correction_is_append_only_and_can_be_revoked() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    done(
        &book,
        "INSERT INTO archive_corrections (id, finding, conflict, reason, at)
             VALUES ('只指发现', '发现0', NULL, '作者有意安排的倒叙', 100);
         INSERT INTO archive_corrections (id, finding, conflict, reason, at)
             VALUES ('只指冲突', NULL, '冲突0', '此人先用旧名后改现名', 101);
         INSERT INTO archive_corrections (id, finding, conflict, reason, revokes, at)
             VALUES ('撤掉旧条', '发现0', '冲突0', '编辑复核后收回', '更正0', 102);",
    );
    let active = "SELECT group_concat(id, ',') FROM (
        SELECT one.id FROM archive_corrections AS one
        WHERE one.revokes IS NULL
            AND NOT EXISTS (SELECT 1 FROM archive_corrections AS later WHERE later.revokes = one.id)
        ORDER BY one.at, one.seq
    )";
    assert_eq!(one::<String>(&book, active), "只指发现,只指冲突");
    for bad in [
        "INSERT INTO archive_corrections (id, finding, conflict, reason)
             VALUES ('都空', NULL, NULL, '理由')",
        "INSERT INTO archive_corrections (id, finding, conflict, reason, revokes)
             VALUES ('自撤', '发现0', NULL, '理由', '自撤')",
        "INSERT INTO archive_corrections (id, finding, conflict, reason)
             VALUES ('坏发现', '不存在', NULL, '理由')",
        "INSERT INTO archive_corrections (id, finding, conflict, reason)
             VALUES ('坏冲突', NULL, '不存在', '理由')",
        "INSERT INTO archive_corrections (id, mark, reason) VALUES ('空标记', ' ', '理由')",
        "INSERT INTO archive_corrections (id, finding, reason, revokes)
             VALUES ('错来源', '发现0', '', '只指冲突')",
        "INSERT INTO archive_corrections (id, finding, reason, revokes)
             VALUES ('悬空', '发现0', '', '不存在')",
        "INSERT INTO archive_corrections (id, finding, conflict, reason, revokes)
             VALUES ('撤销撤销', '发现0', '冲突0', '', '撤掉旧条')",
        "INSERT OR REPLACE INTO archive_corrections (id, mark, reason) VALUES ('只指发现', '甲', '覆盖')",
        "UPDATE archive_corrections SET reason = '改了' WHERE id = '只指发现'",
        "DELETE FROM archive_corrections WHERE id = '只指发现'",
    ] {
        refused(&book, bad);
    }
    migrate::check(&book).unwrap();
}

/// 同一标记上的两项人物决定各自撤销，只记理由的更正不碰人物关系。
#[test]
fn a_correction_undo_matches_the_exact_person_decision() {
    let book = open(&BOOK);
    done(
        &book,
        "INSERT INTO person_links (id, first, second, verdict, decided_by, basis, revokes) VALUES
        ('同', '甲', '乙', 'same', 'editor', '化名', NULL),
        ('异', '甲', '乙', 'different', 'editor', '同名', NULL),
        ('撤同', '甲', '乙', NULL, 'editor', '', '同');
        INSERT INTO archive_corrections (id, mark, reason, person_link) VALUES
        ('一', '记', '化名', '同'), ('二', '记', '同名', '异'), ('三', '记', '另有原因', NULL)",
    );
    let undo = "INSERT INTO archive_corrections (id, mark, reason, person_link, revokes)
        VALUES ('撤一', '记', '', '撤同', '一')";
    refused(&book, &undo.replace("'一'", "'二'"));
    refused(&book, &undo.replace("'一'", "'三'"));
    refused(&book, &undo.replace("'撤同'", "NULL"));
    refused(&book, &undo.replace("'记'", "'别处'"));
    done(&book, undo);
    refused(&book, undo);
    assert_eq!(
        one::<String>(
            &book,
            "SELECT group_concat(id, ',') FROM (
        SELECT c.id FROM archive_corrections AS c WHERE c.mark = '记' AND c.revokes IS NULL
        AND NOT EXISTS (SELECT 1 FROM archive_corrections AS u WHERE u.revokes = c.id)
        ORDER BY c.seq)"
        ),
        "二,三"
    );
    migrate::check(&book).unwrap();
}
