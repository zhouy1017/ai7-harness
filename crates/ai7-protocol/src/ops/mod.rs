//! 按功能域列出的操作。一个域一个文件，读、写、办事分开登记。
//!
//! 还没有做的操作由服务答 `NOT_IMPLEMENTED`，形状在这里已经定好：做的时候只换服务那一边。

pub mod asides;
pub mod backup;
pub mod credential;
pub mod documents;
pub mod export;
pub mod findings;
pub mod import;
pub mod legacy;
pub mod library;
pub mod manuscript;
pub mod marks;
pub mod restore;
pub mod review;
pub mod rules;
pub mod settings;
pub mod system;
pub mod tasks;
pub mod versions;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{page::Page, work::status::OrderStatus};

/// 一种操作在协议里的名字只写一遍：在线上的、日志里的都是它。
macro_rules! operations {
    ($(#[$about:meta])* $list:ident { $($(#[$doc:meta])* $name:literal $op:ident $(($params:ty))?,)* }) => {
        $(#[$about])*
        #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
        #[serde(tag = "name", content = "params", deny_unknown_fields)]
        pub enum $list {
            $($(#[$doc])* #[serde(rename = $name)] $op $(($params))?,)*
        }

        impl $list {
            /// 协议里的名字。
            pub fn name(&self) -> &'static str {
                match self {
                    $(Self::$op { .. } => $name,)*
                }
            }
        }
    };
}

/// 结果，名字与操作相同。
macro_rules! results {
    ($(#[$about:meta])* $list:ident { $($name:literal $op:ident $(($value:ty))?,)* }) => {
        $(#[$about])*
        #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
        #[serde(tag = "name", content = "value")]
        pub enum $list {
            $(#[serde(rename = $name)] $op $(($value))?,)*
        }
    };
}

operations! {
    /// 读操作。
    ReadOp {
        "system.status" SystemStatus,

        "library.books" Books(library::ReadBooks),
        "library.book" Book(library::ReadBook),
        "library.people" People(library::ReadPeople),
        "library.credits" Credits(library::ReadCredits),
        "library.series" SeriesList(library::ReadSeries),
        "library.removal" BookRemoval(library::ReadBook),

        "manuscript.paragraphs" Paragraphs(manuscript::ReadParagraphs),
        /// 从手里的版本到现在改了哪几段。
        "manuscript.changes" TextChanges(manuscript::ReadTextChanges),
        "manuscript.outline" Outline(manuscript::ReadOutline),
        "manuscript.find" Find(manuscript::FindInManuscript),
        "manuscript.history" EditHistory(manuscript::ReadEditHistory),
        /// 原件里的一张图。原件收下就不改，版本号恒为 0。
        "manuscript.image" Image(manuscript::ReadImage),

        "versions.list" Versions(versions::ReadVersions),
        "versions.rounds" Rounds(versions::ReadRounds),
        "versions.text" VersionText(versions::ReadVersionText),
        "versions.compare" CompareVersions(versions::CompareVersions),
        "versions.compare_chapter" CompareChapter(versions::CompareChapter),
        "versions.restores" Restores(versions::ReadRestores),
        "versions.restore_preview" RestorePreview(versions::ReadRestorePreview),
        "versions.return_preview" ReturnPreview(versions::ReadReturnPreview),
        "versions.round_removal" RoundRemoval(versions::ReadRoundRemoval),

        "marks.page" Marks(marks::ReadMarks),
        "marks.next" NextMark(marks::ReadNextMark),
        "marks.counts" MarkCounts(marks::ReadMarkCounts),
        "marks.decisions" MarkDecisions(marks::ReadMarkThread),
        "marks.replies" MarkReplies(marks::ReadMarkThread),

        /// 下面几样读还没确认的导入，版本号是第几次调整。
        "import.chapters" ImportChapters(import::ReadImport),
        "import.issues" ImportIssues(import::ReadImport),
        "import.text" ImportText(import::ReadImportText),
        "import.receipt" ImportReceipt(import::ReadImportReceipt),

        /// 合并的预览算好就不变，版本号恒为 0。
        "merge.books" MergeBooks(restore::ReadMerge),
        "merge.conflicts" MergeConflicts(restore::ReadMerge),

        /// 这个账号的密钥填了没有。版本号恒为 0，每次都回现查的结果；不要放在周期性的路径上。
        "credential.status" CredentialStatus(credential::CredentialAccount),
        /// 找旧版的库，连同上次有没有没导完的。版本号恒为 0。
        "legacy.find" LegacyFind(legacy::FindLegacy),

        "tasks.page" Tasks(tasks::ReadTasks),
        "tasks.counts" TaskCounts(tasks::ReadTaskCounts),
        "tasks.one" Task(tasks::ReadTask),
        "tasks.orders" TaskOrders(tasks::ReadTaskOrders),
        /// 开始以前看一眼，见 [`tasks::TaskPreview`]。
        "tasks.preview" PreviewTask(tasks::PreviewTask),
        "tasks.sends" Sends(tasks::ReadSends),
        "tasks.usage" Usage(tasks::ReadUsage),

        "review.schemes" Schemes(review::ReadSchemes),

        "findings.page" Findings(findings::ReadFindings),
        "findings.counts" FindingCounts(findings::ReadFindingCounts),
        "coverage.book" Coverage(findings::ReadCoverage),
        "coverage.chapters" ChapterCoverage(findings::ReadChapterCoverage),
        "coverage.gaps" Gaps(findings::ReadGaps),

        "documents.page" Documents(documents::ReadDocuments),
        "documents.one" Document(documents::ReadDocument),
        "documents.versions" DocumentVersions(documents::ReadDocumentVersions),
        "documents.affected" Affected(documents::ReadAffected),

        "asides.page" Asides(asides::ReadAsides),

        "brief.read" Brief(rules::ReadBrief),
        "rules.book" BookRules(rules::ReadBookRules),

        "settings.read" Settings,
        "settings.providers" Providers,
    }
}

results! {
    /// 读操作的结果，名字与操作相同。
    ReadData {
        "system.status" SystemStatus(system::SystemStatus),

        "library.books" Books(Page<library::BookSummary>),
        "library.book" Book(library::BookDetail),
        "library.people" People(Page<library::Person>),
        "library.credits" Credits(Page<library::Credit>),
        "library.series" SeriesList(Page<library::Series>),
        "library.removal" BookRemoval(library::RemovalImpact),

        "manuscript.paragraphs" Paragraphs(manuscript::ParagraphPage),
        "manuscript.changes" TextChanges(manuscript::TextChanges),
        "manuscript.outline" Outline(Page<manuscript::OutlineItem>),
        "manuscript.find" Find(manuscript::FoundInManuscript),
        "manuscript.history" EditHistory(manuscript::EditHistory),
        "manuscript.image" Image(manuscript::OriginalImage),

        "versions.list" Versions(Page<versions::Version>),
        "versions.rounds" Rounds(Page<versions::Round>),
        "versions.text" VersionText(Page<manuscript::Paragraph>),
        "versions.compare" CompareVersions(Page<versions::ChapterDifference>),
        "versions.compare_chapter" CompareChapter(Page<versions::ParagraphDifference>),
        "versions.restores" Restores(Vec<versions::Restored>),
        "versions.restore_preview" RestorePreview(versions::RestorePreview),
        "versions.return_preview" ReturnPreview(versions::ReturnPreview),
        "versions.round_removal" RoundRemoval(versions::RoundRemoval),

        "marks.page" Marks(Page<marks::Mark>),
        "marks.next" NextMark(Option<marks::Mark>),
        "marks.counts" MarkCounts(marks::MarkCounts),
        "marks.decisions" MarkDecisions(Page<marks::MarkDecision>),
        "marks.replies" MarkReplies(Page<marks::MarkReply>),

        "import.chapters" ImportChapters(Page<import::ImportChapter>),
        "import.issues" ImportIssues(Page<import::ImportIssue>),
        "import.text" ImportText(import::ImportText),
        "import.receipt" ImportReceipt(import::ImportReceipt),

        "merge.books" MergeBooks(Page<restore::MergeBook>),
        "merge.conflicts" MergeConflicts(Page<restore::MergeConflict>),

        "credential.status" CredentialStatus(credential::CredentialStatus),
        "legacy.find" LegacyFind(legacy::LegacyFound),

        "tasks.page" Tasks(Page<tasks::TaskSummary>),
        "tasks.counts" TaskCounts(tasks::TaskCounts),
        "tasks.one" Task(Box<tasks::TaskDetail>),
        "tasks.orders" TaskOrders(Page<OrderStatus>),
        "tasks.preview" PreviewTask(tasks::TaskPreview),
        "tasks.sends" Sends(Page<tasks::SendRecord>),
        "tasks.usage" Usage(tasks::UsageSummary),

        "review.schemes" Schemes(review::Schemes),

        "findings.page" Findings(Page<findings::Finding>),
        "findings.counts" FindingCounts(findings::FindingCounts),
        "coverage.book" Coverage(findings::Coverage),
        "coverage.chapters" ChapterCoverage(Page<findings::ChapterCoverage>),
        "coverage.gaps" Gaps(Page<findings::CoverageGap>),

        "documents.page" Documents(Page<documents::DocumentSummary>),
        "documents.one" Document(Box<documents::DocumentDetail>),
        "documents.versions" DocumentVersions(Page<documents::DocumentVersion>),
        "documents.affected" Affected(Page<documents::AffectedPlace>),

        "asides.page" Asides(Page<asides::Aside>),

        "brief.read" Brief(rules::BriefNow),
        "rules.book" BookRules(Page<rules::BookRule>),

        "settings.read" Settings(settings::Settings),
        "settings.providers" Providers(settings::Providers),
    }
}

operations! {
    /// 写操作。结果都是 `WriteReceipt`；新对象的标识由发起方生成，放在参数里。
    ///
    /// 同一个写入标识再来时，比参数写成 JSON 后的摘要：相同就返回原回执，不同就报 `WRITE_ID_REUSED`。
    /// 所以参数里不放顺序不定的集合。
    WriteOp {
        "library.change_book" ChangeBook(library::ChangeBook),
        "library.rename_person" RenamePerson(library::RenamePerson),
        "library.shelve_book" ShelveBook(library::ShelveBook),

        "manuscript.commit_edit" CommitEdit(manuscript::CommitEdit),
        "manuscript.undo" Undo(manuscript::UndoEdit),
        "manuscript.replace_all" ReplaceAll(manuscript::ReplaceAll),

        "versions.save" SaveVersion(versions::SaveVersion),
        "versions.restore" RestoreVersion(versions::RestoreVersion),
        "versions.return" ReturnFromRestore(versions::ReturnFromRestore),
        "versions.remove_round" RemoveRound(versions::RemoveRound),

        "marks.add" AddMarks(marks::AddMarks),
        "marks.change" ChangeMarks(marks::ChangeMarks),

        /// 记下一个新任务就算写成，做由服务接着做。
        "tasks.start" StartTask(tasks::StartTask),
        /// 续做、立即继续、取消、换线路、确认重发。
        "tasks.change" ChangeTask(tasks::ChangeTask),

        "review.choose_scheme" ChooseScheme(review::ChooseScheme),

        "documents.save" SaveDocument(documents::SaveDocument),
        "documents.save_version" SaveDocumentVersion(documents::SaveDocumentVersion),
        "documents.restore" RestoreDocument(documents::RestoreDocument),
        "documents.score" ChangeScore(documents::ChangeScore),

        "asides.save" SaveRewrite(asides::SaveRewrite),
        "asides.adopt" AdoptRewrite(asides::AdoptRewrite),
        "asides.discard" DiscardAside(asides::DiscardAside),

        "brief.save" SaveBrief(rules::SaveBrief),
        "brief.set_standard" SetStandard(rules::SetStandard),
        "rules.save" SaveBookRules(rules::SaveBookRules),
        "rules.remove" RemoveBookRules(rules::RemoveBookRules),

        "settings.change" ChangeSettings(settings::ChangeSettings),
    }
}

operations! {
    /// 办事：动的不只是库里的一次写入（系统保险箱、磁盘上的文件、导入、恢复、建书）。
    ///
    /// 和写操作不同：没有写号，不按时限停，服务和前端都不自动重发。长的会用“操作”报进度，
    /// 做完才回话。没等到回话时，先查现在的状态，再决定要不要重来。页面刷新以后没等到的回话，
    /// 在 [`system::SystemStatus::operations`] 里。
    ActOp {
        /// 新建一本书。同一个书号再来一次，只有一本。
        "library.create_book" CreateBook(library::CreateBook),

        "import.open" ImportOpen(import::OpenImport),
        "import.adjust" ImportAdjust(import::AdjustImport),
        "import.confirm" ImportConfirm(import::ConfirmImport),
        "import.close" ImportClose(import::CloseImport),

        /// 导出以前看一眼。要把整本照样做一遍，长稿件超过读的时限，所以是办事：报进度，叫得停。
        /// 只看不写，随便重来几次。
        "export.preview" ExportPreview(export::PreviewExport),
        "export.word" ExportWord(export::ExportWord),

        /// 写入一把新密钥。已经是同一把就算成功，是另一把则不动它。
        "credential.write" CredentialWrite(credential::SetCredential),
        /// 换掉已有的密钥。
        "credential.replace" CredentialReplace(credential::SetCredential),
        /// 删掉密钥，本来就没有也算成功。
        "credential.delete" CredentialDelete(credential::CredentialAccount),

        "backup.write" BackupWrite(backup::WriteBackup),
        /// 整个核一遍一个备份包。
        "backup.verify" BackupVerify(backup::VerifyBackup),
        /// 打开一个备份包，看里面有什么，准备恢复或合并。
        "backup.open" BackupOpen(restore::OpenBackup),
        "backup.restore" BackupRestore(restore::RestoreBackup),
        "backup.close" BackupClose(restore::ClosePackage),
        "merge.open" MergeOpen(restore::OpenMerge),
        "merge.apply" MergeApply(restore::ApplyMerge),

        /// 导入以前看一眼，只读。
        "legacy.preview" LegacyPreview(legacy::LegacyFolder),
        /// 导入。停下或者断了以后再叫一次，接着做。
        "legacy.import" LegacyImport(legacy::LegacyFolder),

        /// 导出一版文档。很快，不报进度。
        "documents.export" ExportDocument(documents::ExportDocument),
        /// 测一个账号能不能用。只问不写，随便重来几次。
        "settings.test" TestConnection(settings::TestConnection),
    }
}

results! {
    /// 办事的结果，名字与操作相同。
    ActData {
        "library.create_book" CreateBook,

        "import.open" ImportOpen(import::ImportPreview),
        "import.adjust" ImportAdjust(import::ImportPreview),
        "import.confirm" ImportConfirm(import::ImportReceipt),
        "import.close" ImportClose,

        "export.preview" ExportPreview(export::ExportPreview),
        "export.word" ExportWord(export::ExportedWord),

        "credential.write" CredentialWrite,
        "credential.replace" CredentialReplace,
        "credential.delete" CredentialDelete,

        "backup.write" BackupWrite(backup::BackupResult),
        "backup.verify" BackupVerify(backup::CheckedBackup),
        "backup.open" BackupOpen(restore::BackupPreview),
        "backup.restore" BackupRestore(restore::RestoredBackup),
        "backup.close" BackupClose,
        "merge.open" MergeOpen(restore::MergePreview),
        "merge.apply" MergeApply(restore::MergeReport),

        "legacy.preview" LegacyPreview(legacy::LegacyPreview),
        "legacy.import" LegacyImport(legacy::LegacyReport),

        "documents.export" ExportDocument,
        "settings.test" TestConnection(settings::ConnectionReport),
    }
}
