//! 编辑交过来的文件：在系统对话框里选的，拖进窗口的。
//!
//! 是哪一个文件只由壳告诉服务，见 [`Shell::grant`](crate::shell::Shell::grant)。

use std::path::{Path, PathBuf};

use ai7_protocol::error::{ErrorKind, FrameMalformed, ServiceError};
use ai7_protocol::message::FileAccess;

/// 页面叫得出的几类文件，和对话框里怎么写。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Word,
    Package,
}

impl Kind {
    pub fn named(name: &str) -> Result<Self, ServiceError> {
        match name {
            "word" => Ok(Self::Word),
            "package" => Ok(Self::Package),
            _ => Err(ErrorKind::FrameMalformed(FrameMalformed::UnknownMessage).into()),
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Word => "Word 文件",
            Self::Package => "备份包",
        }
    }

    pub fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Word => &["docx", "doc"],
            Self::Package => &["zip"],
        }
    }

    fn fits(self, path: &Path) -> bool {
        let extension = path.extension().and_then(|one| one.to_str());
        extension.is_some_and(|one| {
            self.extensions()
                .iter()
                .any(|known| known.eq_ignore_ascii_case(one))
        })
    }
}

/// 请编辑选文件做什么用。开哪一种对话框、令牌能读还是能写，都照它定，两样不会对不上。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Choose {
    /// 选一个现成的来读。
    Open,
    /// 选个地方去写。
    Save,
}

impl Choose {
    pub fn access(self) -> FileAccess {
        match self {
            Self::Open => FileAccess::Read,
            Self::Save => FileAccess::Write,
        }
    }
}

/// 拖进来的不能收。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// 一次拖了好几个。
    Several,
    /// 不是 Word 文件，或者是文件夹。
    NotWord,
}

impl Refused {
    pub fn name(self) -> &'static str {
        match self {
            Self::Several => "several",
            Self::NotWord => "not_word",
        }
    }
}

/// 拖进来的是哪一个稿件文件。拖的不是文件就没有，例如稿件里选中的字。
pub fn dropped(paths: &[PathBuf]) -> Option<Result<&Path, Refused>> {
    match paths {
        [] => None,
        [one] if Kind::Word.fits(one) && one.is_file() => Some(Ok(one)),
        [_] => Some(Err(Refused::NotWord)),
        _ => Some(Err(Refused::Several)),
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, slice::from_ref};

    use super::*;

    #[test]
    fn a_place_to_write_is_never_granted_for_reading() {
        assert_eq!(Choose::Save.access(), FileAccess::Write);
        assert_eq!(Choose::Open.access(), FileAccess::Read);
    }

    #[test]
    fn only_one_word_file_is_taken() {
        let dir = ai7_tests::new_data_dir();
        let file = |name: &str| {
            let path = dir.join(name);
            fs::write(&path, "").unwrap();
            path
        };
        let (new, old) = (file("稿件.docx"), file("旧稿.DOC"));
        let both = [new, old];
        for one in &both {
            assert_eq!(dropped(from_ref(one)), Some(Ok(&**one)));
        }
        assert_eq!(dropped(&both), Some(Err(Refused::Several)));
        let folder = dir.join("文件夹.docx");
        fs::create_dir(&folder).unwrap();
        for other in [file("图.png"), file("没有后缀"), folder] {
            assert_eq!(dropped(&[other]), Some(Err(Refused::NotWord)));
        }
        // 拖的是一段选中的字。
        assert_eq!(dropped(&[]), None);
        fs::remove_dir_all(dir).unwrap();
    }
}
