//! 交出去以前自己读一遍：全部接受、全部拒绝各读出什么，注号、图片和批注落在哪里。
//!
//! 该是什么直接从交进来的稿件和标记算，不看改写时排的先后；写出来的重新解析一遍，
//! 字再和导入的读法逐字对过。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    ops::Range,
    rc::Rc,
};

use ai7_protocol::{
    ids::MarkId,
    ops::{import::HiddenWhy, marks::MarkState},
};

use ai7_text::{diff, fingerprint, utf16_len};

use super::{
    BlockedWhy, Failed, Mark, Which,
    compose::{Book, rank},
    flatten::is_run,
    leaves::{
        Cut, End, Kind, Leaf, Leaves, NONE, Reading, Role, comment_mark, is_deletion, is_insertion,
        kept, mark_deleter, model_key,
    },
    marks::{Marks, Placed, ring::marks_of},
    pair,
    plan::{At, characters},
    seen::{Backdrop, Look, Seen, Setting, Stress},
    veil::{Veil, alike},
    xml::El,
};
use crate::model::{Anchor, Document, Inline, RevisionKind, View};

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

/// 新敲的一个回车退回以后，会露出来的一个字，或者会看不见的一个字。
#[derive(Clone)]
pub(super) struct Join {
    /// 在第几个字以前，是什么字。
    at: usize,
    letter: char,
    /// 字在原件的哪一段。
    pub paragraph: usize,
    /// 这个回车在哪一段末尾：往后并，头一个碰到的新敲的。
    mark: usize,
    needs: Needs,
    /// 一定会露，不是算不准。
    sure: bool,
}

/// 退回新敲的回车以外，还要处置什么才露。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Needs {
    /// 光退回它就露。
    Nothing,
    /// 前后别的段落标记。
    Marks,
    /// 字自己另外删掉了，要先退回来。
    Deletion,
    /// 字移走了，要先退回移动。
    Move,
}

impl Join {
    /// 写出去以后段落可能多了、少了，只比字和怎么露。
    fn kind(&self) -> (char, Needs, bool) {
        (self.letter, self.needs, self.sure)
    }
}

/// 段落标记也许会没有的一段里的一个字。
struct Veiled<'a> {
    paragraph: usize,
    at: usize,
    letter: char,
    look: Option<&'a El>,
    /// 它自己也删掉了，要先退回来。
    gone: bool,
}

/// 一段的段落标记没了会并到哪几段去。
struct Ahead {
    /// 样子各不相同的几段，近的在前。
    into: Vec<usize>,
    /// 往后头一个新敲的回车在哪一段末尾。到这一段为止，接受作者的删除就并得到。
    mark: Option<usize>,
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

/// 新敲的一个回车退回以后，几个字会露出来，或者会看不见。
pub(super) struct Taken {
    /// 在原件哪一段的末尾。
    pub paragraph: usize,
    /// 照 [`Needs`] 的先后，一定会露的、说不定会露的各几个。
    pub counts: [[usize; 2]; 4],
    /// 这个回车前面、后面看得见的几个字。
    pub before: String,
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
    /// 单凭一个字一样认的，说不上是搬来的。
    pub chance: Vec<Vec<bool>>,
    /// 另写出来的，不是原件里的那个记号。
    pub typed: Vec<Vec<bool>>,
    /// 第几条建议换上的每一个字，也这样记；连着是不是单凭一个字一样认的。
    pub added: HashMap<u32, Vec<Option<(usize, bool)>>>,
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
    /// 退回作者新敲的回车会露出来的字；段落标记也许会没有、又有藏着的字的是哪几段。
    pub(super) joins: Vec<Join>,
    /// 退回新敲的回车，本来看得见的、到了后一段会看不见的字。
    fades: Vec<Join>,
    pub(super) held: BTreeSet<usize>,
    /// 其中移走的字，牵着的另一头在哪一段。
    pub(super) ties: BTreeSet<(usize, usize)>,
    /// 每个字是不是在带隐藏的表格里藏着、字上却没有写明。
    bare: Vec<bool>,
    /// 原件每一段里的字，藏不藏还看什么。
    settings: Vec<Setting>,
    /// 原件的每一段从第几个字起。
    pub(super) begins: Vec<usize>,
    lines: Vec<Line>,
    fixed: Vec<Fixed>,
    comments: HashMap<String, [Spot; 3]>,
    /// 写在段落之间的起、止：停在第几个字以前。
    outer: HashMap<String, [Option<usize>; 2]>,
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

/// 每一段的段落标记没了，会并到哪几段去：他删掉的接受以后没了，他新敲的退回以后没了。
fn ahead(document: &Document, backs: &[Backdrop]) -> Vec<Ahead> {
    let all = &document.paragraphs;
    let mut out: Vec<Ahead> = Vec::with_capacity(all.len());
    for (at, one) in all.iter().enumerate().rev() {
        let next = all.get(at + 1).filter(|two| {
            let same = (one.part, &one.note, one.cell) == (two.part, &two.note, two.cell);
            same && (one.mark.inserted.is_some() || one.mark.deleted.is_some())
        });
        let mut mine = Ahead {
            into: Vec::new(),
            mark: None,
        };
        if let (Some(_), Some(then)) = (next, out.last()) {
            let rest = then.into.iter().copied();
            mine.into = vec![at + 1];
            mine.into
                .extend(rest.filter(|&one| backs[one] != backs[at + 1]));
            mine.mark = match one.mark.deleted {
                Some(_) => then.mark,
                None => Some(at),
            };
        }
        out.push(mine);
    }
    out.reverse();
    out
}

/// 新敲的回车退回以后，`all` 里的字并到后面去会不会变：`held` 是藏着的露不露，不然是看得见的还看不看得见。
/// 接受作者的删除就会变的，另外说过了。
fn joined(
    seen: &Seen<'_>,
    (backs, ahead): (&[Backdrop], &[Ahead]),
    all: &[Veiled<'_>],
    held: bool,
) -> Vec<Join> {
    let mut out = Vec::new();
    for one in all {
        let own = &backs[one.paragraph];
        let Ahead { into, mark } = &ahead[one.paragraph];
        let Some(mark) = *mark else { continue };
        let turns = |at: usize| {
            let now = seen.word(&backs[at], one.look);
            let clear = alike(one.letter, now.veil, None);
            let doubt = held && now.bare && backs[at].setting().parts(&own.setting());
            (clear == held).then_some(true).or(doubt.then_some(false))
        };
        let found = into.iter().filter_map(|&at| Some((at, turns(at)?)));
        let found: Vec<(usize, bool)> = found.collect();
        if found.iter().any(|one| one.0 <= mark) {
            continue;
        }
        let sure = found.iter().find(|one| one.1);
        if let Some(&(into, sure)) = sure.or(found.first()) {
            out.push(Join {
                at: one.at,
                letter: one.letter,
                paragraph: one.paragraph,
                mark,
                needs: match (mark == one.paragraph && into == mark + 1, one.gone) {
                    (_, true) => Needs::Deletion,
                    (true, false) => Needs::Nothing,
                    (false, false) => Needs::Marks,
                },
                sure,
            });
        }
    }
    out
}

/// 移走的一个看得见的字：退回移动，放回来的是移到那边的那一份，再退回新敲的回车会不会看不见。连着段落标记一起
/// 移走的不算。
fn faded(
    one: &Sent<'_>,
    there: &Sent<'_>,
    veil: &dyn Fn(&Sent<'_>, usize) -> Look,
    Ahead { into, mark }: &Ahead,
) -> Option<Join> {
    let mark = mark.filter(|_| !one.along)?;
    let clear = |at: usize| alike(one.letter, veil(there, at).veil, None);
    // 退回移动就看不见的，不是这个回车的事。
    let fine = clear(one.paragraph);
    let into = *into.iter().find(|&&at| !clear(at)).filter(|_| fine)?;
    (into > mark).then_some(Join {
        at: one.at,
        letter: one.letter,
        paragraph: one.paragraph,
        mark,
        needs: Needs::Move,
        sure: true,
    })
}

pub(super) type Elements<'a> = [(&'a El, (bool, bool))];

impl Stream {
    /// `breaks`：作者插的段落标记里，哪几个照样算断开。`seen`：字是什么样子照它算，并段以后的也看一遍。
    /// `read`：藏不藏照导入读出来的，不照它。
    pub(super) fn read<'e>(
        document: &Document,
        elements: &Elements<'e>,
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
        let mut held: Vec<Veiled<'_>> = Vec::new();
        // 看得见的字，退回回车以后也许看不见。
        let mut plain: Vec<Veiled<'_>> = Vec::new();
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
            // 段落标记处置以后也许就没有了。
            let mark = paragraph.mark;
            let loose = view == View::Clean && (mark.inserted.is_some() || mark.deleted.is_some());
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
                        if loose && run.is_some() {
                            let held = match alike(one, mine.veil, None) {
                                true => &mut plain,
                                false => &mut held,
                            };
                            held.push(Veiled {
                                paragraph: at,
                                at: out.text.len(),
                                letter: one,
                                look,
                                gone: false,
                            });
                        }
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
                // 段落里没有、导入却记在这一段的起止，写在段落之间。
                let within = |role: Role| leaves.leaves.iter().any(|leaf| leaf.role == role);
                for one in &paragraph.content {
                    let (comment, end) = match one {
                        Inline::Anchor(Anchor::CommentStart(one))
                            if !within(Role::CommentStart(*one as u32)) =>
                        {
                            (*one, 0)
                        }
                        Inline::Anchor(Anchor::CommentEnd(one))
                            if !within(Role::CommentEnd(*one as u32)) =>
                        {
                            (*one, 1)
                        }
                        _ => continue,
                    };
                    let id = document.comments[comment].id.clone();
                    let place = [size.0, out.text.len()][end];
                    out.outer.entry(id).or_default()[end] = Some(place);
                }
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
            if loose {
                for leaf in leaves.leaves[..along].iter().filter(|leaf| leaf.deleted) {
                    // 移走的另看：退回来的不是这一份。
                    if leaf.run == NONE || leaves.deleter(leaf).is_some_and(|one| one.0) {
                        continue;
                    }
                    let mut mine = Vec::new();
                    letters(leaf.el, leaves.look(leaf.run), &mut mine);
                    let place = out.text.len();
                    let veiled = |one: &(char, Option<&'e El>)| Veiled {
                        paragraph: at,
                        at: place,
                        letter: one.0,
                        look: one.1,
                        gone: true,
                    };
                    let clear = |one: &(char, Option<&El>)| {
                        alike(one.0, seen.word(&back, one.1).veil, None)
                    };
                    plain.extend(mine.iter().filter(|one| clear(one)).map(veiled));
                    // 本来就看得见的，露不露没有分别。
                    mine.retain(|one| !clear(one));
                    held.extend(mine.iter().map(veiled));
                    if who.is_some() {
                        cut.extend(mine.into_iter().map(|one| (place, one.0, one.1, at)));
                    }
                }
            }
            match known {
                Some(known) => known.1 = at,
                None => backs.push((back, at)),
            }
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
        if !ends[0].is_empty() || !held.is_empty() || !plain.is_empty() {
            let backs: Vec<Backdrop> = elements.iter().map(|one| seen.paragraph(one.0)).collect();
            let ahead = ahead(document, &backs);
            out.held = held.iter().map(|one| one.paragraph).collect();
            out.joins = joined(seen, (&backs, &ahead), &held, true);
            out.fades = joined(seen, (&backs, &ahead), &plain, false);
            out.shift(document, seen, (&backs, &ahead), &ends);
        }
        Ok(out)
    }

    /// 移走的字退回来是什么样子。两头的字一样的，一个对一个；对不上的、找不到另一头的，那边藏着的几个
    /// 和它自己都可能放回来，哪一个会露就算说不定。
    fn shift(
        &mut self,
        document: &Document,
        seen: &Seen<'_>,
        (backs, ahead): (&[Backdrop], &[Ahead]),
        ends: &Ends<'_>,
    ) {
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
                let there = match paired {
                    true => &to[at],
                    false => one,
                };
                if !hidden(one) {
                    self.fades
                        .extend(faded(one, there, &veil, &ahead[one.paragraph]));
                    continue;
                }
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
                    continue;
                }
                // 光退回移动不露，再退回一个新敲的回车才露的。
                let Ahead { into, mark } = &ahead[one.paragraph];
                let Some(mark) = mark.filter(|_| !one.along) else {
                    continue;
                };
                let found = into.iter().filter(|&&at| at > mark).filter_map(|&at| {
                    let all = odd.iter().copied().chain([there]);
                    let sure = all.filter_map(|one| shows(one, at)).max()?;
                    Some((at, sure && paired))
                });
                let found: Vec<(usize, bool)> = found.collect();
                let sure = found.iter().find(|one| one.1);
                if let Some(&(_, sure)) = sure.or(found.first()) {
                    self.joins.push(Join {
                        at: one.at,
                        letter: one.letter,
                        paragraph: one.paragraph,
                        mark,
                        needs: Needs::Move,
                        sure,
                    });
                    self.held.insert(one.paragraph);
                    let far = odd.iter().copied().chain([there]);
                    let far = far.map(|two| (one.paragraph, two.paragraph));
                    self.ties.extend(far);
                }
            }
        }
    }

    /// 退回新敲的哪几个回车，本来看得见的字会看不见。
    fn faded(&self) -> Vec<Taken> {
        self.taken(self.fades.iter())
    }

    /// 新敲的哪几个回车退回以后有字会露出来（会看不见），各有几个。`joins` 是其中要说的。
    pub(super) fn taken<'j>(&self, joins: impl Iterator<Item = &'j Join>) -> Vec<Taken> {
        let mut all: BTreeMap<usize, [[usize; 2]; 4]> = BTreeMap::new();
        for one in joins {
            let count = all.entry(one.mark).or_default();
            count[one.needs as usize][usize::from(!one.sure)] += 1;
        }
        let all = all.into_iter().map(|(paragraph, counts)| Taken {
            paragraph,
            counts,
            before: self.before_line(paragraph),
            after: self.after_line(paragraph),
        });
        all.collect()
    }

    /// 第 `paragraph` 段末尾，看得见的最后几个字。
    fn before_line(&self, paragraph: usize) -> String {
        let end = self.begins.get(paragraph + 1).copied();
        let mine = self.begins[paragraph]..end.unwrap_or(self.text.len());
        let mine = mine.filter(|&at| self.text[at] != '\0' && self.veils[at].is_none());
        let mine: Vec<char> = mine.map(|at| self.text[at]).collect();
        mine[mine.len().saturating_sub(12)..].iter().collect()
    }

    /// 原件第 `paragraph` 段后面，看得见的头几个字。
    fn after_line(&self, paragraph: usize) -> String {
        let end = self.begins.get(paragraph + 1).copied();
        let end = end.unwrap_or(self.text.len());
        let line = self.text[end..].iter().zip(&self.veils[end..]);
        let line = line.take_while(|one| *one.0 != '\0');
        let seen = line.filter(|one| one.1.is_none()).map(|one| *one.0);
        seen.take(12).collect()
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
            let any = [loose, back, shift].concat().iter().any(|&one| one > 0);
            let any = any || counts.iter().any(|&one| one > 0);
            any.then(|| Turn {
                paragraph,
                counts,
                loose,
                back,
                shift,
                after: self.after_line(paragraph),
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
    /// 其中单凭一个字一样认的，见 [`Origins::chance`]。
    chance: HashSet<usize>,
    /// 第几条建议换上的字，是第几个到第几个。
    swapped: Vec<(usize, Range<usize>)>,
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
    fn extend(&mut self, all: impl Iterator<Item = (char, Veil, Option<(usize, bool)>)>) {
        self.from.resize(self.stream.text.len(), None);
        for (letter, veil, from) in all {
            self.stream.letter(letter, veil, Stress::default());
            if from.is_some_and(|from| from.1) {
                self.chance.insert(self.from.len());
            }
            self.from.push(from.map(|from| from.0));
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
            chance: HashSet::new(),
            swapped: Vec::new(),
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
                let (from, chance) = (&origins.letters[current], &origins.chance[current]);
                let from = |nth: usize| Some((from[nth]?, chance[nth]));
                let rest = range.map(move |nth| (book.veils.at(current, nth), from(nth)));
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
                // 认得出是从原件的哪里搬来的。前面有的建议改成了批注，这里的先后就不是写的时候那个号。
                let known = origins.added.get(&one.token);
                // 连着整个换掉的元素里没盖到的字，前后几个不是换上的。
                let (head, tail) = one.around;
                let known = known.filter(|all| all.len() == head + count + tail);
                let known = |at: usize| known.and_then(|all| all[head + at]);
                let begin = out.stream.text.len();
                let new = new.zip(&one.veils).enumerate();
                out.extend(new.map(|(at, one)| (one.0, *one.1, known(at))));
                out.swapped.push((nth, begin..out.stream.text.len()));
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

    /// 现稿的一个字排在第几个。建议删掉的没有。
    fn place(&self, (current, at): (usize, usize)) -> Option<usize> {
        let mut swaps = self.places[current].1.iter();
        let gone = swaps.any(|one| one.start <= at && at < one.end);
        (!gone).then(|| self.bounds((current, at), Side::Start).1)
    }

    /// 建议删掉的一个字原来在第几个字以前：换上的字原来写在它前面的，在换上的后面。
    fn struck(
        &self,
        book: &Book<'_>,
        (marks, splits): (&Marks<'_>, &Splits),
        (current, at): (usize, usize),
    ) -> usize {
        for (nth, range) in &self.swapped {
            let one = &marks.suggested[*nth];
            if one.paragraph != current || !(one.start..one.end).contains(&at) {
                continue;
            }
            // 插在它前面的另一笔写在它前面，它在自己这一条换上的字前面。
            let own = range.start;
            let Some(Which::Suggestion(base)) = one.mark.imported.map(|one| one.which) else {
                return own;
            };
            let text = book.paragraph(current).text.chars();
            let words = text.skip(one.start).take(one.end - one.start);
            let same = words.eq(book.base.suggestions[base as usize].quote.chars());
            // 改写过的另写一份，换上的字都在它去掉的字后面。
            let kept = same && !anew(book, one.mark, base as usize);
            let split = splits.get(&(base as usize)).filter(|_| kept);
            if split.is_some_and(|split| at - one.start >= *split) {
                return range.end;
            }
            return own;
        }
        self.bounds((current, at), Side::Start).0
    }

    /// 原件的第几个字到第几个字里，建议删掉的几个原来在第几个字以前。
    fn removed(
        &self,
        book: &Book<'_>,
        known: (&Marks<'_>, &Splits),
        (from, to): (usize, usize),
    ) -> Vec<usize> {
        let mut out = Vec::new();
        for (current, letters) in self.origins.letters.iter().enumerate() {
            for (at, _) in letters
                .iter()
                .enumerate()
                .filter(|one| one.1.is_some_and(|one| (from..to).contains(&one)))
            {
                if self.place((current, at)).is_none() {
                    out.push(self.struck(book, known, (current, at)));
                }
            }
        }
        out
    }

    /// 每一个字是谁写的。
    fn sorts(&self, book: &Book<'_>, marks: &Marks<'_>) -> Vec<Sort> {
        let mut out = vec![Sort::New; self.stream.text.len()];
        for (current, from) in self.origins.letters.iter().enumerate() {
            let (chance, typed) = (&self.origins.chance[current], &self.origins.typed[current]);
            // 另写的一个字，前后都接不上原件里前后的字：碰巧一样，说不上是搬来的。
            let known = |at: &usize| {
                from[*at].is_some_and(|one| {
                    let before = at.checked_sub(1).and_then(|at| from[at]);
                    let after = from.get(at + 1).copied().flatten();
                    let beside = before.is_some_and(|two| two + 1 == one) || after == Some(one + 1);
                    !chance[*at] && (!typed[*at] || beside)
                })
            };
            let known = (0..from.len()).filter(known);
            for place in known.filter_map(|at| self.place((current, at))) {
                out[place] = Sort::Old;
            }
        }
        for (nth, range) in &self.swapped {
            let mark = marks.suggested[*nth].mark;
            if let Some(Which::Suggestion(base)) = mark.imported.map(|one| one.which) {
                let base = base as usize;
                let same = book.base.suggestions[base].replacement
                    == mark.replacement.as_deref().unwrap_or_default();
                let changed = anew(book, mark, base);
                for (at, place) in range.clone().enumerate() {
                    let nth = match (changed, same) {
                        (true, _) => Nth::Anew(at),
                        (false, true) => Nth::Old(at),
                        (false, false) => Nth::Whole,
                    };
                    out[place] = Sort::Added(base, nth, false);
                }
            }
        }
        let settled = settled(book);
        for mark in book.request.marks {
            if let Some(Which::Suggestion(base)) = mark.imported.map(|one| one.which)
                && let Some(&(current, from)) = settled.get(&(base as usize))
            {
                let base = base as usize;
                let changed = anew(book, mark, base);
                let count = mark.replacement.iter().flat_map(|one| one.chars()).count();
                for at in 0..count {
                    if let Some(place) = self.place((current, from + at)) {
                        let nth = if changed { Nth::Anew(at) } else { Nth::Old(at) };
                        out[place] = Sort::Added(base, nth, true);
                    }
                }
            }
        }
        out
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
    // 一段最后的那个字是哪一段的，这一段就是哪一段；别的段来的是并过来的。新打的字碰巧和别处一样，不能说明是哪一段。
    let mut last = (usize::MAX, None);
    bare.find(|&at| {
        let Some(from) = known(at) else { return true };
        let (here, own) = (home(found, at), home(original, from));
        if last.0 != here {
            let end = found.begins.get(here + 1).copied();
            let mine = (found.begins[here]..end.unwrap_or(found.text.len())).rev();
            let mut sure = mine.clone().filter(|at| !wanted.chance.contains(at));
            let one = sure
                .find_map(known)
                .or_else(|| mine.clone().find_map(known));
            last = (here, one.map(|one| home(original, one)));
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
    // 前面另有加进来的字的，照新的数会数过头：到这一段的开头为止。
    edit.old.start.saturating_sub(before as u32)..edit.old.end + after.count() as u32
}

/// 批注该在哪里，和圈着的字里一定还是原来那几个的：头一个的前面，末一个的后面。
type Held = (Placed, (At, At));

/// 并入正文的稿子，作者的批注没有标记可看：照圈着的那几个字现在在哪里，算它该在哪里。
fn untouched(
    book: &Book<'_>,
    marks: &Marks<'_>,
    origins: &Origins<'_>,
) -> Result<Vec<Held>, Failed> {
    let mut starts: HashMap<usize, (usize, u32)> = HashMap::new();
    let mut remains: Option<Remains<'_, '_>> = None;
    let mut out = Vec::new();
    for (laid, one) in book.base.paragraphs.iter().enumerate() {
        for (at, anchor) in &one.anchors {
            let comment = match anchor {
                Anchor::CommentStart(comment) => {
                    starts.insert(*comment, (laid, *at));
                    continue;
                }
                Anchor::CommentEnd(comment) => *comment,
                _ => continue,
            };
            let start = starts.remove(&comment);
            let start = start.filter(|start| *start < (laid, *at));
            let Some(start) = start.filter(|_| !marks.dropped.contains(&comment)) else {
                continue;
            };
            let remains = remains.get_or_insert_with(|| Remains::new(book, origins));
            // 记号整个另写过的，挪了地方的字也跟着；留在原处的，只圈得着原处的字。
            let moved = marks.moved_away.contains(&comment);
            let whole = remains.whole(start, (laid, *at));
            let found = whole.or_else(|| remains.rest(start, (laid, *at), moved));
            // 有一头写在段落之间，圈着的字一个也不剩、又看不出删过的，应当连批注一起去掉了：留着就圈到别的字上去。
            let id = &book.doc.comments[comment].id;
            // 只圈着段落标记的，本来就没有字。
            let words = &origins.stream.text[remains.nth(start)..remains.nth((laid, *at))];
            let some = words.iter().any(|one| *one != '\0');
            let loose = some && !book.track && origins.stream.outer.contains_key(id);
            if loose && remains.held(start, (laid, *at), moved).is_empty() {
                return Err(marks.torn(book, id));
            }
            out.extend(found.map(|(from, to, held)| {
                let placed = Placed {
                    id: book.doc.comments[comment].id.clone(),
                    from,
                    to,
                    point: false,
                };
                (placed, held)
            }));
        }
    }
    // 只有一个引用点的：夹在原处的哪两个字中间，现在还夹在那两个字中间。
    for (at, one) in book.doc.comments.iter().enumerate() {
        let spots = origins.stream.comments.get(&one.id).copied();
        let point = spots.filter(|spots| spots.map(|one| one.count) == [0, 0, 1]);
        let gone = marks.dropped.contains(&at) || marks.moved_away.contains(&at);
        let Some([.., mark]) = point.filter(|_| !gone) else {
            continue;
        };
        if origins.stream.outer.contains_key(&one.id) {
            continue;
        }
        let remains = remains.get_or_insert_with(|| Remains::new(book, origins));
        out.extend(remains.beside(mark.at).map(|(from, to)| {
            let placed = Placed {
                id: one.id.clone(),
                from,
                to,
                point: true,
            };
            (placed, (from, to))
        }));
    }
    Ok(out)
}

/// 原件的字还在现稿里的：在哪里，是原件的第几个，是不是还在原处没有动。
struct Left {
    at: At,
    from: usize,
    stays: bool,
}

struct Remains<'a, 'b> {
    book: &'a Book<'b>,
    origins: &'a Origins<'a>,
    /// 原件的一段现在是第几段。
    current_of: Vec<Option<usize>>,
    /// 照现稿的先后。
    letters: Vec<Left>,
    /// 照原件的先后：第几个字，在 `letters` 里是第几个。
    order: Vec<(usize, usize)>,
    /// 一段里动过的几处，各碰得到哪一截。
    edits: HashMap<usize, Vec<(Range<u32>, ai7_text::Edit)>>,
}

impl<'a, 'b> Remains<'a, 'b> {
    fn new(book: &'a Book<'b>, origins: &'a Origins<'a>) -> Self {
        let laids = &book.base.paragraphs;
        let mut current_of = vec![None; laids.len()];
        for (current, base) in book.base_of.iter().enumerate() {
            if let Some(base) = base {
                current_of[*base] = Some(current);
            }
        }
        let homes: Vec<usize> = (0..laids.len())
            .map(|laid| origins.home(book, laid))
            .collect();
        let mut letters = Vec::new();
        for (current, one) in book.request.paragraphs.iter().enumerate() {
            for (new, letter) in one.text.chars().enumerate() {
                let from = origins.letters[current][new];
                let from = from.filter(|_| !origins.chance[current][new]);
                let laid =
                    from.and_then(|from| homes.partition_point(|&one| one <= from).checked_sub(1));
                let (Some(from), Some(laid)) = (from, laid) else {
                    continue;
                };
                // 原来藏着、现在看得见的，只是碰巧一样，不是那几个字。
                let was = book.known_veils.at(laid, from - homes[laid]);
                if alike(letter, was, book.veils.at(current, new)) {
                    let (at, stays) = ((current, new), origins.stays[current][new]);
                    letters.push(Left { at, from, stays });
                }
            }
        }
        let mut order: Vec<_> = letters
            .iter()
            .enumerate()
            .map(|one| (one.1.from, one.0))
            .collect();
        order.sort_unstable();
        Self {
            book,
            origins,
            current_of,
            letters,
            order,
            edits: HashMap::new(),
        }
    }

    /// 原件的第几段第几个 UTF-16 码元，是整份里的第几个字。
    fn nth(&self, (laid, at): (usize, u32)) -> usize {
        let text = &self.book.base.paragraphs[laid].text;
        self.origins.home(self.book, laid) + characters(text, at)
    }

    /// 圈着的几个字里还在的，照现稿的先后。
    fn held(&self, start: (usize, u32), end: (usize, u32), moved: bool) -> Vec<usize> {
        let edge = |at| self.order.partition_point(|one| one.0 < at);
        let mine = &self.order[edge(self.nth(start))..edge(self.nth(end))];
        let mine = mine.iter().map(|one| one.1);
        let mut mine: Vec<usize> = mine.filter(|&at| moved || self.letters[at].stays).collect();
        mine.sort_unstable();
        mine
    }

    /// 原件一段里第几个字以前的那个地方，前后还在原处的字现在在哪里。先后颠倒了的说不准。
    fn beside(&self, at: usize) -> Option<(At, At)> {
        let begins = &self.origins.stream.begins;
        let nth = begins.partition_point(|&one| one <= at);
        let first = nth.checked_sub(1).map_or(0, |nth| begins[nth]);
        let last = begins.get(nth).copied().unwrap_or(usize::MAX);
        let cut = self.order.partition_point(|one| one.0 < at);
        let (before, after) = self.order.split_at(cut);
        let stays = |one: &&(usize, usize)| self.letters[one.1].stays;
        let before = before.iter().rev().take_while(|one| one.0 >= first);
        let after = after.iter().take_while(|one| one.0 < last);
        let (before, after) = (before.clone().find(stays), after.clone().find(stays));
        let place = |one: &(usize, usize)| self.letters[one.1].at;
        let from = before.map(|one| (place(one).0, place(one).1 + 1));
        let (from, to) = match (from, after.map(place)) {
            (Some(from), Some(to)) => (from, to),
            // 一头没有字的，这一头到段边为止；段落也许并过，到哪里不管。
            (Some(from), None) => (from, self.end()),
            (None, Some(to)) => ((0, 0), to),
            (None, None) => return None,
        };
        (from <= to).then_some((from, to))
    }

    /// 现稿最后一段的末尾。
    fn end(&self) -> At {
        let all = &self.book.request.paragraphs;
        let last = all.len() - 1;
        (last, all[last].text.chars().count())
    }

    /// 圈着的在一段里、一个字也没动过的：照字算，起止在哪里一个字也不能差。
    fn whole(&mut self, start: (usize, u32), end: (usize, u32)) -> Option<(At, At, (At, At))> {
        let (book, laid) = (self.book, start.0);
        let one = &book.base.paragraphs[laid];
        let current = self.current_of[laid].filter(|_| laid == end.0)?;
        let (start, end) = (start.1, end.1);
        // 挨着的一段没了，它的字可能并在这一头：挨边一样的字是谁的，单看文字说不准。
        let gone = |beside: Option<usize>| {
            beside.is_some_and(|beside| {
                let other = book.base.paragraphs.get(beside);
                other.is_some_and(|other| other.part == one.part)
                    && self.current_of[beside].is_none()
            })
        };
        let before = start == 0 && gone(laid.checked_sub(1));
        if before || end == utf16_len(&one.text) && gone(Some(laid + 1)) {
            return None;
        }
        let text = &book.paragraph(current).text;
        let edits = self.edits.entry(laid).or_insert_with(|| {
            let [old, new] = [&one.text, text].map(|text| text.encode_utf16().collect());
            let (old, new): (Vec<u16>, Vec<u16>) = (old, new);
            let edits = diff(&one.text, text).into_iter();
            edits.map(|edit| (reach(&old, &new, &edit), edit)).collect()
        });
        if edits
            .iter()
            .any(|(reach, _)| reach.end >= start && reach.start <= end)
        {
            return None;
        }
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
        let (from, to) = (place(start), place(end));
        // 文件里这几个字确实都留在原处。照字看没动、写的时候整截换过的，圈到哪里另看。
        let mine = self.held((laid, start), (laid, end), false);
        let same = mine.len() == to.1 - from.1
            && mine
                .iter()
                .zip(from.1..)
                .all(|(&at, new)| self.letters[at].at == (current, new));
        same.then_some((from, to, (from, to)))
    }

    /// 圈着的字动过、挪过，或者跨着几段的：还在的几个字得圈着，圈外还在原处的不能圈进来。一个也认不出的没有。
    fn rest(
        &self,
        start: (usize, u32),
        end: (usize, u32),
        moved: bool,
    ) -> Option<(At, At, (At, At))> {
        let mine = self.held(start, end, moved);
        let (&first, &last) = (mine.first()?, mine.last()?);
        let circle = self.nth(start)..self.nth(end);
        let all = &self.book.request.paragraphs;
        let part = all[self.letters[first].at.0].part;
        let other = |one: &&Left| {
            let there = (moved || one.stays) && all[one.at.0].part == part;
            there && !circle.contains(&one.from)
        };
        let next = |at: At| (at.0, at.1 + 1);
        // 两头没有圈外的字的，圈着的可能有几个分到前后的段里去了，外面到哪里为止不管。
        let before = self.letters[..first].iter().rev().find(other);
        let after = self.letters[last..].iter().find(other);
        let from = before.map_or((0, 0), |one| next(one.at));
        let to = after.map_or_else(|| self.end(), |one| one.at);
        Some((
            from,
            to,
            (self.letters[first].at, next(self.letters[last].at)),
        ))
    }
}

/// 原件里的一条批注圈着作者插进来的哪几个字：第几条建议的第几个。
#[derive(Clone, Default, PartialEq, Eq)]
struct Kept {
    added: BTreeMap<usize, Vec<bool>>,
    /// 还圈着别的字，或者图和注号。
    more: bool,
}

impl Kept {
    /// 第几条建议的第几个字圈着没有。`None`：建议改写过，原来又只圈着一部分，这个字是新写的，或者说不准。
    /// `anew`：改写过的，现在的每个字是原来的哪几个之一，见 [`left`]。
    fn has(&self, anew: &Anew, base: usize, at: Nth) -> Option<bool> {
        let Some(all) = self.added.get(&base) else {
            return Some(false);
        };
        match at {
            Nth::Old(at) => Some(all.get(at) == Some(&true)),
            _ if all.iter().all(|one| *one == all[0]) => Some(all[0]),
            Nth::Whole => None,
            Nth::Anew(at) => {
                let left = anew.get(&base)?.as_ref()?.get(at)?;
                let mut mine = left.old.iter().map(|&one| all[one]);
                let first = mine.next()?;
                (!left.fresh && mine.all(|one| one == first)).then_some(first)
            }
        }
    }

    /// 只圈着一部分的一条建议改写过，认不出还剩哪几个字：得列给编辑。
    fn unsure(&self, anew: &Anew) -> bool {
        self.added.iter().any(|(base, all)| {
            let Some(left) = anew.get(base).filter(|_| all.contains(&!all[0])) else {
                return false;
            };
            let Some(left) = left else { return true };
            let mine = |one: &Origin| one.old.iter().any(|&one| all[one]);
            let both = |one: &Origin| one.fresh || one.old.iter().any(|&one| !all[one]);
            left.iter().any(|one| mine(one) && both(one))
                || !left.iter().any(mine) && left.iter().any(|one| one.fresh)
        })
    }
}

/// 改写过、还写出去的建议。
type Anew = HashMap<usize, Option<Vec<Origin>>>;

/// 改写以后的一个字：可能是原来的第几个，也可能是新写的。
#[derive(Default, Clone)]
struct Origin {
    old: Vec<usize>,
    fresh: bool,
}

/// 不问写的一方，另认一遍：从末尾往回走，凡是不少留一个字的走法都走到。太长的不认。
fn left(old: &str, new: &str) -> Option<Vec<Origin>> {
    let [old, new] = [old, new].map(|one| one.chars().collect::<Vec<char>>());
    let (rows, columns) = (old.len(), new.len());
    if (rows + 1) * (columns + 1) > 4_000_000 {
        return None;
    }
    let mut kept = vec![vec![0_u32; columns + 1]; rows + 1];
    for (row, one) in old.iter().enumerate() {
        for (column, two) in new.iter().enumerate() {
            let skipped = kept[row][column + 1].max(kept[row + 1][column]);
            kept[row + 1][column + 1] = skipped.max(kept[row][column] + u32::from(one == two));
        }
    }
    let mut out = vec![Origin::default(); columns];
    let mut open = vec![vec![false; columns + 1]; rows + 1];
    open[rows][columns] = true;
    for row in (0..=rows).rev() {
        for column in (0..=columns).rev() {
            if !open[row][column] {
                continue;
            }
            let now = kept[row][column];
            if row > 0 && kept[row - 1][column] == now {
                open[row - 1][column] = true;
            }
            if column > 0 && kept[row][column - 1] == now {
                open[row][column - 1] = true;
                out[column - 1].fresh = true;
            }
            if row > 0
                && column > 0
                && old[row - 1] == new[column - 1]
                && kept[row - 1][column - 1] + 1 == now
            {
                open[row - 1][column - 1] = true;
                out[column - 1].old.push(row - 1);
            }
        }
    }
    Some(out)
}

/// 是建议插的第几个字。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Nth {
    Old(usize),
    /// 编辑改写过，是现在的第几个。
    Anew(usize),
    /// 导入时补成了整个字的，说不出第几个。
    Whole,
}

/// 编辑改写过这条建议没有。
fn anew(book: &Book<'_>, mark: &Mark, base: usize) -> bool {
    let now = mark.replacement.as_deref().unwrap_or_default();
    let was = &*book.base.suggestions[base].replacement;
    now != was && pair::whole(book.base, base).is_none_or(|one| one.words != now)
}

/// 第几条建议换上的字，写在删掉的第几个字前面。分在几处的没有。
type Splits = HashMap<usize, usize>;

/// 从原件另数一遍，不问写的一方。
fn kept_circles(book: &Book<'_>) -> (BTreeMap<usize, Kept>, Splits) {
    /// 一处修订：从稿件的第几个码元起，去掉、换上了什么，换上的每个字在哪几条批注里。
    #[derive(Default)]
    struct Change {
        start: u32,
        removed: String,
        added: String,
        within: Vec<BTreeSet<usize>>,
        /// 换上的字各写在去掉的第几个字前面。
        splits: BTreeSet<usize>,
    }
    let mut splits = Splits::new();
    // 原处还留着字的移动，移过来的那一头收进来不成建议。
    let mut left = HashSet::new();
    let mut anew = HashSet::new();
    for inline in book.doc.paragraphs.iter().flat_map(|one| &one.content) {
        if let Inline::Text(run) = inline
            && let Some(revision) = run.revised.deleted
        {
            match run.revised.inserted {
                None => left.insert(revision),
                Some(_) => anew.insert(revision),
            };
        }
    }
    let doc = book.doc;
    let mut out: BTreeMap<usize, Kept> = BTreeMap::new();
    let mut open: BTreeSet<usize> = BTreeSet::new();
    for unit in &book.units {
        let mut changes: BTreeMap<(usize, bool), Change> = BTreeMap::new();
        let mut place = 0;
        for inline in doc.paragraphs[unit.paragraphs.clone()]
            .iter()
            .flat_map(|one| &one.content)
        {
            let run = match inline {
                Inline::Anchor(Anchor::CommentStart(one)) => {
                    open.insert(*one);
                    out.entry(*one).or_default();
                    continue;
                }
                Inline::Anchor(Anchor::CommentEnd(one)) => {
                    open.remove(one);
                    continue;
                }
                Inline::Anchor(one) => {
                    if model_key(one).is_some() {
                        open.iter()
                            .for_each(|one| out.entry(*one).or_default().more = true);
                    }
                    continue;
                }
                Inline::Text(run) if run.text.is_empty() => continue,
                Inline::Text(run) => run,
            };
            let (inserted, deleted) = (run.revised.inserted, run.revised.deleted);
            let start = place;
            if inserted.is_none() {
                place += utf16_len(&run.text);
                open.iter()
                    .for_each(|one| out.entry(*one).or_default().more = true);
            }
            let Some(revision) = inserted.xor(deleted) else {
                continue;
            };
            let moved = inserted.is_some() && doc.revisions[revision].kind == RevisionKind::Move;
            if moved && left.contains(&revision) && !anew.contains(&revision) {
                continue;
            }
            let change = changes.entry((revision, moved)).or_insert(Change {
                start,
                ..Change::default()
            });
            match inserted {
                Some(_) => {
                    change.splits.insert(change.removed.chars().count());
                    change.added += &run.text;
                    let all = run.text.chars().map(|_| open.clone());
                    change.within.extend(all);
                }
                None => change.removed += &run.text,
            }
        }
        for laid in unit.laids.clone() {
            let first = book
                .base
                .suggestions
                .partition_point(|one| one.paragraph < laid);
            let mine = book.base.suggestions[first..].iter().enumerate();
            for (nth, one) in mine.take_while(|one| one.1.paragraph == laid) {
                let start = book.base.paragraphs[laid].place.starts_at + one.start;
                let found = changes.iter().find(|((revision, _), change)| {
                    let revision = &doc.revisions[*revision];
                    change.start == start
                        && (&change.removed, &change.added) == (&one.quote, &one.replacement)
                        && revision.author.as_deref().unwrap_or_default() == one.author
                        && revision.at == one.at
                });
                let Some(key) = found.map(|one| *one.0) else {
                    continue;
                };
                let change = changes.remove(&key).unwrap_or_default();
                if let Some(&split) = change.splits.first().filter(|_| change.splits.len() == 1) {
                    splits.insert(first + nth, split);
                }
                let within = change.within;
                for &comment in within.iter().flatten().collect::<BTreeSet<_>>() {
                    let all = within.iter().map(|one| one.contains(&comment)).collect();
                    let kept = out.entry(comment).or_default();
                    kept.added.insert(first + nth, all);
                }
            }
        }
    }
    (out, splits)
}

/// 写出来的一个字，看它在不在圈里要知道的。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Sort {
    /// 作者插的：第几条建议的第几个，采纳了没有。
    Added(usize, Nth, bool),
    /// 原件里本来就有的。
    Old,
    New,
}

/// 采纳了的一条插入，那几个字现在在哪一段的第几个字起。不问写的一方：把这一段里一样的几个字都找出来，紧跟在标记
/// 前面的、标记位置待确认时紧跟在后面的，正好只有一处才算；没有的、有两处的，说不准。
fn taken(book: &Book<'_>, mark: &Mark) -> Option<(usize, usize)> {
    let current = *book.index.get(&mark.paragraph)?;
    let text = &*book.paragraph(current).text;
    let [start, end] = [mark.start, mark.end].map(|at| characters(text, at));
    let letters: Vec<char> = text.chars().collect();
    let words: Vec<char> = mark.replacement.as_deref()?.chars().collect();
    if words.is_empty() {
        return Some((current, end));
    }
    let same = letters.windows(words.len()).enumerate();
    let mut all = same.filter_map(|(from, some)| {
        let near = from + words.len() == end || !mark.placed && from == start;
        (near && some == words).then_some(from)
    });
    let one = all.next()?;
    all.next().is_none().then_some((current, one))
}

/// 第几条修订，和它的字从第几段第几个字起。
type Took = (usize, (usize, usize));

/// 采纳了的插入各在哪里。从字多的认起：碰到已经认给别的一条的，或者和一样长的一条争同一个字的，说不准。
fn settled(book: &Book<'_>) -> HashMap<usize, (usize, usize)> {
    let mut all: BTreeMap<Reverse<usize>, Vec<Took>> = BTreeMap::new();
    for mark in book.request.marks {
        if let Some(Which::Suggestion(base)) = mark.imported.map(|one| one.which)
            && mark.state == MarkState::Accepted
            && let Some(at) = taken(book, mark)
        {
            let count = mark.replacement.iter().flat_map(|one| one.chars()).count();
            all.entry(Reverse(count))
                .or_default()
                .push((base as usize, at));
        }
    }
    let mut out = HashMap::new();
    let mut held: HashSet<(usize, usize)> = HashSet::new();
    for (Reverse(count), group) in all {
        let letters = |at: (usize, usize)| (at.1..at.1 + count).map(move |one| (at.0, one));
        let mut twice: HashMap<(usize, usize), usize> = HashMap::new();
        for one in group.iter().flat_map(|one| letters(one.1)) {
            *twice.entry(one).or_default() += 1;
        }
        let free = |at| letters(at).all(|one| !held.contains(&one) && twice[&one] == 1);
        out.extend(group.iter().copied().filter(|one| free(one.1)));
        held.extend(twice.into_keys());
    }
    out
}

/// 原件里的批注各圈着什么，写出来的字各是谁的。
struct Circled {
    circles: BTreeMap<usize, Kept>,
    /// 写成了几号。没有写出去的没有。
    names: HashMap<usize, String>,
    sorts: Vec<Sort>,
    /// 第几条建议的字在第几个。
    places: HashMap<usize, Vec<usize>>,
    splits: Splits,
    anew: Anew,
    /// 采纳了、说不准在哪里的建议。
    astray: HashSet<usize>,
    /// 作者只删字、编辑改写成换字的建议：换上的字没有一个是作者插的。
    typed: HashSet<usize>,
}

impl Circled {
    fn new(book: &Book<'_>, marks: &Marks<'_>, wanted: &Expected<'_>) -> Self {
        let (circles, splits) = kept_circles(book);
        let mut places: HashMap<usize, Vec<usize>> = HashMap::new();
        let sorts = match circles.is_empty() {
            true => Vec::new(),
            false => wanted.sorts(book, marks),
        };
        for (nth, one) in sorts.iter().enumerate() {
            if let Sort::Added(base, ..) = one {
                places.entry(*base).or_default().push(nth);
            }
        }
        let name = |comment: usize| {
            if !marks.dropped.contains(&comment) {
                return Some(book.doc.comments[comment].id.clone());
            }
            // 编辑自己的收回来，或者改写过，按新的号写。
            let mine: HashSet<MarkId> = marks_of(book, comment).map(|one| one.0.id).collect();
            let mut new = marks.comments.iter();
            let new = new.find(|one| one.parent.is_none() && mine.contains(&one.mark));
            Some(new?.number.to_string())
        };
        let names = circles.keys().filter_map(|&one| Some((one, name(one)?)));
        let open = |mark: &&Mark| {
            let written = marks.suggested.iter().any(|one| one.mark.id == mark.id);
            written || mark.state == MarkState::Accepted
        };
        let rewritten = book.request.marks.iter().filter_map(|mark| {
            let Some(Which::Suggestion(base)) = mark.imported.map(|one| one.which) else {
                return None;
            };
            let base = base as usize;
            let now = mark.replacement.as_deref().unwrap_or_default();
            let changed = !circles.is_empty() && anew(book, mark, base) && open(&mark);
            changed.then(|| (base, left(&book.base.suggestions[base].replacement, now)))
        });
        let settled = settled(book);
        let astray = book.request.marks.iter().filter_map(|mark| {
            let Some(Which::Suggestion(base)) = mark.imported.map(|one| one.which) else {
                return None;
            };
            let base = base as usize;
            let gone = mark.state == MarkState::Accepted && !settled.contains_key(&base);
            gone.then_some(base)
        });
        let rewritten: Anew = rewritten.collect();
        let added = |base: usize| !book.base.suggestions[base].replacement.is_empty();
        let typed = rewritten.keys().copied().filter(|&base| !added(base));
        Self {
            typed: typed.collect(),
            astray: astray.collect(),
            names: names.collect(),
            anew: rewritten,
            circles,
            sorts,
            places,
            splits,
        }
    }

    fn mine(&self, kept: &Kept, at: usize) -> Option<bool> {
        match self.sorts.get(at) {
            Some(Sort::Added(base, ..)) if self.typed.contains(base) => None,
            Some(Sort::Added(base, at, _)) => kept.has(&self.anew, *base, *at),
            _ => Some(false),
        }
    }

    fn pending(&self, at: usize) -> bool {
        matches!(self.sorts.get(at), Some(Sort::Added(_, _, false)))
    }

    /// 是不是还没有采纳、原来又没圈着的字。
    fn beyond(&self, kept: &Kept, at: usize) -> bool {
        self.pending(at) && self.mine(kept, at) == Some(false)
    }

    /// 该圈着的插进来的字，从第几个到第几个。改写时新写在旁边的，圈着也行。
    fn reach(&self, kept: &Kept) -> Option<(usize, usize)> {
        let all = kept.added.keys().filter_map(|base| self.places.get(base));
        let all = all.flatten().copied();
        let all = all.filter(|&at| self.mine(kept, at) != Some(false));
        Some((all.clone().min()?, all.max()? + 1))
    }

    /// 一条批注该圈着的插进来的字在哪里。
    fn all<'c>(&'c self, kept: &'c Kept) -> impl Iterator<Item = usize> + 'c {
        let all = kept.added.keys().filter_map(|base| self.places.get(base));
        let all = all.flatten().copied();
        all.filter(|&at| self.mine(kept, at) == Some(true))
    }
}

/// 作者插进来的字，原件里圈着的还圈着，没圈着的没有圈进来。
fn insertions(
    book: &Book<'_>,
    marks: &Marks<'_>,
    original: &Stream,
    found: &Stream,
    (wanted, circled): (&Expected<'_>, &Circled),
) -> Result<(), Failed> {
    let sorts = &circled.sorts;
    let spot = |stream: &Stream, id: &str| {
        let [start, end, _] = stream.comments.get(id).copied().unwrap_or_default();
        let [first, last] = stream.outer.get(id).copied().unwrap_or_default();
        let first = (start.count > 0).then_some(start.at).or(first);
        let last = (end.count > 0).then_some(end.at).or(last);
        first.zip(last)
    };
    let id_of = |comment: usize| &*book.doc.comments[comment].id;
    // 编辑新写的回复跟着它回的那一条。
    let mut answers: HashMap<&str, Vec<String>> = HashMap::new();
    for one in &marks.comments {
        if let Some(parent) = &one.parent {
            answers
                .entry(parent)
                .or_default()
                .push(one.number.to_string());
        }
    }
    for (&comment, kept) in &circled.circles {
        let top = marks.tops[comment];
        let gone = !circled.names.contains_key(&comment) || book.boxed.contains(&comment);
        // 回复和它回的那一条圈得不一样的，跟着那一条走。
        if gone || circled.circles.get(&top) != Some(kept) {
            continue;
        }
        let Some(was) = spot(original, id_of(comment)) else {
            continue;
        };
        let name = &*circled.names[&comment];
        // 本来就什么也没圈着、编辑也没有放到别处去的，旁边还没有采纳的字不能掉进来。
        if !kept.more && kept.added.is_empty() {
            let still = spans(book, top).all(|one| one.2);
            if let Some((from, to)) = spot(found, name)
                && still
                && (from..to).any(|at| circled.beyond(kept, at))
            {
                let paragraph = wanted.owner(from.min(sorts.len().saturating_sub(1)));
                return Err(book.mismatch(
                    BlockedWhy::Comments,
                    "批注圈着的作者插进来的字",
                    paragraph,
                ));
            }
            continue;
        }
        let stays = in_place(book, top, was, wanted.origins)
            || beside_own(book, top, |nth| kept.added.contains_key(&nth));
        // 标记盖着的字，看得见的都要圈着。只圈着插进来的字的，导入时扩成了旁边那个字，盖着的不是它才算。
        // 有一截位置待确认的，记号留在原处，不照标记。有一半在文本框里的，标记只盖着正文里那一半旁边的字。
        let sited = marks_of(book, top).count() == spans(book, top).count()
            && !found.boxed.contains_key(name);
        if sited
            && (kept.more || spans(book, top).any(|one| !one.2))
            && !marks.loosened.contains_key(&top)
            && let Some((from, to)) = spot(found, name)
        {
            let mut marked = spans(book, top).flat_map(|(current, range, _)| {
                range.filter_map(move |at| wanted.place((current, at)))
            });
            if marked.any(|at| !(from..to).contains(&at)) {
                let paragraph = wanted.owner(from.min(sorts.len().saturating_sub(1)));
                return Err(book.mismatch(BlockedWhy::Comments, "批注圈着的字", paragraph));
            }
        }
        // 跨段的一条，有一截编辑放到了完全不相干的几个字上：整条照他放的，还留在原处的那一截不作数。
        let away = spans(book, top).any(|(current, range, same)| {
            let mut from = range
                .map(|at| wanted.origins.letters[current][at])
                .peekable();
            let old = |one: Option<usize>| one.is_some_and(|one| (was.0..was.1).contains(&one));
            !same && from.peek().is_some() && !from.any(old)
        });
        if marks.replaced.contains(&top) && (!stays || away) {
            continue;
        }
        // 只圈着插进来的字的，标记盖着的是导入时扩成的旁边那个字。
        let beside: Vec<usize> = match kept.more || marks.replaced.contains(&top) {
            true => Vec::new(),
            false => covered(book, top)
                .filter_map(|at| wanted.place(at))
                .collect(),
        };
        // 认不出还剩哪几个字的，采纳了、说不准在哪里的，都得列着。
        let astray = kept.added.iter().any(|(base, all)| {
            let mine = all.contains(&true);
            mine && circled.astray.contains(base)
        });
        if (astray || kept.unsure(&circled.anew)) && !marks.loosened.contains_key(&top) {
            let paragraph = wanted.owner(was.0);
            let detail = "采纳了、改写过的建议，批注圈着哪几个字";
            return Err(book.mismatch(BlockedWhy::Comments, detail, paragraph));
        }
        let known = (marks, &circled.splits);
        let gone = match kept.more {
            true => {
                // 编辑换到删掉的字上去的，换上的字在它前面、后面都行。
                let marked = spans(book, top).flat_map(|(current, range, same)| {
                    let gone = range.filter(move |&at| wanted.place((current, at)).is_none());
                    gone.flat_map(move |at| {
                        let (low, high) = wanted.bounds((current, at), Side::Start);
                        let struck = wanted.struck(book, known, (current, at));
                        if same { [struck; 2] } else { [low, high] }
                    })
                });
                wanted
                    .removed(book, known, was)
                    .into_iter()
                    .chain(marked)
                    .collect()
            }
            false => Vec::new(),
        };
        let new = answers.get(name).into_iter().flatten();
        for id in new.map(|one| &**one).chain([name]) {
            let Some((from, to)) = spot(found, id) else {
                continue;
            };
            let to = to.max(from);
            let paragraph = wanted.owner(from.min(sorts.len().saturating_sub(1)));
            let wrong =
                || book.mismatch(BlockedWhy::Comments, "批注圈着的作者插进来的字", paragraph);
            let missing = circled.all(kept).any(|at| !(from..to).contains(&at));
            if missing && !marks.loosened.contains_key(&top) {
                return Err(wrong());
            }
            let other = |at: &usize| circled.mine(kept, *at) == Some(false);
            // 只圈着插进来的字的，别的字一个也不能有。
            if !kept.more {
                let new = |at: &usize| {
                    matches!(sorts.get(*at), None | Some(Sort::New)) && !beside.contains(at)
                };
                // 圈着的几笔挪开了、中间隔着别的字的，圈放宽了、也列给编辑了，才许夹在中间。
                let loose = marks.loosened.contains_key(&top);
                let held = circled.reach(kept).filter(|_| loose);
                let between = |at: &usize| held.is_some_and(|(one, two)| (one..two).contains(at));
                if (from..to).any(|at| other(&at) && !new(&at) && !between(&at)) {
                    return Err(wrong());
                }
                continue;
            }
            // 没圈着的，只能夹在圈着的字中间。
            let real = |at: &usize| {
                let pending = matches!(sorts.get(*at), Some(Sort::Added(_, _, false)));
                !pending && !matches!(found.text.get(*at), Some('\0' | '\n'))
            };
            let (first, last) = ((from..to).find(real), (from..to).rfind(real));
            // 原来圈着、作者又建议删掉的字，接受以后看不见，也算。
            let ends = first.into_iter().chain(last).chain(gone.iter().copied());
            // 原来圈着的注号和图也算：两段并起来，后一段段首插的字会落在前一段末尾的图前面。正好在圈的末尾的，
            // 说不出在里头还是外头，列给编辑了才算。
            let end = to + usize::from(marks.loosened.contains_key(&top));
            let held = found.fixed.iter();
            let held = held.filter(|one| (from..end).contains(&one.at));
            let held = held.filter(|one| {
                let mut all = original.fixed.iter();
                all.any(|two| two.key == one.key && (was.0..=was.1).contains(&two.at))
            });
            let ends = ends.chain(held.map(|one| one.at));
            let within = ends.clone().min().zip(ends.max());
            let within = within.map_or(0..0, |(one, two)| one..two);
            if (from..to).any(|at| circled.beyond(kept, at) && !within.contains(&at)) {
                return Err(wrong());
            }
        }
    }
    Ok(())
}

/// 标记还盖着原来圈着的字（一个字也没有的，是旁边那一个），字也没有挪过：编辑没有给它换过地方。
fn in_place(
    book: &Book<'_>,
    comment: usize,
    (from, to): (usize, usize),
    origins: &Origins<'_>,
) -> bool {
    let stream = origins.stream;
    let around = match stream.backward(to) <= from {
        true => stream.backward(from).saturating_sub(1)..stream.forward(to) + 1,
        false => from..to,
    };
    covered(book, comment).any(|(current, at)| {
        let from_here = origins.letters[current][at];
        origins.stays[current][at] && from_here.is_some_and(|one| around.contains(&one))
    })
}

/// 标记还盖着导入时的那几个字，也还挨着圈着的哪一笔建议。`own`：第几条建议的字圈着。
fn beside_own(book: &Book<'_>, comment: usize, own: impl Fn(usize) -> bool) -> bool {
    let mine = book.request.marks.iter().filter(|mark| {
        let which = mark.imported.map(|one| one.which);
        mark.placed && matches!(which, Some(Which::Suggestion(nth)) if own(nth as usize))
    });
    let mine: Vec<_> = mine.collect();
    spans(book, comment)
        .filter(|one| one.2)
        .any(|(current, range, _)| {
            mine.iter().any(|mark| {
                let text = &book.paragraph(current).text;
                let [from, to] = [mark.start, mark.end].map(|at| characters(text, at));
                book.index.get(&mark.paragraph) == Some(&current)
                    && from <= range.end
                    && range.start <= to
            })
        })
}

/// 一条批注的标记现在盖着哪几个字：现稿第几段的第几个到第几个，和导入时是不是那几个字。位置待确认的没有。
fn spans(book: &Book<'_>, comment: usize) -> impl Iterator<Item = (usize, Range<usize>, bool)> {
    marks_of(book, comment).filter_map(|(mark, note)| {
        let current = *book.index.get(&mark.paragraph).filter(|_| mark.placed)?;
        let text = &book.paragraph(current).text;
        let range = characters(text, mark.start)..characters(text, mark.end);
        let quote = text.chars().take(range.end).skip(range.start);
        let same = quote.eq(note.quote.chars());
        Some((current, range, same))
    })
}

/// 其中字没有变的那几截：字也变了的，是编辑换过地方的。
fn covered(book: &Book<'_>, comment: usize) -> impl Iterator<Item = (usize, usize)> {
    let same = spans(book, comment).filter(|one| one.2);
    same.flat_map(|(current, range, _)| range.map(move |at| (current, at)))
}

/// 批注的起、止、引用各写了一处，先后没有颠倒，圈着该圈的字。
fn comments(
    book: &Book<'_>,
    marks: &Marks<'_>,
    original: &Stream,
    found: &Stream,
    wanted: &Expected<'_>,
) -> Result<(), Failed> {
    // 放宽了的，清单里真的有那一条，一条对一条。
    let mut told: HashMap<&str, usize> = HashMap::new();
    for one in marks.lost.iter().filter(|one| one.author.is_empty()) {
        *told.entry(&one.body).or_default() += 1;
    }
    for body in marks.loosened.values() {
        match told.get_mut(&**body).filter(|count| **count > 0) {
            Some(count) => *count -= 1,
            None => return Err(Failed::broken("有一条批注圈不准，没有列给编辑看")),
        }
    }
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
        // 有一头写在段落之间的，写出去也还是起、止各一处，不管写在哪里。
        let ends = |stream: &Stream, all: [Spot; 3]| {
            let outer = stream.outer.get(&one.id).copied().unwrap_or_default();
            [0, 1].map(|end| all[end].count + u32::from(outer[end].is_some()))
        };
        let loose = original.outer.contains_key(&one.id) && ends(original, was) == [1, 1];
        let kept = kept && (!loose || mark.count == was[2].count && ends(found, now) == [1, 1]);
        if !kept {
            return Err(marks.torn(book, &one.id));
        }
    }
    let originals = match book.marked {
        true => Vec::new(),
        false => untouched(book, marks, wanted.origins)?,
    };
    let circled = book.marked.then(|| Circled::new(book, marks, wanted));
    // 圈着插进来的字的，圈到那几个字为止也对；没圈着的，不算一定得圈着的。
    let known = circled.iter().flat_map(|all| {
        let each = all.circles.iter();
        each.filter_map(move |one| {
            let loose = marks.loosened.contains_key(one.0);
            Some((&**all.names.get(one.0)?, (all, one.1, loose)))
        })
    });
    let known: HashMap<&str, (&Circled, &Kept, bool)> = known.collect();
    let placed = marks.placed.iter();
    let placed = placed.map(|one| (one, (one.from, one.to)));
    let originals = originals.iter().map(|one| (&one.0, one.1));
    for (one, held) in placed.chain(originals) {
        let paragraph = held.0.0;
        let Some([start, end, mark]) = found.comments.get(&one.id).copied() else {
            if new.contains(&one.id) {
                return Err(book.mismatch(BlockedWhy::Comments, "批注的位置", Some(one.from.0)));
            }
            continue;
        };
        let wrong = || Err(book.mismatch(BlockedWhy::Comments, "批注的位置", Some(paragraph)));
        let [first, last] = found.outer.get(&one.id).copied().unwrap_or_default();
        let first = (start.count > 0).then_some(start.at).or(first);
        let last = (end.count > 0).then_some(end.at).or(last);
        let (from, to) = match (first, last) {
            (None, None) => (mark.at, mark.at),
            (Some(first), Some(last)) => (first, last),
            _ => continue,
        };
        if to < from {
            return wrong();
        }
        // 一定得圈着的头一个、末一个：起点最晚到哪里，终点最早到哪里。
        let (least, mut latest) = wanted.bounds(held.0, Side::Start);
        let (mut earliest, most) = wanted.bounds(held.1, Side::End);
        let own = known.get(&*one.id);
        // 列着圈不准的，隔在外面的插进来的字原来圈着也不算；改写时新写的，本来就不在圈里。
        let apart = |at: usize| {
            own.is_some_and(|&(all, kept, loose)| {
                all.pending(at) && (loose || all.mine(kept, at) != Some(true))
            })
        };
        while earliest > least && apart(earliest - 1) {
            earliest -= 1;
        }
        while latest < most && apart(latest) {
            latest += 1;
        }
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
        let own = own.and_then(|(all, kept, _)| all.reach(kept));
        let low = wanted.bounds(one.from, Side::Start).0;
        let low = own.map_or(low, |own| low.min(own.0));
        let first = found.forward(from);
        if first < found.forward(low) || first > found.forward(latest) {
            return wrong();
        }
        let high = wanted.bounds(one.to, Side::End).1;
        let high = own.map_or(high, |own| high.max(own.1));
        let last = found.backward(to);
        if last < found.backward(earliest) || last > found.backward(high) {
            return wrong();
        }
    }
    match &circled {
        Some(circled) => insertions(book, marks, original, found, (wanted, circled)),
        None => Ok(()),
    }
}

/// 写出来的两种读法都对得上。`original` 是原件一处也不采纳的读法。`told`：原样照抄的一份，作者自己
/// 删了段落标记、前后两段样式又不同，有的字接受修订以后本来就会变样，已经另外说过；并段以后各是什么
/// 样子，要和原件自己的一处不差。`joins`：退回作者新敲的回车，原件自己就会露、也另外说过了的字。给出来的是退回
/// 新敲的哪几个回车，有本来看得见的字会看不见：不算写错，交给编辑看。
pub(super) fn check(
    book: &Book<'_>,
    marks: &Marks<'_>,
    (original, origins): (&Stream, &Origins<'_>),
    (document, seen): (&Document, &Seen<'_>),
    elements: &Elements<'_>,
    (told, joins): (Option<&Stream>, &[&Join]),
) -> Result<Vec<Taken>, Failed> {
    let read = |view: View| Stream::read(document, elements, view, &|_| false, (seen, false));
    let accepted = read(View::Clean)?;
    let wanted = Expected::new(book, marks, (original, origins), &accepted, true);
    same(book, &accepted, &wanted, told, "全部接受以后")?;
    if let Some(at) = unwritten(&accepted, &wanted).filter(|_| told.is_none()) {
        return Err(text(book, "表格里藏着的字", wanted.owner(at)));
    }
    // 退回新敲的回车会露的，只有照抄的那几段里的，一个不多一个不少。
    let mut left: HashMap<_, usize> = HashMap::new();
    for one in joins {
        *left.entry(one.kind()).or_default() += 1;
    }
    let more = accepted.joins.iter().find(|one| {
        let left = left.get_mut(&one.kind()).filter(|left| **left > 0);
        left.map(|left| *left -= 1).is_none()
    });
    if more.is_some() || left.values().any(|left| *left > 0) {
        let at = more.and_then(|one| wanted.owner(one.at));
        return Err(text(book, "新敲的回车前面藏着的字", at));
    }
    comments(book, marks, original, &accepted, &wanted)?;
    let faded = accepted.faded();
    drop((accepted, wanted));

    let rejected = read(View::Original)?;
    if !book.track {
        let wanted = Expected::new(book, marks, (original, origins), &rejected, false);
        // 作者新敲的回车，拒绝以后前一段并到后一段去，原件里就是这样，不看并段以后的样子。
        let rejected = Stream {
            later: Vec::new(),
            ..rejected
        };
        return same(book, &rejected, &wanted, None, "全部拒绝以后").map(|()| faded);
    }
    let all = original.all.iter().zip(&book.known.keys);
    let inserted = all.filter(|one| one.0.0).map(|one| &**one.1).collect();
    restored(book, &rejected, original, &inserted).map(|()| faded)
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

#[cfg(test)]
mod tests {
    use super::*;

    /// 前面已经加进来一长串，后面又加一截重复的：往前数碰到哪里，不能数到段落开头以前去。
    #[test]
    fn what_an_edit_reaches_never_starts_before_the_paragraph() {
        let one = "。船潮灯船水潮。灯";
        let two =
            "船水潮船潮船水灯船灯船。建了潮。建了潮。建了潮船潮。建了潮船潮灯船水潮。建了潮灯";
        let [old, new] = [one, two].map(|text| text.encode_utf16().collect::<Vec<_>>());
        let edits = diff(one, two);
        assert!(edits.len() > 1);
        for edit in edits {
            let reach = reach(&old, &new, &edit);
            assert!(reach.start <= edit.old.start && edit.old.end <= reach.end);
        }
    }
}
