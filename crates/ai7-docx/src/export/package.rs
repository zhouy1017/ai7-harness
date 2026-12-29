//! 拆开原件的包、换掉改过的部件、加上批注和导出号，再装回去。没改的部件原样拷。

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fmt::Write as _,
    io::{Cursor, Read as _, Write as _},
    iter::repeat,
};

use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

use super::{
    Failed,
    marks::Comment,
    write::unchecked,
    xml::{El, Part, Patches, W, W14, attribute, escape},
};

const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const W15: &str = "http://schemas.microsoft.com/office/word/2012/wordml";
const W16CID: &str = "http://schemas.microsoft.com/office/word/2016/wordml/cid";
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const WORD: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml";
/// 导出号记在这个自定义属性里。
pub(super) const PROPERTY: &str = "AI7Export";

#[derive(Debug, Clone)]
pub(super) struct Rel {
    pub id: String,
    /// 类型网址的最后一截。
    pub kind: String,
    /// 包里的路径。
    pub target: String,
    pub external: bool,
}

pub(super) struct Package<'a> {
    zip: ZipArchive<Cursor<&'a [u8]>>,
    /// 改过的部件；`None` 是不要了。
    changed: HashMap<String, Option<Vec<u8>>>,
    /// 新加的部件，按加的先后。
    added: Vec<String>,
}

fn zipped(_: impl std::error::Error) -> Failed {
    Failed::broken("原件的包读写不了")
}

/// 一个部件的关系表在哪里。
fn rels_of(part: &str) -> String {
    let (folder, file) = part.rsplit_once('/').unwrap_or(("", part));
    match folder {
        "" if file.is_empty() => "_rels/.rels".to_string(),
        "" => format!("_rels/{file}.rels"),
        _ => format!("{folder}/_rels/{file}.rels"),
    }
}

fn resolve(folder: &str, target: &str) -> String {
    let mut steps: Vec<&str> = match target.strip_prefix('/') {
        Some(_) => Vec::new(),
        None => folder.split('/').filter(|step| !step.is_empty()).collect(),
    };
    for step in target.split('/') {
        match step {
            "" | "." => {}
            ".." => {
                steps.pop();
            }
            _ => steps.push(step),
        }
    }
    steps.join("/")
}

/// 往一个部件根元素里追加内容，并声明要用的命名空间。
fn append(source: String, namespaces: &[(&str, &str)], content: &str) -> Result<String, Failed> {
    let part = Part::parse(source.into_bytes())?;
    let root = &part.root;
    let mut tag = part
        .open_tag(root)
        .trim_end_matches('>')
        .trim_end_matches('/')
        .to_string();
    for (prefix, address) in namespaces {
        if !tag.contains(&format!("xmlns:{prefix}=")) {
            let _ = write!(tag, " xmlns:{prefix}=\"{address}\"");
        }
    }
    // 新版本的元素要声明成不认识的可以跳过。
    let newer: Vec<_> = namespaces
        .iter()
        .map(|one| one.0)
        .filter(|one| *one != "w")
        .collect();
    if !newer.is_empty() {
        if !tag.contains("xmlns:mc=") {
            let _ = write!(tag, " xmlns:mc=\"{MC}\"");
        }
        match tag.find("mc:Ignorable=\"") {
            Some(at) => {
                let value = at + "mc:Ignorable=\"".len();
                let end = value + tag[value..].find('"').unwrap_or(0);
                let listed: Vec<String> = tag[value..end]
                    .split_whitespace()
                    .map(str::to_string)
                    .collect();
                for one in newer {
                    if !listed.iter().any(|listed| listed == one) {
                        tag.insert_str(value, &format!("{one} "));
                    }
                }
            }
            None => {
                let _ = write!(tag, " mc:Ignorable=\"{}\"", newer.join(" "));
            }
        }
    }
    let name = part.raw_name(root);
    let inner = match root.empty() {
        true => "",
        false => part.slice(root.open_end..root.close_start),
    };
    Ok(format!(
        "{}{tag}>{inner}{content}</{name}>{}",
        part.slice(0..root.start),
        part.slice(root.end..part.source.len())
    ))
}

impl<'a> Package<'a> {
    pub(super) fn open(bytes: &'a [u8]) -> Result<Self, Failed> {
        Ok(Self {
            zip: ZipArchive::new(Cursor::new(bytes)).map_err(zipped)?,
            changed: HashMap::new(),
            added: Vec::new(),
        })
    }

    pub(super) fn read(&mut self, name: &str) -> Result<Option<Vec<u8>>, Failed> {
        if let Some(changed) = self.changed.get(name) {
            return Ok(changed.clone());
        }
        let mut file = match self.zip.by_name(name) {
            Ok(file) => file,
            Err(zip::result::ZipError::FileNotFound) => return Ok(None),
            Err(error) => return Err(zipped(error)),
        };
        let mut content = Vec::new();
        file.read_to_end(&mut content).map_err(zipped)?;
        Ok(Some(content))
    }

    fn text(&mut self, name: &str) -> Result<Option<String>, Failed> {
        let bytes = self.read(name)?;
        bytes
            .map(|one| String::from_utf8(one).map_err(zipped))
            .transpose()
    }

    pub(super) fn write(&mut self, name: &str, content: impl Into<Vec<u8>>) -> Result<(), Failed> {
        let exists = self.zip.index_for_name(name).is_some();
        if !exists && !self.added.iter().any(|one| one == name) {
            self.added.push(name.to_string());
        }
        self.changed.insert(name.to_string(), Some(content.into()));
        Ok(())
    }

    pub(super) fn rels(&mut self, part: &str) -> Result<Vec<Rel>, Failed> {
        let Some(bytes) = self.read(&rels_of(part))? else {
            return Ok(Vec::new());
        };
        let folder = part.rsplit_once('/').map_or("", |one| one.0);
        let table = Part::parse(bytes)?;
        let all = table.root.kids.iter().filter_map(|one| {
            let (id, kind, target) = (one.attr("Id")?, one.attr("Type")?, one.attr("Target")?);
            let external = one.attr("TargetMode") == Some("External");
            Some(Rel {
                id: id.to_string(),
                kind: kind.rsplit('/').next().unwrap_or(kind).to_string(),
                target: match external {
                    true => target.to_string(),
                    false => resolve(folder, target),
                },
                external,
            })
        });
        Ok(all.collect())
    }

    /// 给 `of` 加一个指向 `target` 的关系，并登记内容类型。
    fn register(
        &mut self,
        of: &str,
        target: &str,
        relationship: &str,
        content_type: &str,
    ) -> Result<(), Failed> {
        let taken: HashSet<_> = self.rels(of)?.into_iter().map(|one| one.id).collect();
        let id = (1..)
            .map(|nth| format!("rIdAi7{nth}"))
            .find(|id| !taken.contains(id))
            .unwrap_or_default();
        let name = rels_of(of);
        let table = self.text(&name)?.unwrap_or_else(|| {
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships \
             xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"/>"
                .to_string()
        });
        let entry = format!(
            "<Relationship Id=\"{id}\" Type=\"{relationship}\" Target=\"/{}\"/>",
            attribute(target).map_err(unchecked)?
        );
        let table = append(table, &[], &entry)?;
        self.write(&name, table)?;
        const TYPES: &str = "[Content_Types].xml";
        let types = self
            .text(TYPES)?
            .ok_or_else(|| Failed::broken("原件缺内容类型表"))?;
        let entry = format!(
            "<Override PartName=\"/{}\" ContentType=\"{content_type}\"/>",
            attribute(target).map_err(unchecked)?
        );
        let types = append(types, &[], &entry)?;
        self.write(TYPES, types)
    }

    /// 去掉一个部件，连同指向它的关系和登记的类型。
    fn remove(&mut self, of: &str, rel: &Rel) -> Result<(), Failed> {
        let name = rels_of(of);
        if let Some(table) = self.text(&name)? {
            let part = Part::parse(table.into_bytes())?;
            let mut patches = Patches::default();
            for one in &part.root.kids {
                if one.attr("Id") == Some(&rel.id) {
                    patches.replace(one.range(), "");
                }
            }
            let table = patches.apply(&part.source, 0..part.source.len())?;
            self.write(&name, table)?;
        }
        const TYPES: &str = "[Content_Types].xml";
        if let Some(types) = self.text(TYPES)? {
            let part = Part::parse(types.into_bytes())?;
            let mut patches = Patches::default();
            for one in &part.root.kids {
                let name = one.attr("PartName").map(|one| one.trim_start_matches('/'));
                if name == Some(&rel.target) {
                    patches.replace(one.range(), "");
                }
            }
            let types = patches.apply(&part.source, 0..part.source.len())?;
            self.write(TYPES, types)?;
        }
        self.changed.insert(rel.target.clone(), None);
        Ok(())
    }

    pub(super) fn finish(mut self) -> Result<Vec<u8>, Failed> {
        let mut out = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default();
        for at in 0..self.zip.len() {
            let file = self.zip.by_index_raw(at).map_err(zipped)?;
            let name = file.name().map_err(zipped)?.into_owned();
            match self.changed.remove(&name) {
                None => out.raw_copy_file(file).map_err(zipped)?,
                Some(Some(content)) => {
                    drop(file);
                    out.start_file(name, options).map_err(zipped)?;
                    out.write_all(&content).map_err(zipped)?;
                }
                Some(None) => {}
            }
        }
        for name in self.added {
            if let Some(Some(content)) = self.changed.remove(&name) {
                out.start_file(name, options).map_err(zipped)?;
                out.write_all(&content).map_err(zipped)?;
            }
        }
        Ok(out.finish().map_err(zipped)?.into_inner())
    }

    /// 文件里记着的导出号。没有记的是空的。
    pub(super) fn exported(&mut self) -> Result<Option<String>, Failed> {
        let rel = self.rels("")?;
        let Some(rel) = rel.iter().find(|one| one.kind == "custom-properties") else {
            return Ok(None);
        };
        let Some(source) = self.read(&rel.target)? else {
            return Ok(None);
        };
        let part = Part::parse(source)?;
        let mut kids = part.root.kids.iter();
        let one = kids.find(|one| one.attr("name") == Some(PROPERTY));
        let value = one.and_then(|one| one.kids.first());
        Ok(value.map(|one| one.text.clone()))
    }

    /// 记下导出号。空的是不留：原来有的也去掉。
    pub(super) fn number(&mut self, number: Option<&str>) -> Result<(), Failed> {
        let rel = self.rels("")?;
        let rel = rel.iter().find(|one| one.kind == "custom-properties");
        let name = rel
            .map_or("docProps/custom.xml", |one| &one.target)
            .to_string();
        let existing = self.text(&name)?;
        let fresh = existing.is_none();
        let listed = existing.as_ref().is_some_and(|one| one.contains(PROPERTY));
        if number.is_none() && !listed {
            return Ok(());
        }
        let source = existing.unwrap_or_else(|| {
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Properties \
             xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/custom-properties\" \
             xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\"/>"
                .to_string()
        });
        let part = Part::parse(source.into_bytes())?;
        let mut patches = Patches::default();
        let mut next = 2;
        for one in &part.root.kids {
            if one.attr("name") == Some(PROPERTY) {
                patches.replace(one.range(), "");
            } else if let Some(pid) = one.attr("pid").and_then(|one| one.parse::<u32>().ok()) {
                next = next.max(pid.saturating_add(1));
            }
        }
        let source = patches.apply(&part.source, 0..part.source.len())?;
        let Some(number) = number else {
            return self.write(&name, source);
        };
        let property = format!(
            "<property fmtid=\"{{D5CDD505-2E9C-101B-9397-08002B2CF9AE}}\" pid=\"{next}\" \
             name=\"{PROPERTY}\"><vt:lpwstr xmlns:vt=\"http://schemas.openxmlformats.org/\
             officeDocument/2006/docPropsVTypes\">{number}</vt:lpwstr></property>"
        );
        let source = append(source, &[], &property)?;
        self.write(&name, source)?;
        if fresh {
            self.register(
                "",
                &name,
                &format!("{OFFICE}/custom-properties"),
                "application/vnd.openxmlformats-officedocument.custom-properties+xml",
            )?;
        }
        Ok(())
    }
}

/// 批注部件要改的。
pub(super) struct Comments<'a> {
    pub new: &'a [Comment],
    /// 新批注里看得见的字要写的格式。
    pub shown: String,
    pub dropped: HashSet<String>,
    /// 原有批注的号、段号和“已解决”要改成什么。
    pub done: HashMap<String, bool>,
    /// 原有批注里要带出新回复、却没有段号的：号到给它的段号。
    pub unnamed: HashMap<String, String>,
    /// 批注号到段号。
    pub paragraphs: HashMap<String, String>,
    /// 什么批注和修订都不留。
    pub bare: bool,
}

fn paragraph_ids(element: &El, out: &mut Vec<String>) {
    element.walk(&mut |one| {
        if one.name == "w:p"
            && let Some(id) = one.attr("w14:paraId")
        {
            out.push(id.to_string());
        }
    });
}

/// `shown`：看得见的字要写什么格式，样式默认就藏字的才要。
fn comment_xml(comment: &Comment, shown: &str) -> Result<String, Failed> {
    let mut out = format!(
        "<w:comment w:id=\"{}\" w:author=\"{}\"",
        comment.number,
        attribute(&comment.signer).map_err(unchecked)?
    );
    let id = format!("{:08X}", comment.number);
    let _ = write!(
        out,
        " w:date=\"{}\"><w:p w14:paraId=\"{id}\" w14:textId=\"77777777\"><w:r><w:annotationRef/>\
         </w:r><w:r>{shown}",
        attribute(&comment.date).map_err(unchecked)?
    );
    let mut veils = comment.said.veils.iter().copied().chain(repeat(false));
    let mut veiled = false;
    for (nth, line) in comment.text.split('\n').enumerate() {
        if nth > 0 {
            veils.next();
            out.push_str("<w:br/>");
        }
        let letters: Vec<(char, bool)> = line.chars().zip(veils.by_ref()).collect();
        let mut parts: Vec<_> = letters.chunk_by(|one, two| one.1 == two.1).collect();
        if parts.is_empty() {
            parts.push(&[]);
        }
        for part in parts {
            // 藏着的字另起一个 run。
            if let Some(&(_, veil)) = part.first().filter(|one| one.1 != veiled) {
                veiled = veil;
                out.push_str("</w:r><w:r>");
                out.push_str(match veiled {
                    true => "<w:rPr><w:vanish/></w:rPr>",
                    false => shown,
                });
            }
            let words: String = part.iter().map(|one| one.0).collect();
            out.push_str("<w:t xml:space=\"preserve\">");
            escape(&words, &mut out).map_err(unchecked)?;
            out.push_str("</w:t>");
        }
    }
    out.push_str("</w:r></w:p></w:comment>");
    Ok(out)
}

/// 回复关系表里的一条：哪条批注、回的是哪一条、解决了没有。
fn thread(id: &str, parent: Option<&str>, done: bool) -> Result<String, Failed> {
    let one = |text| attribute(text).map_err(unchecked);
    let parent = match parent {
        Some(parent) => format!(" w15:paraIdParent=\"{}\"", one(parent)?),
        None => String::new(),
    };
    let (id, done) = (one(id)?, u8::from(done));
    Ok(format!(
        "<w15:commentEx w15:paraId=\"{id}\"{parent} w15:done=\"{done}\"/>"
    ))
}

/// 改批注的三个部件。没有的、要用到的就新建。
pub(super) fn comments(
    package: &mut Package<'_>,
    main: &str,
    what: &Comments<'_>,
) -> Result<(), Failed> {
    let rels = package.rels(main)?;
    let folder = main.rsplit_once('/').map_or("", |one| one.0);
    let find = |kind: &str| rels.iter().find(|one| one.kind == kind && !one.external);
    let parts = [
        "comments",
        "commentsExtended",
        "commentsIds",
        "commentsExtensible",
    ];
    if what.bare {
        for kind in parts.into_iter().chain(["people"]) {
            if let Some(rel) = find(kind) {
                package.remove(main, rel)?;
            }
        }
        return Ok(());
    }

    // 删掉原有的批注，记下它们的段号。
    let mut gone = Vec::new();
    let mut remaining = 0;
    if let Some(rel) = find("comments")
        && let Some(bytes) = package.read(&rel.target)?
    {
        let part = Part::parse(bytes)?;
        let mut patches = Patches::default();
        for one in part.root.kids.iter().filter(|one| one.name == "w:comment") {
            let id = one.attr("w:id").unwrap_or_default();
            if what.dropped.contains(id) {
                paragraph_ids(one, &mut gone);
                patches.replace(one.range(), "");
                continue;
            }
            remaining += 1;
            if let Some(name) = what.unnamed.get(id) {
                let mut last = None;
                one.walk(&mut |one| {
                    if one.name == "w:p" {
                        last = Some(one);
                    }
                });
                if let Some(last) = last {
                    let tag = part.raw_name(last);
                    patches.insert(
                        last.start + 1 + tag.len(),
                        format!(" w14:paraId=\"{name}\""),
                    );
                }
            }
        }
        if !patches.is_empty() {
            let mut source = patches.apply(&part.source, 0..part.source.len())?;
            if !what.unnamed.is_empty() {
                source = append(source, &[("w14", W14)], "")?;
            }
            package.write(&rel.target, source)?;
        }
    }
    if remaining == 0 && what.new.is_empty() {
        for kind in parts {
            if let Some(rel) = find(kind) {
                package.remove(main, rel)?;
            }
        }
        return Ok(());
    }

    let gone: HashSet<_> = gone.into_iter().collect();
    let mut durable = HashSet::new();
    // 排好先后：同一份稿子再导一次，写出来的一个字节也不差。
    let done: BTreeMap<_, _> = what
        .done
        .iter()
        .filter_map(|(id, done)| Some((what.paragraphs.get(id)?.clone(), *done)))
        .collect();
    let parent = |comment: &Comment| {
        let parent = comment.parent.as_ref()?;
        let new = what
            .new
            .iter()
            .find(|one| one.number.to_string() == *parent);
        new.map(|one| format!("{:08X}", one.number))
            .or_else(|| what.paragraphs.get(parent).cloned())
    };

    let body: String = what
        .new
        .iter()
        .map(|one| comment_xml(one, &what.shown))
        .collect::<Result<_, _>>()?;
    let mut extended = String::new();
    let mut ids = String::new();
    for comment in what.new {
        let id = format!("{:08X}", comment.number);
        extended += &thread(&id, parent(comment).as_deref(), comment.resolved)?;
        let _ = write!(
            ids,
            "<w16cid:commentId w16cid:paraId=\"{id}\" w16cid:durableId=\"{id}\"/>"
        );
    }

    let each = [
        (
            "comments",
            "comments",
            format!("{OFFICE}/comments"),
            format!("{WORD}.comments+xml"),
            "w:comments",
            vec![("w", W), ("w14", W14)],
            body,
        ),
        (
            "commentsExtended",
            "commentsExtended",
            "http://schemas.microsoft.com/office/2011/relationships/commentsExtended".to_string(),
            format!("{WORD}.commentsExtended+xml"),
            "w15:commentsEx",
            vec![("w15", W15)],
            extended,
        ),
        (
            "commentsIds",
            "commentsIds",
            "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds".to_string(),
            format!("{WORD}.commentsIds+xml"),
            "w16cid:commentsIds",
            vec![("w16cid", W16CID)],
            ids,
        ),
    ];
    for (kind, file, relationship, content_type, root, namespaces, content) in each {
        let existing = find(kind).map(|one| one.target.clone());
        let name = existing
            .clone()
            .unwrap_or_else(|| resolve(folder, &format!("{file}.xml")));
        let mut source = package.text(&name)?;
        // 改了“已解决”的，原来就有的那几条。
        let mut listed = HashSet::new();
        // 删掉的批注在这两个部件里的记录一起删。
        if let Some(text) = &source
            && kind != "comments"
        {
            let part = Part::parse(text.clone().into_bytes())?;
            let mut patches = Patches::default();
            for one in &part.root.kids {
                let id = one.attr("w15:paraId").or_else(|| one.attr("w16cid:paraId"));
                if id.is_some_and(|id| gone.contains(id)) {
                    durable.extend(one.attr("w16cid:durableId").map(str::to_string));
                    patches.replace(one.range(), "");
                } else if kind == "commentsExtended"
                    && let Some((id, &done)) = id.and_then(|id| done.get_key_value(id))
                {
                    // 解决了没有只有这个部件记，别的部件连这个前缀都没声明。原件用的可能是另一个前缀，
                    // 整条重写。
                    listed.insert(id);
                    let parent = one.attr("w15:paraIdParent");
                    patches.replace(one.range(), thread(id, parent, done)?);
                }
            }
            source = Some(patches.apply(&part.source, 0..part.source.len())?);
        }
        // 原来没有这一条记录、现在要标成已解决的。
        let mut content = content;
        if kind == "commentsExtended" {
            for (id, &done) in done.iter().filter(|one| !listed.contains(one.0)) {
                content += &thread(id, None, done)?;
            }
        }
        if content.is_empty() && listed.is_empty() {
            if let Some(source) = source {
                package.write(&name, source)?;
            }
            continue;
        }
        let fresh = source.is_none();
        let source = source.unwrap_or_else(|| {
            format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<{root}/>")
        });
        let source = append(source, &namespaces, &content)?;
        package.write(&name, source)?;
        if fresh {
            package.register(main, &name, &relationship, &content_type)?;
        }
    }
    // 删掉的批注在这里按 durableId 记着时间。
    if let Some(rel) = find("commentsExtensible").filter(|_| !durable.is_empty())
        && let Some(bytes) = package.read(&rel.target)?
    {
        let part = Part::parse(bytes)?;
        let mut patches = Patches::default();
        for one in &part.root.kids {
            let id = one.attrs.iter().find(|one| one.0.ends_with(":durableId"));
            if id.is_some_and(|id| durable.contains(&id.1)) {
                patches.replace(one.range(), "");
            }
        }
        if !patches.is_empty() {
            let source = patches.apply(&part.source, 0..part.source.len())?;
            package.write(&rel.target, source)?;
        }
    }
    Ok(())
}
