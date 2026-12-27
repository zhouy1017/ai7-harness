//! 把一项技能导出成包：当前版的文字和它的参考文件，别的都不带。

use std::io::{Cursor, Write};

use zip::{ZipWriter, write::SimpleFileOptions};

use super::{Problem, problem, source::read_zip};

const SKILL_FILE: &str = "SKILL.md";

/// `references` 是路径和文字。交回 zip 的字节，写到哪里由调用方定。
///
/// 交出去以前照导入的路子读一遍：读回来少一件、差一个字都不交。
pub fn export(skill: &str, references: &[(String, String)]) -> Result<Vec<u8>, Problem> {
    let failed = |why: String| {
        problem(
            "E_EXPORT_REFUSED",
            "导出技能包",
            why,
            "改掉这个参考文件的名字或内容再导出",
        )
    };
    let mut files = vec![(SKILL_FILE, skill)];
    files.extend(
        references
            .iter()
            .map(|(path, text)| (path.as_str(), text.as_str())),
    );
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (path, text) in &files {
        zip.start_file(*path, SimpleFileOptions::default())
            .map_err(|_| failed(format!("{path} 不能放进包里，可能和别的文件重名")))?;
        zip.write_all(text.trim_start_matches('\u{feff}').as_bytes())
            .map_err(|_| failed(format!("{path} 写不进包里")))?;
    }
    let bytes = zip
        .finish()
        .map_err(|_| failed("包没有写成".into()))?
        .into_inner();
    let back = read_zip("export", &bytes)?;
    for (path, text) in files {
        let found = back.files.iter().find(|file| file.path == path);
        if found.and_then(|file| file.text()) != Some(text.trim_start_matches('\u{feff}')) {
            let why = back
                .refused
                .iter()
                .find(|one| one.path == path)
                .map_or("读回来和原来不一样", |one| one.why.text());
            return Err(failed(format!("{path}：{why}")));
        }
    }
    Ok(bytes)
}
