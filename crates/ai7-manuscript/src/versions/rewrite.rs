//! 把现在的稿件整个换成另一个样子，段号、先后、分章一样不差。
//!
//! 只动不一样的段。写完再读一遍核对，对不上就报错，整个事务退回。

use std::collections::{HashMap, HashSet};

use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, ParagraphId},
};
use ai7_store::{parse, queue::Write, unreadable};
use rusqlite::Connection;

use super::order;
use crate::{
    paragraphs::{self, PARTS, Paragraph, Part},
    record::{name, refused},
};

/// 从 `now` 改成 `then`。返回动过字、加回来或者停用了的段。
pub(super) fn rewrite(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    now: &[Paragraph],
    then: &[Paragraph],
) -> Result<Vec<ParagraphId>, ServiceError> {
    let old: HashMap<ParagraphId, &Paragraph> = now.iter().map(|one| (one.id, one)).collect();
    let new: HashSet<ParagraphId> = then.iter().map(|one| one.id).collect();
    let mut touched = Vec::new();
    let mut unknown: HashSet<ParagraphId> = HashSet::new();
    for one in then {
        let chapter = match old.get(&one.id) {
            Some(before) if before.content_hash() == one.content_hash() => continue,
            Some(before) => before.chapter.clone(),
            None if paragraphs::retired(write, manuscript, one.id)?.is_some() => {
                paragraphs::revive(write, one.id)?;
                None
            }
            None => {
                unknown.insert(one.id);
                touched.push(one.id);
                continue;
            }
        };
        // 章一起放到最后再挪，这里照旧。
        let content = Paragraph {
            chapter,
            ..one.clone()
        };
        paragraphs::replace(write, manuscript, &content)?;
        touched.push(one.id);
    }
    for part in PARTS {
        reorder(write, manuscript, part, then, &unknown)?;
    }
    for one in then {
        let before = old.get(&one.id).and_then(|before| before.chapter.as_ref());
        if one.chapter.is_some() && one.chapter.as_ref() != before {
            paragraphs::set_chapter(write, manuscript, one.id, one.chapter.as_ref())?;
        }
    }
    let kept: HashSet<ParagraphId> = then
        .iter()
        .filter(|one| one.chapter.is_some())
        .map(|one| one.id)
        .collect();
    for one in now {
        // 这一章已经挪到别的段的，这里什么也不会去掉。
        if one.chapter.is_some() && !kept.contains(&one.id) {
            paragraphs::set_chapter(write, manuscript, one.id, None)?;
        }
        if !new.contains(&one.id) {
            paragraphs::retire(write, one.id)?;
            touched.push(one.id);
        }
    }
    if paragraphs::all(write, manuscript)? != then {
        return Err(refused("the rewritten manuscript is not what it should be"));
    }
    Ok(touched)
}

const PLACED: &str =
    "SELECT id FROM paragraphs WHERE manuscript = ?1 AND part = ?2 ORDER BY place, id";

/// 这一部分现在依次是哪几段。加回来的段在它原来的地方。
fn placed(
    connection: &Connection,
    manuscript: ManuscriptId,
    part: Part,
) -> Result<Vec<ParagraphId>, ServiceError> {
    let mut query = connection.prepare_cached(PLACED).map_err(unreadable)?;
    let mut rows = query
        .query([manuscript.to_string(), name(&part)])
        .map_err(unreadable)?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        ids.push(parse(&row.get::<_, String>(0).map_err(unreadable)?)?);
    }
    Ok(ids)
}

/// 把这一部分排成 `then` 的先后，没有的段加上。只挪非挪不可的。
fn reorder(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    part: Part,
    then: &[Paragraph],
    unknown: &HashSet<ParagraphId>,
) -> Result<(), ServiceError> {
    let wanted: Vec<&Paragraph> = then.iter().filter(|one| one.part == part).collect();
    let ids: Vec<ParagraphId> = wanted.iter().map(|one| one.id).collect();
    let moved = order::moved(&placed(write, manuscript, part)?, &ids);
    let mut previous = None;
    let mut at = 0;
    while let Some(one) = wanted.get(at) {
        if unknown.contains(&one.id) {
            let run = wanted[at..]
                .iter()
                .take_while(|one| unknown.contains(&one.id));
            let run: Vec<Paragraph> = run
                .map(|one| Paragraph {
                    chapter: None,
                    ..(*one).clone()
                })
                .collect();
            paragraphs::insert(write, manuscript, previous, &run)?;
            at += run.len();
        } else {
            if moved.contains(&one.id) {
                paragraphs::move_after(write, manuscript, one.id, previous)?;
            }
            at += 1;
        }
        previous = Some(wanted[at - 1].id);
    }
    Ok(())
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[PLACED];
