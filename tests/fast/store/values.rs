//! 第三阶段的表里固定的几种取值，全在这一处。协议那边加了一种，这里跟着加。
//!
//! 表里写了 CHECK 的，取值和这里的一个不多一个不少，别的写不进去；没有写 CHECK 的可以随做随加，
//! 加一种不用改表。两样都要逐个写进表、原样读得回来。
//!
//! 任务、文档、发现各有哪几类，查过的是哪个阶段，为什么停下，由协议定，定了以后写到这里来对。

use std::collections::BTreeSet;

use ai7_model::send::{Answer, Outcome, Refusal, Stage, Text, UnknownReason};
use ai7_protocol::work::{order::WorkKind, terms::Artifact, terms::Operator};
use ai7_store::migrate::{BOOK, LIBRARY};
use rusqlite::Connection;
use serde_json::{Value, json};

use super::{
    rows,
    tables::{before_stage_three, open},
};

/// 一列能写哪几种。`with` 是换成这一种时别的列要跟着怎么变，`all` 里没有它也写得进的不用给。
struct Values {
    table: &'static str,
    column: &'static str,
    all: &'static [&'static str],
    with: fn(&str) -> &'static str,
}

const fn values(table: &'static str, column: &'static str, all: &'static [&'static str]) -> Values {
    Values {
        table,
        column,
        all,
        with: |_| "",
    }
}

const fn along(
    table: &'static str,
    column: &'static str,
    all: &'static [&'static str],
    with: fn(&str) -> &'static str,
) -> Values {
    Values {
        table,
        column,
        all,
        with,
    }
}

const TASK_STATES: &[&str] = &[
    "waiting",
    "running",
    "done",
    "done_with_gaps",
    "interrupted",
    "cancelled",
    "failed",
];
const PAGES: &[&str] = &["running", "needs_editor", "finished"];

fn page(state: &str) -> &'static str {
    match state {
        "waiting" | "running" => ", page = 'running'",
        _ => ", page = 'needs_editor'",
    }
}

fn state(page: &str) -> &'static str {
    match page {
        "running" => ", state = 'waiting'",
        _ => ", state = 'interrupted'",
    }
}

/// 书库的。工单的种类、算子、材料的种类照协议，见 [`what_the_protocol_names_is_written_the_same_way`]。
const IN_BOOK: &[Values] = &[
    along("tasks", "state", TASK_STATES, page),
    along("tasks", "page", PAGES, state),
    // 状态变了、编辑提的要求、重排过计划、提醒过停滞。
    values(
        "task_events",
        "kind",
        &["state", "asked", "replanned", "stalled"],
    ),
    // 深读接力带到下一窗的，总管换场带到下一场的。
    values("checkpoints", "kind", &["relay", "plan"]),
    along("work_orders", "state", TASK_STATES, |_| ", receipt = '{}'"),
    along(
        "run_steps",
        "state",
        &[
            "blocked",
            "ready",
            "running",
            "held",
            "done",
            "unknown",
            "parked",
            "cancelled",
        ],
        |state| match state {
            "held" => ", not_before = 1",
            _ => ", not_before = NULL",
        },
    ),
    along(
        "attempts",
        "stage",
        &["registered", "cancelled", "maybe_sent", "received"],
        |stage| match stage {
            "received" => ", outcome = 'unknown', receipt = '{}'",
            _ => ", outcome = NULL, receipt = NULL",
        },
    ),
    along(
        "attempts",
        "outcome",
        &[
            "completed",
            "rate_limited",
            "balance_exhausted",
            "window_exhausted",
            "context_too_long",
            "truncated",
            "unknown",
        ],
        |_| ", stage = 'received', receipt = '{}'",
    ),
    values(
        "subscriptions",
        "delivery",
        &["waiting", "received", "withdrawn"],
    ),
    along(
        "recovery_plans",
        "state",
        &["scheduled", "cancelled", "triggering", "done", "stopped"],
        |state| match state {
            "triggering" => ", process = '进程', why = NULL",
            "stopped" => ", process = NULL, why = 'overdue'",
            _ => ", process = NULL, why = NULL",
        },
    ),
    // 时段、周、按模型的周、月。
    values(
        "recovery_plans",
        "window",
        &["session", "weekly", "weekly_by_model", "monthly"],
    ),
    // 真发出去的、复用了以前结果没有发的、被防重拦下的。
    values("usage_journal", "kind", &["sent", "reused", "blocked"]),
    values(
        "usage_journal",
        "ended",
        &["completed", "refused", "unknown"],
    ),
    values(
        "result_inputs",
        "result_kind",
        &["artifact", "finding", "archive", "document", "conflict"],
    ),
    along(
        "result_inputs",
        "input_kind",
        &[
            "paragraph",
            "rule",
            "exemption",
            "standard",
            "fact",
            "result",
            "chapter_list",
            "person",
            "word",
            "not_found",
        ],
        |kind| match kind {
            "not_found" => ", digest = NULL",
            _ => ", digest = x'01'",
        },
    ),
    values(
        "checks",
        "seal",
        &[
            "quote_verified",
            "seam_checked",
            "fact_scanned",
            "spoiler_scanned",
            "scored",
            "ranked",
        ],
    ),
    values("standings", "fate", &["keep", "update", "redo"]),
    values(
        "coverage",
        "unit_kind",
        &["paragraph", "chapter", "volume", "manuscript"],
    ),
    values(
        "coverage",
        "state",
        &[
            "checked", "skipped", "low", "refused", "unknown", "unplaced", "changed", "updated",
            "kept", "carried",
        ],
    ),
    values("findings", "sure", &["certain", "likely", "doubt"]),
    // 审阅标准的三档。
    values(
        "findings",
        "standard",
        &["original", "light", "contemporary"],
    ),
    values("finding_checks", "verdict", &["change", "keep", "unsure"]),
    along(
        "finding_fates",
        "fate",
        &[
            "landed",
            "merged",
            "dropped",
            "listed",
            "collate",
            "withdrawn",
        ],
        |_| ", went = '哪里', reason = '为什么'",
    ),
    // 只有改稿才手改得了。
    along("asides", "kind", &["rewrite", "ask"], |_| ", edited = NULL"),
    along(
        "archive_entries",
        "kind",
        &["chapter", "notes", "book"],
        |kind| match kind {
            "book" => ", chapter = NULL",
            _ => ", chapter = '章'",
        },
    ),
    values(
        "facts",
        "attribute",
        &[
            "age",
            "birth",
            "role",
            "kinship",
            "address",
            "whereabouts",
            "alive",
            "health",
            "possession",
            "appearance",
            "origin",
            "knowledge",
            "other",
        ],
    ),
    values(
        "facts",
        "layer",
        &["narration", "dialogue", "memory", "dream", "unknown"],
    ),
    values("facts", "age_basis", &["full", "nominal", "unknown"]),
    values("person_links", "verdict", &["same", "different", "unsure"]),
    values(
        "person_links",
        "decided_by",
        &["program", "model", "editor"],
    ),
    values(
        "conflict_verdicts",
        "verdict",
        &["contradiction", "consistent", "misrecorded", "undecided"],
    ),
    values(
        "document_versions",
        "made_by",
        &["model", "editor", "import", "update", "merge"],
    ),
    values("scores", "made_by", &["program", "editor", "import"]),
];

/// 本社库的。
const IN_LIBRARY: &[Values] = &[
    along("task_list", "state", TASK_STATES, page),
    along("task_list", "page", PAGES, state),
    values(
        "revocations",
        "kind",
        &["recipe", "skill", "experience", "source", "grant"],
    ),
    values(
        "revocations",
        "stage",
        &[
            "noted", "closed", "stopped", "surveyed", "repaired", "finished",
        ],
    ),
    values("repair_queue", "state", &["waiting", "done"]),
    // 处置、手改、改分、定稿差异、捞回、返稿采纳，和撤回其中一条。
    values(
        "experience_events",
        "kind",
        &[
            "decided",
            "rewritten",
            "rescored",
            "final_diff",
            "recovered",
            "returned",
            "revoked",
        ],
    ),
];

/// 装了每张表几行的两种库。触发器拿掉：这里只看列收不收，改不改得动在 `tables.rs`。
fn filled() -> [(Connection, &'static [Values]); 2] {
    let (book, library) = (open(&BOOK), open(&LIBRARY));
    book.execute_batch(&rows::book(0, "自拟")).unwrap();
    library
        .execute_batch(&format!(
            "{} INSERT INTO books (id, manuscript, title, state) VALUES ('书', '稿', '自拟', 'ready'); {}",
            rows::library("自拟"),
            rows::listed(0, "书", "自拟")
        ))
        .unwrap();
    [(book, IN_BOOK), (library, IN_LIBRARY)].map(|(connection, all)| {
        let triggers: Vec<String> = connection
            .prepare("SELECT 'DROP TRIGGER ' || name FROM sqlite_schema WHERE type = 'trigger'")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        connection.execute_batch(&triggers.join(";")).unwrap();
        (connection, all)
    })
}

/// 把这张表的第一行改成 `value`，返回读回来的。
fn write(connection: &Connection, one: &Values, value: &str) -> rusqlite::Result<String> {
    let Values { table, column, .. } = one;
    // 有的表没有 rowid，按主键的第一列找第一行。
    let key: String = connection.query_row(
        "SELECT name FROM pragma_table_info(?1) ORDER BY pk = 0, pk LIMIT 1",
        [table],
        |row| row.get(0),
    )?;
    let first = format!("{key} = (SELECT min({key}) FROM {table})");
    connection.execute(
        &format!(
            "UPDATE {table} SET {column} = ?1{} WHERE {first}",
            (one.with)(value)
        ),
        [value],
    )?;
    connection.query_row(
        &format!("SELECT {column} FROM {table} WHERE {first}"),
        [],
        |row| row.get(0),
    )
}

#[test]
fn every_value_goes_in_and_comes_back() {
    for (connection, lists) in filled() {
        for one in lists {
            for value in one.all {
                let found = write(&connection, one, value).unwrap_or_else(|error| {
                    panic!("{}.{} {value}：{error}", one.table, one.column)
                });
                assert_eq!(found, *value, "{}.{}", one.table, one.column);
            }
        }
    }
}

/// 建表语句里写着的取值：`某列 IN ('一', '二')`。
fn checked(connection: &Connection) -> Vec<(String, String, BTreeSet<String>)> {
    let tables: Vec<(String, String)> = connection
        .prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table'")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut found = Vec::new();
    for (table, sql) in tables {
        // 一列自己的 CHECK 写成 `CHECK (列 IN (…))`，几列一起约束的不算。
        for (at, _) in sql.match_indices("CHECK (") {
            let rest = &sql[at + "CHECK (".len()..];
            let Some((column, rest)) = rest.split_once(" IN") else {
                continue;
            };
            let Some(inside) = rest.trim_start().strip_prefix('(') else {
                continue;
            };
            let (inside, after) = inside.split_once(')').unwrap();
            let column_only = column.chars().all(|c| c.is_ascii_lowercase() || c == '_');
            if column_only && inside.contains('\'') && after.starts_with(')') {
                let all = inside.split('\'').skip(1).step_by(2).map(str::to_owned);
                found.push((table.clone(), column.to_owned(), all.collect()));
            }
        }
    }
    found
}

#[test]
fn the_tables_take_exactly_these_values() {
    for ((connection, lists), format) in filled().into_iter().zip([&BOOK, &LIBRARY]) {
        // 第三阶段以前就有的不归这里管。
        let earlier = checked(&open(&before_stage_three(format)));
        let closed = checked(&connection);
        assert!(closed.len() > earlier.len(), "建表语句的写法变了，认不出来");
        for (table, column, in_table) in &closed {
            if earlier
                .iter()
                .any(|one| (&one.0, &one.1) == (table, column))
            {
                continue;
            }
            let one = lists
                .iter()
                .find(|one| one.table == table && one.column == column)
                .unwrap_or_else(|| panic!("{table}.{column} 的取值没有列在这里"));
            let here: BTreeSet<String> = one.all.iter().map(|&value| value.to_owned()).collect();
            assert_eq!(&here, in_table, "{table}.{column}");
            assert!(
                write(&connection, one, "没有这一种").is_err(),
                "{table}.{column} 收下了不认得的"
            );
        }
    }
}

fn name(written: Value) -> String {
    written.as_str().unwrap().to_owned()
}

/// 协议里已经定了的几样，照协议的写法逐个写进去、读回来。
#[test]
fn what_the_protocol_names_is_written_the_same_way() {
    let [(book, lists), _] = filled();
    let from_protocol: [(&'static str, &'static str, Vec<String>); 4] = [
        (
            "work_orders",
            "kind",
            WorkKind::ALL.map(|one| name(json!(one))).to_vec(),
        ),
        (
            "findings",
            "work",
            WorkKind::ALL.map(|one| name(json!(one))).to_vec(),
        ),
        (
            "run_steps",
            "op",
            Operator::ALL.map(|one| name(json!(one))).to_vec(),
        ),
        (
            "artifacts",
            "kind",
            Artifact::ALL.map(|one| name(json!(one))).to_vec(),
        ),
    ];
    for (table, column, all) in from_protocol {
        let one = values(table, column, &[]);
        for value in all {
            assert_eq!(
                write(&book, &one, &value).unwrap(),
                value,
                "{table}.{column}"
            );
        }
    }

    // 发送记录：三步和回执的种类，就是 `ai7-model` 存下来的写法。
    let answer = || Answer {
        text: Text("自拟".to_owned()),
        model: None,
    };
    let refused = [
        Refusal::RateLimited { wait_seconds: None },
        Refusal::BalanceExhausted,
        Refusal::WindowExhausted { resets_at: None },
        Refusal::ContextTooLong,
        Refusal::Truncated { partial: answer() },
        Refusal::Unknown {
            reason: UnknownReason::NoEnding,
        },
    ];
    let outcomes: BTreeSet<String> = refused
        .into_iter()
        .map(Outcome::Refused)
        .chain([Outcome::Completed(answer())])
        .map(|outcome| {
            let written = json!(outcome);
            name(written.get("class").unwrap_or(&written["kind"]).clone())
        })
        .collect();
    let stages: BTreeSet<String> = [
        Stage::Registered,
        Stage::Cancelled,
        Stage::MaybeSent,
        Stage::Received(Outcome::Completed(answer())),
    ]
    .map(|stage| name(json!(stage)["stage"].clone()))
    .into();
    for (column, named) in [("outcome", outcomes), ("stage", stages)] {
        let one = lists
            .iter()
            .find(|one| (one.table, one.column) == ("attempts", column));
        let here: BTreeSet<String> = one.unwrap().all.iter().map(|&v| v.to_owned()).collect();
        assert_eq!(here, named, "attempts.{column}");
    }
}
