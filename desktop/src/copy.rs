//! 另存：不经过服务，把页面给的文字写成文件。

use std::{
    fs::{self, File},
    io::{self, Write},
    path::Path,
};

/// 写全了才换上去。中途出错，原来的同名文件不变。
pub fn write_copy(path: &Path, text: &str) -> io::Result<()> {
    let mut partial = path.as_os_str().to_owned();
    partial.push(".ai7-partial");
    let written = File::create(&partial)
        .and_then(|mut file| {
            file.write_all(text.as_bytes())?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&partial, path));
    if written.is_err() {
        let _ = fs::remove_file(&partial);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_replaces_the_old_file_only_when_complete() {
        let dir = ai7_tests::new_data_dir();
        let path = dir.join("呐喊.txt");
        write_copy(&path, "旧").unwrap();
        write_copy(&path, "新𠮷\n").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "新𠮷\n");

        let taken = dir.join("目录.txt");
        fs::create_dir(&taken).unwrap();
        assert!(write_copy(&taken, "写不进去").is_err());
        let left: Vec<_> = fs::read_dir(&dir).unwrap().collect();
        assert_eq!(left.len(), 2, "不留半份文件");
        fs::remove_dir_all(dir).unwrap();
    }
}
