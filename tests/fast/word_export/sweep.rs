//! 小稿穷举：批注圈着的字，怎么改都还圈着。用例在 [`swept`](super::swept) 和扩展里，这里一条也没有。
//!
//! 核法只看三样：原件、成品、做过的改动。原件里的每个字照先后编了号，改稿的每一步测试自己也照做一遍，所以写出去的
//! 每个字是原件的第几个、还是编辑新打的，不用看它长得像谁，也不问产品。改稿走真的书库和标记服务，每一步做完
//! 都拿书库里的稿面和自己这一份对一遍。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai7_docx::{
    export::{Built, ExportOptions, Failed},
    import::RevisionChoice::{self, AsMarks, IntoText},
};
use ai7_protocol::{
    error::{EditInvalid, ErrorKind},
    ids::{MarkId, ParagraphId},
    ops::{
        manuscript::{EditChange, Half, TextChange},
        marks::{MarkChange, MarkKind, MarkSource, MarkState},
    },
};

use super::{
    Book,
    library::{Desk, Library, stock},
    make::{docx, zipped},
    reader::{Node, parse, unzip},
    returned::sent,
    veils::{PLAIN, SHOWN},
};

const EDITOR: &str = "编辑";
const WRITERS: [&str; 3] = ["作者一", "作者二", "作者三"];
const PARTS: [&str; 3] = [
    "word/document.xml",
    "word/footnotes.xml",
    "word/endnotes.xml",
];
/// 长到收稿时要切开的一截填充字。
const FILL: usize = 7990;

/// 一处修订：谁、哪天。
pub type Key = (String, String);

/// 文件里的一个字：在不在谁的插入、删除里。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Seen {
    pub ch: char,
    pub added: Option<Key>,
    pub struck: Option<Key>,
}

/// 一份文件读出来的：每个字照先后（删掉的也在里面），每条批注的起止各在第几个字以前。
#[derive(Clone, Debug, Default)]
pub struct Reading {
    pub letters: Vec<Seen>,
    pub spans: BTreeMap<String, (Option<usize>, Option<usize>)>,
    pub cited: BTreeSet<String>,
    /// 批注号对着它的话。
    pub said: BTreeMap<String, String>,
    /// 每一段到第几个字以前为止。
    pub ends: Vec<usize>,
}

pub fn read(docx: &[u8]) -> Reading {
    fn key(one: &Node) -> Key {
        let of = |name: &str| one.attr(name).unwrap_or_default().to_string();
        (of("w:author"), of("w:date"))
    }
    fn walk(one: &Node, mut added: Option<Key>, mut struck: Option<Key>, out: &mut Reading) {
        let id = || one.attr("w:id").unwrap_or_default().to_string();
        match &*one.name {
            "w:ins" => added = Some(key(one)),
            "w:del" | "w:moveFrom" => struck = Some(key(one)),
            "w:t" | "w:delText" => {
                let gone = match &*one.name {
                    "w:delText" => struck.clone().or(Some(Default::default())),
                    _ => struck.clone(),
                };
                out.letters.extend(one.text.chars().map(|ch| Seen {
                    ch,
                    added: added.clone(),
                    struck: gone.clone(),
                }));
            }
            "w:commentRangeStart" => out.spans.entry(id()).or_default().0 = Some(out.letters.len()),
            "w:commentRangeEnd" => out.spans.entry(id()).or_default().1 = Some(out.letters.len()),
            "w:commentReference" => _ = out.cited.insert(id()),
            _ => {}
        }
        for kid in &one.kids {
            walk(kid, added.clone(), struck.clone(), out);
        }
        if one.name == "w:p" {
            out.ends.push(out.letters.len());
        }
    }
    let files = unzip(docx);
    let mut out = Reading::default();
    for part in PARTS {
        if let Some(bytes) = files.get(part) {
            walk(&parse(bytes), None, None, &mut out);
        }
    }
    if let Some(bytes) = files.get("word/comments.xml") {
        for one in parse(bytes).every("w:comment") {
            let words: String = one.every("w:t").iter().map(|one| &*one.text).collect();
            let id = one.attr("w:id").unwrap_or_default().to_string();
            out.said.insert(id, words);
        }
    }
    out
}

impl Reading {
    /// 排成一行给人看：`+` 是插入的字，`-` 是删掉的字，后面跟署名的头一个字；`‹号` `号›` 是批注的起止，`/` 是换段。
    /// 只在排查时用，稿子都是自拟的。
    pub fn show(&self) -> String {
        let mut out = String::new();
        for at in 0..=self.letters.len() {
            for (id, (start, end)) in &self.spans {
                if *end == Some(at) {
                    out.push_str(&format!("{id}›"));
                }
                if *start == Some(at) {
                    out.push_str(&format!("‹{id}"));
                }
            }
            if at > 0 && at < self.letters.len() && self.ends.contains(&at) {
                out.push('/');
            }
            let Some(one) = self.letters.get(at) else {
                break;
            };
            let who = |key: &Key| key.0.chars().next().unwrap_or('?');
            if let Some(key) = &one.added {
                out.push_str(&format!("+{}", who(key)));
            }
            if let Some(key) = &one.struck {
                out.push_str(&format!("-{}", who(key)));
            }
            out.push(one.ch);
        }
        out
    }
}

/// 正文怎么包起来。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wrap {
    Plain,
    /// 第几段和它后面一段，放进一行两格的表里。
    Cells(usize),
    /// 从第几段起是一条脚注，注号挂在前一段末尾。
    Note(usize),
}

/// 一种小稿。`pattern` 的记法：`/` 换段；`〈〉`、`《》` 是第 0、1 条批注的起止；`+{…}` 是作者插的，
/// `-{…}` 是作者删的，`={旧|新}` 是作者换的，照先后分别署“作者一”“作者二”……；大写字母给后面那个字起名，
/// 改法里用名字指它；`~` 是一长截填充字。
#[derive(Clone, Copy, Debug)]
pub struct Shape {
    pub name: &'static str,
    pub pattern: &'static str,
    pub wrap: Wrap,
    /// 编辑新打的字。有相同字的稿子里，新打的也用同一个字。
    pub typed: Option<char>,
    /// 头一笔插入调换先后的几种：原来的第几个字排到第几。
    pub orders: &'static [&'static [usize]],
    /// 稿子太长，只走一步的改法，也不收回再导。
    pub heavy: bool,
}

/// 拼好的原件，和核法要知道的。
pub struct Made {
    pub bytes: Vec<u8>,
    pub reading: Reading,
    /// 起了名字的字是原件的第几个。
    pub roles: HashMap<char, usize>,
    /// 每条批注的话，和它圈着原件的哪几个字。
    pub circles: Vec<(String, BTreeSet<usize>)>,
}

impl Shape {
    pub fn make(&self) -> Made {
        let mut paras: Vec<String> = Vec::new();
        let mut inner = String::new();
        let mut run = String::new();
        let mut roles = HashMap::new();
        let mut named = None;
        let (mut count, mut revision, mut comments) = (0, 0, 0);
        // 在哪种修订里：没有、插入、删除。
        let mut within = 0;
        let mut cites = String::new();
        let flush = |run: &mut String, inner: &mut String, within: u8| {
            if run.is_empty() {
                return;
            }
            let tag = if within == 2 { "w:delText" } else { "w:t" };
            *inner += &format!("<w:r><{tag} xml:space=\"preserve\">{run}</{tag}></w:r>");
            run.clear();
        };
        let who = |revision: usize| {
            format!(
                "w:author=\"{}\" w:date=\"2026-01-0{}T00:00:00Z\"",
                WRITERS[revision],
                revision + 1
            )
        };
        let mut letters = self.pattern.chars().peekable();
        while let Some(one) = letters.next() {
            match one {
                '/' => {
                    flush(&mut run, &mut inner, within);
                    paras.push(std::mem::take(&mut inner));
                }
                '〈' | '《' | '〉' | '》' => {
                    flush(&mut run, &mut inner, within);
                    let id = usize::from(matches!(one, '《' | '》'));
                    comments = comments.max(id + 1);
                    if matches!(one, '〈' | '《') {
                        inner += &format!("<w:commentRangeStart w:id=\"{id}\"/>");
                    } else {
                        inner += &format!("<w:commentRangeEnd w:id=\"{id}\"/>");
                        cites += &format!("<w:r><w:commentReference w:id=\"{id}\"/></w:r>");
                        if within == 0 {
                            inner += &std::mem::take(&mut cites);
                        }
                    }
                }
                '+' | '-' | '=' => {
                    flush(&mut run, &mut inner, within);
                    assert_eq!(letters.next(), Some('{'));
                    let id = 70 + revision * 2;
                    match one {
                        '+' => {
                            inner += &format!("<w:ins w:id=\"{}\" {}>", id + 1, who(revision));
                            within = 1;
                        }
                        _ => {
                            inner += &format!("<w:del w:id=\"{id}\" {}>", who(revision));
                            within = 2;
                        }
                    }
                }
                '|' => {
                    flush(&mut run, &mut inner, within);
                    let id = 71 + revision * 2;
                    inner += &format!("</w:del><w:ins w:id=\"{id}\" {}>", who(revision));
                    within = 1;
                }
                '}' => {
                    flush(&mut run, &mut inner, within);
                    inner += if within == 1 { "</w:ins>" } else { "</w:del>" };
                    inner += &std::mem::take(&mut cites);
                    (within, revision) = (0, revision + 1);
                }
                '~' => {
                    flush(&mut run, &mut inner, within);
                    run = "啊".repeat(FILL);
                    count += FILL;
                    flush(&mut run, &mut inner, within);
                }
                name if name.is_ascii_uppercase() => named = Some(name),
                letter => {
                    assert_eq!(letter.len_utf16(), 1);
                    if let Some(name) = named.take() {
                        roles.insert(name, count);
                    }
                    run.push(letter);
                    count += 1;
                }
            }
        }
        flush(&mut run, &mut inner, within);
        paras.push(inner);
        let para = |inner: &String| format!("<w:p>{inner}</w:p>");
        let mut notes = String::new();
        let body: String = match self.wrap {
            Wrap::Plain => paras.iter().map(para).collect(),
            Wrap::Cells(at) => {
                let cell = |inner: &String| format!("<w:tc>{}</w:tc>", para(inner));
                let row = format!("<w:tr>{}{}</w:tr>", cell(&paras[at]), cell(&paras[at + 1]));
                let table = format!(
                    "<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>{row}</w:tbl>"
                );
                let before: String = paras[..at].iter().map(para).collect();
                let after: String = paras[at + 2..].iter().map(para).collect();
                before + &table + &after
            }
            Wrap::Note(at) => {
                let noted: String = paras[at..].iter().map(para).collect();
                notes = format!("<w:footnote w:id=\"2\">{noted}</w:footnote>");
                paras[at - 1] += "<w:r><w:footnoteReference w:id=\"2\"/></w:r>";
                paras[..at].iter().map(para).collect()
            }
        };
        let said: String = (0..comments)
            .map(|id| {
                format!(
                    "<w:comment w:id=\"{id}\" w:author=\"评者\"><w:p><w:r><w:t>批{id}</w:t></w:r></w:p></w:comment>"
                )
            })
            .collect();
        let mut parts = vec![("comments", &*said)];
        if !notes.is_empty() {
            parts.push(("footnotes", &*notes));
        }
        let bytes = docx(&body, &parts);
        let reading = read(&bytes);
        assert_eq!(reading.letters.len(), count, "{}", self.name);
        let circles = (0..comments).map(|id| {
            let (start, end) = reading.spans[&id.to_string()];
            let all = start.unwrap()..end.unwrap();
            assert!(!all.is_empty(), "{}", self.name);
            (format!("批{id}"), all.collect())
        });
        Made {
            circles: circles.collect(),
            bytes,
            reading,
            roles,
        }
    }
}

/// 稿子里的一个字：原件的第几个，或者编辑新打的第几个。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Atom {
    Old(usize),
    New(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Open,
    Accepted,
    Rejected,
}

/// 作者的一笔修订，收成标记以后。
#[derive(Clone, Debug)]
pub struct Sugg {
    pub key: Key,
    pub mark: MarkId,
    /// 要删掉的是原件的哪几个字。
    pub removed: Vec<usize>,
    /// 原来要换上的是原件的哪几个字。
    pub was: Vec<usize>,
    /// 要换上的字，照现在的先后。
    pub added: Vec<Atom>,
    pub state: State,
    pub reworded: bool,
}

/// 编辑新打的一个字是怎么来的。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Born {
    /// 在稿面上打的，顶掉了哪几个字（一个也没顶掉的是添的）。
    Typed(Vec<Atom>),
    /// 改写第几笔建议时写进去的。
    Reworded(usize),
}

/// 测试自己记的稿面：每一段是哪几个字。
#[derive(Clone, Debug)]
pub struct Model {
    pub choice: RevisionChoice,
    pub paras: Vec<Vec<Atom>>,
    pub suggs: Vec<Sugg>,
    /// 编辑新打的字各是什么、怎么来的。
    pub fresh: Vec<char>,
    pub born: Vec<Born>,
}

/// 照实做下来的一步，位置都写死了：换一种对法重放时用。
#[derive(Clone, Debug)]
pub enum Did {
    /// 第几段从第几个字起去掉几个，换上新打的这几个。`slides`：往前往后挪几个字再做，稿面出来一个字也不差的
    /// 那几种挪法（不挪也在里面）。
    Type {
        para: usize,
        at: usize,
        gone: usize,
        new: Vec<usize>,
        slides: Vec<isize>,
    },
    /// 全书替换：这个字全换成新打的，照先后各是第几个新字。
    Swap {
        old: char,
        new: Vec<usize>,
    },
    Split {
        para: usize,
        at: usize,
    },
    Merge {
        para: usize,
    },
    Move {
        from: usize,
        to: usize,
    },
    Remove {
        para: usize,
    },
    Accept {
        sugg: usize,
        para: usize,
        start: usize,
        end: usize,
    },
    Reject {
        sugg: usize,
    },
    Reword {
        sugg: usize,
        added: Vec<Atom>,
    },
}

impl Model {
    pub fn new(made: &Made, book: &Book) -> Self {
        let choice = book.choice;
        let all = made.reading.letters.iter().enumerate();
        let mut mine = all.filter(|(_, one)| match choice {
            AsMarks => one.added.is_none(),
            IntoText => one.struck.is_none(),
        });
        let mut paras = Vec::new();
        for one in &book.paragraphs {
            let mut atoms = Vec::new();
            for letter in one.text.chars() {
                let (at, seen) = mine.next().expect("稿面的字比原件多");
                assert_eq!(seen.ch, letter, "稿面和原件对不上");
                atoms.push(Atom::Old(at));
            }
            paras.push(atoms);
        }
        assert!(mine.next().is_none(), "稿面的字比原件少");
        let mut suggs: Vec<Sugg> = Vec::new();
        for (at, seen) in made.reading.letters.iter().enumerate() {
            if choice != AsMarks {
                break;
            }
            let Some(key) = seen.added.as_ref().or(seen.struck.as_ref()) else {
                continue;
            };
            if !suggs.iter().any(|one| one.key == *key) {
                suggs.push(Sugg {
                    key: key.clone(),
                    mark: MarkId::random(),
                    removed: Vec::new(),
                    was: Vec::new(),
                    added: Vec::new(),
                    state: State::Open,
                    reworded: false,
                });
            }
            let one = suggs.iter_mut().find(|one| one.key == *key).unwrap();
            match seen.added {
                Some(_) => {
                    one.was.push(at);
                    one.added.push(Atom::Old(at));
                }
                None => one.removed.push(at),
            }
        }
        let mut out = Self {
            choice,
            paras,
            suggs,
            fresh: Vec::new(),
            born: Vec::new(),
        };
        for at in 0..out.suggs.len() {
            let words: String = (out.suggs[at].added.iter())
                .map(|one| out.letter(made, *one))
                .collect();
            let name = &out.suggs[at].key.0;
            let mut found = book.marks.iter().filter(|one| {
                one.kind == MarkKind::Suggestion
                    && one.source == MarkSource::Author { name: name.clone() }
                    && one.replacement.as_deref().unwrap_or_default() == words
            });
            let mark = found.next().expect("作者的一笔修订没有收成标记");
            assert!(found.next().is_none(), "分不清是哪一条标记");
            out.suggs[at].mark = mark.id;
        }
        out
    }

    pub fn letter(&self, made: &Made, atom: Atom) -> char {
        match atom {
            Atom::Old(at) => made.reading.letters[at].ch,
            Atom::New(at) => self.fresh[at],
        }
    }

    /// 作者建议删掉、还没有处置、成品里也照样写成删除的字。`left`：列着没有带出去的标记。
    fn held(&self, atom: Atom, left: &[MarkId]) -> bool {
        let open = |one: &&Sugg| one.state == State::Open && !left.contains(&one.mark);
        let mut gone = self.suggs.iter().filter(open).flat_map(|one| &one.removed);
        gone.any(|one| Atom::Old(*one) == atom)
    }

    fn find(&self, atom: Atom) -> Option<(usize, usize)> {
        self.paras.iter().enumerate().find_map(|(nth, one)| {
            let at = one.iter().position(|one| *one == atom)?;
            Some((nth, at))
        })
    }

    fn text(&self, made: &Made, para: usize) -> Vec<char> {
        let all = self.paras[para].iter();
        all.map(|one| self.letter(made, *one)).collect()
    }

    /// 照一步改自己记的这一份。`slide`：打字的那一步往前往后挪几个字再做。
    fn apply(&mut self, made: &Made, did: &Did, slide: isize) {
        let born = |model: &mut Self, new: usize, how: Born| {
            if model.born.len() <= new {
                model.born.resize(new + 1, Born::Typed(Vec::new()));
            }
            model.born[new] = how;
        };
        match did {
            Did::Type {
                para,
                at,
                gone,
                new,
                ..
            } => {
                // 换上去的和换掉的一个字不差：稿面没有变，产品看不出动过，原来的字还算原来的。
                let kept = self.paras[*para].iter().skip(*at).take(*gone);
                let kept: Vec<char> = kept.map(|one| self.letter(made, *one)).collect();
                let typed: Vec<char> = new.iter().map(|one| self.fresh[*one]).collect();
                if *gone > 0 && kept == typed {
                    return;
                }
                let at = (*at as isize + slide) as usize;
                let fresh = new.iter().map(|one| Atom::New(*one));
                let over: Vec<Atom> = self.paras[*para].splice(at..at + gone, fresh).collect();
                for one in new {
                    born(self, *one, Born::Typed(over.clone()));
                }
            }
            Did::Swap { old, new } => {
                let mut new = new.iter();
                for para in 0..self.paras.len() {
                    for at in 0..self.paras[para].len() {
                        let atom = self.paras[para][at];
                        if self.letter(made, atom) == *old
                            && let Some(one) = new.next()
                        {
                            self.paras[para][at] = Atom::New(*one);
                            born(self, *one, Born::Typed(vec![atom]));
                        }
                    }
                }
            }
            Did::Split { para, at } => {
                let rear = self.paras[*para].split_off(*at);
                self.paras.insert(para + 1, rear);
            }
            Did::Merge { para } => {
                let rear = self.paras.remove(para + 1);
                self.paras[*para].extend(rear);
            }
            Did::Move { from, to } => {
                let one = self.paras.remove(*from);
                self.paras.insert(*to, one);
            }
            Did::Remove { para } => _ = self.paras.remove(*para),
            Did::Accept {
                sugg,
                para,
                start,
                end,
            } => {
                let added = self.suggs[*sugg].added.clone();
                self.paras[*para].splice(start..end, added);
                self.suggs[*sugg].state = State::Accepted;
            }
            Did::Reject { sugg } => self.suggs[*sugg].state = State::Rejected,
            Did::Reword { sugg, added } => {
                for one in added {
                    if let Atom::New(new) = one
                        && self.born.len() <= *new
                    {
                        born(self, *new, Born::Reworded(*sugg));
                    }
                }
                self.suggs[*sugg].added = added.clone();
                self.suggs[*sugg].reworded = true;
            }
        }
    }
}

/// 在哪里下手。
#[derive(Clone, Copy, Debug)]
pub enum Spot {
    Before(char),
    After(char),
    /// 第几笔修订换上的第几个字后面：采纳以后才在稿面上。
    AfterAdded(usize, usize),
    BeforeAdded(usize, usize),
}

#[derive(Clone, Copy, Debug)]
pub enum To {
    First,
    Last,
}

/// 改写一笔插入。
#[derive(Clone, Debug)]
pub enum Reword {
    /// 末尾添几个字。
    Append(usize),
    /// 调换先后：现在的第几个字排到第几。
    Order(Vec<usize>),
}

/// 改稿的一步。字都用名字指，稿子里有相同的字也不会指错。
#[derive(Clone, Debug)]
pub enum Step {
    /// 从那里起去掉几个字，换上几个新字。
    Type {
        at: Spot,
        gone: usize,
        new: usize,
    },
    /// 全书替换：那个字全换成一个新字。
    ReplaceAll(char),
    Split {
        before: char,
        kept: Half,
    },
    /// 那个字所在的段和后一段并起来。
    Merge {
        front: char,
        kept: Half,
    },
    Move {
        para: char,
        to: To,
    },
    Remove {
        para: char,
    },
    Decide {
        sugg: usize,
        accept: bool,
    },
    Reword {
        sugg: usize,
        how: Reword,
    },
}

/// 一步没有做成，是哪一种。
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Skip {
    /// 这种小稿里没有那个字、那一笔，或者前面的步骤已经把它去掉、处置了。
    Missing,
    /// 服务说这里只读（表格里的字）。
    ReadOnly,
    /// 服务不让这样改，原因照它说的。
    Refused(String),
    /// 那条建议的位置待确认，采纳不了。
    Pending,
}

impl Skip {
    pub fn name(&self) -> String {
        match self {
            Self::Missing => "没有这个字或这一笔".into(),
            Self::ReadOnly => "服务说只读".into(),
            Self::Refused(why) => format!("服务不让：{why}"),
            Self::Pending => "建议的位置待确认".into(),
        }
    }
}

/// 服务不让做的，是哪一种；不认得的错不能当成“没有这种改法”，当场停。
fn refusal(why: ErrorKind) -> Skip {
    match why {
        ErrorKind::EditInvalid(EditInvalid::ReadOnly) => Skip::ReadOnly,
        ErrorKind::EditInvalid(why) => Skip::Refused(format!("{why:?}")),
        ErrorKind::MarkRefused(why) => Skip::Refused(format!("{why:?}")),
        ErrorKind::PositionInvalid(why) => Skip::Refused(format!("{why:?}")),
        why => panic!("书库出了意料之外的错：{why:?}"),
    }
}

/// 一边改书库，一边改自己记的那一份。
pub struct Play<'a> {
    pub desk: &'a Desk,
    pub made: &'a Made,
    pub shape: &'a Shape,
    /// 刚收进来的样子。
    pub first: Model,
    /// 刚收进来时各段的段号。
    pub home: Vec<ParagraphId>,
    pub model: Model,
    /// 做成了的每一步。
    pub did: Vec<Did>,
}

impl<'a> Play<'a> {
    pub fn new(desk: &'a Desk, made: &'a Made, shape: &'a Shape, book: &Book) -> Self {
        let first = Model::new(made, book);
        Self {
            desk,
            made,
            shape,
            model: first.clone(),
            first,
            home: book.paragraphs.iter().map(|one| one.id).collect(),
            did: Vec::new(),
        }
    }

    fn role(&self, name: char) -> Option<(usize, usize)> {
        self.model.find(Atom::Old(*self.made.roles.get(&name)?))
    }

    fn news(&mut self, count: usize) -> (Vec<usize>, String) {
        let from = self.model.fresh.len();
        for nth in from..from + count {
            let letter =
                (self.shape.typed).unwrap_or_else(|| char::from_u32(0x6000 + nth as u32).unwrap());
            self.model.fresh.push(letter);
        }
        let text = self.model.fresh[from..].iter().collect();
        ((from..from + count).collect(), text)
    }

    fn forget(&mut self, count: usize) {
        let left = self.model.fresh.len() - count;
        self.model.fresh.truncate(left);
    }

    /// 做一步。做不成的什么也不改，说是哪一种做不成。
    pub fn step(&mut self, step: &Step) -> Result<(), Skip> {
        let did = self.try_step(step)?;
        self.model.apply(self.made, &did, 0);
        self.did.push(did);
        self.same_text();
        Ok(())
    }

    fn try_step(&mut self, step: &Step) -> Result<Did, Skip> {
        let desk = self.desk;
        let ids: Vec<ParagraphId> = desk.paragraphs().iter().map(|one| one.id).collect();
        let role = |play: &Self, name: char| play.role(name).ok_or(Skip::Missing);
        Ok(match step {
            Step::Type { at, gone, new } => {
                let after = |(nth, at): (usize, usize)| (nth, at + 1);
                let added = |model: &Model, sugg: usize, nth: usize| {
                    let atom = *model.suggs.get(sugg)?.added.get(nth)?;
                    model.find(atom)
                };
                let (para, at) = match *at {
                    Spot::Before(name) => role(self, name)?,
                    Spot::After(name) => after(role(self, name)?),
                    Spot::BeforeAdded(sugg, nth) => {
                        added(&self.model, sugg, nth).ok_or(Skip::Missing)?
                    }
                    Spot::AfterAdded(sugg, nth) => {
                        after(added(&self.model, sugg, nth).ok_or(Skip::Missing)?)
                    }
                };
                let before = self.model.text(self.made, para);
                if at + gone > before.len() {
                    return Err(Skip::Missing);
                }
                let (fresh, text) = self.news(*new);
                let change = EditChange::Text(TextChange {
                    paragraph: ids[para],
                    start: at as u32,
                    end: (at + gone) as u32,
                    text: text.clone(),
                    before_anchors: false,
                });
                if let Err(why) = desk.edit(vec![change]) {
                    self.forget(*new);
                    return Err(refusal(why));
                }
                // 往前往后挪几个字再做，稿面出来还是这个样子的，光看稿面分不出是哪一种。
                let mut after = before.clone();
                after.splice(at..at + gone, text.chars());
                let same = |one: (&char, &char)| one.0 == one.1;
                let head = before
                    .iter()
                    .zip(&after)
                    .take_while(|one| same(*one))
                    .count();
                let ends = before.iter().rev().zip(after.iter().rev());
                let tail = ends.take_while(|one| same(*one)).count();
                let slides = (0..=before.len() - gone)
                    .filter(|from| *from <= head && before.len() - (from + gone) <= tail)
                    .map(|from| from as isize - at as isize);
                Did::Type {
                    para,
                    at,
                    gone: *gone,
                    new: fresh,
                    slides: slides.collect(),
                }
            }
            Step::ReplaceAll(name) => {
                let at = self.made.roles.get(name).ok_or(Skip::Missing)?;
                let old = self.made.reading.letters[*at].ch;
                let all = self.model.paras.iter().flatten();
                let count = (all.copied())
                    .filter(|one| self.model.letter(self.made, *one) == old)
                    .count();
                let (_, text) = self.news(1);
                self.forget(1);
                let new = text.chars().next().ok_or(Skip::Missing)?;
                if count == 0 || new == old {
                    return Err(Skip::Missing);
                }
                let texts = |desk: &Desk| -> Vec<String> {
                    desk.paragraphs().into_iter().map(|one| one.text).collect()
                };
                let before = texts(desk);
                desk.replace_all(&old.to_string(), &text);
                // 格子里的字编辑改不了，全书替换也不碰它。
                if before == texts(desk) {
                    return Err(Skip::ReadOnly);
                }
                let from = self.model.fresh.len();
                self.model.fresh.extend(std::iter::repeat_n(new, count));
                Did::Swap {
                    old,
                    new: (from..from + count).collect(),
                }
            }
            Step::Split { before, kept } => {
                let (para, at) = role(self, *before)?;
                if at == 0 {
                    return Err(Skip::Missing);
                }
                let change = EditChange::Split {
                    paragraph: ids[para],
                    at: at as u32,
                    new: ParagraphId::random(),
                    kept: *kept,
                    before_anchors: false,
                };
                desk.edit(vec![change]).map_err(refusal)?;
                Did::Split { para, at }
            }
            Step::Merge { front, kept } => {
                let (para, _) = role(self, *front)?;
                let change = EditChange::Merge {
                    front: ids[para],
                    rear: *ids.get(para + 1).ok_or(Skip::Missing)?,
                    kept: *kept,
                };
                desk.edit(vec![change]).map_err(refusal)?;
                Did::Merge { para }
            }
            Step::Move { para, to } => {
                let (from, _) = role(self, *para)?;
                let all = desk.paragraphs();
                let same = |one: &usize| all[*one].part == all[from].part;
                let first = (0..all.len()).find(same).ok_or(Skip::Missing)?;
                let last = (0..all.len()).rfind(same).ok_or(Skip::Missing)?;
                let (target, after) = match to {
                    To::First => (first, None),
                    To::Last => (last, Some(ids[last])),
                };
                // 脚注里的段没有“挪到脚注最前”这种挪法：要说挪到哪一段后面，那一段只能是正文的末一段，服务不认
                // （报的是“没写成”，不是“不能这样改”）。
                if target == from || first > 0 && matches!(to, To::First) {
                    return Err(Skip::Missing);
                }
                let change = EditChange::Move {
                    paragraph: ids[from],
                    after,
                };
                desk.edit(vec![change]).map_err(refusal)?;
                Did::Move { from, to: target }
            }
            Step::Remove { para } => {
                let (para, _) = role(self, *para)?;
                let change = EditChange::Remove {
                    paragraph: ids[para],
                };
                desk.edit(vec![change]).map_err(refusal)?;
                Did::Remove { para }
            }
            Step::Decide { sugg, accept } => {
                let one = self.model.suggs.get(*sugg).ok_or(Skip::Missing)?.clone();
                if one.state != State::Open {
                    return Err(Skip::Missing);
                }
                if !accept {
                    (desk.decide(one.mark, MarkState::Rejected, None)).map_err(refusal)?;
                    return Ok(Did::Reject { sugg: *sugg });
                }
                // 采纳以后字落在哪里，照标记服务自己说的那一处。
                let mut marks = desk.marks().into_iter();
                let mark = marks
                    .find(|mark| mark.id == one.mark)
                    .ok_or(Skip::Missing)?;
                let para = ids.iter().position(|id| *id == mark.position.paragraph);
                let para = para.filter(|_| mark.placed).ok_or(Skip::Pending)?;
                let (start, end) = (mark.position.start as usize, mark.position.end as usize);
                (desk.decide(one.mark, MarkState::Accepted, None)).map_err(refusal)?;
                Did::Accept {
                    sugg: *sugg,
                    para,
                    start,
                    end,
                }
            }
            Step::Reword { sugg, how } => {
                let one = self.model.suggs.get(*sugg).ok_or(Skip::Missing)?.clone();
                if one.state != State::Open {
                    return Err(Skip::Missing);
                }
                let (added, count): (Vec<Atom>, usize) = match how {
                    Reword::Append(count) => {
                        let (new, _) = self.news(*count);
                        let new = new.into_iter().map(Atom::New);
                        (one.added.iter().copied().chain(new).collect(), *count)
                    }
                    Reword::Order(order) => {
                        if order.len() != one.added.len() {
                            return Err(Skip::Missing);
                        }
                        (order.iter().map(|at| one.added[*at]).collect(), 0)
                    }
                };
                let words: String = (added.iter())
                    .map(|one| self.model.letter(self.made, *one))
                    .collect();
                let change = MarkChange::Rewrite {
                    mark: one.mark,
                    kind: MarkKind::Suggestion,
                    replacement: Some(words),
                    body: None,
                };
                if let Err(why) = desk.change(vec![change]) {
                    self.forget(count);
                    return Err(refusal(why));
                }
                Did::Reword { sugg: *sugg, added }
            }
        })
    }

    /// 书库里的稿面，和自己记的一个字也不差。
    fn same_text(&self) {
        let all = self.desk.paragraphs();
        let now: Vec<String> = all.into_iter().map(|one| one.text).collect();
        let mine: Vec<String> = (0..self.model.paras.len())
            .map(|para| self.model.text(self.made, para).into_iter().collect())
            .collect();
        assert_eq!(
            now, mine,
            "{}：书库里的稿面和测试记的不一样",
            self.shape.name
        );
    }

    /// 光看原件和现在的稿面分不出来的每一种对法：打字的每一步各挪不挪、挪几个字，重放一遍。头一种是照实做的。
    /// 太多的没有：试不完，不能当成只有一种。
    pub fn readings(&self) -> Option<Vec<Model>> {
        let slides: Vec<&[isize]> = (self.did.iter())
            .filter_map(|one| match one {
                Did::Type { slides, .. } => Some(&**slides),
                _ => None,
            })
            .collect();
        let count = slides.iter().try_fold(1_usize, |all, one| {
            all.checked_mul(one.len()).filter(|all| *all <= READINGS)
        })?;
        let mut all = vec![self.model.clone()];
        for nth in 0..count {
            let mut left = nth;
            let picked: Vec<isize> = (slides.iter())
                .map(|one| {
                    let slide = one[left % one.len()];
                    left /= one.len();
                    slide
                })
                .collect();
            if picked.iter().all(|one| *one == 0) {
                continue;
            }
            let mut model = Model {
                fresh: self.model.fresh.clone(),
                ..self.first.clone()
            };
            let mut picked = picked.into_iter();
            for did in &self.did {
                let slide = match did {
                    Did::Type { .. } => picked.next().unwrap_or_default(),
                    _ => 0,
                };
                model.apply(self.made, did, slide);
            }
            all.push(model);
        }
        Some(all)
    }
}

/// 对法最多试这么多种。
const READINGS: usize = 256;

/// 成品里的每个字是谁：原件的第几个、编辑新打的第几个。全部接受以后看不见的没有。
///
/// 先核字和修订齐不齐：稿面上的字一个不多一个不少；作者没处置的每一笔，换上的字、要删的字都照样写着，没写的得在
/// `left`（列着没有带出去的标记）里。
pub fn atoms(
    model: &Model,
    made: &Made,
    out: &Reading,
    left: &[MarkId],
) -> Result<Vec<Option<Atom>>, String> {
    let text = model.paras.iter().flatten().copied();
    let mut text = text.filter(|one| !model.held(*one, left));
    let mut found = vec![None; out.letters.len()];
    let mut groups: Vec<(&Key, Vec<usize>)> = Vec::new();
    for (at, seen) in out.letters.iter().enumerate() {
        if seen.struck.is_some() {
            continue;
        }
        let pending = seen.added.as_ref().filter(|key| key.0 != EDITOR);
        if let Some(key) = pending.filter(|_| model.choice == AsMarks) {
            match groups.iter_mut().find(|one| one.0 == key) {
                Some(one) => one.1.push(at),
                None => groups.push((key, vec![at])),
            }
            continue;
        }
        let atom = text.next().ok_or("成品的正文比稿面多")?;
        if model.letter(made, atom) != seen.ch {
            return Err("成品的正文和稿面不是同样的字".into());
        }
        found[at] = Some(atom);
    }
    if text.next().is_some() {
        return Err("成品的正文比稿面少".into());
    }
    let mut used = BTreeSet::new();
    for (key, places) in groups {
        let open = |one: &&(usize, &Sugg)| one.1.state == State::Open && !used.contains(&one.0);
        let all: Vec<(usize, &Sugg)> = model.suggs.iter().enumerate().collect();
        let mut same = all.iter().filter(open);
        let same = same.find(|one| !one.1.reworded && one.1.key == *key);
        let again = || {
            let mut all = all.iter().filter(open);
            all.find(|one| one.1.reworded && one.1.key.0 == key.0)
        };
        let Some((nth, sugg)) = same.or_else(again) else {
            return Err("成品里多出一笔没处置的插入".into());
        };
        used.insert(*nth);
        if places.len() != sugg.added.len() {
            return Err("成品里一笔没处置的插入，字数和稿面上的不一样".into());
        }
        for (at, atom) in places.into_iter().zip(&sugg.added) {
            if model.letter(made, *atom) != out.letters[at].ch {
                return Err("成品里一笔没处置的插入，字和稿面上的不一样".into());
            }
            found[at] = Some(*atom);
        }
    }
    // 作者没处置的每一笔都要有着落。
    let written = |one: &&(usize, &Sugg)| one.1.state == State::Open && !left.contains(&one.1.mark);
    let all: Vec<(usize, &Sugg)> = model.suggs.iter().enumerate().collect();
    for (nth, sugg) in all.iter().filter(written) {
        if !sugg.added.is_empty() && !used.contains(nth) {
            return Err("作者没处置的一笔插入没有写出去，也没有列".into());
        }
    }
    // 他建议删掉、还在稿面上的字，照先后都写成他的删除。
    let mut names: Vec<&str> = model.suggs.iter().map(|one| &*one.key.0).collect();
    names.sort_unstable();
    names.dedup();
    for name in names {
        let mine = |atom: &&Atom| {
            let open = |one: &&Sugg| one.state == State::Open && !left.contains(&one.mark);
            let mut all = model.suggs.iter().filter(open);
            all.any(|one| {
                one.key.0 == name && one.removed.iter().any(|at| Atom::Old(*at) == **atom)
            })
        };
        let wanted: String = (model.paras.iter().flatten())
            .filter(mine)
            .map(|one| model.letter(made, *one))
            .collect();
        let struck = |seen: &&Seen| seen.struck.as_ref().is_some_and(|key| key.0 == name);
        let found: String = out
            .letters
            .iter()
            .filter(struck)
            .map(|one| one.ch)
            .collect();
        if model.choice == AsMarks && wanted != found {
            return Err("作者建议删掉的字没有照样写成删除，也没有列".into());
        }
    }
    Ok(found)
}

/// 交付清单里对这一条批注怎么说的。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Told {
    /// 说它还在，圈的地方可能不准。
    Range,
    /// 说它没有带出去，或者没有了。
    Gone,
    /// 列了，说的是别的。
    Other,
    None,
}

impl Told {
    fn name(self) -> &'static str {
        match self {
            Self::Range => "列了这一条圈不准",
            Self::Gone => "列的是这一条没带出去",
            Self::Other => "列了别的，没列这一条",
            Self::None => "清单空",
        }
    }
}

/// 清单里说的是不是这一条，连说的是什么一起认：说“圈的地方可能不准”的那一句，末尾引的话得一字不差是这条批注；
/// 说没有带出去的，得是这条批注的标记，或者引的整句就是它。
pub fn told(now: &Book, built: &Built, said: &str) -> Told {
    let mine = |mark: &MarkId| {
        now.marks.iter().any(|one| {
            one.id == *mark && one.kind == MarkKind::Comment && one.body.as_deref() == Some(said)
        })
    };
    let range = |one: &&ai7_docx::export::Lost| {
        let quoted = one.body.rsplit_once("批注：").map(|one| one.1);
        one.author.is_empty() && one.body.contains("圈的地方可能") && quoted == Some(said)
    };
    let gone = |one: &&ai7_docx::export::Lost| !one.author.is_empty() && one.body == said;
    if built.lost.iter().any(|one| range(&one)) {
        Told::Range
    } else if built.lost.iter().any(|one| gone(&one))
        || built.left_out.iter().any(|one| mine(&one.0))
    {
        Told::Gone
    } else if built.lost.is_empty() && built.left_out.is_empty() {
        Told::None
    } else {
        Told::Other
    }
}

/// 成品里说着这句话的那条批注圈着第几个字到第几个字。引用没了的不算还在。末尾可以多一个短号。
fn span_of(out: &Reading, said: &str) -> Option<std::ops::Range<usize>> {
    out.said.iter().find_map(|(id, words)| {
        let rest = words.strip_prefix(said)?;
        let code = rest
            .strip_prefix('〔')
            .and_then(|one| one.strip_suffix('〕'));
        let coded =
            code.is_some_and(|one| !one.is_empty() && one.chars().all(|one| one.is_ascii_digit()));
        let (start, end) = out.spans.get(id).copied()?;
        let all = start?..end?.max(start?);
        ((rest.is_empty() || coded) && out.cited.contains(id)).then_some(all)
    })
}

/// 一条批注核下来，还没有看清单。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Verdict {
    /// 对、少圈、多圈、夹着别的字、批注没了。“夹着别的字”要清单里列了这一条圈不准才算对。
    pub kind: &'static str,
    /// 现在圈着的字。
    pub circle: String,
    pub less: String,
    pub more: String,
    /// 原来圈着、现在还在的字，头一个和末一个在成品的第几个。
    pub hull: Option<(usize, usize)>,
}

impl Verdict {
    pub fn ok(&self, told: Told) -> bool {
        self.kind == "对" || self.kind == "夹着别的字" && told == Told::Range
    }
}

/// `atoms` 是成品里每个字是谁，`model` 是同一种对法下的稿面。
///
/// 编辑新打的字不是一概圈不圈都行：整笔圈着的一笔改写时添的，要跟着圈；顶掉圈外的字换上的、两边都挨着圈外的字的，
/// 不许圈进来；夹在圈着的字中间的自然在圈里；正好贴着圈边的两可。
pub fn judge(
    made: &Made,
    model: &Model,
    out: &Reading,
    atoms: &[Option<Atom>],
    comment: usize,
) -> Verdict {
    let (said, members) = &made.circles[comment];
    let seen: Vec<usize> = (0..atoms.len()).filter(|at| atoms[*at].is_some()).collect();
    let member = |atom: &Atom| matches!(atom, Atom::Old(one) if members.contains(one));
    let mine = |at: &usize| atoms[*at].as_ref().is_some_and(member);
    let left: Vec<usize> = seen.iter().copied().filter(mine).collect();
    // 同一段里前后挨着的不是新打的字，各是不是圈着的。
    let beside = |at: usize, forward: bool| -> bool {
        let line = out.ends.partition_point(|end| *end <= at);
        let (from, to) = (
            line.checked_sub(1).map_or(0, |one| out.ends[one]),
            out.ends.get(line).copied().unwrap_or(atoms.len()),
        );
        let old = |at: &usize| matches!(atoms[*at], Some(Atom::Old(_)));
        let near = match forward {
            true => (at + 1..to).find(old),
            false => (from..at).rev().find(old),
        };
        near.is_some_and(|at| mine(&at))
    };
    // 新打的字：一定得圈着的、一定不能圈的。
    let whole = |sugg: usize| {
        let was = &model.suggs[sugg].was;
        !was.is_empty() && was.iter().all(|one| members.contains(one))
    };
    let apart = |sugg: usize| {
        !model.suggs[sugg]
            .was
            .iter()
            .any(|one| members.contains(one))
    };
    let new = |at: &usize| match atoms[*at] {
        Some(Atom::New(one)) => model.born.get(one),
        _ => None,
    };
    let must = |at: &usize| matches!(new(at), Some(Born::Reworded(sugg)) if whole(*sugg));
    // 同一段里往前、往后头一个不是新打的字，是原件的第几个。
    let old_beside = |at: usize, forward: bool| -> Option<usize> {
        let line = out.ends.partition_point(|end| *end <= at);
        let (from, to) = (
            line.checked_sub(1).map_or(0, |one| out.ends[one]),
            out.ends.get(line).copied().unwrap_or(atoms.len()),
        );
        let old = |at: usize| match atoms[at] {
            Some(Atom::Old(one)) => Some(one),
            _ => None,
        };
        match forward {
            true => (at + 1..to).find_map(old),
            false => (from..at).rev().find_map(old),
        }
    };
    let never = |at: &usize| {
        // 夹在圈着的字中间的（整行新添的一段也算），自然在圈里。
        if left.first() < Some(at) && Some(at) < left.last() {
            return false;
        }
        let lone = !beside(*at, false) && !beside(*at, true);
        match new(at) {
            Some(Born::Typed(over)) => {
                // 前后两个旧字中间顶掉的旧字里有圈着的：换上的这一截里哪个字顶的是哪个，光看稿面分不出，两可。
                // 到了段首、段尾的，算到原件里那一段的头、尾为止。
                let bounds = |old: usize| {
                    let ends = &made.reading.ends;
                    let line = ends.partition_point(|end| *end <= old);
                    let from = line.checked_sub(1).map_or(0, |one| ends[one]);
                    (from, ends.get(line).copied().unwrap_or(old + 1))
                };
                let between = match (old_beside(*at, false), old_beside(*at, true)) {
                    (Some(low), Some(high)) => low + 1..high,
                    (None, Some(high)) => bounds(high).0..high,
                    (Some(low), None) => low + 1..bounds(low).1,
                    // 这一段里一个旧字也没剩：顶掉的是原件里的一整段，照被顶掉的头一个字找到那一段。
                    (None, None) => {
                        let first = over.iter().find_map(|one| match one {
                            Atom::Old(old) => Some(*old),
                            Atom::New(_) => None,
                        });
                        first.map_or(0..0, |old| bounds(old).0..bounds(old).1)
                    }
                };
                let mixed = between.into_iter().any(|one| members.contains(&one));
                let old: Vec<&Atom> = (over.iter())
                    .filter(|one| matches!(one, Atom::Old(_)))
                    .collect();
                match old.is_empty() {
                    _ if mixed => false,
                    true => lone,
                    false => !old.iter().any(|one| member(one)),
                }
            }
            Some(Born::Reworded(sugg)) => apart(*sugg) && lone,
            None => false,
        }
    };
    let found = span_of(out, said);
    let inside: Vec<usize> = match &found {
        Some(all) => seen.iter().copied().filter(|at| all.contains(at)).collect(),
        None => Vec::new(),
    };
    let words = |all: &[usize]| all.iter().map(|at| out.letters[*at].ch).collect::<String>();
    let wanted = seen.iter().copied().filter(|at| mine(at) || must(at));
    let less: Vec<usize> = wanted.filter(|at| !inside.contains(at)).collect();
    let other = |at: &usize| matches!(atoms[*at], Some(Atom::Old(one)) if !members.contains(&one));
    let more: Vec<usize> = (inside.iter().copied())
        .filter(|at| other(at) || never(at))
        .collect();
    let between = |at: &usize| other(at) && left.first() < Some(at) && Some(at) < left.last();
    let none = left.is_empty() && !seen.iter().any(must);
    let kind = match (found.is_some(), none) {
        (_, true) if more.is_empty() => "对",
        (_, true) => "多圈",
        (false, false) => "批注没了",
        _ if !less.is_empty() => "少圈",
        _ if more.is_empty() => "对",
        _ if more.iter().all(between) => "夹着别的字",
        _ => "多圈",
    };
    Verdict {
        kind,
        circle: words(&inside),
        less: words(&less),
        more: words(&more),
        hull: left.first().copied().zip(left.last().copied()),
    }
}

/// 转成标记收、这条批注的标记位置又都是认准的：标记盖着的正好是原来圈着、现在还在稿面上的字（中间可以有新打的），
/// 稿面上圈着哪里编辑看得见，没有说不准的。只看话一样、位置认准还不够，盖着的字也得对得上。
fn sure(made: &Made, model: &Model, now: &Book, comment: usize, left: &[MarkId]) -> bool {
    let (said, members) = &made.circles[comment];
    let mut mine = now
        .marks
        .iter()
        .filter(|one| one.kind == MarkKind::Comment && one.body.as_deref() == Some(&**said));
    if now.choice != AsMarks || !mine.clone().all(|one| one.placed) {
        return false;
    }
    let mut covered = BTreeSet::new();
    for mark in mine.by_ref() {
        let Some(para) = now
            .paragraphs
            .iter()
            .position(|one| one.id == mark.paragraph)
        else {
            return false;
        };
        let all = model.paras[para].iter();
        covered.extend(
            all.take(mark.end as usize)
                .skip(mark.start as usize)
                .copied(),
        );
    }
    let member = |atom: &Atom| matches!(atom, Atom::Old(one) if members.contains(one));
    let text = model.paras.iter().flatten();
    let wanted: BTreeSet<Atom> = (text.copied())
        .filter(|one| member(one) && !model.held(*one, left))
        .collect();
    let old = covered.iter().filter(|one| matches!(one, Atom::Old(_)));
    !wanted.is_empty() && old.copied().collect::<BTreeSet<_>>() == wanted
}

/// 一例：做哪几步。`library`：收回再导的那一遍，收回来的稿子真放进书库再取出来导；别的收稿以后直接导。
#[derive(Clone, Debug)]
pub struct Case {
    pub name: String,
    pub steps: Vec<Step>,
    pub library: bool,
}

/// 不对的一条。
#[derive(Clone, Debug)]
pub struct Row {
    pub shape: &'static str,
    pub choice: RevisionChoice,
    pub case: String,
    pub shows: &'static str,
    /// 第几遍导出。
    pub round: u8,
    pub said: String,
    pub wrong: String,
}

impl Row {
    pub fn show(&self) -> String {
        let choice = match self.choice {
            AsMarks => "转标记",
            IntoText => "并正文",
        };
        format!(
            "{} | {choice} | {} | {} | 第{}遍 | {} | {}",
            self.shape, self.case, self.shows, self.round, self.said, self.wrong
        )
    }
}

/// 走了几例、跳过几例各为什么、收回再导了几例、核了几条批注，哪几条不对。
#[derive(Default, Debug)]
pub struct Swept {
    pub cases: usize,
    pub skipped: BTreeMap<String, usize>,
    pub again: usize,
    pub checked: usize,
    pub rows: Vec<Row>,
}

impl Swept {
    pub fn add(&mut self, other: Self) {
        self.cases += other.cases;
        self.again += other.again;
        self.checked += other.checked;
        self.rows.extend(other.rows);
        for (why, count) in other.skipped {
            *self.skipped.entry(why).or_default() += count;
        }
    }
}

fn snapshot(desk: &Desk) -> String {
    let mut marks: Vec<String> = (desk.marks().iter())
        .map(|one| {
            format!(
                "{} {:?} {:?} {} {} {} {} {:?}",
                one.id,
                one.kind,
                one.state,
                one.placed,
                one.position.paragraph,
                one.position.start,
                one.position.end,
                one.replacement
            )
        })
        .collect();
    marks.sort();
    let text: Vec<String> = (desk.paragraphs().iter())
        .map(|one| format!("{} {}", one.id, one.text))
        .collect();
    format!("{text:?}{marks:?}")
}

fn refused(why: Failed) -> String {
    match why {
        Failed::Blocked(one) => format!("整份导不出：{:?} {}", one.why, one.detail),
        Failed::Refused { why, detail } => format!("整份导不出：{why:?} {detail}"),
        Failed::Cancelled => "整份导不出：取消".into(),
    }
}

/// 产品看得到的全部：每一段是原件的第几段（新段没有）、现在的字，每条标记现在的样子。两种改法做完这一串一样的，
/// 产品分不出来。
pub fn seen(book: &Book, now: &Book) -> String {
    let nth = |id| book.paragraphs.iter().position(|one| one.id == id);
    let place = |id| now.paragraphs.iter().position(|one| one.id == id);
    let text: Vec<String> = (now.paragraphs.iter())
        .map(|one| format!("{:?} {}", nth(one.id), one.text))
        .collect();
    let mut marks: Vec<String> = (now.marks.iter())
        .map(|one| {
            format!(
                "{:?} {:?} {:?} {} {:?} {} {} {:?} {:?} {:?} {}",
                one.imported.map(|one| one.which),
                one.kind,
                one.state,
                one.placed,
                place(one.paragraph),
                one.start,
                one.end,
                one.replacement,
                one.body,
                one.source,
                one.replies.len()
            )
        })
        .collect();
    marks.sort();
    format!("{text:?}{marks:?}")
}

/// 一种小稿、一种收法，把几例都走一遍。
pub fn sweep(shape: &Shape, choice: RevisionChoice, cases: &[Case]) -> Swept {
    let made = shape.make();
    let book = Book::open(made.bytes.clone(), choice);
    let mut out = Swept::default();
    // 只做一步的各例做完以后产品看到的样子。两步做完和其中哪一例一模一样的，产品分不出是哪一种，照那一步判：
    // 判词不能因为用例知道实际按了哪几个键就不一样。
    let mut plainer: HashMap<String, (Model, Vec<Did>)> = HashMap::new();
    let mut held: Option<(Library, Desk, String)> = None;
    // 排查用：`AI7_CASE` 设了的，只走名字里有它的那几例。
    let only = std::env::var("AI7_CASE").ok();
    for case in cases {
        if only
            .as_ref()
            .is_some_and(|only| !case.name.contains(&**only))
        {
            continue;
        }
        let (_, desk, _) = held.get_or_insert_with(|| {
            let library = stock(&book);
            let desk = library.desk();
            let clean = snapshot(&desk);
            (library, desk, clean)
        });
        let mut play = Play::new(desk, &made, shape, &book);
        let done = case.steps.iter().try_for_each(|one| play.step(one));
        match done {
            Err(why) => *out.skipped.entry(why.name()).or_default() += 1,
            Ok(()) => {
                out.cases += 1;
                let now = desk.book(&book, None);
                let key = seen(&book, &now);
                if case.steps.len() == 1 {
                    let one = (play.model.clone(), play.did.clone());
                    plainer.entry(key.clone()).or_insert(one);
                }
                if let Some((model, did)) = plainer.get(&key).filter(|_| case.steps.len() > 1) {
                    (play.model, play.did) = (model.clone(), did.clone());
                }
                for (options, shows) in [(SHOWN, "显示修订"), (PLAIN, "不显示修订")] {
                    let mut row = |round: u8, said: &str, wrong: String| {
                        out.rows.push(Row {
                            shape: shape.name,
                            choice,
                            case: case.name.clone(),
                            shows,
                            round,
                            said: said.to_string(),
                            wrong,
                        });
                    };
                    let again = (!shape.heavy).then_some(case.library);
                    let (checked, back) = check(&play, &now, options, again, &mut row);
                    out.checked += checked;
                    out.again += usize::from(back);
                }
            }
        }
        // 退回原样；退不回去的，这个书库不再用。
        while desk.undo() {}
        let (_, desk, clean) = held.as_ref().unwrap();
        if snapshot(desk) != *clean {
            let (_, desk, _) = held.take().unwrap();
            desk.close();
        }
    }
    if let Some((_, desk, _)) = held {
        desk.close();
    }
    out
}

/// 导一种，每条批注都核；`again` 有的收回来再导一遍、再核（真放进书库的是真）。返回核了几条、收回再导了没有。
fn check(
    play: &Play<'_>,
    now: &Book,
    options: ExportOptions,
    again: Option<bool>,
    row: &mut dyn FnMut(u8, &str, String),
) -> (usize, bool) {
    let made = play.made;
    let built = match now.build(options) {
        Ok(built) => built,
        Err(why) => {
            row(1, "", refused(why));
            return (1, false);
        }
    };
    let first = read(&built.bytes);
    let left: Vec<MarkId> = built.left_out.iter().map(|one| one.0).collect();
    let wrong = first_pass(play, now, &built, &first, &left);
    // 排查用：不对的把成品排出来看。
    if !wrong.is_empty() && std::env::var_os("AI7_SWEEP_SHOW").is_some() {
        let texts: Vec<&str> = now.paragraphs.iter().map(|one| &*one.text).collect();
        eprintln!("成品 {}\n稿面 {texts:?}", first.show());
        for one in &now.marks {
            let para = now
                .paragraphs
                .iter()
                .position(|two| two.id == one.paragraph);
            eprintln!(
                "  标记 {:?} {:?} 认准={} 第{para:?}段 {}..{} 换上={:?} 话={:?}",
                one.kind, one.state, one.placed, one.start, one.end, one.replacement, one.body
            );
        }
    }
    for wrong in wrong {
        row(1, &wrong.0, wrong.1);
    }
    let Some(library) = again else {
        return (made.circles.len(), false);
    };
    // 当新书收回来，什么也不改，照同样的选项再导。
    let ledger: Vec<_> = sent(&built).collect();
    let back = Book::back(built.bytes.clone(), now.choice, &ledger);
    let next = match library {
        true => {
            let library = stock(&back);
            let desk = library.desk();
            let next = desk.book(&back, None);
            desk.close();
            next
        }
        false => back,
    };
    let rebuilt = match next.build(options) {
        Ok(built) => built,
        Err(why) => {
            row(2, "", refused(why));
            return (made.circles.len() + 1, true);
        }
    };
    for (said, wrong) in second_pass(made, &first, &read(&rebuilt.bytes)) {
        row(2, &said, wrong);
    }
    (made.circles.len() * 2, true)
}

/// 别的一种对法：稿面，和照它认下来成品里每个字是谁。
type Other<'a> = (&'a Model, Vec<Option<Atom>>);

/// 头一遍：字和修订齐不齐，每条批注圈得对不对、该列的列了没有。返回不对的各条：哪条批注、怎么不对。
pub fn first_pass(
    play: &Play<'_>,
    now: &Book,
    built: &Built,
    out: &Reading,
    left: &[MarkId],
) -> Vec<(String, String)> {
    let made = play.made;
    let mut wrong = Vec::new();
    let truth = match atoms(&play.model, made, out, left) {
        Ok(atoms) => atoms,
        Err(why) => return vec![(String::new(), why)],
    };
    // 别的对法：字都一样，所以认字不会不成；认不成的是修订对不上，前面已经报了。
    let readings = play.readings();
    let others: Option<Vec<Other<'_>>> = readings.as_ref().map(|all| {
        let each = all.iter().skip(1);
        each.filter_map(|model| Some((model, atoms(model, made, out, left).ok()?)))
            .collect()
    });
    // 稿面和刚收进来时一字不差，作者的每一笔也没动过（把一个字换成了一样的字）：产品看不出动过，照没动过判。
    // 原样圈着就对，不用列；圈偏了照样是错。
    let plain = match untouched(play) {
        true => atoms(&play.first, made, out, left).ok(),
        false => None,
    };
    for (comment, (said, _)) in made.circles.iter().enumerate() {
        let said_as = told(now, built, said);
        // 批注圈着的字所在的那几段没动过（段号还在，字一个不差，作者的修订也都没动）：别的段怎么拆、怎么并，产品
        // 看不出这几段动过，照没动过判。原样圈着就对，不用列；圈偏了照样是错。标记认准了位置的不走这条近路。
        let calm =
            calm(play, now, comment).filter(|_| !sure(made, &play.model, now, comment, left));
        if let Some((model, atoms)) = calm
            .and_then(|model| Some((atoms(&model, made, out, left).ok()?, model)))
            .map(|one| (one.1, one.0))
        {
            let verdict = judge(made, &model, out, &atoms, comment);
            if !verdict.ok(said_as) {
                let why = format!(
                    "批注所在的段和原件一字不差，照没动过看，{}：圈着「{}」，少「{}」，多「{}」，{}",
                    verdict.kind,
                    verdict.circle,
                    verdict.less,
                    verdict.more,
                    said_as.name()
                );
                wrong.push((said.clone(), why));
            }
            continue;
        }
        // 标记的位置认准了、盖着的正是还在的那几个字的，稿面上圈着哪里编辑看得见，照做过的改动判，不走这条近路。
        if let Some(plain) =
            (plain.as_ref()).filter(|_| !sure(made, &play.model, now, comment, left))
        {
            let verdict = judge(made, &play.first, out, plain, comment);
            if !verdict.ok(said_as) {
                let why = format!(
                    "稿面和原件一字不差，照没动过看，{}：圈着「{}」，少「{}」，多「{}」，{}",
                    verdict.kind,
                    verdict.circle,
                    verdict.less,
                    verdict.more,
                    said_as.name()
                );
                wrong.push((said.clone(), why));
            }
            continue;
        }
        let verdict = judge(made, &play.model, out, &truth, comment);
        let show = |verdict: &Verdict| {
            let kind = match verdict.kind {
                "夹着别的字" => "夹着别的字没列",
                kind => kind,
            };
            format!(
                "{kind}：圈着「{}」，少「{}」，多「{}」，{}",
                verdict.circle,
                verdict.less,
                verdict.more,
                said_as.name()
            )
        };
        if sure(made, &play.model, now, comment, left) {
            if !verdict.ok(said_as) {
                wrong.push((said.clone(), show(&verdict)));
            }
            continue;
        }
        let Some(others) = &others else {
            let why = format!("没判：说得通的对法超过 {READINGS} 种，试不完");
            wrong.push((said.clone(), why));
            continue;
        };
        // 别的对法里，原来圈着的字落在不一样的地方：光看稿面分不出该圈哪里，要列。成品碰巧圈对了也一样。
        let all: Vec<Verdict> = (others.iter())
            .map(|(model, atoms)| judge(made, model, out, atoms, comment))
            .collect();
        // 列了的：照别的讲得通的讲法（相同的字里哪几个是原来的换一种认法，比如拆段拆在了另一个一样的字前面、删掉的
        // 是另一个一样的字）圈对了，也算圈在一种对法上。没列的不看这个；没有相同的字的，讲法只有一种。
        // 再不行，试少认一个旧字的讲法（那个字算删了又打的），可是只认“字留在自己那一段里更多”的那种：段号还在的
        // 每一段，认回自己原来那一段的字一段也不比照实的讲法少，至少有一段更多。（产品先认段号：一段里的字能算是
        // 它自己原来的，就不算是别的段搬来的。）别的少认旧字的讲法不算，不然列了就什么圈法都说得通。
        let retold = || {
            let own = |model: &Model| -> Vec<usize> {
                let each = now.paragraphs.iter().enumerate().map(|(at, one)| {
                    let Some(was) = play.home.iter().position(|id| *id == one.id) else {
                        return 0;
                    };
                    let mine = &play.first.paras[was];
                    let all = model.paras.get(at).into_iter().flatten();
                    all.filter(|atom| mine.contains(atom)).count()
                });
                each.collect()
            };
            let real = own(&play.model);
            let fits = |less: bool| {
                retold(play, less).iter().any(|model| {
                    let kept = own(model);
                    let more = kept.iter().zip(&real).all(|(one, two)| one >= two)
                        && kept.iter().zip(&real).any(|(one, two)| one > two);
                    if less && !more {
                        return false;
                    }
                    let atoms = atoms(model, made, out, left).ok();
                    atoms.is_some_and(|atoms| judge(made, model, out, &atoms, comment).ok(said_as))
                })
            };
            said_as == Told::Range && (fits(false) || fits(true))
        };
        if all.iter().all(|one| one.hull == verdict.hull) {
            if !verdict.ok(said_as) && !retold() {
                wrong.push((said.clone(), show(&verdict)));
            }
            continue;
        }
        let fits = verdict.ok(said_as) || all.iter().any(|one| one.ok(said_as)) || retold();
        match (said_as == Told::Range, fits) {
            (true, true) => {}
            (true, false) => wrong.push((
                said.clone(),
                format!(
                    "列了，可是哪种对法都说不通。照做过的改动看，{}",
                    show(&verdict)
                ),
            )),
            // 稿面上改动最少的讲法（留下的旧字最多）只有一种圈法，成品又照它圈对了：不用列。实际做的那一步换一个
            // 位置做也出同样的稿面，可那是改动更多的讲法（两个字换成一个，照稿面看只是删了一个字）。
            (false, _) if lean(play, out, left, comment, said_as) => {}
            (false, _) => wrong.push((
                said.clone(),
                format!(
                    "说不准的没有列（有相同的字，分不出该圈哪里；成品照{}）。照做过的改动看，{}",
                    if fits {
                        "其中一种对法说得通"
                    } else {
                        "哪种对法都说不通"
                    },
                    show(&verdict)
                ),
            )),
        }
    }
    wrong
}

/// 稿面上改动最少的各种讲法都圈在同一处，成品照它们个个都算圈对了。挪过段的、有作者修订的小稿不看（没有）。
fn lean(play: &Play<'_>, out: &Reading, left: &[MarkId], comment: usize, said_as: Told) -> bool {
    let made = play.made;
    let Some(all) = leanest(play).filter(|all| !all.is_empty()) else {
        return false;
    };
    let verdicts: Vec<Verdict> = (all.iter())
        .filter_map(|model| {
            let atoms = atoms(model, made, out, left).ok()?;
            Some(judge(made, model, out, &atoms, comment))
        })
        .collect();
    verdicts.len() == all.len()
        && verdicts.windows(2).all(|pair| pair[0].hull == pair[1].hull)
        && verdicts.iter().all(|one| one.ok(said_as))
}

/// 改动最少的讲法：原件稿面的字和现稿的字照先后对，留下的旧字最多的各种对法，各是一份稿面（没对上的现稿的字算
/// 新打的）。挪过段的、有作者修订的、对法太多的没有。
pub fn leanest(play: &Play<'_>) -> Option<Vec<Model>> {
    let (made, now) = (play.made, &play.model);
    let moved = play.did.iter().any(|one| matches!(one, Did::Move { .. }));
    if moved || !play.first.suggs.is_empty() {
        return None;
    }
    let old: Vec<Atom> = play.first.paras.iter().flatten().copied().collect();
    let new: Vec<(usize, usize)> = (now.paras.iter().enumerate())
        .flat_map(|(para, all)| (0..all.len()).map(move |at| (para, at)))
        .collect();
    let same = |i: usize, j: usize| {
        play.first.letter(made, old[i]) == now.letter(made, now.paras[new[j].0][new[j].1])
    };
    let (n, m) = (old.len(), new.len());
    // 从第 i 个旧字、第 j 个新字起，最多能对上几个。
    let mut most = vec![vec![0_usize; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            let skip = most[i + 1][j].max(most[i][j + 1]);
            most[i][j] = match same(i, j) {
                true => skip.max(most[i + 1][j + 1] + 1),
                false => skip,
            };
        }
    }
    let mut found: BTreeSet<Vec<(usize, usize)>> = BTreeSet::new();
    let mut stack = vec![(0, 0, Vec::new())];
    let mut steps = 0;
    while let Some((i, j, pairs)) = stack.pop() {
        steps += 1;
        if steps > READINGS * 256 {
            return None;
        }
        if i == n || j == m {
            found.insert(pairs);
            continue;
        }
        if same(i, j) && most[i + 1][j + 1] + 1 == most[i][j] {
            let mut pairs = pairs.clone();
            pairs.push((i, j));
            stack.push((i + 1, j + 1, pairs));
        }
        if most[i + 1][j] == most[i][j] {
            stack.push((i + 1, j, pairs.clone()));
        }
        if most[i][j + 1] == most[i][j] {
            stack.push((i, j + 1, pairs));
        }
    }
    let models = found.into_iter().map(|pairs| {
        let mut model = now.clone();
        for (j, spot) in new.iter().enumerate() {
            let old = pairs.iter().find(|one| one.1 == j).map(|one| old[one.0]);
            let letter = now.letter(made, now.paras[spot.0][spot.1]);
            model.paras[spot.0][spot.1] = old.unwrap_or_else(|| {
                model.fresh.push(letter);
                Atom::New(model.fresh.len() - 1)
            });
        }
        model
    });
    Some(models.collect())
}

/// 别的讲得通的讲法：稿面上的字一个不变，只是相同的字里哪几个是原来的、哪几个是新打的换一种认法。原来的字留下
/// 几个不变，还照原来的先后；作者的修订碰过的字不动。`less`：每一种字也试少认一个旧的。太多的不试。
pub fn retold(play: &Play<'_>, less: bool) -> Vec<Model> {
    let (made, now) = (play.made, &play.model);
    // 作者的修订碰过的字。
    let bound: BTreeSet<Atom> = (now.suggs.iter())
        .flat_map(|one| {
            let old = one.removed.iter().chain(&one.was).map(|at| Atom::Old(*at));
            old.chain(one.added.iter().copied()).collect::<Vec<_>>()
        })
        .collect();
    let free = |atom: &Atom| !bound.contains(atom);
    let mut letters: BTreeSet<char> = BTreeSet::new();
    let places: Vec<(usize, usize)> = (now.paras.iter().enumerate())
        .flat_map(|(para, all)| (0..all.len()).map(move |at| (para, at)))
        .filter(|(para, at)| free(&now.paras[*para][*at]))
        .collect();
    letters.extend(
        places
            .iter()
            .map(|(para, at)| now.letter(made, now.paras[*para][*at])),
    );
    // 从 `all` 里照先后挑 `count` 个的各种挑法。
    fn picks(all: usize, count: usize) -> Vec<Vec<usize>> {
        let mut out = vec![Vec::new()];
        for at in 0..all {
            let more: Vec<Vec<usize>> = (out.iter())
                .filter(|one| one.len() < count)
                .map(|one| one.iter().copied().chain([at]).collect())
                .collect();
            out.retain(|one| one.len() + (all - at - 1) >= count);
            out.extend(more);
        }
        out.retain(|one| one.len() == count);
        out
    }
    let mut out = vec![now.clone()];
    for letter in letters {
        let spots: Vec<(usize, usize)> = (places.iter().copied())
            .filter(|(para, at)| now.letter(made, now.paras[*para][*at]) == letter)
            .collect();
        let atom = |spot: &(usize, usize)| now.paras[spot.0][spot.1];
        let kept = spots
            .iter()
            .filter(|one| matches!(atom(one), Atom::Old(_)))
            .count();
        let typed: Vec<Atom> = (spots.iter().map(atom))
            .filter(|one| matches!(one, Atom::New(_)))
            .collect();
        let pool: Vec<Atom> = (play.first.paras.iter().flatten().copied())
            .filter(|one| free(one) && play.first.letter(made, *one) == letter)
            .collect();
        if kept > pool.len() {
            continue;
        }
        // `less`：这一种字也试少认一个旧的。
        let mut deals: Vec<(Vec<usize>, Vec<usize>)> = Vec::new();
        for kept in [Some(kept), kept.checked_sub(1).filter(|_| less)]
            .into_iter()
            .flatten()
        {
            let (whos, wheres) = (picks(pool.len(), kept), picks(spots.len(), kept));
            for who in &whos {
                deals.extend(wheres.iter().map(|place| (who.clone(), place.clone())));
            }
        }
        if out.len().saturating_mul(deals.len()) > READINGS * 16 {
            return Vec::new();
        }
        let mut next = Vec::new();
        for model in &out {
            {
                for (who, place) in &deals {
                    let mut model = model.clone();
                    let (mut old, mut new) = (who.iter(), typed.iter());
                    for (nth, spot) in spots.iter().enumerate() {
                        let one = match place.contains(&nth) {
                            true => old.next().map(|at| pool[*at]),
                            false => new.next().copied(),
                        };
                        // 新打的不够用的，添一个。
                        model.paras[spot.0][spot.1] = one.unwrap_or_else(|| {
                            model.fresh.push(letter);
                            Atom::New(model.fresh.len() - 1)
                        });
                    }
                    next.push(model);
                }
            }
        }
        out = next;
    }
    out
}

/// 一条批注圈着的字所在的那几段都没动过：段号还在，字和刚收进来时一个不差，作者的每一笔修订也没有动过。这时
/// 产品看到的这几段和原件一样，照“这几段的字就是原来那几个”讲：返回这样讲的稿面，别处碰巧算成这几个字的，当新打的。
/// 整页都没动过的另有 [`untouched`]。
pub fn calm(play: &Play<'_>, now: &Book, comment: usize) -> Option<Model> {
    let made = play.made;
    let members = &made.circles[comment].1;
    let member = |atom: &Atom| matches!(atom, Atom::Old(one) if members.contains(one));
    let homes: Vec<usize> = (0..play.first.paras.len())
        .filter(|para| play.first.paras[*para].iter().any(member))
        .collect();
    let pending = |model: &Model| -> Vec<(State, Vec<char>)> {
        let each = model.suggs.iter().map(|one| {
            let words = one.added.iter().map(|atom| model.letter(made, *atom));
            (one.state, words.collect())
        });
        each.collect()
    };
    if homes.is_empty() || pending(&play.model) != pending(&play.first) {
        return None;
    }
    let mut model = play.model.clone();
    let mut changed = false;
    for was in homes {
        let id = play.home.get(was)?;
        let at = now.paragraphs.iter().position(|one| one.id == *id)?;
        if play.first.text(made, was) != play.model.text(made, at) {
            return None;
        }
        let old = play.first.paras[was].clone();
        if model.paras[at] == old {
            continue;
        }
        changed = true;
        for para in 0..model.paras.len() {
            for nth in 0..model.paras[para].len() {
                let atom = model.paras[para][nth];
                if para != at && old.contains(&atom) {
                    let letter = model.letter(made, atom);
                    model.fresh.push(letter);
                    model.paras[para][nth] = Atom::New(model.fresh.len() - 1);
                }
            }
        }
        model.paras[at] = old;
    }
    changed.then_some(model)
}

/// 稿面和刚收进来时一字不差，作者的每一笔修订也都没有动过。
fn untouched(play: &Play<'_>) -> bool {
    let made = play.made;
    let text = |model: &Model| -> Vec<Vec<char>> {
        (0..model.paras.len())
            .map(|para| model.text(made, para))
            .collect()
    };
    let pending = |model: &Model| -> Vec<(State, Vec<char>)> {
        let each = model.suggs.iter().map(|one| {
            let words = one.added.iter().map(|atom| model.letter(made, *atom));
            (one.state, words.collect())
        });
        each.collect()
    };
    text(&play.model) == text(&play.first) && pending(&play.model) == pending(&play.first)
}

/// 导入时按作者的修订写的说明，这样开头的是“删掉了这一段”一类。
const GONE: &str = "作者删掉了这";

/// 收回再导的那一遍：什么也没有改，字一个不多一个不少，头一遍圈着的都还圈着，没有多圈。
///
/// 只有一种变化另算：头一遍里编辑整段删掉的字（挪段写成前面插一段、后面删一段），转成标记收回来成了一句说明，
/// 那一段回到正文里。回到正文的每个字都得在“作者删掉了这一段。”那条说明的圈里；别的对不上的都算错。
pub fn second_pass(made: &Made, first: &Reading, second: &Reading) -> Vec<(String, String)> {
    let chars = |all: &Reading, seen: bool| -> Vec<(usize, char)> {
        let all = all.letters.iter().enumerate();
        let all = all.filter(|(_, one)| !seen || one.struck.is_none());
        all.map(|(at, one)| (at, one.ch)).collect()
    };
    let same = |one: &[(usize, char)], two: &[(usize, char)]| {
        one.len() == two.len() && one.iter().zip(two).all(|(one, two)| one.1 == two.1)
    };
    // 第二遍的每个字是头一遍的第几个：连删掉的一起一个对一个；头一遍删掉的第二遍都不在了的，看得见的一个对一个。
    let (whole, seen) = (chars(first, false), chars(first, true));
    let again = chars(second, false);
    let from: Vec<usize> = if same(&whole, &again) {
        whole.iter().map(|one| one.0).collect()
    } else if same(&seen, &again) {
        seen.iter().map(|one| one.0).collect()
    } else {
        return vec![(String::new(), "收回再导，字变了".into())];
    };
    let mut wrong = Vec::new();
    let notes: Vec<std::ops::Range<usize>> = (second.said.iter())
        .filter(|one| one.1.starts_with(GONE) && second.cited.contains(one.0))
        .filter_map(|one| {
            let (start, end) = second.spans.get(one.0).copied()?;
            Some(start?..end?)
        })
        .collect();
    let (mut back, mut struck) = (String::new(), String::new());
    for (now, was) in from.iter().enumerate() {
        let (one, two) = (&first.letters[*was], &second.letters[now]);
        match (one.struck.as_ref(), two.struck.is_some()) {
            (None, true) => struck.push(two.ch),
            (Some(key), false) => {
                let told = key.0 == EDITOR && notes.iter().any(|one| one.contains(&now));
                if !told {
                    back.push(two.ch);
                }
            }
            _ => {}
        }
    }
    if !struck.is_empty() {
        wrong.push((String::new(), format!("收回再导，「{struck}」给划掉了")));
    }
    if !back.is_empty() {
        let why = format!("收回再导，删掉的「{back}」回到了正文里，没有“删掉了这一段”的说明");
        wrong.push((String::new(), why));
    }
    for (said, _) in &made.circles {
        let (was, now) = (span_of(first, said), span_of(second, said));
        let (Some(was), now) = (was, now) else {
            continue;
        };
        let Some(now) = now else {
            wrong.push((said.clone(), "收回再导，批注没了".into()));
            continue;
        };
        let seen = |at: &usize| second.letters[*at].struck.is_none();
        let wanted: Vec<usize> = (0..from.len())
            .filter(|at| seen(at) && was.contains(&from[*at]))
            .collect();
        let found: Vec<usize> = (0..from.len())
            .filter(|at| seen(at) && now.contains(at))
            .collect();
        let words = |all: &mut dyn Iterator<Item = &usize>| -> String {
            all.map(|at| second.letters[*at].ch).collect()
        };
        let less = words(&mut wanted.iter().filter(|at| !found.contains(at)));
        let more = words(&mut found.iter().filter(|at| !wanted.contains(at)));
        if !less.is_empty() || !more.is_empty() {
            let why = format!("收回再导，圈变了：少「{less}」，多「{more}」");
            wrong.push((said.clone(), why));
        }
    }
    wrong
}

/// 十九种小稿。头十种是只读核查时用过的；后面是名单调换先后、有相同字的、格子里、脚注里、跨收稿切口的、
/// 一段里两条批注的。
pub fn shapes() -> Vec<Shape> {
    let plain = |name, pattern| Shape {
        name,
        pattern,
        wrap: Wrap::Plain,
        typed: None,
        orders: &[],
        heavy: false,
    };
    vec![
        plain("A 甲〈乙+灯丙〉丁", "H首/L甲〈I乙+{灯}J丙〉R丁/T尾"),
        plain("B 甲〈+灯〉丁", "H首/L甲〈+{灯}〉R丁/T尾"),
        plain("C 甲〈乙+灯〉丁", "H首/L甲〈I乙+{灯}〉R丁/T尾"),
        plain("D 甲〈+灯丙〉丁", "H首/L甲〈+{灯}J丙〉R丁/T尾"),
        plain("E 甲〈乙丙〉+灯丁", "H首/L甲〈I乙J丙〉+{灯}R丁/T尾"),
        plain("F 甲+灯〈乙丙〉丁", "H首/L甲+{灯}〈I乙J丙〉R丁/T尾"),
        plain("G 甲〈乙 / +灯丙〉丁", "H首/L甲〈I乙/+{灯}J丙〉R丁/T尾"),
        plain("H 甲〈乙丙〉丁", "H首/L甲〈I乙J丙〉R丁/T尾"),
        plain("I 甲〈-乙+灯〉丁", "H首/L甲〈={I乙|灯}〉R丁/T尾"),
        plain("J 甲〈+灯+火〉丁", "H首/L甲〈+{灯}+{火}〉R丁/T尾"),
        Shape {
            orders: &[
                &[3, 4, 5, 6, 7, 2, 0, 1, 8, 9],
                &[6, 7, 2, 0, 1, 5, 3, 4, 8, 9],
                &[0, 1, 2, 6, 7, 5, 3, 4, 8, 9],
            ],
            ..plain(
                "K +〈张三、李四、王五〉等人",
                "H首/L前+{〈张三、李四、王五〉等人}R后/T尾",
            )
        },
        Shape {
            orders: &[&[2, 0, 1, 3], &[1, 2, 0, 3], &[0, 3, 1, 2], &[3, 2, 1, 0]],
            ..plain("L +〈甲乙丙〉丁", "H首/L前+{〈甲乙丙〉丁}R后/T尾")
        },
        Shape {
            typed: Some('人'),
            ..plain("M 人人〈人人〉人人（同字）", "H人/人L人〈I人J人〉R人人/T人")
        },
        Shape {
            typed: Some('人'),
            ..plain(
                "N 人〈人+人人〉人（同字带插入）",
                "H人/L人〈I人+{人}J人〉R人/T人",
            )
        },
        Shape {
            typed: Some('三'),
            ..plain("O 张三〈张三〉张三（同词）", "H首/张L三〈I张J三〉R张三/T尾")
        },
        Shape {
            wrap: Wrap::Cells(1),
            ..plain(
                "P 格子里 甲〈乙+灯丙〉丁",
                "H首/L甲〈I乙+{灯}J丙〉R丁/格/T尾",
            )
        },
        Shape {
            wrap: Wrap::Note(2),
            ..plain(
                "Q 脚注里 甲〈乙+灯丙〉丁",
                "H首/正/L甲〈I乙+{灯}J丙〉R丁/T尾",
            )
        },
        Shape {
            heavy: true,
            ..plain("R 跨切口 甲〈乙。丙〉丁", "H首/~L甲〈I乙。J丙〉R丁~/T尾")
        },
        plain("S 两条 甲〈乙〉《丙》丁", "H首/L甲〈I乙〉《J丙》R丁/T尾"),
    ]
}

/// 每种改法的号和名字。号留着不改，表里用它指。
pub fn ops(shape: &Shape) -> Vec<(usize, String, Vec<Step>)> {
    use Spot::{After, AfterAdded, Before, BeforeAdded};
    let kept = [Half::Front, Half::Rear];
    let retype = |at: Spot, gone: usize, new: usize| Step::Type { at, gone, new };
    let take = |sugg: usize| Step::Decide { sugg, accept: true };
    let drop = |sugg: usize| Step::Decide {
        sugg,
        accept: false,
    };
    let split = |before: char, nth: usize| Step::Split {
        before,
        kept: kept[nth],
    };
    let merge = |front: char, nth: usize| Step::Merge {
        front,
        kept: kept[nth],
    };
    let last = Step::Move {
        para: 'L',
        to: To::Last,
    };
    let first = Step::Move {
        para: 'L',
        to: To::First,
    };
    let more = Step::Reword {
        sugg: 0,
        how: Reword::Append(1),
    };
    let names: Vec<String> = (0..shape.orders.len())
        .map(|nth| format!("头一笔调换先后（第 {} 种）", nth + 1))
        .collect();
    let mut all: Vec<(usize, &str, Vec<Step>)> = vec![
        (0, "不动", vec![]),
        (1, "改圈里头一个字", vec![retype(Before('I'), 1, 1)]),
        (2, "删圈里头一个字", vec![retype(Before('I'), 1, 0)]),
        (3, "圈里头一个字后面添字", vec![retype(After('I'), 0, 1)]),
        (4, "圈后那个字前面添字", vec![retype(Before('R'), 0, 1)]),
        (5, "圈前那个字后面添字", vec![retype(After('L'), 0, 1)]),
        (6, "删圈后那个字", vec![retype(Before('R'), 1, 0)]),
        (7, "删圈前那个字", vec![retype(Before('L'), 1, 0)]),
        (8, "改圈后那个字", vec![retype(Before('R'), 1, 1)]),
        (9, "改圈前那个字", vec![retype(Before('L'), 1, 1)]),
        (10, "圈里头一个字前拆段留前", vec![split('I', 0)]),
        (11, "圈里头一个字前拆段留后", vec![split('I', 1)]),
        (12, "圈里末一个字前拆段留前", vec![split('J', 0)]),
        (13, "圈里末一个字前拆段留后", vec![split('J', 1)]),
        (14, "圈后那个字前拆段留前", vec![split('R', 0)]),
        (15, "圈后那个字前拆段留后", vec![split('R', 1)]),
        (16, "并进前一段留前", vec![merge('H', 0)]),
        (17, "并进前一段留后", vec![merge('H', 1)]),
        (18, "后一段并进来留前", vec![merge('R', 0)]),
        (19, "后一段并进来留后", vec![merge('R', 1)]),
        (20, "采纳头一笔", vec![take(0)]),
        (21, "退回头一笔", vec![drop(0)]),
        (
            22,
            "采纳头一笔再在它后面添字",
            vec![take(0), retype(AfterAdded(0, 0), 0, 1)],
        ),
        (
            23,
            "采纳头一笔再在圈后那个字前拆段",
            vec![take(0), split('R', 0)],
        ),
        (
            24,
            "采纳头一笔再在它前面添字",
            vec![take(0), retype(BeforeAdded(0, 0), 0, 1)],
        ),
        (25, "采纳头一笔再并进前一段", vec![take(0), merge('H', 0)]),
        (26, "全书替换圈里头一个字", vec![Step::ReplaceAll('I')]),
        (27, "改写头一笔，末尾添字", vec![more.clone()]),
        (
            28,
            "删圈里头一个和末一个字",
            vec![retype(Before('I'), 1, 0), retype(Before('J'), 1, 0)],
        ),
        (29, "删头一段", vec![Step::Remove { para: 'H' }]),
        (30, "这一段挪到最后", vec![last]),
        (31, "改圈里末一个字", vec![retype(Before('J'), 1, 1)]),
        (32, "圈里末一个字后面添字", vec![retype(After('J'), 0, 1)]),
        (33, "圈里头一个字前面添字", vec![retype(Before('I'), 0, 1)]),
        (
            34,
            "退回头一笔再改圈后那个字",
            vec![drop(0), retype(Before('R'), 1, 1)],
        ),
        (
            35,
            "采纳头一笔再删圈后那个字",
            vec![take(0), retype(Before('R'), 1, 0)],
        ),
        (
            36,
            "采纳头一笔再删圈前那个字",
            vec![take(0), retype(Before('L'), 1, 0)],
        ),
        (37, "圈里两个字整个换掉", vec![retype(Before('I'), 2, 2)]),
        (
            38,
            "圈前那个字和圈里头一个字一起换掉",
            vec![retype(Before('L'), 2, 1)],
        ),
        (
            39,
            "圈里末一个字和圈后那个字一起换掉",
            vec![retype(Before('J'), 2, 1)],
        ),
        (40, "采纳第二笔", vec![take(1)]),
        (41, "退回第二笔", vec![drop(1)]),
        (42, "采纳头一笔退回第二笔", vec![take(0), drop(1)]),
        (
            43,
            "采纳头一笔再改它",
            vec![take(0), retype(BeforeAdded(0, 0), 1, 1)],
        ),
        (44, "改写头一笔再采纳", vec![more, take(0)]),
        (45, "这一段挪到最前", vec![first]),
        (
            46,
            "改圈里头一个字再采纳头一笔",
            vec![retype(Before('I'), 1, 1), take(0)],
        ),
        (
            47,
            "删圈里头一个字再采纳头一笔",
            vec![retype(Before('I'), 1, 0), take(0)],
        ),
    ];
    for (nth, order) in shape.orders.iter().enumerate() {
        let step = Step::Reword {
            sugg: 0,
            how: Reword::Order(order.to_vec()),
        };
        all.push((50 + nth, &names[nth], vec![step]));
    }
    all.into_iter()
        .map(|(number, name, steps)| (number, name.to_string(), steps))
        .collect()
}

/// 当初查出毛病的那几家：收回再导的那一遍，收回来的稿子真放进书库再取出来导。
fn family(one: usize, two: Option<usize>) -> bool {
    let near = |one: usize, two: usize| {
        [1, 2, 3, 20].contains(&one) && [6, 8].contains(&two)
            || one == 20 && [16, 40].contains(&two)
            || one == 27 && two == 20
            || one >= 50 && [16, 18, 20, 30, 45].contains(&two)
    };
    match two {
        None => [22, 24, 25, 30, 35, 43, 44, 46, 47].contains(&one) || one >= 50,
        Some(two) => near(one, two) || near(two, one),
    }
}

/// 一步的各例。
pub fn singles(shape: &Shape) -> Vec<Case> {
    // 长稿子导一遍要一两秒，只留十种改法。
    let short = [0, 1, 6, 12, 14, 16, 20, 30, 35, 45];
    let all = ops(shape).into_iter();
    let all = all.filter(|one| !shape.heavy || short.contains(&one.0));
    all.map(|(number, name, steps)| Case {
        name: format!("{number:02} {name}"),
        steps,
        library: family(number, None),
    })
    .collect()
}

/// 两步连着改的各例：`keep` 里的改法两两配。
pub fn pairs(shape: &Shape, choice: RevisionChoice) -> Vec<Case> {
    let marks: &[usize] = &[20, 21, 27, 40, 41];
    let keep = |number: &usize| {
        let text = [1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 14, 16, 18, 30, 31, 45].contains(number);
        text || choice == AsMarks && (marks.contains(number) || *number >= 50)
    };
    let all: Vec<_> = (ops(shape).into_iter())
        .filter(|one| keep(&one.0))
        .collect();
    let mut cases = Vec::new();
    for one in &all {
        for two in &all {
            let steps = one.2.iter().chain(&two.2).cloned().collect();
            cases.push(Case {
                name: format!("{:02} {} + {:02} {}", one.0, one.1, two.0, two.1),
                steps,
                library: family(one.0, Some(two.0)),
            });
        }
    }
    cases
}

/// 把一份成品故意改坏，核法自己拦不拦得住。
#[derive(Clone, Copy, Debug)]
pub enum Spoil {
    /// 起点往后缩一个字、往前扩一个字。
    StartIn,
    StartOut,
    /// 终点往前缩一个字、往后扩一个字。
    EndIn,
    EndOut,
    /// 缩成一个点。
    Point,
    /// 和另一条批注对换。
    Swap(usize),
    /// 整条拿掉。
    Drop,
}

/// 每个 run 只留一个字，好一个字一个字地挪记号。
fn single(body: &str) -> String {
    let mut out = String::new();
    let mut rest = body;
    loop {
        let open = [rest.find("<w:r>"), rest.find("<w:r ")];
        let Some(at) = open.into_iter().flatten().min() else {
            return out + rest;
        };
        let end = at + rest[at..].find("</w:r>").unwrap() + "</w:r>".len();
        let run = &rest[at..end];
        out += &rest[..at];
        rest = &rest[end..];
        let Some(text) = run.find("<w:t").filter(|_| !run.contains("<w:delText")) else {
            out += run;
            continue;
        };
        let from = text + run[text..].find('>').unwrap() + 1;
        let to = from + run[from..].find("</w:t>").unwrap();
        for letter in run[from..to].chars() {
            out += &format!("{}{letter}{}", &run[..from], &run[to..]);
        }
    }
}

/// 记号原来在哪、看得见的字各在哪一截，挑出挪到哪里。
type Pick = dyn Fn(usize, &[(usize, usize)]) -> Option<usize>;

pub fn spoiled(bytes: &[u8], id: usize, how: Spoil) -> Vec<u8> {
    let mut files = unzip(bytes);
    let part = (PARTS.iter())
        .find(|part| {
            let body = files.get(**part).map(|one| String::from_utf8_lossy(one));
            body.is_some_and(|body| body.contains(&format!("<w:commentRangeStart w:id=\"{id}\"/>")))
        })
        .expect("成品里没有这条批注");
    let body = single(std::str::from_utf8(&files[*part]).unwrap());
    let tag = |name: &str, id: usize| format!("<w:comment{name} w:id=\"{id}\"/>");
    let (start, end) = (tag("RangeStart", id), tag("RangeEnd", id));
    // 看得见的字各在哪一截。
    let letters = |body: &str| -> Vec<(usize, usize)> {
        let mut all = Vec::new();
        let mut from = 0;
        while let Some(at) = body[from..].find("<w:r>") {
            let at = from + at;
            let to = at + body[at..].find("</w:r>").unwrap() + "</w:r>".len();
            if body[at..to].contains("<w:t") {
                all.push((at, to));
            }
            from = to;
        }
        all
    };
    let moved = |body: &str, tag: &str, to: &Pick| {
        let at = body.find(tag).unwrap();
        let rest = [&body[..at], &body[at + tag.len()..]].concat();
        let target = to(at, &letters(&rest)).expect("旁边没有字可以挪");
        [&rest[..target], tag, &rest[target..]].concat()
    };
    let next =
        |at: usize, all: &[(usize, usize)]| all.iter().find(|one| one.0 >= at).map(|one| one.1);
    let last =
        |at: usize, all: &[(usize, usize)]| all.iter().rfind(|one| one.1 <= at).map(|one| one.0);
    let body = match how {
        Spoil::StartIn => moved(&body, &start, &next),
        Spoil::StartOut => moved(&body, &start, &last),
        Spoil::EndIn => moved(&body, &end, &last),
        Spoil::EndOut => moved(&body, &end, &next),
        Spoil::Point => {
            let rest = body.replace(&end, "");
            rest.replace(&start, &(start.clone() + &end))
        }
        Spoil::Swap(other) => {
            let mut body = body;
            for name in ["RangeStart", "RangeEnd", "Reference"] {
                body = body
                    .replace(&tag(name, id), "<w:swap/>")
                    .replace(&tag(name, other), &tag(name, id))
                    .replace("<w:swap/>", &tag(name, other));
            }
            body
        }
        Spoil::Drop => {
            let mut body = body;
            for name in ["RangeStart", "RangeEnd", "Reference"] {
                body = body.replace(&tag(name, id), "");
            }
            body
        }
    };
    files.insert(part.to_string(), body.into_bytes());
    zipped(&files)
}

/// 一种小稿、一种收法走完，几例一起核。
pub fn all_of(shape: &Shape, choice: RevisionChoice, two: bool) -> Swept {
    let mut cases = singles(shape);
    if two && !shape.heavy {
        cases.extend(pairs(shape, choice));
    }
    sweep(shape, choice, &cases)
}

/// 一组实际走了几例、收回再导了几例、各为什么跳过了几例，写成一行，好和写死的数对。
pub fn tally(name: &str, choice: RevisionChoice, one: &Swept) -> String {
    let skipped: Vec<String> = (one.skipped.iter())
        .map(|(why, count)| format!("{why}×{count}"))
        .collect();
    let choice = match choice {
        AsMarks => "转标记",
        IntoText => "并正文",
    };
    let letter = name.split(' ').next().unwrap_or_default();
    format!(
        "{letter} {choice}：走 {}，再导 {}，跳过 {}",
        one.cases,
        one.again,
        if skipped.is_empty() {
            "0".into()
        } else {
            skipped.join("、")
        }
    )
}

/// 不对的列成一张表，有一条就算没过。
/// 走的例数和写死的对一遍，再看有没有不对的。例数不对多半是有的导不出来了，把不对的各条一起说出来，不然光看
/// 例数猜不出是哪一例。
pub fn settle_with(all: Swept, mut counts: Vec<String>, wanted: &[&str]) {
    counts.sort();
    let mut wanted = wanted.to_vec();
    wanted.sort_unstable();
    if counts != wanted {
        let table: Vec<String> = all.rows.iter().map(Row::show).collect();
        panic!(
            "走的例数变了：\n{}\n不对的 {} 条：\n{}",
            counts.join("\n"),
            table.len(),
            table.join("\n")
        );
    }
    settle(all);
}

pub fn settle(all: Swept) {
    println!(
        "走了 {} 例，收回再导 {} 例次，核了 {} 条批注，不对 {} 条",
        all.cases,
        all.again,
        all.checked,
        all.rows.len()
    );
    let table: Vec<String> = all.rows.iter().map(Row::show).collect();
    assert!(
        table.is_empty(),
        "走了 {} 例，核了 {} 条批注，不对 {} 条：\n{}",
        all.cases,
        all.checked,
        table.len(),
        table.join("\n")
    );
}
