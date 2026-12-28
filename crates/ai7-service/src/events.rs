//! 发给对方的消息都从这里走：回话、通知，和长操作的进度。

use std::{
    sync::{Arc, Mutex},
    time::Instant,
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError},
    ids::{OperationId, RequestId, ServiceEpoch},
    message::{EventBody, Outcome, PartitionVersion, ServerMessage, ServiceEvent, ServiceResponse},
    operation::{Operation, OperationEnd, OperationKind, OperationStatus, Progress},
    ops::{
        ActData, clients::OperationOutput, system::OperationReport, tasks::TaskSummary,
        workspace::TalkPiece,
    },
};
use ai7_store::queue::Committed;
use tokio::sync::mpsc;

use crate::{
    activity::{Activity, Stopper},
    log::{self, Entry},
};

pub(crate) struct Events {
    epoch: ServiceEpoch,
    out: mpsc::UnboundedSender<ServerMessage>,
    pub activity: Activity,
    told: Mutex<Told>,
}

/// 通知到了哪里。
#[derive(Default)]
struct Told {
    seq: u64,
    /// 正在做的和最近结束的长操作，按开始的先后。页面刷新以后从 `system.status` 补看。
    operations: Vec<OperationReport>,
    /// 上面那份变过几次。
    changes: u64,
}

/// 结束了的长操作留多少个。初值。
const ENDED: usize = 16;

impl Told {
    fn note(&mut self, report: OperationReport) {
        self.changes += 1;
        let id = report.operation.id();
        let known = self.operations.iter_mut();
        match known.into_iter().find(|one| one.operation.id() == id) {
            Some(one) => *one = report,
            None => self.operations.push(report),
        }
        // 库坏了没有、换成新格式没有，不管隔了多久都要让编辑看到，不算在内。一本书最多各一条。
        let old = |one: &OperationReport| {
            let ended = matches!(one.operation.status(), OperationStatus::Ended { .. });
            let kind = one.operation.kind();
            let store = matches!(
                kind,
                OperationKind::CheckStore { .. } | OperationKind::UpgradeStore { .. }
            );
            ended && !store
        };
        if self.operations.iter().filter(|one| old(one)).count() > ENDED {
            let oldest = self.operations.iter().position(old);
            self.operations.remove(oldest.expect("刚数过有这么多"));
        }
    }
}

impl Events {
    pub(crate) fn new(
        epoch: ServiceEpoch,
        out: mpsc::UnboundedSender<ServerMessage>,
        activity: Activity,
    ) -> Self {
        Self {
            epoch,
            out,
            activity,
            told: Mutex::default(),
        }
    }

    /// 对方已经走了就没有人要了，写入的结果在回执表里。
    pub(crate) fn send(&self, message: ServerMessage) {
        let _ = self.out.send(message);
    }

    /// 回一个请求。没做成的在日志里记一条。
    pub(crate) fn answer(&self, id: RequestId, outcome: Outcome) {
        let asked = self.activity.finish(id);
        if let (Outcome::Failed { error }, Some((op, took))) = (&outcome, asked) {
            log::write(&Entry::Failed(op, took, error));
        }
        self.send(ServerMessage::Response(ServiceResponse { id, outcome }));
    }

    /// 回一次写入：先回话，再通知哪些数据变了。
    pub(crate) fn answer_write(&self, id: RequestId, done: Result<Committed, ServiceError>) {
        let (outcome, changed) = match done {
            Ok(done) => {
                let receipt = done.receipt.expect("带写号的都有回执");
                // 重发的写入没有新变化，不再通知。
                let changed = done.fresh.then(|| receipt.changed.clone());
                (Outcome::Written { receipt }, changed.unwrap_or_default())
            }
            Err(error) => (Outcome::Failed { error }, Vec::new()),
        };
        self.answer(id, outcome);
        self.tell(changed.into_iter().map(EventBody::DataChanged));
    }

    /// 服务自己改了数据，通知对方去读新的。
    pub(crate) fn data_changed(&self, changed: PartitionVersion) {
        self.tell([EventBody::DataChanged(changed)]);
    }

    /// 一个任务走到了这一步，清单里那一行跟着动，不用重读。增减、换组的另外算“任务”分区变了。
    ///
    /// 只告诉对方，不记下来：漏了的，对方重读清单就有。
    #[expect(dead_code, reason = "任务真的跑起来以后才有人叫，那时去掉这一行")]
    pub(crate) fn task(&self, task: TaskSummary) {
        self.tell([EventBody::Task(task)]);
    }

    /// 官方客户端安装、登录时说的一行，要先脱敏。只告诉对方，不记下来。
    #[expect(dead_code, reason = "装客户端、登录做好以后才有人叫，那时去掉这一行")]
    pub(crate) fn output(&self, line: OperationOutput) {
        self.tell([EventBody::Output(line)]);
    }

    /// 工作区里正在说的一段。以库里的为准，漏了的对方重读对话就有。
    #[expect(dead_code, reason = "工作区做好以后才有人叫，那时去掉这一行")]
    pub(crate) fn talk(&self, piece: TalkPiece) {
        self.tell([EventBody::Talk(piece)]);
    }

    fn tell(&self, bodies: impl IntoIterator<Item = EventBody>) {
        self.tell_with(&mut self.told.lock().unwrap(), bodies);
    }

    /// 拿着序号送完才放手，不然别的线程的通知会插到前面。
    fn tell_with(&self, told: &mut Told, bodies: impl IntoIterator<Item = EventBody>) {
        for body in bodies {
            told.seq += 1;
            self.send(ServerMessage::Event(ServiceEvent {
                epoch: self.epoch,
                seq: told.seq,
                body,
            }));
        }
    }

    /// 长操作有了进展：记下来，再通知。
    fn tell_operation(&self, operation: Operation, result: Option<ActData>) {
        let mut told = self.told.lock().unwrap();
        told.note(OperationReport {
            operation: operation.clone(),
            result,
        });
        self.tell_with(&mut told, [EventBody::Operation(operation)]);
    }

    /// 现在的长操作，和这份清单变过几次。
    pub(crate) fn operations(&self) -> (Vec<OperationReport>, u64) {
        let told = self.told.lock().unwrap();
        (told.operations.clone(), told.changes)
    }
}

/// 一个长操作，从开始到唯一的终态，每一步都通知对方。
pub(crate) struct Running {
    events: Arc<Events>,
    operation: Operation,
    since: Instant,
}

impl Running {
    /// `stop` 是叫停它的办法，没有就是不能取消。
    pub(crate) fn start(events: Arc<Events>, kind: OperationKind, stop: Option<Stopper>) -> Self {
        let id = OperationId::random();
        events.activity.begin_own(id, kind.name(), stop);
        let running = Self {
            events,
            operation: Operation::start(id, kind, None),
            since: Instant::now(),
        };
        running.tell(None);
        running
    }

    pub(crate) fn id(&self) -> OperationId {
        self.operation.id()
    }

    pub(crate) fn progress(&mut self, done: u32, total: Option<u32>) {
        let _ = self.operation.set_progress(Progress { done, total });
        self.tell(None);
    }

    /// 写下终态并返回它。办事办成的，结果也留一份，免得页面刷新以后没有人知道。
    pub(crate) fn end(mut self, done: Result<Option<ActData>, ServiceError>) -> OperationEnd {
        let cancelled = self.events.activity.finish_own(self.operation.id());
        let (end, result) = match done {
            Ok(result) => (OperationEnd::Succeeded, result),
            // 叫停得太晚，换库换到了一半：做没做成说不准，不能说成停下了、什么都没有动。
            Err(error) if cancelled && !matches!(error.kind, ErrorKind::OutcomeUnknown(_)) => {
                (OperationEnd::Cancelled, None)
            }
            Err(error) => (OperationEnd::Failed { error }, None),
        };
        let (kind, took) = (self.operation.kind(), self.since.elapsed());
        log::write(&Entry::Operation(kind, took, &end));
        let _ = self.operation.end(end.clone());
        self.tell(result);
        end
    }

    fn tell(&self, result: Option<ActData>) {
        self.events.tell_operation(self.operation.clone(), result);
    }
}
