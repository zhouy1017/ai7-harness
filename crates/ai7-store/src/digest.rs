//! 内容摘要。库里的触发器和程序用的是同一个算法。

use rusqlite::{Connection, functions::FunctionFlags, types::ValueRef};
use sha2::{Digest as _, Sha256};

pub type Hash = [u8; 32];

/// 把几个值依次算进一个 SHA-256。每个值前面有种类和长度，所以“甲、乙丙”和“甲乙、丙”不同。
#[derive(Default)]
pub struct Digest(Sha256);

impl Digest {
    pub fn text(self, text: &str) -> Self {
        self.value(ValueRef::Text(text.as_bytes()))
    }

    pub fn number(self, number: i64) -> Self {
        self.value(ValueRef::Integer(number))
    }

    pub fn hash(self, hash: &[u8]) -> Self {
        self.value(ValueRef::Blob(hash))
    }

    pub fn done(self) -> Hash {
        self.0.finalize().into()
    }

    fn value(mut self, value: ValueRef<'_>) -> Self {
        let mut add = |kind: u8, bytes: &[u8]| {
            self.0.update([kind]);
            self.0.update((bytes.len() as u64).to_le_bytes());
            self.0.update(bytes);
        };
        match value {
            ValueRef::Null => add(0, &[]),
            ValueRef::Integer(number) => add(1, &number.to_le_bytes()),
            ValueRef::Real(number) => add(2, &number.to_le_bytes()),
            ValueRef::Text(bytes) => add(3, bytes),
            ValueRef::Blob(bytes) => add(4, bytes),
        }
        self
    }
}

/// 让这条连接认得 SQL 里的 `ai7_digest(…)`。写连接都要有，来历的触发器靠它。
pub(crate) fn register(connection: &Connection) -> rusqlite::Result<()> {
    connection.create_scalar_function(
        "ai7_digest",
        -1,
        FunctionFlags::SQLITE_UTF8
            | FunctionFlags::SQLITE_DETERMINISTIC
            | FunctionFlags::SQLITE_INNOCUOUS,
        |values| {
            let digest = (0..values.len()).fold(Digest::default(), |digest, at| {
                digest.value(values.get_raw(at))
            });
            Ok(digest.done().to_vec())
        },
    )
}
