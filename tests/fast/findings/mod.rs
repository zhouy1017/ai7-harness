//! 原始发现和覆盖账：重放不添条数，和标记分开，缺查不报成查完。

use std::collections::BTreeMap;

use ai7_manuscript::{
    edit,
    paragraphs::{Chapter, Paragraph, ParagraphChange, Part},
};
use ai7_marks::{
    ChangeMarks, Decision, Filter, MarkChange, Source,
    findings::{self, Batch, Covered, Disposal, NewFinding, Unit},
    get, page as mark_page,
};
use ai7_protocol::{
    error::ServiceError,
    ids::*,
    message::Area,
    ops::{
        findings::*,
        manuscript::{Anchor, Anchored, CommitEdit, EditChange, Half, TextChange},
        marks::{MarkKind, MarkState},
    },
    position::Position,
    work::{
        order::{GapWhy, Span, WorkKind},
        standard::Quoted,
        status::Refusal,
    },
};

use crate::manuscript::Fixture;

const FRONT: &str = "卷首的话。";
const OPENS: &str = "第一章　渡口";
const ONE: &str = "船要绕到对岸才能靠。";
const TWO: &str = "第二章　入伏";
const THREE: &str = "那天大雪封了渡口。";

struct Desk {
    f: Fixture,
    p: Vec<ParagraphId>,
    chapters: [ChapterId; 2],
    task: TaskId,
    round: RoundId,
    /// 这一步冻结的稿件版本。
    version: VersionId,
}

impl Desk {
    fn new() -> Self {
        let paragraphs = [FRONT, OPENS, ONE, TWO, THREE].map(Paragraph::body);
        Self::of(paragraphs.to_vec(), [1, 3])
    }

    /// 两章各从 `opens` 里的那一段开始。
    fn of(mut paragraphs: Vec<Paragraph>, opens: [usize; 2]) -> Self {
        let chapters = [ChapterId::random(), ChapterId::random()];
        for (at, chapter) in opens.into_iter().zip(chapters) {
            paragraphs[at].chapter = Some(Chapter {
                id: chapter,
                title: None,
            });
        }
        let p = paragraphs.iter().map(|one| one.id).collect();
        let f = Fixture::new(&paragraphs);
        let desk = Self {
            f,
            p,
            chapters,
            task: TaskId::random(),
            round: RoundId::random(),
            version: VersionId::random(),
        };
        desk.f.sql(&format!(
            "INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
                 VALUES ('{0}', '{1}', 'saved', '自拟', 0, 0);
             INSERT INTO rounds (id, manuscript, number, content) VALUES ('{2}', '{1}', 1, '{0}')",
            desk.version, desk.f.manuscript, desk.round
        ));
        desk.f.sql(&format!(
            r#"INSERT INTO tasks (id, kind, title, state, frozen) VALUES
               ('{}', 'review', '全面审阅', 'running', '{{"round":"{}"}}')"#,
            desk.task, desk.round
        ));
        desk
    }

    fn quoted(&self, paragraph: usize, text: &str, part: &str) -> Quoted {
        let start = text[..text.find(part).unwrap()].encode_utf16().count() as u32;
        Quoted {
            at: Position {
                paragraph: self.p[paragraph],
                start,
                end: start + part.encode_utf16().count() as u32,
            },
            quote: part.into(),
        }
    }

    fn typo(&self) -> NewFinding {
        NewFinding {
            seen: Some(self.quoted(2, ONE, "靠")),
            fix: Some("靠岸".into()),
            mechanical: true,
            ..finding(FindingCategory::Typo, "少了一个字。")
        }
    }

    fn plot(&self) -> NewFinding {
        NewFinding {
            seen: Some(self.quoted(4, THREE, "大雪")),
            related: vec![self.quoted(3, TWO, "入伏")],
            ..finding(FindingCategory::Timeline, "入伏时节不会大雪封渡。")
        }
    }

    fn unlocated(&self) -> NewFinding {
        NewFinding {
            near: Some(self.p[2]),
            ..finding(FindingCategory::Wording, "模型抄的原文核不上。")
        }
    }

    fn record(&self, findings: Vec<NewFinding>) -> Vec<FindingId> {
        self.record_as(self.task, "check-1/read/0", findings)
    }

    fn record_as(&self, task: TaskId, step: &str, findings: Vec<NewFinding>) -> Vec<FindingId> {
        let batch = Batch {
            task,
            step: step.into(),
            work: WorkKind::CloseCheck,
            model: Some("sample".into()),
            version: self.version,
            findings,
        };
        let manuscript = self.f.manuscript;
        self.run(move |write| findings::record(write, manuscript, &batch))
            .unwrap()
    }

    fn run<T: Send + 'static>(
        &self,
        change: impl Fn(&mut ai7_store::queue::Write<'_>) -> Result<T, ServiceError> + Send + 'static,
    ) -> Result<T, ServiceError> {
        self.f.book.run(change)
    }

    fn check(&self, finding: FindingId, verdict: Recheck) {
        let m = self.f.manuscript;
        self.run(move |write| {
            findings::check(
                write,
                m,
                finding,
                verdict,
                Some("理由"),
                "recheck/0",
                "sample",
            )
        })
        .unwrap();
    }

    fn dispose(&self, finding: FindingId, disposal: Disposal) -> Result<(), ServiceError> {
        let m = self.f.manuscript;
        self.run(move |write| findings::dispose(write, m, finding, &disposal))
    }

    fn land(&self, finding: FindingId) -> Result<MarkId, ServiceError> {
        let m = self.f.manuscript;
        self.run(move |write| {
            let source = Source::Model {
                name: "sample".into(),
                tier: None,
            };
            findings::land(write, m, finding, source)
        })
    }

    fn cover(&self, stage: CoverageStage, paragraphs: &[(usize, &str)], state: CoverageState) {
        self.cover_why(stage, paragraphs, state, None);
    }

    fn cover_why(
        &self,
        stage: CoverageStage,
        paragraphs: &[(usize, &str)],
        state: CoverageState,
        why: Option<GapWhy>,
    ) {
        let (m, task) = (self.f.manuscript, self.task);
        let all: Vec<(ParagraphId, String)> = paragraphs
            .iter()
            .map(|(at, text)| (self.p[*at], (*text).to_owned()))
            .collect();
        self.run(move |write| {
            let covered: Vec<Covered<'_>> = all
                .iter()
                .map(|(id, text)| Covered {
                    stage,
                    unit: Unit::Paragraph { id: *id, text },
                    state,
                    why: why.clone(),
                })
                .collect();
            findings::cover(write, m, task, &covered)
        })
        .unwrap();
    }

    fn page(&self, view: Option<FindingView>, filter: FindingFilter) -> Vec<Finding> {
        let mut reader = self.f.book.read().unwrap();
        let mut asked = ReadFindings {
            manuscript: self.f.manuscript,
            view,
            filter: Box::new(filter),
            after: None,
        };
        let mut all = Vec::new();
        loop {
            let (page, _) = findings::page(&mut reader, &asked).unwrap();
            assert_eq!(page.unreadable, Vec::<String>::new());
            all.extend(page.items);
            match page.next {
                Some(next) => asked.after = Some(next),
                None => return all,
            }
        }
    }

    fn all(&self) -> Vec<Finding> {
        self.page(None, FindingFilter::default())
    }

    fn counts(&self) -> FindingCounts {
        let asked = ReadFindingCounts {
            manuscript: self.f.manuscript,
            task: None,
        };
        let mut reader = self.f.book.read().unwrap();
        findings::counts(&mut reader, &asked).unwrap().0
    }

    fn coverage(&self) -> Coverage {
        let asked = ReadCoverage {
            manuscript: self.f.manuscript,
        };
        let mut reader = self.f.book.read().unwrap();
        findings::coverage(&mut reader, &asked).unwrap().0
    }

    fn stage(&self, stage: CoverageStage) -> BTreeMap<String, u32> {
        let coverage = self.coverage();
        let Some(stage) = coverage.stages.iter().find(|one| one.stage == stage) else {
            return BTreeMap::new();
        };
        stage
            .counts
            .iter()
            .map(|one| (format!("{:?}", one.state), one.count))
            .collect()
    }

    fn chapters(&self) -> Vec<ChapterCoverage> {
        let asked = ReadChapterCoverage {
            manuscript: self.f.manuscript,
            after: None,
        };
        let mut reader = self.f.book.read().unwrap();
        findings::chapters(&mut reader, &asked).unwrap().0.items
    }

    fn gaps(&self, stage: CoverageStage) -> Vec<CoverageGap> {
        let mut asked = ReadGaps {
            manuscript: self.f.manuscript,
            task: None,
            states: vec![],
            after: None,
        };
        let mut reader = self.f.book.read().unwrap();
        let mut all = Vec::new();
        loop {
            let (page, _) = findings::gaps(&mut reader, &asked).unwrap();
            all.extend(page.items.into_iter().filter(|gap| gap.stage == stage));
            match page.next {
                Some(next) => asked.after = Some(next),
                None => return all,
            }
        }
    }

    fn text(&self, paragraph: usize, text: &str) {
        let base = {
            let reader = self.f.book.read().unwrap();
            ai7_store::queue::version(&reader, None, Area::Text).unwrap()
        };
        self.f
            .change(
                base.0,
                vec![ParagraphChange::Replace(Paragraph {
                    id: self.p[paragraph],
                    ..Paragraph::body(text)
                })],
            )
            .unwrap();
    }

    /// 照服务的样子改稿：改字和挪标记在同一次写入里。
    fn edit(&self, changes: Vec<EditChange>) {
        let manuscript = self.f.manuscript;
        self.run(move |write| {
            let asked = CommitEdit {
                manuscript,
                base: ai7_store::queue::version(write, None, Area::Text)?,
                intent: IntentId::random(),
                changes: changes.clone(),
            };
            let edited = edit::commit_edit(write, &asked)?;
            let marks = ai7_marks::follow(write, &edited)?;
            edit::log(write, &edited, &marks)
        })
        .unwrap();
    }

    fn change_mark(&self, change: MarkChange) {
        let manuscript = self.f.manuscript;
        self.run(move |write| {
            let base = ai7_store::queue::version(write, None, Area::Marks)?;
            let asked = ChangeMarks {
                manuscript,
                base,
                changes: vec![change.clone()],
            };
            ai7_marks::change(write, &asked)
        })
        .unwrap();
    }

    /// 现在的一段的文字。
    fn read_text(&self, paragraph: ParagraphId) -> String {
        let reader = self.f.book.read().unwrap();
        reader
            .query_row(
                "SELECT text FROM paragraphs WHERE id = ?1",
                [paragraph.to_string()],
                |row| row.get(0),
            )
            .unwrap()
    }

    /// 记跨卷疑点：各卷从哪一章到哪一章、当时的文字、查得怎样。没有头尾的是整本。
    fn cross(&self, units: &[Cross]) -> Result<(), ServiceError> {
        let (m, task, units) = (self.f.manuscript, self.task, units.to_vec());
        self.run(move |write| {
            let texts: Vec<Vec<&str>> = units
                .iter()
                .map(|one| one.texts.iter().map(String::as_str).collect())
                .collect();
            let covered: Vec<Covered<'_>> = units
                .iter()
                .zip(&texts)
                .map(|(one, texts)| Covered {
                    stage: CoverageStage::CrossCheck,
                    unit: match one.volume {
                        Some((first, last)) => Unit::Volume { first, last, texts },
                        None => Unit::Manuscript { texts },
                    },
                    state: one.state,
                    why: (one.state == CoverageState::Unknown).then_some(GapWhy::ResultUnknown {}),
                })
                .collect();
            findings::cover(write, m, task, &covered)
        })
    }

    /// 按整章记：哪一章、那一章现在交的全文。
    fn whole_chapter(
        &self,
        stage: CoverageStage,
        chapter: Option<ChapterId>,
        texts: &[&str],
        state: CoverageState,
    ) {
        let (m, task) = (self.f.manuscript, self.task);
        let texts: Vec<String> = texts.iter().map(|one| (*one).to_owned()).collect();
        let why = (state == CoverageState::Unknown).then_some(GapWhy::ResultUnknown {});
        self.run(move |write| {
            let texts: Vec<&str> = texts.iter().map(String::as_str).collect();
            let covered = [Covered {
                stage,
                unit: Unit::Chapter {
                    chapter,
                    texts: &texts,
                },
                state,
                why: why.clone(),
            }];
            findings::cover(write, m, task, &covered)
        })
        .unwrap();
    }

    /// 发现清单、覆盖账、各章、缺口四处的版本号。
    fn page_versions(&self) -> [u64; 4] {
        let manuscript = self.f.manuscript;
        let mut reader = self.f.book.read().unwrap();
        let page = ReadFindings {
            manuscript,
            view: None,
            filter: Box::default(),
            after: None,
        };
        let coverage = ReadCoverage { manuscript };
        let chapters = ReadChapterCoverage {
            manuscript,
            after: None,
        };
        let gaps = ReadGaps {
            manuscript,
            task: None,
            states: vec![],
            after: None,
        };
        [
            findings::page(&mut reader, &page).unwrap().1.0,
            findings::coverage(&mut reader, &coverage).unwrap().1.0,
            findings::chapters(&mut reader, &chapters).unwrap().1.0,
            findings::gaps(&mut reader, &gaps).unwrap().1.0,
        ]
    }

    fn marks(&self) -> usize {
        let mut reader = self.f.book.read().unwrap();
        let (counts, _) = ai7_marks::counts(&mut reader, self.f.manuscript).unwrap();
        counts.marks.iter().map(|one| one.3 as usize).sum()
    }
}

#[derive(Clone)]
struct Cross {
    volume: Option<(Option<ChapterId>, Option<ChapterId>)>,
    texts: Vec<String>,
    state: CoverageState,
}

fn cross(
    volume: Option<(Option<ChapterId>, Option<ChapterId>)>,
    texts: &[&str],
    state: CoverageState,
) -> Cross {
    Cross {
        volume,
        texts: texts.iter().map(|one| (*one).to_owned()).collect(),
        state,
    }
}

fn quoted(paragraph: ParagraphId, text: &str, part: &str) -> Quoted {
    let start = text[..text.find(part).unwrap()].encode_utf16().count() as u32;
    Quoted {
        at: Position {
            paragraph,
            start,
            end: start + part.encode_utf16().count() as u32,
        },
        quote: part.into(),
    }
}

fn found(at: Quoted) -> NewFinding {
    NewFinding {
        seen: Some(at),
        ..finding(FindingCategory::Wording, "自拟的理由。")
    }
}

fn finding(category: FindingCategory, reason: &str) -> NewFinding {
    NewFinding {
        category,
        seen: None,
        near: None,
        related: vec![],
        reason: reason.into(),
        fix: None,
        basis: Some("本书规则".into()),
        standard: None,
        sureness: Sureness::Likely,
        inferred: false,
        mechanical: false,
        loose: false,
        replaces: None,
    }
}

fn count(state: CoverageState, count: u32) -> (String, u32) {
    (format!("{state:?}"), count)
}

#[test]
fn replaying_the_same_results_adds_nothing() {
    let desk = Desk::new();
    let batch = || vec![desk.typo(), desk.plot(), desk.typo()];
    let once = desk.record(batch());
    assert_eq!(once.len(), 3);
    assert_ne!(once[0], once[2], "模型给了两条一样的，两条都在");
    let version = |desk: &Desk| {
        let asked = ReadFindings {
            manuscript: desk.f.manuscript,
            view: None,
            filter: Box::default(),
            after: None,
        };
        let mut reader = desk.f.book.read().unwrap();
        findings::page(&mut reader, &asked).unwrap().1
    };
    let at = version(&desk);
    // 重放：同一步、同一版、同样的内容。
    let again = desk.record(batch());
    assert_eq!(again, once);
    assert_eq!(desk.all().len(), 3);
    assert_eq!(version(&desk), at, "什么也没添，版本号不动");

    desk.check(once[0], Recheck::Change);
    desk.check(once[0], Recheck::Change);
    desk.dispose(
        once[2],
        Disposal::Merged {
            into: once[0],
            reason: None,
        },
    )
    .unwrap();
    let mark = desk.land(once[0]).unwrap();
    let at = version(&desk);
    desk.check(once[0], Recheck::Change);
    desk.dispose(
        once[2],
        Disposal::Merged {
            into: once[0],
            reason: None,
        },
    )
    .unwrap();
    assert_eq!(desk.land(once[0]).unwrap(), mark);
    desk.cover(
        CoverageStage::CloseCheck,
        &[(2, ONE)],
        CoverageState::Checked,
    );
    let covered = version(&desk);
    desk.cover(
        CoverageStage::CloseCheck,
        &[(2, ONE)],
        CoverageState::Checked,
    );
    assert_eq!(version(&desk), covered);
    assert!(covered.0 > at.0);
    assert_eq!(desk.marks(), 1);
}

#[test]
fn replaying_answers_fates_and_marks_adds_nothing() {
    let desk = Desk::new();
    let ids = desk.record(vec![desk.typo(), desk.plot()]);
    let replay = || {
        desk.check(ids[0], Recheck::Change);
        let into = ids[0];
        desk.dispose(ids[1], Disposal::Merged { into, reason: None })
            .unwrap();
        desk.land(ids[0]).unwrap()
    };
    let mark = replay();
    let before = desk.page_versions();
    assert_eq!(replay(), mark);
    assert_eq!(desk.page_versions(), before, "重放什么也不添");
    // 编辑删掉的标记，重放也不再加。
    desk.change_mark(MarkChange::Remove(mark));
    let before = desk.page_versions();
    assert_eq!(replay(), mark);
    assert_eq!((desk.marks(), desk.page_versions()), (0, before));
}

#[test]
fn a_finding_is_only_merged_into_one_that_is_still_there() {
    let desk = Desk::new();
    let ids = desk.record(vec![
        desk.typo(),
        desk.plot(),
        desk.unlocated(),
        desk.typo(),
        desk.plot(),
    ]);
    let merge = |into| desk.dispose(ids[0], Disposal::Merged { into, reason: None });
    let reason = "核不上".to_owned();
    desk.dispose(ids[1], Disposal::Dropped { reason }).unwrap();
    desk.dispose(ids[2], Disposal::Withdrawn { reason: None })
        .unwrap();
    let into = ids[3];
    desk.dispose(ids[4], Disposal::Merged { into, reason: None })
        .unwrap();
    for gone in [ids[0], ids[1], ids[2], ids[4]] {
        assert!(merge(gone).is_err());
    }
    let shown = desk.page(Some(FindingView::ByChapter), FindingFilter::default());
    assert!(shown.iter().any(|one| one.id == ids[0]), "还看得到");

    // 落了稿的还留着，可以并进去。它后来撤销了，重放照样什么也不添。
    desk.land(ids[3]).unwrap();
    merge(ids[3]).unwrap();
    desk.dispose(ids[3], Disposal::Withdrawn { reason: None })
        .unwrap();
    let before = desk.page_versions();
    merge(ids[3]).unwrap();
    assert_eq!(desk.page_versions(), before);
}

#[test]
fn only_what_is_settled_and_located_becomes_a_mark() {
    let desk = Desk::new();
    let ids = desk.record(vec![
        desk.typo(),
        desk.plot(),
        desk.unlocated(),
        desk.plot(),
    ]);
    assert_eq!(desk.marks(), 0, "发现不是标记");

    assert!(desk.land(ids[2]).is_err(), "没能定位的落不了稿");
    desk.dispose(
        ids[3],
        Disposal::Merged {
            into: ids[1],
            reason: Some("同一处".into()),
        },
    )
    .unwrap();
    assert!(desk.land(ids[3]).is_err(), "并掉的落不了稿");
    assert!(
        desk.dispose(ids[1], Disposal::Dropped { reason: " ".into() })
            .is_err()
    );
    assert!(
        desk.dispose(
            ids[1],
            Disposal::Merged {
                into: ids[1],
                reason: None
            }
        )
        .is_err()
    );
    assert!(
        desk.dispose(
            ids[1],
            Disposal::Merged {
                into: ids[3],
                reason: None
            }
        )
        .is_err()
    );
    desk.dispose(
        ids[2],
        Disposal::Dropped {
            reason: "核不上".into(),
        },
    )
    .unwrap();
    desk.check(ids[1], Recheck::Keep);
    assert!(desk.land(ids[1]).is_err(), "复审说不用改的不落稿");

    let mark = desk.land(ids[0]).unwrap();
    assert!(
        desk.dispose(
            ids[0],
            Disposal::Dropped {
                reason: "晚了".into()
            }
        )
        .is_err()
    );
    let landed = get(&desk.f.book.read().unwrap(), mark).unwrap();
    assert_eq!(landed.finding, Some(ids[0]));
    assert_eq!(landed.round, Some(desk.round));
    assert_eq!(
        (landed.kind, landed.replacement.as_deref()),
        (MarkKind::Suggestion, Some("靠岸"))
    );
    assert!(landed.placed);

    let all: BTreeMap<FindingId, Finding> =
        desk.all().into_iter().map(|one| (one.id, one)).collect();
    assert_eq!(all[&ids[0]].fate, FindingFate::Landed);
    assert_eq!(all[&ids[0]].mark, Some(mark));
    assert_eq!(all[&ids[0]].mark_state, Some(MarkState::Open));
    assert_eq!(all[&ids[0]].round, desk.round);
    assert_eq!(all[&ids[3]].merged_into, Some(ids[1]));
    assert_eq!(all[&ids[3]].fate_reason.as_deref(), Some("同一处"));
    assert_eq!(all[&ids[2]].fate_reason.as_deref(), Some("核不上"));
    assert!(all[&ids[3]].views.is_empty() && all[&ids[2]].views.is_empty());
    let coverage = desk.coverage();
    assert_eq!((coverage.merged, coverage.dropped), (1, 1));
    // 没落稿的不算编辑不采纳：标记里一条拒绝都没有。
    let mut reader = desk.f.book.read().unwrap();
    let (rejected, _) = mark_page(
        &mut reader,
        desk.f.manuscript,
        Filter::Of(MarkState::Rejected, MarkKind::Comment),
        None,
    )
    .unwrap();
    assert!(rejected.items.is_empty());
}

#[test]
fn the_program_says_which_are_doubtful_and_lists_them_all() {
    let desk = Desk::new();
    let doubt = NewFinding {
        sureness: Sureness::Doubt,
        ..desk.typo()
    };
    let inferred = NewFinding {
        inferred: true,
        basis: Some("".into()),
        ..desk.plot()
    };
    let ids = desk.record(vec![doubt, inferred, desk.unlocated(), desk.typo()]);
    let low: Vec<bool> = {
        let all: BTreeMap<FindingId, bool> = desk
            .all()
            .into_iter()
            .map(|one| (one.id, one.low))
            .collect();
        ids.iter().map(|id| all[id]).collect()
    };
    assert_eq!(low, [true, true, true, false]);
    assert_eq!(desk.counts().low, 3);
    assert_eq!(desk.counts().unsourced, 1, "空的来源就是没有来源");

    // 复审过的不再算“没有复核”；复审拿不准的按低把握显示。
    desk.check(ids[0], Recheck::Change);
    desk.check(ids[3], Recheck::Unsure);
    assert_eq!(desk.counts().low, 2);
    let shown = desk.page(
        None,
        FindingFilter {
            low: Some(true),
            ..FindingFilter::default()
        },
    );
    assert_eq!(shown.len(), 4);
    assert_eq!(
        desk.page(
            None,
            FindingFilter {
                sureness: vec![Sureness::Doubt],
                ..FindingFilter::default()
            }
        )
        .len(),
        1
    );
}

#[test]
fn a_clock_set_back_does_not_bring_back_an_older_answer() {
    let desk = Desk::new();
    let ids = desk.record(vec![desk.typo(), desk.plot()]);
    // 时钟还没拨回去的时候写的两行。
    desk.f.sql(&format!(
        "INSERT INTO finding_checks (id, finding, verdict, step, model, at)
             VALUES ('早', '{0}', 'keep', 's', 'm', unixepoch() + 86400);
         INSERT INTO finding_fates (id, finding, fate, at)
             VALUES ('早', '{1}', 'listed', unixepoch() + 86400);",
        ids[0], ids[1]
    ));
    desk.check(ids[0], Recheck::Change);
    desk.dispose(ids[1], Disposal::Collate).unwrap();
    let all: BTreeMap<FindingId, Finding> =
        desk.all().into_iter().map(|one| (one.id, one)).collect();
    assert_eq!(all[&ids[0]].recheck, Some(Recheck::Change));
    assert_eq!(all[&ids[1]].fate, FindingFate::Collate);
    assert_eq!(desk.coverage().collate, 1);
}

#[test]
fn the_latest_answer_and_fate_are_by_time_not_by_row() {
    // 合并两台电脑以后，时刻早的一行可能排在后面。
    let desk = Desk::new();
    let ids = desk.record(vec![desk.typo(), desk.plot(), desk.typo()]);
    let mark = desk.land(ids[2]).unwrap();
    desk.f.sql(&format!(
        "INSERT INTO finding_checks (id, finding, verdict, step, model, at) VALUES
             ('甲', '{0}', 'keep', 's', 'm', 2000), ('乙', '{0}', 'change', 's', 'm', 1000);
         INSERT INTO finding_fates (id, finding, fate, reason, at) VALUES
             ('甲', '{1}', 'dropped', '晚的', 2000), ('乙', '{1}', 'dropped', '早的', 1000),
             ('丙', '{2}', 'listed', NULL, 1000);",
        ids[0], ids[1], ids[2]
    ));
    let all: BTreeMap<FindingId, Finding> =
        desk.all().into_iter().map(|one| (one.id, one)).collect();
    assert_eq!(all[&ids[0]].recheck, Some(Recheck::Keep));
    assert!(desk.land(ids[0]).is_err(), "最晚的一次说不用改");
    assert_eq!(all[&ids[1]].fate_reason.as_deref(), Some("晚的"));
    assert_eq!(
        (all[&ids[2]].fate, all[&ids[2]].mark),
        (FindingFate::Landed, Some(mark))
    );
    assert_eq!(desk.land(ids[2]).unwrap(), mark);
    assert_eq!(desk.counts().views[1].open, 1);
    assert_eq!(desk.chapters()[1].open, 1);
    desk.text(2, "船绕过去。");
    let gaps = desk.gaps(CoverageStage::CloseCheck);
    assert!(gaps.iter().any(|gap| gap.mark == Some(mark)));
}

#[test]
fn three_views_overlap_and_keep_manuscript_order() {
    let desk = Desk::new();
    let loose = NewFinding {
        loose: true,
        ..desk.typo()
    };
    let ids = desk.record(vec![desk.unlocated(), desk.plot(), desk.typo(), loose]);
    let of = |view| -> Vec<FindingId> {
        desk.page(Some(view), FindingFilter::default())
            .iter()
            .map(|one| one.id)
            .collect()
    };
    let by_chapter = of(FindingView::ByChapter);
    assert_eq!(by_chapter.len(), 4);
    assert_eq!(by_chapter[3], ids[0], "没有位置的排在最后");
    assert_eq!(by_chapter[2], ids[1], "按稿件先后");
    assert_eq!(of(FindingView::Batch), [ids[2]], "宽松对上的不能成批");
    assert_eq!(of(FindingView::WithAuthor), [ids[1], ids[0]]);
    let counts = desk.counts();
    let totals: Vec<(FindingView, u32, u32)> = counts
        .views
        .iter()
        .map(|one| (one.view, one.total, one.open))
        .collect();
    use FindingView as V;
    assert_eq!(
        totals,
        [
            (V::WithAuthor, 2, 0),
            (V::ByChapter, 4, 0),
            (V::Batch, 1, 0)
        ]
    );
    desk.land(ids[2]).unwrap();
    assert!(
        desk.counts()
            .views
            .iter()
            .all(|one| one.open == u32::from(one.view != V::WithAuthor))
    );
    let chapter = desk.page(
        None,
        FindingFilter {
            chapters: vec![desk.chapters[1]],
            origins: vec![FindingOrigin::Model],
            categories: vec![FindingCategory::Timeline],
            ..FindingFilter::default()
        },
    );
    assert_eq!(chapter.len(), 1);
    assert_eq!(chapter[0].related.len(), 1);
}

#[test]
fn many_findings_come_a_page_at_a_time_without_loss() {
    let desk = Desk::new();
    let many = (0..450)
        .map(|at| NewFinding {
            reason: format!("第{at}条"),
            ..desk.typo()
        })
        .collect();
    let ids = desk.record(many);
    let mut seen: Vec<FindingId> = desk.all().iter().map(|one| one.id).collect();
    seen.sort();
    let mut ids = ids;
    ids.sort();
    assert_eq!(seen, ids);
}

#[test]
fn what_was_not_checked_is_never_counted_as_checked() {
    let desk = Desk::new();
    use CoverageStage as S;
    use CoverageState as C;
    assert_eq!(
        desk.stage(S::CloseCheck),
        BTreeMap::from([count(C::Unchecked, 5)])
    );
    assert_eq!(desk.coverage().whole, WholeBook::None);

    desk.cover(
        S::CloseCheck,
        &[(0, FRONT), (1, OPENS), (2, ONE)],
        C::Checked,
    );
    desk.cover_why(
        S::CloseCheck,
        &[(3, TWO), (4, THREE)],
        C::Refused,
        Some(GapWhy::Refused {
            refusal: Refusal::WindowExhausted,
        }),
    );
    assert_eq!(
        desk.stage(S::CloseCheck),
        BTreeMap::from([count(C::Checked, 3), count(C::Refused, 2)])
    );
    // “段落已读”和“跨卷疑点已核”分开记。
    assert_eq!(
        desk.stage(S::Read),
        BTreeMap::from([count(C::Unchecked, 5)])
    );
    assert_eq!(
        desk.stage(S::Reconcile),
        BTreeMap::from([count(C::Unchecked, 1)])
    );

    let gaps = desk.gaps(S::CloseCheck);
    assert_eq!(gaps.len(), 1, "一章里连着的合成一处");
    assert_eq!(gaps[0].chapter, Some(desk.chapters[1]));
    assert_eq!(gaps[0].next, GapNext::Continue);
    assert_eq!(gaps[0].task, Some(desk.task));
    let span = gaps[0].spans[0];
    assert_eq!(
        (span.from.paragraph, span.to.paragraph),
        (desk.p[3], desk.p[4])
    );

    // 同一份文字查过的，后来一次没查成不抹掉。
    desk.cover_why(
        S::CloseCheck,
        &[(2, ONE)],
        C::Unknown,
        Some(GapWhy::ResultUnknown {}),
    );
    assert_eq!(desk.stage(S::CloseCheck)[&format!("{:?}", C::Checked)], 3);

    // 改过字的就是“改动后未查”，不管记的是什么。
    desk.text(2, "船要绕到对岸才能靠岸。");
    assert_eq!(
        desk.stage(S::CloseCheck),
        BTreeMap::from([
            count(C::Checked, 2),
            count(C::Changed, 1),
            count(C::Refused, 2)
        ])
    );
    assert_eq!(desk.coverage().changed, 1);
    let changed: Vec<CoverageGap> = desk
        .gaps(S::CloseCheck)
        .into_iter()
        .filter(|gap| gap.state == C::Changed)
        .collect();
    assert_eq!(changed.len(), 1);
    assert_eq!((changed[0].task, changed[0].next), (None, GapNext::Fill));

    let chapters = desk.chapters();
    assert_eq!(
        chapters.iter().map(|one| one.chapter).collect::<Vec<_>>(),
        [None, Some(desk.chapters[0]), Some(desk.chapters[1])]
    );
    assert_eq!(chapters[1].title.as_deref(), Some(OPENS));
    // 第一章以前的段落，记的是稿件自己的号。
    let front: String = desk
        .f
        .book
        .read()
        .unwrap()
        .query_row(
            "SELECT chapter FROM coverage WHERE unit = ?1",
            [desk.p[0].to_string()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(front, desk.f.manuscript.to_string());
}

#[test]
fn the_whole_book_conclusion_says_when_it_is_about_older_words() {
    let desk = Desk::new();
    let (m, task) = (desk.f.manuscript, desk.task);
    desk.run(move |write| {
        let texts = [FRONT, OPENS, ONE, TWO, THREE];
        let all = [Covered {
            stage: CoverageStage::Read,
            unit: Unit::Manuscript { texts: &texts },
            state: CoverageState::Checked,
            why: None,
        }];
        findings::cover(write, m, task, &all)
    })
    .unwrap();
    assert_eq!(desk.coverage().whole, WholeBook::Read);
    desk.text(2, "船要绕到对岸才能靠岸。");
    assert_eq!(desk.coverage().whole, WholeBook::KeptUnchecked);
}

#[test]
fn findings_that_still_need_someone_are_gaps_with_a_next_step() {
    let desk = Desk::new();
    let doubt = NewFinding {
        sureness: Sureness::Doubt,
        ..desk.plot()
    };
    let ids = desk.record(vec![doubt, desk.unlocated(), desk.typo()]);
    let mark = desk.land(ids[2]).unwrap();
    desk.text(2, "船绕过去。");
    let gaps = desk.gaps(CoverageStage::CloseCheck);
    let of = |id| -> Vec<(CoverageState, GapNext, Option<MarkId>)> {
        gaps.iter()
            .filter(|gap| gap.finding == Some(id))
            .map(|gap| (gap.state, gap.next, gap.mark))
            .collect()
    };
    use CoverageState as C;
    assert_eq!(of(ids[0]), [(C::Low, GapNext::FillLow, None)]);
    // 没能定位的又是低把握：两样都列，低把握的缺口数和总览上那个数一样。
    assert_eq!(
        of(ids[1]),
        [
            (C::Low, GapNext::FillLow, None),
            (C::Unplaced, GapNext::SeeFinding, None)
        ]
    );
    assert_eq!(of(ids[2]), [(C::Unplaced, GapNext::Place, Some(mark))]);
    let low = gaps.iter().filter(|gap| gap.state == C::Low).count();
    assert_eq!(low as u32, desk.counts().low);
    // 没查到的段和要人管的发现排在一起，按稿件先后。
    let place = |gap: &CoverageGap| {
        desk.p
            .iter()
            .position(|p| *p == gap.spans[0].from.paragraph)
    };
    assert!(gaps.iter().map(place).is_sorted());

    // 接受另一条建议把这处改掉了的，是冲突，不说成要重定位。
    desk.f.sql(&format!(
        "UPDATE marks SET source = json_set(source, '$.conflict', '{}') WHERE id = '{mark}'",
        MarkId::random()
    ));
    let gaps = desk.gaps(CoverageStage::CloseCheck);
    assert!(gaps.iter().all(|gap| gap.finding != Some(ids[2])));

    // 哪一种工作找到的，就算在哪个阶段。
    for (work, stage) in [
        (WorkKind::LocalCheck, CoverageStage::LocalCheck),
        (WorkKind::DeepRead, CoverageStage::Read),
        (WorkKind::Recheck, CoverageStage::Recheck),
        (WorkKind::Reconcile, CoverageStage::Reconcile),
    ] {
        let batch = Batch {
            task: desk.task,
            step: "read-1/read/0".into(),
            work,
            model: Some("sample".into()),
            version: desk.version,
            findings: vec![NewFinding {
                sureness: Sureness::Doubt,
                ..desk.plot()
            }],
        };
        let m = desk.f.manuscript;
        let id = desk
            .run(move |write| findings::record(write, m, &batch))
            .unwrap()[0];
        let of = |stage| desk.gaps(stage).iter().any(|gap| gap.finding == Some(id));
        assert!(of(stage) && !of(CoverageStage::CloseCheck), "{stage:?}");
    }
}

#[test]
fn a_paragraph_taken_out_is_not_counted_but_its_finding_stays() {
    let desk = Desk::new();
    let ids = desk.record(vec![desk.typo()]);
    let base = {
        let reader = desk.f.book.read().unwrap();
        ai7_store::queue::version(&reader, None, Area::Text).unwrap()
    };
    desk.f
        .change(base.0, vec![ParagraphChange::Remove(desk.p[2])])
        .unwrap();
    desk.cover(
        CoverageStage::CloseCheck,
        &[(2, ONE)],
        CoverageState::Checked,
    );
    assert_eq!(
        desk.stage(CoverageStage::CloseCheck),
        BTreeMap::from([count(CoverageState::Unchecked, 4)])
    );
    assert_eq!(desk.all()[0].id, ids[0]);
}

#[test]
fn whole_chapters_and_volumes_are_checked_against_their_words() {
    let desk = Desk::new();
    let (m, task, chapters) = (desk.f.manuscript, desk.task, desk.chapters);
    use CoverageStage as S;
    use CoverageState as C;
    desk.run(move |write| {
        let covered = [
            Covered {
                stage: S::LocalCheck,
                unit: Unit::Chapter {
                    chapter: Some(chapters[0]),
                    texts: &[OPENS, ONE],
                },
                state: C::Checked,
                why: None,
            },
            // 第一卷是卷首连第一章，第二卷是第二章。
            Covered {
                stage: S::CrossCheck,
                unit: Unit::Volume {
                    first: None,
                    last: Some(chapters[0]),
                    texts: &[FRONT, OPENS, ONE],
                },
                state: C::Checked,
                why: None,
            },
            Covered {
                stage: S::CrossCheck,
                unit: Unit::Volume {
                    first: Some(chapters[1]),
                    last: Some(chapters[1]),
                    texts: &[TWO, THREE],
                },
                state: C::Unchecked,
                why: Some(GapWhy::NoModel {}),
            },
        ];
        findings::cover(write, m, task, &covered)
    })
    .unwrap();
    assert_eq!(
        desk.stage(S::LocalCheck),
        BTreeMap::from([count(C::Checked, 2), count(C::Unchecked, 3)])
    );
    assert_eq!(
        desk.stage(S::CrossCheck),
        BTreeMap::from([count(C::Checked, 1), count(C::Unchecked, 1)])
    );
    assert_eq!(desk.gaps(S::CrossCheck)[0].next, GapNext::SetUpModel);
    desk.text(2, "船要绕到对岸才能靠岸。");
    assert_eq!(desk.stage(S::LocalCheck)[&format!("{:?}", C::Changed)], 2);
    assert_eq!(
        desk.stage(S::CrossCheck),
        BTreeMap::from([count(C::Changed, 1), count(C::Unchecked, 1)])
    );
    // 两段改动后未查：一章里的两段都说不清改的是哪一段。
    assert_eq!(desk.coverage().changed, 2);

    // “改动后未查”是算出来的，“未核”要说得出为什么，两样都不收。
    for state in [C::Changed, C::Unchecked] {
        let refused = desk.run(move |write| {
            let covered = [Covered {
                stage: S::Read,
                unit: Unit::Manuscript { texts: &[FRONT] },
                state,
                why: None,
            }];
            findings::cover(write, m, task, &covered)
        });
        assert!(refused.is_err());
    }
}

#[test]
fn each_filter_narrows_the_same_list() {
    let desk = Desk::new();
    let ids = desk.record(vec![desk.typo(), desk.plot(), desk.unlocated()]);
    desk.land(ids[0]).unwrap();
    let of = |filter: FindingFilter| -> Vec<FindingId> {
        desk.page(None, filter).iter().map(|one| one.id).collect()
    };
    let all = FindingFilter::default;
    assert_eq!(
        of(FindingFilter {
            ids: vec![ids[1]],
            ..all()
        }),
        [ids[1]]
    );
    assert_eq!(
        of(FindingFilter {
            fates: vec![FindingFate::Open],
            ..all()
        }),
        [ids[1], ids[2]]
    );
    assert_eq!(
        of(FindingFilter {
            states: vec![MarkState::Open],
            ..all()
        }),
        [ids[0]]
    );
    assert_eq!(
        of(FindingFilter {
            origins: vec![FindingOrigin::Rules],
            ..all()
        }),
        []
    );
    assert_eq!(
        of(FindingFilter {
            task: Some(TaskId::random()),
            ..all()
        }),
        []
    );
    // 稿件存了新版、比过以后，才说这一条还算不算数。
    assert_eq!(desk.all()[0].standing, None);
    desk.f.sql(&format!(
        "INSERT INTO standings (result, result_kind, version, fate)
             VALUES ('{}', 'finding', '{}', 'redo')",
        ids[0], desk.version
    ));
    assert_eq!(desk.all()[0].standing, Some(Standing::Redo));
}

#[test]
fn only_the_latest_way_of_splitting_is_counted() {
    let desk = Desk::new();
    let [one, two] = desk.chapters;
    use CoverageStage::CrossCheck as S;
    use CoverageState as C;
    let first = Some((None, Some(one)));
    let second = Some((Some(two), Some(two)));
    let head = [FRONT, OPENS, ONE];
    let tail = [TWO, THREE];
    let all = [FRONT, OPENS, ONE, TWO, THREE];
    desk.cross(&[
        cross(first, &head, C::Unknown),
        cross(second, &tail, C::Checked),
    ])
    .unwrap();
    assert_eq!(
        desk.stage(S),
        BTreeMap::from([count(C::Checked, 1), count(C::Unknown, 1)])
    );
    // 重审整本一个窗口：旧卷和它们的缺口一起没有了。
    desk.cross(&[cross(None, &all, C::Skipped)]).unwrap();
    assert_eq!(desk.stage(S), BTreeMap::from([count(C::Skipped, 1)]));
    assert_eq!(desk.gaps(S), []);

    desk.cross(&[
        cross(first, &head, C::Checked),
        cross(second, &tail, C::Checked),
    ])
    .unwrap();
    assert_eq!(desk.stage(S), BTreeMap::from([count(C::Checked, 2)]));
    let new = "船要绕到对岸才能靠岸。";
    desk.text(2, new);
    let all = [FRONT, OPENS, new, TWO, THREE];
    desk.cross(&[cross(None, &all, C::Checked)]).unwrap();
    assert_eq!(desk.stage(S), BTreeMap::from([count(C::Checked, 1)]));
    assert_eq!(desk.gaps(S), []);
    // 又改成一卷到底。
    desk.cross(&[cross(Some((None, Some(two))), &all, C::Checked)])
        .unwrap();
    assert_eq!(desk.stage(S), BTreeMap::from([count(C::Checked, 1)]));
    assert_eq!(desk.gaps(S), []);

    // 一次交来、文字都对得上的两卷不能共用一章。
    assert!(
        desk.cross(&[
            cross(first, &[FRONT, OPENS, new], C::Checked),
            cross(
                Some((Some(one), Some(two))),
                &[OPENS, new, TWO, THREE],
                C::Checked
            ),
        ])
        .is_err()
    );
}

#[test]
fn a_volume_nobody_recorded_is_a_gap_and_checking_one_keeps_the_others() {
    let desk = Desk::new();
    let [one, two] = desk.chapters;
    use CoverageStage::CrossCheck as S;
    use CoverageState as C;
    let head = [FRONT, OPENS, ONE];
    // 记了卷首，后两章还没有轮到。
    desk.cross(&[cross(Some((None, None)), &[FRONT], C::Checked)])
        .unwrap();
    assert_eq!(
        desk.stage(S),
        BTreeMap::from([count(C::Checked, 1), count(C::Unchecked, 1)])
    );
    let gaps = desk.gaps(S);
    assert_eq!(gaps.len(), 1);
    assert_eq!((gaps[0].state, gaps[0].next), (C::Unchecked, GapNext::Fill));
    let span = gaps[0].spans[0];
    assert_eq!(
        (span.from.paragraph, span.to.paragraph),
        (desk.p[1], desk.p[4])
    );

    desk.cross(&[cross(Some((None, Some(one))), &head, C::Checked)])
        .unwrap();
    desk.cross(&[cross(
        Some((Some(two), Some(two))),
        &[TWO, THREE],
        C::Unknown,
    )])
    .unwrap();
    assert_eq!(
        desk.stage(S),
        BTreeMap::from([count(C::Checked, 1), count(C::Unknown, 1)])
    );
}

#[test]
fn a_finding_that_holds_again_goes_back_to_the_mark_it_had() {
    let desk = Desk::new();
    let ids = desk.record(vec![desk.typo()]);
    let mark = desk.land(ids[0]).unwrap();
    desk.dispose(ids[0], Disposal::Withdrawn { reason: None })
        .unwrap();
    assert!(desk.counts().views.iter().all(|one| one.total == 0));
    assert!(
        desk.land(ids[0]).is_err(),
        "撤销中的不能直接落稿，须先记回在列"
    );
    desk.dispose(ids[0], Disposal::Listed).unwrap();
    assert_eq!(desk.land(ids[0]).unwrap(), mark);
    assert_eq!(desk.marks(), 1);
    assert_eq!(desk.all()[0].mark, Some(mark));

    // 撤销时照规矩删掉了标记的，重新成立时另加一条。
    desk.dispose(ids[0], Disposal::Withdrawn { reason: None })
        .unwrap();
    desk.change_mark(MarkChange::Remove(mark));
    desk.dispose(ids[0], Disposal::Listed).unwrap();
    assert_ne!(desk.land(ids[0]).unwrap(), mark);
    assert_eq!(desk.marks(), 1);
}

#[test]
fn the_same_words_found_by_another_step_or_task_are_another_finding() {
    let desk = Desk::new();
    let first = desk.record_as(desk.task, "check-1/read/0", vec![desk.typo()]);
    let other_step = desk.record_as(desk.task, "check-1/read/1", vec![desk.typo()]);
    let task = TaskId::random();
    desk.f.sql(&format!(
        r#"INSERT INTO tasks (id, kind, title, state, frozen)
           VALUES ('{task}', 'review', '再审', 'running', '{{"round":"{}"}}')"#,
        desk.round
    ));
    let other_task = desk.record_as(task, "check-1/read/0", vec![desk.typo()]);
    assert_eq!(desk.all().len(), 3);
    assert!(first != other_step && first != other_task && other_step != other_task);
    // 倒着重放，一条不添。
    desk.record_as(task, "check-1/read/0", vec![desk.typo()]);
    desk.record_as(desk.task, "check-1/read/1", vec![desk.typo()]);
    desk.record_as(desk.task, "check-1/read/0", vec![desk.typo()]);
    assert_eq!(desk.all().len(), 3);
}

#[test]
fn a_footnote_belongs_to_the_chapter_that_refers_to_it() {
    let note = |part, text| Paragraph {
        part,
        ..Paragraph::body(text)
    };
    let foot = note(Part::Footnote, "注一：渡口旧称。");
    let more = note(Part::Footnote, "注一的第二段。");
    let end = note(Part::Endnote, "没有人引的尾注。");
    let mut first = Paragraph::body(ONE);
    first
        .set_anchors(&[Anchor {
            at: 1,
            what: Anchored::Note { note: foot.id },
        }])
        .unwrap();
    let paragraphs = vec![
        Paragraph::body(OPENS),
        first,
        Paragraph::body(TWO),
        Paragraph::body(THREE),
        foot.clone(),
        more.clone(),
        end.clone(),
    ];
    let desk = Desk::of(paragraphs, [0, 2]);
    let ids = desk.record(vec![found(quoted(foot.id, &foot.text, "旧称"))]);
    desk.land(ids[0]).unwrap();
    assert_eq!(desk.all()[0].chapter, Some(desk.chapters[0]));
    let chapters = desk.chapters();
    let numbers: Vec<(u32, u32)> = chapters.iter().map(|c| (c.findings, c.open)).collect();
    assert_eq!(numbers, [(1, 1), (0, 0)]);

    let (m, task, [one, two]) = (desk.f.manuscript, desk.task, desk.chapters);
    let texts = [
        vec![OPENS.to_owned(), ONE.to_owned(), foot.text, more.text],
        vec![TWO.to_owned(), THREE.to_owned(), end.text],
    ];
    desk.run(move |write| {
        let texts: Vec<Vec<&str>> = texts
            .iter()
            .map(|all| all.iter().map(String::as_str).collect())
            .collect();
        let covered: Vec<Covered<'_>> = [one, two]
            .into_iter()
            .zip(&texts)
            .map(|(chapter, texts)| Covered {
                stage: CoverageStage::Read,
                unit: Unit::Chapter {
                    chapter: Some(chapter),
                    texts,
                },
                state: CoverageState::Checked,
                why: None,
            })
            .collect();
        findings::cover(write, m, task, &covered)
    })
    .unwrap();
    assert_eq!(
        desk.stage(CoverageStage::Read),
        BTreeMap::from([count(CoverageState::Checked, 7)])
    );
    let by_chapter: Vec<u32> = desk
        .chapters()
        .iter()
        .map(|c| {
            let read = c.stages.iter().find(|s| s.stage == CoverageStage::Read);
            read.unwrap().counts[0].count
        })
        .collect();
    assert_eq!(by_chapter, [4, 3], "注算在引它的那一章");
    // 整本的缺口指的是正文从哪到哪，不指到注上。
    let span = desk.gaps(CoverageStage::Reconcile)[0].spans[0];
    assert_eq!(
        (span.from.paragraph, span.to.paragraph),
        (desk.p[0], desk.p[3])
    );
}

#[test]
fn positions_follow_the_words_as_they_are_now() {
    let text = "那天大雪封了渡口，船要绕到对岸才能靠。";
    let paragraphs = [OPENS, text, TWO].map(Paragraph::body).to_vec();
    let desk = Desk::of(paragraphs, [0, 2]);
    let p = desk.p[1];
    let ids = desk.record(vec![
        found(quoted(p, text, "大雪")),
        NewFinding {
            sureness: Sureness::Doubt,
            related: vec![quoted(p, text, "渡口")],
            ..found(quoted(p, text, "靠"))
        },
        NewFinding {
            sureness: Sureness::Doubt,
            ..found(quoted(p, text, "对岸"))
        },
    ]);
    desk.land(ids[0]).unwrap();
    let mark = desk.land(ids[1]).unwrap();
    let snow = quoted(p, text, "大雪").at;
    desk.edit(vec![EditChange::Text(TextChange {
        paragraph: p,
        start: snow.start,
        end: snow.end,
        text: "好大的一场雪".into(),
        before_anchors: false,
    })]);
    let cut = |seen: &Quoted| {
        let text: Vec<u16> = desk.read_text(seen.at.paragraph).encode_utf16().collect();
        String::from_utf16_lossy(&text[seen.at.start as usize..seen.at.end as usize])
    };
    let seen = |id| {
        let one = desk.all().into_iter().find(|one| one.id == id).unwrap();
        (one.seen.unwrap(), one.related)
    };
    for id in [ids[1], ids[2]] {
        let (at, related) = seen(id);
        assert_eq!(cut(&at), at.quote);
        for one in &related {
            assert_eq!(cut(one), one.quote);
        }
    }
    // 缺口指的也是现在的那几个字。
    let spans: Vec<Span> = desk
        .gaps(CoverageStage::CloseCheck)
        .into_iter()
        .filter(|gap| gap.finding == Some(ids[2]))
        .flat_map(|gap| gap.spans)
        .collect();
    let at = seen(ids[2]).0.at;
    assert_eq!(
        (spans[0].from.offset, spans[0].to.offset),
        (at.start, at.end)
    );

    let split = desk.read_text(p).find('，').unwrap();
    let split = desk.read_text(p)[..split].encode_utf16().count() as u32 + 1;
    let new = ParagraphId::random();
    desk.edit(vec![EditChange::Split {
        paragraph: p,
        at: split,
        new,
        kept: Half::Front,
        before_anchors: false,
    }]);
    let (at, _) = seen(ids[1]);
    assert_eq!(at.at.paragraph, new, "跟着标记走到后一段");
    assert_eq!(cut(&at), "靠");
    let marked = get(&desk.f.book.read().unwrap(), mark).unwrap();
    assert_eq!(marked.position, at.at);
}

#[test]
fn chapter_numbers_follow_the_chapters_as_they_are_now() {
    let desk = Desk::new();
    let ids = desk.record(vec![
        found(desk.quoted(2, ONE, "靠")),
        found(desk.quoted(4, THREE, "大雪")),
    ]);
    desk.land(ids[0]).unwrap();
    desk.land(ids[1]).unwrap();
    let numbers = || -> Vec<(Option<ChapterId>, u32, u32)> {
        let chapters = desk.chapters();
        chapters
            .iter()
            .map(|c| (c.chapter, c.findings, c.open))
            .collect()
    };
    let in_chapter = |chapter| {
        desk.page(
            None,
            FindingFilter {
                chapters: vec![chapter],
                ..FindingFilter::default()
            },
        )
    };
    let [one, two] = desk.chapters;
    assert_eq!(
        numbers(),
        [(None, 0, 0), (Some(one), 1, 1), (Some(two), 1, 1)]
    );
    // 第二章并进第一章。
    desk.edit(vec![EditChange::Chapter {
        paragraph: desk.p[3],
        chapter: None,
    }]);
    assert_eq!(numbers(), [(None, 0, 0), (Some(one), 2, 2)]);
    assert!(desk.all().iter().all(|f| f.chapter == Some(one)));
    assert_eq!(in_chapter(one).len(), 2);
    assert_eq!(in_chapter(two).len(), 0);
    // 从中间另起一章。
    let new = ChapterId::random();
    desk.edit(vec![EditChange::Chapter {
        paragraph: desk.p[2],
        chapter: Some(Chapter {
            id: new,
            title: None,
        }),
    }]);
    assert_eq!(
        numbers(),
        [(None, 0, 0), (Some(one), 0, 0), (Some(new), 2, 2)]
    );
    assert_eq!(in_chapter(new).len(), 2);
    // 段停用了的按它原处归。
    desk.edit(vec![EditChange::Remove {
        paragraph: desk.p[4],
    }]);
    // 标记成了待重定位，还是等着处置。
    assert_eq!(numbers()[2], (Some(new), 2, 2));
}

#[test]
fn each_chapter_keeps_its_own_numbers() {
    let desk = Desk::new();
    use CoverageStage::CloseCheck as S;
    use CoverageState as C;
    let ids = desk.record(vec![desk.typo(), desk.plot(), desk.unlocated()]);
    desk.land(ids[0]).unwrap();
    let mark = desk.land(ids[1]).unwrap();
    desk.cover(S, &[(1, OPENS), (2, ONE)], C::Checked);
    desk.cover_why(S, &[(3, TWO)], C::Refused, Some(GapWhy::NoModel {}));
    let numbers = || -> Vec<(u32, u32, BTreeMap<String, u32>)> {
        let chapters = desk.chapters();
        chapters
            .iter()
            .map(|c| {
                let stage = c.stages.iter().find(|one| one.stage == S).unwrap();
                let counts = stage
                    .counts
                    .iter()
                    .map(|one| count(one.state, one.count))
                    .collect();
                (c.findings, c.open, counts)
            })
            .collect()
    };
    // 没能定位的那一条哪一章都不算，第一章以前也不算。
    assert_eq!(
        numbers(),
        [
            (0, 0, BTreeMap::from([count(C::Unchecked, 1)])),
            (1, 1, BTreeMap::from([count(C::Checked, 2)])),
            (
                1,
                1,
                BTreeMap::from([count(C::Refused, 1), count(C::Unchecked, 1)])
            ),
        ]
    );
    let open = || -> Vec<u32> { desk.counts().views.iter().map(|one| one.open).collect() };
    assert_eq!(open(), [1, 2, 1]);
    // 处置过的不再等着。
    desk.change_mark(MarkChange::Decide(Decision {
        id: DecisionId::random(),
        mark,
        state: MarkState::Rejected,
        reason: None,
        applied: None,
        at: None,
    }));
    assert_eq!(open(), [0, 1, 1]);
    assert_eq!((numbers()[2].0, numbers()[2].1), (1, 0));
    // 撤销的哪种看法里都没有。
    desk.dispose(ids[2], Disposal::Withdrawn { reason: None })
        .unwrap();
    let totals: Vec<u32> = desk.counts().views.iter().map(|one| one.total).collect();
    assert_eq!(totals, [1, 2, 1]);
    for view in FindingView::ALL {
        let page = desk.page(Some(view), FindingFilter::default());
        assert!(page.iter().all(|one| one.id != ids[2]));
    }
}

#[test]
fn every_state_that_is_not_done_is_a_gap_with_a_next_step() {
    use CoverageState as C;
    use GapNext as N;
    // 每一种写得进去的情形占一段，中间用查过的隔开。
    let writable = [
        (C::Checked, None),
        (C::Updated, None),
        (C::MinorKept, None),
        (C::Skipped, None),
        (C::KeptUnchecked, Some(N::Fill)),
        (C::Low, Some(N::Fill)),
        (C::Refused, Some(N::Continue)),
        (C::Unknown, Some(N::SeeSends)),
        (C::Unplaced, Some(N::Fill)),
        (C::NotReadWhole, Some(N::Fill)),
        (C::ToRecheck, Some(N::Fill)),
    ];
    let mut paragraphs: Vec<Paragraph> = (0..writable.len())
        .map(|at| Paragraph::body(format!("第{at}段。")))
        .collect();
    paragraphs.push(Paragraph::body("　"));
    paragraphs.push(Paragraph::body("认不得的一段。"));
    paragraphs.push(Paragraph::body("要配模型的一段。"));
    let desk = Desk::of(paragraphs, [0, 1]);
    let stage = CoverageStage::CloseCheck;
    for (at, (state, _)) in writable.iter().enumerate() {
        desk.cover_why(stage, &[(at, &format!("第{at}段。"))], *state, None);
    }
    let odd = writable.len() + 1;
    desk.cover(stage, &[(odd, "认不得的一段。")], C::Checked);
    desk.f
        .sql("UPDATE coverage SET state = 'new_kind' WHERE content = ai7_digest('认不得的一段。')");
    desk.cover_why(
        stage,
        &[(odd + 1, "要配模型的一段。")],
        C::Unchecked,
        Some(GapWhy::NoModel {}),
    );
    let mut expected: BTreeMap<String, u32> =
        writable.iter().map(|(state, _)| count(*state, 1)).collect();
    expected.insert(format!("{:?}", C::Unchecked), 2);
    assert_eq!(desk.stage(stage), expected, "空白段不数");

    let gaps = desk.gaps(stage);
    let listed: Vec<(ParagraphId, CoverageState, GapNext)> = gaps
        .iter()
        .map(|gap| (gap.spans[0].from.paragraph, gap.state, gap.next))
        .collect();
    let mut wanted: Vec<(ParagraphId, CoverageState, GapNext)> = writable
        .iter()
        .enumerate()
        .filter_map(|(at, (state, next))| next.map(|next| (desk.p[at], *state, next)))
        .collect();
    // 做这次审阅的任务还没有结束，认不得的接着做就是。
    wanted.push((desk.p[odd], C::Unchecked, N::Continue));
    wanted.push((desk.p[odd + 1], C::Unchecked, N::SetUpModel));
    assert_eq!(listed, wanted);

    // 任务做完了就没有“接着做”，要另外补查。
    desk.f
        .sql("UPDATE tasks SET state = 'done', page = 'finished'");
    for one in &mut wanted {
        if one.2 == N::Continue {
            one.2 = N::Fill;
        }
    }
    let listed: Vec<_> = desk
        .gaps(stage)
        .iter()
        .map(|gap| (gap.spans[0].from.paragraph, gap.state, gap.next))
        .collect();
    assert_eq!(listed, wanted);
}

#[test]
fn a_long_list_of_gaps_loses_nothing_and_can_be_narrowed() {
    let texts: Vec<String> = (0..500).map(|at| format!("第{at}段。")).collect();
    let paragraphs = texts.iter().map(|t| Paragraph::body(t.as_str())).collect();
    let desk = Desk::of(paragraphs, [0, 1]);
    let stage = CoverageStage::CloseCheck;
    let done: Vec<(usize, &str)> = (1..500)
        .step_by(2)
        .map(|at| (at, texts[at].as_str()))
        .collect();
    desk.cover(stage, &done, CoverageState::Checked);
    desk.cover(stage, &[(2, &texts[2])], CoverageState::Unknown);
    let gaps = desk.gaps(stage);
    assert_eq!(gaps.len(), 250);
    let mut at: Vec<ParagraphId> = gaps.iter().map(|g| g.spans[0].from.paragraph).collect();
    at.dedup();
    assert_eq!(at.len(), 250);
    let narrowed = |task, states: Vec<CoverageState>| {
        let asked = ReadGaps {
            manuscript: desk.f.manuscript,
            task,
            states,
            after: None,
        };
        let mut reader = desk.f.book.read().unwrap();
        let page = findings::gaps(&mut reader, &asked).unwrap().0;
        (page.items.len(), page.next.is_some())
    };
    assert_eq!(narrowed(None, vec![]), (200, true));
    assert_eq!(narrowed(None, vec![CoverageState::Unknown]), (1, false));
    assert_eq!(narrowed(Some(desk.task), vec![]), (1, false));
    assert_eq!(narrowed(Some(TaskId::random()), vec![]), (0, false));
}

#[test]
fn a_book_with_nothing_left_still_reads_its_old_volumes() {
    let desk = Desk::new();
    desk.cross(&[cross(Some((None, None)), &[FRONT], CoverageState::Checked)])
        .unwrap();
    desk.edit(
        desk.p
            .iter()
            .map(|p| EditChange::Remove { paragraph: *p })
            .collect(),
    );
    assert_eq!(desk.stage(CoverageStage::CrossCheck), BTreeMap::new());
    assert_eq!(desk.gaps(CoverageStage::CrossCheck), []);
}

/// 六段三章，每章两段。
fn three_chapters() -> (Desk, [ChapterId; 3], [String; 6]) {
    let texts = [
        "第一章　渡口",
        "船靠了岸。",
        "第二章　入伏",
        "天很热。",
        "第三章　秋分",
        "叶子黄了。",
    ]
    .map(str::to_owned);
    let desk = Desk::of(
        texts.iter().map(|t| Paragraph::body(t.as_str())).collect(),
        [0, 2],
    );
    let third = ChapterId::random();
    desk.edit(vec![EditChange::Chapter {
        paragraph: desk.p[4],
        chapter: Some(Chapter {
            id: third,
            title: None,
        }),
    }]);
    let [one, two] = desk.chapters;
    (desk, [one, two, third], texts)
}

/// 冻结那一版的分法：一章一卷。
fn volumes(chapters: [ChapterId; 3], texts: &[String; 6]) -> Vec<Cross> {
    chapters
        .iter()
        .zip(texts.chunks(2))
        .map(|(chapter, texts)| {
            let ends = Some((Some(*chapter), Some(*chapter)));
            Cross {
                volume: ends,
                texts: texts.to_vec(),
                state: CoverageState::Checked,
            }
        })
        .collect()
}

#[test]
fn chapters_merged_or_moved_while_being_checked_do_not_fail_the_write() {
    use CoverageStage::CrossCheck as S;
    use CoverageState as C;
    // 查的时候第二章并进第一章，三卷和一条发现在同一次写入里交。
    let (desk, chapters, texts) = three_chapters();
    desk.edit(vec![EditChange::Chapter {
        paragraph: desk.p[2],
        chapter: None,
    }]);
    let (m, task, version) = (desk.f.manuscript, desk.task, desk.version);
    let units = volumes(chapters, &texts);
    let found = found(quoted(desk.p[1], &texts[1], "船"));
    desk.run(move |write| {
        let batch = Batch {
            task,
            step: "cross/0".into(),
            work: WorkKind::CloseCheck,
            model: Some("sample".into()),
            version,
            findings: vec![found.clone()],
        };
        findings::record(write, m, &batch)?;
        let texts: Vec<Vec<&str>> = units
            .iter()
            .map(|one| one.texts.iter().map(String::as_str).collect())
            .collect();
        let covered: Vec<Covered<'_>> = units
            .iter()
            .zip(&texts)
            .map(|(one, texts)| {
                let (first, last) = one.volume.unwrap();
                Covered {
                    stage: S,
                    unit: Unit::Volume { first, last, texts },
                    state: one.state,
                    why: None,
                }
            })
            .collect();
        findings::cover(write, m, task, &covered)
    })
    .unwrap();
    assert_eq!(desk.all().len(), 1);
    assert_eq!(
        desk.stage(S),
        BTreeMap::from([count(C::Changed, 2), count(C::Checked, 1)])
    );

    // 查的时候整章挪了位置：第二章挪到第三章后面，两卷按现在的章次算互相重叠。
    let (desk, [one, two, three], texts) = three_chapters();
    desk.edit(vec![
        EditChange::Move {
            paragraph: desk.p[2],
            after: Some(desk.p[5]),
        },
        EditChange::Move {
            paragraph: desk.p[3],
            after: Some(desk.p[2]),
        },
    ]);
    let all: Vec<&str> = texts.iter().map(String::as_str).collect();
    desk.cross(&[
        cross(Some((Some(one), Some(two))), &all[..4], C::Checked),
        cross(Some((Some(three), Some(three))), &all[4..], C::Checked),
    ])
    .unwrap();
    assert_eq!(
        desk.stage(S),
        BTreeMap::from([count(C::Changed, 1), count(C::Checked, 1)])
    );
    // 头尾次序颠倒了的卷照记成改动后未查，不收别的卷。
    desk.cross(&[cross(Some((Some(two), Some(three))), &all[2..], C::Checked)])
        .unwrap();
    assert_eq!(
        desk.stage(S),
        BTreeMap::from([count(C::Changed, 2), count(C::Checked, 1)])
    );

    // 反过来：前一卷一个字没改，第二章挪到了它前面，后一卷因此和它重叠。
    let (desk, [one, two, three], texts) = three_chapters();
    desk.edit(vec![
        EditChange::Move {
            paragraph: desk.p[2],
            after: None,
        },
        EditChange::Move {
            paragraph: desk.p[3],
            after: Some(desk.p[2]),
        },
    ]);
    let all: Vec<&str> = texts.iter().map(String::as_str).collect();
    desk.cross(&[
        cross(Some((Some(one), Some(one))), &all[..2], C::Checked),
        cross(Some((Some(two), Some(three))), &all[2..], C::Checked),
    ])
    .unwrap();
    assert_eq!(
        desk.stage(S),
        BTreeMap::from([count(C::Changed, 1), count(C::Checked, 1)])
    );
}

#[test]
fn volumes_over_the_same_paragraphs_come_in_one_order_every_time() {
    use CoverageStage::CrossCheck as S;
    use CoverageState as C;
    // 第一章的号最大：只按单位号排，它的卷就到了最后。
    let one: ChapterId = "ffffffff-ffff-4fff-bfff-ffffffffffff".parse().unwrap();
    let texts = ["一", "船靠了岸。", "二", "天很热。", "三", "叶子黄了。"];
    let mut paragraphs = texts.map(Paragraph::body).to_vec();
    paragraphs[0].chapter = Some(Chapter {
        id: one,
        title: None,
    });
    let desk = Desk::of(paragraphs, [2, 4]);
    let [two, three] = desk.chapters;
    let volume =
        |chapter, texts: &[&str], state| cross(Some((Some(chapter), Some(chapter))), texts, state);
    // 每次读都另排一遍，多读几次。
    let listed = |wanted: &[C]| {
        for _ in 0..16 {
            let states: Vec<C> = desk.gaps(S).iter().map(|gap| gap.state).collect();
            assert_eq!(states, wanted);
        }
    };
    // 第二章并进第一章，它那一卷挂在全书上：从同一段开始，先到头的在前。
    desk.edit(vec![unchapter(&desk, 2)]);
    desk.cross(&[
        volume(one, &texts[..4], C::Unknown),
        volume(two, &texts[2..4], C::Checked),
        volume(three, &texts[4..], C::Checked),
    ])
    .unwrap();
    listed(&[C::Unknown, C::Changed]);
    // 第三章也并进来：三卷都是从头到尾，按单位号排。
    desk.edit(vec![unchapter(&desk, 4)]);
    desk.cross(&[
        volume(one, &texts, C::Unknown),
        volume(two, &texts[2..4], C::Checked),
        volume(three, &texts[4..], C::Checked),
    ])
    .unwrap();
    listed(&[C::Changed, C::Changed, C::Unknown]);
}

#[test]
fn a_late_result_about_older_words_does_not_replace_a_newer_one() {
    use CoverageStage as S;
    use CoverageState as C;
    let desk = Desk::new();
    let [one, two] = desk.chapters;
    let new = "船要绕到对岸才能靠岸。";
    let book = |text| [FRONT, OPENS, text, TWO, THREE];
    let first = Some((None, Some(one)));
    let whole_book = |stage, text: &'static str, state| {
        let (m, task) = (desk.f.manuscript, desk.task);
        desk.run(move |write| {
            let texts = [FRONT, OPENS, text, TWO, THREE];
            let covered = [Covered {
                stage,
                unit: Unit::Manuscript { texts: &texts },
                state,
                why: None,
            }];
            findings::cover(write, m, task, &covered)
        })
        .unwrap();
    };
    let deliver = |text: &'static str, state| {
        desk.cover(S::CloseCheck, &[(2, text)], state);
        desk.whole_chapter(S::Read, Some(one), &[OPENS, text], state);
        desk.cross(&[cross(first, &book(text)[..3], state)])
            .unwrap();
        whole_book(S::Reconcile, text, state);
        whole_book(S::Read, text, state);
    };
    // 每个阶段里不是“没查”的有几处。
    let said = || {
        [S::CloseCheck, S::Read, S::CrossCheck, S::Reconcile].map(|stage| {
            let mut all = desk.stage(stage);
            all.remove(&format!("{:?}", C::Unchecked));
            all
        })
    };
    let each = |state| {
        [
            BTreeMap::from([count(state, 1)]),
            BTreeMap::from([count(state, 2)]),
            BTreeMap::from([count(state, 1)]),
            BTreeMap::from([count(state, 1)]),
        ]
    };
    // 账上没有照现在的文字记的，早先文字的结果照记，说成改动后未查。
    desk.text(2, new);
    deliver(ONE, C::Checked);
    assert_eq!(said(), each(C::Changed));
    // 照现在的文字查过了，早先文字的结果再来，什么也不动。
    deliver(new, C::Updated);
    let before = desk.page_versions();
    deliver(ONE, C::Checked);
    assert_eq!(said(), each(C::Updated));
    assert_eq!(desk.coverage().whole, WholeBook::Updated);
    assert_eq!(desk.page_versions(), before);
    // 没有自己那一行的段读的是整章的结论，也不拿旧的一段盖在上面。
    desk.cover(S::Read, &[(2, ONE)], C::Checked);
    assert_eq!(said(), each(C::Updated));
    assert_eq!(desk.page_versions(), before);
    // 照现在的文字另查的一段照旧盖在上面；照现在文字查的卷也还能换掉早先的。
    desk.cover(S::Read, &[(2, new)], C::Skipped);
    desk.cross(&[cross(first, &book(new)[..3], C::Skipped)])
        .unwrap();
    assert_eq!(desk.stage(S::Read)[&format!("{:?}", C::Skipped)], 1);
    assert_eq!(desk.stage(S::CrossCheck)[&format!("{:?}", C::Skipped)], 1);

    // 整章的旧结论没有写进去的地方，也不收掉里面照现在文字查过的段。
    desk.cover(S::Recheck, &[(4, THREE)], C::Checked);
    desk.whole_chapter(S::Recheck, Some(two), &[TWO, "早先的话。"], C::Checked);
    assert_eq!(
        desk.stage(S::Recheck),
        BTreeMap::from([
            count(C::Checked, 1),
            count(C::Changed, 1),
            count(C::Unchecked, 3)
        ])
    );
}

#[test]
fn a_result_finished_while_words_moved_on_still_replaces_an_older_stale_row() {
    use CoverageStage as S;
    use CoverageState as C;
    let desk = Desk::new();
    let one = desk.chapters[0];
    let second = "船要绕到对岸才能靠岸。";
    let third = "船要绕到对岸才能稳稳靠岸。";
    let whole_book = |text: &'static str, state, why: Option<GapWhy>| {
        let (m, task) = (desk.f.manuscript, desk.task);
        desk.run(move |write| {
            let texts = [FRONT, OPENS, text, TWO, THREE];
            let covered = [Covered {
                stage: S::Read,
                unit: Unit::Manuscript { texts: &texts },
                state,
                why: why.clone(),
            }];
            findings::cover(write, m, task, &covered)
        })
        .unwrap();
    };

    // 第一版记过，改到第二版重查；结果回来以前又改成了第三版：账上旧行也对不上第三版，不是晚到，照写。
    desk.cover_why(
        S::CloseCheck,
        &[(2, ONE)],
        C::Unchecked,
        Some(GapWhy::NoModel {}),
    );
    desk.whole_chapter(S::Read, Some(one), &[OPENS, ONE], C::Unknown);
    desk.whole_chapter(S::Recheck, Some(one), &[OPENS, ONE], C::Checked);
    desk.cross(&[cross(
        Some((None, Some(one))),
        &[FRONT, OPENS, ONE],
        C::Unknown,
    )])
    .unwrap();
    whole_book(ONE, C::Unchecked, Some(GapWhy::NoModel {}));

    desk.text(2, third);
    assert_eq!(desk.coverage().whole, WholeBook::None);

    desk.cover(S::CloseCheck, &[(2, second)], C::Checked);
    desk.whole_chapter(S::Read, Some(one), &[OPENS, second], C::Checked);
    desk.cover(S::Recheck, &[(2, second)], C::Skipped);
    desk.cross(&[cross(
        Some((None, Some(one))),
        &[FRONT, OPENS, second],
        C::Checked,
    )])
    .unwrap();
    whole_book(second, C::Checked, None);

    // 对第三版来说仍是改动后未查，全书结论则是沿用旧稿未复核。
    assert_eq!(desk.coverage().whole, WholeBook::KeptUnchecked);
    assert_eq!(desk.stage(S::CloseCheck)[&format!("{:?}", C::Changed)], 1);
    assert_eq!(desk.stage(S::Read)[&format!("{:?}", C::Changed)], 2);
    assert_eq!(desk.stage(S::CrossCheck)[&format!("{:?}", C::Changed)], 1);

    // 第二版也已过时，但同一版迟到的失败答复仍不能抹掉查成的记录。
    let before = desk.page_versions();
    desk.cover(S::CloseCheck, &[(2, second)], C::Unknown);
    assert_eq!(desk.page_versions(), before);

    // 撤回第三版那次改动，第二版查过的结果还在。
    desk.text(2, second);
    assert_eq!(desk.coverage().whole, WholeBook::Read);
    assert_eq!(desk.stage(S::CloseCheck)[&format!("{:?}", C::Checked)], 1);
    assert_eq!(desk.stage(S::Read)[&format!("{:?}", C::Checked)], 2);
    assert_eq!(desk.stage(S::Recheck)[&format!("{:?}", C::Skipped)], 1);
    assert_eq!(desk.stage(S::CrossCheck)[&format!("{:?}", C::Checked)], 1);
}

#[test]
fn a_late_volume_that_is_not_written_retires_nothing() {
    use CoverageStage::CrossCheck as S;
    use CoverageState as C;
    // 冻结时前两章一卷、第三章一卷。查的时候第三章挪到了第二章前面，前一卷照新的次序重查过。
    let (desk, [one, two, three], texts) = three_chapters();
    let old: Vec<&str> = texts.iter().map(String::as_str).collect();
    desk.edit(vec![
        EditChange::Move {
            paragraph: desk.p[4],
            after: Some(desk.p[1]),
        },
        EditChange::Move {
            paragraph: desk.p[5],
            after: Some(desk.p[4]),
        },
    ]);
    let front = Some((Some(one), Some(two)));
    let now = [old[0], old[1], old[4], old[5], old[2], old[3]];
    desk.cross(&[cross(front, &now, C::Checked)]).unwrap();
    let late = cross(front, &old[..4], C::Checked);
    let third = cross(Some((Some(three), Some(three))), &old[4..], C::Checked);
    // 冻结那一版的两卷晚到：前一卷不盖掉重查过的，后一卷一个字没改，照记。
    desk.cross(&[late.clone(), third]).unwrap();
    assert_eq!(desk.stage(S), BTreeMap::from([count(C::Checked, 2)]));
    // 没有写的那一卷再来，不收掉和它重叠的。
    let before = desk.page_versions();
    desk.cross(&[late]).unwrap();
    assert_eq!(desk.stage(S), BTreeMap::from([count(C::Checked, 2)]));
    assert_eq!(desk.page_versions(), before);
}

#[test]
fn a_late_volume_whose_chapters_are_gone_leaves_the_others_alone() {
    use CoverageStage::CrossCheck as S;
    use CoverageState as C;
    let (desk, chapters, texts) = three_chapters();
    let units = volumes(chapters, &texts);
    desk.cross(&units[..2]).unwrap();
    desk.edit(vec![EditChange::Chapter {
        paragraph: desk.p[4],
        chapter: None,
    }]);
    desk.cross(&units[2..]).unwrap();
    assert_eq!(
        desk.stage(S),
        BTreeMap::from([count(C::Changed, 2), count(C::Checked, 1)]),
        "一字没改的第一卷仍是已核"
    );
}

#[test]
fn recording_a_whole_chapter_replaces_what_its_paragraphs_said() {
    use CoverageStage as S;
    use CoverageState as C;
    let desk = Desk::new();
    let [one, two] = desk.chapters;
    let new = "船要绕到对岸才能靠岸。";
    let all = [(0, FRONT), (1, OPENS), (2, ONE), (3, TWO), (4, THREE)];

    // 改过一段以后整章重读。
    desk.cover(S::Read, &all, C::Checked);
    desk.text(2, new);
    desk.whole_chapter(S::Read, Some(one), &[OPENS, new], C::Updated);
    assert_eq!(
        desk.stage(S::Read),
        BTreeMap::from([count(C::Checked, 3), count(C::Updated, 2)])
    );
    assert_eq!(desk.gaps(S::Read), []);

    // 拿着改稿以前文字的整章结论，不收掉现在各段的。
    desk.whole_chapter(S::Read, Some(one), &[OPENS, ONE], C::Checked);
    desk.cover(S::Read, &[(2, new)], C::Checked);
    desk.whole_chapter(S::Read, Some(one), &[OPENS, ONE], C::Checked);
    assert_eq!(desk.stage(S::Read)[&format!("{:?}", C::Checked)], 4);

    // 按段记过不明、没读全，整章补读以后缺口没有了。
    for state in [C::Unknown, C::NotReadWhole] {
        desk.cover(S::LocalCheck, &[(3, TWO)], C::Checked);
        desk.cover_why(S::LocalCheck, &[(4, THREE)], state, None);
        desk.whole_chapter(S::LocalCheck, Some(two), &[TWO, THREE], C::Checked);
        assert_eq!(
            desk.stage(S::LocalCheck),
            BTreeMap::from([count(C::Checked, 2), count(C::Unchecked, 3)])
        );
    }

    // 按段已核以后，整章记待补查、沿用旧稿，缺口要看得见。
    let all = [(0, FRONT), (1, OPENS), (2, new), (3, TWO), (4, THREE)];
    for state in [C::ToRecheck, C::KeptUnchecked] {
        desk.cover(S::CloseCheck, &all, C::Checked);
        desk.whole_chapter(S::CloseCheck, Some(two), &[TWO, THREE], state);
        assert_eq!(desk.stage(S::CloseCheck)[&format!("{state:?}")], 2);
        assert_eq!(desk.gaps(S::CloseCheck).len(), 1);
    }

    // 整章没查成，不抹掉查过的段。
    desk.cover(S::Recheck, &[(3, TWO)], C::Checked);
    desk.whole_chapter(S::Recheck, Some(two), &[TWO, THREE], C::Unknown);
    assert_eq!(
        desk.stage(S::Recheck),
        BTreeMap::from([
            count(C::Checked, 1),
            count(C::Unknown, 1),
            count(C::Unchecked, 3)
        ])
    );

    // 同一次写入里另记了的段照旧盖在整章上面，重交也不变。
    let (m, task) = (desk.f.manuscript, desk.task);
    let third = desk.p[4];
    for _ in 0..2 {
        desk.run(move |write| {
            let covered = [
                Covered {
                    stage: S::Read,
                    unit: Unit::Paragraph {
                        id: third,
                        text: THREE,
                    },
                    state: C::Skipped,
                    why: None,
                },
                Covered {
                    stage: S::Read,
                    unit: Unit::Chapter {
                        chapter: Some(two),
                        texts: &[TWO, THREE],
                    },
                    state: C::Checked,
                    why: None,
                },
            ];
            findings::cover(write, m, task, &covered)
        })
        .unwrap();
        assert_eq!(desk.stage(S::Read)[&format!("{:?}", C::Skipped)], 1);
    }
    desk.whole_chapter(S::Read, Some(one), &[OPENS, new], C::Updated);
    let after = desk.page_versions();
    desk.whole_chapter(S::Read, Some(one), &[OPENS, new], C::Updated);
    assert_eq!(desk.page_versions(), after, "重交什么也不添");
}

#[test]
fn a_note_whose_referring_paragraph_was_taken_out_goes_to_the_last_chapter() {
    use CoverageStage as S;
    use CoverageState as C;
    // 引注的那一段一回是第一章中间的，一回是卷首唯一的一段。
    for front in [false, true] {
        let foot = Paragraph {
            part: Part::Footnote,
            ..Paragraph::body("注：渡口旧称。")
        };
        let mut noted = Paragraph::body("带注号的一段。");
        noted
            .set_anchors(&[Anchor {
                at: 1,
                what: Anchored::Note { note: foot.id },
            }])
            .unwrap();
        let mut paragraphs = [OPENS, ONE, TWO, THREE].map(Paragraph::body).to_vec();
        let at = if front { 0 } else { 1 };
        paragraphs.insert(at, noted);
        paragraphs.push(foot.clone());
        let opens = if front { [1, 3] } else { [0, 3] };
        let desk = Desk::of(paragraphs, opens);
        desk.edit(vec![EditChange::Remove {
            paragraph: desk.p[at],
        }]);
        let [one, two] = desk.chapters;
        let head = [OPENS, ONE];
        let tail = [TWO, THREE, foot.text.as_str()];
        desk.whole_chapter(S::Read, Some(one), &head, C::Checked);
        desk.whole_chapter(S::Read, Some(two), &tail, C::Checked);
        desk.cross(&[
            cross(Some((Some(one), Some(one))), &head, C::Checked),
            cross(Some((Some(two), Some(two))), &tail, C::Checked),
        ])
        .unwrap();
        assert_eq!(desk.stage(S::Read), BTreeMap::from([count(C::Checked, 5)]));
        assert_eq!(
            desk.stage(S::CrossCheck),
            BTreeMap::from([count(C::Checked, 2)])
        );
        assert_eq!(desk.gaps(S::CrossCheck), []);
        let chapters: Vec<_> = desk.chapters().iter().map(|c| c.chapter).collect();
        assert_eq!(chapters, [Some(one), Some(two)]);
    }
}

#[test]
fn a_change_of_words_alone_moves_the_version_of_every_page_that_shows_them() {
    let desk = Desk::new();
    desk.record(vec![desk.typo()]);
    let before = desk.page_versions();
    // 改的是没有标记、没有发现的一段。
    desk.text(0, "卷首另写的话。");
    let after = desk.page_versions();
    assert!(before.iter().zip(after).all(|(one, next)| next > *one));
}

#[test]
fn what_cannot_be_placed_has_no_chapter_and_leaves_the_gaps_once_settled() {
    let desk = Desk::new();
    let ids = desk.record(vec![desk.unlocated()]);
    let stored = |id: FindingId| -> Option<String> {
        let sql = "SELECT chapter FROM findings WHERE id = ?1";
        let reader = desk.f.book.read().unwrap();
        reader
            .query_row(sql, [id.to_string()], |row| row.get(0))
            .unwrap()
    };
    assert_eq!(stored(ids[0]), None);
    let by_chapter = FindingFilter {
        chapters: desk.chapters.to_vec(),
        ..FindingFilter::default()
    };
    assert_eq!(desk.page(None, by_chapter), []);

    // 没能定位又是低把握的两处缺口：舍弃以后都没有了。
    let pending = |id| {
        desk.gaps(CoverageStage::CloseCheck)
            .iter()
            .filter(|gap| gap.finding == Some(id))
            .count()
    };
    assert_eq!(pending(ids[0]), 2);
    desk.dispose(
        ids[0],
        Disposal::Dropped {
            reason: "核不上".into(),
        },
    )
    .unwrap();
    assert_eq!(pending(ids[0]), 0);

    let doubts = desk.record(vec![
        NewFinding {
            sureness: Sureness::Doubt,
            ..desk.plot()
        },
        NewFinding {
            sureness: Sureness::Doubt,
            ..desk.typo()
        },
        NewFinding {
            sureness: Sureness::Doubt,
            reason: "并掉的那一条。".into(),
            ..desk.typo()
        },
    ]);
    let [one, two] = desk.chapters.map(|chapter| Some(chapter.to_string()));
    assert_eq!((stored(doubts[0]), stored(doubts[1])), (two, one));
    desk.check(doubts[0], Recheck::Change);
    desk.dispose(doubts[1], Disposal::Withdrawn { reason: None })
        .unwrap();
    desk.dispose(
        doubts[2],
        Disposal::Merged {
            into: doubts[0],
            reason: None,
        },
    )
    .unwrap();
    assert_eq!(doubts.iter().map(|id| pending(*id)).sum::<usize>(), 0);

    // 处置过的标记对不上了，也不再列成待重定位。
    let typo = desk.record_as(desk.task, "check-1/read/1", vec![desk.typo()]);
    let mark = desk.land(typo[0]).unwrap();
    desk.change_mark(MarkChange::Decide(Decision {
        id: DecisionId::random(),
        mark,
        state: MarkState::Rejected,
        reason: None,
        applied: None,
        at: None,
    }));
    desk.text(2, "船绕过去。");
    assert_eq!(pending(typo[0]), 0);
}

#[test]
fn gaps_stop_at_the_chapter_and_a_quote_found_twice_stays_put() {
    let desk = Desk::new();
    let gaps = desk.gaps(CoverageStage::CloseCheck);
    let chapters: Vec<Option<ChapterId>> = gaps.iter().map(|gap| gap.chapter).collect();
    let [one, two] = desk.chapters;
    assert_eq!(chapters, [None, Some(one), Some(two)]);

    let text = "渡口在东，渡口在西。";
    let desk = Desk::of([OPENS, text, TWO].map(Paragraph::body).to_vec(), [0, 2]);
    let seen = quoted(desk.p[1], text, "渡口");
    desk.record(vec![found(seen.clone())]);
    desk.text(1, "那个渡口在东，渡口在西。");
    assert_eq!(desk.all()[0].seen.as_ref(), Some(&seen));
}

#[test]
fn what_is_set_aside_is_not_counted_and_a_task_counts_only_its_own() {
    let desk = Desk::new();
    let unfixable = NewFinding {
        fix: None,
        ..desk.typo()
    };
    let ids = desk.record(vec![unfixable, desk.typo(), desk.typo()]);
    desk.dispose(ids[1], Disposal::Listed).unwrap();
    let batch: Vec<FindingId> = desk
        .page(Some(FindingView::Batch), FindingFilter::default())
        .iter()
        .map(|one| one.id)
        .collect();
    assert_eq!(batch, [ids[2]]);

    desk.land(ids[2]).unwrap();
    assert_eq!(desk.chapters()[1].findings, 3);
    desk.dispose(ids[2], Disposal::Withdrawn { reason: None })
        .unwrap();
    assert_eq!(desk.chapters()[1].findings, 2);

    let counted = |task| {
        let asked = ReadFindingCounts {
            manuscript: desk.f.manuscript,
            task: Some(task),
        };
        let mut reader = desk.f.book.read().unwrap();
        let counts = findings::counts(&mut reader, &asked).unwrap().0;
        counts.fates.iter().map(|one| one.count).sum::<u32>()
    };
    assert_eq!((counted(desk.task), counted(TaskId::random())), (3, 0));
}

#[test]
fn a_finding_in_a_footnote_is_listed_with_its_chapter() {
    let foot = Paragraph {
        part: Part::Footnote,
        ..Paragraph::body("注：渡口旧称。")
    };
    let mut noted = Paragraph::body(ONE);
    noted
        .set_anchors(&[Anchor {
            at: 1,
            what: Anchored::Note { note: foot.id },
        }])
        .unwrap();
    let paragraphs = vec![
        Paragraph::body(OPENS),
        noted,
        Paragraph::body(TWO),
        foot.clone(),
    ];
    let desk = Desk::of(paragraphs, [0, 2]);
    let ids = desk.record(vec![found(quoted(foot.id, &foot.text, "旧称"))]);
    let listed = desk.page(
        None,
        FindingFilter {
            chapters: vec![desk.chapters[0]],
            ..FindingFilter::default()
        },
    );
    assert_eq!(listed.iter().map(|one| one.id).collect::<Vec<_>>(), ids);
}

#[test]
fn a_volume_delivered_after_its_chapters_changed_reads_as_one_recorded_before() {
    use CoverageStage::CrossCheck as S;
    // 查的时候改章次：并掉一章；两卷的头尾都并掉了；末章整章删掉。
    let edits: [fn(&Desk) -> Vec<EditChange>; 3] = [
        |desk| vec![unchapter(desk, 2)],
        |desk| vec![unchapter(desk, 2), unchapter(desk, 4)],
        |desk| {
            [4, 5]
                .map(|at| EditChange::Remove {
                    paragraph: desk.p[at],
                })
                .to_vec()
        },
    ];
    for (which, edit) in edits.into_iter().enumerate() {
        // 两卷一起交；第二卷还没轮到任务就停了。
        for delivered in [2, 1] {
            let account = |edited_first: bool| {
                let (desk, [one, two, three], texts) = three_chapters();
                let all: Vec<&str> = texts.iter().map(String::as_str).collect();
                let units = [
                    cross(
                        Some((Some(one), Some(two))),
                        &all[..4],
                        CoverageState::Checked,
                    ),
                    cross(
                        Some((Some(three), Some(three))),
                        &all[4..],
                        CoverageState::Checked,
                    ),
                ];
                if edited_first {
                    desk.edit(edit(&desk));
                }
                desk.cross(&units[..delivered]).unwrap();
                if !edited_first {
                    desk.edit(edit(&desk));
                }
                // 重交什么也不添。
                if edited_first {
                    let before = desk.page_versions();
                    desk.cross(&units[..delivered]).unwrap();
                    assert_eq!(desk.page_versions(), before, "改法 {which}");
                }
                let gaps: Vec<_> = desk
                    .gaps(S)
                    .into_iter()
                    .map(|gap| (gap.state, gap.next, gap.spans.len()))
                    .collect();
                (desk.stage(S), gaps)
            };
            let (stage, gaps) = account(true);
            assert!(!stage.is_empty(), "改法 {which}，交了 {delivered} 卷");
            assert_eq!(
                (stage, gaps),
                account(false),
                "改法 {which}，交了 {delivered} 卷"
            );
        }
    }
}

/// 把这一段开头的章并进前一章。
fn unchapter(desk: &Desk, at: usize) -> EditChange {
    EditChange::Chapter {
        paragraph: desk.p[at],
        chapter: None,
    }
}

#[test]
fn deciding_a_mark_moves_the_version_of_every_page_that_shows_it() {
    let desk = Desk::new();
    let id = desk.record(vec![desk.typo()])[0];
    let mark = desk.land(id).unwrap();
    let versions = || {
        let asked = ReadFindingCounts {
            manuscript: desk.f.manuscript,
            task: None,
        };
        let mut reader = desk.f.book.read().unwrap();
        let counts = findings::counts(&mut reader, &asked).unwrap().1.0;
        let mut all = desk.page_versions().to_vec();
        all.push(counts);
        all
    };
    let before = versions();
    desk.change_mark(MarkChange::Decide(Decision {
        id: DecisionId::random(),
        mark,
        state: MarkState::Rejected,
        reason: None,
        applied: None,
        at: None,
    }));
    let after = versions();
    assert!(before.iter().zip(after).all(|(one, next)| next > *one));
}

#[test]
fn a_chapter_recorded_for_one_stage_leaves_the_paragraphs_of_the_others() {
    use CoverageStage as S;
    use CoverageState as C;
    let desk = Desk::new();
    desk.cover(S::CloseCheck, &[(3, TWO), (4, THREE)], C::Checked);
    desk.whole_chapter(S::Read, Some(desk.chapters[1]), &[TWO, THREE], C::Checked);
    assert_eq!(
        desk.stage(S::CloseCheck),
        BTreeMap::from([count(C::Checked, 2), count(C::Unchecked, 3)])
    );
}

#[test]
fn a_note_stays_with_the_paragraph_in_use_that_refers_to_it() {
    use CoverageStage as S;
    use CoverageState as C;
    // 带注号的一段和后一段并起来，停用的那一段和留下的那一段可能都引着这条注。
    for kept in [Half::Front, Half::Rear] {
        let foot = Paragraph {
            part: Part::Footnote,
            ..Paragraph::body("注：渡口旧称。")
        };
        let mut noted = Paragraph::body("带注号的一段。");
        noted
            .set_anchors(&[Anchor {
                at: 1,
                what: Anchored::Note { note: foot.id },
            }])
            .unwrap();
        let mut paragraphs = [OPENS, ONE, TWO, THREE].map(Paragraph::body).to_vec();
        paragraphs.insert(1, noted);
        paragraphs.push(foot.clone());
        let desk = Desk::of(paragraphs, [0, 3]);
        desk.edit(vec![EditChange::Merge {
            front: desk.p[1],
            rear: desk.p[2],
            kept,
        }]);
        let merged = desk.read_text(match kept {
            Half::Front => desk.p[1],
            Half::Rear => desk.p[2],
        });
        let [one, two] = desk.chapters;
        desk.whole_chapter(
            S::Read,
            Some(one),
            &[OPENS, &merged, &foot.text],
            C::Checked,
        );
        desk.whole_chapter(S::Read, Some(two), &[TWO, THREE], C::Checked);
        assert_eq!(desk.gaps(S::Read), []);
    }
}
