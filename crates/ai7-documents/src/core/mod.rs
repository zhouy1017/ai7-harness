//! 文档的结构、版本和防泄底。

mod versions;

pub use versions::{
    Draft, Goal, ListedVersion, Made, Started, Written, begin, finish, latest, pending, save_edit,
    save_version, version_for_task, versions, writing_changed,
};

#[cfg(test)]
mod tests;
