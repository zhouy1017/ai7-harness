//! 高低两条道和写线程。
//!
//! 一批的做法：先取高优先的，有几个取几个，最多 64 个，不为凑批而等；有余量再带低优先的，
//! 带的途中来了高优先的就停下来先提交。每个请求各有保存点，失败只退自己。全批提交成功才回话。

use std::{
    collections::{BTreeMap, VecDeque},
    mem,
    path::PathBuf,
    sync::{Arc, Condvar, Mutex, OnceLock, mpsc},
    thread::{self, JoinHandle},
    time::Duration,
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, ServiceInterrupted},
    ids::WriteId,
};
use rusqlite::{Connection, TransactionBehavior};
use serde::Serialize;

use super::{Committed, Reader, Write, Writer, op_hash, outcome_unknown, readers::Readers};
use crate::{digest::Hash, not_written, unreadable};

/// 一批最多多少个。初值，待测。
const BATCH: usize = 64;
/// 低优先的最多排多少个，再来就丢最早的。初值，待测。
pub const LOW_LIMIT: usize = 1000;
/// 闲多久收拾一次日志。
const IDLE: Duration = Duration::from_secs(30);

type Change = Box<dyn Fn(&mut Write<'_>) -> Result<(), ServiceError> + Send>;
type Claim = Box<dyn FnOnce() -> bool + Send>;
type Done = Box<dyn FnOnce(Result<Committed, ServiceError>) + Send>;

/// 带写号的一次高优先写入。
pub struct Request<'a, Op> {
    pub write_id: WriteId,
    /// 参数。同一个写号再来，参数相同就拿回原回执，不同就报错。
    pub op: &'a Op,
    /// 轮到它时问一声还要不要做，回 `false` 就当没有来过，也不再叫 `done`。
    pub claim: Claim,
    /// 要做的事。同一批里别的写入把整个事务弄没了时会重做，所以要能再做一遍。
    pub change: Change,
    /// 写稳了，或者确定没有写成，才叫它。在写线程里叫，不能再等同一个库的写入。
    pub done: Done,
}

struct High {
    once: Option<(WriteId, Hash)>,
    /// 收尾的写，如回执和正常关闭：磁盘快满了也要写。
    finishing: bool,
    claim: Option<Claim>,
    change: Change,
    done: Done,
}

struct Low {
    kind: &'static str,
    key: Option<String>,
    change: Change,
}

#[derive(Default)]
struct Waiting {
    high: VecDeque<High>,
    low: VecDeque<Low>,
    /// 丢了、还没记进库里的。
    lost: BTreeMap<&'static str, u64>,
    closing: bool,
}

impl Waiting {
    fn lose(&mut self, kind: &'static str) {
        *self.lost.entry(kind).or_default() += 1;
    }
}

#[derive(Default)]
struct Lanes {
    waiting: Mutex<Waiting>,
    arrived: Condvar,
}

enum Next {
    Batch(Vec<High>, VecDeque<Low>),
    Idle,
    Closed,
}

impl Lanes {
    fn next(&self) -> Next {
        let mut waiting = self.waiting.lock().unwrap();
        while waiting.high.is_empty() && waiting.low.is_empty() {
            if waiting.closing {
                return Next::Closed;
            }
            let (back, timeout) = self.arrived.wait_timeout(waiting, IDLE).unwrap();
            waiting = back;
            if timeout.timed_out() && waiting.high.is_empty() && waiting.low.is_empty() {
                return Next::Idle;
            }
        }
        let high = waiting.high.len().min(BATCH);
        let low = waiting.low.len().min(BATCH - high);
        Next::Batch(
            waiting.high.drain(..high).collect(),
            waiting.low.drain(..low).collect(),
        )
    }

    fn high_is_waiting(&self) -> bool {
        !self.waiting.lock().unwrap().high.is_empty()
    }

    /// 没轮到的低优先写放回队头。
    fn put_back(&self, low: VecDeque<Low>) {
        let mut waiting = self.waiting.lock().unwrap();
        for one in low.into_iter().rev() {
            waiting.low.push_front(one);
        }
    }

    fn lose(&self, low: impl IntoIterator<Item = Low>) {
        let mut waiting = self.waiting.lock().unwrap();
        for one in low {
            waiting.lose(one.kind);
        }
    }

    /// 没能记进库里的数，放回来等下一批。
    fn lose_again(&self, lost: BTreeMap<&'static str, u64>) {
        let mut waiting = self.waiting.lock().unwrap();
        for (kind, count) in lost {
            *waiting.lost.entry(kind).or_default() += count;
        }
    }
}

/// 一个打开的库：一个写线程，加几条只读连接。
pub struct Store {
    lanes: Arc<Lanes>,
    readers: Readers,
    opened: Arc<OnceLock<Result<(), ServiceError>>>,
    writing: Mutex<Option<JoinHandle<()>>>,
}

impl Store {
    /// 开写线程，由它用 `open` 打开库。马上返回：打开可能要升级，不能让别人等。
    pub(crate) fn start(
        path: PathBuf,
        open: impl FnOnce() -> Result<Writer, ServiceError> + Send + 'static,
    ) -> Self {
        let lanes = Arc::new(Lanes::default());
        let opened = Arc::new(OnceLock::new());
        let (queue, tell) = (lanes.clone(), opened.clone());
        let writing = thread::Builder::new()
            .name("writer".into())
            .spawn(move || {
                let writer = open();
                let _ = tell.set(writer.as_ref().map(|_| ()).map_err(Clone::clone));
                match writer {
                    Ok(writer) => work(writer, &queue),
                    Err(error) => refuse_all(&error, &queue),
                }
            })
            .expect("系统开不出线程");
        Self {
            lanes,
            readers: Readers::new(path),
            opened,
            writing: Mutex::new(Some(writing)),
        }
    }

    /// 等到库开好。开不了就是原因。
    pub fn opened(&self) -> Result<(), ServiceError> {
        self.opened.wait().clone()
    }

    /// 已经知道开不了。还在开的不算。
    pub(crate) fn cannot_open(&self) -> bool {
        matches!(self.opened.get(), Some(Err(_)))
    }

    /// 有人叫过 [`close`](Self::close)。可能还在收尾。
    pub(crate) fn closed(&self) -> bool {
        self.lanes.waiting.lock().unwrap().closing
    }

    /// 借一条只读连接。只等库开好，不等写入。关掉以后借不到。
    pub fn read(&self) -> Result<Reader<'_>, ServiceError> {
        self.opened()?;
        self.readers.get()
    }

    /// 排一次带写号的高优先写入，不等结果。
    pub fn write<Op: Serialize>(&self, request: Request<'_, Op>) {
        self.push(High {
            once: Some((request.write_id, op_hash(request.op))),
            finishing: false,
            claim: Some(request.claim),
            change: request.change,
            done: request.done,
        });
    }

    /// 服务自己的收尾写入：高优先，磁盘快满了也做，等它写稳才返回。
    /// 不能在写线程里叫，会等到自己。
    pub fn finish<T: Send + 'static>(
        &self,
        change: impl Fn(&mut Write<'_>) -> Result<T, ServiceError> + Send + 'static,
    ) -> Result<T, ServiceError> {
        self.wait_for(true, change)
    }

    /// 服务自己的新写入：高优先，等它写稳才返回。磁盘快满了会被拒。
    pub fn run<T: Send + 'static>(
        &self,
        change: impl Fn(&mut Write<'_>) -> Result<T, ServiceError> + Send + 'static,
    ) -> Result<T, ServiceError> {
        self.wait_for(false, change)
    }

    fn wait_for<T: Send + 'static>(
        &self,
        finishing: bool,
        change: impl Fn(&mut Write<'_>) -> Result<T, ServiceError> + Send + 'static,
    ) -> Result<T, ServiceError> {
        let made = Arc::new(Mutex::new(None));
        let (tell, told) = mpsc::channel();
        let put = made.clone();
        self.push(High {
            once: None,
            finishing,
            claim: None,
            change: Box::new(move |write| {
                *put.lock().unwrap() = Some(change(write)?);
                Ok(())
            }),
            done: Box::new(move |done| {
                let _ = tell.send(done);
            }),
        });
        told.recv().expect("写线程一定会回话")?;
        let made = made.lock().unwrap().take();
        Ok(made.expect("写成了就有结果"))
    }

    /// 排一次低优先写入，不回话。种类和 `key` 都相同、还没轮到的，用新的换掉旧的；
    /// 不能合并的不给 `key`。排不下、写不成、磁盘快满时会丢，丢了几个看 [`lost`](Self::lost)。
    pub fn low(
        &self,
        kind: &'static str,
        key: Option<String>,
        change: impl Fn(&mut Write<'_>) -> Result<(), ServiceError> + Send + 'static,
    ) {
        let one = Low {
            kind,
            key,
            change: Box::new(change),
        };
        let mut waiting = self.lanes.waiting.lock().unwrap();
        if waiting.closing || self.cannot_open() {
            return waiting.lose(kind);
        }
        let same = waiting
            .low
            .iter_mut()
            .find(|old| old.kind == kind && old.key.is_some() && old.key == one.key);
        if let Some(old) = same {
            *old = one;
            return;
        }
        // 让路时放回来的会让它超出上限，所以可能不止丢一个。
        while waiting.low.len() >= LOW_LIMIT {
            let oldest = waiting.low.pop_front().expect("排满了");
            waiting.lose(oldest.kind);
        }
        waiting.low.push_back(one);
        self.lanes.arrived.notify_one();
    }

    /// 从建库到现在，每一类低优先写丢了多少。
    pub fn lost(&self) -> Result<BTreeMap<String, u64>, ServiceError> {
        let reader = self.read()?;
        let mut lost: BTreeMap<String, u64> = reader
            .prepare("SELECT kind, lost FROM dropped_writes")
            .and_then(|mut query| {
                query
                    .query_map([], |row| Ok((row.get(0)?, row.get::<_, i64>(1)? as u64)))?
                    .collect()
            })
            .map_err(unreadable)?;
        for (kind, count) in &self.lanes.waiting.lock().unwrap().lost {
            *lost.entry((*kind).to_owned()).or_default() += count;
        }
        Ok(lost)
    }

    /// 不再接新的，把排着的都做完，关掉库。以后再来的写入都会被告知没有写。
    pub fn close(&self) {
        self.lanes.waiting.lock().unwrap().closing = true;
        self.lanes.arrived.notify_one();
        // 先关读的，最后关写的那条才能把日志并回库里。
        self.readers.close();
        // 拿着锁等：两处同时关，都要等到真的关完才返回。
        let mut writing = self.writing.lock().unwrap();
        if let Some(writing) = writing.take() {
            writing.join().expect("写线程出了未处理的错误");
        }
    }

    /// 关掉，并等正在读的都读完。之后没有人开着这个文件。
    pub(crate) fn close_for_good(&self) -> Result<(), ServiceError> {
        self.close();
        self.readers.drain()
    }

    fn push(&self, high: High) {
        let mut waiting = self.lanes.waiting.lock().unwrap();
        if waiting.closing {
            drop(waiting);
            let closed = ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten);
            high.answer(Err(closed.into()));
            return;
        }
        waiting.high.push_back(high);
        self.lanes.arrived.notify_one();
    }
}

impl Drop for Store {
    fn drop(&mut self) {
        self.close();
    }
}

impl High {
    /// 还要不要做。只问一次，重做时不再问。
    fn claim(&mut self) -> bool {
        self.claim.take().is_none_or(|claim| claim())
    }

    fn change(&self, write: &mut Write<'_>) -> Result<Committed, ServiceError> {
        match &self.once {
            Some((write_id, op)) => write.once(*write_id, op, &*self.change),
            None => (self.change)(write).map(|()| Committed {
                receipt: None,
                fresh: true,
            }),
        }
    }

    /// 告诉它结果。已经撤走的不用告诉。
    fn answer(mut self, result: Result<Committed, ServiceError>) {
        if self.claim() {
            (self.done)(result);
        }
    }
}

fn refuse_all(error: &ServiceError, lanes: &Lanes) {
    loop {
        match lanes.next() {
            Next::Batch(high, low) => {
                high.into_iter()
                    .for_each(|one| one.answer(Err(error.clone())));
                lanes.lose(low);
            }
            Next::Idle => {}
            Next::Closed => return,
        }
    }
}

fn work(mut writer: Writer, lanes: &Lanes) {
    loop {
        match lanes.next() {
            Next::Batch(mut high, mut low) => {
                if let Some(full) = writer.disk_low() {
                    lanes.lose(low.drain(..));
                    let (finishing, new): (Vec<_>, Vec<_>) =
                        high.into_iter().partition(|one| one.finishing);
                    new.into_iter()
                        .for_each(|one| one.answer(Err(full.clone())));
                    high = finishing;
                }
                writer.batch(high, low, lanes);
            }
            Next::Idle => {
                writer.batch(Vec::new(), VecDeque::new(), lanes);
                writer.tidy();
            }
            Next::Closed => {
                writer.batch(Vec::new(), VecDeque::new(), lanes);
                return;
            }
        }
    }
}

impl Writer {
    fn batch(&mut self, high: Vec<High>, mut low: VecDeque<Low>, lanes: &Lanes) {
        let nothing_lost = lanes.waiting.lock().unwrap().lost.is_empty();
        if high.is_empty() && low.is_empty() && nothing_lost {
            return;
        }
        let transaction = match self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(transaction) => transaction,
            Err(error) => {
                let error = not_written(error);
                high.into_iter()
                    .for_each(|one| one.answer(Err(error.clone())));
                return lanes.lose(low);
            }
        };

        let mut tried = Vec::with_capacity(high.len());
        let mut high = high.into_iter();
        for mut one in high.by_ref() {
            if !one.claim() {
                continue;
            }
            let result = apart(&transaction, |write| one.change(write));
            tried.push((one, result));
            if transaction.is_autocommit() {
                break;
            }
        }
        while !transaction.is_autocommit()
            && !lanes.high_is_waiting()
            && let Some(one) = low.pop_front()
        {
            if apart(&transaction, |write| (one.change)(write)).is_err() {
                lanes.lose([one]);
            }
        }
        lanes.put_back(low);

        // 磁盘写满这类错误会让数据库把整个事务退掉，前面做成的也没了。它们没有错，各自重做一遍。
        if transaction.is_autocommit() {
            drop(transaction);
            for (one, result) in tried {
                match result {
                    Ok(_) => self.batch(vec![one], VecDeque::new(), lanes),
                    Err(error) => one.answer(Err(error)),
                }
            }
            for one in high {
                self.batch(vec![one], VecDeque::new(), lanes);
            }
            return;
        }

        let noted = note_losses(&transaction, lanes);
        let committed = transaction.commit().map_err(outcome_unknown);
        if committed.is_err() {
            lanes.lose_again(noted);
        }
        for (one, result) in tried {
            // 自己没做成的，提交成不成都是没写。
            let result = result.and_then(|done| committed.clone().map(|()| done));
            one.answer(result);
        }
    }
}

/// 在自己的保存点里做，没做成就只退自己。
fn apart<T>(
    transaction: &Connection,
    change: impl FnOnce(&mut Write<'_>) -> Result<T, ServiceError>,
) -> Result<T, ServiceError> {
    transaction
        .execute_batch("SAVEPOINT one")
        .map_err(not_written)?;
    let result = change(&mut Write::on(transaction)).and_then(|done| {
        transaction
            .execute_batch("RELEASE one")
            .map_err(not_written)
            .map(|()| done)
    });
    if result.is_err() && !transaction.is_autocommit() {
        transaction
            .execute_batch("ROLLBACK TO one; RELEASE one")
            .map_err(not_written)?;
    }
    result
}

/// 把丢了几个记进库里。返回记了的，提交不成要放回去。
fn note_losses(transaction: &Connection, lanes: &Lanes) -> BTreeMap<&'static str, u64> {
    let lost = mem::take(&mut lanes.waiting.lock().unwrap().lost);
    let noted = apart(transaction, |write| {
        for (kind, count) in &lost {
            write
                .execute(
                    "INSERT INTO dropped_writes (kind, lost) VALUES (?1, ?2)
                     ON CONFLICT DO UPDATE SET
                         lost = lost + excluded.lost, last_at = excluded.last_at",
                    (kind, *count as i64),
                )
                .map_err(not_written)?;
        }
        Ok(())
    });
    if noted.is_ok() {
        return lost;
    }
    lanes.lose_again(lost);
    BTreeMap::new()
}
