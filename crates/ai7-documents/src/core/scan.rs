//! 专项报告和覆盖账接现有的发现存取接口。

use std::collections::BTreeMap;

use ai7_manuscript::{books::book_of, record::refused};
use ai7_marks::findings::{self, Batch, Covered, Disposal, Unit};
use ai7_protocol::{
    error::ServiceError,
    ids::{FindingId, ManuscriptId, TaskId},
    message::Area,
    ops::{
        documents::{Block, DocumentBody, EntryDetail, Section},
        findings::{CoverageStage, CoverageState, Finding, FindingCategory, FindingFate},
    },
    work::{order::GapWhy, standard::SetBy},
};
use ai7_store::{queue::Write, unreadable};
use rusqlite::params;

use super::Draft;
use crate::calc::{Itemized, itemize};

/// 分完卷而尚未开始核对时，覆盖账就能说明每卷为何未核。
pub fn register_volumes(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    task: TaskId,
    volumes: &[Unit<'_>],
    why: &GapWhy,
) -> Result<(), ServiceError> {
    let covered: Vec<_> = volumes
        .iter()
        .copied()
        .map(|unit| Covered {
            stage: CoverageStage::CrossCheck,
            unit,
            state: CoverageState::Unchecked,
            why: Some(why.clone()),
        })
        .collect();
    findings::cover(write, manuscript, task, &covered)
}

/// 完整步骤号由任务引擎登记。由调用者在这一次写入中用现有存盘接口写断点。
pub fn commit_window(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    batch: &Batch,
    covered: &[Covered<'_>],
    checkpoint: impl FnOnce(&mut Write<'_>, &[FindingId]) -> Result<(), ServiceError>,
) -> Result<Vec<FindingId>, ServiceError> {
    let found: bool = write
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM run_steps s JOIN tasks t ON t.id = s.task
         JOIN work_orders o ON o.task=s.task AND o.key=s.order_key
         WHERE o.state='running' AND s.id = ?1 AND s.task = ?2 AND s.state = 'running' AND t.state = 'running')",
            params![batch.step, batch.task.to_string()],
            |row| row.get(0),
        )
        .map_err(unreadable)?;
    if !found {
        return Err(refused("这次核对已停或步骤已变"));
    }
    let ids = findings::record(write, manuscript, batch)?;
    findings::cover(write, manuscript, batch.task, covered)?;
    checkpoint(write, &ids)?;
    Ok(ids)
}

/// 变动去向与通知在一起。读取文档的窗口收到 Documents 后重读发现的最新去向。
pub fn dispose_finding(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    finding: FindingId,
    disposal: &Disposal,
) -> Result<(), ServiceError> {
    findings::dispose(write, manuscript, finding, disposal)?;
    // 重新列出已撤销的依据，同样要让打开着的文档重读。
    write.touch(book_of(write, manuscript)?, Area::Documents)?;
    Ok(())
}

pub fn itemized_report(title: &str, findings: &[Finding]) -> (Draft, Itemized) {
    let stats = itemize(findings);
    let mut by_id = BTreeMap::new();
    for finding in findings {
        by_id.entry(finding.id).or_insert(finding);
    }
    let mut rows: Vec<_> = stats
        .categories
        .iter()
        .map(|one| {
            vec![
                category_name(one.category).to_owned(),
                one.count.to_string(),
            ]
        })
        .collect();
    rows.extend(
        [
            ("列出的条目", stats.items.len() as u32),
            ("全部发现", stats.total),
            ("已合并", stats.merged),
            ("已舍弃", stats.dropped),
            ("已撤销", stats.withdrawn),
            ("待对底本", stats.collate),
            ("未核实", stats.unverified),
            ("低把握、未复核", stats.low),
        ]
        .map(|(name, count)| vec![name.to_owned(), count.to_string()]),
    );
    let mut sections = vec![Section {
        key: "count".into(),
        title: Some("统计".into()),
        set_by: SetBy::Ai7,
        blocks: vec![Block::Table {
            columns: vec!["项目".into(), "数量".into()],
            rows,
        }],
        entry: None,
    }];
    sections.extend(stats.items.iter().map(|id| {
        let one = by_id[id];
        let mut text = one.reason.clone();
        if one.basis.is_none() {
            text.push_str("\n未核实");
        }
        if one.low && one.recheck.is_none() {
            text.push_str("\n低把握，未复核");
        }
        if one.fate == FindingFate::Collate {
            text.push_str("\n待对底本");
        }
        Section {
            key: id.to_string(),
            title: Some(category_name(one.category).to_owned()),
            set_by: SetBy::Ai7,
            blocks: vec![Block::Item {
                finding: *id,
                seen: one.seen.clone(),
                text,
            }],
            entry: Some(EntryDetail {
                findings: vec![*id],
                seen: one.seen.iter().chain(&one.related).cloned().collect(),
                ..EntryDetail::default()
            }),
        }
    }));
    (
        Draft {
            title: title.to_owned(),
            body: DocumentBody { sections },
        },
        stats,
    )
}

fn category_name(category: FindingCategory) -> &'static str {
    match category {
        FindingCategory::Typo => "错别字",
        FindingCategory::Wording => "用词和语法",
        FindingCategory::Punctuation => "标点和数字用法",
        FindingCategory::Format => "体例",
        FindingCategory::Naming => "称谓和名称",
        FindingCategory::Plot => "情节和逻辑",
        FindingCategory::Timeline => "时间",
        FindingCategory::Character => "人物设定",
        FindingCategory::Fact => "事实存疑",
        FindingCategory::Other => "其他",
    }
}

/// 正文只引用发现号，详情保留在同一节的依据里。冲突各方、孤证都按原号查，不拿归并标题替换它们。
pub fn group_findings(
    mut prepared: super::PreparedDraft,
    known: &[FindingId],
    groups: &[crate::calc::Point<FindingId>],
) -> Result<super::PreparedDraft, crate::calc::PlacedTwice<FindingId>> {
    regroup_body(&mut prepared.draft, known, groups)?;
    Ok(prepared)
}

fn regroup_body(
    draft: &mut Draft,
    known: &[FindingId],
    groups: &[crate::calc::Point<FindingId>],
) -> Result<(), crate::calc::PlacedTwice<FindingId>> {
    let merged = crate::calc::merge(known, groups)?;
    let sections = &mut draft.body.sections;
    sections.retain(|section| !is_other(section));
    for entry in sections.iter_mut().filter_map(|s| s.entry.as_mut()) {
        entry.findings.clear();
    }
    let mut missing = merged.other;
    for group in merged.points {
        if let Some(section) = sections.iter_mut().find(|one| one.key == group.title) {
            section
                .entry
                .get_or_insert_default()
                .findings
                .extend(group.ids);
        } else {
            missing.extend(group.ids);
        }
    }
    if !missing.is_empty() {
        let mut key = String::from("other");
        while sections.iter().any(|one| one.key == key) {
            key.push('_');
        }
        sections.push(Section {
            key,
            title: Some("其他（归并时漏列）".into()),
            set_by: SetBy::Ai7,
            blocks: vec![Block::Paragraph {
                text: format!("还有 {} 条发现未归入要点，见本节依据。", missing.len()),
            }],
            entry: Some(EntryDetail {
                findings: missing,
                ..EntryDetail::default()
            }),
        });
    }
    Ok(())
}

pub(super) fn is_other(s: &Section) -> bool {
    s.set_by == SetBy::Ai7
        && s.key.starts_with("other")
        && s.title.as_deref() == Some("其他（归并时漏列）")
}

/// 整稿拼好以后按照原先的归属重排。撤掉的一节也不能带走它的发现。
pub(super) fn regroup(old: &Draft, reply: &mut super::PreparedDraft) {
    super::writing::check_findings(&mut reply.draft, &mut reply.retry, &mut reply.notices);
    if !reply.retry.is_empty() {
        return;
    }
    // 编辑改定的重复编号只提醒。对编号时只算一次，回填后保留各节列明的出处。
    let mut editor = BTreeMap::new();
    // 新稿明确交来的归属优先；旧节被替换时未再列出的编号仍保留。
    let mut known = Vec::new();
    let mut groups = Vec::new();
    let mut assigned = std::collections::BTreeSet::new();
    for section in &reply.draft.body.sections {
        if let Some(entry) = &section.entry {
            known.extend_from_slice(&entry.findings);
            if !is_other(section) {
                if section.set_by == SetBy::Editor {
                    editor.insert(section.key.clone(), entry.findings.clone());
                }
                let ids = entry
                    .findings
                    .iter()
                    .copied()
                    .filter(|id| assigned.insert(*id))
                    .collect();
                groups.push(crate::calc::Point {
                    title: section.key.clone(),
                    ids,
                });
            }
        }
    }
    for section in &old.body.sections {
        if let Some(entry) = &section.entry {
            known.extend_from_slice(&entry.findings);
            if !is_other(section) {
                groups.push(crate::calc::Point {
                    title: section.key.clone(),
                    ids: entry
                        .findings
                        .iter()
                        .filter(|id| !assigned.contains(*id))
                        .copied()
                        .collect(),
                });
            }
        }
    }
    let mut seen = std::collections::BTreeSet::new();
    known.retain(|id| seen.insert(*id));
    if known.is_empty() {
        return;
    }
    if regroup_body(&mut reply.draft, &known, &groups).is_err() {
        reply.retry.push("发现归并".into());
        return;
    }
    for section in &mut reply.draft.body.sections {
        if let Some(ids) = editor.remove(&section.key)
            && let Some(entry) = &mut section.entry
        {
            for id in ids {
                if !entry.findings.contains(&id) {
                    entry.findings.push(id);
                }
            }
        }
    }
}
