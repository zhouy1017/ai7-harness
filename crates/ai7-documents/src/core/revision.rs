//! 小改沿用，大改交回通读。按改动更新和改分后重写都先拼成候选稿，再走统一交稿核对。
use super::{ChangedParagraph, Draft, Notice, PreparedDraft, update_material};
use crate::calc::{self, Relies, Scored, Update};
use ai7_archive::BookVerdict;
use ai7_protocol::{ops::documents::Block, work::standard::SetBy};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, PartialEq)]
pub enum Refresh {
    Keep,
    Update(Value),
    Reread,
}

/// 只给旧结论、旧新段落和位置。判级用底账的结果。
pub fn refresh(
    verdict: BookVerdict,
    old: &[(&str, &str)],
    changed: &[ChangedParagraph<'_>],
) -> Refresh {
    match verdict {
        BookVerdict::Keep => Refresh::Keep,
        BookVerdict::Redo => Refresh::Reread,
        BookVerdict::Update => Refresh::Update(update_material(old, changed)),
    }
}

/// 请求重写之前先列出要交给写作者的节，和拼稿时采用同一份规则。
pub fn comment_sections(
    old: &Draft,
    relies: &BTreeMap<String, Relies>,
    changes: &calc::Changed,
    now: &Scored,
) -> BTreeSet<String> {
    let mut wanted = calc::affected(&old.body, relies, changes);
    for section in &old.body.sections {
        if section.set_by != SetBy::Editor
            && let Some(mut on) = relies.get(&section.key).cloned()
            && !super::publication::normalize_relies(&mut on, now)
        {
            wanted.insert(section.key.clone());
        }
    }
    if changes.conclusion {
        for section in &old.body.sections {
            if section.set_by != SetBy::Editor
                && super::writing::visible_words(section).iter().any(|p| {
                    super::publication::contradiction(p.text, now.sheet.conclusion).is_some()
                })
            {
                wanted.insert(section.key.clone());
            }
        }
    }
    wanted.retain(|key| {
        !old.body
            .sections
            .iter()
            .any(|s| s.key == *key && super::scan::is_other(s))
    });
    wanted
}

/// 只有算分程序判定受影响的节可替换，编辑锁定和不相关的节原样留下。
pub fn rewrite_comments(
    old: &Draft,
    relies: &BTreeMap<String, Relies>,
    before: &Scored,
    now: &Scored,
    mut reply: PreparedDraft,
) -> PreparedDraft {
    let changes = calc::changed(&before.sheet, &now.sheet);
    let wanted = comment_sections(old, relies, &changes, now);
    // 已撤销的项会影响旧节，但新方案里不可能再为它写一条评语。
    reply.changed_items = Some(
        changes
            .items
            .into_iter()
            .filter(|key| now.sheet.items.iter().any(|item| item.key == *key))
            .collect(),
    );
    reply.relies.retain(|key, _| wanted.contains(key));
    splice(old, &wanted, &mut reply);
    for (key, on) in relies {
        if reply.retained.contains(key) {
            reply.relies.insert(key.clone(), on.clone());
        }
    }
    super::scan::regroup(old, &mut reply);
    check_coverage(&mut reply);
    reply
}

fn splice(old: &Draft, wanted: &BTreeSet<String>, reply: &mut PreparedDraft) {
    let mut spliced = calc::splice(&old.body, wanted, &reply.draft.body.sections);
    // 旧版把提示放进标题。只清理重写后从旧稿继承的前缀，不动编辑定稿和新标题。
    for section in &mut spliced.body.sections {
        if !spliced.rewritten.contains(&section.key)
            || reply.draft.body.sections.iter().any(|s| {
                s.key == section.key && s.title.as_ref().is_some_and(|t| !t.trim().is_empty())
            })
        {
            continue;
        }
        if let Some(title) = section.title.as_deref()
            && let Some(rest) = title.strip_prefix("沿用旧稿结论，未复核")
            && (rest.is_empty() || rest.starts_with(' '))
        {
            section.title = (!rest.trim().is_empty()).then(|| rest.trim_start().to_owned());
        }
    }
    reply.retained = old
        .body
        .sections
        .iter()
        .filter(|s| !wanted.contains(&s.key))
        .map(|s| s.key.clone())
        .collect();
    reply.relies.retain(|key, _| !reply.retained.contains(key));
    reply.retry.extend(spliced.missing);
    // 局部改稿从不替换旧标题，也不沿用本次答复里未采用的标题问题。
    reply.title_by = SetBy::Editor;
    reply.retry_title = false;
    reply.notices.retain(|n| n.section != "标题");
    reply.draft = Draft {
        title: old.title.clone(),
        body: spliced.body,
    };
}

pub struct Revision {
    pub prepared: PreparedDraft,
    pub unreviewed: BTreeSet<String>,
    pub editor_kept: BTreeSet<String>,
}

/// 一节对应一条旧结论。漏答、矛盾、或引文所在段已变却没有新依据，均明确标未复核。
pub fn revise(
    old: &Draft,
    changed: &[ChangedParagraph<'_>],
    answers: &[(String, Update)],
    mut reply: PreparedDraft,
) -> Revision {
    let keys: Vec<_> = old
        .body
        .sections
        .iter()
        .map(|one| one.key.clone())
        .collect();
    let settled = calc::updated(&keys, answers);
    let touched: BTreeSet<_> = changed
        .iter()
        .filter_map(|one| one.old.map(|p| p.paragraph()))
        .collect();
    let mut unreviewed: BTreeSet<_> = settled
        .insufficient
        .into_iter()
        .chain(settled.not_updated)
        .collect();
    let mut editor_kept = BTreeSet::new();
    let mut wanted = BTreeSet::new();
    let mut withdrawn = BTreeSet::new();
    for one in &old.body.sections {
        let changed_quote = one.entry.iter().flat_map(|entry| &entry.seen)
            .any(|q| touched.contains(&q.at.paragraph)) || one.blocks.iter().any(|block| {
                matches!(block, Block::Quote { at: Some(at), .. } if touched.contains(&at.paragraph))
                    || matches!(block, Block::Item { seen:Some(q),.. } if touched.contains(&q.at.paragraph))
            });
        let revise = settled.revised.contains(&one.key);
        let remove = settled.withdrawn.contains(&one.key);
        if one.set_by == SetBy::Editor && (revise || remove || changed_quote) {
            editor_kept.insert(one.key.clone());
            unreviewed.insert(one.key.clone());
        } else if remove {
            withdrawn.insert(one.key.clone());
        } else if revise {
            wanted.insert(one.key.clone());
        } else if changed_quote {
            unreviewed.insert(one.key.clone());
        }
    }
    let additions: Vec<_> = reply
        .draft
        .body
        .sections
        .iter()
        .filter(|one| !keys.contains(&one.key))
        .cloned()
        .collect();
    splice(old, &wanted, &mut reply);
    reply
        .draft
        .body
        .sections
        .retain(|s| !withdrawn.contains(&s.key));
    reply.draft.body.sections.extend(additions);
    for one in &mut reply.draft.body.sections {
        if unreviewed.contains(&one.key) {
            reply
                .notices
                .push(Notice::new(&one.key, "", "沿用旧稿结论，未复核"));
            let mut unchecked = Vec::new();
            for block in &mut one.blocks {
                if let Block::Item { seen, .. } = block
                    && seen
                        .as_ref()
                        .is_some_and(|q| touched.contains(&q.at.paragraph))
                    && let Some(q) = seen.take()
                {
                    reply.notices.push(Notice::new(
                        &one.key,
                        &q.quote,
                        "原文有变，引文核不上，未核实",
                    ));
                    unchecked.push(q);
                }
                if let Block::Quote { text, at, verified } = block
                    && at.is_some_and(|p| touched.contains(&p.paragraph))
                {
                    *verified = false;
                    *at = None;
                    reply
                        .notices
                        .push(Notice::new(&one.key, text, "原文有变，引文核不上"));
                }
            }
            if let Some(entry) = &mut one.entry {
                entry.seen.retain(|q| {
                    let keep = !touched.contains(&q.at.paragraph);
                    if !keep {
                        unchecked.push(q.clone());
                        reply
                            .notices
                            .push(Notice::new(&one.key, &q.quote, "原文有变，引文核不上"));
                    }
                    keep
                });
            }
            if one.set_by == SetBy::Editor {
                super::writing::keep_unverified(one, unchecked);
            }
        }
    }
    super::scan::regroup(old, &mut reply);
    check_coverage(&mut reply);
    Revision {
        prepared: reply,
        unreviewed,
        editor_kept,
    }
}

pub(super) fn check_coverage(reply: &mut PreparedDraft) {
    if reply.read_through {
        return;
    }
    for line in calc::absence_claims(&reply.draft.title, false) {
        reply.notices.push(Notice::new(
            "标题",
            &line,
            "未通读，不能断言全书没有，未复核",
        ));
        reply.retry_title |= reply.title_by != SetBy::Editor;
    }
    for section in &reply.draft.body.sections {
        for line in super::writing::section_passages(section)
            .iter()
            .flat_map(|p| calc::absence_claims(p.text, false))
        {
            reply.notices.push(Notice::new(
                &section.key,
                &line,
                "未通读，不能断言全书没有，未复核",
            ));
            if section.set_by != SetBy::Editor && !reply.retry.contains(&section.key) {
                reply.retry.push(section.key.clone());
            }
        }
    }
}
