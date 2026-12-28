//! 合并认得的每一张表。加了会改的记录要写进这里。

use ai7_protocol::ops::restore::MergeWhat;

/// 会改的记录：有版次和来历。
pub(super) struct Mutable {
    pub name: &'static str,
    /// 来历里的类别。
    pub kind: &'static str,
    pub what: MergeWhat,
    /// 同一件东西只许有一条：这几列相同就是同一件，编号不同也一样。
    pub natural: &'static [&'static str],
}

/// 只追加的记录，按这几列认是不是同一条，取并集。
pub(super) struct Append {
    pub name: &'static str,
    pub keys: &'static [&'static str],
    /// 记在预览的哪一类里。空的跟着上一级记录走，不另数。
    pub what: Option<MergeWhat>,
    /// 只抄得进的条件，`t` 是包里的行。
    pub only: Option<&'static str>,
    /// 有一条写不进去就整个不并，不悄悄少一条；预览里不数的，这边没有的也算有东西可并。
    pub strict: bool,
    /// 两边都有、包里的走得更远时，把这几列照包里的改。`m` 是这边的行。
    pub ahead: Option<(&'static [&'static str], &'static str)>,
}

const fn mutable(
    name: &'static str,
    kind: &'static str,
    what: MergeWhat,
    natural: &'static [&'static str],
) -> Mutable {
    Mutable {
        name,
        kind,
        what,
        natural,
    }
}

/// 本社库会改的记录，按可以加进去的先后。
pub(super) const LIBRARY: &[Mutable] = &[
    mutable("series", "series", MergeWhat::Series, &[]),
    mutable("people", "person", MergeWhat::People, &[]),
    mutable("books", "book", MergeWhat::BookInfo, &[]),
    mutable(
        "book_people",
        "book_person",
        MergeWhat::BookInfo,
        &["book", "person", "role"],
    ),
    mutable(
        "book_credits",
        "book_credit",
        MergeWhat::BookInfo,
        &["book"],
    ),
    mutable(
        "word_lists",
        "word_list",
        MergeWhat::WordLists,
        &["builtin"],
    ),
    mutable("rules", "rule", MergeWhat::Rules, &[]),
    mutable("settings", "setting", MergeWhat::Settings, &[]),
    STANDARDS,
    MATERIALS,
    mutable("exemplars", "exemplar", MergeWhat::Materials, &[]),
    SKILL_USES,
    RULE_SUGGESTIONS,
    mutable("habits", "habit", MergeWhat::Learning, &[]),
    mutable("skill_drafts", "skill_draft", MergeWhat::Skills, &[]),
];

// 两种库都有的，本社和书系的在本社库，一本书自己的在书库。
const STANDARDS: Mutable = mutable("standards", "standard", MergeWhat::Materials, &[]);
const MATERIALS: Mutable = mutable("materials", "material", MergeWhat::Materials, &[]);
const SKILL_USES: Mutable = mutable("skill_uses", "skill_use", MergeWhat::Skills, &[]);
const RULE_SUGGESTIONS: Mutable = mutable(
    "rule_suggestions",
    "rule_suggestion",
    MergeWhat::Learning,
    &[],
);

/// 书库会改的记录里，合成正文一个整体的：`body.rs` 管。次序不能动。
pub(super) const BODY: &[Mutable] = &[
    mutable("paragraphs", "paragraph", MergeWhat::Text, &[]),
    mutable("chapters", "chapter", MergeWhat::Text, &[]),
    mutable("marks", "mark", MergeWhat::Marks, &[]),
];

/// 书库其余会改的记录，一条一条合，按可以加进去的先后；删的时候反着来。
pub(super) const BOOK: &[Mutable] = &[
    mutable("sources", "source", MergeWhat::Versions, &[]),
    mutable("briefs", "brief", MergeWhat::Rules, &["manuscript"]),
    mutable("versions", "version", MergeWhat::Versions, &[]),
    mutable("rounds", "round", MergeWhat::Rounds, &[]),
    mutable("rules", "rule", MergeWhat::Rules, &[]),
    // 下面两样两边都改过也不问编辑，两份都留着，见 `merge.rs`。
    mutable(
        "document_drafts",
        "document_draft",
        MergeWhat::Documents,
        &[],
    ),
    mutable("asides", "aside", MergeWhat::Records, &[]),
    STANDARDS,
    MATERIALS,
    SKILL_USES,
    RULE_SUGGESTIONS,
    mutable("agreements", "agreement", MergeWhat::Rounds, &[]),
    mutable("conversations", "conversation", MergeWhat::Talks, &[]),
    mutable("work_files", "work_file", MergeWhat::Talks, &[]),
];

const fn append(name: &'static str, keys: &'static [&'static str]) -> Append {
    Append {
        name,
        keys,
        what: None,
        only: None,
        strict: false,
        ahead: None,
    }
}

const fn strict(name: &'static str, keys: &'static [&'static str]) -> Append {
    Append {
        strict: true,
        ..append(name, keys)
    }
}

const fn counted(name: &'static str, keys: &'static [&'static str], what: MergeWhat) -> Append {
    Append {
        what: Some(what),
        ..append(name, keys)
    }
}

/// `strict` 的，预览里也数。
const fn told(name: &'static str, keys: &'static [&'static str], what: MergeWhat) -> Append {
    Append {
        what: Some(what),
        ..strict(name, keys)
    }
}

const fn under(name: &'static str, keys: &'static [&'static str], only: &'static str) -> Append {
    Append {
        only: Some(only),
        ..append(name, keys)
    }
}

/// 任务和工单走到哪里：做完的最远，其次是有缺口的，再是取消和没做成的。一样远的用这边的。
macro_rules! further {
    () => {
        "CASE t.state WHEN 'done' THEN 3 WHEN 'done_with_gaps' THEN 2
             WHEN 'cancelled' THEN 1 WHEN 'failed' THEN 1 ELSE 0 END
         > CASE m.state WHEN 'done' THEN 3 WHEN 'done_with_gaps' THEN 2
             WHEN 'cancelled' THEN 1 WHEN 'failed' THEN 1 ELSE 0 END"
    };
}

/// 分开以后两台各自重排，会排出同号不同内容的单，说的不是一件事。那边的这一张和它底下的步骤、
/// 等谁、等哪个键、存盘点都不并过来，一样也不能记到这边的单上；它交出来的结果有自己的号，照样并。
/// 后面接条件，`own` 是这边的单。
macro_rules! no_other_order {
    ($which:literal) => {
        concat!(
            "NOT EXISTS (SELECT 1 FROM main.work_orders AS own JOIN theirs.work_orders AS other
                             ON other.task = own.task AND other.key = own.key AND other.body <> own.body
                         WHERE ",
            $which,
            ")"
        )
    };
}

/// `t.step` 在两边是同一张单里、读同几处的同一步。
macro_rules! same_step {
    () => {
        concat!(
            "EXISTS (SELECT 1 FROM main.run_steps AS here JOIN theirs.run_steps AS there
                         ON there.id = here.id AND there.spans = here.spans
                     WHERE here.id = t.step AND ",
            no_other_order!("own.task = here.task AND own.key = here.order_key"),
            ")"
        )
    };
}

/// 看的是这边删没删掉那一份：那一份也是新来的，比的时候这边还没有它，它的各版一样要数进去。
const STANDARD_VERSIONS: Append = Append {
    only: Some("t.standard NOT IN (SELECT record FROM main.tombstones)"),
    ..told("standard_versions", &["id"], MergeWhat::Materials)
};
const STANDARD_CLAUSES: Append = under(
    "standard_clauses",
    &["version", "place"],
    "t.version IN (SELECT id FROM main.standard_versions)",
);
/// 一份资料切成的几块是一个整体，两种切法不掺在一起：这边有了就用这边的。照那边的改的那几份，这边的先清掉，
/// 见 `merge.rs`。
const MATERIAL_CHUNKS: Append = under(
    "material_chunks",
    &["id"],
    "t.material IN (SELECT id FROM main.materials)
         AND NOT EXISTS (SELECT 1 FROM main.material_chunks AS own WHERE own.material = t.material)",
);
const MATERIAL_TRANSLATIONS: Append = Append {
    only: Some("t.chunk IN (SELECT id FROM main.material_chunks)"),
    ..strict("material_translations", &["id"])
};

pub(super) const LIBRARY_APPEND: &[Append] = &[
    counted("series_changes", &["id"], MergeWhat::Records),
    under(
        "person_former_names",
        &["person", "name"],
        "t.person IN (SELECT id FROM main.people)",
    ),
    under(
        "original_uses",
        &["original", "book"],
        "t.book IN (SELECT id FROM main.books)",
    ),
    append("legacy_sources", &["id"]),
    append("legacy_objects", &["source", "domain", "old_id"]),
    // 两台电脑的旧库副本略有差别，`core/done` 两边不同是正常的，留自己的。
    append("legacy_domains", &["source", "domain"]),
    // 第几版在这边接着往后排，见 `merge.rs`。
    strict("skill_versions", &["skill", "version"]),
    strict("recipe_versions", &["recipe", "version"]),
    strict("experience_events", &["id"]),
    strict("experience_snapshots", &["id"]),
    strict("snapshot_members", &["snapshot", "event"]),
    strict("bundle_versions", &["bundle"]),
    strict("bundle_skills", &["bundle", "skill"]),
    strict("bundle_recipes", &["bundle", "recipe"]),
    // 那边撤回的，这边从头处理一遍。
    strict("revocations", &["id"]),
    // 这边已经有的连接不动。带来的没有密钥，要重新填。
    strict("model_accounts", &["id"]),
    Append {
        only: Some("t.book IN (SELECT id FROM main.books)"),
        ahead: Some((
            &[
                "state",
                "why",
                "page",
                "done_steps",
                "all_steps",
                "continue_at",
                "changed_at",
                "detail",
            ],
            // 摘要自己不判断：书库里算那边走得更远的，这里才跟着改，两处说的总是一回事。
            "t.task IN (SELECT id FROM temp.advanced)",
        )),
        ..strict("task_list", &["task"])
    },
    told("search_services", &["id"], MergeWhat::Settings),
    STANDARD_VERSIONS,
    STANDARD_CLAUSES,
    MATERIAL_CHUNKS,
    MATERIAL_TRANSLATIONS,
    told(
        "evaluation_versions",
        &["scheme", "version"],
        MergeWhat::Settings,
    ),
    told("outcomes", &["id"], MergeWhat::Settings),
    told("learning_switches", &["id"], MergeWhat::Learning),
    told("comparisons", &["id"], MergeWhat::Learning),
    // 那边的卡说的是那边的指针，这边只看得到，不能批准，见 `merge.rs`。
    told("release_cards", &["id"], MergeWhat::Learning),
    told("release_decisions", &["id"], MergeWhat::Learning),
    // 一卷并进来的是一个整体，可以重算：这边有的用这边的。事实要先抄，抄了卷再看就都算有了。
    under(
        "series_facts",
        &["series", "book", "number"],
        "NOT EXISTS (SELECT 1 FROM main.series_volumes AS own
                     WHERE own.series = t.series AND own.book = t.book)",
    ),
    append("series_volumes", &["series", "book"]),
    told("series_links", &["id"], MergeWhat::Series),
    strict("series_conflicts", &["key"]),
    told("series_verdicts", &["id"], MergeWhat::Series),
    told("series_corrections", &["id"], MergeWhat::Series),
    told("series_exclusions", &["id"], MergeWhat::Series),
    told("reuse_grants", &["id"], MergeWhat::Series),
];

/// 跟着正文走的只追加记录：用哪一边的正文，就带哪一边的，见 `body.rs`。
pub(super) const BODY_APPEND: &[Append] = &[
    under(
        "retired_paragraphs",
        &["id"],
        "t.id NOT IN (SELECT id FROM main.paragraphs)",
    ),
    append("seams", &["id"]),
    counted("mark_decisions", &["id"], MergeWhat::Marks),
    counted("mark_replies", &["id"], MergeWhat::Marks),
    Append {
        what: Some(MergeWhat::Records),
        // 两台都从同一次恢复返回过的，留自己的那一笔。
        only: Some(
            "NOT EXISTS (SELECT 1 FROM main.restores AS own
                         WHERE own.returns = t.returns AND own.id <> t.id)",
        ),
        ..append("restores", &["id"])
    },
    under(
        "restore_marks",
        &["restore", "mark"],
        "t.restore IN (SELECT id FROM main.restores)",
    ),
];

/// 书库其余只追加的记录，按可以加进去的先后。
pub(super) const BOOK_APPEND: &[Append] = &[
    append("manuscripts", &["id"]),
    append("paragraph_contents", &["hash"]),
    append("chapter_lists", &["hash"]),
    append("chapter_list_items", &["list", "place"]),
    under(
        "version_chapters",
        &["version", "place"],
        "t.version IN (SELECT id FROM main.versions)",
    ),
    under(
        "round_paragraphs",
        &["round", "part", "number", "piece"],
        "t.round IN (SELECT id FROM main.rounds)",
    ),
    // 它指的版本这边删掉了的，从包里补回来，见 `merge.rs` 的 `mend`。
    append("final_versions", &["id"]),
    counted("exports", &["id"], MergeWhat::Records),
    under(
        "export_entries",
        &["export", "place"],
        "t.export IN (SELECT id FROM main.exports)",
    ),
    append("legacy_objects", &["source", "domain", "old_id"]),
    append("legacy_domains", &["source", "domain"]),
    Append {
        what: Some(MergeWhat::Records),
        // 那边做完了，可是这边另排了那边没见过的单、还没有做完：这个任务就还没有做完。
        ahead: Some((
            &["state", "why", "page", "routes"],
            concat!(
                further!(),
                " AND (t.state IN ('cancelled', 'failed') OR NOT EXISTS (
                      SELECT 1 FROM main.work_orders AS own WHERE own.task = t.id
                          AND own.state NOT IN ('done', 'done_with_gaps', 'cancelled', 'failed')
                          AND NOT EXISTS (SELECT 1 FROM theirs.work_orders AS other
                              WHERE other.task = own.task AND other.key = own.key
                                  AND other.body = own.body)))"
            ),
        )),
        ..strict("tasks", &["id"])
    },
    strict("task_events", &["id"]),
    Append {
        ahead: Some((
            &["state", "why", "stalled", "progress", "at", "receipt"],
            concat!("t.body = m.body AND ", further!()),
        )),
        ..strict("work_orders", &["task", "key"])
    },
    strict("artifacts", &["id"]),
    Append {
        // 这边已经分好窗口的，不掺进另一种分法。
        only: Some(concat!(
            "NOT EXISTS (SELECT 1 FROM main.run_steps AS own WHERE own.task = t.task
                         AND own.order_key = t.order_key AND own.step = t.step) AND ",
            no_other_order!("own.task = t.task AND own.key = t.order_key")
        )),
        ahead: Some((
            &["state", "why", "not_before", "result", "at"],
            concat!(
                "t.state = 'done' AND m.state <> 'done' AND m.spans = t.spans AND ",
                no_other_order!("own.task = t.task AND own.key = t.order_key")
            ),
        )),
        ..strict("run_steps", &["id"])
    },
    Append {
        only: Some(concat!(
            same_step!(),
            " AND t.needs IN (SELECT id FROM main.run_steps)"
        )),
        ..strict("step_needs", &["step", "needs"])
    },
    Append {
        // 接着做的时候用最后一个。总管自己存的说的是整个任务怎么排，排得不一样就用自己的。
        only: Some(no_other_order!(
            "own.task = t.task AND (t.order_key IS NULL OR own.key = t.order_key)"
        )),
        ..strict("checkpoints", &["id"])
    },
    strict("repeat_guard_keys", &["key"]),
    Append {
        // 那边后来查清了的跟着改。这边不明、那边没提的，还是不明。
        ahead: Some((
            &["outcome", "why", "note", "received_at", "receipt"],
            "m.outcome = 'unknown' AND t.outcome IN ('completed', 'truncated')",
        )),
        ..strict("attempts", &["id"])
    },
    Append {
        only: Some(same_step!()),
        ahead: Some((
            &["delivery", "at"],
            "m.delivery = 'waiting' AND t.delivery = 'received'
                 AND (SELECT state FROM main.run_steps WHERE id = t.step) = 'done'",
        )),
        ..strict("subscriptions", &["send_key", "step"])
    },
    strict("recovery_plans", &["id"]),
    append("usage_journal", &["id"]),
    append("failure_counts", &["scope", "what"]),
    strict("result_inputs", &["result", "input_kind", "input"]),
    strict("checks", &["digest", "seal", "version", "checker"]),
    strict("change_reports", &["id"]),
    told("findings", &["id"], MergeWhat::Findings),
    told("finding_checks", &["id"], MergeWhat::Findings),
    told("finding_fates", &["id"], MergeWhat::Findings),
    told("archive_entries", &["id"], MergeWhat::Archive),
    strict("archive_people", &["entry", "number"]),
    strict("facts", &["entry", "number"]),
    strict("events", &["entry", "number"]),
    strict("threads", &["entry", "number"]),
    strict("reveals", &["entry", "number"]),
    told("claims", &["id"], MergeWhat::Findings),
    told("person_links", &["id"], MergeWhat::Archive),
    told("conflicts", &["key"], MergeWhat::Archive),
    told("conflict_verdicts", &["id"], MergeWhat::Archive),
    told("documents", &["id"], MergeWhat::Documents),
    told("document_versions", &["id"], MergeWhat::Documents),
    told("scores", &["id"], MergeWhat::Documents),
    STANDARD_VERSIONS,
    STANDARD_CLAUSES,
    MATERIAL_CHUNKS,
    MATERIAL_TRANSLATIONS,
    told("document_checks", &["id"], MergeWhat::Documents),
    told("claim_verdicts", &["id"], MergeWhat::Findings),
    told("claim_evidence", &["id"], MergeWhat::Findings),
    told("claim_decisions", &["id"], MergeWhat::Findings),
    told("search_tries", &["id"], MergeWhat::Findings),
    Append {
        only: Some("t.round IN (SELECT id FROM main.rounds)"),
        ..told("returned_notes", &["id"], MergeWhat::Rounds)
    },
    Append {
        only: Some("t.note IN (SELECT id FROM main.returned_notes)"),
        ..told("returned_note_fates", &["id"], MergeWhat::Rounds)
    },
    under(
        "round_changes",
        &["round", "chapter"],
        "t.round IN (SELECT id FROM main.rounds)",
    ),
    told("delivery_packages", &["id"], MergeWhat::Delivery),
    append("delivery_items", &["package", "place"]),
    Append {
        // 那边删掉、这边已经放进交付包的，这边不跟着删。
        only: Some(
            "(t.shelf <> 'deleted' OR NOT EXISTS (
                 SELECT 1 FROM main.document_versions AS version
                 JOIN main.delivery_items AS item ON item.ref = version.id
                 WHERE version.document = t.document AND item.included = 1))",
        ),
        ..told("document_shelves", &["id"], MergeWhat::Documents)
    },
    told("maintenance_records", &["id"], MergeWhat::Delivery),
    told("messages", &["id"], MergeWhat::Talks),
    told("conversation_steps", &["id"], MergeWhat::Talks),
    told("scenes", &["id"], MergeWhat::Talks),
    told("proposals", &["id"], MergeWhat::Talks),
    told("proposal_fates", &["id"], MergeWhat::Talks),
    told("asked_questions", &["id"], MergeWhat::Talks),
    told("archive_corrections", &["id"], MergeWhat::Findings),
];

/// 正文并好以后才能并的：查过哪里，要看查的是不是现在这样写的一段。
///
/// 两边都查过同一处，用对得上现在正文的；都对得上，用查得更实的：查成了的，再是沿用和不用查的。
pub(super) const AFTER_BODY: &[Append] = &[Append {
    ahead: Some((
        &["chapter", "state", "content", "why", "task", "at"],
        "CASE WHEN m.content = t.content THEN
             CASE t.state WHEN 'checked' THEN 2 WHEN 'updated' THEN 2
                 WHEN 'minor_kept' THEN 1 WHEN 'kept_unchecked' THEN 1 WHEN 'skipped' THEN 1 ELSE 0 END
             > CASE m.state WHEN 'checked' THEN 2 WHEN 'updated' THEN 2
                 WHEN 'minor_kept' THEN 1 WHEN 'kept_unchecked' THEN 1 WHEN 'skipped' THEN 1 ELSE 0 END
         ELSE t.unit_kind = 'paragraph' AND t.content =
             (SELECT ai7_digest(p.text) FROM main.paragraphs AS p WHERE p.id = t.unit) END",
    )),
    ..strict("coverage", &["stage", "unit_kind", "unit"])
}];

/// 判断“这一边有没有另一边没见过的东西”时，`strict` 的都看，走得更远的也算；不是 `strict` 的只看这几张：
/// 合并时总会带上的。处置和恢复的账跟着正文走，编辑没有选的那些一直不带，看它们就永远有“没见过的”。
pub(super) const BOOK_TRACES: &[&str] = &["mark_replies", "final_versions", "exports"];

pub(super) const WORD_LIST_APPEND: &[Append] = &[
    Append {
        what: Some(MergeWhat::WordLists),
        only: Some("t.list IN (SELECT id FROM main.word_lists)"),
        ..append("word_list_versions", &["id"])
    },
    under(
        "word_list_entries",
        &["version", "place"],
        "t.version IN (SELECT id FROM main.word_list_versions)",
    ),
];

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;
    use crate::migrate::{self, Target};

    const INDEX: &str = "跟着资料的各块走，触发器管";

    /// 不并的表，和为什么。
    const NOT_MERGED: [&[(&str, &str)]; 2] = [
        &[
            ("store_identity", "各是各的"),
            ("writes", "只认自己收过的写号"),
            ("partition_versions", "并完另加"),
            ("record_history", "跟着记录抄"),
            ("tombstones", "跟着记录抄"),
            ("copy_points", "各记各的"),
            ("outbox", "各送各的"),
            ("applied_events", "各记各的"),
            ("dropped_writes", "各数各的"),
            ("service_runs", "只留本机"),
            ("failure_counts", "数的是这台电脑连出去的错"),
            ("quota_snapshots", "只留本机"),
            ("recipe_pointers", "现在用哪个包，各台自己定"),
            ("switch_events", "说的是自己的指针"),
            ("repair_queue", "并完按这里记过的撤回重新排"),
            ("login_slots", "官方客户端登录在这台电脑上"),
            ("material_index", INDEX),
            ("material_index_data", INDEX),
            ("material_index_idx", INDEX),
            ("material_index_docsize", INDEX),
            ("material_index_config", INDEX),
            ("translation_index", INDEX),
            ("translation_index_data", INDEX),
            ("translation_index_idx", INDEX),
            ("translation_index_docsize", INDEX),
            ("translation_index_config", INDEX),
        ],
        &[
            ("store_identity", "两边是同一本"),
            ("writes", "只认自己收过的写号"),
            ("partition_versions", "并完另加"),
            ("record_history", "跟着记录抄"),
            ("tombstones", "跟着记录抄"),
            ("copy_points", "各记各的"),
            ("outbox", "各送各的"),
            ("applied_events", "各记各的"),
            ("dropped_writes", "各数各的"),
            ("edits", "撤销只管自己这边的"),
            ("edit_steps", "撤销只管自己这边的"),
            ("standings", "并完按现在的稿子重新比"),
            ("material_index", INDEX),
            ("material_index_data", INDEX),
            ("material_index_idx", INDEX),
            ("material_index_docsize", INDEX),
            ("material_index_config", INDEX),
            ("translation_index", INDEX),
            ("translation_index_data", INDEX),
            ("translation_index_idx", INDEX),
            ("translation_index_docsize", INDEX),
            ("translation_index_config", INDEX),
        ],
    ];

    /// 加了表就要在这里想清楚两台电脑合并时怎么办。漏了，那边做的事并过来会悄悄不见。
    #[test]
    fn every_table_is_merged_or_says_why_not() {
        let of = |mutable: &[&[Mutable]], append: &[&[Append]]| -> Vec<&str> {
            let mutable = mutable
                .iter()
                .flat_map(|all| all.iter())
                .map(|one| one.name);
            let append = append.iter().flat_map(|all| all.iter()).map(|one| one.name);
            mutable.chain(append).collect()
        };
        let merged = [
            of(&[LIBRARY], &[LIBRARY_APPEND, WORD_LIST_APPEND]),
            of(&[BODY, BOOK], &[BODY_APPEND, BOOK_APPEND, AFTER_BODY]),
        ];
        let formats = [&migrate::LIBRARY, &migrate::BOOK];
        for ((format, merged), left) in formats.into_iter().zip(merged).zip(NOT_MERGED) {
            let dir = ai7_tests::new_data_dir();
            let target = Target {
                path: &dir.join("one.sqlite"),
                copies: &dir,
                low_water: 0,
            };
            let connection = migrate::open(&target, format, Some("号"), &mut |_| {}).unwrap();
            let tables: BTreeSet<String> = connection
                .prepare(
                    "SELECT name FROM sqlite_schema
                     WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                )
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            let left = left.iter().map(|&(table, _)| table);
            let mut known: Vec<String> = merged.into_iter().chain(left).map(Into::into).collect();
            known.sort();
            let known_once: BTreeSet<String> = known.iter().cloned().collect();
            assert_eq!(known.len(), known_once.len(), "有的表写了两处：{known:?}");
            assert_eq!(tables, known_once, "{} 库", format.kind);
        }
    }
}
