//! 编辑在系统对话框里选好的文件。路径由壳直接告诉服务，页面手里只有令牌。

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
};

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::FileToken,
    message::{FileAccess, FileGrant},
};

/// 只在这个进程里有效：服务重启以后，编辑要重新选一次。
#[derive(Default)]
pub(crate) struct Files(Mutex<HashMap<FileToken, (PathBuf, FileAccess)>>);

impl Files {
    pub(crate) fn grant(&self, grant: FileGrant) {
        let FileGrant {
            token,
            path,
            access,
        } = grant;
        self.0.lock().unwrap().insert(token, (path.into(), access));
    }

    /// 这个令牌是哪个文件。不认得的、选来读却要写的，都当作没有这个文件。
    pub(crate) fn find(
        &self,
        token: FileToken,
        access: FileAccess,
    ) -> Result<PathBuf, ServiceError> {
        let granted = self.0.lock().unwrap().get(&token).cloned();
        granted
            .filter(|(_, granted)| *granted == access)
            .map(|(path, _)| path)
            .ok_or(ErrorKind::NotFound(NotFound::File).into())
    }

    /// 用这个文件办一件事。办成了令牌就作废；没办成的留着，比如导出时文件正被 Word 开着，关掉可以再来。
    pub(crate) fn with<T>(
        &self,
        token: FileToken,
        access: FileAccess,
        work: impl FnOnce(&Path) -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        let done = work(&self.find(token, access)?)?;
        self.0.lock().unwrap().remove(&token);
        Ok(done)
    }
}

#[cfg(test)]
mod tests {
    use ai7_protocol::error::StorageFailed;

    use super::*;

    #[test]
    fn a_file_is_used_once_and_only_for_what_it_was_picked_for() {
        let files = Files::default();
        let token = FileToken::random();
        let missing = Err(ErrorKind::NotFound(NotFound::File));
        let using = |token, access, done: Result<(), ErrorKind>| {
            files
                .with(token, access, |path| {
                    assert_eq!(path, Path::new("样稿.docx"));
                    done.map_err(Into::into)
                })
                .map_err(|error| error.kind)
        };
        assert_eq!(using(token, FileAccess::Read, Ok(())), missing);
        files.grant(FileGrant {
            token,
            path: "样稿.docx".into(),
            access: FileAccess::Read,
        });
        assert_eq!(using(token, FileAccess::Write, Ok(())), missing);
        assert_eq!(
            using(FileToken::random(), FileAccess::Read, Ok(())),
            missing
        );
        let failed = ErrorKind::StorageFailed(StorageFailed::NothingWritten);
        assert_eq!(
            using(token, FileAccess::Read, Err(failed.clone())),
            Err(failed)
        );
        assert_eq!(using(token, FileAccess::Read, Ok(())), Ok(()));
        assert_eq!(using(token, FileAccess::Read, Ok(())), missing);
    }
}
