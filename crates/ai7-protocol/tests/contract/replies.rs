//! 第三阶段各种读操作的样例应答：每种状态、每种原因、空的、很多条的都有。
//!
//! 前端几块照着它对假服务做，不必等服务做完。生成在 `web/src/generated/replies.ts`，
//! 假服务用 `reply(操作, 哪一份)` 取。文字都是自拟的。

use ai7_protocol::{
    error::*,
    ids::{BookId, DocumentId, ManuscriptId, TaskId},
    message::{Call, DataVersion},
    ops::{
        ActData, ActOp, ReadData, ReadOp, WriteOp,
        asides::*,
        documents::*,
        findings::*,
        marks::{MarkState, ModelTier},
        review::*,
        rules::*,
        settings::*,
        tasks::*,
    },
    page::{Cursor, Page},
    position::Position,
    work::{order::*, standard::*, status::*, terms::*},
};

pub const NOON: i64 = 1_766_620_800;
pub const HOUR: i64 = 3_600;

/// 第几号。和别的样例用的是同一套号：7 是那本书，2 是它的稿件，3 是它的一段，19 是一章。
pub fn n<T: std::str::FromStr<Err: std::fmt::Debug>>(number: usize) -> T {
    format!("00000000-0000-4000-8000-{number:012x}")
        .parse()
        .unwrap()
}

pub fn page<T>(items: Vec<T>) -> Page<T> {
    Page {
        items,
        unreadable: vec![],
        next: None,
    }
}

/// 后面还有的一页。
pub fn more<T>(items: Vec<T>) -> Page<T> {
    Page {
        next: Some(Cursor("后一页".into())),
        ..page(items)
    }
}

pub fn count(number: usize) -> u32 {
    u32::try_from(number).unwrap()
}

pub fn seen(quote: &str) -> Quoted {
    Quoted {
        at: Position {
            paragraph: n(3),
            start: 0,
            end: count(quote.encode_utf16().count()),
        },
        quote: quote.into(),
    }
}

fn span() -> Span {
    let spot = |offset| Spot {
        paragraph: n(3),
        offset,
    };
    Span {
        from: spot(0),
        to: spot(12),
    }
}

pub fn route(model: &str) -> Route {
    Route {
        provider: "sample-metered".into(),
        track: Track::Direct,
        account: n(8),
        model: model.into(),
        effort: Some("high".into()),
    }
}

pub fn tiers() -> Vec<TierRoute> {
    [
        (ModelTier::Low, "sample-small"),
        (ModelTier::Medium, "sample-medium"),
        (ModelTier::High, "sample-large"),
    ]
    .map(|(tier, model)| TierRoute {
        tier,
        route: Some(route(model)),
    })
    .to_vec()
}

fn no_routes() -> Vec<TierRoute> {
    ModelTier::ALL
        .map(|tier| TierRoute { tier, route: None })
        .to_vec()
}

fn standard(set_by: SetBy) -> ReviewStandard {
    ReviewStandard {
        book: Standard {
            level: Level::Light,
            allowed: vec!["“的”“底”并用".into(), "旧译名".into()],
            strict: vec!["标点".into()],
            basis: vec![
                Basis {
                    says: "通篇用旧译名，前后一致。".into(),
                    seen: Some(seen("摆渡的人不姓周")),
                },
                Basis {
                    says: "版权页写着成稿的年份。".into(),
                    seen: None,
                },
            ],
            set_by,
        },
        parts: vec![
            PartStandard {
                part: StandardPart::Chapters {
                    chapters: vec![n(19)],
                },
                standard: Standard {
                    level: Level::Contemporary,
                    allowed: vec![],
                    strict: vec!["数字用法".into()],
                    basis: vec![],
                    set_by: SetBy::Ai7,
                },
            },
            PartStandard {
                part: StandardPart::Verse {},
                standard: Standard {
                    level: Level::Original,
                    allowed: vec!["异体字".into()],
                    strict: vec![],
                    basis: vec![],
                    set_by: SetBy::Ai7,
                },
            },
        ],
    }
}

/// 正在做的一个全面审阅。别的样子从它改出来。
pub fn task(number: usize) -> TaskSummary {
    TaskSummary {
        task: n(0x4000 + number),
        book: n(7),
        manuscript: n(2),
        book_title: "渡口".into(),
        kind: TaskKind::Review,
        title: "全面审阅".into(),
        state: TaskState::Running,
        group: TaskGroup::Running,
        why: None,
        steps: StepCount {
            done: 12,
            total: Some(40),
        },
        now: Some(CurrentStep {
            work: WorkKind::CloseCheck,
            chapter: Some(n(19)),
            number: Some(4),
        }),
        plan: None,
        gaps: 0,
        unknown: 0,
        actions: vec![TaskAction::Cancel],
        started_at: NOON,
        changed_at: NOON + 60,
    }
}

/// 停着，要编辑看一眼的。
fn stopped(number: usize, why: GapWhy) -> TaskSummary {
    use {GapWhy as W, TaskAction as A};
    let failed = why == W::DraftReplaced {};
    let actions = match why {
        W::NoModel {} | W::ToolMissing { .. } | W::ToolsNotProvenOff {} => {
            vec![A::SetUpModel, A::Continue, A::SwitchRoute, A::Cancel]
        }
        // 设置里换过了，那一次仍要编辑同意才重发。
        W::KeyRejected {} | W::ModelMissing {} => {
            vec![A::SetUpModel, A::Resend, A::SwitchRoute, A::Cancel]
        }
        W::WouldNotAnswer {} | W::ProviderError { .. } => {
            vec![A::Resend, A::SwitchRoute, A::Cancel]
        }
        W::ResultUnknown {} => vec![A::Resend, A::Cancel],
        W::DraftReplaced {} => vec![A::SeeResult],
        W::Refused { .. } | W::ServiceDown {} => vec![A::Continue, A::SwitchRoute, A::Cancel],
        _ => vec![A::Continue, A::Cancel],
    };
    let unknown = u32::from(actions.contains(&A::Resend));
    TaskSummary {
        state: if failed {
            TaskState::Failed
        } else {
            TaskState::Interrupted
        },
        group: TaskGroup::NeedsEditor,
        why: Some(why),
        now: None,
        gaps: 1,
        unknown,
        actions,
        ..task(number)
    }
}

/// 等额度的，恢复计划走到了哪一步。
fn quota(number: usize, state: PlanState, why: Option<PlanStopped>) -> TaskSummary {
    use TaskAction as A;
    let resets_at = NOON + 2 * HOUR;
    let actions = match state {
        PlanState::Scheduled => vec![A::ContinueNow, A::CancelPlan, A::SwitchRoute, A::Cancel],
        PlanState::Triggering | PlanState::Done => vec![A::Cancel],
        PlanState::Cancelled => vec![A::RestorePlan, A::Continue, A::SwitchRoute, A::Cancel],
        PlanState::Stopped => vec![A::Continue, A::SwitchRoute, A::Cancel],
    };
    TaskSummary {
        plan: Some(RecoveryPlan {
            plan: n(0x5000 + number),
            state,
            why,
            window: QuotaWindow::ALL[number % QuotaWindow::ALL.len()],
            resets_at,
            continue_at: resets_at + 60,
            rescheduled: u32::from(state == PlanState::Triggering),
        }),
        actions,
        ..stopped(
            number,
            GapWhy::Refused {
                refusal: Refusal::WindowExhausted,
            },
        )
    }
}

fn running_tasks() -> Vec<TaskSummary> {
    let titles = [
        (TaskKind::Scan, "查一遍数字写法", WorkKind::Scan),
        (TaskKind::Report, "内部审稿报告", WorkKind::Report),
        (TaskKind::Article, "新闻稿", WorkKind::DerivedDocument),
        (TaskKind::Rewrite, "改这段", WorkKind::RewriteSelection),
        (TaskKind::Ask, "提问", WorkKind::Ask),
    ];
    let mut tasks = vec![
        task(1),
        // 刚收下，还没排完计划。
        TaskSummary {
            state: TaskState::Waiting,
            steps: StepCount {
                done: 0,
                total: None,
            },
            now: None,
            ..task(2)
        },
        // 总管在排，不对着哪一章。
        TaskSummary {
            steps: StepCount {
                done: 1,
                total: None,
            },
            now: Some(CurrentStep {
                work: WorkKind::Plan,
                chapter: None,
                number: None,
            }),
            ..task(3)
        },
    ];
    tasks.extend(titles.into_iter().enumerate().map(|(at, one)| {
        let (kind, title, work) = one;
        TaskSummary {
            kind,
            title: title.into(),
            now: Some(CurrentStep {
                work,
                chapter: None,
                number: None,
            }),
            ..task(4 + at)
        }
    }));
    tasks
}

/// 到点探路没有被受理，又不是时段额度的事：为什么写的是那一样，能做的也照那一样。
fn probe_refused(number: usize, why: GapWhy) -> TaskSummary {
    let plan = quota(number, PlanState::Stopped, Some(PlanStopped::ProbeRefused)).plan;
    TaskSummary {
        plan,
        ..stopped(number, why)
    }
}

/// 停下的每一种原因、恢复计划的每一种样子、有缺口的，各一个。
fn waiting_tasks() -> Vec<TaskSummary> {
    let mut tasks: Vec<_> = GapWhy::every()
        .into_iter()
        .enumerate()
        .map(|(at, why)| stopped(100 + at, why))
        .collect();
    tasks.extend(
        Refusal::ALL
            .into_iter()
            .enumerate()
            .map(|(at, refusal)| stopped(150 + at, GapWhy::Refused { refusal })),
    );
    tasks.extend(
        PlanState::ALL
            .into_iter()
            .filter(|state| *state != PlanState::Stopped)
            .enumerate()
            .map(|(at, state)| quota(200 + at, state, None)),
    );
    tasks.extend(
        PlanStopped::ALL
            .into_iter()
            .filter(|why| *why != PlanStopped::ProbeRefused)
            .enumerate()
            .map(|(at, why)| quota(220 + at, PlanState::Stopped, Some(why))),
    );
    let refusal = Refusal::BalanceExhausted;
    tasks.push(probe_refused(240, GapWhy::Refused { refusal }));
    tasks.push(probe_refused(241, GapWhy::KeyRejected {}));
    tasks.push(TaskSummary {
        state: TaskState::DoneWithGaps,
        group: TaskGroup::NeedsEditor,
        now: None,
        gaps: 3,
        actions: vec![TaskAction::FillGaps, TaskAction::SeeResult],
        ..task(250)
    });
    tasks
}

fn finished_tasks() -> Vec<TaskSummary> {
    let ended = |number, state| TaskSummary {
        state,
        group: TaskGroup::Finished,
        now: None,
        steps: StepCount {
            done: 40,
            total: Some(40),
        },
        actions: vec![TaskAction::SeeResult],
        ..task(number)
    };
    vec![
        ended(300, TaskState::Done),
        // 缺口后来补上了。
        ended(301, TaskState::DoneWithGaps),
        TaskSummary {
            steps: StepCount {
                done: 5,
                total: Some(40),
            },
            ..ended(302, TaskState::Cancelled)
        },
    ]
}

fn many_tasks(from: usize, how_many: usize) -> Vec<TaskSummary> {
    (from..from + how_many)
        .map(|at| TaskSummary {
            book: n(0x100 + at % 7),
            manuscript: n(0x200 + at % 7),
            book_title: format!("样稿第{}种", at % 7 + 1),
            group: TaskGroup::Finished,
            state: TaskState::Done,
            now: None,
            actions: vec![TaskAction::SeeResult],
            changed_at: NOON - HOUR * i64::from(count(at)),
            ..task(1000 + at)
        })
        .collect()
}

pub fn detail(summary: TaskSummary) -> TaskDetail {
    TaskDetail {
        scheme: (summary.kind == TaskKind::Review).then(|| Scheme {
            id: n(61),
            name: "旧籍整理".into(),
            version: 2,
            built_in: false,
            skills: vec![SchemeSkill {
                name: "close-check".into(),
                version: 3,
            }],
            routes: tiers(),
        }),
        summary,
        round: n(25),
        version: n(11),
        standard: Some(standard(SetBy::Ai7)),
        routes: tiers(),
        said: vec![],
        open: vec![],
        missing: vec![],
        products: vec![],
    }
}

fn task_details() -> Vec<(&'static str, TaskDetail)> {
    let scan = running_tasks()
        .into_iter()
        .find(|one| one.kind == TaskKind::Scan)
        .unwrap();
    vec![
        ("running", detail(task(1))),
        (
            // 标准还没定下来。
            "just_started",
            TaskDetail {
                standard: None,
                open: vec!["这本书按哪一档标准审".into()],
                ..detail(running_tasks().swap_remove(1))
            },
        ),
        (
            "scan",
            TaskDetail {
                said: vec!["把全书的数字写法查一遍，出个报告。".into()],
                ..detail(scan)
            },
        ),
        (
            "tool_missing",
            TaskDetail {
                missing: Need::ALL.to_vec(),
                ..detail(stopped(
                    102,
                    GapWhy::ToolMissing {
                        need: Need::ToolLoop,
                    },
                ))
            },
        ),
        (
            "waiting_for_quota",
            detail(quota(200, PlanState::Scheduled, None)),
        ),
        (
            "result_unknown",
            detail(stopped(109, GapWhy::ResultUnknown {})),
        ),
        ("key_rejected", detail(stopped(110, GapWhy::KeyRejected {}))),
        (
            "done",
            TaskDetail {
                products: vec![
                    Product::Findings {
                        found: 38,
                        unsourced: 2,
                    },
                    Product::Standard {
                        standard: standard(SetBy::Ai7),
                    },
                    Product::Archive {
                        chapters: vec![n(19)],
                    },
                    Product::Document {
                        document: n(40),
                        version: 1,
                    },
                    Product::Score {
                        document: n(40),
                        version: 1,
                    },
                    Product::Aside { aside: n(50) },
                ],
                ..detail(finished_tasks().swap_remove(0))
            },
        ),
        (
            // 查过了，一条也没有。和没有查成不是一回事。
            "done_and_found_nothing",
            TaskDetail {
                products: vec![Product::Findings {
                    found: 0,
                    unsourced: 0,
                }],
                ..detail(finished_tasks().swap_remove(0))
            },
        ),
    ]
}

fn orders() -> Vec<OrderStatus> {
    let order = |key: &str, work, state| OrderStatus {
        order: OrderKey(key.into()),
        work,
        chapter: None,
        state,
        why: None,
        stalled: 0,
        steps: StepCount {
            done: 3,
            total: Some(9),
        },
    };
    let mut all: Vec<_> = TaskState::ALL
        .into_iter()
        .enumerate()
        .map(|(at, state)| OrderStatus {
            chapter: Some(n(19)),
            why: (state == TaskState::Interrupted).then_some(GapWhy::ServiceDown {}),
            ..order(&format!("check-{}", at + 1), WorkKind::CloseCheck, state)
        })
        .collect();
    // 停滞 1 是提醒，2 是重排过，3 停下。
    all.extend((1..=3).map(|stalled| OrderStatus {
        stalled,
        why: (stalled == 3).then_some(GapWhy::NoProgress {}),
        ..order(
            &format!("read-{stalled}"),
            WorkKind::DeepRead,
            if stalled == 3 {
                TaskState::Interrupted
            } else {
                TaskState::Running
            },
        )
    }));
    all.push(OrderStatus {
        why: Some(GapWhy::Blocked {
            order: OrderKey("read-3".into()),
        }),
        ..order("reconcile", WorkKind::Reconcile, TaskState::Waiting)
    });
    all
}

fn previews() -> Vec<(&'static str, TaskPreview)> {
    let scope = |first| ReviewScope {
        first,
        updated: 0,
        reread: 24,
        kept: 0,
        gaps: 0,
        major: false,
        standard: None,
    };
    let review = TaskPreview {
        kind: TaskKind::Review,
        routes: tiers(),
        others: vec![route("sample-other")],
        missing: vec![],
        unknown: vec![],
        restored: None,
        review: Some(scope(true)),
        sending: None,
        search: None,
        scheme_issues: None,
    };
    let again = |major| {
        Some(ReviewScope {
            updated: 3,
            reread: 1,
            kept: 20,
            gaps: 2,
            major,
            standard: Some(StandardLine {
                level: Level::Light,
                set_by: SetBy::Editor,
            }),
            ..scope(false)
        })
    };
    let unknown: Vec<_> = sends()
        .into_iter()
        .filter(|one| one.outcome == Some(SendOutcome::Unknown))
        .collect();
    vec![
        ("first_review", review.clone()),
        (
            "review_again",
            TaskPreview {
                review: again(false),
                ..review.clone()
            },
        ),
        (
            "review_after_a_big_change",
            TaskPreview {
                review: again(true),
                ..review.clone()
            },
        ),
        (
            "sent_before_and_unknown",
            TaskPreview {
                unknown,
                ..review.clone()
            },
        ),
        (
            "restored_and_unfinished",
            TaskPreview {
                restored: Some(2),
                review: again(false),
                ..review.clone()
            },
        ),
        (
            "no_model",
            TaskPreview {
                routes: no_routes(),
                others: vec![],
                ..review.clone()
            },
        ),
        (
            "ask_without_tools",
            TaskPreview {
                kind: TaskKind::Ask,
                missing: vec![Need::ToolLoop],
                review: None,
                ..review
            },
        ),
    ]
}

/// 发送的每一步、每一种结果。
fn sends() -> Vec<SendRecord> {
    let send = |number: usize, stage, outcome| SendRecord {
        attempt: n(0x6000 + number),
        order: OrderKey("check-1".into()),
        work: WorkKind::CloseCheck,
        number: 1,
        route: route("sample-medium"),
        stage,
        outcome,
        why: None,
        note: None,
        sent: ContentKind::ALL
            .into_iter()
            .zip([4_000, 300, 260, 900, 90, 200, 100, 20])
            .map(|(kind, characters)| SentContent { kind, characters })
            .collect(),
        usage: Usage {
            sent_characters: Some(5_870),
            ..Usage::default()
        },
        versions: vec![UsedVersion {
            name: "close-check".into(),
            version: 3,
        }],
        replayed: false,
        at: NOON + 60,
    };
    let mut all: Vec<_> = AttemptStage::ALL
        .into_iter()
        .filter(|stage| *stage != AttemptStage::Received)
        .enumerate()
        .map(|(at, stage)| send(at, stage, None))
        .collect();
    all.extend(
        SendOutcome::ALL
            .into_iter()
            .filter(|one| *one != SendOutcome::Unknown)
            .enumerate()
            .map(|(at, one)| send(10 + at, AttemptStage::Received, Some(one))),
    );
    // 怎么不明的，每一种各一次。服务商答了话的，状态、原因码和请求标识也在。
    all.extend(UnknownWhy::ALL.into_iter().enumerate().map(|(at, why)| {
        let told = match why {
            UnknownWhy::KeyRejected => Some((401, "invalid_api_key")),
            UnknownWhy::ModelMissing => Some((404, "model_not_found")),
            UnknownWhy::ProviderError => Some((500, "internal_error")),
            _ => None,
        };
        SendRecord {
            why: Some(why),
            note: told.map(|(status, code)| ProviderNote {
                status: Some(status),
                code: Some(code.into()),
                request: Some("req-sample-1".into()),
            }),
            ..send(40 + at, AttemptStage::Received, Some(SendOutcome::Unknown))
        }
    }));
    // 服务商把用量全报了的。
    let counted = all
        .iter_mut()
        .find(|one| one.outcome == Some(SendOutcome::Completed))
        .unwrap();
    counted.usage = Usage {
        sent_characters: Some(5_870),
        received_characters: Some(640),
        thinking_characters: Some(1_900),
        fresh: Some(3_100),
        cached: Some(2_400),
        output: Some(980),
        searches: Some(0),
        elapsed_ms: Some(18_400),
    };
    all.push(SendRecord {
        number: 2,
        replayed: true,
        ..send(30, AttemptStage::Received, Some(SendOutcome::Completed))
    });
    all
}

fn usage() -> Vec<(&'static str, UsageSummary)> {
    let total = |kind, sum, unreported| UsageTotal {
        kind,
        sum,
        unreported,
    };
    vec![
        (
            "some_not_reported",
            UsageSummary {
                sends: 42,
                totals: UsageKind::ALL
                    .into_iter()
                    .map(|kind| match kind {
                        // 一次也没有报过。
                        UsageKind::Searches => total(kind, None, 42),
                        UsageKind::Cached => total(kind, Some(180_000), 6),
                        _ => total(kind, Some(240_000), 0),
                    })
                    .collect(),
                reused: 11,
                repeats: 2,
                unsettled: Unsettled {
                    sends: 1,
                    sent_characters: 5_870,
                },
            },
        ),
        (
            "nothing_sent",
            UsageSummary {
                sends: 0,
                totals: vec![],
                reused: 0,
                repeats: 0,
                unsettled: Unsettled {
                    sends: 0,
                    sent_characters: 0,
                },
            },
        ),
    ]
}

fn schemes() -> Vec<(&'static str, Schemes)> {
    let scheme = |number, name: &str, built_in, routes| Scheme {
        id: n(number),
        name: name.into(),
        version: 2,
        built_in,
        skills: vec![SchemeSkill {
            name: "close-check".into(),
            version: 3,
        }],
        routes,
    };
    let all = vec![
        scheme(60, "通用审阅", true, vec![]),
        scheme(61, "旧籍整理", false, tiers()),
    ];
    vec![
        (
            "house",
            Schemes {
                schemes: all[..1].to_vec(),
                current: n(60),
                chosen_here: false,
            },
        ),
        (
            "chosen_here",
            Schemes {
                schemes: all,
                current: n(61),
                chosen_here: true,
            },
        ),
    ]
}

fn finding(number: usize) -> Finding {
    Finding {
        id: n(0x7000 + number),
        task: n(0x4001),
        category: FindingCategory::Typo,
        views: vec![FindingView::ByChapter],
        chapter: Some(n(19)),
        seen: Some(seen("船要绕到对岸才能靠")),
        related: vec![],
        reason: "“靠”后面少了“岸”。".into(),
        fix: Some("船要绕到对岸才能靠岸".into()),
        basis: Some("本书规则：专名和动作写全".into()),
        standard: None,
        sureness: Sureness::Likely,
        low: false,
        batch: false,
        recheck: Some(Recheck::Change),
        fate: FindingFate::Open,
        mark: None,
        mark_state: None,
        merged_into: None,
        fate_reason: None,
        standing: Some(Standing::Keep),
        model: Some("sample-medium".into()),
        round: n(25),
        found_at: NOON + 90,
    }
}

/// 每一类、每一种去向、每一档把握，和几种少了东西的。
fn findings() -> Vec<Finding> {
    let mut all: Vec<_> = FindingCategory::ALL
        .into_iter()
        .enumerate()
        .map(|(at, category)| {
            use {FindingCategory as C, FindingView as V};
            let batch = matches!(category, C::Punctuation | C::Format);
            let judged = matches!(category, C::Plot | C::Timeline | C::Character | C::Fact);
            Finding {
                category,
                // 一条可以同时在几种看法里。
                views: match (judged, batch) {
                    (true, _) => vec![V::WithAuthor, V::ByChapter],
                    (_, true) => vec![V::ByChapter, V::Batch],
                    _ => vec![V::ByChapter],
                },
                batch,
                ..finding(at)
            }
        })
        .collect();
    all.extend(FindingFate::ALL.into_iter().enumerate().map(|(at, fate)| {
        let gone = matches!(
            fate,
            FindingFate::Merged | FindingFate::Dropped | FindingFate::Withdrawn
        );
        let landed = fate == FindingFate::Landed;
        Finding {
            fate,
            views: if gone {
                vec![]
            } else {
                vec![FindingView::ByChapter]
            },
            mark: landed.then(|| n(21)),
            mark_state: landed.then_some(MarkState::Open),
            merged_into: (fate == FindingFate::Merged).then(|| n(0x7000)),
            fate_reason: gone.then(|| "和前面那一条说的是同一处。".into()),
            ..finding(20 + at)
        }
    }));
    all.extend(Sureness::ALL.into_iter().enumerate().map(|(at, sureness)| {
        Finding {
            sureness,
            low: sureness == Sureness::Doubt,
            // 低把握的没有复审，本地规则找到的没有模型。
            recheck: None,
            model: None,
            ..finding(30 + at)
        }
    }));
    all.extend(
        Standing::ALL
            .into_iter()
            .enumerate()
            .map(|(at, standing)| Finding {
                standing: Some(standing),
                recheck: Some(Recheck::ALL[at]),
                ..finding(40 + at)
            }),
    );
    all.extend([
        // 没能定位，也没有来源，要标“未核实”。
        Finding {
            seen: None,
            chapter: None,
            basis: None,
            fix: None,
            ..finding(50)
        },
        // 两头对不上的，另一头也带着；按标准判的说得出是哪一档。
        Finding {
            category: FindingCategory::Timeline,
            related: vec![seen("入伏那天"), seen("大雪封了渡口")],
            standard: Some(Level::Light),
            fix: None,
            standing: None,
            ..finding(51)
        },
    ]);
    all
}

/// 都转成了标记，处置到哪一步的都有，头一条还等着。
fn handled() -> Vec<Finding> {
    use MarkState as S;
    [S::Open, S::Accepted, S::Rejected, S::Resolved]
        .into_iter()
        .enumerate()
        .map(|(at, state)| Finding {
            fate: FindingFate::Landed,
            mark: Some(n(0x9000 + at)),
            mark_state: Some(state),
            ..finding(60 + at)
        })
        .collect()
}

/// `open` 是三种看法各还剩几条。
fn finding_counts(open: [u32; 3]) -> FindingCounts {
    let views = FindingView::ALL.into_iter().zip([6, 20, 4]).zip(open);
    FindingCounts {
        views: views
            .map(|((view, total), open)| ViewCount { view, total, open })
            .collect(),
        categories: FindingCategory::ALL
            .map(|category| CategoryCount { category, count: 2 })
            .to_vec(),
        fates: FindingFate::ALL
            .map(|fate| FateCount { fate, count: 3 })
            .to_vec(),
        unsourced: 2,
        low: 3,
    }
}

fn coverage(whole: WholeBook) -> Coverage {
    let unit = |stage| match stage {
        CoverageStage::Read => CoverageUnit::Paragraph,
        CoverageStage::CrossCheck => CoverageUnit::Volume,
        CoverageStage::Reconcile => CoverageUnit::Manuscript,
        CoverageStage::LocalCheck | CoverageStage::Recheck | CoverageStage::CloseCheck => {
            CoverageUnit::Chapter
        }
    };
    Coverage {
        whole,
        stages: CoverageStage::ALL
            .into_iter()
            .map(|stage| StageCoverage {
                stage,
                unit: unit(stage),
                counts: if whole == WholeBook::None {
                    vec![CoverageCount {
                        state: CoverageState::Unchecked,
                        count: 24,
                    }]
                } else {
                    CoverageState::ALL
                        .into_iter()
                        .zip([18, 2, 1])
                        .map(|(state, count)| CoverageCount { state, count })
                        .collect()
                },
            })
            .collect(),
        changed: if whole == WholeBook::None { 0 } else { 5 },
        collate: if whole == WholeBook::None { 0 } else { 3 },
        merged: 4,
        dropped: 2,
    }
}

fn chapters(from: usize, how_many: usize) -> Vec<ChapterCoverage> {
    (from..from + how_many)
        .map(|at| ChapterCoverage {
            // 第一章以前的内容排在最前。
            chapter: (at > 0).then(|| n(0x300 + at)),
            title: (at > 0).then(|| format!("第{at}章")),
            stages: vec![StageCoverage {
                stage: CoverageStage::CloseCheck,
                unit: CoverageUnit::Paragraph,
                counts: vec![CoverageCount {
                    state: CoverageState::ALL[at % CoverageState::ALL.len()],
                    count: 30,
                }],
            }],
            findings: count(at % 5),
            open: count(at % 5 / 2),
        })
        .collect()
}

/// 每一种查得怎样、每一种没有查到的原因、每一种下一步。下一步要用的号都带着。
fn gaps() -> Vec<CoverageGap> {
    use {CoverageState as S, GapNext as N, GapWhy as W};
    let gap = |state, next| CoverageGap {
        stage: CoverageStage::CloseCheck,
        state,
        chapter: Some(n(19)),
        spans: vec![span()],
        why: None,
        // 改动以后没查的，不是哪个任务留下的。
        task: (state != S::Changed).then(|| n(0x4001)),
        // 三条都在 `findings` 里：低把握的、落成了那条标记的、没能定位的。
        finding: match next {
            N::FillLow => Some(n(0x7000 + 32)),
            N::Place => Some(n(0x7000 + 21)),
            N::SeeFinding => Some(n(0x7000 + 50)),
            _ => None,
        },
        mark: (next == N::Place).then(|| n(21)),
        next,
    };
    let mut all: Vec<_> = S::ALL
        .into_iter()
        .map(|state| {
            let next = match state {
                S::Unknown => N::SeeSends,
                S::Unplaced => N::Place,
                S::Refused => N::Continue,
                S::Low => N::FillLow,
                _ => N::Fill,
            };
            gap(state, next)
        })
        .collect();
    all.extend(W::every().into_iter().map(|why| {
        let (state, next) = match why {
            W::NoModel {} | W::ToolMissing { .. } => (S::Unchecked, N::SetUpModel),
            W::KeyRejected {} | W::ModelMissing {} => (S::Unknown, N::SetUpModel),
            W::ResultUnknown {} | W::WouldNotAnswer {} | W::ProviderError { .. } => {
                (S::Unknown, N::SeeSends)
            }
            W::Refused { .. } => (S::Refused, N::Continue),
            W::Unplaced {} => (S::Unplaced, N::Place),
            // 引文核不上，定不了位，也就没有落成标记。
            W::QuoteNotFound {} => (S::Unplaced, N::SeeFinding),
            W::Skipped {} => (S::Skipped, N::Fill),
            W::NotReadWhole {} => (S::NotReadWhole, N::Fill),
            W::RolledBack {} => (S::ToRecheck, N::Fill),
            _ => (S::Unchecked, N::Continue),
        };
        CoverageGap {
            why: Some(why),
            ..gap(state, next)
        }
    }));
    all
}

pub fn document(number: usize, kind: DocumentKind) -> DocumentSummary {
    use DocumentKind as K;
    let (group, title, channel) = match kind {
        K::EditorialReport => (DocumentGroup::Report, "内部审稿报告", Channel::Internal),
        K::ItemizedReport => (DocumentGroup::Report, "数字写法专项", Channel::Internal),
        K::AuthorReport => (DocumentGroup::Author, "给作者的审稿意见", Channel::Author),
        K::Press => (DocumentGroup::Publicity, "新闻稿", Channel::External),
        K::Synopsis => (DocumentGroup::Publicity, "内容简介", Channel::External),
        K::AuthorBio => (DocumentGroup::Publicity, "作者简介", Channel::External),
        K::Recommendation => (DocumentGroup::Publicity, "推荐语", Channel::External),
        K::BookNews => (DocumentGroup::Publicity, "书讯", Channel::External),
        K::CoverCopy => (DocumentGroup::Publicity, "封面文案", Channel::External),
        K::SocialPost => (DocumentGroup::Publicity, "公众号短文", Channel::External),
        K::ChapterSynopsis => (DocumentGroup::Publicity, "分章梗概", Channel::External),
        K::Outline => (DocumentGroup::Author, "给作者的提纲", Channel::Author),
        K::CastList => (DocumentGroup::Sheet, "人物表", Channel::Internal),
        K::SettingsBook => (DocumentGroup::Sheet, "设定集", Channel::Internal),
        K::Recap => (DocumentGroup::Sheet, "前情提要", Channel::Internal),
        K::Custom => (DocumentGroup::Publicity, "图书馆荐购函", Channel::External),
    };
    DocumentSummary {
        id: n(40 + number),
        kind,
        group,
        title: title.into(),
        channel,
        audience: (channel == Channel::External).then(|| "读书版的编辑".into()),
        at: DocumentAt {
            version: 1,
            edits: 0,
        },
        last_by: DocumentSource::Ai7,
        round: Some(n(25)),
        round_number: Some(2),
        standing: DocumentStanding::Current,
        writing: None,
        read_only: false,
        shelf: None,
        delivered: None,
        conversation: None,
        changed_at: NOON,
    }
}

/// 报告和文章的每一种，另加稿件改过的几种、正在写的、手改过的、旧版带来的。提纲、资料表这些第四阶段
/// 才有的在 `replies_r4.rs` 里。
fn documents() -> Vec<DocumentSummary> {
    let mut all: Vec<_> = DocumentKind::ALL[..8]
        .iter()
        .copied()
        .enumerate()
        .map(|(at, kind)| document(at, kind))
        .collect();
    all.extend(
        DocumentStanding::ALL
            .into_iter()
            .enumerate()
            .map(|(at, standing)| DocumentSummary {
                standing,
                ..document(10 + at, DocumentKind::Press)
            }),
    );
    all.extend([
        DocumentSummary {
            at: DocumentAt {
                version: 0,
                edits: 0,
            },
            writing: Some(n(0x4006)),
            ..document(20, DocumentKind::Synopsis)
        },
        DocumentSummary {
            at: DocumentAt {
                version: 2,
                edits: 5,
            },
            last_by: DocumentSource::Editor,
            ..document(21, DocumentKind::Synopsis)
        },
        legacy_document(),
    ]);
    all
}

fn legacy_document() -> DocumentSummary {
    DocumentSummary {
        last_by: DocumentSource::Legacy,
        round: None,
        round_number: None,
        read_only: true,
        ..document(22, DocumentKind::EditorialReport)
    }
}

fn versions() -> Vec<DocumentVersion> {
    let version = |number, source| DocumentVersion {
        number,
        name: None,
        source,
        restored_from: None,
        round: Some(n(25)),
        manuscript_version: Some(n(11)),
        made: None,
        at: NOON + HOUR * i64::from(number),
    };
    vec![
        DocumentVersion {
            restored_from: Some(1),
            ..version(4, DocumentSource::Restored)
        },
        DocumentVersion {
            name: Some("交给社里看的".into()),
            ..version(3, DocumentSource::Editor)
        },
        DocumentVersion {
            made: Some(MadeWith {
                task: n(0x4005),
                skills: vec![UsedSkill {
                    name: "editorial-report".into(),
                    version: 2,
                }],
                model: "sample-large".into(),
                method: Some("EVALUATION_PROFILE_V1".into()),
            }),
            ..version(2, DocumentSource::Ai7)
        },
        DocumentVersion {
            round: None,
            manuscript_version: None,
            ..version(1, DocumentSource::Legacy)
        },
    ]
}

/// 每一种块都有，有一节是编辑改定的，有一处引文核不上。
fn body() -> DocumentBody {
    let section = |key: &str, title: &str, set_by, blocks| Section {
        key: key.into(),
        title: Some(title.into()),
        set_by,
        blocks,
        entry: None,
    };
    let paragraph = |text: &str| Block::Paragraph { text: text.into() };
    let quote = |verified: bool| Block::Quote {
        text: "船要绕到对岸才能靠".into(),
        at: verified.then(|| seen("船要绕到对岸才能靠").at),
        verified,
    };
    DocumentBody {
        sections: vec![
            Section {
                title: None,
                ..section(
                    "opening",
                    "",
                    SetBy::Ai7,
                    vec![paragraph("这部稿件写一个渡口的三代人。")],
                )
            },
            section(
                "merits",
                "长处",
                SetBy::Editor,
                vec![paragraph("人物说话各有各的腔调。"), quote(true)],
            ),
            section(
                "problems",
                "问题",
                SetBy::Ai7,
                vec![
                    Block::List {
                        items: vec!["时间前后对不上。".into(), "两处人名写法不一。".into()],
                    },
                    quote(false),
                    Block::Table {
                        columns: vec!["章".into(), "条数".into()],
                        rows: vec![vec!["第一章".into(), "3".into()]],
                    },
                ],
            ),
        ],
    }
}

fn score() -> ScoreSheet {
    let item = |key: &str, name: &str, grade| ScoreItem {
        key: key.into(),
        name: name.into(),
        full: 200,
        grade: Some(grade),
        computed: Some(140),
        edited: None,
        comment: "写得扎实，后半松了一些。".into(),
        evidence: vec![],
    };
    let evidence = |number, good, overruled| ScoreEvidence {
        number,
        good,
        says: "两条线在第六章才接上。".into(),
        seen: vec![seen("船要绕到对岸才能靠")],
        overruled,
    };
    ScoreSheet {
        method: "EVALUATION_PROFILE_V1".into(),
        format: 1,
        items: vec![
            ScoreItem {
                evidence: vec![
                    evidence(1, true, false),
                    evidence(2, false, false),
                    evidence(3, false, true),
                ],
                ..item("theme", "主题", Grade::Good)
            },
            ScoreItem {
                edited: Some(170),
                ..item("structure", "结构", Grade::Adequate)
            },
            item("language", "语言", Grade::Outstanding),
            item("market", "读者", Grade::Weak),
            item("originality", "新意", Grade::Unfit),
        ],
        risks: RiskLevel::ALL
            .into_iter()
            .zip([("rights", "版权"), ("facts", "史实"), ("policy", "导向")])
            .map(|(level, (key, name))| Risk {
                key: key.into(),
                name: name.into(),
                level,
                note: "要请人看一看。".into(),
                reviewed: false,
            })
            .collect(),
        total: Some(730),
        grade: Some(Grade::Adequate),
        conclusion: Some(Conclusion::ReviseFirst),
        concluded_by: SetBy::Ai7,
        unmatched: vec![],
    }
}

fn document_details() -> Vec<(&'static str, DocumentDetail)> {
    let detail = |summary: DocumentSummary, version, body, score| DocumentDetail {
        summary,
        version,
        edits: 0,
        body,
        score,
    };
    let [_, by_editor, by_ai, legacy] = <[_; 4]>::try_from(versions()).unwrap();
    let report = document(0, DocumentKind::EditorialReport);
    let press = document(3, DocumentKind::Press);
    vec![
        (
            "report",
            detail(report.clone(), by_ai.clone(), body(), Some(score())),
        ),
        (
            // 有一项还没有分，加不出总分。
            "report_with_a_missing_score",
            detail(
                report,
                by_ai.clone(),
                body(),
                Some(ScoreSheet {
                    items: vec![ScoreItem {
                        grade: None,
                        computed: None,
                        evidence: vec![],
                        ..score().items.swap_remove(0)
                    }],
                    total: None,
                    grade: None,
                    conclusion: None,
                    ..score()
                }),
            ),
        ),
        (
            "scan_report",
            detail(
                document(2, DocumentKind::ItemizedReport),
                by_ai.clone(),
                DocumentBody {
                    sections: vec![Section {
                        key: "items".into(),
                        title: Some("逐条".into()),
                        set_by: SetBy::Ai7,
                        blocks: [Some(seen("三十里")), None]
                            .map(|seen| Block::Item {
                                finding: n(0x7001),
                                seen,
                                text: "同一页里又写作“30里”。".into(),
                            })
                            .to_vec(),
                        entry: None,
                    }],
                },
                None,
            ),
        ),
        ("article", detail(press.clone(), by_ai, body(), None)),
        (
            "article_with_edits",
            DocumentDetail {
                edits: 5,
                ..detail(
                    DocumentSummary {
                        at: DocumentAt {
                            version: 3,
                            edits: 5,
                        },
                        last_by: DocumentSource::Editor,
                        ..press
                    },
                    by_editor,
                    body(),
                    None,
                )
            },
        ),
        (
            // 旧版带来的：只能看和导出，对不上的几项原样列着。
            "from_old_version",
            detail(
                legacy_document(),
                legacy,
                body(),
                Some(ScoreSheet {
                    unmatched: vec![UnmatchedScore {
                        name: "装帧建议".into(),
                        score: Some("B+".into()),
                        comment: None,
                    }],
                    ..score()
                }),
            ),
        ),
    ]
}

fn affected() -> Vec<AffectedPlace> {
    AffectedWhy::ALL
        .into_iter()
        .map(|why| {
            let quoted = matches!(why, AffectedWhy::QuoteChanged | AffectedWhy::QuoteGone);
            AffectedPlace {
                why,
                chapter: Some(n(19)),
                then: quoted.then(|| "船要绕到对岸才能靠".into()),
                now: (why == AffectedWhy::QuoteChanged).then(|| seen("船绕到对岸才能靠岸")),
                section: Some("merits".into()),
            }
        })
        .collect()
}

fn aside(number: usize, content: AsideContent) -> Aside {
    Aside {
        id: n(50 + number),
        task: n(0x4007),
        seen: Some(seen("船要绕到对岸才能靠")),
        mark: None,
        asked: None,
        content,
        round: n(25),
        round_number: 2,
        at: NOON,
    }
}

fn rewrites() -> Vec<Aside> {
    [
        DraftState::Ready {
            at: seen("船要绕到对岸才能靠").at,
        },
        DraftState::SourceChanged {},
        DraftState::Adopted { mark: n(21) },
    ]
    .into_iter()
    .enumerate()
    .map(|(at, state)| {
        let content = AsideContent::Rewrite {
            text: "船得绕到对岸，才靠得上。".into(),
            reason: (at == 0).then(|| "原句缺了宾语。".into()),
            state,
            // 采用以前动过笔的：一份改过要求，一份只改了字，一份没动过。
            edited: (at != 1).then(|| EditedRewrite {
                text: "船得绕到对岸，那边才靠得上。".into(),
                asked: (at == 0).then(|| "再短一些。".into()),
                edits: 3,
            }),
        };
        Aside {
            asked: (at == 0).then(|| "口气松一点。".into()),
            ..aside(at, content)
        }
    })
    .collect()
}

fn answers() -> Vec<Aside> {
    let answer = |sources| AsideContent::Answer {
        text: "摆渡的人第三章才说出自己的姓。".into(),
        sources,
    };
    vec![
        Aside {
            asked: Some("他到底姓什么？".into()),
            ..aside(
                10,
                answer(vec![AnswerSource {
                    seen: seen("摆渡的人不姓周"),
                    chapter: Some(n(19)),
                }]),
            )
        },
        // 问整本书的，稿件里没有找到可以引的。
        Aside {
            seen: None,
            asked: Some("有没有写到第二年的事？".into()),
            ..aside(11, answer(vec![]))
        },
        Aside {
            seen: None,
            mark: Some(n(21)),
            asked: Some("这一条为什么要改？".into()),
            ..aside(12, answer(vec![]))
        },
    ]
}

fn briefs() -> Vec<(&'static str, BriefNow)> {
    let full = |set_by| BriefNow {
        brief: Brief {
            genre: Some("长篇小说".into()),
            written_period: Some("上世纪三十年代".into()),
            story_period: Some("清末".into()),
            register: Some("白话，夹方言".into()),
            protected_style: Some("船工的号子不要动".into()),
            stage: Some("二审".into()),
            standard: Some(standard(set_by)),
        },
        saved_at: Some(NOON),
    };
    vec![
        (
            "nothing_written",
            BriefNow {
                brief: Brief::default(),
                saved_at: None,
            },
        ),
        (
            // 编辑什么都没有写，标准是 AI7 定的。
            "only_the_standard",
            BriefNow {
                brief: Brief {
                    standard: Some(standard(SetBy::Ai7)),
                    ..Brief::default()
                },
                saved_at: None,
            },
        ),
        ("standard_by_editor", full(SetBy::Editor)),
    ]
}

/// 每一种规则、每一种条件。
pub fn book_rules() -> Vec<BookRule> {
    let rule = |number, kind| BookRule {
        id: n(0x8000 + number),
        kind,
        text: "渡船".into(),
        avoid: vec![],
        note: None,
        topic: None,
        scope: None,
        applies_when: None,
        enabled: true,
    };
    let mut all: Vec<_> = RuleKind::ALL
        .into_iter()
        .enumerate()
        .map(|(at, kind)| BookRule {
            avoid: if matches!(kind, RuleKind::Word | RuleKind::Name) {
                vec!["摆渡船".into()]
            } else {
                vec![]
            },
            ..rule(at, kind)
        })
        .collect();
    all.extend(
        RuleCondition::ALL
            .into_iter()
            .enumerate()
            .map(|(at, when)| BookRule {
                applies_when: Some(when),
                ..rule(10 + at, RuleKind::Preference)
            }),
    );
    all.push(BookRule {
        note: Some("作者来信里说过。".into()),
        topic: Some("船".into()),
        scope: Some("前三章".into()),
        enabled: false,
        ..rule(20, RuleKind::Keep)
    });
    all
}

fn settings() -> Vec<(&'static str, Settings)> {
    let account = |number, name: &str, provider: &str, address: Option<&str>| Account {
        id: n(number),
        name: name.into(),
        provider: provider.into(),
        address: address.map(Into::into),
    };
    let nothing = Settings {
        accounts: vec![],
        tiers: no_routes(),
        auto_continue: true,
        developer: false,
        proxy: None,
    };
    let one = TierRoute {
        tier: ModelTier::Low,
        route: Some(route("sample-medium")),
    };
    vec![
        ("nothing_set_up", nothing.clone()),
        (
            // 只配了一个模型，三档都是它。
            "one_model",
            Settings {
                accounts: vec![account(8, "社里的", "sample-metered", None)],
                tiers: ModelTier::ALL
                    .map(|tier| TierRoute {
                        tier,
                        ..one.clone()
                    })
                    .to_vec(),
                ..nothing
            },
        ),
        (
            "three_tiers",
            Settings {
                accounts: vec![
                    account(8, "社里的", "sample-metered", None),
                    account(80, "自己的订阅", "sample-client", None),
                    account(
                        81,
                        "社里的中转",
                        "sample-relay",
                        Some("https://relay.example.com/v1"),
                    ),
                ],
                tiers: tiers(),
                auto_continue: false,
                developer: true,
                proxy: Some("http://127.0.0.1:7890".into()),
            },
        ),
    ]
}

fn providers() -> Providers {
    let model = |id: &str, legacy| Model {
        id: id.into(),
        name: id.into(),
        efforts: vec!["low".into(), "high".into()],
        tool_loop: true,
        web_search: true,
        legacy,
        min_client_version: None,
        upgrade_hint: None,
    };
    let provider = Provider {
        id: "sample-metered".into(),
        name: "样例服务商".into(),
        site: Some("国内站".into()),
        track: Track::Direct,
        billing: Billing::Metered,
        balance: BalanceSource::Available {},
        terms: Some("https://example.com/terms".into()),
        note: None,
        own_address: false,
        models: vec![
            model("sample-small", false),
            model("sample-medium", false),
            model("sample-large", false),
            model("sample-other", false),
            model("sample-old", true),
        ],
    };
    Providers {
        providers: vec![
            provider.clone(),
            Provider {
                id: "sample-bundle".into(),
                site: Some("国际站".into()),
                billing: Billing::Bundle,
                balance: BalanceSource::KeyCannotRead {},
                note: Some("套餐只能用在自己的软件里，不能转给别人。".into()),
                ..provider.clone()
            },
            Provider {
                id: "sample-client".into(),
                name: "样例官方客户端".into(),
                site: None,
                track: Track::OfficialClient,
                billing: Billing::Subscription,
                balance: BalanceSource::NotOffered {},
                models: vec![Model {
                    efforts: vec![],
                    tool_loop: false,
                    web_search: false,
                    min_client_version: Some("2.2.0".into()),
                    upgrade_hint: Some("请先把客户端升级到 2.2.0。".into()),
                    ..model("sample-large", false)
                }],
                ..provider.clone()
            },
            Provider {
                id: "sample-relay".into(),
                name: "自己填地址".into(),
                site: None,
                billing: Billing::Unknown,
                balance: BalanceSource::NotOffered {},
                terms: None,
                own_address: true,
                models: vec![],
                ..provider
            },
        ],
    }
}

fn connections() -> Vec<(&'static str, ConnectionReport)> {
    let not_tested = ConnectionCheck {
        item: ConnectionItem::Generation,
        result: ConnectionResult::NotTested {},
    };
    let report = |account, model| ConnectionReport {
        checks: vec![
            ConnectionCheck {
                item: ConnectionItem::Account,
                result: account,
            },
            ConnectionCheck {
                item: ConnectionItem::Model,
                result: model,
            },
            not_tested.clone(),
        ],
    };
    let failed = |why| {
        report(
            ConnectionResult::Failed { why },
            ConnectionResult::NotTested {},
        )
    };
    use ConnectionProblem as P;
    let named = |why: P| match why {
        P::NoCredential => "no_credential",
        P::KeyRejected => "key_rejected",
        P::NoQuota => "no_quota",
        P::Network => "network",
        P::ModelMissing => "model_missing",
        P::ProviderError => "provider_error",
        P::ClientMissing => "client_missing",
    };
    let mut all = vec![(
        "passed",
        report(ConnectionResult::Passed {}, ConnectionResult::Passed {}),
    )];
    all.extend(P::ALL.into_iter().map(|why| {
        let one = match why {
            // 账号是通的，只是没有这个模型。
            P::ModelMissing => report(
                ConnectionResult::Passed {},
                ConnectionResult::Failed { why },
            ),
            _ => failed(why),
        };
        (named(why), one)
    }));
    all
}

/// 读操作的样例应答：哪一份，和它的内容。
pub fn read_replies() -> Vec<(&'static str, ReadData)> {
    use ReadData as R;
    let mut all = vec![
        ("running", R::Tasks(page(running_tasks()))),
        ("needs_editor", R::Tasks(page(waiting_tasks()))),
        ("finished", R::Tasks(page(finished_tasks()))),
        ("empty", R::Tasks(page(vec![]))),
        ("many", R::Tasks(more(many_tasks(0, 40)))),
        ("many_rest", R::Tasks(page(many_tasks(40, 5)))),
        (
            // 坏掉的单条单独标出，别的照常。
            "one_damaged",
            R::Tasks(Page {
                unreadable: vec!["坏的那一条".into()],
                ..page(vec![task(1)])
            }),
        ),
        (
            "some",
            R::TaskCounts(TaskCounts {
                running: count(running_tasks().len()),
                needs_editor: count(waiting_tasks().len()),
                waiting_for_quota: 1,
                finished: 45,
            }),
        ),
        (
            "none",
            R::TaskCounts(TaskCounts {
                running: 0,
                needs_editor: 0,
                waiting_for_quota: 0,
                finished: 0,
            }),
        ),
        ("every_state", R::TaskOrders(page(orders()))),
        ("empty", R::TaskOrders(page(vec![]))),
        ("every_outcome", R::Sends(page(sends()))),
        ("empty", R::Sends(page(vec![]))),
        ("every_kind", R::Findings(page(findings()))),
        ("some_handled", R::Findings(page(handled()))),
        ("empty", R::Findings(page(vec![]))),
        ("many", R::Findings(more((100..150).map(finding).collect()))),
        (
            "many_rest",
            R::Findings(page((150..155).map(finding).collect())),
        ),
        ("some", R::FindingCounts(finding_counts([4, 13, 0]))),
        ("all_handled", R::FindingCounts(finding_counts([0; 3]))),
        (
            "none",
            R::FindingCounts(FindingCounts {
                views: FindingView::ALL
                    .map(|view| ViewCount {
                        view,
                        total: 0,
                        open: 0,
                    })
                    .to_vec(),
                categories: vec![],
                fates: vec![],
                unsourced: 0,
                low: 0,
            }),
        ),
        ("nothing_yet", R::Coverage(coverage(WholeBook::None))),
        ("read", R::Coverage(coverage(WholeBook::Read))),
        ("updated", R::Coverage(coverage(WholeBook::Updated))),
        ("minor_kept", R::Coverage(coverage(WholeBook::MinorKept))),
        (
            "kept_unchecked",
            R::Coverage(coverage(WholeBook::KeptUnchecked)),
        ),
        ("many", R::ChapterCoverage(more(chapters(0, 40)))),
        ("many_rest", R::ChapterCoverage(page(chapters(40, 3)))),
        ("empty", R::ChapterCoverage(page(vec![]))),
        ("every_reason", R::Gaps(page(gaps()))),
        ("empty", R::Gaps(page(vec![]))),
        ("every_kind", R::Documents(page(documents()))),
        ("empty", R::Documents(page(vec![]))),
        ("every_source", R::DocumentVersions(page(versions()))),
        ("every_reason", R::Affected(page(affected()))),
        ("empty", R::Affected(page(vec![]))),
        ("rewrites", R::Asides(page(rewrites()))),
        ("answers", R::Asides(page(answers()))),
        ("empty", R::Asides(page(vec![]))),
        ("every_kind", R::BookRules(page(book_rules()))),
        ("empty", R::BookRules(page(vec![]))),
        ("every_kind", R::Providers(providers())),
    ];
    let named = task_details()
        .into_iter()
        .map(|(which, one)| (which, R::Task(Box::new(one))));
    all.extend(named);
    all.extend(
        previews()
            .into_iter()
            .map(|(which, one)| (which, R::PreviewTask(one))),
    );
    all.extend(
        usage()
            .into_iter()
            .map(|(which, one)| (which, R::Usage(one))),
    );
    all.extend(
        schemes()
            .into_iter()
            .map(|(which, one)| (which, R::Schemes(one))),
    );
    let named = document_details().into_iter();
    all.extend(named.map(|(which, one)| (which, R::Document(Box::new(one)))));
    all.extend(
        briefs()
            .into_iter()
            .map(|(which, one)| (which, R::Brief(one))),
    );
    all.extend(
        settings()
            .into_iter()
            .map(|(which, one)| (which, R::Settings(one))),
    );
    all
}

/// 办事的样例应答。
pub fn act_replies() -> Vec<(&'static str, ActData)> {
    connections()
        .into_iter()
        .map(|(which, one)| (which, ActData::TestConnection(one)))
        .collect()
}

/// 第三阶段才有的每一种失败。名字就是原因的名字。
pub fn failures() -> Vec<ErrorKind> {
    use {AsideRefused as A, DocumentRefused as D, ErrorKind as K, SettingsRefused as S};
    use {EditStale as E, NotFound as F, TaskRefused as T};
    let (base, current) = (DataVersion(3), DataVersion(4));
    vec![
        K::TaskRefused(T::AlreadyRunning { task: n(0x4001) }),
        K::TaskRefused(T::StillRunning),
        K::TaskRefused(T::AlreadyEnded),
        K::TaskRefused(T::PlanMoved),
        K::TaskRefused(T::ResendUnconfirmed { sends: 2 }),
        K::TaskRefused(T::RestoredUnconfirmed),
        K::TaskRefused(T::NoModel {
            tier: ModelTier::High,
        }),
        K::TaskRefused(T::ToolMissing {
            need: Need::ToolLoop,
        }),
        K::TaskRefused(T::ToolMissing {
            need: Need::WebSearch,
        }),
        K::TaskRefused(T::ChooseReread),
        K::TaskRefused(T::NothingToDo),
        K::TaskRefused(T::DraftReplaced),
        K::DocumentRefused(D::Writing { task: n(0x4005) }),
        K::DocumentRefused(D::Moved {
            current: DocumentAt {
                version: 3,
                edits: 1,
            },
        }),
        K::DocumentRefused(D::QuoteNotFound { quotes: 1 }),
        K::DocumentRefused(D::Spoiler { places: 2 }),
        K::DocumentRefused(D::RiskNotReviewed),
        K::DocumentRefused(D::FromOldVersion),
        K::DocumentRefused(D::NothingChanged),
        K::AsideRefused(A::SourceChanged),
        K::AsideRefused(A::AlreadyAdopted),
        K::AsideRefused(A::NotARewrite),
        K::SettingsRefused(S::AccountInUse {
            tiers: vec![ModelTier::Low, ModelTier::High],
        }),
        K::SettingsRefused(S::UnknownRoute),
        K::SettingsRefused(S::BadAddress),
        K::ImportRefused(ImportRefused::ReviewRunning { task: n(0x4001) }),
        K::EditStale(E::TasksChanged { base, current }),
        K::EditStale(E::FindingsChanged { base, current }),
        K::EditStale(E::DocumentsChanged { base, current }),
        K::EditStale(E::SettingsChanged { base, current }),
        K::NotFound(F::Task),
        K::NotFound(F::Document),
        K::NotFound(F::Aside),
        K::NotFound(F::Scheme),
        K::NotFound(F::Account),
    ]
}

/// 第三阶段的每一种操作各一条，几种要求、几种改动都写到。
pub fn calls() -> Vec<(&'static str, Call)> {
    let after = || Some(Cursor("后一页".into()));
    let at = || seen("船要绕到对岸才能靠").at;
    let latest = DocumentAt {
        version: 3,
        edits: 5,
    };
    let (manuscript, base): (ManuscriptId, _) = (n(2), DataVersion(3));
    let (book, task, document): (BookId, TaskId, DocumentId) = (n(7), n(0x4001), n(40));
    let review = |range, reread| TaskRequest::Review {
        range,
        scheme: Some(n(60)),
        reread,
        necessity: None,
        skills: vec![],
    };
    let revise = |how| TaskRequest::Revise {
        document,
        base: latest,
        how,
    };
    let ask = |about| TaskRequest::Ask {
        aside: n(51),
        about,
        asked: "他到底姓什么？".into(),
    };
    let requests = [
        ("start_review", review(ReviewRange::Book {}, Reread::Reuse)),
        (
            "start_review_of_chapters",
            review(
                ReviewRange::Chapters {
                    chapters: vec![n(19)],
                },
                Reread::ReuseUnchecked,
            ),
        ),
        (
            "start_review_of_changes",
            review(ReviewRange::Changes {}, Reread::Book),
        ),
        (
            "start_filling_gaps",
            review(
                ReviewRange::Gaps {
                    chapters: vec![n(19)],
                    states: vec![],
                },
                Reread::Everything,
            ),
        ),
        (
            "start_filling_the_low_ones",
            review(
                ReviewRange::Gaps {
                    chapters: vec![],
                    states: vec![CoverageState::Low],
                },
                Reread::Reuse,
            ),
        ),
        (
            "start_scan",
            TaskRequest::Scan {
                asked: "把全书的数字写法查一遍。".into(),
                chapters: vec![],
            },
        ),
        (
            "start_writing",
            TaskRequest::Write {
                document,
                what: DocumentKind::Press,
                audience: Some("读书版的编辑".into()),
                channel: Channel::External,
                asked: None,
                with: None,
            },
        ),
        (
            "start_going_on_with_a_document",
            revise(Revision::Continue {
                asked: "第二段短一点。".into(),
            }),
        ),
        ("start_updating_a_document", revise(Revision::Update {})),
        (
            "start_rewriting_a_document",
            revise(Revision::Rewrite { asked: None }),
        ),
        ("start_rewriting_comments", revise(Revision::Comments {})),
        (
            "start_rewriting_a_selection",
            TaskRequest::Rewrite {
                aside: n(50),
                at: at(),
                text: DataVersion(4),
                skill: None,
                asked: Some("口气松一点。".into()),
            },
        ),
        (
            "start_asking_about_a_selection",
            ask(AskAbout::Selection {
                at: at(),
                text: DataVersion(4),
            }),
        ),
        (
            "start_asking_about_a_mark",
            ask(AskAbout::Mark { mark: n(21) }),
        ),
        ("start_asking_about_the_book", ask(AskAbout::Book {})),
    ];
    let changes = [
        ("task_continue", TaskChange::Continue { saw_restored: None }),
        (
            "task_continue_restored",
            TaskChange::Continue {
                saw_restored: Some(true),
            },
        ),
        (
            "task_continue_now",
            TaskChange::ContinueNow { plan: n(0x5001) },
        ),
        (
            "task_cancel_plan",
            TaskChange::CancelPlan { plan: n(0x5001) },
        ),
        (
            "task_restore_plan",
            TaskChange::RestorePlan { plan: n(0x5001) },
        ),
        (
            "task_switch_route",
            TaskChange::SwitchRoute { routes: tiers() },
        ),
        (
            "task_resend",
            TaskChange::Resend {
                attempts: vec![n(0x6010)],
            },
        ),
        ("task_cancel", TaskChange::Cancel {}),
    ];
    use {ActOp as A, ReadOp as R, WriteOp as W};
    let reads = [
        (
            "read_tasks",
            R::Tasks(ReadTasks {
                book: None,
                group: TaskGroup::NeedsEditor,
                after: after(),
            }),
        ),
        (
            "read_task_counts",
            R::TaskCounts(ReadTaskCounts { book: Some(book) }),
        ),
        ("read_task", R::Task(ReadTask { book, task })),
        (
            "read_task_orders",
            R::TaskOrders(ReadTaskOrders {
                book,
                task,
                after: None,
            }),
        ),
        (
            "read_task_preview",
            R::PreviewTask(PreviewTask {
                manuscript,
                request: review(ReviewRange::Book {}, Reread::Reuse),
            }),
        ),
        (
            "read_sends",
            R::Sends(ReadSends {
                book,
                task,
                unknown_only: true,
                after: None,
            }),
        ),
        ("read_usage", R::Usage(ReadUsage { book, task: None })),
        ("read_schemes", R::Schemes(ReadSchemes { book })),
        (
            "read_findings",
            R::Findings(ReadFindings {
                manuscript,
                view: Some(FindingView::WithAuthor),
                filter: Box::new(FindingFilter {
                    ids: vec![n(0x7020)],
                    chapters: vec![n(19)],
                    categories: vec![FindingCategory::Plot, FindingCategory::Timeline],
                    sureness: vec![Sureness::Certain],
                    fates: vec![FindingFate::Landed],
                    states: vec![MarkState::Open],
                    origins: vec![FindingOrigin::Model],
                    task: Some(task),
                    low: Some(false),
                }),
                after: after(),
            }),
        ),
        (
            "read_finding_counts",
            R::FindingCounts(ReadFindingCounts {
                manuscript,
                task: None,
            }),
        ),
        ("read_coverage", R::Coverage(ReadCoverage { manuscript })),
        (
            "read_chapter_coverage",
            R::ChapterCoverage(ReadChapterCoverage {
                manuscript,
                after: None,
            }),
        ),
        (
            "read_gaps",
            R::Gaps(ReadGaps {
                manuscript,
                task: Some(task),
                states: vec![CoverageState::Changed],
                after: None,
            }),
        ),
        (
            "read_documents",
            R::Documents(ReadDocuments {
                manuscript,
                shelf: None,
                after: None,
            }),
        ),
        (
            "read_document",
            R::Document(ReadDocument {
                manuscript,
                document,
                version: Some(2),
            }),
        ),
        (
            "read_document_versions",
            R::DocumentVersions(ReadDocumentVersions {
                manuscript,
                document,
                after: None,
            }),
        ),
        (
            "read_affected",
            R::Affected(ReadAffected {
                manuscript,
                document,
                after: None,
            }),
        ),
        (
            "read_asides",
            R::Asides(ReadAsides {
                manuscript,
                kind: AsideKind::Rewrite,
                paragraph: Some(n(3)),
                after: None,
            }),
        ),
        ("read_brief", R::Brief(ReadBrief { manuscript })),
        (
            "read_book_rules",
            R::BookRules(ReadBookRules {
                manuscript,
                after: None,
            }),
        ),
        ("read_settings", R::Settings),
        ("read_providers", R::Providers),
    ];
    let writes = [
        (
            "choose_scheme",
            W::ChooseScheme(ChooseScheme {
                base,
                choice: SchemeChoice::Book { book, scheme: None },
            }),
        ),
        (
            "choose_house_scheme",
            W::ChooseScheme(ChooseScheme {
                base,
                choice: SchemeChoice::House { scheme: n(60) },
            }),
        ),
        (
            "save_document",
            W::SaveDocument(SaveDocument {
                manuscript,
                document,
                base: latest,
                title: "新闻稿".into(),
                body: body(),
            }),
        ),
        (
            "save_document_version",
            W::SaveDocumentVersion(SaveDocumentVersion {
                manuscript,
                document,
                base: latest,
                name: Some("交给社里看的".into()),
            }),
        ),
        (
            "restore_document",
            W::RestoreDocument(RestoreDocument {
                manuscript,
                document,
                base: latest,
                version: 1,
            }),
        ),
        (
            "change_score",
            W::ChangeScore(ChangeScore {
                manuscript,
                document,
                base: latest,
                changes: vec![
                    ScoreChange::Score {
                        item: "structure".into(),
                        score: Some(170),
                    },
                    ScoreChange::Evidence {
                        item: "theme".into(),
                        number: 3,
                        overruled: true,
                    },
                    ScoreChange::Risk {
                        risk: "facts".into(),
                        reviewed: true,
                    },
                    ScoreChange::Conclude {
                        conclusion: Conclusion::Recommend,
                    },
                ],
            }),
        ),
        (
            "save_rewrite",
            W::SaveRewrite(SaveRewrite {
                manuscript,
                aside: n(50),
                base: 3,
                text: "船得绕到对岸，那边才".into(),
                asked: Some("再短一些。".into()),
            }),
        ),
        (
            "adopt_rewrite",
            W::AdoptRewrite(AdoptRewrite {
                manuscript,
                text: DataVersion(4),
                intent: n(9),
                aside: n(50),
                mark: n(21),
                decision: n(20),
                words: "船得绕到对岸，才靠得上。".into(),
            }),
        ),
        (
            "discard_aside",
            W::DiscardAside(DiscardAside {
                manuscript,
                aside: n(50),
            }),
        ),
        (
            "save_brief",
            W::SaveBrief(SaveBrief {
                manuscript,
                base,
                words: BriefWords {
                    genre: Some("长篇小说".into()),
                    ..BriefWords::default()
                },
            }),
        ),
        (
            "set_standard",
            W::SetStandard(SetStandard {
                manuscript,
                base,
                standard: Some(standard(SetBy::Editor)),
            }),
        ),
        (
            "save_book_rules",
            W::SaveBookRules(SaveBookRules {
                manuscript,
                base,
                rules: book_rules(),
            }),
        ),
        (
            "remove_book_rules",
            W::RemoveBookRules(RemoveBookRules {
                manuscript,
                base,
                rules: vec![n(0x8001)],
            }),
        ),
        (
            "change_settings",
            W::ChangeSettings(ChangeSettings {
                base,
                changes: vec![
                    SettingChange::SaveAccount {
                        account: Account {
                            id: n(8),
                            name: "社里的".into(),
                            provider: "sample-metered".into(),
                            address: None,
                        },
                    },
                    SettingChange::RemoveAccount { account: n(80) },
                    SettingChange::BindTier {
                        tier: ModelTier::High,
                        route: Some(route("sample-large")),
                    },
                    SettingChange::AutoContinue { on: false },
                    SettingChange::Developer { on: true },
                    SettingChange::Proxy { address: None },
                ],
            }),
        ),
    ];
    let acts = [
        (
            "export_document",
            A::ExportDocument(ExportDocument {
                export: n(13),
                manuscript,
                document,
                at: latest,
                format: ExportFormat::Text,
                to: n(14),
                utc_offset: 28_800,
                evidence: false,
            }),
        ),
        (
            "test_connection",
            A::TestConnection(TestConnection {
                account: n(8),
                model: Some("sample-small".into()),
            }),
        ),
    ];

    let starts = requests.into_iter().map(|(name, request)| {
        let start = StartTask {
            task,
            manuscript,
            request,
            routes: vec![],
            resend: vec![],
            saw_restored: None,
        };
        (name, W::StartTask(start))
    });
    let changes = changes.into_iter().map(|(name, change)| {
        let change = ChangeTask {
            manuscript,
            task,
            change,
        };
        (name, W::ChangeTask(change))
    });
    let writes = starts.chain(changes).chain(writes).map(|(name, op)| {
        let write_id = n(4);
        (name, Call::Write { op, write_id })
    });
    let reads = reads
        .into_iter()
        .map(|(name, op)| (name, Call::Read { op, known: None }));
    let acts = acts
        .into_iter()
        .map(|(name, op)| (name, Call::Act { op, known: None }));
    reads.chain(writes).chain(acts).collect()
}
