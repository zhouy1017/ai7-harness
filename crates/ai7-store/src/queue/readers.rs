//! 只读连接。要几条就开几条，互不等待；用完留几条备用。

use std::{
    ops::{Deref, DerefMut},
    path::PathBuf,
    sync::{Condvar, Mutex},
    time::Duration,
};

use ai7_protocol::error::{ErrorKind, ServiceError, ServiceInterrupted, StorageFailed};
use rusqlite::{Connection, OpenFlags};

use crate::unreadable;

/// 每个库留着备用的连接数。初值，待测。
const SPARE: usize = 4;
/// 换库以前，等正在读的最多等多久。
const DRAIN: Duration = Duration::from_secs(30);

pub(super) struct Readers {
    path: PathBuf,
    pool: Mutex<Pool>,
    returned: Condvar,
}

#[derive(Default)]
struct Pool {
    spare: Vec<Connection>,
    /// 借出去还没还的。
    lent: usize,
    closed: bool,
}

impl Readers {
    pub(super) fn new(path: PathBuf) -> Self {
        Self {
            path,
            pool: Mutex::default(),
            returned: Condvar::new(),
        }
    }

    pub(super) fn get(&self) -> Result<Reader<'_>, ServiceError> {
        let spare = {
            let mut pool = self.pool.lock().unwrap();
            if pool.closed {
                let closed = ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten);
                return Err(closed.into());
            }
            pool.lent += 1;
            pool.spare.pop()
        };
        // 先有了 `Reader` 再开：开不成时由它把借出的数减回去。
        let mut reader = Reader {
            connection: spare,
            home: self,
        };
        if reader.connection.is_none() {
            reader.connection = Some(self.open()?);
        }
        Ok(reader)
    }

    /// 不再借出。已经借出去的照常读完，还回来就关掉。
    pub(super) fn close(&self) {
        let mut pool = self.pool.lock().unwrap();
        pool.closed = true;
        pool.spare.clear();
    }

    /// 关掉以后，等借出去的都还回来。
    pub(super) fn drain(&self) -> Result<(), ServiceError> {
        let pool = self.pool.lock().unwrap();
        let (pool, _) = self
            .returned
            .wait_timeout_while(pool, DRAIN, |pool| pool.lent > 0)
            .unwrap();
        if pool.lent > 0 {
            return Err(ServiceError {
                detail: Some("still being read".into()),
                ..ErrorKind::StorageFailed(StorageFailed::NothingWritten).into()
            });
        }
        Ok(())
    }

    fn open(&self) -> Result<Connection, ServiceError> {
        let connection = Connection::open_with_flags(
            &self.path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(unreadable)?;
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(unreadable)?;
        Ok(connection)
    }
}

/// 借来的一条只读连接，用完自动还。拿过它的打断句柄的，要在还以前扔掉，免得打断下一个人。
pub struct Reader<'a> {
    connection: Option<Connection>,
    home: &'a Readers,
}

impl Deref for Reader<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        self.connection.as_ref().expect("还回去以前一直在")
    }
}

impl DerefMut for Reader<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        self.connection.as_mut().expect("还回去以前一直在")
    }
}

impl Drop for Reader<'_> {
    fn drop(&mut self) {
        let connection = self.connection.take();
        let mut pool = self.home.pool.lock().unwrap();
        if !pool.closed && pool.spare.len() < SPARE {
            pool.spare.extend(connection);
        } else {
            // 先关掉再报还，等着换文件的才不会碰上还开着的。
            drop(connection);
        }
        pool.lent -= 1;
        self.home.returned.notify_all();
    }
}
