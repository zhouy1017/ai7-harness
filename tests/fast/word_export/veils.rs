//! 藏着的字、粗体和斜体：随机拼一份稿子，像编辑那样改，再导出，逐字核。
//!
//! 藏不藏照稿面上的标记算，粗体、斜体照这个字原来的样子算；文件用 [`reader::dressed`] 自己的读法读。

use std::collections::HashMap;

use ai7_docx::{
    export::{Built, ExportOptions},
    import::{
        HiddenWhy,
        RevisionChoice::{AsMarks, IntoText},
    },
};
use ai7_protocol::{
    ids::{MarkId, ParagraphId, VersionId},
    ops::{
        manuscript::{Anchored, EditChange, Half, NewParagraph, Part, TextChange},
        marks::{MarkKind, MarkSource, MarkState, NewMark},
    },
    position::Position,
};

use super::{
    Book,
    dice::Dice,
    library::{Desk, stock},
    make::{docx, para},
    reader::{self, Dressed, View, dressed},
};

pub const EDITS: ExportOptions = ExportOptions {
    show_edits: true,
    ..ExportOptions::CLEAN
};
pub const SHOWN: ExportOptions = ExportOptions {
    suggestions: true,
    comments: true,
    notes: true,
    show_edits: true,
};
pub const PLAIN: ExportOptions = ExportOptions {
    show_edits: false,
    ..SHOWN
};
pub const ALL: [ExportOptions; 4] = [ExportOptions::CLEAN, EDITS, SHOWN, PLAIN];

/// 三种藏法，各是哪几样格式。
pub const VEILS: [&str; 3] = [
    "<w:vanish/>",
    "<w:sz w:val=\"2\"/>",
    "<w:color w:val=\"FFFFFF\"/>",
];

/// 带格式的一截字。
pub fn dress(look: &str, text: &str) -> String {
    let look = match look {
        "" => String::new(),
        look => format!("<w:rPr>{look}</w:rPr>"),
    };
    format!("<w:r>{look}<w:t xml:space=\"preserve\">{text}</w:t></w:r>")
}

/// 几个样式：整段隐藏的、整段白字的、一个隐藏的字符样式。
pub const STYLES: &str = "\
    <w:style w:type=\"paragraph\" w:styleId=\"Unseen\"><w:name w:val=\"藏段\"/><w:rPr><w:vanish/></w:rPr></w:style>\
    <w:style w:type=\"paragraph\" w:styleId=\"White\"><w:name w:val=\"白段\"/><w:rPr><w:color w:val=\"FFFFFF\"/></w:rPr></w:style>\
    <w:style w:type=\"character\" w:styleId=\"Veiled\"><w:name w:val=\"藏字\"/><w:rPr><w:vanish/></w:rPr></w:style>";

fn sight(why: HiddenWhy) -> char {
    match why {
        HiddenWhy::Hidden => '藏',
        HiddenWhy::TooSmall => '小',
        HiddenWhy::SameColour => '色',
        HiddenWhy::ZeroWidth => '见',
    }
}

/// 稿面上每个字藏不藏。几种叠在一起的，设成隐藏的盖过字小的，字小的盖过颜色。
fn seen(one: &ai7_docx::export::Paragraph) -> Vec<(char, char)> {
    let mut at = 0;
    let letters = one.text.chars().map(|letter| {
        let here = at;
        at += letter.len_utf16() as u32;
        let mine = one.anchors.iter().filter_map(|one| match one.what {
            Anchored::Hidden { end, why } if one.at <= here && here < end => Some(sight(why)),
            _ => None,
        });
        let all: Vec<char> = mine.collect();
        let found = ['藏', '小', '色'].into_iter().find(|one| all.contains(one));
        (letter, found.unwrap_or('见'))
    });
    letters.collect()
}

/// 该读出来的：现在的稿子，带建议的连建议一起用上。几条建议挤在一处、先后说不准的没有。
fn wanted(book: &Book, options: ExportOptions, built: &Built) -> Option<Vec<Vec<(char, char)>>> {
    let left: Vec<MarkId> = built.left_out.iter().map(|one| one.0).collect();
    let mut out = Vec::new();
    for one in book.paragraphs.iter().filter(|one| one.part == Part::Body) {
        let old = seen(one);
        // 稿子里全是一个码元的字。
        let mut mine: Vec<_> = book
            .marks
            .iter()
            .filter(|mark| {
                (mark.kind, mark.state) == (MarkKind::Suggestion, MarkState::Open)
                    && mark.placed
                    && mark.paragraph == one.id
                    && options.suggestions
                    && !left.contains(&mark.id)
            })
            .collect();
        mine.sort_by_key(|one| (one.start, one.end));
        if mine.windows(2).any(|two| two[1].start <= two[0].end) {
            return None;
        }
        let (mut line, mut at) = (Vec::new(), 0);
        for mark in mine {
            let (start, end) = (mark.start as usize, mark.end as usize);
            line.extend(&old[at..start]);
            let author = matches!(mark.source, MarkSource::Author { .. });
            // 编辑和模型的，照换掉的头一个字；接受以后稿面上就是这样标的。
            let first = old.get(start).map_or('见', |one| one.1);
            let hidden = book.veiled.get(&mark.id).into_iter().flatten();
            let words = mark.replacement.as_deref().unwrap().chars().zip(0..);
            line.extend(words.map(|(letter, at)| {
                let mut hidden = hidden.clone();
                let own = hidden.find(|one| one.0 <= at && at < one.1);
                let own = own.map_or('见', |one| sight(one.2));
                (letter, if author { own } else { first })
            }));
            at = end;
        }
        line.extend(&old[at..]);
        out.push(line);
    }
    out.retain(|one| !one.is_empty());
    Some(out)
}

fn show(all: &[Vec<(char, char)>]) -> String {
    let mut out = String::new();
    for line in all {
        let mut last = '见';
        for &(letter, sight) in line {
            if sight != last {
                out.push_str(&format!("‹{sight}›"));
                last = sight;
            }
            out.push(letter);
        }
        out.push('\n');
    }
    out
}

/// 导一份，逐字核藏不藏；记修订的，全部拒绝以后每个字和原件里一模一样，格式也算。
pub fn check(book: &Book, options: ExportOptions) -> Result<Built, String> {
    let built = book.build(options).map_err(|why| format!("{why:?}"))?;
    reader::sound(&built.bytes);
    reader::lawful(&built.bytes);
    // 空白和底色一样不一样都看不出来。
    let flat = |mut all: Vec<Vec<(char, char)>>| {
        for one in all.iter_mut().flatten() {
            if one.0.is_whitespace() && one.1 == '色' {
                one.1 = '见';
            }
        }
        all
    };
    let found = dressed(&built.bytes, View::Accept).into_iter();
    let found = found.map(|one| one.iter().map(|one| (one.letter, one.sight)).collect());
    let found = flat(found.collect());
    if let Some(wanted) = wanted(book, options, &built).map(flat)
        && found != wanted
    {
        return Err(format!("读出\n{}该是\n{}", show(&found), show(&wanted)));
    }
    if options.show_edits {
        let [found, before] = [&built.bytes, &book.original].map(|one| dressed(one, View::Reject));
        if found != before {
            return Err(format!("拒绝以后\n{found:?}\n该是\n{before:?}"));
        }
    }
    Ok(built)
}

/// 原件里的每个字原来粗不粗、斜不斜。只对每个字各不相同的稿子有用。
fn styled(original: &[u8]) -> HashMap<char, (bool, bool)> {
    let all = [View::Accept, View::Reject].map(|view| dressed(original, view));
    let all = all.into_iter().flatten().flatten();
    all.map(|one: Dressed| (one.letter, (one.bold, one.italic)))
        .collect()
}

/// 搬了地方的字，粗体、斜体照旧。
pub fn keeps_style(book: &Book, built: &Built) -> Result<(), String> {
    let styled = styled(&book.original);
    for one in dressed(&built.bytes, View::Accept).iter().flatten() {
        let known = styled.get(&one.letter);
        if known.is_some_and(|known| *known != (one.bold, one.italic)) {
            let lines = |bytes: &[u8], view| {
                let spell = |line: &Vec<Dressed>| -> String {
                    let all = line.iter().map(|one| {
                        let mark = ["", "*", "/", "*/"];
                        let look = usize::from(one.bold) + 2 * usize::from(one.italic);
                        format!("{}{}", one.letter, mark[look])
                    });
                    all.collect()
                };
                dressed(bytes, view)
                    .iter()
                    .map(spell)
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            return Err(format!(
                "“{}”的粗体、斜体变了\n原来\n{}\n拒绝\n{}\n现在\n{}",
                one.letter,
                lines(&book.original, View::Accept),
                lines(&book.original, View::Reject),
                lines(&built.bytes, View::Accept),
            ));
        }
    }
    Ok(())
}

/// 原件里的字从哪里来：只有几个的，认错的机会多；各不相同的，能认出搬去了哪里。
struct Letters {
    unique: bool,
    next: u32,
}

impl Letters {
    fn take(&mut self, dice: &mut Dice, count: usize) -> String {
        let one = |_| match self.unique {
            true => {
                self.next += 1;
                char::from_u32(0x4E00 + self.next).unwrap()
            }
            false => ['潮', '水', '船', '灯', '。'][dice.under(5)],
        };
        (0..count).map(one).collect()
    }
}

/// 编辑打的字，和原件里的一个也不同。
fn typed(dice: &mut Dice, unique: bool) -> String {
    let count = dice.under(4);
    match unique {
        true => (0..count)
            .map(|_| char::from_u32(0x8000 + dice.under(200) as u32).unwrap())
            .collect(),
        false => dice.words(count) + ["", "潮", "水船"][dice.under(3)],
    }
}

const LOOKS: [&str; 11] = [
    "",
    "",
    "<w:b/>",
    "<w:i/>",
    "<w:vanish/>",
    "<w:sz w:val=\"2\"/>",
    "<w:color w:val=\"FFFFFF\"/>",
    "<w:b/><w:vanish/>",
    "<w:i/><w:color w:val=\"FFFFFF\"/><w:sz w:val=\"3\"/>",
    "<w:color w:val=\"C00000\"/><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"C00000\"/>",
    "<w:rStyle w:val=\"Veiled\"/>",
];

/// 段落的样子：多半没有，有的整段隐藏、整段白字，有的是黑底。
const SHAPES: [&str; 6] = [
    "",
    "",
    "",
    "<w:pStyle w:val=\"Unseen\"/>",
    "<w:pStyle w:val=\"White\"/>",
    "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"000000\"/>",
];

/// 随机拼一份：几种藏法、粗体、斜体混着，有的带作者的修订。
fn original(dice: &mut Dice, unique: bool) -> Vec<u8> {
    let mut letters = Letters { unique, next: 0 };
    let mut id = 0;
    let mut body = String::new();
    for _ in 0..3 + dice.under(4) {
        let shape = SHAPES[dice.under(SHAPES.len())];
        let mut inner = String::new();
        for _ in 0..1 + dice.under(5) {
            let count = 1 + dice.under(5);
            let words = dress(LOOKS[dice.under(LOOKS.len())], &letters.take(dice, count));
            id += 1;
            let who = format!("w:id=\"{id}\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"");
            inner += &match dice.under(9) {
                0 => format!("<w:ins {who}>{words}</w:ins>"),
                1 => {
                    let words = words
                        .replace("w:t>", "w:delText>")
                        .replace("<w:t ", "<w:delText ");
                    format!("<w:del {who}>{words}</w:del>")
                }
                _ => words,
            };
        }
        body += &para(&format!("<w:pPr>{shape}</w:pPr>{inner}"));
    }
    docx(&body, &[("styles", STYLES)])
}

/// 编辑做一件事。
fn edit(desk: &Desk, dice: &mut Dice, unique: bool) {
    let now = desk.paragraphs();
    let nth = dice.under(now.len());
    let one = &now[nth];
    let size = Book::units(&one.text) as usize;
    let text = |paragraph: ParagraphId, start: usize, end: usize, text: &str| {
        EditChange::Text(TextChange {
            paragraph,
            start: start as u32,
            end: end as u32,
            text: text.into(),
            before_anchors: false,
        })
    };
    let half = |dice: &mut Dice| [Half::Front, Half::Rear][dice.under(2)];
    let at = dice.under(size + 1);
    match dice.under(20) {
        0..=3 => {
            let end = (at + dice.under(4)).min(size);
            let new = typed(dice, unique);
            if at < end || !new.is_empty() {
                // 换上去的和原来一样的，不算动过。
                _ = desk.edit(vec![text(one.id, at, end, &new)]);
            }
        }
        4..=7 => {
            let split = EditChange::Split {
                paragraph: one.id,
                at: at as u32,
                new: ParagraphId::random(),
                kept: half(dice),
                before_anchors: false,
            };
            _ = desk.edit(vec![split]);
        }
        8..=11 if nth + 1 < now.len() => {
            let merge = EditChange::Merge {
                front: one.id,
                rear: now[nth + 1].id,
                kept: half(dice),
            };
            _ = desk.edit(vec![merge]);
        }
        // 剪一截，贴到别处。
        12 | 13 if size > 1 && !unique => {
            let start = dice.under(size);
            let end = start + 1 + dice.under(size - start);
            let taken: String = one.text.chars().take(end).skip(start).collect();
            let mut changes = vec![text(one.id, start, end, "")];
            let to = &now[dice.under(now.len())];
            let mut room = Book::units(&to.text) as usize;
            if to.id == one.id {
                room -= end - start;
            }
            let place = dice.under(room + 1);
            changes.push(text(to.id, place, place, &taken));
            if dice.under(2) == 0 {
                _ = desk.edit(vec![changes.remove(0)]);
            }
            _ = desk.edit(changes);
        }
        14 => {
            let after = now[dice.under(now.len())].id;
            if after != one.id {
                let paragraph = one.id;
                let after = Some(after);
                _ = desk.edit(vec![EditChange::Move { paragraph, after }]);
            }
        }
        15 if now.len() > 2 => {
            let paragraph = one.id;
            _ = desk.edit(vec![EditChange::Remove { paragraph }]);
        }
        16 => {
            let new = NewParagraph {
                id: ParagraphId::random(),
                text: typed(dice, unique) + "添",
                level: 0,
            };
            let after = Some(one.id);
            let paragraphs = vec![new];
            _ = desk.edit(vec![EditChange::Insert { after, paragraphs }]);
        }
        17 | 18 => {
            let open = desk.marks().into_iter();
            let open = open.filter(|one| one.state == MarkState::Open);
            let open: Vec<_> = open.map(|one| one.id).collect();
            if let Some(&mark) = open.get(dice.under(open.len())) {
                let state = [MarkState::Accepted, MarkState::Rejected][dice.under(4) / 3];
                // 换上的字里有藏着的，接受不了。
                _ = desk.decide(mark, state, None);
            }
        }
        _ if !unique && dice.under(2) == 0 => {
            let from = ["潮", "水", "船灯", "。"][dice.under(4)];
            desk.replace_all(from, &typed(dice, unique));
        }
        _ if at < size => {
            let new = NewMark {
                id: MarkId::random(),
                kind: MarkKind::Suggestion,
                position: Position {
                    paragraph: one.id,
                    start: at as u32,
                    end: (at + 1 + dice.under(3)).min(size) as u32,
                },
                replacement: Some(typed(dice, unique) + "议"),
                body: None,
            };
            desk.add(vec![new], None);
        }
        _ => {}
    }
}

/// 一局：拼一份，改一通，中间存几版，恢复、返回、撤销，再把现稿和存着的每一版都导一遍。
///
/// `unique`：稿子里每个字各不相同，连粗体、斜体一起核。
pub fn play(seed: u64, unique: bool) -> Result<(), String> {
    let mut dice = Dice::new(seed);
    let dice = &mut dice;
    let choice = [IntoText, AsMarks][dice.under(2)];
    let book = Book::open(original(dice, unique), choice);
    let library = stock(&book);
    let desk = library.desk();
    let mut versions: Vec<VersionId> = vec![library.received];
    for _ in 0..3 + dice.under(8) {
        match dice.under(12) {
            0 => versions.push(desk.save("存一版")),
            1 => _ = desk.restore(versions[dice.under(versions.len())]),
            2 => _ = desk.go_back(),
            3 => _ = desk.undo(),
            4 => _ = desk.redo(),
            _ => edit(&desk, dice, unique),
        }
    }
    let mut done = Ok(());
    for version in versions.into_iter().map(Some).chain([None]) {
        let now = desk.book(&book, version);
        for options in ALL {
            let one = check(&now, options);
            let one = one.and_then(|built| match unique {
                true => keeps_style(&now, &built),
                false => Ok(()),
            });
            let old = version.is_some();
            done = done.and(one.map_err(|why| format!("{choice:?} 旧版 {old} {options:?}\n{why}")));
        }
    }
    desk.close();
    done
}

/// 几个种子各玩一局，错了的都说出来。
pub fn play_all(seeds: impl IntoIterator<Item = u64>, unique: bool) {
    let seeds: Vec<u64> = seeds.into_iter().collect();
    let next = std::sync::atomic::AtomicUsize::new(0);
    let wrong = std::sync::Mutex::new(Vec::new());
    let count = std::thread::available_parallelism().map_or(2, |one| one.get() / 4 + 1);
    std::thread::scope(|scope| {
        for _ in 0..count.min(seeds.len()) {
            scope.spawn(|| {
                while let Some(&seed) =
                    seeds.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
                {
                    let play = std::panic::catch_unwind(|| play(seed, unique));
                    let why = match play {
                        Ok(Ok(())) => continue,
                        Ok(Err(why)) => why,
                        Err(_) => "半路停了".into(),
                    };
                    wrong.lock().unwrap().push((seed, why));
                }
            });
        }
    });
    let mut wrong = wrong.into_inner().unwrap();
    wrong.sort();
    let count = wrong.len();
    if count > 0 {
        let all: Vec<u64> = wrong.iter().map(|one| one.0).collect();
        let some = wrong.iter().take(9);
        let some: String = some
            .map(|(seed, why)| format!("\n种子 {seed}：{why}"))
            .collect();
        panic!("{} 局错了 {count} 局：{all:?}{some}", seeds.len());
    }
}
