//! 跨库的事：书库里记下，送到本社库。现在只有一种，书目上的字数和最近处理时间。
//!
//! 送不成的留在书库里，下次离开这本书、关闭或者开机时再送。都只记日志，不耽误别的。

use std::sync::{Arc, mpsc};

use ai7_manuscript::tally;
use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::BookId,
};
use ai7_store::{
    queue::{Store, Target, Write},
    relay::{self, Event},
};

use crate::{
    books::Books,
    log::{self, Entry},
};

/// 把这本书还没送的都送完；正文在上次数过以后变了，就重新数一遍送去。返回书目变了没有。
///
/// 要等两个库的写入，不能在写线程里叫。
pub(crate) fn settle(library: &Store, store: &Store, book: BookId) -> Result<bool, ServiceError> {
    let send = || relay::deliver(store, (library, Target::Library), apply);
    let waiting = send()?;
    let due = tally::due(&*library.read()?, &*store.read()?, book)?;
    let Some(manuscript) = due else {
        return Ok(waiting > 0);
    };
    store.finish(move |write| tally::post(write, book, manuscript))?;
    send()?;
    Ok(true)
}

/// 每一种事在本社库里怎么做。
fn apply(write: &mut Write<'_>, event: &Event) -> Result<(), ServiceError> {
    match event.kind.as_str() {
        tally::COUNTED => tally::apply(write, event),
        // 更新的软件记下的。
        _ => Err(ErrorKind::StorageFailed(StorageFailed::UnknownFormat).into()),
    }
}

/// 开机补投：上次没送完的，在接别的读写以前送完。没有关好的书可能还没数过，也一起补上。
pub(crate) fn deliver_waiting(books: &Arc<Books>, unclean: &[BookId]) {
    let waiting = books
        .shelf
        .library()
        .read()
        .and_then(|library| tally::undelivered(books.shelf.dir(), &library, unclean));
    let waiting = match waiting {
        Ok(waiting) => waiting,
        Err(error) => return log::write(&Entry::NotCounted(None, &error)),
    };
    for book in waiting {
        let (tell, told) = mpsc::channel();
        books.with(book, move |using| {
            let _ = tell.send(using);
        });
        let using = told.recv().expect("开得成开不成都会说");
        let done = using.and_then(|using| settle(books.shelf.library(), &using.store(), book));
        if let Err(error) = done {
            log::write(&Entry::NotCounted(Some(book), &error));
        }
    }
}
