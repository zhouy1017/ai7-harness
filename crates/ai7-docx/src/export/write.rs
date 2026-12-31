//! 把排好先后的一处拼成 `w:p`：一行一行（到段落标记为止）拼，每一片带着自己的外壳、格式和修订。
//!
//! 外壳照一个栈开合：前后两片外壳一样就接着写，不一样就合上再开。整个没动的 `w:r` 抄原来的字节。

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fmt::Write as _,
    ops::Range,
    rc::Rc,
};

use super::{
    BlockedWhy, Failed,
    check::Elements,
    compose::{Book, Place, Region},
    copies::Copies,
    dress::{Gone, Grounds, dressed, inside, layered, spelled},
    flatten::{How, move_range, whole},
    leaves::{End, Kind, Leaf, Leaves, NONE, Role, Shell, is_deletion, is_insertion, mark_deleter},
    marks::Marks,
    plan::{Ed, Item, What},
    xml::{El, Part, attribute, escape, writable},
};
use crate::{
    import::{Fix, Ground, Sight},
    model::{Inline, Style},
};

/// 一个部件和它用的前缀。
#[derive(Clone, Copy)]
pub(super) struct Source<'x> {
    pub part: &'x Part,
    pub prefix: &'x str,
}

/// 写好的一处。
#[derive(Default)]
pub(super) struct Written {
    /// 原件的第几段换成什么。空的是没有了。
    pub paragraphs: Vec<(usize, String)>,
    /// 只插新段落的：这几段。
    pub fresh: String,
}

/// 套着字的一层。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Link {
    /// 原件里的外壳。
    Wrap(u32),
    /// 这次新写的修订。`mark` 分开挨着的两条建议。
    Mine { add: bool, signer: u32, mark: u32 },
}

/// 一个 `w:r` 的样子：标签和格式照原件的哪一个 run。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Pen {
    /// 原来就是这个 run 里的字；新字没有。
    run: Option<u32>,
    look: Option<u32>,
    /// 前后都没有字可照的，照样子段落的头一处。
    like: Option<usize>,
    deleted: bool,
    /// 照着写还不行的，另写哪几样。
    fix: Option<Fix>,
}

/// 作者的修订在这一片上怎么办。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fate {
    /// 这一片不要。
    Gone,
    /// 去掉修订的外壳，留下东西。
    Plain,
    /// 原样。
    Kept,
}

/// 正在拼的一段。
#[derive(Default)]
struct Line {
    body: String,
    open: Vec<Link>,
    pen: Option<Pen>,
    /// 正开着的 run 写出来的格式。
    written: String,
    /// `w:t` 还开着。
    text: bool,
    /// 有看得见的东西，或者有不能往前放的。
    solid: bool,
    /// 前一片的外壳，不要了的也算；是不是删掉的字。
    last: Vec<Link>,
    replaced: bool,
    /// 这一处改动里头一个删掉的字、前一个留下的字，各在哪个 run。
    hunk: Option<u32>,
    letter: Option<u32>,
    /// 并掉的段落带来的分节。
    section: Option<String>,
    /// 字落在什么样的段里。
    grounds: Option<Grounds>,
    /// 照原件哪一段的样子写。
    like: usize,
    /// 从第几项起，删掉的字是和段落标记同一个人连着一起删的。
    along: usize,
}

/// 拼好的一段。
struct Done {
    target: Option<usize>,
    xml: String,
    /// 结束标签有多长。
    close: usize,
}

/// 一行收尾的段落标记。
#[derive(Clone, Copy)]
enum Mark {
    /// 原件第几段的。`deleted`：编辑删了它，记成修订。`bare`：它后面的空段没有了。
    Own {
        paragraph: usize,
        deleted: bool,
        bare: bool,
    },
    /// 新分的，是现稿第几段的末尾。
    New(usize),
}

/// 新写的修订和记号用的号：从原件里最大的往上排。原件自己有用到大号的，遇上了绕开。
pub(super) struct Ids {
    next: u64,
    taken: HashSet<u64>,
}

impl Ids {
    /// 批注另有一套号，不算。
    pub(super) fn after<'x>(parts: impl Iterator<Item = &'x Part>) -> Self {
        let mut taken = HashSet::new();
        for part in parts {
            part.root.walk(&mut |one| {
                if !one.name.starts_with("w:comment") {
                    taken.extend(one.attr("w:id").and_then(|id| id.parse::<u64>().ok()));
                }
            });
        }
        let small = taken.iter().filter(|&&id| id < 0x1000_0000);
        let next = small.max().map_or(1, |id| id + 1);
        Self { next, taken }
    }

    fn fresh(&mut self) -> u64 {
        while self.taken.contains(&self.next) {
            self.next += 1;
        }
        self.next += 1;
        self.next - 1
    }
}

pub(super) struct Writer<'w, 'a, 'x> {
    book: &'w Book<'a>,
    leaves: &'w Leaves<'x>,
    marks: &'w Marks<'a>,
    sources: &'w [Option<Source<'x>>],
    elements: &'w [(&'x El, (bool, bool))],
    sight: &'w Sight,
    how: How<'w>,
    ids: Ids,
    pub copies: Copies,
    /// 哪几层外壳写过了。只能有一处的，合上以后不再开。
    opened: HashSet<u32>,
    /// 哪几个 run 的格式修订记录写过了。
    recorded: HashSet<u32>,
    /// 修订外壳是哪个单元的第几处。
    known: HashMap<u32, (usize, usize)>,
    /// 域里显示的字全是作者插的：域的代码跟着它们去留。
    fields: HashMap<u32, (usize, usize)>,
    /// 作者的哪几处修订里有字：这样的都是建议，编辑处置得了。
    worded: HashSet<usize>,
    /// 收在原件哪一段的段落标记上的，是现稿的哪一段。挪走了的、没有了的没有。
    homes: HashMap<usize, usize>,
    /// 原件的哪一段会并到什么样的几段去，见 [`Self::following`]。
    joins: HashMap<(usize, bool), Rc<Vec<Ground>>>,
    /// 编辑这次并掉的：原件的哪几段的段落标记，记成删掉的。
    cut: HashSet<usize>,
    /// 在算不准的表格里动过、写成了藏着的字：原件的哪一段（新写的照它挨着的，搬来的照搬到的），几个。
    pub doubts: BTreeMap<usize, usize>,
    /// 原件的这几段里移来的字，藏着的要写明白：退回移动，放回原处的是这一份。
    pub sent: BTreeSet<usize>,
    /// 放回来可能落在什么样的段里：原件的和现在的，每一样各一个。
    anywhere: Option<Rc<Vec<Ground>>>,
}

impl<'w, 'a, 'x> Writer<'w, 'a, 'x> {
    pub(super) fn new(
        book: &'w Book<'a>,
        leaves: &'w Leaves<'x>,
        marks: &'w Marks<'a>,
        sources: &'w [Option<Source<'x>>],
        (elements, sight): (&'w Elements<'x>, &'w Sight),
        how: How<'w>,
        (ids, copies): (Ids, Copies),
    ) -> Self {
        let places = book.places.iter().enumerate();
        let homes = places.filter_map(|(current, &laid)| {
            let unit = &book.units[book.unit_of[laid?]];
            (unit.laids.end - 1 == laid?).then(|| (unit.paragraphs.end - 1, current))
        });
        let homes = homes.collect();
        let mut out = Self {
            book,
            leaves,
            marks,
            sources,
            elements,
            sight,
            how,
            ids,
            copies,
            opened: HashSet::new(),
            recorded: HashSet::new(),
            known: HashMap::new(),
            fields: HashMap::new(),
            worded: HashSet::new(),
            homes,
            joins: HashMap::new(),
            cut: HashSet::new(),
            doubts: BTreeMap::new(),
            sent: BTreeSet::new(),
            anywhere: None,
        };
        if book.marked && book.strip.is_none() {
            out.know();
        }
        out
    }

    /// 先看一遍各处，记下编辑这次并掉了哪几段的段落标记：一处的后面接着哪几段，要看别处的。
    pub(super) fn survey(&mut self, regions: &[Region]) {
        for region in regions {
            let (lines, _) = self.lines(&region.items);
            self.cut.extend(lines.iter().filter_map(|one| match one.1 {
                Mark::Own {
                    paragraph, deleted, ..
                } => deleted.then_some(paragraph),
                Mark::New(_) => None,
            }));
        }
    }

    fn know(&mut self) {
        let inlines = self.book.doc.paragraphs.iter().flat_map(|one| &one.content);
        self.worded.extend(inlines.filter_map(|one| match one {
            Inline::Text(run) => run.revised.inserted,
            Inline::Anchor(_) => None,
        }));
        let units = &self.book.units;
        for leaf in &self.leaves.leaves {
            let paragraph = self.leaves.toks[leaf.toks.start as usize].paragraph as usize;
            let unit = units.partition_point(|one| one.paragraphs.end <= paragraph);
            let mut at = leaf.within;
            while at != NONE {
                let wrap = &self.leaves.wraps[at as usize];
                if let Shell::Revision { insertion } = wrap.kind {
                    let revision = match insertion {
                        true => leaf.revised.inserted,
                        false => leaf.revised.deleted,
                    };
                    if let Some(revision) = revision {
                        self.known.insert(at, (unit, revision));
                    }
                }
                at = wrap.parent;
            }
        }
        for &(from, to) in &self.leaves.fields {
            let toks = &self.leaves.toks[from as usize..to as usize];
            let shown = toks.iter().filter(|tok| tok.kind != Kind::Hidden);
            let mut revision = None;
            let mut all = shown.clone().map(|tok| {
                let leaf = &self.leaves.leaves[tok.leaf as usize];
                let paragraph = tok.paragraph as usize;
                let unit = units.partition_point(|one| one.paragraphs.end <= paragraph);
                revision = leaf.revised.inserted.map(|one| (unit, one));
                tok.kind == Kind::Unread
            });
            if all.all(|unread| unread)
                && let Some(revision) = revision
            {
                for tok in toks {
                    self.fields.insert(tok.leaf, revision);
                }
            }
        }
    }

    fn source(&self, paragraph: usize) -> Source<'x> {
        let part = super::compose::rank(self.book.doc.paragraphs[paragraph].part);
        self.sources[usize::from(part)].expect("段落所在的部件读过了")
    }

    fn leaf(&self, item: &Item) -> Option<(u32, &'w Leaf<'x>, bool)> {
        let (tok, copy) = match item.what {
            What::Orig(tok) => (tok, false),
            What::Copy(tok) => (tok, true),
            _ => return None,
        };
        let at = self.leaves.toks[tok as usize].leaf;
        Some((at, self.leaves.leaves.get(at as usize)?, copy))
    }

    fn revision(&mut self, prefix: &str, tag: &str, signer: u32) -> Result<String, Failed> {
        let id = self.ids.fresh();
        let signer = &self.marks.signers[signer as usize];
        let mut open = format!(
            "<{prefix}{tag} {prefix}id=\"{id}\" {prefix}author=\"{}\"",
            attribute(&signer.name).map_err(unchecked)?
        );
        // 原件里有的修订可能没记时间。
        if !signer.date.is_empty() {
            let date = attribute(&signer.date).map_err(unchecked)?;
            let _ = write!(open, " {prefix}date=\"{date}\"");
        }
        Ok(open)
    }

    /// 往外数，最近的一层插入（或删除）是哪一处：原样还在，还是没有了。认不出的没有。
    fn state(&self, leaf: &Leaf<'_>, insertion: bool) -> Option<bool> {
        let mut at = leaf.within;
        while at != NONE {
            let wrap = &self.leaves.wraps[at as usize];
            if wrap.kind == (Shell::Revision { insertion }) {
                if wrap.el.name.starts_with("w:move") {
                    return Some(false);
                }
                let known = self.known.get(&at)?;
                return Some(self.marks.live.contains_key(known));
            }
            at = wrap.parent;
        }
        None
    }

    fn fate(&self, at: u32, leaf: &Leaf<'_>, copy: bool) -> Fate {
        if !leaf.inserted && !leaf.deleted {
            return Fate::Kept;
        }
        let marker = matches!(
            leaf.role,
            Role::CommentStart(_)
                | Role::CommentEnd(_)
                | Role::CommentMark(_)
                | Role::RangeStart
                | Role::RangeEnd
        );
        if !self.book.marked {
            return match (copy, self.book.track) {
                (true, _) | (_, false) if leaf.deleted && !marker => Fate::Gone,
                (true, _) | (_, false) => Fate::Plain,
                _ => Fate::Kept,
            };
        }
        let toks = &self.leaves.toks[leaf.toks.start as usize..leaf.toks.end as usize];
        let anchor = toks.iter().any(|tok| matches!(tok.kind, Kind::Anchor(_)));
        if copy || self.book.strip.is_some() {
            return match leaf.inserted && !marker && !anchor {
                true => Fate::Gone,
                false => Fate::Plain,
            };
        }
        let keep = |keep: bool, other: Fate| if keep { Fate::Kept } else { other };
        if anchor {
            // 作者插的注号和图，AI7 里已经在稿件里：不显示改动的，就当普通的写。
            return match leaf.inserted {
                true => keep(self.book.track, Fate::Plain),
                false => keep(self.state(leaf, false).unwrap_or(true), Fate::Plain),
            };
        }
        if let Some(revision) = self.fields.get(&at) {
            return keep(self.marks.live.contains_key(revision), Fate::Gone);
        }
        let state = self.state(leaf, leaf.inserted);
        if marker {
            return keep(state == Some(true), Fate::Plain);
        }
        let letters = toks.iter().any(|tok| tok.kind != Kind::Hidden);
        let other = if leaf.inserted {
            Fate::Gone
        } else {
            Fate::Plain
        };
        keep(state.unwrap_or(!letters), other)
    }

    /// 这一片外面的几层，从外到里。
    fn wraps(&self, leaf: &Leaf<'_>, fate: Fate, copy: bool) -> Vec<Link> {
        let mut all = Vec::new();
        let mut at = leaf.within;
        while at != NONE {
            let wrap = &self.leaves.wraps[at as usize];
            let keep = match wrap.kind {
                Shell::Revision { .. } => fate == Fate::Kept,
                Shell::Control => !copy,
                Shell::Plain | Shell::Once => true,
            };
            if keep {
                all.push(Link::Wrap(at));
            }
            at = wrap.parent;
        }
        all.reverse();
        all
    }

    /// 新字套得进去的几层：到头一层修订为止。
    fn outside(&self, links: &[Link]) -> Vec<Link> {
        let plain = |one: &&Link| match one {
            Link::Wrap(at) => {
                !matches!(self.leaves.wraps[*at as usize].kind, Shell::Revision { .. })
            }
            Link::Mine { .. } => false,
        };
        links.iter().take_while(plain).copied().collect()
    }

    fn deletes(&self, links: &[Link]) -> bool {
        links.iter().any(|one| match one {
            Link::Wrap(at) => {
                self.leaves.wraps[*at as usize].kind == Shell::Revision { insertion: false }
            }
            Link::Mine { add, .. } => !add,
        })
    }

    /// 字要不要用删掉的写法：删掉的要，移走的还在 `w:moveFrom` 里的照普通的写（ISO/IEC 29500-1 §17.13.5.22）。
    fn struck(&self, links: &[Link]) -> bool {
        links.iter().any(|one| match one {
            Link::Wrap(at) => {
                let wrap = &self.leaves.wraps[*at as usize];
                let moved = wrap.el.name == "w:moveFrom" && self.renamed(wrap.el).is_none();
                wrap.kind == Shell::Revision { insertion: false } && !moved
            }
            Link::Mine { add, .. } => !add,
        })
    }

    /// 这次的改动叠在上面的几层：加的在外，删的在里。
    fn layers(&self, item: &Item, links: &mut Vec<Link>) {
        let mine = |add, signer, mark| Link::Mine { add, signer, mark };
        let gone = self.deletes(links);
        if item.ed == Ed::Inserted && self.book.track {
            links.push(mine(true, 0, u32::MAX));
        }
        if let Some(sg) = item.sg.filter(|sg| sg.add) {
            links.push(mine(true, sg.signer, sg.mark));
        }
        if gone {
            return;
        }
        if item.ed == Ed::Deleted {
            links.push(mine(false, 0, u32::MAX));
        }
        if let Some(sg) = item.sg.filter(|sg| !sg.add) {
            links.push(mine(false, sg.signer, sg.mark));
        }
    }

    fn close_text(&self, line: &mut Line, prefix: &str) {
        if std::mem::take(&mut line.text) {
            let name = match line.pen.as_ref().is_some_and(|pen| pen.deleted) {
                true => "delText",
                false => "t",
            };
            let _ = write!(line.body, "</{prefix}{name}>");
        }
    }

    fn close_pen(&self, line: &mut Line, prefix: &str) {
        self.close_text(line, prefix);
        if line.pen.take().is_some() {
            let _ = write!(line.body, "</{prefix}r>");
        }
    }

    /// 外壳换成 `links`：公共的几层不动，别的合上、开新的。
    fn sync(&mut self, line: &mut Line, source: Source<'x>, links: &[Link]) -> Result<(), Failed> {
        let prefix = source.prefix;
        let mut links: Vec<Link> = links.to_vec();
        links.retain(|one| match one {
            Link::Wrap(at) => {
                let once = self.leaves.wraps[*at as usize].kind == Shell::Once;
                !once || line.open.contains(one) || !self.opened.contains(at)
            }
            Link::Mine { .. } => true,
        });
        if line.open == links {
            return Ok(());
        }
        self.close_pen(line, prefix);
        let same = line.open.iter().zip(&links);
        let same = same.take_while(|one| one.0 == one.1).count();
        for one in line.open.drain(same..).rev().collect::<Vec<_>>() {
            match one {
                Link::Wrap(at) => {
                    let wrap = &self.leaves.wraps[at as usize];
                    match self.renamed(wrap.el) {
                        Some(tag) => {
                            let _ = write!(line.body, "</{prefix}{tag}>");
                        }
                        None => line.body.push_str(source.part.slice(wrap.close.clone())),
                    }
                }
                Link::Mine { add, .. } => {
                    let tag = if add { "ins" } else { "del" };
                    let _ = write!(line.body, "</{prefix}{tag}>");
                }
            }
        }
        for &one in &links[same..] {
            match one {
                Link::Wrap(at) => {
                    let wrap = &self.leaves.wraps[at as usize];
                    let first = self.opened.insert(at);
                    let mut open = source.part.slice(wrap.open.clone()).to_string();
                    if let Some(tag) = self.renamed(wrap.el) {
                        let raw = source.part.raw_name(wrap.el).len();
                        open.replace_range(1..1 + raw, &format!("{prefix}{tag}"));
                    }
                    match wrap.kind {
                        Shell::Control if !first => {
                            open = format!("<{prefix}sdt><{prefix}sdtContent>");
                        }
                        Shell::Revision { .. } if !first => {
                            open = renumber(&open, prefix, self.ids.fresh());
                        }
                        _ => {}
                    }
                    line.body.push_str(&open);
                }
                Link::Mine { add, signer, .. } => {
                    let tag = if add { "ins" } else { "del" };
                    let open = self.revision(prefix, tag, signer)?;
                    let _ = write!(line.body, "{open}>");
                }
            }
        }
        line.open = links;
        Ok(())
    }

    /// 带修订的稿子里，移动的两头已经各写各的：剩下的当成一处插入、一处删除。
    fn renamed(&self, element: &El) -> Option<&'static str> {
        let moved = self.book.marked && element.name.starts_with("w:move");
        moved.then(|| match is_insertion(&element.name) {
            true => "ins",
            false => "del",
        })
    }

    fn look(&self, source: Source<'x>, properties: Option<&El>, records: bool) -> String {
        let Some(properties) = properties else {
            return String::new();
        };
        match properties.child("w:rPrChange").filter(|_| !records) {
            Some(change) => [
                source.part.slice(properties.start..change.start),
                source.part.slice(change.end..properties.end),
            ]
            .concat(),
            None => source.part.slice(properties.range()).to_string(),
        }
    }

    /// 这支笔照着哪里的格式写。
    fn properties_of(&self, pen: &Pen) -> Option<&'x El> {
        match (pen.run.or(pen.look), pen.like) {
            (Some(at), _) => self.leaves.look(at),
            (None, Some(like)) => first_look(self.elements[like].0),
            _ => None,
        }
    }

    /// 原件的字写在这一行里，要另写哪几样格式才和原来一样藏着，或者一样看得见。
    fn carried(
        &self,
        line: &mut Line,
        tok: u32,
        run: u32,
        (copy, gone): (bool, Gone),
        homes: Option<&[Ground]>,
    ) -> Option<Fix> {
        let look = self.leaves.look(run);
        let own = self.leaves.toks[tok as usize].paragraph;
        let grounds = line.grounds.as_mut()?;
        grounds.kept(self.sight, look, (own, !copy), gone, homes)
    }

    /// 移来的字，藏着的要在哪里都藏着。不用管的没有。
    fn anywhere(&mut self, leaf: &Leaf<'_>, own: u32, copy: bool) -> Option<Rc<Vec<Ground>>> {
        let moved = |leaf| {
            self.leaves
                .within(leaf, |name| name == "w:moveTo")
                .is_some()
        };
        if copy || !self.sent.contains(&(own as usize)) || !moved(leaf) {
            return None;
        }
        if self.anywhere.is_none() {
            let mut all: Vec<Ground> = Vec::new();
            for paragraph in 0..self.book.doc.paragraphs.len() {
                let mark = Mark::Own {
                    paragraph,
                    deleted: false,
                    bare: false,
                };
                let now = self.homes.get(&paragraph).copied();
                let now = self.landing(mark, paragraph, now);
                for one in [self.sight.ground(paragraph, None, true), now] {
                    let one = one.placeless();
                    if !all.contains(&one) {
                        all.push(one);
                    }
                }
            }
            self.anywhere = Some(Rc::new(all));
        }
        self.anywhere.clone()
    }

    /// 算不准的表格里，这个格式的字动过、写成了藏着的，记下来说给编辑听。`kept`：原件里的字，是不是不管
    /// 动没动都另写了；新写的没有。
    fn doubt(
        &mut self,
        line: &Line,
        look: Option<&El>,
        (own, kept): (u32, Option<bool>),
        fix: Option<&Fix>,
        count: usize,
    ) {
        let written = look.is_some_and(|look| look.child("w:vanish").is_some());
        let doubtful = |all: &Grounds| all.doubtful(self.sight, kept.map(|sure| (own, sure)));
        let hidden = fix.is_some_and(|fix| fix.vanish == Some(true));
        if hidden && !written && line.grounds.as_ref().is_some_and(doubtful) {
            // 从别的格子、表格外面搬来的，说的是搬到了哪一段。
            let same = self.sight.cell(own as usize) == self.sight.cell(line.like);
            let place = if same { own as usize } else { line.like };
            *self.doubts.entry(place).or_default() += count;
        }
    }

    fn take_pen(&mut self, line: &mut Line, source: Source<'x>, pen: Pen) {
        if line.pen.as_ref() == Some(&pen) {
            return;
        }
        let prefix = source.prefix;
        // 格式的修订记录留在原来那个 run 的头一截上。
        let first = pen.run.is_some_and(|at| self.recorded.insert(at));
        let records = self.book.records && first;
        let properties = self.properties_of(&pen);
        let look = match &pen.fix {
            Some(fix) => dressed(source.part, properties, records, fix, prefix),
            None => self.look(source, properties, records),
        };
        // 新字照的地方不一样、写出来一样的，接着写。切碎了，作者在 Word 里改这个词会很别扭。
        let fresh = |one: &Pen| one.run.is_none() && one.deleted == pen.deleted;
        if fresh(&pen) && line.pen.as_ref().is_some_and(fresh) && line.written == look {
            line.pen = Some(pen);
            return;
        }
        self.close_pen(line, prefix);
        let run = |at: u32| self.leaves.runs[at as usize].el;
        match pen.run {
            Some(at) => line.body.push_str(source.part.open_tag(run(at))),
            None => {
                let _ = write!(line.body, "<{prefix}r>");
            }
        }
        line.body.push_str(&look);
        line.written = look;
        line.pen = Some(pen);
    }

    /// 第几项上有一个写不了的字，说清在哪一段。删掉的字不在稿件里，给它旁边的那一段。
    fn unwritable(&self, items: &[Item], nth: usize, one: char) -> Failed {
        let (before, after) = items.split_at(nth);
        let near = after.iter().chain(before.iter().rev());
        let current = near.filter_map(|item| item.at).map(|at| at.0).next();
        let why = BlockedWhy::Character(one);
        self.book.mismatch(why, "", current)
    }

    /// 写不了的，返回是哪一个字。
    fn text(&mut self, line: &mut Line, prefix: &str, text: &str) -> Result<(), char> {
        if !line.text {
            let name = match line.pen.as_ref().is_some_and(|pen| pen.deleted) {
                true => "delText",
                false => "t",
            };
            let _ = write!(line.body, "<{prefix}{name} xml:space=\"preserve\">");
            line.text = true;
        }
        escape(text, &mut line.body)
    }

    fn letter(&mut self, line: &mut Line, prefix: &str, one: char) -> Result<(), char> {
        let element = match one {
            '\n' => "br",
            '\t' => "tab",
            '\u{2011}' => "noBreakHyphen",
            '\u{ad}' => "softHyphen",
            one => {
                // 组合符号单放一截，读回来才不会和前一个字母合成别的字。
                if ('\u{300}'..='\u{36f}').contains(&one) {
                    self.close_text(line, prefix);
                }
                return self.text(line, prefix, one.encode_utf8(&mut [0; 4]));
            }
        };
        self.close_text(line, prefix);
        let _ = write!(line.body, "<{prefix}{element}/>");
        Ok(())
    }

    /// 一处里的每一行到第几项为止、用什么收尾。最后没有收尾的那几项另算。
    fn lines(&self, items: &[Item]) -> (Vec<(usize, Mark)>, usize) {
        let mut all: Vec<(usize, Mark)> = Vec::new();
        for (nth, item) in items.iter().enumerate() {
            let mark = match item.what {
                What::Break(current) => Mark::New(current),
                What::Orig(tok) => {
                    let tok = self.leaves.toks[tok as usize];
                    let Kind::End(end) = tok.kind else { continue };
                    let deleted = item.ed == Ed::Deleted;
                    if self.joins(end, deleted) {
                        if let Some((_, Mark::Own { bare, .. })) = all.last_mut() {
                            *bare |= end == End::Blank;
                        }
                        continue;
                    }
                    Mark::Own {
                        paragraph: tok.paragraph as usize,
                        deleted,
                        bare: false,
                    }
                }
                _ => continue,
            };
            all.push((nth, mark));
        }
        let end = all.last().map_or(0, |one| one.0 + 1);
        (all, end)
    }

    /// 这个段落标记真的没有了，内容接到后一段去。
    fn joins(&self, end: End, deleted: bool) -> bool {
        match end {
            End::Joined => self.book.marked || !self.book.track,
            _ => deleted && !self.book.track,
        }
    }

    /// 新分出来的一段照原件的哪一段。
    fn shape(
        &self,
        region: &Region,
        items: &[Item],
        mark: Mark,
        before: Option<usize>,
        after: Option<usize>,
    ) -> usize {
        let doc = self.book.doc;
        let current = match mark {
            Mark::Own { paragraph, .. } => return paragraph,
            Mark::New(current) => current,
        };
        let own = self.book.base_of[current].map(|laid| {
            let from = &self.book.base.paragraphs[laid].from;
            from[from.len() - 1]
        });
        let words = || {
            items.iter().find_map(|item| match item.what {
                What::Orig(tok) if item.ed == Ed::Kept => {
                    let tok = self.leaves.toks[tok as usize];
                    matches!(tok.kind, Kind::Char(_)).then_some(tok.paragraph as usize)
                }
                _ => None,
            })
        };
        let place = || match region.place {
            Place::Before { paragraph, .. } | Place::After { paragraph, .. } => paragraph,
            Place::Note(nth) => self.book.renewed[nth].like,
            Place::There => self.book.units[region.units.start].paragraphs.start,
        };
        let like = own.or_else(words).or(before).or(after);
        let like = like.unwrap_or_else(place);
        let paragraph = &doc.paragraphs[like];
        let level = self.book.paragraph(current).level;
        let odd = paragraph.level > 0 && level == 0 || paragraph.cell.is_some();
        match odd {
            true => self.body_like(like).unwrap_or(like),
            false => like,
        }
    }

    /// 最近的一段普通正文，后面的优先。
    fn body_like(&self, near: usize) -> Option<usize> {
        let all = &self.book.doc.paragraphs;
        let plain = |at: &usize| {
            let one = &all[*at];
            one.level == 0
                && one.part == all[near].part
                && one.cell.is_none()
                && one.numbering.is_none()
                && one.content.iter().any(|one| matches!(one, Inline::Text(_)))
        };
        let part = |at: &usize| all[*at].part == all[near].part;
        let mut later = (near + 1..all.len()).take_while(part);
        let mut earlier = (0..near).rev().take_while(part);
        later.find(plain).or_else(|| earlier.find(plain))
    }

    pub(super) fn region(&mut self, region: &Region) -> Result<Written, Failed> {
        let items = &region.items;
        let (lines, end) = self.lines(items);
        // 同一行里，从这一项起头一个原件的片、头一个字。
        let mut ahead = vec![(None, None); items.len() + 1];
        let ends: HashSet<usize> = lines.iter().map(|one| one.0).collect();
        for nth in (0..items.len()).rev() {
            if ends.contains(&nth) {
                continue;
            }
            ahead[nth] = ahead[nth + 1];
            let Some((_, leaf, _)) = self.leaf(&items[nth]) else {
                continue;
            };
            if leaf.role != Role::Trivial {
                ahead[nth].0 = Some(nth);
            }
            let (What::Orig(tok) | What::Copy(tok)) = items[nth].what else {
                continue;
            };
            let letter = matches!(self.leaves.toks[tok as usize].kind, Kind::Char(_));
            if letter && let Some(run) = self.leaves.run(tok) {
                ahead[nth].1 = Some(run);
            }
        }

        let mut done: Vec<Done> = Vec::new();
        let mut removed: Vec<usize> = Vec::new();
        let mut from = 0;
        let mut before = None;
        let mut likes = Vec::with_capacity(lines.len());
        for (nth, &(to, mark)) in lines.iter().enumerate() {
            let after = lines[nth..].iter().find_map(|one| match one.1 {
                Mark::Own { paragraph, .. } => Some(paragraph),
                Mark::New(_) => None,
            });
            let like = self.shape(region, &items[from..to], mark, before, after);
            before = Some(like);
            likes.push(like);
            from = to + 1;
        }
        let mut grounds = self.grounds(region, &lines, &likes).into_iter();
        from = 0;
        for (&(to, mark), like) in lines.iter().zip(likes) {
            let mut line = Line {
                grounds: grounds.next(),
                like,
                along: self.along(items, from..to, mark, items[to].at.map(|at| at.0)),
                ..Default::default()
            };
            self.fill(
                &mut line,
                items,
                from..to,
                &ahead,
                like,
                &mut done,
                &mut removed,
            )?;
            self.finish(line, items[to].at.map(|at| at.0), mark, like, &mut done)?;
            from = to + 1;
        }
        // 收尾的段落标记并掉了，剩下的（批注、书签的一头）放进前一段。
        let mut line = Line::default();
        if end < items.len() {
            let first = || self.book.units[region.units.start].paragraphs.start;
            let like = before.unwrap_or_else(first);
            let here = self.sight.ground(like, None, true);
            line.grounds = Some(Grounds::new(here, [&[], &[]], Some(like)));
            (line.like, line.along) = (like, items.len());
            let rest = end..items.len();
            self.fill(
                &mut line,
                items,
                rest,
                &ahead,
                like,
                &mut done,
                &mut removed,
            )?;
            let source = self.source(like);
            self.sync(&mut line, source, &[])?;
            self.close_pen(&mut line, source.prefix);
        }
        match done.last_mut() {
            Some(last) => last.append(&line.body),
            None if !line.body.is_empty() => {
                // 一段也没留下：最后那一段留着空的，记号才有地方放。
                let at = removed.pop().unwrap_or(0);
                let element = self.elements[at].0;
                let source = self.source(at);
                let name = source.part.raw_name(element);
                let close = format!("</{name}>");
                let xml = format!("<{name}>{}{close}", line.body);
                done.push(Done {
                    target: Some(at),
                    close: close.len(),
                    xml,
                });
            }
            None => {}
        }

        let mut out = Written::default();
        out.paragraphs
            .extend(removed.into_iter().map(|at| (at, String::new())));
        let mut waiting = String::new();
        for one in done {
            waiting.push_str(&one.xml);
            if let Some(target) = one.target {
                out.paragraphs.push((target, std::mem::take(&mut waiting)));
            }
        }
        // 排在最后的新段：跟在前一段后面。
        match out
            .paragraphs
            .iter_mut()
            .rev()
            .find(|one| !one.1.is_empty())
        {
            Some(last) => last.1.push_str(&waiting),
            None => match out.paragraphs.last_mut() {
                Some(last) => last.1 = waiting,
                None => out.fresh = waiting,
            },
        }
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    fn fill(
        &mut self,
        line: &mut Line,
        items: &[Item],
        range: Range<usize>,
        ahead: &[(Option<usize>, Option<u32>)],
        like: usize,
        done: &mut Vec<Done>,
        removed: &mut Vec<usize>,
    ) -> Result<(), Failed> {
        let source = self.source(like);
        let prefix = source.prefix;
        let mut at = range.start;
        while at < range.end {
            let item = &items[at];
            match &item.what {
                What::Orig(tok) | What::Copy(tok) => {
                    let one = self.leaves.toks[*tok as usize];
                    match one.kind {
                        Kind::End(end) => {
                            let paragraph = one.paragraph as usize;
                            if !self.join(line, source, paragraph, end, done)? {
                                removed.push(paragraph);
                            }
                        }
                        _ => at += self.piece(line, items, at, *tok)?,
                    }
                }
                What::New(one) => {
                    let mut links = self.beside(line, items, ahead[at].0);
                    self.layers(item, &mut links);
                    self.sync(line, source, &links)?;
                    let near = || line.hunk.or(line.letter).or(ahead[at].1);
                    let look = item.look.or_else(near);
                    let mut pen = Pen {
                        run: None,
                        look,
                        like: look.is_none().then_some(like),
                        deleted: self.struck(&links),
                        fix: None,
                    };
                    let look = self.properties_of(&pen);
                    let own = match pen.look {
                        Some(run) => self.leaves.runs[run as usize].paragraph,
                        None => like as u32,
                    };
                    let grounds = line.grounds.as_mut();
                    pen.fix = grounds.and_then(|all| all.fresh(self.sight, look, own, item.veil));
                    self.doubt(
                        line,
                        look,
                        (own, None),
                        pen.fix.as_ref(),
                        usize::from(*one != '\n'),
                    );
                    self.take_pen(line, source, pen);
                    let written = match one {
                        '\r' => Err('\r'),
                        one => self.letter(line, prefix, *one),
                    };
                    written.map_err(|one| self.unwritable(items, at, one))?;
                    line.solid = true;
                }
                What::Marker(xml) => {
                    let links = self.beside(line, items, ahead[at].0);
                    self.sync(line, source, &links)?;
                    self.close_pen(line, prefix);
                    line.body.push_str(&xml.replace("w:", prefix));
                    line.solid = true;
                }
                What::Seam => {}
                What::Break(_) | What::Moved(_) => {
                    return Err(Failed::broken("分段的地方对不上"));
                }
            }
            at += 1;
        }
        Ok(())
    }

    /// 新字套在哪几层里：换上去的跟着换掉的字，别的要前后两边都在里面。
    fn beside(&self, line: &Line, items: &[Item], next: Option<usize>) -> Vec<Link> {
        if line.replaced {
            return self.outside(&line.last);
        }
        let Some((at, leaf, copy)) = next.and_then(|nth| self.leaf(&items[nth])) else {
            return Vec::new();
        };
        let next = self.wraps(leaf, self.fate(at, leaf, copy), copy);
        let same = line.last.iter().zip(&next).take_while(|one| one.0 == one.1);
        let same: Vec<Link> = same.map(|one| *one.0).collect();
        self.outside(&same)
    }

    /// 原件的一片。返回多走了几项。
    fn piece(
        &mut self,
        line: &mut Line,
        items: &[Item],
        nth: usize,
        tok: u32,
    ) -> Result<usize, Failed> {
        let item = &items[nth];
        let one = self.leaves.toks[tok as usize];
        let Some((at, leaf, copy)) = self.leaf(item) else {
            return Err(Failed::broken("有一片认不出是什么"));
        };
        let source = self.source(one.paragraph as usize);
        let prefix = source.prefix;
        let comment = match leaf.role {
            Role::CommentStart(one) | Role::CommentEnd(one) | Role::CommentMark(one) => Some(one),
            _ => None,
        };
        let away = |one: u32| {
            let one = one as usize;
            self.marks.dropped.contains(&one) || self.marks.moved_away.contains(&one)
        };
        let range = !self.how.moves && move_range(&leaf.el.name);
        if leaf.role == Role::Trivial || range || comment.is_some_and(away) {
            return Ok(0);
        }
        let fate = self.fate(at, leaf, copy);
        let gone = fate == Fate::Gone || item.ed == Ed::Deleted && !self.book.track;
        let mut links = self.wraps(leaf, fate, copy);
        line.last.clone_from(&links);
        let letter = matches!(one.kind, Kind::Char(_));
        if letter {
            let removed = item.ed == Ed::Deleted || item.sg.is_some_and(|sg| !sg.add);
            line.replaced = removed;
            let run = self.leaves.run(tok);
            match removed {
                true => line.hunk = line.hunk.or(run),
                false => (line.hunk, line.letter) = (None, run.or(line.letter)),
            }
        } else if one.kind != Kind::Hidden {
            line.replaced = false;
        }
        // 几个记号的一片，在头一个那里写。
        if gone || !leaf.text && tok != leaf.toks.start {
            return Ok(0);
        }
        let closes = matches!(
            leaf.role,
            Role::CommentEnd(_) | Role::CommentMark(_) | Role::RangeEnd | Role::FieldEnds
        );
        line.solid |= !closes || !matches!(one.kind, Kind::Hidden);

        if leaf.run == NONE {
            let marker =
                comment.is_some() || matches!(leaf.role, Role::RangeStart | Role::RangeEnd);
            let field = leaf.el.name == "w:fldSimple";
            if !marker && !field {
                self.layers(item, &mut links);
            }
            self.sync(line, source, &links)?;
            self.close_pen(line, prefix);
            let mut inner = links.clone();
            self.layers(item, &mut inner);
            let how = How {
                deleted: Some(self.struck(&inner)),
                ..self.how
            };
            let xml = whole(source.part, leaf.el, how)?;
            let xml = self.numbered(source.part, (at, leaf.el), copy, xml)?;
            if field && inner != links {
                // 域不能套在修订里面，修订写在域里面。
                let part = source.part;
                let (open, close) = (
                    part.open_tag(leaf.el),
                    part.slice(leaf.el.close_start..leaf.el.end),
                );
                line.body.push_str(open);
                self.sync(line, source, &inner)?;
                let content = xml
                    .strip_prefix(open)
                    .and_then(|one| one.strip_suffix(close));
                line.body
                    .push_str(content.ok_or_else(|| Failed::broken("域写坏了"))?);
                self.sync(line, source, &links)?;
                line.body.push_str(close);
            } else {
                line.body.push_str(&xml);
            }
            self.answer(line, prefix, leaf.role);
            return Ok(0);
        }

        // 整个 run 一点没动。
        let run = &self.leaves.runs[leaf.run as usize];
        // 接受以后没有了的。
        let struck = item.ed == Ed::Deleted || item.sg.is_some_and(|sg| !sg.add);
        let gone = match struck || leaf.deleted && fate == Fate::Kept {
            false => Gone::No,
            true if nth >= line.along => Gone::Along,
            true => Gone::Alone,
        };
        let homes = self.anywhere(leaf, one.paragraph, copy);
        let homes = homes.as_ref().map(|all| &all[..]);
        let fix = self.carried(line, tok, leaf.run, (copy, gone), homes);
        // 注音这类外壳里面的字另有格式，段落变了就一截截看。
        let own = one.paragraph;
        let grounds = line.grounds.as_ref();
        let odd = layered(run.el)
            && grounds.is_some_and(|all| homes.is_some() || !all.still(self.sight, own));
        // 实际补写了几个字就数几个：里层的照里层的格式和补写，删掉的也算。
        let outer = self.leaves.look(leaf.run);
        if leaf.text {
            // 删掉的，一截是一个记号。
            let text = leaf.el.text[one.from as usize..one.to as usize].chars();
            let count = text.filter(|one| *one != '\n').count();
            self.doubt(
                line,
                outer,
                (own, Some(homes.is_some())),
                fix.as_ref(),
                count,
            );
        } else {
            for (inner, count) in spelled(leaf.el) {
                let look = inner.map_or(outer, |run| run.child("w:rPr"));
                let written = match inner.filter(|_| odd).and(line.grounds.as_mut()) {
                    Some(grounds) => grounds.kept(self.sight, look, (own, !copy), gone, homes),
                    None => fix.clone().filter(|_| inner.is_none()),
                };
                self.doubt(
                    line,
                    look,
                    (own, Some(homes.is_some())),
                    written.as_ref(),
                    count,
                );
            }
        }
        let whole_run = tok == run.toks.start && fix.is_none() && !odd;
        if whole_run && self.untouched(items, nth, run.toks.clone()) {
            self.sync(line, source, &links)?;
            self.close_pen(line, prefix);
            let how = self.how;
            line.body.push_str(&whole(source.part, run.el, how)?);
            self.recorded.insert(leaf.run);
            let count = run.toks.len();
            for item in &items[nth..nth + count] {
                let Some((_, leaf, _)) = self.leaf(item) else {
                    continue;
                };
                line.solid |= leaf.role != Role::FieldEnds;
                if let What::Orig(tok) = item.what
                    && matches!(self.leaves.toks[tok as usize].kind, Kind::Char(_))
                {
                    (line.replaced, line.hunk) = (false, None);
                    line.letter = self.leaves.run(tok);
                }
            }
            return Ok(count - 1);
        }
        if comment.is_none() {
            self.layers(item, &mut links);
        }
        let deleted = self.struck(&links);
        self.sync(line, source, &links)?;
        let pen = Pen {
            run: Some(leaf.run),
            look: None,
            like: None,
            deleted,
            fix,
        };
        self.take_pen(line, source, pen);
        if leaf.text {
            let text = &leaf.el.text[one.from as usize..one.to as usize];
            let written = self.text(line, prefix, text);
            written.map_err(|one| self.unwritable(items, nth, one))?;
        } else {
            self.close_text(line, prefix);
            let how = How {
                deleted: Some(deleted),
                ..self.how
            };
            let mut xml = whole(source.part, leaf.el, how)?;
            if odd && let Some(grounds) = &mut line.grounds {
                let fix =
                    |look: Option<&El>| grounds.kept(self.sight, look, (own, !copy), gone, homes);
                xml = inside(source.part, leaf.el, xml, prefix, fix)?;
            }
            let xml = self.numbered(source.part, (at, leaf.el), copy, xml)?;
            line.body.push_str(&xml);
        }
        if let Role::CommentMark(_) = leaf.role {
            self.close_pen(line, prefix);
            self.answer(line, prefix, leaf.role);
        }
        Ok(0)
    }

    fn numbered(
        &mut self,
        part: &Part,
        leaf: (u32, &El),
        copy: bool,
        xml: String,
    ) -> Result<String, Failed> {
        let ids = &mut self.ids;
        let mut id = || ids.fresh();
        self.copies.written(part, leaf, copy, xml, &mut id)
    }

    /// 另写的一条注：标签照旧的一条，换成自己的号。一个字也没有的照抄旧的。
    pub(super) fn note(&mut self, nth: usize, old: &El, fresh: &str) -> Result<String, Failed> {
        let note = &self.book.renewed[nth];
        let source = self.source(note.like);
        let (part, prefix) = (source.part, source.prefix);
        let name = part.raw_name(old);
        let open = renumber(part.open_tag(old), prefix, note.id.clone());
        let worded = |one: &crate::model::Laid| self.book.note_of(one.from[0]);
        let words = self.book.base.paragraphs.iter().filter_map(worded);
        let inner = match (fresh, words.clone().any(|one| one == note.key)) {
            ("", true) => format!("<{prefix}p/>"),
            ("", false) => {
                // 里面作者的修订照稿件的读法收拾掉：那样读着才没有字。
                let how = How {
                    revisions: Some(!self.book.marked),
                    records: false,
                    moves: false,
                    ..self.how
                };
                let ids = &mut self.ids;
                let mut id = || ids.fresh();
                let xml = whole(part, old, how)?;
                let inner = xml
                    .strip_prefix(part.open_tag(old))
                    .and_then(|one| one.strip_suffix(&*format!("</{name}>")));
                let inner = inner.ok_or_else(|| Failed::broken("注抄坏了"))?;
                self.copies.renumber(part, inner, true, &mut id)?
            }
            (fresh, _) => fresh.to_string(),
        };
        Ok(format!("{open}{inner}</{name}>"))
    }

    /// 原有批注新加的回复，起止和引用跟着原批注放。
    fn answer(&self, line: &mut Line, prefix: &str, role: Role) {
        let (Role::CommentStart(one) | Role::CommentEnd(one) | Role::CommentMark(one)) = role
        else {
            return;
        };
        let Some(replies) = self.marks.replies.get(&one) else {
            return;
        };
        for id in replies {
            let id = format!("{prefix}id=\"{id}\"");
            let _ = match role {
                Role::CommentStart(_) => write!(line.body, "<{prefix}commentRangeStart {id}/>"),
                Role::CommentEnd(_) => write!(line.body, "<{prefix}commentRangeEnd {id}/>"),
                _ => write!(
                    line.body,
                    "<{prefix}r><{prefix}commentReference {id}/></{prefix}r>"
                ),
            };
        }
    }

    fn untouched(&self, items: &[Item], nth: usize, toks: Range<u32>) -> bool {
        let Some(own) = items.get(nth..nth + toks.len()) else {
            return false;
        };
        own.iter().zip(toks).all(|(item, tok)| {
            if item.what != What::Orig(tok) || item.ed != Ed::Kept || item.sg.is_some() {
                return false;
            }
            let Some((at, leaf, _)) = self.leaf(item) else {
                return false;
            };
            let comment = matches!(leaf.role, Role::CommentMark(_));
            !comment && self.fate(at, leaf, false) == Fate::Kept
        })
    }

    /// 一个段落标记并掉了。它带着的分节给并成的那一段；整段空了的，分节自己留一段，这时返回真。
    fn join(
        &mut self,
        line: &mut Line,
        source: Source<'x>,
        paragraph: usize,
        end: End,
        done: &mut Vec<Done>,
    ) -> Result<bool, Failed> {
        let element = self.elements[paragraph].0;
        let prefix = source.prefix;
        if !line.solid && !line.body.is_empty() {
            // 整段没了，剩下的收尾记号放回前一段去，不跑到后一段开头。
            self.sync(line, source, &[])?;
            self.close_pen(line, prefix);
            if let Some(last) = done.last_mut() {
                last.append(&std::mem::take(&mut line.body));
            }
        }
        // 作者删掉的分节照删；他新插的、编辑还没说要不要的，留着。
        let undecided = self.book.marked && self.book.strip.is_none();
        let section = element
            .child("w:pPr")
            .and_then(|one| one.child("w:sectPr"))
            .filter(|_| end != End::Joined || undecided);
        let Some(section) = section else {
            return Ok(false);
        };
        let section = whole(source.part, section, self.how)?;
        if line.solid {
            line.section = Some(section);
            return Ok(false);
        }
        // 这一段是作者插的，全部拒绝以后还要并回去：他的插入标记留着。
        let run = element.child("w:pPr").and_then(|one| one.child("w:rPr"));
        let mark = run.and_then(|run| run.kids.iter().find(|one| is_insertion(&one.name)));
        let mark = match mark.filter(|_| end == End::Joined) {
            Some(mark) => format!(
                "<{prefix}rPr>{}</{prefix}rPr>",
                source.part.slice(mark.range())
            ),
            None => String::new(),
        };
        let close = format!("</{prefix}p>");
        done.push(Done {
            target: Some(paragraph),
            close: close.len(),
            xml: format!("<{prefix}p><{prefix}pPr>{mark}{section}</{prefix}pPr>{close}"),
        });
        Ok(true)
    }

    fn finish(
        &mut self,
        mut line: Line,
        current: Option<usize>,
        mark: Mark,
        like: usize,
        done: &mut Vec<Done>,
    ) -> Result<(), Failed> {
        let source = self.source(like);
        let prefix = source.prefix;
        self.sync(&mut line, source, &[])?;
        self.close_pen(&mut line, prefix);
        let (name, open, target) = match mark {
            Mark::Own { paragraph, .. } => {
                let element = self.elements[paragraph].0;
                let open = source.part.open_tag(element);
                let open = format!("{}>", open.trim_end_matches('>').trim_end_matches('/'));
                let name = source.part.raw_name(element).to_string();
                (name, open, Some(paragraph))
            }
            Mark::New(_) => (format!("{prefix}p"), format!("<{prefix}p>"), None),
        };
        let properties = self.properties(source, current, mark, like, line.section)?;
        let close = format!("</{name}>");
        done.push(Done {
            target,
            close: close.len(),
            xml: format!("{open}{properties}{}{close}", line.body),
        });
        Ok(())
    }

    /// 这一段要改成的层级。不用改的没有。
    fn changed(&self, mark: Mark, like: usize, current: Option<usize>) -> Option<u32> {
        let level = self.book.paragraph(current?).level;
        let gone = matches!(mark, Mark::Own { deleted: true, .. });
        let same = level == self.book.doc.paragraphs[like].level;
        (!same && !gone).then_some(level)
    }

    /// 照 `like` 的样子写、收在 `mark` 上的一段，落在什么样的段里：和 [`properties`](Self::properties)
    /// 写出来的一样。
    fn landing(&self, mark: Mark, like: usize, current: Option<usize>) -> Ground {
        let cell = matches!(mark, Mark::Own { .. });
        let Some(level) = self.changed(mark, like, current) else {
            return self.sight.ground(like, None, cell);
        };
        let body = match level {
            0 if self.book.doc.paragraphs[like].level > 0 => self.body_like(like),
            _ => None,
        };
        let body = body.unwrap_or(like);
        let style = match level {
            0 => self.sight.style(body).filter(|id| !self.heading(id)),
            level => self.style_of(level).map(|one| &*one.id),
        };
        self.sight.ground(body, Some(style), cell)
    }

    /// 一行里从第几项起，删掉的字和收尾的段落标记是同一个人连着一起删的：Word 当一处修订。
    fn along(
        &self,
        items: &[Item],
        range: Range<usize>,
        mark: Mark,
        current: Option<usize>,
    ) -> usize {
        let Mark::Own {
            paragraph,
            deleted,
            bare,
        } = mark
        else {
            return range.end;
        };
        let signer = |at: u32| {
            let one = &self.marks.signers[at as usize];
            (false, [&*one.name, &*one.date])
        };
        let own = mark_deleter(self.elements[paragraph].0)
            .filter(|_| self.keeps_mark(paragraph, bare, current).1);
        let Some(who) = own.or_else(|| deleted.then(|| signer(0))) else {
            return range.end;
        };
        let along = |item: &&Item| {
            let What::Orig(tok) = item.what else {
                return false;
            };
            let Some((_, leaf, _)) = self.leaf(item) else {
                return false;
            };
            if self.leaves.toks[tok as usize].kind == Kind::Hidden {
                return true;
            }
            // 移动写成一删一插的，移走的就是删掉的。
            let mine = self.leaves.deleter(leaf);
            let mine = mine.map(|(moved, who)| (moved && !self.book.marked, who));
            let mine = mine.or_else(|| match item.sg {
                Some(sg) if !sg.add => Some(signer(sg.signer)),
                _ => (item.ed == Ed::Deleted).then(|| signer(0)),
            });
            mine == Some(who)
        };
        range.end - items[range].iter().rev().take_while(along).count()
    }

    /// 一处里的每一行落在什么样的段里，和段落标记记成删掉的，接受以后会并到的那几段。
    fn grounds(
        &mut self,
        region: &Region,
        lines: &[(usize, Mark)],
        likes: &[usize],
    ) -> Vec<Grounds> {
        let items = &region.items;
        let current = |to: usize| items[to].at.map(|at| at.0);
        let mut out = Vec::with_capacity(lines.len());
        // 后面的几段，到最近的、段落标记还在的那一段为止。
        let mut after: Option<Vec<Ground>> = None;
        // 接受、退回混着来，段落标记怎么都没了的，能并到的那几段。
        let mut reach: Option<Vec<Ground>> = None;
        if let Some((_, Mark::New(_))) = lines.last() {
            reach = self.beyond(region);
        }
        for (&(to, mark), &like) in lines.iter().zip(likes).rev() {
            let here = self.landing(mark, like, current(to));
            let gone = match mark {
                Mark::Own {
                    paragraph,
                    deleted,
                    bare,
                } => {
                    let author = self.book.doc.paragraphs[paragraph].mark.deleted.is_some();
                    deleted || author && self.keeps_mark(paragraph, bare, current(to)).1
                }
                Mark::New(_) => false,
            };
            let own = match mark {
                Mark::Own { paragraph, .. } => Some(paragraph),
                Mark::New(_) => None,
            };
            let mut all = match mark {
                Mark::Own { paragraph, .. } if gone => after
                    .take()
                    .unwrap_or_else(|| self.following(paragraph, false).to_vec()),
                _ => Vec::new(),
            };
            let added = match mark {
                Mark::Own {
                    paragraph, bare, ..
                } => {
                    let author = self.book.doc.paragraphs[paragraph].mark.inserted.is_some();
                    author && self.keeps_mark(paragraph, bare, current(to)).0
                }
                Mark::New(_) => self.book.track,
            };
            let mut far = match mark {
                _ if !gone && !added => Vec::new(),
                Mark::Own { paragraph, .. } => reach
                    .take()
                    .unwrap_or_else(|| self.following(paragraph, true).to_vec()),
                Mark::New(_) => reach.take().unwrap_or_default(),
            };
            // 跟着段落标记一起删掉的字不看接受以后；它自己是新敲的，光把它退回去，那几个字也到后面去。
            let back: Vec<Ground> = far
                .iter()
                .filter(|one| added || !all.contains(one))
                .cloned()
                .collect();
            out.push(Grounds::new(here.clone(), [&all, &back], own));
            for all in [&mut all, &mut far] {
                if !all.contains(&here) {
                    all.push(here.clone());
                }
            }
            after = Some(all);
            reach = Some(far);
        }
        out.reverse();
        out
    }

    /// 这一处以外，原件的这一段会并到后面的哪几段去。一格、一条注、整份的最后一段后面没有。`either`：作者新敲的
    /// 回车退回了的也算。
    fn following(&mut self, paragraph: usize, either: bool) -> Rc<Vec<Ground>> {
        let all = &self.book.doc.paragraphs;
        let same = |at: usize| {
            let (one, two) = (&all[at], all.get(at + 1));
            two.is_some_and(|two| {
                (one.part, &one.note, one.cell) == (two.part, &two.note, two.cell)
            })
        };
        // 作者整章删掉的，一串段落标记都没有了：从后往前排，排过的记着。
        let mut end = paragraph;
        let known = loop {
            let mark = &all[end].mark;
            let stays = mark.deleted.is_none()
                && !self.cut.contains(&end)
                && (!either || mark.inserted.is_none());
            if !same(end) || end > paragraph && stays {
                break Rc::default();
            }
            if let Some(known) = self.joins.get(&(end, either)) {
                break known.clone();
            }
            end += 1;
        };
        let mut now = known;
        for at in (paragraph..end).rev() {
            // 后面那一段也可能改过层级。
            let next = at + 1;
            let mark = Mark::Own {
                paragraph: next,
                deleted: false,
                bare: false,
            };
            let ground = self.landing(mark, next, self.homes.get(&next).copied());
            if !now.contains(&ground) {
                Rc::make_mut(&mut now).push(ground);
            }
            self.joins.insert((at, either), now.clone());
        }
        now
    }

    /// 这一处最后一段是新加的，它的段落标记没了，会并到后面照抄的哪几段去。它照着的那一段可能是别处搬来的，
    /// 同不同一格、一条注，看它落在哪里。
    fn beyond(&mut self, region: &Region) -> Option<Vec<Ground>> {
        let book = self.book;
        let all = &book.doc.paragraphs;
        let (beside, next) = match region.place {
            Place::There => {
                let next = book.units.get(region.units.end)?.paragraphs.start;
                (next - 1, next)
            }
            Place::Before {
                paragraph,
                table: false,
            } => (paragraph, paragraph),
            Place::After {
                paragraph,
                table: false,
            } => (paragraph, paragraph + 1),
            // 接在表格后面的新段，后面是表格外的头一段。
            Place::After { paragraph, .. } => {
                let mut rest = all[paragraph..].iter();
                (
                    paragraph,
                    paragraph + rest.position(|one| one.cell.is_none())?,
                )
            }
            _ => return None,
        };
        let (one, two) = (&all[beside], all.get(next)?);
        let cell = match region.place {
            Place::After { table: true, .. } => None,
            _ => one.cell,
        };
        if (one.part, &one.note, cell) != (two.part, &two.note, two.cell) {
            return None;
        }
        let mark = Mark::Own {
            paragraph: next,
            deleted: false,
            bare: false,
        };
        let ground = self.landing(mark, next, self.homes.get(&next).copied());
        let open =
            two.mark.deleted.is_some() || two.mark.inserted.is_some() || self.cut.contains(&next);
        let mut all = match open {
            true => self.following(next, true).to_vec(),
            false => Vec::new(),
        };
        all.push(ground);
        Some(all)
    }

    /// 段落属性。
    fn properties(
        &mut self,
        source: Source<'x>,
        current: Option<usize>,
        mark: Mark,
        like: usize,
        section: Option<String>,
    ) -> Result<String, Failed> {
        let prefix = source.prefix;
        let part = source.part;
        let book = self.book;
        let had = book.doc.paragraphs[like].level;
        let own = match mark {
            Mark::Own {
                paragraph,
                deleted,
                bare,
            } => Some((paragraph, deleted, bare)),
            Mark::New(_) => None,
        };
        let changed = self.changed(mark, like, current);
        let (keep_ins, keep_del) =
            own.map_or((false, false), |one| self.keeps_mark(one.0, one.2, current));
        let original = self.elements[like].0.child("w:pPr");
        let run = original.and_then(|one| one.child("w:rPr"));
        let revisions = |one: &El| is_insertion(&one.name) || is_deletion(&one.name);
        let dropped = run.is_some_and(|run| {
            let gone = |one: &El| {
                is_insertion(&one.name) && !keep_ins || is_deletion(&one.name) && !keep_del
            };
            run.kids.iter().any(gone)
        });
        let same = own.is_some_and(|one| !one.1) && changed.is_none() && section.is_none();
        if same && !dropped {
            return original.map_or(Ok(String::new()), |one| whole(part, one, self.how));
        }

        // 新的一段不带原来那一段的修订记录。
        let how = How {
            records: self.how.records && own.is_some(),
            ..self.how
        };
        // 标题改成正文，连标题的居中、段前这些一起不要，照最近的正文段。
        let body_of = match changed {
            Some(0) if had > 0 => self.body_like(like).map(|at| self.elements[at].0),
            _ => None,
        };
        let kids = |element: &'x El| {
            let kids = element.child("w:pPr").map_or(&[][..], |one| &one.kids[..]);
            kids.iter()
                .filter(|one| !matches!(one.name.as_str(), "w:rPr" | "w:sectPr" | "w:pPrChange"))
        };
        let slices = |element: &'x El, how| -> Result<Vec<(&'x str, String)>, Failed> {
            kids(element)
                .map(|one| Ok((&*one.name, whole(part, one, how)?)))
                .collect()
        };
        // 照别的段抄来的、写在“原来的格式”里的，不带自动编号的修订记录：再抄一份就重号了。
        let bare = How {
            records: false,
            ..how
        };
        let mut body = match body_of {
            Some(element) => slices(element, bare)?,
            None => slices(self.elements[like].0, how)?,
        };
        if let Some(level) = changed {
            self.set_level(&mut body, level, prefix)?;
        }
        let mut out: String = body.iter().map(|one| &*one.1).collect();

        let mut mark = String::new();
        let mut rest = String::new();
        let mut deleted = false;
        for one in run.map_or(&[][..], |one| &one.kids[..]) {
            if revisions(one) {
                let insertion = is_insertion(&one.name);
                let keep = if insertion { keep_ins } else { keep_del };
                if keep {
                    deleted |= !insertion;
                    mark.push_str(part.slice(one.range()));
                }
            } else if one.name != "w:rPrChange" || how.records {
                rest.push_str(part.slice(one.range()));
            }
        }
        if own.is_some_and(|one| one.1) && !deleted {
            let open = self.revision(prefix, "del", 0)?;
            let _ = write!(mark, "{open}/>");
        }
        if own.is_none() && book.track {
            let open = self.revision(prefix, "ins", 0)?;
            let _ = write!(mark, "{open}/>");
        }
        if !mark.is_empty() || !rest.is_empty() {
            let _ = write!(out, "<{prefix}rPr>{mark}{rest}</{prefix}rPr>");
        }
        let kept = original.and_then(|one| one.child("w:sectPr"));
        match (kept.filter(|_| own.is_some()), section) {
            (Some(kept), _) => out.push_str(&whole(part, kept, how)?),
            (None, Some(section)) => out.push_str(&section),
            (None, None) => {}
        }
        if own.is_some() {
            let change = original.and_then(|one| one.child("w:pPrChange"));
            match change.filter(|_| how.records) {
                Some(change) => out.push_str(part.slice(change.range())),
                None if changed.is_some() && book.track => {
                    let old = slices(self.elements[like].0, bare)?;
                    let old: String = old.into_iter().map(|one| one.1).collect();
                    let open = self.revision(prefix, "pPrChange", 0)?;
                    let _ = write!(
                        out,
                        "{open}><{prefix}pPr>{old}</{prefix}pPr></{prefix}pPrChange>"
                    );
                }
                None => {}
            }
        }
        Ok(match out.is_empty() {
            true => out,
            false => format!("<{prefix}pPr>{out}</{prefix}pPr>"),
        })
    }

    /// 作者记在段落标记上的插入、删除，留不留。`bare`：它后面的空段没有了；
    /// `current`：它现在收着现稿的第几段。
    fn keeps_mark(&self, paragraph: usize, bare: bool, current: Option<usize>) -> (bool, bool) {
        let book = self.book;
        let units = &book.units;
        let unit = units.partition_point(|one| one.paragraphs.end <= paragraph);
        // 收着的是别的段。
        let other =
            |current: usize| book.places[current].is_none_or(|laid| book.unit_of[laid] != unit);
        if !book.marked {
            // 作者删掉的，原来后面没有段可连，现在收着编辑拆出来的前一截：留着就把后一截连上来了。
            let front = book.breaks(paragraph) && current.is_some_and(other);
            let gone = book.track && !front && !book.settled.contains(&paragraph);
            return (book.track && !book.apart.contains(&paragraph), gone);
        }
        if book.strip.is_some() {
            return (false, false);
        }
        if units[unit].laids.is_empty() {
            return (true, true);
        }
        let Some(revision) = book.doc.paragraphs[paragraph].mark.inserted else {
            return (false, false);
        };
        // 不记修订时，编辑已经处置了的（连着段里的字一起插的）写成普通的。
        let live = &self.marks.live;
        let live = live.contains_key(&(unit, revision)) || live.contains_key(&(unit + 1, revision));
        let open = live || !self.worded.contains(&revision);
        // 收着的是别的段，或者和后一段中间没有空段隔着了：拒绝以后会把两段连起来。
        let joins = bare || current.is_some_and(other);
        let keeps = book.track || open && !joins && !book.settled.contains(&paragraph);
        (keeps && !book.apart.contains(&paragraph), false)
    }

    /// 这个段落样式是不是标题。
    fn heading(&self, id: &str) -> bool {
        let styles = &self.book.doc.styles;
        styles.iter().any(|one| one.id == id && one.level > 0)
    }

    /// 这一级标题用哪个段落样式。
    fn style_of(&self, level: u32) -> Option<&'w Style> {
        let named = |style: &&Style| {
            let name = style.name.to_ascii_lowercase();
            name.starts_with("heading") || name.starts_with("标题")
        };
        let styles = self.book.doc.styles.iter();
        // 名字里有写不了的字的样式用不上，只记层级。
        let mut same = styles.filter(|style| {
            !style.inline && style.level == level && style.id.chars().all(writable)
        });
        same.clone().find(named).or_else(|| same.next())
    }

    fn set_level(
        &self,
        body: &mut Vec<(&'x str, String)>,
        level: u32,
        prefix: &str,
    ) -> Result<(), Failed> {
        if level == 0 {
            body.retain(|one| match one.0 {
                "w:outlineLvl" => false,
                "w:pStyle" => {
                    let id = one.1.split('"').nth(1).unwrap_or_default();
                    !self.heading(id)
                }
                _ => true,
            });
            return Ok(());
        }
        body.retain(|one| !matches!(one.0, "w:pStyle" | "w:outlineLvl"));
        if let Some(style) = self.style_of(level) {
            let id = attribute(&style.id).map_err(unchecked)?;
            let xml = format!("<{prefix}pStyle {prefix}val=\"{id}\"/>");
            body.insert(0, ("w:pStyle", xml));
        }
        let at = body
            .iter()
            .position(|one| matches!(one.0, "w:divId" | "w:cnfStyle"))
            .unwrap_or(body.len());
        let outline = level.min(9) - 1;
        let xml = format!("<{prefix}outlineLvl {prefix}val=\"{outline}\"/>");
        body.insert(at, ("w:outlineLvl", xml));
        Ok(())
    }
}

impl Done {
    /// 往这一段末尾再放一点。
    fn append(&mut self, more: &str) {
        let at = self.xml.len() - self.close;
        self.xml.insert_str(at, more);
    }
}

/// 前面已经查过一遍、还是有写不了的字，是程序漏了，不怪稿件。
pub(super) fn unchecked(_: char) -> Failed {
    Failed::broken("有写不了的字，前面没有拦下来")
}

/// 段落里第一处字的格式。
fn first_look(element: &El) -> Option<&El> {
    for one in &element.kids {
        match one.name.as_str() {
            "w:txbxContent" | "w:pPr" => {}
            "w:r" => {
                let text = |one: &El| one.name == "w:t" && !one.text.is_empty();
                if one.kids.iter().any(text) {
                    return one.child("w:rPr");
                }
            }
            _ => {
                if let Some(found) = first_look(one) {
                    return Some(found);
                }
            }
        }
    }
    None
}

/// 外壳开始标签换一个号。
fn renumber(open: &str, prefix: &str, id: impl std::fmt::Display) -> String {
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
