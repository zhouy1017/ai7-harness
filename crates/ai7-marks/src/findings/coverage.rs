//! 覆盖账：全书、各章查到了哪里，还缺哪里。三样读法从同一份清单里算，数对得上。

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ops::Range,
};

use ai7_manuscript::{
    books::book_of,
    record::{self, Cursor, PAGE, Page, named},
};
use ai7_protocol::{
    error::ServiceError,
    ids::{ChapterId, FindingId, ManuscriptId, MarkId, ParagraphId, TaskId},
    message::{Area, DataVersion},
    ops::findings::{
        ChapterCoverage, Coverage, CoverageCount, CoverageGap, CoverageStage, CoverageState,
        CoverageUnit, GapNext, ReadChapterCoverage, ReadCoverage, ReadGaps, StageCoverage,
        WholeBook,
    },
    position::Position,
    work::{
        order::{GapWhy, Span, Spot, WorkKind},
        standard::Quoted,
    },
};
use ai7_store::{parse, unreadable};
use rusqlite::{Connection, Row};

use super::{Layout, Marked, digest_of, live, versions};
use crate::still_there;

const ROWS: &str = "SELECT stage, unit_kind, unit, state, content, why, task FROM coverage";

struct Written {
    state: CoverageState,
    content: Vec<u8>,
    why: Option<GapWhy>,
    task: Option<TaskId>,
}

type Ledger = HashMap<(CoverageStage, CoverageUnit, String), Written>;

fn ledger(connection: &Connection) -> Result<Ledger, ServiceError> {
    let mut query = connection.prepare_cached(ROWS).map_err(unreadable)?;
    let mut rows = query.query([]).map_err(unreadable)?;
    let mut all = HashMap::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        // 认不得的阶段和单位不知道说的是什么，略过。认不得的查得怎样，当作没查。
        let (Ok(stage), Ok(unit)) = (named(&text(0)?), named(&text(1)?)) else {
            continue;
        };
        let why: Option<String> = row.get(5).map_err(unreadable)?;
        let task: String = text(6)?;
        let written = Written {
            state: named(&text(3)?).unwrap_or(CoverageState::Unchecked),
            content: row.get(4).map_err(unreadable)?,
            why: why.and_then(|why| serde_json::from_str(&why).ok()),
            task: task.parse().ok(),
        };
        all.insert((stage, unit, text(2)?), written);
    }
    Ok(all)
}

/// 一段（跨卷、汇总的是一卷或整本）在一个阶段里查得怎样。
#[derive(Clone, PartialEq)]
struct Item {
    stage: CoverageStage,
    state: CoverageState,
    why: Option<GapWhy>,
    task: Option<TaskId>,
    chapter: Option<ChapterId>,
    /// 从哪一段到哪一段，在 [`Layout`] 里的位置。
    first: usize,
    last: usize,
}

struct Account {
    layout: Layout,
    /// 按阶段，里面按稿件先后。
    stages: Vec<(CoverageStage, CoverageUnit, Vec<Item>)>,
    whole: WholeBook,
}

/// 记下的那一行现在算什么。没有就是未核，文字对不上就是改动后未查。
fn standing(
    row: Option<&Written>,
    now: impl FnOnce() -> [u8; 32],
) -> (CoverageState, Option<GapWhy>, Option<TaskId>) {
    match row {
        None => (CoverageState::Unchecked, None, None),
        Some(row) if row.content != now() => (CoverageState::Changed, None, None),
        Some(row) => (row.state, row.why.clone(), row.task),
    }
}

/// 一卷现在包哪几章（在 `ids` 里的位置），和它头尾两章是不是都还在、次序没有颠倒。
/// 头尾有一章没有了的，还在的那一头挂着；两头都没有了的算全书。
pub(super) fn volume_span(ids: &[String], volume: &str) -> (Range<usize>, bool) {
    let (first, last) = volume.split_once("..").unwrap_or((volume, volume));
    let from = ids.iter().position(|id| id == first);
    let to = ids.iter().position(|id| id == last);
    match (from, to) {
        (Some(from), Some(to)) if from <= to => (from..to + 1, true),
        _ => match from.or(to) {
            Some(at) => (at..at + 1, false),
            None => (0..ids.len(), false),
        },
    }
}

fn account(connection: &Connection, manuscript: ManuscriptId) -> Result<Account, ServiceError> {
    use CoverageStage as S;
    use CoverageUnit as U;
    let layout = Layout::read(connection, manuscript)?;
    let rows = ledger(connection)?;
    let front = manuscript.to_string();
    let id_of = |chapter: Option<ChapterId>| chapter.map_or(front.clone(), |c| c.to_string());
    // 每一章现在的摘要，和它里面头尾两段。
    let chapters = layout.chapters();
    let within: HashMap<String, Vec<usize>> = layout
        .within()
        .into_iter()
        .map(|(chapter, all)| (id_of(chapter), all))
        .collect();
    let chapter_digests: HashMap<&String, [u8; 32]> = within
        .iter()
        .map(|(id, all)| (id, layout.digest(all)))
        .collect();
    let everything = layout.everything();
    let whole_digest = layout.digest(&everything);

    // 整卷、整本的一个单位。
    let spanning = |stage, row: Option<&Written>, all: &[usize], now: [u8; 32]| {
        let (state, why, task) = standing(row, || now);
        // 指的是正文里从哪到哪：脚注排在全书正文后面，拿它当一头会把后面各章也圈进去。
        let body = |at: &&usize| layout.paragraphs[**at].part == 0;
        let (Some(first), Some(last)) = (all.first(), all.iter().rev().find(body).or(all.last()))
        else {
            return None;
        };
        Some(Item {
            stage,
            state,
            why,
            task,
            chapter: None,
            first: *first,
            last: *last,
        })
    };
    let ids: Vec<String> = chapters.iter().map(|c| id_of(*c)).collect();
    let mut stages = Vec::new();
    for stage in CoverageStage::ALL {
        let written = rows.keys().any(|key| key.0 == stage);
        if !written && !matches!(stage, S::CloseCheck | S::Read | S::Reconcile) {
            continue;
        }
        let mut volumes: Vec<&String> = rows
            .keys()
            .filter(|key| key.0 == stage && key.1 == U::Volume)
            .map(|key| &key.2)
            .collect();
        // 从同一段到同一段的几卷按单位号排。后面几次排序都不打乱一样的，每次读次序相同。
        volumes.sort_unstable();
        let (unit, items) = match stage {
            S::CrossCheck if !volumes.is_empty() => {
                let mut covered = vec![false; ids.len()];
                let mut items: Vec<Item> = volumes
                    .into_iter()
                    .filter_map(|volume| {
                        let (span, whole) = volume_span(&ids, volume);
                        covered[span.clone()].fill(true);
                        let all: Vec<usize> = ids[span]
                            .iter()
                            .flat_map(|id| within[id].iter().copied())
                            .collect();
                        let now = if whole { layout.digest(&all) } else { [0; 32] };
                        let row = rows.get(&(stage, U::Volume, volume.clone()));
                        spanning(stage, row, &all, now)
                    })
                    .collect();
                // 哪一卷都没包进去的章，挨着的算一处。只有空白段的不算。
                let written = |at: usize| {
                    let all = &within[&ids[at]];
                    all.iter()
                        .any(|p| !layout.paragraphs[*p].text.trim().is_empty())
                };
                let left: Vec<usize> = (0..ids.len()).filter(|at| !covered[*at]).collect();
                for run in left.chunk_by(|one, next| one + 1 == *next) {
                    if run.iter().any(|at| written(*at)) {
                        let all: Vec<usize> = run
                            .iter()
                            .flat_map(|at| within[&ids[*at]].iter().copied())
                            .collect();
                        items.extend(spanning(stage, None, &all, [0; 32]));
                    }
                }
                items.sort_by_key(|item| item.first);
                (U::Volume, items)
            }
            S::CrossCheck | S::Reconcile => {
                let row = rows.get(&(stage, U::Manuscript, front.clone()));
                let item = spanning(stage, row, &everything, whole_digest);
                (U::Manuscript, item.into_iter().collect())
            }
            _ => {
                let items = layout
                    .live()
                    .filter(|(_, p)| !p.text.trim().is_empty())
                    .map(|(at, p)| {
                        let chapter = id_of(p.chapter);
                        let own = rows.get(&(stage, U::Paragraph, p.id.to_string()));
                        let (state, why, task) = match own {
                            Some(row) => standing(Some(row), || digest_of(&p.text)),
                            None => {
                                standing(rows.get(&(stage, U::Chapter, chapter.clone())), || {
                                    chapter_digests[&chapter]
                                })
                            }
                        };
                        Item {
                            stage,
                            state,
                            why,
                            task,
                            chapter: p.chapter,
                            first: at,
                            last: at,
                        }
                    })
                    .collect();
                (U::Paragraph, items)
            }
        };
        stages.push((stage, unit, items));
    }

    let whole = rows
        .get(&(S::Read, U::Manuscript, front.clone()))
        .map_or(WholeBook::None, |row| {
            let concluded = match row.state {
                CoverageState::Checked => WholeBook::Read,
                CoverageState::Updated => WholeBook::Updated,
                CoverageState::MinorKept => WholeBook::MinorKept,
                CoverageState::KeptUnchecked => WholeBook::KeptUnchecked,
                _ => return WholeBook::None,
            };
            // 结论说的是早先的文字，那之后没有复核过。
            if row.content == whole_digest {
                concluded
            } else {
                WholeBook::KeptUnchecked
            }
        });
    Ok(Account {
        layout,
        stages,
        whole,
    })
}

fn tally<'a>(items: impl Iterator<Item = &'a Item>) -> Vec<CoverageCount> {
    let mut counts = CoverageState::ALL.map(|state| CoverageCount { state, count: 0 });
    for item in items {
        for one in &mut counts {
            one.count += u32::from(one.state == item.state);
        }
    }
    counts.into_iter().filter(|one| one.count > 0).collect()
}

fn read_version(connection: &Connection) -> Result<DataVersion, ServiceError> {
    versions(connection, &[Area::Findings, Area::Marks, Area::Text])
}

const FATES: &str = "SELECT fate, count(*) FROM findings
     WHERE fate IN ('collate', 'merged', 'dropped') GROUP BY fate";

/// 覆盖账的总数。
pub fn coverage(
    connection: &mut Connection,
    asked: &ReadCoverage,
) -> Result<(Coverage, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let version = read_version(&now)?;
    let account = account(&now, asked.manuscript)?;
    let changed: HashSet<usize> = account
        .stages
        .iter()
        .filter(|(_, unit, _)| *unit == CoverageUnit::Paragraph)
        .flat_map(|(_, _, items)| items)
        .filter(|item| item.state == CoverageState::Changed)
        .map(|item| item.first)
        .collect();
    let mut fates: BTreeMap<String, u32> = BTreeMap::new();
    let mut query = now.prepare_cached(FATES).map_err(unreadable)?;
    let mut rows = query.query([]).map_err(unreadable)?;
    while let Some(row) = rows.next().map_err(unreadable)? {
        fates.insert(
            row.get(0).map_err(unreadable)?,
            row.get(1).map_err(unreadable)?,
        );
    }
    let fate = |name: &str| fates.get(name).copied().unwrap_or(0);
    let coverage = Coverage {
        whole: account.whole,
        stages: account
            .stages
            .iter()
            .map(|(stage, unit, items)| StageCoverage {
                stage: *stage,
                unit: *unit,
                counts: tally(items.iter()),
            })
            .collect(),
        changed: changed.len() as u32,
        collate: fate("collate"),
        merged: fate("merged"),
        dropped: fate("dropped"),
    };
    Ok((coverage, version))
}

// 没能定位的不知道在哪一章，不算在第一章以前里。章按现在的段推，不看找到时记的。
const BY_CHAPTER: &str = concat!(
    "SELECT coalesce(m.paragraph, f.paragraph), count(*),
         count(CASE WHEN m.state = 'open' THEN 1 END) FROM findings AS f
     LEFT JOIN finding_fates AS x ON x.seq = (SELECT seq FROM finding_fates
         WHERE finding = f.id ORDER BY at DESC, seq DESC LIMIT 1)
     LEFT JOIN marks AS m ON x.fate = 'landed' AND m.id = x.went
     WHERE f.quote IS NOT NULL AND ",
    live!(),
    " GROUP BY 1"
);

/// 一页清单。清单是现算的，接着取用的是第几个；版本号变了，页面整个重读。
fn slice<T>(all: Vec<T>, after: Option<&Cursor>) -> Result<Page<T>, ServiceError> {
    let from: usize = record::from(after, 0)?;
    let next = from + PAGE;
    Ok(Page {
        next: (next < all.len()).then(|| Cursor(next.to_string())),
        items: all.into_iter().skip(from).take(PAGE).collect(),
        unreadable: Vec::new(),
    })
}

/// 各章按段数的几个阶段查到了哪里，按稿件先后。整本、整卷算的不在里面。
pub fn chapters(
    connection: &mut Connection,
    asked: &ReadChapterCoverage,
) -> Result<(Page<ChapterCoverage>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let version = read_version(&now)?;
    let account = account(&now, asked.manuscript)?;
    let mut found: HashMap<Option<ChapterId>, (u32, u32)> = HashMap::new();
    let mut query = now.prepare_cached(BY_CHAPTER).map_err(unreadable)?;
    let mut rows = query.query([]).map_err(unreadable)?;
    while let Some(row) = rows.next().map_err(unreadable)? {
        let paragraph: String = row.get(0).map_err(unreadable)?;
        let Some(there) = account.layout.get(parse(&paragraph)?) else {
            continue;
        };
        let (findings, open) = found.entry(there.chapter).or_default();
        *findings += row.get::<_, u32>(1).map_err(unreadable)?;
        *open += row.get::<_, u32>(2).map_err(unreadable)?;
    }
    let all = account
        .layout
        .chapters()
        .into_iter()
        .map(|chapter| {
            let (findings, open) = found.get(&chapter).copied().unwrap_or_default();
            ChapterCoverage {
                chapter,
                title: chapter.and_then(|c| account.layout.titles.get(&c).cloned()),
                stages: account
                    .stages
                    .iter()
                    .filter(|(_, unit, _)| *unit == CoverageUnit::Paragraph)
                    .map(|(stage, unit, items)| StageCoverage {
                        stage: *stage,
                        unit: *unit,
                        counts: tally(items.iter().filter(|item| item.chapter == chapter)),
                    })
                    .collect(),
                findings,
                open,
            }
        })
        .collect();
    Ok((slice(all, asked.after.as_ref())?, version))
}

/// 还没查到的几种。
const fn is_gap(state: CoverageState) -> bool {
    use CoverageState as C;
    !matches!(state, C::Checked | C::Updated | C::MinorKept | C::Skipped)
}

const UNFINISHED: &str = "SELECT 1 FROM tasks
     WHERE id = ?1 AND state IN ('waiting', 'running', 'interrupted')";

fn next_step(state: CoverageState, why: Option<&GapWhy>, unfinished: bool) -> GapNext {
    use CoverageState as C;
    match why {
        Some(GapWhy::NoModel {} | GapWhy::ToolMissing { .. })
        | Some(GapWhy::KeyRejected {} | GapWhy::ModelMissing {}) => GapNext::SetUpModel,
        Some(GapWhy::ResultUnknown {} | GapWhy::WouldNotAnswer {})
        | Some(GapWhy::ProviderError { .. }) => GapNext::SeeSends,
        _ => match state {
            C::Unknown => GapNext::SeeSends,
            C::Refused | C::Unchecked if unfinished => GapNext::Continue,
            _ => GapNext::Fill,
        },
    }
}

/// 还要有人管的发现：没复核的低把握、没能定位的、落成标记以后原文对不上的。
const PENDING: &str = concat!(
    "SELECT f.id, f.task, f.work, f.quote, f.paragraph, f.range_start, f.range_end,
         f.low AND NOT EXISTS (SELECT 1 FROM finding_checks WHERE finding = f.id),
         m.id, m.paragraph, m.range_start, m.range_end,
         m.placed, m.quote, m.state = 'open' AND m.conflict IS NULL
     FROM findings AS f
     LEFT JOIN finding_fates AS x ON x.seq = (SELECT seq FROM finding_fates
         WHERE finding = f.id ORDER BY at DESC, seq DESC LIMIT 1)
     LEFT JOIN marks AS m ON x.fate = 'landed' AND m.id = x.went
     WHERE ",
    live!(),
    " AND (f.low OR f.quote IS NULL OR f.fate = 'landed') ORDER BY f.id"
);

/// 从哪一段第几个字起，哪个阶段，到哪一段。
type Order = (usize, u32, usize, usize);

/// 清单里的一处，连同排在哪里。
struct Listed {
    order: Order,
    gap: CoverageGap,
}

fn stage_of(work: &str) -> CoverageStage {
    match named::<WorkKind>(work) {
        Ok(WorkKind::LocalCheck) => CoverageStage::LocalCheck,
        Ok(WorkKind::Recheck) => CoverageStage::Recheck,
        Ok(WorkKind::DeepRead) => CoverageStage::Read,
        Ok(WorkKind::Reconcile) => CoverageStage::Reconcile,
        _ => CoverageStage::CloseCheck,
    }
}

fn order_of(layout: &Layout, span: Option<&Span>, stage: CoverageStage) -> Order {
    let place = |spot: &Spot| layout.at.get(&spot.paragraph).copied();
    let stage = CoverageStage::ALL.iter().position(|one| *one == stage);
    (
        span.and_then(|span| place(&span.from))
            .unwrap_or(usize::MAX),
        span.map_or(0, |span| span.from.offset),
        stage.unwrap_or_default(),
        span.and_then(|span| place(&span.to)).unwrap_or(usize::MAX),
    )
}

fn span(paragraph: ParagraphId, start: u32, end: u32) -> Span {
    Span {
        from: Spot {
            paragraph,
            offset: start,
        },
        to: Spot {
            paragraph,
            offset: end,
        },
    }
}

/// 整段、整章、整卷没有查到的。同一阶段里挨着、情形一样的合成一处。
fn unchecked(connection: &Connection, account: &Account) -> Result<Vec<Listed>, ServiceError> {
    let layout = &account.layout;
    let mut unfinished: HashMap<TaskId, bool> = HashMap::new();
    let mut all = Vec::new();
    for (_, unit, items) in &account.stages {
        let mut runs: Vec<Item> = Vec::new();
        let mut broken = true;
        for item in items {
            if !is_gap(item.state) {
                broken = true;
                continue;
            }
            match runs.last_mut() {
                Some(run)
                    if !broken
                        && *unit == CoverageUnit::Paragraph
                        && (run.state, &run.why, run.task, run.chapter)
                            == (item.state, &item.why, item.task, item.chapter)
                        && layout.paragraphs[run.last].part
                            == layout.paragraphs[item.last].part =>
                {
                    run.last = item.last;
                }
                _ => runs.push(item.clone()),
            }
            broken = false;
        }
        for run in runs {
            let open = match run.task {
                Some(task) => match unfinished.get(&task) {
                    Some(open) => *open,
                    None => {
                        let open = connection
                            .prepare_cached(UNFINISHED)
                            .and_then(|mut query| query.exists([task.to_string()]))
                            .map_err(unreadable)?;
                        unfinished.insert(task, open);
                        open
                    }
                },
                None => false,
            };
            let spans = vec![Span {
                from: Spot {
                    paragraph: layout.paragraphs[run.first].id,
                    offset: 0,
                },
                to: Spot {
                    paragraph: layout.paragraphs[run.last].id,
                    offset: layout.end_of(run.last),
                },
            }];
            all.push(Listed {
                order: order_of(layout, spans.first(), run.stage),
                gap: CoverageGap {
                    stage: run.stage,
                    state: run.state,
                    chapter: run.chapter,
                    next: next_step(run.state, run.why.as_ref(), open),
                    spans,
                    why: run.why,
                    task: run.task,
                    finding: None,
                    mark: None,
                },
            });
        }
    }
    Ok(all)
}

fn pending(connection: &Connection, layout: &Layout) -> Result<Vec<Listed>, ServiceError> {
    let mut query = connection.prepare_cached(PENDING).map_err(unreadable)?;
    let mut rows = query.query([]).map_err(unreadable)?;
    let mut all = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        // 读不出来的那一条在发现清单里说得出是哪一条，这里略过。
        let _ = one_pending(row, layout, &mut all);
    }
    Ok(all)
}

fn one_pending(row: &Row<'_>, layout: &Layout, all: &mut Vec<Listed>) -> Result<(), ServiceError> {
    let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
    let maybe = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
    let number = |at: usize| row.get::<_, Option<u32>>(at).map_err(unreadable);
    let flag = |at: usize| row.get::<_, Option<bool>>(at).map_err(unreadable);
    let finding: FindingId = parse(&text(0)?)?;
    let task: TaskId = parse(&text(1)?)?;
    let stage = stage_of(&text(2)?);
    let paragraph: Option<ParagraphId> = maybe(4)?.as_deref().map(parse).transpose()?;
    let marked = match maybe(9)? {
        Some(at) => Some(Marked {
            at: Position {
                paragraph: parse(&at)?,
                start: number(10)?.unwrap_or_default(),
                end: number(11)?.unwrap_or_default(),
            },
            quote: maybe(13)?.unwrap_or_default(),
            placed: flag(12)? == Some(true),
        }),
        None => None,
    };
    let seen = match (maybe(3)?, paragraph, number(5)?, number(6)?) {
        (Some(quote), Some(paragraph), Some(start), Some(end)) => Some(Quoted {
            at: Position {
                paragraph,
                start,
                end,
            },
            quote,
        }),
        _ => None,
    };
    // 章和发现清单里的算法一样：落了稿的跟着标记，没能定位的不说在哪一章。
    let chapter = seen.as_ref().and_then(|seen| {
        let now = marked
            .as_ref()
            .map_or(seen.at.paragraph, |m| m.at.paragraph);
        layout.get(now).and_then(|p| p.chapter)
    });
    // 有引文的指现在的那几个字，没能定位的指大概的那一段。
    let spans: Vec<Span> = match seen {
        Some(seen) => {
            let at = layout.current(seen, marked.as_ref()).at;
            vec![span(at.paragraph, at.start, at.end)]
        }
        None => paragraph
            .and_then(|paragraph| {
                let at = layout.at.get(&paragraph)?;
                Some(span(paragraph, 0, layout.end_of(*at)))
            })
            .into_iter()
            .collect(),
    };
    let mut add = |state, next, spans: Vec<Span>, why, mark| {
        all.push(Listed {
            order: order_of(layout, spans.first(), stage),
            gap: CoverageGap {
                stage,
                state,
                chapter,
                spans,
                why,
                task: Some(task),
                finding: Some(finding),
                mark,
                next,
            },
        });
    };
    if flag(7)? == Some(true) {
        add(
            CoverageState::Low,
            GapNext::FillLow,
            spans.clone(),
            None,
            None,
        );
    }
    if maybe(3)?.is_none() {
        let why = Some(GapWhy::QuoteNotFound {});
        add(
            CoverageState::Unplaced,
            GapNext::SeeFinding,
            spans,
            why,
            None,
        );
    } else if flag(14)? == Some(true)
        && let Some(marked) = &marked
    {
        let mark: MarkId = parse(&text(8)?)?;
        let at = marked.at;
        let placed = marked.placed
            && layout.get(at.paragraph).is_some_and(|there| {
                !there.gone && still_there(&there.text, at.start, at.end, &marked.quote)
            });
        if !placed {
            let why = Some(GapWhy::Unplaced {});
            let spans = vec![span(at.paragraph, at.start, at.end)];
            add(
                CoverageState::Unplaced,
                GapNext::Place,
                spans,
                why,
                Some(mark),
            );
        }
    }
    Ok(())
}

/// 缺口，按稿件先后，没有位置的在最后。
pub fn gaps(
    connection: &mut Connection,
    asked: &ReadGaps,
) -> Result<(Page<CoverageGap>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let version = read_version(&now)?;
    let account = account(&now, asked.manuscript)?;
    let mut all = unchecked(&now, &account)?;
    all.extend(pending(&now, &account.layout)?);
    all.sort_by_key(|listed| listed.order);
    let wanted = all
        .into_iter()
        .map(|listed| listed.gap)
        .filter(|gap| asked.task.is_none_or(|task| gap.task == Some(task)))
        .filter(|gap| asked.states.is_empty() || asked.states.contains(&gap.state))
        .collect();
    Ok((slice(wanted, asked.after.as_ref())?, version))
}
