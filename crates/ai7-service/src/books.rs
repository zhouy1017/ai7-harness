//! 各本书的库什么时候开、什么时候关。
//!
//! 头一次用到一本书才打开它，要换新格式就报进度；这期间来的读写按先后排着，不耽误别的书。
//! 久不用的关掉，下次用到时再开。有人在用的不会关。

use std::{
    collections::{HashMap, hash_map::Entry},
    mem,
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, ServiceInterrupted},
    ids::BookId,
};
use ai7_store::{
    queue::{Store, Write},
    shelf::Shelf,
};
use tokio::sync::oneshot;

use crate::{
    events::Events,
    log::{self, Entry as Line},
    startup::upgrading,
};

pub(crate) struct Books {
    pub shelf: Shelf,
    events: Arc<Events>,
    state: Mutex<State>,
    /// 有一本开好了，或者关好了。
    settled: Condvar,
}

#[derive(Default)]
struct State {
    /// 用到过的书。
    homes: HashMap<BookId, Home>,
    closed: bool,
}

struct Home {
    /// 正在开或者正在关，来的都排在这里。平时是 `None`。
    waiting: Option<Vec<Work>>,
    open: bool,
    users: usize,
    last_used: Instant,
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
    pub(crate) fn new(shelf: Shelf, events: Arc<Events>) -> Self {
        Self {
            shelf,
            events,
            state: Mutex::default(),
            settled: Condvar::new(),
        }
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

    /// `Shelf` 自己开库时不报进度，所以先开一次：要换格式的在这时换好，随后就关掉。
    fn open(self: &Arc<Self>, book: BookId) {
        let dir = self.shelf.dir();
        let opened = upgrading(&self.events, Some(book), |on| dir.open_book(book, on));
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
            let busy = home.users > 0 || home.waiting.is_some();
            if home.open && !busy && home.last_used.elapsed() >= idle {
                home.open = false;
                home.waiting = Some(Vec::new());
                due.push(*book);
            }
        }
        drop(state);
        for book in due {
            self.shelf.book(book).close();
            log::write(&Line::BookClosed(book));
            self.settle(book, Ok(()));
        }
    }

    /// 不再开新的。等正在开的开好、排着的写入都做完，做完 `last`，全部关掉。
    pub(crate) fn close(
        &self,
        last: impl Fn(&mut Write<'_>) -> Result<(), ServiceError> + Send + 'static,
    ) -> Result<(), ServiceError> {
        let mut state = self.state.lock().unwrap();
        state.closed = true;
        let busy = |state: &mut State| state.homes.values().any(|home| home.waiting.is_some());
        drop(self.settled.wait_while(state, busy).unwrap());
        self.shelf.close(last)
    }
}
