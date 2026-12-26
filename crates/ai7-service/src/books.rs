//! 各本书的库什么时候开、什么时候关。
//!
//! 头一次用到一本书才打开它，要换新格式就报进度；这期间来的读写按先后排着，不耽误别的书。
//! 久不用的关掉，下次用到时再开。有人在用的不会关。
//!
//! 编辑离开一本书（换到另一本、停手一阵、关闭软件）时，把它的字数更新到书目上，见 `counts.rs`。

use std::{
    collections::{HashMap, hash_map::Entry},
    mem,
    sync::{Arc, Condvar, Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, ServiceInterrupted, StorageFailed},
    ids::BookId,
    message::{Area, PartitionVersion},
    ops::system::UnlistedBooks,
};
use ai7_store::{
    queue::{Store, Write, version},
    shelf::Shelf,
};
use tokio::sync::oneshot;

use crate::{
    counts,
    events::Events,
    log::{self, Entry as Line},
    startup::upgrading,
};

pub(crate) struct Books {
    /// 总库坏了的话，只拿它来恢复整个书库，别的都不要碰，见 [`usable`](Self::usable)。
    pub shelf: Shelf,
    broken: bool,
    /// 文件在、书目里却没有列的书。
    pub unlisted: Option<UnlistedBooks>,
    /// 建书一次只建一本：同一本来了两次，后一次要看得到前一次建好的。
    pub creating: Mutex<()>,
    events: Arc<Events>,
    state: Mutex<State>,
    /// 有一本开好了，或者关好了。
    settled: Condvar,
}

#[derive(Default)]
struct State {
    /// 用到过的书。
    homes: HashMap<BookId, Home>,
    /// 编辑现在在用的那一本。
    current: Option<BookId>,
    closed: bool,
}

struct Home {
    /// 正在开、正在关或者正在数字数，来的都排在这里。平时是 `None`。
    waiting: Option<Vec<Work>>,
    open: bool,
    users: usize,
    last_used: Instant,
}

impl Home {
    /// 让后来的先排着。已经有人这样做了就不行。做完要叫 [`Books::settle`]。
    fn pause(&mut self) -> bool {
        let free = self.waiting.is_none();
        if free {
            self.waiting = Some(Vec::new());
        }
        free
    }
}

type Work = Box<dyn FnOnce(Result<Using, ServiceError>) + Send>;

/// 正在用一本书。它在的时候，这本书的库不会因为久不用被关掉。
pub(crate) struct Using {
    books: Arc<Books>,
    book: BookId,
}

impl Using {
    pub(crate) fn store(&self) -> Arc<Store> {
        self.books.shelf.book(self.book)
    }

    /// 是编辑在用这本书，不是服务自己。
    pub(crate) fn visit(&self) {
        self.books.visit(self.book);
    }
}

impl Drop for Using {
    fn drop(&mut self) {
        let mut state = self.books.state.lock().unwrap();
        if let Some(home) = state.homes.get_mut(&self.book) {
            home.users -= 1;
            home.last_used = Instant::now();
        }
    }
}

impl Books {
    pub(crate) fn new(shelf: Shelf, events: Arc<Events>, unlisted: Option<UnlistedBooks>) -> Self {
        Self {
            shelf,
            broken: false,
            unlisted,
            creating: Mutex::default(),
            events,
            state: Mutex::default(),
            settled: Condvar::new(),
        }
    }

    /// 总库坏了的书库，留着好从备份恢复。
    pub(crate) fn broken(shelf: Shelf, events: Arc<Events>) -> Self {
        Self {
            broken: true,
            ..Self::new(shelf, events, None)
        }
    }

    /// 能不能照常读写。总库坏了就不能，只收恢复用的几件事。
    pub(crate) fn usable(&self) -> Result<(), ServiceError> {
        if self.broken {
            return Err(ErrorKind::StorageFailed(StorageFailed::Unreadable).into());
        }
        Ok(())
    }

    /// 书开好以后做 `work`，已经开着就当场做。同一本书先来的先做。打不开就把原因给它。
    pub(crate) fn with(
        self: &Arc<Self>,
        book: BookId,
        work: impl FnOnce(Result<Using, ServiceError>) + Send + 'static,
    ) {
        let mut state = self.state.lock().unwrap();
        if state.closed {
            drop(state);
            let closed = ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten);
            return work(Err(closed.into()));
        }
        match state.homes.entry(book) {
            Entry::Vacant(place) => {
                place.insert(Home {
                    waiting: Some(vec![Box::new(work)]),
                    open: true,
                    users: 0,
                    last_used: Instant::now(),
                });
                drop(state);
                let books = self.clone();
                thread::Builder::new()
                    .name("open-book".into())
                    .spawn(move || books.open(book))
                    .expect("系统开不出线程");
            }
            Entry::Occupied(mut home) => {
                let home = home.get_mut();
                home.open = true;
                match &mut home.waiting {
                    Some(waiting) => waiting.push(Box::new(work)),
                    None => {
                        home.users += 1;
                        drop(state);
                        work(Ok(self.using(book)));
                    }
                }
            }
        }
    }

    /// 等书开好。
    pub(crate) async fn get(self: &Arc<Self>, book: BookId) -> Result<Using, ServiceError> {
        let (tell, told) = oneshot::channel();
        self.with(book, move |using| {
            let _ = tell.send(using);
        });
        told.await.expect("开得成开不成都会说")
    }

    /// 同上，占着这个线程等。写线程和异步线程里不能叫。
    pub(crate) fn wait(self: &Arc<Self>, book: BookId) -> Result<Using, ServiceError> {
        let (tell, told) = mpsc::channel();
        self.with(book, move |using| {
            let _ = tell.send(using);
        });
        told.recv().expect("开得成开不成都会说")
    }

    /// 书目变了，通知界面去读新的。
    pub(crate) fn catalog_changed(&self) -> Result<(), ServiceError> {
        let version = version(&*self.shelf.library().read()?, None, Area::Catalog)?;
        self.events.data_changed(PartitionVersion {
            book: None,
            area: Area::Catalog,
            version,
        });
        Ok(())
    }

    /// 这本书的库刚换成了备份里的：通知界面把它全部重读，书目上的字数也重新数。
    ///
    /// 书已经换好了，这里没做成的只记日志：下次打开、离开这本书时会补上。
    pub(crate) fn replaced(self: &Arc<Self>, book: BookId) {
        const AREAS: [Area; 4] = [Area::Text, Area::Marks, Area::Versions, Area::Rules];
        let told = self.wait(book).and_then(|using| {
            let store = using.store();
            let reader = store.read()?;
            for area in AREAS {
                self.events.data_changed(PartitionVersion {
                    book: Some(book),
                    area,
                    version: version(&reader, Some(book), area)?,
                });
            }
            drop(reader);
            self.count(book);
            Ok(())
        });
        if let Err(error) = told {
            log::write(&Line::NotCounted(Some(book), &error));
        }
    }

    /// 编辑在用这本书。刚换过来的，记下时间，并更新刚离开的那一本的字数。
    fn visit(self: &Arc<Self>, book: BookId) {
        let mut state = self.state.lock().unwrap();
        if state.closed || state.current == Some(book) {
            return;
        }
        // 已经关掉的，关的时候数过了。
        let left = state.current.replace(book).filter(|left| {
            let home = state.homes.get_mut(left);
            home.is_some_and(|home| home.open && home.pause())
        });
        drop(state);
        let key = Some(book.to_string());
        self.shelf.library().low("book.opened", key, move |write| {
            ai7_manuscript::tally::opened(write, book)
        });
        if let Some(left) = left {
            let books = self.clone();
            thread::Builder::new()
                .name("count-book".into())
                .spawn(move || {
                    books.count(left);
                    books.settle(left, Ok(()));
                })
                .expect("系统开不出线程");
        }
    }

    /// 更新书目上的字数，变了就通知。这本书要开着。
    fn count(&self, book: BookId) {
        let library = self.shelf.library();
        let counted = counts::settle(library, &self.shelf.book(book), book);
        let told = counted.and_then(|changed| {
            if changed {
                self.catalog_changed()?;
            }
            Ok(())
        });
        if let Err(error) = told {
            log::write(&Line::NotCounted(Some(book), &error));
        }
    }

    /// `Shelf` 自己开库时不报进度，所以先开一次：要换格式的在这时换好，随后就关掉。
    fn open(self: &Arc<Self>, book: BookId) {
        let dir = self.shelf.dir();
        // 有一本换到了一半：要重启了，换完以前不去碰书库的文件。
        let opened = if self.shelf.must_restart() {
            Err(ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten).into())
        } else {
            upgrading(&self.events, Some(book), |on| dir.open_book(book, on))
        };
        self.settle(book, opened.map(drop));
    }

    /// 开好了，或者关好了：排着的按先后做，做完才让后来的直接用。没开成的，下次再试。
    fn settle(self: &Arc<Self>, book: BookId, opened: Result<(), ServiceError>) {
        loop {
            let mut state = self.state.lock().unwrap();
            let home = state.homes.get_mut(&book).expect("开关的时候不会拿走");
            let waiting = mem::take(home.waiting.as_mut().expect("开关的时候都排着"));
            if waiting.is_empty() {
                home.waiting = None;
                if opened.is_err() {
                    state.homes.remove(&book);
                }
                self.settled.notify_all();
                return;
            }
            if opened.is_ok() {
                home.users += waiting.len();
            }
            drop(state);
            for work in waiting {
                work(opened.clone().map(|()| self.using(book)));
            }
        }
    }

    /// 调用以前要先给 `users` 加一。
    fn using(self: &Arc<Self>, book: BookId) -> Using {
        let books = self.clone();
        Using { books, book }
    }

    /// 关掉 `idle` 这么久没有人用的。
    pub(crate) fn close_idle(self: &Arc<Self>, idle: Duration) {
        let mut state = self.state.lock().unwrap();
        let mut due = Vec::new();
        for (book, home) in &mut state.homes {
            let idle = home.users == 0 && home.last_used.elapsed() >= idle;
            if home.open && idle && home.pause() {
                home.open = false;
                due.push(*book);
            }
        }
        state.current = state.current.filter(|book| !due.contains(book));
        drop(state);
        for book in due {
            self.count(book);
            self.shelf.book(book).close();
            log::write(&Line::BookClosed(book));
            self.settle(book, Ok(()));
        }
    }

    /// 不再开新的。等正在开的开好、排着的写入都做完、字数更新好，做完 `last`，全部关掉。
    pub(crate) fn close(
        &self,
        last: impl Fn(&mut Write<'_>) -> Result<(), ServiceError> + Send + 'static,
    ) -> Result<(), ServiceError> {
        let mut state = self.state.lock().unwrap();
        state.closed = true;
        let busy = |state: &mut State| state.homes.values().any(|home| home.waiting.is_some());
        let state = self.settled.wait_while(state, busy).unwrap();
        // 整套换过了，都已经关好。这个进程怎么结束的，由重新启动它的壳来说明。
        if self.shelf.closed() {
            return Ok(());
        }
        let open = state.homes.iter().filter(|(_, home)| home.open);
        let open: Vec<_> = open.map(|(book, _)| *book).collect();
        drop(state);
        for book in open {
            self.count(book);
        }
        self.shelf.close(last)
    }
}
