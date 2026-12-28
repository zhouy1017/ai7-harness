//! 单独的线程里做事：崩溃接得住，超时不再等。

use std::{
    panic::{self, AssertUnwindSafe},
    sync::{Once, mpsc},
    thread,
    time::Duration,
};

use super::{Reason, Refused, refused};

/// 取字线程的名字。崩溃时的默认打印可能带出资料内容，这些线程的不打。
const THREAD: &str = "ai7-extract";
/// 坏文件里层层嵌套的东西，别让默认的小栈先撑破。
const STACK: usize = 16 * 1024 * 1024;

fn silence() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let before = panic::take_hook();
        panic::set_hook(Box::new(move |info| {
            if thread::current().name() != Some(THREAD) {
                before(info);
            }
        }));
    });
}

pub(super) fn spawn(work: impl FnOnce() + Send + 'static) -> Result<(), Refused> {
    silence();
    thread::Builder::new()
        .name(THREAD.to_owned())
        .stack_size(STACK)
        .spawn(work)
        .map(drop)
        .map_err(|_| refused(Reason::Damaged, "could not start the reading thread"))
}

pub(super) fn run<T: Send + 'static>(
    wait: Option<Duration>,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, Refused> {
    let (send, receive) = mpsc::channel();
    spawn(move || {
        let done = panic::catch_unwind(AssertUnwindSafe(work));
        let _ = send.send(done.ok());
    })?;
    let got = match wait {
        Some(wait) => receive.recv_timeout(wait),
        None => receive.recv().map_err(Into::into),
    };
    match got {
        Ok(Some(done)) => Ok(done),
        Ok(None) | Err(mpsc::RecvTimeoutError::Disconnected) => {
            Err(refused(Reason::Damaged, "the reader crashed on this file"))
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            Err(refused(Reason::TooLarge, "reading took too long"))
        }
    }
}
