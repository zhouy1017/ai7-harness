//! 读操作。每个读各用一个只读连接，不等写入，也不互相等。

use std::sync::{Arc, Mutex};

use ai7_protocol::{
    error::ServiceError,
    message::{DataVersion, Outcome},
    ops::{
        ReadData, ReadOp,
        credential::{CredentialAccount, CredentialStatus},
        legacy::FindLegacy,
        library::ReadBooks,
        manuscript::ReadParagraphs,
        system::{DataState, SystemStatus},
    },
    write::{WriteProgress, interrupted_write},
};
use ai7_store::{
    migrate::LIBRARY,
    queue::{InterruptHandle, Reader},
};
use tokio::{
    sync::{mpsc, watch},
    task::spawn_blocking,
    time::sleep,
};

use crate::{
    act::not_implemented,
    activity::{AGAIN, Stop},
    books::{Books, Using},
    events::Events,
    legacy,
    machine::{Machine, credential_status, recorded},
    trial::Trial,
};

/// 本社库打开了没有：还没有结果、开好了、打不开。
pub(crate) type Ready = watch::Receiver<Option<Result<Arc<Books>, ServiceError>>>;

/// 等到本社库开好或者确定开不了。
pub(crate) async fn opened(mut ready: Ready) -> Result<Arc<Books>, ServiceError> {
    let opened = ready.wait_for(Option::is_some).await;
    let opened = opened.expect("分发线程一定会说库开没开");
    opened.clone().expect("等到有了才过来")
}

/// 每个读都要用的。
#[derive(Clone)]
pub(crate) struct Reads {
    pub ready: Ready,
    pub events: Arc<Events>,
    pub trial: Arc<Trial>,
    pub machine: Arc<Machine>,
    /// 没有别的用处，只为关闭时知道还有没有正在读的。
    pub busy: mpsc::Sender<()>,
}

/// 找到了要读的库，还没有读。
enum Found {
    Books(Arc<Books>, ReadBooks),
    Paragraphs(Using, ReadParagraphs),
    OldLibrary(Arc<Books>, FindLegacy),
}

impl Reads {
    /// 做一个读，直到做完、被取消或者超时。停下时打断正在执行的查询。
    ///
    /// 时限从开始读算起：等库打开的时间不算，升级可能要几分钟，那时另有进度。
    pub(crate) async fn run(
        self,
        op: ReadOp,
        known: Option<DataVersion>,
        mut stop: Stop,
    ) -> Outcome {
        if op == ReadOp::SystemStatus {
            let (data, version) = self.status();
            return Outcome::Read { data, version };
        }
        let stopped = |why| interrupted_write(WriteProgress::NotWritten, why);
        if let ReadOp::CredentialStatus(asked) = op {
            // 查状态要等系统保险箱，是异步的，不进读线程。
            let books = tokio::select! {
                books = self.books() => books,
                why = stop.cancelled() => return stopped(why),
            };
            return match books {
                Ok(books) => tokio::select! {
                    status = self.credential(books, asked) => match status {
                        Ok(status) => Outcome::Read {
                            data: ReadData::CredentialStatus(status),
                            version: DataVersion(0),
                        },
                        Err(error) => Outcome::Failed { error },
                    },
                    why = stop.or_late() => stopped(why),
                },
                Err(error) => Outcome::Failed { error },
            };
        }
        let found = tokio::select! {
            found = self.find(op) => found,
            why = stop.cancelled() => return stopped(why),
        };
        let found = match found {
            Ok(found) => found,
            Err(error) => return Outcome::Failed { error },
        };

        let query = Arc::new(Query::default());
        let running = query.clone();
        let mut read = spawn_blocking(move || {
            // 函数里的都放掉以后才算读完了。
            let _busy = self.busy;
            read(found, &self.trial, &self.machine, &running)
        });
        tokio::select! {
            read = &mut read => match read.expect("读线程出了未处理的错误") {
                Ok((_, version)) if known == Some(version) => Outcome::Unchanged { version },
                Ok((data, version)) => Outcome::Read { data, version },
                Err(error) => Outcome::Failed { error },
            },
            why = stop.or_late() => {
                // 先回话，再一直打断到它停下：查询还没开始时打断它没有用。
                tokio::spawn(async move {
                    while !read.is_finished() {
                        query.stop();
                        sleep(AGAIN).await;
                    }
                });
                stopped(why)
            }
        }
    }

    fn status(&self) -> (ReadData, DataVersion) {
        let data = match &*self.ready.borrow() {
            None => DataState::Preparing,
            Some(Ok(_)) => DataState::Ready,
            Some(Err(_)) => DataState::Unavailable,
        };
        let (operations, changes) = self.events.operations();
        let status = SystemStatus {
            service_version: env!("CARGO_PKG_VERSION").into(),
            library_format: LIBRARY.latest(),
            data,
            operations,
        };
        // `data` 只会从“正在准备”变成另外两种之一，长操作的清单每变一次加一，所以只增不减。
        let opened = u64::from(data != DataState::Preparing);
        let version = DataVersion(1 + opened + changes);
        (ReadData::SystemStatus(status), version)
    }

    /// 现查，不缓存。库里记没记着这个账号，决定“没有”怎么说。
    async fn credential(
        &self,
        books: Arc<Books>,
        asked: CredentialAccount,
    ) -> Result<CredentialStatus, ServiceError> {
        let vault = self.machine.vault()?;
        let account = asked.account.to_string();
        let (library, wanted) = (books, account.clone());
        let busy = self.busy.clone();
        let known = spawn_blocking(move || {
            let _busy = busy;
            recorded(&*library.shelf.library().read()?, &wanted)
        });
        let known = known.await.expect("读线程出了未处理的错误")?;
        Ok(credential_status(vault.status(&account, known).await))
    }

    /// 等本社库开好。
    async fn books(&self) -> Result<Arc<Books>, ServiceError> {
        opened(self.ready.clone()).await
    }

    async fn find(&self, op: ReadOp) -> Result<Found, ServiceError> {
        match op {
            ReadOp::SystemStatus => unreachable!("不经过库"),
            ReadOp::CredentialStatus(_) => unreachable!("在 `run` 里做完了"),
            ReadOp::Books(request) => Ok(Found::Books(self.books().await?, request)),
            ReadOp::LegacyFind(asked) => Ok(Found::OldLibrary(self.books().await?, asked)),
            ReadOp::Paragraphs(request) => {
                let books = self.books().await?;
                let (library, manuscript) = (books.clone(), request.manuscript);
                let busy = self.busy.clone();
                let book = spawn_blocking(move || {
                    let _busy = busy;
                    ai7_manuscript::books::find(&*library.shelf.library().read()?, manuscript)
                });
                let book = book.await.expect("读线程出了未处理的错误")?;
                let using = books.get(book).await?;
                using.visit();
                Ok(Found::Paragraphs(using, request))
            }
            ReadOp::Book(_)
            | ReadOp::People(_)
            | ReadOp::Credits(_)
            | ReadOp::SeriesList(_)
            | ReadOp::BookRemoval(_)
            | ReadOp::TextChanges(_)
            | ReadOp::Outline(_)
            | ReadOp::Find(_)
            | ReadOp::EditHistory(_)
            | ReadOp::Image(_)
            | ReadOp::Versions(_)
            | ReadOp::Rounds(_)
            | ReadOp::VersionText(_)
            | ReadOp::CompareVersions(_)
            | ReadOp::CompareChapter(_)
            | ReadOp::Restores(_)
            | ReadOp::RestorePreview(_)
            | ReadOp::ReturnPreview(_)
            | ReadOp::RoundRemoval(_)
            | ReadOp::Marks(_)
            | ReadOp::NextMark(_)
            | ReadOp::MarkCounts(_)
            | ReadOp::MarkDecisions(_)
            | ReadOp::MarkReplies(_)
            | ReadOp::ImportChapters(_)
            | ReadOp::ImportIssues(_)
            | ReadOp::ImportText(_)
            | ReadOp::ImportReceipt(_)
            | ReadOp::ExportPreview(_)
            | ReadOp::MergeBooks(_)
            | ReadOp::MergeConflicts(_) => Err(not_implemented()),
        }
    }
}

fn read(
    found: Found,
    trial: &Trial,
    machine: &Machine,
    query: &Query,
) -> Result<(ReadData, DataVersion), ServiceError> {
    match found {
        Found::Books(books, request) => {
            let (page, version) = query.on(books.shelf.library().read()?, |library| {
                trial.before_list(library, || query.stopped())?;
                ai7_manuscript::books::page(library, &request)
            })?;
            Ok((ReadData::Books(page), version))
        }
        Found::Paragraphs(book, request) => {
            let (page, version) = query.on(book.store().read()?, |book| {
                ai7_manuscript::books::paragraphs(book, &request)
            })?;
            Ok((ReadData::Paragraphs(page), version))
        }
        Found::OldLibrary(books, asked) => {
            let unfinished = query.on(books.shelf.library().read()?, |library| {
                legacy::unfinished(library)
            })?;
            let found = legacy::find(asked.folder.as_deref(), &machine.old_libraries);
            let data = legacy::found(found, unfinished);
            Ok((ReadData::LegacyFind(data), DataVersion(0)))
        }
    }
}

/// 一个正在执行的查询，和打断它的办法。
#[derive(Default)]
struct Query(Mutex<Stopping>);

#[derive(Default)]
struct Stopping {
    asked: bool,
    handle: Option<InterruptHandle>,
}

impl Query {
    /// 在这条连接上做查询。连接还回去以前先收回打断的办法，免得打断下一个借它的人。
    fn on<T>(&self, mut reader: Reader<'_>, query: impl FnOnce(&mut Reader<'_>) -> T) -> T {
        self.0.lock().unwrap().handle = Some(reader.get_interrupt_handle());
        let found = query(&mut reader);
        self.0.lock().unwrap().handle = None;
        found
    }

    fn stop(&self) {
        let mut stopping = self.0.lock().unwrap();
        stopping.asked = true;
        if let Some(handle) = &stopping.handle {
            handle.interrupt();
        }
    }

    fn stopped(&self) -> bool {
        self.0.lock().unwrap().asked
    }
}
