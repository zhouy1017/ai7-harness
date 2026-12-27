//! 读：一页发现，总览上的几组数。

use ai7_manuscript::{
    books::book_of,
    record::{self, FETCH, Page, json, known_format, name, named},
};
use ai7_protocol::{
    error::ServiceError,
    ids::ParagraphId,
    message::{Area, DataVersion},
    ops::findings::{
        CategoryCount, FateCount, Finding, FindingCategory, FindingCounts, FindingFate,
        FindingView, ReadFindingCounts, ReadFindings, ViewCount,
    },
    position::Position,
    work::standard::Quoted,
};
use ai7_store::{parse, unreadable};
use rusqlite::{Connection, Row, params};
use serde::Serialize;

use super::{Layout, Marked, live, versions};

/// 最后一次复审怎么说。
macro_rules! verdict {
    () => {
        "(SELECT verdict FROM finding_checks WHERE finding = f.id ORDER BY at DESC, seq DESC LIMIT 1)"
    };
}
/// 能成批处理的：机械类、引文逐字对上、有建议改法，还没有另定去向。
macro_rules! batch {
    () => {
        "(f.mechanical AND NOT f.loose AND f.quote IS NOT NULL AND f.fix IS NOT NULL
             AND f.fate IN ('open', 'landed'))"
    };
}
/// 复审拿不准的也按低把握显示。
macro_rules! low {
    () => {
        concat!("(f.low OR coalesce(", verdict!(), ", '') = 'unsure')")
    };
}
/// 没能定位的排在最后。
macro_rules! rank {
    () => {
        "CASE WHEN f.quote IS NULL THEN 3 ELSE CASE coalesce(p.part, r.part)
             WHEN 'body' THEN 0 WHEN 'footnote' THEN 1 ELSE 2 END END"
    };
}
macro_rules! place {
    () => {
        "CASE WHEN f.quote IS NULL THEN 0 ELSE coalesce(p.place, r.place, 0) END"
    };
}
/// 现在在哪一段、第几个字：落了稿的跟着标记。
macro_rules! paragraph {
    () => {
        "coalesce(m.paragraph, f.paragraph)"
    };
}
macro_rules! start {
    () => {
        "coalesce(m.range_start, f.range_start, 0)"
    };
}

const PAGE: &str = concat!(
    "SELECT f.id, f.task, f.category, f.chapter, f.paragraph, f.range_start, f.range_end, f.quote,
         f.related, f.reason, f.fix, f.basis, f.standard, f.sureness, ",
    low!(),
    ", ",
    batch!(),
    ", ",
    verdict!(),
    ", f.fate, x.went, x.reason, m.id, m.state,
         (SELECT s.fate FROM standings AS s WHERE s.result = f.id AND s.version =
             (SELECT id FROM versions WHERE manuscript = ?1
              ORDER BY created_at DESC, seq DESC LIMIT 1)),
         f.model, json_extract(t.frozen, '$.round'), f.at, f.format, f.mechanical, ",
    live!(),
    ", ",
    rank!(),
    ", ",
    place!(),
    ", ",
    paragraph!(),
    ", ",
    start!(),
    ", m.paragraph, m.range_start, m.range_end, m.quote, m.placed
     FROM findings AS f
     JOIN tasks AS t ON t.id = f.task
     LEFT JOIN finding_fates AS x ON x.seq = (SELECT seq FROM finding_fates
         WHERE finding = f.id ORDER BY at DESC, seq DESC LIMIT 1)
     LEFT JOIN marks AS m ON x.fate = 'landed' AND m.id = x.went
     LEFT JOIN paragraphs AS p ON p.id = coalesce(m.paragraph, f.paragraph)
     LEFT JOIN retired_paragraphs AS r ON r.id = coalesce(m.paragraph, f.paragraph)
     WHERE (?2 IS NULL OR f.id IN (SELECT value FROM json_each(?2)))
         AND (?3 IS NULL OR f.quote IS NOT NULL AND ",
    paragraph!(),
    " IN (SELECT value FROM json_each(?3)))
         AND (?4 IS NULL OR f.category IN (SELECT value FROM json_each(?4)))
         AND (?5 IS NULL OR f.sureness IN (SELECT value FROM json_each(?5)))
         AND (?6 IS NULL OR f.fate IN (SELECT value FROM json_each(?6)))
         AND (?7 IS NULL OR m.state IN (SELECT value FROM json_each(?7)))
         AND (?8 IS NULL OR CASE WHEN f.model IS NULL THEN 'rules' ELSE 'model' END
             IN (SELECT value FROM json_each(?8)))
         AND (?9 IS NULL OR f.task = ?9)
         AND (?10 IS NULL OR ",
    low!(),
    " = ?10)
         AND CASE ?11 WHEN 'with_author' THEN ",
    live!(),
    " AND NOT f.mechanical WHEN 'by_chapter' THEN ",
    live!(),
    " WHEN 'batch' THEN ",
    batch!(),
    " ELSE 1 END
         AND (",
    rank!(),
    ", ",
    place!(),
    ", coalesce(",
    paragraph!(),
    ", ''), ",
    start!(),
    ", f.id) > (?12, ?13, ?14, ?15, ?16)
     ORDER BY ",
    rank!(),
    ", ",
    place!(),
    ", coalesce(",
    paragraph!(),
    ", ''), ",
    start!(),
    ", f.id LIMIT ?17"
);

/// 空的是都要。
fn any_of<T: Serialize>(wanted: &[T]) -> Option<String> {
    (!wanted.is_empty()).then(|| serde_json::to_string(wanted).expect("条件都能写成 JSON"))
}

/// 一页发现，按稿件先后，没能定位的在最后。版本号是发现、标记、正文三个分区之和。
pub fn page(
    connection: &mut Connection,
    asked: &ReadFindings,
) -> Result<(Page<Finding>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let version = versions(&now, &[Area::Findings, Area::Marks, Area::Text])?;
    let (rank, place, paragraph, start, last): (i64, i64, String, i64, String) = record::from(
        asked.after.as_ref(),
        (-1, 0, String::new(), 0, String::new()),
    )?;
    let layout = Layout::read(&now, asked.manuscript)?;
    let filter = &asked.filter;
    // 按现在的章筛：要哪几章，就是要那几章里现在的段。
    let inside: Vec<ParagraphId> = layout
        .paragraphs
        .iter()
        .filter(|p| p.chapter.is_some_and(|c| filter.chapters.contains(&c)))
        .map(|p| p.id)
        .collect();
    let inside = (!filter.chapters.is_empty())
        .then(|| serde_json::to_string(&inside).expect("编号都能写成 JSON"));
    let states: Vec<String> = filter.states.iter().map(name).collect();
    let mut query = now.prepare_cached(PAGE).map_err(unreadable)?;
    let rows = query
        .query(params![
            asked.manuscript.to_string(),
            any_of(&filter.ids),
            inside,
            any_of(&filter.categories),
            any_of(&filter.sureness),
            any_of(&filter.fates),
            any_of(&states),
            any_of(&filter.origins),
            filter.task.map(|task| task.to_string()),
            filter.low,
            asked.view.map(|view| name(&view)),
            rank,
            place,
            paragraph,
            start,
            last,
            FETCH
        ])
        .map_err(unreadable)?;
    let key = |row: &Row<'_>| {
        Ok((
            row.get::<_, i64>(29)?,
            row.get::<_, i64>(30)?,
            row.get::<_, Option<String>>(31)?.unwrap_or_default(),
            row.get::<_, i64>(32)?,
            row.get::<_, String>(0)?,
        ))
    };
    let bytes = |one: &Finding| {
        let quoted = one.seen.iter().chain(&one.related);
        one.reason.len() + quoted.map(|q| q.quote.len()).sum::<usize>()
    };
    let page = record::page(rows, |row| read(row, &layout), key, bytes)?;
    Ok((page, version))
}

fn read(row: &Row<'_>, layout: &Layout) -> Result<Finding, ServiceError> {
    known_format(row.get(26).map_err(unreadable)?)?;
    let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
    let maybe = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
    let number = |at: usize| row.get::<_, u32>(at).map_err(unreadable);
    let flag = |at: usize| row.get::<_, bool>(at).map_err(unreadable);
    let seen = match maybe(7)? {
        Some(quote) => Some(Quoted {
            at: Position {
                paragraph: parse(&text(4)?)?,
                start: number(5)?,
                end: number(6)?,
            },
            quote,
        }),
        None => None,
    };
    let marked = match maybe(33)? {
        Some(paragraph) => Some(Marked {
            at: Position {
                paragraph: parse(&paragraph)?,
                start: number(34)?,
                end: number(35)?,
            },
            quote: text(36)?,
            placed: flag(37)?,
        }),
        None => None,
    };
    // 没能定位的不说在哪一章。
    let chapter = match &seen {
        Some(_) => {
            let at: ParagraphId = parse(&text(31)?)?;
            layout.get(at).and_then(|p| p.chapter)
        }
        None => None,
    };
    let related: Vec<Quoted> = json(&text(8)?)?;
    let seen = seen.map(|seen| layout.current(seen, marked.as_ref()));
    let fate: FindingFate = named(&text(17)?)?;
    let went = maybe(18)?;
    // 标记撤销掉、删掉了的，当作没有转成标记。
    let mark = maybe(20)?.as_deref().map(parse).transpose()?;
    let mark_state = maybe(21)?.map(|state| named(&state)).transpose()?;
    let (batch, judged, here) = (flag(15)?, !flag(27)?, flag(28)?);
    let views = FindingView::ALL.into_iter().filter(|view| match view {
        FindingView::WithAuthor => here && judged,
        FindingView::ByChapter => here,
        FindingView::Batch => batch,
    });
    Ok(Finding {
        id: parse(&text(0)?)?,
        task: parse(&text(1)?)?,
        category: named(&text(2)?)?,
        views: views.collect(),
        chapter,
        seen,
        related: related
            .into_iter()
            .map(|one| layout.current(one, None))
            .collect(),
        reason: text(9)?,
        fix: maybe(10)?,
        basis: maybe(11)?,
        standard: maybe(12)?.map(|level| named(&level)).transpose()?,
        sureness: named(&text(13)?)?,
        low: flag(14)?,
        batch,
        recheck: maybe(16)?.map(|verdict| named(&verdict)).transpose()?,
        fate,
        mark,
        mark_state,
        merged_into: match (&went, fate) {
            (Some(into), FindingFate::Merged) => Some(parse(into)?),
            _ => None,
        },
        fate_reason: maybe(19)?,
        standing: maybe(22)?.map(|standing| named(&standing)).transpose()?,
        model: maybe(23)?,
        round: parse(&maybe(24)?.unwrap_or_default())?,
        found_at: row.get(25).map_err(unreadable)?,
    })
}

const COUNTS: &str = concat!(
    "SELECT f.category, f.fate, ",
    live!(),
    ", f.mechanical, ",
    batch!(),
    ", f.basis IS NULL, f.low AND ",
    verdict!(),
    " IS NULL, coalesce(m.state = 'open', 0)
     FROM findings AS f
     LEFT JOIN finding_fates AS x ON x.seq = (SELECT seq FROM finding_fates
         WHERE finding = f.id ORDER BY at DESC, seq DESC LIMIT 1)
     LEFT JOIN marks AS m ON x.fate = 'landed' AND m.id = x.went
     WHERE ?1 IS NULL OR f.task = ?1"
);

/// 总览上的几组数。版本号是发现和标记两个分区之和，不看稿件。
///
/// 按类别、去向数的是全部；看法、没有来源、没复核的低把握，不数并掉、舍弃、撤销了的。
pub fn counts(
    connection: &mut Connection,
    asked: &ReadFindingCounts,
) -> Result<(FindingCounts, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let version = versions(&now, &[Area::Findings, Area::Marks])?;
    let mut views = FindingView::ALL.map(|view| ViewCount {
        view,
        total: 0,
        open: 0,
    });
    let mut categories = FindingCategory::ALL.map(|category| CategoryCount { category, count: 0 });
    let mut fates = FindingFate::ALL.map(|fate| FateCount { fate, count: 0 });
    let (mut unsourced, mut low) = (0, 0);
    let mut query = now.prepare_cached(COUNTS).map_err(unreadable)?;
    let mut rows = query
        .query([asked.task.map(|task| task.to_string())])
        .map_err(unreadable)?;
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        let flag = |at: usize| row.get::<_, bool>(at).map_err(unreadable);
        // 类别、去向读不出来的那一条，列出来时会说是哪一条，这里不数进那一组。
        let category = named::<FindingCategory>(&text(0)?).ok();
        for one in &mut categories {
            one.count += u32::from(category == Some(one.category));
        }
        let fate = named::<FindingFate>(&text(1)?).ok();
        for one in &mut fates {
            one.count += u32::from(fate == Some(one.fate));
        }
        if flag(2)? {
            let (judged, batch, open) = (!flag(3)?, flag(4)?, flag(7)?);
            for one in &mut views {
                let inside = match one.view {
                    FindingView::WithAuthor => judged,
                    FindingView::ByChapter => true,
                    FindingView::Batch => batch,
                };
                one.total += u32::from(inside);
                one.open += u32::from(inside && open);
            }
            unsourced += u32::from(flag(5)?);
            low += u32::from(flag(6)?);
        }
    }
    let counts = FindingCounts {
        views: views.to_vec(),
        categories: categories.into_iter().filter(|c| c.count > 0).collect(),
        fates: fates.into_iter().filter(|f| f.count > 0).collect(),
        unsourced,
        low,
    };
    Ok((counts, version))
}
