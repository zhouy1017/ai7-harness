//! 照抄出来的第二份：挪动记成一处删、一处插，图、文本框和注号在文件里就写了两遍。原件里的编号
//! 只能有一处，第二份的另起；里面套着的批注和书签只跟第二份走。

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

use super::{
    Failed,
    compose::{Book, Region},
    leaves::Leaves,
    plan::{Ed, What},
    write::unchecked,
    xml::{El, Part, Patches, attribute},
};

/// 图的编号，Word 只认三十一位的。
const HIGHEST: u64 = i32::MAX as u64;

#[derive(Default)]
pub(super) struct Copies {
    /// 哪几片写了不止一遍，抄的那一遍要换号。
    twice: HashSet<u32>,
    /// 其中旧的那一份还留着、记成删掉的。
    left: HashSet<u32>,
    /// 旧处删了的，里面的批注和书签归抄的头一份，这里是还没有写的。
    marks: HashSet<u32>,
    /// 注号换成几号：照 [`model_key`](super::leaves::model_key) 的叫法。
    notes: HashMap<String, String>,
    /// 图的编号和 VML 的名字，用过哪些。
    numbers: HashSet<u64>,
    next: u64,
    names: HashSet<String>,
}

fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

fn drawing(element: &El) -> bool {
    matches!(local(&element.name), "docPr" | "cNvPr")
}

/// VML 的图形。`v:shapetype` 是样子，几个图形共用一个，不算。
fn shape(element: &El) -> bool {
    element.name.starts_with("v:") && element.name != "v:shapetype"
}

/// 批注、书签和许可的记号。
fn range_mark(name: &str) -> bool {
    ["w:comment", "w:bookmark", "w:perm"]
        .iter()
        .any(|one| name.starts_with(one))
}

/// 这个属性是不是给图形或者嵌入的对象起的名字。
fn names(element: &El, attribute: &str) -> bool {
    match local(attribute) {
        "id" => attribute == "id" && shape(element),
        "spid" | "ObjectID" => true,
        _ => false,
    }
}

/// 一份抄件里，原来的编号各换成了什么。
#[derive(Default)]
struct Renamed {
    /// VML 的图形和嵌入的对象。
    names: HashMap<String, String>,
    shapes: HashMap<String, u64>,
    revisions: HashMap<String, u64>,
}

/// 开始标签里一个属性在哪里：连同前面的空白，和引号里的值。
struct Attribute {
    whole: Range<usize>,
    value: Range<usize>,
}

/// 开始标签里的各个属性，和 [`El::attrs`] 一样不算命名空间的声明，一样的先后。
fn attributes(tag: &str, from: usize) -> Vec<Attribute> {
    let mut all = Vec::new();
    let mut at = tag.find(char::is_whitespace).unwrap_or(tag.len());
    while let Some(equals) = tag[at..].find('=').map(|one| at + one) {
        let after = &tag[equals + 1..];
        let open = equals + 1 + (after.len() - after.trim_start().len());
        let Some(quote) = tag[open..].chars().next() else {
            break;
        };
        let Some(length) = tag[open + 1..].find(quote) else {
            break;
        };
        let close = open + 1 + length;
        if !tag[at..equals].trim().starts_with("xmlns") {
            all.push(Attribute {
                whole: from + at..from + close + 1,
                value: from + open + 1..from + close,
            });
        }
        at = close + 1;
    }
    all
}

impl Copies {
    pub(super) fn new(book: &Book<'_>, leaves: &Leaves<'_>, regions: &[Region]) -> Self {
        let mut out = Self::default();
        let mut copied: HashMap<u32, usize> = HashMap::new();
        let mut gone = HashSet::new();
        for item in regions.iter().flat_map(|region| &region.items) {
            let (What::Orig(tok) | What::Copy(tok)) = item.what else {
                continue;
            };
            let at = leaves.toks[tok as usize].leaf;
            // 几个记号的一片，在头一个那里写。
            let leaf = leaves.leaves.get(at as usize);
            if leaf.is_none_or(|leaf| leaf.text || leaf.toks.start != tok) {
                continue;
            }
            match item.what {
                What::Copy(_) => *copied.entry(at).or_default() += 1,
                _ if item.ed == Ed::Deleted => _ = gone.insert(at),
                _ => {}
            }
        }
        for (at, count) in copied {
            let gone = gone.contains(&at);
            // 不记修订时旧处的没有了，抄的就是唯一的一份。
            if count > 1 || !gone || book.track {
                out.twice.insert(at);
            }
            if gone && book.track {
                out.left.insert(at);
            }
            if gone {
                out.marks.insert(at);
            }
        }
        out.notes = book
            .renewed
            .iter()
            .map(|one| (one.key.clone(), one.id.clone()))
            .collect();
        out
    }

    pub(super) fn idle(&self) -> bool {
        self.twice.is_empty()
    }

    /// 这个部件里用过哪些编号。
    pub(super) fn learn(&mut self, root: &El) {
        root.walk(&mut |one| {
            if drawing(one)
                && let Some(id) = one.attr("id").and_then(|id| id.parse().ok())
            {
                self.numbers.insert(id);
                self.next = self.next.max(id + 1);
            }
            let all = one.attrs.iter().filter(|(name, _)| names(one, name));
            self.names.extend(all.map(|(_, value)| value.clone()));
        });
    }

    fn number(&mut self) -> u64 {
        loop {
            if !(1..=HIGHEST).contains(&self.next) {
                self.next = 1;
            }
            self.next += 1;
            if self.numbers.insert(self.next - 1) {
                return self.next - 1;
            }
        }
    }

    /// 照原来的名字起一个没用过的：末尾的数往上加。
    fn name(&mut self, old: &str) -> String {
        let stem = old.trim_end_matches(|one: char| one.is_ascii_digit());
        let mut nth: u64 = old[stem.len()..].parse().unwrap_or(0);
        loop {
            nth = nth.wrapping_add(1);
            let name = format!("{stem}{nth}");
            if self.names.insert(name.clone()) {
                return name;
            }
        }
    }

    /// 第 `leaf` 片写成了 `xml`，要不要换号、去记号。`copy`：是抄到新处的那一份。
    pub(super) fn written(
        &mut self,
        part: &Part,
        (leaf, element): (u32, &El),
        copy: bool,
        xml: String,
        revision: &mut dyn FnMut() -> u64,
    ) -> Result<String, Failed> {
        // 里面不套东西的，只有注号有编号。
        if element.kids.is_empty() && !element.name.ends_with("noteReference") {
            return Ok(xml);
        }
        match copy {
            true if self.twice.contains(&leaf) => {
                let bare = !self.marks.remove(&leaf);
                self.renumber(part, &xml, bare, revision)
            }
            false if self.left.contains(&leaf) => unmarked(part, &xml),
            _ => Ok(xml),
        }
    }

    /// 整个照抄的一段 XML 换上自己的编号。`bare`：里面的批注和书签不要。
    pub(super) fn renumber(
        &mut self,
        part: &Part,
        xml: &str,
        bare: bool,
        revision: &mut dyn FnMut() -> u64,
    ) -> Result<String, Failed> {
        let (part, range) = parsed(part, xml)?;
        // 先都起好名字：里面有互相指着的。
        let mut known = Renamed::default();
        for one in &part.root.kids {
            one.walk(&mut |one| {
                for (name, value) in &one.attrs {
                    if names(one, name) && !known.names.contains_key(value) {
                        known.names.insert(value.clone(), self.name(value));
                    }
                }
            });
        }
        let mut patches = Patches::default();
        for one in &part.root.kids {
            self.patch(&part, one, bare, &mut known, revision, &mut patches)?;
        }
        // 组合里的连接线指着别的图形。
        for one in &part.root.kids {
            one.walk(&mut |one| {
                if matches!(local(&one.name), "stCxn" | "endCxn")
                    && let Some(new) = one.attr("id").and_then(|id| known.shapes.get(id))
                {
                    let all = attributes(part.open_tag(one), one.start);
                    for ((name, _), at) in one.attrs.iter().zip(all) {
                        if name == "id" {
                            patches.replace(at.value, new.to_string());
                        }
                    }
                }
            });
        }
        patches.apply(&part.source, range)
    }

    fn patch(
        &mut self,
        part: &Part,
        element: &El,
        bare: bool,
        known: &mut Renamed,
        revision: &mut dyn FnMut() -> u64,
        patches: &mut Patches,
    ) -> Result<(), Failed> {
        let name = element.name.as_str();
        // 内容控件的号可以不写，Word 自己会补。
        if bare && range_mark(name) || name == "w:id" {
            patches.replace(element.range(), "");
            return Ok(());
        }
        let places = attributes(part.open_tag(element), element.start);
        if places.len() != element.attrs.len() {
            return Err(Failed::broken("标签里的属性数不对"));
        }
        for ((key, value), at) in element.attrs.iter().zip(places) {
            let new = match (key.as_str(), local(key)) {
                ("id", _) if drawing(element) => {
                    let new = self.number();
                    known.shapes.insert(value.clone(), new);
                    new.to_string()
                }
                ("w:id", _) if range_mark(name) => continue,
                ("w:id", _) if name.ends_with("noteReference") => {
                    let kind = if name.starts_with("w:end") { 'e' } else { 'f' };
                    match self.notes.get(&format!("n:{kind}:{value}")) {
                        Some(new) => new.clone(),
                        None => continue,
                    }
                }
                // 剩下的都是修订。起止、同一处的两种写法是一个号的，还是一个号。
                ("w:id", _) => {
                    let new = known.revisions.entry(value.clone());
                    new.or_insert_with(&mut *revision).to_string()
                }
                // 段号、图形在哪儿的号，丢了没关系。
                (_, "paraId" | "textId" | "anchorId" | "editId") => {
                    patches.replace(at.whole, "");
                    continue;
                }
                (_, "ShapeID" | "shapeid" | "idref") => {
                    let bare = value.trim_start_matches('#');
                    let Some(new) = known.names.get(bare) else {
                        continue;
                    };
                    let hash = &value[..value.len() - bare.len()];
                    format!("{hash}{new}")
                }
                _ if names(element, key) => match known.names.get(value) {
                    Some(new) => new.clone(),
                    None => continue,
                },
                _ => continue,
            };
            patches.replace(at.value, attribute(&new).map_err(unchecked)?);
        }
        for one in &element.kids {
            self.patch(part, one, bare, known, revision, patches)?;
        }
        Ok(())
    }
}

/// 一段 XML 套上部件的根再读一遍，前缀才认得。返回它在哪里。
fn parsed(part: &Part, xml: &str) -> Result<(Part, Range<usize>), Failed> {
    let open = part.open_tag(&part.root);
    let close = part.raw_name(&part.root);
    let part = Part::parse(format!("{open}{xml}</{close}>").into_bytes())?;
    Ok((part, open.len()..open.len() + xml.len()))
}

/// 去掉里面的批注和书签。
fn unmarked(part: &Part, xml: &str) -> Result<String, Failed> {
    let (part, range) = parsed(part, xml)?;
    let mut patches = Patches::default();
    part.root.walk(&mut |one| {
        if range_mark(&one.name) {
            patches.replace(one.range(), "");
        }
    });
    patches.apply(&part.source, range)
}
