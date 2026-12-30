//! 第四阶段的每一种操作各一条，和每一种失败。服务那边的 `tests/r4.rs` 也照它一条条问。

use ai7_protocol::{
    error::*,
    ids::{DocumentId, ManuscriptId, SeriesId, SkillDraftId},
    message::{Call, DataVersion},
    ops::{
        ActOp, ReadOp, WriteOp, clients::*, delivery::*, documents::*, evaluation::*, factcheck::*,
        findings::*, inspect::*, layers::*, learning::*, materials::*, norms::*, release::*,
        returned::*, review::*, rules::*, search::*, series::*, settings::*, skills::*, tasks::*,
        upkeep::*, words::*, workspace::*,
    },
    work::terms::*,
};

use crate::replies::{book_rules, n, seen, tiers};

/// 第四阶段才有的每一种失败。
pub fn failures() -> Vec<ErrorKind> {
    use ErrorKind as K;
    let (base, current) = (DataVersion(3), DataVersion(4));
    let mut all = vec![
        K::DeliveryRefused(DeliveryRefused::NoFinal),
        K::DeliveryRefused(DeliveryRefused::NothingChosen),
        K::DeliveryRefused(DeliveryRefused::Spoiler { places: 2 }),
        K::DeliveryRefused(DeliveryRefused::Changed),
        K::DeliveryRefused(DeliveryRefused::CheckFailed { places: 1 }),
        K::MaterialRefused(MaterialRefused::Scanned),
        K::MaterialRefused(MaterialRefused::Garbled),
        K::MaterialRefused(MaterialRefused::Damaged),
        K::MaterialRefused(MaterialRefused::Encrypted),
        K::MaterialRefused(MaterialRefused::TooLarge { limit_mb: 200 }),
        K::MaterialRefused(MaterialRefused::Unsupported),
        K::MaterialRefused(MaterialRefused::Empty),
        K::SkillRefused(SkillRefused::NotSeen { places: 3 }),
        K::SkillRefused(SkillRefused::BuiltIn),
        K::SkillRefused(SkillRefused::NameTaken),
        K::SkillRefused(SkillRefused::NotValid),
        K::SkillRefused(SkillRefused::NotText),
        K::SkillRefused(SkillRefused::TooLarge { limit_mb: 20 }),
        K::SkillRefused(SkillRefused::BadAddress),
        K::SkillRefused(SkillRefused::NotReached),
        K::SkillRefused(SkillRefused::NeedsAnswer),
        K::LearningRefused(LearningRefused::AlreadyDecided),
        K::LearningRefused(LearningRefused::Off),
        K::ReleaseRefused(ReleaseRefused::Expired),
        K::ReleaseRefused(ReleaseRefused::Moved { current: 4 }),
        K::ReleaseRefused(ReleaseRefused::NeedsGrant),
        K::ReleaseRefused(ReleaseRefused::NotCompared),
        K::ReleaseRefused(ReleaseRefused::NothingBefore),
        K::SeriesRefused(SeriesRefused::InAnother { series: n(0x9002) }),
        K::SeriesRefused(SeriesRefused::NotAMember),
        K::SeriesRefused(SeriesRefused::NoText),
        K::SeriesRefused(SeriesRefused::VolumeTaken),
        K::SeriesRefused(SeriesRefused::NotFinal),
        K::ReturnedRefused(ReturnedRefused::SameFile { round: n(26) }),
        K::ReturnedRefused(ReturnedRefused::HistoryNotConfirmed),
        K::ReturnedRefused(ReturnedRefused::NothingBefore),
        K::ClientRefused(ClientRefused::Busy { tasks: 1 }),
        K::ClientRefused(ClientRefused::NotInstalled),
        K::ClientRefused(ClientRefused::NotSignedIn),
        K::ClientRefused(ClientRefused::SignedInChanged),
        K::ClientRefused(ClientRefused::AlreadySigningIn),
        K::ClientRefused(ClientRefused::PlanChanged),
        K::ClientRefused(ClientRefused::ByHand),
        K::ClientRefused(ClientRefused::Failed),
        K::ClientRefused(ClientRefused::TooOld),
        K::InspectRefused(InspectRefused::DeveloperOff),
        K::TalkRefused(TalkRefused::Running { task: n(0x4507) }),
        K::TalkRefused(TalkRefused::Archived),
        K::TalkRefused(TalkRefused::AlreadySettled),
        K::TalkRefused(TalkRefused::SourceChanged),
        K::TaskRefused(TaskRefused::NoArchive),
        K::TaskRefused(TaskRefused::NoSearch),
        K::TaskRefused(TaskRefused::ChooseSkills {
            skills: vec!["dialogue-check".into()],
        }),
        K::TaskRefused(TaskRefused::AddressUnconfirmed { account: n(81) }),
        K::TaskRefused(TaskRefused::ToolsNotProvenOff),
        K::TaskRefused(TaskRefused::ServiceOnly),
        K::DocumentRefused(DocumentRefused::InPackage),
        K::DocumentRefused(DocumentRefused::EntryGone),
        K::SettingsRefused(SettingsRefused::ServiceInUse),
        K::SettingsRefused(SettingsRefused::UnknownService),
        K::SettingsRefused(SettingsRefused::PoolDiffers),
        K::SettingsRefused(SettingsRefused::BuiltIn),
        K::SettingsRefused(SettingsRefused::StillDefault),
        K::EditStale(EditStale::MaterialsChanged { base, current }),
        K::EditStale(EditStale::SkillsChanged { base, current }),
        K::EditStale(EditStale::LearningChanged { base, current }),
        K::EditStale(EditStale::TalksChanged { base, current }),
    ];
    use NotFound as F;
    all.extend(
        [
            F::Evaluation,
            F::FinalVersion,
            F::Delivery,
            F::Maintenance,
            F::Norm,
            F::Clause,
            F::WordList,
            F::Material,
            F::Example,
            F::Skill,
            F::SkillDraft,
            F::Suggestion,
            F::Habit,
            F::Comparison,
            F::Card,
            F::Series,
            F::Conflict,
            F::Note,
            F::Agreement,
            F::Claim,
            F::Conversation,
            F::Proposal,
            F::WorkFile,
        ]
        .map(K::NotFound),
    );
    all
}

/// 第四阶段的几种要求，改过的几种也在。
fn requests() -> Vec<(&'static str, TaskRequest)> {
    use TaskRequest as T;
    let base = DocumentAt {
        version: 1,
        edits: 0,
    };
    let document: DocumentId = n(40);
    let series: SeriesId = n(0x9001);
    vec![
        (
            "start_review_with_fact_check",
            T::Review {
                range: ReviewRange::Book {},
                scheme: None,
                reread: Reread::Reuse,
                necessity: Some(Necessity::High),
                skills: vec![
                    SkillChoice {
                        skill: "dialogue-check".into(),
                        version: None,
                    },
                    SkillChoice {
                        skill: "deep-read".into(),
                        version: Some(3),
                    },
                ],
            },
        ),
        (
            "start_writing_a_recap",
            T::Write {
                document,
                what: DocumentKind::Recap,
                audience: None,
                channel: Channel::Internal,
                asked: None,
                with: Some(Box::new(WriteWith {
                    skill: Some("series-recap".into()),
                    evaluation: Some(n(0x9201)),
                    materials: vec![n(0x9501)],
                    examples: vec![n(0x9601)],
                    series: Some(SeriesRange {
                        series,
                        through: Some(2),
                        tentative: false,
                    }),
                    findings: vec![n(0x7001)],
                })),
            },
        ),
        (
            "start_refreshing_two_entries",
            T::Revise {
                document,
                base,
                how: Revision::Entries {
                    entries: vec!["e-1".into(), "e-2".into()],
                },
            },
        ),
        (
            "start_checking_a_document",
            T::Check {
                document,
                base,
                entries: vec![],
            },
        ),
        (
            "start_fact_check",
            T::FactCheck {
                necessity: Necessity::MediumHigh,
                claims: vec![],
                again: false,
            },
        ),
        (
            "start_translating",
            T::Translate {
                of: LayerOf::House {},
                material: n(0x9501),
            },
        ),
        (
            "start_drafting_a_skill",
            T::DraftSkill {
                draft: n(0x9701),
                asked: Some("写给高校图书馆。".into()),
            },
        ),
        ("start_arranging_words", T::ArrangeWords { list: n(0x9403) }),
        ("start_sample_review", T::SampleReview {}),
        (
            "start_conversing",
            T::Converse {
                conversation: n(0x9b01),
                said: "第七章的年份对不对？".into(),
                skill: None,
            },
        ),
        (
            "start_comparing",
            T::Compare {
                comparison: n(0x9901),
                purpose: "review".into(),
                bundle: "b-2".into(),
                chapters: vec![n(19)],
            },
        ),
        ("start_series_archive", T::SeriesArchive { series }),
        ("start_series_check", T::SeriesCheck { series }),
        ("start_learning", T::Learn {}),
        ("start_upkeep", T::Upkeep {}),
    ]
}

fn reads() -> Vec<(&'static str, ReadOp)> {
    use ReadOp as R;
    let manuscript: ManuscriptId = n(2);
    let (of, series): (_, SeriesId) = (LayerOf::Book { manuscript }, n(0x9001));
    let (house, after) = (LayerOf::House {}, None);
    let document: DocumentId = n(40);
    vec![
        (
            "read_document_kinds",
            R::DocumentKinds(ReadDocumentKinds { manuscript }),
        ),
        (
            "read_entries",
            R::Entries(ReadEntries {
                manuscript,
                document,
                after: None,
            }),
        ),
        ("read_evaluations", R::Evaluations),
        (
            "read_evaluation_versions",
            R::EvaluationVersions(ReadEvaluationVersions {
                evaluation: n(0x9201),
                after: None,
            }),
        ),
        ("read_outcomes", R::Outcomes(ReadOutcomes { book: n(7) })),
        (
            "read_calibration",
            R::Calibration(ReadCalibration { after: None }),
        ),
        ("read_finals", R::Finals(ReadFinals { manuscript })),
        (
            "preview_delivery",
            R::PreviewDelivery(PreviewDelivery { manuscript }),
        ),
        (
            "read_deliveries",
            R::Deliveries(ReadDeliveries {
                manuscript,
                after: None,
            }),
        ),
        (
            "read_delivery",
            R::Delivery(ReadDelivery {
                manuscript,
                delivery: n(0x9101),
            }),
        ),
        (
            "read_maintenance",
            R::Maintenance(ReadMaintenance {
                manuscript,
                after: None,
            }),
        ),
        (
            "read_layer_rules",
            R::LayerRules(ReadLayerRules {
                of,
                search: Some("渡船".into()),
                after: None,
            }),
        ),
        (
            "read_house_rules",
            R::LayerRules(ReadLayerRules {
                of: house,
                search: None,
                after: None,
            }),
        ),
        (
            "read_rule_versions",
            R::RuleVersions(ReadRuleVersions {
                of,
                rule: n(0x8001),
                after: None,
            }),
        ),
        (
            "read_rule_clashes",
            R::RuleClashes(ReadRuleClashes { of, after: None }),
        ),
        (
            "read_norms",
            R::Norms(ReadNorms {
                of: None,
                after: None,
            }),
        ),
        (
            "read_clauses",
            R::Clauses(ReadClauses {
                of: house,
                norm: n(0x9301),
                version: None,
                doubtful_only: true,
                after: None,
            }),
        ),
        ("read_word_lists", R::WordLists),
        (
            "read_word_entries",
            R::WordEntries(ReadWordEntries {
                list: n(0x9401),
                version: None,
                search: None,
                after: None,
            }),
        ),
        (
            "read_word_draft",
            R::WordDraft(ReadWordDraft {
                list: n(0x9403),
                after: None,
            }),
        ),
        (
            "read_materials",
            R::Materials(ReadMaterials {
                of: None,
                search: None,
                after: None,
            }),
        ),
        (
            "read_book_materials",
            R::Materials(ReadMaterials {
                of: Some(of),
                search: None,
                after: None,
            }),
        ),
        (
            "read_material_text",
            R::MaterialText(ReadMaterialText {
                of: Some(of),
                material: n(0x9501),
                after: None,
            }),
        ),
        (
            "find_materials",
            R::FindMaterials(FindMaterials {
                manuscript: Some(manuscript),
                words: vec!["渡口".into()],
                after: None,
            }),
        ),
        (
            "find_house_materials",
            R::FindMaterials(FindMaterials {
                manuscript: None,
                words: vec!["渡口".into()],
                after: None,
            }),
        ),
        (
            "read_material_uses",
            R::MaterialUses(ReadMaterialUses {
                of: None,
                material: n(0x9501),
                after: None,
            }),
        ),
        (
            "read_examples",
            R::Examples(ReadExamples {
                kind: Some(DocumentKind::Press),
                book: Some(n(7)),
                after: None,
            }),
        ),
        (
            "read_example",
            R::Example(ReadExample { example: n(0x9601) }),
        ),
        (
            "read_skills",
            R::Skills(ReadSkills {
                mount: Some(Mount::DerivedDoc),
                after: None,
            }),
        ),
        (
            "read_skill",
            R::Skill(ReadSkill {
                skill: "close-check".into(),
                version: None,
            }),
        ),
        (
            "read_skill_versions",
            R::SkillVersions(ReadSkillVersions {
                skill: "close-check".into(),
                after: None,
            }),
        ),
        (
            "read_skill_impact",
            R::SkillImpact(ReadSkill {
                skill: "close-check".into(),
                version: None,
            }),
        ),
        (
            "read_skill_drafts",
            R::SkillDrafts(ReadSkillDrafts { after: None }),
        ),
        (
            "read_skill_draft",
            R::SkillDraft(ReadSkillDraft { draft: n(0x9701) }),
        ),
        (
            "read_scheme_issues",
            R::SchemeIssues(ReadSchemeIssues {
                scheme: n(61),
                book: Some(n(7)),
            }),
        ),
        (
            "read_archive_corrections",
            R::ArchiveCorrections(ReadArchiveCorrections {
                manuscript,
                after: after.clone(),
            }),
        ),
        ("read_learning", R::Learning),
        (
            "read_suggestions",
            R::Suggestions(ReadSuggestions {
                of,
                state: Some(SuggestionState::Waiting),
                after: None,
            }),
        ),
        (
            "read_learned_from",
            R::LearnedFrom(ReadLearnedFrom {
                of: LearnedThing::Suggestion {
                    of,
                    suggestion: n(0x9801),
                },
                after: None,
            }),
        ),
        (
            "read_where_a_habit_came_from",
            R::LearnedFrom(ReadLearnedFrom {
                of: LearnedThing::Habit { habit: n(0x9881) },
                after: None,
            }),
        ),
        ("read_habits", R::Habits(ReadHabits { after: None })),
        (
            "read_influences",
            R::Influences(ReadInfluences {
                manuscript,
                of: Influenced::Aside { aside: n(50) },
            }),
        ),
        (
            "read_influences_on_a_document",
            R::Influences(ReadInfluences {
                manuscript,
                of: Influenced::Document {
                    document,
                    version: 1,
                },
            }),
        ),
        ("read_candidates", R::Candidates),
        (
            "read_comparison",
            R::Comparison(ReadComparison {
                comparison: n(0x9901),
            }),
        ),
        (
            "read_cards",
            R::Cards(ReadCards {
                all: false,
                after: None,
            }),
        ),
        ("read_releases", R::Releases(ReadReleases { after: None })),
        (
            "read_roll_back",
            R::RollBackImpact(ReadRollBack {
                purpose: "review".into(),
                to: RollBackTo::Factory,
            }),
        ),
        ("read_one_series", R::OneSeries(ReadOneSeries { series })),
        (
            "read_series_impact",
            R::SeriesImpact(ReadSeriesImpact {
                series,
                change: SeriesStep::Add { book: n(7) },
            }),
        ),
        (
            "read_series_conflicts",
            R::SeriesConflicts(ReadSeriesConflicts {
                series,
                all: false,
                after: None,
            }),
        ),
        ("read_grants", R::ReuseGrants(ReadOneSeries { series })),
        (
            "read_corrections",
            R::Corrections(ReadCorrections {
                series,
                after: None,
            }),
        ),
        (
            "read_returned_chapters",
            R::ReturnedChapters(ReadReturned {
                import: n(0x9a01),
                after: None,
            }),
        ),
        (
            "read_returned_unplaced",
            R::ReturnedUnplaced(ReadReturned {
                import: n(0x9a01),
                after: None,
            }),
        ),
        (
            "read_returned_notes",
            R::ReturnedNotes(ReadReturnedNotes {
                of: ReturnedAt::Round {
                    manuscript,
                    round: n(26),
                },
                unmatched_only: true,
                after: None,
            }),
        ),
        (
            "read_returned_notes_before_keeping",
            R::ReturnedNotes(ReadReturnedNotes {
                of: ReturnedAt::Import { import: n(0x9a01) },
                unmatched_only: false,
                after: None,
            }),
        ),
        (
            "read_returned_result",
            R::ReturnedResult(ReadReturnedResult {
                manuscript,
                round: None,
            }),
        ),
        (
            "read_premises",
            R::Premises(ReadPremises {
                manuscript,
                round: n(26),
                after: None,
            }),
        ),
        (
            "read_agreements",
            R::Agreements(ReadAgreements {
                manuscript,
                after: None,
            }),
        ),
        (
            "read_claim_counts",
            R::ClaimCounts(ReadClaimCounts { manuscript }),
        ),
        (
            "read_claims",
            R::Claims(ReadClaims {
                manuscript,
                filter: ClaimFilter {
                    standings: vec![ClaimStanding::Expired],
                    verdicts: vec![ClaimVerdict::Wrong],
                    tiers: vec![SourceTier::A],
                    chapters: vec![n(19)],
                    mark: Some(n(21)),
                },
                after: None,
            }),
        ),
        (
            "read_claim",
            R::Claim(ReadClaim {
                manuscript,
                claim: "k-1".into(),
            }),
        ),
        ("read_search_settings", R::Search),
        ("read_clients", R::Clients),
        (
            "read_client_plan",
            R::ClientPlan(ReadClientPlan {
                client: ClientName::Claude,
                action: PlanAction::Install,
            }),
        ),
        ("read_quotas", R::Quotas),
        ("read_pools", R::Pools),
        ("read_addresses", R::Addresses),
        ("read_upkeep", R::Upkeep),
        ("read_connectors", R::Connectors),
        (
            "read_archive",
            R::Archive(ReadArchive {
                of,
                part: ArchivePart::People,
                after: None,
            }),
        ),
        (
            "read_series_archive",
            R::Archive(ReadArchive {
                of: LayerOf::Series { series },
                part: ArchivePart::Facts,
                after: None,
            }),
        ),
        (
            "read_local_candidates",
            R::LocalCandidates(ReadLocalCandidates {
                manuscript,
                unreviewed_only: true,
                after: None,
            }),
        ),
        (
            "read_sample_review",
            R::SampleReview(ReadSampleReview { manuscript }),
        ),
        (
            "read_conversations",
            R::Conversations(ReadConversations {
                manuscript,
                archived: false,
                after: None,
            }),
        ),
        (
            "read_turns",
            R::Turns(ReadTurns {
                manuscript,
                conversation: n(0x9b01),
                after: None,
            }),
        ),
        ("read_folders", R::Folders(ReadFolders { manuscript })),
        (
            "read_work_files",
            R::WorkFiles(ReadWorkFiles {
                manuscript,
                after: None,
            }),
        ),
        (
            "read_work_file",
            R::WorkFile(ReadWorkFile {
                manuscript,
                conversation: n(0x9b01),
                path: "年份对照.md".into(),
            }),
        ),
        (
            "read_proposals",
            R::Proposals(ReadProposals {
                manuscript,
                conversation: n(0x9b01),
                batch: Some(n(0x9b30)),
                after,
            }),
        ),
    ]
}

#[allow(clippy::too_many_lines)]
fn writes() -> Vec<(&'static str, WriteOp)> {
    use WriteOp as W;
    let manuscript: ManuscriptId = n(2);
    let (of, house) = (LayerOf::Book { manuscript }, LayerOf::House {});
    let series: SeriesId = n(0x9001);
    let base = DataVersion(3);
    let (document, latest): (DocumentId, _) = (
        n(40),
        DocumentAt {
            version: 1,
            edits: 0,
        },
    );
    let rule = || book_rules().swap_remove(1);
    let arrange = |change| {
        W::ArrangeEntries(ArrangeEntries {
            manuscript,
            document,
            base: latest,
            change,
        })
    };
    let words = |change| {
        W::ChangeWordList(ChangeWordList {
            base,
            list: n(0x9401),
            change,
        })
    };
    let material = |of, change| {
        W::ChangeMaterial(ChangeMaterial {
            of,
            base,
            material: n(0x9501),
            change,
        })
    };
    let members = |change| {
        W::ChangeMembers(ChangeMembers {
            base,
            series,
            change,
        })
    };
    let habit = |change| {
        W::ChangeHabit(ChangeHabit {
            base,
            habit: n(0x9881),
            change,
        })
    };
    let note = |how| {
        W::SettleNote(SettleNote {
            manuscript,
            base,
            note: n(0x9a11),
            how,
        })
    };
    let talk = |change| {
        W::ChangeConversation(ChangeConversation {
            manuscript,
            conversation: n(0x9b01),
            change,
        })
    };
    let entry = WordEntry {
        preferred: "渡船".into(),
        variants: vec!["摆渡船".into()],
        condition: None,
        note: None,
        ask: false,
    };
    let source = MaterialSource {
        license: Some("公开资料".into()),
        ..MaterialSource::default()
    };
    let about = ExampleAbout {
        kind: DocumentKind::Press,
        title: "一条河的三代人".into(),
        book_title: "旧渡".into(),
        author: None,
        editor: None,
    };
    vec![
        (
            "merge_entries",
            arrange(Arrangement::Merge {
                entries: vec!["e-1".into(), "e-2".into()],
                key: "e-9".into(),
            }),
        ),
        (
            "unmerge_entries",
            arrange(Arrangement::Unmerge {
                entry: "e-9".into(),
            }),
        ),
        (
            "split_an_entry",
            arrange(Arrangement::Split {
                entry: "e-2".into(),
                findings: vec![n(0x7001)],
                key: "e-8".into(),
            }),
        ),
        (
            "move_an_entry",
            arrange(Arrangement::Move {
                entry: "e-2".into(),
                before: None,
            }),
        ),
        (
            "shelve_document",
            W::ShelveDocument(ShelveDocument {
                manuscript,
                document,
                base: latest,
                shelf: DocumentShelf::Archived,
            }),
        ),
        (
            "skip_a_kind",
            W::SkipKind(SkipKind {
                book: n(7),
                kind: DocumentKind::SocialPost,
                skipped: true,
            }),
        ),
        (
            "save_evaluation",
            W::SaveEvaluation(SaveEvaluation {
                base,
                evaluation: n(0x9202),
                name: "少儿读物".into(),
                items: vec![EvaluationItem {
                    key: "theme".into(),
                    name: "主题".into(),
                    definition: "看它想说什么、说清了没有。".into(),
                    full: 200,
                    steps: vec![EvaluationStep {
                        grade: Grade::Good,
                        score: 160,
                        says: "说得清楚，也有新意。".into(),
                    }],
                }],
            }),
        ),
        (
            "stop_an_evaluation",
            W::ChangeEvaluation(ChangeEvaluation {
                base,
                change: EvaluationChange::Enable {
                    evaluation: n(0x9202),
                    on: false,
                },
            }),
        ),
        (
            "choose_an_evaluation",
            W::ChangeEvaluation(ChangeEvaluation {
                base,
                change: EvaluationChange::Default {
                    evaluation: n(0x9202),
                },
            }),
        ),
        (
            "remind_about_outcomes",
            W::ChangeEvaluation(ChangeEvaluation {
                base,
                change: EvaluationChange::Remind { on: true },
            }),
        ),
        (
            "save_outcomes",
            W::SaveOutcomes(SaveOutcomes {
                base,
                book: n(7),
                outcomes: vec![ActualResult {
                    kind: OutcomeKind::Price,
                    value: "58 元".into(),
                    note: None,
                }],
            }),
        ),
        (
            "set_final",
            W::SetFinal(SetFinal {
                manuscript,
                base,
                final_version: n(0x9001),
                version: n(11),
                scope: "全书".into(),
                basis: "三审三校完成".into(),
            }),
        ),
        (
            "save_maintenance",
            W::SaveMaintenance(SaveMaintenance {
                manuscript,
                base,
                entry: MaintenanceEntry {
                    id: n(0x9180),
                    kind: MaintenanceKind::Erratum,
                    state: RecordState::Active,
                    reason: "读者来信指出的。".into(),
                    on: "2026-12-28".into(),
                    from_final: Some(n(0x9001)),
                    to_final: None,
                    mark: Some(n(21)),
                    was: Some("三十里".into()),
                    becomes: Some("十三里".into()),
                },
            }),
        ),
        (
            "save_layer_rules",
            W::SaveLayerRules(SaveLayerRules {
                of,
                base,
                rules: vec![rule()],
            }),
        ),
        (
            "save_house_rules",
            W::SaveLayerRules(SaveLayerRules {
                of: house,
                base,
                rules: vec![rule()],
            }),
        ),
        (
            "remove_layer_rules",
            W::RemoveLayerRules(RemoveLayerRules {
                of: LayerOf::Series { series },
                base,
                rules: vec![n(0x8001)],
            }),
        ),
        (
            "confirm_clauses",
            W::ConfirmClauses(ConfirmClauses {
                of: house,
                base,
                norm: n(0x9301),
                version: 1,
                clauses: vec![ConfirmedClause {
                    place: 3,
                    rule: rule(),
                }],
            }),
        ),
        (
            "rename_norm",
            W::ChangeNorm(ChangeNorm {
                of: house,
                base,
                norm: n(0x9301),
                change: NormChange::Rename {
                    title: "本社用字规定（2026）".into(),
                },
            }),
        ),
        (
            "stop_a_norm",
            W::ChangeNorm(ChangeNorm {
                of: house,
                base,
                norm: n(0x9301),
                change: NormChange::Enable { on: false },
            }),
        ),
        (
            "remove_a_norm",
            W::ChangeNorm(ChangeNorm {
                of: house,
                base,
                norm: n(0x9301),
                change: NormChange::Remove {},
            }),
        ),
        (
            "confirm_words",
            W::ConfirmWords(ConfirmWords {
                base,
                list: n(0x9403),
                columns: vec![ListColumn::Wrong, ListColumn::Right, ListColumn::Unused],
                fixed: vec![FixedRow {
                    number: 2,
                    entry: Some(entry.clone()),
                }],
            }),
        ),
        (
            "rename_a_word_list",
            words(WordListChange::Rename {
                name: "本社用字".into(),
            }),
        ),
        (
            "stop_a_word_list",
            words(WordListChange::Enable { on: false }),
        ),
        (
            "edit_a_word_list",
            words(WordListChange::Edit {
                put: vec![entry],
                remove: vec!["渡口".into()],
            }),
        ),
        ("reset_a_word_list", words(WordListChange::Reset {})),
        ("drop_a_word_draft", words(WordListChange::DropDraft {})),
        ("remove_a_word_list", words(WordListChange::Remove {})),
        (
            "describe_material",
            material(
                None,
                MaterialChange::Describe {
                    title: "县志·渡口篇".into(),
                    source,
                },
            ),
        ),
        (
            "use_material",
            material(Some(of), MaterialChange::Use { on: false }),
        ),
        (
            "share_material",
            material(Some(of), MaterialChange::CrossBook { on: true }),
        ),
        (
            "remove_material",
            material(Some(house), MaterialChange::Remove {}),
        ),
        (
            "describe_an_example",
            W::ChangeExample(ChangeExample {
                base,
                example: n(0x9601),
                change: ExampleChange::Describe { about },
            }),
        ),
        (
            "stop_using_an_example",
            W::ChangeExample(ChangeExample {
                base,
                example: n(0x9601),
                change: ExampleChange::Use { on: false },
            }),
        ),
        (
            "save_skill_draft",
            W::SaveSkillDraft(SaveSkillDraft {
                base,
                draft: n(0x9701),
                skill: Some("close-check".into()),
                copy: true,
                name: "library-letter".into(),
                text: "# 图书馆荐购函".into(),
            }),
        ),
        (
            "discard_skill_draft",
            W::DiscardSkillDraft(DiscardSkillDraft {
                base,
                draft: n(0x9701),
            }),
        ),
        (
            "keep_skill",
            W::KeepSkill(KeepSkill {
                base,
                draft: n(0x9701),
                mounts: vec![Mount::DerivedDoc],
                seen: vec![1, 2],
            }),
        ),
        (
            "use_a_skill",
            W::SetSkillUse(SetSkillUse {
                of,
                base,
                skill: "library-letter".into(),
                version: 1,
                mode: Some(SkillUseMode::OnRequest),
            }),
        ),
        (
            "stop_a_skill_for_the_house",
            W::SetSkillUse(SetSkillUse {
                of: house,
                base,
                skill: "library-letter".into(),
                version: 1,
                mode: None,
            }),
        ),
        (
            "retire_a_skill",
            W::ChangeSkill(ChangeSkill {
                base,
                skill: "library-letter".into(),
                change: SkillChange::Retire { on: true },
            }),
        ),
        (
            "remove_a_skill",
            W::ChangeSkill(ChangeSkill {
                base,
                skill: "library-letter".into(),
                change: SkillChange::Remove {},
            }),
        ),
        (
            "save_scheme",
            W::SaveScheme(SaveScheme {
                base,
                scheme: n(61),
                name: "旧籍整理".into(),
                skills: vec![SchemeSkill {
                    name: "close-check".into(),
                    version: 3,
                }],
                routes: tiers(),
            }),
        ),
        (
            "remove_scheme",
            W::RemoveScheme(RemoveScheme {
                base,
                scheme: n(61),
            }),
        ),
        (
            "choose_series_scheme",
            W::ChooseScheme(ChooseScheme {
                base,
                choice: SchemeChoice::Series {
                    series,
                    scheme: Some(n(61)),
                },
            }),
        ),
        (
            "accept_a_suggestion",
            W::DecideSuggestion(DecideSuggestion {
                of,
                base,
                suggestion: n(0x9801),
                decision: SuggestionDecision::Accept { rule: rule() },
            }),
        ),
        (
            "exclude_a_suggestion",
            W::DecideSuggestion(DecideSuggestion {
                of: house,
                base,
                suggestion: n(0x9801),
                decision: SuggestionDecision::Exclude {},
            }),
        ),
        (
            "turn_a_habit_on",
            habit(HabitChange::TurnOn { again: n(0x9891) }),
        ),
        ("turn_a_habit_off", habit(HabitChange::TurnOff {})),
        (
            "rewrite_a_habit",
            habit(HabitChange::Rewrite {
                text: "对白里少用省略号。".into(),
            }),
        ),
        ("withdraw_a_habit", habit(HabitChange::Withdraw {})),
        (
            "leave_a_book_out_of_learning",
            W::SwitchLearning(SwitchLearning {
                base,
                book: Some(n(7)),
                on: false,
            }),
        ),
        (
            "decide_a_card",
            W::DecideCard(DecideCard {
                card: n(0x9981),
                seen_epoch: 3,
                decision: CardDecision::Approved,
                grants: vec![ExtraGrant::Network],
            }),
        ),
        (
            "roll_back",
            W::RollBack(RollBack {
                purpose: "review".into(),
                to: RollBackTo::Previous,
                seen_epoch: 3,
            }),
        ),
        (
            "save_series",
            W::SaveSeries(SaveSeries {
                base,
                series,
                name: "渡口三部曲".into(),
                note: None,
            }),
        ),
        (
            "add_a_member",
            members(MemberChange::Add {
                book: n(7),
                number: Some(2),
            }),
        ),
        (
            "remove_a_member",
            members(MemberChange::Remove { book: n(7) }),
        ),
        (
            "order_the_volumes",
            members(MemberChange::Order {
                books: vec![n(0x101), n(7)],
            }),
        ),
        (
            "leave_a_volume_out",
            members(MemberChange::TakePart {
                book: n(7),
                on: false,
            }),
        ),
        (
            "remove_series",
            W::RemoveSeries(RemoveSeries {
                base,
                series,
                rules: HandDown::ToBooks,
                materials: HandDown::Discard,
            }),
        ),
        (
            "settle_a_conflict",
            W::SettleConflict(SettleConflict {
                base,
                series,
                conflict: "c-1".into(),
                how: SeriesSettled::Intended,
                reason: Some("第二卷起换了算法。".into()),
            }),
        ),
        (
            "grant_reuse",
            W::GrantReuse(GrantReuse {
                base,
                series,
                from: n(0x101),
                to: n(7),
                what: Reusable::Evidence,
                on: true,
            }),
        ),
        (
            "correct_a_volume",
            W::CorrectVolume(CorrectVolume {
                base,
                series,
                correction: n(0x9081),
                book: n(0x101),
                at: seen("三十里").at,
                was: "三十里".into(),
                becomes: "十三里".into(),
                reason: None,
            }),
        ),
        ("assign_a_note", note(NoteSettled::Assign { mark: n(21) })),
        ("mark_a_note_seen", note(NoteSettled::Seen {})),
        ("ignore_a_note", note(NoteSettled::Ignore {})),
        (
            "save_agreement",
            W::SaveAgreement(SaveAgreement {
                manuscript,
                base,
                entry: AgreementEntry {
                    id: n(0x9a81),
                    text: "“摆渡船”是当地的说法，全书保留。".into(),
                    state: AgreementState::Kept,
                    marks: vec![n(21)],
                    outline: None,
                },
            }),
        ),
        (
            "decide_claims",
            W::DecideClaims(DecideClaims {
                manuscript,
                base,
                claims: vec!["k-1".into()],
                decision: ClaimDecision::Adopted,
                reason: None,
            }),
        ),
        (
            "change_search",
            W::ChangeSearch(ChangeSearch {
                base,
                changes: vec![
                    SearchChange::Save {
                        service: SearchService {
                            id: n(0x82),
                            name: "社里的".into(),
                            provider: "sample-search".into(),
                            address: None,
                            enabled: true,
                        },
                    },
                    SearchChange::Remove { service: n(0x83) },
                    SearchChange::Order {
                        default: Some(n(0x82)),
                        backups: vec![],
                    },
                    SearchChange::Lines {
                        lines: NecessityLines {
                            high: 80,
                            medium: 60,
                        },
                    },
                ],
            }),
        ),
        (
            "save_a_pool",
            W::ChangePools(ChangePools {
                base,
                change: PoolChange::Save {
                    pool: RotationPool {
                        id: "pool-1".into(),
                        on: true,
                        accounts: vec![n(80), n(85)],
                    },
                },
            }),
        ),
        (
            "remove_a_pool",
            W::ChangePools(ChangePools {
                base,
                change: PoolChange::Remove {
                    pool: "pool-1".into(),
                },
            }),
        ),
        (
            "confirm_an_address",
            W::ConfirmAddress(ConfirmAddress {
                base,
                account: n(81),
                address: "https://relay.example.com/v1".into(),
            }),
        ),
        (
            "rename_a_login",
            W::ChangeLogin(ChangeLogin {
                base,
                account: n(80),
                change: LoginChange::Rename {
                    name: "自己的订阅".into(),
                },
            }),
        ),
        (
            "remove_a_login",
            W::ChangeLogin(ChangeLogin {
                base,
                account: n(80),
                change: LoginChange::Remove {},
            }),
        ),
        (
            "switch_upkeep",
            W::SwitchUpkeep(SwitchUpkeep {
                base,
                what: UpkeepKind::Archive,
                on: true,
            }),
        ),
        (
            "open_a_conversation",
            talk(ConversationChange::Open {
                title: "第七章的年份".into(),
            }),
        ),
        (
            "rename_a_conversation",
            talk(ConversationChange::Rename {
                title: "年份".into(),
            }),
        ),
        (
            "archive_a_conversation",
            talk(ConversationChange::Archive { on: true }),
        ),
        (
            "settle_proposals",
            W::SettleProposals(SettleProposals {
                manuscript,
                base,
                agreed: vec![n(0x9b81)],
                dropped: vec![n(0x9b82)],
            }),
        ),
        (
            "undo_correction",
            W::UndoCorrection(UndoCorrection {
                manuscript,
                base,
                id: n(0x9c01),
            }),
        ),
        (
            "confirm_orders",
            W::ConfirmOrders(ConfirmOrders {
                manuscript,
                conversation: n(0x9b01),
                task: n(0x4507),
                turn: n(0x9b29),
                routes: vec![],
            }),
        ),
        (
            "confirm_other_route",
            W::ConfirmOrders(ConfirmOrders {
                manuscript,
                conversation: n(0x9b01),
                task: n(0x4507),
                turn: n(0x9b29),
                routes: vec![TierRoute {
                    tier: ai7_protocol::ops::marks::ModelTier::High,
                    route: Some(crate::replies::route("sample-other")),
                }],
            }),
        ),
        (
            "allow_search",
            W::AllowSearch(AllowSearch {
                manuscript,
                conversation: n(0x9b01),
                turn: n(0x9b18),
                allowed: vec!["民国八年的渡船收多少钱？".into()],
            }),
        ),
    ]
}

fn acts() -> Vec<(&'static str, ActOp)> {
    use ActOp as A;
    let manuscript: ManuscriptId = n(2);
    let draft: SkillDraftId = n(0x9702);
    let (house, utc_offset) = (LayerOf::House {}, 28_800);
    let login = AboutLogin {
        client: ClientName::Claude,
        slot: LoginSlot::Ai7,
        account: n(80),
    };
    vec![
        (
            "correct_archive",
            A::CorrectArchive(CorrectArchive {
                manuscript,
                base: DataVersion(3),
                id: n(0x9c01),
                source: CorrectionSource {
                    mark: Some(n(31)),
                    finding: Some(n(32)),
                    conflict: Some("ferry".into()),
                },
                reason: "船主和老周是同一个人。".into(),
                decision: ArchiveDecision::SamePerson {
                    first: ai7_protocol::position::MentionKey {
                        chapter: n(10),
                        number: 1,
                    },
                    second: ai7_protocol::position::MentionKey {
                        chapter: n(11),
                        number: 2,
                    },
                },
            }),
        ),
        (
            "prepare_delivery",
            A::PrepareDelivery(PrepareDelivery {
                delivery: n(0x9102),
                manuscript,
                final_version: n(0x9001),
                items: vec![
                    DeliveryRef::Manuscript {},
                    DeliveryRef::Document {
                        document: n(43),
                        version: 3,
                    },
                ],
                note: None,
            }),
        ),
        (
            "export_delivery",
            A::ExportDelivery(ExportDelivery {
                export: n(13),
                manuscript,
                delivery: n(0x9101),
                format: PackageFormat::Zip,
                to: n(14),
                utc_offset,
            }),
        ),
        (
            "export_findings",
            A::ExportFindings(ExportFindings {
                export: n(13),
                manuscript,
                view: FindingView::ALL[0],
                to: n(14),
                utc_offset,
            }),
        ),
        (
            "export_maintenance",
            A::ExportMaintenance(ExportMaintenance {
                export: n(13),
                manuscript,
                format: ExportFormat::Word,
                to: n(14),
                utc_offset,
            }),
        ),
        (
            "open_norm",
            A::OpenNorm(OpenNorm {
                norm: n(0x9301),
                of: house,
                title: "本社用字规定".into(),
                file: n(12),
            }),
        ),
        (
            "open_word_file",
            A::OpenWordFile(OpenWordFile {
                list: n(0x9403),
                name: "社里的字表".into(),
                file: n(12),
            }),
        ),
        (
            "add_material",
            A::AddMaterial(AddMaterial {
                material: n(0x9501),
                of: None,
                title: "县志·渡口篇".into(),
                source: MaterialSource::default(),
                from: MaterialFrom::File { file: n(12) },
            }),
        ),
        (
            "add_pasted_material",
            A::AddMaterial(AddMaterial {
                material: n(0x9502),
                of: Some(LayerOf::Book { manuscript }),
                title: "作者来信".into(),
                source: MaterialSource::default(),
                from: MaterialFrom::Pasted {
                    text: "摆渡船是当地的说法。".into(),
                },
            }),
        ),
        (
            "place_material",
            A::PlaceMaterial(PlaceMaterial {
                material: n(0x9501),
                from: None,
                to: LayerOf::Series { series: n(0x9001) },
            }),
        ),
        (
            "add_example",
            A::AddExample(AddExample {
                example: n(0x9601),
                about: ExampleAbout {
                    kind: DocumentKind::Press,
                    title: "一条河的三代人".into(),
                    book_title: "旧渡".into(),
                    author: None,
                    editor: None,
                },
                file: n(12),
            }),
        ),
        (
            "open_skill",
            A::OpenSkill(OpenSkill {
                draft,
                from: SkillFrom::File { file: n(12) },
            }),
        ),
        (
            "open_skill_folder",
            A::OpenSkill(OpenSkill {
                draft,
                from: SkillFrom::Folder { folder: n(12) },
            }),
        ),
        (
            "open_skill_at_an_address",
            A::OpenSkill(OpenSkill {
                draft,
                from: SkillFrom::Address {
                    address: "https://example.com/letter-pack".into(),
                },
            }),
        ),
        (
            "export_skill",
            A::ExportSkill(ExportSkill {
                skill: "library-letter".into(),
                version: 1,
                to: n(14),
            }),
        ),
        (
            "capture_skill",
            A::CaptureSkill(CaptureSkill {
                draft,
                manuscript,
                conversation: n(0x9b01),
                task: Some(n(0x4507)),
                name: "check-years".into(),
            }),
        ),
        (
            "open_returned",
            A::OpenReturned(OpenReturned {
                import: n(0x9a01),
                manuscript,
                file: n(12),
            }),
        ),
        (
            "adjust_returned",
            A::AdjustReturned(AdjustReturned {
                import: n(0x9a01),
                place: 3,
                before: Some(n(19)),
            }),
        ),
        (
            "confirm_returned",
            A::ConfirmReturned(ConfirmReturned {
                import: n(0x9a01),
                round: n(26),
                name: Some("作者改第三稿".into()),
                clears_history: true,
            }),
        ),
        (
            "close_returned",
            A::CloseReturned(CloseReturned { import: n(0x9a01) }),
        ),
        ("detect_clients", A::DetectClients),
        ("sign_in_client", A::SignInClient(login)),
        ("check_client", A::CheckClient(login)),
        (
            "install_client",
            A::InstallClient(RunClientPlan {
                client: ClientName::Claude,
                action: PlanAction::Install,
                plan: "p-1".into(),
            }),
        ),
        (
            "test_search",
            A::TestSearch(TestSearch { service: n(0x82) }),
        ),
        (
            "refresh_quota",
            A::RefreshQuota(AboutAccount { account: n(8) }),
        ),
        (
            "refresh_models",
            A::RefreshModels(AboutAccount { account: n(8) }),
        ),
        (
            "export_archive",
            A::ExportArchive(ExportArchive {
                of: LayerOf::Book { manuscript },
                to: n(14),
            }),
        ),
        (
            "write_diagnostics",
            A::WriteDiagnostics(WriteDiagnostics { to: n(14) }),
        ),
    ]
}

/// 办完了没有东西要说的几种，没有样例应答。
#[allow(dead_code)]
pub const SAYS_NOTHING: [&str; 7] = [
    "delivery.export",
    "maintenance.export",
    "materials.place",
    "skills.export",
    "skills.capture",
    "returned.close",
    "inspect.export_archive",
];

pub fn calls() -> Vec<(&'static str, Call)> {
    let write_id = n(4);
    let starts = requests().into_iter().map(|(name, request)| {
        let start = StartTask {
            task: n(0x4501),
            manuscript: n(2),
            request,
            routes: vec![],
            resend: vec![],
            saw_restored: None,
        };
        (name, WriteOp::StartTask(start))
    });
    let say = ChangeTask {
        manuscript: n(2),
        task: n(0x4501),
        change: TaskChange::Say {
            asked: "前三章也看一遍。".into(),
        },
    };
    let changes = [("task_say", WriteOp::ChangeTask(say))];
    let writes = starts.chain(changes).chain(writes());
    let writes = writes.map(|(name, op)| (name, Call::Write { op, write_id }));
    let reads = reads()
        .into_iter()
        .map(|(name, op)| (name, Call::Read { op, known: None }));
    let acts = acts()
        .into_iter()
        .map(|(name, op)| (name, Call::Act { op, known: None }));
    reads.chain(writes).chain(acts).collect()
}
