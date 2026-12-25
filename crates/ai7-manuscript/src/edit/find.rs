//! 全书查找，和全部替换。两样用同一次查找，所以预览的处数就是会替换的处数，另去掉表格里只读的。

use ai7_protocol::{
    error::{EditInvalid, ServiceError},
    ids::{ManuscriptId, ParagraphId, VersionId},
    message::{Area, DataVersion},
    ops::manuscript::{
        EditChange, EditKind, FindInManuscript, FindText, FoundInManuscript, FoundText, ReplaceAll,
        TextChange,
    },
    page::{Cursor, Page},
    position::Position,
};
use ai7_store::{
    parse,
    queue::{Write, version},
    unreadable,
};
use ai7_text::{TextRange, clusters};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Map;

use super::{Edited, invalid, make};
use crate::{
    books::book_of,
    paragraphs::{PARTS, Paragraph},
    record::{PAGE, expect, from, name},
    versions::{self, Content, NewVersion, VersionInfo, VersionKind},
};

/// 结果里前后各带几个字。
const AROUND: usize = 12;

const TEXTS: &str = "SELECT id, level, text, attrs, place FROM paragraphs
     WHERE manuscript = ?1 AND part = ?2 AND place >= ?3 ORDER BY place, id";

/// 从头找。
const START: (usize, i64) = (0, i64::MIN);

/// 要找的字，按分不分大小写摆成一样的写法。
struct Wanted {
    letters: Vec<char>,
    match_case: bool,
}

impl Wanted {
    fn new(find: &FindText) -> Self {
        let mut wanted = Self {
            letters: Vec::new(),
            match_case: find.match_case,
        };
        wanted.letters = find.text.chars().map(|one| wanted.fold(one)).collect();
        wanted
    }

    /// 一个字还是一个字，位置才数得准。
    fn fold(&self, one: char) -> char {
        if self.match_case {
            return one;
        }
        let mut lower = one.to_lowercase();
        match (lower.next(), lower.next()) {
            (Some(lower), None) => lower,
            _ => one,
        }
    }

    /// 这一段里的每一处，不重叠。只切到一个字的一半的不算。
    fn hits(&self, text: &str) -> Vec<TextRange> {
        let Some(first) = self.letters.first() else {
            return Vec::new();
        };
        if !text.chars().any(|one| self.fold(one) == *first) {
            return Vec::new();
        }
        let letters: Vec<char> = text.chars().map(|one| self.fold(one)).collect();
        let mut starts = Vec::with_capacity(letters.len() + 1);
        let mut at = 0;
        for one in text.chars() {
            starts.push(at);
            at += one.len_utf16() as u32;
        }
        starts.push(at);
        let mut edges: Option<Vec<u32>> = None;
        let mut hits = Vec::new();
        let mut nth = 0;
        while nth + self.letters.len() <= letters.len() {
            let end = nth + self.letters.len();
            if letters[nth..end] == self.letters {
                let range = TextRange::new(starts[nth], starts[end]);
                let edges = edges.get_or_insert_with(|| edges_of(text));
                let whole = |at| edges.binary_search(&at).is_ok();
                if whole(range.start) && whole(range.end) {
                    hits.push(range);
                    nth = end;
                    continue;
                }
            }
            nth += 1;
        }
        hits
    }
}

/// 每个完整的字从哪里起，连同末尾。
fn edges_of(text: &str) -> Vec<u32> {
    let mut edges = vec![0];
    edges.extend(clusters(text).map(|one| one.end));
    edges
}

/// 按正文、脚注、尾注的先后，从 `from`（第几部分、段的位置）那一段起，把找到的一段一段交给 `each`，
/// 连同它在哪里。`each` 返回 `false` 就不再找。
fn search(
    connection: &Connection,
    manuscript: ManuscriptId,
    find: &FindText,
    from: (usize, i64),
    mut each: impl FnMut(Paragraph, Vec<TextRange>, (usize, i64)) -> Result<bool, ServiceError>,
) -> Result<(), ServiceError> {
    let wanted = Wanted::new(find);
    let mut query = connection.prepare_cached(TEXTS).map_err(unreadable)?;
    for (nth, part) in PARTS.into_iter().enumerate().skip(from.0) {
        let place = if nth == from.0 { from.1 } else { START.1 };
        let mut rows = query
            .query(params![manuscript.to_string(), name(&part), place])
            .map_err(unreadable)?;
        while let Some(row) = rows.next().map_err(unreadable)? {
            let text: String = row.get(2).map_err(unreadable)?;
            let hits = wanted.hits(&text);
            if hits.is_empty() {
                continue;
            }
            let one = Paragraph {
                id: parse(&row.get::<_, String>(0).map_err(unreadable)?)?,
                part,
                level: row.get(1).map_err(unreadable)?,
                text,
                attrs: row.get(3).map_err(unreadable)?,
                chapter: None,
            };
            if !each(one, hits, (nth, row.get(4).map_err(unreadable)?))? {
                return Ok(());
            }
        }
    }
    Ok(())
}

/// 下一页从哪里接着找。总数头一页已经数好，后面的页不用再把全书找一遍。
#[derive(Clone, Copy, Serialize, Deserialize)]
struct Next {
    version: DataVersion,
    total: usize,
    from: (usize, i64),
    /// 从那一段起，前面几处已经给过了。
    given: usize,
}

/// 全书一共几处，和其中一页。什么也没有填，就是一处也没有。稿件变过以后，旧的游标从头再来。
pub fn find(
    connection: &mut Connection,
    asked: &FindInManuscript,
) -> Result<(FoundInManuscript, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let version = version(&now, None, Area::Text)?;
    let after: Option<Next> = from(asked.after.as_ref(), None)?;
    let after = after.filter(|after| after.version == version);
    let (start, given) = after.map_or((START, 0), |after| (after.from, after.given));
    let (mut total, mut items, mut next) = (0, Vec::new(), None);
    let each = |paragraph: Paragraph, hits: Vec<TextRange>, from| {
        total += hits.len();
        if next.is_some() {
            return Ok(true);
        }
        let edges = edges_of(&paragraph.text);
        let given = if from == start { given } else { 0 };
        for (nth, hit) in hits.into_iter().enumerate().skip(given) {
            if items.len() == PAGE {
                next = Some((from, nth));
                break;
            }
            items.push(found(&paragraph, hit, &edges));
        }
        // 总数已经知道的，找够一页就停。
        Ok(next.is_none() || after.is_none())
    };
    search(&now, asked.manuscript, &asked.find, start, each)?;
    let total = after.map_or(total, |after| after.total);
    let next = next.map(|(from, given)| Next {
        version,
        total,
        from,
        given,
    });
    let page = Page {
        items,
        unreadable: Vec::new(),
        next: next.map(|next| Cursor(serde_json::to_string(&next).expect("都能写成 JSON"))),
    };
    let total = total as u32;
    Ok((FoundInManuscript { total, page }, version))
}

fn found(paragraph: &Paragraph, hit: TextRange, edges: &[u32]) -> FoundText {
    let slice = |start, end| {
        let text = TextRange::new(start, end).slice(&paragraph.text);
        text.expect("都落在完整的字上").to_owned()
    };
    let nth = |at| edges.partition_point(|edge| *edge < at);
    let (start, end) = (nth(hit.start), nth(hit.end));
    FoundText {
        position: Position {
            paragraph: paragraph.id,
            start: hit.start,
            end: hit.end,
        },
        before: slice(edges[start.saturating_sub(AROUND)], hit.start),
        text: slice(hit.start, hit.end),
        after: slice(hit.end, edges[(end + AROUND).min(edges.len() - 1)]),
    }
}

/// 全书替换，算一步。先存一版，再逐处换。表格里的只读，不换；一处也没有可换的，什么都不写。
pub fn replace_all(write: &mut Write<'_>, asked: &ReplaceAll) -> Result<Edited, ServiceError> {
    book_of(write, asked.manuscript)?;
    expect(write, Area::Text, asked.base)?;
    let mut hits: Vec<(ParagraphId, Vec<TextRange>)> = Vec::new();
    search(
        write,
        asked.manuscript,
        &asked.find,
        START,
        |paragraph, mut found, _| {
            // 本来就是要换成的样子的，不算动过。
            found.retain(|hit| hit.slice(&paragraph.text) != Ok(asked.with.as_str()));
            if !found.is_empty() && paragraph.cell()?.is_none() {
                hits.push((paragraph.id, found));
            }
            Ok(true)
        },
    )?;
    if hits.is_empty() {
        return Err(invalid(EditInvalid::NoChanges));
    }
    let kept = NewVersion {
        manuscript: asked.manuscript,
        base: version(write, None, Area::Versions)?,
        info: VersionInfo {
            id: VersionId::random(),
            kind: VersionKind::BeforeReplace,
            name: "全部替换以前".into(),
            note: None,
            previous: None,
            round: None,
            detail: Map::new(),
        },
        content: Content::Current { text: asked.base },
        created_at: None,
    };
    versions::save(write, &kept)?;
    // 一段里从后往前换，前面的位置才不动。
    let changes = hits.into_iter().flat_map(|(paragraph, found)| {
        found.into_iter().rev().map(move |hit| {
            EditChange::Text(TextChange {
                paragraph,
                start: hit.start,
                end: hit.end,
                text: asked.with.clone(),
                // 只换找到的字，紧挨在前面的注号留在原处。
                before_anchors: false,
            })
        })
    });
    make(
        write,
        asked.manuscript,
        asked.intent,
        EditKind::ReplaceAll,
        changes,
    )
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[TEXTS];

#[cfg(test)]
mod tests {
    use super::*;

    fn hits(text: &str, find: &str, match_case: bool) -> Vec<(u32, u32)> {
        let text_of = FindText {
            text: find.into(),
            match_case,
        };
        let hits = Wanted::new(&text_of).hits(text);
        hits.into_iter().map(|one| (one.start, one.end)).collect()
    }

    #[test]
    fn matches_are_whole_characters_that_do_not_overlap() {
        assert_eq!(hits("甲甲甲甲甲", "甲甲", true), [(0, 2), (2, 4)]);
        assert_eq!(hits("𠮷甲𠮷甲", "甲", true), [(2, 3), (5, 6)]);
        // 不把带符号的字拆开。
        assert_eq!(hits("cafe\u{301} cafe", "cafe", true), [(6, 10)]);
        assert_eq!(hits("甲", "", true), []);
        assert_eq!(hits("甲", "甲乙", true), []);
        assert_eq!(hits("a.b axb", "a.b", true), [(0, 3)]);
    }

    #[test]
    fn letter_case_counts_only_when_asked() {
        assert_eq!(hits("AI ai Ai ＡＩ", "ai", true), [(3, 5)]);
        assert_eq!(hits("AI ai Ai ＡＩ", "ai", false), [(0, 2), (3, 5), (6, 8)]);
        // 小写写成两个字的，位置也不错开。
        assert_eq!(hits("İA", "a", false), [(1, 2)]);
    }
}
