//! 收包：文件夹或 zip，只在内存里读。有问题的文件不进，逐个说原因；超过上限就整个停下。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{Cursor, Read},
    path::Path,
};

use ai7_protocol::work::keys::Digest;
use zip::ZipArchive;

use super::{Problem, problem};
use crate::core::reserved;

// 上限都是初值。
/// 一个包里最多几件，目录也算。
pub const MAX_ENTRIES: usize = 500;
/// 一件解出来最多多大。
pub const MAX_FILE_BYTES: u64 = 2 << 20;
/// 全部解出来加起来最多多大。
pub const MAX_TOTAL_BYTES: u64 = 16 << 20;
/// 压缩包本身最多多大。
pub const MAX_ARCHIVE_BYTES: u64 = 32 << 20;
/// 包内路径最长多少字节。
const MAX_PATH_BYTES: usize = 1024;

/// 一个文件为什么不进。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// 符号链接或目录联接。
    Link,
    /// 快捷方式。
    Shortcut,
    /// 走到包外面。
    Escapes,
    Absolute,
    /// 带盘符。
    Drive,
    /// Windows 保留名。
    Reserved,
    /// 名字里有不能用的字。
    BadName,
    /// 名字的编码认不出。
    UnknownName,
    /// 和另一个名字只差大小写、编码或看不见的字，或一个既是文件又是目录。
    CaseClash,
    /// 包里套着压缩包。
    Nested,
    Encrypted,
    /// 既不是文件也不是目录。
    Special,
    /// 读不出来。
    Unreadable,
    /// 名字是目录，里面却有字节。
    DirectoryWithData,
}

impl Why {
    /// 给编辑看的话。
    pub const fn text(self) -> &'static str {
        match self {
            Self::Link => "是链接，指向哪里由别人定，不读",
            Self::Shortcut => "是快捷方式，不读",
            Self::Escapes => "路径走到了包的外面",
            Self::Absolute => "是绝对路径",
            Self::Drive => "路径带盘符",
            Self::Reserved => "名字是 Windows 保留给设备用的",
            Self::BadName => "名字里有两种系统上不能通用的字",
            Self::UnknownName => "文件名的编码认不出",
            Self::CaseClash => {
                "和包里另一个名字看起来一样（只差大小写、字的编码或看不见的字），或既当文件又当目录"
            }
            Self::Nested => "是压缩包套压缩包，不拆",
            Self::Encrypted => "加了密",
            Self::Special => "不是普通文件",
            Self::Unreadable => "读不出来，可能坏了或用了不支持的压缩方法",
            Self::DirectoryWithData => "名字是目录，却带着内容",
        }
    }
}

/// 没进来的一件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub path: String,
    pub why: Why,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Content {
    Text(String),
    /// 只记名字和大小。
    Binary(Digest),
    /// 是文字还是别的认不出，不猜。
    UnknownEncoding(Digest),
}

/// 收进来的一件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceFile {
    /// 包内路径，用 `/` 分开。
    pub path: String,
    /// 实际解出来的字节数。
    pub bytes: u64,
    pub content: Content,
}

impl SourceFile {
    pub fn text(&self) -> Option<&str> {
        match &self.content {
            Content::Text(text) => Some(text),
            _ => None,
        }
    }
}

/// 读进来的一个包。`files` 和 `refused` 都按路径排。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Package {
    pub name: String,
    pub files: Vec<SourceFile>,
    pub refused: Vec<Refused>,
}

impl Package {
    /// 收进来的内容的摘要。没进来的不算。
    pub fn digest(&self) -> Digest {
        let mut digest = ai7_store::digest::Digest::default();
        for file in &self.files {
            digest = digest.text(&file.path);
            digest = match &file.content {
                Content::Text(text) => digest.text(&text.replace("\r\n", "\n")),
                Content::Binary(hash) | Content::UnknownEncoding(hash) => {
                    digest.text(&hash.to_string())
                }
            };
        }
        Digest::from(digest.done())
    }
}

/// 包内路径能不能收。只看字，不看当前是什么系统：两边的坏名字在哪边都拒。
pub fn name_refusal(path: &str) -> Option<Why> {
    // 盘符、绝对路径、`..` 和保留名，照看起来的样子认：全角当半角，看不见的字当没有。
    let seen = folded(path);
    let mut chars = seen.chars();
    let lettered = chars.next().is_some_and(|one| one.is_ascii_alphabetic());
    if lettered && chars.next() == Some(':') {
        // `A：甲方.md` 这样的中文书名号式写法不算盘符。
        let wide = path.chars().take(2).any(|one| !one.is_ascii());
        let after = chars.next();
        if !wide
            || after.is_none_or(|one| one.is_ascii())
            || path.starts_with(|one| one > '\u{ff00}')
        {
            return Some(Why::Drive);
        }
    }
    if seen.starts_with(['/', '\\']) {
        return Some(Why::Absolute);
    }
    if seen.split(['/', '\\']).any(|step| step == "..") {
        return Some(Why::Escapes);
    }
    if path.len() > MAX_PATH_BYTES {
        return Some(Why::BadName);
    }
    for step in path.split('/') {
        let bad = |one: char| {
            one.is_control() || r#"\:*?"<>|"#.contains(one) || super::check::reorders(one)
        };
        let seen = folded(step);
        if seen.is_empty() || step.len() > 255 || seen.ends_with(['.', ' ']) || step.contains(bad) {
            return Some(Why::BadName);
        }
        if reserved(&seen) {
            return Some(Why::Reserved);
        }
    }
    None
}

/// 全角换成半角，看不见的字拿掉。
fn folded(text: &str) -> String {
    text.chars()
        .filter(|&one| !super::check::hidden(one))
        .map(|one| match one {
            '\u{ff01}'..='\u{ff5e}' => char::from_u32(u32::from(one) - 0xfee0).unwrap_or(one),
            _ => one,
        })
        .collect()
}

/// 带附加符号的字母，按附加符号分行：左边是拼好的字，右边是底下的字母。
const COMPOSED: [(char, &str, &str); 12] = [
    ('\u{300}', "àèìòùǹǜ", "aeiounü"),
    ('\u{301}', "áéíóúýćĺńŕśźǘḿ", "aeiouyclnrszüm"),
    ('\u{302}', "âêîôûĉĝĥĵŝŵŷ", "aeioucghjswy"),
    ('\u{303}', "ãñõĩũ", "anoiu"),
    ('\u{304}', "āēīōūǖ", "aeiouü"),
    ('\u{306}', "ăĕğĭŏŭ", "aegiou"),
    ('\u{307}', "ċėġż", "cegz"),
    ('\u{308}', "äëïöüÿ", "aeiouy"),
    ('\u{30a}', "åů", "au"),
    ('\u{30c}', "čďěľňřšťžǎǐǒǔǚ", "cdelnrstzaiouü"),
    ('\u{327}', "çģķļņŗşţ", "cgklnrst"),
    // 这两个假名和底下的字不挨着编号。
    ('\u{3099}', "ゔヴ", "うウ"),
];

/// 查重名用的样子：小写，拼好的字拆开，看不见的字拿掉。同一个名字的两种编码拆出来一样。
/// ponytail: 只拆拉丁字母、假名和谚文，别的文字要拆得引入归一化的库。
fn clash_key(part: &str) -> String {
    fn apart(one: char, out: &mut String) {
        let code = u32::from(one);
        // 假名的浊点和半浊点。
        let voiced =
            "がぎぐげござじずぜぞだぢづでどばびぶべぼガギグゲゴザジズゼゾダヂヅデドバビブベボ";
        let semi = "ぱぴぷぺぽパピプペポ";
        if voiced.contains(one) {
            out.extend(char::from_u32(code - 1));
            out.push('\u{3099}');
        } else if semi.contains(one) {
            out.extend(char::from_u32(code - 2));
            out.push('\u{309a}');
        } else if (0xac00..=0xd7a3).contains(&code) {
            let at = code - 0xac00;
            out.extend(char::from_u32(0x1100 + at / 588));
            out.extend(char::from_u32(0x1161 + at % 588 / 28));
            if !at.is_multiple_of(28) {
                out.extend(char::from_u32(0x11a7 + at % 28));
            }
        } else if let Some((mark, base)) = COMPOSED.iter().find_map(|&(mark, whole, bases)| {
            let at = whole.chars().position(|known| known == one)?;
            Some((mark, bases.chars().nth(at)?))
        }) {
            apart(base, out);
            out.push(mark);
        } else {
            out.push(one);
        }
    }
    let mut out = String::with_capacity(part.len());
    for one in part.to_lowercase().chars() {
        if !super::check::hidden(one) {
            apart(one, &mut out);
        }
    }
    out
}

fn damaged(name: &str) -> Problem {
    problem(
        "E_PACKAGE_DAMAGED",
        name,
        "这个包打不开",
        "重新取一份完整的包再试",
    )
}

fn mismatched(name: &str, why: &str) -> Problem {
    problem("E_PACKAGE_DAMAGED", name, why, "重新打一份包再试")
}

fn over(at: &str, limit: String) -> Problem {
    problem(
        "E_PACKAGE_LIMIT",
        at,
        format!("超过了{limit}，没有继续读"),
        "删掉用不到的文件，或只选需要的那个文件夹",
    )
}

fn over_entries(at: &str) -> Problem {
    over(at, format!("件数上限（{MAX_ENTRIES} 件）"))
}

/// 边读边数的收件处。
struct Intake {
    files: Vec<SourceFile>,
    /// 收进来的和见到的目录，用来查重名。
    dirs: Vec<String>,
    refused: Vec<Refused>,
    total: u64,
}

impl Intake {
    fn new() -> Self {
        Self {
            files: Vec::new(),
            dirs: Vec::new(),
            refused: Vec::new(),
            total: 0,
        }
    }

    fn refuse(&mut self, path: impl Into<String>, why: Why) {
        self.refused.push(Refused {
            path: path.into(),
            why,
        });
    }

    /// 读一件。按真正读出来的字节数算，多读一个就知道超了。
    fn take(&mut self, path: String, from: &mut dyn Read) -> Result<(), Problem> {
        let room = MAX_FILE_BYTES.min(MAX_TOTAL_BYTES - self.total);
        let mut bytes = Vec::new();
        let read = from.take(room + 1).read_to_end(&mut bytes);
        let length = bytes.len() as u64;
        if length > MAX_FILE_BYTES {
            return Err(over(
                &path,
                format!("单件大小上限（{MAX_FILE_BYTES} 字节）"),
            ));
        }
        self.total += length;
        if self.total > MAX_TOTAL_BYTES {
            return Err(over(
                &path,
                format!("解压后总量上限（{MAX_TOTAL_BYTES} 字节）"),
            ));
        }
        if read.is_err() {
            self.refuse(path, Why::Unreadable);
            return Ok(());
        }
        match sorted(&path, bytes) {
            Ok(content) => self.files.push(SourceFile {
                path,
                bytes: length,
                content,
            }),
            Err(why) => self.refuse(path, why),
        }
        Ok(())
    }

    fn finish(mut self, name: &str) -> Package {
        // 目录和文件一起按看起来的样子归堆：同一堆里写法不止一种，或又是目录又是文件，整堆不要。
        let mut seen: BTreeMap<String, (BTreeSet<&str>, bool, bool)> = BTreeMap::new();
        let files = self.files.iter().map(|file| (file.path.as_str(), true));
        let dirs = self.dirs.iter().map(|dir| (dir.as_str(), false));
        for (path, is_file) in files.chain(dirs) {
            let ends = path.match_indices('/').map(|(at, _)| at);
            for end in ends.chain([path.len()]) {
                let part = &path[..end];
                let one = seen.entry(clash_key(part)).or_default();
                one.0.insert(part);
                if is_file && end == path.len() {
                    one.1 = true;
                } else {
                    one.2 = true;
                }
            }
        }
        let clashing: BTreeSet<String> = seen
            .into_iter()
            .filter(|(_, (spellings, file, dir))| spellings.len() > 1 || (*file && *dir))
            .map(|(key, _)| key)
            .collect();
        let hit = |path: &str| {
            let lower = clash_key(path);
            let ends = lower.match_indices('/').map(|(at, _)| at);
            ends.chain([lower.len()])
                .any(|end| clashing.contains(&lower[..end]))
        };
        let (out, files): (Vec<_>, Vec<_>) = self.files.drain(..).partition(|file| hit(&file.path));
        for file in out {
            self.refuse(file.path, Why::CaseClash);
        }
        let mut package = Package {
            name: name.chars().filter(|one| !one.is_control()).collect(),
            files,
            refused: self.refused,
        };
        package.files.sort_by(|a, b| a.path.cmp(&b.path));
        package.refused.sort_by(|a, b| a.path.cmp(&b.path));
        package
    }
}

/// 压缩包认扩展名，也认开头几个字节。
fn is_archive(path: &str, bytes: &[u8]) -> bool {
    const NAMES: [&str; 17] = [
        "zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "tbz", "xz", "txz", "zst", "jar", "war",
        "whl", "egg", "nupkg", "apk",
    ];
    const MAGIC: [&[u8]; 8] = [
        b"PK\x03\x04",
        b"PK\x05\x06",
        b"7z\xbc\xaf\x27\x1c",
        b"Rar!\x1a\x07",
        b"\x1f\x8b",
        b"BZh",
        b"\xfd7zXZ\x00",
        b"\x28\xb5\x2f\xfd",
    ];
    NAMES.contains(&extension(path).as_str())
        || MAGIC.iter().any(|magic| bytes.starts_with(magic))
        || bytes.get(257..262) == Some(b"ustar")
}

pub(super) fn extension(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.rsplit_once('.')
        .map_or_else(String::new, |(_, end)| end.to_ascii_lowercase())
}

/// Windows 的 `.lnk` 和 Mac 的替身，认开头；网页和桌面快捷方式认扩展名。
fn is_shortcut(path: &str, bytes: &[u8]) -> bool {
    ["lnk", "url", "webloc", "desktop"].contains(&extension(path).as_str())
        || bytes.starts_with(b"L\x00\x00\x00\x01\x14\x02\x00")
        || bytes.starts_with(b"book\x00\x00\x00\x00mark")
}

/// 分出这件是文字、二进制还是认不出编码。
fn sorted(path: &str, bytes: Vec<u8>) -> Result<Content, Why> {
    if is_shortcut(path, &bytes) {
        return Err(Why::Shortcut);
    }
    if is_archive(path, &bytes) {
        return Err(Why::Nested);
    }
    let hash = || Digest::from(ai7_store::digest::Digest::default().hash(&bytes).done());
    // 带字节序标记的 UTF-16 自己说了是什么。
    let wide = match bytes.get(..2) {
        Some([0xff, 0xfe]) => Some(u16::from_le_bytes as fn([u8; 2]) -> u16),
        Some([0xfe, 0xff]) => Some(u16::from_be_bytes as fn([u8; 2]) -> u16),
        _ => None,
    };
    if let Some(unit) = wide {
        let (pairs, odd) = bytes[2..].as_chunks::<2>();
        let whole = odd.is_empty();
        let units: Vec<u16> = pairs.iter().map(|&pair| unit(pair)).collect();
        return Ok(match String::from_utf16(&units) {
            Ok(text) if whole && !text.contains('\0') => Content::Text(text),
            _ => Content::UnknownEncoding(hash()),
        });
    }
    let magic: [&[u8]; 6] = [
        b"%PDF",
        b"\x89PNG",
        b"\xff\xd8\xff",
        b"GIF8",
        b"MZ\x90\x00",
        b"\x7fELF",
    ];
    if bytes.contains(&0) || magic.iter().any(|one| bytes.starts_with(one)) {
        return Ok(Content::Binary(hash()));
    }
    let fallback = hash();
    Ok(match String::from_utf8(bytes) {
        Ok(text) => Content::Text(match text.strip_prefix('\u{feff}') {
            Some(rest) => rest.to_owned(),
            None => text,
        }),
        Err(_) => Content::UnknownEncoding(fallback),
    })
}

/// 读一个文件夹或一个 zip 文件。
pub fn read(path: &Path) -> Result<Package, Problem> {
    let shown = path.file_name().unwrap_or_default().to_string_lossy();
    let failed = |_| damaged(&shown);
    let meta = fs::symlink_metadata(path).map_err(failed)?;
    if meta.is_dir() {
        return read_folder(path);
    }
    if !meta.is_file() {
        return Err(damaged(&shown));
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(failed)?
        .take(MAX_ARCHIVE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(failed)?;
    let name = path.file_stem().unwrap_or_default().to_string_lossy();
    read_zip(&name, &bytes)
}

/// 读一个文件夹。链接不跟进去。
pub fn read_folder(root: &Path) -> Result<Package, Problem> {
    let name = root.file_name().unwrap_or_default().to_string_lossy();
    let failed = |_| damaged(&name);
    if !fs::symlink_metadata(root).map_err(failed)?.is_dir() {
        return Err(damaged(&name));
    }
    let mut intake = Intake::new();
    let mut waiting = vec![(root.to_owned(), String::new())];
    let mut seen = 0;
    while let Some((dir, under)) = waiting.pop() {
        let mut entries = Vec::new();
        for entry in fs::read_dir(dir).map_err(failed)? {
            seen += 1;
            if seen > MAX_ENTRIES {
                return Err(over_entries(&name));
            }
            entries.push(entry.map_err(failed)?);
        }
        entries.sort_by_key(fs::DirEntry::file_name);
        for entry in entries {
            let file_name = entry.file_name();
            let Some(step) = file_name.to_str() else {
                let lossy = format!("{under}{}", file_name.to_string_lossy());
                intake.refuse(lossy, Why::UnknownName);
                continue;
            };
            let path = format!("{under}{step}");
            // 不跟链接走。Windows 上的目录联接在这里也算链接。
            let kind = entry.file_type().map_err(failed)?;
            if kind.is_symlink() {
                intake.refuse(path, Why::Link);
            } else if let Some(why) = name_refusal(&path) {
                intake.refuse(path, why);
            } else if kind.is_dir() {
                intake.dirs.push(path.clone());
                waiting.push((entry.path(), path + "/"));
            } else if !kind.is_file() {
                intake.refuse(path, Why::Special);
            } else {
                match File::open(entry.path()) {
                    Ok(mut file) => intake.take(path, &mut file)?,
                    Err(_) => intake.refuse(path, Why::Unreadable),
                }
            }
        }
    }
    Ok(intake.finish(&name))
}

/// 读一个 zip。文件头里写的大小一概不信。
pub fn read_zip(name: &str, bytes: &[u8]) -> Result<Package, Problem> {
    if bytes.len() as u64 > MAX_ARCHIVE_BYTES {
        return Err(over(
            name,
            format!("压缩包大小上限（{MAX_ARCHIVE_BYTES} 字节）"),
        ));
    }
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| damaged(name))?;
    if zip.len() > MAX_ENTRIES {
        return Err(over_entries(name));
    }
    // 这个库按名字存条目，重名的后一个盖掉前一个；件数照结尾记录读，多出来的当没有。
    // 两样都会让内容不声不响地少掉，整包停下。
    if zip.has_duplicate_names() {
        return Err(mismatched(name, "包里有重名的两件，只读得到其中一件"));
    }
    zip.validate_header_consistency()
        .map_err(|_| mismatched(name, "包的目录和里面实际装的对不上，有的内容读不到"))?;
    let mut intake = Intake::new();
    for at in 0..zip.len() {
        let (path, is_dir, refusal) = {
            let file = zip.by_index_raw(at).map_err(|_| damaged(name))?;
            // 没标明编码又不是 UTF-8 的名字，按哪种读都是猜。
            let Ok(path) = std::str::from_utf8(file.name_raw()) else {
                let lossy = String::from_utf8_lossy(file.name_raw()).into_owned();
                intake.refuse(lossy, Why::UnknownName);
                continue;
            };
            let is_dir = path.ends_with('/');
            let path = path.strip_suffix('/').unwrap_or(path).to_owned();
            let refusal = if file.is_symlink() {
                Some(Why::Link)
            } else if file.encrypted() {
                Some(Why::Encrypted)
            } else {
                name_refusal(&path)
            };
            (path, is_dir, refusal)
        };
        if let Some(why) = refusal {
            intake.refuse(path, why);
        } else if is_dir {
            // 目录不该有字节。声称的大小不可信，读一个试试。
            let empty = zip
                .by_index(at)
                .is_ok_and(|mut file| matches!(file.read(&mut [0]), Ok(0)));
            if empty {
                intake.dirs.push(path);
            } else {
                intake.refuse(path, Why::DirectoryWithData);
            }
        } else {
            match zip.by_index(at) {
                Ok(mut file) => intake.take(path, &mut file)?,
                Err(_) => intake.refuse(path, Why::Unreadable),
            }
        }
    }
    Ok(intake.finish(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 到限就停：远大于上限的来源，只取走上限多一个字节。
    #[test]
    fn taking_stops_at_the_limit() {
        struct Endless(u64);
        impl Read for Endless {
            fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
                // 给到上限的四倍就没有了，免得改坏以后把内存吃光。
                let left = 4 * MAX_FILE_BYTES - self.0;
                let length = buffer.len().min(left as usize);
                buffer[..length].fill(b'a');
                self.0 += length as u64;
                Ok(length)
            }
        }
        let mut source = Endless(0);
        let stopped = Intake::new().take("a.md".into(), &mut source).unwrap_err();
        assert_eq!(stopped.code, "E_PACKAGE_LIMIT");
        assert_eq!(source.0, MAX_FILE_BYTES + 1);
    }
}
