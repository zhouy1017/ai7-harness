//! 表里固定的几种取值，全在这一处。协议定的照协议，一种一种写进表、原样读回来：协议多了一种、
//! 多了一样固定取值，这里没有跟上就变红。
//!
//! 表里写了 CHECK 的，收的和这里的一个不多一个不少；没有写 CHECK 的可以随做随加，加一种不用改表。
//! 哪一样落在哪张表哪一列，不落在表里的是为什么，看 [`FROM_PROTOCOL`]。

use std::collections::{BTreeMap, BTreeSet};

use ai7_model::send::{Answer, Outcome, Refusal, Stage, Text, UnknownReason};
use ai7_protocol::{
    fixed,
    ops::asides::EditedRewrite,
    work::{
        order::GapWhy,
        status::{PlanStopped, UnknownWhy},
    },
};
use ai7_store::migrate::{BOOK, Format, LIBRARY};
use rusqlite::Connection;
use serde_json::{Value, json};

use super::{
    rows,
    tables::{before_stage_three, open},
};

/// 一列，和一种取值在里面怎么写。
#[derive(Clone, Copy)]
struct Column {
    table: &'static str,
    name: &'static str,
    form: Form,
    /// 换成这一种时，同一行别的列要跟着怎么变。
    along: fn(&str) -> &'static str,
}

#[derive(Clone, Copy, PartialEq)]
enum Form {
    /// 就是这个名字。
    Name,
    /// 协议里那个类型的 JSON。
    Json,
    /// 在这一列的 JSON 里，在这个位置。
    Inside(&'static str),
}

/// 协议里的一样固定取值落在哪里。
enum Lands {
    In(&'static [Column]),
    /// 每一种是这张表的一列。
    Columns(&'static str),
    /// 没有自己的列，为什么。
    Nowhere(&'static str),
}
use Form::{Inside, Json, Name};
use Lands::{Columns, In, Nowhere};

const fn at(table: &'static str, name: &'static str, form: Form) -> Column {
    Column {
        table,
        name,
        form,
        along: |_| "",
    }
}

const fn along(
    table: &'static str,
    name: &'static str,
    form: Form,
    along: fn(&str) -> &'static str,
) -> Column {
    Column {
        table,
        name,
        form,
        along,
    }
}

fn page_of(state: &str) -> &'static str {
    match state {
        "waiting" | "running" => "page = 'running'",
        _ => "page = 'needs_editor'",
    }
}

fn state_of(page: &str) -> &'static str {
    match page {
        "running" => "state = 'waiting'",
        _ => "state = 'interrupted'",
    }
}

fn revealed_of(verdict: &str) -> &'static str {
    match verdict {
        "same_from" => "revealed = '{}'",
        _ => "revealed = NULL",
    }
}

fn series_of(layer: &str) -> &'static str {
    match layer {
        "series" => "series = '书系'",
        _ => "series = NULL",
    }
}

/// 协议的每一样固定取值。算得出来的不存。
const FROM_PROTOCOL: &[(&str, Lands)] = &[
    ("Operator", In(&[at("run_steps", "op", Name)])),
    ("Mount", Nowhere("由工作类别定，见 WorkKind::mount")),
    ("Artifact", In(&[at("artifacts", "kind", Name)])),
    ("Tag", In(&[at("artifacts", "tags", Inside("$[0]"))])),
    ("Channel", In(&[at("documents", "channel", Name)])),
    ("Seal", In(&[at("checks", "seal", Name)])),
    (
        "DocumentKind",
        In(&[at("documents", "kind", Name), at("exemplars", "kind", Name)]),
    ),
    ("Select", Nowhere("在工单全文里：work_orders.body")),
    ("SampleBy", Nowhere("在工单全文里：work_orders.body")),
    ("When", Nowhere("在工单全文里：work_orders.body")),
    (
        "WorkKind",
        In(&[
            at("work_orders", "kind", Name),
            at("findings", "work", Name),
            at("usage_journal", "work", Name),
        ]),
    ),
    ("Need", In(&[at("tasks", "frozen", Inside("$.missing[0]"))])),
    ("Level", In(&[at("findings", "standard", Name)])),
    (
        "SetBy",
        Nowhere(
            "在简报、文档和打分的全文里：briefs.content、document_versions.content、scores.body",
        ),
    ),
    (
        "TaskState",
        In(&[
            along("tasks", "state", Name, page_of),
            along("work_orders", "state", Name, |_| "receipt = '{}'"),
            along("task_list", "state", Name, page_of),
        ]),
    ),
    (
        "StepState",
        In(&[along("run_steps", "state", Name, |state| match state {
            "held" => "not_before = 1",
            _ => "not_before = NULL",
        })]),
    ),
    (
        "AttemptStage",
        In(&[along("attempts", "stage", Name, |stage| match stage {
            "received" => "outcome = 'completed', why = NULL, receipt = '{}'",
            _ => "outcome = NULL, why = NULL, receipt = NULL",
        })]),
    ),
    ("Delivery", In(&[at("subscriptions", "delivery", Name)])),
    (
        "SendOutcome",
        In(&[
            along("attempts", "outcome", Name, |outcome| match outcome {
                "unknown" => "stage = 'received', receipt = '{}', why = '\"no_ending\"'",
                _ => "stage = 'received', receipt = '{}', why = NULL",
            }),
            at("usage_journal", "outcome", Name),
        ]),
    ),
    (
        "UnknownWhy",
        In(&[along(
            "attempts",
            "why",
            Json,
            |_| "stage = 'received', outcome = 'unknown', receipt = '{}'",
        )]),
    ),
    ("Refusal", Nowhere("在 GapWhy 里，跟着各处的 why")),
    ("Incomplete", Nowhere("收到以后怎么补，照回执当场判，不存")),
    (
        "HoldWhy",
        Nowhere("线路为什么先不发，照断路器的计数和额度现算"),
    ),
    ("Pause", Nowhere("由 GapWhy 归类，见 GapWhy::pause")),
    (
        "PlanState",
        In(&[
            along("recovery_plans", "state", Name, |state| match state {
                "triggering" => "process = '进程', why = NULL",
                "stopped" => "process = NULL, why = '\"too_late\"'",
                _ => "process = NULL, why = NULL",
            }),
            along(
                "task_list",
                "detail",
                Inside("$.plan.state"),
                |state| match state {
                    "scheduled" | "triggering" => "continue_at = 1060",
                    _ => "continue_at = NULL",
                },
            ),
        ]),
    ),
    (
        "PlanStopped",
        In(&[
            along(
                "recovery_plans",
                "why",
                Json,
                |_| "state = 'stopped', process = NULL",
            ),
            at("task_list", "detail", Inside("$.plan.why")),
        ]),
    ),
    (
        "QuotaWindow",
        In(&[
            at("recovery_plans", "window", Name),
            at("task_list", "detail", Inside("$.plan.window")),
        ]),
    ),
    (
        "Denial",
        Nowhere("没有放行就没有发，要告诉编辑的写成 GapWhy"),
    ),
    (
        "ReplanWhy",
        In(&[at("task_events", "detail", Inside("$.why"))]),
    ),
    ("RollbackStep", In(&[at("revocations", "step", Name)])),
    (
        "InputKind",
        In(&[along(
            "result_inputs",
            "input_kind",
            Name,
            |kind| match kind {
                "not_found" => "digest = NULL",
                _ => "digest = x'01'",
            },
        )]),
    ),
    (
        "ResultKind",
        In(&[
            at("result_inputs", "result_kind", Name),
            at("standings", "result_kind", Name),
        ]),
    ),
    ("Weight", In(&[at("result_inputs", "weight", Name)])),
    (
        "Attribute",
        In(&[
            at("facts", "attribute", Name),
            at("series_facts", "attribute", Name),
        ]),
    ),
    ("Layer", In(&[at("facts", "layer", Name)])),
    ("AgeBasis", In(&[at("facts", "age_basis", Name)])),
    (
        "Verdict",
        In(&[
            along("person_links", "verdict", Name, revealed_of),
            along("series_links", "verdict", Name, revealed_of),
        ]),
    ),
    (
        "DecidedBy",
        In(&[
            at("person_links", "decided_by", Name),
            at("series_links", "decided_by", Name),
        ]),
    ),
    (
        "ModelTier",
        In(&[at("tasks", "routes", Inside("$[0].tier"))]),
    ),
    (
        "TaskKind",
        In(&[at("tasks", "kind", Name), at("task_list", "kind", Name)]),
    ),
    (
        "TaskGroup",
        In(&[
            along("tasks", "page", Name, state_of),
            along("task_list", "page", Name, state_of),
        ]),
    ),
    ("TaskAction", Nowhere("照任务、计划和线路现算")),
    (
        "ContentKind",
        In(&[at("attempts", "sent", Inside("$[0].kind"))]),
    ),
    ("UsageKind", Columns("usage_journal")),
    (
        "FindingView",
        Nowhere("照 findings 的 mechanical、loose、chapter、fate 现算"),
    ),
    (
        "FindingCategory",
        In(&[
            at("findings", "category", Name),
            at("habits", "category", Name),
        ]),
    ),
    ("Sureness", In(&[at("findings", "sureness", Name)])),
    (
        "FindingFate",
        In(&[
            at("findings", "fate", Name),
            // 刚找到的没有去向，不写这一行；写了也认得。
            along(
                "finding_fates",
                "fate",
                Name,
                |_| "went = '哪里', reason = '为什么'",
            ),
        ]),
    ),
    (
        "FindingOrigin",
        Nowhere("findings.model 空着的就是本地规则"),
    ),
    ("Recheck", In(&[at("finding_checks", "verdict", Name)])),
    ("Standing", In(&[at("standings", "fate", Name)])),
    ("CoverageStage", In(&[at("coverage", "stage", Name)])),
    ("CoverageUnit", In(&[at("coverage", "unit_kind", Name)])),
    ("CoverageState", In(&[at("coverage", "state", Name)])),
    ("WholeBook", Nowhere("照 coverage 里整本的那几行现算")),
    ("GapNext", Nowhere("照缺口的种类和线路现算")),
    (
        "Reread",
        In(&[at("tasks", "frozen", Inside("$.request.reread"))]),
    ),
    ("DocumentGroup", Nowhere("由文档的种类定")),
    (
        "DocumentSource",
        In(&[
            at("document_versions", "made_by", Name),
            at("scores", "made_by", Name),
        ]),
    ),
    (
        "DocumentStanding",
        Nowhere("照 result_inputs 和现在的稿件现算"),
    ),
    ("AffectedWhy", Nowhere("照 result_inputs 和现在的稿件现算")),
    ("Grade", In(&[at("scores", "body", Inside("$.grade"))])),
    (
        "RiskLevel",
        In(&[at("scores", "body", Inside("$.risks[0].level"))]),
    ),
    (
        "Conclusion",
        In(&[at("scores", "body", Inside("$.conclusion"))]),
    ),
    ("ExportFormat", Nowhere("导出文档不改版本，不留账")),
    (
        "AsideKind",
        In(&[along(
            "asides",
            "kind",
            Name,
            |_| "edited = NULL, edits = 0",
        )]),
    ),
    (
        "Track",
        In(&[at("attempts", "route", Inside("$.route.track"))]),
    ),
    ("Billing", Nowhere("在随软件带的服务商档案里")),
    ("ConnectionItem", Nowhere("测试连接的结果当场给，不存")),
    ("ConnectionProblem", Nowhere("测试连接的结果当场给，不存")),
    ("Area", In(&[at("partition_versions", "area", Name)])),
    ("RuleKind", In(&[at("rules", "kind", Name)])),
    ("RuleCondition", In(&[at("rules", "applies_when", Name)])),
    (
        "GapWhy",
        In(&[
            at("tasks", "why", Json),
            at("work_orders", "why", Json),
            at("run_steps", "why", Json),
            at("coverage", "why", Json),
            at("task_list", "why", Json),
        ]),
    ),
    ("ClientName", In(&[at("login_slots", "client", Name)])),
    (
        "LoginSlot",
        Nowhere("login_slots.own 为 1 是自己的登录，0 是专用登录"),
    ),
    ("InstalledBy", Nowhere("安装来源在本机检查时识别")),
    (
        "ClientStep",
        In(&[at("login_slots", "checks", Inside("$[0].step"))]),
    ),
    (
        "ClientStepState",
        In(&[at("login_slots", "checks", Inside("$[0].state"))]),
    ),
    ("PlanAction", Nowhere("安装或升级是当次操作")),
    ("DeliveryPart", In(&[at("delivery_items", "kind", Name)])),
    (
        "LeftOutReason",
        In(&[along("delivery_items", "reason", Name, |_| "included = 0")]),
    ),
    (
        "RecheckItem",
        In(&[at("delivery_items", "checks", Inside("$[0].item"))]),
    ),
    (
        "RecheckState",
        In(&[at("delivery_items", "checks", Inside("$[0].state"))]),
    ),
    ("Reviewed", In(&[at("delivery_packages", "reviewed", Name)])),
    ("PackageFormat", Nowhere("导出时选，交付包内容不变")),
    (
        "MaintenanceKind",
        In(&[at("maintenance_records", "kind", Name)]),
    ),
    (
        "RecordState",
        In(&[at("maintenance_records", "state", Name)]),
    ),
    (
        "DocumentShelf",
        In(&[at("document_shelves", "shelf", Name)]),
    ),
    ("KindMissing", Nowhere("由档案、书系和发现现算")),
    ("EntryStanding", Nowhere("按版本和引用现算")),
    (
        "CheckVerdict",
        In(&[at("document_checks", "verdict", Name)]),
    ),
    ("OutcomeKind", In(&[at("outcomes", "kind", Name)])),
    (
        "Necessity",
        In(&[at("tasks", "frozen", Inside("$.request.necessity"))]),
    ),
    (
        "ClaimVerdict",
        In(&[along(
            "claim_verdicts",
            "verdict",
            Name,
            |verdict| match verdict {
                "undecided" => "why = '\"weak\"'",
                _ => "why = NULL",
            },
        )]),
    ),
    (
        "UndecidedWhy",
        In(&[along(
            "claim_verdicts",
            "why",
            Json,
            |_| "verdict = 'undecided'",
        )]),
    ),
    ("ClaimStanding", Nowhere("按核查日期、来源和当前稿件现算")),
    ("SourceTier", In(&[at("claim_evidence", "tier", Name)])),
    (
        "EvidenceStance",
        In(&[at("claim_evidence", "stance", Name)]),
    ),
    (
        "ClaimDecision",
        In(&[at("claim_decisions", "decision", Name)]),
    ),
    (
        "QueryBlocked",
        In(&[along(
            "search_tries",
            "blocked",
            Name,
            |_| "service = NULL, attempt = NULL, found = NULL",
        )]),
    ),
    ("SearchPath", Nowhere("从资料、服务编号和外发记录判定")),
    ("ArchivePart", Nowhere("查看档案时选的部分")),
    ("DiagnosticPart", Nowhere("查看诊断时选的部分")),
    (
        "RuleLayer",
        In(&[
            along("standards", "layer", Name, series_of),
            along("materials", "layer", Name, series_of),
            along("rule_suggestions", "layer", Name, series_of),
            along("skill_uses", "layer", Name, |layer| match layer {
                "house" => "series = NULL, id = 'house//' || skill",
                "series" => "series = '书系', id = 'series/书系/' || skill",
                _ => "series = NULL, id = 'book//' || skill",
            }),
        ]),
    ),
    (
        "SuggestionState",
        In(&[along(
            "rule_suggestions",
            "state",
            Name,
            |state| match state {
                "waiting" => "decided_at = NULL",
                "accepted" => "decided_at = 1, rule = '规则'",
                _ => "decided_at = 1",
            },
        )]),
    ),
    (
        "SuggestionOffer",
        In(&[at("rule_suggestions", "offer", Name)]),
    ),
    (
        "SuggestionFrom",
        In(&[at("rule_suggestions", "origin", Name)]),
    ),
    ("FeedbackKind", Nowhere("由经验事件和处置记录归纳")),
    (
        "HabitState",
        In(&[along("habits", "state", Name, |state| match state {
            "stopped" => "retired = '为什么'",
            _ => "",
        })]),
    ),
    ("MaterialKind", In(&[at("materials", "kind", Name)])),
    ("MaterialUse", In(&[at("materials", "use_state", Name)])),
    (
        "TranslationDoubt",
        In(&[at("material_translations", "doubts", Inside("$[0]"))]),
    ),
    (
        "FileLoss",
        In(&[
            at("standard_versions", "missed", Inside("$[0].why")),
            at("materials", "missed", Inside("$[0].why")),
        ]),
    ),
    ("ClauseDoubt", In(&[at("standard_clauses", "doubt", Name)])),
    (
        "Compared",
        In(&[at("comparisons", "body", Inside("$.overall"))]),
    ),
    (
        "ExtraGrant",
        In(&[at("release_cards", "body", Inside("$.grants[0]"))]),
    ),
    ("CardState", Nowhere("按有效期、指针和决定现算")),
    (
        "CardDecision",
        In(&[along(
            "release_decisions",
            "decision",
            Name,
            |decision| match decision {
                "approved" => "event = '切换'",
                _ => "event = NULL",
            },
        )]),
    ),
    (
        "RollBackTo",
        Nowhere("回退选择，实际切换记在 switch_events"),
    ),
    ("ChapterGrade", In(&[at("round_changes", "grade", Name)])),
    (
        "ReturnedNoteKind",
        In(&[at("returned_notes", "kind", Name)]),
    ),
    (
        "MatchedBy",
        In(&[along("returned_notes", "how", Name, |_| "mark = '标'")]),
    ),
    ("AuthorSaid", In(&[at("returned_notes", "hint", Name)])),
    (
        "NoteFate",
        In(&[along(
            "returned_note_fates",
            "fate",
            Name,
            |fate| match fate {
                "assigned" => "mark = '标'",
                _ => "mark = NULL",
            },
        )]),
    ),
    ("AgreementState", In(&[at("agreements", "state", Name)])),
    ("SchemeTrouble", Nowhere("与现用方案对比得出")),
    ("RuleOrigin", Nowhere("按规则来历判定")),
    ("VolumeStanding", Nowhere("由卷的状态、排除和入档记录得出")),
    ("HandDown", Nowhere("移出书系时的选择")),
    (
        "SeriesVerdict",
        In(&[at("series_verdicts", "verdict", Name)]),
    ),
    (
        "SeriesSettled",
        In(&[at("series_verdicts", "settled", Name)]),
    ),
    ("Reusable", In(&[at("reuse_grants", "what", Name)])),
    ("QuotaState", Nowhere("向服务商查额度时的结果")),
    (
        "SkillOrigin",
        In(&[at("skill_drafts", "origin", Inside("$.kind"))]),
    ),
    ("SkillUseMode", In(&[at("skill_uses", "mode", Name)])),
    ("Conversion", In(&[at("skill_drafts", "result", Name)])),
    (
        "SkillFlag",
        In(&[at("skill_drafts", "checks", Inside("$[0].flag"))]),
    ),
    (
        "LeftOutFile",
        In(&[at("skill_drafts", "missing", Inside("$[0].why"))]),
    ),
    ("SkillLikeness", Nowhere("比较技能时现算")),
    ("UpkeepKind", Nowhere("整理任务的请求参数")),
    ("ConnectorKind", Nowhere("设置页区分模型和搜索服务")),
    ("ListColumn", Nowhere("导入时确认列的意思")),
    ("RowTrouble", Nowhere("导入预览时检查")),
    ("Speaker", In(&[at("messages", "role", Name)])),
    ("StepTool", In(&[at("conversation_steps", "tool", Name)])),
    ("WorkFolder", Nowhere("列工作区时选的目录")),
    (
        "ProposalFate",
        In(&[along("proposal_fates", "fate", Name, |fate| match fate {
            "agreed" => "mark = '标'",
            _ => "mark = NULL",
        })]),
    ),
];

/// 只有服务自己看的几种。
const OUR_OWN: &[(Column, &[&str])] = &[
    // 状态变了、编辑提的要求、换过线路、同意重发、重排过计划、提醒过停滞。
    (
        at("task_events", "kind", Name),
        &["state", "asked", "routes", "resend", "replanned", "stalled"],
    ),
    // 深读接力带到下一窗的，总管换场带到下一场的。
    (at("checkpoints", "kind", Name), &["relay", "plan"]),
    // 真发出去的、直接用了以前结果的、被防重拦下的。
    (
        at("usage_journal", "kind", Name),
        &["sent", "reused", "blocked"],
    ),
    // 不对着一章的，章号空着。
    (
        along("archive_entries", "kind", Name, |kind| match kind {
            "chapter" | "notes" => "chapter = '章'",
            _ => "chapter = NULL",
        }),
        &["chapter", "notes", "book", "judgment"],
    ),
    (
        at("conflict_verdicts", "verdict", Name),
        &["contradiction", "consistent", "misrecorded", "undecided"],
    ),
    (
        at("revocations", "kind", Name),
        &["bundle", "recipe", "skill", "experience", "source", "grant"],
    ),
    (at("repair_queue", "state", Name), &["waiting", "done"]),
    // 处置、手改、改分、定稿差异、捞回、返稿采纳，和撤回其中一条。
    (
        at("experience_events", "kind", Name),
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

#[test]
fn volatility_uses_the_factcheck_names() {
    use ai7_factcheck::calc::Volatility;
    let [(book, _), _] = filled();
    let column = at("claim_verdicts", "volatility", Name);
    for value in [Volatility::Stable, Volatility::Slow, Volatility::Fast] {
        let name = json!(value);
        let back = write(&book, &column, name.as_str().unwrap()).unwrap();
        assert_eq!(
            serde_json::from_value::<Volatility>(json!(back)).unwrap(),
            value
        );
    }
}

/// 装了每张表几行的两种库。触发器拿掉：这里只看列收不收，改不改得动在 `tables.rs`。
fn filled() -> [(Connection, &'static Format); 2] {
    let (book, library) = (open(&BOOK), open(&LIBRARY));
    book.execute_batch(&format!(
        "{} INSERT INTO rules (id, layer, kind, text) VALUES ('规', 'book', 'keep', '自拟');",
        rows::book(0, "自拟")
    ))
    .unwrap();
    library
        .execute_batch(&format!(
            "{} INSERT INTO books (id, manuscript, title, state) VALUES ('书', '稿', '自拟', 'ready'); {}",
            rows::library("自拟"),
            rows::listed(0, "书", "自拟")
        ))
        .unwrap();
    [(book, &BOOK), (library, &LIBRARY)].map(|(connection, format)| {
        let triggers: Vec<String> = connection
            .prepare("SELECT 'DROP TRIGGER ' || name FROM sqlite_schema WHERE type = 'trigger'")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        connection.execute_batch(&triggers.join(";")).unwrap();
        connection
            .execute_batch(
                "DELETE FROM partition_versions;
                 INSERT INTO partition_versions (area, version) VALUES ('text', 1)",
            )
            .unwrap();
        (connection, format)
    })
}

fn has_table(connection: &Connection, table: &str) -> bool {
    let sql = "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1";
    connection.prepare(sql).unwrap().exists([table]).unwrap()
}

/// 把一行的这一列换成 `value`，返回读回来的。`value` 要是 JSON 的，就给整个 JSON。
fn write(connection: &Connection, one: &Column, value: &str) -> rusqlite::Result<String> {
    let Column { table, name, .. } = one;
    // 有的表没有 rowid，按主键的第一列找一行；摘要里要有恢复计划的那一行。
    let key: String = connection.query_row(
        "SELECT name FROM pragma_table_info(?1) ORDER BY pk = 0, pk LIMIT 1",
        [table],
        |row| row.get(0),
    )?;
    let which = match (*table, one.form) {
        ("task_list", Inside(_)) => format!("{key} = '等额度0'"),
        _ => format!("{key} = (SELECT min({key}) FROM {table})"),
    };
    let (put, get) = match one.form {
        Name | Json => ("?1".to_owned(), (*name).to_owned()),
        Inside(place) => (
            // 上一级还没有的，先放一个空的。
            format!("json_patch('{{}}', {})", inside(place)),
            format!("json_extract({name}, '{place}')"),
        ),
    };
    let put = match one.form {
        Inside(_) if *table == "task_list" => format!("json_patch({name}, {put})"),
        _ => put,
    };
    // 开头就是一列的，没有对象可合。
    let put = match one.form {
        Inside(place) if place.starts_with("$[") => inside(place),
        _ => put,
    };
    let along = (one.along)(value);
    let comma = if along.is_empty() { "" } else { ", " };
    connection.execute(
        &format!("UPDATE {table} SET {name} = {put}{comma}{along} WHERE {which}"),
        [value],
    )?;
    connection.query_row(
        &format!("SELECT {get} FROM {table} WHERE {which}"),
        [],
        |row| row.get(0),
    )
}

/// `$.a[0].b` 这个位置上放着 `?1` 的一份 JSON。
fn inside(place: &str) -> String {
    let mut built = "?1".to_owned();
    let place = place.trim_start_matches('$').replace("[0]", ".[]");
    for part in place.split('.').filter(|part| !part.is_empty()).rev() {
        built = match part {
            "[]" => format!("json_array({built})"),
            name => format!("json_object('{name}', {built})"),
        };
    }
    built
}

/// 一列里的一种取值该怎么写、读回来是什么。
fn written(one: &Column, type_name: &str, value: &str) -> String {
    match one.form {
        Name | Inside(_) => value.to_owned(),
        // 带内容的，协议里各举了一个。
        Json if type_name == "GapWhy" => {
            let all = GapWhy::every();
            let mut all = all.iter().map(|one| json!(one));
            all.find(|one| one["kind"] == value).unwrap().to_string()
        }
        Json => json!(value).to_string(),
    }
}

/// 协议里每一样固定取值都说得出落在哪里，每一种都写得进去、原样读得回来。
#[test]
fn every_value_in_the_protocol_goes_in_and_comes_back() {
    let databases = filled();
    let mut left: BTreeSet<&str> = FROM_PROTOCOL.iter().map(|(name, _)| *name).collect();
    assert_eq!(left.len(), FROM_PROTOCOL.len(), "有的写了两遍");
    for fixed::Values { name, values } in fixed::every() {
        left.remove(name);
        let lands = FROM_PROTOCOL.iter().find(|(known, _)| *known == name);
        let Some((_, lands)) = lands else {
            panic!("协议里有了 {name}，还没有说它落在哪张表哪一列");
        };
        match lands {
            Nowhere(why) => assert!(!why.is_empty()),
            Columns(table) => {
                let (connection, _) = databases
                    .iter()
                    .find(|(connection, _)| has_table(connection, table))
                    .unwrap();
                for value in values {
                    let column = format!("SELECT {value} FROM {table}");
                    connection
                        .prepare(&column)
                        .unwrap_or_else(|error| panic!("{name} 的 {value} 没有列：{error}"));
                }
            }
            In(columns) => {
                for one in *columns {
                    let found = databases
                        .iter()
                        .filter(|(connection, _)| has_table(connection, one.table));
                    let mut tried = 0;
                    for (connection, _) in found {
                        // 两种库都有、这种库里没有放行的，不用试。
                        if connection
                            .prepare(&format!("SELECT 1 FROM {}", one.table))
                            .unwrap()
                            .exists([])
                            .unwrap()
                        {
                            tried += 1;
                            for value in &values {
                                let value = written(one, name, value);
                                let back = write(connection, one, &value).unwrap_or_else(|error| {
                                    panic!("{name} {}.{} {value}：{error}", one.table, one.name)
                                });
                                assert_eq!(back, value, "{name} {}.{}", one.table, one.name);
                            }
                        }
                    }
                    assert!(tried > 0, "{name}：没有 {}", one.table);
                }
            }
        }
    }
    assert!(left.is_empty(), "协议里已经没有了：{left:?}");
}

/// 协议里还没有的几种，也一种一种写进去读回来。
#[test]
fn our_own_values_go_in_and_come_back() {
    let databases = filled();
    for (one, all) in OUR_OWN {
        let mut found = databases
            .iter()
            .filter(|(connection, _)| has_table(connection, one.table));
        let (connection, _) = found.next().unwrap();
        for value in *all {
            let value = written(one, "", value);
            let back = write(connection, one, &value)
                .unwrap_or_else(|error| panic!("{}.{} {value}：{error}", one.table, one.name));
            assert_eq!(back, value, "{}.{}", one.table, one.name);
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
    let mut known: BTreeMap<(&str, &str), (&Column, BTreeSet<String>)> = BTreeMap::new();
    let protocol = fixed::every();
    for (name, lands) in FROM_PROTOCOL {
        if let In(columns) = lands {
            let values = protocol.iter().find(|one| one.name == *name).unwrap();
            for one in columns.iter().filter(|one| one.form == Name) {
                let all = values.values.iter().cloned().collect();
                known.insert((one.table, one.name), (one, all));
            }
        }
    }
    for (one, all) in OUR_OWN.iter().filter(|(one, _)| one.form == Name) {
        let all = all.iter().map(|&value| value.to_owned()).collect();
        known.insert((one.table, one.name), (one, all));
    }
    for (connection, format) in filled() {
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
            let (one, here) = known
                .get(&(table.as_str(), column.as_str()))
                .unwrap_or_else(|| panic!("{table}.{column} 的取值没有列在这里"));
            assert_eq!(here, in_table, "{table}.{column}");
            assert!(
                write(&connection, one, "没有这一种").is_err(),
                "{table}.{column} 收下了不认得的"
            );
        }
    }
}

/// 带着内容的一种，整份存下、整份读回来。
fn whole(connection: &Connection, one: &Column, all: Vec<Value>, read: fn(&str) -> Value) {
    for value in all {
        let back = write(connection, one, &value.to_string()).unwrap();
        assert_eq!(read(&back), value, "{}", one.table);
    }
}

/// 凡是叫 why 的列，存的都是协议那个类型的 JSON：内容不丢，光写一个名字的进不去。
#[test]
fn every_why_is_stored_the_way_the_protocol_writes_it() {
    let mut whys: BTreeMap<&str, (&str, &Column)> = BTreeMap::new();
    for (name, lands) in FROM_PROTOCOL {
        if let In(columns) = lands {
            for one in columns.iter().filter(|one| one.form == Json) {
                assert!(
                    whys.insert(one.table, (name, one)).is_none(),
                    "{}",
                    one.table
                );
            }
        }
    }
    for (one, _) in OUR_OWN.iter().filter(|(one, _)| one.form == Json) {
        assert!(whys.insert(one.table, ("还没有", one)).is_none());
    }
    for (connection, format) in filled() {
        let old: BTreeSet<String> = named_why(&open(&before_stage_three(format)));
        for table in named_why(&connection).difference(&old) {
            let (name, one) = whys
                .remove(table.as_str())
                .unwrap_or_else(|| panic!("{table}.why 没有说存的是协议的哪一种"));
            let other = match name {
                "GapWhy" => {
                    let all = GapWhy::every().iter().map(|one| json!(one)).collect();
                    whole(&connection, one, all, |text| {
                        json!(serde_json::from_str::<GapWhy>(text).unwrap())
                    });
                    r#""restored""#
                }
                "PlanStopped" => {
                    let all = PlanStopped::ALL.map(|one| json!(one)).into();
                    whole(&connection, one, all, |text| {
                        json!(serde_json::from_str::<PlanStopped>(text).unwrap())
                    });
                    r#"{"kind":"restored"}"#
                }
                "UnknownWhy" => {
                    let all = UnknownWhy::ALL.map(|one| json!(one)).into();
                    whole(&connection, one, all, |text| {
                        json!(serde_json::from_str::<UnknownWhy>(text).unwrap())
                    });
                    r#"{"kind":"no_ending"}"#
                }
                "UndecidedWhy" => {
                    use ai7_protocol::ops::factcheck::UndecidedWhy;
                    let all = UndecidedWhy::ALL.map(|one| json!(one)).into();
                    whole(&connection, one, all, |text| {
                        json!(serde_json::from_str::<UndecidedWhy>(text).unwrap())
                    });
                    r#"{"kind":"weak"}"#
                }
                name => panic!("{table}.why：还没有试 {name}"),
            };
            for wrong in ["restored", "", "重启", other] {
                assert!(write(&connection, one, wrong).is_err(), "{table} {wrong}");
            }
        }
    }
    assert!(whys.is_empty());
}

fn named_why(connection: &Connection) -> BTreeSet<String> {
    connection
        .prepare(
            "SELECT one.name FROM sqlite_schema AS one, pragma_table_info(one.name) AS its
             WHERE one.type = 'table' AND its.name = 'why'",
        )
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// 改稿动到一半存下的，读回来和存的时候一样，存过几次也对得上。
#[test]
fn a_half_edited_rewrite_comes_back_as_it_was_saved() {
    let book = open(&BOOK);
    book.execute_batch(&rows::book(0, "自拟")).unwrap();
    for (asked, edits) in [(Some("再短一些。"), 2), (None, 3)] {
        let saved = EditedRewrite {
            text: "改到一半".into(),
            asked: asked.map(str::to_owned),
            edits,
        };
        let changed = book.execute(
            "UPDATE asides SET edited = json_object('text', ?1, 'asked', ?2), edits = edits + 1
             WHERE id = '改写0' AND edits = ?3",
            (&saved.text, &saved.asked, edits - 1),
        );
        assert_eq!(changed.unwrap(), 1);
        let back: String = book
            .query_row(
                "SELECT json_set(edited, '$.edits', edits) FROM asides WHERE id = '改写0'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(serde_json::from_str::<EditedRewrite>(&back).unwrap(), saved);
    }
}

fn name(written: &Value) -> String {
    written.as_str().unwrap().to_owned()
}

/// 发送记录：三步和回执的种类，协议的写法就是 `ai7-model` 存下来的写法。
#[test]
fn the_sending_side_writes_the_same_names() {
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
            name(written.get("class").unwrap_or(&written["kind"]))
        })
        .collect();
    let stages: BTreeSet<String> = [
        Stage::Registered,
        Stage::Cancelled,
        Stage::MaybeSent,
        Stage::Received(Outcome::Completed(answer())),
    ]
    .map(|stage| name(&json!(stage)["stage"]))
    .into();
    let protocol = fixed::every();
    for (type_name, sending) in [("SendOutcome", outcomes), ("AttemptStage", stages)] {
        let one = protocol.iter().find(|one| one.name == type_name).unwrap();
        let here: BTreeSet<String> = one.values.iter().cloned().collect();
        assert_eq!(here, sending, "{type_name}");
    }
}
