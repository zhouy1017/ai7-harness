//! 小改沿用，大改交回通读。按改动更新和改分后重写都先拼成候选稿，再走统一交稿核对。
use super::{ChangedParagraph, Draft, PreparedDraft, update_material};
use crate::calc::{self, Relies, Scored, Update};
use ai7_archive::BookVerdict;
use ai7_protocol::work::standard::SetBy;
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

/// 只有算分程序判定受影响的节可替换，编辑锁定和不相关的节原样留下。
pub fn rewrite_comments(
    old: &Draft,
    relies: &BTreeMap<String, Relies>,
    before: &Scored,
    now: &Scored,
    mut reply: PreparedDraft,
) -> PreparedDraft {
    let wanted = calc::affected(&old.body, relies, &calc::changed(&before.sheet, &now.sheet));
    splice(old, &wanted, &mut reply);
    reply
}

fn splice(old: &Draft, wanted: &BTreeSet<String>, reply: &mut PreparedDraft) {
    let spliced = calc::splice(&old.body, wanted, &reply.draft.body.sections);
    reply.retry.extend(spliced.missing);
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
        let changed_quote=one.entry.iter().flat_map(|entry|&entry.seen).any(|q|touched.contains(&q.at.paragraph))
            || one.blocks.iter().any(|block|matches!(block,ai7_protocol::ops::documents::Block::Quote{at:Some(at),..} if touched.contains(&at.paragraph)));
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
        if unreviewed.contains(&one.key) && one.set_by != SetBy::Editor {
            let label = "沿用旧稿结论，未复核";
            let title = one.title.get_or_insert_default();
            if !title.starts_with(label) {
                *title = format!("{label} {title}").trim_end().into();
            }
        }
    }
    Revision {
        prepared: reply,
        unreviewed,
        editor_kept,
    }
}
