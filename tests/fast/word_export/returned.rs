//! 导出去、当新书收回来、再导出去，走三遍：收带修订的稿，改字、拆并挪段、加批注和回复、处置，导出，
//! 收回来接着改。种子固定，失败了照种子重来。
//!
//! 每一遍都核：全部接受、全部拒绝以后的字，每条修订，每条批注的话、圈着哪几个字、回复、已解决；
//! 没有带出去的，都要列着。

use std::{
    cell::LazyCell,
    collections::{BTreeMap, BTreeSet, HashMap},
};

use ai7_docx::{
    export::{Built, Lost, Mark, Paragraph, Which, comment_digest},
    import::{
        Exported,
        RevisionChoice::{AsMarks, IntoText},
    },
};
use ai7_protocol::{
    ids::{BundleId, MarkId, ParagraphId, ReplyId},
    ops::{
        manuscript::{EditChange, Half, NewParagraph, TextChange},
        marks::{MarkChange, MarkKind, MarkSource, MarkState, NewMark},
    },
    position::Position,
};

use super::{
    Book,
    dice::Dice,
    library::{Desk, stock},
    make::{docx, para, run, zipped},
    reader::{self, Node, View},
    veils::{SHOWN, check, in_turn},
    wrote::{Doubt, Wrote, doubts},
};

const BODY: &str = "word/document.xml";
/// 正文、脚注、尾注：稿子里的段落也照这个先后。
const PARTS: [&str; 3] = [BODY, "word/footnotes.xml", "word/endnotes.xml"];
const W14: &str = "xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\"";
const W15: &str = "xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\"";

/// 导入时按作者的修订加的说明，都这样开头。
fn told(text: &str) -> bool {
    ["作者从这里", "作者删掉了这", "作者把这", "作者新加了这"]
        .iter()
        .any(|one| text.starts_with(one))
}

/// 稿子和编辑做的事偏向哪一样。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Lean {
    None,
    /// 批注多半圈着作者插进来的字。
    Inserted,
    /// 而且编辑常常改写作者的插入、替换、删除建议。
    Reworded,
}

/// 随机拼一份：两个人的插入、删除、并段、拆段、移动，批注圈着几个字、几段或者一个点，有回复和已解决。
fn original(dice: &mut Dice, inserted: bool) -> Vec<u8> {
    let mut id = 100;
    let mut by = |dice: &mut Dice| {
        id += 1;
        let who = ["甲", "乙"][dice.under(2)];
        format!("w:id=\"{id}\" w:author=\"{who}\" w:date=\"2026-01-01T00:00:00Z\"")
    };
    // 每一段的几截，和段落标记上的修订。
    let mut all: Vec<(Vec<String>, String)> = Vec::new();
    for _ in 0..3 + dice.under(4) {
        let mut pieces = Vec::new();
        for _ in 0..1 + dice.under(4) {
            let count = 1 + dice.under(5);
            let words = dice.words(count);
            pieces.push(match dice.under(10) {
                0 | 1 => format!("<w:ins {}>{}</w:ins>", by(dice), run(&words)),
                2 | 3 => format!(
                    "<w:del {}><w:r><w:delText>{words}</w:delText></w:r></w:del>",
                    by(dice)
                ),
                _ => run(&words),
            });
        }
        let mark = match dice.under(8) {
            0 => format!("<w:rPr><w:del {}/></w:rPr>", by(dice)),
            1 => format!("<w:rPr><w:ins {}/></w:rPr>", by(dice)),
            _ => String::new(),
        };
        all.push((pieces, mark));
    }
    // 有的把一截移到别的段去。
    if dice.under(3) == 0 {
        let (from, to) = (dice.under(all.len()), dice.under(all.len()));
        let count = 1 + dice.under(3);
        let words = dice.words(count);
        let who = by(dice);
        let range = |kind: &str, inner: &str| {
            format!(
                "<w:move{kind}RangeStart w:id=\"90\" w:name=\"m\" {}/><w:move{kind} {who}>{inner}</w:move{kind}>\
                 <w:move{kind}RangeEnd w:id=\"90\"/>",
                who.split_once(' ').unwrap().1
            )
        };
        all[from].0.push(range("From", &run(&words)));
        all[to].0.push(range("To", &run(&words)));
    }
    if inserted {
        // 挨着的两笔。
        for _ in 0..2 {
            let line = dice.under(all.len());
            let at = dice.under(all[line].0.len() + 1);
            for _ in 0..2 {
                let count = 1 + dice.under(3);
                let words = run(&dice.words(count));
                let one = format!("<w:ins {}>{words}</w:ins>", by(dice));
                all[line].0.insert(at, one);
            }
        }
    }
    let (mut comments, mut threads) = (String::new(), String::new());
    let mut count = 0;
    for _ in 0..dice.under(5) {
        let spot = |dice: &mut Dice| {
            let paragraph = dice.under(all.len());
            (paragraph, dice.under(all[paragraph].0.len() + 1))
        };
        let mut ends = [spot(dice), spot(dice)];
        ends.sort();
        if dice.under(2) == 0 {
            // 多半圈在一段里。
            ends[1] = (ends[0].0, all[ends[0].0].0.len());
        }
        if inserted && dice.under(4) > 0 {
            // 只圈一笔，或者连前面、后面的一截一起圈。
            let lines = all.iter().enumerate();
            let new: Vec<_> = lines
                .flat_map(|(line, one)| (0..one.0.len()).map(move |at| (line, at)))
                .filter(|&(line, at)| all[line].0[at].starts_with("<w:ins "))
                .collect();
            let (line, at) = new[dice.under(new.len())];
            let end = at + 1 + dice.under(3) / 2;
            let start = at.saturating_sub(dice.under(3) / 2);
            ends = [(line, start), (line, end.min(all[line].0.len()))];
        }
        let done = u8::from(dice.under(4) == 0);
        let first = count;
        let (mut starts, mut stops) = (String::new(), String::new());
        for nth in 0..1 + dice.under(3) {
            let who = ["甲", "乙"][dice.under(2)];
            let text = ["请核实。", "多高？", "这一句留着。"][dice.under(3)];
            let para_id = format!("{:08X}", count + 1);
            comments += &format!(
                "<w:comment w:id=\"{count}\" w:author=\"{who}\" w:date=\"2026-01-01T00:00:00Z\">\
                 <w:p {W14} w14:paraId=\"{para_id}\">{}</w:p></w:comment>",
                run(text)
            );
            let parent = match nth {
                0 => String::new(),
                _ => format!(" w15:paraIdParent=\"{:08X}\"", first + 1),
            };
            threads += &format!(
                "<w15:commentEx {W15} w15:paraId=\"{para_id}\"{parent} w15:done=\"{done}\"/>"
            );
            starts += &format!("<w:commentRangeStart w:id=\"{count}\"/>");
            stops += &format!(
                "<w:commentRangeEnd w:id=\"{count}\"/><w:r><w:commentReference w:id=\"{count}\"/></w:r>"
            );
            count += 1;
        }
        // 先放后面的，前面的位置不变。
        all[ends[1].0].0.insert(ends[1].1, stops);
        all[ends[0].0].0.insert(ends[0].1, starts);
    }
    let body: String = all
        .iter()
        .map(|(pieces, mark)| para(&format!("<w:pPr>{mark}</w:pPr>{}", pieces.concat())))
        .collect();
    let body = body + &para(&run("末段。"));
    docx(
        &body,
        &[("comments", &comments), ("commentsExtended", &threads)],
    )
}

/// 编辑改写过的作者建议：现在的每个字是原来那一笔的第几个字，新写的没有。
pub type Kept = HashMap<MarkId, Vec<Option<usize>>>;

/// 编辑改写作者的一条建议：去掉几个字，添几个字，或者全换掉。留下的是原来的哪几个字，记在 `kept` 里。
fn reword(desk: &Desk, dice: &mut Dice, kept: &mut Kept) {
    let now = desk.paragraphs();
    let mut all = desk.marks();
    all.retain(|one| {
        let author = matches!(one.source, MarkSource::Author { .. });
        (one.kind, one.state) == (MarkKind::Suggestion, MarkState::Open) && author
    });
    all.sort_by_cached_key(|one| {
        let place = now.iter().position(|two| two.id == one.position.paragraph);
        let said = format!("{:?} {:?}", one.source, one.replacement);
        (place, one.position.start, one.position.end, said)
    });
    let Some(mark) = all.get(dice.under(all.len())) else {
        return;
    };
    let old = mark.replacement.clone().unwrap_or_default();
    let mut words: Vec<char> = old.chars().collect();
    // 每个字是改写以前的第几个。
    let mut from: Vec<Option<usize>> = (0..words.len()).map(Some).collect();
    if dice.under(5) == 0 {
        words.clear();
        from.clear();
    }
    for _ in 0..dice.under(3) {
        if !words.is_empty() {
            let at = dice.under(words.len());
            words.remove(at);
            from.remove(at);
        }
    }
    for _ in 0..dice.under(3) {
        let at = dice.under(words.len() + 1);
        words.splice(at..at, dice.words(1).chars());
        from.insert(at, None);
    }
    // 规矩不让改的，不算动过。
    let done = desk.change(vec![MarkChange::Rewrite {
        mark: mark.id,
        kind: MarkKind::Suggestion,
        replacement: Some(words.into_iter().collect()),
        body: mark.body.clone(),
    }]);
    if done.is_ok() {
        // 以前就改写过的，接着算到原件的那一笔上。
        let before = kept.get(&mark.id);
        let all = from.into_iter().map(|one| match (one, before) {
            (Some(at), Some(before)) => before.get(at).copied().flatten(),
            (one, _) => one,
        });
        let all = all.collect();
        kept.insert(mark.id, all);
    }
}

/// 编辑做一件事。`placed`：给它重新放过位置的标记。
fn edit(desk: &Desk, dice: &mut Dice, placed: &mut BTreeSet<MarkId>) {
    let now = desk.paragraphs();
    let one = &now[dice.under(now.len())];
    let nth = now.iter().position(|two| two.id == one.id).unwrap();
    let size = Book::units(&one.text) as usize;
    let at = dice.under(size + 1);
    let text = |paragraph: ParagraphId, start: usize, end: usize, text: String| {
        EditChange::Text(TextChange {
            paragraph,
            start: start as u32,
            end: end as u32,
            text,
            before_anchors: false,
        })
    };
    let half = |dice: &mut Dice| [Half::Front, Half::Rear][dice.under(2)];
    // 编号是随机的，照位置和说的话排，同一个种子才挑中同一条。
    let mut marks = desk.marks();
    marks.sort_by_cached_key(|one| {
        let place = now.iter().position(|two| two.id == one.position.paragraph);
        let said = format!("{:?} {:?} {:?}", one.kind, one.body, one.replacement);
        (place, one.position.start, one.position.end, said)
    });
    let pick = |dice: &mut Dice, kind: Option<MarkKind>| {
        let mut open = marks
            .iter()
            .filter(|one| kind.is_none_or(|two| one.kind == two));
        let count = open.clone().count();
        open.nth(dice.under(count))
    };
    let spot = |dice: &mut Dice| {
        let one = &now[dice.under(now.len())];
        let size = Book::units(&one.text) as usize;
        (size > 0).then(|| {
            let start = dice.under(size);
            Position {
                paragraph: one.id,
                start: start as u32,
                end: (start + 1 + dice.under(4)).min(size) as u32,
            }
        })
    };
    // 换上去的和原来一样、规矩不让做的，都不算动过。
    match dice.under(30) {
        0..=3 => {
            let end = (at + dice.under(4)).min(size);
            let count = dice.under(4);
            _ = desk.edit(vec![text(one.id, at, end, dice.words(count))]);
        }
        4 | 5 => {
            let split = EditChange::Split {
                paragraph: one.id,
                at: at as u32,
                new: ParagraphId::random(),
                kept: half(dice),
                before_anchors: false,
            };
            _ = desk.edit(vec![split]);
        }
        6 | 7 if nth + 1 < now.len() => {
            let merge = EditChange::Merge {
                front: one.id,
                rear: now[nth + 1].id,
                kept: half(dice),
            };
            _ = desk.edit(vec![merge]);
        }
        8 | 9 => {
            let after = now[dice.under(now.len())].id;
            if after != one.id {
                let paragraph = one.id;
                let after = Some(after);
                _ = desk.edit(vec![EditChange::Move { paragraph, after }]);
            }
        }
        10 if now.len() > 2 => {
            let paragraph = one.id;
            _ = desk.edit(vec![EditChange::Remove { paragraph }]);
        }
        11 => {
            let new = NewParagraph {
                id: ParagraphId::random(),
                text: dice.words(3),
                level: 0,
            };
            let after = Some(one.id);
            let paragraphs = vec![new];
            _ = desk.edit(vec![EditChange::Insert { after, paragraphs }]);
        }
        12..=14 => {
            if let Some(mark) = pick(dice, Some(MarkKind::Suggestion)) {
                let state = [MarkState::Accepted, MarkState::Rejected][dice.under(2)];
                _ = desk.decide(mark.id, state, None);
            }
        }
        15 | 16 => {
            if let Some(mark) = pick(dice, Some(MarkKind::Comment)) {
                let all = [MarkState::Resolved, MarkState::Rejected, MarkState::Open];
                _ = desk.decide(mark.id, all[dice.under(3)], None);
            }
        }
        17..=19 => {
            if let Some(mark) = pick(dice, None) {
                _ = desk.change(vec![MarkChange::Reply {
                    reply: ReplyId::random(),
                    mark: mark.id,
                    body: ["查过了。", "作者说对。"][dice.under(2)].into(),
                }]);
            }
        }
        20 | 21 => {
            if let Some(mark) = pick(dice, Some(MarkKind::Comment)) {
                _ = desk.change(vec![MarkChange::Rewrite {
                    mark: mark.id,
                    kind: MarkKind::Comment,
                    replacement: None,
                    body: Some(["改写过的话。", "再看看。"][dice.under(2)].into()),
                }]);
            }
        }
        22 | 23 => {
            if let Some((mark, position)) = pick(dice, None).zip(spot(dice)) {
                let mark = mark.id;
                placed.insert(mark);
                _ = desk.change(vec![MarkChange::Place { mark, position }]);
            }
        }
        24 => {
            if let Some(position) = spot(dice) {
                let count = 1 + dice.under(3);
                let new = NewMark {
                    id: MarkId::random(),
                    kind: MarkKind::Suggestion,
                    position,
                    replacement: Some(dice.words(count) + "议"),
                    body: None,
                };
                desk.add(vec![new], None);
            }
        }
        25 if nth + 1 < now.len() && size > 0 && !now[nth + 1].text.is_empty() => {
            // 从这一段中间批到后一段。
            let start = dice.under(size) as u32;
            let end = 1 + dice.under(Book::units(&now[nth + 1].text) as usize) as u32;
            let ends = [(one.id, start, size as u32), (now[nth + 1].id, 0, end)];
            let marks = ends.map(|(paragraph, start, end)| NewMark {
                id: MarkId::random(),
                kind: MarkKind::Comment,
                position: Position {
                    paragraph,
                    start,
                    end,
                },
                replacement: None,
                body: Some("前后两句连着看。".into()),
            });
            desk.add(marks.into(), Some(BundleId::random()));
        }
        _ => {
            if let Some(position) = spot(dice) {
                let new = NewMark {
                    id: MarkId::random(),
                    kind: MarkKind::Comment,
                    position,
                    replacement: None,
                    // 编辑写的话，有的和导入时加的说明一字不差。
                    body: Some(
                        ["请核实。", "再想想。", "作者删掉了这一段。"][dice.under(3)].into(),
                    ),
                };
                desk.add(vec![new], None);
            }
        }
    }
}

/// 一条批注，连着它的回复。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct Thread {
    pub who: String,
    /// 说的话，末尾的短号去掉一个。
    pub body: String,
    pub done: bool,
    pub replies: Vec<(String, String)>,
}

/// 末尾的短号去掉一个。
pub fn bare(text: &str) -> &str {
    let code = text
        .strip_suffix('〕')
        .and_then(|one| one.rsplit_once('〔'));
    let digits = |code: &str| !code.is_empty() && code.bytes().all(|one| one.is_ascii_digit());
    match code {
        Some((body, code)) if digits(code) => body,
        _ => text,
    }
}

/// 文件里的各条批注，和圈着哪几个字（全部接受以后的）。
pub fn threads(bytes: &[u8]) -> Vec<(Thread, String)> {
    covering(bytes, View::Accept)
}

fn covering(bytes: &[u8], view: View) -> Vec<(Thread, String)> {
    let files = reader::unzip(bytes);
    let Some(part) = files.get("word/comments.xml") else {
        return Vec::new();
    };
    let get = |one: &Node, name: &str| {
        let mut all = one.attrs.iter();
        let found = all.find(|one| one.0.rsplit(':').next() == Some(name));
        found.map(|one| one.1.clone())
    };
    let extended = files.get("word/commentsExtended.xml");
    let extended = extended.map(|one| reader::parse(one));
    let mut above: HashMap<String, (Option<String>, bool)> = HashMap::new();
    for one in extended.iter().flat_map(|one| &one.kids) {
        let id = get(one, "paraId").unwrap();
        let done = get(one, "done").as_deref() == Some("1");
        above.insert(id, (get(one, "paraIdParent"), done));
    }
    let mut covered: HashMap<String, String> = HashMap::new();
    let mut open: Vec<String> = Vec::new();
    let parts = PARTS.iter().filter_map(|name| files.get(*name));
    let lines = parts.flat_map(|part| reader::lines(&reader::parse(part), view));
    for line in lines {
        let mut things = line.things.iter().peekable();
        for at in 0..=line.text.len() {
            while let Some((_, thing)) = things.next_if(|one| one.0 == at) {
                if let Some(id) = thing.strip_prefix('‹') {
                    open.push(id.into());
                    covered.entry(id.into()).or_default();
                } else if let Some(id) = thing.strip_suffix('›') {
                    open.retain(|one| one != id);
                }
            }
            if let Some(letter) = line.text.get(at) {
                for id in &open {
                    covered.get_mut(id).unwrap().push(*letter);
                }
            }
        }
    }
    let mut tops: Vec<(String, Thread, String)> = Vec::new();
    for one in reader::parse(part).every("w:comment") {
        let id = one.every("w:p").last().and_then(|one| get(one, "paraId"));
        let id = id.unwrap_or_default();
        let words: String = one.every("w:t").iter().map(|one| &*one.text).collect();
        let who = one.attr("w:author").unwrap_or_default().to_string();
        let (parent, done) = above.get(&id).cloned().unwrap_or_default();
        let body = bare(&words).to_string();
        let top = parent.and_then(|parent| tops.iter_mut().find(|one| one.0 == parent));
        if let Some(top) = top {
            top.1.replies.push((who, body));
            continue;
        }
        let words = covered.get(one.attr("w:id").unwrap()).cloned();
        let one = Thread {
            who,
            body,
            done,
            replies: Vec::new(),
        };
        tops.push((id, one, words.unwrap_or_default()));
    }
    tops.into_iter().map(|one| (one.1, one.2)).collect()
}

/// 段落标记被删掉的空段：里面什么也没有的，收回来看不见，说明也就不会再说。
struct Struck {
    /// 删掉的那一处修订的号、谁删的。
    gone: (String, String),
    /// 收稿时说的那一句落在哪几个字上：插进来又删掉的，是后面那一段的字；只是删掉的，里面还有批注的记号
    /// 才看得见，就落在这个空段上。看不见的不说。
    stands: Option<String>,
}

/// 稿子的字：插进来的不算，删掉的还算。
fn plain(one: &Node) -> String {
    let each = one.kids.iter().map(|one| match &*one.name {
        "w:ins" | "w:moveTo" => String::new(),
        "w:t" | "w:delText" => one.text.clone(),
        _ => plain(one),
    });
    each.collect()
}

/// 两段并成了一段，导入时照修订说的那一句。
const JOINED: &str = "作者把这一段和下一段合并了。";

/// 照先后，一段一处。
fn struck(bytes: &[u8]) -> Vec<Struck> {
    let body = reader::parse(&reader::unzip(bytes)[BODY]);
    let lines = body.every("w:p");
    let all = lines.iter().enumerate().filter_map(|(nth, one)| {
        let mark = one.child("w:pPr")?.child("w:rPr")?;
        let gone = mark.child("w:del")?;
        let empty = one.every("w:t").is_empty() && one.every("w:delText").is_empty();
        let get = |name: &str| gone.attr(name).unwrap_or_default().to_string();
        let next = || {
            lines
                .get(nth + 1)
                .map_or_else(String::new, |one| plain(one))
        };
        let marks = ["Start", "End"].map(|end| format!("w:commentRange{end}"));
        let noted = marks.iter().any(|name| !one.every(name).is_empty())
            || !one.every("w:commentReference").is_empty();
        empty.then(|| Struck {
            gone: (get("w:id"), get("w:author")),
            stands: match mark.child("w:ins") {
                Some(_) => Some(next()),
                None => noted.then(String::new),
            },
        })
    });
    all.collect()
}

/// 每个人插入的字、删掉的字，照先后连着。
type Changes = BTreeMap<(String, bool), String>;

/// `twice`：只要插进来又被删掉的那些字。
fn revised(bytes: &[u8], twice: bool) -> Changes {
    fn walk(one: &Node, within: Option<(&str, bool)>, all: &mut [Changes; 2], twice: usize) {
        for one in &one.kids {
            let who = || one.attr("w:author").unwrap_or_default();
            let within = match one.name.as_str() {
                "w:ins" => Some((who(), true)),
                "w:del" => Some((who(), false)),
                "w:pPr" => continue,
                _ => within,
            };
            let twice = twice + usize::from(matches!(&*one.name, "w:ins" | "w:del"));
            if let ("w:t" | "w:delText", Some((who, added))) = (&*one.name, within) {
                for out in &mut all[..twice.min(2)] {
                    let all = out.entry((who.into(), added)).or_default();
                    all.push_str(&one.text);
                }
            }
            walk(one, within, all, twice);
        }
    }
    let mut all = [Changes::new(), Changes::new()];
    let files = reader::unzip(bytes);
    for part in PARTS.iter().filter_map(|name| files.get(*name)) {
        walk(&reader::parse(part), None, &mut all, 0);
    }
    let [all_of, both] = all;
    if twice { both } else { all_of }
}

/// `few` 的字照先后都在 `all` 里。
fn within(few: &str, all: &str) -> bool {
    let mut all = all.chars();
    few.chars().all(|one| all.any(|two| two == one))
}

/// `all` 里去掉 `few` 有的那几个，还剩哪些字。
fn without(all: &str, few: &str) -> String {
    let mut left = all.to_string();
    for one in few.chars() {
        if let Some(at) = left.find(one) {
            left.remove(at);
        }
    }
    left
}

/// `one` 的字，每一个在 `all` 里都有，不比它多。
fn made_of(one: &str, all: &str) -> bool {
    without(one, all).is_empty()
}

fn name_of(source: &MarkSource) -> &str {
    match source {
        MarkSource::Author { name } => name,
        _ => "编辑",
    }
}

/// 现稿里还开着的建议、批注，都写出去了，或者列着没有带出去；文件里没有多出来的。
/// `placed`：编辑重新放过位置的。
pub fn carried(book: &Book, built: &Built, placed: &BTreeSet<MarkId>) -> Result<(), String> {
    carried_with(book, built, placed, &Kept::new())
}

/// 同上。`kept`：编辑改写过的作者建议，留下的各是原来的哪几个字；批注只圈着那一笔的一部分时，照它逐字核。
pub fn carried_with(
    book: &Book,
    built: &Built,
    placed: &BTreeSet<MarkId>,
    kept: &Kept,
) -> Result<(), String> {
    let left: Vec<MarkId> = built.left_out.iter().map(|one| one.0).collect();
    let mut wanted = Changes::new();
    let wrote = LazyCell::new(|| Wrote::read(book));
    // 作者插进来、还没处置的字，照先后连着。
    let mut inserted = String::new();
    // 全部接受以后的每一个字，照先后。
    let mut flow: Vec<Seen> = Vec::new();
    for one in &book.paragraphs {
        let mine = book.marks.iter().filter(|mark| {
            (mark.kind, mark.state) == (MarkKind::Suggestion, MarkState::Open)
                && mark.placed
                && mark.paragraph == one.id
                && !left.contains(&mark.id)
        });
        let mut mine: Vec<_> = mine.collect();
        in_turn(&wrote, &mut mine);
        flow.extend(seen_in(one, &mine, &wrote));
        for mark in mine {
            if name_of(&mark.source) == "编辑" {
                continue;
            }
            let text = one.text.chars();
            let count = (mark.end - mark.start) as usize;
            let gone: String = text.skip(mark.start as usize).take(count).collect();
            let new = mark.replacement.clone().unwrap();
            inserted += &new;
            for (added, words) in [(false, gone), (true, new)] {
                if !words.is_empty() {
                    let key = (name_of(&mark.source).to_string(), added);
                    wanted.entry(key).or_default().push_str(&words);
                }
            }
        }
    }
    let mut found = revised(&built.bytes, false);
    // 编辑自己的不算：他改稿也署这个名。
    found.retain(|(who, _), _| who != "编辑");
    // 插进来又被删掉的字，收回来时两边都不算，书库里没有它；文件里照原样留着，它那一处重写过的可以没有。
    // 多出来的只能是这样的字，别的一个不多、一个不少，先后也不变。
    let spare = revised(&book.original, true);
    let keys: BTreeSet<_> = found.keys().chain(wanted.keys()).cloned().collect();
    for key in keys {
        let all = [&found, &wanted, &spare].map(|one| one.get(&key).map_or("", |one| one));
        let [found, wanted, spare] = all;
        if !within(wanted, found) || !made_of(&without(found, wanted), spare) {
            return Err(format!(
                "{key:?} 的修订读出“{found}”，该是“{wanted}”，插进来又删掉的有“{spare}”"
            ));
        }
    }

    let found = threads(&built.bytes);
    // 稿子里的每一条，和文件里的对上。
    let mut wrote_as: Vec<Carried> = Vec::new();
    let mut groups: HashMap<BundleId, Vec<&Mark>> = HashMap::new();
    for one in &book.marks {
        if let Some(group) = one.group {
            groups.entry(group).or_default().push(one);
        }
    }
    let again = Book::open(built.bytes.clone(), AsMarks);
    // 跨段的一条收成几截，只算一条。
    let mut whole = BTreeSet::new();
    // 收回来还会再说一遍的，只是照修订现说的那几句：收回来那一条得真是照修订说的。文件里本来就写着的批注，话再像
    // 也是批注，已经和稿子里的对过一次，不能再当一份证据。（原来是先数话像说明的，再减掉文件里写着的；同一句话
    // 文件里写着一条、照修订又说了一条、导入时并成一条的，就减多了。）
    let told_as = Wrote::read(&again);
    let fresh = again.marks.iter().filter_map(|one| {
        let body = one.body.clone().filter(|body| told(body))?;
        told_as.note(one)?;
        let new = one.group.is_none_or(|group| whole.insert(group));
        new.then(|| (name_of(&one.source).to_string(), body))
    });
    let still: Vec<_> = fresh.collect();
    // 插进来的空段又被并掉的，里面的批注没有了以后也看不见，那一处修订照原样留着。
    let (struck, after) = (struck(&book.original), struck(&built.bytes));
    // 收回来还会说的那几处，`still` 里已经有了，不能再当一份证据。
    let spoken = again
        .marks
        .iter()
        .filter(|one| one.body.as_deref() == Some(JOINED));
    let mut spoken: Vec<_> = spoken.filter_map(|one| told_as.note(one)).collect();
    let silent = struck.iter().enumerate().filter(|(_, spot)| {
        let kept = after.iter().any(|two| two.gone == spot.gone);
        let here = |one: &&(String, String)| {
            (&one.0, Some(&one.1)) == (&spot.gone.1, spot.stands.as_ref())
        };
        let said = spoken.iter().position(here).filter(|_| kept);
        kept && said.map(|nth| spoken.swap_remove(nth)).is_none()
    });
    let silent: Vec<_> = silent.collect();
    // 各条批注各圈不准的，清单里说了几次。
    let doubts = doubts(built, &book.original)?;
    let mut seen = Vec::new();
    let mut late = Vec::new();
    let before = threads(&book.original);
    // 除掉作者插的字，本来就只停在一个点上的。
    let points = covering(&book.original, View::Reject).into_iter();
    let points: Vec<_> = points.filter(|one| one.1.is_empty()).collect();
    // 文件里遮掉了藏着的字的“建议改为”，已经认给一条建议的。
    let mut veils = BTreeSet::new();
    for mark in &book.marks {
        let replies = mark.replies.iter();
        let replies = replies.map(|one| (one.author.clone(), one.body.clone()));
        let mut one = Thread {
            who: name_of(&mark.source).into(),
            body: mark.body.clone().unwrap_or_default(),
            done: mark.state == MarkState::Resolved,
            replies: replies.collect(),
        };
        let out = left.contains(&mark.id);
        match mark.kind {
            MarkKind::Suggestion => {
                if mark.state != MarkState::Open {
                    continue;
                }
                // 写不成修订的改成批注；写成修订的，下面有回复才有批注。
                if out && mark.placed {
                    let what = match mark.replacement.as_deref().unwrap() {
                        "" => "建议删掉这几个字。".into(),
                        words => format!("建议改为“{words}”。"),
                    };
                    let own = one.body;
                    one.body = what + &own;
                    // 换上的字有藏着的，引的时候遮掉，说法就不一样：照文件里的那一句认，一句只认一次。换上的字别处核。
                    let tail = format!("”。{own}");
                    let near = |nth: &usize| {
                        let two = &found[*nth].0;
                        let veiled = two.body.contains("在原稿里是藏着的");
                        let turned = two.body.starts_with("建议改为“") && two.body.ends_with(&tail);
                        let mine = (&two.who, &two.replies) == (&one.who, &one.replies);
                        mine && veiled && turned && !veils.contains(nth)
                    };
                    let whole = found.iter().any(|two| two.0 == one);
                    let said = (0..found.len()).find(near).filter(|_| !whole);
                    if let Some(nth) = said {
                        veils.insert(nth);
                        one.body = found[nth].0.body.clone();
                    }
                } else if out || one.replies.is_empty() {
                    continue;
                }
                wrote_as.push(Carried {
                    one,
                    circle: None,
                    unsaid: None,
                });
                continue;
            }
            MarkKind::Comment if mark.state != MarkState::Rejected => {}
            _ => continue,
        }
        let parts = match mark.group {
            Some(group) if seen.contains(&group) => continue,
            Some(group) => {
                seen.push(group);
                groups[&group].clone()
            }
            None => vec![mark],
        };
        if parts.iter().any(|one| left.contains(&one.id)) {
            // 列着没有带出去的：原件里那一条还在的，照原样留着。
            late.push(one);
            continue;
        }
        // 挪过段的，从最前一处圈到最后一处，中间添的段也在里面。
        let place = |mark: &Mark| {
            let mut all = book.paragraphs.iter();
            all.position(|one| one.id == mark.paragraph)
        };
        let ends = parts.iter().filter_map(|one| {
            let nth = place(one)?;
            Some([(nth, one.start), (nth, one.end)])
        });
        let ends: Vec<_> = ends.flatten().collect();
        let mut words = String::new();
        if let (Some(from), Some(to)) = (ends.iter().min(), ends.iter().max()) {
            for (nth, one) in book.paragraphs.iter().enumerate() {
                let text = one.text.chars().zip(0..);
                let mine = text.filter(|one| ((nth, one.1) >= *from) && (nth, one.1) < *to);
                words.extend(mine.map(|one| one.0));
            }
        }
        // 旁边有建议的，换上的字也在里面。原来停在一个点上、只圈着修订里插的字的，导入时扩成了旁边一个字，
        // 文件里还在原处。别处另有用例。
        let near_by = |two: &Mark| {
            let Some(nth) = place(two) else { return false };
            let (from, to) = (ends.iter().min(), ends.iter().max());
            (two.kind, two.state) == (MarkKind::Suggestion, MarkState::Open)
                && Some(&(nth, two.start)) <= to
                && from <= Some(&(nth, two.end))
        };
        let near = parts.iter().any(|one| !one.placed) || book.marks.iter().any(near_by);
        // 圈着几个字、旁边有建议的：建议在不在圈里、换上的字算哪一头，两种都对，范围核不了，字照核。
        // 建议没有碰到的字都要圈着，多出来的只能是建议去掉的、换上的，和作者插的。
        let beside: Vec<&Mark> = match parts.iter().all(|one| one.placed) {
            true => book.marks.iter().filter(|two| near_by(two)).collect(),
            false => Vec::new(),
        };
        let mut sure = String::new();
        let mut spare = inserted.clone();
        if let (Some(from), Some(to)) = (ends.iter().min(), ends.iter().max()) {
            for (nth, one) in book.paragraphs.iter().enumerate() {
                for (letter, at) in one.text.chars().zip(0..) {
                    let mut mine = beside.iter().filter(|two| two.paragraph == one.id);
                    if mine.any(|two| two.start <= at && at < two.end) {
                        spare.push(letter);
                    } else if (nth, at) >= *from && (nth, at) < *to {
                        sure.push(letter);
                    }
                }
            }
        }
        spare.extend(
            beside
                .iter()
                .flat_map(|one| one.replacement.iter().flat_map(|one| one.chars())),
        );
        // 原件里这一条本来就圈着的字也算：它跨过几段删掉的字的，稿子里只落在头一段。
        let itself = |two: &&(Thread, String)| {
            let body = two.0.body == one.body || bare(&two.0.body) == one.body;
            mark.imported.is_some() && two.0.who == one.who && body
        };
        let mine = before.iter().filter(itself);
        let mine: Vec<String> = mine.map(|two| two.1.clone()).collect();
        spare.extend(mine.iter().flat_map(|one| one.chars()));
        // 圈着的字还在、位置也明确的，不能一个字也没圈着；原件里这一条本来就停在一个点上的除外。
        let point = mine.iter().any(String::is_empty) || points.iter().any(|two| itself(&two));
        // 位置待确认的，圈着哪里稿子里说不准，字也核不了。
        let sited = parts.iter().all(|one| one.placed);
        let loose = near || mark.imported.is_some();
        // 导入时加的说明，那一处修订原样还在的，收回来又会说一遍，不用写成批注。别的都认完了再认它。
        let said = (one.who.clone(), one.body.clone());
        let note = mark.source != MarkSource::Editor && told(&one.body);
        // 只管就落在那一段里的那一条，别处同一个人名下一样的话不能借它。
        let id = wrote.comment(book, mark);
        // 只有导入时照这一处修订现说的那一句可以不写：那个回车是谁删的、紧跟着的是不是那一段，都要对上。文件里真有的
        // 批注，话一样也不能少。
        let unseen = wrote.note(mark).filter(|_| note).into_iter();
        let unseen = unseen.flat_map(|(who, text)| {
            let all = silent.iter().filter(|(_, spot)| {
                one.body == JOINED && (who, Some(text)) == (&spot.gone.1, spot.stands.as_ref())
            });
            all.map(|(nth, _)| *nth).collect::<Vec<_>>()
        });
        let unseen: Vec<usize> = unseen.collect();
        // 收回来会再说一遍的，顶的只能是照修订现说的那一句；文件里作者自己写的批注，话一样也不能借它。
        let quiet = !unseen.is_empty() || wrote.note(mark).is_some() && still.contains(&said);
        let told = !one.done && one.replies.is_empty() && quiet;
        // 原件里圈着的就没有这几个字，是导入时扩出来的。
        let widened = mine.iter().any(|one| !within(&sure, one));
        let mut lone: Vec<String> = match loose {
            true => vec![inserted.clone()],
            false => Vec::new(),
        };
        lone.extend(beside.iter().filter_map(|one| one.replacement.clone()));
        // 原件里圈着的几个字接着两条建议的，照样在原处。
        if near {
            lone.extend(mine);
        }
        // 圈着作者插的字的，一个字一个字核。
        let exact = id.and_then(|id| exact(book, (&wrote, id, kept), (&parts, &left), &flow));
        // 采纳以后改过、用例照标记旁边没找到的那几个字：产品找到了圈着的，也是原来圈着的字。
        let (exact, sought) = exact.map_or((None, String::new()), |one| (Some(one.0), one.1));
        spare.push_str(&sought);
        // 改写过、又只圈着一部分的，留下的是哪几个字得有人交代，不然核不了。
        let weak = id.and_then(|id| reworked(book, (&wrote, id), (&parts, &left), kept));
        if let Some(nth) = weak {
            let which = Some(Which::Suggestion(nth));
            let now = (book.marks.iter()).find(|one| one.imported.map(|one| one.which) == which);
            let now = now.map(|one| (one.state, one.replacement.clone()));
            return Err(format!(
                "作者的第 {nth} 条建议改写过，批注只圈着它的一部分：用例没有交代留下的是原来的哪几个字（原来“{}”，现在 {now:?}）",
                wrote.words[&nth]
            ));
        }
        // 编辑换过地方的，照标记也对，还照原来的也对。
        let again = parts.iter().any(|one| placed.contains(&one.id));
        let exact = exact.and_then(|(words, sure)| match sure {
            Reach::Sure if again => Some((words, Reach::Free)),
            Reach::Broken | Reach::Lost | Reach::Left if again => None,
            _ => Some((words, sure)),
        });
        // 圈不准的列着：圈着其中连着的几个就行。
        let doubt = id.and_then(|id| doubts.iter().position(|one| one.0.contains(id)));
        let words = match &exact {
            Some((words, Reach::Sure)) => words.clone(),
            _ => words,
        };
        let circle = Circle {
            words: words.clone(),
            near,
            empty: !sited || sure.is_empty() || point,
            placed: sited,
            sure,
            widened,
            spare,
            lone,
            exact,
            listed: doubt.is_some(),
            more: false,
            doubt,
        };
        wrote_as.push(Carried {
            one,
            circle: Some(circle),
            unsaid: told.then_some((said, unseen)),
        });
    }

    // 几条长得一样、清单里分不开的，说了几次就只能有几条圈不准，哪一句说的是哪一条也分不开：轮着当，
    // 有一种说得通就行。
    let mut last = Ok(());
    for told in choices(&wrote_as, &doubts)? {
        let mut wrote_as = wrote_as.clone();
        for (nth, said) in told {
            let circle = wrote_as[nth].circle.as_mut().unwrap();
            (circle.listed, circle.more) = (said.is_some(), said == Some(true));
        }
        last = settled(wrote_as, found.clone(), still.clone(), late.clone());
        if last.is_ok() {
            break;
        }
    }
    last
}

/// 一种分法：第几条批注算不算列着，配的那一句有没有说可能多圈了。
type Told = Vec<(usize, Option<bool>)>;

/// 分法最多试这么多种，再多就不是这里核得了的。
const WAYS: usize = 4096;

/// `count` 条里挑出几条当成列着的，各配一句：`yes` 句说可能多圈了，`no` 句没有这样说。句子比条数多的，每条都配上。
fn ways(count: usize, yes: usize, no: usize) -> Vec<Vec<Option<bool>>> {
    fn go(
        left: usize,
        (yes, no, need): (usize, usize, usize),
        one: &mut Vec<Option<bool>>,
        out: &mut Vec<Vec<Option<bool>>>,
    ) {
        if out.len() > WAYS {
            return;
        }
        if left == 0 {
            out.push(one.clone());
            return;
        }
        let mut next = |said: Option<bool>, rest: (usize, usize, usize)| {
            one.push(said);
            go(left - 1, rest, one, out);
            one.pop();
        };
        if need > 0 && yes > 0 {
            next(Some(true), (yes - 1, no, need - 1));
        }
        if need > 0 && no > 0 {
            next(Some(false), (yes, no - 1, need - 1));
        }
        if left > need {
            next(None, (yes, no, need));
        }
    }
    let mut out = Vec::new();
    go(
        count,
        (yes, no, count.min(yes + no)),
        &mut Vec::new(),
        &mut out,
    );
    out
}

/// 每一种分法：第几条算不算列着、配的那一句有没有说可能多圈了。`doubts`：各说的是哪几号批注，各说了哪几句。
fn choices(all: &[Carried], doubts: &[Doubt]) -> Result<Vec<Told>, String> {
    let mut out = vec![Vec::new()];
    for (key, (_, said)) in doubts.iter().enumerate() {
        let mine = (0..all.len()).filter(|&nth| {
            let circle = all[nth].circle.as_ref();
            circle.is_some_and(|circle| circle.doubt == Some(key))
        });
        let mine: Vec<usize> = mine.collect();
        let yes = said.iter().filter(|one| **one).count();
        let some = ways(mine.len(), yes, said.len() - yes);
        if some.len().saturating_mul(out.len()) > WAYS {
            return Err(format!(
                "核法没判（不是成品错）：清单里分不开的批注太多（{} 条里 {} 句），分法超过上限",
                mine.len(),
                said.len()
            ));
        }
        out = out
            .iter()
            .flat_map(|one| {
                some.iter().map(|two| {
                    let two = mine.iter().copied().zip(two.iter().copied());
                    one.iter().copied().chain(two).collect()
                })
            })
            .collect();
    }
    Ok(out)
}

/// 一模一样的几条一起认：文件里的每一条都有着落，稿子里的每一条都写出去了，圈得都对。
fn settled(
    wrote_as: Vec<Carried>,
    found: Vec<(Thread, String)>,
    mut still: Vec<(String, String)>,
    mut late: Vec<Thread>,
) -> Result<(), String> {
    // 一处证据只用一次。
    let mut used = BTreeSet::new();
    let mut threads: BTreeMap<Thread, (Vec<Carried>, Vec<String>)> = BTreeMap::new();
    for one in wrote_as {
        threads.entry(one.one.clone()).or_default().0.push(one);
    }
    for (one, words) in found {
        threads.entry(one).or_default().1.push(words);
    }
    for (one, (mine, found)) in threads {
        let fits = |nth: usize, at: usize| {
            let circle = mine[nth].circle.as_ref();
            circle.is_none_or(|circle| circle.fits(&found[at]))
        };
        let circles: Vec<_> = mine.iter().map(|one| &one.circle).collect();
        let covered = found.join("”“");
        let wrong = |what: &str| {
            Err(format!(
                "{what}：{one:?} 圈着“{covered}”，该是：{circles:?}"
            ))
        };
        let must: Vec<usize> = (0..mine.len())
            .filter(|&nth| mine[nth].unsaid.is_none())
            .collect();
        if must.len() > found.len() {
            return wrong("批注没有写出去，也没有列着");
        }
        if paired(must.len(), found.len(), |one, at| fits(must[one], at)) < must.len() {
            return wrong("圈得不对");
        }
        let count = paired(found.len(), mine.len(), |at, nth| fits(nth, at));
        // 列着没有带出去的，原件里那一条还在的，照原样留着。
        for _ in count..found.len() {
            let same = |two: &Thread| (&two.who, &two.body) == (&one.who, &one.body);
            match late.iter().position(same) {
                Some(nth) => _ = late.swap_remove(nth),
                None => return wrong("圈得不对，或者多了"),
            }
        }
        // 没有写成批注的说明，收回来还会说一遍。
        let quiet: Vec<_> = mine.iter().filter_map(|one| one.unsaid.as_ref()).collect();
        for _ in count..mine.len() {
            let nth = still
                .iter()
                .position(|two| quiet.iter().any(|one| one.0 == *two));
            let again = match nth {
                Some(nth) => still.swap_remove(nth) == quiet[0].0,
                None => {
                    let mut spots = quiet.iter().flat_map(|one| &one.1);
                    spots.any(|&spot| used.insert(spot))
                }
            };
            if !again {
                return wrong("批注没有写出去，也没有列着");
            }
        }
    }
    Ok(())
}

/// 稿子里的一条，写成批注该是什么样。
#[derive(Clone)]
struct Carried {
    one: Thread,
    /// 改成批注的建议、建议下面的回复不核圈着哪里。
    circle: Option<Circle>,
    /// 导入时加的说明可以不写：收回来会再说的那一句；一点也看不见的，不用再说，是哪一处（[`struck`] 里的第几处，
    /// 长得一样的都算）。
    unsaid: Option<((String, String), Vec<usize>)>,
}

/// 两边最多能配上几对。
fn paired(left: usize, right: usize, fits: impl Fn(usize, usize) -> bool) -> usize {
    fn find(
        one: usize,
        right: usize,
        fits: &impl Fn(usize, usize) -> bool,
        seen: &mut [bool],
        taken: &mut [Option<usize>],
    ) -> bool {
        (0..right).any(|at| {
            if seen[at] || !fits(one, at) {
                return false;
            }
            seen[at] = true;
            let free = taken[at].is_none_or(|other| find(other, right, fits, seen, taken));
            if free {
                taken[at] = Some(one);
            }
            free
        })
    }
    let mut taken = vec![None; right];
    let each =
        (0..left).filter(|&one| find(one, right, &fits, &mut vec![false; right], &mut taken));
    each.count()
}

/// 一条批注在文件里该圈着哪些字。
#[derive(Debug, Clone)]
struct Circle {
    /// 稿子里圈着的字。
    words: String,
    /// 旁边有建议，或者位置待确认。
    near: bool,
    /// 一个字也没圈着的算不算对。
    empty: bool,
    placed: bool,
    /// 建议没有碰到的字，都要圈着。
    sure: String,
    /// 那几个字里有导入时扩出来的，不圈着也对。
    widened: bool,
    /// 多出来的只能是这里面的。
    spare: String,
    /// 多半是换上的、插进来的一整串：圈着其中的几个也对，可是上面该圈着的一个也不能少。
    lone: Vec<String>,
    /// 原件里圈着作者插的字的：该圈着哪几个字。
    exact: Option<(String, Reach)>,
    /// 列着圈不准。
    listed: bool,
    /// 而且说了可能多圈了几个字，或者说不准是多是少。
    more: bool,
    /// 是 [`doubts`] 里的第几样。
    doubt: Option<usize>,
}

/// 算出来的几个字准不准。
#[derive(Debug, Clone, Copy, PartialEq)]
enum Reach {
    /// 一字不差就是这几个字。
    Sure,
    /// 中间、旁边有编辑写的字，或者位置待确认，圈到哪里为止不只一种对法：这是一种。
    Free,
    /// 中间隔着别的插进来的字，圈不成一截：圈着其中一截，还要列着。
    Broken,
    /// 采纳了的几个字，用例自己照标记旁边找、没找到（不是两头都像、几笔相争那种真说不准；产品是照字在那一段的
    /// 新字里找的，找得到）：圈得一字不差就对，不用列；不然要列着。
    Lost,
    /// 采纳以后改过几个字，最后那个字还紧挨在标记前面：那个字得圈着，夹在中间新打的也就在圈里；不然要列着。
    Left,
}

/// 全部接受以后的一个字。
struct Seen {
    letter: char,
    what: What,
}

#[derive(Clone, Copy, PartialEq)]
enum What {
    /// 稿子第几段的第几个字；建议删掉、换掉的也在这里，读不出来。
    Text(ParagraphId, u32, bool),
    /// 作者的第几条建议插进来的第几个字。
    Added(u32, usize),
    /// 别的建议换上的。
    New,
}

/// 一段里照先后的每一个字。`mine`：还开着的建议，照先后。
fn seen_in(line: &Paragraph, mine: &[&Mark], wrote: &Wrote) -> Vec<Seen> {
    // 换上的字：放在第几个字以前，第几条建议的第几个。
    let mut new = Vec::new();
    for (order, mark) in mine.iter().enumerate() {
        let nth = match mark.imported.map(|one| one.which) {
            Some(Which::Suggestion(nth)) => Some(nth),
            _ => None,
        };
        // 去掉的还是那几个字，才照原件写在它们前面、后面或者中间；不知道的写在后面。
        let (from, to) = (mark.start as usize, mark.end as usize);
        let gone: String = line.text.chars().take(to).skip(from).collect();
        let known = nth.filter(|nth| wrote.quotes.get(nth) == Some(&gone));
        let known = known.and_then(|nth| wrote.added.get(&nth));
        let words = mark.replacement.iter().flat_map(|one| one.chars());
        new.extend(words.enumerate().map(|(at, letter)| {
            let after = known.and_then(|one| one.get(at));
            let place = after.map_or(mark.end, |one| mark.end.min(mark.start + one.after));
            let what = nth.map_or(What::New, |nth| What::Added(nth, at));
            (place, order, Seen { letter, what })
        }));
    }
    new.sort_by_key(|one| (one.0, one.1));
    let mut new = new.into_iter().peekable();
    let mut out = Vec::new();
    let gone = |at: u32| mine.iter().any(|one| one.start <= at && at < one.end);
    let letters: Vec<char> = line.text.chars().collect();
    for at in 0..=letters.len() as u32 {
        while let Some((_, _, one)) = new.next_if(|one| one.0 <= at) {
            out.push(one);
        }
        if let Some(&letter) = letters.get(at as usize) {
            let what = What::Text(line.id, at, gone(at));
            out.push(Seen { letter, what });
        }
    }
    out
}

/// 原件里圈着作者插的字的一条批注，写出去该圈着哪几个字：还在的插进来的字原来圈着哪几个就是哪几个，连着标记盖着的字。
/// 说不准在哪里的没有。
fn exact(
    book: &Book,
    (wrote, id, kept): (&Wrote, &String, &Kept),
    (parts, left): (&[&Mark], &[MarkId]),
    flow: &[Seen],
) -> Option<((String, Reach), String)> {
    let mut reach = Reach::Sure;
    let (mut lost, mut missed, mut emptied) = (false, false, false);
    let mut stub = false;
    let mut sought = String::new();
    let mut mine = BTreeSet::new();
    let mut taken = HashMap::new();
    let mut typed: BTreeSet<(u32, usize)> = BTreeSet::new();
    // 采纳了、停在同一处的别的几条。字比它多的、一样多的又以同样几个字结尾，紧挨着标记的就不一定是它的。
    let rival = |mine: &Mark| {
        let ends = |one: &Mark| (one.paragraph, one.end);
        let mut all = book.marks.iter().filter(|one| {
            let accepted = (one.kind, one.state) == (MarkKind::Suggestion, MarkState::Accepted);
            accepted && one.id != mine.id && ends(one) == ends(mine)
        });
        let text = book.paragraphs.iter().find(|one| one.id == mine.paragraph);
        let text: String = text.map_or_else(String::new, |line| {
            line.text.chars().take(mine.end as usize).collect()
        });
        let own = mine.replacement.as_deref().unwrap_or_default();
        all.any(|one| {
            let other = one.replacement.as_deref().unwrap_or_default();
            other.ends_with(own) && text.ends_with(other)
        })
    };
    for (&nth, letters) in &wrote.added {
        let own = |mark: &&Mark| mark.imported.map(|one| one.which) == Some(Which::Suggestion(nth));
        let mark = book.marks.iter().find(own)?;
        let some = letters.iter().any(|one| one.within.contains(id));
        // 采纳了的，紧挨在标记前面的就是那几个字；不挨着的说不准在哪里。
        if some && mark.state == MarkState::Accepted {
            let words: Vec<char> = mark.replacement.as_deref()?.chars().collect();
            // 先改写成一个字也没有才采纳的，没有哪几个字要找。
            if words.is_empty() {
                emptied = true;
                continue;
            }
            let there = |from: &usize| {
                let line = book.paragraphs.iter().find(|one| one.id == mark.paragraph);
                let text = line.map(|one| one.text.chars().skip(*from).take(words.len()));
                text.is_some_and(|text| text.eq(words.iter().copied()))
            };
            // 位置待确认的，标记停在那几个字前面，或者紧跟在后面；两头都像的说不准。
            let before = (mark.end as usize).checked_sub(words.len()).filter(there);
            let after = Some(mark.start as usize).filter(|from| !mark.placed && there(from));
            let from = match (before, after) {
                _ if rival(mark) => None,
                (Some(one), Some(two)) if one != two => None,
                _ => before.or(after),
            };
            let Some(from) = from else {
                // 两头各有一样的字、几笔争同一处的，是真说不准；标记旁边根本找不到的，只是用例这种找法找不到。
                let alike = matches!((before, after), (Some(one), Some(two)) if one != two);
                // 采纳以后改过几个字、最后那个字还紧挨在标记前面的：那个字认得出。
                let line = book.paragraphs.iter().find(|one| one.id == mark.paragraph);
                let last = (mark.end as usize)
                    .checked_sub(1)
                    .and_then(|at| line?.text.chars().nth(at));
                sought.extend(&words);
                match rival(mark) || alike {
                    true => lost = true,
                    false if mark.placed && last == words.last().copied() => stub = true,
                    false => missed = true,
                }
                continue;
            };
            if !mark.placed {
                reach = Reach::Free;
            }
            let all = (0..words.len()).map(|at| (from + at) as u32);
            taken.extend(
                (0..)
                    .zip(all)
                    .map(|(which, at)| ((mark.paragraph, at), (nth, which))),
            );
        }
        // 改写过的，一整笔都圈着的还是整笔；只圈着一部分的，照改写时记下的：留下的是原来圈着的哪几个，就是哪几个。
        let words = mark.replacement.as_deref().unwrap_or_default();
        let open = [MarkState::Open, MarkState::Accepted].contains(&mark.state);
        if open && wrote.words.get(&nth).is_none_or(|old| old != words) {
            let written = some && !left.contains(&mark.id);
            let count = if written { words.chars().count() } else { 0 };
            // 写不成修订、改成批注的，字不在正文里，没有哪几个字要认。
            if some && !written {
                emptied = true;
                continue;
            }
            // 改写时编辑新写进去的字（不是原来哪个字留下来的）：贴着圈边的圈不圈都行，夹在圈着的字中间的自然在圈里，
            // 不算“隔着别人插进来的字”。
            if let Some(from) = kept.get(&mark.id) {
                let new = (0..count).filter(|at| from.get(*at).copied().flatten().is_none());
                typed.extend(new.map(|at| (nth, at)));
            }
            if some && !letters.iter().all(|one| one.within.contains(id)) {
                let from = kept.get(&mark.id)?;
                let circled = |at: &usize| {
                    let old = from.get(*at).copied().flatten();
                    old.is_some_and(|old| {
                        letters.get(old).is_some_and(|one| one.within.contains(id))
                    })
                };
                let left: Vec<usize> = (0..count).filter(circled).collect();
                // 留下的字有个一样的孪生字删掉了，两个又一个圈着、一个没圈着：光看改写前后分不出留下的是哪一个，
                // 圈到哪里不只一种说法。（用例记着留的是哪一个，产品看不到。）
                let was: Vec<char> = wrote
                    .words
                    .get(&nth)
                    .into_iter()
                    .flat_map(|one| one.chars())
                    .collect();
                let used: BTreeSet<usize> = from.iter().flatten().copied().collect();
                let inside =
                    |old: usize| letters.get(old).is_some_and(|one| one.within.contains(id));
                let twin = |old: usize| {
                    (0..was.len()).any(|other| {
                        !used.contains(&other)
                            && was[other] == was[old]
                            && inside(other) != inside(old)
                    })
                };
                if used.iter().any(|old| *old < was.len() && twin(*old)) && reach == Reach::Sure {
                    reach = Reach::Free;
                }
                emptied |= left.is_empty();
                mine.extend(left.into_iter().map(|at| (nth, at)));
                continue;
            }
            emptied |= some && count == 0;
            mine.extend((0..count).map(|at| (nth, at)));
            continue;
        }
        let each = letters.iter().enumerate();
        let each = each.filter(|(_, one)| one.within.contains(id));
        mine.extend(each.map(|(at, _)| (nth, at)));
    }
    if mine.is_empty() && !lost && !missed && !stub && !emptied
        || parts.iter().any(|one| !one.placed)
    {
        return None;
    }
    if lost {
        reach = Reach::Broken;
    } else if stub {
        reach = Reach::Left;
    } else if missed {
        reach = Reach::Lost;
    }
    let hollow = !wrote.old.contains(id);
    let covered = |id: ParagraphId, at: u32| {
        let mut all = parts.iter();
        all.any(|one| one.paragraph == id && one.start <= at && at < one.end)
    };
    let own = |one: &Seen| match one.what {
        What::Text(id, at, _) => match taken.get(&(id, at)) {
            Some(one) => mine.contains(one),
            None => !hollow && covered(id, at),
        },
        What::Added(nth, at) => mine.contains(&(nth, at)),
        What::New => false,
    };
    let ends = flow.iter().position(own).zip(flow.iter().rposition(own));
    let Some((from, to)) = ends else {
        // 圈着的字一个也没有了，不圈到别的字上去。
        return hollow.then(|| ((String::new(), reach), sought));
    };
    // 作者那一笔只删字、编辑改写成换字的，换上的也是编辑新写的。
    let fresh = |one: &Seen| match one.what {
        What::Added(nth, at) => {
            wrote.added.get(&nth).is_none_or(Vec::is_empty) || typed.contains(&(nth, at))
        }
        what => what == What::New,
    };
    // 末一个字编辑建议换成别的，换上的跟着它。
    let swapped = matches!(flow[to].what, What::Text(_, _, true));
    let more = flow[to + 1..].iter();
    let more = more.take_while(|one| swapped && fresh(one));
    let to = to + more.count();
    let run = &flow[from..=to];
    // 中间隔着别的字的，圈到哪里为止另有用例。标记盖着的字中间的不算隔着。
    let core = |one: &Seen| own(one) && matches!(one.what, What::Text(..));
    let core = run.iter().position(core).zip(run.iter().rposition(core));
    let core = core.map_or(0..0, |(one, two)| one..two);
    let each = run.iter().enumerate();
    for (_, one) in each.filter(|(at, one)| !own(one) && !core.contains(at)) {
        // 圈不圈都行的只有编辑新写的，和稿子里分不清新旧的。
        if matches!(one.what, What::Added(..)) && !fresh(one) {
            reach = Reach::Broken;
        } else if reach == Reach::Sure {
            reach = Reach::Free;
        }
    }
    let beside = [from.checked_sub(1), Some(to + 1)];
    let beside = beside.into_iter().flatten().filter_map(|at| flow.get(at));
    if reach == Reach::Sure && beside.chain(run).any(fresh) {
        reach = Reach::Free;
    }
    let read = run
        .iter()
        .filter(|one| !matches!(one.what, What::Text(_, _, true)));
    Some(((read.map(|one| one.letter).collect(), reach), sought))
}

/// 只圈着一笔插入的一部分、那一笔又改写过、`kept` 里又没有记下留了哪几个字的：是作者的第几条建议。
fn reworked(
    book: &Book,
    (wrote, id): (&Wrote, &String),
    (parts, left): (&[&Mark], &[MarkId]),
    kept: &Kept,
) -> Option<u32> {
    // 位置待确认的，圈着哪里稿子里说不准，本来就不逐字核。
    if parts.iter().any(|one| !one.placed) {
        return None;
    }
    for (nth, letters) in &wrote.added {
        let which = Some(Which::Suggestion(*nth));
        let mark = (book.marks.iter()).find(|one| one.imported.map(|one| one.which) == which)?;
        let mine = letters.iter().map(|one| one.within.contains(id));
        let open = [MarkState::Open, MarkState::Accepted].contains(&mark.state);
        if !open || !mine.clone().any(|one| one) || mine.clone().all(|one| one) {
            continue;
        }
        // 写不成修订、改成批注的，字不在正文里，不用认。
        let now = mark.replacement.as_deref()?;
        if !left.contains(&mark.id) && wrote.words[nth] != now && !kept.contains_key(&mark.id) {
            return Some(*nth);
        }
    }
    None
}

impl Circle {
    /// 该圈着的字都圈着，或者本来就可以不圈。
    fn free(&self, covered: &str) -> bool {
        self.empty || self.widened || within(&self.sure, covered)
    }

    fn fits(&self, covered: &str) -> bool {
        if let Some((exact, reach)) = &self.exact {
            // 说了可能多圈的，多出来的也只能是作者插的、换上的。
            let more = self.more
                && covered.contains(&**exact)
                && made_of(&without(covered, exact), &self.spare);
            // 列着的，认得出的那几个字也得圈着：只许照认得出的圈，或者说了可能多圈时多带上几个插的字。
            let part = self.listed && (covered == exact || more);
            match reach {
                // 认得准的，列了一条也不能少圈、不能缩成一个点。
                Reach::Sure => return covered == exact,
                Reach::Free if covered == exact || part => return true,
                Reach::Free => {}
                Reach::Broken => return part,
                // 用例没找到采纳了的那几个字，产品找到了：圈着的都是原来圈着的那一笔里的字，也对。
                Reach::Lost | Reach::Left => {
                    let found = !covered.is_empty() && made_of(covered, &self.spare);
                    // 采纳以后又改过几个字的：剩下的那个认得出的字还得圈着，夹在它和原来圈着的字中间新打的也就在
                    // 圈里。多出来的那一截，最外头那个字得是作者插过的字。
                    let edge = |rest: &str, last: bool| {
                        let mut all = rest.chars();
                        let letter = if last { all.next_back() } else { all.next() };
                        letter.is_some_and(|one| self.spare.contains(one))
                    };
                    let grown = (covered.strip_prefix(&**exact))
                        .is_some_and(|rest| edge(rest, true))
                        || (covered.strip_suffix(&**exact)).is_some_and(|rest| edge(rest, false));
                    // 那个字认得出的，光圈着原来的几个字不够。
                    let loose = *reach == Reach::Lost;
                    return loose && (covered == exact || found) || part || grown;
                }
            }
        }
        let letters = || {
            let more = || without(covered, &self.sure);
            !self.placed || within(&self.sure, covered) && made_of(&more(), &self.spare)
        };
        match covered.is_empty() {
            true => self.words.is_empty() || self.empty && (self.near || !self.lone.is_empty()),
            false => {
                covered == self.words
                    || self.lone.iter().any(|one| one.contains(covered)) && self.free(covered)
                    || self.near && letters()
            }
        }
    }
}

/// 收回来以后：短号不进书库。和说明一字不差的话，账上是编辑写的（`typed`，账上的那几行）还是编辑的，
/// 一条不多、一条不少；别的都不算编辑说的。
pub fn received(book: &Book, typed: &[&Exported]) -> Result<(), String> {
    for one in &book.marks {
        let body = one.body.as_deref().unwrap_or_default();
        let said = one.replies.iter().map(|one| &*one.body).chain([body]);
        for one in said {
            if bare(one) != one {
                return Err(format!("书库里留着短号：{one}"));
            }
        }
    }
    // 跨段的一条，几部分算一条。
    let mut seen = BTreeSet::new();
    let mine = book.marks.iter().filter(|one| {
        let first = one.group.is_none_or(|group| seen.insert(group.to_string()));
        one.source == MarkSource::Editor && told(one.body.as_deref().unwrap_or_default()) && first
    });
    let mut mine: Vec<_> = mine.map(|one| one.body.clone().unwrap()).collect();
    // 并入正文收的，原件里的批注不成标记。
    let mut wanted = match book.choice {
        AsMarks => told_by_editor(&book.original, typed),
        IntoText => Vec::new(),
    };
    mine.sort();
    wanted.sort();
    match mine == wanted {
        true => Ok(()),
        false => Err(format!(
            "和说明一字不差的话，编辑写的该是 {wanted:?}，收回来是 {mine:?}"
        )),
    }
}

/// 文件里和说明一字不差、账上是编辑写的批注，末尾的短号去掉。短号每一份从头编，光比话会认到别的一份上去，
/// 编号也要对得上。
fn told_by_editor(bytes: &[u8], typed: &[&Exported]) -> Vec<String> {
    let files = reader::unzip(bytes);
    let Some(part) = files.get("word/comments.xml") else {
        return Vec::new();
    };
    let part = reader::parse(part);
    let all = part.every("w:comment").into_iter().filter_map(|one| {
        let words = one.every("w:t").into_iter().map(|one| &*one.text);
        let words: String = words.collect();
        let number = one.attr("w:id").and_then(|id| id.parse().ok());
        let sum = comment_digest(&words);
        let mut rows = typed.iter();
        let mine = told(&words) && rows.any(|row| (row.number, &row.digest) == (number, &sum));
        mine.then(|| bare(&words).to_string())
    });
    all.collect()
}

/// 错在哪一份上：原件、收回来的稿子和改过的稿子，一段一行，标记跟在后面。
fn show(original: &[u8], books: [&Book; 2]) -> String {
    let mut out = reader::laid(original, View::Accept).join("\n");
    for (name, book) in ["收回来", "改过以后"].into_iter().zip(books) {
        out += &format!("\n{name}：");
        for one in &book.paragraphs {
            out += &format!("\n  {}", one.text);
            for mark in book.marks.iter().filter(|mark| mark.paragraph == one.id) {
                let which = mark.imported.map(|one| one.which);
                let said = [&mark.replacement, &mark.body].map(|one| one.as_deref().unwrap_or("-"));
                let replies: Vec<_> = mark.replies.iter().map(|one| &*one.body).collect();
                out += &format!(
                    "\n    {} {:?} {:?} {}..{} {said:?} {replies:?} {which:?}{}",
                    name_of(&mark.source),
                    mark.kind,
                    mark.state,
                    mark.start,
                    mark.end,
                    ["（待确认）", ""][usize::from(mark.placed)],
                );
            }
        }
        let there = |mark: &&Mark| !book.paragraphs.iter().any(|one| one.id == mark.paragraph);
        for mark in book.marks.iter().filter(there) {
            out += &format!(
                "\n  没有段了：{:?} {:?} {:?}",
                mark.kind, mark.state, mark.body
            );
        }
    }
    out
}

/// 导出账上的批注。
pub fn sent(built: &Built) -> impl Iterator<Item = Exported> {
    let all = built.ledger.iter().filter_map(|one| one.comment.as_ref());
    all.map(|one| Exported {
        number: Some(one.number),
        para_id: Some(one.hex()),
        durable_id: Some(one.hex()),
        signed_by: Some(one.signed_by.clone()),
        digest: one.digest.clone(),
    })
}

/// 导出账上的批注，哪几行是编辑这边写的：和 [`sent`] 一行对一行。
fn by_editor(built: &Built, book: &Book) -> impl Iterator<Item = bool> {
    let all = built.ledger.iter().filter(|one| one.comment.is_some());
    all.map(|one| {
        let mut marks = book.marks.iter();
        marks.any(|two| two.id == one.mark && two.source == MarkSource::Editor)
    })
}

/// 查原因用：`AI7_KEEP_BAD` 设成一个文件夹时，没过的那一遍的原件、成品和判定留在里面。
pub fn keep(name: &str, original: &[u8], built: &[u8], why: &str) {
    let Some(dir) = std::env::var_os("AI7_KEEP_BAD") else {
        return;
    };
    let dir = std::path::PathBuf::from(dir);
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(dir.join(format!("{name}-原件.docx")), original);
    let _ = std::fs::write(dir.join(format!("{name}-成品.docx")), built);
    let _ = std::fs::write(dir.join(format!("{name}-判定.txt")), why);
}

/// 一局：三遍。
pub fn play(seed: u64, lean: Lean) -> Result<(), String> {
    let mut dice = Dice::new(seed);
    let dice = &mut dice;
    let mut bytes = original(dice, lean != Lean::None);
    let (mut ledger, mut typed) = (Vec::new(), Vec::new());
    for round in 1..=3 {
        let choice = [AsMarks, AsMarks, AsMarks, IntoText][dice.under(4)];
        let book = Book::known(bytes, choice, &ledger, |row| typed[row]);
        let desk = stock(&book).desk();
        let mut placed = BTreeSet::new();
        let mut kept = Kept::new();
        for _ in 0..1 + dice.under(8) {
            edit(&desk, dice, &mut placed);
            if lean == Lean::Reworded && dice.under(2) == 0 {
                reword(&desk, dice, &mut kept);
            }
        }
        let now = desk.book(&book, None);
        desk.close();
        let at = |why: String| {
            let all = show(&book.original, [&book, &now]);
            format!("第 {round} 遍 {choice:?}：{why}\n{all}")
        };
        let rows = ledger.iter().zip(&typed).filter(|one| *one.1);
        let rows: Vec<&Exported> = rows.map(|one| one.0).collect();
        received(&book, &rows).map_err(at)?;
        let built = check(&now, SHOWN).map_err(at)?;
        // 并入正文的，原件里的批注不成标记。
        if choice == AsMarks {
            carried_with(&now, &built, &placed, &kept).map_err(|why| {
                let out = reader::laid(&built.bytes, View::Accept).join("\n");
                let why = at(why) + "\n写出去：\n" + &out;
                let name = format!("往返{lean:?}-{seed}-第{round}遍");
                keep(&name, &book.original, &built.bytes, &why);
                why
            })?;
        }
        typed.extend(by_editor(&built, &now));
        ledger.extend(sent(&built));
        bytes = built.bytes;
    }
    Ok(())
}

/// 核范围的这一段自己也要拦得住：旁边有建议的批注，起点挪到终点、一个字也圈不着的，不算带出去了。
#[test]
fn a_comment_that_lost_its_words_is_caught() {
    let mut book = Book::open(docx(&para(&run("海上有灯塔，灯塔下有船。")), &[]), IntoText);
    book.comment(0, "海上有", "哪一片海？");
    book.suggest(0, "灯塔，", "塔，").source = MarkSource::Editor;
    let mut built = book.build(SHOWN).unwrap();
    carried(&book, &built, &BTreeSet::new()).unwrap();
    let mut parts = reader::unzip(&built.bytes);
    let body = String::from_utf8(parts[BODY].clone()).unwrap();
    let (at, end) = (
        body.find("<w:commentRangeStart").unwrap(),
        body.find("<w:commentRangeEnd").unwrap(),
    );
    let close = at + body[at..].find("/>").unwrap() + 2;
    let moved = [
        &body[..at],
        &body[close..end],
        &body[at..close],
        &body[end..],
    ]
    .concat();
    parts.insert(BODY.into(), moved.into_bytes());
    built.bytes = zipped(&parts);
    assert!(carried(&book, &built, &BTreeSet::new()).is_err());
}

/// 圈着的字后面紧接着作者插的字：改成只圈着插的那几个，原来的字一个也没圈着，不算带出去了。
/// 原件里就只圈着插的字的，照旧算对。
#[test]
fn a_comment_that_slid_onto_an_insertion_is_caught() {
    let (start, end) = (
        "<w:commentRangeStart w:id=\"0\"/>",
        "<w:commentRangeEnd w:id=\"0\"/>",
    );
    let reference = "<w:r><w:commentReference w:id=\"0\"/></w:r>";
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    let new = format!("<w:ins w:id=\"70\" {who}>{}</w:ins>", run("丁"));
    let said = para(&run("对吗？"));
    let said = format!("<w:comment w:id=\"0\" w:author=\"甲\">{said}</w:comment>");
    let whole = |inner: &str| {
        let body = para(&(run("前面") + inner + &run("后面。")));
        docx(&body, &[("comments", &said)])
    };
    let slid = format!("{}{start}{new}{end}{reference}", run("甲乙"));
    let right = format!("{start}{}{end}{reference}{new}", run("甲乙"));
    let built = |book: &Book| book.build(SHOWN).unwrap();

    let book = Book::open(whole(&right), AsMarks);
    let mut wrong = built(&book);
    carried(&book, &wrong, &BTreeSet::new()).unwrap();
    // 一处没动的稿子照抄原件，换上一份只有批注挪了的。
    wrong.bytes = whole(&slid);
    let why = carried(&book, &wrong, &BTreeSet::new()).unwrap_err();
    assert!(why.contains("圈着“丁”"), "{why}");

    let book = Book::open(whole(&slid), AsMarks);
    carried(&book, &built(&book), &BTreeSet::new()).unwrap();
}

const JIA: &str = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";

/// 正文，几条批注都是甲写的。
fn noted(body: &str, said: &[&str]) -> Vec<u8> {
    let each = said.iter().enumerate();
    let each = each.map(|(id, text)| {
        let text = para(&run(text));
        format!("<w:comment w:id=\"{id}\" {JIA}>{text}</w:comment>")
    });
    docx(body, &[("comments", &each.collect::<String>())])
}

/// 收下 `right`，成品换成 `wrong`、清单里添上 `lost`，核一遍。成品照原样的先要过得去。
fn swapped(right: Vec<u8>, wrong: Vec<u8>, lost: &[&str]) -> Result<(), String> {
    let book = Book::open(right, AsMarks);
    let mut built = book.build(SHOWN).unwrap();
    carried(&book, &built, &BTreeSet::new()).unwrap();
    built.bytes = wrong;
    built.lost.extend(lost.iter().map(|one| Lost {
        author: String::new(),
        body: (*one).into(),
    }));
    carried(&book, &built, &BTreeSet::new())
}

/// 有一处空段的说明可以不写，管的只是那一处：同一个人在别处写的一样的话没了，还是要拦下；一处只抵一条。
#[test]
fn a_silent_break_excuses_only_the_note_that_stood_there() {
    let point = |id: usize| {
        format!(
            "<w:commentRangeStart w:id=\"{id}\"/><w:commentRangeEnd w:id=\"{id}\"/>\
             <w:r><w:commentReference w:id=\"{id}\"/></w:r>"
        )
    };
    let empty = |inner: &str| {
        let mark = format!("<w:ins w:id=\"51\" {JIA}/><w:del w:id=\"52\" {JIA}/>");
        para(&format!("<w:pPr><w:rPr>{mark}</w:rPr></w:pPr>{inner}"))
    };
    let real = |kept: bool| {
        let word = run("字");
        let circled = format!(
            "<w:commentRangeStart w:id=\"0\"/>{word}<w:commentRangeEnd w:id=\"0\"/>\
             <w:r><w:commentReference w:id=\"0\"/></w:r>"
        );
        para(&(run("首") + if kept { &circled } else { &word })) + &para(&run("末段。"))
    };
    for front in [empty(""), String::new()] {
        let right = noted(&(front.clone() + &real(true)), &[JOINED]);
        let wrong = noted(&(front + &real(false)), &[]);
        let why = swapped(right, wrong, &[]).unwrap_err();
        assert!(why.contains("批注没有写出去"), "{why}");
    }
    // 批注就在那一段里，没了也不行：照修订现说的那一句抵掉了，它抵不掉。
    let rest = real(false);
    let right = noted(&(empty(&point(0)) + &rest), &[JOINED]);
    swapped(right, noted(&(empty("") + &rest), &[]), &[]).unwrap_err();
    let right = noted(&(empty(&point(0)) + &rest), &["请核实。"]);
    let why = swapped(right, noted(&(empty("") + &rest), &[]), &[]).unwrap_err();
    assert!(why.contains("请核实"), "{why}");
    // 两处空段、后面跟着的字也一样，里面的批注编辑都删了，两条说明都可以不写。有一处的回车也不见了，留下的那一处
    // 只抵一条。
    let next = para(&run("同一句。"));
    let twice = |one: &str, two: &str| one.to_string() + &next + two + &next;
    let other = |inner: &str| {
        let one = empty(inner).replace("\"51\"", "\"53\"");
        one.replace("\"52\"", "\"54\"")
    };
    let right = noted(
        &twice(&empty(&point(0)), &other(&point(1))),
        &["问一。", "问二。"],
    );
    let mut book = Book::open(right, AsMarks);
    book.marks.retain(|one| one.body.as_deref() == Some(JOINED));
    assert_eq!(book.marks.len(), 2);
    let mut built = book.build(SHOWN).unwrap();
    for (second, sound) in [(other(""), true), (para(""), false)] {
        built.bytes = noted(&twice(&empty(""), &second), &[]);
        let done = carried(&book, &built, &BTreeSet::new());
        assert_eq!(done.is_ok(), sound, "{done:?}");
    }
    // 头一处的批注留着，收回来还会照它说一遍：那是头一处自己的，后一处不见了，不能再借它抵一次。
    let right = noted(
        &twice(&empty(&point(0)), &other(&point(1))),
        &["问一。", "问二。"],
    );
    let mut book = Book::open(right, AsMarks);
    book.marks
        .retain(|one| one.body.as_deref() != Some("问二。"));
    assert_eq!(book.marks.len(), 3);
    let mut built = book.build(SHOWN).unwrap();
    for (second, sound) in [(other(""), true), (para(""), false)] {
        built.bytes = noted(&twice(&empty(&point(0)), &second), &["问一。"]);
        let done = carried(&book, &built, &BTreeSet::new());
        assert_eq!(done.is_ok(), sound, "{done:?}");
    }
    // 稿子里只剩头一处的说明，头一处的回车却不见了：后一处还在，后面跟着的字不一样、是别人删的，都抵不掉它。
    let named =
        |one: String, who: &str| one.replace("w:author=\"甲\"", &format!("w:author=\"{who}\""));
    for (after, who) in [("另一句。", "甲"), ("同一句。", "乙")] {
        let file = |first: &str, second: String, said: &[&str]| {
            let second = named(second, who) + &para(&run(after));
            noted(&(first.to_string() + &next + &second), said)
        };
        let right = file(&empty(&point(0)), other(&point(1)), &["问一。", "问二。"]);
        let mut book = Book::open(right, AsMarks);
        let first = book.paragraphs[0].id;
        book.marks
            .retain(|one| one.body.as_deref() == Some(JOINED) && one.paragraph == first);
        assert_eq!(book.marks.len(), 1);
        let mut built = book.build(SHOWN).unwrap();
        for (one, sound) in [(empty(""), true), (para(""), false)] {
            built.bytes = file(&one, other(""), &[]);
            let done = carried(&book, &built, &BTreeSet::new());
            assert_eq!(done.is_ok(), sound, "{who} {after} {done:?}");
        }
    }
    // 只是删掉的空段，里面有批注才看得见。批注编辑删了，说明可以不写；那一处的回车也不见了，就不行。
    let bare = |inner: &str| {
        let ins = format!("<w:ins w:id=\"51\" {JIA}/>");
        empty(inner).replace(&ins, "")
    };
    let file = |one: &str, said: &[&str]| noted(&(para(&run("首句。")) + one + &next), said);
    let mut book = Book::open(file(&bare(&point(0)), &["问一。"]), AsMarks);
    book.marks.retain(|one| one.body.as_deref() == Some(JOINED));
    assert_eq!(book.marks.len(), 1);
    let mut built = book.build(SHOWN).unwrap();
    for (one, sound) in [(bare(""), true), (para(""), false)] {
        built.bytes = file(&one, &[]);
        let done = carried(&book, &built, &BTreeSet::new());
        assert_eq!(done.is_ok(), sound, "{done:?}");
    }
}

/// 清单里说哪一条圈不准，管的只是那一条：两条同一个人、一样的话，说的是另一条的不算；认不出说谁的不算；
/// 长得一样分不开的，说几次就只抵几条。
#[test]
fn a_doubt_excuses_only_the_comment_it_is_about() {
    let new = |id: u32, text: &str| format!("<w:ins w:id=\"{id}\" {JIA}>{}</w:ins>", run(text));
    let around = |id: usize, inner: &str, shut: bool| {
        let (start, end) = (
            format!("<w:commentRangeStart w:id=\"{id}\"/>"),
            format!("<w:commentRangeEnd w:id=\"{id}\"/>"),
        );
        let cite = format!("<w:r><w:commentReference w:id=\"{id}\"/></w:r>");
        match shut {
            true => format!("{start}{end}{cite}{inner}"),
            false => format!("{start}{inner}{end}{cite}"),
        }
    };
    let said = ["请核实。", "请核实。"];
    // 哪几条缩成一个点。
    let file = |shut: [bool; 2]| {
        let first = run("前面") + &around(0, &new(81, "甲"), shut[0]) + &run("中间");
        let second = around(1, &new(82, "乙"), shut[1]) + &run("后面。");
        noted(&(para(&first) + &para(&second)), &said)
    };
    let doubt = |nth: u32, near: &str| {
        format!(
            "原件第 {nth} 段“{near}”那里，“甲”写的一条批注还在，圈的地方可能不准，请在 Word 里核对。批注：请核实。"
        )
    };
    let (one, two) = (doubt(1, "甲中间"), doubt(2, "乙后面。"));
    let right = || file([false; 2]);
    let shut = || file([true, false]);
    assert!(swapped(right(), shut(), &[]).is_err());
    assert!(swapped(right(), shut(), &[&two]).is_err(), "说的是另一条");
    // 这一条圈着哪个字认得准：列了它自己，缩成一个点也还是错。提醒不能拿来抵本来圈得准的。
    assert!(
        swapped(right(), shut(), &[&one]).is_err(),
        "认得准的，列了也不能缩成点"
    );
    for wrong in [
        doubt(2, "甲中间"),
        doubt(1, "别处"),
        one.replace("核实", "看看"),
    ] {
        let why = swapped(right(), shut(), &[&wrong]).unwrap_err();
        assert!(why.contains("说不出是哪一条"), "{why}");
    }
    assert!(swapped(right(), file([true; 2]), &[&one, &two]).is_err());
    assert!(swapped(right(), file([true; 2]), &[&one, &one]).is_err());

    // 两条起在同一个地方，圈的不一样长：分不开。
    let same = |shut: [bool; 2]| {
        let (whole, part) = (new(81, "甲"), new(82, "乙"));
        let start = |id: usize| format!("<w:commentRangeStart w:id=\"{id}\"/>");
        let end = |id: usize| {
            format!(
                "<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>"
            )
        };
        let at = |id: usize, here: bool| if here { end(id) } else { String::new() };
        let inner = [
            start(0),
            start(1),
            at(0, shut[0]),
            at(1, shut[1]),
            whole,
            at(0, !shut[0]),
            part,
            at(1, !shut[1]),
        ];
        noted(
            &para(&(run("前面") + &inner.concat() + &run("后面。"))),
            &said,
        )
    };
    // 清单里分不出说的是哪一条，可两条各圈着哪几个字都认得准：缩成点的，列了几次都是错。
    let one = doubt(1, "甲乙后面。");
    let right = || same([false; 2]);
    swapped(right(), right(), &[]).unwrap();
    assert!(swapped(right(), same([true, false]), &[&one]).is_err());
    assert!(swapped(right(), same([false, true]), &[&one]).is_err());
    assert!(swapped(right(), same([true; 2]), &[&one]).is_err());
    assert!(swapped(right(), same([true; 2]), &[&one, &one]).is_err());
}

/// 注文里也有批注的，正文里的照样一条条核圈着哪几个字，注文里的也核。
#[test]
fn a_wrong_circle_is_caught_beside_a_comment_in_a_note() {
    let around = |id: usize, inner: &str, shut: bool| {
        let start = format!("<w:commentRangeStart w:id=\"{id}\"/>");
        let end = format!("<w:commentRangeEnd w:id=\"{id}\"/>");
        let cite = format!("<w:r><w:commentReference w:id=\"{id}\"/></w:r>");
        match shut {
            true => format!("{start}{end}{cite}{inner}"),
            false => format!("{start}{inner}{end}{cite}"),
        }
    };
    let file = |shut: [bool; 2]| {
        let new = format!("<w:ins w:id=\"81\" {JIA}>{}</w:ins>", run("灯"));
        let mark = "<w:r><w:footnoteReference w:id=\"2\"/></w:r>";
        let line = run("前面") + &around(0, &new, shut[0]) + &run("后面") + mark;
        let note = run("注里") + &around(1, &run("潮水"), shut[1]);
        let note = format!("<w:footnote w:id=\"2\">{}</w:footnote>", para(&note));
        let said = ["正文的。", "注文的。"]
            .iter()
            .enumerate()
            .map(|(id, text)| {
                let text = para(&run(text));
                format!("<w:comment w:id=\"{id}\" {JIA}>{text}</w:comment>")
            });
        let said: String = said.collect();
        docx(&para(&line), &[("comments", &said), ("footnotes", &note)])
    };
    let right = || file([false; 2]);
    swapped(right(), right(), &[]).unwrap();
    for (shut, whose) in [([true, false], "正文的"), ([false, true], "注文的")] {
        let why = swapped(right(), file(shut), &[]).unwrap_err();
        assert!(why.contains(whose), "{why}");
    }
}

/// 作者自己写的批注，话正好和导入时按修订加的说明一样：也是真批注，文件里少了一条照样要拦下。
/// 收回来还会再说一遍的，只有照修订现说的那一句；文件里本来就有的批注不算。
#[test]
fn a_real_comment_that_reads_like_a_note_is_still_missed() {
    let around = |id: usize, inner: &str| {
        format!(
            "<w:commentRangeStart w:id=\"{id}\"/>{inner}<w:commentRangeEnd w:id=\"{id}\"/>\
             <w:r><w:commentReference w:id=\"{id}\"/></w:r>"
        )
    };
    for said in [JOINED, "请核实。"] {
        let file = |both: bool| {
            let first = run("前面") + &around(0, &run("潮水")) + &run("退了。");
            let second = match both {
                true => run("后面") + &around(1, &run("灯塔")) + &run("亮了。"),
                false => run("后面灯塔亮了。"),
            };
            let all = if both { vec![said, said] } else { vec![said] };
            noted(&(para(&first) + &para(&second)), &all)
        };
        swapped(file(true), file(true), &[]).unwrap();
        assert!(
            swapped(file(true), file(false), &[]).is_err(),
            "少了一条“{said}”，没有看出来"
        );
    }
}

/// 提醒是给真认不准的用的。作者插的“灯”采纳了，旁边正好还有一个“灯”，那条建议的位置又待确认：说不出哪一个是
/// 他插的。这时列着才算对，不列不行；两条一样的批注都认不准的，说了几次就只抵几条。
#[test]
fn a_doubt_is_for_what_cannot_be_told_apart() {
    let around = |ids: &[usize], inner: &str| {
        let each = |tag: &str| -> String {
            let all = ids.iter().map(|id| match tag {
                "End" => format!(
                    "<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>"
                ),
                _ => format!("<w:commentRangeStart w:id=\"{id}\"/>"),
            });
            all.collect()
        };
        each("Start") + inner + &each("End")
    };
    let new = format!("<w:ins w:id=\"81\" {JIA}>{}</w:ins>", run("灯"));
    // 三十三条一样的也照样一条条分：分法不能数到一半就数不下去。
    let many: Vec<usize> = (0..33).collect();
    for ids in [&[0][..], &[0, 1][..], &many[..]] {
        let line = run("前面") + &around(ids, &new) + &run("灯后面。");
        let said: Vec<&str> = ids.iter().map(|_| "请核实。").collect();
        let mut book = Book::open(noted(&para(&line), &said), AsMarks);
        // 采纳了：字写进稿子，那条建议停在两个“灯”中间，位置待确认。
        book.change(0, 2, 2, "灯");
        for one in &mut book.marks {
            if one.kind == MarkKind::Suggestion {
                (one.state, one.placed, one.start, one.end) = (MarkState::Accepted, false, 3, 3);
            }
        }
        let mut built = book.build(SHOWN).unwrap();
        let none = BTreeSet::new();
        assert_eq!(built.lost.len(), ids.len());
        assert!(
            built
                .lost
                .iter()
                .all(|one| one.body.contains("圈的地方可能不准"))
        );
        carried(&book, &built, &none).unwrap();
        // 少说一次，就有一条没有着落。
        let last = built.lost.pop().unwrap();
        assert!(carried(&book, &built, &none).is_err(), "{} 条", ids.len());
        // 说的是别的段。
        built.lost.push(Lost {
            body: last.body.replace("第 1 段", "第 2 段"),
            ..last.clone()
        });
        assert!(carried(&book, &built, &none).is_err());
        built.lost.pop();
        built.lost.push(last);
        carried(&book, &built, &none).unwrap();
        if ids.len() != 2 {
            continue;
        }
        // 两条都圈到了前一个“灯”上。说“可能多了”的那一条才许多圈：两句都这样说的过得去，一句说多、一句说少的，
        // 只抵得了一条。
        let mut parts = reader::unzip(&built.bytes);
        let body = String::from_utf8(parts[BODY].clone()).unwrap();
        let word = run("灯");
        let starts = [
            "<w:commentRangeStart w:id=\"0\"/>",
            "<w:commentRangeStart w:id=\"1\"/>",
        ];
        let wide = body.replace(starts[0], "").replace(starts[1], "");
        let wide = wide.replacen(&word, &(starts.concat() + &word), 1);
        assert_ne!(wide, body);
        parts.insert(BODY.into(), wide.into_bytes());
        built.bytes = zipped(&parts);
        carried(&book, &built, &none).unwrap();
        let unsure = "圈的地方可能不准";
        let kept = built.lost.clone();
        let said = |one: &str, two: &str| {
            let mut all = kept.clone();
            all[0].body = all[0].body.replace(unsure, one);
            all[1].body = all[1].body.replace(unsure, two);
            all
        };
        let (more, less) = ("圈的地方可能多了几个字", "圈的地方可能少了几个字");
        built.lost = said(more, more);
        carried(&book, &built, &none).unwrap();
        built.lost = said(more, less);
        assert!(
            carried(&book, &built, &none).is_err(),
            "一句说多、一句说少，两条都多圈了"
        );
    }
}

/// 采纳以后又改过的：作者插的“每绪”采纳了，编辑把“每”换成了“塔得”。“绪”还在、认得出，得圈着，夹在中间新打的
/// 两个字也就在圈里，不用列。圈到后面不相干的字上去的，圈到新打的字就停、把“绪”丢在外面的，都不对。
#[test]
fn what_is_left_of_an_accepted_insertion_is_still_circled() {
    let new = format!("<w:ins w:id=\"81\" {JIA}>{}</w:ins>", run("每绪"));
    let (start, end) = (
        "<w:commentRangeStart w:id=\"0\"/>",
        "<w:commentRangeEnd w:id=\"0\"/>",
    );
    let cite = "<w:r><w:commentReference w:id=\"0\"/></w:r>";
    let line = [
        &run("前面"),
        start,
        &run("潮水"),
        &new,
        end,
        cite,
        &run("后面。"),
    ]
    .concat();
    let mut book = Book::open(noted(&para(&line), &["请核实。"]), AsMarks);
    book.change(0, 4, 4, "每绪");
    book.change(0, 4, 5, "塔得");
    for one in &mut book.marks {
        if one.kind == MarkKind::Suggestion {
            (one.state, one.start, one.end) = (MarkState::Accepted, 7, 7);
        }
    }
    let mut built = book.build(SHOWN).unwrap();
    let none = BTreeSet::new();
    assert_eq!(built.lost, []);
    carried(&book, &built, &none).unwrap();
    let circled = |bytes: &[u8]| {
        let all = reader::laid(bytes, View::Accept).join("\n");
        let from = all.find('‹').unwrap();
        let rest = &all[from..];
        let upto = rest.find('›').unwrap();
        rest[..upto]
            .chars()
            .filter(|one| !"‹›^0".contains(*one))
            .collect::<String>()
    };
    assert_eq!(circled(&built.bytes), "潮水塔得绪");
    // 圈的止点挪到别处。
    let moved = |built: &Built, after: &str| {
        let mut parts = reader::unzip(&built.bytes);
        let body = String::from_utf8(parts[BODY].clone()).unwrap();
        let at = body.find(after).unwrap_or_else(|| panic!("{body}")) + after.len();
        let cut = body.replacen(end, "", 1);
        let at = at
            - if body.find(end).unwrap() < at {
                end.len()
            } else {
                0
            };
        let wide = format!("{}{end}{}", &cut[..at], &cut[at..]);
        parts.insert(BODY.into(), wide.into_bytes());
        zipped(&parts)
    };
    let good = built.bytes.clone();
    built.bytes = moved(&built, "后面。</w:t></w:r>");
    assert_eq!(circled(&built.bytes), "潮水塔得绪后面。");
    assert!(
        carried(&book, &built, &none).is_err(),
        "圈到了后面不相干的字上"
    );
    built.bytes = good;
    built.bytes = moved(&built, "潮水</w:t></w:r>");
    assert_eq!(circled(&built.bytes), "潮水");
    carried(&book, &built, &none).unwrap_err();
}

/// 列着的也不能把认得出的字一起压成空：批注圈着两笔插入，一笔采纳以后说不准在哪，另一笔还好好地在那里。
#[test]
fn a_doubt_does_not_excuse_the_words_that_can_be_told() {
    let ins = |id: u32, who: &str, text: &str| {
        let who = format!("w:author=\"{who}\" w:date=\"2026-01-01T00:00:00Z\"");
        format!("<w:ins w:id=\"{id}\" {who}>{}</w:ins>", run(text))
    };
    let (start, end) = (
        "<w:commentRangeStart w:id=\"0\"/>",
        "<w:commentRangeEnd w:id=\"0\"/>",
    );
    let cite = "<w:r><w:commentReference w:id=\"0\"/></w:r>";
    let inner = [start, &ins(81, "甲", "灯"), &ins(82, "乙", "火"), end, cite].concat();
    let line = run("前面") + &inner + &run("灯后面。");
    let mut book = Book::open(noted(&para(&line), &["请核实。"]), AsMarks);
    // “灯”采纳了：字写进稿子，那条建议停在两个“灯”中间，位置待确认。“火”还没有处置。
    book.change(0, 2, 2, "灯");
    for one in &mut book.marks {
        if one.replacement.as_deref() == Some("灯") {
            (one.state, one.placed, one.start, one.end) = (MarkState::Accepted, false, 3, 3);
        }
    }
    let mut built = book.build(SHOWN).unwrap();
    let none = BTreeSet::new();
    carried(&book, &built, &none).unwrap();
    assert!(
        built
            .lost
            .iter()
            .any(|one| one.body.contains("圈的地方可能"))
    );
    let circled = covering(&built.bytes, View::Accept);
    assert!(circled[0].1.contains('火'), "{circled:?}");
    // 缩成一个点，清单照旧。
    let mut parts = reader::unzip(&built.bytes);
    let body = String::from_utf8(parts[BODY].clone()).unwrap();
    let point = body
        .replace(start, "")
        .replace(end, &(start.to_string() + end));
    assert_ne!(point, body);
    parts.insert(BODY.into(), point.into_bytes());
    built.bytes = zipped(&parts);
    assert!(
        carried(&book, &built, &none).is_err(),
        "“火”认得出，列了也不能不圈"
    );
}

/// 再生的说明只能顶由修订生成的那一条：同一个人另写了一条话一样的真批注，不能借它不写。
#[test]
fn a_note_that_comes_back_excuses_only_the_note() {
    let around = |inner: &str| {
        format!(
            "<w:commentRangeStart w:id=\"0\"/>{inner}<w:commentRangeEnd w:id=\"0\"/>\
             <w:r><w:commentReference w:id=\"0\"/></w:r>"
        )
    };
    // 头一段的段落标记是甲删的：导入时照它说一句“合并了”。第三段有甲自己写的一条，话一模一样。
    let joined = format!("<w:pPr><w:rPr><w:del w:id=\"51\" {JIA}/></w:rPr></w:pPr>");
    let file = |real: bool| {
        let last = match real {
            true => run("后面") + &around(&run("灯塔")) + &run("亮了。"),
            false => run("后面灯塔亮了。"),
        };
        let body =
            para(&(joined.clone() + &run("前面"))) + &para(&run("潮水退了。")) + &para(&last);
        noted(&body, if real { &[JOINED] } else { &[] })
    };
    swapped(file(true), file(true), &[]).unwrap();
    assert!(
        swapped(file(true), file(false), &[]).is_err(),
        "真批注没了，借了再生的那一句"
    );

    // 那句说明编辑标了“已解决”，所以写成了批注；那一处修订也还在，收回来又会再说一遍。真批注从成品里拿掉：
    // 再生的那一句顶的只能是说明，不能顶它。
    let mut book = Book::open(file(true), AsMarks);
    let wrote = Wrote::read(&book);
    let note = book.marks.iter().position(|one| wrote.note(one).is_some());
    book.marks[note.unwrap()].state = MarkState::Resolved;
    let mut built = book.build(SHOWN).unwrap();
    let none = BTreeSet::new();
    carried(&book, &built, &none).unwrap();
    let mut parts = reader::unzip(&built.bytes);
    let body = String::from_utf8(parts[BODY].clone()).unwrap();
    let gone = ["RangeStart", "RangeEnd", "Reference"]
        .iter()
        .fold(body.clone(), |body, tag| {
            body.replace(&format!("<w:comment{tag} w:id=\"0\"/>"), "")
        });
    assert_ne!(gone, body);
    parts.insert(BODY.into(), gone.into_bytes());
    let said = String::from_utf8(parts["word/comments.xml"].clone()).unwrap();
    let from = said.find("<w:comment w:id=\"0\"").unwrap();
    let to = from + said[from..].find("</w:comment>").unwrap() + "</w:comment>".len();
    parts.insert(
        "word/comments.xml".into(),
        [&said[..from], &said[to..]].concat().into_bytes(),
    );
    built.bytes = zipped(&parts);
    assert!(
        carried(&book, &built, &none).is_err(),
        "说明写出去了、又会再生，真批注借它没了"
    );
}
