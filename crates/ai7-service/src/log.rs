//! 技术日志，写到标准错误，由壳接进数据目录里的 `log.txt`。
//!
//! 只收操作名、标识、数字、时长和错误码。没有接收任意文字的入口：稿件文字、路径和第三方库的
//! 报错都进不来。

use std::{
    fmt::{self, Display, Formatter},
    io::Write,
    panic::Location,
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use ai7_protocol::{
    error::{ErrorKind, LegacyImport, ServiceError},
    ids::{BookId, ServiceEpoch},
    operation::{OperationEnd, OperationKind},
};
use ai7_store::{queue::DataDirError, runs::Detail};

use crate::connection::Stopped;

pub enum Entry<'a> {
    Started(ServiceEpoch),
    /// 一个请求没有做成，包括取消和超时。
    Failed(&'static str, Duration, &'a ServiceError),
    Operation(OperationKind, Duration, &'a OperationEnd),
    /// 久不用，关掉了它的库。
    BookClosed(BookId),
    /// 书目上的字数没能更新，下次再试。没有书号的是连该看哪些书都没查出来。
    NotCounted(Option<BookId>, &'a ServiceError),
    NotRecorded(&'a ServiceError),
    /// 上次换库、备份留下的没有收拾干净，下次再收拾。
    NotTidied(&'a ServiceError),
    /// 备份写好了，用不着的来历没有清完，下次备份再清。
    NotCleaned(&'a ServiceError),
    /// 总库坏了，只能从备份恢复。
    OnlyToRestore,
    Stopped(&'a Stopped),
    /// 没处理的错误：在哪里，当时在做什么。错误说明里可能引用稿件文字，所以不记。
    Unhandled(&'a Location<'a>, Option<Detail>),
}

pub fn write(entry: &Entry<'_>) {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    let line = format!("{} 服务 {entry}\n", now.unwrap_or_default().as_secs());
    // 一次写出整行，才不会和壳写的混在一起。写不出去也没有别的地方可说。
    let _ = std::io::stderr().write_all(line.as_bytes());
}

impl Display for Entry<'_> {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        match self {
            Self::Started(epoch) => write!(f, "开始 {epoch}"),
            Self::Failed(op, took, error) => {
                let scope = error.scope;
                write!(f, "没做成 {op} {} 毫秒 范围 {scope:?} ", took.as_millis())?;
                code(f, error)
            }
            Self::Operation(kind, took, end) => {
                write!(f, "长操作 {}", kind.name())?;
                if let OperationKind::UpgradeStore { book } | OperationKind::CheckStore { book } =
                    kind
                {
                    match book {
                        Some(book) => write!(f, " {book}")?,
                        None => f.write_str(" 本社库")?,
                    }
                }
                write!(f, " {} 毫秒 ", took.as_millis())?;
                match end {
                    OperationEnd::Succeeded => f.write_str("做完"),
                    OperationEnd::Cancelled => f.write_str("停下"),
                    OperationEnd::Failed { error } => code(f, error),
                }
            }
            Self::BookClosed(book) => write!(f, "久不用，关掉 {book}"),
            Self::NotCounted(book, error) => {
                f.write_str("没能更新字数 ")?;
                if let Some(book) = book {
                    write!(f, "{book} ")?;
                }
                code(f, error)
            }
            Self::NotRecorded(error) => {
                f.write_str("没能记下正常关闭 ")?;
                code(f, error)
            }
            Self::NotTidied(error) => {
                f.write_str("没能收拾上次留下的 ")?;
                code(f, error)
            }
            Self::NotCleaned(error) => {
                f.write_str("没能清完来历 ")?;
                code(f, error)
            }
            Self::OnlyToRestore => f.write_str("总库坏了，只能从备份恢复"),
            Self::Stopped(stopped) => match stopped {
                Stopped::Restart => f.write_str("停下：换过了书库，请壳重新启动"),
                Stopped::DataDir(DataDirError::InUse) => f.write_str("停下：数据目录正被占用"),
                Stopped::DataDir(DataDirError::Io(error)) => {
                    write!(f, "停下：数据目录用不了 {:?}", error.kind())
                }
                Stopped::Refused => f.write_str("停下：两边版本不同"),
                Stopped::Broken(error) => {
                    f.write_str("停下：通道里的内容读不懂 ")?;
                    code(f, error)
                }
                Stopped::Io(error) => write!(f, "停下：通道读写出错 {:?}", error.kind()),
            },
            Self::Unhandled(at, detail) => {
                let current = thread::current();
                let thread = current.name().unwrap_or("无名");
                write!(f, "未处理的错误 {}:{}", source(at.file()), at.line())?;
                write!(f, " 线程 {thread}")?;
                if let Some(Detail {
                    last_op, in_flight, ..
                }) = detail
                {
                    let last_op = last_op.as_deref().unwrap_or("无");
                    write!(f, " 最后 {last_op} 在途 {in_flight:?}")?;
                }
                Ok(())
            }
        }
    }
}

/// 错误码和原因。技术细节是一段文字，只认得出是数据库错误码的才记。
fn code(f: &mut Formatter<'_>, error: &ServiceError) -> fmt::Result {
    match &error.kind {
        // 带着给编辑看的原话，只记错误码。
        ErrorKind::LegacyImport(LegacyImport::Stopped { code, .. }) => f.write_str(code)?,
        kind => write!(f, "{kind:?}")?,
    }
    let sqlite = error
        .detail
        .as_deref()
        .and_then(|detail| detail.strip_prefix("sqlite "))
        .and_then(|code| code.parse::<i32>().ok());
    match sqlite {
        Some(code) => write!(f, " sqlite {code}"),
        None => Ok(()),
    }
}

/// 源码在哪个文件。别的库写的是编译那台电脑上的完整路径，里面有用户名，只留库名以后的。
fn source(file: &str) -> String {
    let parts: Vec<&str> = file.split(['/', '\\']).collect();
    let after = |found: &dyn Fn(&str) -> bool, skip: usize| {
        let at = parts.iter().position(|part| found(part))?;
        parts.get(at + skip..)
    };
    let kept = after(&|part| part.starts_with("index."), 1)
        .or_else(|| after(&|part| part == "library", 0))
        .or_else(|| after(&|part| part == "crates", 0));
    kept.unwrap_or(&parts[parts.len() - 1..]).join("/")
}

#[cfg(test)]
mod tests {
    use ai7_protocol::error::StorageFailed;

    use super::*;

    #[test]
    fn a_source_path_never_carries_the_builders_home() {
        for (file, kept) in [
            (
                r"crates\ai7-service\src\reads.rs",
                "crates/ai7-service/src/reads.rs",
            ),
            (
                r"C:\Users\某人\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f\tokio-1.55.0\src\a.rs",
                "tokio-1.55.0/src/a.rs",
            ),
            (
                "/rustc/9fc6b431/library/core/src/option.rs",
                "library/core/src/option.rs",
            ),
            ("/home/某人/别处/b.rs", "b.rs"),
        ] {
            assert_eq!(source(file), kept);
        }
    }

    #[test]
    fn an_import_error_is_logged_by_its_code_alone() {
        let error = ErrorKind::LegacyImport(LegacyImport::Stopped {
            code: "LEGACY_CORRUPT".into(),
            why: "旧库损坏了，读不出来。".into(),
            next: "请用旧版的备份。".into(),
        });
        let line = Entry::NotRecorded(&error.into()).to_string();
        assert!(line.ends_with("LEGACY_CORRUPT"), "{line}");
        assert!(!line.contains("旧库"));
    }

    #[test]
    fn only_a_database_code_is_taken_from_the_detail() {
        let line = |detail: &str| {
            let error = ServiceError {
                detail: Some(detail.into()),
                ..ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
            };
            Entry::NotRecorded(&error).to_string()
        };
        assert!(line("sqlite 787").ends_with("sqlite 787"));
        for text in ["秋夜", "sqlite 秋夜", "near \"秋夜\": syntax error"] {
            assert!(!line(text).contains("秋夜"));
        }
    }
}
