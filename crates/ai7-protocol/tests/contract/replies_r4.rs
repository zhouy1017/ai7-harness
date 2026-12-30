//! 第四阶段各种读操作、办事的样例应答。写法和 [`replies`](crate::replies) 一样，另放一个文件：
//! 每种状态、每种原因、空的都有。生成在 `web/src/generated/replies.ts`，和前一份接在一起。
//! 文字都是自拟的。

use ai7_protocol::{
    ids::{BookId, ManuscriptId},
    ops::{
        ActData, ReadData, clients::*, delivery::*, documents::*, evaluation::*, factcheck::*,
        findings::*, inspect::*, layers::*, learning::*, materials::*, norms::*, release::*,
        returned::*, review::*, rules::*, search::*, series::*, settings::*, skills::*, tasks::*,
        upkeep::*, words::*, workspace::*,
    },
    work::{order::*, standard::*, status::*, terms::*},
};

use crate::replies::{
    NOON, book_rules, count, detail, document, more, n, page, route, seen, task, tiers,
};

const DAY: i64 = 86_400;
const HOUSE: LayerOf = LayerOf::House {};

fn text(one: &str) -> String {
    one.into()
}

fn some(one: &str) -> Option<String> {
    Some(one.into())
}

fn texts(all: &[&str]) -> Vec<String> {
    all.iter().map(|one| text(one)).collect()
}

fn in_series() -> LayerOf {
    LayerOf::Series { series: n(0x9001) }
}

fn in_book() -> LayerOf {
    LayerOf::Book { manuscript: n(2) }
}

/// 几种取值各做一条。
fn each<T: Copy, R>(all: &[T], make: impl Fn(usize, T) -> R) -> Vec<R> {
    all.iter()
        .enumerate()
        .map(|(at, one)| make(at, *one))
        .collect()
}

// ---- 任务：第四阶段多出来的几种 ----

fn new_kinds() -> Vec<TaskSummary> {
    let of = |at, kind, title: &str, work| TaskSummary {
        kind,
        title: title.into(),
        now: Some(CurrentStep {
            work,
            chapter: None,
            number: None,
        }),
        ..task(0x500 + at)
    };
    use {TaskKind as K, WorkKind as W};
    [
        (K::Check, "核对提纲", W::CompareDocument),
        (K::FactCheck, "联网核查", W::FactCheck),
        (K::Translate, "翻译资料", W::Translate),
        (K::DraftSkill, "转写技能", W::DraftSkill),
        (K::ArrangeWords, "整理字表", W::ArrangeWords),
        (K::SampleReview, "抽样复核", W::SampleReview),
        (K::Converse, "工作区", W::Converse),
        (K::Compare, "新旧对照", W::CloseCheck),
        (K::SeriesArchive, "并进书系资料", W::SeriesArchive),
        (K::SeriesCheck, "和前几卷核对", W::CompareVolumes),
        (K::Learn, "归纳建议和习惯", W::Learn),
        (K::Upkeep, "后台整理", W::BuildArchive),
    ]
    .into_iter()
    .enumerate()
    .map(|(at, (kind, title, work))| of(at, kind, title, work))
    .map(|one| match one.kind {
        // 不属于哪本书的，记在本社那一本里。
        K::Translate | K::DraftSkill | K::ArrangeWords | K::Learn => TaskSummary {
            book: BookId::HOUSE,
            manuscript: ManuscriptId::HOUSE,
            book_title: "本社".into(),
            ..one
        },
        _ => one,
    })
    .collect()
}

/// 每一种交出来的东西。
fn new_products() -> TaskDetail {
    let summary = TaskSummary {
        state: TaskState::Done,
        group: TaskGroup::Finished,
        now: None,
        actions: vec![TaskAction::SeeResult],
        ..new_kinds().swap_remove(0)
    };
    TaskDetail {
        products: vec![
            Product::Checked {
                document: n(40),
                version: 2,
                differs: 3,
                not_found: 1,
            },
            Product::Claims {
                checked: 14,
                wrong: 2,
                undecided: 3,
            },
            Product::Translation {
                of: HOUSE,
                material: n(0x9501),
            },
            Product::SkillDraft { draft: n(0x9702) },
            Product::WordDraft { list: n(0x9403) },
            Product::SampleReview { reviewed: 40 },
            Product::Conversation {
                conversation: n(0x9b01),
            },
            Product::Comparison {
                comparison: n(0x9901),
            },
            Product::SeriesArchive { series: n(0x9001) },
            Product::SeriesConflicts {
                series: n(0x9001),
                found: 2,
            },
            Product::Learned {
                suggestions: 2,
                habits: 1,
            },
        ],
        ..detail(summary)
    }
}

/// 开工以前说清楚：发哪几类、发给谁、检索词给谁。
fn previews() -> Vec<(&'static str, TaskPreview)> {
    use {ContentKind as C, TaskKind as K};
    let sending = |kinds: &[(ContentKind, u32)]| {
        let all = kinds.iter().map(|(kind, characters)| SentContent {
            kind: *kind,
            characters: *characters,
        });
        Some(all.collect())
    };
    let of = |kind, sent: &[(ContentKind, u32)]| TaskPreview {
        kind,
        routes: tiers(),
        others: vec![],
        missing: vec![],
        unknown: vec![],
        restored: None,
        review: None,
        sending: sending(sent),
        search: None,
        scheme_issues: None,
    };
    let reach = |to: Option<&str>, path| {
        Some(SearchReach {
            to: to.map(Into::into),
            path,
            claims: 14,
        })
    };
    let checking = of(
        K::FactCheck,
        &[(C::Queries, 620), (C::Claims, 2_100), (C::Excerpts, 9_000)],
    );
    vec![
        (
            "fact_check",
            TaskPreview {
                search: reach(Some("样例搜索"), Some(SearchPath::Service)),
                ..checking.clone()
            },
        ),
        (
            "fact_check_by_the_provider",
            TaskPreview {
                search: reach(Some("样例服务商"), Some(SearchPath::Provider)),
                ..checking.clone()
            },
        ),
        (
            // 没有配搜索服务，模型也不自带：开始不了。
            "fact_check_without_search",
            TaskPreview {
                missing: vec![Need::WebSearch],
                search: reach(None, None),
                ..checking
            },
        ),
        (
            "check_a_document",
            of(K::Check, &[(C::Document, 5_200), (C::Manuscript, 18_000)]),
        ),
        ("translate", of(K::Translate, &[(C::WholeMaterial, 64_000)])),
        (
            "draft_a_skill",
            of(K::DraftSkill, &[(C::SkillSource, 8_400)]),
        ),
        (
            "arrange_words",
            of(K::ArrangeWords, &[(C::WholeMaterial, 12_000)]),
        ),
        (
            "converse",
            of(
                K::Converse,
                &[
                    (C::Conversation, 1_800),
                    (C::Archive, 6_000),
                    (C::Request, 24),
                ],
            ),
        ),
        (
            "compare",
            of(K::Compare, &[(C::Manuscript, 48_000), (C::Rules, 3_000)]),
        ),
        (
            "series_check",
            of(
                K::SeriesCheck,
                &[(C::Archive, 9_000), (C::Manuscript, 4_000)],
            ),
        ),
        ("learn", of(K::Learn, &[(C::Feedback, 900)])),
        (
            // 方案里有停用的、删了的、换过版本的，要先选。
            "scheme_with_issues",
            TaskPreview {
                scheme_issues: Some(scheme_issues()),
                ..of(K::Review, &[(C::Manuscript, 210_000)])
            },
        ),
    ]
}

fn scheme_issues() -> Vec<SchemeIssue> {
    each(&SchemeTrouble::ALL, |at, trouble| SchemeIssue {
        skill: ["close-check", "dialogue-check", "deep-read"][at].into(),
        version: 2,
        trouble,
        newest: (trouble != SchemeTrouble::Removed).then_some(3),
    })
}

// ---- 文档 ----

/// 提纲、资料表、多出来的几种文案，另加归档的、删了的、进过交付包的、在工作区里写的。
fn new_documents() -> Vec<DocumentSummary> {
    let mut all = each(&DocumentKind::ALL[8..], |at, kind| {
        document(0x100 + at, kind)
    });
    all.extend(each(&DocumentShelf::ALL, |at, shelf| DocumentSummary {
        shelf: Some(shelf),
        ..document(0x120 + at, DocumentKind::Press)
    }));
    all.push(DocumentSummary {
        delivered: Some(n(0x9101)),
        ..document(0x130, DocumentKind::Synopsis)
    });
    all.push(DocumentSummary {
        conversation: Some(n(0x9b01)),
        ..document(0x131, DocumentKind::Recommendation)
    });
    all
}

fn section(key: &str, title: &str, said: &str, entry: EntryDetail) -> Section {
    Section {
        key: key.into(),
        title: some(title),
        set_by: SetBy::Ai7,
        blocks: vec![Block::Paragraph { text: said.into() }],
        entry: Some(entry),
    }
}

/// 给作者的提纲：一条带着对内的话，一条是两条合并来的。
fn outline() -> DocumentDetail {
    let plain = section(
        "e-1",
        "周渡的年纪",
        "第一章说他十九，第四章说他二十三，中间只隔了一个冬天。请您定一个。",
        EntryDetail {
            internal: vec![Block::Paragraph {
                text: text("必须改。作者上一稿也漏了这一处。"),
            }],
            findings: vec![n(0x7001)],
            seen: vec![seen("那年他十九"), seen("二十三岁的周渡")],
            merged: vec![],
        },
    );
    let merged = section(
        "e-2",
        "两处地名",
        "“东岸”和“对岸”说的是同一个地方，请您看要不要统一。",
        EntryDetail {
            findings: vec![n(0x7002), n(0x7003)],
            seen: vec![seen("船要绕到对岸才能靠")],
            merged: vec![
                section("e-3", "东岸", "请看东岸。", EntryDetail::default()),
                section("e-4", "对岸", "请看对岸。", EntryDetail::default()),
            ],
            ..EntryDetail::default()
        },
    );
    DocumentDetail {
        summary: document(0x100, DocumentKind::Outline),
        version: DocumentVersion {
            number: 1,
            name: None,
            source: DocumentSource::Ai7,
            restored_from: None,
            round: Some(n(25)),
            manuscript_version: Some(n(11)),
            made: None,
            at: NOON,
        },
        edits: 0,
        body: DocumentBody {
            sections: vec![plain, merged],
        },
        score: None,
    }
}

fn kinds() -> DocumentKinds {
    let kinds = each(&DocumentKind::ALL, |at, kind| {
        let one = document(at, kind);
        KindChoice {
            kind,
            group: one.group,
            title: one.title,
            skill: (kind == DocumentKind::Custom).then(|| text("library-letter")),
            written: count(at % 3),
            skipped: kind == DocumentKind::SocialPost,
            missing: match kind {
                DocumentKind::Outline => Some(KindMissing::NoFindings),
                DocumentKind::CastList => Some(KindMissing::NoArchive),
                DocumentKind::Recap => Some(KindMissing::NoSeries),
                _ => None,
            },
        }
    });
    DocumentKinds { kinds }
}

fn entries() -> Vec<EntryNow> {
    let entry = |at: usize| EntryNow {
        key: format!("e-{at}"),
        title: some("周渡"),
        standing: EntryStanding::Current,
        hand_edited: false,
        findings: vec![n(0x7001)],
        check: None,
    };
    let mut all = each(&EntryStanding::ALL, |at, standing| EntryNow {
        standing,
        hand_edited: at == 1,
        ..entry(at + 1)
    });
    all.extend(each(&CheckVerdict::ALL, |at, verdict| EntryNow {
        check: Some(EntryCheck {
            verdict,
            reason: (verdict != CheckVerdict::Agrees).then(|| text("第四章写的是二十三岁。")),
            seen: vec![seen("二十三岁的周渡")],
            at: NOON,
            outdated: at == 0,
        }),
        ..entry(at + 10)
    }));
    all
}

// ---- 评估方案 ----

fn evaluation_items() -> Vec<EvaluationItem> {
    [
        ("theme", "主题"),
        ("structure", "结构"),
        ("language", "语言"),
    ]
    .map(|(key, name)| EvaluationItem {
        key: key.into(),
        name: name.into(),
        definition: text("看这一项写得扎不扎实。"),
        full: 200,
        steps: each(&Grade::ALL, |at, grade| EvaluationStep {
            grade,
            score: [40, 80, 120, 160, 190][at],
            says: text("照这一档的说明看。"),
        }),
    })
    .to_vec()
}

fn evaluations() -> Vec<(&'static str, Evaluations)> {
    let scheme = |number, name: &str, built_in, enabled| Evaluation {
        id: n(number),
        name: name.into(),
        version: 1,
        built_in,
        enabled,
        items: evaluation_items(),
        at: NOON,
    };
    let built_in = scheme(0x9201, "通用五项", true, true);
    let own = scheme(0x9202, "少儿读物", false, true);
    let stopped = scheme(0x9203, "旧的一套", false, false);
    vec![
        (
            "built_in_only",
            Evaluations {
                schemes: vec![built_in.clone()],
                current: n(0x9201),
                remind: false,
            },
        ),
        (
            "own",
            Evaluations {
                schemes: vec![built_in, own, stopped],
                current: n(0x9202),
                remind: true,
            },
        ),
    ]
}

fn outcomes() -> Vec<ActualResult> {
    each(&OutcomeKind::ALL, |at, kind| ActualResult {
        kind,
        value: [
            "58 元",
            "8000 册",
            "一次，3000 册",
            "半年 6200 册",
            "入选年度书单",
        ][at]
            .into(),
        note: (at == 3).then(|| text("发行部六月给的数。")),
    })
}

fn calibration() -> Calibration {
    Calibration {
        book: n(7),
        title: text("渡口"),
        evaluation: text("通用五项"),
        version: 1,
        items: [("主题", Some(160)), ("结构", None)]
            .map(|(name, score)| CalibratedItem {
                name: name.into(),
                full: 200,
                score,
            })
            .to_vec(),
        total: Some(160),
        outcomes: outcomes(),
    }
}

// ---- 发稿和交付包 ----

fn final_version() -> FinalVersion {
    FinalVersion {
        id: n(0x9001),
        version: n(11),
        version_name: text("三校改完"),
        round_number: 2,
        scope: some("全书"),
        basis: some("三审三校完成"),
        at: NOON,
    }
}

fn finals() -> Vec<(&'static str, Finals)> {
    let of = |finals, changed_since| Finals {
        finals,
        changed_since,
        scope: text("全书"),
        basis: text("三审三校完成"),
    };
    let old = FinalVersion {
        id: n(0x9002),
        scope: None,
        basis: None,
        at: NOON - 30 * DAY,
        ..final_version()
    };
    vec![
        ("none", of(vec![], false)),
        ("current", of(vec![final_version()], false)),
        ("changed_since", of(vec![final_version(), old], true)),
    ]
}

fn item_checks() -> Vec<ItemCheck> {
    each(&RecheckItem::ALL, |at, item| {
        let state = RecheckState::ALL[at];
        ItemCheck {
            item,
            state,
            places: if state == RecheckState::Failed { 2 } else { 0 },
        }
    })
}

fn left_out() -> Vec<LeftOut> {
    each(&LeftOutReason::ALL, |at, why| {
        let missing = why == LeftOutReason::Missing;
        LeftOut {
            part: if at == 0 {
                DeliveryPart::Report
            } else {
                DeliveryPart::Document
            },
            kind: Some(DocumentKind::ALL[at]),
            document: (!missing).then(|| n(40 + at)),
            title: (!missing).then(|| document(at, DocumentKind::ALL[at]).title),
            why,
        }
    })
}

fn delivery_previews() -> Vec<(&'static str, DeliveryPreview)> {
    let candidate = |item, part, title: &str, standing| DeliveryCandidate {
        item,
        part,
        title: title.into(),
        standing,
        checks: item_checks(),
    };
    let one = |document, version| DeliveryRef::Document { document, version };
    let ready = DeliveryPreview {
        final_version: Some(final_version()),
        reviewed: Reviewed::Done,
        items: vec![
            candidate(
                DeliveryRef::Manuscript {},
                DeliveryPart::Manuscript,
                "稿件",
                None,
            ),
            candidate(
                one(n(40), 2),
                DeliveryPart::Report,
                "内部审稿报告",
                Some(DocumentStanding::Current),
            ),
            candidate(
                one(n(43), 3),
                DeliveryPart::Document,
                "新闻稿",
                Some(DocumentStanding::NeedsUpdate),
            ),
        ],
        left_out: left_out(),
    };
    vec![
        ("ready", ready.clone()),
        (
            // 没有审过也能准备，写明“未做审阅”。
            "never_reviewed",
            DeliveryPreview {
                reviewed: Reviewed::Never,
                ..ready.clone()
            },
        ),
        (
            "no_final",
            DeliveryPreview {
                final_version: None,
                reviewed: Reviewed::Partly,
                items: vec![],
                ..ready
            },
        ),
    ]
}

fn package(number: u32) -> DeliveryPackage {
    DeliveryPackage {
        id: n(0x9100 + number as usize),
        number,
        final_version: n(0x9001),
        reviewed: Reviewed::Done,
        items: 3,
        left_out: 6,
        note: (number == 1).then(|| text("先给印厂看版式。")),
        outdated: number == 1,
        at: NOON + i64::from(number) * DAY,
    }
}

fn delivery() -> DeliveryDetail {
    let item = |item, part, title: &str, file_name: &str| DeliveredItem {
        item,
        part,
        title: title.into(),
        file_name: file_name.into(),
        checks: item_checks(),
    };
    DeliveryDetail {
        package: package(2),
        items: vec![
            item(
                DeliveryRef::Manuscript {},
                DeliveryPart::Manuscript,
                "稿件",
                "渡口.docx",
            ),
            item(
                DeliveryRef::Document {
                    document: n(43),
                    version: 3,
                },
                DeliveryPart::Document,
                "新闻稿",
                "新闻稿.docx",
            ),
        ],
        left_out: left_out(),
    }
}

fn maintenance() -> Vec<MaintenanceRecord> {
    let entry = |at, kind| MaintenanceEntry {
        id: n(0x9180 + at),
        kind,
        state: RecordState::Active,
        reason: text("读者来信指出的。"),
        on: text("2026-12-28"),
        from_final: Some(n(0x9002)),
        to_final: (kind == MaintenanceKind::Reprint).then(|| n(0x9001)),
        mark: (kind == MaintenanceKind::Erratum).then(|| n(21)),
        was: (kind == MaintenanceKind::Erratum).then(|| text("三十里")),
        becomes: (kind == MaintenanceKind::Erratum).then(|| text("十三里")),
    };
    let record = |entry: MaintenanceEntry| MaintenanceRecord {
        seen: entry.mark.map(|_| seen("三十里")),
        entry,
        at: NOON,
    };
    let mut all = each(&MaintenanceKind::ALL, |at, kind| record(entry(at, kind)));
    all.push(record(MaintenanceEntry {
        state: RecordState::Voided,
        ..entry(20, MaintenanceKind::Correction)
    }));
    all
}

// ---- 规则、规范文件、字表、资料、范例 ----

fn layer_rules() -> Vec<LayerRule> {
    let rule = book_rules().swap_remove(2);
    each(&RuleOrigin::ALL, |at, from| LayerRule {
        rule: BookRule {
            id: n(0x8100 + at),
            ..rule.clone()
        },
        from,
        clause: (from == RuleOrigin::Clause).then(|| ClauseRef {
            norm: n(0x9301),
            norm_title: text("本社用字规定"),
            version: 1,
            number: some("第三条"),
        }),
        version: 1 + count(at),
        added_at: NOON - DAY,
        changed_at: NOON,
        covered_by: (at == 1).then(covered),
    })
}

fn covered() -> CoveredBy {
    CoveredBy {
        layer: RuleLayer::Book,
        rule: n(0x8001),
        text: text("渡船"),
    }
}

fn norm(at: usize, of: LayerOf) -> Norm {
    Norm {
        id: n(0x9301 + at),
        of,
        title: text("本社用字规定"),
        file_name: text("用字规定.docx"),
        enabled: at != 2,
        version: 2,
        clauses: 48,
        confirmed: 12,
        loose: 3,
        doubtful: 4,
        not_read: vec![],
        behind: Behind {
            skills: 1,
            books: 2,
            affected_skills: vec![SchemeSkill {
                name: text("close-check"),
                version: 3,
            }],
            affected_books: vec![
                AffectedBook {
                    book: n(7),
                    title: text("渡口"),
                },
                AffectedBook {
                    book: n(8),
                    title: text("山路"),
                },
            ],
        },
        at: NOON,
    }
}

fn not_read() -> Vec<NotRead> {
    each(&FileLoss::ALL, |at, why| NotRead {
        why,
        place: (at != 0).then(|| format!("第 {} 页", at + 3)),
    })
}

fn clauses() -> Vec<Clause> {
    let clause = |place, number: Option<&str>, doubts| Clause {
        place,
        number: number.map(Into::into),
        heading: None,
        text: text("同一书中，同一词语的写法应当一致。"),
        doubts,
        rules: vec![],
        covered_by: None,
    };
    let mut all = each(&ClauseDoubt::ALL, |at, doubt| {
        clause(count(at), Some("第三条"), vec![doubt])
    });
    all.push(Clause {
        rules: vec![n(0x8103)],
        covered_by: Some(covered()),
        ..clause(10, Some("第四条"), vec![])
    });
    // 没归类的文字也在，按先后接得回原文。
    all.push(clause(11, None, vec![]));
    all
}

fn word_entry(preferred: &str, variant: &str) -> WordEntry {
    WordEntry {
        preferred: preferred.into(),
        variants: texts(&[variant]),
        condition: None,
        note: some("本社用字规定第三条"),
        ask: false,
    }
}

fn word_list(at: usize, name: &str, built_in: bool) -> WordList {
    WordList {
        id: n(0x9401 + at),
        name: name.into(),
        built_in,
        enabled: true,
        version: (at != 2).then_some(1),
        entries: if at == 2 { 0 } else { 320 },
        draft: at == 2,
        at: NOON,
    }
}

fn word_draft() -> WordDraft {
    let row = |number, trouble: Option<RowTrouble>| WordRow {
        number,
        cells: texts(&["摆渡船", "渡船", "见规定"]),
        entry: trouble.is_none().then(|| word_entry("渡船", "摆渡船")),
        trouble,
    };
    let mut rows = vec![row(1, None)];
    rows.extend(each(&RowTrouble::ALL, |at, trouble| {
        row(count(at) + 2, Some(trouble))
    }));
    WordDraft {
        list: n(0x9403),
        file_name: text("社里的字表.xlsx"),
        columns: ListColumn::ALL.to_vec(),
        unsure: true,
        added: 1,
        removed: 0,
        changed: 0,
        unused: count(RowTrouble::ALL.len()),
        not_read: vec![],
        rows,
        next: None,
    }
}

fn material(at: usize, kind: MaterialKind) -> Material {
    Material {
        id: n(0x9501 + at),
        of: Some(HOUSE),
        title: text("县志·渡口篇"),
        kind,
        usage: MaterialUse::InUse,
        cross_book: false,
        source: MaterialSource {
            author: some("样例作者"),
            publisher: some("样例出版社"),
            from: some("县图书馆"),
            license: some("公开资料"),
            note: None,
        },
        language: some("中文"),
        characters: 42_000,
        chunks: 60,
        translated: 0,
        stripped: if kind == MaterialKind::Pdf {
            vec![StrippedPage {
                page: 12,
                header: some("渡口篇"),
                footer: some("第 12 页"),
                hidden: some("页边有 3 个不可见字。"),
            }]
        } else {
            vec![]
        },
        ocr_pages: if kind == MaterialKind::Pdf {
            vec![12]
        } else {
            vec![]
        },
        not_read: vec![],
        added_at: NOON,
    }
}

fn materials() -> Vec<Material> {
    let mut all = each(&MaterialKind::ALL, material);
    all.extend(each(&MaterialUse::ALL, |at, usage| Material {
        of: (usage != MaterialUse::Undecided).then(in_series),
        usage,
        ..material(20 + at, MaterialKind::Pdf)
    }));
    all.push(Material {
        of: Some(in_book()),
        cross_book: true,
        language: some("英文"),
        translated: 12,
        not_read: not_read(),
        ..material(30, MaterialKind::Pdf)
    });
    all
}

fn material_text() -> Vec<MaterialChunk> {
    let chunk = |place, translation| MaterialChunk {
        place,
        heading: some("The Ferry"),
        ocr_pages: vec![12],
        located: some("第 12 页"),
        text: text("The ferry crossed at dawn."),
        translation,
    };
    vec![
        chunk(
            0,
            Some(Translation {
                text: text("渡船天亮时过河。"),
                doubts: vec![],
                model: text("sample-small"),
            }),
        ),
        chunk(
            1,
            Some(Translation {
                text: text("渡船过河。"),
                doubts: TranslationDoubt::ALL.to_vec(),
                model: text("sample-small"),
            }),
        ),
        chunk(2, None),
    ]
}

fn example(at: usize) -> Example {
    Example {
        id: n(0x9601 + at),
        about: ExampleAbout {
            kind: DocumentKind::Press,
            title: text("一条河的三代人"),
            book_title: text("旧渡"),
            author: some("样例作者"),
            editor: None,
        },
        book: (at == 0).then(|| n(0x101)),
        same_series: at == 0,
        usable: at != 1,
        at: NOON,
    }
}

// ---- 技能 ----

fn skill(at: usize, origin: SkillOrigin) -> SkillSummary {
    let use_in = |of, mode, version| SkillUse { of, mode, version };
    SkillSummary {
        name: ["close-check", "library-letter"][at.min(1)].into(),
        purpose: text("逐章查字词和标点。"),
        mounts: vec![Mount::MechanicalPass],
        version: 3,
        origin,
        uses: vec![
            use_in(HOUSE, SkillUseMode::Automatic, 3),
            use_in(in_series(), SkillUseMode::OnRequest, 3),
            // 换过版本，这一层还没有重新确认。
            use_in(in_book(), SkillUseMode::Automatic, 2),
        ],
        retired: at == 2,
        at: NOON,
    }
}

fn skill_version(number: u32, origin: SkillOrigin) -> SkillVersion {
    SkillVersion {
        number,
        origin,
        from: (origin == SkillOrigin::Imported).then(|| SkillSource {
            from: text("letter-pack.zip"),
            license: some("MIT"),
        }),
        at: NOON,
    }
}

fn draft_summary(at: usize, origin: SkillOrigin, conversion: Conversion) -> SkillDraftSummary {
    SkillDraftSummary {
        id: n(0x9701 + at),
        name: text("library-letter"),
        origin,
        conversion,
        writing: (at == 0).then(|| n(0x4501)),
        at: NOON,
    }
}

fn skill_drafts() -> Vec<(&'static str, SkillDraft)> {
    let written = SkillDraft {
        draft: draft_summary(1, SkillOrigin::Written, Conversion::NotYet),
        skill: None,
        text: text("# 图书馆荐购函\n\n写给图书馆采编的人，三段以内。"),
        from: None,
        sources: vec![],
        skipped: vec![],
        flagged: vec![],
        not_converted: vec![],
        question: None,
        similar: vec![],
        tried: None,
    };
    let converted = SkillDraft {
        draft: draft_summary(2, SkillOrigin::Converted, Conversion::Partial),
        from: Some(SkillSource {
            from: text("https://example.com/letter-pack"),
            license: None,
        }),
        sources: vec![SourceText {
            name: text("SKILL.md"),
            text: text("Write a letter to librarians."),
        }],
        skipped: each(&LeftOutFile::ALL, |at, why| SkippedFile {
            name: format!("附件{}", at + 1),
            why,
        }),
        flagged: each(&SkillFlag::ALL, |at, flag| FlaggedLine {
            number: count(at) + 1,
            flag,
            line: (at % 2 == 0).then(|| count(at) + 3),
            text: text("运行 build 再往下做"),
        }),
        not_converted: vec![NotConverted {
            step: text("运行脚本统计字数"),
            why: text("技能里不能运行脚本。"),
        }],
        similar: each(&SkillLikeness::ALL, |_, how| SimilarSkill {
            skill: text("close-check"),
            how,
        }),
        ..written.clone()
    };
    vec![
        ("written", written.clone()),
        ("converted", converted.clone()),
        (
            "asks",
            SkillDraft {
                draft: draft_summary(3, SkillOrigin::Converted, Conversion::Asks),
                question: some("这封信是写给公共图书馆，还是高校图书馆？"),
                ..converted
            },
        ),
        (
            "captured",
            SkillDraft {
                draft: draft_summary(4, SkillOrigin::Captured, Conversion::NotYet),
                tried: Some(false),
                ..written
            },
        ),
    ]
}

// ---- 学习、对照、升级卡 ----

fn suggestion(at: usize) -> Suggestion {
    Suggestion {
        id: n(0x9801 + at),
        of: HOUSE,
        about: SuggestionAbout::Wording {
            words: text("摆渡船"),
        },
        offer: SuggestionOffer::KeepWording,
        rule: book_rules().swap_remove(1),
        from: SuggestionFrom::Learning,
        state: SuggestionState::Waiting,
        rejected: 4,
        accepted: 0,
        at: NOON,
    }
}

fn suggestions() -> Vec<Suggestion> {
    let mut all = each(&SuggestionState::ALL, |at, state| Suggestion {
        state,
        ..suggestion(at)
    });
    all.extend(each(&SuggestionFrom::ALL, |at, from| Suggestion {
        from,
        of: in_series(),
        ..suggestion(10 + at)
    }));
    all.push(Suggestion {
        about: SuggestionAbout::Rule {
            rule: n(0x8001),
            text: text("渡船"),
        },
        ..suggestion(20)
    });
    all.push(Suggestion {
        about: SuggestionAbout::Category {
            category: FindingCategory::Punctuation,
        },
        offer: SuggestionOffer::StopChecking,
        ..suggestion(21)
    });
    all
}

fn habits() -> Vec<Habit> {
    each(&HabitState::ALL, |at, state| Habit {
        id: n(0x9881 + at),
        category: FindingCategory::Punctuation,
        text: text("对白里少用省略号。"),
        state,
        learned_from: 5,
        used: 9,
        overturned: if state == HabitState::Stopped { 6 } else { 1 },
        edited: at == 0,
        at: NOON,
    })
}

fn learned_from() -> Vec<LearnedFrom> {
    let mut all = each(&FeedbackKind::ALL, |_, what| LearnedFrom {
        what,
        book: n(7),
        book_title: some("渡口"),
        manuscript: Some(n(2)),
        chapter: Some(n(19)),
        mark: Some(n(21)),
        quote: some("摆渡船"),
        reason: some("这是方言，要留着。"),
        at: NOON,
    });
    // 书已经删了，只剩下这一行。
    all.push(LearnedFrom {
        book_title: None,
        manuscript: None,
        chapter: None,
        mark: None,
        quote: None,
        reason: None,
        ..all[0].clone()
    });
    all
}

fn usage_totals(output: Option<u64>) -> Vec<UsageTotal> {
    vec![UsageTotal {
        kind: UsageKind::Output,
        sum: output,
        unreported: u32::from(output.is_none()),
    }]
}

fn comparison(which: Compared) -> Comparison {
    Comparison {
        id: n(0x9901),
        title: text("全面审阅"),
        book: n(7),
        tasks: vec![n(0x4507), n(0x4508)],
        rows: each(&Compared::ALL, |at, result| ComparedRow {
            what: ["错别字查到几处", "标点查到几处", "人名前后不一"][at].into(),
            result,
            places: 40,
            only_now: 3,
            only_new: 9,
        }),
        overall: which,
        tried: 2,
        looks: 1,
        now_used: usage_totals(Some(18_000)),
        new_used: usage_totals(None),
        at: NOON,
    }
}

fn cards() -> Vec<UpgradeCard> {
    each(&CardState::ALL, |at, state| UpgradeCard {
        id: n(0x9981 + at),
        title: text("全面审阅"),
        changes: texts(&["查标点的说明改短了。"]),
        gains: texts(&["四十处里多查到六处。"]),
        risks: texts(&["对白里的省略号可能多提几条。"]),
        grants: ExtraGrant::ALL.to_vec(),
        comparison: n(0x9901),
        state,
        seen_epoch: 3,
        expires_at: NOON + 7 * DAY,
        at: NOON,
    })
}

fn releases() -> Vec<Release> {
    let release = |epoch, from: Option<&str>, to: Option<&str>| Release {
        purpose: text("review"),
        title: text("全面审阅"),
        epoch,
        from: from.map(Into::into),
        to: to.map(Into::into),
        reason: text("编辑批准了升级卡。"),
        current: epoch == 3,
        at: NOON,
    };
    vec![
        release(3, None, Some("第二版")),
        release(2, Some("随软件带的"), None),
    ]
}

// ---- 书系 ----

fn volume(at: usize, standing: VolumeStanding) -> Volume {
    let text_there = standing != VolumeStanding::NoText;
    Volume {
        book: n(0x101 + at),
        manuscript: text_there.then(|| n(0x201 + at)),
        title: format!("渡口·第{}卷", at + 1),
        number: (at != 4).then(|| count(at) + 1),
        published: standing == VolumeStanding::Settled,
        standing,
    }
}

fn series_detail() -> SeriesDetail {
    SeriesDetail {
        id: n(0x9001),
        name: text("渡口三部曲"),
        note: None,
        volumes: each(&VolumeStanding::ALL, volume),
        conflicts: 2,
        suggestions: 1,
        changes: [true, false]
            .map(|joined| MemberChanged {
                title: text("渡口·第二卷"),
                joined,
                at: NOON,
            })
            .to_vec(),
    }
}

fn volume_quote(at: usize, quote: Option<&str>) -> VolumeQuote {
    VolumeQuote {
        book: n(0x101 + at),
        manuscript: n(0x201 + at),
        title: format!("渡口·第{}卷", at + 1),
        chapter: Some(n(19)),
        chapter_title: some("第一章"),
        at: quote.map(|one| seen(one).at),
        quote: quote.map(Into::into),
        settled: at == 0,
    }
}

fn series_conflicts() -> Vec<SeriesConflict> {
    let conflict = |at: usize| SeriesConflict {
        conflict: format!("c-{at}"),
        about: text("周渡的年纪"),
        sides: vec![
            volume_quote(0, Some("那年他十九")),
            volume_quote(1, Some("二十三岁的周渡")),
        ],
        verdict: None,
        reason: None,
        settled: None,
        mark: None,
        task: None,
        at: NOON,
    };
    let mut all = vec![conflict(0)];
    all.extend(each(&SeriesVerdict::ALL, |at, verdict| SeriesConflict {
        verdict: Some(verdict),
        reason: some("两处说的都是同一年冬天。"),
        mark: Some(n(21)),
        task: Some(n(0x4509)),
        sides: if verdict == SeriesVerdict::CannotCheck {
            vec![
                volume_quote(0, None),
                volume_quote(1, Some("二十三岁的周渡")),
            ]
        } else {
            conflict(at).sides
        },
        ..conflict(at + 1)
    }));
    all.extend(each(&SeriesSettled::ALL, |at, settled| SeriesConflict {
        verdict: Some(SeriesVerdict::Contradiction),
        settled: Some(settled),
        ..conflict(at + 10)
    }));
    all
}

// ---- 返稿 ----

fn grade_counts() -> Vec<GradeCount> {
    each(&ChapterGrade::ALL, |at, grade| GradeCount {
        grade,
        chapters: count(at) + 1,
    })
}

fn returned_preview() -> ReturnedPreview {
    ReturnedPreview {
        import: n(0x9a01),
        file_name: text("渡口-作者改.docx"),
        against: 2,
        becomes: 3,
        grades: grade_counts(),
        numbering: texts(&["有两个“第七章”。"]),
        unplaced: 4,
        notes: 12,
        unmatched: 3,
        premises: 2,
        history: 41,
    }
}

fn returned_chapters() -> Vec<ReturnedChapter> {
    each(&ChapterGrade::ALL, |at, grade| {
        let gone = grade == ChapterGrade::Removed;
        let fresh = grade == ChapterGrade::Added;
        ReturnedChapter {
            place: (!gone).then(|| count(at)),
            title: format!("第{}章", at + 1),
            before: (!fresh).then(|| n(19 + at)),
            before_title: (!fresh).then(|| format!("第{}章", at + 1)),
            grade,
            changed_characters: count(at) * 120,
        }
    })
}

fn returned_note(at: usize) -> ReturnedNote {
    ReturnedNote {
        id: n(0x9a11 + at),
        kind: ReturnedNoteKind::Comment,
        author: some("样例作者"),
        text: text("这里我想留着，是当地的说法。"),
        quote: some("摆渡船"),
        at: Some(seen("摆渡船").at),
        mark: None,
        matched_by: None,
        said: AuthorSaid::Silent,
        fate: None,
    }
}

fn returned_notes() -> Vec<ReturnedNote> {
    let mut all = each(&ReturnedNoteKind::ALL, |at, kind| ReturnedNote {
        kind,
        ..returned_note(at)
    });
    all.extend(each(&MatchedBy::ALL, |at, by| ReturnedNote {
        mark: Some(n(21)),
        matched_by: Some(by),
        said: AuthorSaid::ALL[at % AuthorSaid::ALL.len()],
        ..returned_note(10 + at)
    }));
    all.extend(each(&NoteFate::ALL, |at, fate| ReturnedNote {
        fate: Some(fate),
        ..returned_note(20 + at)
    }));
    all
}

fn returned_result() -> ReturnedResult {
    ReturnedResult {
        round: n(26),
        number: 3,
        grades: grade_counts(),
        minor: 18,
        updated: 5,
        reread: 2,
        kept: 17,
        whole: Standing::Update,
        whole_now: WholeBook::Read,
        documents: each(&Standing::ALL, |at, tier| TieredDocument {
            document: n(40 + at),
            title: text("内部审稿报告"),
            tier,
        }),
        unplaced: 4,
        unmatched: 3,
        agreements: 1,
        at: NOON,
    }
}

fn agreements() -> Vec<Agreement> {
    each(&AgreementState::ALL, |at, state| Agreement {
        entry: AgreementEntry {
            id: n(0x9a81 + at),
            text: text("“摆渡船”是当地的说法，全书保留。"),
            state,
            marks: vec![n(21)],
            outline: (at == 0).then(|| OutlineEntry {
                document: n(40),
                entry: text("e-2"),
            }),
        },
        basis_changed: at == 1,
        seen: (at != 2).then(|| seen("摆渡船")),
        at: NOON,
    })
}

// ---- 联网核查和搜索服务 ----

fn claim(at: usize) -> Claim {
    Claim {
        claim: format!("k-{at}"),
        text: text("渡口到县城三十里。"),
        score: 84,
        why: some("是具体的距离，读者查得到。"),
        seen: vec![seen("三十里")],
        standing: ClaimStanding::Unchecked,
        verdict: None,
        undecided: None,
        path: None,
        checked_at: None,
        valid_until: None,
        reused_from: None,
        decision: None,
        mark: None,
    }
}

/// 查过的一条。
fn checked(at: usize, verdict: ClaimVerdict) -> Claim {
    Claim {
        standing: ClaimStanding::Settled,
        verdict: Some(verdict),
        path: Some(SearchPath::Service),
        checked_at: Some(NOON),
        valid_until: Some(NOON + 90 * DAY),
        ..claim(at)
    }
}

fn claims() -> Vec<Claim> {
    let mut all = each(&ClaimStanding::ALL, |at, standing| {
        // 没查过、不知道结果的，没有结论。
        let known = !matches!(standing, ClaimStanding::Unchecked | ClaimStanding::Unknown);
        let one = if known {
            checked(at, ClaimVerdict::Confirmed)
        } else {
            claim(at)
        };
        Claim { standing, ..one }
    });
    all.extend(each(&ClaimVerdict::ALL, |at, verdict| Claim {
        path: Some(SearchPath::ALL[at]),
        mark: (verdict == ClaimVerdict::Wrong).then(|| n(21)),
        undecided: (verdict == ClaimVerdict::Undecided).then_some(UndecidedWhy::Conflict),
        ..checked(10 + at, verdict)
    }));
    all.extend(each(&UndecidedWhy::ALL, |at, why| Claim {
        undecided: Some(why),
        ..checked(20 + at, ClaimVerdict::Undecided)
    }));
    all.extend(each(&ClaimDecision::ALL, |at, decision| Claim {
        decision: Some(decision),
        ..checked(30 + at, ClaimVerdict::Wrong)
    }));
    all.push(Claim {
        reused_from: Some(ReusedClaim {
            book: n(0x101),
            title: text("渡口·第一卷"),
        }),
        ..checked(40, ClaimVerdict::Confirmed)
    });
    all
}

fn claim_detail() -> ClaimDetail {
    let evidence = |tier, stance| Evidence {
        address: some("https://example.com/gazetteer"),
        title: text("县志·交通"),
        publisher: some("样例县志办"),
        tier,
        stance,
        excerpt: (stance != EvidenceStance::LinkOnly).then(|| text("渡口距县城十三里。")),
        voided: false,
        gone: false,
        material: None,
        fetched_at: NOON,
    };
    let mut all = each(&EvidenceStance::ALL, |at, stance| {
        evidence(SourceTier::ALL[at], stance)
    });
    all.push(Evidence {
        voided: true,
        gone: true,
        ..evidence(SourceTier::B, EvidenceStance::Refutes)
    });
    all.push(Evidence {
        address: None,
        material: Some(n(0x9501)),
        ..evidence(SourceTier::A, EvidenceStance::Refutes)
    });
    let one_try = |path, blocked, service: Option<&str>| SearchTry {
        query: text("渡口 县城 距离 县志"),
        path,
        service: service.map(Into::into),
        blocked,
        found: blocked.is_none().then_some(8),
        at: NOON,
    };
    let mut tries = vec![
        one_try(SearchPath::Library, None, None),
        one_try(SearchPath::Service, None, Some("样例搜索")),
    ];
    tries.extend(each(&QueryBlocked::ALL, |_, why| {
        one_try(SearchPath::Service, Some(why), None)
    }));
    ClaimDetail {
        claim: Claim {
            mark: Some(n(21)),
            ..checked(11, ClaimVerdict::Wrong)
        },
        evidence: all,
        tries,
    }
}

fn claim_counts() -> Vec<(&'static str, ClaimCounts)> {
    let some = ClaimCounts {
        claims: 36,
        confirmed: 12,
        wrong: 3,
        undecided: 4,
        unchecked: 16,
        unknown: 1,
        recheck: 2,
        picks: each(&Necessity::ALL, |at, necessity| NecessityCount {
            necessity,
            claims: [0, 9, 14, 16][at],
        }),
        suggested: Necessity::High,
        path: Some(SearchPath::Service),
    };
    let none = ClaimCounts {
        claims: 0,
        confirmed: 0,
        wrong: 0,
        undecided: 0,
        unchecked: 0,
        unknown: 0,
        recheck: 0,
        picks: each(&Necessity::ALL, |_, necessity| NecessityCount {
            necessity,
            claims: 0,
        }),
        suggested: Necessity::Off,
        path: None,
    };
    vec![("some", some), ("none", none)]
}

fn search_settings() -> Vec<(&'static str, SearchSettings)> {
    let offered = vec![OfferedSearch {
        id: text("sample-search"),
        name: text("样例搜索"),
        terms: some("https://example.com/terms"),
        note: some("按次计费。"),
    }];
    let lines = NecessityLines {
        high: 80,
        medium: 60,
    };
    let service = |number, name: &str| SearchService {
        id: n(number),
        name: name.into(),
        provider: text("sample-search"),
        address: None,
        enabled: true,
    };
    vec![
        (
            "nothing_set_up",
            SearchSettings {
                services: vec![],
                offered: offered.clone(),
                default: None,
                backups: vec![],
                lines,
            },
        ),
        (
            "with_a_backup",
            SearchSettings {
                services: vec![service(0x82, "社里的"), service(0x83, "备用的")],
                offered,
                default: Some(n(0x82)),
                backups: vec![n(0x83)],
                lines,
            },
        ),
    ]
}

// ---- 官方客户端、额度、后台整理 ----

fn client(client: ClientName, title: &str) -> ClientNow {
    let steps = |state| {
        each(&ClientStep::ALL, |at, step| ClientStepNow {
            step,
            state: if at < 2 {
                ClientStepState::Passed
            } else {
                state
            },
            says: (state == ClientStepState::Failed && at == 3)
                .then(|| text("试用没有成，重新登录以后再试一次。")),
        })
    };
    let login = |slot, state, account: Option<usize>| ClientLogin {
        account: account.map(n),
        slot,
        name: account.map(|_| text("自己的订阅")),
        identity: account.map(|_| text("z***@example.com")),
        steps: steps(state),
    };
    let found = client != ClientName::Agy;
    ClientNow {
        client,
        title: title.into(),
        version: found.then(|| text("2.1.0")),
        install_location: found.then(|| text("应用程序目录")),
        installed_by: found.then_some(InstalledBy::Official),
        newest: found.then(|| text("2.2.0")),
        logins: match client {
            ClientName::Claude => vec![
                login(LoginSlot::Own, ClientStepState::Passed, Some(80)),
                login(LoginSlot::Ai7, ClientStepState::Doing, None),
            ],
            ClientName::Codex => vec![login(LoginSlot::Own, ClientStepState::Failed, Some(84))],
            ClientName::Agy => vec![login(LoginSlot::Own, ClientStepState::NotYet, None)],
        },
        tools_off: client == ClientName::Claude,
        busy: u32::from(client == ClientName::Claude),
        note: (client == ClientName::Agy).then(|| text("看不到剩多少额度。")),
    }
}

fn clients() -> OfficialClients {
    let titles = ["Claude 订阅", "ChatGPT 订阅", "Gemini 订阅"];
    let mut all = each(&ClientName::ALL, |at, name| client(name, titles[at]));
    all.extend(each(&InstalledBy::ALL, |_, by| ClientNow {
        installed_by: Some(by),
        ..client(ClientName::Codex, titles[1])
    }));
    OfficialClients { clients: all }
}

fn client_plan(action: PlanAction, can_run: bool) -> ClientPlan {
    ClientPlan {
        client: ClientName::Claude,
        action,
        plan: text("p-1"),
        from: text("从官方网站下载"),
        command: text("winget install --id Example.Client --exact"),
        to_version: some("2.2.0"),
        install_location: some("应用程序目录"),
        untested: action == PlanAction::Upgrade,
        channel_lags: action == PlanAction::Upgrade,
        switch_command: (action == PlanAction::Upgrade)
            .then(|| text("example-client channel stable")),
        can_run,
        by_hand: (!can_run).then(|| text("在终端里自己运行上面那一行。")),
    }
}

fn account_quota(at: usize, state: QuotaState) -> AccountQuota {
    let known = state == QuotaState::Known;
    AccountQuota {
        account: n(8 + at),
        state,
        windows: if known {
            each(&QuotaWindow::ALL, |at, window| QuotaLeft {
                window,
                used_percent: (at != 4).then(|| text("42.5")),
                resets_at: (at != 3).then_some(NOON + DAY),
            })
        } else {
            vec![]
        },
        balance: if known { texts(&["12.50 元"]) } else { vec![] },
        why: (state == QuotaState::Failed).then_some(ConnectionProblem::Network),
        at: (state != QuotaState::NotOffered).then_some(NOON),
    }
}

fn pools() -> RotationPools {
    RotationPools {
        pools: vec![PoolNow {
            pool: RotationPool {
                id: text("pool-1"),
                on: true,
                accounts: vec![n(8), n(85), n(86)],
            },
            unknown: vec![n(86)],
            cooling: vec![CoolingAccount {
                account: n(85),
                until: NOON + 3_600,
            }],
        }],
    }
}

fn upkeep(on: bool) -> Upkeep {
    let run = |why| UpkeepRun {
        book: n(7),
        title: text("渡口"),
        chapters: 2,
        why,
        at: NOON,
    };
    Upkeep {
        parts: each(&UpkeepKind::ALL, |_, what| UpkeepPart {
            what,
            on,
            recent: if on {
                vec![run(None), run(Some(GapWhy::ServiceDown {}))]
            } else {
                vec![]
            },
            waiting: if on { 3 } else { 0 },
            used: usage_totals(on.then_some(1_200)),
        }),
    }
}

// ---- 开发者模式 ----

fn archive_lines() -> Vec<ArchiveLine> {
    each(&ArchivePart::ALL, |at, _| ArchiveLine {
        chapter: (at != 6).then(|| n(19)),
        title: text("周渡"),
        fields: vec![ArchiveField {
            name: text("年纪"),
            value: text("十九"),
        }],
        seen: vec![seen("那年他十九")],
        stale: at == 1,
    })
}

fn local_candidates() -> Vec<LocalCandidate> {
    let candidate = |recheck: Option<Recheck>| LocalCandidate {
        check: text("易混词"),
        category: FindingCategory::Typo,
        seen: seen("船要绕到对岸才能靠"),
        fix: some("船要绕到对岸才能靠岸"),
        recheck,
        reason: recheck.map(|_| text("照上下文看是通的。")),
        finding: recheck.map(|_| n(0x7001)),
    };
    let mut all = vec![candidate(None)];
    all.extend(each(&Recheck::ALL, |_, one| candidate(Some(one))));
    all
}

fn sample_review(done: bool) -> SampleReview {
    let of = |number: u32| if done { number } else { 0 };
    SampleReview {
        task: done.then(|| n(0x4506)),
        sampled: of(30),
        agreed: of(26),
        disagreed: of(3),
        unsure: of(1),
        differences: if done {
            vec![SampleDifference {
                finding: n(0x7001),
                seen: Some(seen("三十里")),
                says: text("前后写的是同一段路，不算错。"),
            }]
        } else {
            vec![]
        },
        at: done.then_some(NOON),
    }
}

// ---- 工作区 ----

fn conversation(at: usize) -> Conversation {
    Conversation {
        id: n(0x9b01 + at),
        title: text("第七章的年份"),
        archived: at == 2,
        running: (at == 0).then(|| n(0x4507)),
        proposals: 2,
        questions: 1,
        changed_at: NOON,
    }
}

/// 说的话、每一种步骤、每一种交出来的东西。
fn turns() -> Vec<Turn> {
    let turn = |at: usize, by, body| Turn {
        id: n(0x9b11 + at),
        by,
        task: (by == Speaker::Ai7).then(|| n(0x4507)),
        body,
        at: NOON + i64::from(count(at)),
    };
    let ai7 = Speaker::Ai7;
    let mut all = vec![turn(
        0,
        Speaker::Editor,
        TurnBody::Said {
            text: text("第七章的年份对不对？"),
        },
    )];
    all.extend(each(&StepTool::ALL, |at, tool| {
        let says = [
            "读了第七章。",
            "在稿件里找“民国”，找到 6 处。",
            "在资料库里找到 2 段。",
            "联网查了 1 次。",
            "派了一次专项检查。",
            "写成一份文档。",
            "存了一个工作文件。",
            "提了 2 条修改建议。",
        ][at];
        turn(
            1 + at,
            ai7,
            TurnBody::Step {
                tool,
                says: says.into(),
                task: (tool == StepTool::Dispatch).then(|| n(0x4004)),
                why: (tool == StepTool::SearchWeb).then_some(GapWhy::ForeignText {}),
            },
        )
    }));
    all.extend(
        [
            TurnBody::Said {
                text: text("第七章写的是民国八年，和第二章差了一年。"),
            },
            TurnBody::Document {
                document: n(43),
                version: 1,
                title: text("新闻稿"),
            },
            TurnBody::Findings {
                task: n(0x4004),
                found: 3,
            },
            TurnBody::Proposals {
                batch: n(0x9b30),
                count: 2,
            },
            TurnBody::Questions {
                questions: vec![
                    WebQuestion {
                        text: text("民国八年的渡船收多少钱？"),
                        allowed: None,
                    },
                    WebQuestion {
                        text: text("县城的码头是哪一年修的？"),
                        allowed: Some(false),
                    },
                ],
            },
            TurnBody::ConfirmOrders {
                orders: vec![OrderKey(text("compare-7"))],
                summary: text("核对第二章和第七章的年份。"),
                sending: vec![SentContent {
                    kind: ContentKind::Manuscript,
                    characters: 240,
                }],
                routes: tiers(),
                others: vec![route("sample-other")],
                confirmed: false,
            },
            TurnBody::Stopped {
                why: Some(GapWhy::NoProgress {}),
            },
            TurnBody::Stopped { why: None },
        ]
        .into_iter()
        .enumerate()
        .map(|(at, body)| turn(20 + at, ai7, body)),
    );
    all
}

fn work_file() -> WorkFile {
    WorkFile {
        conversation: n(0x9b01),
        path: text("年份对照.md"),
        characters: 320,
        foreign: true,
        at: NOON,
    }
}

fn proposals() -> Vec<Proposal> {
    let mut all = each(&ProposalFate::ALL, |at, fate| Proposal {
        id: n(0x9b81 + at),
        batch: n(0x9b30),
        seen: seen("三十里"),
        becomes: some("十三里"),
        reason: text("第二章写的是十三里。"),
        basis: some("第二章：“渡口到县城十三里”"),
        finding: None,
        fate,
        mark: (fate == ProposalFate::Agreed).then(|| n(21)),
    });
    // 只提意见、没有依据的。
    all.push(Proposal {
        becomes: None,
        basis: None,
        ..all[0].clone()
    });
    all
}

fn corrections() -> Vec<ArchiveCorrection> {
    use ai7_protocol::position::MentionKey;
    let first = MentionKey {
        chapter: n(10),
        number: 1,
    };
    let second = MentionKey {
        chapter: n(11),
        number: 2,
    };
    [
        (
            ArchiveDecision::SamePerson { first, second },
            "船主和老周是同一个人。",
        ),
        (
            ArchiveDecision::DifferentPeople { first, second },
            "同姓的两个人。",
        ),
        (ArchiveDecision::ReasonOnly {}, "这里说的是回忆。"),
    ]
    .into_iter()
    .enumerate()
    .map(|(at, (recorded, reason))| ArchiveCorrection {
        receipt: CorrectionReceipt {
            id: n(0x9c01 + at),
            recorded,
            can_undo: at != 1,
        },
        source: CorrectionSource {
            mark: Some(n(31)),
            finding: Some(n(32)),
            conflict: some("ferry"),
        },
        reason: text(reason),
        at: NOON - i64::from(count(at)),
        undone: at == 1,
    })
    .collect()
}

#[test]
fn a_correction_names_two_mentions_without_their_archive_entries() {
    use ai7_protocol::ids::ChapterId;
    use serde_json::json;

    let mut value = serde_json::to_value(&corrections()[0].receipt.recorded).unwrap();
    assert_eq!(
        value,
        json!({
            "kind": "same_person",
            "first": { "chapter": n::<ChapterId>(10), "number": 1 },
            "second": { "chapter": n::<ChapterId>(11), "number": 2 }
        })
    );
    value["first"]["summary"] = json!("仅供模型使用的档案内容");
    assert!(serde_json::from_value::<ArchiveDecision>(value).is_err());
}

/// 读操作的样例应答：哪一份，和它的内容。名字不和第三阶段的重。
pub fn read_replies() -> Vec<(&'static str, ReadData)> {
    use ReadData as R;
    let nothing: BookId = n(7);
    let mut all = vec![
        ("every_kind", R::ArchiveCorrections(page(corrections()))),
        ("empty", R::ArchiveCorrections(page(vec![]))),
        ("fourth_stage", R::Tasks(page(new_kinds()))),
        ("fourth_stage", R::Task(Box::new(new_products()))),
        ("fourth_stage", R::Documents(page(new_documents()))),
        ("outline", R::Document(Box::new(outline()))),
        ("every_kind", R::DocumentKinds(kinds())),
        ("every_standing", R::Entries(page(entries()))),
        ("empty", R::Entries(page(vec![]))),
        (
            "some",
            R::EvaluationVersions(page(vec![EvaluationVersion {
                number: 1,
                items: evaluation_items(),
                at: NOON,
            }])),
        ),
        (
            "every_kind",
            R::Outcomes(BookOutcomes {
                outcomes: outcomes(),
                saved_at: Some(NOON),
            }),
        ),
        (
            "none",
            R::Outcomes(BookOutcomes {
                outcomes: vec![],
                saved_at: None,
            }),
        ),
        ("some", R::Calibration(page(vec![calibration()]))),
        ("empty", R::Calibration(page(vec![]))),
        ("some", R::Deliveries(page(vec![package(2), package(1)]))),
        ("empty", R::Deliveries(page(vec![]))),
        ("some", R::Delivery(delivery())),
        ("every_kind", R::Maintenance(page(maintenance()))),
        ("empty", R::Maintenance(page(vec![]))),
        ("every_origin", R::LayerRules(page(layer_rules()))),
        ("empty", R::LayerRules(page(vec![]))),
        (
            "some",
            R::RuleVersions(page(vec![RuleVersion {
                number: 2,
                rule: book_rules().swap_remove(2),
                from: RuleOrigin::Editor,
                at: NOON,
            }])),
        ),
        (
            "some",
            R::RuleClashes(page(vec![RuleClash {
                one: book_rules().swap_remove(1),
                other: book_rules().swap_remove(2),
                word: text("摆渡船"),
            }])),
        ),
        ("empty", R::RuleClashes(page(vec![]))),
        (
            "some",
            R::Norms(page(vec![
                norm(0, HOUSE),
                norm(1, in_series()),
                Norm {
                    not_read: not_read(),
                    ..norm(2, HOUSE)
                },
            ])),
        ),
        ("empty", R::Norms(page(vec![]))),
        ("every_doubt", R::Clauses(page(clauses()))),
        (
            "some",
            R::WordLists(vec![
                word_list(0, "易混词", true),
                word_list(1, "本社用字", false),
                word_list(2, "社里的字表", false),
            ]),
        ),
        (
            "some",
            R::WordEntries(more(vec![
                word_entry("渡船", "摆渡船"),
                WordEntry {
                    condition: some("说的是码头的时候"),
                    ask: true,
                    ..word_entry("渡口", "渡头")
                },
            ])),
        ),
        ("empty", R::WordEntries(page(vec![]))),
        ("unsure", R::WordDraft(word_draft())),
        ("every_kind", R::Materials(page(materials()))),
        ("empty", R::Materials(page(vec![]))),
        ("translated", R::MaterialText(page(material_text()))),
        (
            "some",
            R::FindMaterials(page(
                [false, true]
                    .map(|in_translation| MaterialHit {
                        material: n(0x9501),
                        of: HOUSE,
                        title: text("县志·渡口篇"),
                        place: 3,
                        located: some("第 12 页"),
                        text: text("渡口距县城十三里。"),
                        ocr_pages: vec![12],
                        in_translation,
                    })
                    .to_vec(),
            )),
        ),
        ("nothing", R::FindMaterials(page(vec![]))),
        (
            "some",
            R::MaterialUses(page(vec![
                MaterialCited {
                    book: nothing,
                    book_title: text("渡口"),
                    document: Some(n(40)),
                    title: text("内部审稿报告"),
                },
                MaterialCited {
                    book: nothing,
                    book_title: text("渡口"),
                    document: None,
                    title: text("联网核查"),
                },
            ])),
        ),
        ("nothing", R::MaterialUses(page(vec![]))),
        (
            "some",
            R::Examples(page(vec![example(0), example(1), example(2)])),
        ),
        ("empty", R::Examples(page(vec![]))),
        (
            "some",
            R::Example(ExampleDetail {
                example: example(0),
                body: DocumentBody {
                    sections: vec![Section {
                        key: text("body"),
                        title: None,
                        set_by: SetBy::Editor,
                        blocks: vec![Block::Paragraph {
                            text: text("河还是那条河，船换了三代。"),
                        }],
                        entry: None,
                    }],
                },
            }),
        ),
        (
            "every_origin",
            R::Skills(page(each(&SkillOrigin::ALL, skill))),
        ),
        (
            "some",
            R::Skill(SkillDetail {
                skill: skill(1, SkillOrigin::Imported),
                version: skill_version(3, SkillOrigin::Imported),
                text: text("# 图书馆荐购函\n\n写给图书馆采编的人，三段以内。"),
            }),
        ),
        (
            "some",
            R::SkillVersions(page(vec![
                skill_version(2, SkillOrigin::Written),
                skill_version(1, SkillOrigin::Imported),
            ])),
        ),
        (
            "in_use",
            R::SkillImpact(SkillImpact {
                uses: skill(1, SkillOrigin::Written).uses,
                schemes: vec![SchemeName {
                    id: n(61),
                    name: text("旧籍整理"),
                }],
            }),
        ),
        (
            "nothing",
            R::SkillImpact(SkillImpact {
                uses: vec![],
                schemes: vec![],
            }),
        ),
        (
            "every_result",
            R::SkillDrafts(page(each(&Conversion::ALL, |at, conversion| {
                draft_summary(at, SkillOrigin::Converted, conversion)
            }))),
        ),
        ("empty", R::SkillDrafts(page(vec![]))),
        (
            "every_trouble",
            R::SchemeIssues(SchemeIssues {
                issues: scheme_issues(),
            }),
        ),
        ("none", R::SchemeIssues(SchemeIssues { issues: vec![] })),
        (
            "on",
            R::Learning(LearningNow {
                on: true,
                excluded: vec![ExcludedBook {
                    book: n(0x103),
                    title: text("内部资料汇编"),
                }],
                waiting: each(&RuleLayer::ALL, |at, layer| LayerCount {
                    layer,
                    count: count(at),
                }),
            }),
        ),
        (
            "off",
            R::Learning(LearningNow {
                on: false,
                excluded: vec![],
                waiting: vec![],
            }),
        ),
        ("every_state", R::Suggestions(page(suggestions()))),
        ("empty", R::Suggestions(page(vec![]))),
        ("every_kind", R::LearnedFrom(page(learned_from()))),
        ("every_state", R::Habits(page(habits()))),
        ("empty", R::Habits(page(vec![]))),
        ("some", R::Influences(habits()[..1].to_vec())),
        ("none", R::Influences(vec![])),
        (
            "some",
            R::Candidates(
                [None, Some(n(0x9901))]
                    .map(|compared| Candidate {
                        purpose: text("review"),
                        title: text("全面审阅"),
                        bundle: text("b-2"),
                        changes: texts(&["查标点的说明改短了。"]),
                        compared,
                        at: NOON,
                    })
                    .to_vec(),
            ),
        ),
        ("none", R::Candidates(vec![])),
        ("better", R::Comparison(comparison(Compared::Better))),
        (
            "no_difference",
            R::Comparison(comparison(Compared::NoDifference)),
        ),
        ("every_state", R::Cards(page(cards()))),
        ("empty", R::Cards(page(vec![]))),
        ("some", R::Releases(page(releases()))),
        (
            "some",
            R::RollBackImpact(RollBackImpact {
                epoch: 3,
                running: 1,
                books: 2,
                places: 40,
                to: some("随软件带的"),
            }),
        ),
        (
            "nothing_before",
            R::RollBackImpact(RollBackImpact {
                epoch: 1,
                running: 0,
                books: 0,
                places: 0,
                to: None,
            }),
        ),
        ("every_standing", R::OneSeries(series_detail())),
        (
            "some",
            R::SeriesImpact(SeriesImpact {
                rules: 6,
                materials: 2,
                entries: 48,
                books: 3,
            }),
        ),
        (
            "every_verdict",
            R::SeriesConflicts(page(series_conflicts())),
        ),
        ("empty", R::SeriesConflicts(page(vec![]))),
        (
            "every_kind",
            R::ReuseGrants(each(&Reusable::ALL, |_, what| ReuseGrant {
                from: n(0x101),
                from_title: text("渡口·第一卷"),
                to: n(0x102),
                to_title: text("渡口·第二卷"),
                what,
                at: NOON,
            })),
        ),
        ("none", R::ReuseGrants(vec![])),
        (
            "some",
            R::Corrections(page(vec![Correction {
                id: n(0x9081),
                place: volume_quote(0, Some("三十里")),
                was: text("三十里"),
                becomes: text("十三里"),
                reason: some("县志写的是十三里。"),
                affected: vec![AffectedVolume {
                    book: n(0x102),
                    title: text("渡口·第二卷"),
                    places: 2,
                }],
                at: NOON,
            }])),
        ),
        ("empty", R::Corrections(page(vec![]))),
        (
            "every_grade",
            R::ReturnedChapters(page(returned_chapters())),
        ),
        (
            "some",
            R::ReturnedUnplaced(page(
                [vec![], texts(&["摆渡的船", "那条摆渡船"])]
                    .map(|maybe| ReturnedUnplaced {
                        mark: n(21),
                        quote: text("摆渡船"),
                        body: some("和前面的写法不一样。"),
                        maybe,
                    })
                    .to_vec(),
            )),
        ),
        ("empty", R::ReturnedUnplaced(page(vec![]))),
        ("every_kind", R::ReturnedNotes(page(returned_notes()))),
        ("empty", R::ReturnedNotes(page(vec![]))),
        ("every_tier", R::ReturnedResult(returned_result())),
        (
            "some",
            R::Premises(page(
                [Some(seen("十三里")), None]
                    .map(|now| PremiseChanged {
                        mark: n(21),
                        reason: some("作者说是当地的说法。"),
                        then: text("三十里"),
                        now,
                    })
                    .to_vec(),
            )),
        ),
        ("empty", R::Premises(page(vec![]))),
        ("every_state", R::Agreements(page(agreements()))),
        ("empty", R::Agreements(page(vec![]))),
        ("every_standing", R::Claims(page(claims()))),
        ("empty", R::Claims(page(vec![]))),
        ("wrong", R::Claim(claim_detail())),
        ("every_state", R::Clients(clients())),
        (
            "install",
            R::ClientPlan(client_plan(PlanAction::Install, true)),
        ),
        (
            "upgrade_by_hand",
            R::ClientPlan(client_plan(PlanAction::Upgrade, false)),
        ),
        (
            "every_state",
            R::Quotas(Quotas {
                accounts: each(&QuotaState::ALL, account_quota),
            }),
        ),
        ("some", R::Pools(pools())),
        ("none", R::Pools(RotationPools { pools: vec![] })),
        (
            "some",
            R::Addresses(AddressChecks {
                accounts: vec![Account {
                    id: n(81),
                    name: text("社里的中转"),
                    provider: text("sample-relay"),
                    address: some("https://relay.example.com/v1"),
                }],
            }),
        ),
        ("none", R::Addresses(AddressChecks { accounts: vec![] })),
        ("off", R::Upkeep(upkeep(false))),
        ("on", R::Upkeep(upkeep(true))),
        (
            "every_kind",
            R::Connectors(Connectors {
                connectors: each(&ConnectorKind::ALL, |at, kind| Connector {
                    kind,
                    name: ["样例服务商", "样例搜索"][at].into(),
                    receives: ["稿件里要看的那几段。", "只有检索词，没有稿件原文。"][at].into(),
                    enabled: at == 0,
                }),
            }),
        ),
        ("some", R::Archive(page(archive_lines()))),
        ("empty", R::Archive(page(vec![]))),
        ("some", R::LocalCandidates(page(local_candidates()))),
        ("empty", R::LocalCandidates(page(vec![]))),
        ("done", R::SampleReview(sample_review(true))),
        ("not_done", R::SampleReview(sample_review(false))),
        (
            "some",
            R::Conversations(page(vec![
                conversation(0),
                conversation(1),
                conversation(2),
            ])),
        ),
        ("empty", R::Conversations(page(vec![]))),
        ("every_kind", R::Turns(page(turns()))),
        ("empty", R::Turns(page(vec![]))),
        (
            "every_folder",
            R::Folders(each(&WorkFolder::ALL, |at, folder| FolderNow {
                folder,
                items: count(at) * 3,
                writable: at > 3,
            })),
        ),
        ("some", R::WorkFiles(page(vec![work_file()]))),
        ("empty", R::WorkFiles(page(vec![]))),
        (
            "some",
            R::WorkFile(WorkFileText {
                file: work_file(),
                text: text("第二章：民国七年\n第七章：民国八年\n"),
            }),
        ),
        ("every_fate", R::Proposals(page(proposals()))),
        ("empty", R::Proposals(page(vec![]))),
    ];
    all.extend(previews().into_iter().map(|(a, b)| (a, R::PreviewTask(b))));
    all.extend(
        evaluations()
            .into_iter()
            .map(|(a, b)| (a, R::Evaluations(b))),
    );
    all.extend(finals().into_iter().map(|(a, b)| (a, R::Finals(b))));
    all.extend(
        delivery_previews()
            .into_iter()
            .map(|(a, b)| (a, R::PreviewDelivery(b))),
    );
    all.extend(
        skill_drafts()
            .into_iter()
            .map(|(a, b)| (a, R::SkillDraft(Box::new(b)))),
    );
    all.extend(
        claim_counts()
            .into_iter()
            .map(|(a, b)| (a, R::ClaimCounts(b))),
    );
    all.extend(
        search_settings()
            .into_iter()
            .map(|(a, b)| (a, R::Search(b))),
    );
    all
}

/// 办事的样例应答。
pub fn act_replies() -> Vec<(&'static str, ActData)> {
    use ActData as A;
    let one = |result| SearchReport {
        sent: text("天气"),
        to: text("样例搜索"),
        result,
    };
    vec![
        (
            "same_person",
            A::CorrectArchive(corrections().remove(0).receipt),
        ),
        ("some", A::PrepareDelivery(package(2))),
        (
            "some",
            A::ExportFindings(ExportedFindings {
                written: 24,
                left_out: 2,
            }),
        ),
        ("some", A::OpenNorm(norm(0, HOUSE))),
        ("some", A::OpenWordFile(word_list(2, "社里的字表", false))),
        ("some", A::AddMaterial(material(0, MaterialKind::Word))),
        ("some", A::AddExample(example(2))),
        (
            "from_a_file",
            A::OpenSkill(OpenedSkill {
                draft: n(0x9702),
                asked: None,
                files: 3,
                skipped: 1,
                flagged: 2,
            }),
        ),
        (
            // 只把网址发给了那个网站。
            "from_an_address",
            A::OpenSkill(OpenedSkill {
                draft: n(0x9702),
                asked: some("example.com"),
                files: 3,
                skipped: 0,
                flagged: 0,
            }),
        ),
        ("some", A::OpenReturned(returned_preview())),
        (
            "nothing_changed",
            A::OpenReturned(ReturnedPreview {
                grades: vec![GradeCount {
                    grade: ChapterGrade::Same,
                    chapters: 24,
                }],
                numbering: vec![],
                unplaced: 0,
                notes: 0,
                unmatched: 0,
                premises: 0,
                ..returned_preview()
            }),
        ),
        ("some", A::AdjustReturned(returned_preview())),
        ("some", A::ConfirmReturned(returned_result())),
        ("every_state", A::DetectClients(clients())),
        (
            "some",
            A::SignInClient(client(ClientName::Claude, "Claude 订阅")),
        ),
        (
            "some",
            A::CheckClient(ClientTrial {
                sent: text("请只回一个“好”字。"),
                client: client(ClientName::Claude, "Claude 订阅"),
            }),
        ),
        (
            "some",
            A::InstallClient(client(ClientName::Claude, "Claude 订阅")),
        ),
        ("passed", A::TestSearch(one(ConnectionResult::Passed {}))),
        (
            "key_rejected",
            A::TestSearch(one(ConnectionResult::Failed {
                why: ConnectionProblem::KeyRejected,
            })),
        ),
        (
            "known",
            A::RefreshQuota(account_quota(0, QuotaState::Known)),
        ),
        (
            "failed",
            A::RefreshQuota(account_quota(0, QuotaState::Failed)),
        ),
        (
            "some",
            A::RefreshModels(FreshModels {
                models: vec![Model {
                    id: route("sample-large").model,
                    name: text("样例大模型"),
                    efforts: texts(&["high"]),
                    tool_loop: true,
                    web_search: false,
                    min_client_version: None,
                    upgrade_hint: None,
                    legacy: false,
                }],
                skipped: 1,
            }),
        ),
        (
            "some",
            A::WriteDiagnostics(WrittenDiagnostics {
                parts: DiagnosticPart::ALL.to_vec(),
                bytes: 48_000,
            }),
        ),
    ]
}
