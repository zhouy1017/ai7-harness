//! 很大的一本书：10 万条事实、5 万条发现、2 万次外发。后面的任务要用的查法都走索引，不把整张表翻一遍。

use ai7_store::migrate::{BOOK, LIBRARY};
use rusqlite::{Connection, StatementStatus, config::DbConfig};

use super::tables::open;

/// 300 章、每章 40 段；做完的步骤 2 万个，各发过一次。没做完的只有几件。
const BIG_BOOK: &str = "
CREATE TEMP TABLE n AS WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99999)
    SELECT i FROM n;
INSERT INTO tasks (id, kind, title, state, page, frozen)
    SELECT 'T' || i, 'review', '审', 'done', 'finished', '{}' FROM n WHERE i < 200;
INSERT INTO tasks (id, kind, title, state, frozen) VALUES ('在做', 'review', '审', 'running', '{}');
INSERT INTO work_orders (task, key, place, kind, target, state, body, receipt)
    SELECT 'T' || i, 'o', 0, 'close_check', 'C', 'done', '{}', '{}' FROM n WHERE i < 200;
INSERT INTO work_orders (task, key, place, kind, target, state, body) VALUES ('在做', 'o', 0, 'close_check', 'C1', 'running', '{}');
INSERT INTO artifacts (id, task, step, kind, result_key, version, tags, digest, body)
    SELECT 'A' || i, 'T' || (i % 200), 'T' || (i % 200) || '/o/s/' || i, 'finding_list',
        CASE WHEN i % 4 = 0 THEN 'R' || i END, 'V', '[]', x'01', '{}' FROM n WHERE i < 20000;
INSERT INTO run_steps (id, task, order_key, step, place, op, state, result)
    SELECT 'T' || (i % 200) || '/o/s/' || i, 'T' || (i % 200), 'o', 's', i, 'llm.map_windows', 'done', 'A' || i
    FROM n WHERE i < 20000;
INSERT INTO run_steps (id, task, order_key, step, place, op, state)
    SELECT '在做/o/s/' || i, '在做', 'o', 's', i, 'llm.map_windows', 'ready' FROM n WHERE i < 5;
INSERT INTO step_needs (step, needs)
    SELECT 'T' || (i % 200) || '/o/s/' || (i + 200), 'T' || (i % 200) || '/o/s/' || i FROM n WHERE i < 19800;
INSERT INTO repeat_guard_keys (key, result_key, body) SELECT 'K' || i, 'R' || i, '{}' FROM n WHERE i < 20000;
INSERT INTO attempts (id, send_key, number, step, process, stage, outcome, route, sent, receipt)
    SELECT 'S' || i, 'K' || i, 1, 'T' || (i % 200) || '/o/s/' || i, 'P', 'received', 'completed', '{}', '[]', '{}'
    FROM n WHERE i < 20000;
INSERT INTO subscriptions (send_key, step, delivery)
    SELECT 'K' || i, 'T' || (i % 200) || '/o/s/' || i, 'received' FROM n WHERE i < 20000;
INSERT INTO usage_journal (id, kind, task, work)
    SELECT 'S' || i, 'sent', 'T' || (i % 200), 'close_check' FROM n WHERE i < 20000;
INSERT INTO findings (id, task, step, work, category, version, chapter, reason, sureness, low, mechanical)
    SELECT 'F' || i, 'T' || (i % 200), 's', 'close_check', 'c' || (i % 9), 'V', 'C' || (i % 300), '因', 'likely', 0, 0
    FROM n WHERE i < 50000;
INSERT INTO finding_fates (id, finding, fate, went)
    SELECT 'Z' || i, 'F' || i, 'landed', 'M' || i FROM n WHERE i < 50000;
INSERT INTO finding_checks (id, finding, verdict, step, model)
    SELECT 'J' || i, 'F' || i, 'change', 's', 'm' FROM n WHERE i < 50000;
INSERT INTO result_inputs (result, result_kind, input_kind, input, digest, weight)
    SELECT 'F' || (i % 50000), 'finding', CASE WHEN i < 50000 THEN 'paragraph' ELSE 'rule' END,
        'P' || (i % 12000), x'01', 'decisive' FROM n;
INSERT INTO coverage (stage, unit_kind, unit, chapter, state, content, task)
    SELECT 'read', 'paragraph', 'P' || i, 'C' || (i / 40), 'checked', x'01', 'T1' FROM n WHERE i < 12000;
INSERT INTO standings (result, result_kind, version, fate)
    SELECT 'F' || i, 'finding', 'V', CASE WHEN i % 500 = 0 THEN 'redo' ELSE 'keep' END FROM n WHERE i < 50000;
INSERT INTO archive_entries (id, kind, chapter, version, read_version, model, skills, task, digest, body)
    SELECT 'E' || i, 'chapter', 'C' || (i % 300), 'V', 'V', 'm', '[]', 'T1', x'01', '{}' FROM n WHERE i < 900;
INSERT INTO archive_people (entry, number, person, names)
    SELECT 'E' || (i % 900), i / 900, 'H' || (i % 300) || '-' || (i / 900), '[]' FROM n WHERE i < 9000;
INSERT INTO facts (entry, number, person, subject, attribute, value, layer, age_basis)
    SELECT 'E' || (i % 900), i / 900, 'H' || (i % 300) || '-' || (i / 900 % 10), 'N' || (i % 977),
        'a' || (i % 13), '值', 'narration', 'unknown' FROM n;
INSERT INTO claims (id, task, entry, key, place, quote, claim, ratings, need)
    SELECT 'L' || i, 'T1', 'E' || (i % 900), 'Y' || (i % 7000), '{}', '引', '说', '{}', i % 101 FROM n WHERE i < 20000;
INSERT INTO person_links (id, first, second, verdict, decided_by, basis)
    SELECT 'D' || i, 'H' || (i % 300) || '-1', 'H' || (i % 299) || '-2', 'same', 'model', '' FROM n WHERE i < 5000;
INSERT INTO conflicts (key, rule, sides) SELECT 'X' || i, 'age', '{}' FROM n WHERE i < 5000;
INSERT INTO conflict_verdicts (id, conflict, verdict, reason, step, model)
    SELECT 'W' || i, 'X' || i, 'consistent', '', 's', 'm' FROM n WHERE i < 5000;
INSERT INTO documents (id, kind, channel) SELECT 'O' || i, 'press', 'external' FROM n WHERE i < 50;
INSERT INTO document_versions (id, document, made_by, title, digest, content)
    SELECT 'B' || i, 'O' || (i % 50), 'editor', '题', x'01', '{}' FROM n WHERE i < 2000;
INSERT INTO scores (id, document, version, made_by, method, format, body)
    SELECT 'G' || i, 'O' || (i % 50), 'B' || (i % 2000), 'ai7', 'x', 1, '{}' FROM n WHERE i < 4000;
INSERT INTO asides (id, kind, task, paragraph, range_start, range_end, quote, asked, answer)
    SELECT 'U' || i, 'rewrite', 'T1', 'P' || (i % 12000), 0, 1, '引', '改', '{}' FROM n WHERE i < 5000;
DROP TABLE n;
";

/// 该走哪几个索引，照先后，隔一个空格，和这条查询。索引没有了、换成了别的，都要看得出来。
type Query = (&'static str, &'static str);

/// 一处的：查一件事、一段、一章、一个人、一个任务的，或者没做完的那几件。
const POINT: &[Query] = &[
    // 重启以后收拾现场，每次打开书都要问。
    (
        "tasks_open",
        "SELECT id FROM tasks WHERE state IN ('waiting', 'running')",
    ),
    (
        "attempts_in_flight",
        "SELECT id, send_key, stage, process FROM attempts WHERE stage IN ('registered', 'maybe_sent')",
    ),
    (
        "run_steps_open",
        "SELECT id FROM run_steps WHERE state IN ('ready', 'running', 'held') AND state = 'running'",
    ),
    (
        "recovery_plans_due",
        "SELECT id FROM recovery_plans WHERE state IN ('scheduled', 'triggering') AND continue_at <= 5",
    ),
    // 排下一步：等的都做完了没有，谁在等它。
    (
        "run_steps_open",
        "SELECT id FROM run_steps WHERE state IN ('ready', 'running', 'held') AND state = 'held' AND not_before <= 9",
    ),
    (
        "主键 sqlite_autoindex_run_steps_1",
        "SELECT need.required, step.state FROM step_needs AS need JOIN run_steps AS step ON step.id = need.needs
     WHERE need.step = 'T1/o/s/801'",
    ),
    (
        "step_needs_waiting",
        "SELECT step FROM step_needs WHERE needs = 'T1/o/s/801'",
    ),
    (
        "run_steps_by_state",
        "SELECT state, count(*) FROM run_steps WHERE task = '在做' GROUP BY state",
    ),
    (
        "work_orders_open",
        "SELECT key FROM work_orders WHERE target = 'C1' AND state IN ('waiting', 'running')",
    ),
    // 一个任务的单，照计划的先后。
    (
        "sqlite_autoindex_work_orders_1",
        "SELECT key, state FROM work_orders WHERE task = 'T7' ORDER BY place, key",
    ),
    // 做过没有、能不能发、谁在等回执。
    (
        "artifacts_by_key",
        "SELECT id FROM artifacts WHERE result_key = 'R40' ORDER BY at DESC LIMIT 1",
    ),
    (
        "sqlite_autoindex_attempts_2",
        "SELECT stage, outcome FROM attempts WHERE send_key = 'K7' ORDER BY number DESC LIMIT 1",
    ),
    (
        "repeat_guard_keys_by_result attempts_unknown attempts_resent",
        "SELECT last.id FROM repeat_guard_keys AS same JOIN attempts AS last ON last.send_key = same.key
     WHERE same.result_key = 'R7' AND last.outcome = 'unknown'
         AND NOT EXISTS (SELECT 1 FROM attempts_replaced AS again WHERE again.id = last.id)",
    ),
    (
        "subscriptions_waiting",
        "SELECT step FROM subscriptions WHERE send_key = 'K7' AND delivery = 'waiting'",
    ),
    (
        "subscriptions_by_step",
        "SELECT send_key FROM subscriptions WHERE step = 'T7/o/s/7'",
    ),
    (
        "attempts_by_step",
        "SELECT id FROM attempts WHERE step = 'T7/o/s/7' ORDER BY seq",
    ),
    (
        "recovery_plans_by_task",
        "SELECT resets_at FROM recovery_plans WHERE task = 'T7' ORDER BY at DESC LIMIT 1",
    ),
    // 重启接手时，哪一次外发是探路。
    (
        "sqlite_autoindex_recovery_plans_1 sqlite_autoindex_attempts_1 run_steps_by_state attempts_by_step",
        "SELECT max(probe.seq) FROM recovery_plans AS plan JOIN attempts AS refused ON refused.id = plan.attempt
         JOIN run_steps AS step ON step.task = plan.task
         JOIN attempts AS probe ON probe.step = step.id AND probe.seq > refused.seq AND probe.process = plan.process
     WHERE plan.id = 'N7'",
    ),
    (
        "checkpoints_latest",
        "SELECT body FROM checkpoints WHERE task = 'T7' AND order_key = 'o' AND kind = 'plan' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "usage_journal_by_task",
        "SELECT sum(output) FROM usage_journal WHERE task = 'T7'",
    ),
    // 一章里的发现、一条发现的来龙去脉。
    (
        "findings_by_chapter",
        "SELECT id FROM findings WHERE chapter = 'C7' AND fate = 'open'",
    ),
    (
        "findings_by_task",
        "SELECT id FROM findings WHERE task = 'T7' AND fate = 'dropped'",
    ),
    (
        "finding_fates_latest",
        "SELECT fate, reason FROM finding_fates WHERE finding = 'F7' ORDER BY at, seq",
    ),
    (
        "finding_checks_latest",
        "SELECT verdict FROM finding_checks WHERE finding = 'F7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "主键",
        "SELECT input, digest FROM result_inputs WHERE result = 'F7' AND weight = 'decisive'",
    ),
    // 这一段、这条规则变了，哪些结论受影响。
    (
        "result_inputs_used",
        "SELECT result, result_kind FROM result_inputs WHERE input_kind = 'paragraph' AND input = 'P7' AND weight = 'decisive'",
    ),
    (
        "主键",
        "SELECT fate FROM standings WHERE result = 'F7'",
    ),
    (
        "standings_to_redo",
        "SELECT result FROM standings WHERE result_kind = 'finding' AND fate = 'redo' AND fate <> 'keep' LIMIT 20",
    ),
    (
        "coverage_by_chapter",
        "SELECT stage, unit_kind, state, count(*) FROM coverage WHERE chapter = 'C7' GROUP BY stage, unit_kind, state",
    ),
    // 一个任务留下的缺口，用过某个包的任务查过哪里。
    (
        "coverage_by_task",
        "SELECT stage, unit FROM coverage WHERE task = '在做' AND state = 'refused'",
    ),
    (
        "task_events_in_order",
        "SELECT max(at) FROM task_events WHERE task = 'T7'",
    ),
    (
        "change_reports_latest",
        "SELECT body FROM change_reports WHERE version = 'V7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "主键",
        "SELECT state FROM coverage WHERE stage = 'read' AND unit_kind = 'paragraph' AND unit = 'P7'",
    ),
    (
        "主键",
        "SELECT seal FROM checks WHERE digest = x'01' AND version = 'V'",
    ),
    // 一章现在用哪一条、一个人的事实、按组对账。
    (
        "archive_entries_latest",
        "SELECT id, body FROM archive_entries WHERE kind = 'chapter' AND chapter = 'C7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "主键",
        "SELECT attribute, value FROM facts WHERE entry = 'E7'",
    ),
    (
        "facts_by_person",
        "SELECT value, entry FROM facts WHERE person = 'H7-1' AND attribute = 'a3'",
    ),
    (
        "facts_by_subject",
        "SELECT entry FROM facts WHERE subject = 'N7' AND attribute = 'a3'",
    ),
    (
        "archive_people_by_person",
        "SELECT entry FROM archive_people WHERE person = 'H7-1'",
    ),
    (
        "person_links_first person_links_second",
        "SELECT verdict FROM person_links WHERE first = 'H7-1' OR second = 'H7-1'",
    ),
    (
        "conflict_verdicts_latest",
        "SELECT verdict FROM conflict_verdicts WHERE conflict = 'X7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "claims_by_entry",
        "SELECT claim FROM claims WHERE entry = 'E7'",
    ),
    (
        "claims_by_key",
        "SELECT id FROM claims WHERE key = 'Y7'",
    ),
    (
        "claims_by_need",
        "SELECT id FROM claims ORDER BY need DESC LIMIT 20",
    ),
    // 文档现在的一版、这一版的分，这一段上改过什么。
    (
        "document_versions_latest",
        "SELECT id, title FROM document_versions WHERE document = 'O7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "scores_latest",
        "SELECT body FROM scores WHERE version = 'B7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "asides_by_place",
        "SELECT id FROM asides WHERE paragraph = 'P7' AND discarded_at IS NULL ORDER BY at",
    ),
    (
        "asides_in_order",
        "SELECT id FROM asides WHERE discarded_at IS NULL ORDER BY at DESC, id DESC LIMIT 20",
    ),
];

/// 整本书的一览：数得完整就要走到头，但只走索引，不读每一行的正文。
const WHOLE: &[Query] = &[
    (
        "coverage_by_chapter",
        "SELECT chapter, stage, unit_kind, state, count(*) FROM coverage GROUP BY chapter, stage, unit_kind, state",
    ),
    (
        "findings_by_fate",
        "SELECT fate, category, count(*) FROM findings GROUP BY fate, category",
    ),
];

/// 本社库的：任务页、启动时该打开哪几本、撤回时找谁用过。
const IN_LIBRARY: &[Query] = &[
    (
        "task_list_by_page",
        "SELECT task, title FROM task_list WHERE page = 'running' ORDER BY changed_at DESC, task DESC LIMIT 50",
    ),
    (
        "task_list_by_page",
        "SELECT page, count(*) FROM task_list WHERE page = 'needs_editor'",
    ),
    (
        "task_list_by_book",
        "SELECT task FROM task_list WHERE book = 'B7' AND page = 'finished' ORDER BY changed_at DESC, task DESC LIMIT 50",
    ),
    (
        "task_list_by_book",
        "SELECT page, count(*) FROM task_list WHERE book = 'B7' GROUP BY page",
    ),
    (
        "task_list_to_continue",
        "SELECT book FROM task_list WHERE continue_at IS NOT NULL AND continue_at <= 9",
    ),
    (
        "repair_queue_waiting",
        "SELECT revocation FROM repair_queue WHERE book = 'B7' AND state = 'waiting'",
    ),
    (
        "revocations_open",
        "SELECT id, step FROM revocations WHERE finished_at IS NULL",
    ),
    (
        "revocations_of",
        "SELECT seq FROM revocations WHERE kind = 'recipe' AND target = '配'",
    ),
    (
        "bundle_skills_used",
        "SELECT bundle FROM bundle_skills WHERE version = '一'",
    ),
    (
        "bundle_recipes_used",
        "SELECT bundle FROM bundle_recipes WHERE version = '一'",
    ),
    (
        "bundle_versions_by_purpose",
        "SELECT bundle FROM bundle_versions WHERE purpose = 'full_review' ORDER BY at DESC LIMIT 20",
    ),
    (
        "sqlite_autoindex_switch_events_2",
        "SELECT from_bundle FROM switch_events WHERE purpose = 'full_review' ORDER BY epoch DESC LIMIT 1",
    ),
    (
        "sqlite_autoindex_skill_versions_2",
        "SELECT max(number) FROM skill_versions WHERE skill = '技'",
    ),
    (
        "experience_events_by_kind",
        "SELECT body FROM experience_events WHERE kind = 'decided' ORDER BY seq DESC LIMIT 20",
    ),
    (
        "experience_events_revoked",
        "SELECT id FROM experience_events WHERE revokes = '经'",
    ),
    (
        "snapshot_members_used",
        "SELECT snapshot FROM snapshot_members WHERE event = '经'",
    ),
];

/// 查询计划里每一步怎么走。
fn plan(connection: &Connection, sql: &str) -> Vec<String> {
    connection
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .unwrap_or_else(|error| panic!("{error}\n{sql}"))
        .query_map([], |row| row.get(3))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// 从头翻的一步：只有翻一条部分索引，或者按索引的先后取头几条，才不算翻整张表。
fn whole_table(connection: &Connection, sql: &str, step: &str) -> bool {
    let Some(rest) = step.strip_prefix("SCAN ") else {
        return false;
    };
    let Some((_, index)) = rest.split_once(" INDEX ") else {
        return true;
    };
    let partial: bool = connection
        .query_row(
            "SELECT sql LIKE '% WHERE %' FROM sqlite_schema WHERE name = ?1",
            [index],
            |row| row.get(0),
        )
        .unwrap();
    !partial && !sql.contains(" LIMIT ")
}

/// 走完一条查询用了多少步，照数据库自己数的。
fn effort(connection: &Connection, sql: &str) -> i32 {
    let mut query = connection.prepare(sql).unwrap();
    let mut rows = query.query([]).unwrap();
    while rows.next().unwrap().is_some() {}
    drop(rows);
    query.get_status(StatementStatus::VmStep)
}

/// 计划里走的索引，照先后。没有走索引的，写那一步的原话。
fn indexes(plan: &[String]) -> String {
    plan.iter()
        .filter(|step| step.starts_with("SCAN ") || step.starts_with("SEARCH "))
        .map(|step| match step.split_once(" INDEX ") {
            Some((_, index)) => index.split(' ').next().unwrap(),
            None if step.contains(" USING PRIMARY KEY ") => "主键",
            None => step,
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// 每条查询走的都是写着的那几个索引。
fn use_their_indexes(connection: &Connection, queries: &[Query]) {
    let wrong: Vec<_> = queries
        .iter()
        .map(|(expected, sql)| (indexes(&plan(connection, sql)), expected, sql))
        .filter(|(used, expected, _)| used != *expected)
        .map(|(used, expected, sql)| format!("走的是 {used}\n该走 {expected}\n{sql}"))
        .collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n\n"));
}

#[test]
fn a_big_book_is_read_by_its_indexes() {
    let book = open(&BOOK);
    book.execute_batch(&format!("BEGIN; {BIG_BOOK} COMMIT;"))
        .unwrap();
    for (table, rows) in [
        ("facts", 100_000),
        ("findings", 50_000),
        ("attempts", 20_000),
    ] {
        let found: i64 = book
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(found, rows, "{table}");
    }
    use_their_indexes(&book, POINT);
    use_their_indexes(&book, WHOLE);
    for (_, sql) in POINT {
        for step in plan(&book, sql) {
            assert!(!whole_table(&book, sql, &step), "{step}\n{sql}");
            // 只要最晚的一条，索引的先后就是要的先后，不用先取一堆再排。
            let one = sql.contains("LIMIT 1") && !sql.contains("LIMIT 1 ");
            assert!(!(one && step.contains("TEMP B-TREE")), "{step}\n{sql}");
        }
        let steps = effort(&book, sql);
        assert!(steps < 10_000, "走了 {steps} 步\n{sql}");
    }
    let steps = effort(&book, REGISTER);
    assert!(steps < 10_000, "登记一次走了 {steps} 步");
    for (_, sql) in WHOLE {
        for step in plan(&book, sql) {
            assert!(step.contains("COVERING INDEX"), "{step}\n{sql}");
        }
    }
}

#[test]
fn the_library_is_read_by_its_indexes() {
    let library = open(&LIBRARY);
    use_their_indexes(&library, IN_LIBRARY);
    for (_, sql) in IN_LIBRARY {
        for step in plan(&library, sql) {
            assert!(!whole_table(&library, sql, &step), "{step}\n{sql}");
        }
    }
}

/// 登记一次外发，写明替哪一次重发。
const REGISTER: &str =
    "INSERT INTO attempts (id, send_key, number, resends, step, process, stage, route, sent)
     VALUES ('新', 'K7', 2, 'S7', 'T7/o/s/7', 'P', 'registered', '{}', '[]')";

/// 登记以前要查的都在触发器里，每发一次查一遍：也都走索引。
#[test]
fn registering_a_send_is_checked_by_indexes() {
    let book = open(&BOOK);
    book.set_db_config(DbConfig::SQLITE_DBCONFIG_TRIGGER_EQP, true)
        .unwrap();
    let plan = plan(&book, REGISTER);
    // 最前面的是外键的，没有欠着的外键时不走。
    let triggers = plan.iter().position(|step| step.starts_with("-- TRIGGER"));
    let expected = [
        // 这个键在路上没有。
        "attempts_in_flight",
        // 同一件事发过没有，发过的替掉了没有。
        "sqlite_autoindex_repeat_guard_keys_1 repeat_guard_keys_by_result sqlite_autoindex_attempts_2",
        "attempts_resent",
        // 替的那一次在不在、是不是同一件事、替掉了没有。
        "sqlite_autoindex_attempts_1 attempts_resent sqlite_autoindex_repeat_guard_keys_1",
        "sqlite_autoindex_repeat_guard_keys_1",
        // 号用过没有。
        "sqlite_autoindex_attempts_1 sqlite_autoindex_attempts_2",
    ];
    assert_eq!(indexes(&plan[triggers.unwrap()..]), expected.join(" "));
}
