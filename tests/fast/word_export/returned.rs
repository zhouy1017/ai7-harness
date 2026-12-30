//! 导出去、当新书收回来、再导出去，走三遍：收带修订的稿，改字、拆并挪段、加批注和回复、处置，导出，
//! 收回来接着改。种子固定，失败了照种子重来。
//!
//! 每一遍都核：全部接受、全部拒绝以后的字，每条修订，每条批注的话、圈着哪几个字、回复、已解决；
//! 没有带出去的，都要列着。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use ai7_docx::{
    export::{Built, Mark, comment_digest},
    import::{
        Exported,
        RevisionChoice::{AsMarks, IntoText},
    },
};
use ai7_protocol::{
    ids::{BundleId, MarkId, ParagraphId, ReplyId},
    ops::{
        manuscript::{EditChange, Half, NewParagraph, Part, TextChange},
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
};

const BODY: &str = "word/document.xml";
const W14: &str = "xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\"";
const W15: &str = "xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\"";

/// 导入时按作者的修订加的说明，都这样开头。
fn told(text: &str) -> bool {
    ["作者从这里", "作者删掉了这", "作者把这", "作者新加了这"]
        .iter()
        .any(|one| text.starts_with(one))
}

/// 随机拼一份：两个人的插入、删除、并段、拆段、移动，批注圈着几个字、几段或者一个点，有回复和已解决。
fn original(dice: &mut Dice) -> Vec<u8> {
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

/// 编辑做一件事。
fn edit(desk: &Desk, dice: &mut Dice) {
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
    for line in reader::lines(&reader::parse(&files[BODY]), view) {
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
    walk(
        &reader::parse(&reader::unzip(bytes)[BODY]),
        None,
        &mut all,
        0,
    );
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
fn carried(book: &Book, built: &Built) -> Result<(), String> {
    let left: Vec<MarkId> = built.left_out.iter().map(|one| one.0).collect();
    let mut wanted = Changes::new();
    // 作者插进来、还没处置的字，照先后连着。
    let mut inserted = String::new();
    for one in book.paragraphs.iter().filter(|one| one.part == Part::Body) {
        let mine = book.marks.iter().filter(|mark| {
            (mark.kind, mark.state) == (MarkKind::Suggestion, MarkState::Open)
                && mark.placed
                && mark.paragraph == one.id
                && !left.contains(&mark.id)
                && name_of(&mark.source) != "编辑"
        });
        let mut mine: Vec<_> = mine.collect();
        in_turn(book, &mut mine);
        for mark in mine {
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

    let mut found = threads(&built.bytes);
    // `fits`：圈着这几个字对不对，几条一样的先认圈得对的。
    let mut take =
        |one: &Thread, words: Option<&str>, fits: &dyn Fn(&str) -> bool, strict: bool| {
            let same = |two: &(Thread, String)| two.0 == *one;
            let exact = |two: &(Thread, String)| same(two) && words.is_none_or(|one| two.1 == one);
            // 一样的有几条：先认圈着同样几个字的，再认停在一个点上的。
            let empty = |two: &(Thread, String)| same(two) && two.1.is_empty();
            let nth = found.iter().position(exact);
            let nth = nth.or_else(|| {
                found
                    .iter()
                    .position(|two| same(two) && !two.1.is_empty() && fits(&two.1))
            });
            let nth = nth.or_else(|| found.iter().position(empty));
            nth.or_else(|| found.iter().position(|two| same(two) && !strict))
                .map(|nth| found.remove(nth).1)
        };
    let mut groups: HashMap<BundleId, Vec<&Mark>> = HashMap::new();
    for one in &book.marks {
        if let Some(group) = one.group {
            groups.entry(group).or_default().push(one);
        }
    }
    let again = Book::open(built.bytes.clone(), AsMarks);
    let fresh = again.marks.iter().filter_map(|one| {
        let body = one.body.clone().filter(|body| told(body))?;
        Some((name_of(&one.source).to_string(), body))
    });
    let mut still: Vec<_> = fresh.collect();
    // 整段插进来又被删掉的，收回来一点也看不见，说明也不会再说；修订照原样留着的，也不用写。
    let twice = revised(&book.original, true);
    let unchanged = !twice.is_empty() && twice == revised(&built.bytes, true);
    let mut seen = Vec::new();
    let mut late = Vec::new();
    let mut told_again = Vec::new();
    let mut held = Vec::new();
    // 位置待确认的、挨着建议的后认：它圈着哪几个字说不准。
    let beside = |one: &Mark, two: &Mark| {
        (two.kind, two.state) == (MarkKind::Suggestion, MarkState::Open)
            && two.paragraph == one.paragraph
            && (two.start <= one.end && one.start <= two.end)
    };
    let sure = |one: &Mark| one.placed && !book.marks.iter().any(|two| beside(one, two));
    let whole = |one: &&Mark| match one.group {
        Some(group) => groups[&group].iter().all(|one| sure(one)),
        None => sure(one),
    };
    let (sure, unsure): (Vec<_>, Vec<_>) = book.marks.iter().partition(whole);
    let settled = |one: &&Mark| match one.group {
        Some(group) => groups[&group].iter().all(|one| one.placed),
        None => one.placed,
    };
    let (beside, adrift): (Vec<_>, Vec<_>) = unsure.into_iter().partition(settled);
    let before = threads(&book.original);
    // 除掉作者插的字，本来就只停在一个点上的。
    let points = covering(&book.original, View::Reject).into_iter();
    let points: Vec<_> = points.filter(|one| one.1.is_empty()).collect();
    for mark in sure.into_iter().chain(beside).chain(adrift) {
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
                if !out {
                    if !one.replies.is_empty() && take(&one, None, &|_| false, false).is_none() {
                        return Err(format!("建议下面的回复没有写出去：{one:?}"));
                    }
                } else if mark.placed {
                    // 写不成修订的改成批注。
                    let what = match mark.replacement.as_deref().unwrap() {
                        "" => "建议删掉这几个字。".into(),
                        words => format!("建议改为“{words}”。"),
                    };
                    one.body = what + &one.body;
                    if take(&one, None, &|_| false, false).is_none() {
                        return Err(format!("改成批注的建议没有写出去：{one:?}"));
                    }
                }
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
        let placed = parts.iter().all(|one| one.placed);
        let loose = near || mark.imported.is_some();
        // 导入时加的说明，那一处修订原样还在的，收回来又会说一遍，不用写成批注。别的都认完了再认它。
        let said = (one.who.clone(), one.body.clone());
        let note = mark.source != MarkSource::Editor && told(&one.body);
        let unseen = unchanged && words.is_empty() && note;
        let told = !one.done && one.replies.is_empty() && (unseen || still.contains(&said));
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
        let circle = Circle {
            words: words.clone(),
            near,
            empty: !placed || sure.is_empty() || point,
            placed,
            sure,
            widened,
            spare,
            lone,
        };
        match take(&one, Some(&words), &|covered| circle.fits(covered), told) {
            None if told => told_again.push((one, said, words, near)),
            Some(mut covered) => {
                if !circle.fits(&covered) {
                    // 几条一模一样的批注，前面有一条认走了这一条的，换得过来就换。
                    let swap = |two: &&mut (Thread, String, Circle)| {
                        two.0 == one && circle.fits(&two.1) && two.2.fits(&covered)
                    };
                    match held.iter_mut().find(swap) {
                        Some(two) => std::mem::swap(&mut two.1, &mut covered),
                        None => {
                            return Err(format!("{one:?} 圈着“{covered}”，该是：{circle:?}"));
                        }
                    }
                }
                held.push((one, covered, circle));
            }
            None => return Err(format!("批注没有写出去，也没有列着：{one:?}")),
        }
    }
    for (one, said, words, near) in told_again {
        let covered = take(&one, None, &|_| false, false);
        if let Some(covered) = covered.as_ref().filter(|one| !near && **one != words) {
            return Err(format!("{one:?} 圈着“{covered}”，该是“{words}”"));
        }
        let nth = still.iter().position(|two| *two == said);
        match (covered.is_some(), nth) {
            (true, _) => {}
            _ if unchanged && words.is_empty() => {}
            (false, Some(nth)) => _ = still.remove(nth),
            _ => return Err(format!("批注没有写出去，也没有列着：{one:?}")),
        }
    }
    for one in late {
        let same = |two: &(Thread, String)| (&two.0.who, &two.0.body) == (&one.who, &one.body);
        if let Some(nth) = found.iter().position(same) {
            found.remove(nth);
        }
    }
    match found.is_empty() {
        true => Ok(()),
        false => Err(format!("文件里多了批注：{found:?}")),
    }
}

/// 一条批注在文件里该圈着哪些字。
#[derive(Debug)]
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
}

impl Circle {
    /// 该圈着的字都圈着，或者本来就可以不圈。
    fn free(&self, covered: &str) -> bool {
        self.empty || self.widened || within(&self.sure, covered)
    }

    fn fits(&self, covered: &str) -> bool {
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

/// 一局：三遍。
pub fn play(seed: u64) -> Result<(), String> {
    let mut dice = Dice::new(seed);
    let dice = &mut dice;
    let mut bytes = original(dice);
    let (mut ledger, mut typed) = (Vec::new(), Vec::new());
    for round in 1..=3 {
        let choice = [AsMarks, AsMarks, AsMarks, IntoText][dice.under(4)];
        let book = Book::known(bytes, choice, &ledger, |row| typed[row]);
        let desk = stock(&book).desk();
        for _ in 0..1 + dice.under(8) {
            edit(&desk, dice);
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
            carried(&now, &built).map_err(|why| {
                let out = reader::laid(&built.bytes, View::Accept).join("\n");
                at(why) + "\n写出去：\n" + &out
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
    carried(&book, &built).unwrap();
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
    assert!(carried(&book, &built).is_err());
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
    carried(&book, &wrong).unwrap();
    // 一处没动的稿子照抄原件，换上一份只有批注挪了的。
    wrong.bytes = whole(&slid);
    let why = carried(&book, &wrong).unwrap_err();
    assert!(why.contains("圈着“丁”"), "{why}");

    let book = Book::open(whole(&slid), AsMarks);
    carried(&book, &built(&book)).unwrap();
}
