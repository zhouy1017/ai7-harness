//! 运行轻门里落库的那一半：防重哨兵、登记和许可。判断都在 [`gate`](crate::gate)，这里只取数、照它的次序走、记账。
//!
//! 不发请求。要发的一步这样走：
//!
//! 1. [`look`]：只看不写。能直接用旧结果的、正在发的、应答已经在本机的、不行的，这时就知道了；要发的，知道
//!    还剩哪几处，照它拼请求。
//! 2. [`register`]：在一个事务里重新取数、再判一遍、登记，写稳了才交出一张 [`Permit`]。没有写稳就没有许可，
//!    也就什么都发不出去。
//! 3. [`Permit::depart`]：再查一遍授权，记下“可能已出站”，写稳了交出 [`Departed`]。许可到这里用掉。
//! 4. [`receive`]：回执先存下，不管答得对不对。
//! 5. [`keep`] 把应答变成结果；存不成结果的记 [`unusable`]，不然会一直叫人再取。等着这一次的别的步骤，这时重新
//!    来问。
//!
//! 开一本书、还没有做别的以前，先 [`settle`]：上一个进程没收尾的，登记了没发的取消，可能发了的算结果不明。
//!
//! # 库里怎么记
//!
//! - `repeat_guard_keys.body`：键的各项，另有用途、凭据、分到这一次的是哪几条规则、问的是哪几条、当时问的那几段的
//!   长度和摘要、那几段以外读了什么。只有编号和摘要，没有稿件文字：查的称呼和词也换成摘要。
//! - `attempts.route`：走哪条线路、哪个登录，另有每一次各不相同的三样：`valid_until` 凭的来源管到什么时候，
//!   `version` 做的是稿件的哪一版，`tags` 带的材料让应答带上什么标签。
//! - 存结果的不一定是发它的那一步，所以读过什么、哪一版、什么标签都照上面两处记下的写，不向来存的人要。
//! - 一次外发的应答做成的材料，号和那一次外发的号一样（[`keep`]）。“取用过没有”就看有没有它。
//! - 应答没能存成结果的，记在 `failure_counts`，和这个任务“同样的错”在一起：编辑点“继续试”一起放开。
//! - “哪几次不明、还没处理”，一律看视图 `attempts_replaced`。
//!
//! 每改一次外发记录，都推进任务分区的版本；任务页上看得见的变了，另送一份去本社库，见
//! [`listing`](crate::listing)。

mod counts;
mod enter;
mod facts;
mod journal;
mod ledger;
mod permit;

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    message::Area,
};
use ai7_store::{
    not_written, parse,
    queue::{Write, identity},
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, Params, Row};
use serde::{Serialize, de::DeserializeOwned};

pub use counts::{progress, save_tally, tally, try_again};
pub use enter::{
    Answered, NOT_SAVED, Now, Open, Piece, Sending, Through, Updating, look, register,
};
pub use facts::nth;
pub use ledger::{Enquiry, Made, Receipt, answer, asked, keep, receive, settle, unusable};
pub use permit::{Departed, Held, Permit};

/// 表里只写名字的，就是协议里的那个名字。
fn name(one: &impl Serialize) -> String {
    let value = serde_json::to_value(one).expect("固定取值都写得成 JSON");
    value.as_str().expect("只有名字").to_owned()
}

fn named<T: DeserializeOwned>(text: String) -> Result<T, ServiceError> {
    serde_json::from_value(text.into()).map_err(|_| broken())
}

fn json(one: &impl Serialize) -> String {
    serde_json::to_string(one).expect("存库的都写得成 JSON")
}

fn read_json<T: DeserializeOwned>(text: &str) -> Result<T, ServiceError> {
    serde_json::from_str(text).map_err(|_| broken())
}

/// 这一行坏了，或者是更新的软件写的。
fn broken() -> ServiceError {
    ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
}

/// 查出来的全部，`read` 只取，不解释。
fn all<T, U>(
    book: &Connection,
    sql: &str,
    params: impl Params,
    read: impl FnMut(&Row<'_>) -> rusqlite::Result<T>,
    mut make: impl FnMut(T) -> Result<U, ServiceError>,
) -> Result<Vec<U>, ServiceError> {
    let mut query = book.prepare_cached(sql).map_err(unreadable)?;
    let rows = query.query_map(params, read).map_err(unreadable)?;
    rows.map(|row| row.map_err(unreadable).and_then(&mut make))
        .collect()
}

fn one<T>(
    book: &Connection,
    sql: &str,
    params: impl Params,
    read: impl FnOnce(&Row<'_>) -> rusqlite::Result<T>,
) -> Result<Option<T>, ServiceError> {
    let mut query = book.prepare_cached(sql).map_err(unreadable)?;
    query.query_row(params, read).optional().map_err(unreadable)
}

fn go(write: &Write<'_>, sql: &str, params: impl Params) -> Result<usize, ServiceError> {
    let mut query = write.prepare_cached(sql).map_err(not_written)?;
    query.execute(params).map_err(not_written)
}

/// 任务分区变了。改外发记录也要推进：恢复和合并靠它认出途中有人改过。
fn changed(write: &mut Write<'_>) -> Result<(), ServiceError> {
    let book = parse(&identity(write)?)?;
    write.touch(Some(book), Area::Tasks)
}
