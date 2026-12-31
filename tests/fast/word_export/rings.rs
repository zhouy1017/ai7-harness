//! 核段落之间的批注、作者插的字圈得准不准时共用的：拼稿子、读圈、随机改稿。用例在 [`between`](super::between) 里，
//! 这里一条也没有：扩展里成批的也引用这个文件，不能把快的又跑一遍。

use std::collections::HashMap;

use ai7_docx::{
    export::Built,
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::{
    ids::ParagraphId,
    ops::{
        manuscript::{EditChange, Half},
        marks::MarkState,
    },
};

use super::{
    Book,
    dice::Dice,
    library::Desk,
    make::{docx, para, plain, run, zipped},
    reader::{Node, parse, unzip},
    veils::{ALL, PLAIN, SHOWN, check},
};

pub const BODY: &str = "word/document.xml";

pub fn start(id: usize) -> String {
    format!("<w:commentRangeStart w:id=\"{id}\"/>")
}

pub fn end(id: usize) -> String {
    format!("<w:commentRangeEnd w:id=\"{id}\"/>")
}

pub fn cite(id: usize) -> String {
    format!("<w:r><w:commentReference w:id=\"{id}\"/></w:r>")
}

/// 正文带着几条批注，第几条的话就是“批几”。
pub fn with(body: &str, count: usize) -> Vec<u8> {
    let one = |id: usize| {
        let said = plain(&format!("批{id}"));
        format!("<w:comment w:id=\"{id}\" w:author=\"甲\">{said}</w:comment>")
    };
    let all: String = (0..count).map(one).collect();
    docx(body, &[("comments", &all)])
}

/// 每条批注圈着哪几个字，起止写在段落之间的也算，照它的话记。`gone`：删掉的字算不算。没有引用的不算。
pub fn circled(built: &Built, gone: bool) -> HashMap<String, String> {
    type All = HashMap<String, String>;
    fn walk(one: &Node, gone: bool, open: &mut All, all: &mut All) {
        let id = one.attr("w:id").unwrap_or_default().to_string();
        match &*one.name {
            "w:commentRangeStart" => _ = open.insert(id, String::new()),
            "w:commentRangeEnd" => all.extend(open.remove(&id).map(|words| (id, words))),
            "w:del" if !gone => return,
            "w:t" | "w:delText" => open
                .values_mut()
                .for_each(|words| words.push_str(&one.text)),
            _ => {}
        }
        one.kids.iter().for_each(|one| walk(one, gone, open, all));
    }
    let files = unzip(&built.bytes);
    let mut all = HashMap::new();
    let body = parse(&files[BODY]);
    walk(&body, gone, &mut HashMap::new(), &mut all);
    let cited: Vec<_> = body.every("w:commentReference");
    all.retain(|id, _| cited.iter().any(|one| one.attr("w:id") == Some(id)));
    let Some(said) = files.get("word/comments.xml") else {
        return HashMap::new();
    };
    let said = parse(said);
    let said = said.every("w:comment").into_iter().filter_map(|one| {
        let words: String = one.every("w:t").iter().map(|one| &*one.text).collect();
        Some((words, all.get(one.attr("w:id")?)?.clone()))
    });
    said.collect()
}

pub fn joined(desk: &Desk, front: usize, kept: Half) {
    let all = desk.paragraphs();
    let (front, rear) = (all[front].id, all[front + 1].id);
    desk.edit(vec![EditChange::Merge { front, rear, kept }])
        .unwrap();
}

pub fn moved(desk: &Desk, after: Option<usize>) {
    let all = desk.paragraphs();
    let (paragraph, after) = (all[1].id, after.map(|at| all[at].id));
    desk.edit(vec![EditChange::Move { paragraph, after }])
        .unwrap();
}

/// 批注里头照先后是什么：插进来的（几号修订、什么字）、稿子里的字。删掉的不算。`None`：批注不在文件里。
pub fn inside(bytes: &[u8], said: &str) -> Option<Vec<(Option<String>, String)>> {
    type All = Vec<(Option<String>, String)>;
    fn walk(one: &Node, id: &str, new: Option<&str>, open: &mut bool, all: &mut All) {
        let mine = one.attr("w:id") == Some(id);
        match &*one.name {
            "w:commentRangeStart" if mine => *open = true,
            "w:commentRangeEnd" if mine => *open = false,
            "w:del" => return,
            "w:t" if *open => match all.last_mut().filter(|last| last.0.as_deref() == new) {
                // 同一笔里的字，分几个 run 写都算一笔。
                Some(last) => last.1 += &one.text,
                None => all.push((new.map(str::to_string), one.text.clone())),
            },
            _ => {}
        }
        let new = match &*one.name {
            "w:ins" => one.attr("w:id"),
            _ => new,
        };
        let kids = one.kids.iter();
        kids.for_each(|one| walk(one, id, new, open, all));
    }
    let files = unzip(bytes);
    let notes = parse(files.get("word/comments.xml")?);
    let words = |one: &Node| -> String { one.every("w:t").iter().map(|one| &*one.text).collect() };
    let mut mine = notes.every("w:comment").into_iter();
    // 从这里导出去的，末尾还有短号。
    let id = mine
        .find(|one| words(one).starts_with(said))?
        .attr("w:id")?;
    let mut all = Vec::new();
    walk(&parse(&files[BODY]), id, None, &mut false, &mut all);
    Some(all)
}

/// 说着 `said` 的那条批注圈着的字，照先后接起来。
pub fn circle_of(built: &Built, said: &str) -> String {
    let all = inside(&built.bytes, said).unwrap();
    all.into_iter().map(|one| one.1).collect()
}

/// 作者插进来的一笔。
pub fn added(id: usize, words: &str) -> String {
    let who = "w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"";
    format!("<w:ins w:id=\"{id}\" {who}>{}</w:ins>", run(words))
}

/// 在 Word 里接受带着 `kept` 的那几笔插入，别的插入都退回。
pub fn settled_in_word(bytes: &[u8], kept: &str) -> Vec<u8> {
    let mut files = unzip(bytes);
    let body = String::from_utf8(files.remove(BODY).unwrap()).unwrap();
    let mut out = String::new();
    let mut rest = &*body;
    while let Some(at) = rest.find("<w:ins ") {
        let (before, after) = rest.split_at(at);
        let (open, after) = after.split_once('>').unwrap();
        out += before;
        rest = after;
        // 段落标记上的不管。
        if open.ends_with('/') {
            continue;
        }
        let (words, after) = after.split_once("</w:ins>").unwrap();
        let text = words
            .split('<')
            .filter_map(|one| Some(one.split_once('>')?.1));
        let text: String = text.collect();
        if text.contains(kept) {
            out += words;
        }
        rest = after;
    }
    files.insert(BODY.into(), (out + rest).into_bytes());
    zipped(&files)
}

/// 稿子里每个字各不相同，批注起止写在段里、段间，跨几段，单单一个引用点；段落随便并、拆、挪、删、改。
pub fn play(seed: u64) -> Result<(), String> {
    let mut dice = Dice::new(seed);
    let mut next = 0x5000;
    let mut fresh = |count: usize| -> String {
        next += count as u32;
        (next - count as u32..next)
            .filter_map(char::from_u32)
            .collect()
    };
    let count = 3 + dice.under(4);
    let texts: Vec<String> = (0..count).map(|_| fresh(1 + dice.under(5))).collect();
    // 段落之间、段里第几个字以前要放的。
    let mut outer = vec![String::new(); count + 1];
    let mut inner: Vec<Vec<String>> = texts
        .iter()
        .map(|one| vec![String::new(); one.chars().count() + 1])
        .collect();
    let mut circles = Vec::new();
    for id in 0..1 + dice.under(3) {
        let from = dice.under(count);
        let to = (from + dice.under(3)).min(count - 1);
        let (first, last) = (inner[from].len() - 1, inner[to].len() - 1);
        if dice.under(5) == 0 {
            inner[from][dice.under(first + 1)] += &cite(id);
            circles.push(String::new());
            continue;
        }
        let mut place = (dice.under(first), 1 + dice.under(last));
        if from == to && place.0 >= place.1 {
            place = (0, last);
        }
        // 引用总在终点后面：止在段落之间的，写在下一段开头。
        let loose = [dice.under(2) == 0, dice.under(2) == 0 && to + 1 < count];
        match loose[0] {
            true => (place.0, outer[from]) = (0, outer[from].clone() + &start(id)),
            false => inner[from][place.0] += &start(id),
        }
        match loose[1] {
            true => {
                place.1 = last;
                outer[to + 1].insert_str(0, &end(id));
                inner[to + 1][0].insert_str(0, &cite(id));
            }
            false => inner[to][place.1].insert_str(0, &(end(id) + &cite(id))),
        }
        let words = (from..=to).flat_map(|at| {
            let low = if at == from { place.0 } else { 0 };
            let high = if at == to { place.1 } else { usize::MAX };
            texts[at].chars().take(high).skip(low)
        });
        circles.push(words.collect::<String>());
    }
    let mut body = String::new();
    for (at, text) in texts.iter().enumerate() {
        let mut words = inner[at][0].clone();
        for (letter, after) in text.chars().zip(&inner[at][1..]) {
            words += &(run(&letter.to_string()) + after);
        }
        body += &(outer[at].clone() + &para(&words));
    }
    body += &outer[count];
    let choice = [IntoText, AsMarks][dice.under(2)];
    let mut book = Book::open(with(&body, circles.len()), choice);
    for _ in 0..dice.under(5) {
        let all = book.paragraphs.len();
        let at = dice.under(all);
        let units = Book::units(&book.paragraphs[at].text);
        match dice.under(6) {
            0 if at + 1 < all => {
                let rear = book.paragraphs[at + 1].id;
                book.merge(at);
                let kept = book.paragraphs[at].id;
                if dice.under(2) == 0 {
                    renamed(&mut book, kept, rear);
                }
            }
            1 if units > 1 => _ = book.cut(at, 1 + dice.under(units as usize - 1) as u32),
            2 => book.shift(at, dice.under(all)),
            3 if all > 2 => book.remove(at),
            4 => {
                let from = dice.under(units as usize + 1) as u32;
                let to = (from + dice.under(3) as u32).min(units);
                book.change(at, from, to, &fresh(dice.under(3)));
            }
            _ => book.insert(at, &fresh(2)),
        }
    }
    let now: String = book.paragraphs.iter().map(|one| &*one.text).collect();
    // 挪开的只有零星一两个字的，导出认不出是原来那几个，当成删掉又新写的：圈不圈着它们都行。
    let shown = check(&book, SHOWN)?;
    let part = parse(&unzip(&shown.bytes)[BODY]);
    let again = part.every("w:ins").into_iter();
    let again = again.flat_map(|one| one.every("w:t")).map(|one| &*one.text);
    let again: String = again.collect();
    for options in ALL {
        let show = || format!("{choice:?} {options:?}\n{body}\n{now}");
        let built = check(&book, options).map_err(|why| format!("{}\n{why}", show()))?;
        if !options.comments {
            continue;
        }
        let [found, before] = [false, true].map(|gone| circled(&built, gone));
        for (id, circle) in circles.iter().enumerate() {
            let name = format!("批{id}");
            let left = circle
                .chars()
                .any(|one| now.contains(one) && !again.contains(one));
            let Some(words) = found.get(&name) else {
                // 一个字也不剩的、位置待确认的，要说一声。
                let told = built.lost.iter().any(|one| one.body.contains(&name));
                if left && !told && !listed(&book, &built, &name) {
                    return Err(format!("{}\n{name} 没有了", show()));
                }
                continue;
            };
            // 两头不许是圈外的字；圈着的字连着、一个也没删的，一个也不能少。圈外新写的字不管。
            let original = |one: &char| texts.iter().any(|text| text.contains(*one));
            // 看得出改动的，整段搬走以后还圈着原处删掉的那几个，也对。
            let stayed = options.show_edits && before[&name].contains(&**circle);
            // 改动把圈着的字切开过、标记待确认的，照还认得出的圈，不一定全。
            let mut marks = book
                .marks
                .iter()
                .filter(|one| one.body.as_ref() == Some(&name));
            let unsure = marks.any(|one| !one.placed);
            let wrong = |known: &dyn Fn(&char) -> bool| {
                let known = |all: &str| -> String { all.chars().filter(known).collect() };
                let (words, circle) = (known(words), known(circle));
                let left = circle.chars().any(|one| now.contains(one));
                let edges = [words.chars().next(), words.chars().next_back()];
                let foreign = edges.into_iter().flatten().any(|one| !circle.contains(one));
                let whole = now.contains(&*circle) && circle != words && !stayed && !unsure;
                // 一个字也不剩、又没跟着段落没掉的，挂在换上的字上。
                left && (foreign || whole)
            };
            if wrong(&original) && wrong(&|one| original(one) && !again.contains(*one)) {
                return Err(format!("{}\n{name} 该圈着 {circle}，圈着 {words}", show()));
            }
        }
    }
    Ok(())
}

/// 清单里列着没有带出去的，是这一条。
fn listed(book: &Book, built: &Built, name: &str) -> bool {
    let mut left = built.left_out.iter();
    left.any(|out| {
        let mut all = book.marks.iter();
        all.any(|one| one.id == out.0 && one.body.as_deref() == Some(name))
    })
}

/// 并段以后留后一段的号。
pub fn renamed(book: &mut Book, old: ParagraphId, new: ParagraphId) {
    for one in &mut book.paragraphs {
        if one.id == old {
            one.id = new;
        }
    }
    for one in &mut book.marks {
        if one.paragraph == old {
            one.paragraph = new;
        }
    }
}

/// 作者插进来的字还没有采纳，批注只圈着它们、连着稿子的字一起圈、挨着的几笔只圈一笔、一笔只圈一截；段落随便并、拆、
/// 挪、删、改，有的先采纳、先退回，`reworded` 的还改写。写出去还在的，原来圈着的还圈着，没圈着的没有圈进来，圈不准的说了。
pub fn play_inserted(seed: u64, reworded: bool) -> Result<(), String> {
    let mut dice = Dice::new(seed);
    let mut next = 0x5000;
    let mut fresh = |count: usize| -> String {
        next += count as u32;
        (next - count as u32..next)
            .filter_map(char::from_u32)
            .collect()
    };
    // 每一段几笔：`None` 是稿子的字，不然是谁插的。
    let count = 3 + dice.under(3);
    let mut lines: Vec<Vec<(Option<usize>, String)>> = Vec::new();
    for _ in 0..count {
        let pieces = 1 + dice.under(4);
        let mut line = Vec::new();
        for _ in 0..pieces {
            let who = [None, None, Some(0), Some(0), Some(1)][dice.under(5)];
            line.push((who, fresh(1 + dice.under(3))));
        }
        lines.push(line);
    }
    lines[count - 1].push((None, fresh(1)));
    let letters = |at: usize| {
        lines[at]
            .iter()
            .map(|one| one.1.chars().count())
            .sum::<usize>()
    };
    // 起、止放在第几段的第几个字以前。
    let mut stops: Vec<Vec<String>> = (0..count)
        .map(|at| vec![String::new(); letters(at) + 1])
        .collect();
    let mut circles: Vec<String> = Vec::new();
    for id in 0..1 + dice.under(3) {
        let from = dice.under(count);
        let (mut to, first, last);
        if dice.under(2) == 0 {
            // 正好圈一笔。
            let nth = dice.under(lines[from].len());
            let before = lines[from][..nth].iter().map(|one| one.1.chars().count());
            (to, first) = (from, before.sum::<usize>());
            last = first + lines[from][nth].1.chars().count();
        } else {
            to = (from + dice.under(3)).min(count - 1);
            first = dice.under(letters(from));
            let low = if to == from { first } else { 0 };
            last = low + 1 + dice.under(letters(to) - low);
            to = to.max(from);
        }
        stops[from][first] += &start(id);
        stops[to][last].insert_str(0, &(end(id) + &cite(id)));
        let words = (from..=to).flat_map(|at| {
            let low = if at == from { first } else { 0 };
            let high = if at == to { last } else { usize::MAX };
            let all: String = lines[at].iter().map(|one| &*one.1).collect();
            all.chars().take(high).skip(low).collect::<Vec<_>>()
        });
        circles.push(words.collect());
    }
    let mut body = String::new();
    let mut id = 100;
    for (at, line) in lines.iter().enumerate() {
        let mut words = stops[at][0].clone();
        let mut place = 0;
        for (who, text) in line {
            let mut inner = String::new();
            let count = text.chars().count();
            for (nth, letter) in text.chars().enumerate() {
                place += 1;
                inner += &run(&letter.to_string());
                if nth + 1 < count {
                    inner += &stops[at][place];
                }
            }
            id += 1;
            words += &match who {
                Some(who) => format!(
                    "<w:ins w:id=\"{id}\" w:author=\"{}\" w:date=\"2026-01-0{}T00:00:00Z\">{inner}</w:ins>",
                    ["甲", "乙"][*who],
                    1 + dice.under(2)
                ),
                None => inner,
            };
            words += &stops[at][place];
        }
        body += &para(&words);
    }
    let mut book = Book::open(with(&body, circles.len()), AsMarks);
    // 每一笔原来插的是什么。
    let was = book
        .marks
        .iter()
        .map(|one| (one.id, one.replacement.clone()));
    let was: HashMap<_, _> = was.collect();
    let mut steps = Vec::new();
    for _ in 0..dice.under(5) {
        let all = book.paragraphs.len();
        let at = dice.under(all);
        let units = Book::units(&book.paragraphs[at].text);
        let step = dice.under(if reworded { 11 } else { 8 });
        steps.push((step, at));
        match step {
            0 | 1 if at + 1 < all => {
                let rear = book.paragraphs[at + 1].id;
                book.merge(at);
                let kept = book.paragraphs[at].id;
                if dice.under(2) == 0 {
                    renamed(&mut book, kept, rear);
                }
            }
            2 if units > 1 => _ = book.cut(at, 1 + dice.under(units as usize - 1) as u32),
            3 => book.shift(at, dice.under(all)),
            4 if all > 2 => book.remove(at),
            5 => {
                let from = dice.under(units as usize + 1) as u32;
                let to = (from + dice.under(2) as u32).min(units);
                book.change(at, from, to, &fresh(dice.under(3)));
            }
            // 改写作者插的一笔：去掉几个字，添几个字。
            8.. => {
                let open = |one: &&mut ai7_docx::export::Mark| {
                    one.placed && one.replacement.is_some() && one.state == MarkState::Open
                };
                let mut all: Vec<_> = book.marks.iter_mut().filter(open).collect();
                if all.is_empty() {
                    continue;
                }
                let nth = dice.under(all.len());
                let old = all[nth].replacement.clone().unwrap();
                let mut words: Vec<char> = old.chars().collect();
                for _ in 0..dice.under(3) {
                    if !words.is_empty() {
                        words.remove(dice.under(words.len()));
                    }
                }
                let at = dice.under(words.len() + 1);
                words.splice(at..at, fresh(dice.under(3)).chars());
                all[nth].replacement = Some(words.into_iter().collect());
            }
            6 | 7 => {
                let open = |one: &ai7_docx::export::Mark| {
                    one.placed && one.replacement.is_some() && one.state == MarkState::Open
                };
                let Some(nth) = book.marks.iter().position(open) else {
                    continue;
                };
                let one = &book.marks[nth];
                let (paragraph, start, end) = (one.paragraph, one.start, one.end);
                let words = one.replacement.clone().unwrap();
                if step == 7 {
                    book.marks[nth].state = MarkState::Rejected;
                    continue;
                }
                let at = book.paragraphs.iter().position(|one| one.id == paragraph);
                book.change(at.unwrap(), start, end, &words);
                book.marks[nth].state = MarkState::Accepted;
            }
            _ => {}
        }
    }
    let pick = |mine: bool| -> String {
        let all = lines.iter().flatten().filter(|one| one.0.is_some() == mine);
        all.map(|one| &*one.1).collect()
    };
    let (new, old) = (pick(true), pick(false));
    let now: String = book.paragraphs.iter().map(|one| &*one.text).collect();
    for options in [SHOWN, PLAIN] {
        let show = || format!("{} {steps:?}\n{body}\n{now}", options.show_edits);
        let built = check(&book, options).map_err(|why| format!("{}\n{why}", show()))?;
        let part = parse(&unzip(&built.bytes)[BODY]);
        // 照先后，全部接受以后的字；其中还没有采纳的。
        fn walk(one: &Node, within: bool, out: &mut Vec<(char, bool)>) {
            if one.name == "w:del" {
                return;
            }
            let who = one.attr("w:author");
            let within = within || one.name == "w:ins" && [Some("甲"), Some("乙")].contains(&who);
            if one.name == "w:t" {
                out.extend(one.text.chars().map(|one| (one, within)));
            }
            one.kids.iter().for_each(|one| walk(one, within, out));
        }
        let mut all = Vec::new();
        walk(&part, false, &mut all);
        let typed = part.every("w:ins").into_iter();
        let typed = typed.filter(|one| one.attr("w:author") == Some("编辑"));
        let typed = typed.flat_map(|one| one.every("w:t"));
        let typed: String = typed.map(|one| &*one.text).collect();
        let pending = |one: char| all.contains(&(one, true)) && new.contains(one);
        let found = circled(&built, false);
        for (id, circle) in circles.iter().enumerate() {
            let name = format!("批{id}");
            let wrong = |why: &str| {
                let words = found.get(&name);
                Err(format!(
                    "{}\n{name} {why}：该圈着 {circle}，圈着 {words:?}，{:?} {:?}",
                    show(),
                    built.lost,
                    built.left_out
                ))
            };
            let told = built.lost.iter().any(|one| one.body.contains(&name));
            let Some(words) = found.get(&name) else {
                let left = circle.chars().any(|one| all.iter().any(|two| two.0 == one));
                if left && !told && !listed(&book, &built, &name) {
                    return wrong("没有了");
                }
                continue;
            };
            let missing = circle
                .chars()
                .any(|one| pending(one) && !words.contains(one));
            if missing && !told {
                return wrong("漏了插进来的字，也没有说");
            }
            // 圈外的字，只能夹在原来就圈着的稿子的字中间。删掉又重打的，算新写的。
            let again = |one: char| typed.contains(one);
            let own = |one: char| circle.contains(one) && old.contains(one);
            let (first, last) = (words.find(own), words.rfind(own));
            for (at, one) in words.char_indices() {
                if circle.contains(one) || !pending(one) && (!old.contains(one) || again(one)) {
                    continue;
                }
                if !told && !(first.is_some_and(|first| first < at) && last > Some(at)) {
                    return wrong("多圈了别的字");
                }
            }
            // 圈着的字还连着的，圈得准，不许拿“圈不准”来过。
            let loose = built
                .lost
                .iter()
                .any(|one| one.body.contains("圈的地方可能") && one.body.contains(&name));
            // 没圈着的那几笔，改写时添的字夹在中间，也是隔开了。
            let other = |one: char| {
                book.marks.iter().any(|mark| {
                    let now = mark
                        .replacement
                        .as_ref()
                        .is_some_and(|now| now.contains(one));
                    let was = was.get(&mark.id).cloned().flatten();
                    now && was.is_some_and(|was| !was.chars().any(|one| circle.contains(one)))
                })
            };
            let known = |one: &char| new.contains(*one) || old.contains(*one) || other(*one);
            let line: String = all.iter().map(|one| one.0).filter(known).collect();
            let accepted = circle
                .chars()
                .any(|one| new.contains(one) && now.contains(one));
            if loose && !accepted && line.contains(&**circle) {
                return wrong("明明圈得准");
            }
        }
    }
    Ok(())
}
