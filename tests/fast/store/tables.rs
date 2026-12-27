//! 第三阶段的表自己拦得住的事：同一件不发两次、三步只往前走、恢复计划只有一条、做完的不改。

use ai7_store::migrate::{self, BOOK, Format, LIBRARY, Target};
use rusqlite::{Connection, types::Value};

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
             ('任务', 'full_review', '全面审阅', '{}'), ('别的', 'ask', '提问', '{}');
         INSERT INTO work_orders (task, key, kind, target, body) VALUES
             ('任务', 'check-1', 'close_check', '章', '{}');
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
         VALUES ('{id}', '{key}', {number}, {resends}, '任务/check-1/read/0', '进程', 'registered', '{{}}', '{{}}')"
    )
}

fn depart(id: &str) -> String {
    format!("UPDATE attempts SET stage = 'maybe_sent' WHERE id = '{id}'")
}

fn receive(id: &str, outcome: &str) -> String {
    format!(
        "UPDATE attempts SET stage = 'received', outcome = '{outcome}', receipt = '{{}}'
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
    done(
        &book,
        "UPDATE attempts SET stage = 'cancelled' WHERE id = '二'",
    );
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
        &set("stage = 'maybe_sent', outcome = NULL, receipt = NULL"),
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
    done(&book, &set("二", "state = 'stopped', why = 'overdue'"));
    refused(&book, &set("二", "state = 'scheduled', why = NULL"));
    done(&book, &set("一", "state = 'scheduled'"));
}

/// 拒单和恢复计划要么都写下，要么都没写。
#[test]
fn a_refusal_and_its_plan_are_written_together() {
    let fixture = Fixture::new(&["秋夜"]);
    let step = "任务/check-1/read/0";
    fixture
        .sql(&format!(
            "INSERT INTO tasks (id, kind, title, frozen) VALUES ('任务', 'full_review', '审', '{{}}');
             INSERT INTO work_orders (task, key, kind, target, body) VALUES
                 ('任务', 'check-1', 'close_check', '章', '{{}}');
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

pub fn tables(connection: &Connection) -> Vec<String> {
    connection
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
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
    ];
    let kept_in_library = [
        "skill_versions",
        "recipe_versions",
        "bundle_versions",
        "switch_events",
        "experience_events",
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
        ("result_inputs", "decisive"),
        ("claims", "claim"),
        ("archive_people", "names"),
        ("facts", "value"),
        ("events", "gist"),
        ("threads", "gist"),
        ("reveals", "secret"),
    ] {
        refused(&book, &format!("UPDATE {table} SET {column} = 0"));
    }
    refused(&library, "UPDATE bundle_skills SET version = '换'");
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
    done(&book, "INSERT INTO findings (id, task, step, work, category, version, reason, sure, low, batch)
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
    // 位置没核对上的，不许只留下引文。
    refused(&book, "INSERT INTO findings (id, task, step, work, category, version, quote, reason, sure, low, batch)
                    VALUES ('冒充', '任务0', '步', 'close_check', 'typo', '版', '模型抄的', '自拟', 'doubt', 1, 0)");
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
    let stage = |stage: &str| format!("UPDATE revocations SET stage = '{stage}'");
    for next in ["closed", "stopped", "surveyed", "surveyed", "repaired"] {
        done(&library, &stage(next));
    }
    for back in ["noted", "stopped"] {
        refused(&library, &stage(back));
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

/// 改稿没有采用、没有丢弃以前随便改；定了就不再动，也不会两样都算。
#[test]
fn a_rewrite_is_settled_once() {
    let book = open(&BOOK);
    done(&book, &rows::book(0, "自拟"));
    let set = |what: &str| format!("UPDATE asides SET {what}");
    done(&book, &set("edited = '改到一半'"));
    done(&book, &set("edited = '又改几个字'"));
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
        "edited = '还想改'",
    ] {
        refused(&book, &set(refused_now));
    }
    refused(&book, &set("discarded_at = NULL, adopted = '标'"));
    refused(&book, "DELETE FROM asides");
    // 来历一版不少，合并时靠它认出两边谁先谁后。
    let known = "SELECT count(*) FROM record_history WHERE kind = 'aside'";
    assert_eq!(one::<i64>(&book, known), 4);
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
