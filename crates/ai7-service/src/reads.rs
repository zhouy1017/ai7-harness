//! 读操作。每个读各用一个只读连接，不等写入，也不互相等。

use std::sync::{Arc, Mutex};

use ai7_protocol::{
    error::ServiceError,
    message::{DataVersion, Outcome},
    ops::{ReadData, ReadOp, system::SystemStatus},
    write::{Interruption, WriteProgress, interrupted_write},
};
use ai7_store::{
    queue::{InterruptHandle, Reader},
    shelf::Shelf,
};
use tokio::{sync::watch, task::spawn_blocking};

/// 本社库打开了没有：还没有结果、开好了、打不开。
pub(crate) type Ready = watch::Receiver<Option<Result<(), ServiceError>>>;

/// 做一个读，直到做完，或者 `stop` 先到：那时打断正在执行的查询。
pub(crate) async fn run(
    shelf: Arc<Shelf>,
    mut ready: Ready,
    op: ReadOp,
    known: Option<DataVersion>,
    stop: impl Future<Output = Interruption>,
) -> Outcome {
    let query = Arc::new(Mutex::new(None::<InterruptHandle>));
    let running = query.clone();
    let read = async move {
        if op == ReadOp::SystemStatus {
            let status = SystemStatus {
                service_version: env!("CARGO_PKG_VERSION").into(),
            };
            return Ok((ReadData::SystemStatus(status), DataVersion(1)));
        }
        let opened = ready.wait_for(Option::is_some).await;
        opened
            .expect("写线程一定会说库开没开")
            .clone()
            .expect("等到有了才过来")?;
        spawn_blocking(move || from_store(&shelf, &op, &running))
            .await
            .expect("读线程出了未处理的错误")
    };
    tokio::select! {
        read = read => match read {
            Ok((_, version)) if known == Some(version) => Outcome::Unchanged { version },
            Ok((data, version)) => Outcome::Read { data, version },
            Err(error) => Outcome::Failed { error },
        },
        why = stop => {
            if let Some(query) = &*query.lock().unwrap() {
                query.interrupt();
            }
            interrupted_write(WriteProgress::NotWritten, why)
        }
    }
}

type Running = Mutex<Option<InterruptHandle>>;

fn from_store(
    shelf: &Shelf,
    op: &ReadOp,
    running: &Running,
) -> Result<(ReadData, DataVersion), ServiceError> {
    match op {
        ReadOp::SystemStatus => unreachable!("不经过库"),
        ReadOp::ManuscriptList => {
            let (list, version) = interruptible(running, shelf.library().read()?, |library| {
                ai7_manuscript::books::list(library)
            })?;
            Ok((ReadData::ManuscriptList(list), version))
        }
        ReadOp::Paragraphs(request) => {
            let book = ai7_manuscript::books::find(&*shelf.library().read()?, request.manuscript)?;
            let book = shelf.book(book);
            let (page, version) = interruptible(running, book.read()?, |book| {
                ai7_manuscript::books::paragraphs(book, request)
            })?;
            Ok((ReadData::Paragraphs(page), version))
        }
    }
}

/// 做一个查询，做的时候可以打断。连接还回去以前先收回打断的句柄，免得打断下一个借它的人。
fn interruptible<T>(
    running: &Running,
    mut reader: Reader<'_>,
    query: impl FnOnce(&mut Reader<'_>) -> T,
) -> T {
    *running.lock().unwrap() = Some(reader.get_interrupt_handle());
    let found = query(&mut reader);
    *running.lock().unwrap() = None;
    found
}
