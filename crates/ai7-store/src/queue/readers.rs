//! 只读连接。要几条就开几条，互不等待；用完留几条备用。

use std::{
    ops::{Deref, DerefMut},
    path::PathBuf,
    sync::Mutex,
    time::Duration,
};

use ai7_protocol::error::ServiceError;
use rusqlite::{Connection, OpenFlags};

use crate::unreadable;

/// 每个库留着备用的连接数。初值，待测。
const SPARE: usize = 4;

pub(super) struct Readers {
    path: PathBuf,
    spare: Mutex<Vec<Connection>>,
}

impl Readers {
    pub(super) fn new(path: PathBuf) -> Self {
        Self {
            path,
            spare: Mutex::default(),
        }
    }

    pub(super) fn get(&self) -> Result<Reader<'_>, ServiceError> {
        let spare = self.spare.lock().unwrap().pop();
        let connection = match spare {
            Some(connection) => connection,
            None => self.open()?,
        };
        Ok(Reader {
            connection: Some(connection),
            home: self,
        })
    }

    pub(super) fn close(&self) {
        self.spare.lock().unwrap().clear();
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
        let connection = self.connection.take().expect("只还一次");
        let mut spare = self.home.spare.lock().unwrap();
        if spare.len() < SPARE {
            spare.push(connection);
        }
    }
}
