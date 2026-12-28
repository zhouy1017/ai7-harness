//! 用量账里“直接用了以前的”“拦下来的重复”两种。只写，这一层没有读它的办法。
//!
//! 走低优先的那条道：排不下、写不成就丢，不碍登记和发送。

use ai7_protocol::{ids::EventId, work::status::Denial};
use ai7_store::queue::Store;

use super::{Piece, go, name};

/// 没有发的，记一笔。不是重复的（授权改了、标签不许这些）不记。
pub(super) fn note(store: &Store, piece: &Piece, denial: Denial) {
    let kind = match denial {
        Denial::AlreadyDone => "reused",
        Denial::InFlight | Denial::ResultUnknown | Denial::SameError => "blocked",
        _ => return,
    };
    let (id, task) = (EventId::random().to_string(), piece.order.task.to_string());
    let work = name(&piece.order.work.kind());
    store.low("usage_journal", None, move |write| {
        go(
            write,
            "INSERT INTO usage_journal (id, kind, task, work) VALUES (?1, ?2, ?3, ?4)",
            [&id, kind, &task, &work],
        )
        .map(drop)
    });
}
