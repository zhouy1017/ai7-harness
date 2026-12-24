//! 读操作。每个读各用一个只读连接，不等写入，也不互相等。

use std::sync::{Arc, Mutex};

use ai7_protocol::{
    error::ServiceError,
    message::{DataVersion, Outcome},
    ops::{ReadData, ReadOp, system::SystemStatus},
    write::{Interruption, WriteProgress, interrupted_write},
};
use ai7_store::queue::{DataDir, InterruptHandle};
use tokio::{sync::watch, task::spawn_blocking};

/// 库打开了没有：还没有结果、开好了、打不开。
pub(crate) type Ready = watch::Receiver<Option<Result<(), ServiceError>>>;

/// 做一个读，直到做完，或者 `stop` 先到：那时打断正在执行的查询。
pub(crate) async fn run(
    data_dir: Arc<DataDir>,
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
        spawn_blocking(move || from_store(&data_dir, &op, &running))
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

fn from_store(
    data_dir: &DataDir,
    op: &ReadOp,
    running: &Mutex<Option<InterruptHandle>>,
) -> Result<(ReadData, DataVersion), ServiceError> {
    let mut connection = data_dir.open_reader()?;
    *running.lock().unwrap() = Some(connection.get_interrupt_handle());
    match op {
        ReadOp::SystemStatus => unreachable!("不经过库"),
        ReadOp::ManuscriptList => ai7_manuscript::books::list(&connection)
            .map(|(list, version)| (ReadData::ManuscriptList(list), version)),
        ReadOp::Paragraphs(request) => ai7_manuscript::books::paragraphs(&mut connection, request)
            .map(|(page, version)| (ReadData::Paragraphs(page), version)),
    }
}
