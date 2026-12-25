//! 导入失败时给编辑看的：错误码、原因、下一步。不带路径和稿件文字。

use std::{fmt, io};

use ai7_protocol::error::{ErrorKind, ServiceError, StorageFailed};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportError {
    pub code: &'static str,
    pub reason: String,
    pub next: &'static str,
    /// 技术细节，只在开发者模式显示。
    pub detail: Option<String>,
}

impl ImportError {
    fn new(code: &'static str, reason: &str, next: &'static str) -> Self {
        Self {
            code,
            reason: reason.to_owned(),
            next,
            detail: None,
        }
    }

    pub(super) fn cancelled() -> Self {
        Self::new(
            "LEGACY_CANCELLED",
            "导入停下来了。",
            "再导一次，会接着上次做。",
        )
    }

    pub(super) fn not_found() -> Self {
        Self::new(
            "LEGACY_NOT_FOUND",
            "这个文件夹里没有旧版的库。",
            "请选旧版放数据的文件夹，里面有一个 store 文件夹。",
        )
    }

    pub(super) fn overlapping() -> Self {
        Self::new(
            "LEGACY_SAME_FOLDER",
            "选中的文件夹和现在放书的文件夹套在一起了。",
            "请选旧版自己的数据文件夹。",
        )
    }

    pub(super) fn revision(found: i64) -> Self {
        if found < i64::from(super::old::OLDEST) {
            Self::new(
                "LEGACY_VERSION_TOO_OLD",
                &format!("这个库太旧了（修订 {found}），本版不认得。什么也没有导入。"),
                "请联系技术支持。",
            )
        } else {
            Self::new(
                "LEGACY_VERSION_TOO_NEW",
                &format!("这个库比本版认得的新（修订 {found}）。什么也没有导入。"),
                "请先更新本软件。",
            )
        }
    }

    pub(super) fn in_use() -> Self {
        Self::new(
            "LEGACY_IN_USE",
            "旧库正被别的程序占着，抄不出一份完整的。什么也没有导入。",
            "请先关掉旧版软件，再导一次。",
        )
    }

    pub(super) fn corrupt(detail: impl fmt::Display) -> Self {
        Self {
            detail: Some(detail.to_string()),
            ..Self::new(
                "LEGACY_CORRUPT",
                "旧库损坏了，读不出来。原来的文件没有动过。",
                "请用旧版的备份，或联系技术支持。",
            )
        }
    }

    pub(super) fn files(error: io::Error) -> Self {
        if error
            .get_ref()
            .is_some_and(|inner| inner.is::<super::old::Halted>())
        {
            return Self::cancelled();
        }
        if error
            .get_ref()
            .is_some_and(|inner| inner.is::<super::old::BadLink>())
        {
            return Self::new(
                "LEGACY_BAD_LINK",
                "旧版数据文件夹里有一个链接指回了它自己里面，或指进了本软件放书的文件夹。什么也没有导入。",
                "请去掉那个链接，把文件放回原处，再导一次。",
            );
        }
        let mut this = match error.kind() {
            io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => Self::new(
                "LEGACY_DISK_LOW",
                "磁盘空间不够，旧库没有抄完。",
                "请腾出空间再导一次。",
            ),
            _ if long_path(&error) => Self::new(
                "LEGACY_PATH_TOO_LONG",
                "文件夹层级太深，路径超出了系统的限制。",
                "请把旧版的数据文件夹复制到靠近盘符的位置再导。",
            ),
            io::ErrorKind::PermissionDenied => Self::new(
                "LEGACY_NO_ACCESS",
                "有文件读不了或写不了：可能没有权限，也可能正被别的程序占着。",
                "请先关掉旧版软件，确认能打开旧版的数据文件夹，再导一次。",
            ),
            _ => Self::new(
                "LEGACY_COPY_FAILED",
                "抄旧库时出错了。原来的文件没有动过。",
                "请再导一次。",
            ),
        };
        this.detail = Some(match error.raw_os_error() {
            Some(code) => format!("os {code}"),
            None => format!("io {:?}", error.kind()),
        });
        // Windows 上别的程序锁着文件时是这两个号。
        if cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33)) {
            return Self {
                detail: this.detail,
                ..Self::in_use()
            };
        }
        this
    }
}

fn long_path(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::InvalidFilename
        || (cfg!(windows) && error.raw_os_error() == Some(206))
}

/// 磁盘满、读写失败时数据库给的主错误码。
pub(super) const SQLITE_IOERR: i32 = 10;
pub(super) const SQLITE_FULL: i32 = 13;

/// 错误里带的数据库错误码的主码。
pub(super) fn sqlite_code(error: &ServiceError) -> Option<i32> {
    let code = error.detail.as_deref()?.strip_prefix("sqlite ")?;
    code.parse::<i32>().ok().map(|code| code & 0xff)
}

fn disk_low() -> ImportError {
    ImportError::new(
        "LEGACY_DISK_LOW",
        "磁盘空间不够，导入停下来了。",
        "请腾出空间再导一次，会接着上次做。",
    )
}

fn write_failed() -> ImportError {
    ImportError::new(
        "LEGACY_WRITE_FAILED",
        "读写磁盘时出错了，导入停下来了。旧库没有动过。",
        "请再导一次，会接着上次做。",
    )
}

impl ImportError {
    pub(super) fn unfinished_book() -> Self {
        Self::new(
            "LEGACY_BOOK_UNFINISHED",
            "有一本书上次没有建完，导入停下来了。",
            "请重启本软件，再导一次。",
        )
    }

    pub(super) fn miscounted(table: &str) -> Self {
        Self {
            detail: Some(table.to_owned()),
            ..Self::new(
                "LEGACY_COUNT_MISMATCH",
                "对账的数对不上，这份报告不能信。旧库没有动过。",
                "请联系技术支持。",
            )
        }
    }
}

impl From<rusqlite::Error> for ImportError {
    fn from(error: rusqlite::Error) -> Self {
        // 错误说明里可能引用稿件文字，只留数据库的错误码。
        let code = error.sqlite_error().map(|error| error.extended_code);
        let mut this = match code.map(|code| code.get() & 0xff) {
            Some(SQLITE_FULL) => disk_low(),
            Some(SQLITE_IOERR) => write_failed(),
            _ => return Self::corrupt(format!("sqlite {code:?}")),
        };
        this.detail = code.map(|code| format!("sqlite {code}"));
        this
    }
}

impl From<ServiceError> for ImportError {
    fn from(error: ServiceError) -> Self {
        let full = matches!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::DiskLow { .. })
        ) || sqlite_code(&error) == Some(SQLITE_FULL);
        let mut this = if full { disk_low() } else { write_failed() };
        this.detail = error.detail;
        this
    }
}

impl fmt::Display for ImportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}：{}{}", self.code, self.reason, self.next)
    }
}

impl std::error::Error for ImportError {}
