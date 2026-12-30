//! 原件的一个 `w:p` 拆成一片片：字、夹在字里不能编辑的东西、看不见的记号、段落标记。
//!
//! 每一片都记着自己是原件里的哪一个元素、套在哪几层外壳里、属于哪一处修订。以后不管它留在原处、
//! 删掉还是搬走，都照这份身份写，不靠“长得一样”去认。
//!
//! 字照导入读出来的给，在原件里是哪几个字节另外记着；两边对不上就停，不猜。

use std::{collections::HashMap, iter::Peekable, ops::Range, str::Chars};

use super::{
    Failed,
    veil::{Veil, veil},
    xml::El,
};
use crate::model::{Anchor, Inline, Paragraph, Part, Revised, View};

pub(super) const NONE: u32 = u32::MAX;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Char(char),
    /// 全书第几个锚点：脚注引用、图片、公式这些。
    Anchor(u32),
    /// 作者修订里的字，稿件里没有。
    Unread,
    /// 看不见的：域指令、分页符、批注和书签的起止。
    Hidden,
    /// 段落标记。
    End(End),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum End {
    /// 稿件里一段到这里为止。
    Real,
    /// 空段，稿件里不列。
    Blank,
    /// 作者的修订让它和后一段连着，稿件里两段是一段。
    Joined,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct Tok {
    pub kind: Kind,
    /// 第几片。段落标记没有。
    pub leaf: u32,
    /// `w:t` 里的第几个字节到第几个字节，照原件的写法。
    pub from: u32,
    pub to: u32,
    /// 原件的第几段。
    pub paragraph: u32,
    /// 是字的，藏不藏。
    pub veil: Veil,
}

/// 看不见的那种片是什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Role {
    Plain,
    /// 域的开头、指令和分隔。
    FieldOpens,
    FieldEnds,
    /// 批注：第几条。
    CommentStart(u32),
    CommentEnd(u32),
    CommentMark(u32),
    /// 书签、许可和移动的范围起止，段落没了也要留着。
    RangeStart,
    RangeEnd,
    /// 拼写检查这类，丢了没关系。
    Trivial,
}

/// 原件里的一个元素，单独取下来搬得动。
#[derive(Debug)]
pub(super) struct Leaf<'a> {
    pub el: &'a El,
    /// 在哪个 `w:r` 里。直接放在段落里的没有。
    pub run: u32,
    /// 最里面的那层外壳。
    pub within: u32,
    pub role: Role,
    /// `w:t`：内容是文字，按字取。别的整个照抄。
    pub text: bool,
    /// 外面有没有插入、删除的修订。
    pub inserted: bool,
    pub deleted: bool,
    /// 属于哪一处修订：整份文件里的第几处。
    pub revised: Revised,
    /// 它的记号，挨在一起。
    pub toks: Range<u32>,
}

#[derive(Debug)]
pub(super) struct Run<'a> {
    pub el: &'a El,
    /// 套在别的 run 里面的没有。
    pub toks: Range<u32>,
    /// 原件的第几段。
    pub paragraph: u32,
}

/// 段落里套着字的一层外壳：链接、内容控件、修订。
#[derive(Debug)]
pub(super) struct Wrap<'a> {
    pub el: &'a El,
    pub parent: u32,
    /// 从哪里到哪里算开头。内容控件的属性也在里面。
    pub open: Range<usize>,
    pub close: Range<usize>,
    pub kind: Shell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Shell {
    /// 可以断成几截，每截重写一遍开头。
    Plain,
    Control,
    /// 只能有一处：域和兼容写法。断开以后的几截不再套它。
    Once,
    Revision {
        insertion: bool,
    },
}

pub(super) fn is_insertion(name: &str) -> bool {
    matches!(name, "w:ins" | "w:moveTo")
}

pub(super) fn is_deletion(name: &str) -> bool {
    matches!(name, "w:del" | "w:moveFrom")
}

/// 一处删除：是不是移走的，和它的署名、时间。都一样又连着的，Word 当一处，退回、接受都是一起的；移走的和
/// 删掉的是两处，哪怕是同一个人同时做的。
pub(super) type Cut<'a> = (bool, [&'a str; 2]);

fn signed(element: &El) -> Cut<'_> {
    let who = ["w:author", "w:date"].map(|key| element.attr(key).unwrap_or_default());
    (element.name == "w:moveFrom", who)
}

/// 删掉这一段的段落标记的是谁、什么时候。
pub(super) fn mark_deleter(element: &El) -> Option<Cut<'_>> {
    let mark = element.child("w:pPr").and_then(|one| one.child("w:rPr"))?;
    let found = mark.kids.iter().find(|one| is_deletion(&one.name));
    found.map(signed)
}

/// 批注的起、止、引用。
pub(super) fn comment_mark(name: &str) -> bool {
    matches!(
        name,
        "w:commentRangeStart" | "w:commentRangeEnd" | "w:commentReference"
    )
}

/// 兼容写法里挑一个分支，和导入挑的一样。
pub(super) fn branch(alternate: &El) -> Option<&El> {
    let choice = alternate.child("mc:Choice");
    let fallback = alternate.child("mc:Fallback");
    let worded =
        |one: Option<&El>| one.is_some_and(|one| one.has("w:t") || one.has("w:txbxContent"));
    match worded(fallback) && !worded(choice) {
        true => fallback,
        false => choice.or(fallback),
    }
}

/// 图形里占几个记号、各是什么。
fn drawn(element: &El, keys: &mut Vec<String>) {
    fn chosen<'a>(element: &'a El, boxes: &mut usize, pictures: &mut Vec<&'a El>) {
        for one in &element.kids {
            match one.name.as_str() {
                "w:txbxContent" => *boxes += 1,
                "a:blip" | "v:imagedata" => pictures.push(one),
                "mc:AlternateContent" => {
                    if let Some(one) = branch(one) {
                        chosen(one, boxes, pictures);
                    }
                }
                _ => chosen(one, boxes, pictures),
            }
        }
    }
    let (mut boxes, mut pictures) = (0, Vec::new());
    chosen(element, &mut boxes, &mut pictures);
    keys.extend((0..boxes).map(|_| "o:textbox".to_string()));
    for picture in &pictures {
        let embedded = picture.attr("r:embed").or_else(|| picture.attr("r:id"));
        if let Some(source) = embedded.or_else(|| picture.attr("r:link")) {
            keys.push(format!("i:{source}"));
        }
    }
    if boxes == 0 && pictures.is_empty() {
        keys.push("o:drawing".to_string());
    }
}

/// 一个元素自己占的锚点。
pub(super) fn anchors_of(element: &El) -> Vec<String> {
    let id = || element.attr("w:id").unwrap_or_default();
    let mut keys = Vec::new();
    match element.name.as_str() {
        "w:footnoteReference" => keys.push(format!("n:f:{}", id())),
        "w:endnoteReference" => keys.push(format!("n:e:{}", id())),
        "w:drawing" | "w:pict" => drawn(element, &mut keys),
        "w:object" => {
            let mut source = None;
            element.walk(&mut |one| {
                if one.name == "o:OLEObject" && source.is_none() {
                    source = one.attr("r:id");
                }
            });
            keys.push(format!("o:{}", source.unwrap_or("object")));
        }
        _ => {}
    }
    keys
}

/// 段落里直接放着的、占一个记号的元素。
pub(super) fn inline_anchor(element: &El) -> Option<&'static str> {
    match element.name.as_str() {
        "m:oMath" | "m:oMathPara" => Some("o:math"),
        "w:txbxContent" => Some("o:textbox"),
        _ => None,
    }
}

/// 模型里的锚点叫什么。批注、书签、域不算：它们跟着字走。
pub(super) fn model_key(anchor: &Anchor) -> Option<String> {
    Some(match anchor {
        Anchor::Note { part, id } => match part {
            Part::Endnote => format!("n:e:{id}"),
            _ => format!("n:f:{id}"),
        },
        Anchor::Image { source } => format!("i:{source}"),
        Anchor::Other { source } => format!("o:{source}"),
        _ => return None,
    })
}

/// 拆出来的全部片。只拆用得着的段。
#[derive(Default)]
pub(super) struct Leaves<'a> {
    pub toks: Vec<Tok>,
    pub leaves: Vec<Leaf<'a>>,
    pub runs: Vec<Run<'a>>,
    /// 第几个记号是注音这类外壳里面的字，最里面那个 run 是第几个。
    inner: HashMap<u32, u32>,
    pub wraps: Vec<Wrap<'a>>,
    /// 有头有尾的域：开头和收尾各是第几个记号。
    pub fields: Vec<(u32, u32)>,
    /// 原件的第几段占哪几个记号。
    pub paragraphs: HashMap<usize, Range<u32>>,
}

impl<'a> Leaves<'a> {
    /// 第几个记号的样子照哪个 run：套了几层的照最里面的。不在 run 里的没有。
    pub(super) fn run(&self, tok: u32) -> Option<u32> {
        let inner = self.inner.get(&tok).copied();
        inner.or_else(|| {
            let leaf = self.leaves.get(self.toks[tok as usize].leaf as usize)?;
            (leaf.run != NONE).then_some(leaf.run)
        })
    }

    /// 删掉这一片的是谁、什么时候，见 [`signed`]。没有删的没有。
    pub(super) fn deleter(&self, leaf: &Leaf<'_>) -> Option<Cut<'a>> {
        self.within(leaf, is_deletion).map(signed)
    }

    /// 这一片外面最近的一层这样的外壳。
    pub(super) fn within(&self, leaf: &Leaf<'_>, is: impl Fn(&str) -> bool) -> Option<&'a El> {
        let mut at = leaf.within;
        while at != NONE {
            let wrap = &self.wraps[at as usize];
            if is(&wrap.el.name) {
                return Some(wrap.el);
            }
            at = wrap.parent;
        }
        None
    }

    /// 第几个 run 写的格式。
    pub(super) fn look(&self, run: u32) -> Option<&'a El> {
        self.runs[run as usize].el.child("w:rPr")
    }
}

/// 读一段时手里拿着的。
pub(super) struct Reading<'a, 'b> {
    pub all: &'b mut Leaves<'a>,
    pub view: View,
    /// 批注的 `w:id` 是第几条。
    pub comments: &'b HashMap<&'b str, u32>,
    /// 下一个锚点是全书第几个。
    pub anchor: &'b mut u32,
    pub paragraph: u32,
    texts: HashMap<usize, (String, Revised)>,
    keys: Vec<String>,
    open_fields: Vec<u32>,
}

/// 现在走到哪里：外壳、有没有在修订里。
#[derive(Clone, Copy)]
struct Inside {
    wrap: u32,
    inserted: bool,
    deleted: bool,
}

pub(super) fn kept(view: View, inserted: bool, deleted: bool) -> bool {
    match view {
        View::Clean => !deleted,
        View::Original => !inserted,
    }
}

/// 一个字在稿件里写成什么。
fn plain(raw: char) -> char {
    match raw {
        '\t' | '\r' | '\n' => ' ',
        one => one,
    }
}

fn combining(one: char) -> bool {
    ('\u{300}'..='\u{36f}').contains(&one)
}

/// `w:t` 按字拆开，给出每个字和它在原文里的字节。`rest` 是导入读出来、还没有对上的字。
fn letters(raw: &str, rest: &mut Peekable<Chars<'_>>, mut out: impl FnMut(Option<char>, u32, u32)) {
    let mut all = raw.char_indices().peekable();
    while let Some((from, one)) = all.next() {
        let mut to = from + one.len_utf8();
        let mut read = rest.next_if_eq(&plain(one));
        // 拆开写的字母导入时合上了：几个原字对一个字。合不上的符号还是一个对一个，留给后面。
        if read.is_none() && all.peek().is_some_and(|next| combining(next.1)) {
            read = rest.next();
            let marks: Vec<_> = all.clone().take_while(|next| combining(next.1)).collect();
            // 合总是从头一个符号起，所以合不上的是最后几个，读出来的紧跟在这个字母后面。
            let alone = (1..marks.len()).rev().find(|&alone| {
                let left = &marks[marks.len() - alone..];
                rest.clone().take(alone).eq(left.iter().map(|one| one.1))
            });
            for _ in alone.unwrap_or(0)..marks.len() {
                if let Some((at, mark)) = all.next() {
                    to = at + mark.len_utf8();
                }
            }
        }
        out(read, from as u32, to as u32);
    }
}

enum Word<'a> {
    /// 字，和最里面的那个 run。
    Letters(&'a str, Option<&'a El>),
    Anchor(String),
    /// 一个元素对一个字，是哪个字不管。
    Single,
}

/// 一个元素里面的字和锚点，按先后。
fn nested<'a>(element: &'a El, run: Option<&'a El>, out: &mut Vec<Word<'a>>) {
    match element.name.as_str() {
        "w:t" | "w:delText" => out.push(Word::Letters(&element.text, run)),
        "mc:AlternateContent" => {
            if let Some(one) = branch(element) {
                nested(one, run, out);
            }
        }
        "w:r" => {
            for one in &element.kids {
                nested(one, Some(element), out);
            }
        }
        _ => {
            let found = anchors_of(element);
            if found.is_empty() {
                for one in &element.kids {
                    nested(one, run, out);
                }
            } else {
                out.extend(found.into_iter().map(Word::Anchor));
            }
        }
    }
}

impl<'a, 'b> Reading<'a, 'b> {
    pub(super) fn new(
        all: &'b mut Leaves<'a>,
        view: View,
        comments: &'b HashMap<&'b str, u32>,
        anchor: &'b mut u32,
    ) -> Self {
        Self {
            all,
            view,
            comments,
            anchor,
            paragraph: 0,
            texts: HashMap::new(),
            keys: Vec::new(),
            open_fields: Vec::new(),
        }
    }

    /// 读一段，和导入读出来的逐字对一遍。`outer` 是段落外面套着的修订。
    pub(super) fn read(
        &mut self,
        at: usize,
        element: &'a El,
        model: &Paragraph,
        outer: (bool, bool),
        end: End,
    ) -> Result<(), Failed> {
        self.paragraph = at as u32;
        self.texts.clear();
        self.keys.clear();
        self.open_fields.clear();
        let mut expected = String::new();
        let mut veils: Vec<Veil> = Vec::new();
        let mut anchors = Vec::new();
        for inline in &model.content {
            match inline {
                Inline::Text(run) => {
                    let known = self.texts.entry(run.bytes.start).or_default();
                    known.0.push_str(&run.text);
                    known.1 = run.revised;
                    if kept(
                        self.view,
                        run.revised.inserted.is_some(),
                        run.revised.deleted.is_some(),
                    ) {
                        expected.push_str(&run.text);
                        let one = run.hidden.and_then(veil);
                        veils.extend(run.text.chars().map(|_| one));
                    }
                }
                Inline::Anchor(anchor) => anchors.extend(model_key(anchor)),
            }
        }
        let first = self.all.toks.len();
        let inside = Inside {
            wrap: NONE,
            inserted: outer.0,
            deleted: outer.1,
        };
        self.walk(element, element.open_end, inside);
        let found = self.all.toks[first..]
            .iter()
            .filter_map(|tok| match tok.kind {
                Kind::Char(one) => Some(one),
                _ => None,
            });
        if !found.eq(expected.chars()) || self.keys != anchors {
            return Err(Failed::broken(format!(
                "原件第 {} 段的字和图读得和导入时不一样",
                model.number + 1
            )));
        }
        let words = self.all.toks[first..].iter_mut();
        let words = words.filter(|tok| matches!(tok.kind, Kind::Char(_)));
        for (tok, veil) in words.zip(veils) {
            tok.veil = veil;
        }
        self.all.toks.push(Tok {
            kind: Kind::End(end),
            leaf: NONE,
            from: 0,
            to: 0,
            paragraph: self.paragraph,
            veil: None,
        });
        let range = first as u32..self.all.toks.len() as u32;
        self.all.paragraphs.insert(at, range);
        Ok(())
    }

    fn next(&self) -> u32 {
        self.all.toks.len() as u32
    }

    /// 记一片。它的记号由 `toks` 往里放。
    fn leaf(
        &mut self,
        el: &'a El,
        run: u32,
        inside: Inside,
        role: Role,
        toks: impl FnOnce(&mut Self, u32),
    ) {
        let nth = self.all.leaves.len() as u32;
        let first = self.next();
        self.all.leaves.push(Leaf {
            el,
            run,
            within: inside.wrap,
            role,
            text: false,
            inserted: inside.inserted,
            deleted: inside.deleted,
            revised: Revised::default(),
            toks: first..first,
        });
        toks(self, nth);
        if self.next() == first {
            self.push(Kind::Hidden, nth, 0, 0);
        }
        self.all.leaves[nth as usize].toks.end = self.next();
    }

    fn push(&mut self, kind: Kind, leaf: u32, from: u32, to: u32) {
        self.all.toks.push(Tok {
            kind,
            leaf,
            from,
            to,
            paragraph: self.paragraph,
            veil: None,
        });
    }

    fn anchor(&mut self, key: String, leaf: u32) {
        self.keys.push(key);
        self.push(Kind::Anchor(*self.anchor), leaf, 0, 0);
        *self.anchor += 1;
    }

    fn hidden(&mut self, el: &'a El, inside: Inside) {
        let comment = || {
            let id = el.attr("w:id").unwrap_or_default();
            self.comments.get(id).copied()
        };
        let role = match el.name.as_str() {
            "w:commentRangeStart" => comment().map_or(Role::Trivial, Role::CommentStart),
            "w:commentRangeEnd" => comment().map_or(Role::Trivial, Role::CommentEnd),
            "w:bookmarkStart" | "w:permStart" | "w:moveFromRangeStart" | "w:moveToRangeStart" => {
                Role::RangeStart
            }
            "w:bookmarkEnd" | "w:permEnd" | "w:moveFromRangeEnd" | "w:moveToRangeEnd" => {
                Role::RangeEnd
            }
            "w:proofErr" => Role::Trivial,
            _ => Role::Plain,
        };
        self.leaf(el, NONE, inside, role, |_, _| ());
    }

    fn walk(&mut self, element: &'a El, from: usize, inside: Inside) {
        for one in element.kids.iter().filter(|one| one.start >= from) {
            match one.name.as_str() {
                "w:pPr" => {}
                "w:r" => self.run(one, inside),
                "mc:AlternateContent" => match branch(one) {
                    Some(inner) => {
                        let open = one.start..inner.open_end;
                        let close = inner.close_start..one.end;
                        self.wrapped(one, inner, open, close, Shell::Once, inside);
                    }
                    None => self.hidden(one, inside),
                },
                "w:sdt" => match one.child("w:sdtContent") {
                    Some(inner) if !inner.empty() => {
                        let open = one.start..inner.open_end;
                        let close = inner.close_start..one.end;
                        self.wrapped(one, inner, open, close, Shell::Control, inside);
                    }
                    _ => self.hidden(one, inside),
                },
                "w:fldSimple" if self.texts.contains_key(&one.start) => {
                    // 域指令里画出来的字：整个元素是一片。
                    let (text, revised) = self.texts.remove(&one.start).unwrap_or_default();
                    let counted = kept(self.view, inside.inserted, inside.deleted);
                    self.leaf(one, NONE, inside, Role::Plain, |this, leaf| match counted {
                        true => text
                            .chars()
                            .for_each(|one| this.push(Kind::Char(one), leaf, 0, 0)),
                        false => this.push(Kind::Unread, leaf, 0, 0),
                    });
                    if let Some(leaf) = self.all.leaves.last_mut() {
                        leaf.revised = revised;
                    }
                }
                name => {
                    if let Some(key) = inline_anchor(one) {
                        self.leaf(one, NONE, inside, Role::Plain, |this, leaf| {
                            this.anchor(key.to_string(), leaf);
                        });
                        continue;
                    }
                    if one.kids.is_empty() {
                        self.hidden(one, inside);
                        continue;
                    }
                    let kind = match name {
                        "w:fldSimple" => Shell::Once,
                        name if is_insertion(name) => Shell::Revision { insertion: true },
                        name if is_deletion(name) => Shell::Revision { insertion: false },
                        _ => Shell::Plain,
                    };
                    // 打头的属性跟着开始标签走。
                    let properties = one
                        .kids
                        .iter()
                        .take_while(|kid| kid.name.ends_with("Pr"))
                        .last();
                    let open = one.start..properties.map_or(one.open_end, |kid| kid.end);
                    let close = one.close_start..one.end;
                    self.wrapped(one, one, open, close, kind, inside);
                }
            }
        }
    }

    fn wrapped(
        &mut self,
        el: &'a El,
        inner: &'a El,
        open: Range<usize>,
        close: Range<usize>,
        kind: Shell,
        inside: Inside,
    ) {
        let nth = self.all.wraps.len();
        let first = self.next();
        self.all.wraps.push(Wrap {
            el,
            parent: inside.wrap,
            open: open.clone(),
            close,
            kind,
        });
        let within = Inside {
            wrap: nth as u32,
            inserted: inside.inserted || kind == Shell::Revision { insertion: true },
            deleted: inside.deleted || kind == Shell::Revision { insertion: false },
        };
        // 属性已经算在开头里了。
        self.walk(inner, open.end, within);
        // 里面什么也没有的，整个当一片。
        if self.next() == first {
            self.all.wraps.truncate(nth);
            self.hidden(el, inside);
        }
    }

    /// 套在别的 run 里面的一个 run，记下来是第几个。
    fn inner(&mut self, el: &'a El) -> u32 {
        self.all.runs.push(Run {
            el,
            toks: 0..0,
            paragraph: self.paragraph,
        });
        self.all.runs.len() as u32 - 1
    }

    fn run(&mut self, element: &'a El, inside: Inside) {
        let nth = self.all.runs.len() as u32;
        let first = self.next();
        self.all.runs.push(Run {
            el: element,
            toks: first..first,
            paragraph: self.paragraph,
        });
        let leaves = self.all.leaves.len();
        let known = self.texts.remove(&element.start);
        let revised = known.as_ref().map_or_else(Revised::default, |one| one.1);
        let counted = kept(self.view, inside.inserted, inside.deleted);
        let text = known.map(|one| one.0);
        let mut rest = text.as_deref().unwrap_or_default().chars().peekable();
        for one in &element.kids {
            // 一个元素对一个字。
            let single = |this: &mut Self, read: char, rest: &mut Peekable<Chars<'_>>| {
                let found = rest.next_if_eq(&read).is_some();
                this.leaf(one, nth, inside, Role::Plain, |this, leaf| {
                    if found {
                        let kind = if counted {
                            Kind::Char(read)
                        } else {
                            Kind::Unread
                        };
                        this.push(kind, leaf, 0, 0);
                    }
                });
            };
            match one.name.as_str() {
                "w:rPr" => {}
                "w:t" | "w:delText" => {
                    if one.text.is_empty() {
                        continue;
                    }
                    let seen = text.is_some();
                    self.leaf(one, nth, inside, Role::Plain, |this, leaf| {
                        this.all.leaves[leaf as usize].text = true;
                        let whole = one.text.len() as u32;
                        match (seen, counted) {
                            (false, _) => this.push(Kind::Hidden, leaf, 0, whole),
                            (true, false) => {
                                letters(&one.text, &mut rest, |_, _, _| ());
                                this.push(Kind::Unread, leaf, 0, whole);
                            }
                            (true, true) => letters(&one.text, &mut rest, |read, from, to| {
                                this.push(read.map_or(Kind::Hidden, Kind::Char), leaf, from, to);
                            }),
                        }
                    });
                }
                "w:tab" | "w:ptab" => single(self, ' ', &mut rest),
                "w:br" if matches!(one.attr("w:type"), Some("page" | "column")) => {
                    self.leaf(one, nth, inside, Role::Plain, |_, _| ());
                }
                "w:br" | "w:cr" => single(self, '\n', &mut rest),
                "w:noBreakHyphen" => single(self, '\u{2011}', &mut rest),
                "w:softHyphen" => single(self, '\u{ad}', &mut rest),
                "w:sym" => {
                    let symbol = one
                        .attr("w:char")
                        .and_then(|code| u32::from_str_radix(code, 16).ok())
                        .and_then(char::from_u32)
                        .unwrap_or('\u{fffd}');
                    single(self, symbol, &mut rest);
                }
                "w:fldChar" => {
                    let role = match one.attr("w:fldCharType") {
                        Some("end") => Role::FieldEnds,
                        _ => Role::FieldOpens,
                    };
                    let ends = role == Role::FieldEnds;
                    let begins = one.attr("w:fldCharType") == Some("begin");
                    let here = self.next();
                    if begins {
                        self.open_fields.push(here);
                    }
                    // 指令里画出来的字挂在收尾上：后面的元素对不上的那些。
                    let mut drawn = Vec::new();
                    if ends {
                        let left: Vec<char> = rest.clone().collect();
                        let ahead = ahead(element, one, &left);
                        drawn.extend(rest.by_ref().take(left.len() - ahead));
                    }
                    self.leaf(one, nth, inside, role, |this, leaf| match counted {
                        true => drawn
                            .iter()
                            .for_each(|&one| this.push(Kind::Char(one), leaf, 0, 0)),
                        false if !drawn.is_empty() => this.push(Kind::Unread, leaf, 0, 0),
                        false => {}
                    });
                    if ends && let Some(begin) = self.open_fields.pop() {
                        self.all.fields.push((begin, self.next()));
                    }
                }
                "w:instrText" | "w:delInstrText" => {
                    self.leaf(one, nth, inside, Role::FieldOpens, |_, _| ());
                }
                "w:commentReference" => {
                    let id = one.attr("w:id").unwrap_or_default();
                    let role = self.comments.get(id).copied();
                    let role = role.map_or(Role::Trivial, Role::CommentMark);
                    self.leaf(one, nth, inside, role, |_, _| ());
                }
                // 注音、兼容写法和认不出的外壳：里面的字和图算整个元素的，不能从中间拆。
                name => {
                    let mut words = Vec::new();
                    match name {
                        "w:ruby" => {
                            if let Some(base) = one.child("w:rubyBase") {
                                nested(base, None, &mut words);
                            }
                        }
                        _ => nested(one, None, &mut words),
                    }
                    self.leaf(one, nth, inside, Role::Plain, |this, leaf| {
                        let mut unread = false;
                        // 最里面的那个 run，和它是第几个。
                        let mut last: Option<(&El, u32)> = None;
                        for word in words {
                            match word {
                                Word::Anchor(key) => this.anchor(key, leaf),
                                Word::Single => {}
                                Word::Letters(raw, inner) => {
                                    let same = |one: &(&El, u32)| {
                                        inner.is_some_and(|inner| std::ptr::eq(one.0, inner))
                                    };
                                    if !last.as_ref().is_some_and(same) {
                                        last = inner.map(|el| (el, this.inner(el)));
                                    }
                                    letters(raw, &mut rest, |read, _, _| match read {
                                        Some(one) if counted => {
                                            if let Some((_, run)) = last {
                                                this.all.inner.insert(this.next(), run);
                                            }
                                            this.push(Kind::Char(one), leaf, 0, 0);
                                        }
                                        Some(_) => unread = true,
                                        None => {}
                                    })
                                }
                            }
                        }
                        if unread {
                            this.push(Kind::Unread, leaf, 0, 0);
                        }
                    });
                }
            }
        }
        for leaf in &mut self.all.leaves[leaves..] {
            leaf.revised = revised;
        }
        self.all.runs[nth as usize].toks.end = self.next();
    }
}

/// 同一个 run 里，这个元素后面还有几个看得见的字。`left` 是还没有对上的，它们在最后。
fn ahead(run: &El, from: &El, left: &[char]) -> usize {
    let mut words = Vec::new();
    for one in run.kids.iter().filter(|one| one.start > from.start) {
        let single = match one.name.as_str() {
            "w:rPr" => false,
            "w:tab" | "w:ptab" | "w:cr" | "w:noBreakHyphen" | "w:softHyphen" | "w:sym" => true,
            "w:br" => !matches!(one.attr("w:type"), Some("page" | "column")),
            "w:ruby" => {
                if let Some(base) = one.child("w:rubyBase") {
                    nested(base, None, &mut words);
                }
                false
            }
            _ => {
                nested(one, None, &mut words);
                false
            }
        };
        if single {
            words.push(Word::Single);
        }
    }
    let count = |every: bool| {
        let each = words.iter().map(|one| match one {
            Word::Single => 1,
            Word::Letters(raw, _) => raw.chars().filter(|one| every || !combining(*one)).count(),
            Word::Anchor(_) => 0,
        });
        each.sum::<usize>().min(left.len())
    };
    // 拆开写的字母合上了几个，数是数不出来的：从多到少试，正好对完的那个才是。
    let fits = |count: &usize| {
        let text: String = left[left.len() - count..].iter().collect();
        let mut rest = text.chars().peekable();
        for one in &words {
            match one {
                Word::Single => _ = rest.next(),
                Word::Letters(raw, _) => letters(raw, &mut rest, |_, _, _| ()),
                Word::Anchor(_) => {}
            }
        }
        rest.next().is_none()
    };
    let least = count(false);
    (least..=count(true)).rev().find(fits).unwrap_or(least)
}
