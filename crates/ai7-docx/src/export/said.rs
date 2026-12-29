//! 作者批注里藏着的字：引出来的话里不带，另写一条时照样藏着。

use std::{
    collections::{HashMap, HashSet},
    iter::{repeat, repeat_n},
};

use super::{
    Failed, LeftOut, Lost, Mark, OPENING, Reply, Which,
    compose::Book,
    marks::Marks,
    plan::characters,
    seen::Seen,
    veil::alike,
    xml::{El, Part},
};
use ai7_protocol::ids::MarkId;

use crate::import::{composed, without_code};

/// 藏着的几个字换成的这句话，中间是几个。
const UNSAID: [&str; 2] = ["（这里有 ", " 个字在原稿里是藏着的，没有写出来）"];

/// 引给人看的话：藏着的字不写出来，说有几个。
pub(super) fn spoken(letters: impl Iterator<Item = (char, bool)>) -> String {
    let mut out = String::new();
    let mut hidden = 0;
    for one in letters.map(Some).chain([None]) {
        if let Some((_, true)) = one {
            hidden += 1;
            continue;
        }
        if hidden > 0 {
            out.push_str(&format!("{}{hidden}{}", UNSAID[0], UNSAID[1]));
            hidden = 0;
        }
        out.extend(one.map(|one| one.0));
    }
    out
}

/// 没有照原样带出去的标记，圈着的原文引几个字。整本没有藏着的字的不用另说。照现在的稿件看，位置说不准的
/// 不引。
pub(super) fn unsaid(book: &Book<'_>, left_out: &[(MarkId, LeftOut)]) -> HashMap<MarkId, String> {
    if book.veils.is_empty() && book.known_veils.is_empty() {
        return HashMap::new();
    }
    let ids: HashSet<MarkId> = left_out.iter().map(|one| one.0).collect();
    let marks = book
        .request
        .marks
        .iter()
        .filter(|one| ids.contains(&one.id));
    let said = marks.map(|mark| {
        let current = book.index.get(&mark.paragraph).copied();
        let said = match current {
            Some(current) if mark.placed => {
                let text = &book.paragraph(current).text;
                let (from, to) = (characters(text, mark.start), characters(text, mark.end));
                // 换上的那句话也占地方，不能一处一处说个没完。
                let (mut seen, mut last) = (0, false);
                let mine = text.chars().enumerate().take(to).skip(from);
                let mine =
                    mine.map(|(nth, one)| (one, !alike(one, book.veils.at(current, nth), None)));
                spoken(mine.take_while(|one| {
                    seen += match one.1 {
                        true if last => 0,
                        true => UNSAID.concat().chars().count(),
                        false => 1,
                    };
                    last = one.1;
                    seen <= OPENING
                }))
            }
            Some(current) => format!(
                "第 {} 段里的一处，原文说不准有没有藏着的字，没有写出来",
                current + 1
            ),
            None => "原来的那一段没有了，原文说不准有没有藏着的字，没有写出来".to_string(),
        };
        (mark.id, said)
    });
    said.collect()
}

/// 原件里的第几条批注，引给人看的话。
pub(super) fn quoted(book: &Book<'_>, comment: usize) -> String {
    let text = book.doc.comments[comment].text.chars();
    spoken(text.zip(book.said[comment].iter().map(Option::is_some)))
}

/// 原件里的这条批注有没有藏着的字。
fn veiled(book: &Book<'_>, comment: usize) -> bool {
    book.said[comment].iter().any(Option::is_some)
}

/// 要写的一条批注或者回复：是原件里的哪一条，每个字藏不藏。
#[derive(Debug, Clone, Default)]
pub(super) struct Said {
    pub source: Option<usize>,
    /// 后面的都看得见。
    pub veils: Vec<bool>,
    /// 原件里有藏着的字、又改写过，分不清哪几个该藏，整条写成了藏着。
    pub doubt: bool,
}

impl Said {
    /// 原件里没有藏着的字的，怎么写都看得见；一字没改的照原件；改写过的整条藏着。`text` 是要写的话，末尾的
    /// `body` 是批注自己的，前面的是我们添的。
    fn new(book: &Book<'_>, source: Option<usize>, text: &str, body: &str) -> Self {
        let Some(at) = source.filter(|&at| veiled(book, at)) else {
            return Self {
                source,
                ..Self::default()
            };
        };
        let old = &*book.doc.comments[at].text;
        let front = text.strip_suffix(body).map(|front| front.chars().count());
        // 收回来的自己的批注，短号不是批注里的话。
        let same = old == body || without_code(old) == Some(body);
        match front.filter(|_| same) {
            Some(front) => {
                let own = book.said[at].iter().map(Option::is_some);
                let own = own.take(body.chars().count());
                Self {
                    source,
                    veils: repeat_n(false, front).chain(own).collect(),
                    doubt: false,
                }
            }
            None => Self::veiled(source, text),
        }
    }

    fn veiled(source: Option<usize>, text: &str) -> Self {
        Self {
            source,
            veils: vec![true; text.chars().count()],
            doubt: true,
        }
    }

    /// 整条藏着的，说一声。`code` 是它末尾的短号，藏着的批注里只有它看得见。
    pub(super) fn told(&self, code: u32) -> Option<Lost> {
        self.doubt.then(|| Lost {
            author: String::new(),
            body: format!(
                "原件的一条批注里有藏着的字，批注又改写过，分不清哪几个字该藏。整条都写成了隐藏的，\
                 末尾的短号是〔{code}〕，请在 Word 里核对。"
            ),
        })
    }
}

/// 一条标记写成批注。来源只按号认：作者的看导入编号，收回来的自己的批注看标记号；都没有的，是编辑新写的。
/// 像不像不管。
pub(super) fn carried(book: &Book<'_>, mark: &Mark, text: &str) -> Said {
    // 并入正文的，原件里的批注不成标记，照原件抄。
    if !book.marked {
        return Said::default();
    }
    let nth = match mark.imported.map(|one| one.which) {
        Some(Which::Comment(at)) => Some(at as usize),
        Some(Which::Suggestion(_)) => None,
        None => book.returned.get(&mark.id).copied(),
    };
    let source = nth.and_then(|nth| book.base.comments[nth].comment);
    Said::new(book, source, text, mark.body.as_deref().unwrap_or_default())
}

/// `mark` 下面的一条回复。
pub(super) fn replied(book: &Book<'_>, mark: &Mark, reply: &Reply) -> Said {
    if !book.marked {
        return Said::default();
    }
    if let Some(&at) = book.answers.get(&reply.id) {
        return Said::new(book, Some(at), &reply.body, &reply.body);
    }
    // 回复只在末尾加，不改也不删，原件里带来的应当都在、都在前头。有几条没有对上，就只有头几条没有号的
    // 可能是它们；后面的都是编辑新写的。
    let nth = mark.imported.map(|one| one.which);
    let nth = nth.and_then(|one| match one {
        Which::Comment(at) => Some(at as usize),
        Which::Suggestion(_) => None,
    });
    let nth = nth.or_else(|| book.returned.get(&mark.id).copied());
    let old = nth.iter().flat_map(|&nth| &book.base.comments[nth].replies);
    let there: HashSet<_> = mark
        .replies
        .iter()
        .map(|one| book.answers.get(&one.id))
        .collect();
    let missing = old.filter(|one| !there.contains(&Some(&one.comment)));
    let veiled: Vec<bool> = missing.map(|one| veiled(book, one.comment)).collect();
    let doubtful = veiled
        .iter()
        .rposition(|one| *one)
        .map_or(0, |last| last + 1);
    let mut unknown = mark
        .replies
        .iter()
        .filter(|one| !book.answers.contains_key(&one.id));
    match unknown.position(|one| one.id == reply.id) {
        Some(nth) if nth < doubtful => Said::veiled(None, &reply.body),
        _ => Said::default(),
    }
}

/// 一条批注里的字，各看不看得见。自检用的，和导入各数各的。
fn heard(element: &El, seen: &Seen<'_>) -> Vec<(char, bool)> {
    fn walk<'e>(
        element: &'e El,
        seen: &Seen<'_>,
        (paragraph, run): (Option<&'e El>, Option<&'e El>),
        out: &mut Vec<(char, bool)>,
    ) {
        for one in &element.kids {
            match one.name.as_str() {
                "w:pPr" | "w:rPr" | "mc:Fallback" => {}
                "w:t" | "w:delText" | "m:t" => {
                    let look = run.and_then(|run| run.child("w:rPr"));
                    let veil = paragraph
                        .filter(|_| run.is_some())
                        .and_then(|one| seen.word(&seen.paragraph(one), look).veil);
                    let letters = one.text.chars();
                    out.extend(letters.map(|one| (one, alike(one, veil, None))));
                }
                "w:p" => walk(one, seen, (Some(one), None), out),
                "w:r" => walk(one, seen, (paragraph, Some(one)), out),
                _ => walk(one, seen, (paragraph, run), out),
            }
        }
    }
    let mut out = Vec::new();
    walk(element, seen, (None, None), &mut out);
    out
}

/// 一份文件的批注部件，和它照着的样式表。
pub(super) struct Remarks {
    pub comments: Option<Part>,
    pub styles: Option<Part>,
}

type Letters = Vec<(char, bool)>;

impl Remarks {
    /// 每条批注里照先后的字，各看不看得见。空白看不出来，不算。
    fn read(&self) -> HashMap<&str, Letters> {
        let styles = self.styles.as_ref().map(|part| &part.root);
        let part = self.comments.as_ref().map(|part| &part.root);
        let seen = Seen::new(styles, part.into_iter());
        let all = part.iter().flat_map(|part| &part.kids);
        let all = all.filter_map(|one| Some((one.attr("w:id")?, folded(heard(one, &seen)))));
        all.collect()
    }
}

/// 拿来比的字：拆开写的字母合成一个，和导入一样，藏不藏不一样的不合；空白看不出来，不算。
fn folded(letters: impl IntoIterator<Item = (char, bool)>) -> Letters {
    let mut out: Letters = Vec::new();
    for (letter, shown) in letters {
        let last = out.last().filter(|last| last.1 == shown);
        let both = last.and_then(|last| composed(last.0, letter));
        match (both, out.last_mut()) {
            (Some(both), Some(last)) => last.0 = both,
            _ => out.push((letter, shown)),
        }
    }
    out.retain(|one| !one.0.is_whitespace());
    out
}

/// 去掉末尾的短号。不是我们写的也去，只拿来比。
fn uncoded(all: &[(char, bool)]) -> &[(char, bool)] {
    let text: String = all.iter().map(|one| one.0).collect();
    match without_code(&text) {
        Some(body) => &all[..body.chars().count()],
        None => all,
    }
}

/// 引出来的话里剩下的字：空白和换上的那句话不算。
fn visible(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(UNSAID[0]) {
        let (before, after) = (&rest[..at], &rest[at + UNSAID[0].len()..]);
        let tail = after.trim_start_matches(|one: char| one.is_ascii_digit());
        out += before;
        rest = tail.strip_prefix(UNSAID[1]).unwrap_or_else(|| {
            out += UNSAID[0];
            after
        });
    }
    out += rest;
    out.retain(|one| !one.is_whitespace());
    out
}

/// 写出去的每一条批注各核各的：该藏的藏着，该看见的看得见；是从原件里哪一条来的，再直接和那一条比，一字没改的
/// 要一样，改过的整条都要藏着。引出来的话里，看得见的字和那一条的一样。`old`、`new` 是原件的和写好的。
pub(super) fn sound(
    marks: &Marks<'_>,
    book: &Book<'_>,
    old: &Remarks,
    new: &Remarks,
) -> Result<(), Failed> {
    let (old, new) = (old.read(), new.read());
    let was = |at: usize| old.get(&*book.doc.comments[at].id);
    for comment in &marks.comments {
        let now = new.get(&*comment.number.to_string());
        let now = now.ok_or_else(|| Failed::broken("写出去的批注找不到了"))?;
        let veils = comment.said.veils.iter().copied().chain(repeat(false));
        let wanted = comment.text.chars().zip(veils);
        if folded(wanted.map(|one| (one.0, !one.1))) != *now {
            return Err(Failed::broken("批注里的字该藏的没藏，或者该看见的看不见"));
        }
        let was = comment.said.source.and_then(was);
        let Some(was) = was.filter(|was| was.iter().any(|one| !one.1)) else {
            continue;
        };
        let now = uncoded(now);
        let same = [&was[..], uncoded(was)].into_iter().any(|was| {
            // 前面可能有我们添的几个字。
            let front = now.len().checked_sub(was.len());
            front.is_some_and(|front| now[front..] == *was)
        });
        if !same && now.iter().any(|one| one.1) {
            return Err(Failed::broken("批注里藏着的字露出来了"));
        }
    }
    for (at, text) in &marks.told {
        let Some(was) = was(*at) else { continue };
        let shown: String = was.iter().filter(|one| one.1).map(|one| one.0).collect();
        if visible(text) != visible(&shown) {
            return Err(Failed::broken("引出来的批注和看得见的字不一样"));
        }
    }
    Ok(())
}
