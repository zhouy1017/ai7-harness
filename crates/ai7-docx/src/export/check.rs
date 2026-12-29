//! 交出去以前自己读一遍：全部接受、全部拒绝各读出什么，注号、图片和批注落在哪里。
//!
//! 该是什么直接从交进来的稿件和标记算，不看改写时排的先后；写出来的重新解析一遍，
//! 字再和导入的读法逐字对过。

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    ops::Range,
    rc::Rc,
};

use ai7_protocol::ops::import::HiddenWhy;
use ai7_text::{diff, fingerprint, utf16_len};

use super::{
    BlockedWhy, Failed,
    compose::{Book, rank},
    flatten::is_run,
    leaves::{
        Cut, End, Kind, Leaf, Leaves, NONE, Reading, Role, comment_mark, is_deletion, is_insertion,
        kept, mark_deleter, model_key,
    },
    marks::{Marks, Placed},
    plan::characters,
    seen::{Backdrop, Look, Seen, Setting, Stress},
    veil::{Veil, alike},
    xml::El,
};
use crate::model::{Anchor, Document, Inline, View};

/// 一条批注的起、止、引用：在第几个字以前，排在第几。
#[derive(Default, Clone, Copy)]
struct Spot {
    count: u32,
    at: usize,
    turn: usize,
}

/// 一段，`from` 是从第几个字起。
struct Line {
    from: usize,
    part: u8,
    level: u32,
    /// 作者插的段落标记没了，这一段并进了后面的空段：Word 用空段的层级，字原来是这一级。
    before: Option<u32>,
    column: Option<u32>,
    /// 它最后的那个原件段落。从现稿算的没有。
    last: usize,
}

/// 一个占着位置、不能编辑的东西。
#[derive(Clone)]
struct Fixed {
    at: usize,
    key: String,
    /// 公式、图形里面的字的指纹。里面带着修订的没有。
    print: Option<u128>,
}

/// 一条批注套在文本框这类拆不开的元素里面的记号。
#[derive(Default)]
struct Boxed {
    /// 起、止、引用照先后各是一个字。兼容写法的两份连着。
    shape: String,
    /// 在几个元素里。
    count: usize,
    /// 这个元素占不占锚点：占的，它在不在书稿里看得出来。
    anchored: bool,
    print: Option<u128>,
}

impl Boxed {
    /// 每一份里都是一套：起、止、引用，或者只有引用。
    fn whole(&self) -> bool {
        let left = self.shape.replace("起止引", "").replace('引', "");
        left.is_empty() && !self.shape.is_empty()
    }
}

/// 段落标记没了的一段里的一个字，并到后面的一段去是什么样子。
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Later {
    /// 第几个字。
    at: usize,
    veil: Veil,
    stress: Stress,
    /// 两处都当藏着，其实说不准：表格只在几行几列里藏字，两段的段落样式又不一样，字上也没有写明。
    unsure: bool,
    /// 是原件哪一段的，并到哪一段去。
    paragraph: usize,
    into: usize,
}

/// 段落标记没了的一段里，另外删掉的一个字：退回它、再接受段落标记那一处，原来藏着的会露出来。
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Loose {
    /// 在第几个字以前，是第几个这样删掉的字。
    at: usize,
    nth: usize,
    paragraph: usize,
    into: usize,
    /// 一定会露，不是算不准。
    sure: bool,
}

/// 移走的一个字：退回移动，放回来的是移到那边的那一份，格式也照那边。原来藏着的，放回来以后会露出来。
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Shift {
    /// 在第几个字以前，是第几个移走的字。
    at: usize,
    nth: usize,
    pub paragraph: usize,
    /// 在哪一段里露：自己那一段，或者段落标记删掉以后并到的那一段。
    into: usize,
    /// 两头的字对得上，一定会露。
    sure: bool,
}

/// 移动的一头的一个字：第几段、在第几个字以前、是哪个字、格式。
struct Sent<'a> {
    paragraph: usize,
    at: usize,
    letter: char,
    look: Option<&'a El>,
    /// 和后面的段落标记是一起移走的。
    along: bool,
}

/// 移走的字和移来的字，各按范围的名字放在一起。
type Ends<'a> = [BTreeMap<Option<&'a str>, Vec<Sent<'a>>>; 2];

/// 一段并到后面去，几个字变了样。
pub(super) struct Turn {
    /// 原件的哪一段。
    pub paragraph: usize,
    /// 几个藏着的会露出来，几个看得见的会藏起来，几个藏着的换一种藏法，几个粗斜体会变，几个说不定会露。
    pub counts: [usize; 5],
    /// 另外删掉的字，单独退回来会露的有几个，说不定会露的有几个。
    pub loose: [usize; 2],
    /// 移走的字，退回来就会露的、说不定会露的；退回来以后再接受段落标记那一处才这样的，也是两样。
    pub back: [usize; 2],
    pub shift: [usize; 2],
    /// 后面看得见的头几个字。
    pub after: String,
}

/// 现稿的字各是原件的哪一个。
pub(super) struct Origins<'s> {
    /// 原件照稿件的那种读法。
    pub stream: &'s Stream,
    /// 现稿每一段的每一个字，是 `stream` 里的第几个。新写的没有。
    pub letters: Vec<Vec<Option<usize>>>,
    /// 那个字是不是原来那一个，还在原处：不是搬来的，也没有要换掉。
    pub stays: Vec<Vec<bool>>,
    /// 第几条建议换上的每一个字，也这样记。
    pub added: HashMap<u32, Vec<Option<usize>>>,
}

impl Origins<'_> {
    /// 稿件里的一段头一个字，是 `stream` 里的第几个。
    pub(super) fn home(&self, book: &Book<'_>, laid: usize) -> usize {
        let unit = &book.units[book.unit_of[laid]];
        let start = book.base.paragraphs[laid].place.starts_at;
        self.stream
            .after(self.stream.begins[unit.paragraphs.start], start)
    }
}

/// 照一种读法读出来的整份稿件。没有字也没有图和注号的段不算。
#[derive(Default)]
pub(super) struct Stream {
    /// 各段连着，段末是 `\0`。
    text: Vec<char>,
    /// 每个字藏不藏。
    veils: Vec<Veil>,
    /// 每个字粗不粗、斜不斜。
    stress: Vec<Stress>,
    /// 段落标记没了的几段里的字，并到后面的各段去又是什么样。连着几个标记都没了的，只接受前面几处
    /// 也能并过去：中间的每一段都算，样子一样的只记头一段。
    pub(super) later: Vec<Later>,
    pub(super) loose: Vec<Loose>,
    /// 退回移动会露出来的字。
    pub(super) shifts: Vec<Shift>,
    /// 原来藏着的字从哪一段移到哪一段，到了那边还藏着，字上却没有直接写明：搬动原处，放回来就可能露。
    pub(super) sent: BTreeSet<(usize, usize)>,
    /// 每个字是不是在带隐藏的表格里藏着、字上却没有写明。
    bare: Vec<bool>,
    /// 原件每一段里的字，藏不藏还看什么。
    settings: Vec<Setting>,
    /// 原件的每一段从第几个字起。
    pub(super) begins: Vec<usize>,
    lines: Vec<Line>,
    fixed: Vec<Fixed>,
    comments: HashMap<String, [Spot; 3]>,
    /// 文本框、图形里面的批注。段落里看不见它们。
    boxed: HashMap<String, Boxed>,
    /// 每一个注号和图，不管这种读法里还在不在：作者插的、作者删的，和它的指纹。
    pub(super) all: Vec<(bool, bool, Option<u128>)>,
    /// 每一个注号和图在哪个元素里，用那个元素里的头一个记。文本框和图可以在同一个图形里。
    pub(super) shapes: Vec<u32>,
    /// 每一个注号和图连着里面的字是什么样子：一样的两个，互相换了也看不出来。
    pub(super) looks: Vec<u128>,
}

/// 公式和图形里面写了什么：长得一样的两个，靠它分开。
fn print(element: &El) -> Option<u128> {
    let mut revised = false;
    let mut words = String::new();
    element.walk(&mut |one| {
        revised |= is_insertion(&one.name) || is_deletion(&one.name);
        if matches!(one.name.as_str(), "m:t" | "w:t") {
            words.push_str(&one.text);
            words.push('\n');
        }
    });
    (!revised).then(|| fingerprint(&words))
}

/// 一个注号、图、公式连着它的样子写了什么，编号不算。同一张图，大小、裁剪不同的是两样东西。
fn look(element: &El) -> u128 {
    // 这些每个都不同，不管样子。批注、书签的号要算：指着的是两样东西。
    const IDS: [&str; 6] = [
        "paraId",
        "textId",
        "anchorId",
        "editId",
        "relativeHeight",
        "gfxdata",
    ];
    fn local(name: &str) -> &str {
        name.rsplit(':').next().unwrap_or(name)
    }
    fn write(element: &El, out: &mut String) {
        let kind = local(&element.name);
        let numbered = matches!(kind, "docPr" | "cNvPr") || element.name.starts_with("v:");
        out.push('<');
        out.push_str(&element.name);
        for (name, value) in &element.attrs {
            let short = local(name);
            let revision = kind == "ins" || kind == "del" || kind.ends_with("Change");
            let skipped = match short {
                "id" | "name" => numbered && !name.starts_with("r:") || revision,
                "spid" | "ObjectID" | "ShapeID" => true,
                _ => short.starts_with("rsid") || IDS.contains(&short),
            };
            if !skipped {
                out.push_str(&format!(" {name}={}:{value}", value.len()));
            }
        }
        out.push_str(&format!(">{}:{}", element.text.len(), element.text));
        for one in &element.kids {
            write(one, out);
        }
        out.push('/');
    }
    let mut out = String::new();
    write(element, &mut out);
    fingerprint(&out)
}

/// 删掉的一片里有哪几个字，各照哪个 run 的格式。注音的上一行、文本框里的不算。
fn letters<'a>(element: &'a El, look: Option<&'a El>, out: &mut Vec<(char, Option<&'a El>)>) {
    match element.name.as_str() {
        "w:t" | "w:delText" => out.extend(element.text.chars().map(|one| (one, look))),
        "w:tab" => out.push((' ', look)),
        "w:rPr" | "w:rt" | "w:txbxContent" | "mc:Fallback" | "w:instrText" | "w:delInstrText" => {}
        "w:r" => {
            let look = element.child("w:rPr");
            element.kids.iter().for_each(|one| letters(one, look, out));
        }
        _ => element.kids.iter().for_each(|one| letters(one, look, out)),
    }
}

/// 这一段里，从第几片起是和段落标记同一个人连着一起删的：Word 当一处修订，不会只退回一半。
fn along(leaves: &Leaves<'_>, who: Cut<'_>) -> usize {
    let same = |leaf: &&Leaf<'_>| {
        let toks = &leaves.toks[leaf.toks.start as usize..leaf.toks.end as usize];
        leaves.deleter(leaf) == Some(who) || toks.iter().all(|tok| tok.kind == Kind::Hidden)
    };
    leaves.leaves.len() - leaves.leaves.iter().rev().take_while(same).count()
}

pub(super) type Elements<'a> = [(&'a El, (bool, bool))];

impl Stream {
    /// `breaks`：作者插的段落标记里，哪几个照样算断开。`seen`：字是什么样子照它算，并段以后的也看一遍。
    /// `read`：藏不藏照导入读出来的，不照它。
    pub(super) fn read(
        document: &Document,
        elements: &Elements<'_>,
        view: View,
        breaks: &dyn Fn(usize) -> bool,
        (seen, read): (&Seen<'_>, bool),
    ) -> Result<Self, Failed> {
        let comments: HashMap<&str, u32> = document
            .comments
            .iter()
            .enumerate()
            .map(|(at, one)| (&*one.id, at as u32))
            .collect();
        let mut out = Self::default();
        let mut turn = 0;
        let mut open: Option<usize> = None;
        let (mut fixed, mut before) = (0, None);
        // 正在排的这一段里，前面几个原件段落的字：第几个、格式、是哪一段的；和它们各是什么样的段，
        // 每一样最后一次是在哪一段。
        let mut waiting: Vec<(usize, Option<&El>, usize)> = Vec::new();
        // 另外删掉的、原来藏着的字：在第几个字以前、是哪个字、格式、是哪一段的。
        let mut cut: Vec<(usize, char, Option<&El>, usize)> = Vec::new();
        let mut cuts = 0;
        let mut ends: Ends<'_> = Default::default();
        let mut backs: Vec<(Backdrop, usize)> = Vec::new();
        for (at, paragraph) in document.paragraphs.iter().enumerate() {
            let same = |before: usize| {
                let before = &document.paragraphs[before];
                (before.part, &before.note, before.cell)
                    == (paragraph.part, &paragraph.note, paragraph.cell)
            };
            if let Some(before) = open.take_if(|before| !same(*before)) {
                out.end(document, before, fixed, None);
            }
            if open.is_none() {
                (fixed, before) = (out.fixed.len(), None);
                waiting.clear();
                cuts += cut.len();
                cut.clear();
                backs.clear();
            }
            out.begins.push(out.text.len());
            let size = (out.text.len(), out.fixed.len());
            let mut keys = paragraph.content.iter().filter_map(|one| match one {
                Inline::Anchor(anchor) => model_key(anchor),
                Inline::Text(_) => None,
            });
            let mut leaves = Leaves::default();
            let (element, outer) = elements[at];
            Reading::new(&mut leaves, view, &comments, &mut 0).read(
                at,
                element,
                paragraph,
                outer,
                End::Real,
            )?;
            let back = seen.paragraph(element);
            out.settings.push(back.setting());
            // 前面有过一样的段的，那以前的字已经看过了。
            let known = backs.iter_mut().find(|one| one.0 == back);
            let since = known.as_ref().map_or(0, |one| one.1 + 1);
            let from = waiting.partition_point(|one| one.2 < since);
            let parts = |from: usize| back.setting().parts(&out.settings[from]);
            out.later.extend(waiting[from..].iter().map(|one| {
                let Look { veil, stress, bare } = seen.word(&back, one.1);
                Later {
                    at: one.0,
                    veil,
                    stress,
                    unsure: bare && parts(one.2),
                    paragraph: one.2,
                    into: at,
                }
            }));
            let from = cut.partition_point(|one| one.3 < since);
            for (nth, &(place, letter, look, paragraph)) in (cuts + from..).zip(&cut[from..]) {
                let now = seen.word(&back, look);
                let sure = alike(letter, now.veil, None);
                if sure || now.bare && parts(paragraph) {
                    out.loose.push(Loose {
                        at: place,
                        nth,
                        paragraph,
                        into: at,
                        sure,
                    });
                }
            }
            // 同一截里的字，样子算一遍就够。
            let mut last: Option<(Option<u32>, Look)> = None;
            let mut shape = (u32::MAX, 0);
            for (nth, tok) in (0..).zip(&leaves.toks) {
                let Some(leaf) = leaves.leaves.get(tok.leaf as usize) else {
                    continue;
                };
                match tok.kind {
                    Kind::Char(one) => {
                        // 套了几层的，照最里面的那个 run。
                        let run = leaves.run(nth);
                        let look = run.and_then(|run| leaves.look(run));
                        if run.is_some() {
                            waiting.push((out.text.len(), look, at));
                        }
                        let mine = match last.filter(|last| last.0 == run) {
                            Some(last) => last.1,
                            None => seen.word(&back, look),
                        };
                        last = Some((run, mine));
                        let read = read || run.is_none();
                        out.letter(one, if read { tok.veil } else { mine.veil }, mine.stress);
                        out.bare.resize(out.text.len(), false);
                        out.bare[out.text.len() - 1] = mine.bare && run.is_some();
                    }
                    Kind::Anchor(_) => {
                        let key = keys.next().unwrap_or_default();
                        let print = key.starts_with("o:").then(|| print(leaf.el));
                        let print = print.unwrap_or_default();
                        if shape.0 != tok.leaf {
                            shape = (tok.leaf, out.all.len() as u32);
                        }
                        out.shapes.push(shape.1);
                        // 作者插的、删的，和别的不是一回事。
                        let revised = u128::from(leaf.inserted) | u128::from(leaf.deleted) << 1;
                        out.looks.push(look(leaf.el) ^ revised);
                        out.all.push((leaf.inserted, leaf.deleted, print));
                        if kept(view, leaf.inserted, leaf.deleted) {
                            let at = out.text.len();
                            out.fixed.push(Fixed { at, key, print });
                        }
                    }
                    _ => {}
                }
                let (kind, comment) = match leaf.role {
                    Role::CommentStart(one) => (0, one),
                    Role::CommentEnd(one) => (1, one),
                    Role::CommentMark(one) => (2, one),
                    _ => continue,
                };
                let id = document.comments[comment as usize].id.clone();
                let spot = &mut out.comments.entry(id).or_default()[kind];
                turn += 1;
                (spot.count, spot.at, spot.turn) = (spot.count + 1, out.text.len(), turn);
            }
            if !comments.is_empty() {
                for leaf in &leaves.leaves {
                    let toks = &leaves.toks[leaf.toks.start as usize..leaf.toks.end as usize];
                    let anchored = toks.iter().any(|tok| matches!(tok.kind, Kind::Anchor(_)));
                    out.inside(leaf.el, anchored);
                }
            }
            let who = mark_deleter(element);
            let along = who.map_or(leaves.leaves.len(), |who| along(&leaves, who));
            if view == View::Clean {
                for (nth, leaf) in leaves.leaves.iter().enumerate() {
                    for (end, tag) in ends.iter_mut().zip(["w:moveFrom", "w:moveTo"]) {
                        let Some(moved) = leaves.within(leaf, |name| name == tag) else {
                            continue;
                        };
                        let mut mine = Vec::new();
                        if leaf.run != NONE {
                            letters(leaf.el, leaves.look(leaf.run), &mut mine);
                        }
                        let place = out.text.len();
                        let end = end.entry(seen.moved(moved)).or_default();
                        end.extend(mine.into_iter().map(|(letter, look)| Sent {
                            paragraph: at,
                            at: place,
                            letter,
                            look,
                            along: nth >= along,
                        }));
                    }
                }
            }
            if who.is_some() && view == View::Clean {
                for leaf in leaves.leaves[..along].iter().filter(|leaf| leaf.deleted) {
                    // 移走的另看：退回来的不是这一份。
                    if leaf.run == NONE || leaves.deleter(leaf).is_some_and(|one| one.0) {
                        continue;
                    }
                    let mut mine = Vec::new();
                    letters(leaf.el, leaves.look(leaf.run), &mut mine);
                    let place = out.text.len();
                    let mine = mine.into_iter().map(|one| (place, one.0, one.1, at));
                    // 本来就看得见的，露不露没有分别。
                    cut.extend(
                        mine.filter(|one| !alike(one.1, seen.word(&back, one.2).veil, None)),
                    );
                }
            }
            match known {
                Some(known) => known.1 = at,
                None => backs.push((back, at)),
            }
            let mark = paragraph.mark;
            if (out.text.len(), out.fixed.len()) != size {
                let inserted = view == View::Original && mark.inserted.is_some();
                before = inserted.then_some(paragraph.level);
            }
            match kept(view, mark.inserted.is_some(), mark.deleted.is_some()) || breaks(at) {
                true => {
                    out.end(document, at, fixed, before);
                    open = None;
                }
                false => open = Some(at),
            }
        }
        if let Some(at) = open {
            out.end(document, at, fixed, before);
        }
        if !ends[0].is_empty() {
            out.shift(document, elements, seen, &ends);
        }
        Ok(out)
    }

    /// 移走的字退回来是什么样子。两头的字一样的，一个对一个；对不上的、找不到另一头的，那边藏着的几个
    /// 和它自己都可能放回来，哪一个会露就算说不定。
    fn shift(
        &mut self,
        document: &Document,
        elements: &Elements<'_>,
        seen: &Seen<'_>,
        ends: &Ends<'_>,
    ) {
        let backs: Vec<Backdrop> = elements.iter().map(|one| seen.paragraph(one.0)).collect();
        // 每一段的段落标记没了，会并到哪几段去。一样的段只记一个。
        let all = &document.paragraphs;
        let mut after: Vec<Rc<Vec<usize>>> = vec![Rc::default(); all.len()];
        for at in (0..all.len().saturating_sub(1)).rev() {
            let (one, two) = (&all[at], &all[at + 1]);
            let same = (one.part, &one.note, one.cell) == (two.part, &two.note, two.cell);
            if one.mark.deleted.is_none() || !same {
                continue;
            }
            let mut mine = after[at + 1].clone();
            if !mine.iter().any(|&one| backs[one] == backs[at + 1]) {
                Rc::make_mut(&mut mine).push(at + 1);
            }
            after[at] = mine;
        }
        let veil = |one: &Sent<'_>, at: usize| seen.word(&backs[at], one.look);
        let hidden = |one: &Sent<'_>| !alike(one.letter, veil(one, one.paragraph).veil, None);
        let written = |one: &Sent<'_>| {
            let own = one.look.and_then(|one| one.child("w:vanish"));
            own.is_some() && veil(one, one.paragraph).veil == Some(HiddenWhy::Hidden)
        };
        // 放到第 `at` 段里：一定会露，还是说不准。
        let shows = |one: &Sent<'_>, at: usize| {
            let now = veil(one, at);
            let doubt = now.bare && backs[at].setting().parts(&backs[one.paragraph].setting());
            alike(one.letter, now.veil, None)
                .then_some(true)
                .or(doubt.then_some(false))
        };
        let mut nth = 0;
        for (name, from) in &ends[0] {
            let to = name.and_then(|name| ends[1].get(&Some(name)));
            let to = to.map_or(&[][..], |to| &to[..]);
            let paired = from.iter().map(|one| one.letter);
            let paired = paired.eq(to.iter().map(|one| one.letter));
            // 对不上的，那边藏着的每一种格式各看一个就够。
            let mut odd: Vec<&Sent<'_>> = Vec::new();
            for one in to.iter().filter(|_| !paired) {
                let key = |one: &Sent<'_>| (one.paragraph, one.look.map(|one| one.start));
                if odd.last().is_none_or(|last| key(last) != key(one)) && hidden(one) {
                    odd.push(one);
                }
            }
            for (at, one) in from.iter().enumerate() {
                nth += 1;
                if !hidden(one) {
                    continue;
                }
                let there = match paired {
                    true => &to[at],
                    false => one,
                };
                // 在那边本来就看得见的，不是退回来才露。
                if !hidden(there) {
                    continue;
                }
                let sent = odd.iter().copied().chain(paired.then_some(there));
                let sent = sent.filter(|two| !written(two));
                self.sent
                    .extend(sent.map(|two| (one.paragraph, two.paragraph)));
                let later = after[one.paragraph].iter().filter(|_| !one.along);
                let mut all = std::iter::once(&one.paragraph).chain(later);
                let found = all.find_map(|&at| {
                    let all = odd.iter().copied().chain([there]);
                    let all = all.filter_map(|one| shows(one, at));
                    // 连段落标记一起移走的，段落的样式多半也跟着回来，那边的没有量过。
                    all.max().map(|sure| (at, sure && paired && !one.along))
                });
                if let Some((into, sure)) = found {
                    self.shifts.push(Shift {
                        at: one.at,
                        nth,
                        paragraph: one.paragraph,
                        into,
                        sure,
                    });
                }
            }
        }
    }

    /// 原件的哪几段并到后面去会变样子，各有几个字。
    pub(super) fn turns(&self) -> Vec<Turn> {
        type Letters = BTreeMap<usize, [bool; 5]>;
        #[derive(Default)]
        struct Mine {
            letters: Letters,
            loose: HashMap<usize, bool>,
            back: [usize; 2],
            shift: [usize; 2],
        }
        let mut all: BTreeMap<usize, Mine> = BTreeMap::new();
        for one in &self.loose {
            let loose = &mut all.entry(one.paragraph).or_default().loose;
            *loose.entry(one.nth).or_default() |= one.sure;
        }
        for one in &self.shifts {
            let mine = all.entry(one.paragraph).or_default();
            let count = match one.into == one.paragraph {
                true => &mut mine.back,
                false => &mut mine.shift,
            };
            count[usize::from(!one.sure)] += 1;
        }
        for one in &self.later {
            let (letter, veil) = (self.text[one.at], self.veils[one.at]);
            let turned = !alike(letter, veil, one.veil);
            let (was, now) = (veil.is_none(), one.veil.is_none());
            // 空白粗不粗看不出来。
            let kept = letter.is_whitespace() || self.stress[one.at].kept(&one.stress);
            let mine = &mut all.entry(one.paragraph).or_default().letters;
            let mine = mine.entry(one.at).or_default();
            let other = turned && !was && !now;
            let new = [
                turned && now,
                turned && was,
                other,
                !kept,
                one.unsure && !was,
            ];
            new.iter().zip(mine).for_each(|(new, one)| *one |= new);
        }
        let all = all.into_iter().filter_map(|(paragraph, mine)| {
            let Mine {
                letters,
                loose,
                back,
                shift,
            } = mine;
            let count = |which: usize| letters.values().filter(|one| one[which]).count();
            let counts = [0, 1, 2, 3, 4].map(count);
            let loose =
                [true, false].map(|sure| loose.values().filter(|one| **one == sure).count());
            let end = self.begins.get(paragraph + 1).copied();
            let end = end.unwrap_or(self.text.len());
            let line = self.text[end..].iter().zip(&self.veils[end..]);
            let line = line.take_while(|one| *one.0 != '\0');
            let seen = line.filter(|one| one.1.is_none()).map(|one| one.0);
            let any = [loose, back, shift].concat().iter().any(|&one| one > 0);
            let any = any || counts.iter().any(|&one| one > 0);
            any.then(|| Turn {
                paragraph,
                counts,
                loose,
                back,
                shift,
                after: seen.take(12).collect(),
            })
        });
        all.collect()
    }

    /// 一个拆不开的元素里面有哪几条批注。
    fn inside(&mut self, element: &El, anchored: bool) {
        let mut found: Vec<(&str, char)> = Vec::new();
        for one in &element.kids {
            one.walk(&mut |one| {
                let kind = match one.name.as_str() {
                    "w:commentRangeStart" => '起',
                    "w:commentRangeEnd" => '止',
                    _ => '引',
                };
                if comment_mark(&one.name) {
                    found.push((one.attr("w:id").unwrap_or_default(), kind));
                }
            });
        }
        let mut here = HashSet::new();
        for (id, kind) in found {
            let boxed = self.boxed.entry(id.to_string()).or_default();
            boxed.shape.push(kind);
            if here.insert(id) {
                boxed.count += 1;
                boxed.anchored = anchored;
                boxed.print = print(element);
            }
        }
    }

    /// 原件的批注里，整套都在一个文本框里的，和记号不成一套的（一处也没有的也算）。
    pub(super) fn odd(&self, document: &Document) -> (HashSet<usize>, HashSet<usize>) {
        let (mut boxed, mut torn) = (HashSet::new(), HashSet::new());
        for (at, one) in document.comments.iter().enumerate() {
            let seen = self.comments.get(&one.id).copied().unwrap_or_default();
            let inside = self.boxed.get(&one.id);
            let whole = inside.is_some_and(|one| one.count == 1 && one.anchored && one.whole());
            match seen.map(|one| one.count) {
                [0, 0, 0] if whole => _ = boxed.insert(at),
                [1, 1, 1] | [0, 0, 1] => {}
                _ => _ = torn.insert(at),
            }
        }
        (boxed, torn)
    }

    /// 一段收尾。`last` 是它最后的那个原件段落，`fixed` 是它起头时有几个注号和图，
    /// `before` 见 [`Line::before`]。
    fn end(&mut self, document: &Document, last: usize, fixed: usize, before: Option<u32>) {
        let from = self.start();
        if self.text.len() == from && self.fixed.len() == fixed {
            return;
        }
        let paragraph = &document.paragraphs[last];
        self.close(Line {
            from,
            part: rank(paragraph.part),
            level: paragraph.level,
            before,
            column: paragraph.cell.map(|one| one.column),
            last,
        });
    }

    /// 从第 `from` 个字往后数 `units` 个 UTF-16 码元，是第几个字。
    pub(super) fn after(&self, from: usize, units: u32) -> usize {
        let mut left = units as usize;
        let all = self.text[from..].iter().take_while(|one| {
            let more = left > 0;
            left = left.saturating_sub(one.len_utf16());
            more
        });
        from + all.count()
    }

    /// 正在排的这一段从哪里起。
    fn start(&self) -> usize {
        self.text
            .iter()
            .rposition(|&one| one == '\0')
            .map_or(0, |at| at + 1)
    }

    fn close(&mut self, line: Line) {
        self.lines.push(line);
        self.push('\0');
    }

    fn letter(&mut self, letter: char, veil: Veil, stress: Stress) {
        self.text.push(letter);
        self.veils.push(veil);
        self.stress.push(stress);
    }

    /// 段末和软回车，没有藏不藏的事。
    fn push(&mut self, letter: char) {
        self.letter(letter, None, Stress::default());
    }

    /// 去掉原件里没有的、只剩 `added` 里的注号和图的段。
    fn without(&self, original: &Self, added: &HashSet<&str>) -> Self {
        let mut out = Self::default();
        let mut all = self.fixed.iter().peekable();
        for (nth, line) in self.lines.iter().enumerate() {
            let next = self.lines.get(nth + 1);
            let end = next.map_or(self.text.len(), |one| one.from);
            let from = out.text.len();
            let mine: Vec<&Fixed> =
                std::iter::from_fn(|| all.next_if(|one| one.at < end)).collect();
            let blank = line.from + 1 == end;
            // 原件的那一段也只有这几样东西。
            let first = original.fixed.partition_point(|one| one.at < from);
            let mut here = original.fixed[first..].iter();
            let there = original.text.get(from) == Some(&'\0')
                && here
                    .next()
                    .is_some_and(|one| one.at == from && mine.iter().any(|two| agrees(one, two)));
            if blank && !there && mine.iter().all(|one| added.contains(&*one.key)) {
                continue;
            }
            out.text.extend(&self.text[line.from..end]);
            out.veils.extend(&self.veils[line.from..end]);
            out.stress.extend(&self.stress[line.from..end]);
            out.fixed.extend(mine.into_iter().map(|one| Fixed {
                at: one.at - line.from + from,
                ..one.clone()
            }));
        }
        out
    }

    /// 段末和软回车两边算同一个地方。
    fn forward(&self, mut at: usize) -> usize {
        while matches!(self.text.get(at), Some('\0' | '\n')) {
            at += 1;
        }
        at
    }

    fn backward(&self, mut at: usize) -> usize {
        while at > 0 && matches!(self.text[at - 1], '\0' | '\n') {
            at -= 1;
        }
        at
    }
}

/// 建议里换过的一处，在一段里。
#[derive(Clone, Copy)]
struct Swap {
    start: usize,
    end: usize,
    length: usize,
    /// 作者的修订原样留着：换上的字在前在后都算对。
    alive: bool,
    /// 作者插的字，原样留着的，和另写了一份的。
    beside: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Side {
    Fixed,
    Start,
    End,
    Point,
}

/// 该读出来的。
struct Expected<'s> {
    stream: Stream,
    /// 每个字是原件的哪一个，见 [`Origins`]。后面没有的不写。
    from: Vec<Option<usize>>,
    /// 作者插的、原样照抄的字，是第几个到第几个。
    alive: Vec<Range<usize>>,
    origins: &'s Origins<'s>,
    /// 每一段是现稿的哪几段：段的第几个字起、现稿第几段。
    owners: Vec<(usize, usize)>,
    /// 每个注号和图可以在哪里：最早、最晚，和可不可以不在（作者自己删掉的）。
    fixed: Vec<(usize, usize, Fixed, bool, usize)>,
    /// 现稿每一段从第几个字起，和它的几处改动。
    places: Vec<(usize, Vec<Swap>)>,
}

impl<'s> Expected<'s> {
    fn extend(&mut self, all: impl Iterator<Item = (char, Veil, Option<usize>)>) {
        self.from.resize(self.stream.text.len(), None);
        for (letter, veil, from) in all {
            self.stream.letter(letter, veil, Stress::default());
            self.from.push(from);
        }
    }

    /// 第几个字在文件里是 `found` 这个样子，粗体、斜体对不对。
    fn stressed(&self, at: usize, found: &Stress) -> bool {
        let from = self.from.get(at).copied().flatten();
        from.is_none_or(|from| self.origins.stream.stress[from].kept(found))
    }

    /// 直接从现稿算。`suggested`：加上带出去的建议。`found` 只用来看可以不在的注号和图在不在。
    fn new(
        book: &Book<'_>,
        marks: &Marks<'_>,
        (original, origins): (&Stream, &'s Origins<'s>),
        found: &Stream,
        suggested: bool,
    ) -> Self {
        let all = &book.request.paragraphs;
        let mut order: Vec<usize> = (0..all.len()).collect();
        order.sort_by_key(|&at| rank(all[at].part));
        let mut out = Self {
            stream: Stream::default(),
            from: Vec::new(),
            alive: Vec::new(),
            origins,
            owners: Vec::new(),
            fixed: Vec::new(),
            places: vec![(0, Vec::new()); all.len()],
        };
        // 作者删掉的注号和图，写出去以后这种读法里看不看得见。
        let gone = !book.marked || suggested && book.strip.is_none();
        // 作者插的注号和图，还挂在他的修订里的，全部拒绝就跟着没有。
        let alien = book.marked && !suggested && book.strip.is_none();
        let mut from = 0;
        let mut started = 0;
        for (nth, &current) in order.iter().enumerate() {
            let paragraph = &all[current];
            let text: Vec<char> = paragraph.text.chars().collect();
            let here = out.stream.text.len();
            let mut swaps = Vec::new();
            let mut at = 0;
            let words = |range: Range<usize>| {
                let letters = text[range.clone()].iter().copied().map(plain);
                let from = &origins.letters[current];
                let rest = range.map(|nth| (book.veils.at(current, nth), from[nth]));
                letters
                    .zip(rest)
                    .map(|(letter, one)| (letter, one.0, one.1))
            };
            let first = marks
                .suggested
                .partition_point(|one| one.paragraph < current);
            let mine = marks.suggested[first..].iter();
            for (nth, one) in (first..)
                .zip(mine)
                .take_while(|one| suggested && one.1.paragraph == current)
            {
                out.extend(words(at..one.start.max(at)));
                // 制表符读回来是空格。
                let new = one.replacement.chars().map(plain);
                let count = new.clone().count();
                // 认得出是从原件的哪里搬来的。
                let known = origins.added.get(&(nth as u32));
                // 连着整个换掉的元素里没盖到的字，前后几个不是换上的。
                let (head, tail) = one.around;
                let known = known.filter(|all| all.len() == head + count + tail);
                let known = |at: usize| known.and_then(|all| all[head + at]);
                let begin = out.stream.text.len();
                let new = new.zip(&one.veils).enumerate();
                out.extend(new.map(|(at, one)| (one.0, *one.1, known(at))));
                if one.alive.is_some() {
                    out.alive.push(begin..out.stream.text.len());
                }
                at = one.end.max(at);
                swaps.push(Swap {
                    start: one.start,
                    end: one.end,
                    length: one.replacement.chars().count(),
                    alive: one.alive.is_some(),
                    beside: one.start == one.end && one.authored(),
                });
            }
            out.extend(words(at..text.len()));
            out.owners.push((here, current));
            for &(place, id) in &book.anchors[current] {
                let (inserted, deleted, print) = original.all[id as usize];
                let place = characters(&paragraph.text, place);
                let (low, high) = bounds(&swaps, place, Side::Fixed);
                let optional = deleted && gone || inserted && alien;
                let key = &book.known.keys[id as usize];
                let fixed = Fixed {
                    at: here + low,
                    key: match book.renewed.iter().find(|one| one.key == *key) {
                        Some(new) if suggested => new.name(),
                        _ => key.clone(),
                    },
                    print,
                };
                out.fixed
                    .push((here + low, here + high, fixed, optional, current));
            }
            // 批注的一头碰到整个换掉的元素，圈到它的边上也对。
            let mine = marks.suggested[first..].iter();
            for (swap, one) in swaps.iter_mut().zip(mine) {
                let (head, tail) = one.around;
                swap.start -= head.min(swap.start);
                swap.end += tail;
                swap.length += head + tail;
            }
            out.places[current] = (here, swaps);

            let still = |at: usize| {
                let kept = book.places[at].is_some() || book.noted.contains_key(&at);
                book.base_of[at].is_none() || kept
            };
            let next = order.get(nth + 1).copied();
            let joined = next
                .filter(|&next| still(current) && still(next))
                .and_then(|next| book.joined(current, next));
            match joined {
                Some(true) => out.stream.push('\n'),
                Some(false) => {}
                None => {
                    // 可以不在的，看它在不在：只剩一张图的段，图在段就在。
                    let some = out.fixed[started..].iter().any(|one| {
                        let nth = found.fixed.partition_point(|two| two.at < one.0);
                        let mut here = found.fixed[nth..].iter().take_while(|two| two.at <= one.1);
                        !one.3 || here.any(|two| agrees(two, &one.2))
                    });
                    if out.stream.text.len() > from || some {
                        out.stream.close(Line {
                            from,
                            part: rank(paragraph.part),
                            level: paragraph.level,
                            before: None,
                            column: paragraph.cell.map(|one| one.column),
                            last: 0,
                        });
                    }
                    from = out.stream.text.len();
                    started = out.fixed.len();
                }
            }
        }
        out
    }

    /// 第几个字在现稿的哪一段里。
    fn owner(&self, at: usize) -> Option<usize> {
        let after = self.owners.partition_point(|one| one.0 <= at);
        let found = after
            .checked_sub(1)
            .or((!self.owners.is_empty()).then_some(0))?;
        Some(self.owners[found].1)
    }

    fn bounds(&self, (paragraph, at): (usize, usize), side: Side) -> (usize, usize) {
        let (here, swaps) = &self.places[paragraph];
        let (low, high) = bounds(swaps, at, side);
        (here + low, here + high)
    }
}

fn plain(one: char) -> char {
    if one == '\t' { ' ' } else { one }
}

/// 一段里第几个字以前，接受了建议以后在第几个字以前：最早、最晚。
fn bounds(swaps: &[Swap], at: usize, side: Side) -> (usize, usize) {
    let (mut low, mut high) = (at, at);
    // 作者从这里起换字，换上的字里可以带着注号：前面的插入也就在注号前面。
    let swapped = |one: &Swap| one.alive && one.start == at && one.end > at;
    let swapped = side == Side::Fixed && swaps.iter().any(swapped);
    for one in swaps.iter().take_while(|one| one.start <= at) {
        let gone = one.end - one.start;
        let after = match side {
            _ if one.end < at => true,
            Side::Start => one.end == at,
            Side::Fixed | Side::End => one.end == at && gone > 0,
            Side::Point => false,
        };
        // 作者的修订原样留着的，和落在换掉的字中间的：放在换上的字前后都对。
        let inside = one.start < at && at < one.end;
        // 批注的记号还在原处，作者插的字另写过的，写在它前后哪一边都对。
        let beside = one.beside && side != Side::Fixed;
        if one.end >= at && (one.alive || beside || side == Side::Point || inside) {
            low -= at - one.start;
            high = high + one.length - (at - one.start);
        } else if after {
            low = low + one.length - gone;
            high = high + one.length - gone;
        } else if swapped && one.end == at {
            high += one.length;
        }
    }
    (low, high)
}

fn text(book: &Book<'_>, detail: &'static str, current: Option<usize>) -> Failed {
    book.mismatch(BlockedWhy::Text, detail, current)
}

/// 两串字头一处不同在第几个。
fn differs(one: &[char], two: &[char]) -> Option<usize> {
    if one == two {
        return None;
    }
    let same = one.iter().zip(two).take_while(|pair| pair.0 == pair.1);
    Some(same.count())
}

/// 字都一样了，头一个藏不藏不一样的在第几个。
fn unveiled(found: &Stream, wanted: &Stream) -> Option<usize> {
    let mut all = found.text.iter().zip(&found.veils).zip(&wanted.veils);
    all.position(|((letter, one), two)| !alike(*letter, *one, *two))
}

fn agrees(one: &Fixed, two: &Fixed) -> bool {
    one.key == two.key && (one.print == two.print || one.print.is_none() || two.print.is_none())
}

/// 在带隐藏的表格里要藏着的字，这次新写的、并过段的、换了段落样式的，字上直接写着隐藏没有：头一个没写的
/// 在第几个。只看算出来藏不藏不够，要在文件里真的看见它。
fn unwritten(found: &Stream, wanted: &Expected<'_>) -> Option<usize> {
    let known = |at: usize| wanted.from.get(at).copied().flatten();
    let original = wanted.origins.stream;
    let home = |stream: &Stream, at: usize| stream.begins.partition_point(|&one| one <= at) - 1;
    let bare = (0..found.bare.len()).filter(|&at| found.bare[at] && found.text[at] != '\n');
    let alive = |at: usize| {
        let nth = wanted.alive.partition_point(|one| one.end <= at);
        wanted.alive.get(nth).is_some_and(|one| one.contains(&at))
    };
    let mut bare = bare.filter(|&at| !alive(at));
    // 一段最后的那个字是哪一段的，这一段就是哪一段；别的段来的是并过来的。
    let mut last = (usize::MAX, None);
    bare.find(|&at| {
        let Some(from) = known(at) else { return true };
        let (here, own) = (home(found, at), home(original, from));
        if last.0 != here {
            let end = found.begins.get(here + 1).copied();
            let mut mine = (found.begins[here]..end.unwrap_or(found.text.len())).rev();
            last = (here, mine.find_map(known).map(|one| home(original, one)));
        }
        last.1 != Some(own) || found.settings[here] != original.settings[own]
    })
}

/// 读出来的和从现稿算的，字、层级、单元格、注号和图都一样。`told`：原样照抄的，并段以后该是这样。
fn same(
    book: &Book<'_>,
    found: &Stream,
    wanted: &Expected<'_>,
    told: Option<&Stream>,
    what: &'static str,
) -> Result<(), Failed> {
    if let Some(at) = differs(&found.text, &wanted.stream.text) {
        return Err(text(book, what, wanted.owner(at)));
    }
    let shows = |one: &&Later| {
        !alike(found.text[one.at], one.veil, wanted.stream.veils[one.at])
            || !wanted.stressed(one.at, &one.stress)
            || one.unsure
    };
    let loose = match told {
        None => found.loose.first(),
        Some(told) if found.loose == told.loose => None,
        Some(told) => found.loose.first().or(told.loose.first()),
    };
    let later = || match told {
        None => found.later.iter().find(shows).map(|one| one.at),
        // 少了一处、多了一处、换了样子，都不是说过的那样。
        Some(told) if found.later == told.later => None,
        Some(told) => {
            let told = &told.later;
            let same = found.later.iter().zip(told);
            let same = same.take_while(|one| one.0 == one.1).count();
            let one = found.later.get(same).or(told.get(same));
            one.map(|one| one.at)
        }
    };
    if let Some(at) = unveiled(found, &wanted.stream) {
        return Err(text(book, "藏着的字", wanted.owner(at)));
    }
    let mut all = (0..).zip(&found.stress);
    if let Some((at, _)) = all.find(|one| !wanted.stressed(one.0, one.1)) {
        return Err(text(book, "粗体、斜体", wanted.owner(at)));
    }
    if let Some(at) = later() {
        return Err(text(book, "并段以后的字", wanted.owner(at)));
    }
    if let Some(one) = loose {
        return Err(text(book, "另外删掉的藏着的字", wanted.owner(one.at)));
    }
    let shifts = match told {
        None => found.shifts.first(),
        Some(told) if found.shifts == told.shifts => None,
        Some(told) => found.shifts.first().or(told.shifts.first()),
    };
    if let Some(one) = shifts {
        return Err(text(book, "移走的藏着的字", wanted.owner(one.at)));
    }
    for (one, two) in found.lines.iter().zip(&wanted.stream.lines) {
        let same = (one.from, one.part, one.column) == (two.from, two.part, two.column);
        if !same || one.level != two.level && one.before != Some(two.level) {
            return Err(text(book, "段落的层级或位置", wanted.owner(two.from)));
        }
    }
    let mut all = found.fixed.iter().peekable();
    for (low, high, fixed, optional, current) in &wanted.fixed {
        let next = all.next_if(|one| (low..=high).contains(&&one.at) && agrees(one, fixed));
        if next.is_none() && !optional {
            return Err(text(book, "注号和图的位置", Some(*current)));
        }
    }
    match all.next() {
        Some(one) => Err(text(book, "注号和图的个数", wanted.owner(one.at))),
        None => Ok(()),
    }
}

/// 全部拒绝以后就是原稿。
fn restored(
    book: &Book<'_>,
    found: &Stream,
    original: &Stream,
    inserted: &HashSet<&str>,
) -> Result<(), Failed> {
    // 作者插的注号在稿件里已经是稿件的了：不带他的修订时，写成普通的。
    let plain = book.marked && book.strip.is_some() && !inserted.is_empty();
    let mut slim = None;
    if plain {
        slim = Some(found.without(original, inserted));
    }
    let found = slim.as_ref().unwrap_or(found);
    // 对不上的那一处在原件的哪一段，现在是哪一段。
    let words = |at: usize| -> Failed {
        let line = original.lines.partition_point(|one| one.from <= at);
        let paragraph = line
            .checked_sub(1)
            .map_or(0, |line| original.lines[line].last);
        book.mismatch(BlockedWhy::Original, "全部拒绝以后", book.around(paragraph))
    };
    let unveiled = || unveiled(found, original);
    let stressed = || {
        // 改过层级的，段落的样式改不回去：跟着段落走的照文件里那一段。
        let mut all = found.stress.iter().zip(&original.stress);
        all.position(|(one, two)| !two.kept(one))
    };
    let wrong = differs(&found.text, &original.text).or_else(unveiled);
    if let Some(at) = wrong.or_else(stressed) {
        return Err(words(at));
    }
    let mut all = found.fixed.iter().peekable();
    for one in &original.fixed {
        while plain
            && all
                .next_if(|two| {
                    !(two.at == one.at && agrees(one, two)) && inserted.contains(&*two.key)
                })
                .is_some()
        {}
        if all
            .next_if(|two| two.at == one.at && agrees(one, two))
            .is_none()
        {
            return Err(words(one.at));
        }
    }
    match all.find(|one| !(plain && inserted.contains(&*one.key))) {
        Some(one) => Err(words(one.at)),
        None => Ok(()),
    }
}

/// 一处改动碰得到原来的哪一截。加上的、删掉的和旁边的字一样时（“条了”后面又是“条了”），动的是
/// 前一份还是后一份，单看文字说不准：往两头能挪到哪里，就算到哪里。
fn reach(old: &[u16], new: &[u16], edit: &ai7_text::Edit) -> Range<u32> {
    let (text, one) = match (
        edit.new.start == edit.new.end,
        edit.old.start == edit.old.end,
    ) {
        (true, _) => (old, edit.old),
        (_, true) => (new, edit.new),
        _ => return edit.old.start..edit.old.end,
    };
    let size = (one.end - one.start) as usize;
    let same = |at: &usize| text[*at] == text[at + size];
    let before = (0..one.start as usize).rev().take_while(same).count();
    let after = (one.start as usize..text.len() - size).take_while(same);
    edit.old.start - before as u32..edit.old.end + after.count() as u32
}

/// 批注该在哪里，和圈着的字里一定还是原来那几个的：在哪一段，从第几个到第几个。
type Held = (Placed, (usize, (usize, usize)));

/// 并入正文的稿子，作者的批注没有标记可看：圈着的字一个也没动过的，照字算它该在哪里。
fn untouched(book: &Book<'_>, marks: &Marks<'_>, origins: &Origins<'_>) -> Vec<Held> {
    let mut current_of = vec![None; book.base.paragraphs.len()];
    for (current, base) in book.base_of.iter().enumerate() {
        if let Some(base) = base {
            current_of[*base] = Some(current);
        }
    }
    let mut out = Vec::new();
    for (laid, one) in book.base.paragraphs.iter().enumerate() {
        let Some(current) = current_of[laid] else {
            continue;
        };
        // 挨着的一段没了，它的字可能并在这一头：挨边一样的字是谁的，单看文字说不准。
        let gone = |beside: Option<usize>| {
            beside.is_some_and(|beside| {
                let other = book.base.paragraphs.get(beside);
                other.is_some_and(|other| other.part == one.part) && current_of[beside].is_none()
            })
        };
        let (before, after) = (gone(laid.checked_sub(1)), gone(Some(laid + 1)));
        let mut starts: HashMap<usize, u32> = HashMap::new();
        let mut edits = None;
        for (at, anchor) in &one.anchors {
            let (comment, start) = match anchor {
                Anchor::CommentStart(comment) => {
                    starts.insert(*comment, *at);
                    continue;
                }
                Anchor::CommentEnd(comment) => (*comment, starts.remove(comment)),
                _ => continue,
            };
            let Some(start) = start.filter(|start| start < at) else {
                continue;
            };
            if marks.dropped.contains(&comment) {
                continue;
            }
            if before && start == 0 || after && *at == utf16_len(&one.text) {
                continue;
            }
            let text = &book.paragraph(current).text;
            let edits = edits.get_or_insert_with(|| {
                let [old, new] = [&one.text, text].map(|text| text.encode_utf16().collect());
                let (old, new): (Vec<u16>, Vec<u16>) = (old, new);
                let edits = diff(&one.text, text).into_iter();
                let edits = edits.map(|edit| (reach(&old, &new, &edit), edit));
                edits.collect::<Vec<_>>()
            });
            let old = characters(&one.text, start)..characters(&one.text, *at);
            let veils = |old: usize, new: usize| {
                (book.known_veils.at(laid, old), book.veils.at(current, new))
            };
            let touched = edits
                .iter()
                .any(|(reach, _)| reach.end >= start && reach.start <= *at);
            let ahead = edits.iter().take_while(|(_, edit)| edit.old.end < start);
            let shift: i64 = ahead
                .map(|(_, edit)| {
                    let length = |range: &ai7_text::TextRange| i64::from(range.end - range.start);
                    length(&edit.new) - length(&edit.old)
                })
                .sum();
            let place = |at: u32| {
                let at = u32::try_from(i64::from(at) + shift).unwrap_or(0);
                (current, characters(text, at.min(utf16_len(text))))
            };
            let (mut from, mut to) = (place(start), place(*at));
            let mut held = (from.1, to.1);
            let mut mine = (from.1..to.1)
                .zip(text.chars().skip(from.1))
                .zip(old.clone());
            // 原来藏着、现在看得见的，只是碰巧一样，不是那几个字。
            let whole = mine.all(|((new, letter), old)| {
                let (was, now) = veils(old, new);
                alike(letter, was, now)
            });
            if touched || !whole {
                // 看哪几个字还是原来的、还在原处：圈着的还得圈着；动过的，圈外的也不能圈进来。
                let home = origins.home(book, laid);
                let size = one.text.chars().count();
                let stays = text.chars().enumerate().filter_map(|(new, letter)| {
                    let from = origins.letters[current][new]?.checked_sub(home)?;
                    let (was, now) = veils(from, new);
                    let same = from < size && origins.stays[current][new];
                    (same && alike(letter, was, now)).then_some((new, from))
                });
                let stays: Vec<(usize, usize)> = stays.collect();
                let mut kept = stays.iter().filter(|one| old.contains(&one.1));
                let Some(&(first, _)) = kept.next() else {
                    continue;
                };
                held = (first, kept.next_back().map_or(first, |one| one.0) + 1);
                if touched {
                    // 两头没有圈外的字的，圈着的可能有几个分到前后的段里去了，外面到哪里为止不管。
                    let before = stays.iter().rev().find(|one| one.1 < old.start);
                    let after = stays.iter().find(|one| one.1 >= old.end);
                    let end = book.request.paragraphs.len() - 1;
                    let end = (end, book.paragraph(end).text.chars().count());
                    from = before.map_or((0, 0), |one| (current, one.0 + 1));
                    to = after.map_or(end, |one| (current, one.0));
                }
            }
            let placed = Placed {
                id: book.doc.comments[comment].id.clone(),
                from,
                to,
                point: false,
            };
            out.push((placed, (current, held)));
        }
    }
    out
}

/// 批注的起、止、引用各写了一处，先后没有颠倒，圈着该圈的字。
fn comments(
    book: &Book<'_>,
    marks: &Marks<'_>,
    original: &Stream,
    found: &Stream,
    wanted: &Expected<'_>,
) -> Result<(), Failed> {
    for at in &marks.dropped {
        let id = &book.doc.comments[*at].id;
        if found.comments.contains_key(id) || found.boxed.contains_key(id) {
            return Err(Failed::broken("不要的批注还留着记号"));
        }
    }
    let shape = |stream: &Stream, id: &str| {
        let one = stream.boxed.get(id).filter(|one| one.count == 1);
        one.map(|one| one.shape.clone())
    };
    // 文本框里的还在原来的那个框里，一样不多、一样不少。
    for &at in book.boxed.iter().filter(|at| !marks.dropped.contains(at)) {
        let id = &book.doc.comments[at].id;
        let (one, two) = (original.boxed.get(id), found.boxed.get(id));
        let prints = [one, two].map(|one| one.and_then(|one| one.print));
        let moved = prints[0].is_some() && prints[1].is_some() && prints[0] != prints[1];
        let same = shape(original, id) == shape(found, id) && !found.comments.contains_key(id);
        if moved || !same {
            return Err(marks.torn(book, id));
        }
    }
    let new: HashSet<String> = marks
        .comments
        .iter()
        .map(|one| one.number.to_string())
        .collect();
    // 回的是整套都在一个文本框里的批注的，和它在同一个框里，写法一样。只有一半在框里的，回复写在正文里，
    // 和别的一样看。
    let boxed = book.boxed.iter().map(|&at| &*book.doc.comments[at].id);
    let boxed: HashSet<&str> = boxed.collect();
    let mut within = HashSet::new();
    for one in &marks.comments {
        let id = one.number.to_string();
        let parent = one.parent.as_ref();
        if let Some(parent) = parent.filter(|id| boxed.contains(&***id)) {
            if shape(found, parent).is_none() || shape(found, parent) != shape(found, &id) {
                return Err(marks.torn(book, &id));
            }
            within.insert(id);
        }
    }
    for id in new.difference(&within) {
        let [start, end, mark] = found.comments.get(id).copied().unwrap_or_default();
        let ranged = start.count == 1 && end.count == 1;
        // 只有一个引用点的批注，回复也只有引用点。
        let point = start.count == 0 && end.count == 0;
        let ordered = point || ranged && start.turn < end.turn && end.turn < mark.turn;
        if mark.count != 1 || !ordered {
            return Err(marks.torn(book, id));
        }
    }
    // 原件里成套、这次又没有打算去掉的，写出去还得成套。原件自己就缺一头的不管。
    let spots = |stream: &Stream, id: &str| stream.comments.get(id).copied().unwrap_or_default();
    let counts = |all: [Spot; 3]| all.map(|one| one.count);
    let old = book.doc.comments.iter().enumerate();
    for (_, one) in old.filter(|(at, _)| !marks.dropped.contains(at)) {
        let (was, now) = (spots(original, &one.id), spots(found, &one.id));
        let [start, end, mark] = now;
        let kept = match counts(was) {
            [1, 1, 1] => counts(now) == [1, 1, 1] && start.turn < end.turn && end.turn < mark.turn,
            [0, 0, 1] => mark.count == 1 && start.count == end.count,
            _ => true,
        };
        if !kept {
            return Err(marks.torn(book, &one.id));
        }
    }
    let originals = match book.marked {
        true => Vec::new(),
        false => untouched(book, marks, wanted.origins),
    };
    let placed = marks.placed.iter();
    let placed = placed.map(|one| (one, one.from.0, (one.from, one.to)));
    let originals = originals
        .iter()
        .map(|(one, (at, (first, last)))| (one, *at, ((*at, *first), (*at, *last))));
    for (one, paragraph, held) in placed.chain(originals) {
        let Some([start, end, mark]) = found.comments.get(&one.id).copied() else {
            if new.contains(&one.id) {
                return Err(book.mismatch(BlockedWhy::Comments, "批注的位置", Some(one.from.0)));
            }
            continue;
        };
        let wrong = || Err(book.mismatch(BlockedWhy::Comments, "批注的位置", Some(paragraph)));
        // 起止写在段落之间的，段落里看不见；原件里就是这样写的，没有动过。
        let between = counts(spots(original, &one.id)) == [0, 0, 1] && one.from != one.to;
        let (from, to) = match (start.count, end.count) {
            (0, 0) if between => continue,
            (0, 0) => (mark.at, mark.at),
            (0, _) | (_, 0) => continue,
            _ => (start.at, end.at),
        };
        if to < from {
            return wrong();
        }
        // 一定得圈着的头一个、末一个：起点最晚到哪里，终点最早到哪里。
        let latest = wanted.bounds(held.0, Side::Start).1;
        let earliest = wanted.bounds(held.1, Side::End).0;
        // 圈着的字还在，却一个也没圈着。
        let some = latest < earliest;
        if from == to && some && !one.point {
            return wrong();
        }
        if from == to || one.from == one.to {
            let low = wanted.bounds(one.from, Side::Point).0;
            let high = wanted.bounds(one.to, Side::Point).1;
            if found.backward(from) > high || found.forward(to) < low {
                return wrong();
            }
            // 停在一个点上的，圈着的只能是正好插在这里的字。
            let around = found.backward(low)..=found.forward(high);
            if one.from == one.to && !(around.contains(&from) && around.contains(&to)) {
                return wrong();
            }
            continue;
        }
        let low = wanted.bounds(one.from, Side::Start).0;
        let first = found.forward(from);
        if first < found.forward(low) || first > found.forward(latest) {
            return wrong();
        }
        let high = wanted.bounds(one.to, Side::End).1;
        let last = found.backward(to);
        if last < found.backward(earliest) || last > found.backward(high) {
            return wrong();
        }
    }
    Ok(())
}

/// 写出来的两种读法都对得上。`original` 是原件一处也不采纳的读法。`told`：原样照抄的一份，作者自己
/// 删了段落标记、前后两段样式又不同，有的字接受修订以后本来就会变样，已经另外说过；并段以后各是什么
/// 样子，要和原件自己的一处不差。
pub(super) fn check(
    book: &Book<'_>,
    marks: &Marks<'_>,
    (original, origins): (&Stream, &Origins<'_>),
    (document, seen): (&Document, &Seen<'_>),
    elements: &Elements<'_>,
    told: Option<&Stream>,
) -> Result<(), Failed> {
    let read = |view: View| Stream::read(document, elements, view, &|_| false, (seen, false));
    let accepted = read(View::Clean)?;
    let wanted = Expected::new(book, marks, (original, origins), &accepted, true);
    same(book, &accepted, &wanted, told, "全部接受以后")?;
    if let Some(at) = unwritten(&accepted, &wanted).filter(|_| told.is_none()) {
        return Err(text(book, "表格里藏着的字", wanted.owner(at)));
    }
    comments(book, marks, original, &accepted, &wanted)?;
    drop((accepted, wanted));

    let rejected = read(View::Original)?;
    if !book.track {
        let wanted = Expected::new(book, marks, (original, origins), &rejected, false);
        // 作者新敲的回车，拒绝以后前一段并到后一段去，原件里就是这样，不看并段以后的样子。
        let rejected = Stream {
            later: Vec::new(),
            ..rejected
        };
        return same(book, &rejected, &wanted, None, "全部拒绝以后");
    }
    let all = original.all.iter().zip(&book.known.keys);
    let inserted = all.filter(|one| one.0.0).map(|one| &**one.1).collect();
    restored(book, &rejected, original, &inserted)
}

/// 不该再有的痕迹。
pub(super) fn traces(root: &El, revisions: bool, comments: bool) -> Result<(), Failed> {
    let mut found = false;
    root.walk(&mut |one| {
        let name = one.name.as_str();
        found |= !revisions
            && (is_insertion(name)
                || is_deletion(name)
                || name.starts_with("w:") && name.ends_with("Change"));
        found |= !comments && name.starts_with("w:comment");
    });
    match found {
        false => Ok(()),
        true => Err(Failed::broken("净稿里还留着修订或批注")),
    }
}

/// 有没有 run 直接套着 run：Word 不认。只有注音的上下两行（ISO/IEC 29500-1 §17.3.3.25）和文本框里的
/// 段落在 run 里面另有 run。
pub(super) fn nested(element: &El, within: bool) -> bool {
    let within = match element.name.as_str() {
        name if is_run(name) && within => return true,
        name if is_run(name) => true,
        "w:rt" | "w:rubyBase" | "w:txbxContent" => false,
        _ => within,
    };
    element.kids.iter().any(|one| nested(one, within))
}
