//! 写：记下发现、复审答复、去向、落稿、查过哪里。

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

use ai7_manuscript::{
    books::book_of,
    record::{name, named, refused},
};
use ai7_protocol::{
    error::ServiceError,
    ids::{ChapterId, FindingId, ManuscriptId, MarkId, ParagraphId, RoundId, TaskId, VersionId},
    message::Area,
    ops::findings::{
        CoverageStage, CoverageState, CoverageUnit, FindingCategory, FindingFate, Recheck, Sureness,
    },
    position::Position,
    work::{
        order::{GapWhy, WorkKind},
        standard::{Level, Quoted},
    },
};
use ai7_store::{digest::Digest, not_written, parse, queue::Write};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use super::{Layout, coverage::volume_span, digest_of, digest_over};
use crate::{AddMarks, Anchor, Kind, NewMark, Source};

/// 一步核验完交来的一批发现。
#[derive(Debug, Clone)]
pub struct Batch {
    pub task: TaskId,
    /// 哪一步找到的：`run_steps` 里的完整编号，带着任务号。
    pub step: String,
    pub work: WorkKind,
    /// 本地规则找到的没有。
    pub model: Option<String>,
    /// 依据哪个稿件版本。
    pub version: VersionId,
    pub findings: Vec<NewFinding>,
}

/// 一条刚找到的发现。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NewFinding {
    pub category: FindingCategory,
    /// 位置和原文，**调用方回稿件逐字核对过的**。空的是没能定位，模型抄的原文写在 `reason` 里。
    pub seen: Option<Quoted>,
    /// 没能定位时大概在哪一段。`seen` 有的时候不看它。
    pub near: Option<ParagraphId>,
    /// 矛盾的另外几头，也是核对过的。
    pub related: Vec<Quoted>,
    pub reason: String,
    pub fix: Option<String>,
    /// 依据哪条规则、哪个来源。空的标“未核实”。
    pub basis: Option<String>,
    pub standard: Option<Level>,
    pub sureness: Sureness,
    /// 依据是推断的，不是原文明写的。
    pub inferred: bool,
    pub mechanical: bool,
    /// 引文和稿件差几个空格、标点，宽松对上的。
    pub loose: bool,
    pub replaces: Option<FindingId>,
}

/// 记下一批发现，按给出的先后交回号。
///
/// 号由任务、步骤和内容算出：同一批交两次还是那几个号，什么也不添。同一批里一模一样的两条各算各的。
/// “低把握”在这里定：存疑、依据是推断、或者引文没能定位。
pub fn record(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    batch: &Batch,
) -> Result<Vec<FindingId>, ServiceError> {
    let book = book_of(write, manuscript)?;
    let layout = Layout::read(write, manuscript)?;
    let mut twins: HashMap<[u8; 32], i64> = HashMap::new();
    let mut ids = Vec::with_capacity(batch.findings.len());
    let mut added = 0;
    for one in &batch.findings {
        let content = serde_json::to_string(one).expect("发现都能写成 JSON");
        let digest = Digest::default()
            .text(&batch.task.to_string())
            .text(&batch.step)
            .text(&name(&batch.work))
            .text(&batch.version.to_string())
            .text(&content)
            .done();
        let nth = twins.entry(digest).or_default();
        let id = id_of(Digest::default().hash(&digest).number(*nth).done());
        *nth += 1;
        ids.push(id);

        let paragraph = one.seen.as_ref().map_or(one.near, |s| Some(s.at.paragraph));
        let chapter = match &one.seen {
            Some(seen) => {
                if seen.at.start > seen.at.end {
                    return Err(refused("a quote ends before it starts"));
                }
                let found = layout.get(seen.at.paragraph);
                found
                    .ok_or_else(|| refused("a quote from a paragraph this book never had"))?
                    .chapter
            }
            None => None,
        };
        let low = one.sureness == Sureness::Doubt || one.inferred || one.seen.is_none();
        let related = serde_json::to_string(&one.related).expect("引文都能写成 JSON");
        added += write
            .prepare_cached(
                "INSERT INTO findings (id, task, step, work, model, category, version, chapter,
                     paragraph, range_start, range_end, quote, related, reason, fix, basis,
                     standard, sureness, low, mechanical, loose, replaces)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                     ?17, ?18, ?19, ?20, ?21, ?22)
                 ON CONFLICT (id) DO NOTHING",
            )
            .and_then(|mut insert| {
                insert.execute(params![
                    id.to_string(),
                    batch.task.to_string(),
                    batch.step,
                    name(&batch.work),
                    batch.model,
                    name(&one.category),
                    batch.version.to_string(),
                    chapter.map(|chapter| chapter.to_string()),
                    paragraph.map(|paragraph| paragraph.to_string()),
                    one.seen.as_ref().map(|s| s.at.start),
                    one.seen.as_ref().map(|s| s.at.end),
                    one.seen.as_ref().map(|s| &s.quote),
                    related,
                    one.reason,
                    one.fix,
                    one.basis.as_ref().filter(|basis| !basis.trim().is_empty()),
                    one.standard.map(|level| name(&level)),
                    name(&one.sureness),
                    low,
                    one.mechanical,
                    one.loose && one.seen.is_some(),
                    one.replaces.map(|old| old.to_string()),
                ])
            })
            .map_err(not_written)?;
    }
    if added > 0 {
        write.touch(book, Area::Findings)?;
    }
    Ok(ids)
}

/// 摘要的前 16 个字节写成一个号（UUID 第 8 版）。
fn id_of(mut digest: [u8; 32]) -> FindingId {
    digest[6] = digest[6] & 0x0f | 0x80;
    digest[8] = digest[8] & 0x3f | 0x80;
    let hex: String = digest[..16].iter().map(|b| format!("{b:02x}")).collect();
    let (a, b, c, d, e) = (
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..],
    );
    format!("{a}-{b}-{c}-{d}-{e}")
        .parse()
        .expect("32 个十六进制数字就是一个号")
}

const SAME_CHECK: &str = "SELECT 1 FROM finding_checks
     WHERE finding = ?1 AND step = ?2 AND verdict = ?3 AND reason IS ?4 AND model = ?5";
const ADD_CHECK: &str = "INSERT INTO finding_checks (id, finding, verdict, reason, step, model, at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, max(unixepoch(),
         coalesce((SELECT max(at) FROM finding_checks WHERE finding = ?2), 0)))";

/// 记下一次复审答复。漏答的由调用方记成 [`Recheck::Unsure`]。三种都留着，最后一次算数。
///
/// `step` 传 `run_steps` 里的完整编号，带着任务号的那个：重放只认步骤号和答复，不看任务。只传短名，另一个任务的
/// 一样的答复会当成重放略过。
pub fn check(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    finding: FindingId,
    verdict: Recheck,
    reason: Option<&str>,
    step: &str,
    model: &str,
) -> Result<(), ServiceError> {
    let book = book_of(write, manuscript)?;
    stored(write, finding)?;
    let (finding, verdict) = (finding.to_string(), name(&verdict));
    let said = write
        .prepare_cached(SAME_CHECK)
        .and_then(|mut query| query.exists(params![finding, step, verdict, reason, model]))
        .map_err(not_written)?;
    if said {
        return Ok(());
    }
    let row = FindingId::random().to_string();
    write
        .execute(
            ADD_CHECK,
            params![row, finding, verdict, reason, step, model],
        )
        .map_err(not_written)?;
    write.touch(book, Area::Findings)
}

/// 落稿以外的去向。都不算编辑不采纳。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Disposal {
    /// 并进别的发现。
    Merged {
        into: FindingId,
        reason: Option<String>,
    },
    /// 舍弃，一定写理由。
    Dropped { reason: String },
    /// 只列在报告里。
    Listed,
    /// 待对底本。
    Collate,
    /// 稿件改动以后不成立了。
    Withdrawn { reason: Option<String> },
}

const NOW: &str = "SELECT f.fate, x.went, x.reason FROM findings AS f
     LEFT JOIN finding_fates AS x ON x.seq = (SELECT seq FROM finding_fates
         WHERE finding = f.id ORDER BY at DESC, seq DESC LIMIT 1)
     WHERE f.id = ?1";
const ADD_FATE: &str = "INSERT INTO finding_fates (id, finding, fate, went, reason, at)
     VALUES (?1, ?2, ?3, ?4, ?5, max(unixepoch(),
         coalesce((SELECT max(at) FROM finding_fates WHERE finding = ?2), 0)))";

/// 一条发现现在的去向：哪一种、去了哪里、理由。
fn stored(
    write: &Write<'_>,
    finding: FindingId,
) -> Result<(FindingFate, Option<String>, Option<String>), ServiceError> {
    let found: Option<(String, Option<String>, Option<String>)> = write
        .prepare_cached(NOW)
        .and_then(|mut query| {
            query
                .query_row([finding.to_string()], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .optional()
        })
        .map_err(not_written)?;
    let (fate, went, reason) = found.ok_or_else(|| refused("no such finding"))?;
    Ok((named(&fate)?, went, reason))
}

fn add_fate(
    write: &Write<'_>,
    finding: FindingId,
    fate: FindingFate,
    went: Option<String>,
    reason: Option<&str>,
) -> Result<(), ServiceError> {
    let row = FindingId::random().to_string();
    write
        .execute(
            ADD_FATE,
            params![row, finding.to_string(), name(&fate), went, reason],
        )
        .map(drop)
        .map_err(not_written)
}

/// 记下一条发现去了哪里。和现在的一样就什么也不做。
///
/// 去向和存盘点要在**同一次写入**里交：这里只和现在的去向比，不认早先记过的。分开交的，中途断了再重放，会把
/// 早先的去向当成新的决定写回去。
///
/// 只能并进还留着的发现，并掉、舍弃、撤销了的不行，不然两条都看不到了。
///
/// 已经转成标记的只能撤销（稿件改动以后不成立），别的去向由编辑处置那条标记。撤销落过稿的那一条时，
/// **调用方在同一次写入里**把它那条还没处置的标记删掉（[`MarkChange::Remove`](crate::MarkChange::Remove)）：
/// 这里只记去向，不动标记。处置过的标记留着，这条发现重新成立、先 [`dispose`] 成 [`Disposal::Listed`] 再
/// [`land`] 时认回它。
pub fn dispose(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    finding: FindingId,
    disposal: &Disposal,
) -> Result<(), ServiceError> {
    let book = book_of(write, manuscript)?;
    let (fate, went, reason) = match disposal {
        Disposal::Merged { into, reason } => (
            FindingFate::Merged,
            Some(into.to_string()),
            reason.as_deref(),
        ),
        Disposal::Dropped { reason } => {
            if reason.trim().is_empty() {
                return Err(refused("dropping a finding needs a reason"));
            }
            (FindingFate::Dropped, None, Some(reason.as_str()))
        }
        Disposal::Listed => (FindingFate::Listed, None, None),
        Disposal::Collate => (FindingFate::Collate, None, None),
        Disposal::Withdrawn { reason } => (FindingFate::Withdrawn, None, reason.as_deref()),
    };
    let now = stored(write, finding)?;
    if (now.0, now.1.as_deref(), now.2.as_deref()) == (fate, went.as_deref(), reason) {
        return Ok(());
    }
    if now.0 == FindingFate::Landed && fate != FindingFate::Withdrawn {
        return Err(refused(
            "a finding that became a mark is settled on the mark",
        ));
    }
    if let Disposal::Merged { into, .. } = disposal
        && (*into == finding
            || matches!(
                stored(write, *into)?.0,
                FindingFate::Merged | FindingFate::Dropped | FindingFate::Withdrawn
            ))
    {
        return Err(refused("merge into a finding that is itself still there"));
    }
    add_fate(write, finding, fate, went, reason)?;
    write.touch(book, Area::Findings)
}

const TO_LAND: &str = "SELECT f.paragraph, f.range_start, f.range_end, f.quote, f.fix, f.reason,
         (SELECT id FROM rounds WHERE id = json_extract(t.frozen, '$.round')),
         (SELECT verdict FROM finding_checks WHERE finding = f.id ORDER BY at DESC, seq DESC LIMIT 1)
     FROM findings AS f JOIN tasks AS t ON t.id = f.task WHERE f.id = ?1";

const MARK_OF: &str =
    "SELECT id FROM marks WHERE finding = ?1 ORDER BY created_at DESC, id LIMIT 1";

/// 经核对和裁定、要落稿的，转成一条标记：有建议改法的是修改建议，别的是批注，说明用它的理由。
///
/// 加标记和记去向在同一次写入里。落过的交回那一条（编辑删掉了也不再加）。没能定位的、复审说不用改的、
/// 并掉和舍弃的都落不了。稿件这期间改过、原文对不上的，标记照加，是待重定位的。
///
/// 对仍处于 [`FindingFate::Withdrawn`] 的发现直接调用 `land` 会被拒绝。撤销后又成立的，先用 [`dispose`]
/// 把去向改回 [`Disposal::Listed`]，再调用 `land`。原来的标记还在就认回它，删掉了的另加一条。
pub fn land(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    finding: FindingId,
    source: Source,
) -> Result<MarkId, ServiceError> {
    let book = book_of(write, manuscript)?;
    let (fate, went, _) = stored(write, finding)?;
    match fate {
        FindingFate::Landed => return parse(&went.unwrap_or_default()),
        FindingFate::Open | FindingFate::Listed | FindingFate::Collate => {}
        _ => return Err(refused("this finding was set aside")),
    }
    type Found = (
        Option<String>,
        Option<u32>,
        Option<u32>,
        Option<String>,
        Option<String>,
        String,
        Option<String>,
        Option<String>,
    );
    let found: Found = write
        .query_row(TO_LAND, [finding.to_string()], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
                row.get(7)?,
            ))
        })
        .map_err(not_written)?;
    let (Some(paragraph), Some(start), Some(end), Some(quote), fix, reason, round, verdict) = found
    else {
        return Err(refused(
            "a finding without a checked quote cannot be a mark",
        ));
    };
    if verdict.as_deref() == Some("keep") {
        return Err(refused("the recheck said nothing needs changing"));
    }
    let there: Option<String> = write
        .prepare_cached(MARK_OF)
        .and_then(|mut query| {
            query
                .query_row([finding.to_string()], |row| row.get(0))
                .optional()
        })
        .map_err(not_written)?;
    if let Some(there) = there {
        add_fate(
            write,
            finding,
            FindingFate::Landed,
            Some(there.clone()),
            None,
        )?;
        write.touch(book, Area::Findings)?;
        return parse(&there);
    }
    let mark = MarkId::random();
    let position = Position {
        paragraph: parse(&paragraph)?,
        start,
        end,
    };
    let add = AddMarks {
        manuscript,
        text: ai7_store::queue::version(write, None, Area::Text)?,
        marks: vec![NewMark {
            id: mark,
            kind: if fix.is_some() {
                Kind::Suggestion
            } else {
                Kind::Comment
            },
            anchor: Anchor::Remembered { position, quote },
            replacement: fix,
            body: Some(reason),
            finding: Some(finding),
            round: round.as_deref().map(parse::<RoundId>).transpose()?,
            source,
            created_at: None,
        }],
    };
    crate::add(write, &add)?;
    add_fate(
        write,
        finding,
        FindingFate::Landed,
        Some(mark.to_string()),
        None,
    )?;
    write.touch(book, Area::Findings)?;
    Ok(mark)
}

/// 记的是哪一处，连同**查的时候稿件里的文字**：交冻结的那一版稿件里这一段的全文（段落的 `text`，连
/// 看不见的字），不是经 `Shown` 去掉以后发出去的那一份。
///
/// 整章、整卷、整本的是里面每一段的全文（连空段），次序是：
///
/// - 一章：这一章的正文段，再是算在这一章的脚注、尾注。注算在引用它的那一章里，一条注有几段的跟着
///   头一段，没有哪里引用的放在最后一章。
/// - 一卷：里面各章依次，每章照上面排。
/// - 整本：全部正文，再全部脚注，再全部尾注。
///
/// 记整章时，查成了的结论（不是未核、拒单、不明、没读全）文字又和现在的对得上，里面各段早先的行在同一次
/// 写入里收掉；同一次交来的段不收，照旧盖在整章上面。
///
/// 跨卷疑点的卷按整章分，彼此不共用一章；一章分在几个窗口里的，这几个窗口合成一卷记。记一卷或整本时，
/// 和它范围重叠的旧卷、旧整本在同一次写入里收掉，同一次交来的互相不收。分法是冻结那一版的，查的时候
/// 稿件改了章次的也照记，和记完以后才改读出来一样：头尾有一章没有了、次序颠倒了的卷是“改动后未查”，
/// 不收别的卷；因此重叠的也是。
///
/// 账上这一处已经照现在的文字记过、这次交来的说的却是别的文字，是旧结果晚到，不写，也不收别的行。一段没有
/// 自己那一行的，看它那一章的整章结论。只比同一处：跨卷疑点换过分法的，早先分法的一卷晚到，照旧收掉和它重叠的。
#[derive(Debug, Clone, Copy)]
pub enum Unit<'a> {
    Paragraph {
        id: ParagraphId,
        text: &'a str,
    },
    /// 空的章是第一章以前。
    Chapter {
        chapter: Option<ChapterId>,
        texts: &'a [&'a str],
    },
    /// 从哪一章到哪一章（含）。
    Volume {
        first: Option<ChapterId>,
        last: Option<ChapterId>,
        texts: &'a [&'a str],
    },
    Manuscript {
        texts: &'a [&'a str],
    },
}

/// 一处查得怎样。
#[derive(Debug, Clone)]
pub struct Covered<'a> {
    pub stage: CoverageStage,
    pub unit: Unit<'a>,
    pub state: CoverageState,
    /// 没查成是为什么。记“未核”的一定要有。
    pub why: Option<GapWhy>,
}

fn overlap(one: &Range<usize>, other: &Range<usize>) -> bool {
    one.start < other.end && other.start < one.end
}

const SPLITS: &str = "SELECT unit_kind, unit FROM coverage
     WHERE stage = ?1 AND unit_kind IN ('volume', 'manuscript')";
const RETIRE: &str = "DELETE FROM coverage WHERE stage = ?1 AND unit_kind = ?2 AND unit = ?3";

fn retire(
    write: &Write<'_>,
    stage: CoverageStage,
    kind: &str,
    unit: &str,
) -> Result<usize, ServiceError> {
    write
        .prepare_cached(RETIRE)
        .and_then(|mut delete| delete.execute([&name(&stage), kind, unit]))
        .map_err(not_written)
}

/// 这次交来的跨卷疑点的一卷或整本。
struct Split {
    kind: String,
    unit: String,
    /// 现在包哪几章。头尾有一章没有了、次序颠倒了的卷说不出来。
    span: Option<Range<usize>>,
    /// 现在的文字。说不出包哪几章的没有。
    now: Option<[u8; 32]>,
    /// 交来的文字和现在的对得上。
    fresh: bool,
}

/// 交来的这一卷或整本，和现在的稿件比一比。
fn split_of(
    layout: &Layout,
    within: &HashMap<Option<ChapterId>, Vec<usize>>,
    ids: &[String],
    kind: CoverageUnit,
    unit: &str,
    content: [u8; 32],
) -> Split {
    let span = if kind == CoverageUnit::Manuscript {
        Some(0..ids.len())
    } else {
        let (span, whole) = volume_span(ids, unit);
        whole.then_some(span)
    };
    let now = span.as_ref().map(|span| {
        let all: Vec<usize> = if kind == CoverageUnit::Manuscript {
            layout.everything()
        } else {
            let chapters = layout.chapters();
            let all = chapters[span.clone()].iter();
            all.flat_map(|chapter| within[chapter].iter().copied())
                .collect()
        };
        layout.digest(&all)
    });
    Split {
        kind: name(&kind),
        unit: unit.to_owned(),
        span,
        now,
        fresh: now == Some(content),
    }
}

/// 收掉早先分法里和这次交来的范围重叠的跨卷疑点行；这次交来的单位留给 [`COVER`] 照旧更新。返回收了几行。
fn retire_splits(
    write: &Write<'_>,
    ids: &[String],
    splits: &[Split],
) -> Result<usize, ServiceError> {
    if splits.is_empty() {
        return Ok(0);
    }
    let stage = CoverageStage::CrossCheck;
    let rows: Vec<(String, String)> = write
        .prepare_cached(SPLITS)
        .and_then(|mut query| {
            query
                .query_map([name(&stage)], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect()
        })
        .map_err(not_written)?;
    let mut gone = 0;
    for (kind, unit) in rows {
        if splits
            .iter()
            .any(|one| one.kind == kind && one.unit == unit)
        {
            continue;
        }
        let span = (kind == name(&CoverageUnit::Volume)).then(|| volume_span(ids, &unit).0);
        // 旧整本和谁都重叠。
        let mut new = splits.iter().filter_map(|one| one.span.as_ref());
        if new.any(|new| span.as_ref().is_none_or(|old| overlap(old, new))) {
            gone += retire(write, stage, &kind, &unit)?;
        }
    }
    Ok(gone)
}

const WRITTEN: &str =
    "SELECT content FROM coverage WHERE stage = ?1 AND unit_kind = ?2 AND unit = ?3";

/// 账上这一处照的是不是 `now` 这份文字。没有这一行就是空的。
fn written_for(
    write: &Write<'_>,
    stage: CoverageStage,
    kind: CoverageUnit,
    unit: &str,
    now: [u8; 32],
) -> Result<Option<bool>, ServiceError> {
    write
        .prepare_cached(WRITTEN)
        .and_then(|mut query| {
            query
                .query_row([&name(&stage), &name(&kind), unit], |row| {
                    row.get::<_, Vec<u8>>(0)
                })
                .optional()
        })
        .map(|content| content.map(|content| content == now))
        .map_err(not_written)
}

// 同一份文字查成过的，后来一次没查成不抹掉它。一样的不重写。
const COVER: &str =
    "INSERT INTO coverage (stage, unit_kind, unit, chapter, state, content, why, task)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT (stage, unit_kind, unit) DO UPDATE SET
         chapter = excluded.chapter, state = excluded.state, content = excluded.content,
         why = excluded.why, task = excluded.task, at = unixepoch()
     WHERE (chapter, state, content, why, task) IS NOT
             (excluded.chapter, excluded.state, excluded.content, excluded.why, excluded.task)
         AND NOT (state IN ('checked', 'updated') AND content = excluded.content
             AND excluded.state IN ('unchecked', 'refused', 'unknown', 'not_read_whole'))";

/// 记查过哪里。已经删掉的段不记，晚到的旧结果不盖掉照现在的文字记的（见 [`Unit`]）。“改动后未查”不用记，
/// 读的时候照文字算。
pub fn cover(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    task: TaskId,
    covered: &[Covered<'_>],
) -> Result<(), ServiceError> {
    let book = book_of(write, manuscript)?;
    let layout = Layout::read(write, manuscript)?;
    let front = manuscript.to_string();
    let chapter_id = |chapter: Option<ChapterId>| chapter.map_or(front.clone(), |c| c.to_string());
    let ids: Vec<String> = layout.chapters().into_iter().map(chapter_id).collect();
    let within = layout.within();
    // 这次按段记了的，记整章时不收。
    let named: HashSet<(CoverageStage, ParagraphId)> = covered
        .iter()
        .filter_map(|one| match one.unit {
            Unit::Paragraph { id, .. } => Some((one.stage, id)),
            _ => None,
        })
        .collect();
    let mut splits: Vec<Split> = Vec::new();
    let mut changed = 0;
    for one in covered {
        if one.state == CoverageState::Changed
            || (one.state == CoverageState::Unchecked && one.why.is_none())
        {
            return Err(refused("that coverage state is worked out, not written"));
        }
        let (kind, unit, chapter, content) = match one.unit {
            Unit::Paragraph { id, text } => {
                let Some(there) = layout.get(id).filter(|p| !p.gone) else {
                    continue;
                };
                let chapter = chapter_id(there.chapter);
                (
                    CoverageUnit::Paragraph,
                    id.to_string(),
                    Some(chapter),
                    digest_of(text),
                )
            }
            Unit::Chapter { chapter, texts } => (
                CoverageUnit::Chapter,
                chapter_id(chapter),
                Some(chapter_id(chapter)),
                digest_over(texts.iter().copied()),
            ),
            Unit::Volume { first, last, texts } => (
                CoverageUnit::Volume,
                format!("{}..{}", chapter_id(first), chapter_id(last)),
                None,
                digest_over(texts.iter().copied()),
            ),
            Unit::Manuscript { texts } => (
                CoverageUnit::Manuscript,
                front.clone(),
                None,
                digest_over(texts.iter().copied()),
            ),
        };
        let why = one
            .why
            .as_ref()
            .map(|why| serde_json::to_string(why).expect("原因都能写成 JSON"));
        let split = matches!(kind, CoverageUnit::Volume | CoverageUnit::Manuscript)
            .then(|| split_of(&layout, &within, &ids, kind, &unit, content));
        let now = match one.unit {
            Unit::Paragraph { id, .. } => layout.get(id).map(|there| digest_of(&there.text)),
            Unit::Chapter { chapter, .. } => within.get(&chapter).map(|all| layout.digest(all)),
            Unit::Volume { .. } | Unit::Manuscript { .. } => split.as_ref().and_then(|s| s.now),
        };
        let mut late = false;
        if let Some(now) = now.filter(|now| *now != content) {
            let mut standing = written_for(write, one.stage, kind, &unit, now)?;
            // 没有自己那一行的段读的是整章的结论。
            if let (None, Unit::Paragraph { id, .. }) = (standing, one.unit)
                && let Some(chapter) = layout.get(id).map(|there| there.chapter)
            {
                let now = layout.digest(&within[&chapter]);
                let (kind, unit) = (CoverageUnit::Chapter, chapter_id(chapter));
                standing = written_for(write, one.stage, kind, &unit, now)?;
            }
            late = standing == Some(true);
        }
        if one.stage == CoverageStage::CrossCheck
            && let Some(mut split) = split
        {
            // 头尾对不上了的卷照记，账上才看得见它改过；它说不出包哪几章，不收别的卷。
            // 两卷的文字都是现在的还重叠，是调用方分错了；因为稿件后来改了章次才重叠的不算。
            let clashes = |other: &Split| {
                let both = other.span.as_ref().zip(split.span.as_ref());
                other.fresh && both.is_some_and(|(one, two)| overlap(one, two))
            };
            if split.fresh && splits.iter().any(clashes) {
                return Err(refused("volumes do not share a chapter"));
            }
            if late {
                // 没有写的不收别的卷；账上它那一行留着，这次交来的别的卷也不收它。
                split.span = None;
            }
            splits.push(split);
        }
        if late {
            continue;
        }
        let concluded = !matches!(
            one.state,
            CoverageState::Unchecked
                | CoverageState::Refused
                | CoverageState::Unknown
                | CoverageState::NotReadWhole
        );
        if let Unit::Chapter { chapter, .. } = one.unit
            && concluded
            && let Some(all) = within.get(&chapter)
            && now == Some(content)
        {
            for id in all.iter().map(|at| layout.paragraphs[*at].id) {
                if !named.contains(&(one.stage, id)) {
                    let kind = name(&CoverageUnit::Paragraph);
                    changed += retire(write, one.stage, &kind, &id.to_string())?;
                }
            }
        }
        changed += write
            .prepare_cached(COVER)
            .and_then(|mut insert| {
                insert.execute(params![
                    name(&one.stage),
                    name(&kind),
                    unit,
                    chapter,
                    name(&one.state),
                    content,
                    why,
                    task.to_string()
                ])
            })
            .map_err(not_written)?;
    }
    changed += retire_splits(write, &ids, &splits)?;
    if changed > 0 {
        write.touch(book, Area::Findings)?;
    }
    Ok(())
}

#[cfg(test)]
pub(super) const LOOKUPS: &[&str] = &[
    SAME_CHECK, ADD_CHECK, NOW, ADD_FATE, TO_LAND, MARK_OF, SPLITS, RETIRE, WRITTEN, COVER,
];
