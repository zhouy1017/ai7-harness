//! 读操作。每个读各用一个只读连接，不等写入，也不互相等。

use std::sync::{Arc, Mutex};

use ai7_manuscript::books;
use ai7_protocol::{
    error::ServiceError,
    ids::{BookId, ManuscriptId},
    message::{DataVersion, Outcome},
    ops::{
        ReadData, ReadOp,
        credential::{CredentialAccount, CredentialStatus},
        system::{DataState, SystemStatus},
    },
    write::{WriteProgress, interrupted_write},
};
use ai7_store::{
    migrate::LIBRARY,
    queue::{InterruptHandle, Reader},
};
use rusqlite::Connection;
use tokio::{
    sync::{mpsc, watch},
    task::spawn_blocking,
    time::sleep,
};

use crate::{
    activity::{AGAIN, Stop},
    books::{Books, Using},
    events::Events,
    import::{self, Imports},
    legacy, library,
    machine::{Machine, credential_status, recorded},
    manuscript, marks,
    packages::{self, Packages},
    r3::{asides, documents, findings, review, rules, settings, tasks, usage::UsageJournal},
    trial::Trial,
    versions,
};

/// 本社库打开了没有：还没有结果、开好了、打不开。
pub(crate) type Ready = watch::Receiver<Option<Result<Arc<Books>, ServiceError>>>;

/// 等到本社库开好或者确定开不了。
pub(crate) async fn opened(mut ready: Ready) -> Result<Arc<Books>, ServiceError> {
    let opened = ready.wait_for(Option::is_some).await;
    let opened = opened.expect("分发线程一定会说库开没开");
    opened.clone().expect("等到有了才过来")
}

/// 总库坏了，只收恢复用的几件事：别的为什么不行。库还没有开好时不知道，等开好了再说。
pub(crate) fn refused(ready: &Ready) -> Option<ServiceError> {
    match &*ready.borrow() {
        Some(Ok(books)) => books.usable().err(),
        _ => None,
    }
}

/// 每个读都要用的。
#[derive(Clone)]
pub(crate) struct Reads {
    pub ready: Ready,
    pub events: Arc<Events>,
    pub trial: Arc<Trial>,
    pub machine: Arc<Machine>,
    pub imports: Arc<Imports>,
    pub packages: Arc<Packages>,
    /// 没有别的用处，只为关闭时知道还有没有正在读的。
    pub busy: mpsc::Sender<()>,
}

/// 读到的东西，和它的版本号。
pub(crate) type Found<T> = Result<(T, DataVersion), ServiceError>;

/// 找好了地方，就差读了。
type Read = Box<dyn FnOnce() -> Found<ReadData> + Send>;
/// 要先有 `T` 才能读。
type ReadWith<T> = Box<dyn FnOnce(&T) -> Found<ReadData> + Send>;

/// 一个读要去哪里读，到了那里怎么读。
enum Plan {
    /// 不在库里，在服务自己手上。不等库打开。
    Here(Read),
    Library(ReadWith<Reading>),
    Book(Which, ReadWith<InBook>),
}

enum Which {
    /// 编辑正在用的那本书。
    Of(ManuscriptId),
    /// 只是看一眼，不算在用。
    Glance(BookId),
}

/// 读的时候手里有的。
pub(crate) struct Reading {
    pub books: Arc<Books>,
    pub machine: Arc<Machine>,
    pub trial: Arc<Trial>,
    pub query: Arc<Query>,
}

impl Reading {
    /// 在本社库上查。取消和超时都打断得了。
    pub(crate) fn library<T>(
        &self,
        read: impl FnOnce(&mut Connection) -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        self.query
            .on(self.books.shelf.library().read()?, |library| read(library))
    }
}

/// 读一本书的时候手里有的。这本书已经开好了。
pub(crate) struct InBook {
    pub reading: Reading,
    using: Using,
}

impl InBook {
    /// 在这本书自己的库上查。取消和超时都打断得了。
    pub(crate) fn read<T>(
        &self,
        read: impl FnOnce(&mut Connection) -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        self.reading
            .query
            .on(self.using.store().read()?, |book| read(book))
    }
}

/// 名字是协议里的那一种，内容是读到的。
fn named<T>(name: fn(T) -> ReadData, found: Found<T>) -> Found<ReadData> {
    found.map(|(data, version)| (name(data), version))
}

fn here<S: Send + Sync + 'static, A: Send + 'static, T: 'static>(
    held: &Arc<S>,
    asked: A,
    read: fn(&S, &A) -> Found<T>,
    name: fn(T) -> ReadData,
) -> Plan {
    let held = held.clone();
    Plan::Here(Box::new(move || named(name, read(&held, &asked))))
}

fn library<A: Send + 'static, T: 'static>(
    asked: A,
    read: fn(&Reading, &A) -> Found<T>,
    name: fn(T) -> ReadData,
) -> Plan {
    Plan::Library(Box::new(move |reading| named(name, read(reading, &asked))))
}

fn book<A: Send + 'static, T: 'static>(
    manuscript: ManuscriptId,
    asked: A,
    read: fn(&InBook, &A) -> Found<T>,
    name: fn(T) -> ReadData,
) -> Plan {
    let read = move |book: &InBook| named(name, read(book, &asked));
    Plan::Book(Which::Of(manuscript), Box::new(read))
}

fn glance<A: Send + 'static, T: 'static>(
    book: BookId,
    asked: A,
    read: fn(&InBook, &A) -> Found<T>,
    name: fn(T) -> ReadData,
) -> Plan {
    let read = move |book: &InBook| named(name, read(book, &asked));
    Plan::Book(Which::Glance(book), Box::new(read))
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
        if let Some(error) = refused(&self.ready) {
            return Outcome::Failed { error };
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
        let query = Arc::new(Query::default());
        let ready = tokio::select! {
            ready = self.find(op, &query) => ready,
            why = stop.cancelled() => return stopped(why),
        };
        let read = match ready {
            Ok(read) => read,
            Err(error) => return Outcome::Failed { error },
        };
        let mut read = spawn_blocking(move || {
            // 函数里的都放掉以后才算读完了。
            let _busy = self.busy;
            read()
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
        let (data, unlisted) = match &*self.ready.borrow() {
            None => (DataState::Preparing, None),
            Some(Ok(books)) if books.usable().is_err() => (DataState::RestoreOnly, None),
            Some(Ok(books)) => (DataState::Ready, books.unlisted.clone()),
            Some(Err(_)) => (DataState::Unavailable, None),
        };
        let (operations, changes) = self.events.operations();
        let status = SystemStatus {
            service_version: env!("CARGO_PKG_VERSION").into(),
            library_format: LIBRARY.latest(),
            data,
            unlisted,
            operations,
        };
        // `data` 只会从“正在准备”变成另外几种之一，长操作的清单每变一次加一，所以只增不减。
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
        let books = opened(self.ready.clone()).await?;
        books.usable()?;
        Ok(books)
    }

    /// 把要用的库开好，只差读。
    async fn find(&self, op: ReadOp, query: &Arc<Query>) -> Result<Read, ServiceError> {
        let reading = async || {
            Ok::<_, ServiceError>(Reading {
                books: self.books().await?,
                machine: self.machine.clone(),
                trial: self.trial.clone(),
                query: query.clone(),
            })
        };
        match self.plan(op) {
            Plan::Here(read) => Ok(read),
            Plan::Library(read) => {
                let reading = reading().await?;
                Ok(Box::new(move || read(&reading)))
            }
            Plan::Book(which, read) => {
                let reading = reading().await?;
                let (books, busy) = (reading.books.clone(), self.busy.clone());
                let visit = matches!(which, Which::Of(_));
                // 书目里没有的书不去开它的库，免得开出一个空的来。
                let listed = spawn_blocking(move || {
                    let _busy = busy;
                    let library = books.shelf.library().read()?;
                    match which {
                        Which::Of(manuscript) => books::find(&library, manuscript),
                        Which::Glance(book) => books::get(&library, book).map(|_| book),
                    }
                });
                let book = listed.await.expect("读线程出了未处理的错误")?;
                let using = reading.books.get(book).await?;
                if visit {
                    using.visit();
                }
                let book = InBook { reading, using };
                Ok(Box::new(move || read(&book)))
            }
        }
    }

    /// 每一种读在哪里、由谁读。域里的函数只管读，找库、打断、比版本都在这个文件里。
    fn plan(&self, op: ReadOp) -> Plan {
        use ReadData as D;
        use ReadOp as R;
        match op {
            R::SystemStatus | R::CredentialStatus(_) => unreachable!("在 `run` 里做完了"),

            R::Books(asked) => library(asked, library::books, D::Books),
            R::Book(asked) => library(asked, library::book, D::Book),
            R::People(asked) => library(asked, library::people, D::People),
            R::Credits(asked) => library(asked, library::credits, D::Credits),
            R::SeriesList(asked) => library(asked, library::series, D::SeriesList),
            R::BookRemoval(asked) => glance(asked.book, asked, library::removal, D::BookRemoval),

            R::Paragraphs(asked) => book(
                asked.manuscript,
                asked,
                manuscript::paragraphs,
                D::Paragraphs,
            ),
            R::TextChanges(asked) => {
                book(asked.manuscript, asked, manuscript::changes, D::TextChanges)
            }
            R::Outline(asked) => book(asked.manuscript, asked, manuscript::outline, D::Outline),
            R::Find(asked) => book(asked.manuscript, asked, manuscript::find, D::Find),
            R::EditHistory(asked) => {
                book(asked.manuscript, asked, manuscript::history, D::EditHistory)
            }
            R::Image(asked) => book(asked.manuscript, asked, manuscript::image, D::Image),

            R::Versions(asked) => book(asked.manuscript, asked, versions::list, D::Versions),
            R::Rounds(asked) => book(asked.manuscript, asked, versions::rounds, D::Rounds),
            R::VersionText(asked) => book(asked.manuscript, asked, versions::text, D::VersionText),
            R::CompareVersions(asked) => book(
                asked.manuscript,
                asked,
                versions::compare,
                D::CompareVersions,
            ),
            R::CompareChapter(asked) => book(
                asked.manuscript,
                asked,
                versions::compare_chapter,
                D::CompareChapter,
            ),
            R::Restores(asked) => book(asked.manuscript, asked, versions::restores, D::Restores),
            R::RestorePreview(asked) => book(
                asked.manuscript,
                asked,
                versions::restore_preview,
                D::RestorePreview,
            ),
            R::ReturnPreview(asked) => book(
                asked.manuscript,
                asked,
                versions::return_preview,
                D::ReturnPreview,
            ),
            R::RoundRemoval(asked) => book(
                asked.manuscript,
                asked,
                versions::round_removal,
                D::RoundRemoval,
            ),

            R::Marks(asked) => book(asked.manuscript, asked, marks::page, D::Marks),
            R::NextMark(asked) => book(asked.manuscript, asked, marks::next, D::NextMark),
            R::MarkCounts(asked) => book(asked.manuscript, asked, marks::counts, D::MarkCounts),
            R::MarkDecisions(asked) => {
                book(asked.manuscript, asked, marks::decisions, D::MarkDecisions)
            }
            R::MarkReplies(asked) => book(asked.manuscript, asked, marks::replies, D::MarkReplies),

            R::ImportChapters(asked) => {
                here(&self.imports, asked, import::chapters, D::ImportChapters)
            }
            R::ImportIssues(asked) => here(&self.imports, asked, import::issues, D::ImportIssues),
            R::ImportText(asked) => here(&self.imports, asked, import::text, D::ImportText),
            R::ImportReceipt(asked) => {
                book(asked.manuscript, asked, import::receipt, D::ImportReceipt)
            }

            R::MergeBooks(asked) => {
                here(&self.packages, asked, packages::merge_books, D::MergeBooks)
            }
            R::MergeConflicts(asked) => here(
                &self.packages,
                asked,
                packages::merge_conflicts,
                D::MergeConflicts,
            ),

            R::LegacyFind(asked) => library(asked, legacy::look, D::LegacyFind),

            // 看任务不等于在编那本书：任务页列着各本书的，点开一个不把它算成刚处理过。
            R::Tasks(asked) => match asked.book {
                Some(book) => glance(book, asked, tasks::page, D::Tasks),
                None => library(asked, tasks::everywhere, D::Tasks),
            },
            R::TaskCounts(asked) => match asked.book {
                Some(book) => glance(book, asked, tasks::counts, D::TaskCounts),
                None => library(asked, tasks::counts_everywhere, D::TaskCounts),
            },
            R::Task(asked) => glance(asked.book, asked, tasks::one, |one| D::Task(Box::new(one))),
            R::TaskOrders(asked) => glance(asked.book, asked, tasks::orders, D::TaskOrders),
            R::PreviewTask(asked) => book(asked.manuscript, asked, tasks::preview, D::PreviewTask),
            R::Sends(asked) => glance(asked.book, asked, tasks::sends, D::Sends),
            R::Usage(asked) => glance(asked.book, asked, UsageJournal::summary, D::Usage),

            R::Schemes(asked) => library(asked, review::schemes, D::Schemes),
            R::Findings(asked) => book(asked.manuscript, asked, findings::page, D::Findings),
            R::FindingCounts(asked) => {
                book(asked.manuscript, asked, findings::counts, D::FindingCounts)
            }
            R::Coverage(asked) => book(asked.manuscript, asked, findings::coverage, D::Coverage),
            R::ChapterCoverage(asked) => book(
                asked.manuscript,
                asked,
                findings::chapters,
                D::ChapterCoverage,
            ),
            R::Gaps(asked) => book(asked.manuscript, asked, findings::gaps, D::Gaps),

            R::Documents(asked) => book(asked.manuscript, asked, documents::page, D::Documents),
            R::Document(asked) => book(asked.manuscript, asked, documents::one, |one| {
                D::Document(Box::new(one))
            }),
            R::DocumentVersions(asked) => book(
                asked.manuscript,
                asked,
                documents::versions,
                D::DocumentVersions,
            ),
            R::Affected(asked) => book(asked.manuscript, asked, documents::affected, D::Affected),
            R::Asides(asked) => book(asked.manuscript, asked, asides::page, D::Asides),

            R::Brief(asked) => book(asked.manuscript, asked, rules::brief, D::Brief),
            R::BookRules(asked) => book(asked.manuscript, asked, rules::page, D::BookRules),
            R::Settings => library((), settings::read, D::Settings),
            R::Providers => library((), settings::providers, D::Providers),
        }
    }
}

/// 一个正在执行的查询，和打断它的办法。
#[derive(Default)]
pub(crate) struct Query(Mutex<Stopping>);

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

    pub(crate) fn stopped(&self) -> bool {
        self.0.lock().unwrap().asked
    }
}
