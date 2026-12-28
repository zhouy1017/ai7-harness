//! 办事：系统保险箱、建书、导入导出、备份包、导入旧库。
//!
//! 保险箱的动作很短，当场办。别的短的放到一边办完就回话。长的各开一条线程，不挡读写，用“操作”
//! 报进度，做完才回话。取消请求和取消操作都叫得停；关闭时照样叫停，停稳了才关库。

use std::{
    future::Future,
    ops::ControlFlow,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use ai7_model::{http::Secret, vault::VaultError};
use ai7_protocol::{
    error::{Cancelled, ErrorKind, ServiceError},
    ids::{FileToken, RequestId},
    message::{FileAccess, Outcome},
    operation::{OperationKind, Progress},
    ops::{
        ActData, ActOp, backup::BackupScope, credential::SetCredential, materials::MaterialFrom,
        skills::SkillFrom,
    },
};
use tokio::{
    sync::{Notify, mpsc, oneshot},
    task::spawn_blocking,
};

use crate::{
    activity::{Stop, Stopper},
    backup,
    books::Books,
    events::{Events, Running},
    export,
    files::Files,
    import::{self, Imports},
    legacy, library,
    machine::{Machine, vault_failed},
    packages::{self, Packages},
    r3::{documents, settings},
    r4,
    reads::{Ready, opened, refused},
    trial::Trial,
};

#[derive(Clone)]
pub(crate) struct Acts {
    pub ready: Ready,
    pub events: Arc<Events>,
    pub trial: Arc<Trial>,
    pub machine: Arc<Machine>,
    pub files: Arc<Files>,
    pub imports: Arc<Imports>,
    pub packages: Arc<Packages>,
    /// 库整套换过了，或者哪一本换到一半：这个进程用不了它了，说一声，收尾退出，请壳重新启动。
    pub restart: Arc<Notify>,
    /// 没有别的用处，只为关闭时知道事情办完了没有。
    pub busy: mpsc::Sender<()>,
}

/// 一个长操作干活时手里的东西。
pub(crate) struct Job {
    pub books: Arc<Books>,
    pub events: Arc<Events>,
    pub trial: Arc<Trial>,
    stopped: Arc<AtomicBool>,
    running: Running,
    told: Option<Progress>,
    /// 说不出总数的活动过几下，和上一下是什么时候。
    beats: u32,
    beat: Instant,
}

/// 说不出做到百分之几的长活，隔这么久让进度动一下。要求是至少每秒一次。
const BEAT: Duration = Duration::from_millis(250);

impl Job {
    /// 走到了一步：磨蹭（只在测试里），看有没有叫停。
    pub(crate) fn stopped(&self) -> bool {
        self.trial.step();
        self.stopped.load(Ordering::Acquire)
    }

    /// 同上，说成存库那一层听得懂的。
    pub(crate) fn go(&self) -> ControlFlow<()> {
        if self.stopped() {
            ControlFlow::Break(())
        } else {
            ControlFlow::Continue(())
        }
    }

    /// 长活中间反复问的“还要不要做”。问得很勤，隔一阵才动一下进度。
    pub(crate) fn alive(&mut self) -> bool {
        if self.beat.elapsed() >= BEAT {
            self.beat();
        }
        !self.stopped.load(Ordering::Acquire)
    }

    /// 总数说不出来时的进度：只增不减，动了就是还在做。
    pub(crate) fn beat(&mut self) {
        self.beat = Instant::now();
        self.beats += 1;
        self.progress(self.beats, None);
    }

    /// 分几段做的：第 `part` 段（从 0 数）里做了多少。每段算一样长，只增不减。
    pub(crate) fn part(&mut self, (part, parts): (u32, u32), done: u32, total: u32) {
        const PART: u32 = 100;
        let within = u64::from(done.min(total)) * u64::from(PART) / u64::from(total.max(1));
        let now = part * PART + within as u32;
        let told = self.told.map_or(0, |told| told.done);
        self.progress(now.max(told), Some(parts * PART));
    }

    /// 报进度。和上次一样的不再报。
    pub(crate) fn progress(&mut self, done: u32, total: Option<u32>) {
        let now = Progress { done, total };
        if self.told != Some(now) {
            self.told = Some(now);
            self.running.progress(done, total);
        }
    }
}

impl Acts {
    /// 每一件事由谁办。域里的函数只管办，找文件、开库、报进度、叫停和回话都在这个文件里。
    pub(crate) async fn run(self, id: RequestId, op: ActOp, mut stop: Stop) {
        let to_restore = match &op {
            ActOp::BackupOpen(_) | ActOp::BackupClose(_) => true,
            ActOp::BackupRestore(asked) => asked.scope == BackupScope::Library,
            _ => false,
        };
        if !to_restore && let Some(error) = refused(&self.ready) {
            return self.answer(id, Err(error));
        }
        let done = match op {
            ActOp::CredentialWrite(SetCredential { account, secret }) => {
                let (account, secret) = (account.to_string(), Secret::new(secret.0));
                let done = match self.machine.vault() {
                    Ok(vault) => change(vault.write(&account, secret), stop).await,
                    Err(error) => Err(error),
                };
                done.map(|()| ActData::CredentialWrite)
            }
            ActOp::CredentialReplace(SetCredential { account, secret }) => {
                let (account, secret) = (account.to_string(), Secret::new(secret.0));
                let done = match self.machine.vault() {
                    Ok(vault) => change(vault.replace(&account, secret), stop).await,
                    Err(error) => Err(error),
                };
                done.map(|()| ActData::CredentialReplace)
            }
            ActOp::CredentialDelete(asked) => {
                let account = asked.account.to_string();
                let done = match self.machine.vault() {
                    Ok(vault) => change(vault.delete(&account), stop).await,
                    Err(error) => Err(error),
                };
                done.map(|()| ActData::CredentialDelete)
            }
            ActOp::BackupWrite(request) => {
                let kind = OperationKind::BackupWrite;
                let work = move |job: &mut Job| backup::write(job, &request);
                return self.long(id, stop, kind, work).await;
            }
            ActOp::BackupVerify(request) => {
                let kind = OperationKind::BackupVerify;
                let work = move |job: &mut Job| backup::verify(job, &request);
                return self.long(id, stop, kind, work).await;
            }
            ActOp::LegacyPreview(request) => {
                let kind = OperationKind::LegacyPreview;
                let work = move |job: &mut Job| legacy::preview(job, &request);
                return self.long(id, stop, kind, work).await;
            }
            ActOp::LegacyImport(request) => {
                let kind = OperationKind::LegacyImport;
                let work = move |job: &mut Job| legacy::import(job, &request);
                return self.long(id, stop, kind, work).await;
            }
            ActOp::CreateBook(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                if let Err(error) = books.usable() {
                    return self.answer(id, Err(error));
                }
                let work = move || library::create(&books, &request).map(|()| ActData::CreateBook);
                return self.short(id, work).await;
            }

            ActOp::ImportOpen(request) => {
                let (imports, file) = (self.imports.clone(), request.file);
                let work = move |job: &mut Job, file: &Path| {
                    import::open(job, &imports, &request, file).map(ActData::ImportOpen)
                };
                let (kind, access) = (OperationKind::ImportOpen, FileAccess::Read);
                return self.long_with(id, stop, kind, (file, access), work).await;
            }
            ActOp::ImportAdjust(request) => {
                let imports = self.imports.clone();
                let work = move || import::adjust(&imports, &request).map(ActData::ImportAdjust);
                return self.short(id, work).await;
            }
            ActOp::ImportConfirm(request) => {
                let imports = self.imports.clone();
                let work = move |job: &mut Job| {
                    import::confirm(job, &imports, &request).map(ActData::ImportConfirm)
                };
                let kind = OperationKind::ImportConfirm;
                return self.long(id, stop, kind, work).await;
            }
            ActOp::ImportClose(request) => {
                let imports = self.imports.clone();
                let work = move || import::close(&imports, &request).map(|()| ActData::ImportClose);
                return self.short(id, work).await;
            }

            ActOp::ExportPreview(request) => {
                let work =
                    move |job: &mut Job| export::preview(job, &request).map(ActData::ExportPreview);
                let kind = OperationKind::ExportPreview;
                return self.long(id, stop, kind, work).await;
            }
            ActOp::ExportWord(request) => {
                let to = request.to;
                let work = move |job: &mut Job, to: &Path| {
                    export::word(job, &request, to).map(ActData::ExportWord)
                };
                let (kind, access) = (OperationKind::ExportWord, FileAccess::Write);
                return self.long_with(id, stop, kind, (to, access), work).await;
            }

            ActOp::BackupOpen(request) => {
                let (packages, file) = (self.packages.clone(), request.file);
                let work = move |job: &mut Job, file: &Path| {
                    packages::open(job, &packages, &request, file).map(ActData::BackupOpen)
                };
                let (kind, access) = (OperationKind::BackupOpen, FileAccess::Read);
                return self.long_with(id, stop, kind, (file, access), work).await;
            }
            ActOp::BackupRestore(request) => {
                let packages = self.packages.clone();
                let work = move |job: &mut Job| {
                    packages::restore(job, &packages, &request).map(ActData::BackupRestore)
                };
                let kind = OperationKind::BackupRestore;
                return self.long(id, stop, kind, work).await;
            }
            ActOp::BackupClose(request) => {
                let packages = self.packages.clone();
                let work =
                    move || packages::close(&packages, &request).map(|()| ActData::BackupClose);
                return self.short(id, work).await;
            }
            ActOp::MergeOpen(request) => {
                let packages = self.packages.clone();
                let work = move |job: &mut Job| {
                    packages::open_merge(job, &packages, &request).map(ActData::MergeOpen)
                };
                let kind = OperationKind::MergeOpen;
                return self.long(id, stop, kind, work).await;
            }
            ActOp::MergeApply(request) => {
                let packages = self.packages.clone();
                let work = move |job: &mut Job| {
                    packages::apply_merge(job, &packages, &request).map(ActData::MergeApply)
                };
                let kind = OperationKind::MergeApply;
                return self.long(id, stop, kind, work).await;
            }

            ActOp::ExportDocument(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                let (files, to) = (self.files.clone(), request.to);
                let work = move || {
                    let export = |to: &Path| documents::export(&books, &request, to);
                    files.with(to, FileAccess::Write, export)?;
                    Ok(ActData::ExportDocument)
                };
                return self.short(id, work).await;
            }
            ActOp::TestConnection(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                // 只问不写，什么时候都停得下来。
                tokio::select! {
                    biased;
                    _ = stop.cancelled() => Err(cancelled()),
                    done = settings::test(&books, &self.machine, &request) => {
                        done.map(ActData::TestConnection)
                    }
                }
            }

            ActOp::CorrectArchive(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                let work =
                    move || r4::review::correct(&books, &request).map(ActData::CorrectArchive);
                return self.short(id, work).await;
            }
            ActOp::PrepareDelivery(request) => {
                let work = move |job: &mut Job| {
                    r4::delivery::prepare(job, &request).map(ActData::PrepareDelivery)
                };
                let kind = OperationKind::DeliveryPrepare;
                return self.long(id, stop, kind, work).await;
            }
            ActOp::ExportDelivery(request) => {
                let to = request.to;
                let work = move |job: &mut Job, to: &Path| {
                    r4::delivery::export(job, &request, to).map(|()| ActData::ExportDelivery)
                };
                let (kind, access) = (OperationKind::DeliveryExport, FileAccess::Write);
                return self.long_with(id, stop, kind, (to, access), work).await;
            }
            ActOp::ExportFindings(request) => {
                let to = request.to;
                let work = move |job: &mut Job, to: &Path| {
                    r4::delivery::export_findings(job, &request, to).map(ActData::ExportFindings)
                };
                let (kind, access) = (OperationKind::FindingsExport, FileAccess::Write);
                return self.long_with(id, stop, kind, (to, access), work).await;
            }
            ActOp::ExportMaintenance(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                let (files, to) = (self.files.clone(), request.to);
                let work = move || {
                    let work = |to: &Path| r4::delivery::export_maintenance(&books, &request, to);
                    files
                        .with(to, FileAccess::Write, work)
                        .map(|()| ActData::ExportMaintenance)
                };
                return self.short(id, work).await;
            }
            ActOp::OpenNorm(request) => {
                let file = request.file;
                let work = move |job: &mut Job, file: &Path| {
                    r4::norms::open(job, &request, file).map(ActData::OpenNorm)
                };
                let (kind, access) = (OperationKind::NormsOpen, FileAccess::Read);
                return self.long_with(id, stop, kind, (file, access), work).await;
            }
            ActOp::OpenWordFile(request) => {
                let file = request.file;
                let work = move |job: &mut Job, file: &Path| {
                    r4::words::open(job, &request, file).map(ActData::OpenWordFile)
                };
                let (kind, access) = (OperationKind::WordsOpen, FileAccess::Read);
                return self.long_with(id, stop, kind, (file, access), work).await;
            }
            ActOp::AddMaterial(request) => {
                let kind = OperationKind::MaterialsAdd;
                let file = match request.from {
                    MaterialFrom::File { file } => Some(file),
                    MaterialFrom::Pasted { .. } => None,
                };
                let Some(file) = file else {
                    let work = move |job: &mut Job| {
                        r4::materials::add(job, &request, None).map(ActData::AddMaterial)
                    };
                    return self.long(id, stop, kind, work).await;
                };
                let work = move |job: &mut Job, file: &Path| {
                    r4::materials::add(job, &request, Some(file)).map(ActData::AddMaterial)
                };
                return self
                    .long_with(id, stop, kind, (file, FileAccess::Read), work)
                    .await;
            }
            ActOp::PlaceMaterial(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                let work =
                    move || r4::materials::place(&books, &request).map(|()| ActData::PlaceMaterial);
                return self.short(id, work).await;
            }
            ActOp::AddExample(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                let (files, file) = (self.files.clone(), request.file);
                let work = move || {
                    let work = |file: &Path| r4::materials::add_example(&books, &request, file);
                    files
                        .with(file, FileAccess::Read, work)
                        .map(ActData::AddExample)
                };
                return self.short(id, work).await;
            }
            ActOp::OpenSkill(request) => {
                let kind = OperationKind::SkillsOpen;
                let file = match request.from {
                    SkillFrom::File { file } | SkillFrom::Folder { folder: file } => Some(file),
                    SkillFrom::Address { .. } => None,
                };
                let Some(file) = file else {
                    let work = move |job: &mut Job| {
                        r4::skills::open(job, &request, None).map(ActData::OpenSkill)
                    };
                    return self.long(id, stop, kind, work).await;
                };
                let work = move |job: &mut Job, file: &Path| {
                    r4::skills::open(job, &request, Some(file)).map(ActData::OpenSkill)
                };
                return self
                    .long_with(id, stop, kind, (file, FileAccess::Read), work)
                    .await;
            }
            ActOp::ExportSkill(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                let (files, to) = (self.files.clone(), request.to);
                let work = move || {
                    let work = |to: &Path| r4::skills::export(&books, &request, to);
                    files
                        .with(to, FileAccess::Write, work)
                        .map(|()| ActData::ExportSkill)
                };
                return self.short(id, work).await;
            }
            ActOp::CaptureSkill(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                let work =
                    move || r4::skills::capture(&books, &request).map(|()| ActData::CaptureSkill);
                return self.short(id, work).await;
            }
            ActOp::OpenReturned(request) => {
                let imports = self.imports.clone();
                let file = request.file;
                let work = move |job: &mut Job, file: &Path| {
                    r4::returned::open(job, &imports, &request, file).map(ActData::OpenReturned)
                };
                let (kind, access) = (OperationKind::ReturnedOpen, FileAccess::Read);
                return self.long_with(id, stop, kind, (file, access), work).await;
            }
            ActOp::AdjustReturned(request) => {
                let imports = self.imports.clone();
                let work =
                    move || r4::returned::adjust(&imports, &request).map(ActData::AdjustReturned);
                return self.short(id, work).await;
            }
            ActOp::ConfirmReturned(request) => {
                let imports = self.imports.clone();
                let work = move |job: &mut Job| {
                    r4::returned::confirm(job, &imports, &request).map(ActData::ConfirmReturned)
                };
                let kind = OperationKind::ReturnedConfirm;
                return self.long(id, stop, kind, work).await;
            }
            ActOp::CloseReturned(request) => {
                let imports = self.imports.clone();
                let work = move || {
                    r4::returned::close(&imports, &request).map(|()| ActData::CloseReturned)
                };
                return self.short(id, work).await;
            }
            ActOp::DetectClients => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                tokio::select! {
                    biased;
                    _ = stop.cancelled() => Err(cancelled()),
                    done = r4::clients::detect(&books, &self.machine) => {
                        done.map(ActData::DetectClients)
                    }
                }
            }
            ActOp::SignInClient(request) => {
                let work = move |job: &mut Job| {
                    r4::clients::sign_in(job, &request).map(ActData::SignInClient)
                };
                let kind = OperationKind::ClientsSignIn;
                return self.long(id, stop, kind, work).await;
            }
            ActOp::CheckClient(request) => {
                let work = move |job: &mut Job| {
                    r4::clients::check(job, &request).map(ActData::CheckClient)
                };
                let kind = OperationKind::ClientsCheck;
                return self.long(id, stop, kind, work).await;
            }
            ActOp::InstallClient(request) => {
                let work = move |job: &mut Job| {
                    r4::clients::install(job, &request).map(ActData::InstallClient)
                };
                let kind = OperationKind::ClientsInstall;
                return self.long(id, stop, kind, work).await;
            }
            ActOp::TestSearch(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                tokio::select! {
                    biased;
                    _ = stop.cancelled() => Err(cancelled()),
                    done = r4::search::test(&books, &self.machine, &request) => {
                        done.map(ActData::TestSearch)
                    }
                }
            }
            ActOp::RefreshQuota(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                tokio::select! {
                    biased;
                    _ = stop.cancelled() => Err(cancelled()),
                    done = r4::settings::refresh_quota(&books, &self.machine, &request) => {
                        done.map(ActData::RefreshQuota)
                    }
                }
            }
            ActOp::RefreshModels(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                tokio::select! {
                    biased;
                    _ = stop.cancelled() => Err(cancelled()),
                    done = r4::settings::refresh_models(&books, &self.machine, &request) => {
                        done.map(ActData::RefreshModels)
                    }
                }
            }
            ActOp::ExportArchive(request) => {
                let to = request.to;
                let work = move |job: &mut Job, to: &Path| {
                    r4::inspect::export_archive(job, &request, to).map(|()| ActData::ExportArchive)
                };
                let (kind, access) = (OperationKind::InspectExportArchive, FileAccess::Write);
                return self.long_with(id, stop, kind, (to, access), work).await;
            }
            ActOp::WriteDiagnostics(request) => {
                let books = match self.books(&mut stop).await {
                    Ok(books) => books,
                    Err(error) => return self.answer(id, Err(error)),
                };
                let (files, to) = (self.files.clone(), request.to);
                let work = move || {
                    let work = |to: &Path| r4::inspect::diagnostics(&books, &request, to);
                    files
                        .with(to, FileAccess::Write, work)
                        .map(ActData::WriteDiagnostics)
                };
                return self.short(id, work).await;
            }
        };
        self.answer(id, done);
    }

    /// 等本社库开好。等的时候叫得停。
    async fn books(&self, stop: &mut Stop) -> Result<Arc<Books>, ServiceError> {
        tokio::select! {
            biased;
            _ = stop.cancelled() => Err(cancelled()),
            books = opened(self.ready.clone()) => books,
        }
    }

    /// 一会儿就办完的：不报进度，开了头就办到底。
    async fn short(
        self,
        id: RequestId,
        work: impl FnOnce() -> Result<ActData, ServiceError> + Send + 'static,
    ) {
        let busy = self.busy.clone();
        let done = spawn_blocking(move || {
            let _busy = busy;
            work()
        });
        self.answer(id, done.await.expect("办事的线程出了未处理的错误"));
    }

    /// 要用编辑选好的一个文件的长操作。不认得的令牌当场就说，不等库打开。
    async fn long_with(
        self,
        id: RequestId,
        stop: Stop,
        kind: OperationKind,
        (file, access): (FileToken, FileAccess),
        work: impl FnOnce(&mut Job, &Path) -> Result<ActData, ServiceError> + Send + 'static,
    ) {
        if let Err(error) = self.files.find(file, access) {
            return self.answer(id, Err(error));
        }
        let files = self.files.clone();
        let work = move |job: &mut Job| files.with(file, access, |path| work(job, path));
        self.long(id, stop, kind, work).await
    }

    async fn long(
        self,
        id: RequestId,
        mut stop: Stop,
        kind: OperationKind,
        work: impl FnOnce(&mut Job) -> Result<ActData, ServiceError> + Send + 'static,
    ) {
        let books = match self.books(&mut stop).await {
            Ok(books) => books,
            Err(error) => return self.answer(id, Err(error)),
        };
        let to_restore = matches!(
            kind,
            OperationKind::BackupOpen | OperationKind::BackupRestore
        );
        if !to_restore && let Err(error) = books.usable() {
            return self.answer(id, Err(error));
        }

        let stopped = Arc::new(AtomicBool::new(false));
        let stopper = Some(Stopper::Flag(stopped.clone()));
        let mut job = Job {
            books: books.clone(),
            events: self.events.clone(),
            trial: self.trial.clone(),
            stopped,
            running: Running::start(self.events.clone(), kind, stopper),
            told: None,
            beats: 0,
            beat: Instant::now(),
        };
        let operation = job.running.id();
        let (tell, mut told) = oneshot::channel();
        let busy = self.busy.clone();
        thread::Builder::new()
            .name("act".into())
            .spawn(move || {
                let _busy = busy;
                let done = work(&mut job);
                job.running.end(done.clone().map(Some));
                let _ = tell.send(done);
            })
            .expect("系统开不出线程");

        let done = tokio::select! {
            done = &mut told => done,
            _ = stop.cancelled() => {
                self.events.activity.cancel_own(operation).await;
                told.await
            }
        };
        self.answer(id, done.expect("办事的线程出了未处理的错误"));
        // 没办成也要看：库可能已经关掉了，或者只换一本、换到了一半。回话一定先送出去，见 `connection.rs` 的收尾。
        if books.shelf.must_restart() {
            self.restart.notify_one();
        }
    }

    fn answer(&self, id: RequestId, done: Result<ActData, ServiceError>) {
        let outcome = match done {
            Ok(data) => Outcome::Done { data },
            Err(error) => Outcome::Failed { error },
        };
        self.events.answer(id, outcome);
    }
}

/// 改保险箱。交出去以前取消的，确定没有改；交出去以后取消的，说不准。
async fn change(
    action: impl Future<Output = Result<(), VaultError>>,
    mut stop: Stop,
) -> Result<(), ServiceError> {
    let sent = AtomicBool::new(false);
    tokio::select! {
        biased;
        _ = stop.cancelled() => Err(if sent.load(Ordering::Acquire) {
            vault_failed(VaultError::Unconfirmed)
        } else {
            cancelled()
        }),
        done = async {
            sent.store(true, Ordering::Release);
            action.await
        } => done.map_err(vault_failed),
    }
}

fn cancelled() -> ServiceError {
    ErrorKind::Cancelled(Cancelled::NothingWritten).into()
}
