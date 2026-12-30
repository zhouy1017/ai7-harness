//! 作者插进来的字在原件里的先后，各圈在哪几条批注里：自己从 XML 里数，再和收进来的每一条建议对上。

use std::collections::{BTreeSet, HashMap};

use ai7_docx::{
    export::{Mark, Which},
    import::{self, own_mark},
};
use ai7_protocol::ops::manuscript::Part;

use super::{
    book::Book,
    reader::{Node, paired, parse, unzip},
};

/// 原件里插进来的一个字。
#[derive(Debug)]
struct Letter {
    /// 哪个部件，前面有几个稿子里的字，谁插的。
    part: usize,
    before: usize,
    who: String,
    /// 写在哪一处修订里。
    of: *const Node,
    letter: char,
    /// 圈着它的批注的号。
    within: BTreeSet<String>,
}

/// 一条建议换上的一个字。
#[derive(Debug)]
pub struct Added {
    /// 在原件里排第几。
    pub turn: usize,
    /// 写在换掉的前几个字后面。
    pub after: u32,
    pub within: BTreeSet<String>,
}

/// 原件里作者插进来的字。
#[derive(Debug, Default)]
pub struct Wrote {
    /// 收进来的第几条建议的每个字。对不上的没有。
    pub added: HashMap<u32, Vec<Added>>,
    /// 收进来的第几条批注是原件里的几号。
    comments: HashMap<u32, String>,
    /// 收进来的第几条建议去掉哪几个字。
    pub quotes: HashMap<u32, String>,
    /// 圈着稿子里的字的批注，建议删掉的也算。
    pub old: BTreeSet<String>,
}

/// 稿子里会变样的：空白、另起的组合记号。
fn plain(one: char) -> bool {
    !one.is_whitespace() && !('\u{300}'..'\u{370}').contains(&one)
}

struct Walk<'a> {
    away: &'a BTreeSet<*const Node>,
    part: usize,
    before: usize,
    open: BTreeSet<String>,
    all: Vec<Letter>,
    old: BTreeSet<String>,
}

impl Walk<'_> {
    /// `who`：插进来的，谁插的。`gone`：又删掉了。
    fn walk(&mut self, one: &Node, who: Option<(&str, *const Node)>, gone: bool) {
        if self.away.contains(&std::ptr::from_ref(one)) {
            return self.marks(one);
        }
        let id = || one.attr("w:id").unwrap_or_default().to_string();
        let author = || {
            Some((
                one.attr("w:author").unwrap_or_default(),
                std::ptr::from_ref(one),
            ))
        };
        let (mut who, mut gone) = (who, gone);
        match &*one.name {
            "w:commentRangeStart" => _ = self.open.insert(id()),
            "w:commentRangeEnd" => _ = self.open.remove(&id()),
            "w:pPr" | "w:rPr" | "w:rt" | "w:txbxContent" | "mc:Fallback" | "w:instrText"
            | "w:delInstrText" => return self.marks(one),
            "w:ins" | "w:moveTo" => who = author(),
            "w:del" | "w:moveFrom" => gone = true,
            "w:t" | "w:delText" => match who {
                None => {
                    self.before += one.text.chars().filter(|one| plain(*one)).count();
                    if one.text.chars().any(plain) {
                        self.old.extend(self.open.iter().cloned());
                    }
                }
                Some((who, of)) if !gone => {
                    self.all.extend(one.text.chars().map(|letter| Letter {
                        part: self.part,
                        before: self.before,
                        who: who.to_string(),
                        of,
                        letter,
                        within: self.open.clone(),
                    }))
                }
                Some(_) => {}
            },
            _ => {}
        }
        one.kids.iter().for_each(|one| self.walk(one, who, gone));
    }

    /// 字不算，批注的起、止还算。
    fn marks(&mut self, one: &Node) {
        for one in &one.kids {
            match &*one.name {
                "w:commentRangeStart" | "w:commentRangeEnd" => self.walk(one, None, false),
                "w:txbxContent" | "mc:Fallback" => {}
                _ => self.marks(one),
            }
        }
    }
}

impl Wrote {
    pub fn read(book: &Book) -> Self {
        let parts = unzip(&book.original);
        let (mut all, mut old) = (Vec::new(), BTreeSet::new());
        let mut counts = [0; 3];
        for (nth, name) in ["document", "footnotes", "endnotes"].iter().enumerate() {
            let Some(part) = parts.get(&format!("word/{name}.xml")) else {
                continue;
            };
            let part = parse(part);
            let mut walk = Walk {
                away: &paired(&part),
                part: nth,
                before: 0,
                open: BTreeSet::new(),
                all: std::mem::take(&mut all),
                old: std::mem::take(&mut old),
            };
            walk.walk(&part, None, false);
            (all, old, counts[nth]) = (walk.all, walk.old, walk.before);
        }

        let preview = import::open("稿.docx", &book.original).unwrap();
        let manuscript = preview.manuscript(book.choice);
        let ids = &preview.document().comments;
        let comments = (0..).zip(&manuscript.comments);
        let comments = comments.filter_map(|(nth, one)| Some((nth, ids[one.comment?].id.clone())));
        let mut out = Self {
            added: HashMap::new(),
            comments: comments.collect(),
            quotes: (0..)
                .zip(manuscript.suggestions.iter().map(|one| one.quote.clone()))
                .collect(),
            old,
        };

        // 每一段以前有几个字。
        let mut before = [0; 3];
        let mut froms = Vec::new();
        for one in &manuscript.paragraphs {
            let part = match one.part {
                Part::Body => 0,
                Part::Footnote => 1,
                Part::Endnote => 2,
            };
            froms.push((part, before[part]));
            before[part] += one.text.chars().filter(|one| plain(*one)).count();
        }
        // 数得和收进来的不一样多，位置就对不上。
        if before != counts {
            return out;
        }
        let mut used = vec![false; all.len()];
        // 字多的先认：字少的碰巧是别的一条里的一截。
        let mut each: Vec<(u32, _)> = (0..).zip(&manuscript.suggestions).collect();
        each.sort_by_key(|(_, one)| std::cmp::Reverse(one.replacement.chars().count()));
        for (nth, one) in each {
            let (part, from) = froms[one.paragraph];
            let text = manuscript.paragraphs[one.paragraph].text.encode_utf16();
            let text: Vec<u16> = text.take(one.start as usize).collect();
            let text = String::from_utf16(&text).unwrap();
            let front = from + text.chars().filter(|one| plain(*one)).count();
            // 换上的写在删掉的前面、后面、中间都有。
            let gone = one.quote.chars().filter(|one| plain(*one)).count();
            let words: Vec<char> = one.replacement.chars().collect();
            if words.is_empty() {
                continue;
            }
            let here = |at: &usize| {
                let two = &all[*at];
                let place = (front..=front + gone).contains(&two.before);
                !used[*at] && place && (two.part, &two.who) == (part, &one.author)
            };
            let left: Vec<usize> = (0..all.len()).filter(here).collect();
            let same = |some: &&[usize]| {
                let some = some.iter().map(|&at| all[at].letter);
                some.eq(words.iter().copied())
            };
            // 当中没有隔着别的字、不把一处修订拆开的先认，一样的照先后。
            let whole = |some: &&[usize]| {
                let (first, last) = (some[0], some[some.len() - 1]);
                let cut = |beside: Option<usize>, own: usize| {
                    let beside = beside.filter(|one| left.contains(one));
                    usize::from(beside.is_some_and(|one| all[one].of == all[own].of))
                };
                let cut = cut(first.checked_sub(1), first) + cut(Some(last + 1), last);
                (last - first, cut)
            };
            let found = left.windows(words.len()).filter(same).min_by_key(whole);
            let Some(found) = found.map(<[usize]>::to_vec) else {
                continue;
            };
            let each = found.iter().map(|&at| Added {
                turn: at,
                after: (all[at].before - front) as u32,
                within: all[at].within.clone(),
            });
            out.added.insert(nth, each.collect());
            found.into_iter().for_each(|at| used[at] = true);
        }
        out
    }

    /// 一条批注在原件里的号。
    pub fn comment(&self, book: &Book, mark: &Mark) -> Option<&String> {
        let nth = match mark.imported.map(|one| one.which) {
            Some(Which::Comment(nth)) => Some(nth),
            Some(_) => None,
            None => {
                let mut all = self.comments.keys().copied();
                all.find(|&nth| own_mark(book.source, nth as usize) == mark.id)
            }
        };
        self.comments.get(&nth?)
    }
}
