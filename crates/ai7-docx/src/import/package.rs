//! 拆开 docx 这个 zip。只在内存里读，不往磁盘解任何东西；解开多少边读边数。

use std::io::{Cursor, Read};

use zip::ZipArchive;

use super::{ImportRefused, xml};

/// 要读进内存拆解的部件，解开以后加起来最多这么多。
pub(super) const MAX_XML_MB: u32 = 100;
/// 包里全部文件声称的大小加起来最多这么多。图片等不解开，只挡明显不对的。
const MAX_TOTAL_MB: u32 = 2048;
const MAX_ENTRIES: usize = 20_000;

pub(super) struct Package<'a> {
    zip: ZipArchive<Cursor<&'a [u8]>>,
    /// 还能解开多少字节。
    left: u64,
}

/// 一条关系。`target` 在包内的是部件路径，在包外的照原样。
pub(super) struct Rel {
    pub id: String,
    /// 类型网址的最后一截，如 `comments`、`image`。
    pub kind: String,
    pub target: String,
    pub external: bool,
}

fn too_large(limit_mb: u32) -> ImportRefused {
    ImportRefused::TooLarge { limit_mb }
}

/// 包里的名字只许是往里走的相对路径。
fn safe(name: &str) -> bool {
    !name.starts_with('/')
        && !name.contains(['\\', ':', '\0'])
        && !name.split('/').any(|step| step == "..")
}

impl<'a> Package<'a> {
    pub(super) fn open(bytes: &'a [u8]) -> Result<Self, ImportRefused> {
        let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| ImportRefused::Damaged)?;
        if zip.len() > MAX_ENTRIES {
            return Err(too_large(MAX_TOTAL_MB));
        }
        let mut total = 0_u64;
        for at in 0..zip.len() {
            let file = zip.by_index_raw(at).map_err(|_| ImportRefused::Damaged)?;
            if file.encrypted() {
                return Err(ImportRefused::Encrypted);
            }
            if !file.name().is_ok_and(|name| safe(&name)) {
                return Err(ImportRefused::Damaged);
            }
            total = total.saturating_add(file.size());
        }
        if total > u64::from(MAX_TOTAL_MB) << 20 {
            return Err(too_large(MAX_TOTAL_MB));
        }
        Ok(Self {
            zip,
            left: u64::from(MAX_XML_MB) << 20,
        })
    }

    pub(super) fn names(&self) -> Vec<String> {
        let names = self.zip.file_names();
        names
            .filter_map(|name| name.ok().map(|name| name.into_owned()))
            .filter(|name| !name.ends_with('/'))
            .collect()
    }

    /// 一个部件的内容。声称的大小不可信，按实际解出来的数。
    pub(super) fn part(&mut self, name: &str) -> Result<Option<Vec<u8>>, ImportRefused> {
        let file = match self.zip.by_name(name) {
            Ok(file) => file,
            Err(zip::result::ZipError::FileNotFound) => return Ok(None),
            Err(_) => return Err(ImportRefused::Damaged),
        };
        let mut content = Vec::new();
        file.take(self.left + 1)
            .read_to_end(&mut content)
            .map_err(|_| ImportRefused::Damaged)?;
        self.left = self
            .left
            .checked_sub(content.len() as u64)
            .ok_or(too_large(MAX_XML_MB))?;
        Ok(Some(content))
    }

    /// 最多读 `limit` 个字节，多出一个就知道超了。不占拆解部件的额度。
    pub(super) fn head(&mut self, name: &str, limit: usize) -> Option<Vec<u8>> {
        let file = self.zip.by_name(name).ok()?;
        let mut content = Vec::new();
        file.take(limit as u64 + 1).read_to_end(&mut content).ok()?;
        Some(content)
    }

    pub(super) fn xml(&mut self, name: &str) -> Result<Option<xml::Element>, ImportRefused> {
        self.part(name)?.map(|bytes| xml::parse(&bytes)).transpose()
    }

    /// `part` 的关系表；空字符串是整个包的。
    pub(super) fn rels(&mut self, part: &str) -> Result<Vec<Rel>, ImportRefused> {
        let (folder, file) = part.rsplit_once('/').unwrap_or(("", part));
        let name = match folder {
            "" if file.is_empty() => "_rels/.rels".to_string(),
            "" => format!("_rels/{file}.rels"),
            _ => format!("{folder}/_rels/{file}.rels"),
        };
        let Some(root) = self.xml(&name)? else {
            return Ok(Vec::new());
        };
        let mut all = Vec::new();
        for one in root.elements() {
            let (Some(id), Some(kind), Some(target)) =
                (one.attr("Id"), one.attr("Type"), one.attr("Target"))
            else {
                continue;
            };
            let external = one.attr("TargetMode") == Some("External");
            let target = if external {
                target.to_string()
            } else {
                resolve(folder, target)?
            };
            all.push(Rel {
                id: id.to_string(),
                kind: kind.rsplit('/').next().unwrap_or(kind).to_string(),
                target,
                external,
            });
        }
        Ok(all)
    }
}

/// 相对路径算成包内路径。走到包外面的不认。
fn resolve(folder: &str, target: &str) -> Result<String, ImportRefused> {
    let mut steps: Vec<&str> = match target.strip_prefix('/') {
        Some(_) => Vec::new(),
        None => folder.split('/').filter(|step| !step.is_empty()).collect(),
    };
    for step in target.split('/') {
        match step {
            "" | "." => {}
            ".." => {
                steps.pop().ok_or(ImportRefused::Damaged)?;
            }
            _ => steps.push(step),
        }
    }
    Ok(steps.join("/"))
}
