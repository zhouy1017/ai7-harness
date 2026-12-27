//! 原始发现和覆盖账：重放不添条数，和标记分开，缺查不报成查完。

use std::collections::BTreeMap;

use ai7_manuscript::paragraphs::{Chapter, Paragraph, ParagraphChange};
use ai7_marks::{
    Filter, Source,
    findings::{self, Batch, Covered, Disposal, NewFinding, Unit},
    get, page as mark_page,
};
use ai7_protocol::{
    error::ServiceError,
    ids::*,
    message::Area,
    ops::{
        findings::*,
        marks::{MarkKind, MarkState},
    },
    position::Position,
    work::{
        order::{GapWhy, WorkKind},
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
        let chapters = [ChapterId::random(), ChapterId::random()];
        let mut paragraphs: Vec<Paragraph> = [FRONT, OPENS, ONE, TWO, THREE]
            .map(Paragraph::body)
            .to_vec();
        for (at, chapter) in [(1, chapters[0]), (3, chapters[1])] {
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
        let batch = Batch {
            task: self.task,
            step: "check-1/read/0".into(),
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

    fn marks(&self) -> usize {
        let mut reader = self.f.book.read().unwrap();
        let (counts, _) = ai7_marks::counts(&mut reader, self.f.manuscript).unwrap();
        counts.marks.iter().map(|one| one.3 as usize).sum()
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
