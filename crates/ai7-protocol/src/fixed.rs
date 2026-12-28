//! 固定取值：状态、原因、类别这些定死的几种。
//!
//! 在线上、前端里和表里写的是同一个名字。[`every`] 把它们全列出来，表里的取值照它逐个对：
//! 这边加了一种，那边没有跟上，对的时候就会看见。

use serde::Serialize;

use crate::{
    message::Area,
    ops::{
        asides, clients, delivery, documents, evaluation, factcheck, findings, inspect, layers,
        learning, marks, materials, norms, release, returned, review, rules, series, settings,
        skills, tasks, upkeep, words, workspace,
    },
    work::{archive, inputs, order, standard, status, terms},
};

/// 几种之一，没有别的内容。`ALL` 的先后就是写在这里的先后。
macro_rules! named {
    ($(#[doc = $about:literal])+ $name:ident { $($(#[doc = $doc:literal])* $one:ident,)+ }) => {
        $(#[doc = $about])+
        #[derive(
            Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash,
            serde::Serialize, serde::Deserialize, ts_rs::TS,
        )]
        #[serde(rename_all = "snake_case")]
        pub enum $name {
            $($(#[doc = $doc])* $one,)+
        }

        impl $name {
            /// 全部取值。
            pub const ALL: [Self; [$(stringify!($one)),+].len()] = [$(Self::$one),+];
        }
    };
}
pub(crate) use named;

/// 几种之一，有的带着内容。每一种后面举一个例子，样例应答和对表都用它。
///
/// 没有内容的也写成 `Done {}`：写成 `Done`，serde 会把多出来的字段悄悄丢掉。
macro_rules! tagged {
    ($(#[doc = $about:literal])+ $name:ident {
        $($(#[doc = $doc:literal])+ $one:ident {
            $($(#[doc = $field_doc:literal])* $field:ident: $ty:ty = $example:expr),* $(,)?
        })+
    }) => {
        $(#[doc = $about])+
        #[derive(
            Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize, ts_rs::TS,
        )]
        #[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
        pub enum $name {
            $($(#[doc = $doc])+ $one { $($(#[doc = $field_doc])* $field: $ty),* },)+
        }

        impl $name {
            /// 每一种各举一个。
            pub fn every() -> Vec<Self> {
                vec![$(Self::$one { $($field: $example),* }),+]
            }
        }
    };
}
pub(crate) use tagged;

/// 一样固定取值的名字和它的几种，先后和类型里写的一样。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Values {
    /// 类型叫什么。
    pub name: &'static str,
    pub values: Vec<String>,
}

/// 线上写的名字：只有名字的就是它自己，带内容的看 `kind`。
fn written<T: Serialize>(one: &T) -> String {
    let value = serde_json::to_value(one).expect("固定取值都写得成 JSON");
    let name = value.as_str().or_else(|| value["kind"].as_str());
    name.expect("固定取值不是名字就是带 kind 的").to_owned()
}

fn values<T: Serialize>(all: &[T]) -> Values {
    let path = std::any::type_name::<T>();
    Values {
        name: path.rsplit("::").next().unwrap_or(path),
        values: all.iter().map(written).collect(),
    }
}

/// 全部固定取值。
pub fn every() -> Vec<Values> {
    macro_rules! list {
        (named { $($name:ty,)+ } tagged { $($with:ty,)+ }) => {
            vec![$(values(&<$name>::ALL),)+ $(values(&<$with>::every()),)+]
        };
    }
    list! {
        named {
            terms::Operator,
            terms::Mount,
            terms::Artifact,
            terms::Tag,
            terms::Channel,
            terms::Seal,
            terms::DocumentKind,
            terms::Select,
            terms::SampleBy,
            terms::When,
            order::WorkKind,
            order::Need,
            standard::Level,
            standard::SetBy,
            status::TaskState,
            status::StepState,
            status::AttemptStage,
            status::Delivery,
            status::SendOutcome,
            status::UnknownWhy,
            status::Refusal,
            status::Incomplete,
            status::HoldWhy,
            status::Pause,
            status::PlanState,
            status::PlanStopped,
            status::QuotaWindow,
            status::Denial,
            status::ReplanWhy,
            status::RollbackStep,
            inputs::InputKind,
            inputs::ResultKind,
            inputs::Weight,
            archive::Attribute,
            archive::Layer,
            archive::AgeBasis,
            archive::Verdict,
            archive::DecidedBy,
            marks::ModelTier,
            tasks::TaskKind,
            tasks::TaskGroup,
            tasks::TaskAction,
            tasks::ContentKind,
            tasks::UsageKind,
            findings::FindingView,
            findings::FindingCategory,
            findings::Sureness,
            findings::FindingFate,
            findings::FindingOrigin,
            findings::Recheck,
            findings::Standing,
            findings::CoverageStage,
            findings::CoverageUnit,
            findings::CoverageState,
            findings::WholeBook,
            findings::GapNext,
            review::Reread,
            documents::DocumentGroup,
            documents::DocumentSource,
            documents::DocumentStanding,
            documents::AffectedWhy,
            documents::Grade,
            documents::RiskLevel,
            documents::Conclusion,
            documents::ExportFormat,
            asides::AsideKind,
            settings::Track,
            settings::Billing,
            settings::ConnectionItem,
            settings::ConnectionProblem,
            Area,
            rules::RuleKind,
            rules::RuleCondition,
            clients::ClientName,
            clients::LoginSlot,
            clients::InstalledBy,
            clients::ClientStep,
            clients::ClientStepState,
            clients::PlanAction,
            delivery::DeliveryPart,
            delivery::LeftOutReason,
            delivery::RecheckItem,
            delivery::RecheckState,
            delivery::Reviewed,
            delivery::PackageFormat,
            delivery::MaintenanceKind,
            delivery::RecordState,
            documents::DocumentShelf,
            documents::KindMissing,
            documents::EntryStanding,
            documents::CheckVerdict,
            evaluation::OutcomeKind,
            factcheck::Necessity,
            factcheck::ClaimVerdict,
            factcheck::UndecidedWhy,
            factcheck::ClaimStanding,
            factcheck::SourceTier,
            factcheck::EvidenceStance,
            factcheck::ClaimDecision,
            factcheck::QueryBlocked,
            factcheck::SearchPath,
            inspect::ArchivePart,
            inspect::DiagnosticPart,
            layers::RuleLayer,
            learning::SuggestionState,
            learning::SuggestionOffer,
            learning::SuggestionFrom,
            learning::FeedbackKind,
            learning::HabitState,
            materials::MaterialKind,
            materials::MaterialUse,
            materials::TranslationDoubt,
            norms::FileLoss,
            norms::ClauseDoubt,
            release::Compared,
            release::ExtraGrant,
            release::CardState,
            release::CardDecision,
            release::RollBackTo,
            returned::ChapterGrade,
            returned::ReturnedNoteKind,
            returned::MatchedBy,
            returned::AuthorSaid,
            returned::NoteFate,
            returned::AgreementState,
            review::SchemeTrouble,
            rules::RuleOrigin,
            series::VolumeStanding,
            series::HandDown,
            series::SeriesVerdict,
            series::SeriesSettled,
            series::Reusable,
            settings::QuotaState,
            skills::SkillOrigin,
            skills::SkillUseMode,
            skills::Conversion,
            skills::SkillFlag,
            skills::LeftOutFile,
            skills::SkillLikeness,
            upkeep::UpkeepKind,
            upkeep::ConnectorKind,
            words::ListColumn,
            words::RowTrouble,
            workspace::Speaker,
            workspace::StepTool,
            workspace::WorkFolder,
            workspace::ProposalFate,
        }
        tagged {
            order::GapWhy,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{collections::BTreeSet, fs, path::Path};

    use super::*;

    /// 源码里每写一个固定取值，清单里就要有它。
    #[test]
    fn nothing_is_left_off_the_list() {
        fn sources(dir: &Path, found: &mut Vec<String>) {
            for entry in fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    sources(&path, found);
                } else if path.extension().is_some_and(|end| end == "rs") {
                    found.push(fs::read_to_string(path).unwrap());
                }
            }
        }
        let mut files = Vec::new();
        sources(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut files,
        );
        let mut written = BTreeSet::new();
        for file in &files {
            // 宏的写法是先几行说明，再是名字和左花括号。
            for (start, _) in file
                .match_indices("\nnamed! {\n")
                .chain(file.match_indices("\ntagged! {\n"))
            {
                let mut lines = file[start + 1..].lines().skip(1);
                let name = lines.find(|line| !line.trim_start().starts_with("///"));
                let name = name.unwrap().trim().trim_end_matches(" {");
                assert!(written.insert(name.to_owned()), "{name} 写了两遍");
            }
        }
        // 不用宏写、自己给出 `ALL` 的两种。
        written.extend(["Operator".to_owned(), "WorkKind".to_owned()]);
        let listed: Vec<_> = every().into_iter().map(|one| one.name.to_owned()).collect();
        let unique: BTreeSet<_> = listed.iter().cloned().collect();
        assert_eq!(unique.len(), listed.len(), "清单里有重的");
        assert_eq!(unique, written);
    }

    #[test]
    fn every_value_has_a_name_of_its_own() {
        for Values { name, values } in every() {
            assert!(!values.is_empty(), "{name}");
            let unique: BTreeSet<_> = values.iter().collect();
            assert_eq!(unique.len(), values.len(), "{name}");
        }
        // 表里已经在用的几个名字，换了就对不上旧数据。
        let states = every().into_iter().find(|one| one.name == "TaskState");
        assert_eq!(
            states.unwrap().values,
            [
                "waiting",
                "running",
                "done",
                "done_with_gaps",
                "interrupted",
                "cancelled",
                "failed"
            ]
        );
    }
}
