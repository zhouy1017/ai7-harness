//! 作者批注里藏着的字：引出来的话里不带，另写一条时照样藏着。

use std::{
    collections::{HashMap, HashSet},
    iter::{repeat, repeat_n},
};

use super::{
    Failed, LeftOut, Lost, Mark, OPENING, Reply, Which,
    compose::Book,
    leaves::branch,
    marks::{Comment, Marks},
    pair,
    plan::characters,
    seen::Seen,
    veil::alike,
    xml::{El, Part},
};
use ai7_protocol::ids::{MarkId, ReplyId};

use crate::import::{composed, old_reply, own_mark, own_reply, without_code};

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

/// 要写的一条批注或者回复，每个字藏不藏。
#[derive(Debug, Clone, Default)]
pub(super) struct Said {
    /// 后面的都看得见。
    pub veils: Vec<bool>,
    /// 原件里有藏着的字、又改写过，分不清哪几个该藏，整条写成了藏着。
    pub doubt: bool,
}

impl Said {
    /// 原件里没有藏着的字的，怎么写都看得见；一字没改的照原件；改写过的整条藏着。`source` 是原件里的第几条、
    /// 收的时候去掉了末尾的短号没有。`text` 是要写的话，末尾的 `body` 是批注自己的，前面的是我们添的。
    fn new(book: &Book<'_>, source: Option<(usize, bool)>, text: &str, body: &str) -> Self {
        let Some((at, coded)) = source.filter(|one| veiled(book, one.0)) else {
            return Self::default();
        };
        let old = &*book.doc.comments[at].text;
        let front = text.strip_suffix(body).map(|front| front.chars().count());
        // 作者自己写的，末尾碰巧像短号的也是他的话，不能去掉了再比。
        let old = match coded {
            true => without_code(old).unwrap_or(old),
            false => old,
        };
        match front.filter(|_| old == body) {
            Some(front) => {
                let own = book.said[at].iter().map(Option::is_some);
                let own = own.take(body.chars().count());
                Self {
                    veils: repeat_n(false, front).chain(own).collect(),
                    doubt: false,
                }
            }
            None => Self::veiled(text),
        }
    }

    fn veiled(text: &str) -> Self {
        Self {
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
    // 自己的批注收的时候都去掉了短号；作者的，只有认准是从这里导出去的说明才去过。
    let found = match mark.imported.map(|one| one.which) {
        Some(Which::Comment(at)) => Some((at as usize, book.notes.contains(&mark.id))),
        Some(Which::Suggestion(_)) => None,
        None => book.returned.get(&mark.id).map(|&nth| (nth, true)),
    };
    let source = found.and_then(|(nth, coded)| Some((book.base.comments[nth].comment?, coded)));
    Said::new(book, source, text, mark.body.as_deref().unwrap_or_default())
}

/// `mark` 下面的一条回复。
pub(super) fn replied(book: &Book<'_>, mark: &Mark, reply: &Reply) -> Said {
    if !book.marked {
        return Said::default();
    }
    if let Some(&source) = book.answers.get(&reply.id) {
        return Said::new(book, Some(source), &reply.body, &reply.body);
    }
    // 回复只在末尾加，不改也不删，原件里带来的应当都在、都在前头。有几条没有对上，就只有头几条没有号的
    // 可能是它们；后面的都是编辑新写的。
    // 跨段的一条，原来的回复都记在头一部分下面，写的时候领头的却不一定是它：整组的都看。
    let parts = book.request.marks.iter();
    let parts =
        parts.filter(|one| one.id == mark.id || one.group.is_some() && one.group == mark.group);
    let tops = parts.filter_map(|one| {
        let nth = match one.imported.map(|one| one.which) {
            Some(Which::Comment(at)) => at as usize,
            Some(Which::Suggestion(_)) => return None,
            None => *book.returned.get(&one.id)?,
        };
        book.base.comments[nth].comment
    });
    let tops: HashSet<usize> = tops.collect();
    let old = book.base.comments.iter();
    let old = old.filter(|one| one.comment.is_some_and(|top| tops.contains(&top)));
    let old = old.flat_map(|one| &one.replies);
    let there: HashSet<_> = mark
        .replies
        .iter()
        .filter_map(|one| Some(book.answers.get(&one.id)?.0))
        .collect();
    let missing = old.filter(|one| !there.contains(&one.comment));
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
        Some(nth) if nth < doubtful => Said::veiled(&reply.body),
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
                "w:pPr" | "w:rPr" => {}
                // 兼容写法几份写的是同一样东西，只有一份算数。
                "mc:AlternateContent" => {
                    if let Some(one) = branch(one) {
                        walk(one, seen, (paragraph, run), out);
                    }
                }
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
    /// 照部件里的先后，每条批注的编号和它的字，各看不看得见。空白看不出来，不算。
    fn read(&self) -> Vec<(&str, Letters)> {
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

/// 去掉末尾的短号。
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

/// 写出去的每一条是原件里的第几条批注、收的时候去掉了短号没有。不问写的一方，从交进来的标记和回复自己查。
struct Traces<'b, 'a> {
    book: &'b Book<'a>,
    marks: HashMap<MarkId, &'a Mark>,
    /// 收回来的自己的批注该是什么号。
    own: HashMap<MarkId, Option<usize>>,
    replies: HashMap<ReplyId, (usize, bool)>,
}

impl<'b, 'a> Traces<'b, 'a> {
    fn new(book: &'b Book<'a>) -> Self {
        let source = book.request.source;
        let all = book.base.comments.iter();
        let own = all.clone().enumerate();
        let own = own.map(|(nth, one)| (own_mark(source, nth), one.comment));
        let mut replies = HashMap::new();
        for one in all.flat_map(|one| &one.replies) {
            replies.insert(old_reply(source, one.comment), (one.comment, false));
            replies.insert(own_reply(source, one.comment), (one.comment, true));
        }
        Self {
            book,
            marks: book.request.marks.iter().map(|one| (one.id, one)).collect(),
            own: own.collect(),
            replies,
        }
    }

    fn find(&self, comment: &Comment) -> Option<(usize, bool)> {
        if !self.book.marked {
            return None;
        }
        if let Some(reply) = &comment.reply {
            return self.replies.get(reply).copied();
        }
        let Some(imported) = self.marks.get(&comment.mark)?.imported else {
            return Some(((*self.own.get(&comment.mark)?)?, true));
        };
        let Which::Comment(at) = imported.which else {
            return None;
        };
        let base = self.book.base;
        // 照原话记的编号，收的时候就没有去过短号。
        let coded = !pair::verbatim(base, imported);
        Some((base.comments[at as usize].comment?, coded))
    }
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
    // 没有打算去掉的，照原件的编号一条条都在，一个字不差，藏着的还藏着。什么也不带的净稿没有批注。
    let options = book.request.options;
    let bare = !options.show_edits && !options.suggestions && !options.comments && !options.notes;
    let gone = marks.dropped.iter();
    let gone: HashSet<&str> = gone.map(|&at| &*book.doc.comments[at].id).collect();
    let stays = old.iter().filter(|one| !bare && !gone.contains(one.0));
    let stays: Vec<_> = stays.collect();
    let ids: HashSet<&str> = stays.iter().map(|one| one.0).collect();
    if !stays
        .into_iter()
        .eq(new.iter().filter(|one| ids.contains(one.0)))
    {
        return Err(Failed::broken("没有动过的批注和原件里的不一样"));
    }
    let (old, new): (HashMap<_, _>, HashMap<_, _>) =
        (old.into_iter().collect(), new.into_iter().collect());
    let was = |at: usize| old.get(&*book.doc.comments[at].id);
    let traces = Traces::new(book);
    for comment in &marks.comments {
        let now = new.get(&*comment.number.to_string());
        let now = now.ok_or_else(|| Failed::broken("写出去的批注找不到了"))?;
        let veils = comment.said.veils.iter().copied().chain(repeat(false));
        let wanted = comment.text.chars().zip(veils);
        if folded(wanted.map(|one| (one.0, !one.1))) != *now {
            return Err(Failed::broken("批注里的字该藏的没藏，或者该看见的看不见"));
        }
        let found = traces.find(comment);
        let found = found.and_then(|(at, coded)| Some((was(at)?, coded)));
        let Some((was, coded)) = found.filter(|was| was.0.iter().any(|one| !one.1)) else {
            continue;
        };
        // 写出去的末尾一定有这一次加的短号。原件里的，只有收的时候去掉过的才去掉了比。
        let now = uncoded(now);
        let was = if coded { uncoded(was) } else { &was[..] };
        // 前面可能有我们添的几个字。
        let front = now.len().checked_sub(was.len());
        let same = front.is_some_and(|front| now[front..] == *was);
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
