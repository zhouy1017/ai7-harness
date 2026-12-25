//! 照排好的记号改写一个 `w:p`：没动的部件原样留着，改到的 run 拆开重写，修订写成 Word 的修订。

use std::{
    collections::{HashMap, HashSet},
    fmt::Write as _,
    ops::Range,
};

use super::{
    Failed,
    plan::{Ed, Item, Sg, What},
    units::{Emit, Tok, Unit, anchors_of, branch, inline_anchor, is_deletion, is_insertion},
    xml::{El, Part, Patches, attribute, escape},
};
use crate::model::{Style, View};

/// 一段正文在改写中分成几截的地方。XML 里写不出这个字，不会和原文混。
const CUT: char = '\u{1}';
/// 一截的属性写成这个，内容就是整段现成的 XML，外面不再包段落。
pub(super) const WHOLE: &str = "\u{2}";

/// 修订的署名和时间。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Signer {
    pub name: String,
    pub date: String,
}

/// 改写时大家共用的。
pub(super) struct Shared<'a> {
    pub toks: &'a [Tok],
    pub units: &'a HashMap<(usize, usize), Vec<Unit>>,
    pub field_ends: &'a HashMap<usize, usize>,
    pub styles: &'a [Style],
    pub signers: &'a [Signer],
    /// 编辑的署名是第几个。
    pub editor: usize,
    /// 编辑改过的地方写成修订。
    pub track: bool,
    pub view: View,
    /// 不要了的原有批注。
    pub dropped: &'a HashSet<String>,
    /// 带着修订的文本框收拾好以后的样子，按元素开头记。
    pub cleaned: &'a HashMap<(usize, usize), (usize, String)>,
    /// 原有批注新加的回复：批注号到回复号。回复的范围记号跟着原批注放。
    pub replies: &'a HashMap<String, Vec<u32>>,
    pub next_id: u64,
}

/// 一个部件。
#[derive(Clone, Copy)]
pub(super) struct Source<'a> {
    pub part: &'a Part,
    /// 在单位表里的号。
    pub number: usize,
    pub prefix: &'a str,
}

/// 一个原件段落改写出来的样子。
pub(super) struct Rendered {
    /// 放在它前面、后面的整段。
    pub before: String,
    pub after: String,
    /// 段落本身分成几截，每一截是属性和内容。
    pub pieces: Vec<(String, String)>,
    /// 段落标记没有了（没有记成修订的），内容并到下一段去。
    pub join_next: bool,
    /// 字全删掉了。
    pub emptied: bool,
    /// 有没有任何改动。没有就一个字节也不动。
    pub changed: bool,
}

/// 游标。
pub(super) struct Cursor<'a> {
    pub items: &'a [Item],
    pub at: usize,
}

impl<'a> Cursor<'a> {
    pub(super) fn new(items: &'a [Item]) -> Self {
        Self { items, at: 0 }
    }

    fn peek(&self) -> Option<&'a Item> {
        self.items.get(self.at)
    }

    /// 接下来不是原件记号的那几项。
    fn loose(&self) -> &'a [Item] {
        let rest = &self.items[self.at..];
        let end = rest
            .iter()
            .position(|item| matches!(item.what, What::Orig(_)));
        &rest[..end.unwrap_or(rest.len())]
    }

    /// 开头那几项里，到最后一个段落标记为止是整段。
    fn whole(&self) -> &'a [Item] {
        let loose = self.loose();
        let end = loose
            .iter()
            .rposition(|item| item.what == What::New(Tok::Break));
        &loose[..end.map_or(0, |end| end + 1)]
    }
}

#[derive(Clone)]
struct Wrapper {
    open: String,
    close: String,
    /// 原有的修订：真是插入，假是删除。
    revision: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Content {
    Text(String),
    Element(Range<usize>),
    Raw(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Status {
    ed: Ed,
    sg: Option<Sg>,
}

const PLAIN: Status = Status {
    ed: Ed::Kept,
    sg: None,
};

impl Status {
    fn of(item: &Item) -> Self {
        Self {
            ed: item.ed,
            sg: item.sg,
        }
    }

    fn deletes(self) -> bool {
        self.ed == Ed::Deleted || self.sg.is_some_and(|one| !one.add)
    }
}

/// 一个段落里走到哪里了。
struct Walk<'a> {
    source: Source<'a>,
    strip: bool,
    /// 抄一份放到别处：留下的字都算编辑插入的。
    copy: bool,
    /// 整段删掉了，看不见的东西（域指令）也跟着删。
    gone: bool,
    balanced: bool,
    patches: Patches,
    wrappers: Vec<Wrapper>,
    /// 插入的新字照哪一个 run 的格式。
    look: String,
    deleting: bool,
    /// 等域显示的字收尾以后再插。
    held: Option<usize>,
    cuts: Vec<Option<u32>>,
    /// 落在两处拆段中间的挪来段落：排在第几截后面，和它的记号。
    moved: Vec<(usize, [Item; 2])>,
    changed: bool,
}

impl<'a> Shared<'a> {
    fn id(&mut self) -> u64 {
        self.next_id += 1;
        self.next_id - 1
    }

    fn revision(&mut self, prefix: &str, tag: &str, signer: usize) -> Result<String, Failed> {
        let id = self.id();
        let signer = &self.signers[signer];
        let mut open = format!(
            "<{prefix}{tag} {prefix}id=\"{id}\" {prefix}author=\"{}\"",
            attribute(&signer.name)?
        );
        // 原件里有的修订可能没记时间。
        if !signer.date.is_empty() {
            let _ = write!(open, " {prefix}date=\"{}\"", attribute(&signer.date)?);
        }
        Ok(open)
    }

    /// 一个 run 连同它的修订外壳。
    fn run(
        &mut self,
        source: Source<'_>,
        open: &str,
        look: &str,
        status: Status,
        contents: &[Content],
    ) -> Result<String, Failed> {
        let prefix = source.prefix;
        if status.ed == Ed::Deleted && !self.track {
            return Ok(String::new());
        }
        let deleted = status.deletes();
        let mut out = format!("{open}{look}");
        for content in contents {
            match content {
                Content::Text(text) => {
                    let name = if deleted { "delText" } else { "t" };
                    let _ = write!(out, "<{prefix}{name} xml:space=\"preserve\">");
                    escape(text, &mut out)?;
                    let _ = write!(out, "</{prefix}{name}>");
                }
                Content::Element(range) => {
                    let one = match self.cleaned.get(&(source.number, range.start)) {
                        Some((_, cleaned)) => cleaned.clone(),
                        None => source.part.slice(range.clone()).to_string(),
                    };
                    let name = one.strip_prefix('<').unwrap_or(&one);
                    let renamed = match deleted {
                        true => [("instrText", "delInstrText")]
                            .iter()
                            .find(|(from, _)| name.starts_with(&format!("{prefix}{from}")))
                            .map(|(from, to)| {
                                one.replace(&format!("{prefix}{from}"), &format!("{prefix}{to}"))
                            }),
                        false => None,
                    };
                    out.push_str(renamed.as_deref().unwrap_or(&one));
                }
                Content::Raw(raw) => out.push_str(raw),
            }
        }
        let _ = write!(out, "</{prefix}r>");
        let remover = status.sg.filter(|one| !one.add).map(|one| one.signer);
        let remover = remover.or((status.ed == Ed::Deleted).then_some(self.editor));
        if let Some(signer) = remover {
            let open = self.revision(prefix, "del", signer)?;
            out = format!("{open}>{out}</{prefix}del>");
        }
        let adder = status.sg.filter(|one| one.add).map(|one| one.signer);
        let adder = adder.or((status.ed == Ed::Inserted && self.track).then_some(self.editor));
        if let Some(signer) = adder {
            let open = self.revision(prefix, "ins", signer)?;
            out = format!("{open}>{out}</{prefix}ins>");
        }
        Ok(out)
    }
}

impl<'a> Walk<'a> {
    fn inside_insertion(&self) -> Option<usize> {
        self.wrappers
            .iter()
            .position(|one| one.revision == Some(true))
    }

    /// 从第 `depth` 层往里的外壳先合上，放进 `what`，再打开。重新打开的修订换一个号。
    fn outside(&mut self, shared: &mut Shared<'_>, depth: usize, what: &str) -> String {
        let mut out = String::new();
        for wrapper in self.wrappers[depth..].iter().rev() {
            out.push_str(&wrapper.close);
        }
        out.push_str(what);
        for wrapper in &self.wrappers[depth..] {
            match wrapper.revision {
                None => out.push_str(&wrapper.open),
                Some(_) => out.push_str(&renumber(&wrapper.open, self.source.prefix, shared.id())),
            }
        }
        out
    }

    /// 插进来的一串记号：字、拆段和批注的起止。
    fn insert(&mut self, shared: &mut Shared<'_>, items: &[&Item]) -> Result<String, Failed> {
        let source = self.source;
        let prefix = source.prefix;
        let mut out = String::new();
        let mut run: (Status, Vec<Content>) = (PLAIN, Vec::new());
        let open = format!("<{prefix}r>");
        macro_rules! flush {
            () => {
                if !run.1.is_empty() {
                    let xml = shared.run(source, &open, &self.look, run.0, &run.1)?;
                    let added = run.0.ed == Ed::Inserted && shared.track
                        || run.0.sg.is_some_and(|one| one.add);
                    // 插入的修订不能套在别人插入的修订里面。
                    match self.inside_insertion().filter(|_| added) {
                        Some(depth) => out.push_str(&self.outside(shared, depth, &xml)),
                        None => out.push_str(&xml),
                    }
                    run.1.clear();
                }
            };
        }
        // 上一个记号是不是拆段：挪来的整段只能落在两截中间。
        let mut cut = false;
        let mut items_left = items.iter();
        while let Some(item) = items_left.next() {
            let after_cut = std::mem::replace(&mut cut, item.what == What::New(Tok::Break));
            match &item.what {
                What::New(Tok::Char(one)) => {
                    let status = Status::of(item);
                    if status != run.0 {
                        flush!();
                        run.0 = status;
                    }
                    push_char(&mut run.1, prefix, *one)?;
                }
                What::New(Tok::Break) => {
                    flush!();
                    self.cuts.push(item.level);
                    out.push_str(&self.outside(shared, 0, &CUT.to_string()));
                }
                What::Marker(marker) => {
                    flush!();
                    out.push_str(&marker.xml.replace("w:", prefix));
                }
                What::Moved { .. } if after_cut => {
                    flush!();
                    let Some(own) = items_left.next() else {
                        return Err(Failed::broken("挪过的段没有段落标记"));
                    };
                    let both = [(*item).clone(), (*own).clone()];
                    self.moved.push((self.cuts.len(), both));
                    cut = true;
                }
                // 原件里的锚点不能凭空再长出一个来。
                What::New(_) | What::Moved { .. } | What::Orig(_) => {
                    return Err(Failed::broken("稿件里有一样原件里找不到的东西"));
                }
            }
        }
        flush!();
        if !items.is_empty() {
            self.changed = true;
        }
        Ok(out)
    }

    /// 第 `token` 个记号前面该插的。
    fn before(
        &mut self,
        shared: &mut Shared<'_>,
        cursor: &mut Cursor<'_>,
    ) -> Result<String, Failed> {
        let loose: Vec<_> = cursor.loose().iter().collect();
        cursor.at += loose.len();
        self.insert(shared, &loose)
    }

    /// 一个记号后面该插的。开头的批注记号留给下一个记号。
    fn after(
        &mut self,
        shared: &mut Shared<'_>,
        cursor: &mut Cursor<'_>,
    ) -> Result<String, Failed> {
        let loose = cursor.loose();
        let end = loose
            .iter()
            .position(|item| matches!(&item.what, What::Marker(one) if one.opens));
        let taken: Vec<_> = loose[..end.unwrap_or(loose.len())].iter().collect();
        cursor.at += taken.len();
        self.insert(shared, &taken)
    }

    /// 取一个原件记号的状态。抄过来的段里没有的记号不抄。
    fn take(&mut self, cursor: &mut Cursor<'_>, token: usize) -> Result<Option<Status>, Failed> {
        match cursor.peek() {
            Some(item) if item.what == What::Orig(token) => {
                cursor.at += 1;
                let mut status = Status::of(item);
                if self.copy {
                    if status.ed == Ed::Deleted {
                        return Ok(None);
                    }
                    status.ed = Ed::Inserted;
                }
                Ok(Some(status))
            }
            _ if self.copy => Ok(None),
            _ => Err(Failed::broken("记号的先后对不上")),
        }
    }

    fn hidden_status(&self) -> Status {
        let ed = match (self.copy, self.gone && self.balanced) {
            (true, _) => Ed::Inserted,
            (false, true) => Ed::Deleted,
            (false, false) => Ed::Kept,
        };
        Status { ed, sg: None }
    }

    fn walk(
        &mut self,
        shared: &mut Shared<'_>,
        cursor: &mut Cursor<'_>,
        element: &'a El,
        revised: (bool, bool),
    ) -> Result<(), Failed> {
        for one in &element.kids {
            match one.name.as_str() {
                "w:pPr" | "w:rPr" | "w:sdtPr" | "w:sdtEndPr" | "w:rubyPr" => {}
                "w:r" => self.run(shared, cursor, one, revised)?,
                "w:commentRangeStart" | "w:commentRangeEnd" => self.comment(shared, one)?,
                "w:bookmarkStart" | "w:bookmarkEnd" => {
                    if self.copy {
                        self.remove(one);
                    }
                }
                "w:moveFromRangeStart"
                | "w:moveFromRangeEnd"
                | "w:moveToRangeStart"
                | "w:moveToRangeEnd" => {
                    if self.strip {
                        self.remove(one);
                    }
                }
                "mc:AlternateContent" => {
                    if let Some(inner) = branch(one) {
                        self.walk(shared, cursor, inner, revised)?;
                    }
                }
                name => {
                    let key = (self.source.number, one.start);
                    let atom = inline_anchor(one).is_some()
                        || name == "w:fldSimple" && shared.units.contains_key(&key);
                    if atom {
                        self.atom(shared, cursor, one)?;
                    } else if is_insertion(name) || is_deletion(name) {
                        self.wrapped(shared, cursor, one, revised)?;
                    } else if !one.empty() {
                        self.wrappers.push(Wrapper {
                            open: self.source.part.open_tag(one).to_string(),
                            close: format!("</{}>", self.source.part.raw_name(one)),
                            revision: None,
                        });
                        self.walk(shared, cursor, one, revised)?;
                        self.wrappers.pop();
                    }
                }
            }
        }
        Ok(())
    }

    /// 原有的修订外壳。
    fn wrapped(
        &mut self,
        shared: &mut Shared<'_>,
        cursor: &mut Cursor<'_>,
        element: &'a El,
        revised: (bool, bool),
    ) -> Result<(), Failed> {
        let insertion = is_insertion(&element.name);
        let inside = (revised.0 || insertion, revised.1 || !insertion);
        if element.empty() {
            if self.strip {
                self.remove(element);
            }
            return Ok(());
        }
        if !self.strip {
            self.wrappers.push(Wrapper {
                open: self.source.part.open_tag(element).to_string(),
                close: format!("</{}>", self.source.part.raw_name(element)),
                revision: Some(insertion),
            });
            self.walk(shared, cursor, element, inside)?;
            self.wrappers.pop();
            return Ok(());
        }
        // 不采纳时插入里夹着图和脚注引用的，外壳要留着：稿件里这样东西还在。
        let mut anchored = false;
        element.walk(&mut |one| anchored |= !anchors_of(one).is_empty());
        let keep = shared.view == View::Original && insertion && anchored && !self.copy;
        if keep {
            self.wrappers.push(Wrapper {
                open: self.source.part.open_tag(element).to_string(),
                close: format!("</{}>", self.source.part.raw_name(element)),
                revision: Some(insertion),
            });
        } else {
            self.patches.replace(element.start..element.open_end, "");
            self.patches.replace(element.close_start..element.end, "");
            self.changed = true;
        }
        self.walk(shared, cursor, element, inside)?;
        if keep {
            self.wrappers.pop();
        }
        Ok(())
    }

    fn remove(&mut self, element: &El) {
        self.patches.replace(element.range(), "");
        self.changed = true;
    }

    fn comment(&mut self, shared: &mut Shared<'_>, element: &El) -> Result<(), Failed> {
        let id = element.attr("w:id").unwrap_or_default();
        if self.copy || shared.dropped.contains(id) {
            self.remove(element);
        } else if let Some(replies) = shared.replies.get(id) {
            let prefix = self.source.prefix;
            let name = element.name.trim_start_matches("w:");
            for reply in replies {
                let mut xml = format!("<{prefix}{name} {prefix}id=\"{reply}\"/>");
                if name == "commentRangeEnd" {
                    let _ = write!(
                        xml,
                        "<{prefix}r><{prefix}commentReference {prefix}id=\"{reply}\"/></{prefix}r>"
                    );
                }
                self.patches.insert(element.end, xml);
                self.changed = true;
            }
        }
        Ok(())
    }

    /// 段落里直接放着的一样东西（公式这些），整个是一截。
    fn atom(
        &mut self,
        shared: &mut Shared<'_>,
        cursor: &mut Cursor<'_>,
        element: &'a El,
    ) -> Result<(), Failed> {
        let key = (self.source.number, element.start);
        let Some(unit) = shared.units.get(&key).and_then(|one| one.first()) else {
            return Ok(());
        };
        if unit.toks.is_empty() {
            return Ok(());
        }
        let before = self.before(shared, cursor)?;
        let mut status = None;
        for token in unit.toks.clone() {
            let found = self.take(cursor, token)?;
            status = status.or(found);
        }
        let after = self.after(shared, cursor)?;
        self.patches.insert(element.start, before);
        match status {
            None => self.remove(element),
            Some(PLAIN) => {}
            Some(_) if element.name == "w:fldSimple" => {
                return Err(Failed::broken("改动碰到了一个写法特殊的域"));
            }
            Some(status) if status.ed == Ed::Deleted && !shared.track => self.remove(element),
            Some(status) => {
                let tag = if status.deletes() { "del" } else { "ins" };
                let signer = status.sg.map_or(shared.editor, |one| one.signer);
                if status.deletes() || shared.track {
                    let prefix = self.source.prefix;
                    let open = shared.revision(prefix, tag, signer)?;
                    self.patches.insert(element.start, format!("{open}>"));
                    self.patches
                        .insert(element.end, format!("</{prefix}{tag}>"));
                    self.changed = true;
                }
            }
        }
        self.patches.insert(element.end, after);
        Ok(())
    }

    fn run(
        &mut self,
        shared: &mut Shared<'_>,
        cursor: &mut Cursor<'_>,
        element: &'a El,
        revised: (bool, bool),
    ) -> Result<(), Failed> {
        let source = self.source;
        let counted = match shared.view {
            View::Clean => !revised.1,
            View::Original => !revised.0,
        };
        let units = shared
            .units
            .get(&(source.number, element.start))
            .map_or(&[][..], |one| &one[..]);
        let anchored = units.iter().any(|unit| !unit.toks.is_empty());
        // 不在稿件里的那一种内容：要收拾修订时去掉，不然原样留着。
        if !counted && self.strip && !(shared.view == View::Original && anchored) {
            self.remove(element);
            return Ok(());
        }
        let properties = element.child("w:rPr");
        let change = properties.and_then(|one| one.child("w:rPrChange"));
        let look = |with_change: bool| -> String {
            let Some(properties) = properties else {
                return String::new();
            };
            match change.filter(|_| !with_change) {
                Some(change) => [
                    source.part.slice(properties.start..change.start),
                    source.part.slice(change.end..properties.end),
                ]
                .concat(),
                None => source.part.slice(properties.range()).to_string(),
            }
        };
        let open = source.part.open_tag(element);
        if element.empty() {
            return Ok(());
        }
        // 原来就在删掉的外壳里、又要留下的字，写法要换回来。
        let restored = self.strip && counted && revised.1;
        let commented = element.child("w:commentReference");
        if let Some(reference) = commented {
            let id = reference.attr("w:id").unwrap_or_default();
            if self.copy || shared.dropped.contains(id) {
                self.remove(element);
                return Ok(());
            }
        }

        let mut out = String::new();
        let mut segment: (Status, Vec<Content>) = (PLAIN, Vec::new());
        let mut rewritten = restored || (self.copy && anchored);
        let mut runs = 0;
        macro_rules! flush {
            () => {
                if !segment.1.is_empty() {
                    let look = look(!self.strip && runs == 0);
                    let xml = shared.run(source, open, &look, segment.0, &segment.1)?;
                    let added = segment.0.ed == Ed::Inserted && shared.track
                        || segment.0.sg.is_some_and(|one| one.add);
                    match self.inside_insertion().filter(|_| added && !self.copy) {
                        Some(depth) => out.push_str(&self.outside(shared, depth, &xml)),
                        None => out.push_str(&xml),
                    }
                    segment.1.clear();
                    runs += 1;
                }
            };
        }
        macro_rules! put {
            ($xml:expr) => {
                let xml: String = $xml;
                if !xml.is_empty() {
                    flush!();
                    out.push_str(&xml);
                    rewritten = true;
                }
            };
        }
        for unit in units {
            let content = match &unit.emit {
                Emit::Text(text) => Content::Text(text.clone()),
                Emit::Element(range) => Content::Element(range.clone()),
            };
            if unit.toks.is_empty() {
                let reference =
                    commented.is_some_and(|one| content == Content::Element(one.range()));
                let status = match reference {
                    true => PLAIN,
                    false => self.hidden_status(),
                };
                let status = if counted { status } else { PLAIN };
                if status != segment.0 {
                    flush!();
                    segment.0 = status;
                }
                rewritten |= status != PLAIN;
                segment.1.push(content);
            } else {
                if !self.deleting {
                    self.look = look(false);
                }
                let xml = self.before(shared, cursor)?;
                put!(xml);
                let mut status = None;
                for token in unit.toks.clone() {
                    let found = self.take(cursor, token)?;
                    status = status.or(found);
                }
                if let Some(mut status) = status {
                    if !counted {
                        status = PLAIN;
                    }
                    // 第一处删掉的字的格式，换上的字照它。
                    if status.deletes() && !self.deleting {
                        self.look = look(false);
                    }
                    self.deleting = status.deletes();
                    if status != segment.0 {
                        flush!();
                        segment.0 = status;
                    }
                    rewritten |= status != PLAIN;
                    segment.1.push(content);
                } else {
                    rewritten = true;
                }
                let held = unit
                    .toks
                    .clone()
                    .find_map(|token| shared.field_ends.get(&token).copied());
                match held {
                    Some(end) => self.held = Some(end),
                    None => {
                        let xml = self.after(shared, cursor)?;
                        put!(xml);
                    }
                }
            }
        }
        if self.held == Some(element.start) {
            self.held = None;
            let xml = self.after(shared, cursor)?;
            put!(xml);
        }
        flush!();
        if rewritten || runs > 1 {
            self.patches.replace(element.range(), out);
            self.changed = true;
        } else if self.strip {
            if let Some(change) = change {
                self.remove(change);
            }
            for one in &element.kids {
                if let Some((end, cleaned)) = shared.cleaned.get(&(source.number, one.start)) {
                    self.patches.replace(one.start..*end, cleaned.clone());
                    self.changed = true;
                }
            }
        }
        Ok(())
    }
}

fn push_char(contents: &mut Vec<Content>, prefix: &str, one: char) -> Result<(), Failed> {
    let element = match one {
        '\n' => "br",
        '\t' => "tab",
        '\u{2011}' => "noBreakHyphen",
        '\u{ad}' => "softHyphen",
        '\r' => return Err(Failed::unwritable(one)),
        one if !super::xml::writable(one) => return Err(Failed::unwritable(one)),
        one => {
            // 组合符号单放一截，读回来才不会和前一个字母合成别的字。
            let combining = ('\u{300}'..='\u{36f}').contains(&one);
            match contents.last_mut() {
                Some(Content::Text(text)) if !combining => text.push(one),
                _ => contents.push(Content::Text(one.to_string())),
            }
            return Ok(());
        }
    };
    contents.push(Content::Raw(format!("<{prefix}{element}/>")));
    Ok(())
}

/// 外壳开始标签换一个号。
fn renumber(open: &str, prefix: &str, id: u64) -> String {
    let key = format!("{prefix}id=");
    let Some(start) = open.find(&key).map(|at| at + key.len()) else {
        return open.to_string();
    };
    let quote = open[start..].chars().next().unwrap_or('"');
    let value = start + 1;
    let end = open[value..]
        .find(quote)
        .map_or(open.len(), |at| value + at);
    format!("{}{id}{}", &open[..value], &open[end..])
}

/// 段落属性要改的几样。
#[derive(Default)]
struct Properties {
    /// 段落标记上记一处修订。
    mark: Option<(&'static str, usize)>,
    /// 新的标题层级。
    level: Option<u32>,
    /// 节的属性留给最后一截。
    no_section: bool,
    strip: bool,
}

fn properties(
    shared: &mut Shared<'_>,
    source: Source<'_>,
    element: &El,
    what: Properties,
) -> Result<String, Failed> {
    let prefix = source.prefix;
    let part = source.part;
    let original = element.child("w:pPr");
    let kids = original.map_or(&[][..], |one| &one.kids[..]);
    let revisions =
        |one: &El| is_insertion(&one.name) || is_deletion(&one.name) || one.name == "w:rPrChange";
    let mark_revised = original
        .and_then(|one| one.child("w:rPr"))
        .is_some_and(|one| one.kids.iter().any(revisions));
    let stripping =
        what.strip && (mark_revised || kids.iter().any(|one| one.name == "w:pPrChange"));
    if what.mark.is_none() && what.level.is_none() && !what.no_section && !stripping {
        return Ok(original.map_or_else(String::new, |one| part.slice(one.range()).to_string()));
    }

    let apart = |one: &&El| !matches!(one.name.as_str(), "w:rPr" | "w:sectPr" | "w:pPrChange");
    let mut body: Vec<(&str, String)> = kids
        .iter()
        .filter(apart)
        .map(|one| (&*one.name, part.slice(one.range()).to_string()))
        .collect();
    let old: String = body.iter().map(|one| &*one.1).collect();
    let mut level_changed = false;
    if let Some(level) = what.level {
        body.retain(|one| !matches!(one.0, "w:pStyle" | "w:outlineLvl"));
        if level > 0 {
            let named = |style: &&Style| {
                let name = style.name.to_ascii_lowercase();
                name.starts_with("heading") || name.starts_with("标题")
            };
            let mut same = shared
                .styles
                .iter()
                .filter(|style| !style.inline && style.level == level);
            let style = same.clone().find(named).or_else(|| same.next());
            if let Some(style) = style {
                let id = attribute(&style.id)?;
                body.insert(
                    0,
                    (
                        "w:pStyle",
                        format!("<{prefix}pStyle {prefix}val=\"{id}\"/>"),
                    ),
                );
            }
            let at = body
                .iter()
                .position(|one| matches!(one.0, "w:divId" | "w:cnfStyle"))
                .unwrap_or(body.len());
            let outline = level.min(9) - 1;
            body.insert(
                at,
                (
                    "w:outlineLvl",
                    format!("<{prefix}outlineLvl {prefix}val=\"{outline}\"/>"),
                ),
            );
        }
        level_changed = true;
    }
    let mut out: String = body.iter().map(|one| &*one.1).collect();

    let mut mark = String::new();
    if let Some((tag, signer)) = what.mark {
        let open = shared.revision(prefix, tag, signer)?;
        let _ = write!(mark, "{open}/>");
    }
    if let Some(run) = original.and_then(|one| one.child("w:rPr")) {
        for one in &run.kids {
            if !(what.strip && revisions(one)) {
                mark.push_str(part.slice(one.range()));
            }
        }
    }
    if !mark.is_empty() {
        let _ = write!(out, "<{prefix}rPr>{mark}</{prefix}rPr>");
    }
    if let Some(section) = original.and_then(|one| one.child("w:sectPr"))
        && !what.no_section
    {
        out.push_str(part.slice(section.range()));
    }
    let changed = original.and_then(|one| one.child("w:pPrChange"));
    match changed {
        Some(change) if !what.strip => out.push_str(part.slice(change.range())),
        _ if level_changed && shared.track => {
            let open = shared.revision(prefix, "pPrChange", shared.editor)?;
            let _ = write!(
                out,
                "{open}><{prefix}pPr>{old}</{prefix}pPr></{prefix}pPrChange>"
            );
        }
        _ => {}
    }
    Ok(match out.is_empty() {
        true => out,
        false => format!("<{prefix}pPr>{out}</{prefix}pPr>"),
    })
}

/// 几段新的整段。格式照 `like` 那一段的。
fn paragraphs(
    shared: &mut Shared<'_>,
    cursor_items: &[Item],
    like: Like<'_>,
    look: &str,
) -> Result<String, Failed> {
    let source = like.source;
    let prefix = source.prefix;
    let mut out = String::new();
    let mut pending: Vec<&Item> = Vec::new();
    let mut moved = false;
    for item in cursor_items {
        match &item.what {
            What::Moved {
                source: origin,
                items,
            } => {
                out.push_str(&copy(shared, *origin, items, &like)?);
                moved = true;
            }
            What::New(Tok::Break) if moved => moved = false,
            What::New(Tok::Break) => {
                let mut walk = like.walk(look);
                let body = walk.insert(shared, &pending)?;
                pending.clear();
                let mark = shared.track.then_some(("ins", shared.editor));
                let what = Properties {
                    mark,
                    level: item.level.filter(|&level| level != like.level),
                    no_section: true,
                    strip: true,
                };
                let ppr = properties(shared, source, like.element, what)?;
                let _ = write!(out, "<{prefix}p>{ppr}{body}</{prefix}p>");
            }
            _ => pending.push(item),
        }
    }
    Ok(out)
}

/// 新段落照哪一段。
pub(super) struct Like<'a> {
    pub source: Source<'a>,
    pub element: &'a El,
    pub level: u32,
    /// 抄整段时要找原来那一段。
    pub originals: &'a dyn Fn(usize) -> Original<'a>,
}

/// 原件里的一段。
pub(super) struct Original<'a> {
    pub source: Source<'a>,
    pub element: &'a El,
    pub tokens: Range<usize>,
    pub level: u32,
}

impl<'a> Like<'a> {
    fn walk(&self, look: &str) -> Walk<'a> {
        walker(self.source, look)
    }
}

fn walker<'a>(source: Source<'a>, look: &str) -> Walk<'a> {
    Walk {
        source,
        strip: false,
        copy: false,
        gone: false,
        balanced: true,
        patches: Patches::default(),
        wrappers: Vec::new(),
        look: look.to_string(),
        deleting: false,
        held: None,
        cuts: Vec::new(),
        moved: Vec::new(),
        changed: false,
    }
}

/// 挪过来的一段：照原来那一段抄，留下的字记成插入。
fn copy(
    shared: &mut Shared<'_>,
    origin: usize,
    items: &[Item],
    like: &Like<'_>,
) -> Result<String, Failed> {
    let original = (like.originals)(origin);
    let mut cursor = Cursor::new(items);
    let rendered = render(shared, &mut cursor, &original, like.originals, true, true)?;
    if cursor.at != items.len() {
        return Err(Failed::broken("挪过来的一段没有写全"));
    }
    let prefix = original.source.prefix;
    let mut out = rendered.before;
    for (ppr, body) in rendered.pieces {
        let _ = write!(out, "<{prefix}p>{ppr}{body}</{prefix}p>");
    }
    Ok(out)
}

/// 段落的第一处格式。
fn first_look(source: Source<'_>, element: &El) -> String {
    let mut found = None;
    element.walk(&mut |one| {
        if one.name == "w:r" && found.is_none() {
            found = Some(
                one.child("w:rPr")
                    .filter(|one| one.child("w:rPrChange").is_none()),
            );
        }
    });
    found.flatten().map_or_else(String::new, |one| {
        source.part.slice(one.range()).to_string()
    })
}

/// 改写一个原件段落。`copy` 是抄一份放到别处。
pub(super) fn render<'a>(
    shared: &mut Shared<'_>,
    cursor: &mut Cursor<'_>,
    original: &Original<'a>,
    originals: &'a dyn Fn(usize) -> Original<'a>,
    strip: bool,
    copy_of: bool,
) -> Result<Rendered, Failed> {
    let Original {
        source,
        element,
        ref tokens,
        level,
    } = *original;
    let like = Like {
        source,
        element,
        level,
        originals,
    };
    let look = first_look(source, element);
    // 有段落标记记号的，它是这一段的最后一个记号。
    let ends = tokens.end > tokens.start && shared.toks[tokens.end - 1] == Tok::Break;
    let mut before = String::new();
    if !tokens.is_empty() && !copy_of {
        let whole = cursor.whole();
        cursor.at += whole.len();
        before = paragraphs(shared, whole, like_of(&like), &look)?;
    }

    let mut walk = walker(source, &look);
    walk.strip = strip;
    walk.copy = copy_of;
    // 这一段的记号是不是全删了。
    let mine = |item: &&Item| matches!(item.what, What::Orig(one) if tokens.contains(&one));
    // 原件记号在里面是按先后排的，过了这一段的就不用再看。
    let past = |item: &&Item| !matches!(item.what, What::Orig(one) if one >= tokens.end);
    let own = cursor.items[cursor.at..]
        .iter()
        .take_while(past)
        .filter(mine);
    walk.gone = !tokens.is_empty() && own.clone().all(|item| item.ed == Ed::Deleted);
    let mut fields = 0_i32;
    let mut lowest = 0;
    element.walk(&mut |one| {
        if one.name == "w:fldChar" {
            match one.attr("w:fldCharType") {
                Some("begin") => fields += 1,
                Some("end") => fields -= 1,
                _ => {}
            }
            lowest = lowest.min(fields);
        }
    });
    walk.balanced = fields == 0 && lowest == 0;
    walk.walk(shared, cursor, element, (false, false))?;

    let mut mark = None;
    let mut new_level = None;
    let mut join_next = false;
    let mut after = String::new();
    let mut tail = String::new();
    if ends {
        // 段落末尾、标记前面还没插的。
        tail = walk.before(shared, cursor)?;
        let token = tokens.end - 1;
        let item = cursor.peek().filter(|item| item.what == What::Orig(token));
        match item {
            Some(item) => {
                cursor.at += 1;
                match item.ed {
                    Ed::Deleted if !shared.track => join_next = true,
                    Ed::Deleted if !copy_of => mark = Some(("del", shared.editor)),
                    _ => {}
                }
                new_level = item.level.filter(|&one| one != level);
            }
            None if copy_of => {}
            None => return Err(Failed::broken("段落标记对不上")),
        }
        if !copy_of {
            let whole = cursor.whole();
            cursor.at += whole.len();
            after = paragraphs(shared, whole, like_of(&like), &walk.look)?;
        }
    }
    if copy_of {
        // 抄过来的那一段后面接着插的字。
        tail.push_str(&walk.before(shared, cursor)?);
        mark = shared.track.then_some(("ins", shared.editor));
        new_level = cursor.items.last().and_then(|item| item.level);
    }

    let cuts = std::mem::take(&mut walk.cuts);
    let mut moved = Vec::new();
    for (nth, both) in std::mem::take(&mut walk.moved) {
        moved.push((nth, paragraphs(shared, &both, like_of(&like), &walk.look)?));
    }
    let content = element.open_end..element.close_start;
    let skip = element.child("w:pPr");
    let changed_body = walk.changed || !tail.is_empty();
    let mut patches = std::mem::take(&mut walk.patches);
    if let Some(ppr) = skip {
        patches.replace(ppr.range(), "");
    }
    patches.insert(content.end, tail);
    let body = match element.empty() {
        true => String::new(),
        false => patches.apply(&source.part.source, content)?,
    };
    let bodies: Vec<_> = body.split(CUT).map(str::to_string).collect();
    if bodies.len() != cuts.len() + 1 {
        return Err(Failed::broken("拆段的位置对不上"));
    }
    let mut pieces = Vec::new();
    let inserted = shared.track.then_some(("ins", shared.editor));
    for (nth, body) in bodies.into_iter().enumerate() {
        let what = match cuts.get(nth) {
            Some(cut) => Properties {
                mark: inserted,
                level: cut.filter(|&one| one != level),
                no_section: true,
                strip: true,
            },
            None => Properties {
                mark,
                level: new_level,
                no_section: copy_of,
                strip: strip || copy_of,
            },
        };
        // 挪来的段排在第几截拆段之后，就插在那一截前面。
        for (_, whole) in moved.iter().filter(|one| one.0 == nth) {
            pieces.push((WHOLE.to_string(), whole.clone()));
        }
        pieces.push((properties(shared, source, element, what)?, body));
    }
    let same_properties =
        pieces.len() == 1 && pieces[0].0 == skip.map_or("", |one| source.part.slice(one.range()));
    Ok(Rendered {
        changed: changed_body
            || !same_properties
            || !before.is_empty()
            || !after.is_empty()
            || join_next,
        before,
        after,
        pieces,
        join_next,
        emptied: walk.gone,
    })
}

fn like_of<'a>(like: &Like<'a>) -> Like<'a> {
    Like {
        source: like.source,
        element: like.element,
        level: like.level,
        originals: like.originals,
    }
}

/// 不挨着任何原件段落的几段新段落。
pub(super) fn insertion(
    shared: &mut Shared<'_>,
    items: &[Item],
    like: Like<'_>,
) -> Result<String, Failed> {
    let look = first_look(like.source, like.element);
    paragraphs(shared, items, like, &look)
}
