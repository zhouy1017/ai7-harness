//! SQLite 连接、单写队列、迁移执行器和备份。不含业务逻辑。

#[cfg(test)]
use ai7_tests as _;

pub mod backup;
pub mod migrate;
pub mod queue;
pub mod restore;
