//! 正在做什么：取消、退出记录和日志都看它。只记操作的名字，不记参数。

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, TryLockError,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use ai7_protocol::{
    ids::{OperationId, RequestId},
    message::Call,
    write::Interruption,
};
use ai7_store::{queue::InterruptHandle, runs::Detail};
use tokio::{sync::oneshot, time::sleep};

/// 打断一个查询，隔多久再打断一次。
pub(crate) const AGAIN: Duration = Duration::from_millis(5);

#[derive(Clone, Default)]
pub struct Activity(Arc<Mutex<Doing>>);

#[derive(Default)]
struct Doing {
    last_op: Option<&'static str>,
    /// 还没有回话的请求。
    requests: HashMap<RequestId, Asked>,
    /// 服务自己在做的长操作。
    own: HashMap<OperationId, Own>,
}

struct Asked {
    op: &'static str,
    since: Instant,
    read: bool,
    cancel: Option<oneshot::Sender<()>>,
}

struct Own {
    /// 没有就是停不下来。
    stop: Option<Stopper>,
    cancelled: bool,
}

/// 叫停一个长操作的办法。
pub(crate) enum Stopper {
    /// 打断正在执行的查询。要隔一会儿再打断一次，直到它停下。
    Query(InterruptHandle),
    /// 举一次旗，干活的人走到下一步时看见。
    Flag(Arc<AtomicBool>),
}

impl Activity {
    /// 记下一个请求。
    pub(crate) fn begin(&self, id: RequestId, call: &Call, limit_ms: u32) -> Stop {
        let (cancel, cancelled) = oneshot::channel();
        let mut doing = self.0.lock().unwrap();
        doing.last_op = Some(call.name());
        let asked = Asked {
            op: call.name(),
            since: Instant::now(),
            // 写一定做完；读和办事在关闭时叫停。
            read: !matches!(call, Call::Write { .. }),
            cancel: Some(cancel),
        };
        doing.requests.insert(id, asked);
        Stop {
            cancelled,
            limit_ms,
        }
    }

    /// 这个请求有结果了。返回它是什么操作、用了多久。
    pub(crate) fn finish(&self, id: RequestId) -> Option<(&'static str, Duration)> {
        let asked = self.0.lock().unwrap().requests.remove(&id)?;
        Some((asked.op, asked.since.elapsed()))
    }

    pub(crate) fn cancel(&self, id: RequestId) {
        if let Some(asked) = self.0.lock().unwrap().requests.get_mut(&id) {
            asked.stop();
        }
    }

    /// 要关了，正在读的和正在办的事都停下。
    pub(crate) fn stop_reads(&self) {
        let mut doing = self.0.lock().unwrap();
        doing
            .requests
            .values_mut()
            .filter(|asked| asked.read)
            .for_each(Asked::stop);
    }

    pub(crate) fn begin_own(&self, id: OperationId, name: &'static str, stop: Option<Stopper>) {
        let mut doing = self.0.lock().unwrap();
        doing.last_op = Some(name);
        let cancelled = false;
        doing.own.insert(id, Own { stop, cancelled });
    }

    /// 长操作做完了。返回它是不是被叫停的。
    pub(crate) fn finish_own(&self, id: OperationId) -> bool {
        let own = self.0.lock().unwrap().own.remove(&id);
        own.is_some_and(|own| own.cancelled)
    }

    /// 叫停一个长操作，等到它停下。停不下来的不理会，照常做完。
    pub(crate) async fn cancel_own(&self, id: OperationId) {
        while self.stop_own(Some(id)) {
            sleep(AGAIN).await;
        }
    }

    /// 叫停一个，或者全部。返回还有没有停得下来、又没停的。
    ///
    /// 查询还没开始时打断它没有用，所以叫一次不够，要隔一会儿再叫，直到没有了。
    pub(crate) fn stop_own(&self, only: Option<OperationId>) -> bool {
        let mut doing = self.0.lock().unwrap();
        let wanted = |id: &OperationId| only.is_none_or(|only| only == *id);
        let own = doing.own.iter_mut().filter(|(id, _)| wanted(id));
        own.fold(false, |any, (_, own)| own.stop() || any)
    }

    /// 写进退出记录的样子。
    pub(crate) fn detail(&self) -> Detail {
        self.0.lock().unwrap().detail()
    }

    /// 同上，给出错退出时用：拿不到锁就算了，不能在那时卡住。
    pub fn detail_if_free(&self) -> Option<Detail> {
        match self.0.try_lock() {
            Ok(doing) => Some(doing.detail()),
            Err(TryLockError::Poisoned(doing)) => Some(doing.into_inner().detail()),
            Err(TryLockError::WouldBlock) => None,
        }
    }
}

impl Doing {
    fn detail(&self) -> Detail {
        let mut waiting: Vec<_> = self.requests.values().collect();
        waiting.sort_by_key(|asked| asked.since);
        Detail {
            last_op: self.last_op.map(Into::into),
            in_flight: waiting.iter().map(|asked| asked.op.into()).collect(),
            silent_ms: None,
        }
    }
}

impl Asked {
    fn stop(&mut self) {
        if let Some(cancel) = self.cancel.take() {
            let _ = cancel.send(());
        }
    }
}

impl Own {
    /// 返回它停不停得下来。
    fn stop(&mut self) -> bool {
        let Some(stop) = &self.stop else {
            return false;
        };
        self.cancelled = true;
        match stop {
            Stopper::Query(query) => {
                query.interrupt();
                true
            }
            Stopper::Flag(flag) => {
                flag.store(true, Ordering::Release);
                false
            }
        }
    }
}

/// 一个请求什么时候该停：被取消，或者到了时限。
pub(crate) struct Stop {
    cancelled: oneshot::Receiver<()>,
    limit_ms: u32,
}

impl Stop {
    /// 等到被取消。请求已经有了结果也算，那时不会再用到它。
    pub(crate) async fn cancelled(&mut self) -> Interruption {
        let _ = (&mut self.cancelled).await;
        Interruption::Cancelled
    }

    /// 从现在起算时限，等到被取消或者超时。
    pub(crate) async fn or_late(mut self) -> Interruption {
        let limit_ms = self.limit_ms;
        let limit = Duration::from_millis(limit_ms.into());
        tokio::time::timeout(limit, self.cancelled())
            .await
            .unwrap_or(Interruption::TimedOut { limit_ms })
    }
}
